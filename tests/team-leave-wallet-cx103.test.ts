// 团员结账刷会员卡（店主 2026-12-18 CX100「四种都照普通结账开，只收这位团员自己付的部分」；细节 CX103 待确认，docs/CASHIER_REVAMP.md 第 15.10 节，迁移 1141 / 1142）。
// 整套在「储值按批扣款没启用」「已启用」两种状态下各跑一遍：
//   · 离场时扣一次、写一张消费单（折后、抹零以后的数，享受的会员折扣记准），押着的预付带「照原方式转记」；
//   · 团队最后一起结账直接认那张消费单：会员余额、消费单、撤销单、流水、批次变动一行都不多；离场以后停用、改密码、余额花光、赠金到期、
//     中途启用按批扣款都不拦；漏带、只抵一部分、换了会员都拒绝；整单免掉、减到不够抵的整笔退回原卡；
//   · 反结账原卡、原批退回，重结重新收；跨营业日三天的日结、前台自检都平；交班、客户部、合并会员、单独撤销、退储值都认得它；
//   · 一张卡付几张、和现金港元挂账合着付、外出押过储值再刷、刷卡刚好升阶；密码、权限、余额、上限各自拒绝；重提、并发、交班、锁的先后。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import type { CheckoutDetail } from '@shared/checkout';
import type { CheckoutPrint } from '@shared/print';
import { DEDUCTION_RULES } from '@shared/deduction';
import { shiftDate } from '@shared/labels';
import { splitInOrder } from '@shared/leave-wallet';
import { fundsOf, splitWallet } from '@shared/wallet-lots';
import type { TeamLeavePlan } from '@shared/group-reception';
import { previewPayable } from '@shared/checkout-payable';
import type { Actor, Deps } from '../src/server/lib/context';
import { runInStore } from '../src/server/lib/store-context';
import { upsertSetting } from '../src/server/lib/store-settings';
import { expireMemberBonus } from '../src/server/modules/bonus';
import { customerOverview, customerSettlements } from '../src/server/modules/customer/reads';
import { checkout } from '../src/server/modules/frontdesk/checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { voidCheckout } from '../src/server/modules/frontdesk/checkout-void';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { mergeCheck } from '../src/server/modules/member-admin';
import { computeSettlement } from '../src/server/modules/settlement';
import { storeSettlement } from '../src/server/modules/stores';
import { previewLots, walletLotChecks } from '../src/server/modules/wallet-lots';
import { getMember } from '../src/server/modules/members';
import { consumeForDeposit, recharge } from '../src/server/modules/wallet';
import { api, PASSWORD, setRule } from './helpers';
import { test } from './steps';
import { errorCode, memberDiscounts, offsetsOf, teamLeaveKit, type Pay, type TeamLeaveKit } from './team-leave-kit';

const DAY = 86_400_000;
let k: TeamLeaveKit;
let d: Awaited<ReturnType<typeof memberDiscounts>>;
let lots: boolean;
let deps: Deps;
let owner: Actor;
let clerk: Actor;
let accountId = 0;
/** 免票：金额只看挂的几样，算例好核对 */
let freeTicket = 0;
/** 不在团里的散客用的手牌 */
let walkIns = 0;
const walkIn = () => `X${String(++walkIns).padStart(3, '0')}`;
const team = (size: number, extra: Parameters<TeamLeaveKit['team']>[1] = {}) => k.team(size, { ticketTypeId: freeTicket, ...extra });

const setting = (key: string, value: unknown) => k.ctx.sql.begin((tx) => upsertSetting(tx, key, value, k.ctx.ownerId));
const enableLots = (on: boolean) => setting('wallet_lots_from', on ? '2020-01-01' : null);
/** 充值（自定义赠金，照历史单补，不受最低限制）；days：几天前 */
const topUp = async (memberId: number, paid: number, bonus = 0, days = 5) => {
  await recharge(
    deps,
    { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: paid, bonusAmount: bonus, paymentMethod: 'wechat', paymentConfirmed: true },
    { actor: owner, at: new Date(Date.now() - days * DAY) },
    { history: true },
  );
};
/** 一位会员，按给的几笔充值（先充的在前） */
let people = 0;
const member = async (...tops: [number, number][]) => {
  const id = await d.member(`刷卡团员${++people}`);
  for (const [i, [paid, bonus]] of tops.entries()) await topUp(id, paid, bonus, 9 - i);
  return id;
};
/** 在别处花掉（先离场、还没一起结账的会员在工作台扣不了款，直接走钱包记账） */
const spend = (memberId: number, amount: number) =>
  k.ctx.sql.begin(async (tx) => {
    const m = await getMember(tx, memberId);
    const r = splitInOrder([amount], fundsOf({ ...m, lots: await previewLots(tx, k.ctx.config.timezone, memberId) }), 'principal_first');
    if (!r.ok) throw new Error('余额不够');
    const expectedSplit = { principal: r.principal, bonus: r.bonus };
    await consumeForDeposit(tx, deps, { memberId, amount, expectedSplit, issueDepositNo: async () => '别处', tagCode: '别处', businessDate: k.today, ctx: { actor: owner }, at: new Date() });
  });
/** 会员账上的全部：余额、单据与流水、批次变动的条数，各批与赠金批次剩多少 */
const account = async (memberId: number) => {
  const [r] = await k.ctx.sql<{ principal: number; bonus: number; consumptions: number; reversals: number; ledger: number; lotMoves: number; bonusMoves: number; lots: unknown; bonusLots: unknown }[]>`
    SELECT m.principal_balance::int AS principal, m.bonus_balance::int AS bonus,
           (SELECT count(*)::int FROM consumptions WHERE member_id = m.id) AS consumptions,
           (SELECT count(*)::int FROM reversals WHERE member_id = m.id) AS reversals,
           (SELECT count(*)::int FROM ledger_entries WHERE member_id = m.id) AS ledger,
           (SELECT count(*)::int FROM wallet_lot_moves w JOIN wallet_lots l ON l.id = w.lot_id WHERE l.member_id = m.id) AS lot_moves,
           (SELECT count(*)::int FROM bonus_lot_moves w JOIN bonus_lots l ON l.id = w.lot_id WHERE l.member_id = m.id) AS bonus_moves,
           (SELECT coalesce(json_agg(json_build_array(l.principal_left, l.bonus_used) ORDER BY l.occurred_at, l.id), '[]'::json) FROM wallet_lots l WHERE l.member_id = m.id) AS lots,
           (SELECT coalesce(json_agg(l.remaining ORDER BY l.id), '[]'::json) FROM bonus_lots l WHERE l.member_id = m.id) AS bonus_lots
    FROM members m WHERE m.id = ${memberId}`;
  return r!;
};
const money = async (memberId: number) => {
  const a = await account(memberId);
  return [a.principal, a.bonus];
};
const deposits = (visitId: number) =>
  k.ctx.sql<
    {
      id: number;
      depositNo: string;
      method: string;
      amount: number;
      status: string;
      carried: boolean;
      memberId: number | null;
      consumptionId: number | null;
      roundOff: number;
      refundKind: string | null;
      reversalId: number | null;
      checkoutId: number | null;
    }[]
  >`
    SELECT id::int AS id, deposit_no, method, amount::int AS amount, status, carried, member_id::int AS member_id, consumption_id::int AS consumption_id, round_off::int AS round_off, refund_kind,
           refund_reversal_id::int AS reversal_id, checkout_id::int AS checkout_id
    FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const consumption = async (id: number) =>
  (
    await k.ctx.sql<{ memberId: number; total: number; principal: number; bonus: number; saved: number; status: string; checkoutId: number | null; note: string; line: string }[]>`
      SELECT c.member_id::int AS member_id, c.total_amount::int AS total, c.principal_amount::int AS principal, c.bonus_amount::int AS bonus, c.discount_saved::int AS saved, c.status, c.checkout_id::int AS checkout_id,
             c.note, (SELECT string_agg(l.name, '、') FROM consumption_lines l WHERE l.consumption_id = c.id) AS line
      FROM consumptions c WHERE c.id = ${id}`
  )[0]!;
/** 刷这位会员的卡付这么多（扣款构成在 pay 里照页面算） */
const card = (memberId: number, amount: number, extra: object = {}): Pay => ({ method: 'wallet', memberId, amount, ...extra });
const cash = (amount: number): Pay => ({ method: 'cash', amount, ref: '' });
/** 照页面发的办离场：扣款构成按结账核对的余额算 */
const pay = async (p: TeamLeavePlan, pays: Pay[], cookie = k.duty, key = randomUUID()) => k.leave(p, await k.withSplits(p, pays), cookie, key);
/** 刷卡离场，一定要成；不写付多少就是这几张要收的全部 */
const leaveByCard = async (ids: number[], memberId: number, others: Pay[] = []) => {
  const p = await k.plan(ids);
  expect(p.blockers).toEqual([]);
  const r = await pay(p, [card(memberId, p.collect! - others.reduce((n, x) => n + x.amount, 0)), ...others]);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return p;
};
/** 反结账；收过现金的才要选退款钱箱 */
const voidIt = async (id: number) => {
  const [c] = await k.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM checkout_payments WHERE checkout_id = ${id} AND method = 'cash'`;
  const r = await api(k.app, k.duty, 'POST', `/api/frontdesk/checkouts/${id}/void`, { reason: '收错了重结', ...(c!.n ? { refundShiftId: (await k.shift()).id } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 前台自检、今天的日结、储值批次自检全过 */
const booksOk = async () => {
  await k.booksOk();
  for (const c of await walletLotChecks(k.ctx.sql)) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
const rules = async (patch: object) => {
  const r = await api(k.app, k.ctx.owner, 'PUT', '/api/frontdesk/rules', patch);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 服务费 10%、抹零到元（算例的底数）；一步用完关掉 */
const withFee = async (run: () => Promise<void>) => {
  await rules({ serviceFeeBp: 1000, roundOff: 'jiao' });
  try {
    await run();
  } finally {
    await rules({ serviceFeeBp: 0, roundOff: 'none' });
  }
};
const discountOn = async (run: () => Promise<void>) => {
  await d.set('bill', 90);
  try {
    await run();
  } finally {
    await d.pause('bill');
  }
};
/** 让这位会员的赠金都到期（批次的到期日平时不能改，关掉保护触发器改），卡里剩下的照每分钟的任务作废 */
const expireBonus = async (memberId: number) => {
  await k.ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE bonus_lots DISABLE TRIGGER USER`;
    await tx`UPDATE bonus_lots SET expires_at = now() - interval '1 minute' WHERE member_id = ${memberId}`;
    await tx`ALTER TABLE bonus_lots ENABLE TRIGGER USER`;
  });
  await expireMemberBonus(deps, memberId);
};
/** 设消费密码 */
const setPin = async (memberId: number, pin: string, oldPin?: string) => {
  const r = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/members/${memberId}/pay-pin`, { clientKey: randomUUID(), pin, pinAgain: pin, ...(oldPin ? { oldPin } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const pinFailures = async (memberId: number) => (await k.ctx.sql<{ n: number }[]>`SELECT coalesce(sum(failures), 0)::int AS n FROM member_pin_failures WHERE member_id = ${memberId}`)[0]!.n;
/** 工作台的请求照旧走接口；拒绝时没离场、余额不动、没有预付行 */
const refused = async (r: { status: number; body: unknown }, want: [number, string], ids: number[], memberId: number, before: unknown) => {
  expect([r.status, errorCode(r)], JSON.stringify(r.body)).toEqual(want);
  for (const id of ids) {
    expect(await k.leftAt(id)).toBeNull();
    expect((await deposits(id)).filter((x) => x.status === 'held' && x.carried)).toEqual([]);
  }
  expect(await account(memberId)).toEqual(before);
};

for (const s of [
  { name: '储值按批扣款没启用', on: false },
  { name: '储值按批扣款已启用', on: true },
]) {
  describe(s.name, () => {
    beforeAll(async () => {
      lots = s.on;
      people = s.on ? 500 : 0;
      k = await teamLeaveKit({ prefix: 'W', packageCode: 'CARD' });
      d = await memberDiscounts(k);
      deps = { sql: k.ctx.sql, config: k.ctx.config } as Deps;
      const actor = (id: number, role: 'owner' | 'clerk'): Actor => ({ id, username: role, displayName: role, role, duties: [], mustChangePassword: false });
      owner = actor(k.ctx.ownerId, 'owner');
      clerk = actor(k.ctx.clerkId, 'clerk');
      // 充值当日的储值额度单独有一步测，别的步骤不受它影响
      expect((await api(k.app, k.ctx.owner, 'PUT', '/api/settings', { rechargeSpendPct: null, requireOpenShift: false })).status).toBe(200);
      await enableLots(s.on);
      walkIns = 0;
      expect((await api(k.app, k.ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'X', from: 1, to: 99, width: 3, zone: 'male' })).status).toBe(200);
      const acc = await api<{ id: number; code: string }[]>(k.app, k.ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'CARD', name: '挂账单位', creditLimitCents: null });
      accountId = acc.body.find((a) => a.code === 'CARD')!.id;
      const types = (await api<{ id: number; price12h: number; price24h: number }[]>(k.app, k.ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body;
      freeTicket = types.find((x) => x.price12h === 0 && x.price24h === 0)!.id;
    }, 90_000);
    afterAll(async () => k?.ctx.close());

    test('算例逐笔核对到分：离场扣一次，最后一起结账一行储值账都不写，反结账原卡原批退回', async ({ step }) => {
      let ids: number[] = [];
      let jia = 0;
      let before: Awaited<ReturnType<typeof account>>;
      let left: Awaited<ReturnType<typeof account>>;
      let xf = 0;
      let done: { id: number } = { id: 0 };
      await step('离场：果盘 ¥88 九折、服务费 10%、抹到元收 ¥87；写一张消费单，享受折扣 8.80，押着的预付带转记', () =>
        discountOn(() =>
          withFee(async () => {
            jia = await member([5000, 2000], [20000, 4000]);
            const t = await team(2, { members: { 1: jia } });
            ids = t.ids;
            await k.post(ids[1]!, k.tea);
            before = await account(jia);
            expect([before.principal, before.bonus]).toEqual([25000, 6000]);
            const p = await leaveByCard([ids[1]!], jia);
            expect([p.selfAmount, p.memberDiscountAmount, p.needPrepay, p.roundOff, p.collect]).toEqual([9592, 880, 8712, 12, 8700]);
            left = await account(jia);
            // 分批的先花完最早那一批（50.00 + 20.00）再动第二批；没分的按总额先扣本金
            expect([left.principal, left.bonus]).toEqual(lots ? [18300, 4000] : [16300, 6000]);
            expect([left.consumptions - before.consumptions, left.reversals, left.ledger - before.ledger]).toEqual([1, 0, 1]);
            expect(left.lotMoves - before.lotMoves).toBe(lots ? 2 : 0);
            expect(left.bonusMoves - before.bonusMoves).toBe(lots ? 1 : 0);
            const [x] = await deposits(ids[1]!);
            expect(x).toMatchObject({ method: 'wallet', amount: 8700, status: 'held', carried: true, memberId: jia, roundOff: 12 });
            xf = x!.consumptionId!;
            expect(await consumption(xf)).toMatchObject({
              memberId: jia,
              total: 8700,
              principal: lots ? 6700 : 8700,
              bonus: lots ? 2000 : 0,
              saved: 880,
              status: 'completed',
              checkoutId: null,
              line: `团员结账 ${x!.depositNo}`,
              note: `手牌 ${t.codes[1]} 团员结账 ${x!.depositNo}（团队一起结账时转到结账单）`,
            });
            await booksOk();
          }),
        ),
      );
      await step('最后一起结账：应收 150.92，会员储值 87.00 指着离场那张消费单、主手牌现金 55.00；余额、单据、流水、批次变动一行都不多', () =>
        withFee(async () => {
          const r = await k.settle(ids);
          expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
          done = r.res.body as CheckoutDetail;
          const c = r.res.body as CheckoutDetail;
          expect([c.totalAmount, r.payable, r.cash]).toEqual([15092, 14200, 5500]);
          const [x] = await deposits(ids[1]!);
          const wallet = c.payments.filter((y) => y.method === 'wallet');
          expect(wallet).toMatchObject([{ amount: 8700, memberId: jia, ref: `预付 ${x!.depositNo} 抵扣`, consumption: { id: xf, status: 'completed' } }]);
          expect(c.payments.filter((y) => y.method === 'line_discount').map((y) => y.amount)).toEqual([892]);
          expect(x).toMatchObject({ status: 'refunded', refundKind: 'checkout', reversalId: null, checkoutId: c.id });
          expect(await account(jia)).toEqual(left);
          expect(c.prepaid?.map((y) => y.depositNo)).toEqual([x!.depositNo]);
          await booksOk();
          const bridge = (await k.settlement()).checks.find((y) => y.key === 'wallet_bridge')!;
          expect(bridge.detail).toContain('离场时已扣、当天转来 ¥87.00');
          // 团员的卡余额不印在主手牌的小票上（离场那一刻的数，早就过时了，也不该给别人看）
          const print = (await api<CheckoutPrint>(k.app, k.ctx.clerk, 'GET', `/api/print/checkouts/${c.id}`)).body;
          expect(print.payments.find((y) => y.method === 'wallet')!.balance).toBeNull();
        }),
      );
      await step('反结账：余额与各批回到离场前；重结时预付不回来，要再刷卡就按普通结账收、写新的消费单', () =>
        withFee(async () => {
          await voidIt(done.id);
          const back = await account(jia);
          expect([back.principal, back.bonus, back.bonusLots]).toEqual([before.principal, before.bonus, before.bonusLots]);
          if (lots)
            expect(back.lots).toEqual([
              [5000, 0],
              [20000, 0],
            ]);
          expect(back.reversals).toBe(1);
          expect((await consumption(xf)).status).toBe('reversed');
          await booksOk();
          const p = await k.preview(ids);
          expect(offsetsOf(p.deposits ?? [])).toEqual([]);
          const again = await k.settle(ids, { change: () => [card(jia, 8700, { expectedSplit: lots ? { principal: 6700, bonus: 2000 } : { principal: 8700, bonus: 0 } })] });
          expect(again.res.status, JSON.stringify(again.res.body)).toBe(200);
          expect([again.payable, again.cash]).toEqual([14200, 5500]);
          expect(await money(jia)).toEqual([left.principal, left.bonus]);
          const w = (again.res.body as CheckoutDetail).payments.find((y) => y.method === 'wallet')!;
          expect(w.consumption!.id).not.toBe(xf);
          expect((await consumption(w.consumption!.id)).checkoutId).toBe((again.res.body as CheckoutDetail).id);
          await booksOk();
        }),
      );
    });

    test('一张卡付几张、几种方式合着付', async ({ step }) => {
      await step('一张卡付自己与朋友两张：两笔预付、两张消费单，合计就是核对的扣款构成；享受折扣只记在会员那张', () =>
        discountOn(() =>
          withFee(async () => {
            const jia = await member([5000, 2000], [20000, 4000]);
            const { ids } = await team(3, { members: { 1: jia } });
            const p = await leaveByCard([ids[1]!, ids[2]!], jia);
            expect([p.pays, p.roundOffs, p.collect]).toEqual([[8712, 9680], [0, 92], 18300]);
            const [a] = await deposits(ids[1]!);
            const [b] = await deposits(ids[2]!);
            expect([a!.amount, b!.amount, a!.memberId, b!.memberId]).toEqual([8712, 9588, jia, jia]);
            const [ka, kb] = [await consumption(a!.consumptionId!), await consumption(b!.consumptionId!)];
            expect([ka.saved, kb.saved]).toEqual([880, 0]);
            expect([ka.principal, ka.bonus, kb.principal, kb.bonus]).toEqual(lots ? [6712, 2000, 9588, 0] : [8712, 0, 9588, 0]);
            const left = await account(jia);
            expect([left.principal, left.bonus]).toEqual(lots ? [8700, 4000] : [6700, 6000]);
            const r = await k.settle(ids);
            expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
            expect(await account(jia)).toEqual(left);
            expect((r.res.body as CheckoutDetail).payments.filter((x) => x.method === 'wallet').map((x) => x.amount)).toEqual([8712, 9588]);
            await booksOk();
            await voidIt((r.res.body as CheckoutDetail).id);
            expect(await money(jia)).toEqual([25000, 6000]);
            await booksOk();
          }),
        ),
      );
      await step('三种扣款顺序：一张卡付三张，每张的构成与页面逐张算的一样，合计对得上；反结账各批回原数', async () => {
        const odd = await k.newItem('零头小吃', 1);
        for (const rule of DEDUCTION_RULES) {
          await setRule(k.ctx, rule);
          const jia = await member([3333, 1777], [9999, 4321]);
          const { ids } = await team(4, { members: { 1: jia }, fruitFor: [1] });
          for (const [i, q] of [
            [2, 1],
            [3, 7],
          ] as const)
            await k.post(ids[i]!, odd, q);
          const p = await k.plan(ids.slice(1));
          expect(p.collect).toBe(8808);
          const before = await account(jia);
          const pays = await k.withSplits(p, [card(jia, 8808)], rule);
          const r = await k.leave(p, pays, k.duty);
          expect(r.status, `${rule} ${JSON.stringify(r.body)}`).toBe(200);
          const ks = await Promise.all(ids.slice(1).map(async (id) => consumption((await deposits(id))[0]!.consumptionId!)));
          expect(ks.map((x) => x.total)).toEqual([8800, 1, 7]);
          const want = pays[0]!.expectedSplit as { principal: number; bonus: number };
          expect([ks.reduce((n, x) => n + x.principal, 0), ks.reduce((n, x) => n + x.bonus, 0)]).toEqual([want.principal, want.bonus]);
          expect(await money(jia)).toEqual([before.principal - want.principal, before.bonus - want.bonus]);
          const c = await k.settle(ids);
          expect(c.res.status, JSON.stringify(c.res.body)).toBe(200);
          await voidIt((c.res.body as CheckoutDetail).id);
          const back = await account(jia);
          expect([back.principal, back.bonus, back.bonusLots]).toEqual([before.principal, before.bonus, before.bonusLots]);
          await booksOk();
        }
        await setRule(k.ctx, 'principal_first');
      });
      await step('按比例扣、本金赠金各 1 元，两张各收 1 分：整笔算会扣 1 分赠金，逐张算一分赠金都不扣——以逐张的为准', async () => {
        await setRule(k.ctx, 'proportional');
        const penny = await k.newItem('一分钱', 1);
        const jia = await member([100, 100]);
        const { ids } = await team(3, { members: { 1: jia }, fruitFor: [] });
        for (const id of ids.slice(1)) await k.post(id, penny);
        const p = await k.plan(ids.slice(1));
        const whole = await k.leave(p, [card(jia, 2, { expectedSplit: { principal: 1, bonus: 1 } })], k.duty);
        expect([whole.status, errorCode(whole)]).toEqual([409, 'SPLIT_CHANGED']);
        const r = await k.leave(p, [card(jia, 2, { expectedSplit: { principal: 2, bonus: 0 } })], k.duty);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(await money(jia)).toEqual([98, 100]);
        await setRule(k.ctx, 'principal_first');
      });
      await step('会员卡、挂账、港元合着付两张，两位会员各刷各的：最后各照原来的方式转，余额不再动', async () => {
        await rules({ hkdRatePpm: 920_000 });
        const [jia, yi] = [await member([5000, 0]), await member([4000, 500])];
        const { ids } = await team(4, { members: { 1: jia, 2: yi } });
        const p = await k.plan([ids[1]!, ids[2]!]);
        const r = await pay(p, [
          card(jia, 5000),
          { method: 'on_account', accountId, signer: '张会计', amount: 3000 },
          card(yi, 4500),
          { method: 'cash', amount: 5100, ref: '', hkd: { tendered: 10000, ratePpm: 920_000 } },
        ]);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect((await deposits(ids[1]!)).map((x) => [x.method, x.amount, x.memberId])).toEqual([
          ['wallet', 5000, jia],
          ['on_account', 3000, null],
          ['wallet', 800, yi],
        ]);
        expect((await deposits(ids[2]!)).map((x) => [x.method, x.amount, x.memberId])).toEqual([
          ['wallet', 3700, yi],
          ['cash', 5100, null],
        ]);
        expect([await money(jia), await money(yi)]).toEqual([
          [0, 0],
          [0, 0],
        ]);
        const before = [await account(jia), await account(yi)];
        const c = await k.settle(ids, { cookie: k.duty });
        expect(c.res.status, JSON.stringify(c.res.body)).toBe(200);
        const by = (m: string) => (c.res.body as CheckoutDetail).payments.filter((x) => x.method === m).reduce((n, x) => n + x.amount, 0);
        expect([by('wallet'), by('on_account'), by('cash')]).toEqual([9500, 3000, 5100 + c.cash]);
        expect([await account(jia), await account(yi)]).toEqual(before);
        await booksOk();
      });
    });

    test('离场以后会员怎么变都不拦整团结账；漏带、换人、免掉', async ({ step }) => {
      await step('停用、改了消费密码、余额花光、扣用的赠金到期、当天额度用完：一起结账都是 200，余额一分不动', async () => {
        const cases: [string, (m: number) => Promise<unknown>][] = [
          ['停用', (m) => k.ctx.sql`UPDATE members SET status = 'frozen' WHERE id = ${m}`],
          ['改密码', (m) => setPin(m, '314159')],
          [
            '花光',
            async (m) =>
              spend(
                m,
                (await money(m)).reduce((a, b) => a + b, 0),
              ),
          ],
          ['赠金到期', (m) => expireBonus(m)],
          ['当天额度', async (m) => (await setting('recharge_spend_pct', 1), topUp(m, 100, 0, 0))],
        ];
        for (const [name, change] of cases) {
          const m = await member([5000, 2000], [20000, 4000]);
          const { ids } = await team(2, { members: { 1: m } });
          await leaveByCard([ids[1]!], m);
          await change(m);
          const now = await account(m);
          const r = await k.settle(ids);
          expect(r.res.status, `${name} ${JSON.stringify(r.res.body)}`).toBe(200);
          expect(await account(m), name).toEqual(now);
          await booksOk();
          if (name === '赠金到期') {
            // 反结账退回来的赠金已经到期：随即作废，本金照退
            await voidIt((r.res.body as CheckoutDetail).id);
            const b = await account(m);
            expect([b.principal, b.bonus]).toEqual([25000, 0]);
            await booksOk();
          }
          await setting('recharge_spend_pct', null);
        }
      });
      await step('漏带、只抵一部分、换了会员、编号不对：各自拒绝，什么都不动', async () => {
        const m = await member([20000, 3000]);
        const other = await member([20000, 0]);
        const { ids, codes } = await team(3, { members: { 1: m, 2: other } });
        await leaveByCard([ids[1]!], m);
        const [x] = await deposits(ids[1]!);
        const state = [await account(m), await account(other)];
        const same = async () => {
          expect([await account(m), await account(other)]).toEqual(state);
          expect((await deposits(ids[1]!))[0]).toMatchObject({ status: 'held', carried: true });
        };
        const lost = await k.settle(ids, { change: () => [] });
        expect([lost.res.status, errorCode(lost.res)]).toEqual([409, 'DEPOSIT_CARRY_REQUIRED']);
        const text = JSON.stringify(lost.res.body);
        for (const want of [codes[1]!, '刷卡团员', '¥88.00', x!.depositNo]) expect(text).toContain(want);
        await same();
        for (const [change, code] of [
          [(r: Pay[]) => r.map((y) => ({ ...y, amount: 8700 })), 'DEPOSIT_CHANGED'],
          [(r: Pay[]) => r.map((y) => ({ ...y, memberId: other })), 'DEPOSIT_CHANGED'],
          [(r: Pay[]) => r.map((y) => ({ ...y, depositNo: 'YJ20260101-9999' })), 'DEPOSIT_CHANGED'],
        ] as const) {
          const r = await k.settle(ids, { change });
          expect(errorCode(r.res), JSON.stringify(r.res.body)).toBe(code);
          await same();
        }
      });
      await step('整单免掉：整笔退回原卡、原批，写一张撤销单；余额回到离场前', async () => {
        const m = await member([5000, 2000], [20000, 4000]);
        const { ids } = await team(2, { members: { 1: m } });
        await k.post(ids[1]!, k.tea);
        const before = await account(m);
        await leaveByCard([ids[1]!], m);
        const p = await k.preview(ids);
        const all = previewPayable(p).payable;
        const free = await k.settle(ids, { change: () => [{ method: 'discount', amount: all, grantId: '' }] });
        expect(free.res.status).toBe(400); // 没授权
        const grantId = await k.grant(ids, all, '整单免掉');
        const r = await k.settle(ids, { change: () => [{ method: 'discount', amount: all, grantId }] });
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        const back = await account(m);
        expect([back.principal, back.bonus, back.bonusLots, back.reversals]).toEqual([before.principal, before.bonus, before.bonusLots, 1]);
        if (lots)
          expect(back.lots).toEqual([
            [5000, 0],
            [20000, 0],
          ]);
        const [x] = await deposits(ids[1]!);
        expect(x).toMatchObject({ status: 'refunded', refundKind: 'checkout' });
        expect(x!.reversalId).not.toBeNull();
        expect((await consumption(x!.consumptionId!)).status).toBe('reversed');
        expect((r.res.body as CheckoutDetail).payments.some((y) => y.method === 'wallet')).toBe(false);
        await booksOk();
      });
      await step('减到只剩 ¥80、不够抵这一笔 ¥88：整笔退回，主手牌付 ¥80；带着抵扣行的收多了、拒绝', async () => {
        const m = await member([20000, 0]);
        const { ids } = await team(2, { members: { 1: m } });
        await k.post(ids[1]!, k.tea);
        await leaveByCard([ids[1]!], m);
        const all = previewPayable(await k.preview(ids)).payable;
        const off = all - 8000;
        const grantId = await k.grant(ids, off, '减到剩八十');
        const reduce: Pay = { method: 'discount', amount: off, grantId };
        const r = await k.settle(ids, { change: () => [reduce] });
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        expect(r.cash).toBe(8000);
        expect(await money(m)).toEqual([20000, 0]);
        await booksOk();
      });
      await step('减到只剩 ¥80、剩下的还刷他这张卡：按页面看到的余额扣 ¥80，离场时扣的 ¥88 整笔退回；合起来只扣了 ¥80', async () => {
        const m = await member([5000, 2000], [20000, 4000]);
        const { ids } = await team(2, { members: { 1: m } });
        await k.post(ids[1]!, k.tea);
        await leaveByCard([ids[1]!], m);
        await setRule(k.ctx, 'proportional'); // 退回以前、以后按比例扣出来的构成不一样
        const p = await k.preview(ids);
        const off = previewPayable(p).payable - 8000;
        const grantId = await k.grant(ids, off, '减到剩八十');
        const s = splitWallet(8000, fundsOf(p.members.find((x) => x.id === m)!), 'proportional');
        if (!s.ok) throw new Error('余额不够');
        const again = card(m, 8000, { expectedSplit: { principal: s.principal, bonus: s.bonus } });
        const r = await k.settle(ids, { change: () => [{ method: 'discount', amount: off, grantId }, again] });
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        expect(r.cash).toBe(0);
        expect(await money(m)).toEqual([25000 - s.principal, 6000 - s.bonus]);
        expect((await deposits(ids[1]!))[0]).toMatchObject({ status: 'refunded', refundKind: 'checkout' });
        await booksOk();
        await voidIt((r.res.body as CheckoutDetail).id);
        expect(await money(m)).toEqual([25000, 6000]);
        await setRule(k.ctx, 'principal_first');
      });
      await step('两笔只够抵一笔：带了的那笔转，没带的整笔退回', async () => {
        const [a, b] = [await member([20000, 0]), await member([20000, 0])];
        const { ids } = await team(3, { members: { 1: a, 2: b } });
        await k.post(ids[2]!, k.tea);
        for (const [i, m] of [
          [1, a],
          [2, b],
        ] as const)
          await leaveByCard([ids[i]!], m);
        const all = previewPayable(await k.preview(ids)).payable;
        const grantId = await k.grant(ids, all - 10000, '减到剩一百');
        const r = await k.settle(ids, { change: (rows) => [{ method: 'discount', amount: all - 10000, grantId }, rows[0]!] });
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        expect([await money(a), await money(b)]).toEqual([
          [11200, 0],
          [20000, 0],
        ]);
        expect((await deposits(ids[1]!))[0]!.reversalId).toBeNull();
        expect((await deposits(ids[2]!))[0]!.reversalId).not.toBeNull();
        await booksOk();
      });
    });

    test('外出押过储值、升阶', async ({ step }) => {
      await step('外出时储值押过 ¥60，回来刷卡离场：同一笔先退回原卡再扣，只占一次；改用现金付的照旧留到最后退', async () => {
        const hold = async (visitId: number, amount: number) => {
          const r = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, {
            clientKey: randomUUID(),
            amount,
            method: 'wallet',
            reason: '外出留牌',
            kind: 'current_bill_prepay',
            expectedSplit: { principal: amount, bonus: 0 },
          });
          expect(r.status, JSON.stringify(r.body)).toBe(200);
        };
        // 余额只有 ¥88：不先退就扣不出来
        const m = await member([8800, 0]);
        const { ids } = await team(3, { members: { 1: m } });
        await hold(ids[1]!, 6000);
        expect(await money(m)).toEqual([2800, 0]);
        await leaveByCard([ids[1]!], m);
        expect(await money(m)).toEqual([0, 0]);
        const list = await deposits(ids[1]!);
        expect(list.map((x) => [x.amount, x.status, x.carried, x.refundKind])).toEqual([
          [6000, 'refunded', false, 'manual'],
          [8800, 'held', true, null],
        ]);
        await booksOk();
        // 改用现金：储值那笔照旧押着，最后一起结账时退回
        const n = await member([8800, 0]);
        const t = await team(2, { members: { 1: n } });
        await hold(t.ids[1]!, 6000);
        const p = await k.plan([t.ids[1]!]);
        expect((await k.leave(p, [cash(8800)])).status).toBe(200);
        expect(await money(n)).toEqual([2800, 0]);
        const r = await k.settle(t.ids);
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        expect(await money(n)).toEqual([8800, 0]);
        const all = await k.settle(ids);
        expect(all.res.status, JSON.stringify(all.res.body)).toBe(200);
        expect(await money(m)).toEqual([0, 0]);
        await booksOk();
      });
      await step('两位都押过储值、只刷其中一位的卡付两张：只先退这一位的，另一位的照旧押着，最后一起结账时退回', async () => {
        const [m, n] = [await member([20000, 0]), await member([9000, 0])];
        const { ids } = await team(3, { members: { 1: m, 2: n } });
        for (const id of [ids[1]!, ids[2]!]) {
          const r = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/deposits`, {
            clientKey: randomUUID(),
            amount: 5000,
            method: 'wallet',
            reason: '外出留牌',
            kind: 'current_bill_prepay',
            expectedSplit: { principal: 5000, bonus: 0 },
          });
          expect(r.status, JSON.stringify(r.body)).toBe(200);
        }
        await leaveByCard([ids[1]!, ids[2]!], m);
        expect([await money(m), await money(n)]).toEqual([
          [2400, 0],
          [4000, 0],
        ]);
        expect((await deposits(ids[2]!)).map((x) => [x.memberId, x.status, x.carried])).toEqual([
          [n, 'held', false],
          [m, 'held', true],
        ]);
        const r = await k.settle(ids);
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        expect([await money(m), await money(n)]).toEqual([
          [2400, 0],
          [9000, 0],
        ]);
        await booksOk();
      });
      await step('等协议单位那把锁的时候发布了更省的折扣：扣钱以前就回滚，卡里的钱没动、没离场；一张、几张都一样', async () => {
        await d.set('bill', 90);
        for (const n of [1, 2]) {
          const m = await member([20000, 0]);
          const { ids } = await team(4, { members: { 1: m } });
          const going = ids.slice(1, 1 + n);
          const p = await k.plan(going);
          const before = await account(m);
          const pays = await k.withSplits(p, [card(m, p.collect! - 1000), { method: 'on_account', accountId, signer: '张会计', amount: 1000 }]);
          const release = await k.hold((tx) => tx`SELECT id FROM ar_accounts WHERE id = ${accountId} FOR UPDATE`);
          const going1 = k.leave(p, pays, k.duty);
          await k
            .waitForLockWaiters(1)
            .then(() => d.setAs('ticket', 'bill', 70))
            .finally(release);
          await refused(await going1, [409, 'TEAM_SPLIT_CHANGED'], going, m, before);
          await d.pause('ticket');
        }
        await d.pause('bill');
      });
      await step('这一笔刚好让会员升到享阶、享阶折扣更大：离场成功，收的是扣钱以前算的那个数，最后也照它；登记的券照离场时抵的数', async () => {
        const b = await d.find('bill');
        const set = async (tierQuantities: object[]) => {
          const now = await d.find('bill');
          const r = await api(k.app, k.ctx.owner, 'PUT', `/api/benefits/${b.id}`, { ...now, expectedVersion: now.version, tierQuantities });
          expect(r.status, JSON.stringify(r.body)).toBe(200);
        };
        await d.set('bill', 90);
        await set([{ grade: 1, tier: 1, quantity: 50 }]);
        const m = await member();
        await d.raise(m, 5000); // 云涧：周期消费满 1,500 升享阶
        await spend(m, 100000); // 这个周期先花过 ¥1,000，这一笔 ¥684 正好过线
        const { ids } = await team(2, { members: { 1: m }, fruitFor: [] });
        await k.post(ids[1]!, k.fruit, 20); // ¥1,760，九折 ¥1,584；升阶以后是五折 ¥880，¥900 的券就只抵得了 ¥880
        const coupon = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[1]}/group-buys`, {
          clientKey: randomUUID(),
          platform: 'meituan',
          dealName: '通用券',
          code: 'CARDUP000001',
          faceCents: 90000,
        });
        expect(coupon.status, JSON.stringify(coupon.body)).toBe(200);
        const tier = async () => (await k.ctx.sql<{ tier: number | null }[]>`SELECT tier FROM members WHERE id = ${m}`)[0]!.tier;
        expect(await tier()).toBe(0);
        const p = await leaveByCard([ids[1]!], m);
        expect([p.memberDiscountAmount, p.groupBuyAmount, p.collect]).toEqual([17600, 90000, 68400]);
        expect(await tier()).toBe(1);
        const [x] = await deposits(ids[1]!);
        expect(await consumption(x!.consumptionId!)).toMatchObject({ total: 68400, saved: Math.floor((17600 * 68400) / 158400) });
        expect(await k.ctx.sql`SELECT leave_cents::int AS n FROM visit_group_buys WHERE visit_id = ${ids[1]!}`).toEqual([{ n: 90000 }]);
        const r = await k.settle(ids);
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        expect([r.payable, r.cash]).toEqual([68400, 0]);
        await d.pause('bill');
        await booksOk();
      });
      await step('升阶以后的折扣反而少（权益配成这样）：一张走、和朋友两张一起走都离得了场，照扣钱以前的折扣', async () => {
        await d.set('bill', 80);
        const now = await d.find('bill');
        const set = await api(k.app, k.ctx.owner, 'PUT', `/api/benefits/${now.id}`, { ...now, expectedVersion: now.version, tierQuantities: [{ grade: 1, tier: 1, quantity: 95 }] });
        expect(set.status, JSON.stringify(set.body)).toBe(200);
        for (const together of [false, true]) {
          const m = await member();
          await d.raise(m, 5000);
          await spend(m, 100000); // 再花 ¥500 就升享阶
          const { ids } = await team(3, { members: { 1: m }, fruitFor: [2] });
          await k.post(ids[1]!, k.fruit, 10);
          const p = await leaveByCard(together ? [ids[1]!, ids[2]!] : [ids[1]!], m);
          expect([p.memberDiscountAmount, p.collect]).toEqual([17600, together ? 79200 : 70400]);
          expect(await k.leftAt(ids[1]!)).not.toBeNull();
          const r = await k.settle(ids);
          expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
          expect(r.cash).toBe(together ? 0 : 8800);
        }
        await d.pause('bill');
        await booksOk();
      });
    });

    test('拒绝的几种；重提与并发', async ({ step }) => {
      await step('不在这几张牌上的卡、没权限、余额不够、停用、单笔上限、当天额度、构成对不上、负责人的定金、同一张卡写两笔：没离场、余额不动、没有预付', async () => {
        const m = await member([10000, 0]);
        const outsider = await member([50000, 0]);
        const { ids } = await team(4, { members: { 1: m, 3: outsider } });
        const before = await account(m);
        const p = await k.plan([ids[1]!]);
        const two = await k.plan([ids[1]!, ids[2]!]);
        const split = (n: number) => ({ expectedSplit: { principal: n, bonus: 0 } });
        const out = (r: { status: number; body: unknown }, want: [number, string]) => refused(r, want, ids, m, before);
        await out(await k.leave(p, [card(outsider, 8800, split(8800))], k.duty), [422, 'WALLET_MEMBER_NOT_IN_CHECKOUT']);
        expect(await money(outsider)).toEqual([50000, 0]);
        await out(await k.leave(two, [card(m, 17600, split(17600))], k.duty), [422, 'INSUFFICIENT_BALANCE']);
        await out(await k.leave(p, [card(m, 8800, split(8799))], k.duty), [409, 'SPLIT_CHANGED']);
        await out(await k.leave(p, [card(m, 4400, split(4400)), card(m, 4400, split(4400))], k.duty), [400, 'BAD_REQUEST']);
        await out(await k.leave(p, [card(m, 8800)], k.duty), [400, 'BAD_REQUEST']);
        await k.ctx.sql`UPDATE members SET status = 'frozen' WHERE id = ${m}`;
        await out(await k.leave(p, [card(m, 8800, split(8800))], k.duty), [422, 'MEMBER_FROZEN']);
        await k.ctx.sql`UPDATE members SET status = 'active' WHERE id = ${m}`;
        // 每张都没超单笔上限、合起来超了：照整笔算
        await topUp(m, 10000, 0, 1);
        const rich = await account(m);
        await setting('max_consume_cents', 17000);
        const big = await k.leave(two, [card(m, 17600, split(17600))], k.duty);
        expect([big.status, errorCode(big)]).toEqual([422, 'OVER_LIMIT']);
        await setting('max_consume_cents', 50_000_000);
        await setting('recharge_spend_pct', 1);
        await topUp(m, 10000, 0, 0);
        await k.ctx.sql`UPDATE members SET status = 'active' WHERE id = ${m}`;
        const quota = await k.leave(await k.plan(ids.slice(1)), [card(m, 26400, split(26400))], k.duty);
        expect([quota.status, errorCode(quota)]).toEqual([422, 'RECHARGE_SPEND_CAP']);
        await setting('recharge_spend_pct', null);
        expect((await account(m)).consumptions).toBe(rich.consumptions);
        const boss = await k.split(ids[0]!);
        const master = await api(k.app, k.duty, 'POST', `/api/frontdesk/visits/${ids[0]}/team-leave`, {
          clientKey: randomUUID(),
          expectedMaster: boss.masterAmount,
          expectedSelf: boss.selfAmount,
          payments: [card(m, Math.max(1, boss.needPrepay), split(Math.max(1, boss.needPrepay)))],
        });
        expect([master.status, errorCode(master)]).toEqual([422, 'TEAM_LEAVE_WALLET_MASTER']);
        for (const id of ids) expect(await k.leftAt(id)).toBeNull();
        await booksOk();
      });
      await step('没有「登记消费扣款」权限的不能刷会员卡；最后一起结账不看这个权限', async () => {
        const m = await member([20000, 0]);
        const { ids } = await team(3, { members: { 1: m } });
        const p = await k.plan([ids[1]!]);
        await k.ctx.sql`UPDATE staff SET permission_adjust = ${k.ctx.sql.json({ add: [], remove: ['consume.create'] })} WHERE id = ${k.ctx.clerkId}`;
        try {
          const no = await pay(p, [card(m, 8800)], k.ctx.clerk);
          expect([no.status, errorCode(no)]).toEqual([403, 'FORBIDDEN']);
          expect(await money(m)).toEqual([20000, 0]);
          expect((await pay(p, [card(m, 8800)])).status).toBe(200);
          const r = await k.settle(ids);
          expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        } finally {
          await k.ctx.sql`UPDATE staff SET permission_adjust = '{}'::jsonb WHERE id = ${k.ctx.clerkId}`;
        }
      });
      await step('消费密码：没带、带错都拒绝（带错记一次）；带对的成；改了密码以后带旧密码原样重提拿回原结果、不记输错', async () => {
        const m = await member([20000, 0]);
        await setPin(m, '314159');
        const { ids } = await team(3, { members: { 1: m } });
        const p = await k.plan([ids[1]!]);
        const before = await account(m);
        await refused(await pay(p, [card(m, 8800)]), [422, 'PAY_PIN_REQUIRED'], ids, m, before);
        await refused(await pay(p, [card(m, 8800, { pin: '271828' })]), [422, 'PAY_PIN_WRONG'], ids, m, before);
        expect(await pinFailures(m)).toBe(1);
        const key = randomUUID();
        expect((await pay(p, [card(m, 8800, { pin: '314159' })], k.duty, key)).status).toBe(200);
        await k.ctx.sql`UPDATE members SET pay_pin_hash = NULL, pay_pin_set_at = NULL WHERE id = ${m}`;
        await setPin(m, '161803');
        const left = await account(m);
        const body = { ...card(m, 8800, { pin: '314159' }), expectedSplit: { principal: 8800, bonus: 0 } };
        const again = await k.leave(p, [body], k.duty, key);
        expect(again.status, JSON.stringify(again.body)).toBe(200);
        // 页面不存密码：不带密码重提也是同一笔
        const bare = await k.leave(p, [{ ...card(m, 8800), expectedSplit: { principal: 8800, bonus: 0 } }], k.duty, key);
        expect(bare.status, JSON.stringify(bare.body)).toBe(200);
        expect(await account(m)).toEqual(left);
        expect(await deposits(ids[1]!)).toHaveLength(1);
        expect(await pinFailures(m)).toBe(0); // 改密码时清掉了前面那一次，重提没有再记
        // 审计里没有密码
        expect((await k.ctx.sql`SELECT 1 FROM audit_logs WHERE detail::text LIKE '%314159%'`).length).toBe(0);
      });
      await step('同一编号，会员卡与现金同时到：一笔成、一笔 409；两个编号抢同一张牌：只离场一次、只扣一次', async () => {
        const m = await member([50000, 0]);
        const { ids } = await team(4, { members: { 1: m, 2: await member([50000, 0]) } });
        const p = await k.plan([ids[1]!]);
        const key = randomUUID();
        const release = await k.hold((tx) => tx`SELECT id FROM visits WHERE id = ${ids[1]!} FOR UPDATE`);
        const pays = await k.withSplits(p, [card(m, 8800)]);
        const both = [k.leave(p, pays, k.duty, key), k.leave(p, [cash(8800)], k.duty, key)];
        await k.waitForLockWaiters(2).finally(release);
        const rs = await Promise.all(both);
        expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(await deposits(ids[1]!)).toHaveLength(1);
        const q = await k.plan([ids[2]!]);
        const n = q.splits[0]!.members.find((x) => x.visitId === ids[2])!;
        expect(n).toBeTruthy();
        const mid = (await k.ctx.sql<{ id: number }[]>`SELECT member_id::int AS id FROM visits WHERE id = ${ids[2]!}`)[0]!.id;
        const pays2 = await k.withSplits(q, [card(mid, 8800)]);
        const race = await Promise.all([k.leave(q, pays2, k.duty), k.leave(q, pays2, k.duty)]);
        expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(await money(mid)).toEqual([41200, 0]);
      });
      await step('交班先拿到班次的：整笔拒绝，没离场、没扣钱', async () => {
        const m = await member([20000, 0]);
        const { ids } = await team(3, { members: { 1: m } });
        const pays = await k.withSplits(await k.plan([ids[1]!]), [card(m, 8800)]);
        const p = await k.plan([ids[1]!]);
        const mine = await k.shift(k.duty);
        const release = await k.hold((tx) => tx`LOCK TABLE audit_logs IN SHARE MODE`);
        let closing: ReturnType<typeof api> | null = null;
        let late: ReturnType<typeof k.leave> | null = null;
        try {
          closing = api(k.app, k.duty, 'POST', `/api/shifts/${mine.id}/close`, {
            countedCash: Math.max(0, mine.summary.cash.expected),
            expectedCash: mine.summary.cash.expected,
            ...(mine.summary.hkd ? { countedHkd: mine.summary.hkd.expected, expectedHkd: mine.summary.hkd.expected } : {}),
          });
          await k.waitForLockWaiters(1);
          late = k.leave(p, pays, k.duty);
          await k.waitForLockWaiters(2);
        } finally {
          await release();
        }
        const closed = await closing;
        expect(closed.status, JSON.stringify(closed.body)).toBe(200);
        const r = (await late)!;
        expect([r.status, errorCode(r)]).toEqual([409, 'SHIFT_CLOSED']);
        expect(await k.leftAt(ids[1]!)).toBeNull();
        expect(await money(m)).toEqual([20000, 0]);
        expect((await api(k.app, k.duty, 'POST', '/api/shifts', { openingCash: 100000 })).status).toBe(200);
      });
      await step('刷卡离场和一笔「会员卡加挂账、替留下的先付」的普通结账同时办：都成，不互相等死（消费单号先占住）', async () => {
        // 散客两张：一张刷卡加挂账离场，替另一张先付。它先取消费单号，再锁协议单位，最后取押金号
        const walkInBill = async (memberId: number) => {
          const r = await api<{ visits: { id: number; tagCode: string }[] }>(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkins', {
            clientKey: randomUUID(),
            guests: [
              { tagCode: walkIn(), zone: 'male', ticketTypeId: freeTicket, memberId },
              { tagCode: walkIn(), zone: 'male', ticketTypeId: freeTicket },
            ],
          });
          expect(r.status, JSON.stringify(r.body)).toBe(201);
          const [x, y] = [...r.body.visits].sort((p1, p2) => p1.tagCode.localeCompare(p2.tagCode)).map((v) => v.id) as [number, number];
          for (const id of [x, y]) await k.post(id, k.fruit);
          return {
            clientKey: randomUUID(),
            visitIds: [x],
            expectedTotal: 8800,
            payments: [card(memberId, 5000, { expectedSplit: { principal: 5000, bonus: 0 } }), { method: 'on_account', accountId, signer: '李会计', amount: 3800 }, cash(8800)],
            stays: [{ visitId: y, amount: 8800 }],
          };
        };
        const both = async (
          pays: (p: TeamLeavePlan, m: number) => Pay[],
          meet: (checkout: () => ReturnType<typeof api>, leave: () => ReturnType<typeof api>) => Promise<{ status: number; body: unknown }[]>,
        ) => {
          const [a, b] = [await member([50000, 0]), await member([50000, 0])];
          const { ids } = await team(3, { members: { 1: a } });
          const p = await k.plan([ids[1]!]);
          const list = await k.withSplits(p, pays(p, a));
          const body = await walkInBill(b);
          const got = await meet(
            () => api(k.app, k.duty, 'POST', '/api/frontdesk/checkouts', body),
            () => k.leave(p, list, k.duty),
          );
          expect(got.map((g) => [g.status, errorCode(g)])).toEqual([
            [200, undefined],
            [200, undefined],
          ]);
        };
        // 普通结账已经取了消费单号、停在协议单位上；这时来的离场只刷卡：要停在消费单号上，不能先拿走押金号
        await both(
          (p, m) => [card(m, p.collect!)],
          async (checkout, leave) => {
            const release = await k.hold((tx) => tx`SELECT id FROM ar_accounts WHERE id = ${accountId} FOR UPDATE`);
            const first = checkout();
            const second = k.waitForLockWaiters(1).then(() => leave());
            await k.waitForLockWaiters(2).finally(release);
            return Promise.all([first, second]);
          },
        );
        // 两边都刷卡又挂同一家单位，随它们撞
        for (let i = 0; i < 3; i++) {
          await both(
            (_, m) => [card(m, 5000), { method: 'on_account', accountId, signer: '张会计', amount: 3800 }],
            (checkout, leave) => Promise.all([leave(), checkout()]),
          );
        }
        await booksOk();
      });
      await step('放掉的那笔排到记完收款再退：扣剩下的以前先占住撤销单号（别处都是先取撤销单号、后取消费单号）', async () => {
        const m = await member([20000, 0]);
        const { ids } = await team(2, { members: { 1: m } });
        await k.post(ids[1]!, k.tea);
        await leaveByCard([ids[1]!], m);
        const off = previewPayable(await k.preview(ids)).payable - 8000;
        const grantId = await k.grant(ids, off, '减到剩八十');
        const free = async () => (await k.ctx.sql.begin((tx) => tx`SELECT 1 FROM doc_counters WHERE doc_type = 'reversal' AND business_date = ${k.today} FOR UPDATE SKIP LOCKED`)).length;
        expect(await free()).toBe(1);
        // 停在消费单号上：这时撤销单号要已经在它手里
        const release = await k.hold((tx) => tx`SELECT 1 FROM doc_counters WHERE doc_type = 'consume' AND business_date = ${k.today} FOR UPDATE`);
        const going = k.settle(ids, { change: () => [{ method: 'discount', amount: off, grantId }, card(m, 8000, { expectedSplit: { principal: 8000, bonus: 0 } })] });
        await k
          .waitForLockWaiters(1)
          .then(async () => expect(await free()).toBe(0))
          .finally(release);
        const r = await going;
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        expect(await money(m)).toEqual([12000, 0]);
        await booksOk();
      });
    });

    test('报表、对账与别的入口都认得它', async ({ step }) => {
      await step('交班、客户部当天收款与结算列表：离场加最后结账只算一次；工作台不能单独撤销；结账当天不能合并这位会员', async () => {
        const at = new Date();
        const wallet = async () => {
          const o = await customerOverview(k.ctx.sql, owner, k.ctx.config.timezone, { day: k.today }, at);
          const list = await customerSettlements(k.ctx.sql, owner, k.ctx.config.timezone, { day: k.today }, at);
          return { method: o.payments.find((x) => x.method === 'wallet')?.settlementCents ?? 0, alone: o.metrics.standaloneWalletNetCents, net: list.totals.netCents };
        };
        const m = await member([20000, 0]);
        const target = await member();
        const { ids } = await team(2, { members: { 1: m } });
        const zero = await wallet();
        const shift0 = (await k.shift(k.duty)).summary.walletConsumes;
        await leaveByCard([ids[1]!], m);
        const xf = (await deposits(ids[1]!))[0]!.consumptionId!;
        // 离场以后、还没一起结账：营业额那边还没算（结账那天才算），会员工作台的单独扣卡里也没有它
        expect(await wallet()).toEqual(zero);
        expect((await k.shift(k.duty)).summary.walletConsumes).toEqual(shift0);
        const undo = () => api(k.app, k.ctx.owner, 'POST', `/api/consumptions/${xf}/reverse`, { idempotencyKey: randomUUID(), reason: '单独撤一下' });
        expect(errorCode(await undo())).toBe('DEPOSIT_LINKED');
        const refund = await api(k.app, k.duty, 'POST', `/api/frontdesk/deposits/${(await deposits(ids[1]!))[0]!.id}/refund`, { clientKey: randomUUID() });
        expect([refund.status, errorCode(refund)]).toEqual([409, 'TEAM_LEFT']);
        const r = await k.settle(ids);
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        const one = await wallet();
        expect([one.method - zero.method, one.alone - zero.alone]).toEqual([8800, 0]);
        expect(one.net - zero.net).toBe(r.payable);
        expect((await k.shift(k.duty)).summary.walletConsumes).toEqual(shift0);
        expect(errorCode(await undo())).toBe('DEPOSIT_LINKED');
        await voidIt((r.res.body as CheckoutDetail).id);
        expect(await wallet()).toEqual(zero);
        expect(await money(m)).toEqual([20000, 0]);
        void target;
      });
      await step('跨营业日：离场、结账、反结账各在一天，三天的日结都平；最后结账那天不能合并这位会员、第二天可以', async () => {
        const [m, target] = [await member([20000, 3000]), await member([100, 0])];
        const { ids } = await team(2, { members: { 1: m } });
        await leaveByCard([ids[1]!], m);
        const left = await account(m);
        const at = (days: number) => new Date(Date.now() + days * DAY);
        const day = (n: number) => shiftDate(k.today, n);
        const ok = async (date: string) => {
          for (const c of (await computeSettlement(k.ctx.sql, date, date)).checks) expect(c.ok, `${date} ${c.label}：${c.detail}`).toBe(true);
        };
        const p = await previewCheckout(deps, ids, at(1));
        const rows = offsetsOf(p.deposits ?? []);
        const due = previewPayable(p).payable;
        const c = await checkout(
          deps,
          { clientKey: randomUUID(), visitIds: ids, expectedTotal: p.totalAmount, expectedLineDiscount: p.lineDiscountAmount, payments: [...rows, ...(due > 8800 ? [cash(due - 8800)] : [])] as never },
          { actor: clerk, at: at(1) },
        );
        expect(await account(m)).toEqual(left);
        // 消费记在离场那天，营业额记在结账那天，中间那笔由日结的储值桥接上
        expect((await computeSettlement(k.ctx.sql, day(1), day(1))).business.byMethod.find((x) => x.method === 'wallet')!.amount).toBe(8800);
        await ok(day(0));
        await ok(day(1));
        expect((await frontdeskChecks(k.ctx.sql)).filter((x) => !x.ok)).toEqual([]);
        // 合并只看「今天」：把结账那天当成今天来看
        const problems = async () => (await mergeCheck(deps, m, target)).problems.filter((x) => x.includes('今天'));
        await k.ctx.sql`ALTER TABLE tag_deposits DISABLE TRIGGER tag_deposits_guard`;
        await k.ctx.sql`UPDATE tag_deposits SET refund_business_date = ${k.today} WHERE visit_id = ${ids[1]!}`;
        await k.ctx.sql`ALTER TABLE consumptions DISABLE TRIGGER USER`;
        await k.ctx.sql`UPDATE consumptions SET business_date = ${day(-1)} WHERE member_id = ${m}`;
        expect(await problems()).toEqual([expect.stringContaining('今天')]);
        await k.ctx.sql`UPDATE tag_deposits SET refund_business_date = ${day(1)} WHERE visit_id = ${ids[1]!}`;
        expect(await problems()).toEqual([]);
        await k.ctx.sql`UPDATE consumptions SET business_date = ${k.today} WHERE member_id = ${m}`;
        await k.ctx.sql`ALTER TABLE consumptions ENABLE TRIGGER USER`;
        await k.ctx.sql`ALTER TABLE tag_deposits ENABLE TRIGGER tag_deposits_guard`;
        await voidCheckout(deps, c.id, { reason: '跨天反结账' }, { actor: owner, at: at(2) });
        expect(await money(m)).toEqual([20000, 3000]);
        for (const n of [0, 1, 2]) await ok(day(n));
        expect((await frontdeskChecks(k.ctx.sql)).filter((x) => !x.ok)).toEqual([]);
      });
      await step('前台自检：押着的消费单被撤了、收款行没了、金额对不上、记成了别的结账单，都看得出来', async () => {
        const m = await member([20000, 0]);
        const { ids } = await team(2, { members: { 1: m } });
        await leaveByCard([ids[1]!], m);
        const [x] = await deposits(ids[1]!);
        /** 在一个事务里把账改坏、看这一项自检怎么说，再退回去 */
        const broken = async (table: string, statement: (tx: typeof k.ctx.sql) => Promise<unknown>) => {
          const conn = await k.ctx.sql.reserve();
          await conn.unsafe('BEGIN');
          await conn.unsafe(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
          await statement(conn as unknown as typeof k.ctx.sql);
          const c = (await frontdeskChecks(conn as unknown as typeof k.ctx.sql)).find((y) => y.key === 'checkout_wallet')!;
          await conn.unsafe('ROLLBACK');
          conn.release();
          return c.ok ? '平' : c.detail;
        };
        expect(await broken('consumptions', (tx) => tx`UPDATE consumptions SET status = 'reversed' WHERE id = ${x!.consumptionId}`)).toContain(x!.depositNo);
        expect(await broken('tag_deposits', (tx) => tx`UPDATE tag_deposits SET amount = amount + 1 WHERE id = ${x!.id}`)).toContain(x!.depositNo);
        const r = await k.settle(ids);
        expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
        const c = r.res.body as CheckoutDetail;
        expect(await broken('checkout_payments', (tx) => tx`DELETE FROM checkout_payments WHERE checkout_id = ${c.id} AND method = 'wallet'`)).toContain(x!.depositNo);
        expect(await broken('tag_deposits', (tx) => tx`UPDATE tag_deposits SET amount = amount + 1 WHERE id = ${x!.id}`)).toContain(x!.depositNo);
        const [other] = await k.ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM checkouts WHERE id <> ${c.id} AND status = 'completed' ORDER BY id DESC LIMIT 1`;
        expect(await broken('tag_deposits', (tx) => tx`UPDATE tag_deposits SET checkout_id = ${other!.id} WHERE id = ${x!.id}`)).toContain(c.checkoutNo);
        expect(await broken('consumptions', (tx) => tx`UPDATE consumptions SET status = 'reversed' WHERE id = ${x!.consumptionId}`)).toContain(c.checkoutNo);
        await booksOk();
      });
      await step('离场以后手牌详情、分账核对给的会员余额不把这一笔加回来（最后不会退回卡里）', async () => {
        const m = await member([20000, 3000]);
        const { ids } = await team(2, { members: { 1: m } });
        await leaveByCard([ids[1]!], m);
        const batch = await api<{ memberAvailable: { principal: number; bonus: number } }[]>(k.app, k.ctx.clerk, 'GET', `/api/frontdesk/visits/batch?ids=${ids[1]}`);
        expect(batch.status, JSON.stringify(batch.body)).toBe(200);
        expect(batch.body[0]!.memberAvailable).toMatchObject({ principal: 11200, bonus: 3000 });
        const [x] = (await k.preview(ids)).members;
        expect([x!.principalBalance, x!.bonusBalance]).toEqual([11200, 3000]);
        if (lots) expect(x!.lots).toEqual([expect.objectContaining({ principal: 11200, bonus: 3000 })]);
        expect((await k.settle(ids)).res.status).toBe(200);
      });
      await step('门店之间的储值结算、会员资料累计：钱是二店收的，在本店离场再一起结，只算一次', async () => {
        const [two] = await k.ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) SELECT 'S2', '二店', entity_id FROM stores WHERE id = 1 RETURNING id::int AS id`;
        const m = await d.member(`跨店团员${s.on ? 1 : 0}`);
        await runInStore(two!.id, () => topUp(m, 20000));
        const pairs = async () =>
          (
            await storeSettlement(k.ctx.sql, k.today, k.today, [
              { id: 1, code: 'S1', name: '本店' },
              { id: two!.id, code: 'S2', name: '二店' },
            ])
          ).pairs;
        const { ids } = await team(2, { members: { 1: m } });
        await leaveByCard([ids[1]!], m);
        const once = [{ homeStoreId: two!.id, spendStoreId: 1, count: 1, principal: 8800, bonus: 0 }];
        expect(await pairs()).toEqual(once);
        const r = await k.settle(ids);
        expect(r.res.status).toBe(200);
        expect(await pairs()).toEqual(once);
        const info = (await api(k.app, k.ctx.owner, 'GET', `/api/members/${m}`)).body;
        expect(JSON.stringify(info)).toContain('"totalConsumed":8800');
        await voidIt((r.res.body as CheckoutDetail).id);
        expect(await pairs()).toEqual([]);
      });
    });

    test('按笔退储值、中途启用按批扣款', async ({ step }) => {
      if (s.on) {
        await step('离场到最后结账之间：扣用的那几批不能退；结完账能退；退过以后这张结账单不能再反结账', async () => {
          const m = await member([20000, 2000]);
          const { ids } = await team(2, { members: { 1: m } });
          await leaveByCard([ids[1]!], m);
          type Plan = {
            enabled: true;
            plan: {
              mode: string;
              reasonName: string;
              out: number;
              converted: number;
              bonusVoid: number;
              blocked: string | null;
              lines: { source: string; id: number; method: string | null; amount: number }[];
            };
          };
          const plan = async () => {
            const r = await api<Plan>(k.app, k.ctx.owner, 'GET', `/api/members/${m}/lot-refund-plan?mode=all`);
            expect(r.status, JSON.stringify(r.body)).toBe(200);
            return r.body.plan;
          };
          const refund = async (q: Plan['plan']) => {
            const g = await api(k.app, k.ctx.clerk, 'POST', '/api/auth/authorize', { username: 'owner', password: PASSWORD, purpose: 'member_refund', scope: { memberId: m, amount: q.out } });
            return api(k.app, k.ctx.clerk, 'POST', `/api/members/${m}/lot-refunds`, {
              clientKey: randomUUID(),
              mode: q.mode,
              reasonName: q.reasonName,
              expectedOut: q.out,
              expectedConverted: q.converted,
              expectedBonusVoid: q.bonusVoid,
              lines: q.lines.map((l) => ({ source: l.source, id: l.id, method: l.method ?? 'other', amount: l.amount, ref: 'REF-1' })),
              grantId: g.body.grantId,
            });
          };
          const held = await plan();
          expect(held.blocked).toBeTruthy();
          const now = await account(m);
          const no = await refund(held);
          expect(no.status).toBeGreaterThanOrEqual(400);
          expect(await account(m)).toEqual(now);
          // 这时整单还能免掉（退回原批）；这里照常一起结
          const r = await k.settle(ids);
          expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
          const free = await plan();
          expect([free.blocked, free.out]).toEqual([null, 11200]);
          const yes = await refund(free);
          expect(yes.status, JSON.stringify(yes.body)).toBe(200);
          await booksOk();
          const back = await api(k.app, k.duty, 'POST', `/api/frontdesk/checkouts/${(r.res.body as CheckoutDetail).id}/void`, { reason: '退过款再反' });
          expect([back.status, errorCode(back)]).toEqual([409, 'LOT_REFUNDED']);
          await booksOk();
        });
        await step('反结账以后再退：批已经回到原数，照充的全额退；退完那张单能照常重结', async () => {
          const m = await member([20000, 0]);
          const { ids } = await team(2, { members: { 1: m } });
          await leaveByCard([ids[1]!], m);
          const r = await k.settle(ids);
          await voidIt((r.res.body as CheckoutDetail).id);
          // 反结账以后手牌又在店：先结完才能退
          const plan = async () => (await api(k.app, k.ctx.owner, 'GET', `/api/members/${m}/lot-refund-plan?mode=all`)).body.plan as { blocked: string | null; out: number };
          expect((await plan()).blocked).toBeTruthy();
          expect((await k.settle(ids)).res.status).toBe(200);
          expect(await plan()).toMatchObject({ blocked: null, out: 20000 });
          await booksOk();
        });
      } else {
        await step('离场时没启用、启用以后才一起结账、再反结账：都对，批次守恒', async () => {
          const m = await member([5000, 2000], [20000, 4000]);
          const { ids } = await team(2, { members: { 1: m } });
          await leaveByCard([ids[1]!], m);
          expect(await money(m)).toEqual([16200, 6000]);
          await enableLots(true);
          const r = await k.settle(ids);
          expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
          expect(await money(m)).toEqual([16200, 6000]);
          await booksOk();
          await spend(m, 100); // 当场分批
          await voidIt((r.res.body as CheckoutDetail).id);
          const a = await account(m);
          expect(a.principal + a.bonus).toBe(31000 - 100);
          await booksOk();
        });
      }
    });
  });
}

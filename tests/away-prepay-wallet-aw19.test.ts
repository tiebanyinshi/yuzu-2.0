// 外出收款区收会员卡（细节 AW19 待确认，docs/CASHIER_REVAMP.md 第 16.6 节；原来是 F2 那一问里单张的「会员储值收预付」，AW4）。
// 整套在「储值按批扣款没启用」「已启用」两种状态下各跑一遍：
//   · 会员卡只付会员自己那张手牌的预付，别人那张用别的方式付；超过他自己那张应收的整笔拒绝，几张都不锁、余额不动；
//   · 记的是普通储值预付：不带「照原方式转记」，锁着不能单独退，结账时退回原卡、原批，再按那时的应收收；
//   · 页面的余额取手牌详情里的会员（押着的储值还没退回来），外出过一次、还押着储值的再外出也对得上；
//   · 密码、权限、停用、余额、单笔上限、当天额度、扣款构成各自拒绝；重提、并发、交班、锁的先后。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import type { AwayList } from '@shared/away-lock';
import type { VisitDetail } from '@shared/frontdesk';
import type { PrepayQuote } from '@shared/tag-deposit';
import { fundsOf, splitWallet } from '@shared/wallet-lots';
import type { Actor, Deps } from '../src/server/lib/context';
import { upsertSetting } from '../src/server/lib/store-settings';
import { cashierSensitiveAnomalies } from '../src/server/modules/settlement-sensitive';
import { recharge } from '../src/server/modules/wallet';
import { walletLotChecks } from '../src/server/modules/wallet-lots';
import { api, PASSWORD } from './helpers';
import { test } from './steps';
import { errorCode, memberDiscounts, teamLeaveKit, type Pay, type TeamLeaveKit } from './team-leave-kit';

const DAY = 86_400_000;
let k: TeamLeaveKit;
let d: Awaited<ReturnType<typeof memberDiscounts>>;
let lots: boolean;
let deps: Deps;
let owner: Actor;
let accountId = 0;
let freeTicket = 0;
let tagNo = 0;
let people = 0;

const setting = (key: string, value: unknown) => k.ctx.sql.begin((tx) => upsertSetting(tx, key, value, k.ctx.ownerId));
/** 充值（自定义赠金，照历史单补，不受最低限制）；days：几天前 */
const topUp = (memberId: number, paid: number, bonus = 0, days = 5) =>
  recharge(
    deps,
    { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: paid, bonusAmount: bonus, paymentMethod: 'wechat', paymentConfirmed: true },
    { actor: owner, at: new Date(Date.now() - days * DAY) },
    { history: true },
  );
/** 一位会员，按给的几笔充值（先充的在前） */
const member = async (...tops: [number, number][]) => {
  const id = await d.member(`外出会员${++people}`);
  for (const [i, [paid, bonus]] of tops.entries()) await topUp(id, paid, bonus, 9 - i);
  return id;
};
/** 几位一起进店，各挂一份果盘（¥88，门票 ¥0）；给会员编号的那张带会员 */
const enter = async (...members: (number | null)[]) => {
  const codes = members.map(() => `X${String(++tagNo).padStart(3, '0')}`);
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(k.app, k.ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode, i) => ({ tagCode, zone: 'male', ticketTypeId: freeTicket, ...(members[i] ? { memberId: members[i] } : {}) })),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const ids = codes.map((c) => r.body.visits.find((v) => v.tagCode === c)!.id);
  for (const id of ids) await k.post(id, k.fruit);
  return ids;
};
const visitOf = async (id: number) => (await api<VisitDetail>(k.app, k.ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const dueOf = async (id: number) => (await api<PrepayQuote>(k.app, k.ctx.clerk, 'GET', `/api/frontdesk/visits/${id}/prepay-quote`)).body.currentDueCents;
const itemsOf = async (ids: readonly number[]) => {
  const out: { visitId: number; amount: number }[] = [];
  for (const visitId of ids) out.push({ visitId, amount: await dueOf(visitId) });
  return out;
};
/** 刷这张手牌上会员的卡：扣款构成照页面算（余额取手牌详情里的会员） */
const card = async (visitId: number, amount: number, extra: object = {}): Promise<Pay> => {
  const m = (await visitOf(visitId)).member!;
  const r = splitWallet(amount, fundsOf(m), 'principal_first');
  return { method: 'wallet', memberId: m.id, amount, expectedSplit: r.ok ? { principal: r.principal, bonus: r.bonus } : { principal: amount, bonus: 0 }, ...extra };
};
const cash = (amount: number): Pay => ({ method: 'cash', amount, ref: '' });
/** 收银台按 F2 收预付锁牌：照页面发的 */
const away = (items: { visitId: number; amount: number }[], payments: Pay[], cookie = k.ctx.clerk, key = randomUUID()) =>
  api<VisitDetail>(k.app, cookie, 'POST', '/api/frontdesk/away-locks/batch', { clientKey: key, minutes: null, keepAt: '前台', items, payments });
const unlock = async (visitId: number) => expect((await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
const deposits = (visitId: number) =>
  k.ctx.sql<
    { id: number; method: string; amount: number; status: string; carried: boolean; memberId: number | null; consumptionId: number | null; refundKind: string | null; reversalId: number | null }[]
  >`
    SELECT id::int AS id, method, amount::int AS amount, status, carried, member_id::int AS member_id, consumption_id::int AS consumption_id, refund_kind, refund_reversal_id::int AS reversal_id
    FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const locks = async (visitId: number) => (await k.ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM visit_tag_locks WHERE visit_id = ${visitId}`)[0]!.n;
/** 会员账上的全部：余额、单据与流水的条数，各批与赠金批次剩多少 */
const account = async (memberId: number) =>
  (
    await k.ctx.sql<{ principal: number; bonus: number; consumptions: number; reversals: number; ledger: number; lots: unknown; bonusLots: unknown }[]>`
    SELECT m.principal_balance::int AS principal, m.bonus_balance::int AS bonus,
           (SELECT count(*)::int FROM consumptions WHERE member_id = m.id) AS consumptions,
           (SELECT count(*)::int FROM reversals WHERE member_id = m.id) AS reversals,
           (SELECT count(*)::int FROM ledger_entries WHERE member_id = m.id) AS ledger,
           (SELECT coalesce(json_agg(json_build_array(l.principal_left, l.bonus_used) ORDER BY l.occurred_at, l.id), '[]'::json) FROM wallet_lots l WHERE l.member_id = m.id) AS lots,
           (SELECT coalesce(json_agg(l.remaining ORDER BY l.id), '[]'::json) FROM bonus_lots l WHERE l.member_id = m.id) AS bonus_lots
    FROM members m WHERE m.id = ${memberId}`
  )[0]!;
const money = async (memberId: number) => {
  const a = await account(memberId);
  return [a.principal, a.bonus];
};
/** 余额与各批剩的（不看单据条数） */
const balances = async (memberId: number) => {
  const a = await account(memberId);
  return [a.principal, a.bonus, a.lots, a.bonusLots];
};
const setPin = async (memberId: number, pin: string, oldPin?: string) => {
  const r = await api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/members/${memberId}/pay-pin`, { clientKey: randomUUID(), pin, pinAgain: pin, ...(oldPin ? { oldPin } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const pinFailures = async (memberId: number) => (await k.ctx.sql<{ n: number }[]>`SELECT coalesce(sum(failures), 0)::int AS n FROM member_pin_failures WHERE member_id = ${memberId}`)[0]!.n;
/** 前台自检、今天的日结、储值批次自检全过 */
const booksOk = async () => {
  await k.booksOk();
  for (const c of await walletLotChecks(k.ctx.sql)) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
/** 拒绝了：几张都没锁、没有预付行、会员的余额与单据都没动 */
const refused = async (r: { status: number; body: unknown }, want: [number, string], ids: number[], memberId: number, before: unknown) => {
  expect([r.status, errorCode(r)], JSON.stringify(r.body)).toEqual(want);
  for (const id of ids) {
    expect(await locks(id)).toBe(0);
    expect(await deposits(id)).toEqual([]);
  }
  expect(await account(memberId)).toEqual(before);
};
const done = (r: { status: number; body: unknown }) => expect(r.status, JSON.stringify(r.body)).toBe(200);

for (const s of [
  { name: '储值按批扣款没启用', on: false },
  { name: '储值按批扣款已启用', on: true },
]) {
  describe(s.name, () => {
    beforeAll(async () => {
      lots = s.on;
      people = s.on ? 500 : 0;
      tagNo = 0;
      k = await teamLeaveKit({ prefix: 'W', packageCode: 'AWAY' });
      d = await memberDiscounts(k);
      deps = { sql: k.ctx.sql, config: k.ctx.config } as Deps;
      owner = { id: k.ctx.ownerId, username: 'owner', displayName: 'owner', role: 'owner', duties: [], mustChangePassword: false };
      // 充值当日的储值额度单独有一步测，别的步骤不受它影响
      done(await api(k.app, k.ctx.owner, 'PUT', '/api/settings', { rechargeSpendPct: null, requireOpenShift: false }));
      await setting('wallet_lots_from', s.on ? '2020-01-01' : null);
      done(await api(k.app, k.ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'X', from: 1, to: 199, width: 3, zone: 'male' }));
      const acc = await api<{ id: number; code: string }[]>(k.app, k.ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'AWAY', name: '挂账单位', creditLimitCents: null });
      accountId = acc.body.find((a) => a.code === 'AWAY')!.id;
      const types = (await api<{ id: number; price12h: number; price24h: number }[]>(k.app, k.ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body;
      freeTicket = types.find((x) => x.price12h === 0 && x.price24h === 0)!.id;
    }, 90_000);
    afterAll(async () => k?.ctx.close());

    test('会员卡付自己那张、现金付别人那张：普通储值预付，结账时退回原卡再扣', async ({ step }) => {
      let m = 0;
      let ids: number[] = [];
      let before: unknown[] = [];
      await step('现金写在前面也不会拿去付会员那张：会员那张整笔从卡里扣，别人那张是现金；不带转记标记；原样重提只扣一次', async () => {
        m = await member([5000, 2000], [20000, 4000]);
        ids = await enter(m, null);
        await k.post(ids[1]!, k.tea);
        before = await balances(m);
        const items = await itemsOf(ids);
        expect(items.map((i) => i.amount)).toEqual([8800, 13800]);
        const pays = [cash(13800), await card(ids[0]!, 8800)];
        const key = randomUUID();
        done(await away(items, pays, k.ctx.clerk, key));
        // 分批的先花完最早那一批（50.00 + 20.00）再动第二批；没分的按总额先扣本金
        expect(await money(m)).toEqual(lots ? [18200, 4000] : [16200, 6000]);
        const [mine] = await deposits(ids[0]!);
        expect(mine).toMatchObject({ method: 'wallet', amount: 8800, status: 'held', carried: false, memberId: m });
        expect(await deposits(ids[1]!)).toEqual([expect.objectContaining({ method: 'cash', amount: 13800, status: 'held', carried: false, memberId: null })]);
        const [c] = await k.ctx.sql<{ total: number; saved: number; checkoutId: number | null; line: string; note: string }[]>`
          SELECT c.total_amount::int AS total, c.discount_saved::int AS saved, c.checkout_id, l.name AS line, c.note
          FROM consumptions c JOIN consumption_lines l ON l.consumption_id = c.id WHERE c.id = ${mine!.consumptionId!}`;
        expect(c).toMatchObject({ total: 8800, saved: 0, checkoutId: null });
        expect([c!.line, c!.note].join()).toMatch(/手牌押金 YJ.*退押金时原样退回/);
        const now = await account(m);
        expect([now.consumptions, now.reversals]).toEqual([1, 0]);
        done(await away(items, pays, k.ctx.clerk, key));
        expect(await account(m)).toEqual(now);
        expect([await locks(ids[0]!), (await deposits(ids[0]!)).length]).toEqual([1, 1]);
        await booksOk();
      });
      await step('外出清单写会员储值；日报不算「没收预付」；锁着不能单独退，解锁后照退预付的规矩授权退回原卡', async () => {
        const list = (await api<AwayList>(k.app, k.ctx.clerk, 'GET', '/api/frontdesk/away-locks')).body.items.find((x) => x.visitId === ids[0])!;
        expect(list.deposit).toMatchObject({ amount: 8800, method: 'wallet', methods: ['wallet'] });
        const report = await cashierSensitiveAnomalies(k.ctx.sql, k.today);
        expect(report.some((x) => x.kind === 'away_no_prepay' && x.description.includes(list.tagCode))).toBe(false);
        const [mine] = await deposits(ids[0]!);
        const refund = (extra: object = {}) => api(k.app, k.ctx.clerk, 'POST', `/api/frontdesk/deposits/${mine!.id}/refund`, { clientKey: randomUUID(), ...extra });
        expect(errorCode(await refund())).toBe('DEPOSIT_LOCKING');
        await unlock(ids[0]!);
        expect(errorCode(await refund())).toBe('GRANT_REQUIRED');
        const g = await api(k.app, k.ctx.clerk, 'POST', '/api/auth/authorize', {
          purpose: 'prepay_refund',
          scope: { depositId: mine!.id, reason: '客人改用现金' },
          mode: 'password',
          username: 'owner',
          password: PASSWORD,
        });
        done(g);
        done(await refund({ grantId: g.body.grantId }));
        expect(await balances(m)).toEqual(before);
        expect((await deposits(ids[0]!))[0]!).toMatchObject({ status: 'refunded', refundKind: 'manual' });
        await booksOk();
      });
      await step('再外出一次刷卡，回来又点了一份：结账时先退回原卡，再按那时的应收从卡里扣一次；各批对得上', async () => {
        const [mine] = await itemsOf([ids[0]!]);
        done(await away([mine!], [await card(ids[0]!, 8800)]));
        await unlock(ids[0]!);
        await k.post(ids[0]!, k.tea);
        const p = await k.preview(ids);
        // 结账核对给的余额是退回以后的
        const back = p.members.find((x) => x.id === m)!;
        expect([back.principalBalance, back.bonusBalance]).toEqual(before.slice(0, 2));
        const all = splitWallet(13800, fundsOf(back), 'principal_first');
        const r = await k.settle(ids, { change: (rows) => [...rows, { method: 'wallet', memberId: m, amount: 13800, expectedSplit: all.ok ? { principal: all.principal, bonus: all.bonus } : null }] });
        done(r.res);
        // 应收 88 + 50 + 138 = 276：现金预付抵 138，会员卡这时扣 138，不用再收现金
        expect([r.payable, r.cash]).toEqual([27600, 0]);
        expect(await money(m)).toEqual(lots ? [13200, 4000] : [11200, 6000]);
        expect((await deposits(ids[0]!)).map((x) => [x.status, x.refundKind, x.reversalId !== null])).toEqual([
          ['refunded', 'manual', true],
          ['refunded', 'checkout', true],
        ]);
        await booksOk();
      });
    });

    test('两位都刷自己的卡；还押着储值再外出一次', async ({ step }) => {
      await step('两位各付各的、和扫码一起：会员卡先分给自己那张，剩下的才按先后分；扫码那笔记给没卡的那张', async () => {
        const [a, b] = [await member([10000, 0]), await member([3000, 3000])];
        const ids = await enter(b, null, a);
        const items = await itemsOf(ids);
        const t = await api<{ id: number; status: string }>(k.app, k.ctx.clerk, 'POST', '/api/pay/terminal', {
          clientKey: randomUUID(),
          provider: 'wechat',
          purpose: 'checkout',
          authCode: `1345${String(Date.now()).slice(-10)}5200`,
          amountCents: 11600,
          visitIds: ids,
        });
        expect([t.status, t.body.status]).toEqual([201, 'paid']);
        // b 那张 88 只刷 60（卡里就这么多），差的 28 和没卡那张的 88 由扫码付
        done(await away(items, [{ method: 'wechat', amount: 11600, ref: '', payTxId: t.body.id }, await card(ids[2]!, 8800), await card(ids[0]!, 6000)]));
        expect((await deposits(ids[0]!)).map((x) => [x.method, x.amount, x.memberId])).toEqual([
          ['wechat', 2800, null],
          ['wallet', 6000, b],
        ]);
        expect((await deposits(ids[1]!)).map((x) => [x.method, x.amount])).toEqual([['wechat', 8800]]);
        expect((await deposits(ids[2]!)).map((x) => [x.method, x.amount, x.memberId])).toEqual([['wallet', 8800, a]]);
        expect([await money(a), await money(b)]).toEqual([
          [1200, 0],
          [0, 0],
        ]);
        await booksOk();
        done((await k.settle(ids)).res);
        expect([await money(a), await money(b)]).toEqual([
          [10000, 0],
          [3000, 3000],
        ]);
        await booksOk();
      });
      await step('外出刷过卡、回来又点了一份，再外出再刷：第二次按卡里真剩下的核对（押着的没退回来）；结账核对给的是退回以后的，拿它算对不上', async () => {
        const m = await member([10000, 4000]);
        const [v] = await enter(m);
        done(await away(await itemsOf([v!]), [await card(v!, 8800)]));
        expect(await money(m)).toEqual([1200, 4000]);
        await unlock(v!);
        await k.post(v!, k.tea);
        const items = await itemsOf([v!]);
        expect(items[0]!.amount).toBe(5000);
        const [seen] = (await k.preview([v!])).members;
        const wrong = splitWallet(5000, fundsOf(seen!), 'principal_first');
        expect(wrong.ok && wrong.principal).toBe(5000); // 退回以后的余额够全扣本金，外出时卡里只剩 12.00 本金
        const r = await away(items, [await card(v!, 5000, { expectedSplit: { principal: 5000, bonus: 0 } })]);
        expect([r.status, errorCode(r)]).toEqual([409, 'SPLIT_CHANGED']);
        done(await away(items, [await card(v!, 5000)])); // 本金 12.00 用完，再扣赠金 38.00
        expect(await money(m)).toEqual([0, 200]);
        await booksOk();
        done((await k.settle([v!])).res);
        expect(await money(m)).toEqual([10000, 4000]);
        await booksOk();
      });
    });

    test('拒绝的几种；重提与并发', async ({ step }) => {
      await step('超过他自己那张的应收、刷的卡不在这几张上：几张都不锁，余额不动', async () => {
        const m = await member([50000, 0]);
        const other = await member([50000, 0]);
        const ids = await enter(m, null);
        const before = await account(m);
        const items = await itemsOf(ids);
        const over = await away(items, [await card(ids[0]!, 8900), cash(8700)]);
        await refused(over, [422, 'AWAY_WALLET_OWN'], ids, m, before);
        expect((over.body as unknown as { error: { message: string } }).error.message).toMatch(/最多 ¥88\.00/);
        const theirs: Pay = { method: 'wallet', memberId: other, amount: 8800, expectedSplit: { principal: 8800, bonus: 0 } };
        await refused(await away(items, [theirs, cash(8800)]), [422, 'WALLET_MEMBER_NOT_IN_CHECKOUT'], ids, m, before);
        expect(await money(other)).toEqual([50000, 0]);
      });
      await step('余额不够、构成对不上、停用、单笔上限、当天额度、没权限、同一张卡写两笔、挂账：都没锁、没扣', async () => {
        const m = await member([8000, 0]);
        const ids = await enter(m, null);
        const items = await itemsOf(ids);
        const before = await account(m);
        const pays = async (amount: number, extra: object = {}) => [await card(ids[0]!, amount, extra), cash(17600 - amount)];
        await refused(await away(items, await pays(8800)), [422, 'INSUFFICIENT_BALANCE'], ids, m, before);
        await refused(await away(items, await pays(5000, { expectedSplit: { principal: 4999, bonus: 1 } })), [409, 'SPLIT_CHANGED'], ids, m, before);
        await k.ctx.sql`UPDATE members SET status = 'frozen' WHERE id = ${m}`;
        await refused(await away(items, await pays(5000)), [422, 'MEMBER_FROZEN'], ids, m, before);
        await k.ctx.sql`UPDATE members SET status = 'active' WHERE id = ${m}`;
        await setting('max_consume_cents', 4000);
        await refused(await away(items, await pays(5000)), [422, 'OVER_LIMIT'], ids, m, before);
        await setting('max_consume_cents', 50_000_000);
        await refused(await away(items, [await card(ids[0]!, 2000), await card(ids[0]!, 2000), cash(13600)]), [400, 'BAD_REQUEST'], ids, m, before);
        await refused(await away(items, [{ method: 'on_account', accountId, signer: '张会计', amount: 17600 }]), [400, 'BAD_REQUEST'], ids, m, before);
        await k.ctx.sql`UPDATE staff SET permission_adjust = ${k.ctx.sql.json({ add: [], remove: ['consume.create'] })} WHERE id = ${k.ctx.clerkId}`;
        try {
          await refused(await away(items, await pays(5000)), [403, 'FORBIDDEN'], ids, m, before);
        } finally {
          await k.ctx.sql`UPDATE staff SET permission_adjust = '{}'::jsonb WHERE id = ${k.ctx.clerkId}`;
        }
        // 今天充了 ¥100，只许用一成：充值前的 80 + 10 = 90，外出刷过 88 以后只剩 2
        await setting('recharge_spend_pct', 10);
        await topUp(m, 10000, 0, 0);
        done(await away([items[0]!], [await card(ids[0]!, 8800)]));
        await unlock(ids[0]!);
        await k.post(ids[0]!, k.tea);
        const quota = await away(await itemsOf([ids[0]!]), [await card(ids[0]!, 5000)]);
        expect([quota.status, errorCode(quota)]).toEqual([422, 'RECHARGE_SPEND_CAP']);
        // 页面拦在前面用的额度：结账核对按退回以后算（还能用 90），外出按没退回来算（还能用 2）
        const [b] = (
          await api<{ memberAvailable: { spendQuota: { remaining: number }; quotaHeld: { remaining: number } } }[]>(
            k.app,
            k.ctx.clerk,
            'GET',
            `/api/frontdesk/visits/batch?ids=${ids[0]}&includeHistory=0`,
          )
        ).body;
        expect([b!.memberAvailable.spendQuota.remaining, b!.memberAvailable.quotaHeld.remaining]).toEqual([9000, 200]);
        await setting('recharge_spend_pct', null);
        await booksOk();
      });
      await step('消费密码：没带、带错都拒绝（带错记一次）；带对的成；改了密码以后带旧密码、不带密码原样重提都拿回原结果', async () => {
        const m = await member([20000, 0]);
        await setPin(m, '314159');
        const ids = await enter(m, null);
        const items = await itemsOf(ids);
        const before = await account(m);
        const pays = async (extra: object = {}) => [await card(ids[0]!, 8800, { expectedSplit: { principal: 8800, bonus: 0 }, ...extra }), cash(8800)];
        await refused(await away(items, await pays()), [422, 'PAY_PIN_REQUIRED'], ids, m, before);
        await refused(await away(items, await pays({ pin: '271828' })), [422, 'PAY_PIN_WRONG'], ids, m, before);
        expect(await pinFailures(m)).toBe(1);
        const key = randomUUID();
        done(await away(items, await pays({ pin: '314159' }), k.ctx.clerk, key));
        const after = await account(m);
        expect([after.principal, after.consumptions]).toEqual([11200, before.consumptions + 1]);
        await setPin(m, '161803', '314159');
        done(await away(items, await pays({ pin: '314159' }), k.ctx.clerk, key));
        done(await away(items, await pays(), k.ctx.clerk, key));
        expect(await account(m)).toEqual(after);
        expect(await deposits(ids[0]!)).toHaveLength(1);
        expect(await pinFailures(m)).toBe(0); // 改密码时清掉了前面那一次，重提没有再记
        expect((await k.ctx.sql`SELECT 1 FROM audit_logs WHERE detail::text LIKE '%314159%'`).length).toBe(0);
      });
      await step('应收变了：先回 PREPAY_CHANGED，不扣卡', async () => {
        const m = await member([50000, 0]);
        const ids = await enter(m);
        const items = await itemsOf(ids);
        await k.post(ids[0]!, k.tea);
        const before = await account(m);
        await refused(await away(items, [await card(ids[0]!, 8800)]), [409, 'PREPAY_CHANGED'], ids, m, before);
      });
      await step('同一编号，会员卡与现金同时到：一笔成、一笔 409；两个编号抢同两张牌：只锁一次、只扣一次', async () => {
        const m = await member([50000, 0]);
        const ids = await enter(m, null);
        const items = await itemsOf(ids);
        const mixed = [await card(ids[0]!, 8800), cash(8800)];
        const key = randomUUID();
        const release = await k.hold((tx) => tx`SELECT id FROM visits WHERE id = ${ids[0]!} FOR UPDATE`);
        const both = [away(items, mixed, k.ctx.clerk, key), away(items, [cash(17600)], k.ctx.clerk, key)];
        await k.waitForLockWaiters(2).finally(release);
        expect((await Promise.all(both)).map((r) => r.status).sort()).toEqual([200, 409]);
        expect(await locks(ids[0]!)).toBe(1);
        const n = await member([50000, 0]);
        const two = await enter(n, null);
        const list = await itemsOf(two);
        const pays = [await card(two[0]!, 8800), cash(8800)];
        const race = await Promise.all([away(list, pays), away(list, pays)]);
        expect(race.map((r) => [r.status, errorCode(r)]).sort()).toEqual([
          [200, undefined],
          [409, 'TAG_AWAY_LOCKED'],
        ]);
        expect(await money(n)).toEqual([41200, 0]);
        await booksOk();
      });
      await step('交班先拿到班次的：整笔拒绝，没锁、没扣钱', async () => {
        const m = await member([20000, 0]);
        const ids = await enter(m);
        const items = await itemsOf(ids);
        const pays = [await card(ids[0]!, 8800)];
        const before = await account(m);
        const mine = await k.shift(k.duty);
        const release = await k.hold((tx) => tx`LOCK TABLE audit_logs IN SHARE MODE`);
        let closing: ReturnType<typeof api> | null = null;
        let late: ReturnType<typeof away> | null = null;
        try {
          closing = k.closeShift(mine, k.duty);
          await k.waitForLockWaiters(1);
          late = away(items, pays, k.duty);
          await k.waitForLockWaiters(2);
        } finally {
          await release();
        }
        done(await closing);
        await refused((await late)!, [409, 'SHIFT_CLOSED'], ids, m, before);
        done(await api(k.app, k.duty, 'POST', '/api/shifts', { openingCash: 100000 }));
      });
    });

    test('锁的先后', async ({ step }) => {
      await step('两位一起刷：会员按编号从小到大锁（先锁小的、再等大的），和别处同一个方向', async () => {
        const [low, high] = [await member([20000, 0]), await member([20000, 0])];
        expect(low).toBeLessThan(high);
        const ids = await enter(high, low); // 来访小的那张带的是编号大的会员
        const items = await itemsOf(ids);
        const pays = [await card(ids[0]!, 8800), await card(ids[1]!, 8800)];
        const release = await k.hold((tx) => tx`SELECT id FROM members WHERE id = ${high} FOR UPDATE`);
        const going = away(items, pays);
        await k
          .waitForLockWaiters(1)
          .then(async () => expect((await k.ctx.sql.begin((tx) => tx`SELECT 1 FROM members WHERE id = ${low} FOR UPDATE SKIP LOCKED`)).length).toBe(0))
          .finally(release);
        done(await going);
      });
      await step('外出刷卡和一笔「会员卡加挂账、替留下的先付」的普通结账同时办：都成，不互相等死（消费单号先占住）', async () => {
        const [a, b] = [await member([50000, 0]), await member([50000, 0])];
        const [out] = await enter(a);
        const [x, y] = await enter(b, null);
        const items = await itemsOf([out!]);
        const pays = [await card(out!, 8800)];
        const body = {
          clientKey: randomUUID(),
          visitIds: [x],
          expectedTotal: 8800,
          payments: [await card(x!, 5000), { method: 'on_account', accountId, signer: '李会计', amount: 3800 }, cash(8800)],
          stays: [{ visitId: y, amount: 8800 }],
        };
        // 普通结账已经取了消费单号、停在协议单位上；这时来的外出要停在消费单号上，不能先拿走押金号
        const release = await k.hold((tx) => tx`SELECT id FROM ar_accounts WHERE id = ${accountId} FOR UPDATE`);
        const first = api(k.app, k.duty, 'POST', '/api/frontdesk/checkouts', body);
        const second = k.waitForLockWaiters(1).then(() => away(items, pays));
        await k.waitForLockWaiters(2).finally(release);
        expect((await Promise.all([first, second])).map((r) => [r.status, errorCode(r)])).toEqual([
          [200, undefined],
          [200, undefined],
        ]);
        await booksOk();
      });
    });
  });
}

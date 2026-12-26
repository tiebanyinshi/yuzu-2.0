// 储值按每笔充值分开扣：真库上的记账（docs/WALLET_LOTS.md 第 2–4、7 节，迁移 1127）。
//   · 没启用时一行批都不写；启用当天切换，余额一分不差；
//   · 消费、撤销、到期、期初、合并、线上充值都同步写批，自检与日结都平；
//   · 撤销启用以前的消费补回去；退过款的、锁着的批不能撤销；并发消费不多扣；漏写批账时数据库不让提交；
//   · 门店之间的储值结算按每一批的收款门店算；启用日期只有店主能填、到了不能改。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { test } from './steps';
import { DEDUCTION_RULES } from '../src/shared/deduction';
import { businessDateOf } from '../src/shared/business-date';
import { shiftDate } from '../src/shared/labels';
import { fundsOf, lotRefundable, splitWallet } from '../src/shared/wallet-lots';
import type { Actor } from '../src/server/lib/context';
import { mergeMember } from '../src/server/modules/member-admin';
import { applyOpeningImport, voidOpeningBalance } from '../src/server/modules/opening';
import { computeSettlement } from '../src/server/modules/settlement';
import { storeSettlement } from '../src/server/modules/stores';
import { lockMember } from '../src/server/modules/wallet-core';
import { holdLots, openLots, previewLots, releaseLots, sweepWalletLots, walletLotChecks } from '../src/server/modules/wallet-lots';
import { rechargeOnline } from '../src/server/modules/wallet-online';
import { consume, recharge, reverse } from '../src/server/modules/wallet';
import { createStaff } from '../src/server/modules/staff';
import { expireMemberBonus } from '../src/server/modules/bonus';
import { runInStore } from '../src/server/lib/store-context';
import { upsertSetting } from '../src/server/lib/store-settings';
import { api, balanceOf, createMember, refundRequestFor, login, PASSWORD, setRule, setup, type TestContext } from './helpers';

const DAY = 86_400_000;
let ctx: TestContext;
let owner: Actor;
let deps: { sql: TestContext['sql']; config: TestContext['config'] };
let today: string;

const enable = (from: string | null) => ctx.sql.begin((tx) => upsertSetting(tx, 'wallet_lots_from', from, ctx.ownerId));
/** 充值（自定义赠金）；days：几天前 */
const topUp = async (memberId: number, paid: number, bonus = 0, days = 0) => {
  const r = await recharge(
    deps,
    { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: paid, bonusAmount: bonus, bonusMode: 'custom', paymentMethod: 'cash', paymentConfirmed: true },
    { actor: owner, at: new Date(Date.now() - days * DAY) },
  );
  if (r.type !== 'recharge') throw new Error('unexpected');
  return r.recharge.id;
};
const spend = async (memberId: number, amount: number, days = 0) => {
  const r = await consume(
    deps,
    { idempotencyKey: randomUUID(), memberId, customLines: [{ name: '测试消费', amount }], expectedTotal: amount },
    { actor: owner, at: new Date(Date.now() - days * DAY) },
  );
  if (r.type !== 'consume') throw new Error('unexpected');
  return r.consumption;
};
const undo = (consumptionId: number) => reverse(deps, consumptionId, { idempotencyKey: randomUUID(), reason: '测试撤销' }, { actor: owner });
const lotRows = (memberId: number) =>
  ctx.sql<{ id: number; source: string; principal: number; principalLeft: number; bonusUsed: number; bonus: number; storeId: number }[]>`
    SELECT l.id, l.source, l.principal, l.principal_left, l.bonus_used, l.store_id,
           coalesce((SELECT sum(remaining) FROM bonus_lots b WHERE b.wallet_lot_id = l.id), 0)::bigint AS bonus
    FROM wallet_lots l WHERE l.member_id = ${memberId} ORDER BY l.occurred_at, l.id`;
const brief = async (memberId: number) => (await lotRows(memberId)).map((l) => [l.source, l.principalLeft, l.bonus, l.bonusUsed]);
const assertSound = async () => {
  for (const c of await walletLotChecks(ctx.sql)) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  for (const c of (await computeSettlement(ctx.sql, today, today)).checks) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  // 充值当日的消费比例与收款前开班不是这里要测的
  await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { rechargeSpendPct: null, requireOpenShift: false });
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await enable(null);
  await setRule(ctx, 'principal_first');
});

test('启用日期：只有店主能填，只能填明天或以后；到日子以前能改、能清空；没动它的保存照常', async () => {
  const put = (cookie: string, body: Record<string, unknown>) => api(ctx.app, cookie, 'PUT', '/api/settings', body);
  await createStaff(ctx.sql, { username: 'lotsmgr', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  const manager = await login(ctx.app, 'lotsmgr');
  const calendar = businessDateOf(new Date(), ctx.config.timezone, 0);
  expect((await put(manager, { walletLotsFrom: shiftDate(calendar, 1) })).status).toBe(403);
  expect((await put(ctx.owner, { walletLotsFrom: calendar })).body.error.code).toBe('WALLET_LOTS_DATE');
  expect((await put(ctx.owner, { walletLotsFrom: shiftDate(calendar, 1) })).body.walletLotsFrom).toBe(shiftDate(calendar, 1));
  expect((await put(ctx.owner, { walletLotsFrom: shiftDate(calendar, 9), storeName: '改名' })).body.walletLotsFrom).toBe(shiftDate(calendar, 9));
  expect((await put(ctx.owner, { walletLotsFrom: null })).body.walletLotsFrom).toBeNull();
  // 到了那一天：不能改、不能清空；整份带着原值保存别的设置照常
  await enable(calendar);
  for (const next of [null, shiftDate(calendar, 3)]) expect((await put(ctx.owner, { walletLotsFrom: next })).body.error.code).toBe('WALLET_LOTS_STARTED');
  expect((await put(ctx.owner, { walletLotsFrom: calendar, storeName: '再改名' })).status).toBe(200);
});

test('启用日按营业日算：北京时间凌晨还是前一个营业日，到切换点才启用', async () => {
  const m = await createMember(ctx, '凌晨');
  await topUp(m.id, 1000);
  await enable('2027-03-10');
  const seen = (iso: string) => previewLots(ctx.sql, 'Asia/Shanghai', m.id, new Date(iso));
  expect(await seen('2027-03-09T18:00:00Z')).toBeNull(); // 3 月 10 日 02:00
  expect(await seen('2027-03-09T21:59:59Z')).toBeNull(); // 05:59:59
  expect(await seen('2027-03-09T22:00:00Z')).toHaveLength(1); // 06:00
});

test('没启用：不写批，页面照旧按总额算', async () => {
  const m = await createMember(ctx, '没启用');
  await topUp(m.id, 10_000, 1000);
  await undo((await spend(m.id, 3000)).id);
  expect(await lotRows(m.id)).toEqual([]);
  const [row] = await ctx.sql<{ at: Date | null; moves: number }[]>`SELECT wallet_lots_at AS at, (SELECT count(*)::int FROM wallet_lot_moves) AS moves FROM members WHERE id = ${m.id}`;
  expect(row).toEqual({ at: null, moves: 0 });
  const detail = (await api(ctx.app, ctx.owner, 'GET', `/api/members/${m.id}`)).body;
  expect('lots' in detail).toBe(false);
  // 会员折扣省了多少：从这一版起都记，工作台直接扣款没有折扣
  const [c] = await ctx.sql<{ saved: number }[]>`SELECT discount_saved AS saved FROM consumptions WHERE member_id = ${m.id}`;
  expect(c!.saved).toBe(0);
});

test('切换：余额一分不差，读页面不写库，记账时当场分，每分钟任务分其余的', async () => {
  const m = await createMember(ctx, '切换一');
  const n = await createMember(ctx, '切换二');
  await topUp(m.id, 10_000, 500, 3);
  await topUp(m.id, 5000, 250, 2);
  await spend(m.id, 3000, 1);
  await topUp(n.id, 2000, 100, 1);
  const before = await balanceOf(ctx, m.id);
  await enable(today);
  // 只读：现算一份，不写库
  const seen = await previewLots(ctx.sql, ctx.config.timezone, m.id);
  expect(seen!.map((l) => [l.principal, l.bonus])).toEqual([[7000, 500], [5000, 250]]); // prettier-ignore
  expect(await lotRows(m.id)).toEqual([]);
  const preview = splitWallet(8000, { principal: before.principal, bonus: before.bonus, lots: seen }, 'principal_first');
  const c = await spend(m.id, 8000);
  expect([c.principalAmount, c.bonusAmount]).toEqual(preview.ok ? [preview.principal, preview.bonus] : null);
  expect(await brief(m.id)).toEqual([['recharge', 0, 0, 500], ['recharge', 4500, 250, 0]]); // prettier-ignore
  await sweepWalletLots(deps);
  expect(await brief(n.id)).toEqual([['recharge', 2000, 100, 0]]);
  expect(await balanceOf(ctx, n.id)).toEqual({ principal: 2000, bonus: 100 });
  expect(await sweepWalletLots(deps)).toBe(0);
  await assertSound();
  // 启用日前后几天的日结都平
  for (const d of [-3, -2, -1]) {
    for (const c of (await computeSettlement(ctx.sql, shiftDate(today, d), today)).checks) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  }
});

test('分批任务：一位对不上账的一直失败，后面的照样分', async () => {
  const bad = await createMember(ctx, '对不上');
  const good = await createMember(ctx, '对得上');
  await topUp(good.id, 500);
  await ctx.sql`UPDATE members SET bonus_balance = 7 WHERE id = ${bad.id}`;
  await enable(today);
  await expect(sweepWalletLots(deps)).rejects.toThrow(/储值批次与余额不一致/);
  expect(await brief(good.id)).toEqual([['recharge', 500, 0, 0]]);
  expect(await lotRows(bad.id)).toEqual([]);
  await ctx.sql`UPDATE members SET bonus_balance = 0 WHERE id = ${bad.id}`;
  expect(await sweepWalletLots(deps)).toBe(1);
  await assertSound();
});

test('三种扣款顺序：先充的先花，撤销原样回到原来的批，能退的 = 充的 − 花的', async () => {
  await enable(today);
  for (const rule of DEDUCTION_RULES) {
    await setRule(ctx, rule);
    const m = await createMember(ctx, `顺序 ${rule}`);
    await topUp(m.id, 10_000, 500);
    await topUp(m.id, 5000, 250);
    const fresh = await brief(m.id);
    const c = await spend(m.id, 12_000);
    const lots = await lotRows(m.id);
    expect(lots.map((l) => l.principalLeft + l.bonus)).toEqual([0, 3750]);
    expect(lots.map((l) => lotRefundable(l, { deductBonusUsed: true }).out)).toEqual([0, 3500]);
    // 页面拿到的各批与服务端扣的一致
    const detail = (await api(ctx.app, ctx.owner, 'GET', `/api/members/${m.id}`)).body;
    const p = splitWallet(700, fundsOf(detail), rule);
    const next = await spend(m.id, 700);
    expect(p.ok && [p.principal, p.bonus]).toEqual([next.principalAmount, next.bonusAmount]);
    await undo(c.id);
    await undo(next.id);
    expect(await brief(m.id)).toEqual(fresh);
  }
  await assertSound();
});

test('确认时的构成与按批算的不一致：拒绝并带上各批余额', async () => {
  await enable(today);
  await setRule(ctx, 'proportional');
  const m = await createMember(ctx, '构成核对');
  await topUp(m.id, 10_000, 5000);
  await topUp(m.id, 10_000, 0);
  // 按总额比例是赠金 600，按第一批的比例是 1000
  const body = { idempotencyKey: randomUUID(), memberId: m.id, customLines: [{ name: '测试消费', amount: 3000 }], expectedTotal: 3000 };
  const bad = await api(ctx.app, ctx.owner, 'POST', '/api/consumptions', { ...body, expectedSplit: { principal: 2400, bonus: 600 } });
  expect(bad.status).toBe(409);
  expect(bad.body.error.code).toBe('SPLIT_CHANGED');
  expect(bad.body.error.details.split).toEqual({ principal: 2000, bonus: 1000 });
  expect(bad.body.error.details.balance.lots).toHaveLength(2);
  const ok = await api(ctx.app, ctx.owner, 'POST', '/api/consumptions', { ...body, expectedSplit: { principal: 2000, bonus: 1000 } });
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
});

test('撤销启用以前的消费：从最近一批往前补；启用以后花掉的还能各自撤销，不超过起始本金', async () => {
  const m = await createMember(ctx, '旧消费');
  await topUp(m.id, 1000, 0, 5);
  await topUp(m.id, 1000, 300, 4);
  await topUp(m.id, 1000, 0, 3);
  const old1 = await spend(m.id, 1500, 2); // 剩 1500：第二批 500、第三批 1000
  await setRule(ctx, 'bonus_first');
  const old2 = await spend(m.id, 200, 1); // 只花赠金
  await enable(today);
  const now = await spend(m.id, 700); // 第二批：赠金 100 + 本金 500，第三批本金 100
  expect(await brief(m.id)).toEqual([['recharge', 0, 0, 0], ['recharge', 0, 0, 100], ['recharge', 900, 0, 0]]); // prettier-ignore
  await undo(old1.id);
  // 补回 1500：第二批缺 500（启用以后花的 500 不占），第一批缺 1000
  expect(await brief(m.id)).toEqual([['recharge', 1000, 0, 0], ['recharge', 500, 0, 100], ['recharge', 900, 0, 0]]); // prettier-ignore
  await undo(old2.id);
  await undo(now.id);
  expect(await brief(m.id)).toEqual([['recharge', 1000, 0, 0], ['recharge', 1000, 300, 0], ['recharge', 1000, 0, 0]]); // prettier-ignore
  await assertSound();
});

test('赠金到期：作废的不算花掉的，能退的不变；撤销回到已到期的赠金随即作废', async () => {
  await enable(today);
  await setRule(ctx, 'bonus_first');
  const m = await createMember(ctx, '到期');
  await topUp(m.id, 10_000, 1000);
  await ctx.sql`ALTER TABLE bonus_lots DISABLE TRIGGER bonus_lots_guard`;
  await ctx.sql`UPDATE bonus_lots SET expires_at = now() + interval '1 day' WHERE member_id = ${m.id}`;
  await ctx.sql`ALTER TABLE bonus_lots ENABLE TRIGGER bonus_lots_guard`;
  const c = await spend(m.id, 400);
  await expireMemberBonus(deps, m.id, new Date(Date.now() + 2 * DAY));
  expect(await brief(m.id)).toEqual([['recharge', 10_000, 0, 400]]);
  await reverse(deps, c.id, { idempotencyKey: randomUUID(), reason: '测试撤销' }, { actor: owner, at: new Date(Date.now() + 2 * DAY) });
  expect(await brief(m.id)).toEqual([['recharge', 10_000, 0, 0]]);
  for (const x of await walletLotChecks(ctx.sql)) expect(x.ok, x.detail).toBe(true);
});

test('退过款的批、锁着的批：不能撤销、不能花、不能合并；解开以后照常', async () => {
  await enable(today);
  const m = await createMember(ctx, '锁批');
  await topUp(m.id, 1000);
  await topUp(m.id, 2000);
  const c = await spend(m.id, 300);
  const [first, second] = await openLots(ctx.sql, m.id);
  const requestId = await refundRequestFor(ctx, m.id);
  await ctx.sql.begin(async (tx) => {
    await lockMember(tx, m.id);
    await holdLots(tx, [first!.id], requestId);
  });
  await expect(undo(c.id)).rejects.toMatchObject({ code: 'LOT_HELD' });
  await expect(spend(m.id, 2001)).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE', message: expect.stringContaining('正在办退款') });
  await spend(m.id, 100);
  expect(await brief(m.id)).toEqual([['recharge', 700, 0, 0], ['recharge', 1900, 0, 0]]); // prettier-ignore
  await expect(ctx.sql.begin((tx) => holdLots(tx, [first!.id, second!.id], requestId + 1))).rejects.toMatchObject({ code: 'LOT_HELD' });
  await ctx.sql.begin((tx) => releaseLots(tx, requestId));
  await ctx.sql`UPDATE wallet_lots SET refunded_at = now() WHERE id = ${first!.id}`;
  await expect(undo(c.id)).rejects.toMatchObject({ code: 'LOT_REFUNDED' });
  expect((await balanceOf(ctx, m.id)).principal).toBe(2600);
  await assertSound();
});

test('合并：每一批搬过去，保留先后、花掉的赠金；锁着的不能合并', async () => {
  await enable(today);
  await setRule(ctx, 'bonus_first');
  const a = await createMember(ctx, '合并来源');
  const b = await createMember(ctx, '合并目标');
  await topUp(a.id, 5000, 500, 9);
  await topUp(b.id, 3000, 0, 5);
  await topUp(a.id, 2000, 100, 1);
  // 昨天花的（今天有储值消费不能合并）；昨天还没启用时按总额扣，启用以后再花一笔要记在今天，所以直接把启用日提前
  await enable(shiftDate(today, -3));
  await spend(a.id, 200, 1);
  const bal = await balanceOf(ctx, a.id);
  const merge = () => mergeMember(deps, a.id, { clientKey: randomUUID(), targetId: b.id, reason: '同一个人', expectedPrincipal: bal.principal, expectedBonus: bal.bonus }, { actor: owner });
  const [first] = await openLots(ctx.sql, a.id);
  const requestId = await refundRequestFor(ctx, a.id);
  await ctx.sql.begin((tx) => holdLots(tx, [first!.id], requestId));
  await expect(merge()).rejects.toMatchObject({ code: 'LOT_HELD' });
  await ctx.sql.begin((tx) => releaseLots(tx, requestId));
  await merge();
  expect(await brief(a.id)).toEqual([['recharge', 0, 0, 0], ['recharge', 0, 0, 0]]); // prettier-ignore
  expect(await brief(b.id)).toEqual([['merge', 5000, 300, 200], ['recharge', 3000, 0, 0], ['merge', 2000, 100, 0]]); // prettier-ignore
  await undo((await spend(b.id, 5400)).id);
  expect(await balanceOf(ctx, b.id)).toEqual({ principal: 10_000, bonus: 400 });
  await assertSound();
});

test('期初导入与作废、线上充值：同步写批', async () => {
  await enable(today);
  const csv = '姓名,手机号,本金,赠金\n期初会员,16699900001,1000.00,50.00\n';
  const r = await applyOpeningImport(deps, { csv, source: 'EBC', fileName: 'a.csv', note: '', clientKey: randomUUID() }, { actor: owner });
  expect(r.total).toBe(1);
  const [m] = await ctx.sql<{ id: number; openingId: number }[]>`SELECT m.id, b.id AS opening_id FROM members m JOIN opening_balances b ON b.member_id = m.id WHERE m.phone = '16699900001'`;
  expect(await brief(m!.id)).toEqual([['opening', 100_000, 5000, 0]]);
  await voidOpeningBalance(deps, m!.openingId, { reason: '导错了' }, { actor: owner });
  expect(await brief(m!.id)).toEqual([['opening', 0, 0, 0]]);
  await ctx.sql.begin((tx) => rechargeOnline(tx, deps, { memberId: m!.id, paidAmount: 2_000_000, planId: null, paymentRef: `T${randomUUID()}`, orderNo: 'MP1' }));
  expect((await brief(m!.id))[1]!.slice(0, 2)).toEqual(['recharge', 2_000_000]);
  // 启用前就有余额的老会员导期初：原来的余额还在原来那笔充值上，不算到期初头上
  await enable(null);
  const old = await createMember(ctx, '期初老会员', '16699900002');
  await topUp(old.id, 3000, 200, 2);
  await enable(today);
  await applyOpeningImport(deps, { csv: '姓名,手机号,本金,赠金\n期初老会员,16699900002,10.00,0.00\n', source: 'EBC', fileName: 'b.csv', note: '', clientKey: randomUUID() }, { actor: owner });
  expect(await brief(old.id)).toEqual([['recharge', 3000, 200, 0], ['opening', 1000, 0, 0]]); // prettier-ignore
  await assertSound();
});

test('同一会员并发消费：不多扣，批账照平', async () => {
  await enable(today);
  const m = await createMember(ctx, '并发');
  await topUp(m.id, 1000, 100);
  await topUp(m.id, 1000, 100);
  const all = await Promise.allSettled(Array.from({ length: 12 }, () => spend(m.id, 250)));
  expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(8);
  expect((await brief(m.id)).map((l) => l.slice(1, 3))).toEqual([[0, 0], [100, 100]]); // prettier-ignore
  await assertSound();
});

test('漏写批账：数据库不让提交', async () => {
  await enable(today);
  const m = await createMember(ctx, '漏写');
  await topUp(m.id, 1000);
  await expect(
    ctx.sql.begin(async (tx) => {
      const member = await lockMember(tx, m.id);
      await tx`UPDATE members SET principal_balance = ${member.principalBalance + 500} WHERE id = ${m.id}`;
    }),
  ).rejects.toThrow(/储值批次与余额不一致/);
  expect((await balanceOf(ctx, m.id)).principal).toBe(1000);
});

test('随机一串业务（换扣款顺序、撤销、到期、启用前后）：每一步余额 = 各批之和', async () => {
  // 固定种子的伪随机，红了能原样重来
  let seed = 20261225;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 6; round++) {
    await enable(null);
    const m = await createMember(ctx, `随机 ${round}`);
    const open: number[] = [];
    for (let i = 0; i < 36; i++) {
      if (i === 12) await enable(today);
      const b = await balanceOf(ctx, m.id);
      const total = b.principal + b.bonus;
      const op = rnd(10);
      if (total === 0 || op < 3) await topUp(m.id, 1 + rnd(50_000), rnd(8000));
      else if (op < 7) open.push((await spend(m.id, 1 + rnd(total))).id);
      else if (op < 9 && open.length) await undo(open.splice(rnd(open.length), 1)[0]!);
      else await setRule(ctx, DEDUCTION_RULES[rnd(3)]!);
      if (i >= 12) {
        const after = await balanceOf(ctx, m.id);
        const lots = await openLots(ctx.sql, m.id);
        expect(lots.reduce((s, l) => s + l.principal, 0)).toBe(after.principal);
        expect(lots.reduce((s, l) => s + l.bonus, 0)).toBe(after.bonus);
      }
    }
  }
  await assertSound();
});

test('押着的储值押金结账时先退回原来的批再扣：核对页给的各批余额与入账一致；反结账原样回去', async () => {
  // 押金一笔收在启用以前、一笔收在启用以后：都要按退回以后的各批算
  await setRule(ctx, 'proportional');
  const m = await createMember(ctx, '押金按批');
  await topUp(m.id, 20_000, 5000, 3);
  await topUp(m.id, 200_000, 0, 2);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'L', from: 1, to: 3, width: 3, zone: 'male' })).status).toBe(200);
  const items = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '按批项目', category: '保健', price: 34_000 });
  const itemId = items.body.items.find((i: { name: string }) => i.name === '按批项目').id;
  const inn = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'L001', zone: 'male', memberId: m.id }] });
  expect(inn.status, JSON.stringify(inn.body)).toBe(201);
  const visitId = inn.body.visits[0].id as number;
  const deposit = async () => {
    const v = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body;
    const p = splitWallet(6000, fundsOf(v.member), 'proportional');
    if (!p.ok) throw new Error('不够');
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, {
      clientKey: randomUUID(),
      reason: '外出留牌',
      amount: 6000,
      method: 'wallet',
      expectedSplit: { principal: p.principal, bonus: p.bonus },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return v.member.lots as unknown;
  };
  expect(await deposit()).toBeUndefined();
  await enable(today);
  expect(await deposit()).toHaveLength(2);
  const charge = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 34_000 });
  expect(charge.status, JSON.stringify(charge.body)).toBe(200);
  const pre = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
  const seen = pre.members[0];
  expect(seen.lots.map((l: { principal: number; bonus: number }) => [l.principal, l.bonus])).toEqual([[20_000, 5000], [200_000, 0]]); // prettier-ignore
  const split = splitWallet(pre.totalAmount, fundsOf(seen), 'proportional');
  if (!split.ok) throw new Error('不够');
  const done = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: pre.totalAmount,
    payments: [{ method: 'wallet', memberId: m.id, amount: pre.totalAmount, expectedSplit: { principal: split.principal, bonus: split.bonus } }],
  });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  expect(await brief(m.id)).toEqual([['recharge', 0, 0, 5000], ['recharge', 225_000 - pre.totalAmount, 0, 0]]); // prettier-ignore
  const undone = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { clientKey: randomUUID(), reason: '测试反结账' });
  expect(undone.status, JSON.stringify(undone.body)).toBe(200);
  expect(await brief(m.id)).toEqual([['recharge', 20_000, 5000, 0], ['recharge', 200_000, 0, 0]]); // prettier-ignore
  await assertSound();
});

test('门店之间的储值结算：按每一批的收款门店，撤销冲回', async () => {
  await enable(today);
  const [two] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) SELECT 'S2', '二店', entity_id FROM stores WHERE id = 1 RETURNING id`;
  const stores = [{ id: 1, code: 'S1', name: '本店' }, { id: Number(two!.id), code: 'S2', name: '二店' }]; // prettier-ignore
  const base = await storeSettlement(ctx.sql, today, today, stores);
  const m = await createMember(ctx, '跨店');
  await topUp(m.id, 1000);
  await runInStore(Number(two!.id), () => topUp(m.id, 2000, 100));
  // 在本店花 1500：第一批 1000 是本店自己收的，第二批 500 是二店收的
  const c = await spend(m.id, 1500);
  const pairs = async () => (await storeSettlement(ctx.sql, today, today, stores)).pairs.filter((p) => p.homeStoreId === Number(two!.id));
  expect(base.pairs).toEqual([]);
  expect(await pairs()).toEqual([{ homeStoreId: Number(two!.id), spendStoreId: 1, count: 1, principal: 500, bonus: 0 }]);
  await undo(c.id);
  expect(await pairs()).toEqual([]);
  // 在二店花本店收的钱
  await runInStore(Number(two!.id), () => spend(m.id, 400));
  expect((await storeSettlement(ctx.sql, today, today, stores)).pairs).toEqual([{ homeStoreId: 1, spendStoreId: Number(two!.id), count: 1, principal: 400, bonus: 0 }]);
});

test('有会员分好批以后不能再改启用日期；老的退储值办法不能再用', async () => {
  const put = (cookie: string, walletLotsFrom: string | null) => api(ctx.app, cookie, 'PUT', '/api/settings', { walletLotsFrom });
  // 前面的用例已经有会员分好批：不能再改
  expect((await put(ctx.owner, shiftDate(today, 5))).body.error.code).toBe('WALLET_LOTS_STARTED');
  const m = await createMember(ctx, '退款');
  await enable(today);
  await topUp(m.id, 1000);
  const plan = await api(ctx.app, ctx.owner, 'GET', `/api/members/${m.id}/refund-plan`);
  expect(plan.body.blocked).toContain('新的退款规则已经启用');
});

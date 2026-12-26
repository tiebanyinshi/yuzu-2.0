// 团员结账收港元、预付「照原方式转记」的标记（店主 2026-12-18 CX100「汇率与找零照普通结账」，docs/CASHIER_REVAMP.md 第 15.8 节，迁移 1137 / 1138）：
//   · 港元：汇率、够不够付与普通结账同一个函数（hkdOf），对不上整笔拒绝、什么都不记；押金金额记折成人民币的收款额，实给、汇率、折合、找零记在这笔上；
//   · 原样重提拿回原结果（交班以后也一样）；同编号换内容、两个编号同时到都只成一笔；交班先拿到班次的整笔拒绝；
//   · 交班：应有港元加上实给的，应有人民币现金扣掉折成的（只少了找零）；一笔港元付几张的只在第一段记，不重复数；
//   · 团队最后一起结账：抵扣行就是普通现金抵扣，现金收退相抵、港元不动；漏带、只抵一部分照现金预付的规矩（写退给谁、退人民币）；
//     离场以后不能单独退；反结账退人民币现金、港元不动，重结要重新收；自检与日结全过；
//   · 「照原方式转记」标记（carried）管着三处：分账算不算它付过、能不能单独退、最后结账是转过去还是退回原卡——同一笔储值预付带不带标记，三处都不一样。
//     刷会员卡离场整套在 tests/team-leave-wallet-cx103.test.ts，挂账的在 tests/team-leave-account-cx100.test.ts，团购券在 tests/team-leave-group-buy-cx100.test.ts。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview, ShiftRecord } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupBookingDetail, GroupPackage, TeamLeavePlan, TeamSplit } from '@shared/group-reception';
import type { SettlementSummary } from '@shared/types';
import { createStaff } from '../src/server/modules/staff';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let today: string;
let fruit = 0;
let packageId = 0;
const PRICE: Record<number, number> = {};
const RATE = 920_000; // 1 港元 = 0.92 人民币
/** 自己付 ¥88，客人给 HK$100：折 ¥92，找 ¥4 */
const HKD100 = { method: 'cash', amount: 8800, ref: '', hkd: { tendered: 10000, ratePpm: RATE } };

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
let teams = 0;
/** 一个团：第一张是主手牌；门票挂主，果盘团员自己付（每位团员挂一份 ¥88） */
const team = async (codes: string[], post: string[] = codes.slice(1)) => {
  teams += 1;
  const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', {
    clientKey: randomUUID(),
    businessDate: today,
    leaderName: '负责人',
    teamName: `港元团${teams}`,
    expectedCount: codes.length,
    packageId,
  });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: b.body.id,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const ids = Object.fromEntries(r.body.visits.map((v) => [v.tagCode, v.id])) as Record<string, number>;
  for (const c of post) {
    const x = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[c]}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: fruit, quantity: 1 }],
      expectedTotal: PRICE[fruit],
    });
    expect(x.status, JSON.stringify(x.body)).toBe(200);
  }
  return codes.map((c) => ids[c]!);
};
const plan = async (ids: number[]) => (await api<{ plan: TeamLeavePlan }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`)).body.plan;
const split = async (visitId: number) => (await api<{ split: TeamSplit }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team-split`)).body.split;
/** 团员结账离场：照收银台页面发的（一张不带 with） */
const leave = (p: TeamLeavePlan, payments: unknown[], key = randomUUID()) => {
  const [lead, ...rest] = p.splits;
  return api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${lead!.visitId}/team-leave`, {
    clientKey: key,
    expectedMaster: lead!.masterAmount,
    expectedSelf: lead!.selfAmount,
    ...(rest.length ? { with: rest.map((s) => ({ visitId: s.visitId, expectedMaster: s.masterAmount, expectedSelf: s.selfAmount })) } : {}),
    ...(payments.length ? { payments } : {}),
  });
};
interface Dep {
  id: number;
  depositNo: string;
  amount: number;
  method: string;
  status: string;
  carried: boolean;
  fxCurrency: string | null;
  fxTendered: number | null;
  fxRatePpm: number | null;
  fxWorth: number | null;
  fxChange: number | null;
}
const deposits = (visitId: number) =>
  ctx.sql<Dep[]>`
    SELECT id::int AS id, deposit_no, amount::int AS amount, method, status, carried, fx_currency, fx_tendered, fx_rate_ppm, fx_worth, fx_change
    FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const fx100 = { fxCurrency: 'HKD', fxTendered: 10000, fxRatePpm: RATE, fxWorth: 9200, fxChange: 400 };
const noFx = { fxCurrency: null, fxTendered: null, fxRatePpm: null, fxWorth: null, fxChange: null };
const leftAt = async (visitId: number) => (await ctx.sql<{ at: string | null }[]>`SELECT team_left_at AS at FROM visits WHERE id = ${visitId}`)[0]!.at;
const shift = async (cookie = ctx.clerk) => (await api<{ shift: ShiftRecord }>(ctx.app, cookie, 'GET', '/api/shifts/current')).body.shift;
const hkdOf = (s: ShiftRecord) => s.summary.hkd ?? { count: 0, expected: 0, worth: 0 };
const closeShift = (s: ShiftRecord) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${s.id}/close`, {
    countedCash: Math.max(0, s.summary.cash.expected),
    expectedCash: s.summary.cash.expected,
    ...(s.summary.hkd ? { countedHkd: s.summary.hkd.expected, expectedHkd: s.summary.hkd.expected } : {}),
  });
const openShift = async () => expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 100000 })).status).toBe(200);
type Offset = { method: string; amount: number; ref: string; depositNo: string };
/** 最后一起结账：抵扣行照页面带（change 改这几行：漏带、只抵一部分），剩下的收现金 */
const settle = async (ids: number[], change: (offsets: Offset[]) => Offset[] = (x) => x, extra: object = {}, cookie = ctx.clerk) => {
  const p = (await api<CheckoutPreview>(ctx.app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const offsets = change((p.deposits ?? []).filter((d) => d.method === 'cash').map((d) => ({ method: d.method, amount: d.amount, ref: `预付 ${d.depositNo} 抵扣`, depositNo: d.depositNo })));
  const cash = due - offsets.reduce((n, o) => n + o.amount, 0);
  const res = await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    expectedLineDiscount: p.lineDiscountAmount,
    payments: [...offsets, ...(cash > 0 ? [{ method: 'cash', amount: cash }] : [])],
    ...extra,
  });
  return { res, due, cash };
};
/** 前台自检与今天日结的核对全部通过 */
const booksOk = async () => {
  const checks = (await api<{ checks?: { name?: string; ok: boolean }[] }>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body;
  const list = (Array.isArray(checks) ? checks : checks.checks) as { ok: boolean }[];
  expect(list.length).toBeGreaterThan(0);
  expect(list.filter((c) => !c.ok)).toEqual([]);
  const s = (await api<SettlementSummary>(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body;
  expect(s.checks.filter((c) => !c.ok)).toEqual([]);
};
/** 在单独连接里开一个事务持锁，返回释放函数（写法同 tests/shift-boundary.test.ts） */
async function hold(statement: (tx: typeof ctx.sql) => Promise<unknown>) {
  const conn = await ctx.sql.reserve();
  await conn.unsafe('BEGIN');
  await statement(conn as unknown as typeof ctx.sql);
  return async () => {
    await conn.unsafe('ROLLBACK');
    conn.release();
  };
}
async function waitForLockWaiters(n: number) {
  for (let i = 0; i < 100; i++) {
    const [row] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n >= n) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待 ${n} 个锁等待者超时`);
}
/** 卡住这张手牌：离场的几笔都排在它后面 */
const holdTag = (tagCode: string) => hold((tx) => tx`SELECT id FROM hand_tags WHERE code = ${tagCode} FOR UPDATE`);

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx); // 开头取一次「今天」，后面一直用：别碰上营业日切换（R40）
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 99, width: 3, zone: 'male' })).status).toBe(200);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '饮品', price: 8800 });
  fruit = r.body.items.find((i: { name: string }) => i.name === '果盘').id as number;
  PRICE[fruit] = 8800;
  const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    defaultPayMode: 'partial_self',
    code: 'HKD-A',
    name: '门票挂主',
    rules: { coverTicket: true, includedCategories: [] },
  });
  expect(pk.status, JSON.stringify(pk.body)).toBe(200);
  packageId = pk.body.find((p) => p.code === 'HKD-A')!.id;
  await openShift();
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('CX100 团员结账收港元', async ({ step }) => {
  await step('没设汇率、汇率过时、不够付、不是现金的都拒绝，和普通结账同一个错误码；没离场、什么都没记', async () => {
    const [master, a] = await team(['K001', 'K002', 'K003']);
    const p = (await plan([a!]))!;
    expect(p.needPrepay).toBe(8800);
    const none = await leave(p, [HKD100]);
    expect([none.status, code(none)]).toEqual([422, 'HKD_DISABLED']);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { hkdRatePpm: RATE })).status).toBe(200);
    const stale = await leave(p, [{ ...HKD100, hkd: { tendered: 10000, ratePpm: 900_000 } }]);
    expect([stale.status, code(stale)]).toEqual([409, 'HKD_RATE_CHANGED']);
    // 95.65 港元才折够 ¥88，少一港仙都不行
    const short = await leave(p, [{ ...HKD100, hkd: { tendered: 9565, ratePpm: RATE } }]);
    expect([short.status, code(short)]).toEqual([422, 'HKD_SHORT']);
    expect(short.body).toMatchObject({ error: { details: { worth: 8799, due: 9566 } } });
    expect((await leave(p, [{ ...HKD100, method: 'bank_card', ref: 'POS123456' }])).status).toBe(400);
    expect((await leave(p, [{ ...HKD100, method: 'wechat', payTxId: 1 }])).status).toBe(400);
    // 负责人先走的定金照旧只收人民币
    const m = await split(master!);
    expect(m.master).toBe(true);
    const boss = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${master}/team-leave`, {
      clientKey: randomUUID(),
      expectedMaster: m.masterAmount,
      expectedSelf: m.selfAmount,
      payments: [{ method: 'cash', amount: m.needPrepay, ref: '', hkd: { tendered: 9_000_000, ratePpm: RATE } }],
    });
    expect([boss.status, code(boss)]).toEqual([422, 'TEAM_LEAVE_HKD_MASTER']);
    for (const id of [master!, a!]) {
      expect(await leftAt(id)).toBeNull();
      expect(await deposits(id)).toEqual([]);
    }
    expect((await shift()).summary.hkd).toBeUndefined();
  });

  await step('自己付 ¥88 给 HK$100：预付记 ¥88、折合 ¥92、找 ¥4；交班应有港元加 HK$100、应有人民币少 ¥4；原样重提不多记，换了实给的拒绝', async () => {
    const [, a] = await team(['K011', 'K012', 'K013']);
    const before = await shift();
    const p = (await plan([a!]))!;
    const key = randomUUID();
    const r = await leave(p, [HKD100], key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await leftAt(a!)).not.toBeNull();
    const [d] = await deposits(a!);
    expect(d).toMatchObject({ amount: 8800, method: 'cash', status: 'held', carried: false, ...fx100 });
    const after = await shift();
    expect(after.summary.hkd).toEqual({ count: 1, expected: 10000, worth: 9200 });
    expect(after.summary.cash.expected - before.summary.cash.expected).toBe(-400);
    expect(after.summary.deposits?.received).toEqual([{ method: 'cash', count: 1, amount: 8800 }]);
    // 原样重提：拿回原结果；同编号换了实给的港元、换成人民币：拒绝
    expect((await leave(p, [HKD100], key)).status).toBe(200);
    expect(code(await leave(p, [{ ...HKD100, hkd: { tendered: 12000, ratePpm: RATE } }], key))).toBe('IDEMPOTENCY_CONFLICT');
    expect(code(await leave(p, [{ method: 'cash', amount: 8800, ref: '' }], key))).toBe('IDEMPOTENCY_CONFLICT');
    expect(await deposits(a!)).toHaveLength(1);
    expect((await shift()).summary.hkd).toEqual({ count: 1, expected: 10000, worth: 9200 });
    // 离场以后不能单独退
    const refund = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${d!.id}/refund`, { clientKey: randomUUID() });
    expect([refund.status, code(refund)]).toEqual([409, 'TEAM_LEFT']);
  });

  await step('同时到：同编号换内容一成一拒，同编号原样两边都拿到同一笔，两个编号只成一笔', async () => {
    const [, a, b, c] = await team(['K021', 'K022', 'K023', 'K024', 'K025']);
    const start = hkdOf(await shift());
    const pa = (await plan([a!]))!;
    const key = randomUUID();
    let release = await holdTag('K022');
    let sent = [leave(pa, [HKD100], key), leave(pa, [{ method: 'cash', amount: 8800, ref: '' }], key)];
    await waitForLockWaiters(2);
    await release();
    let done = await Promise.all(sent);
    expect(done.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(code(done.find((x) => x.status === 409)!)).toBe('IDEMPOTENCY_CONFLICT');
    expect(await deposits(a!)).toHaveLength(1);

    const pb = (await plan([b!]))!;
    const same = randomUUID();
    release = await holdTag('K023');
    sent = [leave(pb, [HKD100], same), leave(pb, [HKD100], same)];
    await waitForLockWaiters(2);
    await release();
    done = await Promise.all(sent);
    expect(done.map((x) => x.status)).toEqual([200, 200]);
    expect(await deposits(b!)).toHaveLength(1);

    const pc = (await plan([c!]))!;
    release = await holdTag('K024');
    sent = [leave(pc, [HKD100]), leave(pc, [HKD100])];
    await waitForLockWaiters(2);
    await release();
    done = await Promise.all(sent);
    expect(done.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await deposits(c!)).toHaveLength(1);
    // 每位只收了一次：港元的笔数等于记成港元的预付笔数
    const n = [...(await deposits(a!)), ...(await deposits(b!)), ...(await deposits(c!))].filter((d) => d.fxCurrency === 'HKD').length;
    expect(hkdOf(await shift()).count - start.count).toBe(n);
  });

  await step('一笔港元付两张：只有第一段记港元，交班数一次；一张里港元加现金合着付', async () => {
    const [master, a, b, c, d] = await team(['K031', 'K032', 'K033', 'K034', 'K035']);
    const before = await shift();
    const p = (await plan([a!, b!]))!;
    expect(p.needPrepay).toBe(17600);
    // HK$200 折 ¥184，付 ¥176，找 ¥8
    const r = await leave(p, [{ method: 'cash', amount: 17600, ref: '', hkd: { tendered: 20000, ratePpm: RATE } }]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await deposits(a!)).toMatchObject([{ amount: 8800, method: 'cash', fxCurrency: 'HKD', fxTendered: 20000, fxRatePpm: RATE, fxWorth: 18400, fxChange: 800 }]);
    expect(await deposits(b!)).toMatchObject([{ amount: 8800, method: 'cash', ...noFx }]);
    // 一张里 HK$50（折 ¥46）加人民币 ¥42
    const pc = (await plan([c!]))!;
    const mix = await leave(pc, [
      { method: 'cash', amount: 4600, ref: '', hkd: { tendered: 5000, ratePpm: RATE } },
      { method: 'cash', amount: 4200, ref: '' },
    ]);
    expect(mix.status, JSON.stringify(mix.body)).toBe(200);
    expect(await deposits(c!)).toMatchObject([
      { amount: 4600, fxTendered: 5000, fxWorth: 4600, fxChange: 0 },
      { amount: 4200, ...noFx },
    ]);
    const after = await shift();
    expect(hkdOf(after).count - hkdOf(before).count).toBe(2);
    expect(hkdOf(after).expected - hkdOf(before).expected).toBe(25000);
    // 应有人民币：¥42 现金 − 找零 ¥8
    expect(after.summary.cash.expected - before.summary.cash.expected).toBe(4200 - 800);

    // 最后一起结账：抵扣行就是现金抵扣，收退相抵；人民币只多主手牌这次收的，港元不动
    const paid = await settle([master!, a!, b!, c!, d!]);
    expect(paid.res.status, JSON.stringify(paid.res.body)).toBe(200);
    const end = await shift();
    expect(end.summary.cash.expected - after.summary.cash.expected).toBe(paid.cash);
    expect(end.summary.hkd).toEqual(after.summary.hkd);
    for (const id of [a!, b!, c!]) expect((await deposits(id)).every((x) => x.status === 'refunded')).toBe(true);
    await booksOk();

    // 反结账：抵扣的那几笔和这次收的都从选的钱箱退人民币现金，港元不动
    const back = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${paid.res.body.id}/void`, { reason: '收错了重结', refundShiftId: end.id });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const undone = await shift();
    expect(end.summary.cash.expected - undone.summary.cash.expected).toBe(paid.due);
    expect(undone.summary.hkd).toEqual(end.summary.hkd);
    // 预付不回到押着：重新结账要重新收一遍，抵扣行也没有了
    expect(await split(a!)).toMatchObject({ prepaid: 0 });
    const again = await settle([master!, a!, b!, c!, d!]);
    expect(again.res.status, JSON.stringify(again.res.body)).toBe(200);
    expect(again.cash).toBe(again.due);
    const last = await shift();
    expect(last.summary.cash.expected - undone.summary.cash.expected).toBe(again.due);
    expect(last.summary.hkd).toEqual(undone.summary.hkd);
    await booksOk();
  });

  await step('最后一起结账漏带、只抵一部分：先写多出的人民币退给了谁，没写整笔拒绝；写了照现金退，港元不动', async () => {
    const [master, a, b] = await team(['K041', 'K042', 'K043']);
    for (const id of [a!, b!]) expect((await leave((await plan([id]))!, [HKD100])).status).toBe(200);
    const ids = [master!, a!, b!];
    const [da] = await deposits(a!);
    const [db] = await deposits(b!);
    // 漏带 b 那一行
    const miss = await settle(ids, (x) => x.filter((o) => o.depositNo !== db!.depositNo));
    expect([miss.res.status, code(miss.res)]).toEqual([422, 'DEPOSIT_RETURN_NOTE']);
    expect(miss.res.body).toMatchObject({ error: { details: { depositNo: db!.depositNo, surplus: 8800 } } });
    // a 只抵 ¥80
    const partial = (x: Offset[]) => x.map((o) => (o.depositNo === da!.depositNo ? { ...o, amount: 8000 } : o));
    expect(code((await settle(ids, partial)).res)).toBe('DEPOSIT_RETURN_NOTE');
    // 抵得比押着的多：拒绝
    expect(code((await settle(ids, (x) => x.map((o) => ({ ...o, amount: 8801 })))).res)).toBe('DEPOSIT_CHANGED');
    expect([...(await deposits(a!)), ...(await deposits(b!))].map((d) => d.status)).toEqual(['held', 'held']);
    const before = await shift();
    const ok = await settle(ids, partial, { depositReturnNote: '退给团员本人' });
    expect(ok.res.status, JSON.stringify(ok.res.body)).toBe(200);
    const after = await shift();
    // 押金整笔退 −¥176、抵扣行收 +¥168、这次收的现金：净多的是「这次收的 − 当面退的 ¥8」
    expect(after.summary.cash.expected - before.summary.cash.expected).toBe(ok.cash - 800);
    expect(after.summary.hkd).toEqual(before.summary.hkd);
    await booksOk();
  });

  await step('交班：先交了班的整笔拒绝、没离场；收过的那笔交班以后原样重提照旧拿回原结果，港元留在原来的班次', async () => {
    const [, a, b] = await team(['K051', 'K052', 'K053', 'K054']);
    const key = randomUUID();
    const pa = (await plan([a!]))!;
    expect((await leave(pa, [HKD100], key)).status).toBe(200);
    const mine = await shift();
    const pb = (await plan([b!]))!;
    // 交班先拿到班次，写交班审计时停在提交之前；这时开始的离场排在它后面
    const release = await hold((tx) => tx`LOCK TABLE audit_logs IN SHARE MODE`);
    const closing = closeShift(mine);
    await waitForLockWaiters(1);
    const late = leave(pb, [HKD100]);
    await waitForLockWaiters(2);
    await release();
    const closed = await closing;
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body).toMatchObject({ status: 'closed', expectedHkd: mine.summary.hkd!.expected, countedHkd: mine.summary.hkd!.expected });
    const r = await late;
    expect([r.status, code(r)]).toEqual([409, 'SHIFT_CLOSED']);
    expect(await leftAt(b!)).toBeNull();
    expect(await deposits(b!)).toEqual([]);
    // 原样重提：交了班也拿回原结果，不多记
    expect((await leave(pa, [HKD100], key)).status).toBe(200);
    expect(await deposits(a!)).toHaveLength(1);
    // 开新班：之前那笔不算进来，新收的算在新班次
    await openShift();
    expect((await shift()).summary.hkd).toBeUndefined();
    expect((await leave(pb, [HKD100])).status).toBe(200);
    expect((await shift()).summary.hkd).toEqual({ count: 1, expected: 10000, worth: 9200 });
    await booksOk();
  });
});

test('储值预付带不带「照原方式转记」（carried）', async ({ step }) => {
  /** 押金的保护触发器只许「押着 → 已退」：这里拿一笔普通储值预付直接改标记，前后对着看 */
  const asIs = async (run: () => Promise<unknown>) => {
    await ctx.sql`ALTER TABLE tag_deposits DISABLE TRIGGER tag_deposits_guard`;
    try {
      await run();
    } finally {
      await ctx.sql`ALTER TABLE tag_deposits ENABLE TRIGGER tag_deposits_guard`;
    }
  };
  await step('不带标记的不算付过；带了标记：算付过、不能单独退；最后结账漏带拒绝，带上整笔转过去、余额不动', async () => {
    const member = await createMember(ctx, '团员甲', '19900100001');
    const top = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(member.id, 50000, 0));
    expect(top.status, JSON.stringify(top.body)).toBe(200);
    const [master, a, b] = await team(['K061', 'K062', 'K063']);
    // 挂会员只认刷卡、扫码（CX60）：给会员发一张卡（直接写库），按卡挂
    await ctx.sql`INSERT INTO member_cards (card_no, member_id, issued_by, client_key, request_hash) VALUES ('CX100CARD1', ${member.id}, ${ctx.ownerId}, ${randomUUID()}, 'test')`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a}/member`, { via: 'card', cardNo: 'CX100CARD1' })).status).toBe(200);
    const paid = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a}/deposits`, {
      clientKey: randomUUID(),
      amount: 8800,
      method: 'wallet',
      reason: '预付当前消费',
      kind: 'current_bill_prepay',
      expectedSplit: { principal: 8800, bonus: 0 },
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    // 储值扣的预付不带标记：分账里不算付过（结账时退回原卡）；带了标记：算付过
    expect(await split(a!)).toMatchObject({ prepaid: 0, needPrepay: 8800 });
    await asIs(() => ctx.sql`UPDATE tag_deposits SET carried = true WHERE visit_id = ${a!}`);
    expect(await split(a!)).toMatchObject({ prepaid: 8800, needPrepay: 0 });
    expect((await leave((await plan([a!]))!, [])).status).toBe(200);
    const [d] = await deposits(a!);
    const refund = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${d!.id}/refund`, { clientKey: randomUUID() });
    expect([refund.status, code(refund)]).toEqual([409, 'TEAM_LEFT']);
    const balance = async () => (await ctx.sql<{ b: number }[]>`SELECT principal_balance::int AS b FROM members WHERE id = ${member.id}`)[0]!.b;
    expect(await balance()).toBe(41200);
    const lost = await settle([master!, a!, b!]);
    expect([lost.res.status, code(lost.res)]).toEqual([409, 'DEPOSIT_CARRY_REQUIRED']);
    expect(JSON.stringify(lost.res.body)).toContain(d!.depositNo);
    expect(await balance()).toBe(41200);
    expect((await deposits(a!))[0]).toMatchObject({ status: 'held', carried: true });
    const offset = { method: 'wallet', memberId: member.id, amount: 8800, expectedSplit: { principal: 8800, bonus: 0 }, ref: '', depositNo: d!.depositNo };
    const ok = await settle([master!, a!, b!], (x) => [...x, offset]);
    expect(ok.res.status, JSON.stringify(ok.res.body)).toBe(200);
    expect(await balance()).toBe(41200);
    expect((await deposits(a!))[0]).toMatchObject({ status: 'refunded', carried: true });
    await booksOk();
  });
});

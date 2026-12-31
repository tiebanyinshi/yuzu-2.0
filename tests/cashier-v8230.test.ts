// 8.2.30 收银合并（docs/V8230_CASHIER.md）：
//   · 港元现金（CM-2、CM-3）：门店设了汇率才能收；汇率按页面看到的核对；折成的人民币不够拒绝；结账单金额照旧人民币，
//     找零给人民币；交班时应有现金扣掉港元折的人民币、另按港元对实点（应有港元 = 实给的港元）；
//   · 交班盲点与大额找零是页面的事，规则能存能读（CM-4、CM-9）；
//   · 收银申请（CM-5、CM-6）：没权限的店员申请退款、反结账；有权限的人批准时按当时的数据走原来的退款单 / 反结账执行，
//     结果通知申请人；同一张结账单只能有一张待审批；有待审批时不能直接退款、反结账；单子变了的记失效；24 小时没人批自动失效；
//     不能批自己的；能撤回；同一操作编号重提不重复。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import { hkdDue, hkdWorth } from '../src/shared/cashier-v8230';
import { sweepCashierRequests } from '../src/server/modules/frontdesk/cashier-requests';
import { createStaff } from '../src/server/modules/staff';
import { api, holdLock, login, PASSWORD, setup, type TestContext, waitForLockWaiters } from './helpers';
import { checkinTag, seqTag } from './desk-kit';

let ctx: TestContext;
let duty: string;
let dutyId: number;
let tagNo = 0;

const RATE = 920_000; // 1 港元 = 0.92 人民币

const sale = async (payments: (total: number) => Record<string, unknown>[], cookie = ctx.clerk) => {
  const { id } = await checkinTag(ctx, seqTag('H', ++tagNo), {}, { cookie });
  const pre = (await api(ctx.app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`)).body;
  const c = await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [id], expectedTotal: pre.totalAmount, payments: payments(pre.totalAmount) });
  return { res: c, total: pre.totalAmount as number, visitId: id };
};
const shiftOf = async (cookie: string) =>
  (await api(ctx.app, cookie, 'GET', '/api/shifts/current')).body.shift as {
    id: number;
    summary: { cash: { expected: number; checkout: number; hkd?: number }; hkd?: { count: number; expected: number; worth: number } };
  };
const notices = async (cookie: string) => (await api(ctx.app, cookie, 'GET', '/api/oa/notifications')).body;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  dutyId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'duty'`)[0]!.id);
  duty = await login(ctx.app, 'duty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'H', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 50000 })).status).toBe(200);
  expect((await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('港元现金', async ({ step }) => {
  await step('折算：实给的港元向下折人民币，应收向上折港元', () => {
    expect(hkdWorth(20000, RATE)).toBe(18400);
    expect(hkdDue(49900, RATE)).toBe(54240); // 499 / 0.92 = 542.391… → 542.40
    expect(hkdWorth(hkdDue(49900, RATE), RATE)).toBeGreaterThanOrEqual(49900);
  });
  await step('门店没设汇率不能收港元；规则能存能读', async () => {
    const r = await sale((t) => [{ method: 'cash', amount: t, hkd: { tendered: 60000, ratePpm: RATE } }]);
    expect(r.res.status).toBe(422);
    expect(r.res.body.error.code).toBe('HKD_DISABLED');
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/frontdesk/rules', { hkdRatePpm: RATE })).status).toBe(403);
    const saved = await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { hkdRatePpm: RATE, bigChangeCents: 30000, shiftBlind: true });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ hkdRatePpm: RATE, bigChangeCents: 30000, shiftBlind: true });
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { hkdRatePpm: 50 })).status).toBe(400);
    // 别的规则没被冲掉
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/rules')).body).toMatchObject({ selfVoidMinutes: 15, hkdRatePpm: RATE });
    // 盲点先关上（下面几条要看应有现金），交班那一条再开
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { shiftBlind: false })).status).toBe(200);
  });
  await step('只有现金能带港元；汇率过时、港元不够都拒绝', async () => {
    // 结账失败会留下在店的客人：用同一张牌再试一次之前先结掉，这里每次都换新牌（sale 自动编号）
    const wrongMethod = await sale((t) => [{ method: 'wechat', amount: t, hkd: { tendered: 60000, ratePpm: RATE } }]);
    expect(wrongMethod.res.status).toBe(400);
    const stale = await sale((t) => [{ method: 'cash', amount: t, hkd: { tendered: 60000, ratePpm: 900_000 } }]);
    expect(stale.res.status).toBe(409);
    expect(stale.res.body.error.code).toBe('HKD_RATE_CHANGED');
    const short = await sale((t) => [{ method: 'cash', amount: t, hkd: { tendered: hkdDue(t, RATE) - 1, ratePpm: RATE } }]);
    expect(short.res.status).toBe(422);
    expect(short.res.body.error.code).toBe('HKD_SHORT');
  });
  await step('收港元：结账单按人民币，记实给的港元、汇率与找的人民币；交班扣掉港元折的人民币、另对港元', async () => {
    const before = await shiftOf(ctx.clerk);
    const r = await sale((t) => [{ method: 'cash', amount: t, hkd: { tendered: 60000, ratePpm: RATE } }]);
    expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
    expect(r.res.body.totalAmount).toBe(r.total);
    const [p] = await ctx.sql<{ amount: number; fxTendered: number; fxRatePpm: number; fxWorth: number; fxChange: number }[]>`
      SELECT amount, fx_tendered, fx_rate_ppm, fx_worth, fx_change FROM checkout_payments WHERE checkout_id = ${r.res.body.id}`;
    expect(p).toEqual({ amount: r.total, fxTendered: 60000, fxRatePpm: RATE, fxWorth: 55200, fxChange: 55200 - r.total });
    const after = await shiftOf(ctx.clerk);
    // 结账现金照旧按人民币算进来，港元折的 552.00（收款 + 找零）从应有现金扣掉：钱箱里人民币少了找零，多了港元
    expect(after.summary.cash.checkout - before.summary.cash.checkout).toBe(r.total);
    expect(after.summary.cash.hkd).toBe(55200);
    expect(after.summary.cash.expected - before.summary.cash.expected).toBe(r.total - 55200);
    expect(after.summary.hkd).toEqual({ count: 1, expected: 60000, worth: 55200 });
  });
  await step('交班盲点：提交实点之前接口不给当班的人看应有现金（交班页、今天的班次、打印预览），经理照看；提交以后不能改，交班要一致', async () => {
    const full = await shiftOf(ctx.clerk);
    const today = (await api(ctx.app, ctx.clerk, 'GET', '/api/shifts/current')).body.today as string;
    // 盲点关着：店员照常看日结、看板的收款方式
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/settlements/${today}`)).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/dashboard')).body.todayStats.byMethod.length).toBeGreaterThan(0);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { shiftBlind: true })).status).toBe(200);
    // 开了盲点、还没提交实点（Codex 审查 dcf1966）：日结不给、看板的收款方式不给（从当日现金合计推得出应有现金）
    const settle = await api(ctx.app, ctx.clerk, 'GET', `/api/settlements/${today}`);
    expect(settle.status).toBe(409);
    expect(settle.body.error.code).toBe('SHIFT_BLIND');
    const dash = (await api(ctx.app, ctx.clerk, 'GET', '/api/dashboard')).body;
    expect(dash.todayStats).toMatchObject({ byMethod: [], blind: true });
    // 经理照看
    expect((await api(ctx.app, duty, 'GET', `/api/settlements/${today}`)).status).toBe(200);
    expect((await api(ctx.app, duty, 'GET', '/api/dashboard')).body.todayStats.byMethod.length).toBeGreaterThan(0);
    const cur = (await api(ctx.app, ctx.clerk, 'GET', '/api/shifts/current')).body.shift;
    expect(cur.blind).toBe(true);
    expect(cur.summary.cash).toEqual({ opening: 50000, checkout: 0, recharge: 0, expected: 0 });
    expect(cur.summary.checkoutByMethod).toEqual([]);
    expect(cur.summary.hkd).toEqual({ count: 1, expected: 0, worth: 0 });
    const list = (await api(ctx.app, ctx.clerk, 'GET', '/api/shifts')).body as { id: number; blind?: boolean; summary: { cash: { expected: number } } }[];
    const row = list.find((x) => x.id === full.id)!;
    expect(row.blind).toBe(true);
    expect(row.summary.cash.expected).toBe(0);
    const one = (await api(ctx.app, ctx.clerk, 'GET', `/api/shifts/${full.id}`)).body;
    expect(one.blind).toBe(true);
    expect(JSON.stringify(one.summary)).not.toContain(String(full.summary.cash.expected));
    // 值班经理（能看历史营业日、看别人班次的那一项权限）照旧看得到
    const mgr = (await api(ctx.app, duty, 'GET', `/api/shifts/${full.id}`)).body;
    expect(mgr.blind).toBeUndefined();
    expect(mgr.summary.cash.expected).toBe(full.summary.cash.expected);
    // 没提交实点不能交班；先提交实点（收过港元要填港元）
    const early = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${full.id}/close`, {
      countedCash: 0,
      expectedCash: full.summary.cash.expected,
      countedHkd: 59000,
      expectedHkd: 60000,
    });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('BLIND_COUNT_REQUIRED');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${full.id}/blind-count`, { countedCash: full.summary.cash.expected })).status).toBe(400);
    const counted = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${full.id}/blind-count`, { countedCash: full.summary.cash.expected, countedHkd: 59000 });
    expect(counted.status, JSON.stringify(counted.body)).toBe(200);
    expect(counted.body.blind).toBeUndefined();
    expect(counted.body.blindCount).toMatchObject({ countedCash: full.summary.cash.expected, countedHkd: 59000 });
    expect(counted.body.summary.cash.expected).toBe(full.summary.cash.expected);
    // 提交实点以后日结、看板照常
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/settlements/${today}`)).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/dashboard')).body.todayStats.blind).toBeUndefined();
    // 同样的实点重提照旧返回；看到应有以后改实点拒绝
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${full.id}/blind-count`, { countedCash: full.summary.cash.expected, countedHkd: 59000 })).status).toBe(200);
    const changed = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${full.id}/blind-count`, { countedCash: full.summary.cash.expected + 100, countedHkd: 59000 });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('BLIND_COUNTED');
    const changedHkd = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${full.id}/blind-count`, { countedCash: full.summary.cash.expected, countedHkd: 59001 });
    expect(changedHkd.status).toBe(409);
    expect(changedHkd.body.error.code).toBe('BLIND_COUNTED');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/shifts/current')).body.shift.summary.cash.expected).toBe(full.summary.cash.expected);
    const mismatch = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${full.id}/close`, {
      countedCash: full.summary.cash.expected + 100,
      expectedCash: full.summary.cash.expected,
      countedHkd: 59000,
      expectedHkd: 60000,
    });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('BLIND_COUNT_MISMATCH');
  });
  await step('交班：收过港元要填实点港元，看到的应有港元要对；记下应有与实点', async () => {
    const s = await shiftOf(ctx.clerk);
    const noHkd = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${s.id}/close`, { countedCash: s.summary.cash.expected, expectedCash: s.summary.cash.expected });
    expect(noHkd.status).toBe(400);
    const stale = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${s.id}/close`, {
      countedCash: s.summary.cash.expected,
      expectedCash: s.summary.cash.expected,
      countedHkd: 59000,
      expectedHkd: 50000,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('SHIFT_CHANGED');
    const ok = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${s.id}/close`, {
      countedCash: s.summary.cash.expected,
      expectedCash: s.summary.cash.expected,
      countedHkd: 59000,
      expectedHkd: 60000,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'closed', expectedHkd: 60000, countedHkd: 59000 });
    // 没收过港元的班次不用填
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
    const s2 = await shiftOf(ctx.clerk);
    expect(s2.summary.hkd).toBeUndefined();
    // 两端都走到插入再放行，只有实际写入的金额能报成功。
    const submit = (countedCash: number) => api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${s2.id}/blind-count`, { countedCash });
    const release = await holdLock(ctx.sql, (tx) => tx`LOCK TABLE shift_blind_counts IN SHARE MODE`);
    const amounts = [100, 200];
    const requests = amounts.map(submit);
    await waitForLockWaiters(ctx.sql, 2).finally(release);
    const results = await Promise.all(requests);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('BLIND_COUNTED');
    const winner = results.findIndex((r) => r.status === 200);
    const saved = results[winner]!.body.blindCount;
    expect(saved).toMatchObject({ countedCash: amounts[winner], countedHkd: null });
    expect((await submit(amounts[winner]!)).body.blindCount).toEqual(saved);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { shiftBlind: false })).status).toBe(200);
  });
});

describe('收银申请', () => {
  let checkoutId: number;
  let reqId: number;

  test('申请权限、退款依据与反结账审批', async ({ step }) => {
    await step('没有权限的店员提交退款申请；值班经理收到待审批通知；同一操作编号重提不重复', async () => {
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      expect(r.res.status).toBe(200);
      checkoutId = r.res.body.id;
      // 店员直接开退款单没有权限，但能看能退多少
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/checkouts/${checkoutId}/refunds`, { clientKey: randomUUID(), items: [], payments: [], reason: '测试' })).status).toBe(403);
      expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${checkoutId}/refund-options`)).status).toBe(200);
      const opts = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${checkoutId}/refund-options`)).body;
      const body = {
        clientKey: randomUUID(),
        kind: 'refund',
        checkoutId,
        refund: { items: [{ category: opts.items[0].category, name: opts.items[0].name, quantity: 0, amount: 1000 }], payments: [{ method: 'cash', amount: 1000 }], reason: '客人投诉水温' },
      };
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', body);
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      expect(s.body).toMatchObject({ kind: 'refund', status: 'pending', amount: 1000, checkoutId });
      reqId = s.body.id;
      const again = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', body);
      expect(again.body.id).toBe(reqId);
      const n = await notices(duty);
      expect(JSON.stringify(n)).toContain(`退款申请待审批：${s.body.checkoutNo}`);
      // 同一张结账单不能再提一张
      const dup = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId, reason: '收错了' });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('REQUEST_PENDING');
    });
    await step('有待审批的申请时，有权限的人也不能直接退款、反结账；店员不能批自己的', async () => {
      const opts = (await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${checkoutId}/refund-options`)).body;
      const direct = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${checkoutId}/refunds`, {
        clientKey: randomUUID(),
        items: [{ category: opts.items[0].category, name: opts.items[0].name, quantity: 0, amount: 500 }],
        payments: [{ method: 'cash', amount: 500 }],
        reason: '直接退',
      });
      expect(direct.status).toBe(409);
      expect(direct.body.error.code).toBe('REQUEST_PENDING');
      const v = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${checkoutId}/void`, { reason: '直接反结账' });
      expect(v.status).toBe(409);
      expect(v.body.error.code).toBe('REQUEST_PENDING');
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/cashier-requests/${reqId}/approve`, { clientKey: randomUUID() })).status).toBe(403);
    });
    await step('值班经理批准：按当时的数据开退款单（现金记到批准人的班次），申请人收到结果；重复批准不重复退', async () => {
      const before = await shiftOf(duty);
      const key = randomUUID();
      const a = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${reqId}/approve`, { clientKey: key });
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      expect(a.body).toMatchObject({ status: 'approved', decidedByName: '值班经理' });
      expect(a.body.refundNo).toBeTruthy();
      const after = await shiftOf(duty);
      expect(before.summary.cash.expected - after.summary.cash.expected).toBe(1000);
      // 同一编号重提（回复丢了）：查回同一张退款单，不重复退；换编号再批：已经处理过了
      const again = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${reqId}/approve`, { clientKey: key });
      expect(again.status).toBe(200);
      expect(again.body.refundNo).toBe(a.body.refundNo);
      const other = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${reqId}/approve`, { clientKey: randomUUID() });
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe('REQUEST_DECIDED');
      const [cnt] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM refunds WHERE checkout_id = ${checkoutId} AND status = 'completed'`;
      expect(cnt!.n).toBe(1);
      expect(JSON.stringify(await notices(ctx.clerk))).toContain('已批准');
      // 结果待确认（Codex 审查 06b2eee P1）：同一编号换了内容（选了钱箱）拒绝；按编号查回就是这张退款单
      const conflictBody = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${reqId}/approve`, { clientKey: key, refundShiftId: before.id });
      expect(conflictBody.status).toBe(409);
      expect(conflictBody.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      const found = (await api(ctx.app, duty, 'GET', `/api/frontdesk/ops/${key}?type=checkout_refund`)).body;
      expect(found).toMatchObject({ found: true, type: 'checkout_refund', refund: { refundNo: a.body.refundNo } });
      // 批准一定要带操作编号（页面提交前存进本机的那个）
      expect((await api(ctx.app, duty, 'POST', `/api/cashier-requests/${reqId}/approve`, {})).status).toBe(400);
    });
    await step('退款申请：申请人带的钱箱不算，现金从批准人当班的钱箱退；批准人选的钱箱要是这家店此刻当班的', async () => {
      const clerkShift = await shiftOf(ctx.clerk);
      const dutyShift = await shiftOf(duty);
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      const opts = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${r.res.body.id}/refund-options`)).body;
      // 申请人偷偷带上自己的钱箱：丢掉不存
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
        clientKey: randomUUID(),
        kind: 'refund',
        checkoutId: r.res.body.id,
        refund: {
          items: [{ category: opts.items[0].category, name: opts.items[0].name, quantity: 0, amount: 200 }],
          payments: [{ method: 'cash', amount: 200 }],
          reason: '少找了钱',
          refundShiftId: clerkShift.id,
        },
      });
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      const [row] = await ctx.sql<{ payload: Record<string, unknown> }[]>`SELECT payload FROM cashier_requests WHERE id = ${s.body.id}`;
      expect(row!.payload).not.toHaveProperty('refundShiftId');
      // 批准人选的钱箱：不存在的、已交班的、别家店的都拒绝，申请留着
      const missing = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID(), refundShiftId: 99_999_999 });
      expect(missing.status).toBe(404);
      const [closed] = await ctx.sql<{ id: number }[]>`SELECT id FROM shifts WHERE status = 'closed' ORDER BY id LIMIT 1`;
      const shut = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID(), refundShiftId: closed!.id });
      expect(shut.status).toBe(409);
      expect(shut.body.error.code).toBe('REFUND_SHIFT_CLOSED');
      const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '别店主体' });
      const other = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'OT', name: '别的店', entityId: entity.body.id })).body.id as number;
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: other })).status).toBe(200);
      const otherShift = await api(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 0 });
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
      expect(otherShift.status, JSON.stringify(otherShift.body)).toBe(200);
      const foreign = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID(), refundShiftId: otherShift.body.id });
      expect(foreign.status).toBe(404);
      expect((await api(ctx.app, ctx.clerk, 'GET', `/api/cashier-requests/${s.body.id}`)).body.status).toBe('pending');
      // 不选：记到批准人自己的班次（不是申请人带的那个）
      const ok = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID() });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      const [refund] = await ctx.sql<{ shiftId: number }[]>`SELECT shift_id FROM refunds WHERE refund_no = ${ok.body.refundNo}`;
      expect(Number(refund!.shiftId)).toBe(dutyShift.id);
    });
    await step('驳回要写原因、通知申请人；申请人能撤回自己的', async () => {
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId: r.res.body.id, reason: '收款方式记错' });
      expect(s.status).toBe(200);
      expect(s.body.amount).toBe(r.total);
      expect((await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/reject`, { note: '' })).status).toBe(400);
      const rej = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/reject`, { note: '客人已经走了，不用反结账' });
      expect(rej.status).toBe(200);
      expect(rej.body).toMatchObject({ status: 'rejected', decisionNote: '客人已经走了，不用反结账' });
      expect(JSON.stringify(await notices(ctx.clerk))).toContain('被驳回');
      const s2 = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId: r.res.body.id, reason: '再申请一次' });
      expect(s2.status).toBe(200);
      expect((await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s2.body.id}/cancel`, {})).status).toBe(403);
      const c = await api(ctx.app, ctx.clerk, 'POST', `/api/cashier-requests/${s2.body.id}/cancel`, {});
      expect(c.body.status).toBe('cancelled');
    });
    await step('批准反结账：走原来的反结账，客人回到在店；同一编号重提返回同一结果、换内容拒绝、按编号查回', async () => {
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId: r.res.body.id, reason: '收款方式记错' });
      const key = randomUUID();
      const a = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: key });
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      expect(a.body.status).toBe('approved');
      const again = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: key });
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect(again.body).toMatchObject({ id: s.body.id, status: 'approved', decidedAt: a.body.decidedAt });
      const changed = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: key, refundShiftId: (await shiftOf(duty)).id });
      expect(changed.status).toBe(409);
      expect(changed.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      const found = (await api(ctx.app, duty, 'GET', `/api/frontdesk/ops/${key}?type=cashier_void_approve`)).body;
      expect(found).toMatchObject({ found: true, type: 'cashier_void_approve', request: { id: s.body.id, status: 'approved' } });
      const [audits] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'cashier_request_decide' AND target_id = ${String(s.body.id)}`;
      expect(audits!.n).toBe(1);
      const [c] = await ctx.sql<{ status: string; voidedBy: number; voidReason: string }[]>`SELECT status, voided_by, void_reason FROM checkouts WHERE id = ${r.res.body.id}`;
      expect(c).toMatchObject({ status: 'voided', voidedBy: dutyId });
      expect(c!.voidReason).toContain(s.body.requestNo);
      const [v] = await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id = ${r.visitId}`;
      expect(v!.status).toBe('open');
    });
  });

  test('退款执行、单据变更与账务自检', async ({ step }) => {
    await step('退款申请：怎么退由批准人定——申请人带的原路退回、退款单号不存；不原路退要登记单号；扫码收的默认原路退回', async () => {
      const r = await sale((t) => [{ method: 'wechat', amount: t, ref: 'POS0001' }]);
      expect(r.res.status, JSON.stringify(r.res.body)).toBe(200);
      const opts = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${r.res.body.id}/refund-options`)).body;
      const item = { category: opts.items[0].category, name: opts.items[0].name, quantity: 0 };
      // 申请人偷偷写「已在商户后台退了」、两个字的单号：丢掉不存
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
        clientKey: randomUUID(),
        kind: 'refund',
        checkoutId: r.res.body.id,
        refund: { items: [{ ...item, amount: 500 }], payments: [{ method: 'wechat', amount: 500, ref: 'xx', viaTerminal: false }], reason: '饮料洒了' },
      });
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      const [row] = await ctx.sql<{ payload: { payments: Record<string, unknown>[] } }[]>`SELECT payload FROM cashier_requests WHERE id = ${s.body.id}`;
      expect(row!.payload.payments).toEqual([{ method: 'wechat', amount: 500 }]);
      // 这张单不是扫码收的：批准人不填单号拒绝、两个字以下拒绝，申请留着
      expect((await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID() })).status).toBe(400);
      expect((await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID(), payments: [{ method: 'wechat', ref: 'a' }] })).status).toBe(400);
      // 批准人选了原路退回：照选的走（这张单没有扫码收款，原路退不了）
      const via = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID(), payments: [{ method: 'wechat', viaTerminal: true }] });
      expect(via.status).toBe(422);
      expect(via.body.error.code).toBe('PAY_REFUND_OVER');
      expect((await api(ctx.app, duty, 'GET', `/api/cashier-requests/${s.body.id}`)).body.status).toBe('pending');
      const key = randomUUID();
      const ok = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: key, payments: [{ method: 'wechat', ref: 'WX20261128001' }] });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      const [pay] = await ctx.sql<{ ref: string; viaTerminal: boolean }[]>`
      SELECT p.ref, p.via_terminal FROM refund_payments p JOIN refunds f ON f.id = p.refund_id WHERE f.refund_no = ${ok.body.refundNo}`;
      expect(pay).toEqual({ ref: 'WX20261128001', viaTerminal: false });
      // 同样的执行细节重提返回同一张；改了单号冲突
      expect((await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: key, payments: [{ method: 'wechat', ref: 'WX20261128001' }] })).body.refundNo).toBe(
        ok.body.refundNo,
      );
      const changed = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: key, payments: [{ method: 'wechat', ref: 'WX20261128999' }] });
      expect(changed.status).toBe(409);
      expect(changed.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

      // 扫码收的单：批准人不说就原路退回（安全的那条路）
      const r2 = await sale((t) => [{ method: 'wechat', amount: t, ref: 'POS0001' }]);
      await ctx.sql`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, status, client_key, request_hash, staff_id, provider_trade_no, paid_at, consumed_kind, consumed_id)
      VALUES ('YZPTEST8230001', 'wechat', 'mock', 'checkout', ${r2.total}, 'paid', ${randomUUID()}, 'h', ${dutyId}, 'MOCK-1', now(), 'checkout', ${r2.res.body.id})`;
      const s2 = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
        clientKey: randomUUID(),
        kind: 'refund',
        checkoutId: r2.res.body.id,
        refund: { items: [{ ...item, amount: 500 }], payments: [{ method: 'wechat', amount: 500 }], reason: '饮料洒了' },
      });
      expect(s2.status, JSON.stringify(s2.body)).toBe(200);
      const ok2 = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s2.body.id}/approve`, { clientKey: randomUUID() });
      expect(ok2.status, JSON.stringify(ok2.body)).toBe(200);
      const [pay2] = await ctx.sql<{ viaTerminal: boolean }[]>`
      SELECT p.via_terminal FROM refund_payments p JOIN refunds f ON f.id = p.refund_id WHERE f.refund_no = ${ok2.body.refundNo}`;
      expect(pay2!.viaTerminal).toBe(true);
      const [queued] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pay_refunds WHERE refund_id = (SELECT id FROM refunds WHERE refund_no = ${ok2.body.refundNo})`;
      expect(queued!.n).toBe(1);
    });
    await step('超过撤销时限的单子店员也能申请退款；批准时按批准人的权限核对：值班经理被拒（申请留着），店主能批', async () => {
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      // 结账单挪到 3 天前（超过默认 48 小时）
      await ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE checkouts DISABLE TRIGGER checkouts_guard`;
        await tx`UPDATE checkouts SET created_at = now() - interval '3 days' WHERE id = ${r.res.body.id}`;
        await tx`ALTER TABLE checkouts ENABLE TRIGGER checkouts_guard`;
      });
      const opts = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${r.res.body.id}/refund-options`)).body;
      // 时限只拦直接开退款单（code 区分得出来，页面申请模式不按它拦）
      expect(opts.blocked).toMatchObject({ code: 'REFUND_WINDOW' });
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
        clientKey: randomUUID(),
        kind: 'refund',
        checkoutId: r.res.body.id,
        refund: { items: [{ category: opts.items[0].category, name: opts.items[0].name, quantity: 0, amount: 300 }], payments: [{ method: 'cash', amount: 300 }], reason: '前天少找了钱' },
      });
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      const byDuty = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID() });
      expect(byDuty.status).toBe(422);
      expect(byDuty.body.error.code).toBe('REFUND_WINDOW');
      expect((await api(ctx.app, duty, 'GET', `/api/cashier-requests/${s.body.id}`)).body.status).toBe('pending');
      // 店主不受时限（店主没在这家店开班：现金从值班经理当班的钱箱退）
      const byOwner = await api(ctx.app, ctx.owner, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID(), refundShiftId: (await shiftOf(duty)).id });
      expect(byOwner.status, JSON.stringify(byOwner.body)).toBe(200);
      expect(byOwner.body).toMatchObject({ status: 'approved' });
      expect(byOwner.body.refundNo).toBeTruthy();
    });
    await step('批准结果待确认时确认作废：原请求之后到了也不执行，申请留着可以重新批', async () => {
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId: r.res.body.id, reason: '收款方式记错' });
      const key = randomUUID();
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/ops/${key}/abandon`, { type: 'cashier_void_approve' })).status).toBe(403);
      const fenced = await api(ctx.app, duty, 'POST', `/api/frontdesk/ops/${key}/abandon`, { type: 'cashier_void_approve' });
      expect(fenced.body).toEqual({ found: false, abandoned: true });
      const late = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: key });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('OP_ABANDONED');
      const [c] = await ctx.sql<{ status: string }[]>`SELECT status FROM checkouts WHERE id = ${r.res.body.id}`;
      expect(c!.status).toBe('completed');
      expect((await api(ctx.app, duty, 'GET', `/api/cashier-requests/${s.body.id}`)).body.status).toBe('pending');
      const ok = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s.body.id}/approve`, { clientKey: randomUUID() });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    });
    await step('单子已经变了的申请批准时记失效、通知申请人', async () => {
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      const opts = (await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${r.res.body.id}/refund-options`)).body;
      const item = opts.items[0];
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
        clientKey: randomUUID(),
        kind: 'refund',
        checkoutId: r.res.body.id,
        refund: { items: [{ category: item.category, name: item.name, quantity: 0, amount: r.total }], payments: [{ method: 'cash', amount: r.total }], reason: '全退' },
      });
      expect(s.status).toBe(200);
      // 模拟单子变了：有待审批时直接退款会被拦，所以先撤回、值班经理退一部分、再提一张全退的申请
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/cashier-requests/${s.body.id}/cancel`, {})).status).toBe(200);
      const part = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${r.res.body.id}/refunds`, {
        clientKey: randomUUID(),
        items: [{ category: item.category, name: item.name, quantity: 0, amount: 100 }],
        payments: [{ method: 'cash', amount: 100 }],
        reason: '先退一点',
      });
      expect(part.status, JSON.stringify(part.body)).toBe(201);
      const s2 = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
        clientKey: randomUUID(),
        kind: 'refund',
        checkoutId: r.res.body.id,
        refund: { items: [{ category: item.category, name: item.name, quantity: 0, amount: r.total }], payments: [{ method: 'cash', amount: r.total }], reason: '全退' },
      });
      expect(s2.status).toBe(200);
      const a = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${s2.body.id}/approve`, { clientKey: randomUUID() });
      expect(a.status).toBe(422);
      expect(a.body.error.code).toBe('REFUND_EXCEEDS');
      const after = (await api(ctx.app, ctx.clerk, 'GET', `/api/cashier-requests/${s2.body.id}`)).body;
      expect(after.status).toBe('expired');
      expect(after.decisionNote).toContain('单子已经变了');
      expect(JSON.stringify(await notices(ctx.clerk))).toContain('已失效');
    });
    await step('24 小时没人批：扫描记失效；交接清单列出本人没处理完的申请', async () => {
      const r = await sale((t) => [{ method: 'cash', amount: t }]);
      const s = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId: r.res.body.id, reason: '收错了' });
      const h = (await api(ctx.app, ctx.clerk, 'GET', '/api/cashier-requests/handover')).body;
      expect(h.myPendingRequests.map((x: { requestNo: string }) => x.requestNo)).toContain(s.body.requestNo);
      expect((await api(ctx.app, duty, 'GET', '/api/cashier-requests/handover')).body.toApprove).toBeGreaterThanOrEqual(1);
      const n = await sweepCashierRequests({ sql: ctx.sql, config: ctx.config }, new Date(Date.now() + 25 * 3_600_000));
      expect(n).toBeGreaterThanOrEqual(1);
      const x = (await api(ctx.app, ctx.clerk, 'GET', `/api/cashier-requests/${s.body.id}`)).body;
      expect(x.status).toBe('expired');
      // 失效以后能直接反结账，也能重新提交
      const again = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId: r.res.body.id, reason: '重新申请' });
      expect(again.status).toBe(200);
    });
    await step('前台自检全部通过', async () => {
      for (const c of (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[]) {
        expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
      }
    });
  });
});

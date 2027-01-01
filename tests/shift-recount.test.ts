// 交班盲点：报了实点以后又有现金进出，那次实点作废、重新点一遍再报（试营业前排查，2026-12-31）。
// 原来报过一次就永远改不了：报完客人正好来付现金，钱箱里多了这笔、报的数没有它，交班表必记一笔假短款，值班经理也改不了。
//   · 没有新的现金进出：照旧不许改（盲点就是防看到应有再改实点）；扫码收款不动钱箱，也不作废；
//   · 又收了、退了现金：那次作废，应有现金重新遮住（日结、看板一样），拿原来的数交不了班，报错里也不带应有现金；
//   · 留痕：报过多少、当时应有多少，班次上列着，审计里每报一次一条；交班表那一行也写当时差多少（2027-01-01，原来只写报了多少，
//     先少报、等新的现金进来再报对，纸上看着就是一次正常交班），正在盲点的人看到的那一行照旧不带差额；
//   · 旧页面原样重提不算重新点：要带上作废的是哪一次；
//   · 客户部经营总览里按付款方式的充值合计和看板一样遮（2027-01-01）：充值收的现金也在钱箱里，看到它就推得出应有现金。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { ShiftRecord } from '../src/shared/checkout';
import type { CustomerOverview } from '../src/shared/customer';
import { shiftVoidedCounts } from '../src/shared/shift-cash';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, holdLock, login, ok, PASSWORD, rechargeBody, setup, waitForLockWaiters, type TestContext } from './helpers';
import { checkinTag, seqTag } from './desk-kit';
import { test } from './steps';

let ctx: TestContext;
let duty: string;
let clerk2: string;
let tagNo = 0;

const openShift = (cookie: string, openingCash = 0) => ok<ShiftRecord>(api(ctx.app, cookie, 'POST', '/api/shifts', { openingCash }));
const current = async (cookie: string) => (await ok<{ shift: ShiftRecord }>(api(ctx.app, cookie, 'GET', '/api/shifts/current'))).shift;
const byId = (cookie: string, id: number) => ok<ShiftRecord>(api(ctx.app, cookie, 'GET', `/api/shifts/${id}`));
const count = (cookie: string, id: number, countedCash: number, more: Record<string, unknown> = {}) => api(ctx.app, cookie, 'POST', `/api/shifts/${id}/blind-count`, { countedCash, ...more });
const close = (cookie: string, id: number, countedCash: number, expectedCash: number) => api(ctx.app, cookie, 'POST', `/api/shifts/${id}/close`, { countedCash, expectedCash });
/** 接待一位客人并结账，返回结账单 */
const checkout = async (cookie: string, method: 'cash' | 'wechat') => {
  const { id } = await checkinTag(ctx, seqTag('R', ++tagNo), {}, { cookie });
  const { totalAmount } = await ok<{ totalAmount: number }>(api(ctx.app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`));
  return ok<{ id: number; totalAmount: number }>(
    api(ctx.app, cookie, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [id],
      expectedTotal: totalAmount,
      payments: [{ method, amount: totalAmount, ...(method === 'cash' ? {} : { ref: `42000020261231${String(tagNo).padStart(4, '0')}` }) }],
    }),
  );
};
const lastVoided = async (cookie: string, id: number) => (await byId(cookie, id)).blindVoided?.at(-1)?.id;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '晚班店员', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  clerk2 = await login(ctx.app, 'clerk2');
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 40, width: 3, zone: 'male' }));
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { shiftBlind: true }));
});
afterAll(async () => ctx.close());

test('报了实点以后又有现金进出', async ({ step }) => {
  const shift = await openShift(ctx.clerk, 20_000);
  const today = shift.businessDate;
  const first = await checkout(ctx.clerk, 'cash');
  const counted1 = 20_000 + first.totalAmount;

  await step('没有新的现金进出：照旧不许改；扫码收款不动钱箱，也不作废', async () => {
    expect((await count(ctx.clerk, shift.id, counted1)).status).toBe(200);
    await checkout(ctx.clerk, 'wechat');
    const now = await current(ctx.clerk);
    expect(now.blind).toBeUndefined();
    expect(now.blindCount).toMatchObject({ countedCash: counted1 });
    expect(now.blindVoided).toBeUndefined();
    const changed = await count(ctx.clerk, shift.id, counted1 + 100);
    expect([changed.status, changed.body.error?.code]).toEqual([409, 'BLIND_COUNTED']);
    // 值班经理也不许改
    expect((await count(duty, shift.id, counted1 + 100)).body.error?.code).toBe('BLIND_COUNTED');
  });

  const second = await checkout(ctx.clerk, 'cash');
  const expected2 = counted1 + second.totalAmount;

  await step('又收了现金：那次实点作废，应有现金重新遮住，日结和看板也不给；原来报的数写着，当时应有多少不给', async () => {
    const now = await current(ctx.clerk);
    expect(now.blind).toBe(true);
    expect(now.blindCount).toBeNull();
    expect(now.blindVoided).toMatchObject([{ countedCash: counted1, countedHkd: null, countedByName: '测试店员' }]);
    expect(JSON.stringify(now)).not.toContain(String(expected2));
    expect(now.blindVoided![0]).not.toHaveProperty('expectedCash');
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/settlements/${today}`)).body.error?.code).toBe('SHIFT_BLIND');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/dashboard')).body.todayStats.blind).toBe(true);
    // 值班经理照看，看得到那次报的时候应有多少
    const mgr = await byId(duty, shift.id);
    expect(mgr.blind).toBeUndefined();
    expect(mgr.summary.cash.expected).toBe(expected2);
    expect(mgr.blindVoided).toMatchObject([{ countedCash: counted1, expectedCash: counted1 }]);
  });

  await step('拿作废的数交不了班：店员、值班经理一样，要重新点；报错里不带应有现金', async () => {
    for (const cookie of [ctx.clerk, duty]) {
      const r = await close(cookie, shift.id, counted1, expected2);
      expect([r.status, r.body.error?.code]).toEqual([409, 'BLIND_COUNT_REQUIRED']);
      expect(r.body.error.message).toContain('作废');
      expect(JSON.stringify(r.body)).not.toContain(String(expected2));
    }
  });

  await step('旧页面原样重提不算重新点；带上作废的是哪一次才收', async () => {
    const replay = await count(ctx.clerk, shift.id, counted1);
    expect([replay.status, replay.body.error?.code]).toEqual([409, 'BLIND_COUNT_VOID']);
    expect((await current(ctx.clerk)).blindVoided).toHaveLength(1);
    const recountOf = await lastVoided(ctx.clerk, shift.id);
    const again = await count(ctx.clerk, shift.id, expected2, { recountOf });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.blind).toBeUndefined();
    expect(again.body.blindCount).toMatchObject({ countedCash: expected2 });
    expect(again.body.blindVoided).toHaveLength(1);
    expect(again.body.summary.cash.expected).toBe(expected2);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/settlements/${today}`)).status).toBe(200);
    // 重报的这次和第一次一样：没有新的现金进出不许改，同样的重提照旧返回
    expect((await count(ctx.clerk, shift.id, expected2 + 100, { recountOf })).body.error?.code).toBe('BLIND_COUNTED');
    expect((await count(ctx.clerk, shift.id, expected2, { recountOf })).status).toBe(200);
  });

  await step('退现金也作废：值班经理反结账从这个钱箱退，再重新点一遍；照实交班没有长短款，交班后列着作废过的两次', async () => {
    await ok(api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${second.id}/void`, { reason: '收款方式记错', refundShiftId: shift.id }));
    const now = await current(ctx.clerk);
    expect(now.blindCount).toBeNull();
    expect(now.blindVoided?.map((v) => v.countedCash)).toEqual([counted1, expected2]);
    // 第一次作废的编号过时了
    expect((await count(ctx.clerk, shift.id, counted1, { recountOf: now.blindVoided![0]!.id })).body.error?.code).toBe('BLIND_COUNT_VOID');
    // 值班经理代点：一样要先报
    expect((await count(duty, shift.id, counted1, { recountOf: now.blindVoided![1]!.id })).status).toBe(200);
    const mismatch = await close(ctx.clerk, shift.id, expected2, counted1);
    expect(mismatch.body.error?.code).toBe('BLIND_COUNT_MISMATCH');
    const done = await close(ctx.clerk, shift.id, counted1, counted1);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'closed', expectedCash: counted1, countedCash: counted1, blindCount: { countedCash: counted1 } });
    expect(done.body.blindVoided).toMatchObject([
      { countedCash: counted1, expectedCash: counted1, countedByName: '测试店员' },
      { countedCash: expected2, expectedCash: expected2, countedByName: '测试店员' },
    ]);
    const audits = await ctx.sql<{ staff: string; detail: Record<string, unknown> }[]>`
      SELECT st.display_name AS staff, a.detail FROM audit_logs a JOIN staff st ON st.id = a.staff_id
      WHERE a.action = 'shift_blind_counted' AND a.target_id = ${String(shift.id)} ORDER BY a.id`;
    expect(audits.map((a) => [a.staff, a.detail.countedCash])).toEqual([
      ['测试店员', counted1],
      ['测试店员', expected2],
      ['值班经理', counted1],
    ]);
    expect(audits[1]!.detail.summary).toContain('作废');
  });
});

test('先少报、等新的现金进来再报对：交班表上写着作废的那次当时短多少', async () => {
  const tz = ctx.config.timezone;
  const lines = (s: ShiftRecord) => shiftVoidedCounts(s, tz).map((t) => t.replace(/ \d\d:\d\d 报的/, '报的'));
  const shift = await openShift(ctx.clerk, 120_000);
  expect((await count(ctx.clerk, shift.id, 70_000)).status).toBe(200);
  const co = await checkout(ctx.clerk, 'cash');
  // 正在点钞的人：只写报了多少，当时差多少加上后来收的就推得出现在应有多少；值班经理的预览看得到
  const counting = await current(ctx.clerk);
  expect(counting.blind).toBe(true);
  expect(lines(counting)).toEqual(['作废的实点 ¥700.00：测试店员报的']);
  expect(lines(await byId(duty, shift.id))).toEqual(['作废的实点 ¥700.00：测试店员报的，当时短款 ¥500.00']);
  const expected = 120_000 + co.totalAmount;
  expect((await count(ctx.clerk, shift.id, expected, { recountOf: counting.blindVoided!.at(-1)!.id })).status).toBe(200);
  const closed = await ok<ShiftRecord>(close(ctx.clerk, shift.id, expected, expected));
  expect(lines(closed)).toEqual(['作废的实点 ¥700.00：测试店员报的，当时短款 ¥500.00']);
  // 多报的、报对了的各写各的
  const [v] = closed.blindVoided!;
  expect(lines({ ...closed, blindVoided: [{ ...v!, countedCash: 121_000 }] })[0]).toMatch(/，当时长款 ¥10\.00$/);
  expect(lines({ ...closed, blindVoided: [{ ...v!, countedCash: 120_000 }] })[0]).toMatch(/，当时与应有一致$/);
});

test('客户部经营总览：没报实点的人看不到按付款方式的充值合计，报了就有，别的数照常', async () => {
  const phone = '13700000003';
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { phone, displayName: '大客户部负责人', position: 'vip.lead', empNo: null, password: PASSWORD });
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${made.body.id}`;
  const vip = await login(ctx.app, phone);
  const member = await createMember(ctx, '充值客人', '19900008101');
  const pay = (cookie: string, paid: number, paymentMethod: string) => ok(api(ctx.app, cookie, 'POST', '/api/recharges', rechargeBody(member.id, paid, 0, { paymentMethod })));
  const overview = (cookie: string) => ok<CustomerOverview>(api(ctx.app, cookie, 'GET', '/api/customer/overview'));
  await pay(ctx.owner, 30_000, 'wechat');
  // 没在当班：照常看
  expect((await overview(vip)).payments.find((p) => p.method === 'wechat')).toMatchObject({ rechargeCents: 30_000 });

  const shift = await openShift(vip, 20_000);
  await pay(vip, 123_400, 'cash');
  const blind = await overview(vip);
  expect([blind.payments, blind.blind]).toEqual([[], true]);
  expect(blind.metrics.rechargePaidCents).toBe(153_400);
  // 同一时间店主照常看得到
  const full = await overview(ctx.owner);
  expect(full.blind).toBeUndefined();
  expect(full.payments.find((p) => p.method === 'cash')).toMatchObject({ rechargeCents: 123_400 });

  expect((await count(vip, shift.id, 143_400)).status).toBe(200);
  const after = await overview(vip);
  expect(after.blind).toBeUndefined();
  expect(after.payments.find((p) => p.method === 'cash')).toMatchObject({ rechargeCents: 123_400 });
  // 报过以后又收现金：那次作废，重新遮住
  await pay(vip, 100, 'cash');
  expect((await overview(vip)).blind).toBe(true);
});

test('两端同时重新报：只认先记下的那一次，交班按它核对', async () => {
  const shift = await openShift(clerk2, 10_000);
  expect((await count(clerk2, shift.id, 10_000)).status).toBe(200);
  const co = await checkout(clerk2, 'cash');
  const recountOf = await lastVoided(clerk2, shift.id);
  const release = await holdLock(ctx.sql, (tx) => tx`LOCK TABLE audit_logs IN SHARE MODE`);
  const amounts = [10_000 + co.totalAmount, 99_900];
  const requests = amounts.map((amount) => count(clerk2, shift.id, amount, { recountOf }));
  await waitForLockWaiters(ctx.sql, 2).finally(release);
  await Promise.all(requests);
  const now = await current(clerk2);
  const kept = now.blindCount!.countedCash;
  expect(amounts).toContain(kept);
  const other = amounts.find((a) => a !== kept)!;
  expect((await count(clerk2, shift.id, other, { recountOf })).body.error?.code).toBe('BLIND_COUNTED');
  expect((await close(clerk2, shift.id, other, now.summary.cash.expected)).body.error?.code).toBe('BLIND_COUNT_MISMATCH');
  expect((await close(clerk2, shift.id, kept, now.summary.cash.expected)).status).toBe(200);
});

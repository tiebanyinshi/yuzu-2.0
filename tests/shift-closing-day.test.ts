// 交班页「今天的班次」（试营业前排查，2026-12-31）：夜班跨营业日交的班，交完就从页面上消失——清单只按开班那天的营业日列，
// 次日早上交的班当班的人看不到、打不了交班表（看昨天要「查看历史营业日」）。现在今天交的班也列在今天。
//   · 按交班时刻所在的营业日，营业日开始的那一刻算新的一天；昨天就交完的不列；
//   · 谁看得到不变：店员只看自己的，看昨天照旧要「查看历史营业日」；
//   · 上一位没交班就走了：值班经理在今天的班次里看得到，先点钱报实点再替他交，店员交不了别人的。

import { afterAll, beforeAll, expect } from 'vitest';
import { businessDateOf, businessDayStart } from '../src/shared/business-date';
import type { ShiftRecord } from '../src/shared/checkout';
import { shiftDate } from '../src/shared/labels';
import { closeShift, startShift } from '../src/server/modules/shifts';
import { loadSettings } from '../src/server/modules/settings';
import { createStaff } from '../src/server/modules/staff';
import { api, login, ok, PASSWORD, setup, type TestContext } from './helpers';
import { test } from './steps';

let ctx: TestContext;
let duty: string;
let clerk2: string;
let today: string;
let dayStart: Date;
let clerkActor: { id: number; username: string; displayName: string; role: 'clerk'; duties: []; mustChangePassword: false };

const today_ = (cookie: string) => ok<ShiftRecord[]>(api(ctx.app, cookie, 'GET', '/api/shifts'));
const nos = (list: ShiftRecord[]) => list.map((s) => s.shiftNo);
const deps = () => ({ sql: ctx.sql, config: ctx.config });

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '白班店员', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  clerk2 = await login(ctx.app, 'clerk2');
  const [me] = await ctx.sql<{ id: number; username: string; displayName: string }[]>`SELECT id, username, display_name FROM staff WHERE username = 'clerk'`;
  clerkActor = { ...me!, role: 'clerk', duties: [], mustChangePassword: false };
  const { businessDayStartHour } = await loadSettings(ctx.sql);
  today = businessDateOf(new Date(), ctx.config.timezone, businessDayStartHour);
  dayStart = businessDayStart(today, ctx.config.timezone, businessDayStartHour);
});
afterAll(async () => ctx?.close());

test('夜班跨营业日交班', async ({ step }) => {
  const yesterday = shiftDate(today, -1);
  const at = (minutes: number) => new Date(dayStart.getTime() + minutes * 60_000);

  await step('昨天开、今天才交的班：交完照样在今天的班次里，当班的人看得到；别的店员看不到', async () => {
    const night = await startShift(deps(), { openingCash: 30_000 }, { actor: clerkActor, at: at(-120) });
    expect(night.businessDate).toBe(yesterday);
    expect(nos(await today_(ctx.clerk))).toEqual([night.shiftNo]);
    await ok(api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${night.id}/close`, { countedCash: 30_000, expectedCash: 30_000 }));
    const list = await today_(ctx.clerk);
    expect(list.map((s) => [s.shiftNo, s.status, s.businessDate])).toEqual([[night.shiftNo, 'closed', yesterday]]);
    expect(nos(await today_(duty))).toEqual([night.shiftNo]);
    expect(await today_(clerk2)).toEqual([]);
    // 打印交班表照旧只有自己和值班经理以上拿得到
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/shifts/${night.id}`)).status).toBe(200);
    expect((await api(ctx.app, clerk2, 'GET', `/api/shifts/${night.id}`)).status).toBe(403);
  });

  await step('按交班时刻分：营业日开始前一分钟交的不列在今天，开始那一刻交的列；看昨天照旧要「查看历史营业日」', async () => {
    const before = await startShift(deps(), { openingCash: 0 }, { actor: clerkActor, at: at(-90) });
    await closeShift(deps(), before.id, { countedCash: 0, expectedCash: 0 }, { actor: clerkActor, at: at(-1) });
    const onTime = await startShift(deps(), { openingCash: 0 }, { actor: clerkActor, at: at(-30) });
    await closeShift(deps(), onTime.id, { countedCash: 0, expectedCash: 0 }, { actor: clerkActor, at: at(0) });
    const mine = nos(await today_(ctx.clerk));
    expect(mine).toContain(onTime.shiftNo);
    expect(mine).not.toContain(before.shiftNo);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/shifts?date=${yesterday}`)).status).toBe(403);
    // 值班经理看昨天：昨天开的三个都在（按开班的营业日照旧列），今天开今天交的不在
    const day = await ok<ShiftRecord>(api(ctx.app, clerk2, 'POST', '/api/shifts', { openingCash: 0 }));
    await ok(api(ctx.app, clerk2, 'POST', `/api/shifts/${day.id}/close`, { countedCash: 0, expectedCash: 0 }));
    const past = nos(await ok<ShiftRecord[]>(api(ctx.app, duty, 'GET', `/api/shifts?date=${yesterday}`)));
    expect(past).toHaveLength(3);
    expect(past).not.toContain(day.shiftNo);
    // 今天开、今天交的只列一次
    expect(nos(await today_(clerk2))).toEqual([day.shiftNo]);
  });

  await step('上一位没交班就走了：值班经理先报实点再替他交，交班人写经理、班次还是他的；店员交不了别人的', async () => {
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { shiftBlind: true }));
    const left = await startShift(deps(), { openingCash: 20_000 }, { actor: clerkActor, at: at(-60) });
    const row = (await today_(duty)).find((s) => s.id === left.id)!;
    expect(row).toMatchObject({ status: 'open', staffName: '测试店员' });
    expect((await api(ctx.app, clerk2, 'POST', `/api/shifts/${left.id}/blind-count`, { countedCash: 20_000 })).status).toBe(403);
    expect((await api(ctx.app, clerk2, 'POST', `/api/shifts/${left.id}/close`, { countedCash: 20_000, expectedCash: 20_000 })).status).toBe(403);
    // 值班经理看得到应有现金，盲点照样要先报实点
    const early = await api(ctx.app, duty, 'POST', `/api/shifts/${left.id}/close`, { countedCash: 19_000, expectedCash: 20_000 });
    expect(early.body.error?.code).toBe('BLIND_COUNT_REQUIRED');
    await ok(api(ctx.app, duty, 'POST', `/api/shifts/${left.id}/blind-count`, { countedCash: 19_000 }));
    const done = await ok<ShiftRecord>(api(ctx.app, duty, 'POST', `/api/shifts/${left.id}/close`, { countedCash: 19_000, expectedCash: 20_000, note: '忘了交班就走了' }));
    expect(done).toMatchObject({ staffName: '测试店员', closedByName: '值班经理', closedOnBehalf: true, countedCash: 19_000, expectedCash: 20_000, note: '忘了交班就走了' });
    expect(nos(await today_(ctx.clerk))).toContain(left.shiftNo);
  });
});

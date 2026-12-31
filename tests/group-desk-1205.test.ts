// 汤泉收银需求清单 2026-12-05（docs/CASHIER_V8326.md 第 37 节）：团队接待的三条
//   · 1205-07：发卡台「团队」列全部没结束的团（跨天到店的也在、过了预订那天照样续发）；人都发齐了且都结账离场、或点了结束接待的不列；
//   · 1205-06：主手牌单独设置（服务端把这一批的第一位记成主手牌，页面把点选的那张排到最前面）；发了以后也能换，先离场的不能当、不能换走；
//   · 1205-05 男宾女宾按手牌自己认只在页面（e2e/frontline-frontdesk.spec.ts 团队滴牌那一条）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { GroupBookingDetail, GroupBookingSummary, VisitTeamCard } from '@shared/group-reception';
import { teamSplit } from './desk-kit';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let yesterday: string;

const booking = async (body: object) => {
  const r = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { clientKey: randomUUID(), ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const detail = async (id: number) => (await api<GroupBookingDetail>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings/${id}`)).body;
const issue = (id: number, codes: string[]) =>
  api<{ visits: { id: number; tagCode: string }[]; error: { code: string } }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: id,
  });
const openList = async () => (await api<{ bookings: GroupBookingSummary[] }>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings?date=${today}&open=1`)).body.bookings.map((b) => b.teamName);
/** 结账离店（这里只改库里的状态代替一次结账，结账本身另有用例） */
const settle = (visitId: number) => ctx.sql`UPDATE visits SET status = 'settled', closed_at = now(), closed_by = ${ctx.ownerId} WHERE id = ${visitId}`;
/** 先离场（同收银台办离场：只在打开 yuzu.team_leave 的事务里能写） */
const leaveEarly = (visitId: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`SELECT set_config('yuzu.team_leave', 'on', true)`;
    await tx`UPDATE visits SET team_left_at = now(), team_left_by = ${ctx.ownerId}, ticket_end_at = now() WHERE id = ${visitId}`;
  });
const setMaster = (id: number, visitId: number, clientKey: string = randomUUID()) =>
  api<GroupBookingDetail & { error: { code: string } }>(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${id}/master`, { clientKey, visitId });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
  yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}, 60_000);
afterAll(async () => ctx?.close());

test('1205-07 没结束的团队（跨天）', async ({ step }) => {
  await step('昨天的团没结束：列在发卡台「团队」里，今天照样续发；明天的不列、不能发', async () => {
    const b = await booking({ businessDate: today, teamName: '跨天团', leaderName: '甲', expectedCount: 4 });
    // 预订改到昨天（像是昨天就来了一批）
    await ctx.sql`UPDATE group_bookings SET business_date = ${yesterday} WHERE id = ${b.id}`;
    expect((await issue(b.id, ['K001'])).status).toBe(201);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const later = await booking({ businessDate: tomorrow, teamName: '明天团', leaderName: '乙', expectedCount: 2 });
    const names = await openList();
    expect(names).toContain('跨天团');
    expect(names).not.toContain('明天团');
    // 按日期看（团队预订页）照旧只列那一天的
    expect((await api<{ bookings: GroupBookingSummary[] }>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings?date=${today}`)).body.bookings.map((x) => x.teamName)).not.toContain('跨天团');
    expect((await issue(later.id, ['K002'])).body.error.code).toBe('GROUP_BOOKING_NOT_TODAY');
    // 第二天来的人照样发：并进这个团，主手牌不变
    const second = await issue(b.id, ['K003']);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect((await detail(b.id)).masterTagCode).toBe('K001');
  });
  await step('人都发齐、都结账离场的不再列；没发齐的（有人没来）要手动结束接待才不列', async () => {
    const full = await booking({ businessDate: today, teamName: '齐了的团', leaderName: '丙', expectedCount: 1 });
    const v = (await issue(full.id, ['K004'])).body.visits[0]!.id;
    expect(await openList()).toContain('齐了的团');
    // 撤销以后不算发过：还没发齐，照样列
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/cancel`, { reason: '开错手牌' })).status).toBe(200);
    expect(await openList()).toContain('齐了的团');
    const v2 = (await issue(full.id, ['K005'])).body.visits[0]!.id;
    await settle(v2);
    expect(await openList()).not.toContain('齐了的团');

    const part = await booking({ businessDate: today, teamName: '没来齐的团', leaderName: '丁', expectedCount: 3 });
    const pv = (await issue(part.id, ['K006'])).body.visits[0]!.id;
    await settle(pv);
    expect(await openList()).toContain('没来齐的团');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${part.id}/close`, { action: 'complete' })).status).toBe(200);
    expect(await openList()).not.toContain('没来齐的团');
  });
});

test('1205-06 主手牌单独设置', async ({ step }) => {
  await step('这一批的第一位记成主手牌（页面把点选的排前面）；在店的哪一张都能换成主手牌；店员能办', async () => {
    const b = await booking({ businessDate: today, teamName: '换主团', leaderName: '戊', expectedCount: 4 });
    const r = await issue(b.id, ['K010', 'K008', 'K009']);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await detail(b.id)).masterTagCode).toBe('K010');
    const k8 = r.body.visits.find((x) => x.tagCode === 'K008')!.id;
    const changed = await setMaster(b.id, k8);
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.masterTagCode).toBe('K008');
    expect(changed.body.visits.filter((x) => x.master).map((x) => x.tagCode)).toEqual(['K008']);
    // 同一张再设一次：不变
    expect((await setMaster(b.id, k8)).body.masterTagCode).toBe('K008');
    // 没有「接待发牌」权限的岗位（后台岗）不能换，主手牌不动（页面上的按钮按同一个权限显示）
    await createStaff(ctx.sql, { username: 'backoffice1205', displayName: '后台岗', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
    const k9 = r.body.visits.find((x) => x.tagCode === 'K009')!.id;
    const denied = await api(ctx.app, await login(ctx.app, 'backoffice1205'), 'POST', `/api/group-bookings/${b.id}/master`, { clientKey: randomUUID(), visitId: k9 });
    expect(denied.status).toBe(403);
    expect((await detail(b.id)).masterTagCode).toBe('K008');
    // 记一条操作日志
    const [log] = await ctx.sql<{ detail: { from: number; to: number } }[]>`SELECT detail FROM audit_logs WHERE action = 'group_master_changed' ORDER BY id DESC LIMIT 1`;
    expect(log!.detail.to).toBe(k8);
  });
  await step('换主手牌带操作编号：甲的请求已生效、回应丢了，乙随后换走，甲原样重提只返回第一次的结果、不把主手牌改回去；同一编号换了内容拒绝（Codex #245）', async () => {
    const b = await booking({ businessDate: today, teamName: '编号团', leaderName: '丁', expectedCount: 3 });
    const r = await issue(b.id, ['K015', 'K016', 'K017']);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = (code: string) => r.body.visits.find((x) => x.tagCode === code)!.id;
    const keyA = randomUUID();
    expect((await setMaster(b.id, id('K016'), keyA)).body.masterTagCode).toBe('K016');
    expect((await setMaster(b.id, id('K017'))).body.masterTagCode).toBe('K017');
    const replay = await setMaster(b.id, id('K016'), keyA);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.masterTagCode).toBe('K017');
    const mismatch = await setMaster(b.id, id('K015'), keyA);
    expect(mismatch.status).toBe(409);
    expect((await detail(b.id)).masterTagCode).toBe('K017');
  });
  await step('主手牌撤销了、还没重选：收银台不写「转给主手牌」，团队卡上没有主手牌；选上一张就恢复（试营业前排查，2026-12-31）', async () => {
    const b = await booking({ businessDate: today, teamName: '没主牌团', leaderName: '庚', expectedCount: 3 });
    const [m, x] = (await issue(b.id, ['K018', 'K019'])).body.visits.map((v) => v.id) as [number, number];
    const masters = async () => [(await teamSplit(ctx, x))!.masterTagCode, (await api<{ team: VisitTeamCard }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${x}/team`)).body.team.masterTagCode];
    expect(await masters()).toEqual(['K018', 'K018']);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${m}/cancel`, { reason: '发错了' })).status).toBe(200);
    expect(await masters()).toEqual([null, null]);
    expect((await setMaster(b.id, x)).status).toBe(200);
    expect(await masters()).toEqual(['K019', 'K019']);
  });
  await step('不在这个团的、已离店的、先离场的不能设；主手牌先离场了不能换走；结束接待以后不能换', async () => {
    const b = await booking({ businessDate: today, teamName: '换主拒绝团', leaderName: '己', expectedCount: 5 });
    const r = (await issue(b.id, ['K011', 'K012', 'K013'])).body.visits;
    const [m, x, y] = [r[0]!.id, r[1]!.id, r[2]!.id];
    const other = await booking({ businessDate: today, teamName: '别的团', leaderName: '庚', expectedCount: 1 });
    const o = (await issue(other.id, ['K014'])).body.visits[0]!.id;
    expect((await setMaster(b.id, o)).body.error.code).toBe('VISIT_CHANGED');
    // 先离场的成员不能当主手牌
    await leaveEarly(x);
    expect((await setMaster(b.id, x)).body.error.code).toBe('TEAM_MEMBER_LEFT');
    // 主手牌先离场了：不能换走
    await leaveEarly(m);
    expect((await setMaster(b.id, y)).body.error.code).toBe('TEAM_MEMBER_LEFT');
    expect((await detail(b.id)).visits.find((v) => v.visitId === x)!.leftEarly).toBe(true);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/close`, { action: 'complete' })).status).toBe(200);
    expect((await setMaster(b.id, y)).body.error.code).toBe('GROUP_BOOKING_CLOSED');
  });
});

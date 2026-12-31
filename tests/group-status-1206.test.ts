// 1206-02（店主 2026-12-06《1206 需求》第 2 条「团队预定 已经离场的团队 状态还是接待中」）：
//   · 发齐了、人都结账离店的团队预订显示「已结束」（库里照旧是接待中），团队预订页默认列表不再列、勾「连已结束、已取消的」才列；
//   · 反结账（又有人在店）、调大人数以后自动回到「接待中」；没发齐的不自动结束，手动点「结束」。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { groupBookingCanEnd, groupBookingShownStatus, type GroupBookingDetail, type GroupBookingSummary } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;

const booking = async (body: object) => {
  const r = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { clientKey: randomUUID(), ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const issue = async (id: number, codes: string[]) => {
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: id,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits.map((v) => v.id);
};
const list = async (all: boolean) => (await api<{ bookings: GroupBookingSummary[] }>(ctx.app, ctx.owner, 'GET', `/api/group-bookings?date=${today}&all=${all ? 1 : 0}`)).body.bookings;
const find = async (id: number, all: boolean) => (await list(all)).find((b) => b.id === id);
/** 结账离店（这里只改库里的状态代替一次结账，结账、反结账本身另有用例；显示的状态只看「发了几张、几张在店」，反结账以后在店数变回来就回到接待中） */
const settle = (visitId: number) => ctx.sql`UPDATE visits SET status = 'settled', closed_at = now(), closed_by = ${ctx.ownerId} WHERE id = ${visitId}`;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('1206-02 团队都离场以后的状态', async ({ step }) => {
  await step('显示的状态：发齐且没人在店的接待中算已结束；别的照库里的', () => {
    const b = { status: 'in_progress' as const, expectedCount: 5, issuedCount: 5, openCount: 0 };
    expect(groupBookingShownStatus(b)).toBe('completed');
    expect(groupBookingShownStatus({ ...b, openCount: 1 })).toBe('in_progress');
    expect(groupBookingShownStatus({ ...b, issuedCount: 3 })).toBe('in_progress');
    expect(groupBookingShownStatus({ ...b, issuedCount: 6 })).toBe('completed');
    expect(groupBookingShownStatus({ ...b, status: 'reserved', issuedCount: 0 })).toBe('reserved');
    expect(groupBookingShownStatus({ ...b, status: 'cancelled' })).toBe('cancelled');
    // 没发齐、发过的都走了：不自动结束，给「结束」
    expect(groupBookingCanEnd({ ...b, issuedCount: 3 })).toBe(true);
    expect(groupBookingCanEnd({ ...b, issuedCount: 3, openCount: 1 })).toBe(false);
    expect(groupBookingCanEnd({ ...b, issuedCount: 0 })).toBe(false);
    expect(groupBookingCanEnd(b)).toBe(false);
    expect(groupBookingCanEnd({ ...b, status: 'completed', issuedCount: 3 })).toBe(false);
  });
  await step('发齐、都结账离店：默认列表不再列，勾「连已结束」才列、显示已结束；调大人数以后回到接待中、能接着发', async () => {
    const b = await booking({ businessDate: today, teamName: '都走了的团', leaderName: '甲', expectedCount: 2 });
    const [v1, v2] = await issue(b.id, ['G001', 'G002']);
    await settle(v1!);
    // 还有一位在店：照旧接待中、照旧列
    expect(groupBookingShownStatus((await find(b.id, false))!)).toBe('in_progress');
    await settle(v2!);
    expect(await find(b.id, false)).toBeUndefined();
    const ended = (await find(b.id, true))!;
    expect(ended.status).toBe('in_progress');
    expect(groupBookingShownStatus(ended)).toBe('completed');
    // 没结束的排前面：已结束的排在还在接待的后面
    const live = await booking({ businessDate: today, teamName: '还在的团', leaderName: '乙', expectedCount: 2 });
    const order = (await list(true)).map((x) => x.id);
    expect(order.indexOf(live.id)).toBeLessThan(order.indexOf(b.id));

    // 又来人了：调大人数，回到接待中、能接着发
    const grown = await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/count`, { expectedCount: 3, reason: '又来一位' });
    expect(grown.status, JSON.stringify(grown.body)).toBe(200);
    expect(groupBookingShownStatus((await find(b.id, false))!)).toBe('in_progress');
    await issue(b.id, ['G003']);
  });
  await step('没发齐、发过的都走了：照旧列着（接待中），点「结束」以后才是已结束', async () => {
    const b = await booking({ businessDate: today, teamName: '没来齐的团', leaderName: '丙', expectedCount: 3 });
    const [v] = await issue(b.id, ['G004']);
    await settle(v!);
    const row = (await find(b.id, false))!;
    expect(groupBookingShownStatus(row)).toBe('in_progress');
    expect(groupBookingCanEnd(row)).toBe(true);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/group-bookings/${b.id}/close`, { action: 'complete' })).status).toBe(200);
    expect(await find(b.id, false)).toBeUndefined();
    expect((await find(b.id, true))!.status).toBe('completed');
  });
  await step('结束 / 取消带操作编号（Codex #274）：原样重提返回同一张、不再办一次；编号用在别的预订或另一种操作上的拒绝', async () => {
    const close = (id: number, body: Record<string, unknown>) => api<{ status: string; error: { code: string } }>(ctx.app, ctx.owner, 'POST', `/api/group-bookings/${id}/close`, body);
    const audits = async (id: number) =>
      (
        await ctx.sql<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM audit_logs WHERE target_type = 'group_booking' AND target_id = ${String(id)} AND action IN ('group_booking_completed', 'group_booking_cancelled')`
      )[0]!.n;
    const keyOf = async (id: number) => (await ctx.sql<{ closeKey: string | null }[]>`SELECT close_key FROM group_bookings WHERE id = ${id}`)[0]!.closeKey;
    const a = await booking({ businessDate: today, teamName: '带编号结束的团', leaderName: '丁', expectedCount: 3 });
    const [v] = await issue(a.id, ['G005']);
    await settle(v!);
    const key = randomUUID();
    const first = await close(a.id, { clientKey: key, action: 'complete' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.status).toBe('completed');
    expect(await keyOf(a.id)).toBe(key);
    expect(await audits(a.id)).toBe(1);
    // 回应丢了、原样重提：返回同一张，不多记一条
    const replay = await close(a.id, { clientKey: key, action: 'complete' });
    expect(replay.status).toBe(200);
    expect(replay.body.status).toBe('completed');
    expect(await audits(a.id)).toBe(1);
    // 同一个编号拿去结束别的预订：拒绝，那张预订不动
    const other = await booking({ businessDate: today, teamName: '别的团', leaderName: '戊', expectedCount: 2 });
    const reused = await close(other.id, { clientKey: key, action: 'complete' });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect((await find(other.id, true))!.status).toBe('reserved');
    // 同一个编号换成另一种操作：拒绝
    expect((await close(a.id, { clientKey: key, action: 'cancel', reason: '换成取消' })).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    // 换了编号再点、不带编号的旧请求：已经结束了，按办好了算，记的还是第一次的编号
    expect((await close(a.id, { clientKey: randomUUID(), action: 'complete' })).status).toBe(200);
    expect((await close(a.id, { action: 'complete' })).status).toBe(200);
    expect(await keyOf(a.id)).toBe(key);
    expect(await audits(a.id)).toBe(1);
    // 取消同样带编号
    const cancelKey = randomUUID();
    const cancelled = await close(other.id, { clientKey: cancelKey, action: 'cancel', reason: '客人改期' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    expect(await keyOf(other.id)).toBe(cancelKey);
    expect((await close(other.id, { clientKey: cancelKey, action: 'cancel', reason: '客人改期' })).status).toBe(200);
    expect(await audits(other.id)).toBe(1);
    // 编号格式不对的不收
    expect((await close(a.id, { clientKey: 'not-a-uuid', action: 'complete' })).status).toBe(400);
  });
  // 试营业前排查（2026-12-31）：原来结束了没有办法再打开，拒绝的话却让人「先在预订里重新打开」，后到的人发不进这个团
  await step('结束早了重新打开：回到接待中接着续发；原样重提不多办一次，也不会把别人后来的「结束」又打开；取消了的不能打开', async () => {
    const close = (id: number, body: Record<string, unknown>) => api<{ status: string; error: { code: string } }>(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${id}/close`, body);
    const status = async (id: number) => (await find(id, true))!.status;
    const b = await booking({ businessDate: today, teamName: '结束早了的团', leaderName: '己', expectedCount: 3 });
    await issue(b.id, ['G006']);
    const endKey = randomUUID();
    expect((await close(b.id, { clientKey: endKey, action: 'complete' })).body.status).toBe('completed');
    const late = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'G007', zone: 'male' }], groupBookingId: b.id });
    expect(late.body.error).toMatchObject({ code: 'GROUP_BOOKING_CLOSED', message: expect.stringContaining('重新打开') as unknown as string });

    const reopenKey = randomUUID();
    const back = await close(b.id, { clientKey: reopenKey, action: 'reopen' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.status).toBe('in_progress');
    expect((await ctx.sql`SELECT closed_at, closed_by, close_reason FROM group_bookings WHERE id = ${b.id}`)[0]).toEqual({ closedAt: null, closedBy: null, closeReason: null });
    expect(await find(b.id, false)).toBeDefined();
    // 原来那次「结束」拖到现在才重提：认得编号、状态对不上，拒绝，不会又结束
    expect((await close(b.id, { clientKey: endKey, action: 'complete' })).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect(await status(b.id)).toBe('in_progress');
    await issue(b.id, ['G007']);

    // 重新打开没收到结果、这中间又结束了：原样重提按办过了算，不会又打开；记一条日志
    expect((await close(b.id, { clientKey: randomUUID(), action: 'complete' })).body.status).toBe('completed');
    expect((await close(b.id, { clientKey: reopenKey, action: 'reopen' })).status).toBe(200);
    expect(await status(b.id)).toBe('completed');
    const [logs] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE target_type = 'group_booking' AND target_id = ${String(b.id)} AND action = 'group_booking_reopened'`;
    expect(logs!.n).toBe(1);

    // 结束、打开来回两次以后（编号只留最近一次的），最早那次「结束」才重提：照样认得，不会又把它结束（Codex 审查 #1237）
    const again = randomUUID();
    expect((await close(b.id, { clientKey: randomUUID(), action: 'reopen' })).body.status).toBe('in_progress');
    expect((await close(b.id, { clientKey: again, action: 'complete' })).body.status).toBe('completed');
    // 现在正是结束着的：最早那次重提按办好了算
    expect((await close(b.id, { clientKey: endKey, action: 'complete' })).body.status).toBe('completed');
    expect((await close(b.id, { clientKey: randomUUID(), action: 'reopen' })).body.status).toBe('in_progress');
    for (const old of [endKey, again]) expect((await close(b.id, { clientKey: old, action: 'complete' })).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect(await status(b.id)).toBe('in_progress');
    // 新点的一次照常结束
    expect((await close(b.id, { clientKey: randomUUID(), action: 'complete' })).body.status).toBe('completed');

    // 还没发过牌的打开以后是「预订着」；取消了的不能打开
    const none = await booking({ businessDate: today, teamName: '没发过就结束的团', leaderName: '庚', expectedCount: 2 });
    await close(none.id, { clientKey: randomUUID(), action: 'complete' });
    expect((await close(none.id, { clientKey: randomUUID(), action: 'reopen' })).body.status).toBe('reserved');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/group-bookings/${none.id}/close`, { clientKey: randomUUID(), action: 'cancel', reason: '不来了' })).status).toBe(200);
    expect((await close(none.id, { clientKey: randomUUID(), action: 'reopen' })).body.error.code).toBe('GROUP_BOOKING_CLOSED');
  });
  // 试营业前排查（2026-12-31，front3-1）：前台点了「结束接待」以后切走再回来，发卡台上还找得到这个团、能重新打开；原来只在当时那一屏上有「重新打开」
  await step('发卡台「今天结束的」：还有人在店或没到齐的才列、不混进没结束的里；搜得到；重新打开以后回到上面；前几天结束的、到齐又都走了的、取消的不列', async () => {
    type Desk = { bookings: GroupBookingSummary[]; ended: GroupBookingSummary[] };
    const desk = async (q = '') => {
      const r = await api<Desk>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings?date=${today}&open=1&q=${encodeURIComponent(q)}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return { open: r.body.bookings.map((b) => b.id), ended: r.body.ended.map((b) => b.id), rows: r.body.ended };
    };
    const close = (id: number, action: 'complete' | 'reopen') => api<GroupBookingDetail>(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${id}/close`, { clientKey: randomUUID(), action });
    const before = await desk();

    // 甲：4 人到了 2 位；乙：2 人都到了还在店；丙：都到了、都走了；丁：一位没到
    const a = await booking({ businessDate: today, teamName: '松柏甲', leaderName: '王导', expectedCount: 4 });
    const b = await booking({ businessDate: today, teamName: '松柏乙', leaderName: '李导', expectedCount: 2 });
    const c = await booking({ businessDate: today, teamName: '松柏丙', leaderName: '赵导', expectedCount: 1 });
    const d = await booking({ businessDate: today, teamName: '松柏丁', leaderName: '钱导', expectedCount: 3 });
    await issue(a.id, ['G011', 'G012']);
    const inB = await issue(b.id, ['G013', 'G014']);
    const [inC] = await issue(c.id, ['G015']);
    await settle(inC!);
    for (const x of [a, b, c, d]) expect((await close(x.id, 'complete')).body.status).toBe('completed');
    const now = await desk();
    // 没结束的一栏一个也不多；今天结束的另放一栏，刚结束的在最前
    expect(now.open).toEqual(before.open);
    expect(now.ended.filter((id) => !before.ended.includes(id))).toEqual([d.id, b.id, a.id]);
    expect(now.rows.find((x) => x.id === a.id)).toMatchObject({ teamName: '松柏甲', status: 'completed', issuedCount: 2, openCount: 2, expectedCount: 4 });
    // 按团名、负责人搜得到；搜别的不列
    expect((await desk('松柏甲')).ended).toEqual([a.id]);
    expect((await desk('李导')).ended).toEqual([b.id]);
    expect((await desk('松柏丙')).ended).toEqual([]);
    expect((await desk('没有这个团')).ended).toEqual([]);
    // 都到齐、后来也都走了：不用再发牌，不列
    for (const v of inB) await settle(v);
    expect((await desk()).ended).not.toContain(b.id);

    // 前台自己重新打开：回到没结束的，接着给后到的人发牌
    expect((await close(a.id, 'reopen')).body.status).toBe('in_progress');
    const back = await desk('松柏甲');
    expect(back.open).toEqual([a.id]);
    expect(back.ended).toEqual([]);
    await issue(a.id, ['G016']);

    // 前一个营业日结束的不列
    await ctx.sql`UPDATE group_bookings SET closed_at = closed_at - interval '1 day' WHERE id = ${d.id}`;
    expect((await desk('松柏丁')).ended).toEqual([]);
    // 团队预订页照旧，不带这一栏
    expect((await api<Partial<Desk>>(ctx.app, ctx.owner, 'GET', `/api/group-bookings?date=${today}`)).body.ended).toBeUndefined();
  });
});

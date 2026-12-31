// 防并发第一期 BK8（店主 2026-12-22，docs/PENDING_DECISIONS.md「防并发」）：钟房派钟、补派、选房间时的房间检查。
//   超过核定人数默认拦、值班经理以上可放行；房里有别人只提醒；两边同时往一间房排人，后到的数得到先到的。全部是合成数据。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';
import { allowAllRoomMatrix, importSpaces } from './room-kit';

let ctx: TestContext;
let duty: string;
let foot = 0;
let tagNo = 0;
let techNo = 0;
const spaceId: Record<string, number> = {};

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  ...['S301', 'S302', 'S303', 'S304', 'S305'].map((c) => `L3,S,${c},SPA,1,合成单人间,,合成 ${c},`),
  ...['S321', 'S322'].map((c) => `L3,S,${c},SPA,2,合成双人间,,合成 ${c},`),
  'L3,S,S330,SPA,,合成没填人数,,合成 S330,',
].join('\r\n');

const enter = () => checkinTag(ctx, seqTag('K', ++tagNo), { zone: 'female' });
/** 每次用一位新技师：不和别的用例抢技师 */
const tech = async () => {
  techNo += 1;
  const no = `K${techNo}`;
  const id = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  return id;
};
const entry = async (visitId: number, room?: string) => ({
  visitId,
  itemId: foot,
  quantity: 1,
  tier: 'standard',
  technicianId: await tech(),
  callType: 'designated',
  startNow: false,
  expectedTotal: 19800,
  ...(room ? { spaceId: spaceId[room] } : {}),
});
const dispatch = async (visitId: number, room?: string) => api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), ...(await entry(visitId, room)) });
type Session = { id: number; visitId: number; space: { code: string } | null; spaceVersion: number };
const sessionsOf = async (visitId: number) => ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body.sessions as Session[]).filter((s) => s.visitId === visitId);
/** 一位新客人，派好一个还没选房间的钟 */
const loose = async () => {
  const g = await enter();
  const r = await dispatch(g.visitId);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ...g, session: (await sessionsOf(g.visitId))[0]! };
};
type Guest = Awaited<ReturnType<typeof loose>>;
const place = (g: Guest, room: string, extra: Record<string, unknown> = {}, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', `/api/clockroom/sessions/${g.session.id}/space`, { spaceId: spaceId[room], expectedVersion: g.session.spaceVersion, ...extra });
const placed = async (g: Guest, room: string, extra: Record<string, unknown> = {}, cookie = ctx.clerk) => {
  const r = await place(g, room, extra, cookie);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const inRoom = async (room: string) =>
  (await ctx.sql`SELECT DISTINCT visit_id FROM technician_sessions WHERE space_id = ${spaceId[room]!} AND status IN ('waiting', 'serving')`).map((r) => Number(r.visitId)).sort((a, b) => a - b);

/**
 * 两边同时抢一间房：先把空间那一行锁住，等两笔都发出去、都排到了再放开——没有房态行这把锁时，两边都已经数过「没人」，会一起排进去。
 * 房态行先建好（第一次建行本身会排队，看不出有没有锁）
 */
const race = async <T>(room: string, fire: (version: number) => Promise<T>[]) => {
  const id = spaceId[room]!;
  await ctx.sql`INSERT INTO space_room_states (space_id, store_id, cleaned_at) SELECT id, store_id, created_at FROM spaces WHERE id = ${id} ON CONFLICT DO NOTHING`;
  const [st] = await ctx.sql<{ version: number }[]>`SELECT version FROM space_room_states WHERE space_id = ${id}`;
  let waiting: Promise<T>[] = [];
  await ctx.sql.begin(async (tx) => {
    await tx`SELECT id FROM spaces WHERE id = ${id} FOR UPDATE`;
    waiting = fire(st!.version);
    await new Promise((r) => setTimeout(r, 600));
  });
  return Promise.all(waiting);
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'kduty', displayName: '值班老周', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'kduty');
  Object.assign(spaceId, await importSpaces(ctx, { zones: '楼层,区域名(中文),区域名(英文),备注\r\nL3,合成SPA区,Sample SPA,合成样例', spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  foot = await addItem(ctx, { name: '足疗', category: '足疗', durationMinutes: 60, technicianRequired: true, price: 19800 });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  await allowAllRoomMatrix(ctx);
}, 60_000);
afterAll(async () => ctx?.close());

describe('超过核定人数', () => {
  it('两个人同时往一间单人间排不同的客人：只成一个，另一个写明房里是谁', async () => {
    const [a, b] = [await loose(), await loose()];
    const rs = await race('S301', () => [place(a, 'S301', { seenVisitIds: [] }), place(b, 'S301', { seenVisitIds: [] })]);
    expect(rs.map((r) => r.status).sort(), JSON.stringify(rs.map((r) => r.body.error))).toEqual([200, 409]);
    const won = rs[0]!.status === 200 ? a : b;
    expect(rs.find((r) => r.status === 409)!.body.error).toMatchObject({ code: 'ROOM_FULL', details: { taken: { capacity: 1, guests: [{ visitId: won.visitId, tagCode: won.tagCode }] } } });
    expect(await inRoom('S301')).toEqual([won.visitId]);
  });

  it('钟房选房间与房态中心登记同时抢一间：只成一个', async () => {
    const [a, b, t] = [await loose(), await enter(), await tech()];
    const register = (expectedVersion: number) =>
      api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.S302}/register`, {
        clientKey: randomUUID(),
        tagCode: b.tagCode,
        itemId: foot,
        tier: 'standard',
        quantity: 1,
        technicianId: t,
        callType: 'designated',
        sellerNo: 'clerk',
        note: '',
        start: 'later',
        expectedTotal: 19800,
        expectedVersion,
      });
    const rs = await race('S302', (v) => [place(a, 'S302'), register(v)]);
    expect(
      rs.filter((r) => r.status === 200),
      JSON.stringify(rs.map((r) => r.body.error)),
    ).toHaveLength(1);
    expect(['ROOM_FULL', 'ROOM_IN_USE']).toContain(rs.find((r) => r.status !== 200)!.body.error.code);
    expect(await inRoom('S302')).toHaveLength(1);
  });

  it('派钟、补派、一次派多张也拦；一批里两位进同一间单人间整批不派；后台关了「按核定人数拦」就不拦', async () => {
    const [a, b, c] = [await enter(), await enter(), await enter()];
    const batch = async () => api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch-batch', { clientKey: randomUUID(), entries: [await entry(a.visitId, 'S303'), await entry(b.visitId, 'S303')] });
    expect((await batch()).body.error.code).toBe('ROOM_FULL');
    expect([...(await sessionsOf(a.visitId)), ...(await sessionsOf(b.visitId))]).toEqual([]);

    expect((await dispatch(a.visitId, 'S303')).status).toBe(200);
    expect((await dispatch(b.visitId, 'S303')).body.error.code).toBe('ROOM_FULL');
    // 同一位客人在自己这间再加一个钟：没有多一个人
    expect((await dispatch(a.visitId, 'S303')).status).toBe(200);

    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: false })).status).toBe(200);
    const line = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${c.visitId}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: foot, quantity: 1, tier: 'standard' }],
      expectedTotal: 19800,
    });
    expect(line.status, JSON.stringify(line.body)).toBe(200);
    const [l] = await ctx.sql<{ id: number }[]>`SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${c.visitId} AND l.item_id = ${foot}`;
    const assign = async () =>
      api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/lines/${l!.id}/assign`, { clientKey: randomUUID(), technicianId: await tech(), callType: 'designated', startNow: false, spaceId: spaceId.S303 });
    expect((await assign()).body.error.code).toBe('ROOM_FULL');

    await ctx.sql`INSERT INTO settings (key, value) VALUES ('room_center_rules', '{"capacityCheck": false}'::jsonb) ON CONFLICT DO NOTHING`;
    const [had] = await ctx.sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'room_center_rules'`;
    await ctx.sql`UPDATE settings SET value = value || '{"capacityCheck": false}'::jsonb WHERE key = 'room_center_rules'`;
    try {
      const r = await assign();
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    } finally {
      await ctx.sql`UPDATE settings SET value = ${ctx.sql.json({ ...had!.value, capacityCheck: true } as never)} WHERE key = 'room_center_rules'`;
    }
  });
});

describe('值班经理放行', () => {
  const grant = (g: Guest, room: string, guests: Guest[]) =>
    api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
      purpose: 'room_over_capacity',
      scope: { spaceId: spaceId[room], visitId: g.visitId, guestIds: guests.map((x) => x.visitId), reason: '一家人要在一起' },
      mode: 'password',
      username: 'kduty',
      password: PASSWORD,
    });
  const audit = async (g: Guest) =>
    (await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'clock_session_room' AND target_id = ${String(g.session.id)} ORDER BY id DESC LIMIT 1`)[0]
      ?.detail;

  it('店员要授权：授权以后又进了人要重新授权；放行的授权人与原因进审计，之后给房里的客人加钟不再拦', async () => {
    const [a, b, c] = [await loose(), await loose(), await loose()];
    await placed(a, 'S304');
    const over = { reason: '一家人要在一起' };
    expect((await place(b, 'S304', { over })).body.error.code).toBe('GRANT_REQUIRED');
    const g = await grant(b, 'S304', [a]);
    expect(g.status, JSON.stringify(g.body)).toBeLessThan(300);
    // 授权的是 b，拿去排 c 不行
    expect((await place(c, 'S304', { over: { ...over, grantId: g.body.grantId } })).body.error.code).toBe('GRANT_SCOPE');
    await placed(b, 'S304', { over: { ...over, grantId: g.body.grantId } });
    expect(await audit(b)).toMatchObject({ overCapacity: { capacity: 1, here: [a.tagCode], approver: '值班老周', reason: '一家人要在一起' } });

    const old = await grant(c, 'S304', [a]);
    expect((await place(c, 'S304', { over: { ...over, grantId: old.body.grantId } })).body.error.code).toBe('GRANT_SCOPE');
    expect((await dispatch(b.visitId, 'S304')).status).toBe(200);
  });

  it('值班经理自己排：写原因就行，不用另外授权', async () => {
    const [a, b] = [await loose(), await loose()];
    await placed(a, 'S305');
    expect((await place(b, 'S305', {}, duty)).body.error.code).toBe('ROOM_FULL');
    expect((await place(b, 'S305', { over: { reason: '' } }, duty)).status).toBe(400);
    await placed(b, 'S305', { over: { reason: '客人自己要求' } }, duty);
    expect(await audit(b)).toMatchObject({ overCapacity: { approver: '值班老周', reason: '客人自己要求' } });
  });
});

describe('房里有别人、还没满', () => {
  it('先提醒，看过再确认就排进去；确认的这一会儿又进了别人要再问；没带「看过谁」的旧页面照旧', async () => {
    const [a, b, c, d] = [await loose(), await loose(), await loose(), await loose()];
    await placed(a, 'S330', { seenVisitIds: [] });
    expect((await place(b, 'S330', { seenVisitIds: [] })).body.error).toMatchObject({ code: 'ROOM_OCCUPIED', details: { taken: { capacity: null, guests: [{ visitId: a.visitId }] } } });
    expect((await sessionsOf(b.visitId))[0]!.space).toBeNull();
    await placed(c, 'S330');
    const again = await place(b, 'S330', { seenVisitIds: [a.visitId] });
    expect(again.body.error).toMatchObject({ code: 'ROOM_OCCUPIED' });
    expect(again.body.error.details.taken.guests.map((g: { visitId: number }) => g.visitId).sort()).toEqual([a.visitId, c.visitId].sort());
    await placed(b, 'S330', { seenVisitIds: [a.visitId, c.visitId] });
    // 双人间：第二位提醒，第三位拦
    await placed(d, 'S321');
    const [e, f] = [await loose(), await loose()];
    expect((await place(e, 'S321', { seenVisitIds: [] })).body.error.code).toBe('ROOM_OCCUPIED');
    await placed(e, 'S321', { seenVisitIds: [d.visitId] });
    expect((await place(f, 'S321', { seenVisitIds: [d.visitId, e.visitId] })).body.error.code).toBe('ROOM_FULL');
  });

  it('同一位客人的第二个钟排进自己那间、清掉房间：都不问', async () => {
    const a = await loose();
    await placed(a, 'S322', { seenVisitIds: [] });
    expect((await dispatch(a.visitId)).status).toBe(200);
    const second = (await sessionsOf(a.visitId)).find((s) => s.space === null)!;
    await placed({ ...a, session: second }, 'S322', { seenVisitIds: [] });
    const now = (await sessionsOf(a.visitId)).find((s) => s.id === second.id)!;
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${second.id}/space`, { spaceId: null, expectedVersion: now.spaceVersion, seenVisitIds: [] });
    expect(r.status).toBe(200);
  });
});

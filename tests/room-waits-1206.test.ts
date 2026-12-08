// 1206-05 项目配可用房型与房间号、排队等房（店主 2026-12-06《1206 需求》第 5 条；RE05；docs/ROOM_WAITS.md），接上数据库走一遍：
//   · 项目存可用房型、房间（停用的房型、别处的房间不收）；登记、换房进不在里面的房间被拒；
//   · 没有能做的空房时排队（同一编号原样重提是同一行，一位只排一个）；房间清洁完成以后按排队先后留给项目对得上的那位，
//     别的客人登记、安排休息、换房都进不了留着的房间，留给的那位进去排队就结束；取消排队、房间又不空了，留着的房间接着给下一位；客人结账离店从队里拿掉。
// 拦的是：配了可用房间的项目照样派进别的房、空出来的房间被后到的人占了、一间房留给两位、离店的客人一直占着队、
// 排队结果待确认时作废了原请求晚到又排上、房间直接指定了房型以后后端还按业态判断。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import type { ServiceItem } from '../src/shared/types';
import { sweepRoomWaits } from '../src/server/modules/room-waits';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let spa = 0;
let foot = 0;
let tech = 0;
let spaCategory = 0;
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S301,SPA,1,合成SPA一号,,合成 S301,',
  'L3,S,S302,SPA,1,合成SPA二号,,合成 S302,',
  'L3,F,F311,足浴,1,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,1,合成足浴二号,,合成 F312,',
  'L2,H,H201,休息大厅,1,合成大厅床位 201,,合成 H201,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const enter = async () => {
  const code = `W${String(++tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode: code };
};
/** 登记（候排：先开房、不排技师，房间就算在用了） */
const register = (code: string, tagCode: string, itemId: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/register`, {
    clientKey: randomUUID(),
    tagCode,
    itemId,
    tier: 'standard',
    quantity: 1,
    callType: 'rotation',
    awaitTech: true,
    sellerNo: 'clerk',
    note: '',
    start: 'later',
    expectedTotal: 19800,
  });
const act = async (code: string, action: string, body: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/${action}`, { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
/** 退房 → 待清（还没清洁完成） */
const vacate = async (code: string) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId[code]}/checkout-preview`)).body;
  const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const wait = (visitId: number, itemId: number, clientKey = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', '/api/room-center/waits', { clientKey, visitId, itemId, tier: null });
const waitsOf = async () => (await board()).waits;
const saveItem = (id: number | null, body: Record<string, unknown>) =>
  api<{ items: ServiceItem[] }>(ctx.app, ctx.owner, id ? 'PUT' : 'POST', id ? `/api/items/${id}` : '/api/items', { category: '合成', technicianRequired: true, price: 19800, ...body });

beforeAll(async () => {
  ctx = await setup();
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  spaCategory = Number((await board()).categories.find((c) => c.name === 'SPA 房')!.id);
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '01', name: '技师01', gender: 'female', grade: 'professional' });
  tech = t.body.technicians[0].id;
  expect(tech).toBeGreaterThan(0);
});
afterAll(async () => ctx?.close());

describe('项目配可用房型与房间', () => {
  it('存房型、房间，读得回；停用的房型、不在的房间不收；不带这两项的旧页面保存不动它们', async () => {
    const a = await saveItem(null, { name: '合成 SPA 精油', roomCategoryIds: [spaCategory] });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    spa = a.body.items.find((i) => i.name === '合成 SPA 精油')!.id;
    const b = await saveItem(null, { name: '合成足疗', roomSpaceIds: [spaceId.F311] });
    foot = b.body.items.find((i) => i.name === '合成足疗')!.id;
    expect(b.body.items.find((i) => i.id === foot)).toMatchObject({ roomCategoryIds: [], roomSpaceIds: [spaceId.F311] });
    expect((await saveItem(foot, { name: '合成足疗', roomCategoryIds: [999999] })).status).toBe(400);
    expect((await saveItem(foot, { name: '合成足疗', roomSpaceIds: [999999] })).status).toBe(400);
    const keep = await saveItem(foot, { name: '合成足疗', note: '旧页面不带可用房间' });
    expect(keep.body.items.find((i) => i.id === foot)).toMatchObject({ roomSpaceIds: [spaceId.F311] });
    const opts = await api<{ groups: { categoryId: number | null; name: string; rooms: { code: string }[] }[] }>(ctx.app, ctx.owner, 'GET', '/api/items/room-options');
    expect(opts.body.groups.find((g) => g.categoryId === spaCategory)?.rooms.map((r) => r.code)).toEqual(['S301', 'S302']);
  });

  it('登记、换房进不在可用房间里的被拒（ROOM_NOT_FOR_ITEM）；在里面的照常登记', async () => {
    const g = await enter();
    const bad = await register('F312', g.tagCode, foot);
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('ROOM_NOT_FOR_ITEM');
    expect((await register('F311', g.tagCode, foot)).status).toBe(200);
    // 换房也一样：候排的项目只在 F311 做，换不到 F312
    const move = await act('F311', 'move', { toSpaceId: spaceId.F312 });
    expect(move.status).toBe(422);
    expect(move.body.error.code).toBe('ROOM_NOT_FOR_ITEM');
    await vacate('F311');
    expect((await act('F311', 'cleaned')).status).toBe(200);
  });
});

describe('排队等房', () => {
  let a: { visitId: number; tagCode: string };
  let b: { visitId: number; tagCode: string };
  let c: { visitId: number; tagCode: string };

  it('两间 SPA 房都在用：排队（同一编号原样重提是同一行；一位只排一个）', async () => {
    const [x, y] = [await enter(), await enter()];
    expect((await register('S301', x.tagCode, spa)).status).toBe(200);
    expect((await register('S302', y.tagCode, spa)).status).toBe(200);
    [a, b, c] = [await enter(), await enter(), await enter()];
    const key = randomUUID();
    expect((await wait(a.visitId, spa, key)).status).toBe(200);
    expect((await wait(a.visitId, spa, key)).status).toBe(200);
    expect((await wait(a.visitId, foot)).body.error.code).toBe('ALREADY_WAITING');
    expect((await wait(b.visitId, spa)).status).toBe(200);
    expect((await wait(c.visitId, spa)).status).toBe(200);
    // 同一位客人同时点两次「排队」（两个编号）：一个排上，另一个答「已经在排队」，不报服务器出错
    const twice = await enter();
    const both = await Promise.all([wait(twice.visitId, spa), wait(twice.visitId, spa)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error.code).toBe('ALREADY_WAITING');
    const extra = (await waitsOf()).find((w) => w.tagCode === twice.tagCode)!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/waits/${extra.id}/cancel`, {})).status).toBe(200);
    const ws = await waitsOf();
    expect(ws.map((w) => [w.tagCode, w.position, w.status])).toEqual([
      [a.tagCode, 1, 'waiting'],
      [b.tagCode, 2, 'waiting'],
      [c.tagCode, 3, 'waiting'],
    ]);
  });

  it('退房待清时不留；清洁完成就留给排第一的；别人登记不进（ROOM_HELD），留给的那位登记进去排队就结束', async () => {
    await vacate('S301');
    expect((await waitsOf())[0]!.status).toBe('waiting');
    expect((await act('S301', 'cleaned')).status).toBe(200);
    let ws = await waitsOf();
    expect(ws[0]).toMatchObject({ tagCode: a.tagCode, status: 'held', heldSpaceId: spaceId.S301 });
    const other = await register('S301', b.tagCode, spa);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('ROOM_HELD');
    expect((await register('S301', a.tagCode, spa)).status).toBe(200);
    ws = await waitsOf();
    expect(ws.map((w) => [w.tagCode, w.position, w.status])).toEqual([
      [b.tagCode, 1, 'waiting'],
      [c.tagCode, 2, 'waiting'],
    ]);
  });

  it('留着的房间进了维修就放回排队；取消排队，留着的房间接着给下一位', async () => {
    await vacate('S302');
    expect((await act('S302', 'cleaned')).status).toBe(200);
    expect((await waitsOf())[0]).toMatchObject({ tagCode: b.tagCode, status: 'held', heldSpaceId: spaceId.S302 });
    const move = await act('S301', 'move', { toSpaceId: spaceId.S302 });
    expect(move.status).toBe(409);
    expect(move.body.error.code).toBe('ROOM_HELD');
    expect((await act('S302', 'maintenance', { reason: '合成：空调坏了', expectedAt: new Date(Date.now() + 3 * 3600_000).toISOString() })).status).toBe(200);
    await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    expect((await waitsOf())[0]).toMatchObject({ tagCode: b.tagCode, status: 'waiting', heldSpaceId: null });
    expect((await act('S302', 'restore')).status).toBe(200);
    await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    const held = (await waitsOf())[0]!;
    expect(held).toMatchObject({ tagCode: b.tagCode, status: 'held' });
    const r = await api<RoomCenterBoard>(ctx.app, ctx.clerk, 'POST', `/api/room-center/waits/${held.id}/cancel`, {});
    expect(r.status).toBe(200);
    expect(r.body.waits.map((w) => [w.tagCode, w.status, w.heldSpaceId])).toEqual([[c.tagCode, 'held', spaceId.S302]]);
  });

  it('客人结账离店：留给这位客人的房间别人马上能用；每分钟的扫描把这一行从队里拿掉', async () => {
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${c.visitId}`)).body;
    const out = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [c.visitId],
      expectedTotal: p.totalAmount,
      payments: [{ method: 'cash', amount: p.totalAmount }],
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(await waitsOf()).toEqual([]);
    const d = await enter();
    expect((await register('S302', d.tagCode, spa)).status).toBe(200);
    await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    const [row] = await ctx.sql<{ status: string }[]>`SELECT status FROM room_waits WHERE visit_id = ${c.visitId}`;
    expect(row?.status).toBe('left');
  });
});

describe('休息大厅的床位', () => {
  it('排队时就有空床位：马上留给这位；别的客人安排不进来（ROOM_HELD）；留给的那位安排休息，排队就结束', async () => {
    const lobby = await saveItem(null, { name: '合成大厅采耳', roomSpaceIds: [spaceId.H201] });
    const item = lobby.body.items.find((i) => i.name === '合成大厅采耳')!.id;
    const [e, f] = [await enter(), await enter()];
    expect((await wait(e.visitId, item)).body.waits).toMatchObject([{ tagCode: e.tagCode, status: 'held', heldSpaceId: spaceId.H201 }]);
    const rest = (tagCode: string) => api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.H201}/rest`, { clientKey: randomUUID(), tagCode });
    const other = await rest(f.tagCode);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('ROOM_HELD');
    expect((await rest(e.tagCode)).status).toBe(200);
    expect(await waitsOf()).toEqual([]);
  });
});

describe('排队的结果待确认（Codex #291）', () => {
  // 拦的是：排队请求超时以后员工确认作废了，原请求晚到又排上（作废等于没用）；已经排上的被当成没排上作废掉（查回与作废说的不一样）
  it('先确认作废：原请求晚到整笔不做（OP_ABANDONED）；排上了的只查回、不作废', async () => {
    const g = await enter();
    const ops = (key: string) => `/api/room-center/wait-ops/${key}`;
    const key = randomUUID();
    expect((await api(ctx.app, ctx.clerk, 'GET', ops(key))).body).toEqual({ found: false, abandoned: false });
    const fenced = await api(ctx.app, ctx.clerk, 'POST', `${ops(key)}/abandon`, { type: 'room_wait' });
    expect(fenced.status).toBe(200);
    expect(fenced.body).toEqual({ found: false, abandoned: true });
    const late = await wait(g.visitId, spa, key);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('OP_ABANDONED');
    expect((await waitsOf()).some((w) => w.visitId === g.visitId)).toBe(false);
    expect((await api(ctx.app, ctx.clerk, 'GET', ops(key))).body).toEqual({ found: false, abandoned: true });
    // 作废以后换个编号重新排：排上了；查回、再作废都答「排上了」，不登记作废
    const again = randomUUID();
    expect((await wait(g.visitId, spa, again)).status).toBe(200);
    const found = { found: true, type: 'room_wait', visitId: g.visitId };
    expect((await api(ctx.app, ctx.clerk, 'GET', ops(again))).body).toEqual(found);
    expect((await api(ctx.app, ctx.clerk, 'POST', `${ops(again)}/abandon`, { type: 'room_wait' })).body).toEqual(found);
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM op_fences WHERE key = ${again}`;
    expect(n!.n).toBe(0);
  });
});

describe('房间直接指定了房型（房型台账按房号写，迁移 910）', () => {
  // 拦的是：房型台账把一间房直接归到别的房型以后，房态中心按指定的房型推荐、排队，后端登记却还按业态判断，拒了能做的房间（或反过来放进不能做的）
  it('按指定的房型算：可用房间的选项、房态中心与登记都把它当这个房型', async () => {
    await ctx.sql`UPDATE spaces SET room_category_id = ${spaCategory} WHERE id = ${spaceId.F312!}`;
    const opts = await api<{ groups: { categoryId: number | null; rooms: { code: string }[] }[] }>(ctx.app, ctx.owner, 'GET', '/api/items/room-options');
    expect(opts.body.groups.find((g) => g.categoryId === spaCategory)?.rooms.map((r) => r.code)).toEqual(['F312', 'S301', 'S302']);
    expect(opts.body.groups.flatMap((g) => (g.categoryId === spaCategory ? [] : g.rooms.map((r) => r.code)))).not.toContain('F312');
    expect((await room('F312')).categoryKey).toBe(`c${spaCategory}`);
    const g = await enter();
    const r = await register('F312', g.tagCode, spa);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
});

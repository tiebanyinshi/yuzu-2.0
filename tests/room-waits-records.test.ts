// 排队等房：排队记录、实时看排队、轮到了提醒员工去告诉客人（店主 2026-12-18，docs/ROOM_WAITS.md 第 8 节，PW1–PW8），接上数据库走一遍：
//   · 房间留给排队的客人那一刻记一行经过（留房），给能派钟、能打扫的员工发站内信，写清手牌、留的哪间、客人现在在哪；
//   · 员工点「已通知客人」只记一笔（谁、几点），点两次只记一次；房间不留了的拒绝；放回排队以后再留到房要重新通知，
//     请求带着看到的那一次留房，回包丢了重提的旧请求不记到新留的房上；
//   · 进了留的房间记一行经过（进房）；「记录查询」的排队记录一位客人排一次一行，点开按时间列每一步；只看一间房列留过这间的；
//   · 升级前就有的排队（没有经过）照 room_waits 原来几列出记录。
// 拦的是：留到房没人知道、通知过的放回再留还显示已通知、重提的旧请求把新留的房记成已通知、点两次记两笔、排队记录漏了放回或通知、
// 别的房间的排队混进只看一间房、升级前留的房点不了「已通知客人」。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomRecordsResult } from '../src/shared/room-center-1211';
import type { SpaceLedger } from '../src/shared/spaces';
import type { ServiceItem } from '../src/shared/types';
import { sweepRoomWaits } from '../src/server/modules/room-waits';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let spa = 0;
let spaCategory = 0;
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S301,SPA,1,合成SPA一号,,合成 S301,',
  'L3,S,S302,SPA,1,合成SPA二号,,合成 S302,',
  'L2,H,H201,休息大厅,1,合成大厅床位 201,,合成 H201,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const enter = async () => {
  const code = `Q${String(++tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode: code };
};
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
const vacate = async (code: string) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId[code]}/checkout-preview`)).body;
  const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const wait = (visitId: number, itemId: number) => api(ctx.app, ctx.clerk, 'POST', '/api/room-center/waits', { clientKey: randomUUID(), visitId, itemId, tier: null });
const waitsOf = async () => (await board()).waits;
const informed = (id: number, holdId: number) => api<RoomCenterBoard>(ctx.app, ctx.clerk, 'POST', `/api/room-center/waits/${id}/informed`, { holdId });
/** 看板上这一位现在的那一次留房 */
const holdOf = async (id: number) => (await waitsOf()).find((w) => w.id === id)!.holdId;
const eventsOf = (waitId: number) =>
  ctx.sql<{ id: number; kind: string; spaceId: number | null; staffId: number | null; detail: Record<string, unknown> }[]>`
    SELECT id::int AS id, kind, space_id, staff_id, detail FROM room_wait_events WHERE wait_id = ${waitId} ORDER BY id`;
const noticesOf = (waitId: number) =>
  ctx.sql<{ staffId: number; title: string; body: string }[]>`
    SELECT staff_id, title, body FROM oa_notifications WHERE ref_type = 'room_wait' AND ref_id = ${waitId} ORDER BY staff_id`;
const records = async (q: string) => {
  const r = await api<RoomRecordsResult>(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/list?${q}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  ctx = await setup();
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  spaCategory = Number((await board()).categories.find((c) => c.name === 'SPA 房')!.id);
  const a = await api<{ items: ServiceItem[] }>(ctx.app, ctx.owner, 'POST', '/api/items', {
    category: '合成',
    technicianRequired: true,
    price: 19800,
    name: '合成 SPA 排队',
    roomCategoryIds: [spaCategory],
  });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  spa = a.body.items.find((i) => i.name === '合成 SPA 排队')!.id;
});
afterAll(async () => ctx?.close());

test('排队到了提醒员工去告诉客人、已通知客人、排队记录', async ({ step }) => {
  let a: { visitId: number; tagCode: string };
  let b: { visitId: number; tagCode: string };
  let aWait = 0;
  let firstHold = 0;
  let bWait = 0;
  /** 记录查询的起止（查询串里 from= 后面那一段：「营业日&to=自然日的今天」） */
  let span = '';

  await step('两间 SPA 房都在用：A 在大厅床位上休息、B 不在房间里，两位排队', async () => {
    // 记录按门店的自然日查；零点到营业日切换之间营业日还是昨天：从营业日查到自然日的今天（与页面的「今天」一样）
    const business = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.today as string;
    const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: ctx.config.timezone }).format(new Date());
    span = business < calendar ? `${business}&to=${calendar}` : `${business}&to=${business}`;
    const [x, y] = [await enter(), await enter()];
    expect((await register('S301', x.tagCode, spa)).status).toBe(200);
    expect((await register('S302', y.tagCode, spa)).status).toBe(200);
    [a, b] = [await enter(), await enter()];
    const rest = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.H201}/rest`, { clientKey: randomUUID(), tagCode: a.tagCode });
    expect(rest.status, JSON.stringify(rest.body)).toBe(200);
    expect((await wait(a.visitId, spa)).status).toBe(200);
    expect((await wait(b.visitId, spa)).status).toBe(200);
    const ws = await waitsOf();
    [aWait, bWait] = [ws[0]!.id, ws[1]!.id];
    expect(ws.map((w) => [w.tagCode, w.status, w.informedAt])).toEqual([
      [a.tagCode, 'waiting', null],
      [b.tagCode, 'waiting', null],
    ]);
    // 还没留到房：不能点「已通知客人」；不带看到的那一次留房的，参数不对
    expect(ws[0]!.holdId).toBe(0);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/waits/${aWait}/informed`, {})).status).toBe(400);
    const early = await informed(aWait, 0);
    expect(early.status).toBe(409);
    expect((early.body as unknown as { error: { code: string } }).error.code).toBe('WAIT_NOT_HELD');
    expect(await noticesOf(aWait)).toEqual([]);
  });

  await step('S301 清洁完成留给 A：记一行留房（排第几、客人在 H201），给员工发站内信写清手牌、房间、客人在哪', async () => {
    await vacate('S301');
    expect((await act('S301', 'cleaned')).status).toBe(200);
    const [w] = await waitsOf();
    expect(w).toMatchObject({ id: aWait, status: 'held', heldSpaceId: spaceId.S301, informedAt: null, informedBy: null });
    const ev = await eventsOf(aWait);
    expect(ev).toHaveLength(1);
    expect(w!.holdId).toBe(ev[0]!.id);
    expect(ev[0]).toMatchObject({ kind: 'hold', spaceId: spaceId.S301, staffId: null });
    expect(ev[0]!.detail).toMatchObject({ position: 1, where: 'H201' });
    expect(Number(ev[0]!.detail.notified)).toBeGreaterThan(0);
    const notes = await noticesOf(aWait);
    expect(notes.length).toBe(Number(ev[0]!.detail.notified));
    expect(notes.map((n) => n.staffId)).toContain(ctx.clerkId);
    expect(notes[0]!.title).toBe(`S301 空出来了：去告诉手牌 ${a.tagCode}`);
    expect(notes[0]!.body).toContain('客人现在在 H201');
    expect(notes[0]!.body).toContain('已通知客人');
  });

  await step('点「已通知客人」：记谁、几点，看板上那一行写上；再点一次原样返回、只记一笔；写审计', async () => {
    firstHold = await holdOf(aWait);
    const r = await informed(aWait, firstHold);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const w = r.body.waits.find((x) => x.id === aWait)!;
    expect(w.informedAt).not.toBeNull();
    expect(w.informedBy).toBeTruthy();
    expect((await informed(aWait, firstHold)).status).toBe(200);
    expect((await eventsOf(aWait)).filter((e) => e.kind === 'informed')).toEqual([expect.objectContaining({ spaceId: spaceId.S301, staffId: ctx.clerkId })]);
    const audit = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'room_wait' AND detail->>'op' = 'informed'`;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.detail).toMatchObject({ waitId: aWait, tagCode: a.tagCode, spaceId: spaceId.S301 });
  });

  await step('留着的 S301 进了维修：放回排队（记一行放回），点「已通知客人」被拒；修好再留，要重新通知，旧的那次重提不记到新留的房上', async () => {
    expect((await act('S301', 'maintenance', { reason: '合成：灯坏了', expectedAt: new Date(Date.now() + 3 * 3600_000).toISOString() })).status).toBe(200);
    await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    expect((await waitsOf())[0]).toMatchObject({ id: aWait, status: 'waiting', informedAt: null });
    const refused = await informed(aWait, firstHold);
    expect(refused.status).toBe(409);
    expect((await act('S301', 'restore')).status).toBe(200);
    await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    expect((await waitsOf())[0]).toMatchObject({ id: aWait, status: 'held', heldSpaceId: spaceId.S301, informedAt: null });
    expect((await eventsOf(aWait)).map((e) => e.kind)).toEqual(['hold', 'informed', 'release', 'hold']);
    // 第一次点的回包丢了、页面重提：对不上这一次留房，拒绝，看板照旧写还没通知
    const late = await informed(aWait, firstHold);
    expect(late.status).toBe(409);
    expect((late.body as unknown as { error: { code: string } }).error.code).toBe('WAIT_HOLD_CHANGED');
    expect((await waitsOf())[0]).toMatchObject({ id: aWait, informedAt: null });
    const secondHold = await holdOf(aWait);
    expect(secondHold).toBeGreaterThan(firstHold);
    expect((await informed(aWait, secondHold)).status).toBe(200);
    expect((await eventsOf(aWait)).map((e) => e.kind)).toEqual(['hold', 'informed', 'release', 'hold', 'informed']);
    // 同一位客人的排队归一条站内信：没看的刷新那一条，不多发
    expect((await noticesOf(aWait)).filter((n) => n.staffId === ctx.clerkId)).toHaveLength(1);
  });

  await step('A 登记进留给他的 S301：排队结束，记一行进房；B 取消排队', async () => {
    expect((await register('S301', a.tagCode, spa)).status).toBe(200);
    expect((await eventsOf(aWait)).map((e) => [e.kind, e.spaceId])).toEqual([
      ['hold', spaceId.S301],
      ['informed', spaceId.S301],
      ['release', spaceId.S301],
      ['hold', spaceId.S301],
      ['informed', spaceId.S301],
      ['done', spaceId.S301],
    ]);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/waits/${bWait}/cancel`, {})).status).toBe(200);
    expect(await waitsOf()).toEqual([]);
  });

  await step('排队记录：一位客人排一次一行，结果、留了哪间、按时间列每一步；按手牌筛；导出', async () => {
    const r = await records(`kind=wait&from=${span}`);
    expect(r.rows.map((x) => [x.kind, x.tags, x.result])).toEqual([
      ['wait', [b.tagCode], '已取消'],
      ['wait', [a.tagCode], '已进房'],
    ]);
    const rowA = r.rows[1]!;
    expect(rowA.room).toBe('S301');
    expect(rowA.action).toBe('排队等房 · 合成 SPA 排队');
    expect(rowA.text).toContain(`手牌 ${a.tagCode} 排第 1 位等「合成 SPA 排队」`);
    expect(rowA.text).toContain('进了 S301');
    expect(rowA.detail.map((d) => d.label)).toEqual(['排队', '留房', '已通知客人', '放回排队', '留房', '已通知客人', '进房', '等房']);
    expect(rowA.detail[1]!.value).toContain('客人在 H201');
    const rowB = r.rows[0]!;
    expect(rowB.text).toContain(`手牌 ${b.tagCode} 排第 2 位`);
    expect(rowB.detail.map((d) => d.label)).toEqual(['排队', '取消排队', '等房']);
    expect((await records(`kind=wait&from=${span}&tag=${a.tagCode}`)).rows).toHaveLength(1);
    const csv = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/export.csv?kind=wait&from=${span}`);
    expect(csv.status).toBe(200);
  });

  await step('只看一间房：S301 列 A 的排队（类别「排队」），S302 不列', async () => {
    const one = await records(`kind=all&space=${spaceId.S301}&from=${span}`);
    expect(one.rows.filter((x) => x.kind === 'wait').map((x) => x.tags)).toEqual([[a.tagCode]]);
    const other = await records(`kind=all&space=${spaceId.S302}&from=${span}`);
    expect(other.rows.filter((x) => x.kind === 'wait')).toEqual([]);
  });

  await step('升级前就有的排队（没有经过）：照 room_waits 原来几列出留房、进房', async () => {
    const c = await enter();
    const [row] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_waits (client_key, visit_id, item_id, status, held_space_id, held_at, created_by, created_at, ended_at, ended_by)
      VALUES (${randomUUID()}, ${c.visitId}, ${spa}, 'done', ${spaceId.S302!}, now() - interval '5 minutes', ${ctx.clerkId}, now() - interval '20 minutes', now() - interval '2 minutes', ${ctx.clerkId})
      RETURNING id`;
    const r = await records(`kind=wait&from=${span}&tag=${c.tagCode}`);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!).toMatchObject({ room: 'S302', result: '已进房' });
    expect(r.rows[0]!.detail.map((d) => d.label)).toEqual(['排队', '留房', '进房', '等房']);
    expect(r.rows[0]!.text).toContain('等了 15 分钟留到 S302');
    expect(await eventsOf(Number(row!.id))).toEqual([]);
  });

  await step('升级前就留了房、还没进房的：看板上这一次留房记为 0，带 0 点「已通知客人」记得上', async () => {
    const d = await enter();
    const [row] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_waits (client_key, visit_id, item_id, status, held_space_id, held_at, created_by, created_at)
      VALUES (${randomUUID()}, ${d.visitId}, ${spa}, 'held', ${spaceId.S302!}, now() - interval '3 minutes', ${ctx.clerkId}, now() - interval '10 minutes')
      RETURNING id`;
    const id = Number(row!.id);
    expect((await waitsOf()).find((w) => w.id === id)).toMatchObject({ status: 'held', heldSpaceId: spaceId.S302, holdId: 0, informedAt: null });
    expect((await informed(id, 0)).status).toBe(200);
    expect((await waitsOf()).find((w) => w.id === id)?.informedAt).not.toBeNull();
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(['informed']);
  });
});

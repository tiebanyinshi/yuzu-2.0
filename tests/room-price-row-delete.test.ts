// 价格表「删这一行」（店主 2026-12-18：「我想删掉一些房间怎么删」——价格表上能删组、能改房号，删不了一行）。接上数据库走一遍：
//   · 先看：列出一起停用的房号，只读；前台岗位看不了、删不了；
//   · 确认时带看到的两个版本号与那几间：版本号变了、房号变了都拒绝，什么都不写；
//   · 有人在用的房整笔拒绝（这一行和房都原样）；
//   · 删好：价格表上没有这一行，房停用、房型标删除，改动记录留着删之前的名称、房号、收费，审计一条；原样重提回 404、不再写；
//   · 删了以后：名字能给新的一行用；停用的房号写进别的行按原来那间恢复；组里没有行了能删组。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCellPlan, RoomPriceChangeView, RoomPriceTableView } from '../src/shared/room-groups';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let floor = 0;
let groupId = 0;
let keepId = 0;
let goneId = 0;

const head = { department: 'leisure', dispatchTechnician: false, businessType: '棋牌', boardTab: '', productCategoryCode: '' } as const;
const hourly = { mode: 'hourly', startPrice: 1900, startHours: 1, hourPrice: 5990 } as const;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const table = async () => (await api<RoomPriceTableView>(ctx.app, ctx.owner, 'GET', '/api/admin/room-price-table')).body;
const rowOf = (t: RoomPriceTableView, id: number) => [...t.groups.flatMap((g) => g.rows), ...t.ungrouped].find((r) => r.categoryId === id);
const look = (id: number) => api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${id}/delete/preview`, {});
const remove = (id: number, body: object) => api<{ plan: RoomCellPlan; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${id}/delete`, body);
const setRooms = async (id: number, rooms: string, extra: object = {}) => {
  const p = (await api<RoomCellPlan>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/rows/${id}/rooms/preview`, { rooms, ...extra })).body;
  return api<{ plan: RoomCellPlan; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${id}/rooms`, {
    rooms,
    ...extra,
    version: p.version,
    expect: { create: p.create, restore: p.restore, move: p.move.map((m) => m.code), disable: p.disable },
  });
};
const space = async (c: string) => (await ctx.sql<{ id: number; active: boolean; roomCategoryId: number | null }[]>`SELECT id, active, room_category_id FROM spaces WHERE code = ${c}`)[0]!;

beforeAll(async () => {
  ctx = await setup();
  const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L9', '合成九楼') RETURNING id`;
  floor = Number(f!.id);
  const g = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', { name: '娱乐区', ...head });
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  groupId = g.body.id;
  keepId = (await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId, name: '台球', capacity: 1, remark: '', plan: hourly })).body.id;
  goneId = (await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId, name: '斯诺克', capacity: 1, remark: '起开 19', plan: hourly })).body.id;
  expect((await setRooms(keepId, 'TQ01、TQ02', { floorId: floor })).status).toBe(200);
  expect((await setRooms(goneId, 'SNK01、SNK02', { floorId: floor })).status).toBe(200);
});
afterAll(async () => ctx?.close());

describe('价格表删一行', () => {
  it('先看：列出一起停用的房号；前台岗位看不了、删不了', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/admin/room-price-table/rows/${goneId}/delete/preview`, {})).status).toBe(403);
    const row = rowOf(await table(), goneId)!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/admin/room-price-table/rows/${goneId}/delete`, { version: row.version, planVersion: row.planVersion, disable: [] })).status).toBe(403);
    const p = await look(goneId);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ disable: ['SNK01', 'SNK02'], create: [], restore: [], move: [], blocked: [] });
    // 只看不写
    expect(rowOf(await table(), goneId)?.rooms.map((r) => r.code)).toEqual(['SNK01', 'SNK02']);
  });

  it('版本号变了、房号变了都拒绝，什么都不写', async () => {
    const row = rowOf(await table(), goneId)!;
    const body = { version: row.version, planVersion: row.planVersion, disable: ['SNK01', 'SNK02'] };
    const stale = await remove(goneId, { ...body, version: row.version + 1 });
    expect([stale.status, code(stale)]).toEqual([409, 'ROOM_PRICE_ROW_STALE']);
    const plan = await remove(goneId, { ...body, planVersion: (row.planVersion ?? 0) + 1 });
    expect([plan.status, code(plan)]).toEqual([409, 'ROOM_PRICE_ROW_STALE']);
    const changed = await remove(goneId, { ...body, disable: ['SNK01'] });
    expect([changed.status, code(changed)]).toEqual([409, 'ROOM_CELL_CHANGED']);
    expect(rowOf(await table(), goneId)?.rooms.map((r) => r.code)).toEqual(['SNK01', 'SNK02']);
    expect((await space('SNK01')).active).toBe(true);
  });

  it('有人在用的房：整笔拒绝，这一行和房都原样', async () => {
    await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'D', from: 1, to: 2, width: 3, zone: 'female' });
    const v = await api<{ visits: { id: number }[] }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'D001', zone: 'female' }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const tq01 = await space('TQ01');
    const [stay] = await ctx.sql<{ id: number }[]>`
      INSERT INTO wormhole_stays (space_id, visit_id, gender, open_key, opened_at, opened_by)
      VALUES (${tq01.id}, ${v.body.visits[0]!.id}, 'female', ${randomUUID()}, now(), ${ctx.ownerId}) RETURNING id`;
    const p = (await look(keepId)).body;
    expect(p.blocked).toEqual([{ code: 'TQ01', reason: 'TQ01 有人在用，不能停用' }]);
    const row = rowOf(await table(), keepId)!;
    const busy = await remove(keepId, { version: row.version, planVersion: row.planVersion, disable: p.disable });
    expect([busy.status, code(busy)]).toEqual([409, 'ROOM_ROW_DELETE_BLOCKED']);
    expect(rowOf(await table(), keepId)?.rooms.map((r) => r.code)).toEqual(['TQ01', 'TQ02']);
    expect((await space('TQ02')).active).toBe(true);
    await ctx.sql`UPDATE wormhole_stays SET status = 'closed', closed_at = now(), closed_by = ${ctx.ownerId} WHERE id = ${stay!.id}`;
  });

  it('删好：这一行不在价格表上，房停用、房型标删除，改动记录留着删之前的；原样重提不再写', async () => {
    const row = rowOf(await table(), goneId)!;
    const body = { version: row.version, planVersion: row.planVersion, disable: ['SNK01', 'SNK02'] };
    const ok = await remove(goneId, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.plan.disable).toEqual(['SNK01', 'SNK02']);
    expect(rowOf(ok.body.table, goneId)).toBeUndefined();
    expect(rowOf(ok.body.table, keepId)?.rooms.map((r) => r.code)).toEqual(['TQ01', 'TQ02']);
    expect(await space('SNK01')).toMatchObject({ active: false });
    expect(await space('SNK02')).toMatchObject({ active: false });
    const [cat] = await ctx.sql<{ active: boolean; deleted: boolean; deletedBy: number | null }[]>`
      SELECT active, deleted_at IS NOT NULL AS deleted, deleted_by FROM room_categories WHERE id = ${goneId}`;
    expect(cat).toMatchObject({ active: false, deleted: true, deletedBy: ctx.ownerId });

    const log = (await api<RoomPriceChangeView[]>(ctx.app, ctx.owner, 'GET', `/api/admin/room-price-table/changes?categoryId=${goneId}`)).body;
    expect(log[0]).toMatchObject({ action: 'delete', target: '斯诺克', fields: ['房间名称', '房号', '收费'], note: '删这一行，房号 SNK01、SNK02 一起停用' });
    expect(log[0]!.before).toMatchObject({ 房间名称: '斯诺克', 房号: ['SNK01', 'SNK02'], 收费: { mode: 'hourly', startPrice: 1900, hourPrice: 5990 } });
    // 删除不能改回去
    const back = await api(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/changes/${log[0]!.id}/revert`, {});
    expect([back.status, code(back)]).toEqual([422, 'ROOM_PRICE_REVERT_UNSUPPORTED']);
    const [audit] = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_logs WHERE action = 'room_price_table' AND target_type = 'room_category' AND target_id = ${String(goneId)} AND detail->>'summary' LIKE '价格表删一行%'`;
    expect(audit!.n).toBe(1);

    // 没收到结果原样重提：这一行已经删了，回 404，不多记一条
    const again = await remove(goneId, body);
    expect(again.status).toBe(404);
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_price_changes WHERE category_id = ${goneId} AND action = 'delete'`;
    expect(n!.n).toBe(1);
    expect((await look(goneId)).status).toBe(404);
  });

  it('删了以后：名字能给新的一行用；停用的房号写进别的行按原来那间恢复；组里没有行了能删组', async () => {
    const snk01 = await space('SNK01');
    const fresh = await api<{ id: number; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', {
      groupId,
      name: '斯诺克',
      capacity: 1,
      remark: '',
      plan: hourly,
    });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    expect(fresh.body.id).not.toBe(goneId);
    const restored = await setRooms(fresh.body.id, 'SNK01');
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.plan.restore).toEqual(['SNK01']);
    expect(await space('SNK01')).toMatchObject({ id: snk01.id, active: true, roomCategoryId: fresh.body.id });

    // 一组的行都删掉，组就能删（原来价格表上删不了行，组也就删不了）
    for (const id of [keepId, fresh.body.id]) {
      const row = rowOf(await table(), id)!;
      const p = (await look(id)).body;
      const r = await remove(id, { version: row.version, planVersion: row.planVersion, disable: p.disable });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const g = (await table()).groups.find((x) => x.id === groupId)!;
    expect(g.rows).toEqual([]);
    const gone = await api<RoomPriceTableView>(ctx.app, ctx.owner, 'POST', `/api/admin/room-price-table/groups/${groupId}/delete`, { version: g.version });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
  });
});

// 空间台账「删除」（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 46 节）：停用的空间、停用的房型多选删除；《房间与房价》导入「以新表为准」直接删。
// 拦这几样：在用的被删掉、刚被改过的（版本号对不上）被删掉、挂着客房房间或里面有人用着的被删掉、原样重提报错、
// 删掉的还出现在台账与房型后台里、删掉的房型占着名字挡住新房型、删掉的房间导入同号时另建一间（编码撞号）。
// 房间号、房型名是合成的。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomTypeImportRecord, RoomTypePreview } from '../src/shared/room-types';
import type { SpaceImportPreview } from '../src/shared/space-import';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let floorId = 0;

beforeAll(async () => {
  ctx = await setup();
  const [l3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`;
  floorId = Number(l3!.id);
});
afterAll(async () => ctx?.close());

type ErrorBody = { error: { code: string; message: string } };
const errorOf = (body: unknown) => (body as ErrorBody).error;

/** 建一间合成的空间（业态 SPA），active = false 是停用的 */
const space = async (code: string, active: boolean) => {
  const [row] = await ctx.sql<{ id: number }[]>`
    INSERT INTO spaces (code, floor_id, business_type, display_name, active, created_by) VALUES (${code}, ${floorId}, 'SPA', ${code}, ${active}, ${ctx.ownerId}) RETURNING id`;
  return Number(row!.id);
};
const rowOf = async (code: string) =>
  (
    await ctx.sql<{ id: number; version: number; active: boolean; deleted: boolean; deletedBy: number | null }[]>`
    SELECT id, version, active, deleted_at IS NOT NULL AS deleted, deleted_by FROM spaces WHERE code = ${code}`
  )[0]!;
const pick = async (...codes: string[]) => Promise.all(codes.map(async (c) => ({ id: Number((await rowOf(c)).id), version: (await rowOf(c)).version })));
const deleteSpaces = (spaces: { id: number; version: number }[], cookie = ctx.owner) => api<SpaceLedger>(ctx.app, cookie, 'POST', '/api/admin/spaces/delete', { spaces });

const category = async (name: string, active: boolean) => {
  const [row] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, business_types, active) VALUES (${name}, 'service', '{}', ${active}) RETURNING id`;
  return Number(row!.id);
};
const categoryRow = async (id: number) =>
  (await ctx.sql<{ version: number; active: boolean; deleted: boolean }[]>`SELECT version, active, deleted_at IS NOT NULL AS deleted FROM room_categories WHERE id = ${id}`)[0]!;
const deleteCategories = (categories: { id: number; version: number }[]) => api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories/delete', { categories });

/** 《房间与房价》（第 4 批 FJ25 起房型与房间只从它导） */
const TPL_CSV = (rows: string[]) => ['房型,种类,房间号,几人间', ...rows].join('\r\n');
const preview = async (csv: string) => {
  const r = await api<SpaceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/import/preview', { fileName: 'del.csv', csv });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { body: (r.body as Extract<SpaceImportPreview, { kind: 'prices' }>).rooms as RoomTypePreview };
};
const write = (csv: string, body: Record<string, unknown> = {}) =>
  api<{ import: RoomTypeImportRecord; replayed: boolean }>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/room-types/imports', {
    fileName: 'del.csv',
    csv,
    mode: 'overlay',
    confirmNew: [],
    clientKey: randomUUID(),
    ...body,
  });

test('停用的空间多选删除', async ({ step }) => {
  await step('只删停用的：在用的、刚被改过的整批拒绝；删了的台账不再列、库里留着（记了谁删的）；原样重提照样成功；没有权限的拒绝', async () => {
    await space('D301', false);
    await space('D302', false);
    await space('D303', true);

    const live = await deleteSpaces(await pick('D301', 'D303'));
    expect(live.status).toBe(409);
    expect(errorOf(live.body)).toMatchObject({ code: 'SPACE_ACTIVE', message: expect.stringContaining('D303') });
    const stale = await deleteSpaces([{ id: (await rowOf('D301')).id, version: (await rowOf('D301')).version + 1 }]);
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe('SPACE_STALE');
    expect((await rowOf('D301')).deleted).toBe(false);

    const clerk = await deleteSpaces(await pick('D301'), ctx.clerk);
    expect(clerk.status).toBe(403);

    const body = await pick('D301', 'D302');
    const done = await deleteSpaces(body);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.spaces.map((s) => s.code)).not.toContain('D301');
    expect(done.body.spaces.map((s) => s.code)).not.toContain('D302');
    expect(await rowOf('D301')).toMatchObject({ active: false, deleted: true, deletedBy: ctx.ownerId });
    const ledger = (await api<SpaceLedger>(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body;
    expect(ledger.spaces.some((s) => s.code === 'D301' || s.code === 'D302')).toBe(false);

    // 刚才没收到结果、原样再点一次：已经删了的不再算，不报错
    const again = await deleteSpaces(body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'space_saved' AND detail->>'change' = 'delete'`;
    expect(audit!.n).toBe(1);

    // 删掉的不能改回在用（页面上的旧版本号对不上），新建同号的说明是删掉的空间
    const put = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces', { code: 'D301', floorId, businessType: 'SPA', displayName: 'D301' });
    expect(put.status).toBe(409);
    expect(errorOf(put.body).message).toContain('删掉的空间');
  });
  await step('里面有人用着（虫洞休息开着）、挂着客房房间的不能删，整批拒绝并写明房号', async () => {
    const id = await space('D311', false);
    await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'D', from: 1, to: 3, width: 3, zone: 'female' });
    const v = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'D001', zone: 'female' }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    await ctx.sql`
      INSERT INTO wormhole_stays (space_id, visit_id, gender, open_key, opened_at, opened_by)
      VALUES (${id}, ${v.body.visits[0].id}, 'female', ${randomUUID()}, now(), ${ctx.ownerId})`;
    const busy = await deleteSpaces(await pick('D311'));
    expect(busy.status).toBe(409);
    expect(errorOf(busy.body)).toMatchObject({ code: 'SPACE_IN_USE', message: expect.stringContaining('D311') });
    await ctx.sql`UPDATE wormhole_stays SET status = 'closed', closed_at = now(), closed_by = ${ctx.ownerId} WHERE space_id = ${id}`;

    // 挂着客房房间（合成的客房房型与房间）：先在「房间 → 客房」里取消挂接
    const [type] = await ctx.sql<{ id: number }[]>`INSERT INTO room_types (name, kind, price) VALUES ('删测客房房型', 'daily', 100) RETURNING id`;
    const [room] = await ctx.sql<{ id: number }[]>`INSERT INTO rooms (room_no, floor, room_type_id, space_id) VALUES ('D311', '3', ${type!.id}, ${id}) RETURNING id`;
    const linked = await deleteSpaces(await pick('D311'));
    expect(linked.status).toBe(409);
    expect(errorOf(linked.body)).toMatchObject({ code: 'SPACE_HAS_ROOM', message: expect.stringContaining('D311') });
    await ctx.sql`UPDATE rooms SET space_id = NULL WHERE id = ${room!.id}`;
    const ok = await deleteSpaces(await pick('D311'));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
  await step('删掉的房间：导入写到同一个房号时按原来那间恢复（不另建、删除标记清掉）', async () => {
    expect((await rowOf('D302')).deleted).toBe(true);
    const before = (await rowOf('D302')).id;
    const csv = TPL_CSV(['删测恢复房,技师服务,D302,单人间']);
    const p = (await preview(csv)).body;
    expect(p.rows[0]!.rooms[0]).toMatchObject({ code: 'D302', state: 'inactive' });
    const w = await write(csv, { confirmNew: ['删测恢复房'] });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    expect(await rowOf('D302')).toMatchObject({ id: before, active: true, deleted: false, deletedBy: null });
  });
});

describe('停用的房型多选删除', () => {
  it('只删停用的；删了的房型后台不再列、不能再改；名字可以给新房型用，导入写到这个名字算新房型', async () => {
    const off = await category('删测房型甲', false);
    const on = await category('删测房型乙', true);

    const live = await deleteCategories([
      { id: off, version: (await categoryRow(off)).version },
      { id: on, version: (await categoryRow(on)).version },
    ]);
    expect(live.status).toBe(409);
    expect(errorOf(live.body)).toMatchObject({ code: 'CATEGORY_ACTIVE', message: expect.stringContaining('删测房型乙') });
    const stale = await deleteCategories([{ id: off, version: (await categoryRow(off)).version + 1 }]);
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe('CATEGORY_STALE');

    const done = await deleteCategories([{ id: off, version: (await categoryRow(off)).version }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.categories.map((c) => c.name)).not.toContain('删测房型甲');
    expect(await categoryRow(off)).toMatchObject({ active: false, deleted: true });

    // 删掉的不能再改（也就不能改回在用）
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${off}`, {
      name: '删测房型甲',
      source: 'party',
      businessTypes: ['删测业态'],
      active: true,
      version: (await categoryRow(off)).version,
    });
    expect(put.status).toBe(404);

    // 导入写到这个名字：算新房型（删掉的不恢复）
    const p = (await preview(TPL_CSV(['删测房型甲,技师服务,D321,单人间']))).body;
    expect(p.rows[0]).toMatchObject({ name: '删测房型甲', isNew: true });

    // 同名的新房型照样能建
    const created = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '删测房型甲', source: 'party', businessTypes: ['删测业态二'], active: true });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.categories.filter((c) => c.name === '删测房型甲')).toHaveLength(1);
  });
});

describe('《房间与房价》导入「以新表为准」', () => {
  it('文件里没有的房型与房间直接删掉（店主 2026-12-12）：房型后台、台账、停用列表都不再列', async () => {
    await category('删测房型丙', true);
    const [cat] = await ctx.sql<{ id: number }[]>`SELECT id FROM room_categories WHERE name = '删测房型丙'`;
    await ctx.sql`UPDATE spaces SET room_category_id = ${cat!.id}, active = true WHERE code = 'D303'`;
    // 删掉的房间绑着包房终端：一起解绑（5e-3d）
    const [rt] = await ctx.sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('rtd303', '终端 D303', 'room_terminal', 'x') RETURNING id`;
    const [term] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_terminals (staff_id, space_id, created_by) VALUES (${rt!.id}, ${(await rowOf('D303')).id}, ${ctx.ownerId}) RETURNING id`;
    const csv = TPL_CSV(['删测恢复房,技师服务,D302,单人间']);
    const p = (await preview(csv)).body;
    expect(p.replace.removeTypes).toContain('删测房型丙');
    expect(p.replace.blockers).toEqual([]);
    const w = await write(csv, { mode: 'replace', replaceCount: { types: p.replace.types, rooms: p.replace.rooms } });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    expect(w.body.import.removedTypes).toBe(p.replace.removeTypes.length);
    expect(await rowOf('D303')).toMatchObject({ active: false, deleted: true });
    expect(await ctx.sql`SELECT active FROM room_terminals WHERE id = ${term!.id}`).toEqual([{ active: false }]);
    expect(await ctx.sql`SELECT detail->>'reason' AS reason FROM audit_logs WHERE action = 'room_terminal_unbind' AND target_id = ${String(term!.id)}`).toEqual([{ reason: '房间与房价导入删房间' }]);
    expect(await categoryRow(Number(cat!.id))).toMatchObject({ active: false, deleted: true });
    const admin = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
    expect(admin.categories.map((c) => c.name)).not.toContain('删测房型丙');
    expect(admin.categories.filter((c) => !c.active).map((c) => c.name)).not.toContain('删测房型丙');
    const ledger = (await api<SpaceLedger>(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body;
    expect(ledger.spaces.map((s) => s.code)).not.toContain('D303');
    // 留下的照旧在用
    expect(await rowOf('D302')).toMatchObject({ active: true, deleted: false });
  });
});

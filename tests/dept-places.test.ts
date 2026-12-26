// 小仓里的位置（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节，迁移 1104）：谁能设、谁能标，换位置不动账，同号重提，路线，签收时分到几处。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { splitToPlaces, type DeptPlaces, type MaterialPlace } from '../src/shared/dept-places';
import { putMaterialsAt } from '../src/server/modules/inventory/places';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let bath: { id: number; wh: number };
let bar: { id: number; wh: number };
let head: string;
let staff: string;
let staffId: number;
let other: string;
let keeper: string;
const mats: number[] = [];

const read = async (cookie = head): Promise<DeptPlaces> => (await api(ctx.app, cookie, 'GET', `/api/erp/dept-stock/${bath.id}/places`)).body;
const act = (cookie: string, body: Record<string, unknown>, dept = bath.id) => api(ctx.app, cookie, 'POST', `/api/erp/dept-stock/${dept}/places`, { clientKey: randomUUID(), ...body });
const make = async (name: string): Promise<number> => {
  const r = await act(head, { action: 'create', name });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.places as DeptPlaces).places.find((p) => p.name === name && p.active)!.id;
};
const at = (p: DeptPlaces, materialId: number) => p.materials.filter((m) => m.materialId === materialId).map((m) => m.placeId);

beforeAll(async () => {
  ctx = await setup();
  const depts = await ctx.sql<{ id: number; name: string; wh: number }[]>`SELECT d.id, d.name, w.id AS wh FROM departments d JOIN warehouses w ON w.department_id = d.id`;
  bath = depts.find((d) => d.name === '男宾部')!;
  bar = depts.find((d) => d.name === '餐饮部')!;
  const mk = (username: string, departmentId: number | null, duties: string[]) =>
    createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', duties: duties as never, departmentId, password: PASSWORD, mustChangePassword: false });
  const headId = await mk('dp-head', bath.id, ['request']);
  staffId = await mk('dp-staff', bath.id, ['request']);
  await mk('dp-other', bar.id, ['request']);
  await mk('dp-keeper', null, ['cost']);
  await ctx.sql`UPDATE departments SET head_id = ${headId} WHERE id = ${bath.id}`;
  [head, staff, other, keeper] = (await Promise.all(['dp-head', 'dp-staff', 'dp-other', 'dp-keeper'].map((u) => login(ctx.app, u)))) as [string, string, string, string];
  for (const n of [1, 2, 3]) {
    const [m] = await ctx.sql<{ id: number }[]>`
      INSERT INTO materials (code, name, inventory_unit, purchase_unit, purchase_factor_milli) VALUES (${`DP-${n}`}, ${`位置物品${n}`}, '个', '个', 1000) RETURNING id`;
    mats.push(Number(m!.id));
  }
});
afterAll(() => ctx?.close());

describe('小仓里的位置', () => {
  it('主管设位置、排路线、停用；员工只能标，别的部门看不到，管所有小仓的能标不能设', async () => {
    const [a, b] = [await make('更衣区'), await make('部门库房')];
    expect((await read()).places.map((p) => p.id)).toEqual([a, b]);
    expect((await act(staff, { action: 'create', name: '员工加的' })).status).toBe(403);
    expect((await act(keeper, { action: 'create', name: '库管加的' })).status).toBe(403);
    expect((await act(keeper, { action: 'put', placeId: a, materialIds: [mats[2]], mode: 'add' })).status).toBe(200);
    expect((await api(ctx.app, other, 'GET', `/api/erp/dept-stock/${bath.id}/places`)).status).toBe(403);
    expect((await act(other, { action: 'put', placeId: a, materialIds: [mats[0]], mode: 'add' })).status).toBe(403);
    expect((await act(head, { action: 'create', name: '更衣区' })).body.error?.code ?? '').toBe('PLACE_NAME_TAKEN');

    expect((await act(head, { action: 'sort', placeIds: [b, a] })).status).toBe(200);
    expect((await read()).places.map((p) => p.id)).toEqual([b, a]);
    expect((await act(head, { action: 'sort', placeIds: [b] })).status).toBe(409);
    await act(head, { action: 'put', placeId: a, materialIds: [mats[2]], mode: 'remove' });
  });

  it('勾多样一起标、只放这里、不在这里；停用的位置不出现，重新启用就回来；结存与流水都不动', async () => {
    const before = await ctx.sql`SELECT count(*)::int AS n FROM stock_moves`;
    const [a, b] = [await make('东柜'), await make('西柜')];
    let r = await act(staff, { action: 'put', placeId: a, materialIds: [mats[0], mats[1]], mode: 'add' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await act(staff, { action: 'put', placeId: b, materialIds: [mats[0]], mode: 'add' });
    expect(new Set(at(await read(), mats[0]!))).toEqual(new Set([a, b]));
    await act(staff, { action: 'put', placeId: b, materialIds: [mats[0], mats[1]], mode: 'move' });
    expect(at(await read(), mats[0]!)).toEqual([b]);
    expect(at(await read(), mats[1]!)).toEqual([b]);

    const p = (await read()).places.find((x) => x.id === b)!;
    expect((await act(head, { action: 'active', placeId: b, expectedVersion: p.version + 5, active: false })).status).toBe(409);
    r = await act(head, { action: 'active', placeId: b, expectedVersion: p.version, active: false });
    expect(r.status).toBe(200);
    expect(at(await read(), mats[0]!)).toEqual([]);
    expect((await read(staff)).places.some((x) => x.id === b)).toBe(false);
    expect((await read(head)).places.find((x) => x.id === b)?.active).toBe(false);
    expect((await act(staff, { action: 'put', placeId: b, materialIds: [mats[0]], mode: 'add' })).status).toBe(422);
    await act(head, { action: 'active', placeId: b, expectedVersion: p.version + 1, active: true });
    expect(at(await read(), mats[0]!)).toEqual([b]);
    expect(await ctx.sql`SELECT count(*)::int AS n FROM stock_moves`).toEqual(before);
  });

  it('一样东西放两处：应放数量、来货先放哪里；别的仓的位置、两处都来货先放、小数位数不对的不收', async () => {
    const [a, b] = [await make('南架'), await make('北架')];
    const set = (places: unknown[]) => act(staff, { action: 'set', materialId: mats[1], places });
    expect(
      (
        await set([
          { placeId: a, parMilli: 20_000 },
          { placeId: b, parMilli: 10_000, receiveHere: true },
        ])
      ).status,
    ).toBe(200);
    expect((await read()).materials.filter((m) => m.materialId === mats[1])).toEqual([
      { materialId: mats[1], placeId: a, parMilli: 20_000, receiveHere: false },
      { materialId: mats[1], placeId: b, parMilli: 10_000, receiveHere: true },
    ]);
    expect(
      (
        await set([
          { placeId: a, receiveHere: true },
          { placeId: b, receiveHere: true },
        ])
      ).status,
    ).toBe(400);
    expect((await set([{ placeId: a, parMilli: 1500 }])).status).toBe(400);
    const [far] = await ctx.sql<{ id: number }[]>`INSERT INTO warehouse_places (warehouse_id, name, created_by) VALUES (${bar.wh}, '水吧柜', ${staffId}) RETURNING id`;
    expect((await set([{ placeId: Number(far!.id) }])).status).toBe(422);
    // 都没换成：还是原来两处
    expect(at(await read(), mats[1]!)).toEqual([a, b]);
  });

  it('同一编号重提只做一次、状态变了也拿回原结果；换了内容拒绝；作废以后不能再来；两个人同时标不丢', async () => {
    const a = await make('重提柜');
    const body = { clientKey: randomUUID(), action: 'put', placeId: a, materialIds: [mats[2]], mode: 'add' };
    expect((await act(staff, body)).body.replayed).toBe(false);
    await act(staff, { action: 'put', placeId: a, materialIds: [mats[2]], mode: 'remove' });
    const again = await act(staff, body);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(at(await read(), mats[2]!)).not.toContain(a);
    expect((await act(staff, { ...body, mode: 'move' })).status).toBe(409);

    const gone = randomUUID();
    expect((await api(ctx.app, staff, 'POST', `/api/erp/ops/${gone}/abandon`, { type: 'dept_place', summary: '没标成' })).status).toBe(200);
    expect((await act(staff, { ...body, clientKey: gone })).status).toBe(409);

    const both = await Promise.all([
      act(staff, { action: 'put', placeId: a, materialIds: [mats[0]!, mats[2]!], mode: 'add' }),
      act(head, { action: 'put', placeId: a, materialIds: [mats[2]!, mats[0]!], mode: 'add' }),
    ]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(at(await read(), mats[0]!)).toContain(a);
  });

  it('盘点在自己的事务里标位置：已经标着的不动它的应放数量', async () => {
    const a = await make('盘点柜');
    await act(staff, { action: 'set', materialId: mats[0], places: [{ placeId: a, parMilli: 5000 }] });
    await ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM materials WHERE id = ${mats[0]!} FOR UPDATE`;
      await putMaterialsAt(tx, { warehouseId: bath.wh, placeId: a, materialIds: [mats[0]!], mode: 'add', actorId: staffId });
    });
    expect((await read()).materials.find((m) => m.materialId === mats[0] && m.placeId === a)?.parMilli).toBe(5000);
  });

  it('位置的照片：上传后带摘要存上；别的部门看不到', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const up = await api(ctx.app, head, 'POST', '/api/erp/dept-stock/places/photos', { mime: 'image/png', data: png });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const r = await act(head, { action: 'create', name: '有照片的', photo: up.body.photo });
    const url = (r.body.places as DeptPlaces).places.find((p) => p.name === '有照片的')!.photoUrl!;
    const img = await ctx.app.inject({ method: 'GET', url, headers: { cookie: staff } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toContain('image/png');
    expect((await ctx.app.inject({ method: 'GET', url, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await act(head, { action: 'create', name: '乱填照片', photo: 'a'.repeat(64) })).status).toBe(422);
  });
});

describe('来货分到几处', () => {
  const p = (placeId: number, parMilli: number | null = null, receiveHere = false): MaterialPlace => ({ materialId: 1, placeId, parMilli, receiveHere });
  it('一处的全放；来货先放的全放那里；都填了应放数量的按比例、尾差给第一处；分不出的不乱猜', () => {
    expect(splitToPlaces(5000, [])).toBeNull();
    expect(splitToPlaces(5000, [p(1)])).toEqual([{ placeId: 1, qtyMilli: 5000 }]);
    expect(splitToPlaces(5000, [p(1, 1000), p(2, 1000, true)])).toEqual([{ placeId: 2, qtyMilli: 5000 }]);
    expect(splitToPlaces(10_000, [p(1, 2000), p(2, 1000)])).toEqual([
      { placeId: 1, qtyMilli: 7000 },
      { placeId: 2, qtyMilli: 3000 },
    ]);
    expect(splitToPlaces(1000, [p(1, 1000), p(2, 1000)])).toEqual([{ placeId: 1, qtyMilli: 1000 }]);
    expect(splitToPlaces(5000, [p(1, 1000), p(2)])).toBeNull();
  });
});

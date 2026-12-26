// 价格表导入撞名、撞号（店主 2026-12-18 截图：房间价格表「根本传不上去」）：接上数据库走一遍。
// 原来预览说没问题，确认导入时写库撞上唯一索引回 500，页面只能当「结果待确认」：查回查不到、按原内容重新提交还是 500，一直卡在框上面。
//   · 停用着、没删的同名旧房型（价格表不列，名字还占着）：预览列出来，导入时标删除、名字给表里这一行；
//   · 系统里的房间类型和表里只差大小写：先停旧的、再建新的；
//   · 按 SKU 编码对上的两行在表里对调了名字：照表改完；
//   · 新建的房号是某张床位的空间编码（床位设了床位号）：预览就列成要先改，在框里改好再导；
//   · 兜底：写库时撞上没想到的保护，回明确的「没导入」和原因（422），什么都没写；原因去掉以后同一个操作编号照样能导。
// 全部是合成数据。去掉修复，前四步导入回 500，最后一步回 500 而不是 422。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let floor = 0;
const errOf = (r: { body: unknown }) => (r.body as { error?: { code: string; message: string } }).error;

const HEADER = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
const csvOf = (rows: string[][], header = HEADER) => [['房间价格表'], header, ...rows].map((r) => r.join(',')).join('\n');
const row = (group: string, name: string, rooms: string, sku?: string) => [
  group,
  name,
  '2',
  String(rooms.split('、').length),
  '188/2小时',
  '88',
  '799/12H',
  '',
  rooms,
  ...(sku === undefined ? [] : [sku]),
];

const preview = (csv: string, extra: object = {}) =>
  api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格.csv', csv, floorId: floor, ...extra });
const apply = (csv: string, p: RoomPriceImportPreview, extra: object = {}, clientKey = randomUUID()) =>
  api<{ replayed: boolean; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import', {
    fileName: '房间价格.csv',
    csv,
    floorId: floor,
    digest: p.digest,
    clientKey,
    ...extra,
  });
/** 预览没问题、导入成功 */
const importOk = async (csv: string) => {
  const p = (await preview(csv)).body;
  expect(p.ok, JSON.stringify([p.issues, p.blocked])).toBe(true);
  const r = await apply(csv, p);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { p, table: r.body.table };
};
const category = async (name: string) =>
  ctx.sql<{ id: number; active: boolean; deleted: boolean }[]>`
    SELECT id, active, deleted_at IS NOT NULL AS deleted FROM room_categories WHERE store_id = yuzu_store() AND name = ${name} ORDER BY id`;

beforeAll(async () => {
  ctx = await setup();
  const [f] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L7', '合成七楼') RETURNING id`;
  floor = Number(f!.id);
});
afterAll(async () => ctx?.close());

test('价格表导入撞名、撞号', async ({ step }) => {
  await step('停用着、没删的同名旧房型：预览列出来，导入时标删除、名字给表里这一行', async () => {
    // 从前「只用导入的房型」停用的、房态里停用的：价格表不列，名字还占着
    const [old] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, business_types, sort_order, active) VALUES ('合成棋牌房', 'service', '{}', 90, false) RETURNING id`;
    await ctx.sql`INSERT INTO room_categories (name, source, business_types, sort_order, active) VALUES ('合成大床房', 'service', '{}', 91, false)`;
    // 大小写、两头空格不一样也占着（与唯一索引同一个口径）
    await ctx.sql`INSERT INTO room_categories (name, source, business_types, sort_order, active) VALUES (' spa合成房 ', 'service', '{}', 92, false)`;
    const csv = csvOf([row('合成棋牌', '合成棋牌房', 'K101、K102'), row('合成SPA', 'SPA合成房', 'K103')]);
    const p = (await preview(csv)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.dormantRows).toEqual([
      { name: '合成棋牌房', row: 3 },
      { name: ' spa合成房 ', row: 4 },
    ]);
    const r = await apply(csv, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    // 旧的标删除（还是停用的），新的在用；表里那一行用这个名字
    expect(await category('合成棋牌房')).toEqual([
      { id: old!.id, active: false, deleted: true },
      { id: expect.any(Number), active: true, deleted: false },
    ]);
    expect(r.body.table.groups.flatMap((g) => g.rows.map((x) => x.name))).toEqual(['合成棋牌房', 'SPA合成房']);
    // 不同名的停用房型不碰
    expect(await category('合成大床房')).toEqual([{ id: expect.any(Number), active: false, deleted: false }]);
    // 改动记录：标删除的那一条照原名记
    const [rec] = await ctx.sql<{ action: string; before: { 房间名称: string } }[]>`SELECT action, before FROM room_price_changes WHERE category_id = ${old!.id}`;
    expect(rec).toEqual({ action: 'delete', before: { 房间名称: '合成棋牌房' } });
    // 再导同一份：没有要腾的名字，预览不带这一项（摘要照旧）
    const again = (await preview(csv)).body;
    expect(again.ok).toBe(true);
    expect('dormantRows' in again).toBe(false);
  });

  await step('系统里的房间类型和表里只差大小写：先停旧的、再建新的', async () => {
    await importOk(csvOf([row('spa房', '合成水疗双人', 'K201')]));
    const { table } = await importOk(csvOf([row('SPA房', '合成水疗双人', 'K201')]));
    expect(table.groups.map((g) => g.name)).toEqual(['SPA房']);
    expect(table.groups[0]!.rows[0]!.rooms.map((x) => x.code)).toEqual(['K201']);
  });

  await step('按 SKU 编码对上的两行在表里对调了名字：照表改完，房型编号不变', async () => {
    const { table } = await importOk(csvOf([row('合成包房', '合成甲房', 'K301'), row('', '合成乙房', 'K302')]));
    const [a, b] = table.groups[0]!.rows;
    const [pc] = await ctx.sql<{ id: number }[]>`
      INSERT INTO product_categories (code, level, prefix, name, counter_key) VALUES ('ZQ', 1, 'ZQ', '合成类目', 'zq_collide') RETURNING id`;
    for (const [cat, sku] of [
      [a!.categoryId, 'ZQ7301'],
      [b!.categoryId, 'ZQ7302'],
    ] as const)
      // 导入时商品库已经给它们建了档（保存后马上同步），这里换成两个认得出的编码
      await ctx.sql`
        INSERT INTO product_skus (source_kind, source_key, sku_code, code_origin, category_id, name, coded_at)
        VALUES ('room_category', ${String(cat)}, ${sku}, 'library', ${pc!.id}, ${`合成${sku}`}, now())
        ON CONFLICT (source_kind, source_key) DO UPDATE SET sku_code = EXCLUDED.sku_code, category_id = EXCLUDED.category_id`;
    // 在 Excel 里把两行的名字对调（SKU 编码、房号跟着各自的行不动）
    const header = [...HEADER, 'SKU编码'];
    const csv = csvOf([row('合成包房', '合成乙房', 'K301', 'ZQ7301'), row('', '合成甲房', 'K302', 'ZQ7302')], header);
    const p = (await preview(csv)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.newRows).toEqual([]);
    const r = await apply(csv, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const rows = r.body.table.groups[0]!.rows.map((x) => [x.categoryId, x.name, x.rooms.map((m) => m.code).join()]);
    expect(rows).toEqual(
      expect.arrayContaining([
        [a!.categoryId, '合成乙房', 'K301'],
        [b!.categoryId, '合成甲房', 'K302'],
      ]),
    );
    // 临时名不留下
    expect(await ctx.sql`SELECT 1 FROM room_categories WHERE name LIKE ${'\u2063%'}`).toHaveLength(0);
  });

  await step('新建的房号是床位的空间编码（床位设了床位号）：预览列成要先改，框里改好再导', async () => {
    await ctx.sql`INSERT INTO spaces (code, bed_no, floor_id, business_type, capacity, display_name) VALUES ('B901', 'C901', ${floor}, '休息大厅', 1, 'C901')`;
    const csv = csvOf([row('合成床位房', '合成床位房', 'B901')]);
    const p = (await preview(csv)).body;
    expect(p.ok).toBe(false);
    expect(p.blocked).toEqual([{ code: 'B901', row: 3, reason: expect.stringMatching(/房号 B901 是床位「C901」的空间编码.*写 C901.*换一个房号/) }]);
    // 问题挂在第 3 行，框里能改
    expect(p.fixRows.map((x) => x.row)).toEqual([3]);
    const bad = await apply(csv, p);
    expect(bad.status).toBe(422);
    expect(errOf(bad)?.code).toBe('IMPORT_INVALID');
    // 框里把房号改成新的：照导
    const fixes = { '3': { 房号: 'B902' } };
    const ok = (await preview(csv, { fixes })).body;
    expect(ok.ok, JSON.stringify(ok.blocked)).toBe(true);
    const r = await apply(csv, ok, { fixes });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.table.groups[0]!.rows[0]!.rooms.map((x) => x.code)).toEqual(['B902']);
  });

  await step('兜底：写库时撞上没想到的保护，回 422 和原因、什么都没写；原因去掉以后同一个操作编号照样能导', async () => {
    // 合成一个预览想不到的撞名：插入这个名字的房型时数据库报唯一约束冲突（与 room_categories_name_uq 报的一样）
    await ctx.sql.unsafe(`
      CREATE FUNCTION test_collide() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.name = '合成撞名房' THEN
          RAISE EXCEPTION 'duplicate key value violates unique constraint "room_categories_name_uq"' USING ERRCODE = 'unique_violation',
            CONSTRAINT = 'room_categories_name_uq', DETAIL = 'Key (store_id, lower(btrim(name)))=(1, 合成撞名房) already exists.';
        END IF;
        IF NEW.name = '合成保护房' THEN RAISE EXCEPTION '合成的保护拦下了' USING ERRCODE = 'P0001'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_collide BEFORE INSERT ON room_categories FOR EACH ROW EXECUTE FUNCTION test_collide();`);
    const imports = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_type_imports`)[0]!.n;
    const before = await imports();
    const csv = csvOf([row('合成撞名', '合成撞名房', 'K401')]);
    const p = (await preview(csv)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    const key = randomUUID();
    const r = await apply(csv, p, {}, key);
    expect(r.status).toBe(422);
    expect(errOf(r)).toEqual({ code: 'IMPORT_INVALID', message: '这次没有导入，什么都没改：房型名「合成撞名房」和系统里已有的重了。请照现在的预览改好再导' });
    expect(await imports()).toBe(before);
    expect(await ctx.sql`SELECT 1 FROM idempotency_keys WHERE key = ${key}`).toHaveLength(0);
    expect(await ctx.sql`SELECT 1 FROM spaces WHERE code = 'K401'`).toHaveLength(0);
    // 数据库触发器的保护（P0001）：照样回 422，原因照写
    const csv2 = csvOf([row('合成保护', '合成保护房', 'K402')]);
    const p2 = (await preview(csv2)).body;
    const r2 = await apply(csv2, p2);
    expect(r2.status).toBe(422);
    expect(errOf(r2)?.message).toBe('这次没有导入，什么都没改：合成的保护拦下了');
    // 原因去掉：同一个操作编号、同一份内容照样导入（不是「用过的编号」）
    await ctx.sql.unsafe('DROP TRIGGER test_collide ON room_categories; DROP FUNCTION test_collide();');
    const again = await apply(csv, p, {}, key);
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(await imports()).toBe(before + 1);
  });
});

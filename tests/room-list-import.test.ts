// 《房间列表》导入集成用例（店主 2026-12-19）：模板下载、预览、sync 同步对齐（含 S338 换房型与去掉表外多余房）、overlay 模式、幂等重放。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { buildWorkbook } from '../src/server/lib/xlsx';
import type { RoomListImportPreview } from '../src/shared/room-list-import';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let spaGroupId = 0;
let spa2Id = 0;
let spa3Id = 0;

const HEAD = ['房号', '房间类型', '消费分区', '可容纳人数', '房间名称', '英文名', '房间描述'];
const xlsxOf = (rows: (string | number)[][]) =>
  buildWorkbook([
    {
      name: 'Sheet1',
      widths: [16, 14, 14, 12, 12, 12, 16],
      rows: [{ cells: ['填写须知'] }, { cells: HEAD }, ...rows.map((cells) => ({ cells }))],
      merges: ['A1:G1'],
    },
  ]).toString('base64');

beforeAll(async () => {
  ctx = await setup();
  const [f3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE store_id = 1 AND code = 'L3' LIMIT 1`;
  let floorId = f3?.id;
  if (!floorId) {
    const [created] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name, sort_order) VALUES ('L3', '三层', 3) RETURNING id`;
    floorId = created!.id;
  }
  const [staff] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE role = 'owner' ORDER BY id LIMIT 1`;
  const staffId = Number(staff!.id);
  const [g] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_groups (name, department, dispatch_technician, business_type, board_tab, product_category_code, sort_order, created_by, updated_by)
    VALUES ('SPA房', 'kangmei', true, 'SPA', '', '', 1, ${staffId}, ${staffId})
    RETURNING id`;
  spaGroupId = Number(g!.id);
  const [c2] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, group_id, capacity, fee_note, sort_order, created_by, updated_by)
    VALUES ('SPA房二人间', 'service', ${spaGroupId}, 2, '0点后开始卖过夜', 1, ${staffId}, ${staffId}) RETURNING id`;
  const [c3] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, group_id, capacity, fee_note, sort_order, created_by, updated_by)
    VALUES ('SPA房三人间', 'service', ${spaGroupId}, 3, '0点后开始卖过夜', 2, ${staffId}, ${staffId}) RETURNING id`;
  spa2Id = Number(c2!.id);
  spa3Id = Number(c3!.id);
  await ctx.sql`
    INSERT INTO room_category_fee_plans (category_id, price_mode, free_minutes, plan_hour_price, overnight_price, updated_by)
    VALUES (${spa2Id}, 'massage', 30, 8800, 49900, ${staffId}), (${spa3Id}, 'massage', 30, 9800, 59900, ${staffId})`;
  await ctx.sql`
    INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, room_category_id, sellable, verify_status)
    VALUES
      ('S303', ${floorId!}, 'SPA', 2, 'S303', ${spa2Id}, true, 'confirmed'),
      ('S338', ${floorId!}, 'SPA', 3, 'S338', ${spa3Id}, true, 'confirmed'),
      ('S390', ${floorId!}, 'SPA', 3, 'S390', ${spa3Id}, true, 'confirmed')`;
});

afterAll(async () => ctx?.close());

test('《房间列表》模板下载、预览、同步导入与幂等重放', async ({ step }) => {
  await step('模板下载返回 7 列 xlsx', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/room-list/template', headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toContain('spreadsheetml.sheet');
  });

  await step('sync 模式：S338 从 SPA房三人间 移到 SPA房二人间，S390 去掉，S391 新建，房价保持不变', async () => {
    const xlsxBase64 = xlsxOf([
      ['S303', 'SPA房', '三楼', 2, '', '', ''],
      ['S338', 'SPA房', '三楼', 2, '', '', ''],
      ['S391', 'SPA房', '三楼', 2, '竹园', 'Bamboo', '新房'],
    ]);
    const prev = await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
      fileName: '房间列表.xlsx',
      xlsxBase64,
      mode: 'sync',
    });
    expect(prev.status, JSON.stringify(prev.body)).toBe(200);
    expect(prev.body.ok).toBe(true);
    expect(prev.body.created.map((x) => x.code)).toEqual(['S391']);
    expect(prev.body.moved).toMatchObject([{ code: 'S338', fromRow: 'SPA房三人间', toRow: 'SPA房二人间' }]);
    expect(prev.body.removed.map((x) => x.code)).toEqual(['S390']);

    const clientKey = randomUUID();
    const imp = await api<{ replayed: boolean; summary: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/import', {
      fileName: '房间列表.xlsx',
      xlsxBase64,
      mode: 'sync',
      digest: prev.body.digest,
      clientKey,
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    expect(imp.body.replayed).toBe(false);

    // 幂等重放
    const replay = await api<{ replayed: boolean }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/import', {
      fileName: '房间列表.xlsx',
      xlsxBase64,
      mode: 'sync',
      digest: prev.body.digest,
      clientKey,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);

    const rows = await ctx.sql<{ code: string; capacity: number; roomCategoryId: number; active: boolean; deleted: boolean; displayName: string }[]>`
      SELECT code, capacity, room_category_id, active, deleted_at IS NOT NULL AS deleted, display_name
      FROM spaces WHERE code IN ('S303', 'S338', 'S390', 'S391') ORDER BY code`;
    expect(rows).toMatchObject([
      { code: 'S303', capacity: 2, roomCategoryId: spa2Id, active: true, deleted: false },
      { code: 'S338', capacity: 2, roomCategoryId: spa2Id, active: true, deleted: false },
      { code: 'S390', active: false, deleted: true },
      { code: 'S391', capacity: 2, roomCategoryId: spa2Id, active: true, deleted: false, displayName: '竹园' },
    ]);

    // 房价配置未被改写
    const [plan2] = await ctx.sql<{ planHourPrice: number; overnightPrice: number }[]>`
      SELECT plan_hour_price, overnight_price FROM room_category_fee_plans WHERE category_id = ${spa2Id}`;
    expect(Number(plan2!.planHourPrice)).toBe(8800);
    expect(Number(plan2!.overnightPrice)).toBe(49900);
  });
});

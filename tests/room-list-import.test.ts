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

test('支持休息大厅床位（lobby）与休闲娱乐（leisure：虫洞/电竞）导入，不强制依赖价格表且不改房价', async () => {
  // 休息大厅床位模板下载
  const lobbyTpl = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/room-list/template?kind=lobby', headers: { cookie: ctx.owner } });
  expect(lobbyTpl.statusCode).toBe(200);
  expect(decodeURIComponent(String(lobbyTpl.headers['content-disposition']))).toContain('休息大厅床位导入模板.xlsx');

  const lobbyCsv = [
    '填写须知：请勿修改表格结构',
    '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述',
    'L101,休息大厅,三楼,1,休息大厅 L101,,L1排，一人位',
    'L102,休息大厅,三楼,1,休息大厅 L102,,L1排，一人位',
  ].join('\r\n');
  const lobbyPrev = await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
    fileName: '休息大厅床位.csv',
    csv: lobbyCsv,
    mode: 'sync',
    scope: 'lobby',
  });
  expect(lobbyPrev.status, JSON.stringify(lobbyPrev.body)).toBe(200);
  expect(lobbyPrev.body.ok, JSON.stringify(lobbyPrev.body.blocked)).toBe(true);
  expect(lobbyPrev.body.created.map((x) => x.code)).toEqual(['L101', 'L102']);
  const lobbyApply = await api<{ replayed: boolean; summary: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/import', {
    fileName: '休息大厅床位.csv',
    csv: lobbyCsv,
    mode: 'sync',
    scope: 'lobby',
    digest: lobbyPrev.body.digest,
    clientKey: randomUUID(),
  });
  expect(lobbyApply.status, JSON.stringify(lobbyApply.body)).toBe(201);
  const beds = await ctx.sql<{ code: string; bedNo: string | null; businessType: string; capacity: number }[]>`
      SELECT code, bed_no, business_type, capacity FROM spaces WHERE code IN ('L101', 'L102') ORDER BY code`;
  expect(beds).toMatchObject([
    { code: 'L101', bedNo: 'L101', businessType: '休息大厅', capacity: 1 },
    { code: 'L102', bedNo: 'L102', businessType: '休息大厅', capacity: 1 },
  ]);

  // 写的是某张床位的空间编码（那张床位另设了床位号）：预览列成要先改（原来当新建，导入撞唯一索引回 500）
  await ctx.sql`UPDATE spaces SET bed_no = 'LX02' WHERE code = 'L102'`;
  const byCode = await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
    fileName: '休息大厅床位.csv',
    csv: lobbyCsv,
    mode: 'overlay',
    scope: 'lobby',
  });
  expect(byCode.body.ok, JSON.stringify(byCode.body.created)).toBe(false);
  expect(byCode.body.blocked).toEqual([{ code: 'L102', row: 4, reason: expect.stringMatching(/房号 L102 是床位「LX02」的空间编码.*写 LX02/) }]);
  await ctx.sql`UPDATE spaces SET bed_no = 'L102' WHERE code = 'L102'`;

  // 休闲娱乐（虫洞 / 电竞）：无需价格表预先存在也能建档
  const leisureCsv = [
    '填写须知：请勿修改表格结构',
    '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述',
    'CD01,虫洞,三楼,1,虫洞 01,,太空舱休息位',
    'DJ01,电竞,三楼,1,电竞 01,,高配电竞位',
  ].join('\r\n');
  const leisurePrev = await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
    fileName: '休闲娱乐.csv',
    csv: leisureCsv,
    mode: 'overlay',
    scope: 'leisure',
  });
  expect(leisurePrev.status, JSON.stringify(leisurePrev.body)).toBe(200);
  expect(leisurePrev.body.ok, JSON.stringify(leisurePrev.body.blocked)).toBe(true);
  const leisureApply = await api<{ replayed: boolean; summary: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/import', {
    fileName: '休闲娱乐.csv',
    csv: leisureCsv,
    mode: 'overlay',
    scope: 'leisure',
    digest: leisurePrev.body.digest,
    clientKey: randomUUID(),
  });
  expect(leisureApply.status, JSON.stringify(leisureApply.body)).toBe(201);
  const leisures = await ctx.sql<{ code: string; businessType: string; displayName: string; capacity: number }[]>`
      SELECT code, business_type, display_name, capacity FROM spaces WHERE code IN ('CD01', 'DJ01') ORDER BY code`;
  expect(leisures).toMatchObject([
    { code: 'CD01', businessType: '虫洞', displayName: '虫洞 01', capacity: 1 },
    { code: 'DJ01', businessType: '电竞', displayName: '电竞 01', capacity: 1 },
  ]);
});

// 重点观察：leisure/lobby 导入复用现有空间且 targetCategoryId 为空时修改 business_type（action='update'）及恢复（action='restore'）仍须经过占用中与挂接客房守卫；到期 2027-03-20；来源 PR #887 补修
test('leisure 覆盖导入修改 business_type 或恢复时，仍拦住挂接客房与占用中的空间', async ({ step }) => {
  const [f3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE store_id = 1 AND code = 'L3' LIMIT 1`;
  const [staff] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE role = 'owner' ORDER BY id LIMIT 1`;
  const [rt] = await ctx.sql<{ id: number }[]>`INSERT INTO room_types (name, kind, price) VALUES ('守卫测试客房', 'daily', 300) RETURNING id`;
  const [w301] = await ctx.sql<{ id: number }[]>`
    INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, sellable, verify_status)
    VALUES ('W301', ${f3!.id}, '客房', 2, 'W301', true, 'confirmed') RETURNING id`;
  await ctx.sql`INSERT INTO rooms (room_no, floor, room_type_id, space_id) VALUES ('W301', '3', ${rt!.id}, ${w301!.id})`;

  const [w302] = await ctx.sql<{ id: number }[]>`
    INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, active, sellable, verify_status)
    VALUES ('W302', ${f3!.id}, '客房', 2, 'W302', false, true, 'confirmed') RETURNING id`;
  await ctx.sql`INSERT INTO rooms (room_no, floor, room_type_id, space_id) VALUES ('W302', '3', ${rt!.id}, ${w302!.id})`;

  const [cd02] = await ctx.sql<{ id: number }[]>`
    INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, sellable, verify_status)
    VALUES ('CD02', ${f3!.id}, '虫洞', 1, '虫洞 02', true, 'confirmed') RETURNING id`;
  await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 1, width: 3, zone: 'female' });
  const chk = await api<{ visits: { id: number }[] }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'G001', zone: 'female' }] });
  expect(chk.status, JSON.stringify(chk.body)).toBe(201);
  await ctx.sql`
    INSERT INTO wormhole_stays (space_id, visit_id, gender, open_key, opened_at, opened_by)
    VALUES (${cd02!.id}, ${chk.body.visits[0]!.id}, 'female', ${randomUUID()}, now(), ${staff!.id})`;

  await step('活跃挂接客房空间经 leisure/overlay 改业态为虫洞（update）被拦', async () => {
    const csv = ['填写须知', '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述', 'W301,虫洞,三楼,2,W301,,改类型'].join('\r\n');
    const prev = await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
      fileName: 'guard-hotel.csv',
      csv,
      mode: 'overlay',
      scope: 'leisure',
    });
    expect(prev.status, JSON.stringify(prev.body)).toBe(200);
    expect(prev.body.ok).toBe(false);
    expect(prev.body.blocked.map((b) => b.reason).join('；')).toContain('挂着客房房间');
    const imp = await api<{ error: { code: string } }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/import', {
      fileName: 'guard-hotel.csv',
      csv,
      mode: 'overlay',
      scope: 'leisure',
      digest: prev.body.digest,
      clientKey: randomUUID(),
    });
    expect(imp.status).toBe(422);
    expect(imp.body.error.code).toBe('IMPORT_INVALID');
    const [after] = await ctx.sql<{ businessType: string }[]>`SELECT business_type FROM spaces WHERE id = ${w301!.id}`;
    expect(after!.businessType).toBe('客房');
  });

  await step('停用但仍挂接活跃客房的空间经 leisure/overlay 恢复并改业态（restore）被拦', async () => {
    const csv = ['填写须知', '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述', 'W302,虫洞,三楼,2,W302,,恢复改类型'].join('\r\n');
    const prev = await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
      fileName: 'guard-restore.csv',
      csv,
      mode: 'overlay',
      scope: 'leisure',
    });
    expect(prev.status, JSON.stringify(prev.body)).toBe(200);
    expect(prev.body.ok).toBe(false);
    expect(prev.body.blocked.map((b) => b.reason).join('；')).toContain('挂着客房房间');
    const imp = await api<{ error: { code: string } }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/import', {
      fileName: 'guard-restore.csv',
      csv,
      mode: 'overlay',
      scope: 'leisure',
      digest: prev.body.digest,
      clientKey: randomUUID(),
    });
    expect(imp.status).toBe(422);
    expect(imp.body.error.code).toBe('IMPORT_INVALID');
    const [after] = await ctx.sql<{ active: boolean; businessType: string }[]>`SELECT active, business_type FROM spaces WHERE id = ${w302!.id}`;
    expect(after).toMatchObject({ active: false, businessType: '客房' });
  });

  await step('占用中的非客房空间经 leisure/overlay 改业态（update）被拦', async () => {
    const csv = ['填写须知', '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述', 'CD02,电竞,三楼,1,电竞 02,,改类型'].join('\r\n');
    const prev = await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
      fileName: 'guard-busy.csv',
      csv,
      mode: 'overlay',
      scope: 'leisure',
    });
    expect(prev.status, JSON.stringify(prev.body)).toBe(200);
    expect(prev.body.ok).toBe(false);
    expect(prev.body.blocked.map((b) => b.reason).join('；')).toContain('有人在用');
    const imp = await api<{ error: { code: string } }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/import', {
      fileName: 'guard-busy.csv',
      csv,
      mode: 'overlay',
      scope: 'leisure',
      digest: prev.body.digest,
      clientKey: randomUUID(),
    });
    expect(imp.status).toBe(422);
    expect(imp.body.error.code).toBe('IMPORT_INVALID');
    const [after] = await ctx.sql<{ businessType: string }[]>`SELECT business_type FROM spaces WHERE id = ${cd02!.id}`;
    expect(after!.businessType).toBe('虫洞');
  });
});

test('停用着、还挂着空间的客房房间一样挡（JG63）：改成别的业态、房间列表里去掉都不放行', async ({ step }) => {
  const [f3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE store_id = 1 AND code = 'L3' LIMIT 1`;
  const [staff] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE role = 'owner' ORDER BY id LIMIT 1`;
  const [rt] = await ctx.sql<{ id: number }[]>`INSERT INTO room_types (name, kind, price) VALUES ('合成停用客房', 'daily', 300) RETURNING id`;
  const [g] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_groups (name, department, dispatch_technician, business_type, board_tab, product_category_code, sort_order, created_by, updated_by)
    VALUES ('合成客房', 'kangmei', false, '客房', '', '', 9, ${staff!.id}, ${staff!.id}) RETURNING id`;
  const [cat] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, group_id, capacity, fee_note, sort_order, created_by, updated_by)
    VALUES ('合成客房双人', 'hotel', ${g!.id}, 2, '', 1, ${staff!.id}, ${staff!.id}) RETURNING id`;
  for (const code of ['W303', 'W304', 'W305']) {
    const [sp] = await ctx.sql<{ id: number }[]>`
      INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, room_category_id, sellable, verify_status)
      VALUES (${code}, ${f3!.id}, '客房', 2, ${code}, ${code === 'W303' ? null : cat!.id}, true, 'confirmed') RETURNING id`;
    await ctx.sql`INSERT INTO rooms (room_no, floor, room_type_id, space_id, active) VALUES (${code}, '3', ${rt!.id}, ${sp!.id}, ${code === 'W304'})`;
  }
  const listPreview = async (rows: string[], extra: object) =>
    (
      await api<RoomListImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/room-list/preview', {
        fileName: 'stopped-hotel.csv',
        csv: ['填写须知', '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述', ...rows].join('\r\n'),
        ...extra,
      })
    ).body;
  /** 去哪取消挂接：停用着的不在「客房」清单里，写明在页面最底下 */
  const UNLINK = '先在后台「房间 → 客房」里取消挂接（已经停用的在那一页最底下）';

  await step('休闲娱乐范围把 W303 改成虫洞：挡下', async () => {
    const p = await listPreview(['W303,虫洞,三楼,2,W303,,改类型'], { mode: 'overlay', scope: 'leisure' });
    expect([p.ok, p.blocked.map((b) => [b.code, b.reason])]).toEqual([false, [['W303', `W303 挂着客房房间「W303」，不能移出客房类型：${UNLINK}`]]]);
  });

  await step('房间范围以表为准、表里只写 W304：去掉 W305 挡下；W304 自己留着不受影响', async () => {
    const p = await listPreview(['W304,合成客房,三楼,2,W304,,'], { mode: 'sync', scope: 'room' });
    expect(p.removed.map((r) => r.code)).toEqual(['W305']);
    expect([p.ok, p.blocked.map((b) => [b.code, b.reason])]).toEqual([false, [['W305', `W305 挂着客房房间「W305」，不能直接去掉：${UNLINK}`]]]);
  });
});

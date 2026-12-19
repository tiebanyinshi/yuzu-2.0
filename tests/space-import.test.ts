// 空间台账「导入」一个入口按表头认表（店主 2026-12-13，TZ3–TZ16；2026-12-15 FJ25，docs/SPACES.md 第 14 节、docs/ROOM_BILLING_1215.md 第 10 节）：
//   · 收两张：《房间与房价》（写入的各条在 room-price-sheet.test.ts、room-types.test.ts）与《台位与价格》（收费那一半在 table-price-sheet.test.ts）；
//   · 不再收的旧模版（FJ25）：《娱乐设备》（第 4 批 4a）、《房间列表》与八列的房型台账（4b）——预览、新的导入写明改导哪一张，模版下载一起去掉；
//     结果待确认的旧请求（改版以前发出、已经写成）原样重提照旧回原来的结果；
//   · 《桌台列表》：店主 2026-12-13（第三次，TZ16）起不在这里导，认出来的拒绝、写明去「餐饮 → 桌台」（七列新表的导法在 dining-tables-import.test.ts）；
//   · 台位走《台位与价格》：一个台位号一台，新业态设成台位（要「系统设置」权限），区域照「楼层与区域」，字母 O 提醒。
// 文件内容是合成样例。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DeviceImportResult, SpaceImportPreview, SpaceImportResult } from '../src/shared/space-import';
import { hashRequest } from '../src/server/lib/idempotency';
import { TABLE_IMPORT_COLUMNS } from '../src/shared/tables-import';
import type { UsageRules } from '../src/shared/usages';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

const NOTES = '填写须知：1、请勿修改表格结构 2、红色字段为必填项';
const csvOf = (head: string, rows: string[][]) => [NOTES, head, ...rows.map((r) => r.join(','))].join('\r\n');
const ROOM_HEAD = '房号,房间类型,消费分区,可容纳人数,房间名称,英文名,房间描述';
const LEDGER_HEAD = '房型,总数,收费参考,费用备注,区域,CRM模块,房间备注,其他备注';
const ROOM_PRICE_HEAD = '房型,大类,板块,种类,房间号,几人间,收费方式,收费标准,套餐,能挂开瓶费,备注';
const TABLE_HEAD = '桌台号,桌台类型,消费分区,标准用餐人数,桌台名称,英文名,桌台描述';
const DEVICE_HEAD = '设备号,设备名称,mac地址,英文名,设备类型,设备分组,位置号,消费分区,设备描述,设备品牌,型号';
const TABLE_PRICE_HEAD = '台位类型,消费分区,台位号,收费方式,收费标准,收费项目,开台费';

const preview = (csv: string, cookie = ctx.owner) => api<SpaceImportPreview>(ctx.app, cookie, 'POST', '/api/admin/spaces/import/preview', { fileName: '导入.csv', csv });
const writeRooms = (csv: string, body: Record<string, unknown> = {}, clientKey = randomUUID(), fileName = '房间列表.csv') =>
  api<SpaceImportResult>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/room-types/imports', { fileName, csv, mode: 'overlay', confirmNew: [], clientKey, ...body });
const writeDevices = (csv: string, body: Record<string, unknown> = {}, clientKey = randomUUID(), cookie = ctx.owner, fileName = '台位与价格.csv') =>
  api<DeviceImportResult>(ctx.app, cookie, 'POST', '/api/admin/spaces/devices/imports', { fileName, csv, clientKey, ...body });
const errorOf = (body: unknown) => (body as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;
const space = async (code: string) =>
  (
    await ctx.sql<{ floor: string; zone: string | null; displayName: string; nameEn: string; note: string; businessType: string }[]>`
      SELECT f.code AS floor, z.name AS zone, s.display_name, s.name_en, s.note, s.business_type
      FROM spaces s JOIN floors f ON f.id = s.floor_id LEFT JOIN zones z ON z.id = s.zone_id WHERE s.code = ${code}`
  )[0];
/** 照改版以前的写法记一笔「已经写成」的导入：导入记录与操作编号（摘要是解析后的请求去掉编号），模拟结果待确认、还没查回的那一次 */
const oldImport = async (key: string, fileName: string, hash: string) => {
  const [imp] = await ctx.sql<{ id: string }[]>`
    INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, unchanged_types, created_rooms, updated_rooms, skipped_types, client_key, request_hash, created_by)
    VALUES ('overlay', ${fileName}, ${'0'.repeat(64)}, 1, 1, 0, 1, 0, '{}', ${key}, '', ${ctx.ownerId}) RETURNING id`;
  await ctx.sql`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${key}, 'space_import', ${hash}, ${imp!.id}, ${ctx.ownerId})`;
  return Number(imp!.id);
};

test('模版与认表', async ({ step }) => {
  await step('模版下载去掉了（FJ25）：旧地址都没有了；换上的《房间与房价》《台位与价格》导出照旧下得到', async () => {
    // 拦的缺陷：第 4 批去掉《房间列表》、八列房型台账以后还下得到它们的模版或导出，门店照旧填一份导不进去的表
    for (const url of [
      '/api/admin/spaces/import/template?kind=rooms',
      '/api/admin/spaces/import/template?kind=devices',
      '/api/admin/spaces/room-types/template',
      '/api/admin/spaces/room-types/export',
    ]) {
      expect((await ctx.app.inject({ method: 'GET', url, headers: { cookie: ctx.owner } })).statusCode, url).toBe(404);
    }
    const oldPreview = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/room-types/preview', { fileName: '房型.csv', csv: [LEDGER_HEAD, '合成台账房,1间,,,SPA,,"S690（1间）",'].join('\r\n') });
    expect(oldPreview.status).toBe(404);
    for (const url of ['/api/admin/room-categories/price-sheet', '/api/admin/table-prices/sheet']) {
      expect((await ctx.app.inject({ method: 'GET', url, headers: { cookie: ctx.owner } })).statusCode, url).toBe(200);
    }
  });
  await step('按表头认出是哪一张；《桌台列表》拒绝、写明去「餐饮 → 桌台」；认不出来的拒绝', async () => {
    expect((await preview([ROOM_PRICE_HEAD, '合成认表房,,,,S690,1,,,,,'].join('\r\n'))).body.kind).toBe('prices');
    expect((await preview([TABLE_PRICE_HEAD, '合成认表,三楼,R690,,,,'].join('\r\n'))).body.kind).toBe('tablePrices');
    // 店主 2026-12-13（第三次，TZ16）：桌台交给餐饮模块，这里预览、写入都不收
    const tables = await preview(csvOf(TABLE_HEAD, [['T690', '散台', '三楼', '4']]));
    expect(tables.status).toBe(422);
    expect(errorOf(tables.body)).toMatchObject({ code: 'IMPORT_KIND_TABLES', message: expect.stringContaining('餐饮 → 桌台') });
    const write = await writeRooms(csvOf(TABLE_HEAD, [['T690', '散台', '三楼', '4']]));
    expect(errorOf(write.body).code).toBe('IMPORT_KIND_TABLES');
    expect((await ctx.sql`SELECT 1 FROM dining_tables WHERE name = 'T690'`).length).toBe(0);
    // 2026-12-14 起的新模板（与「新建桌台」一样的七列，TZ17）放到这里也认得出、写明去哪导
    const newTables = await preview(csvOf(TABLE_IMPORT_COLUMNS.join(','), [['T691', '三楼', '4', '', '', '', '']]));
    expect(errorOf(newTables.body).code).toBe('IMPORT_KIND_TABLES');
    const bad = await preview('名字,数量\r\n甲,1');
    expect(bad.status).toBe(422);
    expect(errorOf(bad.body).code).toBe('IMPORT_KIND');
  });
});

test('房间列表、八列房型台账不再收（FJ25）', async ({ step }) => {
  const roomList = csvOf(ROOM_HEAD, [['Z691', '合成旧房', '三楼', '1', '', '', '']]);
  const ledger = [LEDGER_HEAD, '合成旧房,1间,,,SPA,房态中心,"Z691（1间）",'].join('\r\n');
  await step('预览、新的导入都拒绝，写明改导《房间与房价》（页面据此给「导出《房间与房价》」）；什么都不写', async () => {
    // 拦的缺陷：第 4 批去掉以后旧表照样建出房型与房间，或只报「认不出是哪张表」、门店不知道改导哪一张
    for (const [csv, name, use, hint] of [
      [roomList, '房间列表', '房间列表（价格表）', '导入房间列表'],
      [ledger, '房型台账', '房间与房价', '导出《房间与房价》'],
    ] as const) {
      const p = await preview(csv);
      expect(p.status, name).toBe(422);
      expect(errorOf(p.body)).toMatchObject({ code: 'IMPORT_KIND_RETIRED', details: { retired: name, use } });
      expect(errorOf(p.body).message).toContain(hint);
      const w = await writeRooms(csv, { confirmNew: ['合成旧房'] });
      expect(w.status, name).toBe(422);
      expect(errorOf(w.body).code).toBe('IMPORT_KIND_RETIRED');
      // 交到台位那一条也一样
      expect(errorOf((await writeDevices(csv)).body).code).toBe('IMPORT_KIND_RETIRED');
    }
    expect((await ctx.sql`SELECT 1 FROM spaces WHERE code = 'Z691'`).length).toBe(0);
    expect((await ctx.sql`SELECT 1 FROM room_categories WHERE name = '合成旧房'`).length).toBe(0);
  });
  await step('结果待确认的旧请求（改版以前的页面发出、已经写成）原样重提：回原来的结果；同一编号换了内容的照旧拒绝', async () => {
    // 拦的缺陷：先按表头拒绝、不查操作编号——改版以前已经写成的那一次在页面上一直「结果待确认」，重提只得到「不再收」，查不回来
    const key = randomUUID();
    const body = { confirmNew: ['合成旧房'], tabs: [{ key: '合成旧房', tab: '合成旧区' }] };
    // 改版以前的页面提交的就是这些（页签照 TZ15 带着）；服务端的摘要照解析后的字段顺序
    const id = await oldImport(key, '房间列表.csv', hashRequest({ fileName: '房间列表.csv', csv: roomList, mode: 'overlay', confirmNew: body.confirmNew, replaceCount: null, tabs: body.tabs }));
    const again = await writeRooms(roomList, body, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, import: { id }, hotel: null });
    const changed = await writeRooms(roomList, { ...body, confirmNew: [] }, key);
    expect(changed.status).toBe(409);
    expect(errorOf(changed.body).code).toBe('IDEMPOTENCY_CONFLICT');
    // 八列房型台账那一份同样认得出
    const ledgerKey = randomUUID();
    const ledgerId = await oldImport(ledgerKey, '房型.csv', hashRequest({ fileName: '房型.csv', csv: ledger, mode: 'overlay', confirmNew: ['合成旧房'], replaceCount: null }));
    const ledgerAgain = await writeRooms(ledger, { confirmNew: ['合成旧房'] }, ledgerKey, '房型.csv');
    expect(ledgerAgain.status, JSON.stringify(ledgerAgain.body)).toBe(200);
    expect(ledgerAgain.body).toMatchObject({ replayed: true, import: { id: ledgerId } });
    expect((await ctx.sql`SELECT 1 FROM spaces WHERE code = 'Z691'`).length).toBe(0);
  });
});

test('娱乐设备不再收（FJ25）', async ({ step }) => {
  const old = csvOf(DEVICE_HEAD, [['', 'PS5 一号', '', '', '合成旧设备', '', 'PS81', '三楼', '', '', '']]);
  await step('预览、新的导入都拒绝，写明改导《台位与价格》；什么都不写', async () => {
    // 拦的缺陷：第 4 批去掉《娱乐设备》以后，旧表照样建出台位，或只报「认不出是哪张表」、门店不知道改导哪一张
    const p = await preview(old);
    expect(p.status).toBe(422);
    expect(errorOf(p.body)).toMatchObject({ code: 'IMPORT_KIND_RETIRED', message: expect.stringContaining('《台位与价格》') });
    const w = await writeDevices(old, {}, randomUUID(), ctx.owner, '娱乐设备.csv');
    expect(w.status).toBe(422);
    expect(errorOf(w.body).code).toBe('IMPORT_KIND_RETIRED');
    // 交到房间那一条也一样
    expect(errorOf((await writeRooms(old)).body).code).toBe('IMPORT_KIND_RETIRED');
    expect((await ctx.sql`SELECT 1 FROM spaces WHERE code = 'PS81'`).length).toBe(0);
    expect((await ctx.sql`SELECT 1 FROM room_type_imports WHERE file_name LIKE '娱乐设备：%'`).length).toBe(0);
  });
  await step('结果待确认的旧请求（改版以前发出、已经写成）原样重提：回原来的结果；同一编号换了内容的照旧拒绝', async () => {
    // 拦的缺陷：先按表头拒绝、不查操作编号——改版以前已经写成的那一次在页面上一直「结果待确认」，重提只得到「不再收」，查不回来
    const key = randomUUID();
    const id = await oldImport(key, '娱乐设备：娱乐设备.csv', hashRequest({ fileName: '娱乐设备.csv', csv: old, skipInvalid: false }));
    const again = await writeDevices(old, {}, key, ctx.owner, '娱乐设备.csv');
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ importId: id, replayed: true, created: [], updated: [] });
    const changed = await writeDevices(old, { skipInvalid: true }, key, ctx.owner, '娱乐设备.csv');
    expect(changed.status).toBe(409);
    expect(errorOf(changed.body).code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await ctx.sql`SELECT 1 FROM spaces WHERE code = 'PS81'`).length).toBe(0);
  });
});

test('台位（《台位与价格》）：建台位、区域与提醒', async ({ step }) => {
  const tableCsv = (rows: string[][]) => [TABLE_PRICE_HEAD, ...rows.map((r) => r.join(','))].join('\r\n');
  const rows = [
    ['合成PS5', '三楼', 'PSO1、PS02', '', '', '', ''],
    ['合成VR', '三楼', 'Z601', '', '', '', ''],
  ];
  type TablePreview = Extract<SpaceImportPreview, { kind: 'tablePrices' }>;
  const tablePreview = async (csv: string, cookie = ctx.owner) => {
    const p = await preview(csv, cookie);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.kind).toBe('tablePrices');
    return (p.body as TablePreview).devices;
  };

  await step('一个台位号一台，新台位名「类型 编码」；字母 O 提醒；台位号是房间的报错；没有「系统设置」权限设不了新台位', async () => {
    // 拦的缺陷：原来《娱乐设备》管的这几条（房间号当台位号、字母 O、设成台位要权限）换成《台位与价格》以后没人管
    // Z601 是一间 SPA 房（在「SPA 房」这个房型里）
    await ctx.sql`
      INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, room_category_id, created_by)
      SELECT 'Z601', f.id, 'SPA', 1, '合成SPA房 Z601', c.id, ${ctx.ownerId} FROM floors f, room_categories c WHERE f.code = 'L3' AND c.name = 'SPA 房'`;
    const d = await tablePreview(tableCsv(rows));
    expect(d.rows.map((x) => [x.code, x.state, x.name])).toEqual([
      ['PSO1', 'new', '合成PS5 PSO1'],
      ['PS02', 'new', '合成PS5 PS02'],
    ]);
    expect(d.types).toEqual([{ name: '合成PS5', count: 2, isTable: false }]);
    expect(d.issues.map((i) => i.row)).toEqual([3]);
    expect(d.issues[0]!.message).toContain('台位号 Z601 在台账里已是「SPA」的房间');
    expect(d.notices.join('；')).toContain('字母 O：PSO1');
    expect(d.zones).toEqual([expect.objectContaining({ key: '合成PS5@L3', zoneId: null })]);

    await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
    const boss = await login(ctx.app, 'boss');
    expect((await tablePreview(tableCsv(rows.slice(0, 1)), boss)).issues.map((i) => i.message).join('')).toContain('系统设置');
    expect((await preview(tableCsv(rows), ctx.clerk)).status).toBe(403);
  });
  await step('跳过有问题的行先导其余的；区域新建；新业态设成台位；同一编号重提不再写；已有台位的名称不改、停用的再导是「更新」', async () => {
    const csv = tableCsv(rows);
    const zones = [{ key: '合成PS5@L3', newZone: '合成电玩区' }];
    expect((await writeDevices(csv, { zones })).status).toBe(422);
    const key = randomUUID();
    const r = await writeDevices(csv, { zones, skipInvalid: true }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ replayed: false, created: ['PSO1', 'PS02'], updated: [], newTypes: ['合成PS5'], pricing: { types: [], blocked: [] }, fees: [] });
    expect(await space('PSO1')).toMatchObject({ floor: 'L3', zone: '合成电玩区', displayName: '合成PS5 PSO1', businessType: '合成PS5' });
    expect(await space('PS02')).toMatchObject({ zone: '合成电玩区', displayName: '合成PS5 PS02' });
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
    expect(rules.leisureTypes).toContain('合成PS5');
    expect(rules.businessTypes).toContain('合成PS5');
    const imp = await ctx.sql<{ fileName: string; skippedTypes: string[] }[]>`SELECT file_name, skipped_types FROM room_type_imports ORDER BY id DESC LIMIT 1`;
    expect(imp[0]).toMatchObject({ fileName: '台位与价格：台位与价格.csv', skippedTypes: ['第 3 行（有问题，没写）'] });

    const again = await writeDevices(csv, { zones, skipInvalid: true }, key);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);

    // 再导一次：已经是台位了，那一层已有的台位在「合成电玩区」，认得出；停用了的记「更新」（启用），改过的名称照旧
    await ctx.sql`UPDATE spaces SET active = false, display_name = 'PS5 二号' WHERE code = 'PS02'`;
    const next = tableCsv([['合成PS5', '三楼', 'PS02', '', '', '', '']]);
    const p = await tablePreview(next);
    expect(p.zones[0]).toMatchObject({ zoneName: '合成电玩区', how: 'rooms' });
    expect(p.rows[0]).toMatchObject({ code: 'PS02', state: 'updated', changes: ['启用'], name: 'PS5 二号' });
    const r2 = await writeDevices(next, { zones: [] });
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(r2.body).toMatchObject({ created: [], updated: ['PS02'], newTypes: [] });
    expect(await space('PS02')).toMatchObject({ displayName: 'PS5 二号', zone: '合成电玩区' });
    expect((await ctx.sql<{ active: boolean }[]>`SELECT active FROM spaces WHERE code = 'PS02'`)[0]!.active).toBe(true);
  });
});

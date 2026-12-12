// 空间台账新模版「房型台账」第一批（docs/SPACES.md 第 13 节）：模版下载、预览（新 / 旧房型、每间房的状态、逐行问题）、按新模版导出再预览不丢不重。
// 第二批：覆盖房型（更新 / 新建 / 未变）、新房型逐个确认、操作编号重提、以新表为准（原名更替所有房型：二次确认的条数、占用拦截、删掉——
// 店主 2026-12-12 起从停用改成删掉，删除本身见 tests/space-delete.test.ts）、房态中心按直接指定的房型分组。
// 文件内容是合成样例。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { PriceActivateResult, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { RoomTypeImportRecord, RoomTypePreview } from '../src/shared/room-types';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { readSheet } from '../src/server/lib/sheet-read';
import { hashRequest } from '../src/server/lib/idempotency';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { syncRoomTypesFromCatalog } from '../src/server/modules/room-types-price';
import { api, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

const download = async (url: string) => {
  const res = await ctx.app.inject({ method: 'GET', url, headers: { cookie: ctx.owner } });
  expect(res.statusCode).toBe(200);
  return res.rawPayload;
};
const preview = async (body: Record<string, unknown>, cookie = ctx.owner) => api<RoomTypePreview>(ctx.app, cookie, 'POST', '/api/admin/spaces/room-types/preview', { fileName: 'rt.xlsx', ...body });

describe('房型台账：模版与预览', () => {
  it('模版就是需求附件的八列与头疗房那一行；原样预览：校验通过、新房型、8 间新房间、楼层按房号推', async () => {
    const tpl = await download('/api/admin/spaces/room-types/template');
    const book = readXlsx(tpl);
    expect(book.sheets[0]!.name).toBe('房间价格');
    expect(readSheet({ xlsxBase64: tpl.toString('base64') }).header).toEqual(['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注']);
    const r = await preview({ xlsxBase64: tpl.toString('base64') });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues).toEqual([]);
    const row = r.body.rows[0]!;
    expect(row).toMatchObject({ name: '头疗房', total: 8, feeRef: '399/2H起开', feeNote: '超时199/H\n999封顶过夜', area: 'SPA', module: '房态中心', isNew: true });
    expect(row.rooms.map((x) => x.code)).toEqual(['S310', 'S311', 'S312', 'S313', 'S315', 'S316', 'S317', 'S318']);
    expect(row.rooms.every((x) => x.state === 'new' && x.floor === 'L3')).toBe(true);
    expect(r.body.summary).toMatchObject({ types: 1, newTypes: 1, rooms: 8, newRooms: 8 });
  });

  it('CSV 也认；已有房型标「旧」；逐行问题定位到行；没有权限的拒绝', async () => {
    const csv = ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注,其他备注', 'SPA 房,2间,,,SPA,,"S301—S302（2间）",', '足浴房,3间,,,足浴,,"单人间：F301—F302（2间）",'].join('\r\n');
    const r = await preview({ fileName: 'rt.csv', csv });
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x) => [x.name, x.isNew])).toEqual([
      ['SPA 房', false],
      ['足浴房', false],
    ]);
    expect(r.body.issues).toEqual([{ row: 3, message: '总间数与房间明细不符：总数 3 间，房间备注里是 2 间' }]);
    const denied = await preview({ fileName: 'rt.csv', csv }, ctx.clerk);
    expect(denied.status).toBe(403);
  });

  it('台位不归房型（店主 2026-12-10：一种业态只能是房间或台位）：文件里有台位的房号，那一行报问题', async () => {
    const floor = (await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`)[0]!.id;
    await ctx.sql`
      INSERT INTO spaces (code, floor_id, business_type, capacity, display_name)
      VALUES ('T398', ${floor}, '台球', 1, '台球 98'), ('T399', ${floor}, '台球', 1, '台球 99')`;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-categories/table-types', { types: ['台球'] })).status).toBe(200);
    try {
      const csv = ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注,其他备注', '台球房,2间,,,娱乐,,"T398—T399（2间）",'].join('\r\n');
      const r = await preview({ fileName: 'rt.csv', csv });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.issues).toEqual([{ row: 2, message: expect.stringContaining('T398、T399 是台位') }]);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-categories/table-types', { types: [] })).status).toBe(200);
      await ctx.sql`UPDATE spaces SET active = false WHERE code IN ('T398', 'T399')`;
    }
  });

  it('已有的房间：同房型「已有」、别的房型「换房型」；导出成新模版再预览，房号不丢不重、都是「已有」', async () => {
    const floor = (await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`)[0]!.id;
    await ctx.sql`
      INSERT INTO spaces (code, floor_id, business_type, capacity, display_name)
      VALUES ('S501', ${floor}, 'SPA', 1, 'S501'), ('S502', ${floor}, 'SPA', 2, 'S502'), ('S503', ${floor}, 'SPA', 2, 'S503'), ('F501', ${floor}, '足浴', 4, 'F501')`;
    const csv = ['房型,总数,区域,房间备注', 'SPA 房,2,SPA,S501、F501'].join('\r\n');
    const r = await preview({ fileName: 'rt.csv', csv });
    expect(r.body.rows[0]!.rooms.map((x) => [x.code, x.state, x.currentType])).toEqual([
      ['S501', 'same', 'SPA 房'],
      ['F501', 'moved', '足浴房'],
    ]);

    const exported = await download('/api/admin/spaces/room-types/export');
    const sheet = readSheet({ xlsxBase64: exported.toString('base64') });
    const spaRow = sheet.rows.find((x) => x.cells[0] === 'SPA 房')!.cells;
    expect(spaRow.slice(0, 2)).toEqual(['SPA 房', '3间']);
    expect(spaRow[6]).toBe('单人间：S501（1间）\n双人间：S502、S503（2间）');
    const again = await preview({ xlsxBase64: exported.toString('base64') });
    expect(again.body.issues).toEqual([]);
    const rooms = again.body.rows.flatMap((x) => x.rooms);
    expect(new Set(rooms.map((x) => x.code)).size).toBe(rooms.length);
    expect(rooms.every((x) => x.state === 'same')).toBe(true);
    expect(rooms.map((x) => x.code)).toEqual(expect.arrayContaining(['S501', 'S502', 'S503', 'F501']));
    expect(again.body.rows.every((x) => !x.isNew)).toBe(true);
  });
});

const TPL_CSV = (rows: string[]) => ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注,其他备注', ...rows].join('\r\n');
const write = (csv: string, body: Record<string, unknown> = {}, clientKey = randomUUID()) =>
  api<{ import: RoomTypeImportRecord; replayed: boolean }>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/room-types/imports', {
    fileName: 'rt.csv',
    csv,
    mode: 'overlay',
    confirmNew: [],
    clientKey,
    ...body,
  });
const board = async () => (await api<RoomCenterBoard>(ctx.app, ctx.owner, 'GET', '/api/room-center')).body;
const roomsOf = async (name: string) => {
  const b = await board();
  const c = b.categories.find((x) => x.name === name);
  return c ? b.rooms.filter((r) => r.categoryKey === c.key).map((r) => r.code) : [];
};

describe('房型台账：写入（第二批）', () => {
  const tpl = TPL_CSV(['头疗房,8间,399/2H起开,"超时199/H\n999封顶过夜",SPA,房态中心,"单人间：S310—S311（2间）\n双人间：S312—S318（6间）",']);

  it('覆盖：新房型没确认不建；确认后建房型与 8 间房，房态中心按直接指定的房型分组；同一编号重提不再写；再导一次是「未变」', async () => {
    const none = await write(tpl);
    expect(none.status).toBe(422);
    expect((none.body as unknown as { error: { code: string } }).error.code).toBe('IMPORT_NOTHING_NEW');

    const key = randomUUID();
    const r = await write(tpl, { confirmNew: ['头疗房'] }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ mode: 'overlay', typeCount: 1, createdTypes: 1, createdRooms: 8, createdByName: expect.any(String) });
    const [cat] = await ctx.sql<{ id: number; feeRef: string; feeNote: string; area: string; crmModule: string; source: string; businessTypes: string[] }[]>`
      SELECT id, fee_ref, fee_note, area, crm_module, source, business_types FROM room_categories WHERE name = '头疗房'`;
    expect(cat).toMatchObject({ feeRef: '399/2H起开', feeNote: '超时199/H\n999封顶过夜', area: 'SPA', crmModule: '房态中心', source: 'service', businessTypes: [] });
    const rooms = await ctx.sql<{ code: string; businessType: string; capacity: number; roomKind: string; roomCategoryId: number }[]>`
      SELECT code, business_type, capacity, room_kind, room_category_id FROM spaces WHERE room_category_id = ${cat!.id} ORDER BY code`;
    expect(rooms.map((x) => [x.code, x.businessType, x.capacity, x.roomKind])).toEqual([
      ['S310', '头疗', 1, '单人间'],
      ['S311', '头疗', 1, '单人间'],
      ...['S312', 'S313', 'S315', 'S316', 'S317', 'S318'].map((c) => [c, '头疗', 2, '双人间']),
    ]);
    // 头疗业态默认归「按摩房」：直接指定的房型在先
    expect(await roomsOf('头疗房')).toEqual(['S310', 'S311', 'S312', 'S313', 'S315', 'S316', 'S317', 'S318']);

    const again = await write(tpl, { confirmNew: ['头疗房'] }, key);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    const other = await write(tpl, { confirmNew: [] }, key);
    expect(other.status).toBe(409);

    const same = await write(tpl);
    expect(same.status, JSON.stringify(same.body)).toBe(201);
    expect(same.body.import).toMatchObject({ unchangedTypes: 1, updatedTypes: 0, createdTypes: 0, createdRooms: 0, updatedRooms: 0 });
    const exported = readSheet({ xlsxBase64: (await download('/api/admin/spaces/room-types/export')).toString('base64') });
    const row = exported.rows.find((x) => x.cells[0] === '头疗房')!.cells;
    expect(row).toEqual(['头疗房', '8间', '399/2H起开', '超时199/H\n999封顶过夜', 'SPA', '房态中心', '单人间：S310、S311（2间）\n双人间：S312、S313、S315—S318（6间）', '']);
  });

  it('覆盖：有变化的更新、新房型没确认的跳过且不挡别的行；预览写明「更新 / 新建 / 未变」', async () => {
    const csv = TPL_CSV(['头疗房,9间,459/2H起开,,SPA,房态中心,"单人间：S310—S311（2间）\n双人间：S312—S318、S320（7间）",改价', '茶室房,2间,,,茶室,房态中心,"Z501、Z502（2间）",']);
    // Z 开头的房号推不出楼层（没有 L5）：先把楼层建好
    const p0 = await preview({ fileName: 'rt.csv', csv });
    expect(p0.body.issues.map((i) => i.message).join()).toContain('推不出楼层');
    const csv2 = csv.replace('Z501、Z502', 'Z301、Z302');
    const p = await preview({ fileName: 'rt.csv', csv: csv2 });
    expect(p.body.issues).toEqual([]);
    expect(p.body.rows.map((x) => [x.name, x.change])).toEqual([
      ['头疗房', 'updated'],
      ['茶室房', 'new'],
    ]);
    expect(p.body.rows[0]!.changes).toEqual(['收费参考', '费用备注', '其他备注']);
    const r = await write(csv2);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ updatedTypes: 1, createdTypes: 0, createdRooms: 1, skippedTypes: ['茶室房'] });
    expect(await roomsOf('头疗房')).toContain('S320');
    expect((await ctx.sql`SELECT 1 FROM spaces WHERE code IN ('Z301', 'Z302')`).length).toBe(0);
    expect((await ctx.sql`SELECT 1 FROM room_categories WHERE name = '茶室房'`).length).toBe(0);
  });

  it('以新表为准：确认的条数对不上拒绝；有人用着的房间拦下并列出房型；处理后删掉文件里没有的房型与房间（停用并记删除），客房、大厅类不动', async () => {
    const csv = TPL_CSV(['头疗房,8间,399/2H起开,,SPA,房态中心,"单人间：S310—S311（2间）\n双人间：S312—S318（6间）",']);
    const p = (await preview({ fileName: 'rt.csv', csv })).body;
    expect(p.replace.removeTypes).toEqual(expect.arrayContaining(['SPA 房', '足浴房', '按摩房']));
    expect(p.replace.removeRooms).toBeGreaterThan(0);
    expect(p.replace.blockers).toEqual([]);

    // 有人在 S501 休息（虫洞休息开着）：拦下
    await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 3, width: 3, zone: 'female' });
    const v = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'F001', zone: 'female' }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const [s501] = await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = 'S501'`;
    await ctx.sql`
      INSERT INTO wormhole_stays (space_id, visit_id, gender, open_key, opened_at, opened_by)
      VALUES (${s501!.id}, ${v.body.visits[0].id}, 'female', ${randomUUID()}, now(), ${ctx.ownerId})`;
    const busy = (await preview({ fileName: 'rt.csv', csv })).body;
    expect(busy.replace.blockers).toEqual([{ type: 'SPA 房', rooms: ['S501'] }]);
    const count = { types: busy.replace.types, rooms: busy.replace.rooms };
    const blocked = await write(csv, { mode: 'replace', replaceCount: count });
    expect(blocked.status).toBe(409);
    expect((blocked.body as unknown as { error: { code: string; message: string } }).error).toMatchObject({ code: 'ROOM_TYPES_IN_USE', message: expect.stringContaining('SPA 房（S501）') });
    await ctx.sql`UPDATE wormhole_stays SET status = 'closed', closed_at = now(), closed_by = ${ctx.ownerId} WHERE space_id = ${s501!.id}`;

    const stale = await write(csv, { mode: 'replace', replaceCount: { types: count.types + 1, rooms: count.rooms } });
    expect(stale.status).toBe(409);
    expect((stale.body as unknown as { error: { code: string } }).error.code).toBe('REPLACE_STALE');
    const noConfirm = await write(csv, { mode: 'replace' });
    expect(noConfirm.status).toBe(400);

    const halls = await ctx.sql<{ name: string }[]>`SELECT name FROM room_categories WHERE active AND source IN ('hotel', 'hall') ORDER BY name`;
    const done = await write(csv, { mode: 'replace', replaceCount: count });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.import).toMatchObject({ mode: 'replace', removedTypes: count.types - 1, removedRooms: count.rooms - 8 });
    const active = await ctx.sql<{ name: string }[]>`SELECT name FROM room_categories WHERE active AND source IN ('service', 'party') ORDER BY name`;
    expect(active.map((x) => x.name)).toEqual(['头疗房']);
    expect(await ctx.sql<{ name: string }[]>`SELECT name FROM room_categories WHERE active AND source IN ('hotel', 'hall') ORDER BY name`).toEqual(halls);
    expect((await ctx.sql<{ active: boolean }[]>`SELECT active FROM spaces WHERE code IN ('S501', 'S320', 'F501')`).every((x) => !x.active)).toBe(true);
    // 店主 2026-12-12：是删掉（台账、停用列表都不再列），不只是停用
    expect((await ctx.sql<{ deleted: boolean }[]>`SELECT deleted_at IS NOT NULL AS deleted FROM spaces WHERE code IN ('S501', 'S320', 'F501')`).every((x) => x.deleted)).toBe(true);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_categories WHERE source IN ('service', 'party') AND NOT active AND deleted_at IS NULL`)[0]!.n).toBe(0);
    expect(await roomsOf('头疗房')).toEqual(['S310', 'S311', 'S312', 'S313', 'S315', 'S316', 'S317', 'S318']);

    const list = (await api<RoomTypeImportRecord[]>(ctx.app, ctx.owner, 'GET', '/api/admin/spaces/room-types/imports')).body;
    expect(list[0]).toMatchObject({ mode: 'replace', fileName: 'rt.csv' });
    expect(list.length).toBe(4);
  });
});

// 2026-12-08 店主：预览有问题的行时勾了新房型找不到保存。「覆盖房型」可以跳过有问题的行、先写其余的；整份的问题与「只用导入的房型」照旧拦
describe('房型台账：跳过有问题的行（覆盖）', () => {
  it('不跳过整份拒绝；跳过时只写没问题的行、导入记录写明跳过了哪一行；只用导入的房型不能跳过；表头缺列跳过也拦', async () => {
    const csv = TPL_CSV(['跳过甲房,2间,,,SPA,房态中心,"单人间：S330、S331（2间）",', '跳过乙房,3间,,,SPA,房态中心,"单人间：S332、S333（2间）",', '跳过丙房,1间,,,SPA,房态中心,"S331（1间）",']);
    const p = await preview({ fileName: 'rt.csv', csv });
    expect(p.body.issues.map((i) => i.row).sort()).toEqual([3, 4]);
    const confirmNew = ['跳过甲房', '跳过乙房', '跳过丙房'];

    const whole = await write(csv, { confirmNew });
    expect(whole.status).toBe(422);
    expect((whole.body as unknown as { error: { code: string } }).error.code).toBe('IMPORT_INVALID');

    const replace = await write(csv, { confirmNew, mode: 'replace', replaceCount: p.body.replace, skipInvalid: true });
    expect(replace.status).toBe(400);

    const r = await write(csv, { confirmNew, skipInvalid: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ createdTypes: 1, createdRooms: 2, skippedTypes: ['第 3 行「跳过乙房」（有问题，没写）', '第 4 行「跳过丙房」（有问题，没写）'] });
    expect((await ctx.sql<{ name: string }[]>`SELECT name FROM room_categories WHERE name LIKE '跳过%' ORDER BY name`).map((x) => x.name)).toEqual(['跳过甲房']);
    expect((await ctx.sql<{ code: string }[]>`SELECT code FROM spaces WHERE code IN ('S330', 'S331', 'S332', 'S333') ORDER BY code`).map((x) => x.code)).toEqual(['S330', 'S331']);

    const onlyBad = await write(TPL_CSV(['跳过乙房,3间,,,SPA,房态中心,"单人间：S332、S333（2间）",']), { confirmNew, skipInvalid: true });
    expect((onlyBad.body as unknown as { error: { code: string } }).error.code).toBe('IMPORT_NOTHING_NEW');
    const noHeader = await write(['房型,总数', '跳过丁房,1间'].join('\r\n'), { confirmNew: ['跳过丁房'], skipInvalid: true });
    expect((noHeader.body as unknown as { error: { code: string } }).error.code).toBe('IMPORT_INVALID');
  });
});

// 重点观察：切店后房型导入重提写进另一家店、skipInvalid 默认值进请求摘要；到期 2027-03-09；
// 来源 Issue #332 room-type-import-wrong-store-on-retry、room-type-import-skip-invalid-default-false-request-hash
describe('房型台账：切店重提与请求摘要（基线 #332）', () => {
  it('提交时的门店与当前门店对不上拒绝（STORE_MISMATCH），什么都不写；同一家店照常', async () => {
    const csv = TPL_CSV(['切店房,1间,,,SPA,房态中心,"S340（1间）",']);
    const wrong = await write(csv, { confirmNew: ['切店房'], storeId: 999 });
    expect(wrong.status).toBe(409);
    expect((wrong.body as unknown as { error: { code: string } }).error.code).toBe('STORE_MISMATCH');
    expect(await ctx.sql`SELECT id FROM room_categories WHERE name = '切店房'`).toHaveLength(0);
    const ok = await write(csv, { confirmNew: ['切店房'], storeId: 1 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('skipInvalid 取默认值不进摘要：加它之前、之后记下的「结果待确认」原样重提都认得出；换了内容照旧拒绝', async () => {
    const csv = TPL_CSV(['摘要房,1间,,,SPA,房态中心,"S341（1间）",']);
    const base = { fileName: 'rt.csv', csv, mode: 'overlay', confirmNew: ['摘要房'] };
    const pre326 = hashRequest({ ...base, replaceCount: null, clientKey: undefined });
    const with326 = hashRequest({ ...base, replaceCount: null, skipInvalid: false, clientKey: undefined });
    const key = randomUUID();
    const r = await write(csv, { confirmNew: ['摘要房'] }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const stored = async () => (await ctx.sql<{ h: string }[]>`SELECT request_hash AS h FROM idempotency_keys WHERE key = ${key}`)[0]!.h;
    // 记下的摘要与加 skipInvalid 之前的版本一样：那时提交、升级后原样重提的认得出
    expect(await stored()).toBe(pre326);
    expect((await write(csv, { confirmNew: ['摘要房'] }, key)).body.replayed).toBe(true);
    // 加了 skipInvalid、这次修之前记下的摘要（带 skipInvalid: false）：操作编号只追加，另记一个编号模拟那时记下的
    const oldKey = randomUUID();
    await ctx.sql`
      INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id)
      SELECT ${oldKey}, op_type, ${with326}, ref_id, staff_id FROM idempotency_keys WHERE key = ${key}`;
    const replay = await write(csv, { confirmNew: ['摘要房'], skipInvalid: false }, oldKey);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, import: { id: r.body.import.id } });
    expect((await write(csv, { confirmNew: [] }, oldKey)).status).toBe(409);
  });
});

describe('价目表「房间价格」切换生效按房号写房型与房间（店主 2026-12-11）', () => {
  it('新房型与新房间按房号建（区间里尾号 4 不算、楼层按备注与房号推）；别的房型的房间改归过来；推不出楼层的那一行不写、写明原因；已有房型的收费参考与房间的几人房不动；再做一遍不写', async () => {
    // 上面「以新表为准」删掉了默认的「SPA 房」（店主 2026-12-12 起删掉的房型不再恢复、同名的算新房型，tests/space-delete.test.ts 另查）；
    // 这一条看的是停用着的房型价目表写到时重新启用，把它改回只停用
    await ctx.sql`UPDATE room_categories SET deleted_at = NULL, deleted_by = NULL WHERE name = 'SPA 房'`;
    // 房型台账先导好一个房型：收费参考、几人房是它管的，价目表那边不改
    expect((await write(TPL_CSV(['合成足疗房,1间,99/1H起开,,足浴,房态中心,"单人间：K201（1间）",']), { confirmNew: ['合成足疗房'] })).status).toBe(201);
    // 一间归在别的房型里的房（按业态 SPA 归）：价目表写进「合成spa房」，改归过来
    const [l3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`;
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, created_by) VALUES ('K306', ${l3!.id}, 'SPA', 'K306', ${ctx.ownerId})`;

    const sheet = priceSheet('房间价格', [
      ['房型', '总数', '收费参考', null, '备注', null],
      ['合成spa房', '5间', '399/2H起开', '超时199/H\n999封顶过夜', 'K301-K306，共计5间房\n说明另写', null],
      ['合成足疗房', '2间', '299/2H起开', '超时199/H', 'K201-K202', null],
      ['合成客房', '2间', '小房间 599/晚', '399/3小时', 'Y01-Y02', null],
      ['餐饮包房', '3间', '688元/位（只限餐饮）', null, '2楼：W999、W888 1楼：W777', null],
      ['合成茶室', '2间', '199/2H起开', '超时99/H', '', null],
      // 备注写在 9 楼、系统里没有 9 楼：原因照实写「还没有这一层」，不说推不出
      ['合成包间', '1间', '199/2H起开', '超时99/H', '9楼：X901', null],
      // 默认房型叫「SPA 房」：价目表写「spa房」就是它（不分大小写、不管空格），不另建一个
      ['spa房', '1间', '399/2H起开', '超时199/H', 'K310', null],
    ]);
    const body = { fileName: 'rooms.xlsx', xlsxBase64: buildWorkbook([sheet]).toString('base64'), sheet: 'room' };
    const p = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', body)).body;
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    const imp = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, previewDigest: p.digest, opKey: randomUUID() });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: imp.body.id, opKey: randomUUID(), countReason: '用例：只有房间价格' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const r = act.body.rooms!;
    // 餐饮包房建在餐饮的桌台上（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 40 节），不建房态页的房型与房间
    expect(r.createdTypes).toEqual(['合成spa房']);
    expect(r.dining?.created).toEqual(['W999', 'W888', 'W777']);
    // 默认的「SPA 房」停用着（见这一条开头）：价目表写了它的房号，重新启用（不算新建）
    expect(r.reactivatedTypes).toEqual(['SPA 房']);
    expect(r.createdRooms.sort()).toEqual(['K301', 'K302', 'K303', 'K305', 'K202', 'K310'].sort());
    expect(r.movedRooms).toEqual(['K306']);
    expect(r.types.sort()).toEqual(['合成spa房', '合成足疗房', 'SPA 房'].sort());
    expect(r.noRooms).toEqual(['合成茶室']);
    expect(r.blocked.map((b) => b.name).sort()).toEqual(['合成包间', '合成客房'].sort());
    const blockedOf = (name: string) => r.blocked.find((b) => b.name === name)!.reason;
    expect(blockedOf('合成客房')).toContain('推不出楼层');
    expect(blockedOf('合成客房')).toContain('3楼：R01-R08');
    expect(blockedOf('合成包间')).toBe('备注写在 9 楼的 X901，系统里还没有这一层（楼层编号 L9）：请先在「楼层与区域」里建好');

    const spaces = await ctx.sql<{ code: string; floor: string; businessType: string; category: string | null; roomKind: string }[]>`
      SELECT s.code, f.code AS floor, s.business_type, c.name AS category, s.room_kind
      FROM spaces s JOIN floors f ON f.id = s.floor_id LEFT JOIN room_categories c ON c.id = s.room_category_id
      WHERE s.code IN ('K201', 'K202', 'K301', 'K304', 'K306', 'K310', 'W999', 'W777', 'Y01') ORDER BY s.code`;
    expect(spaces.map((x) => [x.code, x.floor, x.businessType, x.category, x.roomKind])).toEqual([
      ['K201', 'L2', '足浴', '合成足疗房', '单人间'],
      ['K202', 'L2', '足浴', '合成足疗房', ''],
      ['K301', 'L3', 'SPA', '合成spa房', ''],
      ['K306', 'L3', 'SPA', '合成spa房', ''],
      ['K310', 'L3', 'SPA', 'SPA 房', ''],
    ]);
    const [foot] = await ctx.sql<{ feeRef: string }[]>`SELECT fee_ref FROM room_categories WHERE name = '合成足疗房'`;
    expect(foot!.feeRef).toBe('99/1H起开');
    expect(await roomsOf('合成spa房')).toEqual(['K301', 'K302', 'K303', 'K305', 'K306']);
    const [rec] = await ctx.sql<{ fileName: string; createdRooms: number; updatedRooms: number; skippedTypes: string[] }[]>`
      SELECT file_name, created_rooms, updated_rooms, skipped_types FROM room_type_imports ORDER BY id DESC LIMIT 1`;
    expect(rec).toMatchObject({ createdRooms: 6, updatedRooms: 1, skippedTypes: ['合成客房', '合成包间'] });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM room_categories WHERE lower(name) = 'spa房'`)[0]!.n).toBe(0);
    expect(rec!.fileName).toContain('切换生效');

    // 再做一遍：什么都不写，不多一条导入记录
    const n = (await ctx.sql`SELECT count(*)::int AS n FROM room_type_imports`)[0]!.n;
    const again = await syncRoomTypesFromCatalog(
      { sql: ctx.sql, config: ctx.config },
      { actor: { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false } },
    );
    expect(again).toMatchObject({ createdTypes: [], createdRooms: [], movedRooms: [] });
    expect(again.blocked.map((b) => b.name)).toEqual(['合成客房', '合成包间']);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM room_type_imports`)[0]!.n).toBe(n);
  });

  it('一行是一类：已分好的房型不拆（按摩房 = 中式 + 泰式）；备注「头疗:…」分出头疗房、「单人间：…」与「4人位」记几人间；名字含大类的建在大类下；以新表为准的停用表里没有的', async () => {
    // 店主 2026-12-11：「按摩房是指按摩中式房和按摩泰式房两种之和」「spa房板块是包括spa房和头疗房的」「如果是覆盖需要把这些没有的去掉」
    const [l3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`;
    const cat = async (name: string, group: string) =>
      Number(
        (
          await ctx.sql<{ id: number }[]>`
            INSERT INTO room_categories (name, source, business_types, sort_order, group_name, created_by, updated_by)
            VALUES (${name}, 'service', ${[]}::text[], 900, ${group}, ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`
        )[0]!.id,
      );
    const room = (code: string, type: string, catId: number | null) =>
      ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, room_category_id, created_by) VALUES (${code}, ${l3!.id}, ${type}, ${code}, ${catId}, ${ctx.ownerId})`;
    const cn = await cat('合成按摩中式房', '合成按摩房');
    const th = await cat('合成按摩泰式房', '合成按摩房');
    const spa = await cat('合成水疗房', '');
    const foot = await cat('合成足浴房', '');
    for (const [code, id] of [
      ['N301', cn],
      ['N302', cn],
      ['N303', th],
      ['N307', th],
    ] as const)
      await room(code, '合成按摩', id);
    await room('N305', '合成按摩', null);
    for (const code of ['P301', 'P302', 'P303', 'P305', 'P306', 'P309']) await room(code, '合成水疗', spa);
    for (const code of ['G301', 'G302', 'G303']) await room(code, '合成足浴', foot);

    const sheet = priceSheet('房间价格', [
      ['房型', '总数', '收费参考', null, '备注', null],
      ['合成水疗房', '5间', '399/2H起开', '超时199/H', 'P301-P306，共计5间房\n合成水疗房:P301-P306\n合成头疗:P302—P303（2间）\n单人间：P301', null],
      ['合成按摩房', '5间', '299/2H起开', '超时199/H', 'N301-N306', null],
      ['合成足浴情侣房', '2间', '299/2H起开', '超时199/H', 'G301-G302', null],
      ['合成轰趴房', '2间', '6小时：999\n12小时 ：1599', null, '70平（J201-J202) 4人位', null],
    ]);
    const body = { fileName: 'rooms2.xlsx', xlsxBase64: buildWorkbook([sheet]).toString('base64'), sheet: 'room' };
    const p = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', body)).body;
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    const imp = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, previewDigest: p.digest, opKey: randomUUID() });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    // 默认「以新表为准」导进了房间价格：记下来，切换生效时停用表里没有的
    expect(imp.body.replaceRooms).toBe(true);
    const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: imp.body.id, opKey: randomUUID(), countReason: '用例：大类' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const r = act.body.rooms!;
    expect(r.createdTypes.sort()).toEqual(['合成头疗房', '合成按摩房', '合成足浴情侣房', '合成轰趴房'].sort());
    expect(r.groupedTypes.sort()).toEqual(['合成头疗房 → 合成水疗房', '合成足浴情侣房 → 合成足浴房'].sort());
    // 表里写到的几类里、表里没有的停用：SPA 的 P309、泰式的 N307、足浴的 G303（K、W 那些是别的类，不动）
    expect(r.removedRooms.sort()).toEqual(['G303', 'N307', 'P309']);
    expect(r.createdRooms.sort()).toEqual(['J201', 'J202', 'N306']);

    const rows = await ctx.sql<{ code: string; active: boolean; category: string | null; group: string | null; roomKind: string; capacity: number | null }[]>`
      SELECT s.code, s.active, c.name AS category, c.group_name AS group, s.room_kind, s.capacity
      FROM spaces s LEFT JOIN room_categories c ON c.id = s.room_category_id
      WHERE s.code IN ('P301', 'P302', 'P303', 'P305', 'P309', 'N301', 'N303', 'N305', 'N306', 'N307', 'G301', 'G303', 'J201') ORDER BY s.code`;
    expect(Object.fromEntries(rows.map((x) => [x.code, [x.active, x.category, x.group, x.roomKind, x.capacity]]))).toEqual({
      // 情侣房没写几人间、这间也没填人数的按双人间记（店主 2026-12-11，RF36）
      G301: [true, '合成足浴情侣房', '合成足浴房', '双人间', 2],
      G303: [false, '合成足浴房', '', '', null],
      J201: [true, '合成轰趴房', '', '四人间', 4],
      // 已经分在中式、泰式里的不拆；没归的、新的归「合成按摩房」（这一类自己的房型，新建）
      N301: [true, '合成按摩中式房', '合成按摩房', '', null],
      N303: [true, '合成按摩泰式房', '合成按摩房', '', null],
      N305: [true, '合成按摩房', '', '', null],
      N306: [true, '合成按摩房', '', '', null],
      N307: [false, '合成按摩泰式房', '合成按摩房', '', null],
      P301: [true, '合成水疗房', '', '单人间', 1],
      P302: [true, '合成头疗房', '合成水疗房', '', null],
      P303: [true, '合成头疗房', '合成水疗房', '', null],
      P305: [true, '合成水疗房', '', '', null],
      P309: [false, '合成水疗房', '', '', null],
    });
    // 房态页上 SPA 那一类是一个页签，里面分合成水疗房、合成头疗房
    const b = await board();
    expect(
      b.categories
        .filter((c) => c.group === '合成水疗房')
        .map((c) => c.name)
        .sort(),
    ).toEqual(['合成头疗房', '合成水疗房']);

    // 不是以新表为准的（只追加）：表里没有的不停用
    await ctx.sql`UPDATE price_catalog_sets SET replace_rooms = false WHERE status = 'active'`;
    await room('P310', '合成水疗', spa);
    const sync = () =>
      syncRoomTypesFromCatalog({ sql: ctx.sql, config: ctx.config }, { actor: { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false } });
    expect((await sync()).removedRooms).toEqual([]);
    expect((await ctx.sql`SELECT active FROM spaces WHERE code = 'P310'`)[0]!.active).toBe(true);
    // 以新表为准、再做一遍：只停新冒出来的 P310，别的都已经一样
    await ctx.sql`UPDATE price_catalog_sets SET replace_rooms = true WHERE status = 'active'`;
    const again = await sync();
    expect(again).toMatchObject({ createdTypes: [], createdRooms: [], movedRooms: [], removedRooms: ['P310'] });
  });

  it('新模版（八列）：一行一个房型，区域就是大类（「合成推拿区」→ 合成推拿房）；房间备注的「单人间：」「大房间：」记几人间；区域、CRM模块写进房型；休息大厅的床位放在已有床位那一层、按床位号认已有的床', async () => {
    // 店主 2026-12-11 的新模版（v8.4.93 演示库导入报「表头少了『备注』」）；docs/CRM_ROOM_FLOW.md 第 29 节
    const [l3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`;
    const [cn] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, business_types, sort_order, group_name, created_by, updated_by)
      VALUES ('合成推拿中式房', 'service', ${[]}::text[], 900, '合成推拿房', ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
    const [hall] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, business_types, sort_order, created_by, updated_by)
      VALUES ('合成休息大厅', 'hall', ${['合成休息大厅']}::text[], 900, ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, room_category_id, created_by) VALUES ('U301', ${l3!.id}, '合成推拿', 'U301', ${cn!.id}, ${ctx.ownerId})`;
    // 已经填了人数的情侣房：不按双人间改
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, room_category_id, capacity, created_by) VALUES ('U309', ${l3!.id}, '合成推拿', 'U309', ${cn!.id}, 3, ${ctx.ownerId})`;
    // 改过床位号的床：表里写 Y101 就是它，不另建
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, room_category_id, bed_no, created_by) VALUES ('YB01', ${l3!.id}, '合成休息大厅', 'YB01', ${hall!.id}, 'Y101', ${ctx.ownerId})`;

    const sheet = priceSheet('房间价格', [
      ['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注'],
      ['合成推拿中式房', '4间', '299/2H起开', '超时199/H', '合成推拿区', '房态中心', '单人间：U301-U303（3间）\n大房间：U306', '无'],
      ['合成推拿泰式房', '1间', '299/2H起开', '超时199/H', '合成推拿区', '休闲娱乐', '双人间：U303、305', '无'],
      ['合成推拿情侣房', '2间', '299/2H起开', '超时199/H', '合成推拿区', '房态中心', 'U308-U309', '无'],
      ['合成休息大厅', '4间', '不收费', '不收费', '合成休息大厅', '房态中心', '共2排\nY101～Y103（2张）\nY201～Y202（2张）', '无'],
    ]);
    const body = { fileName: 'ledger.xlsx', xlsxBase64: buildWorkbook([sheet]).toString('base64'), sheet: 'room' };
    const p = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', body)).body;
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    const imp = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, previewDigest: p.digest, opKey: randomUUID() });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: imp.body.id, opKey: randomUUID(), countReason: '用例：新模版' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const r = act.body.rooms!;
    expect(r.createdTypes.sort()).toEqual(['合成推拿情侣房', '合成推拿泰式房']);
    expect(r.groupedTypes.sort()).toEqual(['合成推拿情侣房 → 合成推拿房', '合成推拿泰式房 → 合成推拿房']);
    expect(r.createdRooms.sort()).toEqual(['U302', 'U303', 'U305', 'U306', 'U308', 'Y102', 'Y103', 'Y201', 'Y202']);
    // 一间房写在两行（U303）：归先写的那一行，写明原因
    expect(r.blocked).toContainEqual({ name: '合成推拿泰式房', reason: expect.stringContaining('房号 U303 在「合成推拿中式房」里也写了') });

    const rooms = await ctx.sql<{ code: string; floor: string; category: string; roomKind: string; capacity: number | null }[]>`
      SELECT s.code, f.code AS floor, c.name AS category, s.room_kind, s.capacity
      FROM spaces s JOIN floors f ON f.id = s.floor_id JOIN room_categories c ON c.id = s.room_category_id
      WHERE s.code LIKE 'U3%' OR s.code LIKE 'Y%' ORDER BY s.code`;
    expect(Object.fromEntries(rooms.map((x) => [x.code, [x.floor, x.category, x.roomKind, x.capacity]]))).toEqual({
      U301: ['L3', '合成推拿中式房', '单人间', 1],
      U302: ['L3', '合成推拿中式房', '单人间', 1],
      U303: ['L3', '合成推拿中式房', '单人间', 1],
      U305: ['L3', '合成推拿泰式房', '双人间', 2],
      U306: ['L3', '合成推拿中式房', '大房间', null],
      // 情侣房没写几人间：新的按双人间记（店主 2026-12-11：房卡都要写几人间，RF36）；已经填了 3 人的不改
      U308: ['L3', '合成推拿情侣房', '双人间', 2],
      U309: ['L3', '合成推拿情侣房', '', 3],
      // 床位号 Y201 的 2 是第几排：照已有的床放在 L3，不按号放到 L2
      Y102: ['L3', '合成休息大厅', '', null],
      Y103: ['L3', '合成休息大厅', '', null],
      Y201: ['L3', '合成休息大厅', '', null],
      Y202: ['L3', '合成休息大厅', '', null],
      YB01: ['L3', '合成休息大厅', '', null],
    });
    const types = await ctx.sql<{ name: string; groupName: string; area: string; crmModule: string }[]>`
      SELECT name, group_name, area, crm_module FROM room_categories WHERE name LIKE '合成推拿%' ORDER BY name`;
    expect(types.map((t) => [t.name, t.groupName, t.area, t.crmModule])).toEqual([
      ['合成推拿中式房', '合成推拿房', '合成推拿区', '房态中心'],
      ['合成推拿情侣房', '合成推拿房', '合成推拿区', '房态中心'],
      ['合成推拿泰式房', '合成推拿房', '合成推拿区', '休闲娱乐'],
    ]);
  });

  it('以新表为准导了房间价格以后，接着只导娱乐价格：草稿照旧记着以新表为准（切换生效照样停用表里没有的）；只追加的不记', async () => {
    const importSheet = async (sheet: 'room' | 'entertainment', rows: (string | number | null)[][], mode?: 'append') => {
      const body = { fileName: `${sheet}.xlsx`, xlsxBase64: buildWorkbook([priceSheet(sheet === 'room' ? '房间价格' : '娱乐价格', rows)]).toString('base64'), sheet, ...(mode ? { mode } : {}) };
      const p = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', body)).body;
      const imp = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, previewDigest: p.digest, opKey: randomUUID() });
      expect(imp.status, JSON.stringify(imp.body)).toBe(201);
      return imp.body;
    };
    const ent = (name: string) => [['合成门店'], ['类型', '数量', '价格', '备注'], [name, 1, '39/2h', '加钟/19.9']];
    const rooms = await importSheet('room', [
      ['房型', '总数', '收费参考', null, '备注', null],
      ['合成按摩房', '5间', '299/2H起开', '超时199/H', 'N301-N306', null],
    ]);
    expect(rooms.replaceRooms).toBe(true);
    // 接着在同一份草稿上只导娱乐价格（以新表为准）：房间价格照草稿带过来，记法也带过来
    expect((await importSheet('entertainment', ent('合成飞镖'))).replaceRooms).toBe(true);
    // 只追加：同样照草稿带过来
    expect((await importSheet('entertainment', ent('合成射箭'), 'append')).replaceRooms).toBe(true);
    // 没有草稿时只导娱乐价格：房间价格照生效中的带过来，不算以新表为准
    const [draft] = await ctx.sql<{ id: number }[]>`SELECT id FROM price_catalog_sets WHERE status = 'draft'`;
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/discard', { draftId: Number(draft!.id), opKey: randomUUID() })).status).toBe(200);
    const only = await importSheet('entertainment', ent('合成飞镖'));
    expect(only.replaceRooms).toBe(false);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/discard', { draftId: only.id, opKey: randomUUID() })).status).toBe(200);
  });
});

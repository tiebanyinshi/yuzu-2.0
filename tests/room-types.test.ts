// 房型与房间的导入写入（room-types.ts 的 applyRoomTypeImport）。第 4 批（店主 2026-12-15 FJ25）起文件只有《房间与房价》（一行一个房型），
// 八列的房型台账、《房间列表》不再收（拒绝与旧请求的查回在 tests/space-import.test.ts），原来用它们核对的写入规矩照旧，这里换成《房间与房价》：
//   · 预览：新 / 旧房型、每间房的状态（新 / 已有 / 换房型）、逐行问题、楼层按房号推、台位不归房型；导出再预览不丢不重；
//   · 覆盖（更新 / 新建 / 未变）、新房型逐个确认、操作编号重提、跳过有问题的行、切店重提与请求摘要（基线 #332）；
//   · 以新表为准（二次确认的条数、占用拦截、删掉——店主 2026-12-12 起从停用改成删掉，删除本身见 tests/space-delete.test.ts）；
//   · 房态中心按直接指定的房型分组；新房间的业态（店主 2026-12-15 需求 3）。
// 《房间与房价》自己的几列（大类、板块、种类、收费、客房）在 tests/room-price-sheet.test.ts。文件内容是合成样例。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomTypeImportRecord, RoomTypePreview } from '../src/shared/room-types';
import type { SpaceImportPreview, SpaceImportResult } from '../src/shared/space-import';
import { readSheet } from '../src/server/lib/sheet-read';
import { hashRequest } from '../src/server/lib/idempotency';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

const HEADER = ['房型', '大类', '板块', '种类', '房间号', '几人间', '收费方式', '收费标准', '套餐', '能挂开瓶费', '备注'];
const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** 一行一个房型：没写的列空着 */
const csvOf = (lines: Record<string, string>[]) => [HEADER.join(','), ...lines.map((l) => HEADER.map((h) => quote(l[h] ?? '')).join(','))].join('\r\n');
const download = async (url: string) => {
  const res = await ctx.app.inject({ method: 'GET', url, headers: { cookie: ctx.owner } });
  expect(res.statusCode).toBe(200);
  return res.rawPayload;
};
const preview = async (file: { csv?: string; xlsxBase64?: string }, cookie = ctx.owner) => {
  const r = await api<SpaceImportPreview>(ctx.app, cookie, 'POST', '/api/admin/spaces/import/preview', { fileName: 'rt.csv', ...file });
  if (r.status === 200) expect(r.body.kind).toBe('prices');
  return { status: r.status, body: (r.body as Extract<SpaceImportPreview, { kind: 'prices' }>).rooms as RoomTypePreview };
};
const write = (csv: string, body: Record<string, unknown> = {}, clientKey = randomUUID()) =>
  api<SpaceImportResult>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/room-types/imports', {
    fileName: 'rt.csv',
    csv,
    mode: 'overlay',
    confirmNew: [],
    clientKey,
    ...body,
  });
const errorOf = (body: unknown) => (body as { error: { code: string; message: string } }).error;
const board = async () => (await api<RoomCenterBoard>(ctx.app, ctx.owner, 'GET', '/api/room-center')).body;
const roomsOf = async (name: string) => {
  const b = await board();
  const c = b.categories.find((x) => x.name === name);
  return c ? b.rooms.filter((r) => r.categoryKey === c.key).map((r) => r.code) : [];
};
const TOULIAO = { 房型: '头疗房', 房间号: '单人间：S310—S311（2间）\n双人间：S312—S318（6间）' };

test('《房间与房价》：预览', async ({ step }) => {
  await step('新房型、8 间新房间、楼层按房号推；几人间照房间号里写的', async () => {
    const r = await preview({ csv: csvOf([TOULIAO]) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues).toEqual([]);
    const row = r.body.rows[0]!;
    expect(row).toMatchObject({ name: '头疗房', total: 8, isNew: true });
    expect(row.rooms.map((x) => [x.code, x.label])).toEqual([['S310', '单人间'], ['S311', '单人间'], ...['S312', 'S313', 'S315', 'S316', 'S317', 'S318'].map((c) => [c, '双人间'])]);
    expect(row.rooms.every((x) => x.state === 'new' && x.floor === 'L3')).toBe(true);
    expect(r.body.summary).toMatchObject({ types: 1, newTypes: 1, rooms: 8, newRooms: 8 });
  });
  await step('已有房型标「旧」；逐行问题定位到行；没有权限的拒绝', async () => {
    const csv = csvOf([
      { 房型: 'SPA 房', 房间号: 'S301—S302' },
      { 房型: '足浴房', 房间号: 'F301、S302' },
    ]);
    const r = await preview({ csv });
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x) => [x.name, x.isNew])).toEqual([
      ['SPA 房', false],
      ['足浴房', false],
    ]);
    expect(r.body.issues).toEqual([{ row: 3, message: '房号 S302 与第 2 行（SPA 房）重复' }]);
    expect((await preview({ csv }, ctx.clerk)).status).toBe(403);
  });
  await step('台位不归房型（店主 2026-12-10：一种业态只能是房间或台位）：文件里有台位的房号，那一行报问题', async () => {
    const floor = (await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`)[0]!.id;
    await ctx.sql`
      INSERT INTO spaces (code, floor_id, business_type, capacity, display_name)
      VALUES ('T398', ${floor}, '台球', 1, '台球 98'), ('T399', ${floor}, '台球', 1, '台球 99')`;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-categories/table-types', { types: ['台球'] })).status).toBe(200);
    try {
      const r = await preview({ csv: csvOf([{ 房型: '台球房', 房间号: 'T398—T399' }]) });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.issues).toContainEqual({ row: 2, message: expect.stringContaining('T398、T399 是台位') });
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-categories/table-types', { types: [] })).status).toBe(200);
      await ctx.sql`UPDATE spaces SET active = false WHERE code IN ('T398', 'T399')`;
    }
  });
  await step('已有的房间：同房型「已有」、别的房型「换房型」；导出《房间与房价》再预览，房号不丢不重、都是「已有」', async () => {
    const floor = (await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`)[0]!.id;
    await ctx.sql`
      INSERT INTO spaces (code, floor_id, business_type, capacity, display_name)
      VALUES ('S501', ${floor}, 'SPA', 1, 'S501'), ('S502', ${floor}, 'SPA', 2, 'S502'), ('S503', ${floor}, 'SPA', 2, 'S503'), ('F501', ${floor}, '足浴', 4, 'F501')`;
    const r = await preview({ csv: csvOf([{ 房型: 'SPA 房', 房间号: 'S501、F501' }]) });
    expect(r.body.rows[0]!.rooms.map((x) => [x.code, x.state, x.currentType])).toEqual([
      ['S501', 'same', 'SPA 房'],
      ['F501', 'moved', '足浴房'],
    ]);

    const exported = await download('/api/admin/room-categories/price-sheet');
    const again = await preview({ xlsxBase64: exported.toString('base64') });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.issues).toEqual([]);
    const rooms = again.body.rows.flatMap((x) => x.rooms);
    expect(new Set(rooms.map((x) => x.code)).size).toBe(rooms.length);
    expect(rooms.every((x) => x.state === 'same')).toBe(true);
    expect(rooms.map((x) => x.code)).toEqual(expect.arrayContaining(['S501', 'S502', 'S503', 'F501']));
    expect(again.body.rows.every((x) => !x.isNew)).toBe(true);
  });
});

describe('《房间与房价》：写入', () => {
  const tpl = csvOf([TOULIAO]);
  test('新增确认、差异更新与整表覆盖', async ({ step }) => {
    await step('覆盖：新房型没确认不建；确认后建房型与 8 间房，房态中心按直接指定的房型分组；同一编号重提不再写；再导一次是「未变」', async () => {
      const none = await write(tpl);
      expect(none.status).toBe(422);
      expect(errorOf(none.body).code).toBe('IMPORT_NOTHING_NEW');

      const key = randomUUID();
      const r = await write(tpl, { confirmNew: ['头疗房'] }, key);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.import).toMatchObject({ mode: 'overlay', typeCount: 1, createdTypes: 1, createdRooms: 8, createdByName: expect.any(String) });
      const [cat] = await ctx.sql<{ id: number; source: string; groupName: string }[]>`
      SELECT id, source, group_name FROM room_categories WHERE name = '头疗房'`;
      expect(cat).toMatchObject({ source: 'service', groupName: '' });
      const rooms = await ctx.sql<{ code: string; businessType: string; capacity: number; roomKind: string }[]>`
      SELECT code, business_type, capacity, room_kind FROM spaces WHERE room_category_id = ${cat!.id} ORDER BY code`;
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
      const exported = readSheet({ xlsxBase64: (await download('/api/admin/room-categories/price-sheet')).toString('base64') });
      const row = exported.rows.find((x) => x.cells[0] === '头疗房')!.cells;
      expect(row[4]).toBe('单人间：S310、S311（2间）\n双人间：S312、S313、S315—S318（6间）');
    });
    await step('覆盖：有变化的更新、新房型没确认的跳过且不挡别的行；预览写明「更新 / 新建 / 未变」', async () => {
      const lines = (tea: string) =>
        csvOf([
          { 房型: '头疗房', 房间号: '单人间：S310—S311（2间）\n双人间：S312—S318、S320（7间）', 备注: '改价' },
          { 房型: '茶室房', 房间号: tea },
        ]);
      // Z 开头的房号推不出楼层（没有 L5）：先把楼层建好
      const p0 = await preview({ csv: lines('Z501、Z502') });
      expect(p0.body.issues.map((i) => i.message).join()).toContain('推不出楼层');
      const csv = lines('Z301、Z302');
      const p = await preview({ csv });
      expect(p.body.issues).toEqual([]);
      expect(p.body.rows.map((x) => [x.name, x.change])).toEqual([
        ['头疗房', 'updated'],
        ['茶室房', 'new'],
      ]);
      expect(p.body.rows[0]!.changes).toEqual(['其他备注']);
      const r = await write(csv);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.import).toMatchObject({ updatedTypes: 1, createdTypes: 0, createdRooms: 1, skippedTypes: ['茶室房'] });
      expect(await roomsOf('头疗房')).toContain('S320');
      expect((await ctx.sql`SELECT 1 FROM spaces WHERE code IN ('Z301', 'Z302')`).length).toBe(0);
      expect((await ctx.sql`SELECT 1 FROM room_categories WHERE name = '茶室房'`).length).toBe(0);
    });
    await step('以新表为准：确认的条数对不上拒绝；有人用着的房间拦下并列出房型；处理后删掉文件里没有的房型与房间（停用并记删除），客房、大厅类不动', async () => {
      const csv = tpl;
      const p = (await preview({ csv })).body;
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
      const busy = (await preview({ csv })).body;
      expect(busy.replace.blockers).toEqual([{ type: 'SPA 房', rooms: ['S501'] }]);
      const count = { types: busy.replace.types, rooms: busy.replace.rooms };
      const blocked = await write(csv, { mode: 'replace', replaceCount: count });
      expect(blocked.status).toBe(409);
      expect(errorOf(blocked.body)).toMatchObject({ code: 'ROOM_TYPES_IN_USE', message: expect.stringContaining('SPA 房（S501）') });
      await ctx.sql`UPDATE wormhole_stays SET status = 'closed', closed_at = now(), closed_by = ${ctx.ownerId} WHERE space_id = ${s501!.id}`;

      const stale = await write(csv, { mode: 'replace', replaceCount: { types: count.types + 1, rooms: count.rooms } });
      expect(stale.status).toBe(409);
      expect(errorOf(stale.body).code).toBe('REPLACE_STALE');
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
});

// 2026-12-08 店主：预览有问题的行时勾了新房型找不到保存。「覆盖房型」可以跳过有问题的行、先写其余的；整份的问题与「以新表为准」照旧拦
describe('《房间与房价》：跳过有问题的行（覆盖）', () => {
  it('不跳过整份拒绝；跳过时只写没问题的行、导入记录写明跳过了哪一行；以新表为准不能跳过；只有表头的跳过也拦', async () => {
    const csv = csvOf([
      { 房型: '跳过甲房', 房间号: 'S330、S331', 几人间: '单人间' },
      { 房型: '跳过乙房', 房间号: 'S332、S333', 几人间: '一个半' },
      { 房型: '跳过丙房', 房间号: 'S331' },
    ]);
    const p = await preview({ csv });
    expect(p.body.issues.map((i) => i.row).sort()).toEqual([3, 4]);
    const confirmNew = ['跳过甲房', '跳过乙房', '跳过丙房'];

    const whole = await write(csv, { confirmNew });
    expect(whole.status).toBe(422);
    expect(errorOf(whole.body).code).toBe('IMPORT_INVALID');

    const replace = await write(csv, { confirmNew, mode: 'replace', replaceCount: p.body.replace, skipInvalid: true });
    expect(replace.status).toBe(400);

    const r = await write(csv, { confirmNew, skipInvalid: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ createdTypes: 1, createdRooms: 2, skippedTypes: ['第 3 行「跳过乙房」（有问题，没写）', '第 4 行「跳过丙房」（有问题，没写）'] });
    expect((await ctx.sql<{ name: string }[]>`SELECT name FROM room_categories WHERE name LIKE '跳过%' ORDER BY name`).map((x) => x.name)).toEqual(['跳过甲房']);
    expect((await ctx.sql<{ code: string }[]>`SELECT code FROM spaces WHERE code IN ('S330', 'S331', 'S332', 'S333') ORDER BY code`).map((x) => x.code)).toEqual(['S330', 'S331']);

    const onlyBad = await write(csvOf([{ 房型: '跳过乙房', 房间号: 'S332、S333', 几人间: '一个半' }]), { confirmNew, skipInvalid: true });
    expect(errorOf(onlyBad.body).code).toBe('IMPORT_NOTHING_NEW');
    const headerOnly = await write(HEADER.join(','), { confirmNew: ['跳过丁房'], skipInvalid: true });
    expect(errorOf(headerOnly.body).code).toBe('IMPORT_INVALID');
  });
});

// 重点观察：切店后房型导入重提写进另一家店、skipInvalid 默认值进请求摘要；到期 2027-03-09；
// 来源 Issue #332 room-type-import-wrong-store-on-retry、room-type-import-skip-invalid-default-false-request-hash
test('《房间与房价》：切店重提与请求摘要（基线 #332）', async ({ step }) => {
  await step('提交时的门店与当前门店对不上拒绝（STORE_MISMATCH），什么都不写；同一家店照常', async () => {
    const csv = csvOf([{ 房型: '切店房', 房间号: 'S340' }]);
    const wrong = await write(csv, { confirmNew: ['切店房'], storeId: 999 });
    expect(wrong.status).toBe(409);
    expect(errorOf(wrong.body).code).toBe('STORE_MISMATCH');
    expect(await ctx.sql`SELECT id FROM room_categories WHERE name = '切店房'`).toHaveLength(0);
    const ok = await write(csv, { confirmNew: ['切店房'], storeId: 1 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });
  await step('skipInvalid 取默认值不进摘要：加它之前、之后记下的「结果待确认」原样重提都认得出；换了内容照旧拒绝', async () => {
    const csv = csvOf([{ 房型: '摘要房', 房间号: 'S341' }]);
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

// 放在最后：会多建几个房型，前面「以新表为准」按条数核对
describe('《房间与房价》：新房间的业态（店主 2026-12-15 需求 3）', () => {
  it('房型名带电竞的：这个房型里以前导错成「休息大厅」的房间不往下传，新房间的业态照房型名；普通的照这个房型已有的房间', async () => {
    const first = await write(csvOf([{ 房型: '大厅电竞', 房间号: 'E391—E392' }]), { confirmNew: ['大厅电竞'] });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    // 以前导错的：房间的业态成了休息大厅
    await ctx.sql`UPDATE spaces SET business_type = '休息大厅' WHERE code IN ('E391', 'E392')`;
    const r = await write(
      csvOf([
        { 房型: '大厅电竞', 房间号: 'E391—E393' },
        { 房型: '头疗房', 房间号: '单人间：S310—S311（2间）\n双人间：S312—S319（7间）' },
      ]),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const rows = await ctx.sql<{ code: string; businessType: string }[]>`SELECT code, business_type FROM spaces WHERE code IN ('E391', 'E393', 'S319') ORDER BY code`;
    expect(rows.map((x) => [x.code, x.businessType])).toEqual([
      ['E391', '休息大厅'],
      ['E393', '大厅电竞'],
      ['S319', '头疗'],
    ]);
  });
});

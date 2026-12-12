// 价目表「房间价格」切换生效：休息大厅按表里的排分区、客房按表建客房房间（店主 2026-12-12：「为什么客房间数对不上，而且为什么没有按照我导入的表格导入并覆盖，
// 还有休息大厅床位我的表格信息也是有分区的（即第几排），这里也没有显示」；docs/CRM_ROOM_FLOW.md 第 39 节，PENDING_DECISIONS RF46、RF47）。
// 读表的几条用店主《各房间类型及价格》里休息大厅、客房两行的原文；切换生效那条是合成样例。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PriceActivateResult, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { RoomTypeSyncResult } from '../src/shared/room-types';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { roomCodesNoFour } from '../src/server/modules/price-catalog/parse';
import { cnNumber, hallRowsOf, hotelPlanOf, syncHallZonesFromCatalog, syncHotelRoomsFromCatalog } from '../src/server/modules/room-catalog-sync';
import { seatsOfNote, syncDiningRoomsFromCatalog } from '../src/server/modules/dining-catalog-sync';
import { api, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 5, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx?.close());

/** 店主表里休息大厅那一行的房间备注（原文） */
const HALL_NOTE =
  '共8排（每排无尾号为4编号）\n以客人动线排为：\nL101～L109（8张）\nL201～L212（11张）\nL301～L313（12张）\nL501～L511（10张）\nL601～L616（14张）\nL701～L709（8张）\nL801～L821（19张）\nL901～L921（19张）';

describe('读表：第几排、客房的房型与房价', () => {
  it('排数写成中文', () => {
    expect([1, 4, 9, 10, 12, 20, 21].map(cnNumber)).toEqual(['一', '四', '九', '十', '十二', '二十', '二十一']);
  });

  it('休息大厅：一行一排，照写的先后是第一排……第八排（L5 开头那一行是第四排）；说明的两行不算；101 张都分到', () => {
    const beds = roomCodesNoFour(HALL_NOTE);
    expect(beds).toHaveLength(101);
    const rows = hallRowsOf(HALL_NOTE, beds);
    expect(rows.map((r) => [r.zone, r.codes.length, r.codes[0]])).toEqual([
      ['第一排', 8, 'L101'],
      ['第二排', 11, 'L201'],
      ['第三排', 12, 'L301'],
      ['第四排', 10, 'L501'],
      ['第五排', 14, 'L601'],
      ['第六排', 8, 'L701'],
      ['第七排', 19, 'L801'],
      ['第八排', 19, 'L901'],
    ]);
    expect(rows.flatMap((r) => r.codes)).toEqual(beds);
  });

  it('那一行自己写了名字的用它的名字；只写了床位号的按字母加第一位数字分排；只有一排的不分', () => {
    expect(hallRowsOf('A区：Y101-Y102\n第二排：Y201\nY301', ['Y101', 'Y102', 'Y201', 'Y301']).map((r) => [r.zone, r.codes])).toEqual([
      ['A区', ['Y101', 'Y102']],
      ['第二排', ['Y201']],
      ['第三排', ['Y301']],
    ]);
    // 床位号不是这一行的（价目表去掉了的）不算
    expect(hallRowsOf('Y101-Y103\nY201', ['Y101', 'Y102', 'Y201']).map((r) => r.codes)).toEqual([['Y101', 'Y102'], ['Y201']]);
    expect(hallRowsOf('', ['Y101', 'Y102', 'Y201']).map((r) => [r.zone, r.codes])).toEqual([
      ['第一排', ['Y101', 'Y102']],
      ['第二排', ['Y201']],
    ]);
    expect(hallRowsOf('共2张', ['Y101', 'Y102'])).toEqual([]);
  });

  it('客房：「大房间：G301」「小房间：G302-G308」是房型，每晚房价按同名的那一档（699 / 599）；没写名字的归这一行的名字、按最低的过夜价', () => {
    const variants = [
      { label: '小房间 过夜', priceCents: 59900, minutes: null, unit: '晚' },
      { label: '大房间 过夜', priceCents: 69900, minutes: null, unit: '晚' },
      { label: '小房间 3小时', priceCents: 39900, minutes: 180, unit: '' },
    ];
    const note = '大房间：G301\n小房间：G302-G308 （不带尾号为4）';
    const plan = hotelPlanOf({ name: '客房', roomNumbers: roomCodesNoFour(note), roomNote: note, note: '', variants, priceCents: 59900 });
    expect(plan.rooms.map((r) => `${r.code}${r.label}`)).toEqual(['G301大房间', 'G302小房间', 'G303小房间', 'G305小房间', 'G306小房间', 'G307小房间', 'G308小房间']);
    expect([...plan.prices]).toEqual([
      ['大房间', 69900],
      ['小房间', 59900],
    ]);
    const bare = hotelPlanOf({ name: '客房', roomNumbers: ['G301', 'G302'], roomNote: 'G301-G302', note: '', variants, priceCents: 59900 });
    expect(bare.rooms.map((r) => r.label)).toEqual(['客房', '客房']);
    expect([...bare.prices]).toEqual([['客房', 59900]]);
  });
});

describe('切换生效：休息大厅按排分区、客房按表建（以新表为准）', () => {
  const actor = { actor: { id: 0, username: 'owner', displayName: '测试店主', role: 'owner' as const, duties: [], mustChangePassword: false } };
  const deps = () => ({ sql: ctx.sql, config: ctx.config });
  const blank = (): RoomTypeSyncResult => ({ types: [], createdTypes: [], reactivatedTypes: [], groupedTypes: [], createdRooms: [], movedRooms: [], removedRooms: [], blocked: [], noRooms: [] });
  const zoneOf = async () =>
    Object.fromEntries(
      (
        await ctx.sql<{ code: string; zone: string | null }[]>`
          SELECT coalesce(s.bed_no, s.code) AS code, z.name AS zone FROM spaces s LEFT JOIN hall_zones z ON z.id = s.hall_zone_id
          WHERE s.business_type = '合成休息大厅' AND s.active ORDER BY 1`
      ).map((r) => [r.code, r.zone]),
    );
  const hotel = async () =>
    Object.fromEntries(
      (
        await ctx.sql<{ roomNo: string; active: boolean; type: string; price: number; space: string | null; spaceActive: boolean | null }[]>`
          SELECT r.room_no, r.active, t.name AS type, t.price, s.code AS space, s.active AS space_active
          FROM rooms r JOIN room_types t ON t.id = r.room_type_id LEFT JOIN spaces s ON s.id = r.space_id ORDER BY r.room_no`
      ).map((r) => [r.roomNo, [r.active, r.type, r.price, r.space, r.spaceActive]]),
    );

  it('分区：新建第一排、第二排，床位照表放（原来在别的分区的改过来）；客房：建 Q301–Q303 挂上同号的空间、房型按名字（小房间改成表里的房价），停用表里没有的客房与空间（有人住的不停）；再做一遍不写', async () => {
    actor.actor.id = ctx.ownerId;
    const [l3] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`;
    // 休息大厅：已有的床 YB01（床位号 Y101）在「旧分区」里
    const [hall] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, business_types, sort_order, created_by, updated_by)
      VALUES ('合成休息大厅', 'hall', ${['合成休息大厅']}::text[], 900, ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
    const [old] = await ctx.sql<{ id: number }[]>`INSERT INTO hall_zones (name, sort_order) VALUES ('旧分区', 5) RETURNING id`;
    await ctx.sql`
      INSERT INTO spaces (code, floor_id, business_type, display_name, room_category_id, bed_no, hall_zone_id, created_by)
      VALUES ('YB01', ${l3!.id}, '合成休息大厅', 'YB01', ${hall!.id}, 'Y101', ${old!.id}, ${ctx.ownerId})`;
    // 客房：原来的房型「合成标间」「小房间」（500 元），W901、W903 是挂着空间的客房，W902 只有空间；W903 有人住
    const typeId: Record<string, number> = {};
    for (const [name, price] of [
      ['合成标间', 30000],
      ['小房间', 50000],
    ] as const) {
      const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name, kind: 'daily', price });
      expect(t.status, JSON.stringify(t.body)).toBe(200);
      typeId[name] = t.body.types.find((x: { name: string }) => x.name === name).id;
    }
    const spaceId: Record<string, number> = {};
    for (const code of ['W901', 'W902', 'W903']) {
      const [s] = await ctx.sql<{ id: number }[]>`
        INSERT INTO spaces (code, floor_id, business_type, display_name, created_by) VALUES (${code}, ${l3!.id}, '客房', ${code}, ${ctx.ownerId}) RETURNING id`;
      spaceId[code] = Number(s!.id);
    }
    for (const code of ['W901', 'W903']) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo: code, floor: '3', roomTypeId: typeId['合成标间'], spaceId: spaceId[code] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const [w903] = await ctx.sql<{ id: number }[]>`SELECT id FROM rooms WHERE room_no = 'W903'`;
    const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'Q001', zone: 'male' }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const stay = await api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), guests: 1, roomId: Number(w903!.id), expectedRate: 30000, tagCode: 'Q001' });
    expect(stay.status, JSON.stringify(stay.body)).toBe(200);

    const sheet = priceSheet('房间价格', [
      ['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注'],
      ['合成休息大厅', '5间', '不收费', '不收费', '合成休息大厅', '房态中心', '共2排\n以客人动线排为：\nY101～Y102（2张）\nY201～Y203（3张）', '无'],
      ['客房', '3间', '小房间 599/晚\n大房间 699/晚', '399/3小时\n499/3小时', '客房', '房态中心', '大房间：Q301\n小房间：Q302-Q303', '无'],
    ]);
    const body = { fileName: 'rooms.xlsx', xlsxBase64: buildWorkbook([sheet]).toString('base64'), sheet: 'room' };
    const p = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', body)).body;
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    const imp = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, previewDigest: p.digest, opKey: randomUUID() });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    expect(imp.body.replaceRooms).toBe(true);
    const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: imp.body.id, opKey: randomUUID(), countReason: '用例：分区与客房' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const r = act.body.rooms!;

    // 分区：表里的两排新建，五张床都放进去（YB01 从「旧分区」改过来）
    expect(r.hallZones).toEqual({ created: ['第一排', '第二排'], beds: 5 });
    expect(await zoneOf()).toEqual({ Y101: '第一排', Y102: '第一排', Y201: '第二排', Y202: '第二排', Y203: '第二排' });

    // 客房：新建三间，大房间是新房型（699），小房间改成表里的 599；W901 连同空间、W902 的空间停用；W903 有人住，不停、写明
    expect(r.hotel?.created.sort()).toEqual(['Q301', 'Q302', 'Q303']);
    expect(r.hotel?.removed.sort()).toEqual(['W901', 'W902']);
    expect(r.hotel?.types).toEqual([expect.stringContaining('新建 大房间'), expect.stringContaining('改房价 小房间')]);
    expect(r.blocked).toContainEqual({ name: '客房', reason: expect.stringContaining('W903 不在表里，但有人住') });
    expect(await hotel()).toEqual({
      Q301: [true, '大房间', 69900, 'Q301', true],
      Q302: [true, '小房间', 59900, 'Q302', true],
      Q303: [true, '小房间', 59900, 'Q303', true],
      // W901 停用、取消挂接（挂着客房的空间不能停用；原来留着挂在停用的空间上，check「客房房间与空间台账挂接一致」不过）
      W901: [false, '合成标间', 30000, null, null],
      W903: [true, '合成标间', 30000, 'W903', true],
    });
    expect((await ctx.sql`SELECT active FROM spaces WHERE code = 'W902'`)[0]!.active).toBe(false);
    expect((await ctx.sql`SELECT active FROM spaces WHERE code = 'W901'`)[0]!.active).toBe(false);
    // 重点观察：价目表以新表为准停用客房空间后挂接仍一致（cli.js check）；到期 2027-02-10；来源 demo v8.4.115 升级被拦（2026-12-12）
    const { spaceChecks } = await import('../src/server/modules/spaces');
    expect((await spaceChecks(ctx.sql)).filter((c) => !c.ok)).toEqual([]);
    // 房态（客房）只剩表里的三间与有人住的 W903
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/rooms')).body as { rooms: { roomNo: string }[] };
    expect(board.rooms.map((x) => x.roomNo).sort()).toEqual(['Q301', 'Q302', 'Q303', 'W903']);

    // 再做一遍：都已经一样，什么都不写
    const audits = (await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE target_id = 'catalog'`)[0]!.n;
    const again = blank();
    await syncHallZonesFromCatalog(deps(), actor, again);
    await syncHotelRoomsFromCatalog(deps(), actor, again);
    expect(again.hallZones).toEqual({ created: [], beds: 0 });
    expect(again.hotel).toEqual({ created: [], updated: [], removed: [], types: [] });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE target_id = 'catalog'`)[0]!.n).toBe(audits);

    // 只追加的：已经分了区的床不动，只放还没分区的
    await ctx.sql`UPDATE price_catalog_sets SET replace_rooms = false WHERE status = 'active'`;
    await ctx.sql`UPDATE spaces SET hall_zone_id = ${old!.id} WHERE code = 'Y201'`;
    await ctx.sql`UPDATE spaces SET hall_zone_id = NULL WHERE code = 'Y202'`;
    const append = blank();
    await syncHallZonesFromCatalog(deps(), actor, append);
    expect(append.hallZones).toEqual({ created: [], beds: 1 });
    expect(await zoneOf()).toMatchObject({ Y201: '旧分区', Y202: '第二排' });
  });
});

// 店主 2026-12-12「为什么表格里的餐包没有给创建导入的时候……或者餐包的信息可以加在餐饮这个区域」（docs/CRM_ROOM_FLOW.md 第 40 节，RF49）：
// 原来按房态页的房间建，备注写在 4 楼、系统里没有 4 楼时整行不建；现在建在餐饮的桌台上。用店主表里餐饮包房那一行的原文（测试库只有 1–3 楼）。
describe('切换生效：餐饮包房建成餐饮的桌台', () => {
  const actor = { actor: { id: 0, username: 'owner', displayName: '测试店主', role: 'owner' as const, duties: [], mustChangePassword: false } };
  const blank = (): RoomTypeSyncResult => ({ types: [], createdTypes: [], reactivatedTypes: [], groupedTypes: [], createdRooms: [], movedRooms: [], removedRooms: [], blocked: [], noRooms: [] });

  it('座位数取备注里的「均12位」', () => {
    expect(seatsOfNote('2楼：V999、V888 4楼：V777、V666、V555（均12位）')).toBe(12);
    expect(seatsOfNote('均 8 人')).toBe(8);
    expect(seatsOfNote('V999、V888')).toBeNull();
  });

  it('五间建成「餐饮包房」分区的桌台（12 座、挂包房房型、低消 6888），已有的 V555 不改；房态页上原来建的 V999 停用（以新表为准），不再建房态页的房间；再做一遍不写', async () => {
    actor.actor.id = ctx.ownerId;
    const [l2] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L2'`;
    // 原来按房态页建过的 V999（业态「餐饮包房」）、餐饮里已有的桌台 V555
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, display_name, created_by) VALUES ('V999', ${l2!.id}, '餐饮包房', 'V999', ${ctx.ownerId})`;
    await ctx.sql`INSERT INTO dining_tables (name, area, seats, created_by) VALUES ('V555', '旧区', 6, ${ctx.ownerId})`;

    const sheet = priceSheet('房间价格', [
      ['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注'],
      [
        '餐饮包房',
        '5间',
        '688元/位（只限餐饮）\n988元/位（只限餐饮）\n1288元/位（只限餐饮）\n低销：6888元起（含餐饮、酒水、棋牌、茶艺、KTV)，\n次日11：00退房，超出按照588元/小时收费。',
        '或者套餐低消',
        '餐饮包房',
        '房态中心',
        '2楼：V999、V888 4楼：V777、V666、V555（均12位）',
        '开瓶费另收',
      ],
    ]);
    const body = { fileName: 'rooms.xlsx', xlsxBase64: buildWorkbook([sheet]).toString('base64'), sheet: 'room' };
    const p = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', body)).body;
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    const imp = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, previewDigest: p.digest, opKey: randomUUID() });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    expect(imp.body.replaceRooms).toBe(true);
    const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: imp.body.id, opKey: randomUUID(), countReason: '用例：餐饮包房' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const r = act.body.rooms!;

    expect(r.dining).toEqual({ zones: ['餐饮包房'], types: [expect.stringContaining('餐饮包房（低消')], created: ['V999', 'V888', 'V777', 'V666'], kept: ['V555'], removed: ['V999'] });
    // 没有 4 楼也不再拦（原来整行不建）；房态页不建房间
    expect(r.blocked.filter((b) => /餐饮包房/.test(b.name))).toEqual([]);
    expect(r.createdRooms).toEqual([]);
    const tables = await ctx.sql<{ name: string; area: string; seats: number; type: string | null; minSpend: number | null; active: boolean }[]>`
      SELECT t.name, t.area, t.seats, rt.name AS type, rt.min_spend, t.active FROM dining_tables t LEFT JOIN dining_room_types rt ON rt.id = t.room_type_id
      WHERE t.name LIKE 'V%' ORDER BY t.sort_order, t.id`;
    expect(tables.map((t) => [t.name, t.area, t.seats, t.type, t.minSpend === null ? null : Number(t.minSpend), t.active])).toEqual([
      ['V555', '旧区', 6, null, null, true],
      ['V999', '餐饮包房', 12, '餐饮包房', 688800, true],
      ['V888', '餐饮包房', 12, '餐饮包房', 688800, true],
      ['V777', '餐饮包房', 12, '餐饮包房', 688800, true],
      ['V666', '餐饮包房', 12, '餐饮包房', 688800, true],
    ]);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM dining_zones WHERE name = '餐饮包房'`)[0]!.n).toBe(1);
    expect(await ctx.sql`SELECT code, active FROM spaces WHERE code LIKE 'V%' ORDER BY code`).toEqual([{ code: 'V999', active: false }]);
    // 桌台页看得到
    const board = await api<{ tables: { name: string }[] }>(ctx.app, ctx.owner, 'GET', '/api/dining/tables');
    expect(board.status, JSON.stringify(board.body)).toBe(200);
    expect(board.body.tables.map((t) => t.name)).toEqual(expect.arrayContaining(['V999', 'V888', 'V777', 'V666', 'V555']));

    // 再做一遍：都已经在了，什么都不写
    const audits = (await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE target_id = 'catalog'`)[0]!.n;
    const again = blank();
    await syncDiningRoomsFromCatalog({ sql: ctx.sql, config: ctx.config }, actor, again);
    expect(again.dining).toEqual({ zones: [], types: [], created: [], kept: ['V999', 'V888', 'V777', 'V666', 'V555'], removed: [] });
    expect(again.blocked).toEqual([]);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE target_id = 'catalog'`)[0]!.n).toBe(audits);
  });
});

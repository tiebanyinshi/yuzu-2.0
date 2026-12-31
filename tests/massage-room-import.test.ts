// 合成价格表 → 预览、导入、生效 → 实际排房 → 批量登记。逐项限制和大堂例外不能只在页面生效。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { massageWorkbook as workbook, priceSheet } from './price-workbook';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import type { PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { Catalog } from '../src/shared/types';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import { itemFitsRoom } from '../src/shared/room-waits';
import { autoArrange, blankRow } from '../src/client/features/frontline/roomArrangeModel';
import { importSpaces } from './room-kit';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

it('现行表对接、前后端限制一致，错误整批回滚，三位同房一次出单，重提不重复', async () => {
  const file = {
    fileName: '合成.xlsx',
    sheet: 'massage',
    xlsxBase64: workbook([
      ['SPA', '房间'],
      ['大堂按摩', '大堂/房间'],
      ['加项', '房间', '足浴房'],
      ['头疗房', '房间'],
      ['护理', '浴区'],
    ]).toString('base64'),
  };
  const url = '/api/admin/price-catalog';
  const p = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', url + '/import/preview', file);
  expect(p.body.errorCount).toBe(0);
  // MC2：不再从价目表读取「支持房型」列（旧文件跳过并给温和提示）
  expect(p.body.issues.some((i) => i.level === 'warning' && i.field === '支持房型')).toBe(true);
  const draft = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', url + '/import', { ...file, previewDigest: p.body.digest, opKey: randomUUID() });
  expect(draft.status).toBe(201);
  expect(draft.body.entries.find((e) => e.section === '加项')?.massageRoomTypes).toBeUndefined();
  const activate = await api(ctx.app, ctx.owner, 'POST', url + '/activate', { draftId: draft.body.id, countReason: '合成的排房演练', opKey: randomUUID() });
  expect(activate.status, JSON.stringify(activate.body.error)).toBe(200);
  const items = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  const [spa, lobby, _extra, _head, bath] = [0, 1, 2, 3, 4].map((i) => items.find((it) => it.name === '合成康美' + i)!);
  expect(bath!.roomGroupVenueScope).toBe('bath_care');
  const csv = [
    '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
    'L3,S,S301,SPA,3,合成SPA,,S301,',
    'L3,M,M301,按摩,3,合成按摩,,M301,',
    'L3,P,P301,派对房,3,合成轰趴房,,P301,',
  ].join('\r\n');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() })).status).toBe(201);
  // MC2 / MC4：显式配置门店「项目与房间」矩阵（S301 做 SPA+大堂按摩，M301 只做大堂按摩，派对房做大堂按摩）
  let rcAdmin = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
  // 默认种子把「按摩」「头疗」合在「按摩房」下：拆出独立「头疗房」和「中医房」以测试跨房型隔离与二次确认
  const massageCat = rcAdmin.categories.find((c) => c.businessTypes.includes('按摩'))!;
  if (massageCat.businessTypes.includes('头疗')) {
    const upd = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${massageCat.id}`, {
      name: massageCat.name,
      source: massageCat.source,
      businessTypes: massageCat.businessTypes.filter((t) => t !== '头疗'),
      active: true,
      sortOrder: massageCat.sortOrder,
      version: massageCat.version,
    });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    rcAdmin = upd.body;
  }
  if (!rcAdmin.categories.some((c) => c.businessTypes.includes('头疗'))) {
    const mkHead = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '头疗房', source: 'service', businessTypes: ['头疗'], active: true });
    expect(mkHead.status, JSON.stringify(mkHead.body)).toBe(200);
    rcAdmin = mkHead.body;
  }
  if (!rcAdmin.categories.some((c) => c.businessTypes.includes('中医'))) {
    const mkTcm = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '中医房', source: 'service', businessTypes: ['中医'], active: true });
    expect(mkTcm.status, JSON.stringify(mkTcm.body)).toBe(200);
    rcAdmin = mkTcm.body;
  }
  const catId = (bt: string) => rcAdmin.categories.find((c) => c.businessTypes.includes(bt))!.id;
  const matRes = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
    types: [
      { categoryId: catId('SPA'), categories: ['SPA', '大堂按摩'], preferred: ['SPA'] },
      { categoryId: catId('按摩'), categories: ['大堂按摩'], preferred: [] },
      { categoryId: catId('派对房'), categories: ['大堂按摩'], preferred: [] },
    ],
  });
  expect(matRes.status, JSON.stringify(matRes.body)).toBe(200);
  const board = async () => (await api<RoomCenterBoard>(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body.rooms;
  const rooms = await board();
  const s = rooms.find((r) => r.code === 'S301')!,
    m = rooms.find((r) => r.code === 'M301')!;
  expect(itemFitsRoom(spa!, { ...s, spaceId: s.spaceId!, categoryId: catId('SPA') })).toBe(true);
  expect(itemFitsRoom(spa!, { ...m, spaceId: m.spaceId!, categoryId: catId('按摩') })).toBe(false);
  expect(itemFitsRoom(bath!, { ...s, spaceId: s.spaceId!, categoryId: catId('SPA') })).toBe(false);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 4, width: 3, zone: 'female' })).status).toBe(200);
  const tags = ['W001', 'W002', 'W003'];
  for (const tagCode of [...tags, 'W004'])
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] })).status).toBe(201);
  const party = rooms.find((r) => r.code === 'P301')!;
  const partyPath = `/api/room-center/rooms/${party.spaceId}`;
  const local = { ...blankRow('local'), tag: 'W004', itemId: lobby!.id };
  expect(autoArrange([local], { items, rooms: [party], now: Date.now(), defaultMinutes: 60, capacityCheck: true }, { excluded: new Set() }).seats.size).toBe(0);
  const addLocal = () =>
    api(ctx.app, ctx.clerk, 'POST', partyPath + '/register', {
      clientKey: randomUUID(),
      tagCode: 'W004',
      itemId: lobby!.id,
      quantity: 1,
      tier: 'standard',
      start: 'later',
      awaitTech: true,
      callType: 'rotation',
      expectedTotal: 19800,
    });
  expect((await addLocal()).body.error?.code).toBe('PARTY_NOT_OPEN');
  const rows = tags.map((tag, i) => ({ ...blankRow(tag), tag, itemId: i === 0 ? lobby!.id : spa!.id }));
  const plan = autoArrange(rows, { items, rooms, now: Date.now(), defaultMinutes: 60, capacityCheck: true }, { excluded: new Set() });
  expect(tags.map((t) => plan.seats.get(t)?.room.code)).toEqual(['S301', 'S301', 'S301']);
  const body = {
    clientKey: randomUUID(),
    start: 'later',
    rows: rows.map((r) => ({ spaceId: s.spaceId, tagCode: r.tag, itemId: r.itemId, callType: 'rotation', autoRoom: true, awaitTech: true, expectedTotal: 19800 })),
  };
  const submit = (req: unknown) => api(ctx.app, ctx.clerk, 'POST', '/api/room-center/arrange-batch', req);
  const bad = await submit({ ...body, clientKey: randomUUID(), rows: body.rows.map((r, i) => (i === 2 ? { ...r, spaceId: m.spaceId } : r)) });
  expect(bad.body.error?.code, JSON.stringify(bad.body.error)).toBe('ROOM_NOT_FOR_ITEM');
  expect((await board()).every((r) => !r.guests.length)).toBe(true);
  const ok = await submit(body);
  expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
  expect((await submit(body)).status).toBe(200);
  expect(
    (await board())
      .find((r) => r.code === 'S301')!
      .guests.map((g) => g.tagCode)
      .sort(),
  ).toEqual(tags);
  const open = await api(ctx.app, ctx.clerk, 'POST', partyPath + '/usage', { clientKey: randomUUID(), tagCode: 'W004', guests: 1, note: '' });
  expect(open.status, JSON.stringify(open.body.error)).toBe(200);
  const added = await addLocal();
  expect(added.status, JSON.stringify(added.body.error)).toBe(200);
  expect((await board()).find((r) => r.code === 'P301')?.guests.map((g) => g.tagCode)).toEqual(['W004']);
});

it('店主新表导入生效后：大堂项目全非客房通用，康美部手动跨房型须二次确认并留痕，自动排房/无权/客房/浴区均拦截', async () => {
  // 1. 按店主新表 9 大板块（康养/SPA/中医/面护/头疗/足疗/采耳/小项/助浴 + 尾部空编号 70）导入草稿并生效
  const sheet = priceSheet(
    'Sheet1',
    [
      ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
      ['康养', 1, '新表古法中式', 'SPA 按摩 头疗房间', '60min', 380, '', '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['SPA', 4, '新表瑞典舒压', 'SPA 按摩 头疗房间', '70min', 680, 780, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      [null, 10, '新表头疗入静套餐', '头疗房间', '120', 1280, 1480, '', '', '', '', '', '头疗房间'],
      ['中医', 13, '新表十二经络', 'SPA 按摩 头疗房间', '90min', 780, 880, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['面护', 19, '新表法尔曼清洁', 'SPA 按摩 头疗房间', '50min', 780, 980, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['头疗', 34, '新表卡诗洗护', '头疗房间', '40min', 300, 400, '', '', '', '', '', '头疗房间'],
      ['足疗', 39, '新表足部疗愈', '大堂/足浴房间', '40min', 300, 380, '', '', '', '', '', '大堂/足浴房间'],
      [null, 40, '新表伊索足浴', '足浴房间', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
      ['采耳', 42, '新表匠心采耳', '大堂/足浴房间', '45min', 300, 380, '', '', '', '', '', '大堂/足浴房间'],
      ['小项', 49, '新表拔罐刮痧', '按摩房间', '30min', 300, 400, '', '', '', '', '', '按摩房间'],
      [null, 50, '新表古法艾灸', '中医房间', '30min', 300, 400, '', '', '', '', '', '中医房间'],
      ['助浴', 51, '新表经络搓背', '浴区', '45min', 300, '男/女', '', '', '', '', '', '浴区'],
      [null, 70, '', '', '', '', '', '', '', '', '', '', ''],
    ],
    ['A3:A4', 'A8:A9', 'A11:A12'],
  );
  const file = { fileName: '新全品类价目表.xlsx', sheet: 'massage', xlsxBase64: buildWorkbook([sheet]).toString('base64') };
  const url = '/api/admin/price-catalog';
  const preview = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', url + '/import/preview', file);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.errorCount).toBe(0);
  expect(preview.body.warningCount).toBeGreaterThanOrEqual(1);
  const draft = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', url + '/import', { ...file, previewDigest: preview.body.digest, opKey: randomUUID() });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  const act = await api(ctx.app, ctx.owner, 'POST', url + '/activate', { draftId: draft.body.id, countReason: '新表房型验证', opKey: randomUUID() });
  expect(act.status, JSON.stringify(act.body)).toBe(200);

  const items = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  const item = (name: string) => items.find((i) => i.name === name)!;
  const headSpa = item('新表卡诗洗护');
  const footLobby = item('新表足部疗愈');
  const footRoom = item('新表伊索足浴');
  const tcm = item('新表古法艾灸');
  const bath = item('新表经络搓背');
  expect(bath.roomGroupVenueScope).toBe('pool_bath');

  // 2. 准备覆盖全部业态的空间：SPA/按摩/头疗/足浴/中医/休息大厅/客房，并显式配置门店房间矩阵（MC2 / MC4）
  const csv = [
    '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
    'L3,S,S401,SPA,2,验证SPA房,,S401,',
    'L3,M,M401,按摩,2,验证按摩房,,M401,',
    'L3,T,T401,头疗,2,验证头疗房,,T401,',
    'L3,F,F401,足浴,2,验证足浴房,,F401,',
    'L3,Z,Z401,中医,2,验证中医房,,Z401,',
    'L3,L,L401,休息大厅,1,验证大厅床位,,L401,',
    'L3,R,R401,客房,2,验证客房,,R401,',
  ].join('\r\n');
  await importSpaces(ctx, { spaces: csv });
  let rcAdmin = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
  // 默认种子把「按摩」「头疗」合在「按摩房」下：拆出独立「头疗房」和「中医房」以测试跨房型隔离与二次确认
  const massageCat = rcAdmin.categories.find((c) => c.businessTypes.includes('按摩'))!;
  if (massageCat.businessTypes.includes('头疗')) {
    const upd = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${massageCat.id}`, {
      name: massageCat.name,
      source: massageCat.source,
      businessTypes: massageCat.businessTypes.filter((t) => t !== '头疗'),
      active: true,
      sortOrder: massageCat.sortOrder,
      version: massageCat.version,
    });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    rcAdmin = upd.body;
  }
  if (!rcAdmin.categories.some((c) => c.businessTypes.includes('头疗'))) {
    const mkHead = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '头疗房', source: 'service', businessTypes: ['头疗'], active: true });
    expect(mkHead.status, JSON.stringify(mkHead.body)).toBe(200);
    rcAdmin = mkHead.body;
  }
  if (!rcAdmin.categories.some((c) => c.businessTypes.includes('中医'))) {
    const mkTcm = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '中医房', source: 'service', businessTypes: ['中医'], active: true });
    expect(mkTcm.status, JSON.stringify(mkTcm.body)).toBe(200);
    rcAdmin = mkTcm.body;
  }
  const catId = (bt: string) => rcAdmin.categories.find((c) => c.businessTypes.includes(bt))!.id;
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [
          { categoryId: catId('SPA'), categories: ['康养', 'SPA', '中医', '面护', '足疗', '采耳'], preferred: ['SPA'] },
          { categoryId: catId('按摩'), categories: ['康养', 'SPA', '面护', '足疗', '采耳'], preferred: ['康养'] },
          { categoryId: catId('头疗'), categories: ['康养', 'SPA', '中医', '面护', '头疗', '足疗', '采耳'], preferred: ['头疗'] },
          { categoryId: catId('足浴'), categories: ['足疗', '采耳'], preferred: ['足疗'] },
          { categoryId: catId('中医'), categories: ['中医', '小项'], preferred: ['中医'] },
          { categoryId: catId('休息大厅'), categories: ['足疗', '采耳'], preferred: [] },
        ],
      })
    ).status,
  ).toBe(200);

  // 3. 准备康美部员工（拥有 room.arrange，无 technician.dispatch）与宾客手牌
  const kmUser = 'km_override_staff';
  const kmCreate = await api(ctx.app, ctx.owner, 'POST', '/api/staff', {
    username: kmUser,
    displayName: '康美员工甲',
    password: PASSWORD,
    position: 'kangmei.staff',
  });
  expect(kmCreate.status, JSON.stringify(kmCreate.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${kmUser}`;
  const kmCookie = await login(ctx.app, kmUser);

  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 6, width: 3, zone: 'female' })).status).toBe(200);
  for (const tagCode of ['K001', 'K002', 'K003', 'K004', 'K005', 'K006']) {
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] })).status).toBe(201);
  }

  const rooms = (await api<RoomCenterBoard>(ctx.app, ctx.owner, 'GET', '/api/room-center')).body.rooms;
  const byCode = (code: string) => rooms.find((r) => r.code === code)!;
  const [spaR, massageR, headR, footR, tcmR, lobbyR] = ['S401', 'M401', 'T401', 'F401', 'Z401', 'L401'].map(byCode);
  expect(rooms.some((r) => r.code === 'R401')).toBe(false);
  const [hotelSpace] = await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = 'R401' LIMIT 1`;
  const hotelSpaceId = Number(hotelSpace!.id);

  const arrange = (cookie: string, row: Record<string, unknown>) =>
    api(ctx.app, cookie, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      start: 'later',
      rows: [{ callType: 'rotation', awaitTech: true, expectedTotal: 30000, ...row }],
    });

  // 4. 正常情况：未二次确认时，头疗套餐不能排到按摩房；中医项目不能排到按摩房、但能排到中医房
  const blockedNormal = await arrange(kmCookie, { tagCode: 'K001', spaceId: massageR!.spaceId, itemId: headSpa.id });
  expect(blockedNormal.status).toBe(422);
  expect(blockedNormal.body.error?.code).toBe('ROOM_NOT_FOR_ITEM');

  const blockedTcm = await arrange(kmCookie, { tagCode: 'K002', spaceId: massageR!.spaceId, itemId: tcm.id });
  expect(blockedTcm.status).toBe(422);
  expect(blockedTcm.body.error?.code).toBe('ROOM_NOT_FOR_ITEM');

  const okTcm = await arrange(kmCookie, { tagCode: 'K002', spaceId: tcmR!.spaceId, itemId: tcm.id });
  expect(okTcm.status, JSON.stringify(okTcm.body)).toBe(200);

  // 5. 大堂项目（大堂/足浴房间）：所有非客房房间直接支持（无需 override），客房永远禁止
  for (const [tagCode, target] of [
    ['K003', spaR!],
    ['K004', headR!],
    ['K005', lobbyR!],
  ] as const) {
    const res = await arrange(kmCookie, { tagCode, spaceId: target.spaceId, itemId: footLobby.id });
    expect(res.status, `${target.code}: ${JSON.stringify(res.body)}`).toBe(200);
  }
  const lobbyInHotel = await arrange(kmCookie, { tagCode: 'K006', spaceId: hotelSpaceId, itemId: footLobby.id });
  expect(lobbyInHotel.status).toBe(422);
  expect(lobbyInHotel.body.error?.code).toBe('ROOM_NOT_SERVICE');

  // 6. 自动排房禁止跨房型、无 room.arrange 权限（普通前厅）禁止跨房型、客房禁止跨房型、浴区项目禁止进房
  const autoBlocked = await arrange(kmCookie, { tagCode: 'K001', spaceId: massageR!.spaceId, itemId: headSpa.id, autoRoom: true, overrideRoomFit: true });
  expect(autoBlocked.status).toBe(422);
  expect(autoBlocked.body.error?.code).toBe('AUTO_ROOM_NO_OVERRIDE');

  const clerkBlocked = await arrange(ctx.clerk, { tagCode: 'K001', spaceId: massageR!.spaceId, itemId: headSpa.id, overrideRoomFit: true });
  expect(clerkBlocked.status).toBe(403);

  const hotelBlocked = await arrange(kmCookie, { tagCode: 'K001', spaceId: hotelSpaceId, itemId: headSpa.id, overrideRoomFit: true });
  expect(hotelBlocked.status).toBe(422);
  expect(hotelBlocked.body.error?.code).toBe('ROOM_NOT_SERVICE');

  const bathBlocked = await arrange(kmCookie, { tagCode: 'K001', spaceId: massageR!.spaceId, itemId: bath.id, overrideRoomFit: true });
  expect(bathBlocked.status).toBe(422);
  expect(bathBlocked.body.error?.code).toBe('ROOM_NOT_FOR_ITEM');

  // 7. 特殊情况：康美部员工手动二次确认（overrideRoomFit=true, autoRoom=false）把头疗项目硬性安排到按摩房 M401 成功并留痕（expectedScope 直接读门店矩阵允许房型）
  const overridden = await arrange(kmCookie, { tagCode: 'K001', spaceId: massageR!.spaceId, itemId: headSpa.id, overrideRoomFit: true });
  expect(overridden.status, JSON.stringify(overridden.body)).toBe(200);

  const [ev] = await ctx.sql<{ detail: { roomFitOverride?: { itemName: string; expectedScope: string; actualBusinessType: string } } }[]>`
    SELECT detail FROM space_room_events WHERE space_id = ${massageR!.spaceId} AND kind = 'register' ORDER BY id DESC LIMIT 1`;
  expect(ev?.detail.roomFitOverride).toEqual({
    itemName: '新表卡诗洗护',
    expectedScope: '头疗房',
    actualBusinessType: '按摩',
  });

  // 8. 足浴房项目正常安排到足浴房 F401 成功且不误记跨房型覆盖
  const normalFoot = await arrange(kmCookie, { tagCode: 'K006', spaceId: footR!.spaceId, itemId: footRoom.id, expectedTotal: 50000 });
  expect(normalFoot.status, JSON.stringify(normalFoot.body)).toBe(200);
  const [normalEv] = await ctx.sql<{ detail: { roomFitOverride?: unknown } }[]>`
    SELECT detail FROM space_room_events WHERE space_id = ${footR!.spaceId} AND kind = 'register' ORDER BY id DESC LIMIT 1`;
  expect(normalEv?.detail.roomFitOverride).toBeUndefined();
});

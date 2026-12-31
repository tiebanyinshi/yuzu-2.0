// MC2 / MC4 单闸门排房与价目表解耦集成测试（取代原 PR #868 的价目表「支持房型」双向回写测试）：
//   · 全品类价目表导入含旧「支持房型」列时跳过该列并给出温和提示，不再拦截 ROOM_GROUP_UNCONFIRMED；
//   · 切换生效直接按唯一项目分类（item_room_groups）建类归类，绝不改写各店「房间 → 项目与房间」矩阵；
//   · 排房唯一看三层闸门：1) venue_scope !== 'room'（浴区）一律禁入房间；2) 人工单项例外；3) 门店「项目与房间」显式三态矩阵。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { PriceActivateResult, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { Catalog } from '../src/shared/types';
import { api, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

it('MC2/MC4：旧表带「支持房型」温和跳过 → 生效建类归类不回写矩阵 → 房间矩阵显式三态唯一管排房且浴区严禁进房', async () => {
  // 1. 建立初始唯一分类与房间矩阵（仅房厅分类进矩阵）
  for (const name of ['SPA', '面护', '大堂按摩', '包房足浴', 'SPA头疗', '助浴']) {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/item-room-groups', { name })).status).toBe(200);
  }
  const groupsInit = (await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/item-room-groups')).body.groups;
  const gid = (name: string) => groupsInit.find((g) => g.name === name)!.id;

  const catsBefore = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.categories;
  const spaCat = catsBefore.find((c) => c.businessTypes.includes('SPA'))!;
  const footCat = catsBefore.find((c) => c.businessTypes.includes('足浴'))!;
  const massageCat = catsBefore.find((c) => c.businessTypes.includes('按摩'))!;

  // 显式三态矩阵：SPA 房只做 SPA + 面护（面护首选），足浴房只做包房足浴（首选），按摩房不勾 SPA
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [
          { categoryId: spaCat.id, categoryIds: [gid('SPA'), gid('面护')], preferredIds: [gid('面护')] },
          { categoryId: footCat.id, categoryIds: [gid('包房足浴')], preferredIds: [gid('包房足浴')] },
          { categoryId: massageCat.id, categoryIds: [gid('大堂按摩')], preferredIds: [] },
        ],
      })
    ).status,
  ).toBe(200);

  // 2. 上传带旧「支持房型」列与新分类「康养」的价目表：跳过支持房型并给提示，不拦截，切换生效不覆盖矩阵
  const sheet = priceSheet(
    'Sheet1',
    [
      ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
      ['康养', 1, '单闸门古法中式', '', '60min', 380, '', '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['SPA', 2, '单闸门瑞典SPA', '', '70min', 680, 780, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['面护', 3, '单闸门法尔曼面护', '', '50min', 780, 980, '', '', '', '', '', 'SPA 按摩'],
      ['包房足浴', 4, '单闸门伊索足浴', '', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
      ['助浴', 5, '单闸门经络搓背', '', '45min', 300, '男/女', '', '', '', '', '', '浴区'],
    ],
    [],
  );
  const file = { fileName: '单闸门验证表.xlsx', sheet: 'massage', xlsxBase64: buildWorkbook([sheet]).toString('base64') };
  const url = '/api/admin/price-catalog';

  const preview = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', url + '/import/preview', file);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.errorCount).toBe(0);
  expect(preview.body.issues.some((i) => i.level === 'warning' && i.message.includes('支持房型'))).toBe(true);

  const draft = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', url + '/import', {
    ...file,
    previewDigest: preview.body.digest,
    opKey: randomUUID(),
  });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);

  const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', url + '/activate', {
    draftId: draft.body.id,
    countReason: 'MC2/MC4 验证切换生效',
    opKey: randomUUID(),
  });
  expect(act.status, JSON.stringify(act.body)).toBe(200);

  // 新分类「康养」已自动建类并归类；原矩阵原封不动（未被价目表「支持房型」回写！）
  const groupsAfter = (await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/item-room-groups')).body;
  expect(groupsAfter.groups.map((g) => g.name)).toContain('康养');
  const kangyangId = groupsAfter.groups.find((g) => g.name === '康养')!.id;

  const matrixAfter = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
  expect(matrixAfter.itemCategoryIds[String(spaCat.id)]).toEqual(expect.arrayContaining([gid('SPA'), gid('面护')]));
  expect(matrixAfter.itemCategoryIds[String(spaCat.id)]).not.toContain(kangyangId);
  expect(matrixAfter.itemPreferredIds[String(spaCat.id)]).toEqual([gid('面护')]);
  expect(matrixAfter.itemCategoryIds[String(massageCat.id)]).toEqual([gid('大堂按摩')]);

  // 3. 准备房间与手牌，核实排房三层单闸门
  const csv = [
    '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
    'L3,F,F601,足浴,2,验证足浴房,,F601,',
    'L3,S,S601,SPA,2,验证SPA房,,S601,',
    'L3,M,M601,按摩,2,验证按摩房,,M601,',
  ].join('\r\n');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'mc2-rooms.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() })).status).toBe(201);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 4, width: 3, zone: 'female' })).status).toBe(200);
  for (const tagCode of ['S001', 'S002', 'S003', 'S004']) {
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] })).status).toBe(201);
  }

  const rooms = (await api<RoomCenterBoard>(ctx.app, ctx.owner, 'GET', '/api/room-center')).body.rooms;
  const footRoom = rooms.find((r) => r.code === 'F601')!;
  const spaRoom = rooms.find((r) => r.code === 'S601')!;
  const massageRoom = rooms.find((r) => r.code === 'M601')!;
  const catalog = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  const facial = catalog.find((i) => i.name === '单闸门法尔曼面护')!;
  const kangyang = catalog.find((i) => i.name === '单闸门古法中式')!;
  const bath = catalog.find((i) => i.name === '单闸门经络搓背')!;

  const arrange = (tagCode: string, spaceId: number, itemId: number, extra: Record<string, unknown> = {}) =>
    api(ctx.app, ctx.owner, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      start: 'later',
      rows: [{ tagCode, spaceId, itemId, callType: 'rotation', awaitTech: true, expectedTotal: 78000, ...extra }],
    });

  // 新增分类「康养」默认不能进房（MC4：无隐式不限）
  expect((await arrange('S001', massageRoom.spaceId!, kangyang.id)).status).toBe(422);
  // 「面护」在 SPA 房允许、在足浴房禁止
  expect((await arrange('S001', footRoom.spaceId!, facial.id)).status).toBe(422);
  // 浴区「助浴」哪怕带 overrideRoomFit 也严禁进房（MC2）
  expect((await arrange('S001', spaRoom.spaceId!, bath.id, { overrideRoomFit: true })).status).toBe(422);

  // 矩阵把按摩房勾选「康养」后，立即放行排房
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [{ categoryId: massageCat.id, categoryIds: [gid('大堂按摩'), kangyangId], preferredIds: [kangyangId] }],
      })
    ).status,
  ).toBe(200);
  expect((await arrange('S001', massageRoom.spaceId!, kangyang.id)).status).toBe(200);

  // 人工显式单项例外（放行「面护」进足浴房）立即生效，优先级高于矩阵
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/items/${facial.id}/rooms`, { roomCategoryIds: [footCat.id], roomSpaceIds: [] })).status).toBe(200);
  expect((await arrange('S002', footRoom.spaceId!, facial.id)).status).toBe(200);
});

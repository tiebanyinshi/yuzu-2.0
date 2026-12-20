// 重点观察：全品类价目表导入分类存疑确认、切换生效自动同步「按摩项目分类」与「房间 → 项目与房间」（保留首选），
// 以及在房间面板 / 单项单独设 / 改归类后双向回写价目表并实时影响排房；到期 2027-02-19；来源 PR #868
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { updateDraftRoomSyncPlan } from '../src/server/modules/price-catalog/room-sync';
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

it('导入存疑拦截 → 人工确认分类并生效同步「按摩项目分类」与「房间 → 项目与房间」（保留首选）→ 面板放宽/收窄与单项单独设双向生效', async () => {
  // 1. 预先建立部分旧「按摩项目分类」与原有「首选」设置，模拟门店真实存量状态
  for (const name of ['康疗', 'SPA', '面护', '大堂按摩', '足浴包房', 'SPA头疗', '助浴']) {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/item-room-groups', { name })).status).toBe(200);
  }
  const catsBefore = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.categories;
  const spaCat = catsBefore.find((c) => c.businessTypes.includes('SPA'))!;
  const footCat = catsBefore.find((c) => c.businessTypes.includes('足浴'))!;
  const massageCat = catsBefore.find((c) => c.businessTypes.includes('按摩'))!;
  const hallCat = catsBefore.find((c) => c.source === 'hall')!;
  // 预设 SPA 房的首选为「面护」；足浴房只做「足浴包房」
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [
          { categoryId: spaCat.id, categories: ['SPA', '面护'], preferred: ['面护'] },
          { categoryId: footCat.id, categories: ['足浴包房'], preferred: ['足浴包房'] },
        ],
      })
    ).status,
  ).toBe(200);

  // 2. 上传新版表格（含新板块「康养」、SPA 拆分「头疗入静」、足疗拆分「大堂/足浴」与「足浴」、面护、助浴）
  const sheet = priceSheet(
    'Sheet1',
    [
      ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
      ['康养', 1, '同步古法中式', 'SPA 按摩 头疗房间', '60min', 380, '', '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['SPA', 2, '同步瑞典1', 'SPA 按摩 头疗房间', '70min', 680, 780, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      [null, 3, '同步瑞典2', 'SPA 按摩 头疗房间', '70min', 680, 780, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      [null, 4, '同步瑞典3', 'SPA 按摩 头疗房间', '70min', 680, 780, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      [null, 5, '同步瑞典4', 'SPA 按摩 头疗房间', '70min', 680, 780, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      [null, 6, '同步头疗入静', '头疗房间', '120', 1280, 1480, '', '', '', '', '', '头疗房间'],
      ['面护', 7, '同步法尔曼', 'SPA 按摩 头疗房间', '50min', 780, 980, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['足疗', 8, '同步足部疗愈', '大堂/足浴房间', '40min', 300, 380, '', '', '', '', '', '大堂/足浴房间'],
      [null, 9, '同步伊索足浴', '足浴房间', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
      ['助浴', 10, '同步经络搓背', '浴区', '45min', 300, '男/女', '', '', '', '', '', '浴区'],
    ],
    ['A3:A7', 'A9:A10'],
  );
  const file = { fileName: '同步验证表.xlsx', sheet: 'massage', xlsxBase64: buildWorkbook([sheet]).toString('base64') };
  const url = '/api/admin/price-catalog';

  const preview = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', url + '/import/preview', file);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.errorCount).toBe(0);
  expect(preview.body.roomSync).toBeTruthy();
  expect(preview.body.roomSync!.ambiguousCount).toBeGreaterThanOrEqual(4);

  const matchOf = (name: string) => preview.body.roomSync!.items.find((i) => i.name === name)!;
  expect(matchOf('同步法尔曼').ambiguous).toBe(false);
  expect(matchOf('同步古法中式')).toMatchObject({ ambiguous: true, suggestedGroup: '康养' });
  expect(matchOf('同步头疗入静')).toMatchObject({ ambiguous: true, suggestedGroup: 'SPA头疗' });
  expect(matchOf('同步足部疗愈')).toMatchObject({ ambiguous: true, suggestedGroup: '大堂按摩' });
  expect(matchOf('同步伊索足浴')).toMatchObject({ ambiguous: true, suggestedGroup: '足浴包房' });

  // 未确认存疑项时显式拒绝
  const unconfirmed = await api(ctx.app, ctx.owner, 'POST', url + '/import', {
    ...file,
    previewDigest: preview.body.digest,
    opKey: randomUUID(),
    roomSyncConfirmed: false,
  });
  expect(unconfirmed.status).toBe(422);
  expect(unconfirmed.body.error?.code).toBe('ROOM_GROUP_UNCONFIRMED');

  // 3. 人工确认分类（把「同步古法中式」确认新建「康养」，其余照建议确认）→ 导入草稿 → 切换生效
  const assignments = Object.fromEntries(preview.body.roomSync!.items.map((i) => [i.entryKey, i.suggestedGroup]));
  const draft = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', url + '/import', {
    ...file,
    previewDigest: preview.body.digest,
    opKey: randomUUID(),
    roomGroupAssignments: assignments,
    roomSyncConfirmed: true,
  });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);

  const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', url + '/activate', {
    draftId: draft.body.id,
    countReason: '验证分类与房间面板同步',
    opKey: randomUUID(),
  });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  expect(act.body.roomSync?.createdGroups).toContain('康养');
  expect(act.body.roomSync?.assignedItems).toBe(10);
  expect(act.body.roomSync?.preservedPreferred).toBeGreaterThanOrEqual(2);

  // 核对「按摩项目分类」已自动新建「康养」并归好全部项目
  const groupsAfter = (await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/item-room-groups')).body;
  expect(groupsAfter.groups.map((g) => g.name)).toContain('康养');
  const groupNameOf = (itemName: string) => {
    const it = groupsAfter.items.find((i) => i.name === itemName)!;
    return groupsAfter.groups.find((g) => g.id === it.groupId)?.name ?? null;
  };
  expect(groupNameOf('同步古法中式')).toBe('康养');
  expect(groupNameOf('同步头疗入静')).toBe('SPA头疗');
  expect(groupNameOf('同步足部疗愈')).toBe('大堂按摩');
  expect(groupNameOf('同步伊索足浴')).toBe('足浴包房');
  expect(groupNameOf('同步法尔曼')).toBe('面护');

  // 核对「房间 → 项目与房间」面板同步结果 + 保留了原有「首选」
  const matrixAfter = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
  expect(matrixAfter.itemCategories[String(massageCat.id)]).toEqual(expect.arrayContaining(['康养', 'SPA', '面护', '大堂按摩']));
  expect(matrixAfter.itemCategories[String(massageCat.id)]).not.toContain('足浴包房');
  expect(matrixAfter.itemCategories[String(massageCat.id)]).not.toContain('助浴');
  expect(matrixAfter.itemCategories[String(spaCat.id)]).toEqual(expect.arrayContaining(['康养', 'SPA', '面护', '大堂按摩']));
  expect(matrixAfter.itemCategories[String(footCat.id)]).toEqual(expect.arrayContaining(['大堂按摩', '足浴包房']));
  expect(matrixAfter.itemCategories[String(footCat.id)]).not.toContain('面护');
  expect(matrixAfter.itemCategories[String(hallCat.id)]).toContain('大堂按摩');
  // 原有「首选」完整保留
  expect(matrixAfter.itemPreferred[String(spaCat.id)]).toContain('面护');
  expect(matrixAfter.itemPreferred[String(footCat.id)]).toContain('足浴包房');

  // 4. 准备空间与手牌，验证双向同步（房间面板放宽/收窄立即生效并回写价目表）
  const csv = [
    '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
    'L3,F,F601,足浴,2,同步足浴房,,F601,',
    'L3,S,S601,SPA,2,同步SPA房,,S601,',
    'L3,M,M601,按摩,2,同步按摩房,,M601,',
  ].join('\r\n');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'sync-rooms.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() })).status).toBe(201);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 4, width: 3, zone: 'female' })).status).toBe(200);
  for (const tagCode of ['S001', 'S002', 'S003', 'S004']) {
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] })).status).toBe(201);
  }

  const rooms = (await api<RoomCenterBoard>(ctx.app, ctx.owner, 'GET', '/api/room-center')).body.rooms;
  const footRoom = rooms.find((r) => r.code === 'F601')!;
  const spaRoom = rooms.find((r) => r.code === 'S601')!;
  const massageRoom = rooms.find((r) => r.code === 'M601')!;
  const catalogBefore = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  const facial = catalogBefore.find((i) => i.name === '同步法尔曼')!;
  const headSpa = catalogBefore.find((i) => i.name === '同步头疗入静')!;
  const lobbyFoot = catalogBefore.find((i) => i.name === '同步足部疗愈')!;

  const arrange = (tagCode: string, spaceId: number, itemId: number) =>
    api(ctx.app, ctx.owner, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      start: 'later',
      rows: [{ tagCode, spaceId, itemId, callType: 'rotation', awaitTech: true, expectedTotal: 78000 }],
    });

  // 刚生效时：「面护」不能进足浴房 F601
  expect((await arrange('S001', footRoom.spaceId!, facial.id)).body.error?.code).toBe('ROOM_NOT_FOR_ITEM');

  // 反向同步（放宽）：在「房间 → 项目与房间」把足浴房加上「面护」，并把 SPA 房去掉「大堂按摩」
  const footAllowed = [...(matrixAfter.itemCategories[String(footCat.id)] ?? []), '面护'];
  const spaAllowed = (matrixAfter.itemCategories[String(spaCat.id)] ?? []).filter((g) => g !== '大堂按摩');
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [
          { categoryId: footCat.id, categories: footAllowed, preferred: ['足浴包房'] },
          { categoryId: spaCat.id, categories: spaAllowed, preferred: ['面护'] },
        ],
      })
    ).status,
  ).toBe(200);

  // 核对「同步法尔曼」支持房型已双向回写包含「足浴」，并且无需跨房型覆盖即可直接排进 F601！
  const catalogMid = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  expect(catalogMid.find((i) => i.id === facial.id)!.massageRoomTypes).toContain('足浴');
  const activeSet = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${url}/sets/${act.body.active!.id}`)).body;
  expect(activeSet.entries.find((e) => e.name === '同步法尔曼')!.massageRoomTypes).toContain('足浴');
  expect((await arrange('S001', footRoom.spaceId!, facial.id)).status).toBe(200);

  // 核对 SPA 房在面板收窄去掉「大堂按摩」后，大堂项目「同步足部疗愈」在 SPA 房被正常拦住
  const lobbyBlockedInSpa = await arrange('S002', spaRoom.spaceId!, lobbyFoot.id);
  expect(lobbyBlockedInSpa.status).toBe(422);
  expect(lobbyBlockedInSpa.body.error?.code).toBe('ROOM_NOT_FOR_ITEM');

  // 5. 反向同步（单项「单独设」）：把「同步头疗入静」单独勾上按摩房 → 立即回写支持房型且可直接排进 M601
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/items/${headSpa.id}/rooms`, { roomCategoryIds: [massageCat.id], roomSpaceIds: [] })).status).toBe(200);
  const catalogAfterSingle = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  expect(catalogAfterSingle.find((i) => i.id === headSpa.id)!.massageRoomTypes).toContain('按摩');
  expect((await arrange('S003', massageRoom.spaceId!, headSpa.id)).status).toBe(200);

  // 6. 轰趴房那一列（开单即占用，RF136，#860）只管排房，不回写价目表：
  //    先在价目表里把「同步法尔曼」的支持房型手改成只有 SPA（与面板上足浴房能做面护不一致），再只存轰趴房那一列，价目表与收银项目都不被重算
  const partyCat = catsBefore.find((c) => c.name === '派对房' && c.source === 'party')!;
  await ctx.sql`UPDATE price_catalog_entries SET massage_room_types = ARRAY['SPA']::text[] WHERE set_id = ${act.body.active!.id} AND name = '同步法尔曼'`;
  await ctx.sql`UPDATE service_items SET massage_room_types = ARRAY['SPA']::text[] WHERE id = ${facial.id}`;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types: [{ categoryId: partyCat.id, categories: ['康疗'], preferred: [] }] })).status).toBe(200);
  expect((await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.itemCategories[String(partyCat.id)]).toEqual(['康疗']);
  expect((await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items.find((i) => i.id === facial.id)!.massageRoomTypes).toEqual(['SPA']);
  expect((await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${url}/sets/${act.body.active!.id}`)).body.entries.find((e) => e.name === '同步法尔曼')!.massageRoomTypes).toEqual(['SPA']);
});

it('Codex P1 回归：生效重提幂等保确认归类、换表/追加结转草稿确认、纯改价保留单项限制、未设列不误扩宽存量项目', async () => {
  const url = '/api/admin/price-catalog';
  const cats = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.categories;
  const spaCat = cats.find((c) => c.businessTypes.includes('SPA'))!;
  const footCat = cats.find((c) => c.businessTypes.includes('足浴'))!;
  const massageCat = cats.find((c) => c.businessTypes.includes('按摩'))!;
  const hallCat = cats.find((c) => c.source === 'hall')!;
  const rooms = (await api<RoomCenterBoard>(ctx.app, ctx.owner, 'GET', '/api/room-center')).body.rooms;
  const spaRoom = rooms.find((r) => r.code === 'S601')!;

  // ── P1 #1 & P1 #2：草稿确认「中医板块 → 康疗」，接着导房间表替换草稿 ID、再追加一项按摩，最后生效并同 opKey 重提 ──
  const massageSheet1 = priceSheet('Sheet1', [
    ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
    ['中医', 1, '回放回归中医', '按摩房间', '60min', 380, '', '', '', '', '', '', '按摩房间'],
    ['SPA', 2, '回放回归SPA1', 'SPA房间', '70min', 680, 780, '', '', '', '', '', 'SPA房间'],
    ['SPA', 3, '回放回归SPA2', 'SPA房间', '70min', 720, 820, '', '', '', '', '', 'SPA房间'],
    ['足疗', 4, '回放回归足浴', '足浴房间', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
  ]);
  const m1File = { fileName: '回归按摩1.xlsx', sheet: 'massage', xlsxBase64: buildWorkbook([massageSheet1]).toString('base64') };
  const p1 = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', `${url}/import/preview`, m1File);
  expect(p1.status, JSON.stringify(p1.body)).toBe(200);
  expect(p1.body.errorCount, JSON.stringify(p1.body.issues)).toBe(0);
  const kyItem = p1.body.roomSync!.items.find((i) => i.name === '回放回归中医')!;
  // 故意把自动建议「中医」手工改选成已有分类「康疗」
  expect(kyItem.suggestedGroup).toBe('中医');
  const assign1 = Object.fromEntries(p1.body.roomSync!.items.map((i) => [i.entryKey, i.name === '回放回归中医' ? '康疗' : i.suggestedGroup]));
  const d1 = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', `${url}/import`, {
    ...m1File,
    previewDigest: p1.body.digest,
    opKey: randomUUID(),
    roomGroupAssignments: assign1,
    roomSyncConfirmed: true,
  });
  expect(d1.status, JSON.stringify(d1.body)).toBe(201);

  // P1 #2a：再单表导入「娱乐价格」（房间价格 2026-12-19 已整合到价格表），产生替换草稿 d2（d2.id !== d1.id），确认的按摩分类必须结转到 d2
  const entSheet = priceSheet('娱乐价格', [['汤崎（宝安池里）'], ['类型', '数量', '价格', '备注'], ['台球', 4, '39/2h', '加钟/19.9']]);
  const entFile = { fileName: '回归娱乐.xlsx', sheet: 'entertainment', xlsxBase64: buildWorkbook([entSheet]).toString('base64') };
  const pEnt = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', `${url}/import/preview`, entFile);
  expect(pEnt.status, JSON.stringify(pEnt.body)).toBe(200);
  const d2 = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', `${url}/import`, {
    ...entFile,
    previewDigest: pEnt.body.digest,
    opKey: randomUUID(),
  });
  expect(d2.status, JSON.stringify(d2.body)).toBe(201);
  expect(d2.body.id).not.toBe(d1.body.id);

  // P1 #2b：再以追加模式导入一项新按摩项目，产生草稿 d3（必须保留 d1 确认的「回放回归中医 → 康疗」并合并新确认项）
  const appendSheet = priceSheet('Sheet1', [
    ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
    ['中医', 9, '追加回归中医', 'SPA房间', '60min', 480, '', '', '', '', '', '', 'SPA房间'],
  ]);
  const appendFile = { fileName: '追加按摩.xlsx', sheet: 'massage', mode: 'append', xlsxBase64: buildWorkbook([appendSheet]).toString('base64') };
  const pAppend = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', `${url}/import/preview`, appendFile);
  expect(pAppend.status, JSON.stringify(pAppend.body)).toBe(200);
  expect(pAppend.body.errorCount, JSON.stringify(pAppend.body.issues)).toBe(0);
  const appendItem = pAppend.body.roomSync!.items.find((i) => i.name === '追加回归中医')!;
  const d3 = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', `${url}/import`, {
    ...appendFile,
    previewDigest: pAppend.body.digest,
    opKey: randomUUID(),
    roomGroupAssignments: { [appendItem.entryKey]: '面护' },
    roomSyncConfirmed: true,
  });
  expect(d3.status, JSON.stringify(d3.body)).toBe(201);
  expect(d3.body.id).not.toBe(d2.body.id);

  // 生效 d3
  const actOpKey = randomUUID();
  const act1 = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', `${url}/activate`, {
    draftId: d3.body.id,
    countReason: '验证草稿结转与生效重提幂等',
    opKey: actOpKey,
  });
  expect(act1.status, JSON.stringify(act1.body)).toBe(200);
  expect(act1.body.roomSync?.createdGroups).not.toContain('中医');

  const groupNameOf = async (itemName: string) => {
    const g = (await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/item-room-groups')).body;
    const it = g.items.find((i) => i.name === itemName)!;
    return g.groups.find((x) => x.id === it.groupId)?.name ?? null;
  };
  expect(await groupNameOf('回放回归中医')).toBe('康疗');
  expect(await groupNameOf('追加回归中医')).toBe('面护');

  // 生效后再手动把 SPA 放宽到按摩房
  const matBeforeReplay = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
  const massageWithSpa = [...new Set([...(matBeforeReplay.itemCategories[String(massageCat.id)] ?? []), 'SPA'])];
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [{ categoryId: massageCat.id, categories: massageWithSpa, preferred: [] }],
      })
    ).status,
  ).toBe(200);

  // P1 #1：用完全相同的 opKey 重提 /activate，必须 100% 幂等——既不把「回放回归中医」改回「中医」，也不抹掉后续面板修改
  const actReplay = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', `${url}/activate`, {
    draftId: d3.body.id,
    countReason: '验证草稿结转与生效重提幂等',
    opKey: actOpKey,
  });
  expect(actReplay.status, JSON.stringify(actReplay.body)).toBe(200);
  expect(actReplay.body.roomSync).toEqual(act1.body.roomSync);
  expect(await groupNameOf('回放回归中医')).toBe('康疗');
  const matAfterReplay = (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
  expect(matAfterReplay.itemCategories[String(massageCat.id)]).toContain('SPA');

  // 把 SPA 恢复为仅 SPA 房，方便后续校验 P1 #3 与 P1 #4
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [{ categoryId: massageCat.id, categories: massageWithSpa.filter((g) => g !== 'SPA'), preferred: [] }],
      })
    ).status,
  ).toBe(200);

  // ── P1 #3：给同组两个 SPA 项目分别单独设房间/房型，纯改价绝不清空自己或同组兄弟的单独房间限制 ──
  const catalogNow = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  const spa1Item = catalogNow.find((i) => i.name === '回放回归SPA1')!;
  const spa2Item = catalogNow.find((i) => i.name === '回放回归SPA2')!;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/items/${spa1Item.id}/rooms`, { roomCategoryIds: [], roomSpaceIds: [spaRoom.spaceId!] })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/items/${spa2Item.id}/rooms`, { roomCategoryIds: [massageCat.id], roomSpaceIds: [] })).status).toBe(200);

  const activeSetNow = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${url}/sets/${act1.body.active!.id}`)).body;
  const spa1Entry = activeSetNow.entries.find((e) => e.name === '回放回归SPA1')!;
  const priceOnlyEdit = await api(ctx.app, ctx.owner, 'POST', `${url}/entries/${spa1Entry.id}`, {
    section: spa1Entry.section,
    category: spa1Entry.category,
    code: spa1Entry.code,
    name: spa1Entry.name,
    priceMode: spa1Entry.priceMode,
    priceCents: 69900,
    price2Cents: spa1Entry.price2Cents,
    rateBp: spa1Entry.rateBp,
    unit: spa1Entry.unit,
    durationMinutes: spa1Entry.durationMinutes,
    extraPriceCents: spa1Entry.extraPriceCents,
    extraMinutes: spa1Entry.extraMinutes,
    capCents: spa1Entry.capCents,
    unitsCount: spa1Entry.unitsCount,
    roomNumbers: spa1Entry.roomNumbers,
    windowStart: spa1Entry.windowStart,
    windowEnd: spa1Entry.windowEnd,
    includesMeal: spa1Entry.includesMeal,
    massageRoomTypes: spa1Entry.massageRoomTypes,
    venues: spa1Entry.venues,
    gender: spa1Entry.gender,
    audience: spa1Entry.audience,
    content: spa1Entry.content,
    highlight: spa1Entry.highlight,
    note: spa1Entry.note,
    variants: spa1Entry.variants,
    orderable: spa1Entry.orderable,
    version: spa1Entry.version,
    reason: '纯改价回归',
    opKey: randomUUID(),
  });
  expect(priceOnlyEdit.status, JSON.stringify(priceOnlyEdit.body)).toBe(200);

  const catalogAfterPriceEdit = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  expect(catalogAfterPriceEdit.find((i) => i.id === spa1Item.id)!.roomSpaceIds).toEqual([spaRoom.spaceId!]);
  expect(catalogAfterPriceEdit.find((i) => i.id === spa2Item.id)!.roomCategoryIds).toEqual([massageCat.id]);

  // 明确改 spa1 的支持房型为 ['SPA', '按摩'] 时，触发 onlyEntryKeys 同步，但同组兄弟 spa2 的单独设置仍必须保留
  const spa1EntryV2 = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${url}/sets/${act1.body.active!.id}`)).body.entries.find((e) => e.name === '回放回归SPA1')!;
  const scopeEdit = await api(ctx.app, ctx.owner, 'POST', `${url}/entries/${spa1EntryV2.id}`, {
    section: spa1EntryV2.section,
    category: spa1EntryV2.category,
    code: spa1EntryV2.code,
    name: spa1EntryV2.name,
    priceMode: spa1EntryV2.priceMode,
    priceCents: spa1EntryV2.priceCents,
    price2Cents: spa1EntryV2.price2Cents,
    rateBp: spa1EntryV2.rateBp,
    unit: spa1EntryV2.unit,
    durationMinutes: spa1EntryV2.durationMinutes,
    extraPriceCents: spa1EntryV2.extraPriceCents,
    extraMinutes: spa1EntryV2.extraMinutes,
    capCents: spa1EntryV2.capCents,
    unitsCount: spa1EntryV2.unitsCount,
    roomNumbers: spa1EntryV2.roomNumbers,
    windowStart: spa1EntryV2.windowStart,
    windowEnd: spa1EntryV2.windowEnd,
    includesMeal: spa1EntryV2.includesMeal,
    massageRoomTypes: ['SPA', '按摩'],
    venues: spa1EntryV2.venues,
    gender: spa1EntryV2.gender,
    audience: spa1EntryV2.audience,
    content: spa1EntryV2.content,
    highlight: spa1EntryV2.highlight,
    note: spa1EntryV2.note,
    variants: spa1EntryV2.variants,
    orderable: spa1EntryV2.orderable,
    version: spa1EntryV2.version,
    reason: '明确放宽为SPA和按摩',
    opKey: randomUUID(),
  });
  expect(scopeEdit.status, JSON.stringify(scopeEdit.body)).toBe(200);
  const catalogAfterScopeEdit = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  expect(catalogAfterScopeEdit.find((i) => i.id === spa2Item.id)!.roomCategoryIds).toEqual([massageCat.id]);

  // 再把 spa1 改回仅 ['SPA']，为 P1 #4 验证准备好干净基线
  const spa1EntryV3 = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${url}/sets/${act1.body.active!.id}`)).body.entries.find((e) => e.name === '回放回归SPA1')!;
  const restoreScopeEdit = await api(ctx.app, ctx.owner, 'POST', `${url}/entries/${spa1EntryV3.id}`, {
    section: spa1EntryV3.section,
    category: spa1EntryV3.category,
    code: spa1EntryV3.code,
    name: spa1EntryV3.name,
    priceMode: spa1EntryV3.priceMode,
    priceCents: spa1EntryV3.priceCents,
    price2Cents: spa1EntryV3.price2Cents,
    rateBp: spa1EntryV3.rateBp,
    unit: spa1EntryV3.unit,
    durationMinutes: spa1EntryV3.durationMinutes,
    extraPriceCents: spa1EntryV3.extraPriceCents,
    extraMinutes: spa1EntryV3.extraMinutes,
    capCents: spa1EntryV3.capCents,
    unitsCount: spa1EntryV3.unitsCount,
    roomNumbers: spa1EntryV3.roomNumbers,
    windowStart: spa1EntryV3.windowStart,
    windowEnd: spa1EntryV3.windowEnd,
    includesMeal: spa1EntryV3.includesMeal,
    massageRoomTypes: ['SPA'],
    venues: spa1EntryV3.venues,
    gender: spa1EntryV3.gender,
    audience: spa1EntryV3.audience,
    content: spa1EntryV3.content,
    highlight: spa1EntryV3.highlight,
    note: spa1EntryV3.note,
    variants: spa1EntryV3.variants,
    orderable: spa1EntryV3.orderable,
    version: spa1EntryV3.version,
    reason: '改回仅SPA',
    opKey: randomUUID(),
  });
  expect(restoreScopeEdit.status, JSON.stringify(restoreScopeEdit.body)).toBe(200);
  // 再次确认同组兄弟 spa2 仍保留单独设置
  const catalogAfterRestore = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items;
  expect(catalogAfterRestore.find((i) => i.id === spa2Item.id)!.roomCategoryIds).toEqual([massageCat.id]);

  // ── P1 #4：模拟升级后各列仍未配置（null），只保存足浴房一列，绝不能把未改动的仅 SPA 项目扩宽成 ['大堂', 'SPA', '按摩'] ──
  // 先将所有列重置为「不限（null）」，再把 spa1 与 spa2 改回跟分类（保持 spa1 原本的 ['SPA'] 范围）
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [
          { categoryId: spaCat.id, categories: null, preferred: [] },
          { categoryId: massageCat.id, categories: null, preferred: [] },
          { categoryId: hallCat.id, categories: null, preferred: [] },
          { categoryId: footCat.id, categories: null, preferred: [] },
        ],
      })
    ).status,
  ).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/items/${spa1Item.id}/rooms`, { roomCategoryIds: [], roomSpaceIds: [] })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/items/${spa2Item.id}/rooms`, { roomCategoryIds: [], roomSpaceIds: [] })).status).toBe(200);
  // 确认重置后 spa1 仍保持精确的 ['SPA']
  const spa1BeforeFootSave = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items.find((i) => i.id === spa1Item.id)!;
  expect(spa1BeforeFootSave.massageRoomTypes).toEqual(['SPA']);

  // 只保存足浴房一列为 ['足浴包房']（其余 SPA/按摩/大厅 列均仍为 null 未配置）
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [{ categoryId: footCat.id, categories: ['足浴包房'], preferred: [] }],
      })
    ).status,
  ).toBe(200);

  // 未动过的仅 SPA 项目在收银项目与生效价目表上都必须维持 ['SPA']，绝不能出现 '大堂' 或 '按摩'
  const spa1AfterFootSave = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items.find((i) => i.id === spa1Item.id)!;
  expect(spa1AfterFootSave.massageRoomTypes).toEqual(['SPA']);
  const spa1EntryAfterFootSave = (await api<PriceCatalogSet>(ctx.app, ctx.owner, 'GET', `${url}/sets/${act1.body.active!.id}`)).body.entries.find((e) => e.name === '回放回归SPA1')!;
  expect(spa1EntryAfterFootSave.massageRoomTypes).toEqual(['SPA']);

  // 再测未配置列在页面上单格点「不能做」（首次从未设转受限时顺带列出其余分组）同样不能误扩宽 SPA 到足浴房
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [{ categoryId: footCat.id, categories: null, preferred: [] }],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', {
        types: [{ categoryId: footCat.id, categories: ['SPA', '足浴包房', '大堂按摩'], preferred: [] }],
      })
    ).status,
  ).toBe(200);
  const spa1AfterFirstLimit = (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog')).body.items.find((i) => i.id === spa1Item.id)!;
  expect(spa1AfterFirstLimit.massageRoomTypes).toEqual(['SPA']);
});

it('导入提交以后才记草稿的确认方案：这中间草稿已被另一次导入换掉的，不记也不删新草稿的方案（#860 合 main 时 CI 两次同时导入一个 404）', async () => {
  const key = 'price_catalog_draft_room_sync_1';
  // 先导一份草稿（单表导入按摩及助浴，一项、没有存疑）
  const sheet = priceSheet('Sheet1', [
    ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
    ['SPA', 1, '晚到草稿SPA', 'SPA房间', '70min', 680, 780, '', '', '', '', '', 'SPA房间'],
  ]);
  const file = { fileName: '晚到草稿.xlsx', sheet: 'massage', xlsxBase64: buildWorkbook([sheet]).toString('base64') };
  const pv = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', file);
  expect(pv.status, JSON.stringify(pv.body)).toBe(200);
  const imported = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...file, previewDigest: pv.body.digest, opKey: randomUUID(), roomSyncConfirmed: true });
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  const draft = { id: imported.body.id };
  const [maxSet] = await ctx.sql<{ id: number }[]>`SELECT max(id)::int AS id FROM price_catalog_sets`;
  const planOf = async () => (await ctx.sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${key}`)[0]?.value ?? null;
  // 新草稿记着一份确认方案
  await updateDraftRoomSyncPlan(ctx.sql, { setId: draft!.id, replacedDraftId: null, carryExisting: false, validEntryKeys: ['k1'], assignments: { k1: '康疗' }, staffId: ctx.ownerId });
  const before = await planOf();
  expect(before).toEqual({ setId: draft!.id, assignments: { k1: '康疗' } });
  // 晚到的那次导入拿着已经被换掉（不在了）的草稿编号来记：没有确认项也不删，有确认项也不覆盖
  const gone = maxSet!.id + 1000;
  await updateDraftRoomSyncPlan(ctx.sql, { setId: gone, replacedDraftId: null, carryExisting: false, validEntryKeys: [], staffId: ctx.ownerId });
  expect(await planOf()).toEqual(before);
  await updateDraftRoomSyncPlan(ctx.sql, { setId: gone, replacedDraftId: null, carryExisting: false, validEntryKeys: ['k2'], assignments: { k2: 'SPA' }, staffId: ctx.ownerId });
  expect(await planOf()).toEqual(before);
});

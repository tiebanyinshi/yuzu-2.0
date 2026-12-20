// 重点观察：全品类价目表导入分类存疑识别、矩阵预览保留首选、房间面板与价目表双向同步规则；到期 2027-02-19；来源 PR #868
import { describe, expect, it } from 'vitest';
import { buildMatrixPreview, columnMatchesMassageScope, deriveMassageRoomTypesFromColumns, planMassageGroupMatch, type PriceRoomMatrixColumn } from '../src/shared/price-room-sync';
import { itemFitsRoom, type ItemFit, type RoomSlot } from '../src/shared/room-waits';

const COLS: PriceRoomMatrixColumn[] = [
  { key: 'g1', name: '按摩房', categoryIds: [1], businessTypes: ['按摩'], source: 'service', currentAllowed: ['康疗', '中医'], currentPreferred: [] },
  { key: 'g2', name: '泰式房', categoryIds: [2], businessTypes: ['按摩'], source: 'service', currentAllowed: ['康疗', 'SPA', '中医'], currentPreferred: [] },
  { key: 'g3', name: '中医理疗房', categoryIds: [3], businessTypes: ['按摩'], source: 'service', currentAllowed: ['康疗', '中医'], currentPreferred: [] },
  { key: 'g4', name: 'SPA房', categoryIds: [4], businessTypes: ['SPA'], source: 'service', currentAllowed: ['SPA', '面护'], currentPreferred: ['SPA', '面护'] },
  { key: 'g5', name: '头疗房', categoryIds: [5], businessTypes: ['头疗'], source: 'service', currentAllowed: ['SPA', '面护', 'SPA头疗'], currentPreferred: ['SPA头疗'] },
  { key: 'g6', name: '足浴包房', categoryIds: [6], businessTypes: ['足浴'], source: 'service', currentAllowed: ['足浴包房'], currentPreferred: [] },
  { key: 'g7', name: '休息大厅', categoryIds: [7], businessTypes: ['休息大厅'], source: 'hall', currentAllowed: ['大堂按摩'], currentPreferred: [] },
];

describe('全品类价目表导入分类匹配与存疑提醒', () => {
  const existingGroups = ['康疗', 'SPA', '中医', '面护', '大堂按摩', '助浴', '足浴包房', 'SPA头疗'];

  it('精确同名且无房型拆分的板块自动匹配；新板块、同板块不同支持房型、原归类冲突标存疑', () => {
    const entries = [
      { entryKey: 'massage|康养||古法中式', row: 2, name: '古法中式', section: '康养', massageRoomTypes: ['SPA', '按摩', '头疗'] },
      { entryKey: 'massage|康美||瑜伽泰式', row: 3, name: '瑜伽泰式', section: '康美', massageRoomTypes: ['SPA', '按摩', '头疗'] },
      { entryKey: 'massage|SPA||瑞典1', row: 3, name: '瑞典1', section: 'SPA', massageRoomTypes: ['SPA', '按摩', '头疗'] },
      { entryKey: 'massage|SPA||瑞典2', row: 4, name: '瑞典2', section: 'SPA', massageRoomTypes: ['SPA', '按摩', '头疗'] },
      { entryKey: 'massage|SPA||瑞典3', row: 5, name: '瑞典3', section: 'SPA', massageRoomTypes: ['SPA', '按摩', '头疗'] },
      { entryKey: 'massage|SPA||瑞典4', row: 6, name: '瑞典4', section: 'SPA', massageRoomTypes: ['SPA', '按摩', '头疗'] },
      { entryKey: 'massage|SPA||头疗入静', row: 7, name: '头疗入静', section: 'SPA', massageRoomTypes: ['头疗'] },
      { entryKey: 'massage|面护||法尔曼', row: 8, name: '法尔曼', section: '面护', massageRoomTypes: ['SPA', '按摩', '头疗'] },
      { entryKey: 'massage|足疗||足部疗愈', row: 9, name: '足部疗愈', section: '足疗', massageRoomTypes: ['大堂', '足浴'] },
      { entryKey: 'massage|足疗||伊索足浴', row: 10, name: '伊索足浴', section: '足疗', massageRoomTypes: ['足浴'] },
      { entryKey: 'massage|采耳||头肩颈舒压', row: 11, name: '头肩颈舒压', section: '采耳', massageRoomTypes: ['大堂', '足浴'] },
      { entryKey: 'massage|采耳||匠心采耳', row: 12, name: '匠心采耳', section: '采耳', massageRoomTypes: ['大堂', '足浴'] },
      { entryKey: 'massage|采耳||手部护理', row: 13, name: '手部护理', section: '采耳', massageRoomTypes: ['大堂', '足浴'] },
      { entryKey: 'massage|采耳||眼部热石', row: 14, name: '眼部热石', section: '采耳', massageRoomTypes: ['大堂', '足浴'] },
      { entryKey: 'massage|采耳||耳道奢养', row: 15, name: '耳道奢养', section: '采耳', massageRoomTypes: ['足浴'] },
      { entryKey: 'massage|采耳||采耳拉伸', row: 16, name: '采耳拉伸', section: '采耳', massageRoomTypes: ['足浴'] },
      { entryKey: 'massage|采耳||清颜修面', row: 17, name: '清颜修面', section: '采耳', massageRoomTypes: ['足浴'] },
      { entryKey: 'massage|小项||古法艾灸', row: 18, name: '古法艾灸', section: '小项', massageRoomTypes: ['中医'] },
      { entryKey: 'massage|小项||拔罐刮痧', row: 19, name: '拔罐刮痧', section: '小项', massageRoomTypes: ['按摩'] },
      { entryKey: 'massage|助浴||经络搓背', row: 20, name: '经络搓背', section: '助浴', massageRoomTypes: null },
    ];
    const plan = planMassageGroupMatch({
      entries,
      existingGroups,
      existingByKey: new Map([['massage|面护||法尔曼', '面护']]),
      existingByName: new Map(),
      columns: COLS,
    });
    const byName = (name: string) => plan.items.find((i) => i.name === name)!;

    // 自动匹配（不存疑）
    expect(byName('瑞典1')).toMatchObject({ suggestedGroup: 'SPA', ambiguous: false });
    expect(byName('法尔曼')).toMatchObject({ suggestedGroup: '面护', ambiguous: false });
    expect(byName('经络搓背')).toMatchObject({ suggestedGroup: '助浴', ambiguous: false });

    // 存疑：新板块「康养」「康美」不在现有分类中（均提示相近「康疗」）
    expect(byName('古法中式')).toMatchObject({ suggestedGroup: '康养', isNewGroup: true, ambiguous: true });
    expect(byName('古法中式').reason).toContain('康疗');
    expect(byName('瑜伽泰式')).toMatchObject({ suggestedGroup: '康美', isNewGroup: true, ambiguous: true });
    expect(byName('瑜伽泰式').reason).toContain('康疗');

    // 存疑：同板块 SPA 内房型拆分，建议单独归到已有「SPA头疗」
    expect(byName('头疗入静')).toMatchObject({ suggestedGroup: 'SPA头疗', isNewGroup: false, ambiguous: true });

    // 存疑：同板块「足疗」「采耳」近对半拆分大堂/足浴与足浴房，两侧均按房型归到对应分类
    expect(byName('足部疗愈')).toMatchObject({ suggestedGroup: '大堂按摩', ambiguous: true });
    expect(byName('伊索足浴')).toMatchObject({ suggestedGroup: '足浴包房', ambiguous: true });
    expect(byName('匠心采耳')).toMatchObject({ suggestedGroup: '大堂按摩', ambiguous: true });
    expect(byName('耳道奢养')).toMatchObject({ suggestedGroup: '足浴包房', ambiguous: true });

    // 存疑：同板块「小项」拆分中医与按摩
    expect(byName('古法艾灸')).toMatchObject({ suggestedGroup: '中医', ambiguous: true });
    expect(byName('拔罐刮痧')).toMatchObject({ suggestedGroup: '小项', ambiguous: true });

    // 矩阵预览：保留原有「首选」（SPA房·面护、头疗房·SPA头疗），面护同步放开按摩房/泰式房，大堂按摩全非客房能做，助浴全不能做
    const preview = buildMatrixPreview(plan.items, {}, COLS, existingGroups);
    const cell = (group: string, colKey: string) => preview.find((r) => r.groupName === group)!.cells.find((c) => c.columnKey === colKey)!;
    expect(cell('面护', 'g4').level).toBe('preferred');
    expect(cell('面护', 'g1').level).toBe('ok');
    expect(cell('面护', 'g2').level).toBe('ok');
    expect(cell('面护', 'g5').level).toBe('ok');
    expect(cell('面护', 'g6').level).toBe('no');
    expect(cell('SPA头疗', 'g5').level).toBe('preferred');
    expect(cell('SPA头疗', 'g4').level).toBe('no');
    expect(COLS.every((c) => cell('大堂按摩', c.key).level === 'ok')).toBe(true);
    expect(COLS.every((c) => cell('助浴', c.key).level === 'no')).toBe(true);
    // 中医理疗房虽原业态为按摩，按房型名兼容中医房项目
    expect(columnMatchesMassageScope(COLS[2]!, { section: '小项', massageRoomTypes: ['中医'] })).toBe(true);
    expect(columnMatchesMassageScope(COLS[0]!, { section: '小项', massageRoomTypes: ['中医'] })).toBe(false);
  });

  it('反向同步：从房间面板允许列反推 massage_room_types，且单项单独设与面板改选在 itemFitsRoom 一致生效', () => {
    expect(deriveMassageRoomTypesFromColumns([COLS[3]!, COLS[5]!])).toEqual(['SPA', '足浴']);
    expect(deriveMassageRoomTypesFromColumns([COLS[5]!, COLS[6]!])).toEqual(['大堂', '足浴']);
    expect(deriveMassageRoomTypesFromColumns([])).toBeNull();

    // 单项「单独设」勾了按摩房与头疗房（服务端已同步回写 massageRoomTypes）：放行按摩房，仍拦客房
    const headSpa: ItemFit = {
      catalogCategory: { code: 'massage.02', name: 'SPA' },
      massageRoomTypes: deriveMassageRoomTypesFromColumns([COLS[0]!, COLS[4]!]),
      roomCategoryIds: [1, 5],
      roomSpaceIds: [],
      category: 'SPA',
      roomGroup: 'SPA头疗',
      technicianRequired: true,
    };
    const massageRoom: RoomSlot = { spaceId: 10, categoryId: 1, businessType: '按摩', itemCategories: ['康疗'] };
    const hotelRoom: RoomSlot = { spaceId: 99, categoryId: 99, businessType: '客房', itemCategories: null };
    expect(itemFitsRoom(headSpa, massageRoom)).toBe(true);
    expect(itemFitsRoom(headSpa, hotelRoom)).toBe(false);

    // 面板把「大堂按摩」从 SPA 房改成「不能做」后，即使是大堂项目在 SPA 房也被面板拦住，在休息大厅照常能做
    const lobbyItem: ItemFit = {
      catalogCategory: { code: 'massage.13', name: '足疗' },
      massageRoomTypes: ['大堂', '足浴'],
      roomCategoryIds: [],
      roomSpaceIds: [],
      category: '足疗',
      roomGroup: '大堂按摩',
      technicianRequired: true,
    };
    expect(itemFitsRoom(lobbyItem, { spaceId: 40, categoryId: 4, businessType: 'SPA', itemCategories: ['SPA', '面护'] })).toBe(false);
    expect(itemFitsRoom(lobbyItem, { spaceId: 70, categoryId: 7, businessType: '休息大厅', itemCategories: ['大堂按摩'] })).toBe(true);
  });
});

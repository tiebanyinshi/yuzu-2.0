// 后台「房态房型」树（@shared/room-tree，店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 22 节）：不要数据库。
// 板块 → 大类（两个以上房型才有）→ 房型 → 房间；休闲娱乐下「台位 → 业态 → 台位」；没归到房型的、停用的房型；搜索、方向键的顺序、台位能不能设。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { EMPTY_HOTEL_LINK } from '../src/shared/room-hotel-link';
import { DEFAULT_ROOM_CATEGORIES, defaultCategoriesWithout, type RoomCategoriesAdmin, type RoomCategory } from '../src/shared/room-center';
import { buildRoomTree, categoriesFor, filterRoomTree, roomTreePath, tableTypeChoices, tableTypeProblem, visibleRoomTree, type RoomTreeNode, type TreeSpace } from '../src/shared/room-tree';

const cat = (id: number, name: string, patch: Partial<RoomCategory> = {}): RoomCategory => ({
  id,
  name,
  source: 'service',
  businessTypes: [],
  sortOrder: id,
  active: true,
  version: 1,
  orderOutlets: null,
  codePrefix: null,
  groupName: '',
  department: null,
  hotelRoomTypeId: null,
  ...patch,
});
const sp = (spaceId: number, code: string, businessType: string, patch: Partial<TreeSpace> = {}): TreeSpace => ({
  spaceId,
  code,
  spaceCode: code,
  bedNo: null,
  name: `合成${code}`,
  businessType,
  categoryId: null,
  roomCategoryId: null,
  table: false,
  orderOutlets: null,
  ...patch,
});

const admin: RoomCategoriesAdmin = {
  categories: [
    cat(1, '按摩中式房', { businessTypes: ['按摩'], groupName: '按摩房' }),
    cat(2, '按摩泰式房', { businessTypes: ['踩背'], groupName: '按摩房' }),
    cat(3, '足浴房', { businessTypes: ['足浴'] }),
    cat(4, '派对房', { source: 'party', businessTypes: ['派对房'], department: 'leisure' }),
    cat(5, '客房', { source: 'hotel', businessTypes: ['客房'] }),
    cat(6, '旧茶室', { source: 'party', businessTypes: ['茶室'], active: false }),
    cat(7, 'VIP 房', { source: 'party', businessTypes: [], department: 'leisure' }),
  ],
  spaces: [
    sp(11, 'A302', '按摩', { categoryId: 1 }),
    sp(12, 'A301', '按摩', { categoryId: 1 }),
    sp(13, 'A310', '踩背', { categoryId: 2 }),
    sp(14, 'C301', '足浴', { categoryId: 3 }),
    sp(15, 'P301', '派对房', { categoryId: 4 }),
    sp(16, 'P302', '派对房', { categoryId: 7, roomCategoryId: 7 }),
    sp(17, 'T301', '台球', { table: true }),
    sp(18, 'T302', '台球', { table: true }),
    sp(19, 'F301', '足球', { table: true }),
    sp(20, 'G301', '密室'),
    sp(21, 'M301', '桌游', { roomCategoryId: 7, categoryId: 7 }),
  ],
  businessTypes: [
    { type: '按摩', spaces: 2 },
    { type: '踩背', spaces: 1 },
    { type: '足浴', spaces: 1 },
    { type: '派对房', spaces: 2 },
    { type: '台球', spaces: 2 },
    { type: '足球', spaces: 1 },
    { type: '密室', spaces: 1 },
    { type: '桌游', spaces: 1 },
    { type: '客房', spaces: 3 },
    { type: '休息大厅', spaces: 4 },
  ],
  usageTypes: ['派对房', '台球', '足球'],
  unmapped: ['密室'],
  placement: [
    { id: 1, rooms: 2, department: 'kangmei', home: 'kangmei' },
    { id: 2, rooms: 1, department: 'kangmei', home: 'kangmei' },
    { id: 3, rooms: 1, department: 'kangmei', home: 'kangmei' },
    { id: 4, rooms: 1, department: 'leisure', home: 'leisure' },
    { id: 5, rooms: 3, department: 'kangmei', home: 'kangmei' },
    { id: 6, rooms: 0, department: 'leisure', home: 'leisure' },
    { id: 7, rooms: 2, department: 'split', home: 'leisure' },
  ],
  leisureTypes: ['派对房'],
  tableTypes: ['台球', '足球'],
  itemCategories: {},
  itemPreferred: {},
  itemCategoryIds: {},
  itemPreferredIds: {},
  itemCategoryOptions: [],
  itemRoomGroups: [],
  feePlans: [],
  hotel: EMPTY_HOTEL_LINK,
};

/** 树摊平成「层级 + 标识」好比对 */
const shape = (nodes: readonly RoomTreeNode[], depth = 0): string[] => nodes.flatMap((n) => [`${'  '.repeat(depth)}${n.id} ${n.count}`, ...shape(n.children, depth + 1)]);

test('buildRoomTree', async ({ step }) => {
  await step('板块 → 大类（两个以上房型）→ 房型 → 房间（按房号排）；休闲娱乐下台位；没归到房型的在最后，停用的房型不再显示', () => {
    expect(shape(buildRoomTree(admin))).toEqual([
      'dept:kangmei 7',
      '  group:kangmei:按摩房 3',
      '    cat:1 2',
      '      space:12 0',
      '      space:11 0',
      '    cat:2 1',
      '      space:13 0',
      '  cat:3 1',
      '    space:14 0',
      // 客房的房间在「房间 → 客房」，这里不列
      '  cat:5 3',
      'dept:leisure 3',
      '  cat:4 1',
      '    space:15 0',
      // 房间按业态分在两个板块的列在房型本身算的那一栏
      '  cat:7 2',
      '    space:21 0',
      '    space:16 0',
      '  tables 3',
      '    table:台球 2',
      '      space:17 0',
      '      space:18 0',
      '    table:足球 1',
      '      space:19 0',
      'unplaced 1',
      '  space:20 0',
    ]);
    const tree = buildRoomTree(admin);
    expect(tree.find((n) => n.id === 'dept:leisure')!.children.find((n) => n.kind === 'category' && n.category.id === 7)).toMatchObject({ split: true });
  });
  await step('没有台位的业态也有「台位」节点（好去设）；没有没归到房型的、停用的就不出那两个节点', () => {
    const tree = buildRoomTree({ ...admin, tableTypes: [], categories: admin.categories.filter((c) => c.active), spaces: admin.spaces.filter((s) => s.categoryId !== null) });
    expect(tree.map((n) => n.id)).toEqual(['dept:kangmei', 'dept:leisure']);
    expect(tree[1]!.children.at(-1)).toMatchObject({ kind: 'tables', count: 0, children: [], types: [] });
  });
});

describe('filterRoomTree、roomTreePath、visibleRoomTree', () => {
  const tree = buildRoomTree(admin);
  test('房号搜索与路径保留', async ({ step }) => {
    await step('搜房号、显示名、业态、房型名、大类：对得上的留整棵，否则只留对得上的子孙与路上的父节点；空的原样', () => {
      expect(shape(filterRoomTree(tree, 'a310'))).toEqual(['dept:kangmei 7', '  group:kangmei:按摩房 3', '    cat:2 1', '      space:13 0']);
      expect(shape(filterRoomTree(tree, '足球'))).toEqual(['dept:leisure 3', '  tables 3', '    table:足球 1', '      space:19 0']);
      expect(filterRoomTree(tree, '按摩房')[0]!.children[0]!.children).toHaveLength(2);
      expect(filterRoomTree(tree, '   ')).toEqual(tree);
      expect(filterRoomTree(tree, '没有这个')).toEqual([]);
    });
    await step('一路的节点；方向键按展开着的从上到下走，记着父节点', () => {
      expect(roomTreePath(tree, 'space:13').map((n) => n.id)).toEqual(['dept:kangmei', 'group:kangmei:按摩房', 'cat:2', 'space:13']);
      expect(roomTreePath(tree, 'space:999')).toEqual([]);
      const list = visibleRoomTree(tree, new Set(['dept:kangmei', 'group:kangmei:按摩房']));
      expect(list.map((x) => `${x.node.id}@${x.level}<${x.parent ?? '-'}`)).toEqual([
        'dept:kangmei@1<-',
        'group:kangmei:按摩房@2<dept:kangmei',
        'cat:1@3<group:kangmei:按摩房',
        'cat:2@3<group:kangmei:按摩房',
        'cat:3@2<dept:kangmei',
        'cat:5@2<dept:kangmei',
        'dept:leisure@1<-',
        'unplaced@1<-',
      ]);
    });
  });
});

test('台位能不能设、房间能归到哪些房型', async ({ step }) => {
  await step('客房、技师服务类、大厅类、在房型里的、有房间按房号归在房型里的不能设；已经是台位的、没人管的能设', () => {
    expect(tableTypeProblem(admin, '台球')).toBeNull();
    expect(tableTypeProblem(admin, '密室')).toBeNull();
    expect(tableTypeProblem(admin, '客房')).toContain('客房');
    expect(tableTypeProblem(admin, '足浴')).toContain('技师服务');
    expect(tableTypeProblem(admin, '休息大厅')).toContain('休息大厅');
    expect(tableTypeProblem(admin, '派对房')).toBe('在房型「派对房」里');
    expect(tableTypeProblem(admin, '桌游')).toBe('M301 按房号归在「VIP 房」');
    // 停用的房型不算
    expect(tableTypeProblem(admin, '茶室')).toBeNull();
    const choices = tableTypeChoices(admin);
    expect(choices.slice(0, 2)).toEqual([
      { type: '台球', spaces: 2, blocked: null },
      { type: '足球', spaces: 1, blocked: null },
    ]);
    // 客房、技师服务类、大厅类永远当不了台位，不列；在房型里的列出来写明为什么
    expect(choices.map((c) => c.type)).toEqual(['台球', '足球', '派对房', '密室', '桌游']);
    expect(choices.find((c) => c.type === '派对房')!.blocked).toBe('在房型「派对房」里');
  });
  await step('在用、不是客房那一类、来源与业态对得上的房型', () => {
    expect(categoriesFor(admin, admin.spaces[0]!).map((c) => c.name)).toEqual(['按摩中式房', '按摩泰式房', '足浴房']);
    expect(categoriesFor(admin, admin.spaces.find((s) => s.code === 'G301')!).map((c) => c.name)).toEqual(['派对房', 'VIP 房']);
  });
});

describe('按默认建房型', () => {
  it('已经设成台位的业态不进默认房型，一种都不剩的房型不建；没有台位时与默认一样', () => {
    expect(defaultCategoriesWithout([])).toEqual(DEFAULT_ROOM_CATEGORIES);
    const d = defaultCategoriesWithout(['派对房', '娱乐室', '台球']);
    expect(d.map((c) => c.name)).not.toContain('派对房');
    expect(d.map((c) => c.name)).not.toContain('娱乐室');
    expect(d.flatMap((c) => c.businessTypes)).not.toContain('派对房');
    expect(defaultCategoriesWithout(['踩背']).find((c) => c.name === '按摩房')!.businessTypes).toEqual(['按摩', '头疗']);
  });
});

// 《房间列表》导入单元用例（店主 2026-12-19）：7 列解析、校验、按「房间类型 + 可容纳人数」对齐价格表（含别名与 S338 换房型）。
import { describe, expect, it } from 'vitest';
import type { RoomGroupView, RoomPriceRowView, RoomPriceTableView } from '../src/shared/room-groups';
import { isRoomListHeader, matchRoomListTarget, parseRoomList } from '../src/shared/room-list-import';
import { retiredImportOf } from '../src/shared/space-import';

const HEAD = ['房号', '房间类型', '消费分区', '可容纳人数', '房间名称', '英文名', '房间描述'];

const rowView = (categoryId: number, groupId: number, name: string, capacity: number | null, rooms: string[] = []): RoomPriceRowView => ({
  categoryId,
  groupId,
  name,
  source: 'service',
  capacity,
  remark: '',
  version: 1,
  plan: null,
  planVersion: null,
  more: { openAsk: 'ask', freeForService: true, corkage: false, capacityBlock: false, orderOutlets: null, revenueItem: '' },
  legacyText: null,
  rooms: rooms.map((code, i) => ({
    spaceId: categoryId * 100 + i,
    code,
    displayName: '',
    inUse: false,
    orderOutlets: null,
    capacity: capacity ?? 1,
    floorId: 1,
    zoneId: null,
    version: 1,
    autoExcluded: false,
    noHotelRoom: false,
  })),
  updatedAt: '2026-12-19T00:00:00.000Z',
  updatedByName: null,
});

const groupView = (id: number, name: string, rows: RoomPriceRowView[], businessType = ''): RoomGroupView => ({
  id,
  name,
  department: 'kangmei',
  dispatchTechnician: true,
  businessType,
  boardTab: '',
  productCategoryCode: '',
  defaultProductCategoryCode: 'FX-01',
  sortOrder: id,
  version: 1,
  rows,
});

const sampleTable: RoomPriceTableView = {
  groups: [
    groupView(1, 'SPA房', [rowView(11, 1, 'SPA房一人间', 1, ['S301']), rowView(12, 1, 'SPA房二人间', 2, ['S303']), rowView(13, 1, 'SPA房三人间', 3, ['S305', 'S338'])], 'SPA'),
    groupView(
      2,
      '足浴包房',
      [rowView(21, 2, '双人（情侣）包房', 2, ['F301']), rowView(22, 2, '三人足浴房', 3, ['F309']), rowView(23, 2, '三人足浴棋牌房', 3, ['F308']), rowView(24, 2, '四人足浴棋牌房', 4, ['F312'])],
      '足浴',
    ),
    groupView(3, '棋牌房', [rowView(31, 3, '棋牌房', 4, ['E301'])], '棋牌房'),
    groupView(4, '客房', [rowView(41, 4, '豪华大床房', 2, ['G301']), rowView(42, 4, '舒享大床房', 2, ['G302', 'G303'])], '客房'),
  ],
  ungrouped: [],
};

describe('《房间列表》解析与表头识别', () => {
  it('认得 7 列模板表头，且空间台账旧入口提示已整合到价格表', () => {
    expect(isRoomListHeader(HEAD)).toBe(true);
    expect(isRoomListHeader(['房号*', '房间类型*', '消费分区', '可容纳人数'])).toBe(true);
    expect(isRoomListHeader(['房型', '房间号'])).toBe(false);
    expect(retiredImportOf(HEAD)).toMatchObject({ name: '房间列表', use: '房间列表（空间台账）' });
  });

  it('逐行解析并校验重复房号、非法房号、非法人数', () => {
    const parsed = parseRoomList(HEAD, [
      { row: 3, cells: ['s338', 'SPA房', '三楼', '2', '兰园', 'Orchid', ''] },
      { row: 4, cells: ['S338', 'SPA房', '三楼', '2', '', '', ''] },
      { row: 5, cells: ['123', 'SPA房', '三楼', '0', '', '', ''] },
      { row: 6, cells: ['PSO1', 'SPA房', '3F', '2人', '', '', ''] },
    ]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({ code: 'S338', type: 'SPA房', area: '三楼', floorNo: 3, capacity: 2, name: '兰园', nameEn: 'Orchid', note: null });
    expect(parsed.rows[1]).toMatchObject({ code: 'PSO1', floorNo: 3, capacity: 2 });
    expect(parsed.issues).toHaveLength(2);
    expect(parsed.issues[0]!.message).toContain('重了');
    expect(parsed.issues[1]!.message).toContain('房号');
    expect(parsed.notices.some((n) => n.includes('字母 O'))).toBe(true);
  });
});

describe('按「房间类型 + 可容纳人数」对齐价格表', () => {
  it('S338（SPA房 2人）准确匹配到 SPA房二人间，覆盖整组 SPA房', () => {
    const m = matchRoomListTarget({ type: 'SPA房', capacity: 2 }, sampleTable, 13);
    expect(m).not.toBeNull();
    expect(m!.row.name).toBe('SPA房二人间');
    expect(m!.coveredCategoryIds).toEqual([11, 12, 13]);
    expect(m!.ambiguous).toBe(false);
  });

  it('别名映射：情侣包房 / 足浴房 / 足浴娱乐房 / 娱乐房', () => {
    expect(matchRoomListTarget({ type: '情侣包房', capacity: 2 }, sampleTable, null)?.row.name).toBe('双人（情侣）包房');
    expect(matchRoomListTarget({ type: '足浴房', capacity: 3 }, sampleTable, null)?.row.name).toBe('三人足浴房');
    expect(matchRoomListTarget({ type: '足浴娱乐房', capacity: 3 }, sampleTable, null)?.row.name).toBe('三人足浴棋牌房');
    expect(matchRoomListTarget({ type: '足浴娱乐房', capacity: 4 }, sampleTable, null)?.row.name).toBe('四人足浴棋牌房');
    expect(matchRoomListTarget({ type: '娱乐房', capacity: 4 }, sampleTable, null)?.row.name).toBe('棋牌房');
  });

  it('同人数多候选（客房）：已有房间保留原房型行不乱挪；新房标记 ambiguous', () => {
    const keepG301 = matchRoomListTarget({ type: '客房', capacity: 2 }, sampleTable, 41);
    expect(keepG301?.row.name).toBe('豪华大床房');
    expect(keepG301?.ambiguous).toBe(false);

    const newGuest = matchRoomListTarget({ type: '客房', capacity: 2 }, sampleTable, null);
    expect(newGuest?.row.name).toBe('舒享大床房');
    expect(newGuest?.ambiguous).toBe(true);
  });
});

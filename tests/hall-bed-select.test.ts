// 后台「休息大厅分区与床位」的多选（店主 2026-12-11：多选床位一次放进分区 = 第几排，docs/CRM_ROOM_FLOW.md 第 31 节）：
// 按住 Shift 点选一段、按床位号选一整排（L101～L109 = L1 排）；房态页的分区那一行只在休息大厅页签出。不要数据库。
import { describe, expect, it } from 'vitest';
import { bedRowOf, bedRows, toggleBeds } from '../src/client/features/admin/hallBedSelect';
import { isLobbyBed, zoneBedsOf } from '../src/client/features/frontline/roomDeskModel';

const bed = (spaceId: number, code: string, bedNo: string | null = null) => ({ spaceId, code, bedNo });
const BEDS = [bed(1, 'L101'), bed(2, 'L102'), bed(3, 'L103'), bed(4, 'X9', 'L201'), bed(5, 'L202'), bed(6, 'BED001')];

describe('床位多选', () => {
  it('排按床位号（改过床位号的按床位号）：字母 + 第一位数字；分不出两排的不给', () => {
    expect(BEDS.map(bedRowOf)).toEqual(['L1', 'L1', 'L1', 'L2', 'L2', 'BED0']);
    expect(bedRowOf(bed(9, 'S1'))).toBeNull();
    expect(bedRows(BEDS)).toEqual([
      { row: 'L1', ids: [1, 2, 3] },
      { row: 'L2', ids: [4, 5] },
      { row: 'BED0', ids: [6] },
    ]);
    expect(bedRows([bed(1, 'L101'), bed(2, 'L102')])).toEqual([]);
  });

  it('点一张切一张；按住 Shift 选上次点的到这一张（两个方向都行），取消也是一段', () => {
    let picked = toggleBeds(BEDS, new Set(), 2, null, false);
    expect([...picked]).toEqual([2]);
    picked = toggleBeds(BEDS, picked, 5, 2, true);
    expect([...picked].sort()).toEqual([2, 3, 4, 5]);
    picked = toggleBeds(BEDS, picked, 1, 5, true);
    expect([...picked].sort()).toEqual([1, 2, 3, 4, 5]);
    // 从选中的那张往回 Shift 点到一张选中的：这一段都取消
    picked = toggleBeds(BEDS, picked, 3, 1, true);
    expect([...picked].sort()).toEqual([4, 5]);
    // 上次点的那张不在列表里了：按没按 Shift 算
    expect([...toggleBeds(BEDS, new Set(), 6, 99, true)]).toEqual([6]);
  });
});

// 房态页的分区那一行（店主 2026-12-11：「休息大厅排位信息应该只显示在康美养生里的休息大厅模块」）。
// 拦的缺陷：看板上开单即占用的棋牌房、轰趴房 kind 也是 hall，被当成床位——足浴房（里面有棋牌房）、轰趴房、「全部」页签都多出一行分区。
describe('房态页的休息大厅分区那一行', () => {
  const r = (code: string, kind: 'service' | 'hall' | 'party', businessType: string) => ({ code, kind, businessType });
  const tab = [r('C301', 'service', '足浴'), r('E301', 'hall', '棋牌房'), r('P210', 'hall', '轰趴房'), r('L101', 'hall', '休息大厅'), r('X201', 'hall', '大厅电竞')];

  it('只数休息大厅的床位（棋牌房、轰趴房、大厅电竞不算）；「全部」页签没有', () => {
    expect(zoneBedsOf(tab, false).map((x) => x.code)).toEqual(['L101']);
    expect(tab.filter(isLobbyBed).map((x) => x.code)).toEqual(['L101']);
    expect(zoneBedsOf(tab, true)).toEqual([]);
    expect(zoneBedsOf(tab.slice(0, 3), false)).toEqual([]);
  });
});

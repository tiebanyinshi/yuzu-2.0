// 前端线 · 沽清新版（docs/FRONTLINE_SOLDOUT.md）的纯逻辑：合并新旧版时（店主 2026-12-02，docs/FRONTLINE_MERGE.md 第 3 节）
// 列表改回旧版按「出品口 · 小类」分组的卡片——groupBySlot 怎么分、先后怎么排，找菜时第一道还是找菜对上的第一道。
import { describe, expect, it } from 'vitest';
import { findDishes, groupBySlot, lastChangeText, orderDishes, slotText } from '../src/client/features/frontline/soldoutDeskModel';
import { diningOutletsOf, slotLabel, type DiningOutlet, type MenuDish } from '../src/shared/dining';

let seq = 0;
const dish = (name: string, outlet: DiningOutlet, group: string): MenuDish => ({
  id: ++seq,
  name,
  category: '菜品',
  price: 1800,
  stationId: 1,
  stationName: '档口',
  remaining: null,
  outlet,
  group,
  saleWindows: [],
  offSale: false,
});

const outlets = diningOutletsOf(null);
// 接口给的顺序故意打乱：果吧、水吧、餐厅交错，还有一道后台没登记的小类
const raw = [
  dish('果盘', 'fruit', ''),
  dish('柠檬茶', 'water', '手作饮料'),
  dish('炒饭', 'restaurant', '餐饮'),
  dish('啤酒', 'restaurant', '酒水'),
  dish('莫吉托', 'water', '调酒'),
  dish('面条', 'restaurant', '餐饮'),
  dish('神秘菜', 'restaurant', '没登记'),
  dish('奶茶', 'water', '手作饮料'),
];

describe('沽清 · 按出品口 · 小类分组', () => {
  it('orderDishes 排过的：出品口 → 小类的先后，标题就是 slotLabel（果吧不带 ·），一道不少', () => {
    const groups = groupBySlot(orderDishes(raw, outlets));
    expect(groups.map((g) => g.label)).toEqual(['餐厅 · 餐饮', '餐厅 · 酒水', '餐厅 · 没登记', '水吧 · 手作饮料', '水吧 · 调酒', '果吧']);
    expect(groups.map((g) => g.key)).toEqual(['restaurant:餐饮', 'restaurant:酒水', 'restaurant:没登记', 'water:手作饮料', 'water:调酒', 'fruit']);
    for (const g of groups) for (const d of g.list) expect(slotLabel(d)).toBe(g.label);
    expect(groups.flatMap((g) => g.list)).toHaveLength(raw.length);
    // 同一类里照接口给的顺序
    expect(groups[0]!.list.map((d) => d.name)).toEqual(['炒饭', '面条']);
    expect(groups[3]!.list.map((d) => d.name)).toEqual(['柠檬茶', '奶茶']);
  });

  it('后台没登记的小类不丢：单独一张卡片，排在这个出品口的最后', () => {
    const groups = groupBySlot(orderDishes(raw, outlets));
    const odd = groups.find((g) => g.key === 'restaurant:没登记');
    expect(odd?.list.map((d) => d.name)).toEqual(['神秘菜']);
    expect(groups.findIndex((g) => g === odd)).toBe(2);
  });

  it('找菜时：开头对上的那道所在的卡片在最前，摊平后第一道就是 findDishes 的第一道，卡片里照找菜的先后', () => {
    const sorted = orderDishes(raw, outlets);
    const found = findDishes(sorted, 'nc');
    const groups = groupBySlot(found);
    expect(found[0]!.name).toBe('奶茶');
    expect(groups[0]!.label).toBe('水吧 · 手作饮料');
    expect(groups.flatMap((g) => g.list)[0]).toBe(found[0]);
    for (const g of groups) expect(g.list).toEqual(found.filter((d) => slotLabel(d) === g.label));
  });

  it('空列表没有卡片；slotText 与 slotLabel 一样', () => {
    expect(groupBySlot([])).toEqual([]);
    for (const d of raw) expect(slotText(d)).toBe(slotLabel(d));
  });
});

describe('选中这道的最后一次（8.3.46 沽1）', () => {
  const t = (iso: string) => iso.slice(11, 16);
  const at = '2026-12-04T10:12:00.000Z';
  it('改成几份、沽清、改回不限量、一键恢复各写一句；今天没改过；升级前的服务端不带', () => {
    expect(lastChangeText({ at, staffName: '林兰', remaining: 2, restoreAll: false }, t)).toBe('10:12 林兰 改成剩 2 份');
    expect(lastChangeText({ at, staffName: '林兰', remaining: 0, restoreAll: false }, t)).toBe('10:12 林兰 改成已沽清');
    expect(lastChangeText({ at, staffName: '林兰', remaining: null, restoreAll: false }, t)).toBe('10:12 林兰 改回不限量');
    expect(lastChangeText({ at, staffName: null, remaining: null, restoreAll: true }, t)).toBe('10:12 （账号已删） 全部恢复（改回不限量）');
    expect(lastChangeText(null, t)).toBe('今天没改过');
    expect(lastChangeText(undefined, t)).toBeNull();
  });
});

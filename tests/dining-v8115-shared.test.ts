// 下单、退菜按出品口的共用判断（docs/DINING_V8115.md 第 4 节、docs/FRONTDESK_V8117.md 第 2 节）：不要数据库。
//   · 加料在不能下单的出品口（ZT26）：写明「不能在水吧下单」、不能选；
//   · 娱乐部在餐厅只点、只退酒水（店主 2026-12-31，issue #1230）：只按小分类认酒水，不看菜名；整个餐厅的下单、退菜权限自动含酒水。

import { describe, expect, it } from 'vitest';
import { diningOutletsOf, diningSlotOf, isRestaurantDrinkSlot, type DiningSlot } from '../src/shared/dining';
import { canOrderSlot, orderDrinksOnly, orderOutletLabel, orderOutletsOf, outletBlockedText, segmentTableHistory, type TableHistoryEntry } from '../src/shared/dining-v8115';
import { canVoidSlot, VOID_PERMISSIONS, voidBlockedText, voidOutletsOf } from '../src/shared/frontdesk-v8117';
import type { Permission } from '../src/shared/permissions';

const having =
  (...mine: Permission[]) =>
  (p: Permission) =>
    mine.includes(p);
const food: DiningSlot = { outlet: 'restaurant', group: '餐饮' };
const drink: DiningSlot = { outlet: 'restaurant', group: '酒水' };
const water: DiningSlot = { outlet: 'water', group: '手作饮料' };
const fruit: DiningSlot = { outlet: 'fruit', group: '' };

/** 娱乐部的下单、退菜权限 */
const ent = having('dining.orderRestaurantDrinks', 'dining.orderWater', 'dining.orderFruit', 'dining.voidRestaurantDrinks', 'dining.voidWater', 'dining.voidFruit');
const full = having('dining.orderRestaurant', 'dining.orderWater', 'dining.orderFruit', 'dining.voidRestaurant', 'dining.voidWater', 'dining.voidFruit');

describe('加料在不能下单的出品口（ZT26）', () => {
  it('写明是哪一处；能下单的、不知道在哪一处的（菜单里没有这道菜）为 null', () => {
    expect(outletBlockedText(water, having('dining.orderRestaurant'))).toBe('不能在水吧下单');
    expect(outletBlockedText(food, having('dining.orderWater', 'dining.orderFruit'))).toBe('不能在餐厅下单');
    expect(outletBlockedText(drink, having('dining.orderWater', 'dining.orderFruit'))).toBe('不能在餐厅下单');
    expect(outletBlockedText(fruit, having('dining.orderRestaurant', 'dining.orderWater'))).toBe('不能在果吧下单');
    expect(outletBlockedText(fruit, having('dining.orderWater', 'dining.orderFruit'))).toBeNull();
    expect(outletBlockedText(undefined, having())).toBeNull();
    expect(outletBlockedText(null, having('dining.orderRestaurant'))).toBeNull();
  });
});

describe('餐厅的酒水：按小分类认（isRestaurantDrinkSlot，issue #1230）', () => {
  it('小分类带「酒」「饮料」「饮品」的是酒水', () => {
    for (const group of ['酒水', '啤酒', '白酒', '红酒', '洋酒', '饮料', '瓶装饮料', '饮品', '酒水饮料', '餐饮酒水']) expect(isRestaurantDrinkSlot({ outlet: 'restaurant', group }), group).toBe(true);
  });
  it('餐品的小分类不是，带「酒」字但写着是吃的也不是；「餐饮」是菜的统称，没写小分类的当餐品', () => {
    for (const group of ['餐饮', '热菜', '凉菜', '主食', '烧烤', '小吃', '早茶', '茶点', '下酒菜', '佐酒小食', '酒水套餐', ''])
      expect(isRestaurantDrinkSlot({ outlet: 'restaurant', group }), group || '（空）').toBe(false);
  });
  it('水吧、果吧的不算餐厅酒水', () => {
    expect(isRestaurantDrinkSlot({ outlet: 'water', group: '调酒' })).toBe(false);
    expect(isRestaurantDrinkSlot({ outlet: 'water', group: '手作饮料' })).toBe(false);
    expect(isRestaurantDrinkSlot(fruit)).toBe(false);
  });

  it('归不到自己小分类的菜当餐品：名单里第一个是酒水类也不算酒水；认得出是酒水的归到酒水类', () => {
    const outlets = diningOutletsOf({ outletGroups: { restaurant: ['酒水饮料', '热菜', '主食'], water: ['手作饮料'] } });
    // 存的小分类从名单里去掉了
    expect(diningSlotOf({ outlet: 'restaurant', group: '烧烤', category: null }, outlets)).toMatchObject({ group: '热菜' });
    expect(diningSlotOf({ outlet: 'restaurant', group: '啤酒', category: null }, outlets)).toMatchObject({ group: '酒水饮料' });
    // 后台没设分类的，按价目分类、档口推
    expect(diningSlotOf({ outlet: null, group: null, category: '餐饮', stationName: '热菜' }, outlets)).toMatchObject({ outlet: 'restaurant', group: '热菜' });
    expect(diningSlotOf({ outlet: null, group: null, category: '酒水', stationName: '热菜' }, outlets)).toMatchObject({ outlet: 'restaurant', group: '酒水饮料' });
    // 名单里没有酒水类的，归第一个
    expect(diningSlotOf({ outlet: null, group: null, category: '酒水' }, diningOutletsOf({ outletGroups: { restaurant: ['热菜', '主食'] } }))).toMatchObject({ group: '热菜' });
  });
  it('名单里只剩酒水类：餐品的小分类留空、不归到酒水（菜都停售以后分类会从名单里去掉，已挂账的还在账上，Codex P1）', () => {
    const drinksOnly = diningOutletsOf({ outletGroups: { restaurant: ['酒水', '精品酒'], water: ['手作饮料'] } });
    for (const i of [
      { outlet: 'restaurant', group: '热菜', category: '酒水' },
      { outlet: 'restaurant', group: null, category: null },
      { outlet: null, group: null, category: '餐饮', stationName: '热菜' },
      { outlet: null, group: null, category: null },
    ]) {
      const s = diningSlotOf(i, drinksOnly);
      expect(s, JSON.stringify(i)).toMatchObject({ outlet: 'restaurant', group: '' });
      expect(isRestaurantDrinkSlot(s), JSON.stringify(i)).toBe(false);
      expect(canOrderSlot(ent, s) || canVoidSlot(ent, s), JSON.stringify(i)).toBe(false);
    }
    // 去掉了的酒水类照旧归到酒水
    expect(diningSlotOf({ outlet: 'restaurant', group: '啤酒', category: null }, drinksOnly)).toMatchObject({ group: '酒水' });
  });
});

describe('只能在餐厅点酒水、退酒水（娱乐部）', () => {
  it('下单：餐厅的酒水、水吧、果吧能点，餐品不能；餐厅那一处叫「酒水」', () => {
    expect([food, drink, water, fruit].map((s) => canOrderSlot(ent, s))).toEqual([false, true, true, true]);
    expect(orderDrinksOnly(ent)).toBe(true);
    expect(orderOutletsOf(ent)).toEqual(['restaurant', 'water', 'fruit']);
    expect(orderOutletsOf(ent).map((o) => orderOutletLabel(o, ent))).toEqual(['酒水', '水吧', '果吧']);
    expect(outletBlockedText(food, ent)).toBe('在餐厅只能点酒水');
    expect(outletBlockedText(drink, ent)).toBeNull();
  });
  it('退菜：餐厅的酒水能退、餐品不能；只知道是餐厅、不知道小分类的页面不拦，服务端核对', () => {
    expect([food, drink, water, fruit].map((s) => canVoidSlot(ent, s))).toEqual([false, true, true, true]);
    expect(voidOutletsOf(ent)).toEqual(['restaurant', 'water', 'fruit']);
    expect(VOID_PERMISSIONS).toContain('dining.voidRestaurantDrinks');
    expect(voidBlockedText(food, ent)).toBe('在餐厅只能退酒水，不能退餐品');
    expect(voidBlockedText(drink, ent)).toBeNull();
    expect(voidBlockedText({ outlet: 'restaurant' }, ent)).toBeNull();
    expect(voidBlockedText({ outlet: null }, ent)).toBeNull();
  });
  it('有整个餐厅的下单、退菜权限的照旧：餐品、酒水都能点能退，那一处还叫「餐厅」', () => {
    for (const can of [full, (p: Permission) => full(p) || ent(p)]) {
      expect([food, drink, water, fruit].map((s) => [canOrderSlot(can, s), canVoidSlot(can, s)])).toEqual([
        [true, true],
        [true, true],
        [true, true],
        [true, true],
      ]);
      expect(orderDrinksOnly(can)).toBe(false);
      expect(orderOutletLabel('restaurant', can)).toBe('餐厅');
    }
  });
  it('两样都没有的：餐厅的酒水也不能点、不能退', () => {
    const none = having('dining.orderWater', 'dining.voidWater');
    expect(canOrderSlot(none, drink)).toBe(false);
    expect(canVoidSlot(none, drink)).toBe(false);
    expect(orderOutletsOf(none)).toEqual(['water']);
    expect(voidOutletsOf(none)).toEqual(['water']);
    expect(voidBlockedText({ outlet: 'restaurant' }, none)).toBe('不能退餐厅的菜');
  });
});

describe('桌台历史按开台到清台分段（segmentTableHistory，2027-01-02）', () => {
  const entry = (at: string, kind: TableHistoryEntry['kind'], sessionNo: string | null, text: string): TableHistoryEntry => ({
    at,
    kind,
    sessionNo,
    text,
    operatorName: '演示',
  });

  it('按开台 → 结账 → 清台切分轮次，维修恢复单独成块，反结账回到用餐中，撤台归为已撤台', () => {
    const entries: TableHistoryEntry[] = [
      entry('2027-01-02T01:00:00Z', 'open', 'KT-1', '开台 4 人'),
      entry('2027-01-02T01:50:00Z', 'checkout', 'KT-1', '结账 ¥288'),
      entry('2027-01-02T02:00:00Z', 'clear', null, '清台完成'),
      entry('2027-01-02T02:10:00Z', 'maintenance', null, '桌脚松动'),
      entry('2027-01-02T02:30:00Z', 'restore', null, '已修好'),
      entry('2027-01-02T03:00:00Z', 'open', 'KT-2', '开台 2 人'),
      entry('2027-01-02T03:05:00Z', 'cancel', 'KT-2', '客人换桌撤台'),
      entry('2027-01-02T04:00:00Z', 'open', 'KT-3', '开台 6 人'),
      entry('2027-01-02T04:40:00Z', 'checkout', 'KT-3', '结账 ¥520'),
      entry('2027-01-02T04:45:00Z', 'checkout_void', 'KT-3', '反结账加菜'),
    ];

    const segs = segmentTableHistory(entries, true);
    expect(segs.map((s) => (s.type === 'cycle' ? `cycle:${s.round}:${s.sessionNo}:${s.status}` : `solo:${s.entries.length}`))).toEqual([
      'cycle:3:KT-3:active',
      'cycle:2:KT-2:cancelled',
      'solo:2',
      'cycle:1:KT-1:done',
    ]);
    const c1 = segs[3]!;
    if (c1.type === 'cycle') {
      expect(c1.clearedAt).toBe('2027-01-02T02:00:00Z');
      expect(c1.entries.map((x) => x.kind)).toEqual(['open', 'checkout', 'clear']);
    }
    const rev = segmentTableHistory(entries, false);
    const c3Rev = rev[0]!;
    if (c3Rev.type === 'cycle') {
      expect(c3Rev.entries.map((x) => x.kind)).toEqual(['checkout_void', 'checkout', 'open']);
    }
  });
});

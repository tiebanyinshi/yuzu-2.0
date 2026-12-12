// 餐饮菜单与包房套餐第 1 批（店主 2026-12-12 RS1–RS3，docs/DINING_ROOM_SETS.md 第 3 节）：点单页「餐段 → 小分类」两级与按楼层列菜的纯函数。
//   · 一道菜按售卖餐段归：勾了几餐在几餐下面；全天、没按餐段卖的每一餐都列；
//   · 出品口里没有按餐段卖的菜，不列餐段；页签按早午晚夜宵排；
//   · 默认停在现在这一餐；两餐中间停在下一餐；夜宵跨零点照旧算夜宵；
//   · 楼层：限了分区的菜只在那几个分区列，没限的哪都列；没定楼层不过滤，桌没有分区只列没限的。

import { describe, expect, it } from 'vitest';
import { DEFAULT_MEAL_PERIODS } from '../src/shared/dining-meals';
import { defaultMeal, dishMeals, inMeal, mealNow, mealTabsOf, onFloor } from '../src/shared/menu-tiers';

const at = (h: number, m = 0) => h * 60 + m;
const periods = DEFAULT_MEAL_PERIODS; // 早 6:00–10:30、午 11:00–14:30、晚 17:00–21:00、夜宵 22:00–2:00

describe('一道菜归哪几餐', () => {
  it('勾了餐段的按勾的；全天、没按餐段卖的每一餐都列', () => {
    expect(dishMeals({ salePeriods: ['lunch', 'dinner'] })).toEqual(['lunch', 'dinner']);
    expect(dishMeals({ salePeriods: ['dinner', 'breakfast'] })).toEqual(['breakfast', 'dinner']);
    expect(dishMeals({ salePeriods: ['all'] })).toBeNull();
    expect(dishMeals({ salePeriods: null })).toBeNull();
    expect(dishMeals({})).toBeNull();
    expect(inMeal({ salePeriods: ['breakfast'] }, 'breakfast')).toBe(true);
    expect(inMeal({ salePeriods: ['breakfast'] }, 'lunch')).toBe(false);
    expect(inMeal({ salePeriods: ['all'] }, 'supper')).toBe(true);
    expect(inMeal({}, 'lunch')).toBe(true);
  });

  it('餐段页签只列有按餐段卖的菜的那几餐，按早午晚夜宵排；全是全天的不列', () => {
    expect(mealTabsOf([{ salePeriods: ['dinner'] }, { salePeriods: ['breakfast'] }, { salePeriods: ['all'] }, {}])).toEqual(['breakfast', 'dinner']);
    expect(mealTabsOf([{ salePeriods: ['all'] }, {}])).toEqual([]);
    expect(mealTabsOf([])).toEqual([]);
  });
});

describe('默认停在哪一餐', () => {
  const tabs = ['breakfast', 'lunch', 'dinner'] as const;
  it('在餐段里的停在这一餐；起止按「含开始、不含结束」', () => {
    expect(mealNow(tabs, periods, at(7))).toBe('breakfast');
    expect(mealNow(tabs, periods, at(11))).toBe('lunch');
    expect(mealNow(tabs, periods, at(14, 30))).toBeNull();
    expect(defaultMeal(tabs, periods, at(12))).toBe('lunch');
  });
  it('两餐中间停在下一餐；晚餐以后到次日早餐前停在早餐', () => {
    expect(defaultMeal(tabs, periods, at(10, 45))).toBe('lunch');
    expect(defaultMeal(tabs, periods, at(15))).toBe('dinner');
    expect(defaultMeal(tabs, periods, at(23))).toBe('breakfast');
    expect(defaultMeal(tabs, periods, at(3))).toBe('breakfast');
  });
  it('夜宵跨零点：零点前后都算夜宵；页签里没有夜宵的不算', () => {
    const withSupper = ['breakfast', 'supper'] as const;
    expect(mealNow(withSupper, periods, at(23, 30))).toBe('supper');
    expect(mealNow(withSupper, periods, at(1))).toBe('supper');
    expect(mealNow(tabs, periods, at(1))).toBeNull();
  });
  it('没有页签为 null；餐段时间找不到的停在第一个', () => {
    expect(defaultMeal([], periods, at(12))).toBeNull();
    expect(defaultMeal(['lunch'], [], at(12))).toBe('lunch');
  });
});

describe('按楼层列菜', () => {
  it('没定楼层都列；限了分区的只在那几个分区列；没限的哪都列；桌没有分区只列没限的', () => {
    const second = { zoneIds: [2] };
    const both = { zoneIds: [2, 3] };
    const any = {};
    expect([second, both, any].map((d) => onFloor(d, undefined))).toEqual([true, true, true]);
    expect([second, both, any].map((d) => onFloor(d, 2))).toEqual([true, true, true]);
    expect([second, both, any].map((d) => onFloor(d, 3))).toEqual([false, true, true]);
    expect([second, both, any].map((d) => onFloor(d, null))).toEqual([false, false, true]);
    expect(onFloor({ zoneIds: [] }, 3)).toBe(true);
  });
});

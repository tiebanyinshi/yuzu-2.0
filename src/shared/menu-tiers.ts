// 餐饮菜单与包房套餐第 1 批（店主 2026-12-12 RS1–RS3，docs/DINING_ROOM_SETS.md 第 3 节）：点单页的「餐段 → 小分类」两级与按楼层列菜。前后端共用。
//   · 一级是餐段：一道菜按自己的售卖餐段归，勾了几餐就在几餐下面列；全天的、没按餐段卖的（自定钟点、没设售卖时间）每一餐下面都列（RS3）；
//   · 一个出品口里一道按餐段卖的菜都没有（水吧、果吧一般如此）不列餐段这一层，和以前一样；
//   · 楼层就是分区（RS1）：限了分区的菜只在那几个分区列；没限的哪一层都列。没定楼层（全部楼层）不过滤（RS2）。

import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, type MealPeriod, type MealPeriodKey } from './dining-meals';
import type { SalePeriod } from './menu-rules';

type WithPeriods = { salePeriods?: readonly SalePeriod[] | null };

/** 一道菜列在哪几餐下面：按餐段卖的是勾的那几餐；全天、没按餐段卖的返回 null（每一餐都列） */
export function dishMeals(d: WithPeriods): MealPeriodKey[] | null {
  const p = d.salePeriods;
  if (!p || p.length === 0 || p.includes('all')) return null;
  const out = MEAL_PERIOD_KEYS.filter((k) => p.includes(k));
  return out.length ? out : null;
}

/** 这道菜在不在这一餐下面列 */
export const inMeal = (d: WithPeriods, meal: MealPeriodKey): boolean => {
  const meals = dishMeals(d);
  return meals === null || meals.includes(meal);
};

/** 一个出品口的餐段页签（按早、午、晚、夜宵排）：只列有按餐段卖的菜的那几餐；一道都没有返回空数组（不列餐段这一层） */
export function mealTabsOf(dishes: readonly WithPeriods[]): MealPeriodKey[] {
  const used = new Set<MealPeriodKey>();
  for (const d of dishes) for (const m of dishMeals(d) ?? []) used.add(m);
  return MEAL_PERIOD_KEYS.filter((k) => used.has(k));
}

export const mealLabel = (k: MealPeriodKey): string => MEAL_PERIOD_LABELS[k];

const inSpan = (p: Pick<MealPeriod, 'start' | 'end'>, minute: number) => (p.start === p.end ? false : p.start < p.end ? minute >= p.start && minute < p.end : minute >= p.start || minute < p.end);

/** 此刻落在哪一餐（只看页签里有的；起止一样的餐段不算）；不在任何一餐里为 null */
export function mealNow(tabs: readonly MealPeriodKey[], periods: readonly Pick<MealPeriod, 'key' | 'start' | 'end'>[], minute: number): MealPeriodKey | null {
  return tabs.find((k) => periods.some((p) => p.key === k && inSpan(p, minute))) ?? null;
}

/**
 * 打开点单页默认停在哪一餐：此刻在哪一餐就是哪一餐；两餐中间停在下一个开始的；餐段时间找不到的停在第一个页签。
 * 页签为空返回 null
 */
export function defaultMeal(tabs: readonly MealPeriodKey[], periods: readonly Pick<MealPeriod, 'key' | 'start' | 'end'>[], minute: number): MealPeriodKey | null {
  if (tabs.length === 0) return null;
  const now = mealNow(tabs, periods, minute);
  if (now) return now;
  let best: { key: MealPeriodKey; wait: number } | null = null;
  for (const k of tabs) {
    const p = periods.find((x) => x.key === k);
    if (!p || p.start === p.end) continue;
    const wait = (p.start - minute + 1440) % 1440;
    if (!best || wait < best.wait) best = { key: k, wait };
  }
  return best?.key ?? tabs[0]!;
}

/** 按楼层（分区）列菜：zoneId 为 undefined 是没定楼层（都列）；为 null 是这张桌没有分区（只列没限分区的菜，与下单时一样） */
export function onFloor(d: { zoneIds?: readonly number[] }, zoneId: number | null | undefined): boolean {
  if (zoneId === undefined || !d.zoneIds || d.zoneIds.length === 0) return true;
  return zoneId !== null && d.zoneIds.includes(zoneId);
}

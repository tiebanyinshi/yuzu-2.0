// 菜单配置第 3a 批（店主 2026-12-10 MC8、MC11、MC12，docs/MENU_CONFIG.md 第 3.5、3.8 节）：点单规则。
//   · 点单分类（餐厅 · 餐饮、水吧 · 糖水、果吧……）在每个分区能不能点：收费分区「能 / 不能」，自助分区「免费 / 收钱，记手牌 / 不能点」；
//     没设过的按默认，和升级前一样——收费分区都能点，自助分区餐厅的菜免费、水吧果吧不能点（升级前自助桌只点餐厅的菜）；
//     关掉一个分区的自助开关（MC12）：「免费、收钱」按「能」，「不能点」按「不能」；
//   · 按餐段卖（MC8）：每道菜勾「全天」或勾卖的几个餐段（早、午、晚、夜宵，时间读餐饮规则的餐段），两个餐段中间的空档不卖；
//     没勾过的照旧看原来的「售卖时段」（自定钟点，没设的全天）。

import type { DiningOutlet, DiningSlot } from './dining';
import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, type MealPeriod } from './dining-meals';
import { inWindow, onSaleAt, windowsText, type DishWindow } from './dining-v8139';

export const CATEGORY_ACCESS = ['on', 'charge', 'off'] as const;
/** on = 能（自助分区里是免费）；charge = 收钱，记手牌（只在自助分区有意义，第 3b 批起能选）；off = 不能点 */
export type CategoryAccess = (typeof CATEGORY_ACCESS)[number];
export const isCategoryAccess = (v: unknown): v is CategoryAccess => typeof v === 'string' && (CATEGORY_ACCESS as readonly string[]).includes(v);

/** 第 3a 批能选的（「收钱，记手牌」要等第 3b 批把自助桌记手牌做好） */
export const SELECTABLE_ACCESS: readonly CategoryAccess[] = ['on', 'off'];

/** 没设过的一格按默认（和升级前一样）：收费分区都能点；自助分区餐厅的菜免费、水吧果吧不能点 */
export const defaultAccess = (slot: Pick<DiningSlot, 'outlet'>, buffet: boolean): CategoryAccess => (buffet && slot.outlet !== 'restaurant' ? 'off' : 'on');

/** 一格实际怎么算：设过的照设的，没设过的按默认；收费分区里「收钱」按「能」（MC12） */
export function effectiveAccess(stored: CategoryAccess | undefined, slot: Pick<DiningSlot, 'outlet'>, buffet: boolean): CategoryAccess {
  const a = stored ?? defaultAccess(slot, buffet);
  return !buffet && a === 'charge' ? 'on' : a;
}

export const accessLabel = (a: CategoryAccess, buffet: boolean): string => (buffet ? { on: '免费', charge: '收钱，记手牌', off: '不能点' }[a] : a === 'off' ? '不能' : '能');

/** 后台「餐饮设置 → 分类」：分区（列）× 点单分类（行），每格设过的值 */
export interface CategoryRulesAdmin {
  zones: { id: number; name: string; buffet: boolean; active: boolean }[];
  slots: { key: string; label: string; outlet: DiningOutlet }[];
  /** 分区编号 → 分类编码 → 设过的值（没设过的不在里面，按默认算） */
  rules: Record<string, Record<string, CategoryAccess>>;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** 保存：带上的分区整列替换（带上的每一格都记成设过的） */
export interface CategoryRulesInput {
  zones: { zoneId: number; cells: Record<string, CategoryAccess> }[];
}

// ───────────── 按餐段卖（MC8） ─────────────

export const SALE_PERIOD_KEYS = ['all', ...MEAL_PERIOD_KEYS] as const;
/** all = 全天；其余为餐段 */
export type SalePeriod = (typeof SALE_PERIOD_KEYS)[number];
export const isSalePeriod = (v: unknown): v is SalePeriod => typeof v === 'string' && (SALE_PERIOD_KEYS as readonly string[]).includes(v);
export const SALE_PERIOD_LABELS: Record<SalePeriod, string> = { all: '全天', ...MEAL_PERIOD_LABELS };

/** 整理勾的餐段：去重、按早午晚夜宵排；勾了全天只留全天；空的返回 null（不按餐段卖） */
export function normalizeSalePeriods(list: readonly SalePeriod[] | null | undefined): SalePeriod[] | null {
  if (!list || list.length === 0) return null;
  if (list.includes('all')) return ['all'];
  return MEAL_PERIOD_KEYS.filter((k) => list.includes(k));
}

/** 按餐段卖的菜对应的售卖时段：全天为空数组（不限）；其余为勾的几个餐段此刻的起止（跨零点的夜宵照原样，不在零点断开） */
export function salePeriodWindows(periods: readonly SalePeriod[], mealPeriods: readonly MealPeriod[]): DishWindow[] {
  if (periods.includes('all')) return [];
  const out: DishWindow[] = [];
  for (const k of MEAL_PERIOD_KEYS) {
    if (!periods.includes(k)) continue;
    const p = mealPeriods.find((m) => m.key === k);
    if (p && p.start !== p.end) out.push({ start: p.start, end: p.end });
  }
  return out;
}

/**
 * 一道菜实际的售卖时段（点单页灰显、写几点卖用）：按餐段卖的按餐段算（全天为空数组）；没按餐段卖的照旧用自己的售卖时段（没设为空）。
 * 空 = 全天都卖（与 onSaleAt 的约定一样）
 */
export function effectiveSaleWindows(item: { salePeriods?: readonly SalePeriod[] | null; saleWindows?: readonly DishWindow[] | null }, mealPeriods: readonly MealPeriod[]): DishWindow[] {
  if (item.salePeriods && item.salePeriods.length) return salePeriodWindows(item.salePeriods, mealPeriods);
  return item.saleWindows ? [...item.saleWindows] : [];
}

/**
 * 这一刻（一天里第几分钟）能不能卖：按餐段卖的——勾了全天的都卖，其余落在勾的某个餐段里才卖（两个餐段中间的空档不卖；
 * 勾的餐段在餐饮规则里找不到的按不卖算，不会变成全天）；没按餐段卖的照旧看售卖时段（没设的全天）
 */
export function onSaleNow(item: { salePeriods?: readonly SalePeriod[] | null; saleWindows?: readonly DishWindow[] | null }, mealPeriods: readonly MealPeriod[], minute: number): boolean {
  if (item.salePeriods && item.salePeriods.length) {
    if (item.salePeriods.includes('all')) return true;
    return salePeriodWindows(item.salePeriods, mealPeriods).some((w) => inWindow(w, minute));
  }
  return onSaleAt(item.saleWindows, minute);
}

export const salePeriodsText = (periods: readonly SalePeriod[]): string => (periods.includes('all') ? '全天' : periods.map((p) => SALE_PERIOD_LABELS[p]).join('、'));

/** 按餐段卖的菜现在点不了（DISH_NOT_ON_SALE）：「「炸酱面」只在午餐、晚餐卖（11:00–14:30、17:00–21:00），现在点不了，请换一道菜」 */
export const notInPeriodText = (label: string, periods: readonly SalePeriod[], windows: readonly DishWindow[]) =>
  `${label}只在${salePeriodsText(periods)}卖（${windowsText(windows)}），现在点不了，请换一道菜`;

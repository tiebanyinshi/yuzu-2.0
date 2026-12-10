// 门票、夜间票与餐价回到「全品类价目表 → 门店价格」里看（店主 2026-12-11，PL1–PL5，docs/PRICE_CATALOG.md 第 12 节）。
// 只看不改：门票、夜间票还是只在「价目与套餐 → 门票」配，餐价只在「餐饮 → 餐段」配（1206-03 的规矩不变，PL1）；
// 价目表里每一行带一个门店的项目编码（MD 开头，与价目表同一个计数接着往下排，发了就不变，PL2），点一行跳到配它的那一页。
// 编码登记在 price_item_codes，名称键写成「ticket:票种编号」「meal:餐段」（不随改名、改价变）。

import { ticketPriceText, ticketWindowText, type TicketType } from './checkout';
import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, mealPeriodRange, type MealPeriod, type MealPeriodKey } from './dining-meals';
import { formatYuan } from './money';

export type StoreLinkedKind = 'ticket' | 'night' | 'meal';
export const STORE_LINKED_KIND_LABELS: Record<StoreLinkedKind, string> = { ticket: '门票', night: '夜间票', meal: '餐票' };

/** 编码登记的名称键：票种按编号（改名不变）、餐段按四段的英文名 */
export const storeLinkedKey = {
  ticket: (id: number) => `ticket:${id}`,
  meal: (k: MealPeriodKey) => `meal:${k}`,
};

/** 四段餐的名称键，按早、午、晚、夜宵的顺序（补号也按这个顺序） */
export const MEAL_LINKED_KEYS: readonly string[] = MEAL_PERIOD_KEYS.map((k) => storeLinkedKey.meal(k));

export interface StoreLinkedRow {
  kind: StoreLinkedKind;
  /** 编码登记的名称键（ticket:12、meal:breakfast） */
  key: string;
  /** 门店的项目编码（MD0002）；还没补上号的为空（应用启动时补） */
  code: string | null;
  name: string;
  /** 时长、含哪几餐、晚餐另收多少、时段，几样用「；」隔开 */
  detail: string;
  /** 页面上那一句价（「12 小时 ¥168」「夜间一口价 ¥599」「¥99」） */
  priceText: string;
  /** 导出时价格那一格（分）；两档的门票、免票为空，照 priceText 写 */
  price: number | null;
  /** 导出时「时间」那一格：夜间票的时段、餐段的起止 */
  time: string;
  active: boolean;
  /** 去哪一页改 */
  link: '/admin/catalog/tickets' | '/admin/dining/settings';
}

/** 一种票的说明：含哪几餐、另收的餐价、含畅玩券、时段，再接备注 */
function ticketDetail(t: TicketType): string {
  const parts: string[] = [];
  if (t.hours === 6) parts.push('含畅玩券');
  if (t.meals12h > 0 || t.meals24h > 0) parts.push(`含餐（${t.mealPeriods.length > 0 ? t.mealPeriods.map((k) => MEAL_PERIOD_LABELS[k]).join('、') : '四餐都含'}）`);
  else parts.push('不含餐');
  for (const k of MEAL_PERIOD_KEYS) {
    const p = t.mealPrices[k];
    if (p !== undefined) parts.push(`${MEAL_PERIOD_LABELS[k]}另收 ${formatYuan(p)}`);
  }
  if (t.isDefault) parts.push('接待默认');
  if (t.note.trim()) parts.push(t.note.trim());
  return parts.join('；');
}

/** 票种 → 门店价格里的一行（时段票写成夜间票） */
export function ticketLinkedRow(t: TicketType, code: string | null): StoreLinkedRow {
  const night = t.windowStart !== null && t.windowEnd !== null;
  const one = t.hours === 6 || t.hours === 12 ? t.price12h : t.hours === 24 ? t.price24h : night && t.price12h === t.price24h ? t.price12h : null;
  return {
    kind: night ? 'night' : 'ticket',
    key: storeLinkedKey.ticket(t.id),
    code,
    name: t.name,
    detail: ticketDetail(t),
    priceText: ticketPriceText(t),
    price: one,
    time: night ? ticketWindowText({ start: t.windowStart!, end: t.windowEnd! }) : '',
    active: t.active,
    link: '/admin/catalog/tickets',
  };
}

/** 餐段 → 门店价格里的一行（单买这一餐的价；0 元 = 这一段不供餐） */
export function mealLinkedRow(p: MealPeriod, code: string | null): StoreLinkedRow {
  const detail = p.price <= 0 ? '不供餐' : p.sellAlone ? '没含这一餐的客人照这个价收' : '不单独计费';
  return {
    kind: 'meal',
    key: storeLinkedKey.meal(p.key),
    code,
    name: MEAL_PERIOD_LABELS[p.key],
    detail,
    priceText: p.price > 0 ? formatYuan(p.price) : '不供餐',
    price: p.price > 0 ? p.price : null,
    time: mealPeriodRange(p),
    active: p.price > 0,
    link: '/admin/dining/settings',
  };
}

/** 搜索：名称、编码、说明、类型里有这几个字 */
export function storeLinkedMatches(r: StoreLinkedRow, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [r.name, r.code ?? '', r.detail, STORE_LINKED_KIND_LABELS[r.kind], r.time].some((v) => v.toLowerCase().includes(s));
}

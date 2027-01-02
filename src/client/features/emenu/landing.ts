// 下单没成时人留在哪（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2.4 节）：能改的留在原地改，桌变了的回选桌页。
// 只管门店系统明确拒绝的（都没有记账、没有出单）；不知道成没成的一律是「结果待确认」，不走这里。

import type { ApiError } from '../../lib/api';

/**
 * pin 确认框，密码重输；tag 确认框，改手牌；cart 回「未下单」，菜单当场刷新；
 * desk 说明原因以后回选桌页，没下单的菜留在平板上；stay 确认框，原样再点就行（系统忙、没发出去、别的）
 */
export type Landing = 'pin' | 'tag' | 'cart' | 'desk' | 'stay';

const LANDINGS: Record<Exclude<Landing, 'stay'>, ReadonlySet<string>> = {
  pin: new Set(['PIN_INVALID', 'PIN_LOCKED', 'PIN_NO_PERMISSION', 'PIN_NOT_FOR_TABLET', 'STAFF_INACTIVE']),
  tag: new Set(['TAG_NOT_IN_STORE', 'TAG_AMBIGUOUS', 'TAG_CHANGED', 'TAG_AWAY_LOCKED', 'TAG_REQUIRED', 'VISIT_CLOSED', 'VISIT_CHANGED', 'VISIT_NOT_FOUND', 'BILL_LOCKED', 'BILL_CLOSED']),
  cart: new Set([
    'PRICE_CHANGED',
    'EMENU_CHANGED',
    'DRINK_TAG_REQUIRED',
    'DRINK_ADDON_SEPARATE',
    'OUTLET_FORBIDDEN',
    'ITEM_GENDER',
    'REMARK_TOO_LONG',
    'REMARK_OPTION_INVALID',
    'REMARK_OPTIONS_TOO_LONG',
  ]),
  desk: new Set(['TAG_SEATED', 'MENU_ENDED', 'MENU_STOPPED', 'EMENU_DISABLED', 'ZONE_INACTIVE', 'TABLES_DISABLED', 'DINING_DISABLED']),
};

export function landingOf(code: string): Landing {
  for (const where of ['pin', 'tag', 'cart', 'desk'] as const) if (LANDINGS[where].has(code)) return where;
  // 菜的拒绝码都以 DISH_ 开头、桌的都以 TABLE_ 开头：以后新加的照样落在对的地方
  return code.startsWith('DISH_') ? 'cart' : code.startsWith('TABLE_') ? 'desk' : 'stay';
}

/** 门店系统说的是哪几道菜（价目项目编号）：「未下单」里把那几行标出来；没说的为空 */
export function refusedItems(error: Pick<ApiError, 'details'>): number[] {
  const { itemId, itemIds } = error.details ?? {};
  return [itemId, ...(Array.isArray(itemIds) ? (itemIds as unknown[]) : [])].filter((x): x is number => typeof x === 'number');
}

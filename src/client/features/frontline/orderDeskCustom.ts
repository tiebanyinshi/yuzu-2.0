// 点单页（OrderDeskPage）的 F6 临时项目（店主 2026-12-31「做临时项目」，docs/FRONTLINE_ORDER_API.md 第 4 项）：
//   · 菜单上没有的，就地问「名称 价格」（份数写 x2，src/shared/dining-custom.ts），送到现在这个出品口的档口（不止一个就问是哪个）；
//   · 放进菜篮以后和菜一样：改份数、口味备注、等叫加急、整单等叫都照旧；下单时单独一组 customLines 发（body.lines 里只有菜）；
//   · 菜篮里它的「菜品编号」是负数（-1、-2……，只在这一单里用，不发给服务端），页面的 dishOf 照样找得到名字、单价、出品口；
//   · 要「手动输入消费金额」权限；房间点单的水吧果吧（照房态点单交）、自助桌（不收钱）不能加，服务端同样拒绝。
import { DINING_OUTLET_LABELS, type DiningMenu, type DiningOutlet, type MenuDish } from '@shared/dining';
import { MAX_CUSTOM_DISH_NAME, MAX_CUSTOM_DISH_PRICE, MAX_CUSTOM_DISHES, parseCustomDish } from '@shared/dining-custom';
import type { useToast } from '../../components/Toast';
import type { Ask } from './deskKit';
import { sentFlags, type SentLine } from './placedOrder';

type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
type Toast = ReturnType<typeof useToast>;

/** 菜篮里一样临时项目：名称、单价（分）、送到哪个档口 */
export interface CustomItem {
  name: string;
  price: number;
  stationId: number;
  stationName: string;
  outlet: DiningOutlet;
}
type Line = SentLine & { dishId: number; note: string; custom?: CustomItem };

const OUTLETS = Object.keys(DINING_OUTLET_LABELS);
/** 本机记着的菜篮里读出来的长得对不对（orderDeskCart.ts） */
export const isCustomItem = (x: unknown): x is CustomItem => {
  const c = x as CustomItem;
  return (
    !!c &&
    typeof c.name === 'string' &&
    c.name.length > 0 &&
    c.name.length <= MAX_CUSTOM_DISH_NAME &&
    Number.isInteger(c.price) &&
    c.price > 0 &&
    c.price <= MAX_CUSTOM_DISH_PRICE &&
    Number.isInteger(c.stationId) &&
    typeof c.stationName === 'string' &&
    OUTLETS.includes(c.outlet)
  );
};

/** 菜篮里这个负数编号是哪样临时项目：写成一道菜的样子，页面照菜用；找不到为 null */
export function customDishOf(cart: readonly { dishId: number; custom?: CustomItem }[], id: number): MenuDish | null {
  const c = cart.find((l) => l.dishId === id)?.custom;
  return c ? { id, name: c.name, category: '', price: c.price, stationId: c.stationId, stationName: c.stationName, remaining: null, outlet: c.outlet, group: '' } : null;
}

/** 放进菜篮：同名同价同档口、没写备注没标记的那一行加份数；不然另起一行。返回新菜篮和选中哪一行 */
export function putCustom<L extends Line>(cart: readonly L[], item: CustomItem, quantity: number, key: string): { cart: (L | Line)[]; at: number } | { error: string } {
  const at = cart.findIndex((l) => !!l.custom && l.custom.name === item.name && l.custom.price === item.price && l.custom.stationId === item.stationId && !l.note && !Object.keys(sentFlags(l)).length);
  if (at >= 0) return { cart: cart.map((l, i) => (i === at ? { ...l, quantity: Math.min(99, l.quantity + quantity) } : l)), at };
  if (cart.filter((l) => l.custom).length >= MAX_CUSTOM_DISHES) return { error: `一单最多 ${MAX_CUSTOM_DISHES} 样临时项目：先把这一单下了，再加` };
  const dishId = Math.min(0, ...cart.map((l) => l.dishId)) - 1;
  return { cart: [...cart, { key, dishId, quantity, note: '', custom: item } as Line], at: cart.length };
}

/** 发出去的 customLines：单价、份数、备注、标记；没有的不带（与不点临时项目的请求一样） */
export function customLinesOf(sent: readonly Line[]) {
  const lines = sent.flatMap((l) =>
    l.custom
      ? [{ name: l.custom.name, amount: l.custom.price, stationId: l.custom.stationId, ...(l.quantity > 1 ? { quantity: l.quantity } : {}), ...(l.note ? { note: l.note } : {}), ...sentFlags(l) }]
      : [],
  );
  return lines.length ? { customLines: lines } : {};
}

/** 送到哪个档口：这个出品口在用的档口；挂着菜的先算，一道菜都没挂的新店才列全部 */
export function stationsAt(menu: Pick<DiningMenu, 'stations' | 'dishes'> | undefined, outlet: DiningOutlet): { id: number; name: string }[] {
  const here = (menu?.stations ?? []).filter((s) => s.outlet === outlet);
  const used = here.filter((s) => menu!.dishes.some((d) => d.stationId === s.id));
  return used.length ? used : here;
}

/** 这一单现在为什么不能有临时项目；能有为 null。roomOutlet：房间点单照房态点单交的那一处；buffet：点给自助桌 */
export function customBlocked(o: { roomOutlet: DiningOutlet | null; buffet: boolean }): string | null {
  if (o.roomOutlet) return `房间里点${DINING_OUTLET_LABELS[o.roomOutlet]}不能带临时项目，请到收银台「下单」里手动输入`;
  return o.buffet ? '自助桌的账单折成 ¥0，临时项目收不到：请到收银台「下单」记到客人的手牌上' : null;
}

/** 问名称价格、问档口（只有一个不问）。取消、敲错为 null（敲错的弹一句怎么改） */
export async function askCustom(o: { askFor: AskFor; toast: Toast; outlet: DiningOutlet; stations: { id: number; name: string }[] }): Promise<{ item: CustomItem; quantity: number } | null> {
  const place = DINING_OUTLET_LABELS[o.outlet];
  if (!o.stations.length) return (o.toast({ tone: 'error', title: `${place}没有在用的出品档口`, body: '请店主在「后台 → 餐饮 → 餐饮设置」建一个，或启用停用的' }), null);
  const typed = await o.askFor({
    title: '临时项目',
    prompt: `菜单上没有的，记到${place}。敲名称、空一格、单价；两份在后面写 x2`,
    placeholder: '例如 加一份米饭 3 x2',
  });
  if (typed === null) return null;
  const c = parseCustomDish(typed);
  if ('error' in c) return (o.toast({ tone: 'error', title: '没看懂，没有加上', body: c.error }), null);
  const only = o.stations.length === 1 ? o.stations[0]! : null;
  const pick = only ? String(only.id) : await o.askFor({ title: '送到哪个档口', prompt: `「${c.name}」哪个档口做？`, options: o.stations.map((s) => ({ label: s.name, value: String(s.id) })) });
  if (pick === null) return null;
  // 有选项的问答里也能自己敲：敲档口名同样认
  const s = o.stations.find((x) => String(x.id) === pick || x.name === pick.trim());
  if (!s) return (o.toast({ tone: 'error', title: `没有「${pick}」这个档口`, body: '按数字键选一个' }), null);
  return { item: { name: c.name, price: c.price, stationId: s.id, stationName: s.name, outlet: o.outlet }, quantity: c.quantity };
}

// 8.1.17《浴族系统需求汇总》8.1.15 没做完的部分（docs/FRONTDESK_V8117.md）：前后端共用的常量与小函数。
//   · BW-4 退菜按出品口：退菜：餐厅 / 水吧 / 果吧三项权限；
//   · BW-1 超时加收按小时预填、超时提醒；
//   · BW-2 桌台提醒：维修过了预计恢复时间、待清台太久；
//   · BW-11 本店价改价留痕。
// 金额为分。

import type { PriceTier } from './catalog';
import { dishTierLabel } from './dishes';
import { DINING_OUTLET_KEYS, DINING_OUTLET_LABELS, isRestaurantDrinkSlot, type DiningOutlet, type DiningSlot } from './dining';
import { formatYuan } from './money';
import { BATH_TICKET_HOURS, bathTicketHoursOf, MAX_SURCHARGE_CENTS } from './frontdesk-risk';
import type { Permission } from './permissions';

// ───────────── BW-4 退菜按出品口 ─────────────

/** 退某个出品口的菜的权限（与下单的 OUTLET_ORDER_PERMISSIONS 一一对应） */
export const OUTLET_VOID_PERMISSIONS: Record<DiningOutlet, Permission> = {
  restaurant: 'dining.voidRestaurant',
  water: 'dining.voidWater',
  fruit: 'dining.voidFruit',
};
/** 有任一项就进得来退菜的接口与页面，进来以后逐行核对（canVoidSlot）；「退菜：餐厅酒水」是店主 2026-12-31 给娱乐部的（issue #1230） */
export const VOID_PERMISSIONS: readonly Permission[] = [...DINING_OUTLET_KEYS.map((o) => OUTLET_VOID_PERMISSIONS[o]), 'dining.voidRestaurantDrinks'];

type Can = (p: Permission) => boolean;

/** 在餐厅只能退酒水：有「退菜：餐厅酒水」、没有「退菜：餐厅的菜」 */
export const voidDrinksOnly = (can: Can): boolean => can('dining.voidRestaurantDrinks') && !can('dining.voidRestaurant');

/** 能不能退这道菜：有这个出品口的退菜权限；餐厅的酒水，有「退菜：餐厅酒水」也行。页面与服务端（assertLineVoidPermission）用同一个 */
export const canVoidSlot = (can: Can, slot: DiningSlot): boolean => can(OUTLET_VOID_PERMISSIONS[slot.outlet]) || (voidDrinksOnly(can) && isRestaurantDrinkSlot(slot));

/** 这个岗位能退哪几个出品口的菜（只能退酒水的也算餐厅，是不是酒水再看 voidBlockedText） */
export const voidOutletsOf = (can: Can): DiningOutlet[] => DINING_OUTLET_KEYS.filter((o) => can(OUTLET_VOID_PERMISSIONS[o]) || (o === 'restaurant' && voidDrinksOnly(can)));

/**
 * 不能退这道菜时的一句话。不知道在哪个出品口的当作能退：页面上不拦，服务端核对；
 * 只能退酒水的岗位遇到餐厅的菜、手上又没有小分类（出品单上只有出品口）的也一样，留给服务端
 */
export function voidBlockedText(slot: { outlet: DiningOutlet | null | undefined; group?: string | null }, can: Can): string | null {
  const { outlet, group } = slot;
  if (!outlet || can(OUTLET_VOID_PERMISSIONS[outlet])) return null;
  if (outlet !== 'restaurant' || !voidDrinksOnly(can)) return `不能退${DINING_OUTLET_LABELS[outlet]}的菜`;
  return group == null || canVoidSlot(can, { outlet, group }) ? null : '在餐厅只能退酒水，不能退餐品';
}

// ───────────── BW-1 超时加收与提醒 ─────────────

/** 超时从几小时算起：12 小时（超时在店的第一级） */
export const OVERTIME_FROM_HOURS = 12;
/** 「每超 1 小时加收」最多填多少（分）：¥1,000 */
export const MAX_OVERTIME_HOURLY_CENTS = 100_000;

/**
 * 点「加收」时先填好的金额（BW1）：在店超过 12 小时以后，不足 1 小时按 1 小时算（超 1 分钟算 1 小时）× 每小时的价；
 * 一笔最多 ¥10,000（与手填的上限一样）。没设价、还没超过 12 小时的返回 null（照旧手填）
 */
export function overtimeSurchargeOf(stayMinutes: number, hourlyCents: number): { hours: number; amount: number; capped: boolean } | null {
  const over = stayMinutes - OVERTIME_FROM_HOURS * 60;
  if (hourlyCents <= 0 || over <= 0) return null;
  const hours = Math.ceil(over / 60);
  const raw = hours * hourlyCents;
  return { hours, amount: Math.min(raw, MAX_SURCHARGE_CENTS), capped: raw > MAX_SURCHARGE_CENTS };
}

/**
 * 在店这么多分钟，到了哪一张浴票的提醒（收银台改版 CX37：满 24、48……小时，与手牌板的标红同一份，取代 8.1.17 的 12 / 24 / 72 小时三档）；
 * 没满 24 小时为 null。只记此刻这一张，停机后跨了几张的低的几张算被它盖过，不补记
 */
export const overtimeReminderLevel = (stayMinutes: number): number | null => bathTicketHoursOf(stayMinutes);

/** 超时提醒的备注（经办记录、异常待办里那一句） */
export const overtimeReminderNote = (hours: number) => `在店满 ${hours} 小时，第 ${hours / BATH_TICKET_HOURS + 1} 张浴票开始了，请去看看客人、提醒结账或续时（系统记）`;

// ───────────── BW-2 桌台提醒 ─────────────

/** 「待清台多久算久了」最多填多少分钟 */
export const MAX_DIRTY_ALERT_MINUTES = 240;

/** 一张桌（没在用餐的）要不要提醒：维修过了预计恢复时间（overdue）、待清台太久（dirty_long），带过了几分钟；不用提醒为 null */
export type TableReminder = { kind: 'overdue' | 'dirty_long'; minutes: number };

export function tableReminderOf(
  t: { state: 'available' | 'dirty' | 'maintenance'; maintenanceUntil: string | null; stateSince: string | null },
  now: number,
  dirtyAlertMinutes: number,
): TableReminder | null {
  if (t.state === 'maintenance' && t.maintenanceUntil) {
    const over = now - new Date(t.maintenanceUntil).getTime();
    return over >= 0 ? { kind: 'overdue', minutes: Math.floor(over / 60_000) } : null;
  }
  // 待清台从结账那一刻（state_since）算；升级前就待清台、没有时刻的不提醒
  if (t.state === 'dirty' && t.stateSince) {
    const minutes = Math.floor((now - new Date(t.stateSince).getTime()) / 60_000);
    return minutes >= dirtyAlertMinutes ? { kind: 'dirty_long', minutes } : null;
  }
  return null;
}

/** 餐饮的待办数（桌台这一块）：没在用餐的桌里要提醒的几桌，分两样 */
export function tableTodos(
  tables: readonly { session: unknown; state: 'available' | 'dirty' | 'maintenance'; maintenanceUntil: string | null; stateSince: string | null }[],
  now: number,
  dirtyAlertMinutes: number,
): { overdue: number; dirtyLong: number; total: number } {
  let overdue = 0;
  let dirtyLong = 0;
  for (const t of tables) {
    if (t.session) continue;
    const r = tableReminderOf(t, now, dirtyAlertMinutes);
    if (r?.kind === 'overdue') overdue += 1;
    else if (r?.kind === 'dirty_long') dirtyLong += 1;
  }
  return { overdue, dirtyLong, total: overdue + dirtyLong };
}

// ───────────── BW-11 本店价改价留痕 ─────────────

/** 本店价改价的原因最多几个字（与菜品改价记录一样，2–100） */
export const MAX_STORE_PRICE_REASON = 100;

/** 本店价改价的一句话：「售价 同全公司（¥38.00）→ ¥35.00」「售价 ¥35.00 → 同全公司（¥38.00）」；档名与菜品改价同一写法（dishTierLabel） */
export function storePriceChangeText(c: { tier: PriceTier; oldPrice: number | null; newPrice: number | null; basePrice: number | null }): string {
  const side = (p: number | null) => (p === null ? `同全公司${c.basePrice ? `（${formatYuan(c.basePrice)}）` : ''}` : formatYuan(p));
  return `${dishTierLabel(c.tier)} ${side(c.oldPrice)} → ${side(c.newPrice)}`;
}

/** 改价记录按门店筛：all 全部、hq 全公司的价目、数字是那家店的本店价 */
export type PriceChangeStoreFilter = 'all' | 'hq' | number;

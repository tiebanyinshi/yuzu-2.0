// 后厨总览（店主 2026-12-05「厨房要怎么完善」，docs/KITCHEN_OVERVIEW.md）：一屏看后厨、水吧果吧、自助餐、员工食堂此刻的情况。
// 不加表：后厨与吧台从厨房出品的看板（GET /api/kitchen）现算，自助餐与员工食堂的人数从进餐登记、饭堂打卡数（GET /api/kitchen/headcount）。
// 学开源厨房系统（Odoo 出品屏、URY/Mosaic、POSR 等）里最常用的两样：按等了多久分三色、同一道菜正在做的总份数（all-day count）。

import type { Meal } from './canteen';
import type { MealPeriodKey } from './dining-meals';
import type { DiningOutlet, KitchenItem } from './dining';

/** 等了多久的三档：还早（不到提醒时间的一半）、快到了、超时（到了「下单多少分钟还没出餐标红」） */
export type Aging = 'fresh' | 'aging' | 'late';

export function agingOf(createdAt: string, nowMs: number, warnMinutes: number): Aging {
  const minutes = (nowMs - new Date(createdAt).getTime()) / 60_000;
  if (minutes >= warnMinutes) return 'late';
  return minutes >= warnMinutes / 2 ? 'aging' : 'fresh';
}

/** 一个档口此刻：还没出餐的份数按三档分、出了餐等上菜的份数、等得最久的那道等了几分钟 */
export interface StationLoad {
  stationId: number;
  name: string;
  fresh: number;
  aging: number;
  late: number;
  /** 暂缓（等叫起）的份数：不算等待 */
  held: number;
  /** 出了餐还没上的份数 */
  ready: number;
  oldestMinutes: number | null;
}

/** 正在做的同一道菜合起来几份（all-day count）：一锅能一起做的一眼看出来 */
export interface AllDayCount {
  name: string;
  quantity: number;
}

/** 水吧、果吧此刻：在做的杯数、做好等取的杯数、最久的一杯等了几分钟、在做最多的几样 */
export interface BarLoad {
  outlet: Extract<DiningOutlet, 'water' | 'fruit'>;
  making: number;
  ready: number;
  oldestMinutes: number | null;
  top: AllDayCount[];
}

export interface KitchenSummary {
  stations: StationLoad[];
  allDay: AllDayCount[];
  bars: BarLoad[];
}

const BAR_OUTLETS = ['water', 'fruit'] as const;
const isBar = (k: Pick<KitchenItem, 'outlet'>): k is Pick<KitchenItem, 'outlet'> & { outlet: 'water' | 'fruit' } => k.outlet === 'water' || k.outlet === 'fruit';
const minutesSince = (iso: string, nowMs: number) => Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 60_000));

/** 同一道菜合起来几份（厨房出品屏顶上那一排与总览共用）：按名字加份数，多的在前，一样多的按拼音 */
export function allDayOf(items: readonly Pick<KitchenItem, 'name' | 'quantity'>[], limit: number): AllDayCount[] {
  const by = new Map<string, number>();
  for (const k of items) by.set(k.name, (by.get(k.name) ?? 0) + k.quantity);
  return [...by.entries()]
    .map(([name, quantity]) => ({ name, quantity }))
    .sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, 'zh'))
    .slice(0, limit);
}

type BoardItem = Pick<KitchenItem, 'name' | 'quantity' | 'status' | 'stationId' | 'stationName' | 'createdAt' | 'hold' | 'outlet'>;

/**
 * 从厨房看板现算后厨总览：只看还没上、没退的（待做、制作中、已出餐）。
 * 后厨按档口分（水吧、果吧的单不算进后厨）；没有在做的档口不列。份数按每道菜的数量加。
 */
export function summarizeKitchen(items: readonly BoardItem[], nowMs: number, warnMinutes: number): KitchenSummary {
  const open = items.filter((k) => k.status === 'queued' || k.status === 'cooking' || k.status === 'done');
  const making = (k: BoardItem) => k.status === 'queued' || k.status === 'cooking';
  const kitchen = open.filter((k) => !isBar(k));

  const stations = new Map<number, StationLoad>();
  for (const k of kitchen) {
    const s = stations.get(k.stationId) ?? { stationId: k.stationId, name: k.stationName, fresh: 0, aging: 0, late: 0, held: 0, ready: 0, oldestMinutes: null };
    if (k.status === 'done') s.ready += k.quantity;
    else if (k.hold) s.held += k.quantity;
    else {
      s[agingOf(k.createdAt, nowMs, warnMinutes)] += k.quantity;
      const m = minutesSince(k.createdAt, nowMs);
      s.oldestMinutes = s.oldestMinutes === null ? m : Math.max(s.oldestMinutes, m);
    }
    stations.set(k.stationId, s);
  }

  const bars: BarLoad[] = BAR_OUTLETS.map((outlet) => {
    const mine = open.filter((k) => k.outlet === outlet);
    const cooking = mine.filter(making);
    return {
      outlet,
      making: cooking.reduce((n, k) => n + k.quantity, 0),
      ready: mine.filter((k) => k.status === 'done').reduce((n, k) => n + k.quantity, 0),
      oldestMinutes: cooking.length ? Math.max(...cooking.map((k) => minutesSince(k.createdAt, nowMs))) : null,
      top: allDayOf(cooking, 3),
    };
  });

  return {
    // 超时多的档口排前面，再按等得最久
    stations: [...stations.values()].sort((a, b) => b.late - a.late || (b.oldestMinutes ?? -1) - (a.oldestMinutes ?? -1) || a.name.localeCompare(b.name, 'zh')),
    allDay: allDayOf(
      kitchen.filter((k) => making(k) && !k.hold),
      8,
    ),
    bars,
  };
}

/** 自助餐（餐厅入口的进餐登记）：这一餐段进了几位，含餐抵扣的与照价收的各几位 */
export interface BuffetPeriodCount {
  key: MealPeriodKey;
  label: string;
  /** 时间段，例如 11:00–14:00 */
  range: string;
  included: number;
  paid: number;
}

/** 员工食堂某一餐：打了几次卡（作废的不算） */
export interface CanteenMealCount {
  meal: Meal;
  label: string;
  enabled: boolean;
  eaten: number;
}

export interface KitchenHeadcount {
  businessDate: string;
  buffet: {
    /** 此刻的餐段（不在供餐时间为空） */
    current: MealPeriodKey | null;
    /** 开着的餐段（价钱大于 0 的），按时间先后 */
    periods: BuffetPeriodCount[];
  };
  /** 员工食堂：ERP「员工食堂」模块关着时为空 */
  canteen: {
    current: Meal | null;
    /** 在用的员工人数（这一餐最多吃几位） */
    staff: number;
    meals: CanteenMealCount[];
  } | null;
}

// ───────── 自助餐托盘（8.3.89，docs/KITCHEN_OVERVIEW.md 第 2.2 节） ─────────

export const MAX_TRAY_NAME = 16;
export const TRAY_EVENT_KINDS = ['low', 'refilled'] as const;
export type TrayEventKind = (typeof TRAY_EVENT_KINDS)[number];
export const TRAY_EVENT_LABELS: Record<TrayEventKind, string> = { low: '低了', refilled: '补满了' };

/** 一个托盘：最后一次是「低了」还是「补满了」、什么时候、谁点的；还没点过为空（当作满的） */
export interface BuffetTray {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
  /** 最新的一条：id 用来点的时候核对「还是我看到的那一条」 */
  last: { id: number; kind: TrayEventKind; at: string; staffName: string } | null;
}

/** 补满以后多久算「该看看了」（只提示：颜色从绿变浅，不当成低了） */
export const TRAY_STALE_MINUTES = 45;

/** 托盘此刻的样子：低了（陶土红）、补满不久（松林绿）、补满很久了或还没记过（浅色，提醒去看一眼） */
export function trayState(t: Pick<BuffetTray, 'last'>, nowMs: number): 'low' | 'full' | 'stale' {
  if (!t.last) return 'stale';
  if (t.last.kind === 'low') return 'low';
  return nowMs - new Date(t.last.at).getTime() >= TRAY_STALE_MINUTES * 60_000 ? 'stale' : 'full';
}

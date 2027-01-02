// 8.1.15《浴族系统需求汇总》块 B · 餐饮（docs/DINING_V8115.md）：
//   · B1 桌台动作：桌台多一个状态（可用 / 待清台 / 维修中），并台、拆台、清台、维修、恢复记进 table_events，桌台历史把它与开台、换台、撤台、结账排在一起；
//   · B2 台账合并退菜：台账按类型筛（全部 / 正常 / 退菜 / 赠送 / 折扣），退菜的行带原因、审批与责任岗位，汇总有退菜率；
//   · B3 出品口下单权限与房号：在餐厅 / 水吧 / 果吧下单各一项权限，点单时手牌号、房号至少填一项，整单备注写进这一单每道菜的出品单。

import { DINING_OUTLET_KEYS, DINING_OUTLET_LABELS, isRestaurantDrinkSlot, type DiningOutlet, type DiningSlot } from './dining';
import type { Permission } from './permissions';

// ───────────── B1 桌台状态与动作 ─────────────

/** 桌台的状态：可用、待清台（结账以后，点「清台」回到可用）、维修中（要原因与预计恢复时间）。用餐中看有没有开着的开台 */
export const TABLE_STATES = ['available', 'dirty', 'maintenance'] as const;
export type TableState = (typeof TABLE_STATES)[number];

/** 维修的原因最多几个字；预计恢复时间最远几天以后 */
export const MAX_TABLE_ACTION_REASON = 100;
export const MAX_MAINTENANCE_DAYS = 90;

/** table_events 的种类（只追加） */
export type TableEventKind = 'merge' | 'split' | 'clear' | 'maintenance' | 'restore' | 'room_close' | 'room_reopen';

/** 桌台历史里的一条：table_events 与开台、换台（转入 / 转出）、撤台、结账、反结账 */
export type TableHistoryKind = TableEventKind | 'open' | 'move_in' | 'move_out' | 'cancel' | 'checkout' | 'checkout_void';

export const TABLE_HISTORY_LABELS: Record<TableHistoryKind, string> = {
  open: '开台',
  move_in: '换台转入',
  move_out: '换台转出',
  cancel: '撤台',
  checkout: '结账',
  checkout_void: '反结账',
  merge: '并台',
  split: '拆台',
  clear: '清台',
  maintenance: '维修',
  restore: '恢复',
  room_close: '结单',
  room_reopen: '撤销结单',
};

export interface TableHistoryEntry {
  kind: TableHistoryKind;
  at: string;
  operatorName: string;
  /** 说明：人数与客人、换到哪桌、并入哪桌、维修原因与预计恢复时间、结账单号 */
  text: string;
  /** 这一条关于哪一次开台（清台、维修、恢复没有） */
  sessionNo: string | null;
}

export interface TableHistory {
  tableId: number;
  tableName: string;
  entries: TableHistoryEntry[];
  /** 只列最近这么多条；更早的还有时 truncated 为真 */
  limit: number;
  truncated: boolean;
}

/** 桌台历史一次最多列几条 */
export const TABLE_HISTORY_LIMIT = 200;

export type TableCycleStatus = 'active' | 'dirty' | 'done' | 'cancelled';

export interface TableHistoryCycleBlock {
  type: 'cycle';
  id: string;
  round: number;
  sessionNo: string | null;
  status: TableCycleStatus;
  startedAt: string;
  endedAt: string | null;
  clearedAt: string | null;
  summary: string;
  entries: TableHistoryEntry[];
}

export interface TableHistoryStandaloneBlock {
  type: 'standalone';
  id: string;
  entries: TableHistoryEntry[];
}

export type TableHistorySegment = TableHistoryCycleBlock | TableHistoryStandaloneBlock;

const TABLE_KIND_RANK: Record<TableHistoryKind, number> = {
  open: 0,
  move_in: 0,
  merge: 1,
  split: 1,
  checkout_void: 1,
  room_reopen: 1,
  checkout: 2,
  room_close: 2,
  move_out: 2,
  cancel: 2,
  clear: 3,
  maintenance: 4,
  restore: 5,
};

/** 将桌台历史按「开台 → 用餐流转/结账 → 清台」切分成清晰轮次（最新轮次在上），维修/恢复单独成块 */
export function segmentTableHistory(entries: readonly TableHistoryEntry[], chronologicalInside = true): TableHistorySegment[] {
  const asc = [...entries].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || TABLE_KIND_RANK[a.kind] - TABLE_KIND_RANK[b.kind]);
  const out: TableHistorySegment[] = [];
  const state: { cur: TableHistoryCycleBlock | null; solo: TableHistoryStandaloneBlock | null } = { cur: null, solo: null };
  let round = 0;

  const flushSolo = () => {
    if (state.solo) {
      out.push(state.solo);
      state.solo = null;
    }
  };
  const flushCycle = () => {
    if (state.cur) {
      out.push(state.cur);
      state.cur = null;
    }
  };
  const startCycle = (e: TableHistoryEntry): TableHistoryCycleBlock => {
    flushSolo();
    flushCycle();
    round += 1;
    const next: TableHistoryCycleBlock = {
      type: 'cycle',
      id: `tc-${round}-${e.sessionNo ?? e.at}`,
      round,
      sessionNo: e.sessionNo,
      status: 'active',
      startedAt: e.at,
      endedAt: null,
      clearedAt: null,
      summary: e.kind === 'open' ? e.text : '',
      entries: [e],
    };
    state.cur = next;
    return next;
  };

  for (const e of asc) {
    const cur = state.cur;
    if (e.kind === 'maintenance' || e.kind === 'restore') {
      if (cur && cur.status === 'active') {
        cur.entries.push(e);
      } else {
        flushCycle();
        if (!state.solo) state.solo = { type: 'standalone', id: `ts-${e.at}-${e.kind}`, entries: [] };
        state.solo.entries.push(e);
      }
      continue;
    }
    if (e.kind === 'clear') {
      if (cur && (cur.status === 'dirty' || cur.status === 'active')) {
        cur.entries.push(e);
        cur.status = 'done';
        cur.clearedAt = e.at;
        cur.endedAt = cur.endedAt ?? e.at;
        flushCycle();
      } else {
        flushCycle();
        if (!state.solo) state.solo = { type: 'standalone', id: `ts-${e.at}-clear`, entries: [] };
        state.solo.entries.push(e);
      }
      continue;
    }
    if (e.kind === 'open' || (e.sessionNo && cur?.sessionNo && cur.sessionNo !== e.sessionNo)) {
      startCycle(e);
      continue;
    }
    let target: TableHistoryCycleBlock;
    if (!cur) {
      target = startCycle(e);
    } else {
      cur.entries.push(e);
      if (!cur.sessionNo && e.sessionNo) cur.sessionNo = e.sessionNo;
      target = cur;
    }
    if (e.kind === 'cancel') {
      target.status = 'cancelled';
      target.endedAt = e.at;
      flushCycle();
    } else if (e.kind === 'checkout' || e.kind === 'room_close' || e.kind === 'move_out') {
      target.status = 'dirty';
      target.endedAt = e.at;
    } else if (e.kind === 'checkout_void' || e.kind === 'room_reopen') {
      target.status = 'active';
      target.endedAt = null;
    }
  }
  flushSolo();
  flushCycle();

  return out.reverse().map((b) => ({
    ...b,
    entries: chronologicalInside ? b.entries : [...b.entries].reverse(),
  }));
}

/** 桌台动作（清台、维修、恢复、并台、拆台）的回复：第一次记下的那条（同一编号重提返回同一条） */
export interface TableActionResult {
  /** 桌台记录的编号；平板选桌页改人数、换手牌不记桌台记录，是 null */
  eventId: number | null;
  tableId: number;
  /** edit（平板改人数、换手牌）只在按编号查回时出现，不在桌台记录里 */
  kind: TableEventKind | 'edit';
  at: string;
  replayed: boolean;
}

// ───────────── B2 台账类型、退菜的责任岗位 ─────────────

/** 台账的类型：正常、退菜（作废的明细）、赠送（被签赠券抵掉的行）、折扣（被券或会员折扣抵到的行） */
export const LEDGER_KINDS = ['normal', 'voided', 'gift', 'discount'] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];
export const LEDGER_KIND_LABELS: Record<LedgerKind, string> = { normal: '正常', voided: '退菜', gift: '赠送', discount: '折扣' };

/** 退菜的责任岗位（退菜时选，记在审计里，不改明细表） */
export const VOID_BLAMES = ['waiter', 'kitchen', 'water', 'fruit', 'guest', 'other'] as const;
export type VoidBlame = (typeof VOID_BLAMES)[number];
export const VOID_BLAME_LABELS: Record<VoidBlame, string> = { waiter: '服务员', kitchen: '厨房', water: '水吧', fruit: '果吧', guest: '客人原因', other: '其他' };
export const isVoidBlame = (v: unknown): v is VoidBlame => typeof v === 'string' && (VOID_BLAMES as readonly string[]).includes(v);

/** 退菜率：退菜份数 ÷ 全部份数，另写金额占比（按日期、分类筛完、类型筛之前的那一批算） */
export interface LedgerVoidRate {
  quantity: number;
  amount: number;
  voidedQuantity: number;
  voidedAmount: number;
}

/** 百分比，一位小数（全部是 0 时写「—」） */
export const percentText = (part: number, whole: number) => (whole > 0 ? `${(Math.round((part / whole) * 1000) / 10).toFixed(1)}%` : '—');

// ───────────── B3 按出品口下单、房号、整单备注 ─────────────

/** 在某个出品口下单的权限 */
export const OUTLET_ORDER_PERMISSIONS: Record<DiningOutlet, Permission> = {
  restaurant: 'dining.orderRestaurant',
  water: 'dining.orderWater',
  fruit: 'dining.orderFruit',
};

type Can = (p: Permission) => boolean;

/** 在餐厅只能点酒水（店主 2026-12-31，issue #1230，娱乐部）：有「在餐厅下单（仅酒水）」、没有整个餐厅的下单权限 */
export const orderDrinksOnly = (can: Can): boolean => can('dining.orderRestaurantDrinks') && !can('dining.orderRestaurant');

/** 能不能点这道菜：有这个出品口的下单权限；餐厅的酒水，有「仅酒水」那一项也行。页面与服务端（assertOrderOutlets）用同一个 */
export const canOrderSlot = (can: Can, slot: DiningSlot): boolean => can(OUTLET_ORDER_PERMISSIONS[slot.outlet]) || (orderDrinksOnly(can) && isRestaurantDrinkSlot(slot));

/** 点单页列哪几个出品口：只能点酒水的也有「餐厅」，里面只列酒水（canOrderSlot） */
export const orderOutletsOf = (can: Can): DiningOutlet[] => DINING_OUTLET_KEYS.filter((o) => can(OUTLET_ORDER_PERMISSIONS[o]) || (o === 'restaurant' && orderDrinksOnly(can)));

/** 出品口在下单页上叫什么：只能点酒水的，餐厅那一处叫「酒水」 */
export const orderOutletLabel = (outlet: DiningOutlet, can: Can): string => (outlet === 'restaurant' && orderDrinksOnly(can) ? '酒水' : DINING_OUTLET_LABELS[outlet]);

/**
 * 一道菜（点单页做法 / 加料弹窗里的加料）在不能下单的出品口：写明「不能在水吧下单」，能下单（或菜单里没有这道菜，不知道在哪）为 null。
 * 加料是另外的菜、单独一行下单，服务端逐行核对（ZT26）：弹窗里先标出来、不能选，别等点了下单才被拒
 */
export function outletBlockedText(slot: DiningSlot | null | undefined, can: Can): string | null {
  if (!slot || canOrderSlot(can, slot)) return null;
  return slot.outlet === 'restaurant' && orderDrinksOnly(can) ? '在餐厅只能点酒水' : `不能在${DINING_OUTLET_LABELS[slot.outlet]}下单`;
}

/** 整单备注最多几个字（写进这一单每道菜的出品单） */
export const MAX_ORDER_NOTE = 60;
/** 送达房号最多几个字 */
export const MAX_DELIVER_ROOM = 10;

/** 桌台看板上一张桌的状态（8.1.15 块 B1）；维修时带原因与预计恢复时间 */
export interface TableStateInfo {
  state: TableState;
  maintenanceReason: string | null;
  maintenanceUntil: string | null;
  /** 现在这个状态从什么时候开始（升级前的桌为空） */
  stateSince: string | null;
}

// 后厨完善第二步（8.4.4，店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.3–2.4 节）：损耗快记、备菜到期倒计时。
// 损耗：剩菜（含自助餐收档剩下的）、变质、做坏掉了、客人退回、过期；记菜品、原料的走自动扣料（不开报损单、不走确认，店主 2026-12-06）。
// 备菜：每样能放多久，做好一批点一下，按剩下的时间变色（只在屏幕上变红，不发通知）；倒掉的那一批自动记一条损耗。

export const WASTE_REASONS = ['leftover', 'spoiled', 'dropped', 'returned', 'expired'] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];
export const WASTE_REASON_LABELS: Record<WasteReason, string> = {
  leftover: '剩菜',
  spoiled: '变质',
  dropped: '做坏 / 掉了',
  returned: '客人退回',
  expired: '过期',
};

/** 记的是什么：菜品（价目项目）、原料（物料）、自助餐托盘、备菜的一批 */
export const WASTE_SUBJECTS = ['item', 'material', 'tray', 'prep'] as const;
export type WasteSubject = (typeof WASTE_SUBJECTS)[number];
export const WASTE_SUBJECT_LABELS: Record<WasteSubject, string> = { item: '菜品', material: '原料', tray: '托盘', prep: '备菜' };

/** 菜品、托盘、备菜一次最多记几份 */
export const MAX_WASTE_PORTIONS = 99;
export const MAX_WASTE_VOID_REASON = 100;

/** 记损耗时能选的 */
export interface WasteOptions {
  items: { id: number; name: string; category: string; hasRecipe: boolean }[];
  materials: { id: number; code: string; name: string; unit: string; decimals: 0 | 1 | 2 | 3 }[];
  trays: { id: number; name: string }[];
  /** 原料可以从哪个仓扣（总仓与在用部门的小仓） */
  warehouses: { id: number; name: string }[];
  /** 默认的仓：出品扣料的那个仓 */
  defaultWarehouseId: number;
  /** 自动扣料开着（关着时只记损耗、不扣库存） */
  deducting: boolean;
}

export interface WasteRecord {
  id: number;
  reason: WasteReason;
  subject: WasteSubject;
  name: string;
  qtyMilli: number;
  unit: string;
  staffName: string;
  createdAt: string;
  /** 扣了库存（记过扣料事件） */
  deducted: boolean;
  /** 折成用料的成本（分）；没有「看成本」权限、没扣库存或有物料没成本时为空 */
  costCents: number | null;
  voided: { at: string; by: string; reason: string } | null;
}

export interface WasteDay {
  businessDate: string;
  records: WasteRecord[];
  /** 没作废的，按原因：几笔、成本合计（同 costCents 的规矩） */
  byReason: { reason: WasteReason; count: number; costCents: number | null }[];
  canSeeCost: boolean;
}

// ───────── 备菜 ─────────

export const MAX_PREP_NAME = 16;
export const MIN_SHELF_MINUTES = 5;
export const MAX_SHELF_MINUTES = 7 * 24 * 60;

/** 常用的备菜与能放多久（店主 2026-12-06「按常见的填，我们会改」，PENDING_DECISIONS KW4，待确认） */
export const PREP_PRESETS: readonly { name: string; shelfMinutes: number }[] = [
  { name: '切好的西瓜', shelfMinutes: 120 },
  { name: '切好的果盘', shelfMinutes: 120 },
  { name: '柠檬片', shelfMinutes: 240 },
  { name: '现榨果汁', shelfMinutes: 240 },
  { name: '煮好的珍珠', shelfMinutes: 240 },
  { name: '开封牛奶', shelfMinutes: 1440 },
  { name: '开封椰浆', shelfMinutes: 1440 },
  { name: '调好的酱汁', shelfMinutes: 1440 },
];

export interface PrepBatch {
  id: number;
  madeAt: string;
  shelfMinutes: number;
  madeBy: string;
}

export interface PrepItem {
  id: number;
  name: string;
  shelfMinutes: number;
  sortOrder: number;
  active: boolean;
  /** 还在用的几批，先做的在前 */
  open: PrepBatch[];
}

/** 一批备菜此刻：还早（松林绿）、快到了（剩不到四分之一，柚黄）、过期（陶土红） */
export type PrepState = 'fresh' | 'soon' | 'expired';

/** 还剩多少分钟（过期为负），向下取整 */
export function prepRemainingMinutes(b: Pick<PrepBatch, 'madeAt' | 'shelfMinutes'>, nowMs: number): number {
  return Math.floor((new Date(b.madeAt).getTime() + b.shelfMinutes * 60_000 - nowMs) / 60_000);
}

export function prepState(b: Pick<PrepBatch, 'madeAt' | 'shelfMinutes'>, nowMs: number): PrepState {
  const leftMs = new Date(b.madeAt).getTime() + b.shelfMinutes * 60_000 - nowMs;
  if (leftMs <= 0) return 'expired';
  return leftMs * 4 < b.shelfMinutes * 60_000 ? 'soon' : 'fresh';
}

/** 「还剩 35 分钟」「还剩 3 小时 5 分」「过期 10 分钟」 */
export function prepRemainingText(minutes: number): string {
  const m = Math.abs(minutes);
  const span = m >= 60 ? `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分` : ''}` : `${m} 分钟`;
  return minutes < 0 ? `过期 ${span}` : `还剩 ${span}`;
}

/** 能放多久的写法：「2 小时」「90 分钟」「1 天」 */
export function shelfText(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

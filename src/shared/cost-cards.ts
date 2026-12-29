// 成本卡系统（店主 2026-12-06 第一批；2026-12-09 按店主的样稿重做，docs/COST_CARDS.md 第 10 节，PENDING_DECISIONS「成本卡系统」CC15–CC22）。
// 四个板块（餐饮 / 娱乐 / 康美 / 每日用品）各自点原料、填用量出成本卡；当日勾选「一键出单」；按日期回溯，改价后按原料现价自动重算。
// 原料与采购价是成本卡自己的（cost_items，外联部「填单换价」维护），不再用 ERP 物料；每行成本 = 用量 × 采购价 ÷ 每采购单位含量。
// 权限按板块分（costcard.dining / ent / kangmei / daily），外联部「填单换价」（costcard.price），管理者「全部」（costcard.all）。
// 第三次开发（店主 2026-12-10，docs/COST_CARDS.md 第 11 节）：只管板块的人只看本部门建的卡；历史记录里能修改卡（原卡作废、改好的接替）；
// 建单时可以「设为快捷成本卡」，下次直接点它带出全部原料；「转交成本卡」去掉了。

import type { Permission } from './permissions';

export const COST_BOARDS = ['dining', 'ent', 'kangmei', 'daily'] as const;
export type CostBoard = (typeof COST_BOARDS)[number];
export const COST_BOARD_LABELS: Record<CostBoard, string> = { dining: '餐饮', ent: '娱乐', kangmei: '康美', daily: '每日用品' };
/** 板块下面那一行小字（照样稿） */
export const COST_BOARD_SUBS: Record<CostBoard, string> = { dining: '厨房 / 出品', ent: '茶歇 / 果盘 / 饮品', kangmei: 'SPA / 理疗 / 美容', daily: '客房 / 保洁 / 消耗' };
/** 每个板块的权限：有它的人建这个板块的卡、看这个板块的当日汇总与历史 */
export const COST_BOARD_PERMISSION: Record<CostBoard, Permission> = {
  dining: 'costcard.dining',
  ent: 'costcard.ent',
  kangmei: 'costcard.kangmei',
  daily: 'costcard.daily',
};

/** 一个人能建单、能看卡的板块（「成本卡：全部」是四个） */
export function costBoardsOf(can: (p: Permission) => boolean): CostBoard[] {
  return can('costcard.all') ? [...COST_BOARDS] : COST_BOARDS.filter((b) => can(COST_BOARD_PERMISSION[b]));
}

export const COST_UNITS = ['g', 'ml', 'pc'] as const;
export type CostUnit = (typeof COST_UNITS)[number];

export const MAX_CARD_NAME = 30;
export const MAX_ITEM_NAME = 20;
export const MAX_PACK = 6;
export const MAX_PC_LABEL = 4;
export const MAX_RECIPIENT = 40;
export const MAX_CARD_LINES = 100;
export const MAX_ISSUE_CARDS = 200;
/**
 * 一张卡的成本上限 100 亿元（分）：建单、修改、出单时超过的拒绝（验收 P1 cost-card-unsafe-integer-stored-cents）。
 * 用量、采购价、含量都在上限内时一行最多约 1e16 分，超过 JS 的安全整数；卡不超过它，一次出单 200 张也在安全整数以内，存下的金额与数据库现算的分毫不差
 */
export const MAX_CARD_CENTS = 1_000_000_000_000;
/** 用量上限 100000（克 / 毫升 / 件），千分之一 */
export const MAX_QTY_MILLI = 100_000_000;
/** 采购价上限 100 万元 */
export const MAX_PRICE_CENTS = 100_000_000;
/** 每采购单位含量上限 100 万（克 / 毫升 / 件），千分之一 */
export const MAX_SIZE_MILLI = 1_000_000_000;

/** 原料：采购价是每个采购单位（斤、瓶、包……）的价，一个采购单位含 sizeMilli/1000 克 / 毫升 / 件 */
export interface CostItem {
  id: number;
  board: CostBoard;
  name: string;
  unit: CostUnit;
  pack: string;
  sizeMilli: number;
  /** 按件计量的称呼（条 / 个 / 片 / 双）；不按件的是空的 */
  pcLabel: string;
  priceCents: number;
  /** 最近一次改价（没改过是新增的时刻） */
  priceChangedAt: string;
}

/** 换价流水的一条 */
export interface CostPriceChange {
  id: number;
  itemId: number;
  fromCents: number;
  toCents: number;
  at: string;
  by: string;
}

/** 快捷成本卡：点一下带出那张卡的全部原料与用量 */
export interface CostQuick {
  id: number;
  board: CostBoard;
  /** 部门（照那张卡）；空 = 建卡人没有岗位 */
  dept: string | null;
  deptName: string;
  name: string;
  cardId: number;
  /** 原料与用量（原料删了的照样列着，页面上带不进来） */
  lines: { itemId: number; qtyMilli: number }[];
  /** 最近一次设的人与时刻 */
  updatedBy: string;
  updatedAt: string;
}

export interface CostCardOptions {
  /** 今天的营业日（当日汇总按它） */
  today: string;
  /** 看得到的原料：建单的人是自己的板块，填单换价与管理者是四个板块 */
  items: CostItem[];
  /** 看得到的快捷成本卡（能建单的板块里、本部门的；「全部」看所有部门的） */
  quicks: CostQuick[];
  /** 只看哪个部门的卡（只管板块的人）；空 = 不限部门（「成本卡：全部」、没有岗位的账号） */
  dept: { key: string; name: string } | null;
}

/** 成本卡上的一行（服务端按原料现在的采购价算好） */
export interface CostCardLine {
  /** 仅有库存与成本权限核对旧卡时提供，和新卡的原料编号分开。 */
  materialId?: number;
  /** 原料；迁移 883 以前按 ERP 物料建的旧卡为空 */
  itemId: number | null;
  name: string;
  qtyMilli: number;
  /** 用量的单位：克 / 毫升 / 件的称呼（旧卡是物料的库存单位） */
  qtyUnit: string;
  /** 折算单价（分）：每 100 克 / 100 毫升 / 每件（旧卡是每库存单位） */
  refCents: number;
  /** 折算单价的口径：100g、100ml、件的称呼（旧卡是库存单位） */
  refUnit: string;
  /** 小计（分，按现价） */
  subCents: number;
  /** 原料已删除（按删除前的采购价算） */
  deleted: boolean;
}

export interface CostCard {
  id: number;
  cardNo: string;
  board: CostBoard;
  name: string;
  businessDate: string;
  createdById: number;
  createdBy: string;
  createdAt: string;
  /** 建卡人的部门（照建卡时）；空 = 没有岗位 */
  dept: string | null;
  deptName: string;
  /** 修改过：这张卡接替了原卡，谁改的、什么时候；没改过为空 */
  revisedBy: string | null;
  revisedAt: string | null;
  /** 建单时的成本合计（分） */
  baseTotalCents: number;
  /** 按原料现价重算的成本合计（分）；旧卡（按 ERP 物料建的）不重算，与建单时一样 */
  totalCents: number;
  legacy: boolean;
  /** 旧卡建卡时实际记录的来源，不按名称推测。 */
  source?: { serviceItemId: number | null; recipeId: number | null; incomplete: boolean };
  lines: CostCardLine[];
  /** 最近一次出单的时刻（修改过的连原卡一起算）；没出过单为空 */
  billedAt: string | null;
}

/** 历史记录的日期栏：每天自己建的、别人建的各几张、合计（现价） */
export interface CostCardDay {
  date: string;
  mineCount: number;
  mineCents: number;
  othersCount: number;
  othersCents: number;
}

/** 一键出单的结果：出单号与每张卡按现价的成本 */
export interface CostCardIssue {
  id: number;
  issueNo: string;
  issuedAt: string;
  totalCents: number;
  cards: { cardId: number; cents: number; lineCount: number }[];
}

/** 换价的结果：原料、这一条流水、引用它的成本卡有几张（看得到的） */
export interface CostPriceResult {
  item: CostItem;
  change: CostPriceChange;
  cards: number;
}

// ───────────────────────── 计算与显示（照样稿的口径，整数算） ─────────────────────────

/** 一行的成本（分，精确的大整数）= 用量 × 采购价 ÷ 每采购单位含量，四舍五入到分（用量、含量都是千分之一，约掉） */
export function itemLineCentsExact(qtyMilli: number, priceCents: number, sizeMilli: number): bigint {
  const q = BigInt(qtyMilli);
  const s = BigInt(Math.max(1, sizeMilli));
  return (q * BigInt(priceCents) * 2n + s) / (2n * s);
}

/** 一行的成本（分）；超过 MAX_CARD_CENTS 的卡建不了、出不了单，存下的金额都在安全整数以内（页面上的预估只作参考） */
export function itemLineCents(qtyMilli: number, priceCents: number, sizeMilli: number): number {
  return Number(itemLineCentsExact(qtyMilli, priceCents, sizeMilli));
}

/** 折算单价（分）：按件的是每件，按克 / 毫升的是每 100 克 / 100 毫升，四舍五入到分 */
export function itemRefCents(item: Pick<CostItem, 'unit' | 'priceCents' | 'sizeMilli'>): number {
  return itemLineCents(item.unit === 'pc' ? 1000 : 100_000, item.priceCents, item.sizeMilli);
}

/** 用量的单位：克 / 毫升 / 件的称呼 */
export const baseUnitOf = (item: Pick<CostItem, 'unit' | 'pcLabel'>): string => (item.unit === 'pc' ? item.pcLabel || '个' : item.unit === 'g' ? '克' : '毫升');
/** 简写的单位：g / ml / 件的称呼 */
export const sigUnitOf = (item: Pick<CostItem, 'unit' | 'pcLabel'>): string => (item.unit === 'pc' ? item.pcLabel || '个' : item.unit);
/** 折算单价的口径：100g、100ml、件的称呼 */
export const refUnitOf = (item: Pick<CostItem, 'unit' | 'pcLabel'>): string => (item.unit === 'pc' ? item.pcLabel || '个' : `100${sigUnitOf(item)}`);

/** 金额（分）→ "60.00"（照样稿：不带千分位） */
export function yuanText(cents: number): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** 数量（千分之一）→ "500" / "12.5"（不带千分位） */
export function milliText(milli: number): string {
  const abs = Math.abs(milli);
  const frac = String(abs % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${milli < 0 ? '-' : ''}${Math.floor(abs / 1000)}${frac ? `.${frac}` : ''}`;
}

/** 涨跌（万分比）：前值为 0 时为空 */
export function totalChangeBp(prev: number, cur: number): number | null {
  if (prev === 0) return null;
  return Math.round(((cur - prev) * 10000) / prev);
}

// ───────────────────────── 管理者看板（ERP「库存 → 成本」与这里共用） ─────────────────────────

export interface BoardCell {
  count: number;
  cents: number;
}

export interface CostBoardDay {
  date: string;
  byBoard: Record<CostBoard, BoardCell>;
  totalCents: number;
  count: number;
  /** 比前一天（万分比）：前一天是 0 为空 */
  changeBp: number | null;
}

export interface CostBoardReport {
  from: string;
  to: string;
  days: CostBoardDay[];
  totals: Record<CostBoard, BoardCell>;
  totalCents: number;
  count: number;
  /** 已出单的成本（分，按出单时的成本） */
  issuedCents: number;
  /** 这段时间的卡按原料现价重算的合计（分）；与 totalCents 比就是原料涨跌带来的差 */
  currentCents: number;
}

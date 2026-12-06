// 成本卡系统第一批（店主 2026-12-06，docs/COST_CARDS.md，PENDING_DECISIONS「成本卡系统」CC1–CC10）。
// 业务部门（餐饮 / 娱乐 / 康美 / 每日用品）从原料货架点 ERP 物料、填用量，出一张成本卡；当日勾选「一键出单」生成出单号；按日期回溯。
// 原料单价 = ERP 的移动平均成本（没入库过的按参考价起算，CC1）；卡上存建单时的单价与合计（快照），出单只记成本、不扣库存（CC2）。

export const COST_BOARDS = ['dining', 'ent', 'kangmei', 'daily'] as const;
export type CostBoard = (typeof COST_BOARDS)[number];
export const COST_BOARD_LABELS: Record<CostBoard, string> = { dining: '餐饮', ent: '娱乐', kangmei: '康美', daily: '每日用品' };

/** 组织架构的部门 → 板块（CC5：餐饮 = 餐饮部 + 出品部；每日用品不对应部门，建卡人自己选） */
export const BOARD_OF_DEPARTMENT: Readonly<Record<string, CostBoard>> = { dining: 'dining', kitchen: 'dining', ent: 'ent', kangmei: 'kangmei' };

export const MAX_CARD_NAME = 30;
export const MAX_CARD_NOTE = 100;
export const MAX_CARD_LINES = 60;
export const MAX_ISSUE_CARDS = 200;
export const MAX_VOID_REASON = 100;

/** 原料货架上的一样物料；单价（每库存单位，万分之一分）只给看得到成本的人 */
export interface ShelfMaterial {
  id: number;
  code: string;
  name: string;
  category: string;
  unit: string;
  decimals: number;
  /** 每库存单位的成本（1/10000 分）；还没有成本或看不到为空 */
  unitCostE4: number | null;
}

export interface ShelfRecipe {
  itemId: number;
  itemName: string;
  category: string;
  recipeId: number;
  lines: { materialId: number; qtyMilli: number; lossBp: number }[];
}

export interface CostCardOptions {
  materials: ShelfMaterial[];
  recipes: ShelfRecipe[];
  /** 各板块的人（选部门再点名字） */
  people: Record<CostBoard, { id: number; name: string }[]>;
  /** 按岗位推出来的默认板块；推不出为空 */
  myBoard: CostBoard | null;
  canAll: boolean;
  /** 能改参考价（供应链：「维护物料、供应商、部门档案」） */
  canEditPrice: boolean;
}

export interface CostCardLine {
  materialId: number;
  materialName: string;
  unit: string;
  qtyMilli: number;
  lossBp: number;
  /** 建单时的单价（每库存单位，1/10000 分） */
  unitCostE4: number;
  costKnown: boolean;
  lineCents: number;
  /** 第二批：物料现在的单价（每库存单位，1/10000 分）；现在还没有成本为空 */
  currentUnitCostE4: number | null;
  /** 按现在的单价算的这一行（分） */
  currentLineCents: number;
}

export interface CostCard {
  id: number;
  cardNo: string;
  board: CostBoard;
  name: string;
  itemId: number | null;
  itemName: string | null;
  madeByName: string;
  note: string;
  businessDate: string;
  /** 建单时的成本（分） */
  baseTotalCents: number;
  /** 有物料还没有成本（合计偏低） */
  costIncomplete: boolean;
  /** 第二批：按原料现在的单价重算的合计（分）；与 baseTotalCents 不同就是涨了或跌了 */
  currentTotalCents: number;
  createdById: number;
  createdBy: string;
  createdAt: string;
  issue: { id: number; issueNo: string; issuedAt: string } | null;
  voided: { at: string; by: string; reason: string } | null;
  lines: CostCardLine[];
}

export interface CostCardIssue {
  id: number;
  issueNo: string;
  businessDate: string;
  cardCount: number;
  totalCents: number;
  issuedBy: string;
  issuedAt: string;
  boards: CostBoard[];
}

export interface CostCardDay {
  date: string;
  cards: CostCard[];
  issues: CostCardIssue[];
}

export interface CostCardHistory {
  from: string;
  to: string;
  /** 左侧日期栏：每天几张（不含作废的）、合计 */
  days: { date: string; count: number; totalCents: number }[];
}

/** 一行的成本（分）：用量含损耗 × 单价，四舍五入到分（与库存流水的成本同一算法） */
export function lineCostCents(qtyMilli: number, lossBp: number, unitCostE4: number): number {
  const usage = (BigInt(qtyMilli) * BigInt(10000 + lossBp) + 9999n) / 10000n;
  return Number((usage * BigInt(unitCostE4) + 5_000_000n) / 10_000_000n);
}

export const cardStatus = (c: Pick<CostCard, 'issue' | 'voided'>): 'draft' | 'issued' | 'voided' => (c.voided ? 'voided' : c.issue ? 'issued' : 'draft');

// ───────────────────────── 第二批：价格浮动 ─────────────────────────

export type PriceChangeKind = 'initial' | 'ref_price' | 'avg_cost';
export const PRICE_CHANGE_LABELS: Record<PriceChangeKind, string> = { initial: '起点', ref_price: '改参考价', avg_cost: '入库改了平均成本' };

export interface PriceRow {
  materialId: number;
  code: string;
  name: string;
  category: string;
  unit: string;
  purchaseUnit: string;
  /** 1 个采购单位 = 多少库存单位（千分之一） */
  purchaseFactorMilli: number;
  /** 参考价（分，每采购单位） */
  refPriceCents: number | null;
  /** 现在的折算单价（每库存单位，1/10000 分）；还没有成本为空 */
  unitCostE4: number | null;
  /** 最近一次变价（改参考价，或入库让单价变了；不含起点） */
  lastChange: { at: string; oldCostE4: number | null; newCostE4: number | null } | null;
  /** 近 30 天变了几次 */
  changes30d: number;
}

export interface PricePoint {
  at: string;
  kind: PriceChangeKind;
  costE4: number | null;
  oldCostE4: number | null;
  refCents: number | null;
  by: string | null;
}

export interface PriceHistory {
  material: PriceRow;
  points: PricePoint[];
}

/** 涨跌（万分比）：没有前值或前值为 0 时为空 */
export function changeBp(oldE4: number | null, newE4: number | null): number | null {
  if (oldE4 === null || newE4 === null || oldE4 === 0) return null;
  return Math.round(((newE4 - oldE4) * 10000) / oldE4);
}

// ───────────────────────── 第三批：管理者看板 ─────────────────────────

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
  /** 已出单的成本（分，按出单时的快照） */
  issuedCents: number;
  /** 这段时间的卡按原料现价重算的合计（分）；与 totalCents 比就是原料涨跌带来的差 */
  currentCents: number;
}

/** 两个合计比（万分比）；前值为 0 为空 */
export function totalChangeBp(prev: number, cur: number): number | null {
  if (prev === 0) return null;
  return Math.round(((cur - prev) * 10000) / prev);
}

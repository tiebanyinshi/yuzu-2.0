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

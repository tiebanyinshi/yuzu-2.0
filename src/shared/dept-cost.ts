// 每月使用成本（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节）：部门每月一行 = 耗用 + 报损 + 盘点差异 + 虚拟资产。前后端共用的类型与算法。
// 日子都是门店日历日（YYYY-MM-DD），月份是 YYYY-MM；金额整数分。

const DAY = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const addDays = (date: string, days: number): string => new Date(at(date) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => Math.round((at(to) - at(from)) / DAY);

export const monthOf = (date: string): string => date.slice(0, 7);
export const monthStart = (month: string): string => `${month}-01`;
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}
export const monthEnd = (month: string): string => addDays(monthStart(addMonths(month, 1)), -1);
export const monthsBetween = (from: string, to: string): number => {
  const [a, b] = [from, to].map((m) => m.split('-').map(Number) as [number, number]) as [[number, number], [number, number]];
  return (b[0] - a[0]) * 12 + (b[1] - a[1]);
};
/** 从这天起用 n 个月，最后一天是哪天；月底对不上的（1 月 31 日加一个月）落在那个月的最后一天 */
export function lastDayAfterMonths(date: string, n: number): string {
  const target = addMonths(monthOf(date), n);
  const same = `${target}-${date.slice(8)}`;
  return same <= monthEnd(target) ? addDays(same, -1) : monthEnd(target);
}

// ───────────────────────── 虚拟资产按天分摊 ─────────────────────────

/** 一笔钱：买或续费一次，从哪天用到哪天（两头都算） */
export interface VirtualSpend {
  from: string;
  to: string;
  cents: number;
}

export interface VirtualHistory {
  boughtOn: string;
  /** 长期有效的打算用几个月；没填的全算在买的那天 */
  plannedMonths: number | null;
  /** 从早到晚；day 是那件事发生的门店日历日 */
  events: { kind: string; day: string; costCents: number | null; detail: Record<string, unknown> }[];
}

const changed = <T>(detail: Record<string, unknown>, key: string): { from: T; to: T } | null => {
  const v = detail[key];
  return typeof v === 'object' && v !== null && 'to' in v ? (v as { from: T; to: T }) : null;
};

/**
 * 照变动记录还原每一笔钱管哪一段日子：买的从购买日起到到期日；续费接着原到期日往后算，过期以后才续的从续费那天算；
 * 修改改的是最近那一笔（费用、到期日）。停用那天算用过，之后剩下的一次算在停用那天。
 */
export function virtualSpends(h: VirtualHistory): { spends: VirtualSpend[]; stoppedOn: string | null } {
  const raw: { from: string; to: string | null; cents: number }[] = [];
  let stoppedOn: string | null = null;
  for (const e of h.events) {
    const last = raw.at(-1);
    if (e.kind === 'create') raw.push({ from: h.boughtOn, to: (e.detail.expiresOn as string | null | undefined) ?? null, cents: e.costCents ?? 0 });
    else if (e.kind === 'edit' && last) {
      const cost = changed<number>(e.detail, 'costCents');
      const expires = changed<string | null>(e.detail, 'expiresOn');
      if (cost) last.cents = Number(cost.to);
      if (expires) last.to = expires.to;
    } else if (e.kind === 'renew') {
      const expires = changed<string | null>(e.detail, 'expiresOn');
      const old = expires?.from ?? null;
      raw.push({ from: old !== null && e.day <= old ? addDays(old, 1) : e.day, to: expires?.to ?? null, cents: e.costCents ?? 0 });
    } else if (e.kind === 'stop') stoppedOn = e.day;
  }
  return {
    stoppedOn,
    spends: raw.map((s) => {
      const to = s.to ?? (h.plannedMonths ? lastDayAfterMonths(s.from, h.plannedMonths) : s.from);
      return { from: s.from, to: to < s.from ? s.from : to, cents: s.cents };
    }),
  };
}

/** 到这天为止一共算了多少：每天 = 费用 ÷ 天数（舍到分），最后一天把尾差补齐，加起来正好是费用 */
export function spentThrough(s: VirtualSpend, stoppedOn: string | null, date: string): number {
  if (stoppedOn !== null && date >= stoppedOn) return s.cents;
  if (date < s.from) return 0;
  if (date >= s.to) return s.cents;
  const days = daysBetween(s.from, s.to) + 1;
  return Math.floor(s.cents / days) * (daysBetween(s.from, date) + 1);
}

/** 这个月摊多少；本月算到今天（through） */
export function virtualMonthCents(h: VirtualHistory, month: string, through: string): number {
  const { spends, stoppedOn } = virtualSpends(h);
  const end = monthEnd(month) < through ? monthEnd(month) : through;
  const before = addDays(monthStart(month), -1);
  if (end <= before) return 0;
  return spends.reduce((sum, s) => sum + spentThrough(s, stoppedOn, end) - spentThrough(s, stoppedOn, before), 0);
}

// ───────────────────────── 设备分摊（单列） ─────────────────────────

export const ASSET_USEFUL_MONTHS_DEFAULT = 36;
export const ASSET_USEFUL_MONTHS_MAX = 600;
export const VIRTUAL_PLANNED_MONTHS_MAX = 120;

/** 设备这个月摊多少：取得那个月起一共摊 months 个月，尾差进最后一个月；报废那个月还算，之后不算 */
export function assetMonthCents(a: { originalCents: number; acquiredOn: string; usefulMonths: number | null; scrappedOn: string | null }, month: string): number {
  const months = a.usefulMonths ?? ASSET_USEFUL_MONTHS_DEFAULT;
  const i = monthsBetween(monthOf(a.acquiredOn), month);
  if (i < 0 || i >= months || (a.scrappedOn !== null && month > monthOf(a.scrappedOn))) return 0;
  const each = Math.floor(a.originalCents / months);
  return i === months - 1 ? a.originalCents - each * (months - 1) : each;
}

// ───────────────────────── 接口 ─────────────────────────

/** 「总仓」那一行：没有部门的耗用、报损 */
export const CENTRAL_COST_ID = 0;
export const UNCLASSIFIED_MAJOR = '没归类';

/** 算进合计的四样 */
export interface CostParts {
  consumeCents: number;
  damageCents: number;
  /** 盘点差异：少了为正（加），多了为负（减） */
  countCents: number;
  virtualCents: number;
  totalCents: number;
}
/** 单列、不进合计的 */
export interface CostAside {
  /** 卖出的商品 */
  saleCents: number;
  /** 出品时总仓自动扣的料 */
  recipeCents: number;
  /** 布草（在布草洗涤里管，这里只在有流水时列出来，好和「库存 → 成本」对上） */
  linenCents: number;
  /** 设备分摊 */
  assetCents: number;
}

export interface DeptCostRow extends CostParts, CostAside {
  /** 部门编号；0 = 总仓 */
  departmentId: number;
  name: string;
  /** 上个月合计；上个月在起算月之前的是 null */
  previousCents: number | null;
}

export interface DeptCostSummary {
  month: string;
  /** 从哪个月开始算；null = 没设 */
  startMonth: string | null;
  /** 这个月在起算月之前：不给数 */
  beforeStart: boolean;
  /** 算到哪天：本月是今天，以前的月份是月底 */
  through: string;
  /** 看得到全部部门（false = 只看自己当主管的部门） */
  all: boolean;
  rows: DeptCostRow[];
  /** 全公司合计：只看自己部门的人没有 */
  company: Omit<DeptCostRow, 'departmentId' | 'name'> | null;
  /** 没有成本、按 0 算的，提醒补参考价 */
  unpriced: { materialId: number; code: string; name: string }[];
}

export interface DeptCostMaterial extends Omit<CostParts, 'virtualCents'> {
  materialId: number;
  code: string;
  name: string;
  unit: string;
  major: string;
  /** 用掉的数量（耗用、报损、盘点差异合在一起） */
  qtyMilli: number;
}
export interface DeptCostLine {
  id: number;
  code: string;
  name: string;
  cents: number;
}
export interface DeptCostDetail {
  month: string;
  row: DeptCostRow;
  materials: DeptCostMaterial[];
  virtuals: DeptCostLine[];
  sales: DeptCostLine[];
  recipes: DeptCostLine[];
  assets: DeptCostLine[];
}

export const COST_KIND_LABELS = { consume: '耗用', damage: '报损', count: '盘点差异', sale: '卖出', recipe: '自动扣料', linen: '布草' } as const;
export type CostKind = keyof typeof COST_KIND_LABELS;
export interface DeptCostDoc {
  docId: number;
  docNo: string;
  docDate: string;
  kind: CostKind;
  /** 作废冲回的那一笔 */
  voided: boolean;
  qtyMilli: number;
  cents: number;
}

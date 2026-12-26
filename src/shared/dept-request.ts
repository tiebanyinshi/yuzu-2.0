// 部门一键申购、最低数量、库管直接下单（店主 2026-12-25，docs/DEPT_ASSETS.md 第 7.2 节）：前后端共用的口径。

/** 数量默认补到够用几天 */
export const REQUEST_COVER_DAYS = 14;
/** 最低数量的建议：低于够用几天的量、补到够用几天的量 */
export const MINIMUM_LOW_DAYS = 7;
export const MINIMUM_FILL_DAYS = 21;
/** 每天几点以后算最低数量（门店时区） */
export const MINIMUM_RUN_AT = '06:30';

export type MinimumMode = 'notify' | 'auto';
export const MINIMUM_MODE_LABELS: Record<MinimumMode, string> = { notify: '只提醒', auto: '自动开申购单' };

export interface DeptMinimum {
  lowMilli: number;
  fillMilli: number;
  mode: MinimumMode;
  version: number;
}

/** 一键申购的一样东西（数量没说明的都是库存单位的千分之一） */
export interface DeptRequestItem {
  materialId: number;
  code: string;
  name: string;
  specification: string;
  category: string;
  formerCodes: string[];
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  decimals: number;
  onHandMilli: number;
  onTheWayMilli: number;
  /** 近 28 天日均；没有用量为空 */
  dailyMilli: number | null;
  /** 现有加在路上的够用几天 */
  coverDays: number | null;
  /** 总仓没留给别人的 */
  centralMilli: number;
  minimum: DeptMinimum | null;
  /** 单样的免审批天数，空 = 照采购规则 */
  freeDays: number | null;
}

export interface DeptRequestOptions {
  department: { id: number; name: string };
  /** 能替哪些部门提（店主、采购）；普通员工只有自己部门 */
  departments: { id: number; name: string }[];
  items: DeptRequestItem[];
  /** 上一次填的收货地点、费用归属、用途；上一次给了几天到货 */
  defaults: { deliveryAddress: string; budgetProject: string; purpose: string; needByDays: number | null };
  purposes: string[];
  /** 最近几张：照上次再来一单 */
  recent: { requestId: number; docNo: string; submittedAt: string; lines: { materialId: number; name: string; qtyMilli: number; unit: string }[] }[];
  canSetMinimum: boolean;
  canSetFreeDays: boolean;
}

type Pack = Pick<DeptRequestItem, 'inventoryUnit' | 'purchaseUnit' | 'factorMilli'>;
/** 按箱要还是按库存单位要：有整包装的按整包装 */
export const requestUnitOf = (m: Pack): string => (m.factorMilli > 1000 ? m.purchaseUnit : m.inventoryUnit);
const packOf = (m: Pack) => (m.factorMilli > 1000 ? m.factorMilli : 1000);

/** 还差 milli（库存单位）：凑成整箱（整个），返回申请单位的数量（千分之一）；不差返回 0 */
export function wholePacksFor(m: Pack, milli: number): number {
  return milli <= 0 ? 0 : Math.ceil(milli / packOf(m)) * 1000;
}

/** 默认要多少（申请单位的千分之一）：设了最低数量的补到「补到多少」，有用量的补到够用两周，都没有的先给一箱 */
export function suggestedQtyMilli(i: DeptRequestItem): number {
  const have = i.onHandMilli + i.onTheWayMilli;
  if (i.minimum) return wholePacksFor(i, i.minimum.fillMilli - have);
  if (i.dailyMilli) return wholePacksFor(i, i.dailyMilli * REQUEST_COVER_DAYS - have);
  return have > 0 ? 0 : 1000;
}

/** 快用完了：低于设的最低数量，没设的按不够用一周 */
export const runningLow = (i: DeptRequestItem): boolean =>
  i.minimum ? i.onHandMilli + i.onTheWayMilli < i.minimum.lowMilli : i.dailyMilli !== null && i.onHandMilli + i.onTheWayMilli < i.dailyMilli * MINIMUM_LOW_DAYS;

/** 按近 28 天用量给最低数量的建议；没有用量的给不出 */
export function suggestedMinimum(i: Pick<DeptRequestItem, 'dailyMilli' | 'inventoryUnit' | 'purchaseUnit' | 'factorMilli'>): { lowMilli: number; fillMilli: number } | null {
  if (!i.dailyMilli) return null;
  const lowMilli = Math.max(1000, Math.ceil((i.dailyMilli * MINIMUM_LOW_DAYS) / 1000) * 1000);
  return { lowMilli, fillMilli: Math.max(lowMilli + 1000, Math.ceil((i.dailyMilli * MINIMUM_FILL_DAYS) / 1000) * 1000) };
}

/** 等着买的一行：库管能直接下单的按供应商合在一起，其余写明为什么交给采购 */
export interface ToBuyLine {
  lineId: number;
  requestId: number;
  docNo: string;
  departmentName: string;
  name: string;
  materialId: number;
  /** 还要买多少（申请单位） */
  qtyMilli: number;
  unit: string;
}
export interface ToBuyGroup {
  supplier: { id: number; name: string };
  lines: ToBuyLine[];
  /** 到了询价门槛，要交给采购 */
  overQuote: boolean;
}
export interface ToBuy {
  groups: ToBuyGroup[];
  /** 交给采购的：没有默认供应商、没有价格、有新东西 */
  forPurchaser: { count: number; why: string }[];
}

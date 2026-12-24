// 申购走哪条路（店主 2026-12-25 DA7，docs/DEPT_ASSETS.md 第 7 节）：前后端共用的口径与文字。

export type RequestReviewRoute = 'standard' | 'auto' | 'gmo';

/** 一样物料的免审批测算（数量都是库存单位的千分之一） */
export interface RequestLimitItem {
  materialId: number;
  name: string;
  inventoryUnit: string;
  /** 部门现有、在路上（以前申购还没发到的）、这次要的 */
  onHandMilli: number;
  onTheWayMilli: number;
  wantMilli: number;
  /** 近 28 天日均用量；还没有用量为空 */
  dailyMilli: number | null;
  freeDays: number;
  /** 三样加起来不超过它就不用审批；没有用量的不按天数拦，为空 */
  limitMilli: number | null;
  over: boolean;
  /** 三样加起来够用几天 */
  coverDays: number | null;
  /** 总仓没留给别人的 */
  centralMilli: number;
}

export interface RequestRoutePreview {
  route: RequestReviewRoute;
  note: string;
  items: RequestLimitItem[];
}

/** 一行申购留的货（需求单详情里） */
export interface RequestLineHold {
  /** 留着多少（这一行的单位，千分之一） */
  heldMilli: number;
  /** released 没来领、库管放掉了；buy 等自己的采购到货 */
  paused: 'released' | 'buy' | null;
  since: string | null;
}

export type HoldEventKind = 'take' | 'refill' | 'issue' | 'free' | 'shrink' | 'move_out' | 'move_in' | 'release' | 'requeue';
export const HOLD_EVENT_LABELS: Record<HoldEventKind, string> = {
  take: '提交时留下',
  refill: '有货了，补上',
  issue: '发走',
  free: '撤回、退回或终止，放出来',
  shrink: '总仓不够，减掉',
  move_out: '调给别人',
  move_in: '调进来',
  release: '没来领，放掉',
  requeue: '重新排队',
};

/** 某样物料上排队的一行申购（数量都是库存单位的千分之一） */
export interface HoldEntry {
  lineId: number;
  requestId: number;
  docNo: string;
  requesterName: string;
  departmentId: number;
  departmentName: string;
  name: string;
  materialId: number;
  inventoryUnit: string;
  needMilli: number;
  heldMilli: number;
  packMilli: number;
  paused: 'released' | 'buy' | null;
  since: string | null;
  /** 备好几天没领，已经提醒过：可以放掉 */
  reminded: boolean;
  approved: boolean;
}
export interface HoldEventView {
  id: number;
  kind: HoldEventKind;
  deltaMilli: number;
  reason: string;
  at: string;
  actorName: string | null;
  docNo: string;
  departmentName: string;
}
export interface HoldBoard {
  materialId: number;
  name: string;
  inventoryUnit: string;
  stockMilli: number;
  /** 没留给任何人的 */
  freeMilli: number;
  lines: HoldEntry[];
  events: HoldEventView[];
}

// 技师手机端（docs/TECH_MOBILE.md）：WCP 应用工作台、一人一机绑定与换机审批、预约接钟确认闭环、钟单、提成与收派钟提醒的共用类型与纯函数。
// 门店技师挂在保健部（wellness），权限跟随部门与岗位；手机端只展示本人数据，提成明细只读（异议走申诉）。

import type { CallType } from './technicians';
import { commissionMinutes, splitMinutes, type CommissionClock, type CommissionRules } from './clockroom';
import type { TechBookingStage, TechBookingType, TechConfirmStatus } from './tech-bookings';

export const TECH_MOBILE_DEVICE_HEADER = 'x-device-key';
export const TECH_MOBILE_MODEL_HEADER = 'x-device-model';
export const TECH_MOBILE_OS_HEADER = 'x-device-os';

/** 接单时限的默认值（分钟）。实际按后台「技师规则 → 钟房提醒」（@shared/clockroom-alerts，技师板块第 3 批起可调） */
export const MOBILE_DISPATCH_ACCEPT_MINUTES = 5;
/** 起钟时限的默认值（分钟）。实际按后台「技师规则 → 钟房提醒」 */
export const MOBILE_DISPATCH_START_MINUTES = 10;

export const TECH_MOBILE_COMMISSION_PERIODS = ['today', 'week', 'month'] as const;
export type TechMobileCommissionPeriod = (typeof TECH_MOBILE_COMMISSION_PERIODS)[number];

export const TECH_MOBILE_REBIND_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export type TechMobileRebindStatus = (typeof TECH_MOBILE_REBIND_STATUSES)[number];
export const TECH_MOBILE_REBIND_STATUS_LABELS: Record<TechMobileRebindStatus, string> = {
  pending: '待审批',
  approved: '已批准',
  rejected: '已驳回',
  withdrawn: '已撤回',
};

export const TECH_MOBILE_DISPUTE_STATUSES = ['open', 'resolved', 'rejected'] as const;
export type TechMobileDisputeStatus = (typeof TECH_MOBILE_DISPUTE_STATUSES)[number];
export const TECH_MOBILE_DISPUTE_STATUS_LABELS: Record<TechMobileDisputeStatus, string> = {
  open: '待复核',
  resolved: '已处理',
  rejected: '已驳回',
};

export type TechMobileSide = 'clockroom' | 'system' | 'mobile' | 'admin';

export const TECH_MOBILE_SIDE_LABELS: Record<TechMobileSide, string> = {
  clockroom: '钟房',
  system: '系统端',
  mobile: '技师手机端',
  admin: '管理后台',
};

export interface TechMobileSettings {
  /** 总开关：关闭后员工小程序与手机端接口暂停开放 */
  enabled: boolean;
  /** 强制一人一机：开启后必须在已绑定设备上使用，换机需走小程序换机审批 */
  strictDeviceBind: boolean;
  /** 手机端允许查看提成明细与规则（同时仍受 techMobile.commission 权限控制） */
  showCommission: boolean;
  /** 允许技师在手机端婉拒预约单（必填原因） */
  allowDecline: boolean;
  /** 允许技师在手机端提交提成申诉 */
  allowDispute: boolean;
  /** 钟房派钟、上钟、下钟、退钟、转钟时向技师本人发站内通知 */
  notifyOnDispatch: boolean;
  /** 钟房录入或完成预约并指定技师时向技师本人推送确认提醒 */
  notifyOnBooking: boolean;
  /** 开房派单 5 分钟占屏接钟与超时倒牌/标红（需门店汤崎 OA 员工小程序升级至 1.19.0 且放行接口后再开启） */
  dispatchAcceptEnabled: boolean;
}

export const DEFAULT_TECH_MOBILE_SETTINGS: TechMobileSettings = {
  enabled: true,
  strictDeviceBind: true,
  showCommission: true,
  allowDecline: true,
  allowDispute: true,
  notifyOnDispatch: true,
  notifyOnBooking: true,
  dispatchAcceptEnabled: false,
};

const boolOr = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

export function normalizeTechMobileSettings(raw: Record<string, unknown> | Partial<TechMobileSettings> | null | undefined): TechMobileSettings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enabled: boolOr(r.enabled, DEFAULT_TECH_MOBILE_SETTINGS.enabled),
    strictDeviceBind: boolOr(r.strictDeviceBind, DEFAULT_TECH_MOBILE_SETTINGS.strictDeviceBind),
    showCommission: boolOr(r.showCommission, DEFAULT_TECH_MOBILE_SETTINGS.showCommission),
    allowDecline: boolOr(r.allowDecline, DEFAULT_TECH_MOBILE_SETTINGS.allowDecline),
    allowDispute: boolOr(r.allowDispute, DEFAULT_TECH_MOBILE_SETTINGS.allowDispute),
    notifyOnDispatch: boolOr(r.notifyOnDispatch, DEFAULT_TECH_MOBILE_SETTINGS.notifyOnDispatch),
    notifyOnBooking: boolOr(r.notifyOnBooking, DEFAULT_TECH_MOBILE_SETTINGS.notifyOnBooking),
    dispatchAcceptEnabled: boolOr(r.dispatchAcceptEnabled, DEFAULT_TECH_MOBILE_SETTINGS.dispatchAcceptEnabled),
  };
}

export type TechMobileDeviceState = 'unbound' | 'matched' | 'mismatch' | 'bypass';

export interface TechMobileDeviceInfo {
  id: number;
  deviceKeyMask: string;
  deviceModel: string;
  deviceOs: string;
  boundAt: string;
  lastSeenAt: string;
}

export interface TechMobileRebindRow {
  id: number;
  staffId: number;
  staffName: string;
  username: string;
  department: string | null;
  positionTitle: string | null;
  techNo: string | null;
  techName: string | null;
  oldDeviceModel: string;
  oldBoundAt: string | null;
  newDeviceKeyMask: string;
  newDeviceModel: string;
  newDeviceOs: string;
  reason: string;
  status: TechMobileRebindStatus;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string;
  createdAt: string;
}

export interface TechMobileBookingItem {
  id: number;
  bookingNo: string;
  status: string;
  stage: TechBookingStage | null;
  bookingType: TechBookingType;
  guestName: string;
  tagCode: string;
  itemName: string;
  itemMinutes: number;
  itemPriceCents: number;
  /** 预计提成（分）；关闭「手机端展示提成」或无 techMobile.commission 权限时为空 */
  estimatedCommissionCents: number | null;
  startsAt: string;
  endsAt: string;
  businessDate: string;
  note: string;
  techConfirmStatus: TechConfirmStatus;
  techConfirmPushedAt: string | null;
  techConfirmedAt: string | null;
  techDeclineReason: string;
  version: number;
}

export type MobileDispatchStatus = 'pending' | 'accepted' | 'expired';

/** 待技师在汤崎 OA 手机端接钟的开房派单（5 分钟占屏倒计时与震动提示） */
export interface TechMobilePendingDispatch {
  sessionId: number;
  sessionNo: string;
  itemName: string;
  callType: CallType;
  clocks: number;
  minutes: number;
  roomCode: string | null;
  roomName: string | null;
  tagCode: string;
  dispatchedAt: string;
  acceptDeadline: string;
}

export interface TechMobileSessionItem {
  id: number;
  sessionNo: string;
  status: 'waiting' | 'serving' | 'done' | 'cancelled' | 'rejected';
  callType: CallType;
  clocks: number;
  minutes: number;
  itemName: string;
  roomCode: string | null;
  roomName: string | null;
  tagCode: string;
  businessDate: string;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  /** 计划下钟时刻（ISO，含暂停顺延；服务中用于计算剩余时间与 5 分钟提前下钟阈值） */
  plannedEnd?: string | null;
  /** 正在暂停计时的起点 */
  pausedAt?: string | null;
  /** 累计已结束暂停秒数 */
  pausedSeconds?: number;
  /** 关联房间/床位编号 */
  spaceId?: number | null;
  voidReason: string | null;
  mobileDispatchStatus?: MobileDispatchStatus | null;
  mobileAcceptDeadline?: string | null;
  mobileAcceptedAt?: string | null;
  mobileStartDeadline?: string | null;
  mobileStartOverdueAt?: string | null;
  mobileExpiredAt?: string | null;
}

export interface TechMobileReminderItem {
  id: string;
  source: 'clock' | 'mobile';
  kind: string;
  title: string;
  summary: string;
  fromLabel: string;
  toLabel: string;
  refNo: string;
  at: string;
}

export interface TechMobileCommissionLine {
  lineId: number;
  checkoutNo: string;
  businessDate: string;
  checkoutAt: string;
  tagCode: string;
  itemName: string;
  callType: CallType;
  quantity: number;
  minutes: number | null;
  amountCents: number;
  /** 基础提成（分）：已确认扩钟时等于确认总金额 */
  baseCents: number;
  /** 扩钟 / 奖励提成（分） */
  callBonusCents: number;
  commissionCents: number;
  formula: string;
  settled: boolean;
  callPending: boolean;
  callStatus: 'pending' | 'confirmed' | null;
}

export interface TechMobileDisputeRow {
  id: number;
  staffId: number;
  staffName: string;
  technicianId: number;
  techNo: string;
  techName: string;
  billLineId: number | null;
  summary: string;
  note: string;
  status: TechMobileDisputeStatus;
  resolvedByName: string | null;
  resolvedAt: string | null;
  resolveNote: string;
  createdAt: string;
}

export interface TechMobileCommissionView {
  period: TechMobileCommissionPeriod;
  from: string;
  to: string;
  totalCents: number;
  settledCents: number;
  pendingCents: number;
  count: number;
  lines: TechMobileCommissionLine[];
  rules: {
    versionId: number | null;
    effectiveAt: string | null;
    note: string;
    rules: CommissionRules;
  };
  disputes: TechMobileDisputeRow[];
}

export interface TechMobileDashboard {
  serverTime: string;
  today: string;
  storeName: string;
  settings: TechMobileSettings;
  permissions: {
    use: boolean;
    commission: boolean;
    manage: boolean;
    deviceApprove: boolean;
  };
  staff: {
    id: number;
    displayName: string;
    username: string;
    department: string | null;
    positionTitle: string | null;
  };
  technician: {
    id: number;
    techNo: string;
    name: string;
    nickname: string;
    kind: string;
    grade: string;
    todayState: string;
    queueRank: number | null;
    /** 技师板块第 4 批（JF1）：总排位（在岗才有，没有为 null） */
    queueTotalRank?: number | null;
    /** 兼做工种与各工种排位（在岗才有） */
    extraKinds?: string[];
    queueKindRanks?: Record<string, number>;
    /** 「我的排位」一句：「足疗第 2 · 总第 5」；不在岗为空 */
    queueText?: string;
    activeSessionCount: number;
  } | null;
  device: {
    state: TechMobileDeviceState;
    active: TechMobileDeviceInfo | null;
    pendingRebind: TechMobileRebindRow | null;
    recentRebinds: TechMobileRebindRow[];
  };
  pendingBookingCount: number;
  pendingBookingPreview: TechMobileBookingItem | null;
  latestReceipt: TechMobileBookingItem | null;
  /** 开房派单待接钟列表（5 分钟占屏接钟弹窗，按派单先后） */
  pendingDispatches: TechMobilePendingDispatch[];
  /** 今日本人进行中/待上钟钟单（工作台一键到岗核对手牌上钟、结束服务下钟） */
  activeSessions?: TechMobileSessionItem[];
  todayStats: {
    clocks: number;
    waitingSessions: number;
    servingSessions: number;
    doneSessions: number;
    settledCommissionCents: number;
    pendingCommissionCents: number;
  };
  recentReminders: TechMobileReminderItem[];
  pendingRebindApproveCount: number;
}

/** 技师手机端到岗核对手牌起钟结果 */
export interface TechMobileSessionStartResult {
  sessionId: number;
  sessionNo: string;
  status: 'serving';
  startedAt: string;
  plannedEnd: string | null;
  roomLabel: string | null;
  itemName: string;
}

/** 技师手机端结束服务（下钟）结果 */
export interface TechMobileSessionFinishResult {
  sessionId: number;
  sessionNo: string;
  status: 'done';
  endedAt: string;
  earlyFinish: boolean;
  earlyRemainingMinutes: number;
  earlyReason: string | null;
  notifiedClockroom: boolean;
}

/** 后台：技师手机端概览 */
export interface TechMobileAdminOverview {
  today: string;
  settings: TechMobileSettings;
  counts: {
    activeTechnicians: number;
    linkedTechnicians: number;
    boundDevices: number;
    pendingRebinds: number;
    openDisputes: number;
    todayBookingsPending: number;
    todayBookingsConfirmed: number;
    todayBookingsDeclined: number;
  };
  todayBookings: {
    id: number;
    bookingNo: string;
    startsAt: string;
    guestName: string;
    tagCode: string;
    techNo: string | null;
    techName: string | null;
    itemName: string;
    status: string;
    stage: TechBookingStage | null;
    techConfirmStatus: TechConfirmStatus | null;
    techConfirmPushedAt: string | null;
    techConfirmedAt: string | null;
    techConfirmedByName: string | null;
    techDeclineReason: string;
  }[];
}

/** 后台：技师与 WCP 员工账号关联行 */
export interface TechMobileLinkRow {
  technicianId: number;
  techNo: string;
  name: string;
  nickname: string;
  kind: string;
  phoneMask: string;
  linked: { staffId: number; displayName: string; username: string; positionTitle: string | null; department: string | null; deviceBound: boolean } | null;
  suggestion: { staffId: number; displayName: string; username: string; positionTitle: string | null } | null;
}

export interface TechMobileLinksView {
  rows: TechMobileLinkRow[];
  staffOptions: { id: number; displayName: string; username: string; positionTitle: string | null; department: string | null; linkedTechNo: string | null }[];
}

export interface TechMobileDeviceAdminRow {
  id: number;
  staffId: number;
  displayName: string;
  username: string;
  department: string | null;
  positionTitle: string | null;
  techNo: string | null;
  techName: string | null;
  deviceKeyMask: string;
  deviceModel: string;
  deviceOs: string;
  boundAt: string;
  lastSeenAt: string;
}

export interface TechMobileDevicesAdminView {
  strictDeviceBind: boolean;
  devices: TechMobileDeviceAdminRow[];
  rebindRequests: TechMobileRebindRow[];
}

/** 设备标识脱敏展示（只留前 4 位与后 4 位） */
export function maskDeviceKey(key: string): string {
  const s = key.trim();
  if (!s) return '';
  if (s.length <= 10) return `${s.slice(0, 2)}***${s.slice(-2)}`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

export interface UnsettledCommissionRow extends CommissionClock {
  sessionId: number | null;
  quantity: number;
  duration: number | null;
  plannedMinutes: number | null;
}

const plannedMinutesOf = (row: UnsettledCommissionRow): number | null => {
  if (row.plannedMinutes !== null && row.plannedMinutes > 0) return row.plannedMinutes;
  return row.duration !== null && row.duration > 0 ? row.duration * row.quantity : null;
};

/**
 * 为未结账技师明细分配分钟数（与结账后 commission.lineMinutes 同源）：
 * 同一张已上钟钟单含原钟 + 加钟多行时，先算整单实际耗时再按各行计划分钟分摊，避免每行重复计入整单耗时导致提成翻倍。
 * 整单算几分钟走 commissionMinutes（补录、改小、cap 时超时封顶），与结账后同一个函数。
 */
export function distributeUnsettledMinutes(rows: readonly UnsettledCommissionRow[], nowIso: string, cap = false): (number | null)[] {
  const out: (number | null)[] = rows.map((r) => plannedMinutesOf(r));
  const groups = new Map<number, number[]>();
  rows.forEach((r, i) => {
    if (r.sessionId === null || (!r.startedAt && r.adjustedMinutes == null)) return;
    const g = groups.get(r.sessionId) ?? groups.set(r.sessionId, []).get(r.sessionId)!;
    g.push(i);
  });
  for (const idx of groups.values()) {
    const split = splitMinutes(
      commissionMinutes(rows[idx[0]!]!, nowIso, cap).minutes,
      idx.map((i) => plannedMinutesOf(rows[i]!) ?? 0),
    );
    idx.forEach((i, k) => {
      out[i] = split[k]!;
    });
  }
  return out;
}

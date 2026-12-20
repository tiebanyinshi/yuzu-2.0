// 预约技师（店主 2026-12-13 第一份技师需求第 5 条，docs/TECH_1213.md 第 6 节；TO7–TO10）：
// 「预约技师」「技师预约查询」两个页签共用的形状、订单状态与它们的算法。预约单本身仍是 bookings 那一张表（kind = technician），
// 这里只加预约类型、项目等级与「待支付 → 待接单 → 待确认 → 待使用」几步（提成人标记已于 2026-12-19 按店主决定去掉）。

import type { BookingSource, BookingStatus } from './bookings';
import type { PriceTier } from './catalog';
import type { CallType } from './technicians';

export const TECH_BOOKING_TYPES = ['store', 'outside', 'invite'] as const;
export type TechBookingType = (typeof TECH_BOOKING_TYPES)[number];
export const TECH_BOOKING_TYPE_LABELS: Record<TechBookingType, string> = { store: '到店', outside: '店外', invite: '技师邀约' };

/** 预约单上的几步（迁移 974 的 bookings.stage）；以前的预约与小程序来的为空 */
export const TECH_BOOKING_STAGES = ['unpaid', 'accepting', 'confirming', 'ready'] as const;
export type TechBookingStage = (typeof TECH_BOOKING_STAGES)[number];

/** 页面上的订单状态：六个筛选 + 已取消（选「全部」时列出） */
export const TECH_ORDER_STATUSES = ['unpaid', 'accepting', 'confirming', 'ready', 'done', 'overdue', 'cancelled'] as const;
export type TechOrderStatus = (typeof TECH_ORDER_STATUSES)[number];
export const TECH_ORDER_STATUS_LABELS: Record<TechOrderStatus, string> = {
  unpaid: '待支付',
  accepting: '待接单',
  confirming: '待确认',
  ready: '待使用',
  done: '已完成',
  overdue: '已超时',
  cancelled: '已取消',
};

/** 预约单的下一步（登记已付款、技师接单、钟房确认） */
export const TECH_BOOKING_STEPS = ['pay', 'accept', 'confirm'] as const;
export type TechBookingStep = (typeof TECH_BOOKING_STEPS)[number];
export const TECH_BOOKING_STEP_LABELS: Record<TechBookingStep, string> = { pay: '登记已付款', accept: '技师接单', confirm: '钟房确认' };

/** 查询页一次最多查几天（往前往后都行） */
export const TECH_BOOKING_MAX_DAYS = 92;
/** 预约类型是否属于技师邀约（店主 2026-12-16：只有技师邀约派给原预约固定技师时默认记扩钟） */
export const isInviteBooking = (bookingType: TechBookingType | null | undefined): boolean => bookingType === 'invite';

/**
 * 按预约派钟时的默认上钟方式（店主 2026-12-16 定，钟房 / 康美养生 / 项目安排 / 大厅开单共用）：
 * - 只有「技师邀约（invite）」且派给原预约固定技师时自动记「扩钟（call）」；
 * - 到店 / 店外预约，或临时换给其他技师时，记「点钟（designated）」（未指定技师记「轮钟（rotation）」）。
 */
export function bookingCallType(bookingType: TechBookingType | null | undefined, bookedTechId: number | null, pickedTechId: number | null): CallType {
  if (pickedTechId === null) return 'rotation';
  if (isInviteBooking(bookingType) && bookedTechId !== null && bookedTechId === pickedTechId) return 'call';
  return 'designated';
}

/** 新建时从哪一步开始：先付款的从待支付；技师邀约是技师自己约的，跳过接单（TO7、TO8） */
export function firstStage(type: TechBookingType, payFirst: boolean): TechBookingStage {
  if (payFirst) return 'unpaid';
  return type === 'invite' ? 'confirming' : 'accepting';
}

/** 这一步做完到哪一步；这一步现在不能做为 null */
export function nextStage(type: TechBookingType, stage: TechBookingStage | null, step: TechBookingStep): TechBookingStage | null {
  if (step === 'pay') return stage === 'unpaid' ? firstStage(type, false) : null;
  if (step === 'accept') return stage === 'accepting' ? 'confirming' : null;
  return stage === 'confirming' ? 'ready' : null;
}

/** 现在能做的下一步（页面上那一个按钮） */
export function stepOf(stage: TechBookingStage | null): TechBookingStep | null {
  if (stage === 'unpaid') return 'pay';
  if (stage === 'accepting') return 'accept';
  if (stage === 'confirming') return 'confirm';
  return null;
}

/**
 * 订单状态（TO9、TO10）：取消的、到店的、记了爽约的按原状态；没到店、过了开始时间超过「爽约分钟」的算已超时；
 * 小程序来的「待确认」算待确认；以前的「已预约」（没有这几步）算待使用
 */
export function orderStatusOf(b: { status: BookingStatus; stage: TechBookingStage | null; startsAt: string }, now: number, noShowMinutes: number): TechOrderStatus {
  if (b.status === 'cancelled') return 'cancelled';
  if (b.status === 'arrived') return 'done';
  if (b.status === 'no_show' || Date.parse(b.startsAt) + noShowMinutes * 60_000 <= now) return 'overdue';
  if (b.status === 'pending') return 'confirming';
  return b.stage && b.stage !== 'ready' ? b.stage : 'ready';
}

/** 技师手机端接钟确认状态（迁移 977，docs/TECH_MOBILE.md） */
export const TECH_CONFIRM_STATUSES = ['pending', 'confirmed', 'declined'] as const;
export type TechConfirmStatus = (typeof TECH_CONFIRM_STATUSES)[number];
export const TECH_CONFIRM_STATUS_LABELS: Record<TechConfirmStatus, string> = {
  pending: '待技师手机确认',
  confirmed: '技师已确认 · 等客到',
  declined: '技师已婉拒',
};

export interface TechBookingRow {
  id: number;
  bookingNo: string;
  source: BookingSource;
  status: BookingStatus;
  stage: TechBookingStage | null;
  bookingType: TechBookingType;
  guestName: string;
  guestPhone: string;
  memberName: string | null;
  tagCode: string;
  technicianId: number | null;
  techNo: string | null;
  techName: string | null;
  groupId: number | null;
  itemId: number | null;
  itemName: string | null;
  itemTier: PriceTier | null;
  startsAt: string;
  endsAt: string;
  businessDate: string;
  note: string;
  createdByName: string;
  paidAt: string | null;
  acceptedAt: string | null;
  confirmedAt: string | null;
  arrivedAt: string | null;
  cancelReason: string | null;
  /** 已到店、派了钟的：那一钟的单号；还没派的为 null（页面给「去派钟」，店主 2026-12-14 TB5） */
  sessionNo: string | null;
  /** 技师手机端接钟确认回执（迁移 977） */
  techConfirmStatus: TechConfirmStatus | null;
  techConfirmPushedAt: string | null;
  techConfirmedAt: string | null;
  techConfirmedByName: string | null;
  techDeclineReason: string;
  version: number;
}

export interface TechBookingOption {
  id: number;
  techNo: string;
  name: string;
  nickname: string;
  /** 以前的「标准」技师还没改等级的照原样带出来 */
  grade: PriceTier;
  groupId: number | null;
  /** 能做的项目（空 = 都能做，与名册一样） */
  itemIds: number[] | null;
}

export interface TechBookingItem {
  id: number;
  name: string;
  category: string;
  minutes: number;
  /** 有资深价的项目（双价）才能选等级 */
  tiered: boolean;
}

export interface TechBookingList {
  from: string;
  to: string;
  today: string;
  /** 预约规则里的「爽约分钟」：订单状态里的「已超时」按它算 */
  noShowMinutes: number;
  rows: TechBookingRow[];
  groups: { id: number; name: string }[];
  technicians: TechBookingOption[];
  items: TechBookingItem[];
}

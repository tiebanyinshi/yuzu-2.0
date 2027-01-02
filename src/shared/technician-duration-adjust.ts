// 技师漏起钟钟单后台补录时长（店主 2026-12-22 拍板方案 B，迁移 1074–1075）：服务端与前端共用类型和校验常量。
// 2027-01-02 起超时才点下钟的钟单也从这里改小时长（店主 JD2），用同一个接口、同一张表。

import type { CallType } from './technicians';

export const DURATION_ADJUST_REASON_MIN = 2;
export const DURATION_ADJUST_REASON_MAX = 100;
export const DURATION_ADJUST_MIN_MINUTES = 1;
export const DURATION_ADJUST_MAX_MINUTES = 1440;

export interface DurationAdjustRecord {
  id: number;
  sessionId: number;
  originalMinutes: number;
  adjustedMinutes: number;
  reason: string;
  adjustedByName: string | null;
  createdAt: string;
}

/** 列表里的一张钟单：漏起钟的（原始 0 分钟）、下钟超时的（原始大于计划）都用这个样子 */
export interface ZeroMinuteSessionRow {
  sessionId: number;
  sessionNo: string;
  businessDate: string;
  checkoutNo: string | null;
  settled: boolean;
  tagCode: string;
  technicianId: number;
  techNo: string;
  techName: string;
  itemName: string;
  clocks: number;
  callType: CallType;
  plannedMinutes: number;
  endedAt: string;
  /** 原始实际分钟（漏起钟自动收尾或 0 分钟下钟为 0；下钟超时的是真实计时） */
  originalMinutes: number;
  /** 最新审批补录记录；未补录为空 */
  latestAdjustment: DurationAdjustRecord | null;
  adjustmentCount: number;
}

export interface ZeroMinuteSessionsView {
  from: string;
  to: string;
  /** 漏起钟：原始 0 分钟，补录用 */
  rows: ZeroMinuteSessionRow[];
  /** 下钟超时：比计划多出「下钟超时分钟数」以上的，或以前已经改过的，改小用 */
  overrunRows: ZeroMinuteSessionRow[];
  /** 钟房规则里的「下钟超时分钟数」 */
  overrunMinutes: number;
}

/** 漏起钟、下钟超时两张列表各自最多列多少张（最近结束的在前） */
export const DURATION_ADJUST_LIST_MAX = 300;

/** 下钟超时的钟单能改成几分钟：不低于计划，只能改小；改过的可以改回原来的实际分钟（店主 2027-01-02，JD2） */
export const overrunAdjustRange = (row: { plannedMinutes: number; originalMinutes: number }, adjustedBefore: boolean) => ({
  min: row.plannedMinutes,
  max: Math.min(DURATION_ADJUST_MAX_MINUTES, adjustedBefore ? row.originalMinutes : row.originalMinutes - 1),
});

export interface DurationAdjustLookup {
  found: boolean;
  record: DurationAdjustRecord | null;
}

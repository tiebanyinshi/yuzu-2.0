/**
 * 团队负责人先离场的预授权（收银台改版 CX23，店主 2026-12-07「定金为主、预授权为辅」；docs/CASHIER_REVAMP.md 第 12 节）。
 * 前后端共用：状态、文案、到期提醒、输入的规整。金额为分。
 *
 * 预授权是在 POS 上冻结客人卡里的一笔钱，不是收进来的钱：系统只登记在案（金额、POS 参考号、有效期、担保人），
 * 做单（预授权完成）时必须填完成参考号，撤销留原因；钱在团队最后一起结账时按刷卡记。到期前提醒、进日报、算进挂主的保额（CX24）。
 */

import { normalizeTagCode } from './frontdesk';

/** 已登记 / 已完成（做单）/ 已撤销 */
export type TeamPreauthStatus = 'registered' | 'completed' | 'voided';

/** 到期前多久进收银台提醒（待确认，店主可改）：默认提前 1 天 */
export const PREAUTH_REMIND_HOURS = 24;

/** POS 参考号的规整（同结账手工电子支付，CX73）：全角、小写、空格收拾掉，4–32 位字母或数字 */
export const normalizePreauthRef = (ref: string) => normalizeTagCode(ref);
export const PREAUTH_REF_PATTERN = /^[0-9A-Z]{4,32}$/;

export interface TeamPreauth {
  id: number;
  preauthNo: string;
  groupId: number;
  bookingNo: string;
  teamName: string;
  masterVisitId: number;
  masterTagCode: string;
  amount: number;
  posRef: string;
  expiresAt: string;
  guarantor: string;
  note: string;
  status: TeamPreauthStatus;
  registeredByName: string;
  registeredAt: string;
  completedRef: string | null;
  completedAmount: number | null;
  completedByName: string | null;
  completedAt: string | null;
  voidedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  /** 还登记着、离到期不到 PREAUTH_REMIND_HOURS（含已过期的）：收银台提醒做单或撤销 */
  dueSoon: boolean;
  /** 还登记着、已经过了有效期（银行可能已释放） */
  expired: boolean;
}

/** 到期提醒：还登记着、离有效期不到 PREAUTH_REMIND_HOURS 小时（已过期的也算） */
export const preauthDueSoon = (p: { status: TeamPreauthStatus; expiresAt: string }, now: number) =>
  p.status === 'registered' && new Date(p.expiresAt).getTime() - now <= PREAUTH_REMIND_HOURS * 3_600_000;

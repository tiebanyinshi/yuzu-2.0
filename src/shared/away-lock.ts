// 收银台「锁牌外出」（8.2.7，docs/V8227_AWAY_LOCK.md）：在店客人外出时锁住他的手牌，最多 4 小时；锁之前先收预售（一张手牌押金，结账时抵扣）。前后端共用。

/** 限时锁牌最长几小时（店主 2026-11-27：不超过四个小时）；8.3.28 起另有「不限时外出」（I05，只能人工解锁或结账时解锁） */
export const AWAY_LOCK_MAX_HOURS = 4;
/** 不限时外出满几小时各记一条「外出逾期」、推给值班经理（8.3.28 I05）；满 24 小时的要负责人人工核销结账 */
export const AWAY_OVERDUE_HOURS = [4, 20, 24] as const;
/** 外出了这么多分钟到了哪一级（没到 4 小时为 null） */
export function awayOverdueLevel(minutes: number): number | null {
  const hit = AWAY_OVERDUE_HOURS.filter((h) => minutes >= h * 60);
  return hit.length ? hit[hit.length - 1]! : null;
}
export const awayOverdueNote = (hours: number, tagCode: string) =>
  hours >= 24 ? `手牌 ${tagCode} 不限时外出已满 ${hours} 小时：请负责人核对预付、人工核销结账（系统记）` : `手牌 ${tagCode} 不限时外出已满 ${hours} 小时，客人还没回来，请前台跟进（系统记）`;
/** 「锁到 20:30」或「不限时」（8.3.28 起 lockUntil 可以为 null = 不限时外出） */
export const awayUntilText = (lockUntil: string | null, hm: (iso: string) => string) => (lockUntil ? `锁到 ${hm(lockUntil)}` : '不限时');
/** 页面上能选的时长（分钟）：半小时一档，最多 4 小时 */
export const AWAY_LOCK_MINUTE_OPTIONS = [30, 60, 90, 120, 150, 180, 210, 240] as const;
/** 锁牌前收的预售记成手牌押金，原因写这个（结账时照押金抵扣）。预售至少预填门店设的默认押金金额（后台「前台规则」可改） */
export const AWAY_LOCK_REASON = '锁牌外出预收';

/** 怎么解的锁：客人回来、到时间自动、结账时 */
export type AwayLockReleaseKind = 'return' | 'expired' | 'checkout';

/** 这次来访此刻锁着的牌（没锁为 null） */
export interface AwayLock {
  id: number;
  lockedAt: string;
  /** 锁到几点；null = 不限时外出（8.3.28 I05） */
  lockUntil: string | null;
  reason: string;
  lockedByName: string;
  /** 锁之前收的预售 / 预付当前消费（手牌押金）；当前消费为 ¥0 只锁牌不收钱的为 null（8.3.28 I05） */
  deposit: { id: number; depositNo: string; method: import('./tag-deposit').TagDepositMethod; amount: number } | null;
}

/**
 * 预售默认收多少：此刻应收（明细 − 单项打折 + 门票）减去已经押着的押金，至少是门店设的默认押金金额。
 * 只是预填，收银员可以改（要大于 0）
 */
export function awayLockPrefill(o: { billCents: number; discountCents: number; ticketCents: number; heldDepositCents: number; minimumCents: number }): number {
  const due = Math.max(0, o.billCents - o.discountCents + o.ticketCents - o.heldDepositCents);
  return Math.max(o.minimumCents, due);
}

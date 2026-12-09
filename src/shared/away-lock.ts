// 收银台「锁牌外出」（8.2.7，docs/V8227_AWAY_LOCK.md）：在店客人外出时锁住他的手牌，最多 4 小时；锁之前先收预售（一张手牌押金，结账时抵扣）。前后端共用。

/** 限时锁牌最长几小时（店主 2026-11-27：不超过四个小时）；8.3.28 起另有「不限时外出」（I05，只能人工解锁或结账时解锁；店主 2026-12-04 CQ2：不做逾期提醒，8.3.45 去掉） */
export const AWAY_LOCK_MAX_HOURS = 4;
/** 「锁到 20:30」或「不限时」（8.3.28 起 lockUntil 可以为 null = 不限时外出） */
export const awayUntilText = (lockUntil: string | null, hm: (iso: string) => string) => (lockUntil ? `锁到 ${hm(lockUntil)}` : '不限时');
/** 页面上能选的时长（分钟）：半小时一档，最多 4 小时 */
export const AWAY_LOCK_MINUTE_OPTIONS = [30, 60, 90, 120, 150, 180, 210, 240] as const;
/** 刷牌预览里带的锁牌外出（8.3.47，餐厅入口 入2、泡池 池4）：只说锁到几点；没锁为 null，lockUntil 为 null = 不限时外出 */
export type AwayLockBrief = Pick<AwayLock, 'lockUntil'>;
/** 锁牌前收的预售记成手牌押金，原因写这个（结账时照押金抵扣）。预售至少预填门店设的默认押金金额（后台「前台规则」可改） */
export const AWAY_LOCK_REASON = '锁牌外出预收';

/** 怎么解的锁：客人回来、到时间自动（收银台改版 CX34 起不再自动解，只有以前的记录）、结账时 */
export type AwayLockReleaseKind = 'return' | 'expired' | 'checkout';

/** 手牌放在哪（收银台改版 CX35：放在前台，锁的时候填、打在保管条上）：最多几个字；直接回车时用的默认值 */
export const AWAY_KEEP_AT_MAX = 32;
export const AWAY_KEEP_AT_DEFAULT = '前台';
/** 几个人一起外出（CX32）一次最多几张手牌（与几张一起付的预付同一个上限） */
export const AWAY_BATCH_MAX = 30;

/**
 * 限时外出到点了没有（CX34）：到点不自动解锁，变橙、通知值班经理；返回过了几分钟（没到点、不限时为 null）
 */
export function awayDueMinutes(lockUntil: string | null, now: number): number | null {
  if (!lockUntil) return null;
  const over = now - new Date(lockUntil).getTime();
  return over >= 0 ? Math.floor(over / 60_000) : null;
}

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
  /** 手牌放在哪（CX35）；CX35 以前锁的为空串 */
  keepAt: string;
}

/** 外出清单的一行（CX31，GET /api/frontdesk/away-locks）：本店此刻锁着的外出 */
export interface AwayListItem {
  lockId: number;
  visitId: number;
  tagCode: string;
  /** 客人：会员写名字，散客写备注名或分区 */
  guest: string;
  checkedInAt: string;
  lockedAt: string;
  /** 锁到几点；null = 不限时 */
  lockUntil: string | null;
  keepAt: string;
  deposit: AwayLock['deposit'];
  lockedByName: string;
  /** 到点已经通知过值班经理（CX34）的时刻；没到点或还没通知为 null */
  dueNotifiedAt: string | null;
  /** 值班经理取消过的超时提醒到第几小时（CX37，没有为 0） */
  overtimeDismissedHours: number;
}

export interface AwayList {
  items: AwayListItem[];
  serverTime: string;
}

/**
 * 预售默认收多少：此刻应收（明细 − 单项打折 + 门票）减去已经押着的押金，至少是门店设的默认押金金额。
 * 只是预填，收银员可以改（要大于 0）
 */
export function awayLockPrefill(o: { billCents: number; discountCents: number; ticketCents: number; heldDepositCents: number; minimumCents: number }): number {
  const due = Math.max(0, o.billCents - o.discountCents + o.ticketCents - o.heldDepositCents);
  return Math.max(o.minimumCents, due);
}

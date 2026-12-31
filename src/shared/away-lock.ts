// 收银台「锁牌外出」（8.2.7，docs/V8227_AWAY_LOCK.md）：在店客人外出时锁住他的手牌，最多 4 小时；锁之前先收预售（一张手牌押金，结账时抵扣）。前后端共用。

import { MAX_GROUP_CHECKOUT_VISITS } from './frontdesk';

/** 限时锁牌最长几小时（店主 2026-11-27：不超过四个小时）；8.3.28 起另有「不限时外出」（I05，只能人工解锁或结账时解锁；店主 2026-12-04 CQ2：不做逾期提醒，8.3.45 去掉） */
export const AWAY_LOCK_MAX_HOURS = 4;
/** 「锁到 20:30」或「不限时」（8.3.28 起 lockUntil 可以为 null = 不限时外出） */
export const awayUntilText = (lockUntil: string | null, hm: (iso: string) => string) => (lockUntil ? `锁到 ${hm(lockUntil)}` : '不限时');
/** 刷牌预览里带的锁牌外出（8.3.47，餐厅入口 入2、泡池 池4）：只说锁到几点；没锁为 null，lockUntil 为 null = 不限时外出 */
export type AwayLockBrief = Pick<AwayLock, 'lockUntil'>;
/** 锁牌前收的预售记成手牌押金，原因写这个（结账时照押金抵扣）。预售至少预填门店设的默认押金金额（后台「前台规则」可改） */
export const AWAY_LOCK_REASON = '锁牌外出预收';

/** 怎么解的锁：客人回来、到时间自动（收银台改版 CX34 起不再自动解，只有以前的记录）、结账时 */
export type AwayLockReleaseKind = 'return' | 'expired' | 'checkout';

/** 手牌放在哪（收银台改版 CX35：放在前台，锁的时候填、打在保管条上）：最多几个字；直接回车时用的默认值 */
export const AWAY_KEEP_AT_MAX = 32;
export const AWAY_KEEP_AT_DEFAULT = '前台';
/** 几个人一起外出（CX32）一次最多几张手牌（与收银台大团上限对齐） */
export const AWAY_BATCH_MAX = MAX_GROUP_CHECKOUT_VISITS;

/**
 * 限时外出到点了没有（CX34）：到点不自动解锁，通知值班经理（AW9 起标红，原来变橙）；返回过了几分钟（没到点、不限时为 null）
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
  /**
   * 锁之前收的预售 / 预付当前消费（手牌押金）；当前消费为 ¥0 只锁牌不收钱的为 null（8.3.28 I05）。
   * AW3 起收款区几种方式合着收的记成几笔：id、单号、method 是第一笔，amount 是这把锁收的合计，methods 是各笔的方式（按先后去重）
   */
  deposit: { id: number; depositNo: string; method: import('./tag-deposit').TagDepositMethod; amount: number; methods: import('./tag-deposit').TagDepositMethod[] } | null;
  /** 手牌放在哪（CX35）；CX35 以前锁的为空串 */
  keepAt: string;
}

/** 预付是怎么收的：「现金」「扫码微信 + 现金」（AW3 起几种合着收；老记录没有 methods 的照第一笔） */
export function awayDepositMethodsText(d: Pick<NonNullable<AwayLock['deposit']>, 'method' | 'methods'>, labels: Record<string, string>): string {
  return (d.methods?.length ? d.methods : [d.method]).map((m) => labels[m] ?? m).join(' + ');
}

/** 外出留场一次锁牌共同的部分 */
interface AwayItemBase {
  lockId: number;
  visitId: number;
  /** 锁的是哪张牌（锁牌时那张） */
  tagCode: string;
  /** 客人：会员写名字，散客写备注名或分区 */
  guest: string;
  lockedAt: string;
  /** 锁到几点；null = 不限时 */
  lockUntil: string | null;
  keepAt: string;
  deposit: AwayLock['deposit'];
  lockedByName: string;
}

/** 外出清单的一行（CX31，GET /api/frontdesk/away-locks）：本店此刻锁着的外出 */
export interface AwayListItem extends AwayItemBase {
  checkedInAt: string;
  /** 到点已经通知过值班经理（CX34）的时刻；没到点或还没通知为 null */
  dueNotifiedAt: string | null;
  /** 值班经理取消过的超时提醒到第几小时（CX37，没有为 0；外出改版 AW12 起外出满一张浴票时锁单也算处理了这一张） */
  overtimeDismissedHours: number;
  /** 结账锁单的时刻（外出改版 AW13，左栏「锁单」按钮）；没锁为 null，升级前的服务端没有这一项 */
  billLockedAt?: string | null;
}

export interface AwayList {
  items: AwayListItem[];
  serverTime: string;
}

/** 外出记录里「怎么结束的」（外出改版 AW11）：解锁的方式，没解锁的看来访还开不开着 */
export type AwayHistoryEnd = AwayLockReleaseKind | 'open' | 'closed';
export const AWAY_HISTORY_END_LABELS: Record<AwayHistoryEnd, string> = {
  return: '回来解锁',
  checkout: '结账时解锁',
  expired: '到点自动解锁',
  open: '还锁着',
  closed: '来访已结束、没解锁',
};

/** 外出记录的一行（AW11，GET /api/frontdesk/away-locks/history?date=）：这个营业日锁的外出，按锁牌时刻算，含已经解锁的 */
export interface AwayHistoryItem extends AwayItemBase {
  /** 解锁的时刻；没解锁为 null */
  releasedAt: string | null;
  /** 谁解的锁；没解锁、或以前到点自动解的为 null */
  releasedByName: string | null;
  end: AwayHistoryEnd;
}

export interface AwayHistory {
  /** 查的哪个营业日 */
  date: string;
  items: AwayHistoryItem[];
  serverTime: string;
}

/**
 * 外出没回来、在店又满了一张浴票的说法（前台体验 11，店主 2026-12-15）：这条提醒从入场算、外出也算在店，
 * 刚出去几分钟的也会满；原来写「外出满 24 小时」，和同一行的「外出 15时48分」对不上、看不出从哪算。只改页面上的说法，
 * 服务端记下的通知标题、锁单原因、日报口径（「外出满 N 小时」）不动
 */
export const awayTicketLabel = (hours: number) => `在店满 ${hours} 小时 · 外出未归 · 待处理`;
/** 发卡台手牌上的小标写短的（卡片最窄 118 像素，手机宽的清单一栏一百多像素，三段放不下）：只写「在店满 24 小时 · 待处理」，外出看旁边的「锁牌」小标 */
export const awayTicketShortLabel = (hours: number) => `在店满 ${hours} 小时 · 待处理`;

/** 外出了多久（分钟）：解锁了算到解锁，还锁着的算到此刻 */
export function awayLengthMinutes(lockedAt: string, releasedAt: string | null, now: number): number {
  return Math.max(0, Math.floor(((releasedAt ? new Date(releasedAt).getTime() : now) - new Date(lockedAt).getTime()) / 60_000));
}

/** 「2时05分」「35分」 */
export function awayLengthText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  return h ? `${h}时${String(minutes % 60).padStart(2, '0')}分` : `${minutes}分`;
}

/**
 * 预售默认收多少：此刻应收（明细 − 单项打折 + 门票）减去已经押着的押金，至少是门店设的默认押金金额。
 * 只是预填，收银员可以改（要大于 0）
 */
export function awayLockPrefill(o: { billCents: number; discountCents: number; ticketCents: number; heldDepositCents: number; minimumCents: number }): number {
  const due = Math.max(0, o.billCents - o.discountCents + o.ticketCents - o.heldDepositCents);
  return Math.max(o.minimumCents, due);
}

// 收银台改版 ⑦（店主 2026-12-07 CX60–CX66，docs/CASHIER_REVAMP.md 第 13 节）：会员的消费密码、挂会员的方式、撤下会员。前后端共用。
//   · 消费密码 6 位数字（CX61）：储值付款与储值押金都要输；一个营业日错满 5 次，这一天不能再用储值（换营业日解开）；
//   · 老会员在收银台、发卡台设（CX63，客人自己输两次；已有密码的改要先输旧的）；忘了的在小程序重置（CX64，小程序线做）；
//   · 会员管理页能「取消密码」（CX65，要改资料权限、写原因、进日报），取消后储值付款不用密码，直到重新设；
//   · 挂会员只认刷会员卡、扫小程序会员码（CX60）；没带卡也没手机的值班经理授权按手机号挂（CX62）；当场办卡的直接挂（默认，待确认）；
//   · 撤下会员（CX66）：挂上的人 15 分钟内能自己撤，过了或不是挂的人要值班经理授权；写原因、进日报。

export const PAY_PIN_LENGTH = 6;
export const PAY_PIN_RE = /^\d{6}$/;
/** 一个营业日错满几次锁住 */
export const PAY_PIN_MAX_FAILURES = 5;

/**
 * 太简单的密码不让设（默认，待确认）：6 位一样（111111）、顺着或倒着连（123456、654321、012345、987654）。
 * 返回不能用的原因；能用为 null
 */
export function weakPayPin(pin: string): string | null {
  if (!PAY_PIN_RE.test(pin)) return `消费密码要 ${PAY_PIN_LENGTH} 位数字`;
  if (/^(\d)\1{5}$/.test(pin)) return '6 位都一样，太容易被猜到，换一个';
  const d = [...pin].map(Number);
  const step = d[1]! - d[0]!;
  if ((step === 1 || step === -1) && d.every((x, i) => i === 0 || x - d[i - 1]! === step)) return '连着的数字太容易被猜到，换一个';
  return null;
}

/** 一位会员此刻的消费密码状态（前台、会员管理页显示用；不含密码本身） */
export interface PayPinState {
  memberId: number;
  memberName: string;
  /** 设没设 */
  set: boolean;
  setAt: string | null;
  /** 这个营业日错了几次、还能错几次、锁没锁 */
  failures: number;
  remaining: number;
  locked: boolean;
}

export const PAY_PIN_EVENT_KINDS = ['set', 'change', 'cancel'] as const;
export type PayPinEventKind = (typeof PAY_PIN_EVENT_KINDS)[number];
export const PAY_PIN_EVENT_LABELS: Record<PayPinEventKind, string> = { set: '设了消费密码', change: '改了消费密码', cancel: '取消了消费密码' };

/** 设、改、取消密码的一条记录（会员管理页列出来，CX65「取消记录要能查」） */
export interface PayPinEvent {
  id: number;
  kind: PayPinEventKind;
  at: string;
  staffName: string;
  reason: string;
}

export interface PayPinDetail extends PayPinState {
  events: PayPinEvent[];
}

/** 挂会员是怎么挂的（CX60、CX62）；接待时就记的没有这一项 */
export const MEMBER_ATTACH_VIAS = ['card', 'mp_code', 'phone_grant', 'new_member'] as const;
export type MemberAttachVia = (typeof MEMBER_ATTACH_VIAS)[number];
export const MEMBER_ATTACH_VIA_LABELS: Record<MemberAttachVia, string> = {
  card: '刷会员卡',
  mp_code: '扫小程序会员码',
  phone_grant: '值班经理授权按手机号',
  new_member: '当场办卡',
};

/** 挂上的人几分钟内能自己撤下（CX66） */
export const MEMBER_DETACH_SELF_MINUTES = 15;

/** 手牌上的会员是谁、什么时候、怎么挂上的（接待时就记的：开牌的人、开牌时间，via 为 null） */
export interface VisitMemberAttach {
  at: string;
  byId: number;
  byName: string;
  via: MemberAttachVia | null;
}

/** 手牌是不是值班经理授权才能撤下会员（CX66）：不是挂的人，或挂上超过 15 分钟 */
export function detachNeedsGrant(attach: Pick<VisitMemberAttach, 'at' | 'byId'>, actorId: number, now: number): boolean {
  return attach.byId !== actorId || now - new Date(attach.at).getTime() > MEMBER_DETACH_SELF_MINUTES * 60_000;
}

/** 手机号后 4 位（CX62 授权按手机号挂时核对） */
export const PHONE_LAST4_RE = /^\d{4}$/;

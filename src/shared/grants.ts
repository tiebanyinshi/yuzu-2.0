// 当场授权：值班经理 / 店总（或店主）在当前弹窗输入自己的账号密码，服务端签发一次性授权，
// 绑定用途、申请的员工与授权对象，5 分钟内有效；业务请求只带授权编号，密码不进入本机的待确认记录。
//   · vip_tag：散客或等级不够的会员使用 VIP 柜（值班经理、店总、店主可授权，经营规则开启后才可用）；
//   · over_limit：超过单笔上限的充值 / 消费（店总、店主可授权）；
//   · checkout_discount：结账时的「优惠 / 免单」（值班经理、店总、店主可授权，R1.2）；
//   · ticket_discount：改成更便宜的票种或儿童免票，接待时直接选免票也算（值班经理、店总、店主可授权，R1.2）；
//   · member_refund：退储值（店总、店主可授权，v0.7.26，M69），绑定会员与退的本金；
//   · member_phone：店员、客户经理改会员手机号（值班经理、店总、店主可授权，v0.7.26，M77），绑定会员与新号码；
//   · line_void：退超过小额上限的菜（值班经理、店总、店主可授权，8.0.8，B02），绑定那一条明细、金额与原因；
//     桌台送菜（赠送）也用它，不看金额（店主 2027-01-02 JD4），绑定是送不是退；
//   · checkin_risk：前台风控（值班经理、店总、店主可授权，8.1.15，docs/FRONTDESK_RISK_V8115.md）：
//     名下有没处理完的「未结离店」的会员发牌（绑定这几位会员与原因），或一笔超时加收（绑定来访、金额与原因）。
// 优惠与降档的原因由申请的员工在弹窗里填写，随授权一起签发、核销后记到单据上。

//   · company_charge：结账时「公司承担」（值班经理、店总、店主可授权，8.2.4，docs/V8224_DINING.md 第 5 节），绑定一起结账的来访或开台、金额、原因与说明。
//   · bill_unlock：后台打开「解开结账锁单要经理授权」以后解锁（值班经理、店总、店主可授权，8.3.31 D2），绑定这几张手牌与原因；
//   · ticket_downgrade：门票一键降档——后台打开「每次都要授权」，或累计降超过一档（值班经理、店总、店主可授权，8.3.31 I16、D2），
//     绑定这位客人与降完以后一共降几档、原因。
//   · ticket_line_discount：门票打折 / 赠送 / 改价超过打折人那一档的下限（8.3.32 I16，授权人那一档要够打到这个价），绑定这位客人、此刻的门票原价与折后价、原因。
//   · pay_tx_reuse：没入账的扫码钱挪到别的手牌（桌台）结账（收银台改版 CX54，值班经理、店总、店主可授权），绑定这笔交易、要结的来访或开台与原因；进日报。
//   · prepay_refund：手牌还在店时退预付（收银台改版 CX09，值班经理、店总、店主可授权；值班经理以上退自己收的不用），绑定这一笔预付。
//   · member_attach：没带卡也没手机时按手机号挂会员（CX62，值班经理、店总、店主可授权），绑定这位客人与这位会员；进日报。
//   · member_detach：挂上超过 15 分钟、或不是本人挂的撤下会员（CX66，值班经理、店总、店主可授权），绑定这位客人、这位会员与原因；进日报。
//   · room_fee_revoke：开始计费超过 15 分钟撤销计费（房间第 3 批 3d-2，FJ13，值班经理、店总、店主可授权），绑定这间房、这张计费单与原因；进日报。
//   · pay_conflict：这几张手牌（几桌）还有没处理的扫码 / POS 钱时放行结账（防并发 BK5，值班经理、店总、店主可授权），绑定手牌或桌台、放过的那几笔与原因。
//   · room_over_capacity：钟房选房间超过核定人数时放行（防并发 BK8，值班经理、店总、店主可授权；自己就是的写原因直接放），绑定房间、客人、房里现在的几位与原因。
//   · wallet_pay：后台打开「储值付款要当场凭证」以后，客人没带手机也没带会员卡时用储值付款（亮会员码结账 LM2、LM7，
//     值班经理、店总、店主可授权；收银的本人不能给自己授权，店主除外），绑定这位会员与手机后 4 位；进日报。
import type { Permission } from './permissions';

export const GRANT_PURPOSES = [
  'vip_tag',
  'over_limit',
  'checkout_discount',
  'ticket_discount',
  'member_refund',
  'member_phone',
  'line_void',
  'checkin_risk',
  'line_discount',
  'company_charge',
  'bill_unlock',
  'ticket_downgrade',
  'ticket_line_discount',
  'pay_tx_reuse',
  'prepay_refund',
  'member_attach',
  'member_detach',
  'room_fee_revoke',
  'pay_conflict',
  'room_over_capacity',
  'wallet_pay',
] as const;
export type GrantPurpose = (typeof GRANT_PURPOSES)[number];

export const GRANT_TTL_MINUTES = 5;

/** 各用途的授权人要有哪项权限（服务端签发、核销时都核对；本人改密码页据此决定显示不显示「授权密码」） */
export const GRANT_APPROVER_PERMISSION: Record<GrantPurpose, Permission> = {
  vip_tag: 'auth.vipOverride',
  over_limit: 'auth.overLimit',
  checkout_discount: 'auth.discount',
  ticket_discount: 'auth.discount',
  member_refund: 'auth.memberRefund',
  member_phone: 'auth.memberPhone',
  line_void: 'frontdesk.correct',
  checkin_risk: 'auth.checkinRisk',
  line_discount: 'auth.discount',
  company_charge: 'auth.companyCharge',
  bill_unlock: 'auth.discount',
  ticket_downgrade: 'auth.discount',
  ticket_line_discount: 'auth.discount',
  pay_tx_reuse: 'auth.discount',
  prepay_refund: 'auth.discount',
  member_attach: 'auth.discount',
  member_detach: 'auth.discount',
  // 与房态中心「超过 15 分钟自己能撤」同一项权限（值班经理、店总、店主）
  room_fee_revoke: 'frontdesk.correct',
  pay_conflict: 'auth.discount',
  room_over_capacity: 'frontdesk.correct',
  wallet_pay: 'auth.discount',
};
/** 能授权至少一种用途的权限（有其中一项的人才用得上授权密码、权限卡） */
export const GRANT_APPROVER_PERMISSIONS: readonly Permission[] = [...new Set(Object.values(GRANT_APPROVER_PERMISSION))];

// ── 快捷授权（8.3.29，I17，D4；docs/CASHIER_V8326.md 第 11 节）──
// 授权人不用再输手机号与登录密码：刷自己的权限卡，或在弹窗里点选自己、输 6 位授权密码；手机号 + 登录密码收在「其他方式」里照旧能用。
/** 授权密码几位（系统生成、只显示一次，同点单密码） */
export const AUTH_PIN_LENGTH = 6;
/**
 * 快捷授权开不开：店主 2026-12-04 CQ4「这个功能先去除，暂时不用」，8.3.50 起关（docs/CASHIER_V8326.md 第 35 节）。
 * 关着时授权弹窗只有授权人手机号 + 登录密码，服务端不认刷权限卡、授权密码（QUICK_AUTH_OFF），不能再生成授权密码、绑权限卡；
 * 已有的照旧能收回、解绑。库里的授权密码摘要、权限卡芯片号不动，以后要用改回 true。
 */
export const QUICK_AUTH_ENABLED = false as boolean;
/**
 * 门票改便宜的票种、免票（R1.2）与门票一键降档（8.3.31 D2）要不要当场授权：店主 2026-12-04「免票和降档也放开」，8.3.50 起关
 * （docs/CASHIER_V8326.md 第 35 节）。关着时接待选免票、在店改便宜的票种或免票、结账时补选免票、降档（降过的再降也一样）都直接办，
 * 这两项授权（ticket_discount、ticket_downgrade）不再签发；后台「门票一键降档每次都要经理授权」不起作用、不显示。以后要用改回 true。
 */
export const TICKET_AUTH_ENABLED = false as boolean;
/** 授权人怎么证明是自己：刷权限卡 / 点选 + 6 位授权密码 / 手机号 + 登录密码（不带 mode 的旧请求按 password） */
export type AuthorizeCredentials = { mode: 'card'; cardUid: string } | { mode: 'pin'; staffId: number; pin: string } | { mode: 'password'; username: string; password: string };
/** 授权弹窗里点选的授权人（GET /api/auth/approvers?purpose=）：本店在职、岗位能授权这项的人；不能由本人授权的用途不列本人 */
export interface Approver {
  id: number;
  name: string;
  roleLabel: string;
  /** 有授权密码（没有的点了也输不了，灰掉） */
  hasPin: boolean;
  /** 绑了权限卡 */
  hasCard: boolean;
}
/** 本人的授权密码、权限卡（本人改密码页） */
export interface AuthQuickStatus {
  hasPin: boolean;
  pinSetAt: string | null;
  hasCard: boolean;
  /** 版本号（staff.auth_quick_version）：生成、收回、绑、解绑都原样带回，对不上就拒绝 */
  version: number;
}

/** VIP 柜授权的对象：哪位客人（会员编号；散客为 null）用哪张柜 */
export interface VipGrantTag {
  code: string;
  memberId: number | null;
}

export interface VipTagScope {
  tags: VipGrantTag[];
}

/** 超过单笔上限的授权对象：哪位会员、哪类业务、多少金额（金额必须与办理时完全一致） */
export interface OverLimitScope {
  kind: 'recharge' | 'consume';
  memberId: number;
  amount: number;
  /** 8.1.37：为店员手动金额超过本人上限而授权时，这一笔里手动金额的合计 */
  manual?: number;
}

/** 优惠 / 免单的授权对象：一起结账的来访（升序）、优惠金额与原因（金额与客人必须与结账时完全一致）；
 *  桌台结账（餐饮第二步）时来访为空，对象是一起结账的开台（升序） */
export interface DiscountScope {
  visitIds: number[];
  tableSessionIds?: number[];
  amount: number;
  reason: string;
  /** AY7：收银员勾选「不用按摩礼遇」时传 false，供签发授权按相同结账口径核算可优惠基数 */
  massageGift?: boolean;
}

/** 降低票种 / 免票的授权对象：哪张手牌改成哪个票种（接待时为将要发的牌），以及原因 */
export interface TicketGrantItem {
  tagCode: string;
  ticketTypeId: number;
}
export interface TicketDiscountScope {
  items: TicketGrantItem[];
  reason: string;
}

/** 退储值的授权对象：哪位会员、退多少本金（与办理时完全一致） */
export interface MemberRefundScope {
  memberId: number;
  amount: number;
}

/** 改会员手机号的授权对象：哪位会员改成哪个号码 */
export interface MemberPhoneScope {
  memberId: number;
  phone: string;
}

/** 退大额的菜的授权对象（8.0.8，B02）：哪一条明细、多少金额、什么原因（授权人在弹窗里看得到菜名、金额与原因） */
export interface LineVoidScope {
  lineId: number;
  amount: number;
  name: string;
  reason: string;
  /** 桌台送菜（JD4）：经理点头的是送（菜照出），不是退；不带是退菜 */
  gift?: true;
}

/** 解开结账锁单的授权对象（8.3.31 D2）：这几张手牌（来访升序）与原因 */
export interface BillUnlockScope {
  visitIds: number[];
  reason: string;
}

/** 门票一键降档的授权对象（8.3.31 I16）：哪位客人、降完以后一共降几档（-1、-2……）、从几档降到几档、原因 */
export interface TicketDowngradeScope {
  visitId: number;
  tagCode: string;
  segmentsDelta: number;
  fromSegments: number;
  toSegments: number;
  reason: string;
}

/** 门票打折 / 赠送 / 改价的授权对象（8.3.32 I16）：哪位客人、此刻的门票原价、要收多少、原因 */
export interface TicketLineDiscountScope {
  visitId: number;
  tagCode: string;
  name: string;
  listAmount: number;
  finalAmount: number;
  reason: string;
}

/** 扫码钱挪到别的手牌（桌台）的授权对象（CX54）：哪一笔交易、挪去结哪几张手牌（来访升序）或哪几桌、原因 */
export interface PayTxReuseScope {
  txId: number;
  visitIds: number[];
  tableSessionIds: number[];
  reason: string;
}

/** 手牌还在店时退预付（CX09）：哪一笔预付（给授权人看手牌、金额、谁付的） */
export interface PrepayRefundScope {
  depositId: number;
  depositNo: string;
  tagCode: string;
  amount: number;
  payerNote: string;
}

/** 按手机号挂会员（CX62）：哪位客人（来访）、哪位会员（给授权人看手机后 4 位） */
export interface MemberAttachScope {
  visitId: number;
  tagCode: string;
  memberId: number;
  memberName: string;
  phoneLast4: string;
}

/** 撤下会员（CX66）：哪位客人、挂着的哪位会员、原因 */
export interface MemberDetachScope {
  visitId: number;
  tagCode: string;
  memberId: number;
  memberName: string;
  reason: string;
}

/** 超过 15 分钟撤销计费（3d-2，FJ13）：哪间房、哪张计费单（给授权人看房号、开始计费多久了）、原因 */
export interface RoomFeeRevokeScope {
  spaceId: number;
  runId: number;
  room: string;
  minutes: number;
  reason: string;
}

/** 付款冲突放行（防并发 BK5）：结哪几张手牌（几桌）、放过哪几笔没处理的扫码 / POS 钱、原因 */
export interface PayConflictScope {
  visitIds: number[];
  tableSessionIds: number[];
  txIds: number[];
  reason: string;
}

/** 钟房选房间超员放行（防并发 BK8）：哪间房、哪位客人排进去、房里现在的几位（之后又有人进来要重新授权）、原因 */
export interface RoomOverCapacityScope {
  spaceId: number;
  visitId: number;
  guestIds: number[];
  reason: string;
}

/** 没带手机也没带会员卡时用储值付款（亮会员码结账 LM2）：哪位会员（给授权人看姓名与手机后 4 位，由授权人向客人核对） */
export interface WalletPayScope {
  memberId: number;
  memberName: string;
  phoneLast4: string;
}

export type VipGrantRequest = { purpose: 'vip_tag'; scope: VipTagScope };
export type OverLimitGrantRequest = { purpose: 'over_limit'; scope: OverLimitScope };
export type DiscountGrantRequest = { purpose: 'checkout_discount'; scope: DiscountScope };
export type TicketGrantRequest = { purpose: 'ticket_discount'; scope: TicketDiscountScope };
export type MemberRefundGrantRequest = { purpose: 'member_refund'; scope: MemberRefundScope };
export type MemberPhoneGrantRequest = { purpose: 'member_phone'; scope: MemberPhoneScope };
export type LineVoidGrantRequest = { purpose: 'line_void'; scope: LineVoidScope };
export type CheckinRiskGrantRequest = { purpose: 'checkin_risk'; scope: import('./frontdesk-risk').CheckinRiskScope };
/** 单项打折超过自己那一档的下限（8.2.1） */
export type LineDiscountGrantRequest = { purpose: 'line_discount'; scope: import('./line-discount').LineDiscountScope };
export type CompanyChargeGrantRequest = { purpose: 'company_charge'; scope: import('./dining-v8224').CompanyChargeScope };
export type BillUnlockGrantRequest = { purpose: 'bill_unlock'; scope: BillUnlockScope };
export type TicketDowngradeGrantRequest = { purpose: 'ticket_downgrade'; scope: TicketDowngradeScope };
export type TicketLineDiscountGrantRequest = { purpose: 'ticket_line_discount'; scope: TicketLineDiscountScope };
export type PayTxReuseGrantRequest = { purpose: 'pay_tx_reuse'; scope: PayTxReuseScope };
export type PrepayRefundGrantRequest = { purpose: 'prepay_refund'; scope: Pick<PrepayRefundScope, 'depositId'> & Partial<PrepayRefundScope> };
export type MemberAttachGrantRequest = { purpose: 'member_attach'; scope: Pick<MemberAttachScope, 'visitId' | 'memberId'> & Partial<MemberAttachScope> };
export type MemberDetachGrantRequest = { purpose: 'member_detach'; scope: Pick<MemberDetachScope, 'visitId' | 'reason'> & Partial<MemberDetachScope> };
export type RoomFeeRevokeGrantRequest = { purpose: 'room_fee_revoke'; scope: Pick<RoomFeeRevokeScope, 'spaceId' | 'runId' | 'reason'> & Partial<RoomFeeRevokeScope> };
export type PayConflictGrantRequest = { purpose: 'pay_conflict'; scope: PayConflictScope };
export type RoomOverCapacityGrantRequest = { purpose: 'room_over_capacity'; scope: RoomOverCapacityScope };
export type WalletPayGrantRequest = { purpose: 'wallet_pay'; scope: Pick<WalletPayScope, 'memberId'> & Partial<WalletPayScope> };
export type GrantRequest =
  | VipGrantRequest
  | OverLimitGrantRequest
  | DiscountGrantRequest
  | TicketGrantRequest
  | MemberRefundGrantRequest
  | MemberPhoneGrantRequest
  | LineVoidGrantRequest
  | CheckinRiskGrantRequest
  | LineDiscountGrantRequest
  | CompanyChargeGrantRequest
  | BillUnlockGrantRequest
  | TicketDowngradeGrantRequest
  | TicketLineDiscountGrantRequest
  | PayTxReuseGrantRequest
  | PrepayRefundGrantRequest
  | MemberAttachGrantRequest
  | MemberDetachGrantRequest
  | RoomFeeRevokeGrantRequest
  | PayConflictGrantRequest
  | RoomOverCapacityGrantRequest
  | WalletPayGrantRequest;

/** 签发的授权：授权编号、授权人与有效期，连同申请时的用途与对象 */
export type Granted<R extends GrantRequest = GrantRequest> = R & {
  grantId: string;
  approverName: string;
  expiresAt: string;
};
export type IssuedGrant = Granted;
export type VipGrant = Granted<VipGrantRequest>;
export type OverLimitGrant = Granted<OverLimitGrantRequest>;
export type DiscountGrant = Granted<DiscountGrantRequest>;
export type TicketGrant = Granted<TicketGrantRequest>;
export type CheckinRiskGrant = Granted<CheckinRiskGrantRequest>;
export type LineDiscountGrant = Granted<LineDiscountGrantRequest>;
export type CompanyChargeGrant = Granted<CompanyChargeGrantRequest>;

/** 来访编号按升序去重，授权与结账按同一顺序比较 */
export const sortedVisitIds = (ids: readonly number[]) => [...new Set(ids)].sort((a, b) => a - b);

/** 优惠授权是否仍可用于这次结账（客人、金额一致且未过期；服务端核销时再核对一次）。now 是门店系统的钟（页面给 serverNowMs()，不按这台电脑的钟） */
export function discountGrantFits(grant: DiscountGrant | null, visitIds: readonly number[], amount: number, now: number, tableSessionIds: readonly number[] = []): grant is DiscountGrant {
  if (!grant || grant.scope.amount !== amount || new Date(grant.expiresAt).getTime() <= now) return false;
  const same = (x: readonly number[], y: readonly number[]) => {
    const a = sortedVisitIds(x);
    const b = sortedVisitIds(y);
    return a.length === b.length && a.every((id, i) => id === b[i]);
  };
  return same(grant.scope.visitIds, visitIds) && same(grant.scope.tableSessionIds ?? [], tableSessionIds);
}

/** 降档 / 免票授权是否覆盖这些手牌与票种 */
export function ticketGrantCovers(scope: TicketDiscountScope, needed: readonly TicketGrantItem[]): boolean {
  return needed.every((n) => scope.items.some((t) => t.tagCode === n.tagCode && t.ticketTypeId === n.ticketTypeId));
}

/** 超限授权是否仍可用于这笔业务（金额、会员、业务类型一致且未过期；服务端核销时再核对一次）。now 是门店系统的钟（页面给 serverNowMs()） */
export function overLimitGrantFits(grant: OverLimitGrant | null, scope: OverLimitScope, now: number): grant is OverLimitGrant {
  return (
    !!grant &&
    grant.scope.kind === scope.kind &&
    grant.scope.memberId === scope.memberId &&
    grant.scope.amount === scope.amount &&
    // 手动金额授权（8.1.37）：手动金额变了要重新授权
    (grant.scope.manual === undefined || grant.scope.manual === scope.manual) &&
    new Date(grant.expiresAt).getTime() > now
  );
}

/** 授权是否覆盖这些需要授权的柜（柜号与客人都要一致） */
export function grantCovers(scope: VipTagScope, needed: readonly VipGrantTag[]): boolean {
  return needed.every((n) => scope.tags.some((t) => t.code === n.code && t.memberId === n.memberId));
}

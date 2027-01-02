// 当场授权（店主 ❓2 / ❓4）：授权人在当前弹窗输入自己的账号密码，服务端核对后签发一次性授权。
//
//   · 用途 vip_tag：散客或等级不够的会员使用 VIP 柜（值班经理及以上，「会员权益 → VIP 柜」开启当场授权后才可用）；
//     用途 over_limit：超过单笔上限的充值 / 消费（店总、店主）；
//     用途 checkout_discount：结账时的「优惠 / 免单」，绑定一起结账的来访与金额（值班经理及以上，R1.2）；QY1（店主 2026-12-14）起授权人那一档的
//     单笔限额要够这个金额（默认值班经理 ¥200、店总 ¥1,000、店主不限，后台「收银台规则」改），签发、核销时都核对；整单调整记的时候也走它；
//     用途 ticket_discount：改成更便宜的票种或免票（接待时直接选免票也算），绑定手牌与票种（值班经理及以上，R1.2）；
//     优惠与降档的原因由申请的员工在弹窗里填写，随授权签发，核销后记到单据上；
//     用途 member_refund：退储值（店总、店主，v0.7.26，M69），绑定会员与退的本金；
//     用途 member_phone：店员、客户经理改会员手机号（值班经理及以上，v0.7.26，M77），绑定会员与新号码；
//     用途 checkin_risk：前台风控（值班经理及以上，8.1.15，docs/FRONTDESK_RISK_V8115.md）——名下有没处理完的「未结离店」的会员发牌
//     （绑定这几位会员与原因），或一笔超时加收（绑定来访、金额与原因）；
//     用途 line_discount：单项打折超过打折人那一档的下限（8.2.1，docs/V8221_CASHIER.md），绑定那一行、此刻的原价与折后价；
//     授权人要有「当场授权优惠」的权限，而且他那一档的下限够打到这个价；
//   · 授权绑定用途、申请的员工和授权对象（哪位客人用哪张柜 / 哪位会员的哪类业务、多少金额），5 分钟内有效，只能用一次；
//   · 业务请求只带授权编号，在同一事务里核销：业务回滚时核销一起回滚，授权仍可在有效期内再用；
//   · 授权人的密码错误与登录共用限流计数；失败返回 403 而不是 401，不会把前台员工自己登出；
//   · 授权人可以就是当班的值班经理本人（再输一次自己的密码确认）；但「优惠 / 免单」不能由收银的本人授权，
//     值班经理、店总自己收银时要另一位值班经理、店总或店主授权，店主本人除外（R1.2-b，店主 2026-10-29 决定）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MANUAL_CONSUME_SELF_LIMIT_CENTS } from '@shared/deduction';
import { DEFAULT_FRONTDESK_RULES, MAX_GROUP_CHECKOUT_VISITS, normalizeTagCode, TAG_CODE_PATTERN, type FrontdeskRules } from '@shared/frontdesk';
import {
  GRANT_APPROVER_PERMISSION,
  GRANT_APPROVER_PERMISSIONS,
  GRANT_PURPOSES,
  grantCovers,
  GRANT_TTL_MINUTES,
  QUICK_AUTH_ENABLED,
  sortedVisitIds,
  TICKET_AUTH_ENABLED,
  ticketGrantCovers,
  type DiscountScope,
  type GrantPurpose,
  type MemberPhoneScope,
  type MemberRefundScope,
  type IssuedGrant,
  type OverLimitScope,
  type TicketDiscountScope,
  type TicketGrantItem,
  type VipGrantTag,
  type VipTagScope,
  type LineVoidScope,
  type BillUnlockScope,
  type TicketDowngradeScope,
  type TicketLineDiscountScope,
  type PayConflictScope,
  type RoomOverCapacityScope,
  type PayTxReuseScope,
  type PrepayRefundScope,
  type MemberAttachScope,
  type MemberDetachScope,
  type RoomFeeRevokeScope,
  type WalletPayScope,
} from '@shared/grants';
import { MAX_SURCHARGE_CENTS, riskGrantCovers, type CheckinRiskScope } from '@shared/frontdesk-risk';
import { COMPANY_REASONS, MAX_COMPANY_NOTE, type CompanyChargeScope } from '@shared/dining-v8224';
import { formatYuan } from '@shared/money';
import { detachNeedsGrant, MEMBER_DETACH_SELF_MINUTES } from '@shared/member-pin';
import { can, type Duty, type Permission, type Role } from '@shared/permissions';
import { FEE_REVOKE_MINUTES, MAX_FEE_REVOKE_REASON } from '@shared/room-center';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps } from '../lib/context';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { parse, positiveCents } from '../lib/validate';
import { loadVipLockerRules } from '../modules/vip-lockers';
import { businessDateOf } from '@shared/business-date';
import { loadSettings } from '../modules/settings';
import { loadDiningRules } from '../modules/dining';
import { assertLineVoidPermission, canEnterLineVoid } from '../modules/dining-v8117';
import { loadRiskRules, unsettledDebts } from '../modules/frontdesk/risk';
import { settingRow } from '../lib/store-settings';
import {
  approverTiersLabel,
  effectiveDiscountRateText,
  isCashierDiscountPurpose,
  isTechSupportPosition,
  resolveDiscountPolicy,
  tierCapLabel,
  WCP_DISCOUNT_TIER_SHORT_LABELS,
  wcpDiscountTierOf,
  withinTierCap,
  type LineDiscountScope,
} from '@shared/line-discount';
import type { PositionKey } from '@shared/positions';
import { computeTableDiscountPool, computeVisitDiscountPool } from '../modules/frontdesk';
import { currentStoreId } from '../lib/store-context';
import { guard } from './guard';
import { abandonAuthQuick, ApproverCredentials, authenticateApprover, authQuickStatus, bindAuthCard, clearAuthPin, listApprovers, setAuthPin } from './auth-quick';
import { subjectOf } from './role-permissions';
import { assertStaffManageTarget } from '../modules/staff';
import { runningFeeRun } from '../modules/room-fee-runs-core';
import { lotsEnabled } from '../modules/wallet-lots';

const tagCode = z.string('请输入牌号').transform(normalizeTagCode).pipe(z.string().regex(TAG_CODE_PATTERN, '牌号格式不正确'));

const Purpose = z.object({ purpose: z.enum(GRANT_PURPOSES, '暂不支持该授权用途') });
const StaffIdParam = z.object({ id: z.coerce.number().int().positive() });

const VipScope = z.object({
  tags: z
    .array(z.object({ code: tagCode, memberId: z.number().int().positive().nullable() }))
    .min(1, '请说明授权哪张柜')
    .max(12, '一次最多授权 12 张柜'),
});

const OverLimitScopeInput = z.object({
  kind: z.enum(['recharge', 'consume'], '请说明授权哪类业务'),
  memberId: z.number().int().positive('请说明授权哪位会员'),
  amount: positiveCents('授权金额'),
  /** 8.1.37：店员储值扣款里手动输入的金额合计（只为它超过本人上限而授权时带） */
  manual: positiveCents('手动金额').optional(),
});

const DiscountScopeInput = z
  .object({
    visitIds: z.array(z.number().int().positive(), '请说明授权哪次结账').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`).default([]),
    /** 桌台结账（餐饮第二步）：一起结账的开台；手牌结账时不带 */
    tableSessionIds: z.array(z.number().int().positive()).max(10, '一次最多合并 10 桌').default([]),
    amount: positiveCents('优惠金额'),
    reason: z.string('请填写优惠原因').trim().min(2, '请填写优惠原因（至少 2 个字）').max(64, '优惠原因最多 64 字'),
    massageGift: z.boolean().optional(),
  })
  .refine((d) => d.visitIds.length > 0 !== d.tableSessionIds.length > 0, '请说明授权哪次结账');

const MemberRefundScopeInput = z.object({
  memberId: z.number().int().positive('请说明授权哪位会员'),
  amount: positiveCents('退的本金'),
});

const MemberPhoneScopeInput = z.object({
  memberId: z.number().int().positive('请说明授权哪位会员'),
  phone: z
    .string('请填写新手机号')
    .trim()
    .regex(/^1\d{10}$/, '手机号应为 11 位数字'),
});

/** 公司承担（8.2.4）：与优惠 / 免单一样绑定这次结账的手牌或桌台与金额，另带原因与说明 */
const CompanyScopeInput = z
  .object({
    visitIds: z.array(z.number().int().positive(), '请说明授权哪次结账').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`).default([]),
    tableSessionIds: z.array(z.number().int().positive()).max(10, '一次最多合并 10 桌').default([]),
    amount: positiveCents('公司承担的金额'),
    reason: z.enum(COMPANY_REASONS, '请选公司承担的原因'),
    note: z.string().trim().max(MAX_COMPANY_NOTE, `说明最多 ${MAX_COMPANY_NOTE} 个字`).default(''),
  })
  .refine((d) => d.visitIds.length > 0 !== d.tableSessionIds.length > 0, '请说明授权哪次结账')
  .refine((d) => d.reason !== 'other' || d.note.length >= 2, '选「其他」请写说明（至少 2 个字）');

const LineVoidScopeInput = z.object({
  lineId: z.number().int().positive('请说明授权退哪一道菜'),
  reason: z.string('请填写退菜原因').trim().min(2, '请填写退菜原因（至少 2 个字）').max(200, '原因最多 200 字'),
  /** 桌台送菜（JD4）：不带是退菜 */
  gift: z.literal(true).optional(),
});

const LineDiscountScopeInput = z.object({
  lineId: z.number().int().positive('请说明授权哪一行打折'),
  finalAmount: z.number('折后价不正确').int('折后价要以分为单位的整数').min(0, '折后价不能为负'),
  reason: z.string().trim().max(64, '原因最多 64 字').default(''),
});

const TicketLineDiscountScopeInput = z.object({
  visitId: z.number().int().positive('请说明授权哪张手牌的门票'),
  finalAmount: z.number('折后价不正确').int('折后价要以分为单位的整数').min(0, '折后价不能为负'),
  reason: z.string('请写打折的原因').trim().min(2, '请写打折的原因（至少 2 个字）').max(64, '原因最多 64 字'),
});

const TicketScopeInput = z.object({
  items: z
    .array(z.object({ tagCode, ticketTypeId: z.number().int().positive('请选择票种') }), '请说明授权哪张手牌改哪个票种')
    .min(1, '请说明授权哪张手牌改哪个票种')
    .max(12, '一次最多授权 12 张手牌'),
  reason: z.string('请填写原因').trim().min(2, '请填写原因（至少 2 个字）').max(100, '原因最多 100 字'),
});

const CheckinRiskScopeInput = z.discriminatedUnion(
  'kind',
  [
    z.object({
      kind: z.literal('checkin'),
      memberIds: z.array(z.number().int().positive('请说明授权哪位会员'), '请说明授权哪位会员').min(1, '请说明授权哪位会员').max(12, '一次最多授权 12 位'),
      reason: z.string('请填写放行的原因').trim().min(2, '请填写放行的原因（至少 2 个字）').max(100, '原因最多 100 字'),
    }),
    z.object({
      kind: z.literal('surcharge'),
      visitId: z.number().int().positive('请说明授权哪张手牌'),
      amount: positiveCents('加收金额').max(MAX_SURCHARGE_CENTS, `加收一笔最多 ${formatYuan(MAX_SURCHARGE_CENTS)}`),
      reason: z.string('请填写加收的原因').trim().min(2, '请填写加收的原因（至少 2 个字）').max(100, '原因最多 100 字'),
    }),
  ],
  '请说明授权的是发牌还是加收',
);

/** 解开结账锁单（8.3.31 D2）：这几张手牌与原因 */
const BillUnlockScopeInput = z.object({
  visitIds: z.array(z.number().int().positive(), '请说明解开哪几张手牌').min(1, '请说明解开哪几张手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`),
  reason: z.string('请填写解锁的原因').trim().min(2, '请填写解锁的原因（至少 2 个字）').max(60, '原因最多 60 个字'),
});

/** 门票一键降档（8.3.31 I16）：哪位客人、降完以后一共降几档、从几档降到几档（给授权人看）、原因 */
const TicketDowngradeScopeInput = z.object({
  visitId: z.number().int().positive('请说明哪位客人的门票'),
  segmentsDelta: z.number().int().min(-20, '最多降 20 档').max(-1, '降档数不正确'),
  fromSegments: z.number().int().min(2, '门票还在第一档，不用降'),
  reason: z.string('请填写降档的原因').trim().min(2, '请填写降档的原因（至少 2 个字）').max(100, '原因最多 100 字'),
});

/** 扫码钱挪到别的手牌（桌台）结账（收银台改版 CX54）：哪一笔交易、要结的来访或开台、原因 */
const PayTxReuseScopeInput = z
  .object({
    txId: z.number().int().positive('请说明是哪一笔扫码收款'),
    visitIds: z.array(z.number().int().positive()).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`).default([]),
    tableSessionIds: z.array(z.number().int().positive()).max(10, '一次最多合并 10 桌').default([]),
    reason: z.string('请填写挪用的原因').trim().min(2, '请填写挪用的原因（至少 2 个字）').max(60, '原因最多 60 个字'),
  })
  .refine((d) => d.visitIds.length > 0 !== d.tableSessionIds.length > 0, '请说明挪去结哪几张手牌或哪几桌');

/** 付款冲突放行（防并发 BK5）：结哪几张手牌或哪几桌、放过哪几笔、原因 */
const PayConflictScopeInput = z
  .object({
    visitIds: z.array(z.number().int().positive()).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`).default([]),
    tableSessionIds: z.array(z.number().int().positive()).max(10, '一次最多合并 10 桌').default([]),
    txIds: z.array(z.number().int().positive()).min(1, '请说明放过哪几笔').max(50, '没处理的太多，请先处理'),
    reason: z.string('请填写原因').trim().min(2, '请填写原因（至少 2 个字）').max(60, '原因最多 60 个字'),
  })
  .refine((d) => d.visitIds.length > 0 !== d.tableSessionIds.length > 0, '请说明结哪几张手牌或哪几桌');

/** 钟房选房间超员放行（防并发 BK8） */
const RoomOverCapacityScopeInput = z.object({
  spaceId: z.number().int().positive('请说明哪间房'),
  visitId: z.number().int().positive('请说明哪位客人'),
  guestIds: z.array(z.number().int().positive()).min(1, '请说明房里现在有哪几位').max(100),
  reason: z.string('请填写原因').trim().min(2, '请填写原因（至少 2 个字）').max(60, '原因最多 60 个字'),
});

/** 超过 15 分钟撤销计费（房间第 3 批 3d-2，FJ13）：哪间房、哪张计费单、原因（与撤销计费同一个长度上限） */
const RoomFeeRevokeScopeInput = z.object({
  spaceId: z.number().int().positive('请说明哪间房'),
  runId: z.number().int().positive('缺少计费单，请刷新页面后重试'),
  reason: z.string('请填写撤销原因').trim().min(2, '请填写撤销原因（至少 2 个字）').max(MAX_FEE_REVOKE_REASON, `原因最多 ${MAX_FEE_REVOKE_REASON} 字`),
});

/** 两组编号有没有交叉（扫码时为哪几张手牌收的、这次结的是哪几张） */
const overlaps = (a: readonly number[] | null, b: readonly number[]) => !!a && a.some((x) => b.includes(Number(x)));

/** 各用途：申请人需要的权限、授权人需要的权限，以及授权人岗位不够时的提示 */
const PURPOSE_RULES: Record<GrantPurpose, { approver: Permission; approverText: string }> = {
  vip_tag: { approver: GRANT_APPROVER_PERMISSION.vip_tag, approverText: '使用 VIP 柜，请值班经理、店总或店主授权' },
  over_limit: { approver: GRANT_APPROVER_PERMISSION.over_limit, approverText: '超过单笔上限，请店总或店主授权' },
  checkout_discount: { approver: GRANT_APPROVER_PERMISSION.checkout_discount, approverText: '优惠 / 免单，请有授权权限的部门负责人、总经办成员或总裁授权' },
  ticket_discount: { approver: GRANT_APPROVER_PERMISSION.ticket_discount, approverText: '降低票种或免票，请值班经理、店总或店主授权' },
  member_refund: { approver: GRANT_APPROVER_PERMISSION.member_refund, approverText: '退储值，请店总或店主授权' },
  member_phone: { approver: GRANT_APPROVER_PERMISSION.member_phone, approverText: '改会员手机号，请值班经理、店总或店主授权' },
  line_void: { approver: GRANT_APPROVER_PERMISSION.line_void, approverText: '退超过小额上限的菜，请值班经理、店总或店主授权' },
  checkin_risk: { approver: GRANT_APPROVER_PERMISSION.checkin_risk, approverText: '未结离店的会员发牌、超时加收，请值班经理、店总或店主授权' },
  line_discount: { approver: GRANT_APPROVER_PERMISSION.line_discount, approverText: '单项打折 / 赠送超过本单限额，请有授权权限的部门负责人、总经办成员或总裁授权' },
  company_charge: { approver: GRANT_APPROVER_PERMISSION.company_charge, approverText: '公司承担，请值班经理、店总或店主授权' },
  bill_unlock: { approver: GRANT_APPROVER_PERMISSION.bill_unlock, approverText: '解开结账锁单，请值班经理、店总或店主授权' },
  ticket_downgrade: { approver: GRANT_APPROVER_PERMISSION.ticket_downgrade, approverText: '门票降档，请值班经理、店总或店主授权' },
  ticket_line_discount: { approver: GRANT_APPROVER_PERMISSION.ticket_line_discount, approverText: '门票打折 / 改价 / 赠送超过本单限额，请有授权权限的部门负责人、总经办成员或总裁授权' },
  pay_tx_reuse: { approver: GRANT_APPROVER_PERMISSION.pay_tx_reuse, approverText: '扫码收款挪到别的手牌，请值班经理、店总或店主授权' },
  prepay_refund: { approver: GRANT_APPROVER_PERMISSION.prepay_refund, approverText: '手牌还在店时退预付，请值班经理、店总或店主授权' },
  member_attach: { approver: GRANT_APPROVER_PERMISSION.member_attach, approverText: '按手机号挂会员，请值班经理、店总或店主授权' },
  member_detach: { approver: GRANT_APPROVER_PERMISSION.member_detach, approverText: '撤下会员，请值班经理、店总或店主授权' },
  pay_conflict: { approver: GRANT_APPROVER_PERMISSION.pay_conflict, approverText: '还有没处理的扫码 / POS 钱时结账，请值班经理、店总或店主授权' },
  room_over_capacity: { approver: GRANT_APPROVER_PERMISSION.room_over_capacity, approverText: '房间超过核定人数还要安排，请值班经理、店总或店主授权' },
  room_fee_revoke: { approver: GRANT_APPROVER_PERMISSION.room_fee_revoke, approverText: `开始计费超过 ${FEE_REVOKE_MINUTES} 分钟撤销计费，请值班经理、店总或店主授权` },
  wallet_pay: { approver: GRANT_APPROVER_PERMISSION.wallet_pay, approverText: '没带手机也没带会员卡时用储值付款，请值班经理、店总或店主授权' },
};

/**
 * WCP 四层级收银优惠配置（2026-12-27 重构，frontdesk_rules.discountPolicy，与 frontdesk/common 的 loadFrontdeskRules 同一份；
 * 按店读，改了以后下一次签发、核销立即按新的核对）
 */
async function loadDiscountPolicy(db: Db) {
  const v = (await settingRow<Partial<FrontdeskRules>>(db, 'frontdesk_rules'))?.value;
  return resolveDiscountPolicy(v);
}

/** 收银台的两个授权开关（8.3.31 D2；前台规则里的，默认都关） */
async function cashierAuthSwitches(db: Db) {
  const v = (await settingRow<Partial<FrontdeskRules>>(db, 'frontdesk_rules'))?.value;
  return { billUnlock: v?.billUnlockRequireAuth ?? false, ticketDowngrade: v?.ticketDowngradeRequireAuth ?? false };
}

/** 后台「储值付款要当场凭证」开没开（亮会员码结账 LM4；前台规则里的，默认开） */
async function walletProofSwitch(db: Db) {
  return (await settingRow<Partial<FrontdeskRules>>(db, 'frontdesk_rules'))?.value?.walletProofRequired ?? DEFAULT_FRONTDESK_RULES.walletProofRequired;
}

/**
 * 收银台优惠当场授权核对（2026-12-27 WCP 四层级 + 每单总额统一池双封顶）：
 *   · 技术支持部（tech.lead / tech.staff）默认禁止在门店前台当场授权收银优惠（WCP-D7）；
 *   · 授权人层级须同时满足最低折扣比例与可选单笔最高金额（两者取较低者），签发（403）与核销（422）都核对。
 */
export async function assertCashierDiscountApprover(
  db: Db,
  approver: { displayName: string; role: Role; position: unknown },
  o: { baseCents: number; totalManualDiscountCents: number; status: 403 | 422; code: 'COMP_LIMIT_EXCEEDED' | 'AUTH_NOT_ALLOWED' | 'GRANT_INVALID' },
) {
  const pos = (approver.position as PositionKey | null) ?? null;
  if (isTechSupportPosition(pos)) {
    throw new AppError(
      o.status,
      o.status === 422 ? 'GRANT_INVALID' : 'AUTH_NOT_ALLOWED',
      `「${approver.displayName}」是技术支持部账号，默认不能在门店前台当场授权收银优惠；请由有授权权限的部门负责人、总经办成员或总裁${o.status === 422 ? '重新' : ''}授权`,
    );
  }
  const tier = wcpDiscountTierOf({ role: approver.role, position: pos });
  const policy = await loadDiscountPolicy(db);
  if (o.baseCents <= 0) {
    throw new AppError(o.status, o.code, '本单没有可人工优惠的原价消费，不能授权收银优惠', {
      baseCents: o.baseCents,
      totalManualDiscountCents: o.totalManualDiscountCents,
      tier,
    });
  }
  if (!withinTierCap(tier, policy, o.baseCents, o.totalManualDiscountCents)) {
    throw new AppError(
      o.status,
      o.code,
      `「${approver.displayName}」是${WCP_DISCOUNT_TIER_SHORT_LABELS[tier]}（${tierCapLabel(policy[tier])}），授权不了本单累计人工优惠 ${formatYuan(o.totalManualDiscountCents)}（可优惠原价总额 ${formatYuan(o.baseCents)}，${effectiveDiscountRateText(o.baseCents, o.totalManualDiscountCents)}）${o.status === 422 ? '（授权后账单或优惠规则已有变化）' : ''}；${approverTiersLabel(policy, o.baseCents, o.totalManualDiscountCents)}`,
      { baseCents: o.baseCents, totalManualDiscountCents: o.totalManualDiscountCents, tier },
    );
  }
}
const KIND_PERMISSION: Record<OverLimitScope['kind'], Permission> = { recharge: 'recharge.create', consume: 'consume.create' };
const KIND_LABEL: Record<OverLimitScope['kind'], string> = { recharge: '充值', consume: '消费' };

export function registerGrantRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  app.post('/api/auth/authorize', { preHandler: guard() }, async (req): Promise<IssuedGrant> => {
    const input = parse(Purpose, req.body);
    // 授权人怎么证明是自己（8.3.29：刷权限卡 / 点选 + 授权密码 / 手机号 + 登录密码）；先核对格式，密码等核对完申请人再核对
    const credentials = parse(ApproverCredentials, req.body);
    // 先核对申请人能不能办这项业务、这项授权现在需不需要，再核对授权人的密码
    let scope:
      | VipTagScope
      | OverLimitScope
      | DiscountScope
      | TicketDiscountScope
      | MemberRefundScope
      | MemberPhoneScope
      | LineVoidScope
      | CheckinRiskScope
      | LineDiscountScope
      | CompanyChargeScope
      | BillUnlockScope
      | TicketDowngradeScope
      | TicketLineDiscountScope
      | PayTxReuseScope
      | PayConflictScope
      | RoomOverCapacityScope
      | PrepayRefundScope
      | MemberAttachScope
      | MemberDetachScope
      | RoomFeeRevokeScope
      | WalletPayScope;
    let discountPoolCheck: { baseCents: number; totalManualDiscountCents: number; code: 'COMP_LIMIT_EXCEEDED' | 'AUTH_NOT_ALLOWED' } | null = null;
    const rawScope = (req.body as { scope?: unknown }).scope;
    if (input.purpose === 'vip_tag') {
      if (!can(req.actor, 'frontdesk.operate')) throw forbidden();
      scope = { tags: parse(VipScope, rawScope).tags };
      if (!(await loadVipLockerRules(sql)).overrideEnabled) {
        throw conflict('VIP_OVERRIDE_DISABLED', '未开启「VIP 柜当场授权」，请店主或店总在「管理后台 → 会员权益 → VIP 柜」开启后再授权');
      }
    } else if (input.purpose === 'checkout_discount') {
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      const d = parse(DiscountScopeInput, rawScope);
      if (d.tableSessionIds.length) {
        const sessionIds = sortedVisitIds(d.tableSessionIds);
        const res = await computeTableDiscountPool(sql, deps.config.timezone, sessionIds);
        if (res.sessionsFound !== sessionIds.length || res.openCount !== sessionIds.length) {
          throw conflict('TABLE_CLOSED', '所选桌台不存在或已结账，请刷新后重试');
        }
        if (res.pool.baseCents <= 0) throw unprocessable('DISCOUNT_BASE_ZERO', '本桌没有可人工优惠的原价消费，不能授权优惠');
        const totalManualDiscountCents = res.pool.lineUsedCents + d.amount;
        if (totalManualDiscountCents > res.pool.baseCents) {
          throw unprocessable('DISCOUNT_EXCEEDS_BASE', `本桌累计人工优惠 ${formatYuan(totalManualDiscountCents)} 超过了可人工优惠原价总额 ${formatYuan(res.pool.baseCents)}`);
        }
        discountPoolCheck = { baseCents: res.pool.baseCents, totalManualDiscountCents, code: 'COMP_LIMIT_EXCEEDED' };
        scope = { visitIds: [], tableSessionIds: sessionIds, amount: d.amount, reason: d.reason };
      } else {
        const visitIds = sortedVisitIds(d.visitIds);
        const res = await computeVisitDiscountPool(sql, deps.config.timezone, visitIds, new Date(), {
          includeBillAdjustments: false,
          ...(d.massageGift === false ? { massageGift: false } : {}),
        });
        if (res.visitsFound !== visitIds.length || res.openCount !== visitIds.length) {
          throw conflict('VISIT_CLOSED', '所选手牌不存在或已结账离店，请刷新后重试');
        }
        if (res.pool.baseCents <= 0) throw unprocessable('DISCOUNT_BASE_ZERO', '本单没有可人工优惠的原价消费，不能授权优惠');
        const totalManualDiscountCents = res.pool.lineUsedCents + res.pool.ticketUsedCents + d.amount;
        if (totalManualDiscountCents > res.pool.baseCents) {
          throw unprocessable('DISCOUNT_EXCEEDS_BASE', `本单累计人工优惠 ${formatYuan(totalManualDiscountCents)} 超过了可人工优惠原价总额 ${formatYuan(res.pool.baseCents)}`);
        }
        discountPoolCheck = { baseCents: res.pool.baseCents, totalManualDiscountCents, code: 'COMP_LIMIT_EXCEEDED' };
        scope = { visitIds, amount: d.amount, reason: d.reason };
      }
    } else if (input.purpose === 'company_charge') {
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      const d = parse(CompanyScopeInput, rawScope);
      scope = { visitIds: sortedVisitIds(d.visitIds), tableSessionIds: sortedVisitIds(d.tableSessionIds), amount: d.amount, reason: d.reason, note: d.note };
    } else if (input.purpose === 'ticket_discount') {
      if (!can(req.actor, 'frontdesk.operate')) throw forbidden();
      // 店主 2026-12-04「免票和降档也放开」：8.3.50 起改便宜的票种、免票不用授权，这项授权不再签发（不看授权人的手机号与密码）
      if (!TICKET_AUTH_ENABLED) throw conflict('GRANT_NOT_NEEDED', '改便宜的票种、免票不用授权（店主 2026-12-04 放开），直接改');
      scope = parse(TicketScopeInput, rawScope);
    } else if (input.purpose === 'member_refund') {
      if (!can(req.actor, 'member.refund')) throw forbidden();
      scope = parse(MemberRefundScopeInput, rawScope);
    } else if (input.purpose === 'line_void') {
      // 退大额的菜（8.0.8，B02）：授权绑定那一条明细、此刻的金额与原因；自己能更正的、小额的不用授权。
      // 申请与退菜同一套权限；只用于餐饮明细，别的明细照原来的更正流程（Codex 审查 d034bc6）。
      // 8.1.17（BW-4）：退菜按出品口——要这道菜所在出品口的「退菜」权限（原来是「前台挂账」；康美部能申请退水吧、果吧的菜）
      if (!canEnterLineVoid(req.actor)) throw forbidden();
      const v = parse(LineVoidScopeInput, rawScope);
      const [line] = await sql<{ name: string; amount: number; status: string; source: string }[]>`SELECT name, amount, status, source FROM bill_lines WHERE id = ${v.lineId}`;
      if (!line) throw notFound('这道菜不存在');
      if (line.source !== 'dining') {
        throw conflict('GRANT_NOT_DINING', `「${line.name}」不是餐饮的菜，当场授权只用于退菜；请按原来的更正流程：本人 15 分钟内，或经理用自己的账号作废`);
      }
      await assertLineVoidPermission(sql, req.actor, { id: v.lineId, source: line.source, name: line.name });
      if (can(req.actor, 'frontdesk.correct')) throw conflict('GRANT_NOT_NEEDED', `你的岗位可以直接${v.gift ? '送' : '退'}，不需要授权`);
      if (line.status !== 'active') throw conflict('ALREADY_VOIDED', `「${line.name}」已经退了`);
      const dining = await loadDiningRules(sql);
      // 送菜（JD4）不分金额都要授权：小额的也签发，不然店员直接送被拒、来申请又说不用，两头走不通
      if (!v.gift && line.source === 'dining' && dining.voidFreeCents > 0 && Number(line.amount) <= dining.voidFreeCents) {
        throw conflict('GRANT_NOT_NEEDED', `「${line.name}」${formatYuan(Number(line.amount))} 没有超过小额退菜上限 ${formatYuan(dining.voidFreeCents)}，可以直接退`);
      }
      scope = { lineId: v.lineId, amount: Number(line.amount), name: line.name, reason: v.reason, ...(v.gift ? { gift: true } : {}) };
    } else if (input.purpose === 'checkin_risk') {
      // 前台风控（8.1.15）：申请与发牌、挂账同一套权限；先核对这项授权现在需不需要
      if (!can(req.actor, 'frontdesk.operate')) throw forbidden();
      const v = parse(CheckinRiskScopeInput, rawScope);
      if (v.kind === 'checkin') {
        const memberIds = sortedVisitIds(v.memberIds);
        if (!(await loadRiskRules(sql)).enabled) throw conflict('GRANT_NOT_NEEDED', '发牌前风控没有开启，发牌不需要授权');
        const owing = new Set((await unsettledDebts(sql, memberIds)).map((d) => d.memberId));
        const clean = memberIds.filter((id) => !owing.has(id));
        if (clean.length) throw conflict('GRANT_NOT_NEEDED', '这位会员名下没有没处理完的「未结离店」，发牌不需要授权；请刷新后重试', { memberIds: clean });
        scope = { kind: 'checkin', memberIds, reason: v.reason };
      } else {
        // 自己能加收的不用授权
        if (can(req.actor, 'auth.checkinRisk')) throw conflict('GRANT_NOT_NEEDED', '你的岗位可以直接加收，不需要授权');
        const [visit] = await sql<{ status: string }[]>`SELECT status FROM visits WHERE id = ${v.visitId} AND store_id = ${currentStoreId()}`;
        if (!visit) throw notFound('来访记录不存在');
        if (visit.status !== 'open') throw conflict('VISIT_CLOSED', '这位客人已经离店，不能再加收');
        scope = { kind: 'surcharge', visitId: v.visitId, amount: v.amount, reason: v.reason };
      }
    } else if (input.purpose === 'line_discount') {
      // 单项打折 / 赠送（2026-12-27 WCP 四层级 + 每单总额统一池）：申请与打折同一套权限（收银）；自己本单合池额度够的不用授权
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      const v = parse(LineDiscountScopeInput, rawScope);
      const [line] = await sql<{ name: string; amount: number; status: string; billStatus: string; visitId: number }[]>`
        SELECT l.name, l.amount, l.status, b.status AS bill_status, v.id AS visit_id
        FROM bill_lines l JOIN bills b ON b.id = l.bill_id JOIN visits v ON v.bill_id = b.id
        WHERE l.id = ${v.lineId} AND v.store_id = ${currentStoreId()}`;
      if (!line) throw notFound('这一行明细不存在');
      if (line.status !== 'active' || line.billStatus !== 'open') throw conflict('LINE_NOT_DISCOUNTABLE', `「${line.name}」已作废或账单已结束，不能打折`);
      const listAmount = Number(line.amount);
      if (v.finalAmount >= listAmount) throw badRequest('折后价要比原价低');
      const res = await computeVisitDiscountPool(sql, deps.config.timezone, [Number(line.visitId)], new Date(), { excludeLineId: v.lineId, includeBillAdjustments: true });
      if (res.pool.baseCents <= 0) throw unprocessable('DISCOUNT_BASE_ZERO', '本单没有可人工优惠的原价消费，无法打折');
      const totalManualDiscountCents = res.pool.usedCents + (listAmount - v.finalAmount);
      const tier = wcpDiscountTierOf(req.actor);
      const policy = await loadDiscountPolicy(sql);
      if (withinTierCap(tier, policy, res.pool.baseCents, totalManualDiscountCents)) {
        throw conflict('GRANT_NOT_NEEDED', `没有超过你的本单限额（${WCP_DISCOUNT_TIER_SHORT_LABELS[tier]}：${tierCapLabel(policy[tier])}），可以直接打`);
      }
      discountPoolCheck = { baseCents: res.pool.baseCents, totalManualDiscountCents, code: 'AUTH_NOT_ALLOWED' };
      scope = { lineId: v.lineId, name: line.name, listAmount, finalAmount: v.finalAmount, reason: v.reason };
    } else if (input.purpose === 'bill_unlock') {
      // 解开结账锁单（8.3.31 D2）：后台打开开关以后才要；值班经理以上自己就能解
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      const v = parse(BillUnlockScopeInput, rawScope);
      if (!(await cashierAuthSwitches(sql)).billUnlock) throw conflict('GRANT_NOT_NEEDED', '解开结账锁单不需要授权（后台没有打开），写原因就能解');
      if (can(req.actor, 'auth.discount')) throw conflict('GRANT_NOT_NEEDED', '你的岗位可以直接解锁，不需要授权');
      const ids = sortedVisitIds(v.visitIds);
      const rows = await sql<{ id: number }[]>`
        SELECT id FROM visits WHERE id IN ${sql(ids)} AND store_id = ${currentStoreId()} AND status = 'open' AND bill_locked_at IS NOT NULL`;
      if (rows.length === 0) throw conflict('NOT_BILL_LOCKED', '这几张手牌都没有锁单，请刷新');
      scope = { visitIds: ids, reason: v.reason };
    } else if (input.purpose === 'ticket_downgrade') {
      // 门票一键降档（8.3.31 I16、D2）：后台打开「每次都要授权」，或降完累计超过一档才要；值班经理以上自己就能降
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      // 店主 2026-12-04「免票和降档也放开」：8.3.50 起降档写原因就降，这项授权不再签发
      if (!TICKET_AUTH_ENABLED) throw conflict('GRANT_NOT_NEEDED', '门票降档不用授权（店主 2026-12-04 放开），写原因直接降');
      const v = parse(TicketDowngradeScopeInput, rawScope);
      const [visit] = await sql<{ status: string; delta: number; ticketTypeId: number | null; tagCode: string }[]>`
        SELECT v.status, v.ticket_segments_delta AS delta, v.ticket_type_id, t.code AS tag_code
        FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.id = ${v.visitId} AND v.store_id = ${currentStoreId()}`;
      if (!visit) throw notFound('来访记录不存在');
      if (visit.status !== 'open') throw conflict('VISIT_CLOSED', '这位客人已经离店，不能再降档');
      if (visit.ticketTypeId === null) throw conflict('TICKET_REQUIRED', '这位客人还没选票种');
      if (v.segmentsDelta !== Number(visit.delta) - 1) throw conflict('TICKET_CHANGED', '这位客人的门票刚刚降过档，请刷新后重试');
      if (!(await cashierAuthSwitches(sql)).ticketDowngrade && v.segmentsDelta >= -1) throw conflict('GRANT_NOT_NEEDED', '只降一档不需要授权，写原因就能降');
      if (can(req.actor, 'auth.discount')) throw conflict('GRANT_NOT_NEEDED', '你的岗位可以直接降档，不需要授权');
      scope = { visitId: v.visitId, tagCode: visit.tagCode, segmentsDelta: v.segmentsDelta, fromSegments: v.fromSegments, toSegments: v.fromSegments - 1, reason: v.reason };
    } else if (input.purpose === 'pay_tx_reuse') {
      // 收银台改版 CX54：没入账的扫码钱只回原来的手牌（桌台）；挪去结别的要授权。结账的钱与充值的钱不能互挪（不签发）
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      const v = parse(PayTxReuseScopeInput, rawScope);
      const [t] = await sql<{ status: string; purpose: string; consumedKind: string | null; refundCents: number; visitIds: number[] | null; tableSessionIds: number[] | null }[]>`
        SELECT status, purpose, consumed_kind, refund_cents, visit_ids, table_session_ids FROM pay_transactions WHERE id = ${v.txId}`;
      if (!t) throw notFound('扫码收款记录不存在');
      if (t.status !== 'paid' || t.consumedKind || Number(t.refundCents) > 0) throw conflict('PAY_TX_NOT_FREE', '这笔扫码收款已经入账、退过款或没到账，不能挪用');
      if (t.purpose !== 'checkout') throw conflict('PAY_TX_PURPOSE', '充值收的扫码钱不能用来结账（结账的钱与充值的钱不能互挪）');
      const visitIds = sortedVisitIds(v.visitIds);
      const tableSessionIds = sortedVisitIds(v.tableSessionIds);
      const own = t.visitIds ? overlaps(t.visitIds, visitIds) : t.tableSessionIds ? overlaps(t.tableSessionIds, tableSessionIds) : true;
      if (own) throw conflict('GRANT_NOT_NEEDED', '这笔扫码就是为这次结账收的，不用授权');
      scope = { txId: v.txId, visitIds, tableSessionIds, reason: v.reason };
    } else if (input.purpose === 'pay_conflict') {
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      const v = parse(PayConflictScopeInput, rawScope);
      scope = { visitIds: sortedVisitIds(v.visitIds), tableSessionIds: sortedVisitIds(v.tableSessionIds), txIds: sortedVisitIds(v.txIds), reason: v.reason };
    } else if (input.purpose === 'room_over_capacity') {
      // 申请与「换房间」同样的权限；值班经理以上自己写原因直接放行，不用授权。核销时按那一刻房里的人核对（clockroom-rooms.ts）
      if (!can(req.actor, 'technician.dispatch')) throw forbidden();
      if (can(req.actor, GRANT_APPROVER_PERMISSION.room_over_capacity)) throw conflict('GRANT_NOT_NEEDED', '你的岗位写了原因就可以直接安排，不需要授权');
      const v = parse(RoomOverCapacityScopeInput, rawScope);
      scope = { spaceId: v.spaceId, visitId: v.visitId, guestIds: sortedVisitIds(v.guestIds), reason: v.reason };
    } else if (input.purpose === 'ticket_line_discount') {
      // 门票打折 / 赠送 / 改价（2026-12-27 WCP-D4 取代 CQ7 免授权）：并入每单总额统一池，超额须当场授权（签发与核销按同一双封顶校验）
      if (!can(req.actor, 'frontdesk.checkout')) throw forbidden();
      const v = parse(TicketLineDiscountScopeInput, rawScope);
      const res = await computeVisitDiscountPool(sql, deps.config.timezone, [v.visitId], new Date(), { excludeTicketVisitId: v.visitId, includeBillAdjustments: true });
      if (res.visitsFound === 0) throw notFound('来访记录不存在');
      if (res.openCount === 0) throw conflict('VISIT_CLOSED', '这位客人已经离店，不能再给门票打折');
      const ticket = res.tickets.get(v.visitId);
      if (!ticket) throw conflict('TICKET_REQUIRED', '这位客人还没选票种，先选票种再打折');
      if (ticket.dealCovered) throw unprocessable('GROUP_DEAL_NO_DISCOUNT', `手牌 ${ticket.tagCode} 的门票在团队套餐内，按成交价收，不能再打折`);
      if (ticket.amount <= 0) throw conflict('TICKET_FREE', `手牌 ${ticket.tagCode} 的门票不收钱，不用打折`);
      if (v.finalAmount >= ticket.amount) throw badRequest(`折后价要比门票原价 ${formatYuan(ticket.amount)} 低`);
      if (res.pool.baseCents <= 0) throw unprocessable('DISCOUNT_BASE_ZERO', '本单没有可人工优惠的原价消费，无法打折');
      const totalManualDiscountCents = res.pool.usedCents + (ticket.amount - v.finalAmount);
      const tier = wcpDiscountTierOf(req.actor);
      const policy = await loadDiscountPolicy(sql);
      if (withinTierCap(tier, policy, res.pool.baseCents, totalManualDiscountCents)) {
        throw conflict('GRANT_NOT_NEEDED', `没有超过你的本单限额（${WCP_DISCOUNT_TIER_SHORT_LABELS[tier]}：${tierCapLabel(policy[tier])}），可以直接打`);
      }
      discountPoolCheck = { baseCents: res.pool.baseCents, totalManualDiscountCents, code: 'AUTH_NOT_ALLOWED' };
      scope = { visitId: v.visitId, tagCode: ticket.tagCode, name: ticket.name, listAmount: ticket.amount, finalAmount: v.finalAmount, reason: v.reason };
    } else if (input.purpose === 'prepay_refund') {
      // 收银台改版 CX09：手牌还在店时退预付；固定押金一键退、值班经理以上退自己收的不用授权
      if (!can(req.actor, 'frontdesk.operate')) throw forbidden();
      const v = parse(z.object({ depositId: z.number().int().positive('请说明退哪一笔预付') }), rawScope);
      const [d] = await sql<{ depositNo: string; kind: string; status: string; amount: number; payerNote: string; staffId: number; visitStatus: string; tagCode: string }[]>`
        SELECT d.deposit_no, d.kind, d.status, d.amount, d.payer_note, d.staff_id, v.status AS visit_status, h.code AS tag_code
        FROM tag_deposits d JOIN visits v ON v.id = d.visit_id JOIN hand_tags h ON h.id = v.tag_id
        WHERE d.id = ${v.depositId} AND d.store_id = ${currentStoreId()}`;
      if (!d) throw notFound('预付记录不存在');
      if (d.status !== 'held' || d.visitStatus !== 'open') throw conflict('DEPOSIT_REFUNDED', `预付 ${d.depositNo} 已经退了或客人已结账`);
      if (d.kind === 'deposit') throw conflict('GRANT_NOT_NEEDED', '固定押金一键退，不用授权');
      if (Number(d.staffId) === req.actor.id && can(req.actor, GRANT_APPROVER_PERMISSION.prepay_refund)) throw conflict('GRANT_NOT_NEEDED', '这笔是你自己收的，直接退，不用授权');
      scope = { depositId: v.depositId, depositNo: d.depositNo, tagCode: d.tagCode, amount: Number(d.amount), payerNote: d.payerNote };
    } else if (input.purpose === 'member_attach') {
      // 收银台改版 CX62：客人没带会员卡、也没带手机，值班经理核对过以后按手机号挂（挂的时候再核对手机后 4 位）
      if (!can(req.actor, 'frontdesk.operate')) throw forbidden();
      const v = parse(z.object({ visitId: z.number().int().positive('请说明哪位客人'), memberId: z.number().int().positive('请选会员') }), rawScope);
      const [r] = await sql<{ status: string; tagCode: string; memberName: string | null; phone: string | null; mergedInto: number | null }[]>`
        SELECT v.status, h.code AS tag_code, m.name AS member_name, m.phone, m.merged_into_id AS merged_into
        FROM visits v JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = ${v.memberId}
        WHERE v.id = ${v.visitId} AND v.store_id = ${currentStoreId()}`;
      if (!r) throw notFound('来访记录不存在');
      if (r.status !== 'open') throw conflict('VISIT_CLOSED', '这位客人已经离店');
      if (r.memberName === null || r.mergedInto !== null) throw notFound('会员不存在或已合并');
      scope = { visitId: v.visitId, tagCode: r.tagCode, memberId: v.memberId, memberName: r.memberName, phoneLast4: (r.phone ?? '').slice(-4) };
    } else if (input.purpose === 'member_detach') {
      // 收银台改版 CX66：挂上超过 15 分钟、或不是本人挂的，撤下会员要值班经理授权
      if (!can(req.actor, 'frontdesk.operate')) throw forbidden();
      const v = parse(
        z.object({
          visitId: z.number().int().positive('请说明哪位客人'),
          reason: z.string('请写撤下的原因').trim().min(2, '请写撤下的原因（至少 2 个字）').max(60, '原因最多 60 个字'),
        }),
        rawScope,
      );
      const [r] = await sql<{ status: string; tagCode: string; memberId: number | null; memberName: string | null; attachedAt: string; attachedBy: number }[]>`
        SELECT v.status, h.code AS tag_code, v.member_id, m.name AS member_name,
               coalesce(v.member_attached_at, v.checked_in_at) AS attached_at, coalesce(v.member_attached_by, v.checked_in_by) AS attached_by
        FROM visits v JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
        WHERE v.id = ${v.visitId} AND v.store_id = ${currentStoreId()}`;
      if (!r) throw notFound('来访记录不存在');
      if (r.status !== 'open') throw conflict('VISIT_CLOSED', '这位客人已经离店');
      if (!r.memberId) throw conflict('NO_MEMBER', '这张手牌上没有会员');
      // 挂上的人 15 分钟内自己撤，不用授权（接待时就记的按开牌的人、开牌时间）
      if (!detachNeedsGrant({ at: r.attachedAt, byId: Number(r.attachedBy) }, req.actor.id, Date.now())) {
        throw conflict('GRANT_NOT_NEEDED', `会员是你 ${MEMBER_DETACH_SELF_MINUTES} 分钟内挂的，直接撤下，不用授权`);
      }
      scope = { visitId: v.visitId, tagCode: r.tagCode, memberId: Number(r.memberId), memberName: r.memberName ?? '', reason: v.reason };
    } else if (input.purpose === 'room_fee_revoke') {
      // 房间第 3 批 3d-2（FJ13）：开始计费超过 15 分钟，开房的店员撤销计费要值班经理及以上到场授权；申请与撤销计费同样的权限
      // （钟房派钟，或康美部的房间调度：店主 2026-12-16「计费也给康美部」，docs/CRM_ROOM_FLOW.md 第 64 节；授权人照旧值班经理及以上），
      // 自己就能撤的（值班经理以上、15 分钟内）不用。授权绑定这间房、这张在计费的计费单与原因；撤销时核销（room-fee-runs.ts）
      if (!can(req.actor, 'technician.dispatch') && !can(req.actor, 'room.dispatch')) throw forbidden();
      if (can(req.actor, GRANT_APPROVER_PERMISSION.room_fee_revoke)) throw conflict('GRANT_NOT_NEEDED', '你的岗位可以直接撤销计费，不需要授权');
      const v = parse(RoomFeeRevokeScopeInput, rawScope);
      const run = await runningFeeRun(sql, v.spaceId);
      if (!run || run.id !== v.runId) throw conflict('FEE_NOT_RUNNING', '这间房现在没在计费（可能已经撤销或房间已经结束），请刷新');
      const minutes = Math.floor((Date.now() - Date.parse(run.startedAt)) / 60_000);
      if (minutes <= FEE_REVOKE_MINUTES) throw conflict('GRANT_NOT_NEEDED', `开始计费 ${minutes} 分钟，${FEE_REVOKE_MINUTES} 分钟内直接撤销，不用授权`);
      scope = { spaceId: v.spaceId, runId: run.id, room: run.segments.at(-1)?.room ?? '', minutes, reason: v.reason };
    } else if (input.purpose === 'wallet_pay') {
      // 亮会员码结账 LM2、LM7：客人没带手机也没带会员卡，值班经理向客人核对过手机后 4 位以后放行用储值（换凭证时再核对一次）。
      // 申请的是能收储值的人：收银结账、前台收预付、会员工作台消费
      if (!can(req.actor, 'frontdesk.checkout') && !can(req.actor, 'frontdesk.operate') && !can(req.actor, 'consume.create')) throw forbidden();
      const v = parse(z.object({ memberId: z.number('请说明哪位会员').int().positive('请说明哪位会员') }), rawScope);
      if (!(await walletProofSwitch(sql))) throw conflict('GRANT_NOT_NEEDED', '后台没有打开「储值付款要当场凭证」，用储值付款不需要授权');
      const [m] = await sql<{ name: string; phone: string | null; mergedInto: number | null }[]>`
        SELECT name, phone, merged_into_id AS merged_into FROM members WHERE id = ${v.memberId}`;
      if (!m || m.mergedInto !== null) throw notFound('会员不存在或已合并');
      const phoneLast4 = (m.phone ?? '').replace(/\D/g, '').slice(-4);
      if (phoneLast4.length !== 4) {
        throw unprocessable('MEMBER_NO_PHONE', `会员「${m.name}」没有留手机号，不能走经理授权；请客人亮小程序会员码或刷实体会员卡，或换别的方式付`);
      }
      scope = { memberId: v.memberId, memberName: m.name, phoneLast4 };
    } else if (input.purpose === 'member_phone') {
      if (!can(req.actor, 'member.write')) throw forbidden();
      // 自己能改手机号的不用授权
      if (can(req.actor, 'member.phone')) throw conflict('GRANT_NOT_NEEDED', '你的岗位可以直接改会员手机号，不需要授权');
      scope = parse(MemberPhoneScopeInput, rawScope);
    } else {
      const s = parse(OverLimitScopeInput, rawScope);
      if (!can(req.actor, KIND_PERMISSION[s.kind])) throw forbidden();
      const settings = await loadSettings(sql);
      const limit = s.kind === 'recharge' ? settings.maxRechargeCents : settings.maxConsumeCents;
      // 8.1.37：店员储值扣款的手动金额超过本人上限，也走这张授权（金额没超过单笔上限时）
      const manualNeeds = s.kind === 'consume' && s.manual !== undefined && s.manual <= s.amount && s.manual > MANUAL_CONSUME_SELF_LIMIT_CENTS && !can(req.actor, 'consume.reverse');
      if (s.amount <= limit && !manualNeeds) {
        throw conflict(
          'GRANT_NOT_NEEDED',
          s.manual !== undefined
            ? `手动金额没有超过 ${formatYuan(MANUAL_CONSUME_SELF_LIMIT_CENTS)}（或你的岗位可以直接扣），不需要授权`
            : `金额没有超过单笔${KIND_LABEL[s.kind]}上限 ${formatYuan(limit)}，不需要授权`,
        );
      }
      scope = { kind: s.kind, memberId: s.memberId, amount: s.amount, ...(manualNeeds ? { manual: s.manual } : {}) };
    }
    const approver = await authenticateApprover(sql, credentials, { actorId: req.actor.id, ip: req.ip, purpose: input.purpose });
    const rule = PURPOSE_RULES[input.purpose];
    if (!can(await subjectOf(sql, approver), rule.approver)) {
      const text = (scope as Partial<LineVoidScope>).gift ? '送菜，请值班经理、店总或店主授权' : rule.approverText;
      throw new AppError(403, 'AUTH_NOT_ALLOWED', `「${approver.displayName}」的岗位不能授权${text}`);
    }
    if (isCashierDiscountPurpose(input.purpose) && isTechSupportPosition(approver.position as string | null | undefined)) {
      throw new AppError(403, 'AUTH_NOT_ALLOWED', `「${approver.displayName}」是技术支持部账号，默认不能在门店前台当场授权收银优惠；请由有授权权限的部门负责人、总经办成员或总裁授权`);
    }
    if (selfDiscount(input.purpose, req.actor.id, approver)) throw selfDiscountError();
    if (selfWalletPay(input.purpose, req.actor.id, approver)) throw selfWalletPayError();
    if (input.purpose === 'member_refund' && selfRefund(req.actor.id, approver) && (await lotRulesOn(deps))) throw selfRefundError();
    if (discountPoolCheck) await assertCashierDiscountApprover(sql, approver, { ...discountPoolCheck, status: 403 });
    const grant = await sql.begin(async (tx) => {
      const row = await insertGrant(tx, { purpose: input.purpose, requestedBy: req.actor.id, approvedBy: approver.id, scope });
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'auth_granted',
        targetType: 'auth_grant',
        targetId: row.id,
        detail: { purpose: input.purpose, mode: credentials.mode, approverId: approver.id, approverName: approver.displayName, scope },
        ip: req.ip,
      });
      return row;
    });
    return { grantId: grant.id, purpose: input.purpose, approverName: approver.displayName, expiresAt: grant.expiresAt, scope } as IssuedGrant;
  });

  // ── 快捷授权（8.3.29，I17，D4；auth-quick.ts）──
  // 授权弹窗里点选的授权人：本店在职、岗位能授权这项的人；优惠 / 免单、公司承担不能由收银的本人授权（店主除外），不列本人
  app.get('/api/auth/approvers', { preHandler: guard() }, async (req) => {
    const { purpose } = parse(Purpose, req.query);
    if (!QUICK_AUTH_ENABLED) return []; // 快捷授权关着（CQ4，8.3.50）：没有可点选的人
    const me = { id: req.actor.id, role: req.actor.role, position: req.actor.position };
    const excludeSelf =
      selfDiscount(purpose, req.actor.id, me) || selfWalletPay(purpose, req.actor.id, me) || (purpose === 'member_refund' && selfRefund(req.actor.id, me) && (await lotRulesOn(deps)));
    return listApprovers(sql, PURPOSE_RULES[purpose].approver, excludeSelf ? req.actor.id : null, { excludeTechSupport: isCashierDiscountPurpose(purpose) });
  });
  // 店主给一位员工生成 / 重置授权密码（当场显示一次）、收回；绑 / 解绑权限卡；作废没回音的那一次。
  // 都带读到的版本号；目标账号与门店范围与重置登录密码同一套（Codex 审查 43ecd49，auth-quick.ts 开头）
  const staffId = (req: { params: unknown }) => parse(StaffIdParam, req.params).id;
  app.get('/api/staff/:id/auth-quick', { preHandler: guard('staff.manage') }, async (req) => {
    await assertStaffManageTarget(sql, req.actor, staffId(req));
    return authQuickStatus(sql, staffId(req));
  });
  app.post('/api/staff/:id/auth-pin', { preHandler: guard('staff.manage') }, async (req) => setAuthPin(deps, staffId(req), req.body, ctxOf(req), 'manager'));
  app.post('/api/staff/:id/auth-pin/clear', { preHandler: guard('staff.manage') }, async (req) => clearAuthPin(deps, staffId(req), req.body, ctxOf(req)));
  app.post('/api/staff/:id/auth-card', { preHandler: guard('staff.manage') }, async (req) => bindAuthCard(deps, staffId(req), req.body, ctxOf(req)));
  app.post('/api/staff/:id/auth-quick/abandon', { preHandler: guard('staff.manage') }, async (req) => abandonAuthQuick(deps, staffId(req), req.body, ctxOf(req), 'manager'));
  // 本人：看有没有、自己重新生成（岗位能授权至少一项的人才用得上）
  const approverSelf = async (req: { actor: Actor }) => {
    if (!GRANT_APPROVER_PERMISSIONS.some((p) => can(req.actor, p))) throw forbidden();
  };
  app.get('/api/auth/auth-pin', { preHandler: guard() }, async (req) => {
    await approverSelf(req);
    return authQuickStatus(sql, req.actor.id);
  });
  app.post('/api/auth/auth-pin', { preHandler: guard() }, async (req) => {
    await approverSelf(req);
    return setAuthPin(deps, req.actor.id, req.body, ctxOf(req), 'self');
  });
  app.post('/api/auth/auth-pin/abandon', { preHandler: guard() }, async (req) => {
    await approverSelf(req);
    return abandonAuthQuick(deps, req.actor.id, req.body, ctxOf(req), 'self');
  });
}

/** 写入一条当场授权（授权人已核对；合成演示数据也用它为演示单据签发授权），有效期 GRANT_TTL_MINUTES 分钟 */
export async function insertGrant(db: Db, g: { purpose: GrantPurpose; requestedBy: number; approvedBy: number; scope: unknown }): Promise<{ id: string; expiresAt: string }> {
  const [row] = await db<{ id: string; expiresAt: string }[]>`
    INSERT INTO auth_grants (purpose, requested_by, approved_by, scope, expires_at)
    VALUES (${g.purpose}, ${g.requestedBy}, ${g.approvedBy}, ${db.json(g.scope as never)}, now() + make_interval(mins => ${GRANT_TTL_MINUTES}))
    RETURNING id, expires_at`;
  return row!;
}

interface LockedGrant {
  purpose: string;
  requestedBy: number;
  approvedBy: number;
  scope: unknown;
  usedAt: string | null;
  expired: boolean;
  approverName: string;
  role: Role;
  duties: Duty[] | null;
  position: unknown;
  permissionAdjust: unknown;
  active: boolean;
}

/** 优惠 / 免单由收银的本人授权（总裁 / 店主除外）：R1.2-b 不允许 */
// 8.2.4：公司承担同样不能由收银的本人授权（总裁 / 店主除外）
const selfDiscount = (purpose: GrantPurpose, requestedBy: number, approver: { id: number; role: Role; position?: unknown }) =>
  (purpose === 'checkout_discount' || purpose === 'company_charge') &&
  approver.id === requestedBy &&
  wcpDiscountTierOf({ role: approver.role, position: (approver.position as PositionKey | null) ?? null }) !== 'president';
const selfDiscountError = () => new AppError(403, 'AUTH_SELF_NOT_ALLOWED', '优惠 / 免单、公司承担不能由收银的本人授权，请另一位有授权权限的部门负责人、总经办成员或总裁授权');

/** 没带手机也没带会员卡时用储值付款（亮会员码结账 LM7）：收银的本人不能给自己授权，店主除外——要另一个人到场核对客人 */
const selfWalletPay = (purpose: GrantPurpose, requestedBy: number, approver: { id: number; role: Role }) =>
  purpose === 'wallet_pay' && Number(approver.id) === requestedBy && approver.role !== 'owner';
const selfWalletPayError = () => new AppError(403, 'AUTH_SELF_NOT_ALLOWED', '用储值付款的经理授权不能由收银的本人授权，请另一位值班经理、店总或店主到场核对客人后授权');

/** 新的退款规则启用以后，自己发起的退储值不能自己授权，店主除外（CZT17）；没启用时照旧可以 */
const selfRefund = (requestedBy: number, approver: { id: number; role: Role }) => Number(approver.id) === requestedBy && approver.role !== 'owner';
const selfRefundError = () => new AppError(403, 'AUTH_SELF_NOT_ALLOWED', '你发起的退储值不能自己授权，请另一位店总或店主授权');
async function lotRulesOn({ sql, config }: Deps): Promise<boolean> {
  const settings = await loadSettings(sql);
  return lotsEnabled(settings, businessDateOf(new Date(), config.timezone, settings.businessDayStartHour));
}

/** 锁定授权并做通用核对：存在、用途一致、本人申请、未用过、未过期、授权人仍在职且仍有授权权限 */
async function lockGrant(tx: Tx, grantId: string, purpose: GrantPurpose, actor: Actor): Promise<LockedGrant> {
  const [g] = await tx<LockedGrant[]>`
    SELECT g.purpose, g.requested_by, g.approved_by, g.scope, g.used_at, g.expires_at <= now() AS expired,
           s.display_name AS approver_name, s.role, s.duties, s.position, s.permission_adjust, s.active
    FROM auth_grants g JOIN staff s ON s.id = g.approved_by
    WHERE g.id = ${grantId} FOR UPDATE OF g`;
  if (!g || g.purpose !== purpose) throw unprocessable('GRANT_INVALID', '找不到这次授权，请重新授权');
  if (g.requestedBy !== actor.id) throw unprocessable('GRANT_INVALID', '这次授权是给其他员工的，请重新授权');
  if (g.usedAt) throw unprocessable('GRANT_USED', '这次授权已经用过，请重新授权');
  if (g.expired) throw unprocessable('GRANT_EXPIRED', `授权已过期（${GRANT_TTL_MINUTES} 分钟内有效），请重新授权`);
  if (!g.active || !can(await subjectOf(tx, g), PURPOSE_RULES[purpose].approver)) {
    throw unprocessable('GRANT_INVALID', `授权人「${g.approverName}」已停用或已不能授权${PURPOSE_RULES[purpose].approverText.split('，')[0]}，请重新授权`);
  }
  if (isCashierDiscountPurpose(purpose) && isTechSupportPosition(g.position as string | null | undefined)) {
    throw unprocessable('GRANT_INVALID', `授权人「${g.approverName}」是技术支持部账号，不能在门店前台当场授权收银优惠，请重新授权`);
  }
  // 升级前签发、还在有效期内的本人授权同样不能用
  if (selfDiscount(purpose, g.requestedBy, { id: g.approvedBy, role: g.role, position: g.position })) {
    throw unprocessable('GRANT_INVALID', '优惠 / 免单、公司承担不能由收银的本人授权，请另一位有授权权限的部门负责人、总经办成员或总裁重新授权');
  }
  if (selfWalletPay(purpose, g.requestedBy, { id: g.approvedBy, role: g.role })) {
    throw unprocessable('GRANT_INVALID', '用储值付款的经理授权不能由收银的本人授权，请另一位值班经理、店总或店主重新授权');
  }
  return g;
}

/**
 * 在退菜的事务里核销一次退大额菜的授权（8.0.8，B02；明细锁之后加锁）：授权必须是这一条、这个金额（改了要重新授权），
 * 返回授权人与授权时的原因
 */
export async function consumeLineVoidGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; lineId: number; amount: number; gift: boolean; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'line_void', opts.actor);
  const s = g.scope as LineVoidScope;
  // JD4：经理点头的是退就只能退、是送就只能送
  if (!!s.gift !== opts.gift) {
    throw unprocessable('GRANT_SCOPE', `经理授权的是${s.gift ? '送' : '退'}「${s.name}」，这一次是${opts.gift ? '送' : '退'}，请刷新页面后重新请经理授权`);
  }
  if (s.lineId !== opts.lineId || s.amount !== opts.amount) {
    throw unprocessable('GRANT_SCOPE', `授权的是「${s.name}」${formatYuan(s.amount)}，与要退的这一道不一致，请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/**
 * 在单项打折 / 赠送的事务里核销一次授权（2026-12-27 WCP 四层级 + 每单总额统一池，明细锁之后加锁）：
 * 授权必须是这一行、这个原价、这个折后价；授权人层级此刻仍承受得了本单累计人工优惠（双封顶）。返回授权人
 */
export async function consumeLineDiscountGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; lineId: number; listAmount: number; finalAmount: number; baseCents: number; totalManualDiscountCents: number; usedRef: string },
): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'line_discount', opts.actor);
  const s = g.scope as LineDiscountScope;
  if (s.lineId !== opts.lineId || s.listAmount !== opts.listAmount || s.finalAmount !== opts.finalAmount) {
    throw unprocessable('GRANT_SCOPE', `授权的是「${s.name}」打到 ${formatYuan(s.finalAmount)}，与这一次不一致，请按当前内容重新授权`);
  }
  await assertCashierDiscountApprover(
    tx,
    { displayName: g.approverName, role: g.role, position: g.position },
    { baseCents: opts.baseCents, totalManualDiscountCents: opts.totalManualDiscountCents, status: 422, code: 'GRANT_INVALID' },
  );
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/**
 * 在门票打折 / 改价 / 赠送的事务里核销一次授权（2026-12-27 WCP-D4 取代 CQ7 免授权，来访与门票调整锁之后加锁）：
 * 授权必须是这张手牌、此刻原价、这个折后价；授权人层级此刻仍承受得了本单累计人工优惠（双封顶）。返回授权人与原因
 */
export async function consumeTicketLineDiscountGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitId: number; listAmount: number; finalAmount: number; baseCents: number; totalManualDiscountCents: number; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'ticket_line_discount', opts.actor);
  const s = g.scope as TicketLineDiscountScope;
  if (s.visitId !== opts.visitId || s.listAmount !== opts.listAmount || s.finalAmount !== opts.finalAmount) {
    throw unprocessable('GRANT_SCOPE', `授权的是手牌 ${s.tagCode} 门票打到 ${formatYuan(s.finalAmount)}（原价 ${formatYuan(s.listAmount)}），与这一次不一致，请按当前内容重新授权`);
  }
  await assertCashierDiscountApprover(
    tx,
    { displayName: g.approverName, role: g.role, position: g.position },
    { baseCents: opts.baseCents, totalManualDiscountCents: opts.totalManualDiscountCents, status: 422, code: 'GRANT_INVALID' },
  );
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/**
 * 在充值 / 消费的事务里核销一次超限授权（会员锁之后加锁）。
 * 授权必须覆盖这位会员、这类业务、这个金额（金额改了要重新授权）。
 */
export async function consumeOverLimitGrant(tx: Tx, opts: { grantId: string; actor: Actor; scope: OverLimitScope; usedRef: string }): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'over_limit', opts.actor);
  const s = g.scope as OverLimitScope;
  // 8.1.37（Codex 审查 3b4fdc1）：为手动金额授权的，这一笔的手动金额也要与授权时一致——总额不变、把项目换成手动金额不能沿用
  if (s.kind !== opts.scope.kind || s.memberId !== opts.scope.memberId || s.amount !== opts.scope.amount || (s.manual !== undefined && s.manual !== opts.scope.manual)) {
    throw unprocessable(
      'GRANT_SCOPE',
      `授权的是${KIND_LABEL[s.kind]} ${formatYuan(s.amount)}，与这笔${KIND_LABEL[opts.scope.kind]} ${formatYuan(opts.scope.amount)}（或会员）不一致，请按当前内容重新授权`,
    );
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/**
 * 在业务事务里核销一次 VIP 柜授权（最后加锁：只有持有手牌锁的请求才会走到这里）。
 * 授权必须是本人申请、未用过、未过期，授权人仍在职且仍有授权权限，并且覆盖所有需要授权的柜与客人。
 */
export async function consumeVipGrant(tx: Tx, opts: { grantId: string; actor: Actor; needed: VipGrantTag[]; usedRef: string }): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'vip_tag', opts.actor);
  if (!grantCovers(g.scope as VipTagScope, opts.needed)) {
    throw unprocessable('GRANT_SCOPE', `授权不包含柜 ${opts.needed.map((n) => n.code).join('、')}（或客人已变更），请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/**
 * 在结账 / 整单调整事务里核销一次优惠 / 免单授权（来访、账单、券/会员折扣锁之后最后加锁）。
 * 授权必须覆盖同一组来访（或桌台）与同一个优惠金额，且授权人层级此刻承受得了全组累计人工优惠（双封顶）。
 */
export async function consumeDiscountGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitIds: number[]; tableSessionIds?: number[]; amount: number; baseCents: number; totalManualDiscountCents: number; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'checkout_discount', opts.actor);
  const s = g.scope as DiscountScope;
  const same = (a: readonly number[], b: readonly number[]) => {
    const x = sortedVisitIds(a);
    const y = sortedVisitIds(b);
    return x.length === y.length && x.every((id, i) => id === y[i]);
  };
  // 手牌结账的授权只能用于这几张手牌，桌台结账的授权只能用于这几桌（升级前签发的授权没有桌台一项，按空处理）
  if (s.amount !== opts.amount || !same(s.visitIds, opts.visitIds) || !same(s.tableSessionIds ?? [], opts.tableSessionIds ?? [])) {
    throw unprocessable('GRANT_SCOPE', `授权的是优惠 ${formatYuan(s.amount)}，与这次结账的优惠 ${formatYuan(opts.amount)}（或结账的手牌）不一致，请按当前内容重新授权`);
  }
  // WCP 四层级 + 统一池双封顶：按此刻扣除可同享券/会员折扣命中原价后的最终基数与全组累计人工优惠复核
  await assertCashierDiscountApprover(
    tx,
    { displayName: g.approverName, role: g.role, position: g.position },
    { baseCents: opts.baseCents, totalManualDiscountCents: opts.totalManualDiscountCents, status: 422, code: 'COMP_LIMIT_EXCEEDED' },
  );
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/**
 * 在结账事务里核销一次「公司承担」授权（8.2.4；收款记账时、其他锁之后加锁）：授权必须覆盖同一组手牌或桌台、同一个金额、同一个原因与说明
 */
export async function consumeCompanyGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitIds: number[]; tableSessionIds: number[]; amount: number; reason: string; note: string; usedRef: string },
): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'company_charge', opts.actor);
  const s = g.scope as CompanyChargeScope;
  const same = (a: readonly number[], b: readonly number[]) => {
    const x = sortedVisitIds(a);
    const y = sortedVisitIds(b);
    return x.length === y.length && x.every((id, i) => id === y[i]);
  };
  if (s.amount !== opts.amount || s.reason !== opts.reason || s.note !== opts.note || !same(s.visitIds, opts.visitIds) || !same(s.tableSessionIds, opts.tableSessionIds)) {
    throw unprocessable('GRANT_SCOPE', `授权的是公司承担 ${formatYuan(s.amount)}，与这次结账（金额、原因或结账的手牌、桌台）不一致，请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/** 在解锁的事务里核销一次「解开结账锁单」授权（8.3.31；来访锁之后加锁）：授权必须是这几张手牌；返回授权人与授权时的原因 */
export async function consumeBillUnlockGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitIds: number[]; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'bill_unlock', opts.actor);
  const s = g.scope as BillUnlockScope;
  const want = sortedVisitIds(opts.visitIds);
  if (s.visitIds.length !== want.length || s.visitIds.some((id, i) => id !== want[i])) {
    throw unprocessable('GRANT_SCOPE', '授权解开的手牌与这一次不一致，请按当前内容重新授权');
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/** 在结账的事务里核销一次「扫码钱挪到别的手牌」授权（CX54；扫码交易锁之后加锁）：授权必须是这一笔、这次结的这几张手牌（几桌）；返回授权人与原因 */
export async function consumePayTxReuseGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; txId: number; visitIds: readonly number[]; tableSessionIds: readonly number[]; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'pay_tx_reuse', opts.actor);
  const s = g.scope as PayTxReuseScope;
  const same = (a: readonly number[], b: readonly number[]) => {
    const x = sortedVisitIds(a);
    const y = sortedVisitIds(b);
    return x.length === y.length && x.every((id, i) => id === y[i]);
  };
  if (s.txId !== opts.txId || !same(s.visitIds, opts.visitIds) || !same(s.tableSessionIds, opts.tableSessionIds)) {
    throw unprocessable('GRANT_SCOPE', '授权挪用的扫码收款或要结的手牌与这一次不一致，请按当前内容重新授权');
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/** 在结账的事务里核销一次「付款冲突放行」授权（防并发 BK5；来访 / 开台锁之后加锁）：手牌（桌）要一样，此刻没处理的每一笔都要在授权里 */
export async function consumePayConflictGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; txIds: readonly number[]; visitIds: readonly number[]; tableSessionIds: readonly number[]; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'pay_conflict', opts.actor);
  const s = g.scope as PayConflictScope;
  const same = (a: readonly number[], b: readonly number[]) => sortedVisitIds(a).join() === sortedVisitIds(b).join();
  if (!same(s.visitIds, opts.visitIds) || !same(s.tableSessionIds, opts.tableSessionIds) || opts.txIds.some((id) => !s.txIds.includes(id))) {
    throw unprocessable('GRANT_SCOPE', '授权以后又有新的收款，或要结的手牌、桌台变了：请按现在的重新授权');
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/** 在换房间的事务里核销一次「房间超员放行」授权（防并发 BK8；房态行锁之后加锁）：房间、客人要一样，房里现在的每一位都要在授权里 */
export async function consumeRoomOverCapacityGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; spaceId: number; visitId: number; guestIds: readonly number[]; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'room_over_capacity', opts.actor);
  const s = g.scope as RoomOverCapacityScope;
  if (s.spaceId !== opts.spaceId || s.visitId !== opts.visitId || opts.guestIds.some((id) => !s.guestIds.includes(id))) {
    throw unprocessable('GRANT_SCOPE', '授权以后这间房又进了人，或换了房间、客人：请按现在的重新授权');
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/** 在退预付的事务里核销一次「手牌还在店时退预付」授权（CX09；押金一行锁之后加锁）：授权必须是这一笔 */
export async function consumePrepayRefundGrant(tx: Tx, opts: { grantId: string; actor: Actor; depositId: number; usedRef: string }): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'prepay_refund', opts.actor);
  const s = g.scope as PrepayRefundScope;
  if (s.depositId !== opts.depositId) throw unprocessable('GRANT_SCOPE', `授权退的是预付 ${s.depositNo}，与这一次不一致，请重新授权`);
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/** 在挂会员的事务里核销一次「按手机号挂会员」授权（CX62；来访锁之后加锁）：授权必须是这位客人、这位会员 */
export async function consumeMemberAttachGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitId: number; memberId: number; usedRef: string },
): Promise<{ approverId: number; approverName: string; scope: MemberAttachScope }> {
  const g = await lockGrant(tx, opts.grantId, 'member_attach', opts.actor);
  const s = g.scope as MemberAttachScope;
  if (s.visitId !== opts.visitId || s.memberId !== opts.memberId) throw unprocessable('GRANT_SCOPE', `授权的是手牌 ${s.tagCode} 挂会员 ${s.memberName}，与这一次不一致，请重新授权`);
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, scope: s };
}

/**
 * 在换「储值付款当场凭证」的事务里核销一次授权（亮会员码结账 LM2；授权只锁自己这一行）：授权必须是这位会员；
 * 返回授权人与授权时会员留的手机后 4 位（换凭证时与此刻的号码再比一次）
 */
export async function consumeWalletPayGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; memberId: number; usedRef: string },
): Promise<{ approverId: number; approverName: string; scope: WalletPayScope }> {
  const g = await lockGrant(tx, opts.grantId, 'wallet_pay', opts.actor);
  const s = g.scope as WalletPayScope;
  if (s.memberId !== opts.memberId) throw unprocessable('GRANT_SCOPE', `授权的是会员「${s.memberName}」用储值付款，与这一次不一致，请重新授权`);
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, scope: s };
}

/** 在撤下会员的事务里核销一次授权（CX66；来访锁之后加锁）：授权必须是这位客人、挂着的这位会员；返回授权时写的原因 */
export async function consumeMemberDetachGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitId: number; memberId: number; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'member_detach', opts.actor);
  const s = g.scope as MemberDetachScope;
  if (s.visitId !== opts.visitId || s.memberId !== opts.memberId) throw unprocessable('GRANT_SCOPE', `授权撤下的是手牌 ${s.tagCode} 上的 ${s.memberName}，与这一次不一致，请重新授权`);
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/**
 * 在撤销计费的事务里核销一次授权（房间第 3 批 3d-2，FJ13；房态行 → 来访 → 账单 → 计费单 → 明细都锁了以后加锁）：
 * 授权必须是这间房、这张计费单、同样的原因（改了原因要重新授权）；返回授权人
 */
export async function consumeRoomFeeRevokeGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; spaceId: number; runId: number; reason: string; usedRef: string },
): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'room_fee_revoke', opts.actor);
  const s = g.scope as RoomFeeRevokeScope;
  if (s.spaceId !== opts.spaceId || s.runId !== opts.runId || s.reason !== opts.reason) {
    throw unprocessable('GRANT_SCOPE', `授权的是${s.room}撤销计费（原因：${s.reason}），与这一次不一致，请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/** 在降档的事务里核销一次门票降档授权（8.3.31；来访、账单锁之后加锁）：授权必须是这位客人、降完以后同样的降档数；返回授权人与授权时的原因 */
export async function consumeTicketDowngradeGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitId: number; segmentsDelta: number; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'ticket_downgrade', opts.actor);
  const s = g.scope as TicketDowngradeScope;
  if (s.visitId !== opts.visitId || s.segmentsDelta !== opts.segmentsDelta) {
    throw unprocessable('GRANT_SCOPE', `授权的是手牌 ${s.tagCode} 一共降 ${-s.segmentsDelta} 档，与这一次不一致，请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/**
 * 在业务事务里核销一次降档 / 免票授权（来访或手牌锁之后加锁）。
 * 授权必须覆盖所有需要授权的手牌与票种；返回授权人与原因，记到改票种记录上。
 */
export async function consumeTicketGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; needed: TicketGrantItem[]; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'ticket_discount', opts.actor);
  const s = g.scope as TicketDiscountScope;
  if (!ticketGrantCovers(s, opts.needed)) {
    throw unprocessable('GRANT_SCOPE', `授权不包含手牌 ${opts.needed.map((n) => n.tagCode).join('、')} 改成的票种（或票种已变更），请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/**
 * 在退储值的事务里核销一次授权（会员一行锁住之后）：授权必须覆盖这位会员、这个本金（金额改了要重新授权）。
 * 店主、店总自己办时，授权人可以就是本人（再输一次自己的密码确认）；新的退款规则启用以后（otherApprover）店总不行，店主照旧
 */
export async function consumeMemberRefundGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; scope: MemberRefundScope; usedRef: string; otherApprover?: boolean },
): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'member_refund', opts.actor);
  // 启用前一刻签发、启用以后才用的，在这里拦
  if (opts.otherApprover && selfRefund(opts.actor.id, { id: g.approvedBy, role: g.role })) throw selfRefundError();
  const s = g.scope as MemberRefundScope;
  if (s.memberId !== opts.scope.memberId || s.amount !== opts.scope.amount) {
    throw unprocessable('GRANT_SCOPE', `授权的是退储值 ${formatYuan(s.amount)}，与这次退的 ${formatYuan(opts.scope.amount)}（或会员）不一致，请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/** 在改会员手机号的事务里核销一次授权（会员一行锁住之后）：授权必须覆盖这位会员、这个新号码 */
export async function consumeMemberPhoneGrant(tx: Tx, opts: { grantId: string; actor: Actor; scope: MemberPhoneScope; usedRef: string }): Promise<{ approverId: number; approverName: string }> {
  const g = await lockGrant(tx, opts.grantId, 'member_phone', opts.actor);
  const s = g.scope as MemberPhoneScope;
  if (s.memberId !== opts.scope.memberId || s.phone !== opts.scope.phone) {
    throw unprocessable('GRANT_SCOPE', `授权的是改成 ${s.phone}，与这次要改的号码（或会员）不一致，请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName };
}

/**
 * 在发牌的事务里核销一次前台风控授权（8.1.15；会员一行的共享锁之后加锁）：授权必须是「发牌」那一种，
 * 并且覆盖所有名下有没处理完的未结离店的会员；返回授权人与授权时填的原因，记到来访上
 */
export async function consumeCheckinRiskGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; memberIds: number[]; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'checkin_risk', opts.actor);
  const s = g.scope as CheckinRiskScope;
  if (!riskGrantCovers(s, opts.memberIds)) {
    throw unprocessable('GRANT_SCOPE', '授权不包含这次要放行的会员（或客人已变更），请按当前内容重新授权');
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

/**
 * 在加收的事务里核销一次授权（8.1.15；来访、账单锁之后加锁）：授权必须是「加收」那一种、这次来访、这个金额（改了要重新授权）
 */
export async function consumeSurchargeGrant(
  tx: Tx,
  opts: { grantId: string; actor: Actor; visitId: number; amount: number; usedRef: string },
): Promise<{ approverId: number; approverName: string; reason: string }> {
  const g = await lockGrant(tx, opts.grantId, 'checkin_risk', opts.actor);
  const s = g.scope as CheckinRiskScope;
  if (s.kind !== 'surcharge' || s.visitId !== opts.visitId || s.amount !== opts.amount) {
    throw unprocessable('GRANT_SCOPE', `授权的不是这张手牌的这笔加收 ${formatYuan(opts.amount)}，请按当前内容重新授权`);
  }
  await tx`UPDATE auth_grants SET used_at = now(), used_ref = ${opts.usedRef} WHERE id = ${opts.grantId}`;
  return { approverId: g.approvedBy, approverName: g.approverName, reason: s.reason };
}

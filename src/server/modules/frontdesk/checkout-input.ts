// 结账收款的请求格式（从 checkout.ts 拆出，收银台抢救 2026-12-05，docs/CASHIER_RESCUE.md）：各种收款方式、结账与反结账的输入。

import { COUPON_CODE_PATTERN, COUPON_PLATFORMS, normalizeCouponCode } from '@shared/checkout';
import { MAX_COUNT_CARD_USES } from '@shared/count-cards';
import { COMPANY_REASONS, MAX_COMPANY_NOTE } from '@shared/dining-v8224';
import { MAX_CHECKOUT_PAYMENTS, MAX_CHECKOUT_UNSTARTED_SESSIONS, MAX_GROUP_CHECKOUT_VISITS } from '@shared/frontdesk';
import { PAYMENT_METHODS } from '@shared/labels';
import { TAG_DEPOSIT_SAFE_MAX_CENTS } from '@shared/tag-deposit';
import { z } from 'zod';
import { cents, positiveCents } from '../../lib/validate';
import { CouponCodeInput } from '../coupon-checkout';
import { BackfillInput } from './backfill';

/** 结账应收 / 收款 / 买单不离场的大额技术上限（与押金 / 预付一致，避免大额押金抵扣或大额团队单在结账口被 1000 万截断） */
const checkoutCents = (label: string) => z.number(`${label}必须是数字`).int(`${label}必须精确到分`).nonnegative(`${label}不能为负数`).max(TAG_DEPOSIT_SAFE_MAX_CENTS, `${label}过大`);
const positiveCheckoutCents = (label: string) => checkoutCents(label).positive(`${label}必须大于 0`);

// ───────────────────────── 输入 ─────────────────────────

/**
 * 港元现金（8.2.30，docs/V8230_CASHIER.md 第 1 节）：客人实给的港元（港仙）与页面上看到的汇率；结账与团员结账离场（CX100）同一个格式，
 * 够不够付、找多少由 checkout-payments.ts 的 hkdOf 算
 */
export const HkdTender = z.object({
  tendered: z.number('港元金额要精确到港仙').int('港元金额要精确到港仙').positive('请填客人实给的港元').max(10_000_000, '港元金额过大'),
  ratePpm: z.number('汇率不正确').int('汇率不正确').positive('汇率不正确'),
});
const CashPayment = z.object({
  method: z.enum(PAYMENT_METHODS),
  amount: positiveCheckoutCents('收款金额'),
  /** 收款备注，例如微信支付单号后几位 */
  ref: z.string().trim().max(64, '收款备注最多 64 字').default(''),
  /** 扫码收款（8.0.21 支付直连）：到账的那笔交易；入账时核对方式与金额，参考号记支付方单号。不带时不进入请求摘要 */
  payTxId: z.number().int().positive().optional(),
  /** 收银台改版 CX54：这笔扫码原来是别的手牌（桌）的，挪来结这一次的当场授权（值班经理以上）。只能和 payTxId 一起带；不带时不进入请求摘要 */
  reuseGrantId: z.uuid('挪用扫码收款的授权编号不对，请重新授权').optional(),
  /**
   * 收银台改版 CX13：这一笔是哪笔押金 / 预付的抵扣（押金编号）。服务端按它算每笔预付用掉多少、多出多少（扫码先付的多出的原路退回付款人）；
   * 抵扣行不是新收的钱，不要参考号、不受「扫码通道正常时不能手工登记」管。不带时不进入请求摘要
   */
  depositNo: z.string().trim().min(1).max(32).optional(),
  /** 港元现金（8.2.30）：只有「现金」能带。折成人民币不能少于这笔收款，多出来的找人民币。不带时不进入请求摘要 */
  hkd: HkdTender.optional(),
});
const WalletPayment = z.object({
  method: z.literal('wallet'),
  memberId: z.number().int().positive(),
  amount: positiveCents('储值支付金额'),
  /** 员工确认时看到的本金 / 赠金扣款构成 */
  expectedSplit: z.object({ principal: cents('扣本金'), bonus: cents('扣赠金') }, '缺少确认时的扣款构成，请重新核对'),
  /** 收银台改版 CX61：这位会员设了消费密码时客人输的 6 位密码（不进请求摘要、页面不存进待确认记录） */
  pin: z
    .string()
    .regex(/^\d{6}$/, '消费密码是 6 位数字')
    .optional(),
  /** 亮会员码结账 LM1：后台打开「储值付款要当场凭证」以后，这位会员的当场凭证编号（不进请求摘要） */
  proofId: z.uuid('凭证编号不对，请客人重新亮会员码或刷卡').optional(),
  /**
   * CX103：团员结账离场时刷会员卡付的那一笔转到这张结账单（押金编号）——离场时已经扣过，这里不再动这张卡，不看余额、停用、密码与权限；
   * 要整笔抵，会员与那笔预付对不上的拒绝。不带时不进入请求摘要
   */
  depositNo: z.string().trim().min(1).max(32).optional(),
});
const CouponPayment = z.object({
  method: z.literal('coupon'),
  platform: z.enum(COUPON_PLATFORMS, '请选择团购平台'),
  code: z.string('请填写完整券码').transform(normalizeCouponCode).pipe(z.string().regex(COUPON_CODE_PATTERN, '请填写完整券码（6–64 位数字或字母）')),
  dealName: z.string().trim().max(48, '团购项目最多 48 字').default(''),
  amount: positiveCents('抵扣金额'),
  /** 平台验券（8.0.21）：验过的那一次；入账时核对平台、券码、金额 = 面值。不带时不进入请求摘要 */
  verificationId: z.number().int().positive().optional(),
  /** 收款前登记的团购券（8.3.34 I19）：登记的编号；金额是结账核对里算的抵扣（面值与能抵的较小的那个）。不带时不进入请求摘要 */
  holdId: z.number().int().positive().optional(),
});
/**
 * 优惠 / 免单：值班经理及以上当场授权（授权编号）；原因随授权填写。
 * 8.3.30（I17）：结账前记好的整单调整带 adjustmentId（记的时候已经授权，这里不再要授权编号），两样只能带一样
 */
const DiscountPayment = z
  .object({
    method: z.literal('discount'),
    amount: positiveCents('优惠金额'),
    grantId: z.uuid('优惠 / 免单需要值班经理、店总或店主当场授权').optional(),
    adjustmentId: z.number().int().positive().optional(),
  })
  .refine((p) => (p.grantId === undefined) !== (p.adjustmentId === undefined), '优惠 / 免单需要值班经理、店总或店主当场授权');
/** 券抵扣（v0.7.20）：会员的券或无记名券的券码；amount 是员工确认时看到的抵扣，与服务端此刻算的不一致时拒绝 */
const StoreCouponPayment = z.object({
  method: z.literal('store_coupon'),
  code: CouponCodeInput,
  amount: positiveCents('券抵扣'),
});
/**
 * 会员折扣（v0.7.25，docs/MEMBERSHIP_P3.md 第 2 节）：结账前核对给出的、省得最多的那一项；服务端在会员锁里按此刻的明细重新算，
 * 会员、权益、金额与员工确认时看到的不一致时拒绝。只有手牌结账能用
 */
const MemberDiscountPayment = z.object({
  method: z.literal('member_discount'),
  memberId: z.number().int().positive(),
  benefitId: z.number().int().positive(),
  amount: positiveCents('会员折扣'),
});
/**
 * 次卡（v0.7.28）：这位会员的哪张卡、抵几次；amount 是员工确认时看到的（按明细的价钱，一次一份），服务端按此刻的明细重新分配，
 * 不一致时拒绝。只有手牌结账能用；不和券、会员折扣、优惠 / 免单同时用
 */
const CountCardPayment = z.object({
  method: z.literal('count_card'),
  cardId: z.number().int().positive(),
  uses: z.number('次数要是整数').int('次数要是整数').min(1, '至少抵 1 次').max(MAX_COUNT_CARD_USES, `一次最多抵 ${MAX_COUNT_CARD_USES} 次`),
  amount: positiveCents('次卡抵扣'),
});
/**
 * 挂账（8.0.7 A3，V11、V12）：挂到协议单位、写签单人；要岗位权限「挂账」。算营业额、不算实收；额度在协议单位的锁里核对
 */
export const OnAccountPayment = z.object({
  method: z.literal('on_account'),
  accountId: z.number('请选择协议单位').int().positive('请选择协议单位'),
  signer: z.string('请写签单人').trim().min(1, '请写签单人').max(20, '签单人最多 20 个字'),
  amount: positiveCents('挂账金额'),
  /**
   * CX100：团员结账离场时挂的那一笔转到这张结账单（押金编号）——不是新挂的，不看这时的权限、单位与额度；要整笔抵，单位、签单人与那笔预付对不上的拒绝。
   * 不带时不进入请求摘要
   */
  depositNo: z.string().trim().min(1).max(32).optional(),
});
/**
 * 公司承担（8.2.4，docs/V8224_DINING.md 第 5 节）：账挂到公司的内部账户（不进协议单位应收），选原因、值班经理及以上当场授权
 * （授权绑定这次结账的手牌或桌台、金额、原因与说明）。算营业额、不算实收；日结单独列出
 */
const CompanyPayment = z.object({
  method: z.literal('company'),
  amount: positiveCents('公司承担的金额'),
  reason: z.enum(COMPANY_REASONS, '请选公司承担的原因'),
  note: z.string().trim().max(MAX_COMPANY_NOTE, `说明最多 ${MAX_COMPANY_NOTE} 个字`).default(''),
  grantId: z.uuid('公司承担需要值班经理、店总或店主当场授权'),
});
export const Payment = z.union(
  [CashPayment, WalletPayment, CouponPayment, DiscountPayment, StoreCouponPayment, MemberDiscountPayment, CountCardPayment, OnAccountPayment, CompanyPayment],
  '收款方式不正确',
);

export const CheckoutInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitIds: z.array(z.number().int().positive()).min(1, '请选择要结账的手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多合并 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`),
  /** 还没有选票种的客人（Batch 3 之前开的牌）在结账时补选 */
  tickets: z
    .array(z.object({ visitId: z.number().int().positive(), ticketTypeId: z.number().int().positive() }))
    .max(MAX_GROUP_CHECKOUT_VISITS)
    .default([]),
  /** 员工确认时看到的应收合计（含门票）；与服务端此刻计算的不一致时拒绝 */
  expectedTotal: checkoutCents('应收合计'),
  /** 新收的最多 10 笔；押着的押金、预付一笔抵扣一行，大团（最多 500 人）一起结时可以有上千行，另算 */
  payments: z
    .array(Payment)
    .max(MAX_CHECKOUT_PAYMENTS, `收款和押金、预付抵扣一次最多 ${MAX_CHECKOUT_PAYMENTS} 笔`)
    .refine((list) => list.filter((p) => !('depositNo' in p && p.depositNo)).length <= 10, '收款最多 10 笔')
    .default([]),
  /** 收银台改版 CX52：页面看到的多扫金额（收款里扫码到账的比要收的多出来的），与服务端算的一致才结，多出的原路退回。平时不带（不进请求摘要） */
  scanRefund: z.number().int().positive().optional(),
  /** 防并发 BK5：还有没处理的扫码 / POS 钱、值班经理当场授权放行时带授权编号。不带时不进请求摘要 */
  payConflictGrantId: z.uuid('授权编号不正确，请重新授权').optional(),
  note: z.string().trim().max(200, '备注最多 200 字').default(''),
  /** 按实际时间补录纸质单（R1.9）：纸质单号与实际时间，门票按实际离店时间计算；平时不带 */
  backfill: BackfillInput,
  /**
   * 还没上钟的钟单（8.1.37）：结账核对里列出来、收银员勾了「客人确实做完了」的钟单号。结账时还有没上钟的钟单、又不在这里的拒绝
   * ——以前直接按已做完记账、照常收钱、算技师钟数，客人没做的项目也收了
   */
  // 不带时不补默认值：操作编号的摘要按解析后的请求算，补了空数组会让升级前发出、回复丢了的同一笔重提对不上（Codex 审查 f260ca3）
  // 上限按合并结账的大团规模（一次最多 MAX_GROUP_CHECKOUT_VISITS 张手牌，每位客人挂多个钟也够）：不让合法的团体结账因为钟单多被拒（Codex 审查 7e7a584）
  confirmUnstarted: z.array(z.string().trim().min(1).max(32)).max(MAX_CHECKOUT_UNSTARTED_SESSIONS).optional(),
  /**
   * 单项打折（8.2.1）：员工确认时看到的单项折扣合计；与服务端此刻算的不一致时拒绝（PRICE_CHANGED）。
   * 收款合计 = 应收合计 − 单项折扣。不带时不核对（升级前发出的请求，摘要不变）
   */
  expectedLineDiscount: cents('单项折扣').optional(),
  /**
   * 按摩礼遇（店主 2026-12-13 AY7，docs/CASHIER_GIFTS.md）：false = 收银员点了「不用按摩礼遇」（这一单都不减，按摩能用次卡、券抵）。
   * 不带时照常减（不进请求摘要）
   */
  massageGift: z.boolean().optional(),
  /**
   * 收银台改版 CX12（买单不离场按手牌）：同组里买单不离场（原「留下 · 先付到现在」）的几张手牌与页面看到的各自此刻的全额；同一次收款里一起收，
   * 每张各记一笔「预付当前消费」（写付款人）。不带时不进请求摘要
   */
  stays: z
    .array(z.object({ visitId: z.number().int().positive(), amount: positiveCheckoutCents('买单不离场的金额') }))
    .min(1)
    .max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌买单不离场`)
    .optional(),
  /**
   * 收银台「退房并结账」（5e-4a，JG45）：还住着客房的手牌一步退房、结账——每张入住单与收银员看到的要补房费（与前台退房同一个算法）。
   * 门店「新房费计价」打开以后才能用；不带时照旧「请先退房」（不进请求摘要）
   */
  roomCheckouts: z
    .array(z.object({ stayId: z.number().int().positive(), expectedDue: cents('要补的房费') }))
    .min(1)
    .max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 间客房`)
    .refine((list) => new Set(list.map((r) => r.stayId)).size === list.length, '同一张入住单只能退一次')
    .optional(),
  /**
   * 收银台「结束并结账」（5e-4a）：按价格表开的轰趴房一步结束使用、结账——每张使用单与收银员看到的结束要收的房费（与「结束使用」同一个算法）。
   * 门店「新房费计价」打开以后才能用；不带时照旧「请先结束使用」（不进请求摘要）
   */
  usageCheckouts: z
    .array(z.object({ usageId: z.number().int().positive(), expectedFee: cents('结束要收的房费') }))
    .min(1)
    .max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 间`)
    .refine((list) => new Set(list.map((r) => r.usageId)).size === list.length, '同一张使用单只能结束一次')
    .optional(),
  /** CX13：这次抵扣的押金 / 预付是别人付的、多出的当面退现金时，写一句退给了谁（记在审计与结账单备注上）。不带时不进请求摘要 */
  depositReturnNote: z.string().trim().min(2, '请写多出的预付退给了谁（至少 2 个字）').max(64, '最多 64 字').optional(),
  /**
   * DL3（店主 2026-12-16）：抵扣的押金 / 预付是手工登记的微信、支付宝、银行卡收的、多出来的在 POS 机或商户后台原路退回，
   * 各笔登记退款参考号（4–32 位字母或数字，服务端按押金核对）。不带时不进请求摘要
   */
  depositRefundRefs: z
    .array(z.object({ depositNo: z.string().trim().min(1).max(32), ref: z.string().trim().max(64, '退款参考号最多 64 字') }))
    .min(1)
    .max(MAX_CHECKOUT_PAYMENTS)
    .optional(),
});
export type CheckoutInputData = z.input<typeof CheckoutInput>;

export const VoidCheckoutInput = z.object({
  reason: z.string().trim().min(2, '请填写反结账原因（至少 2 个字）').max(200, '原因最多 200 字'),
  /** 跨钱箱退款（v0.7.1）：退款记到这个班次（所选钱箱当班的班次）；不带时记到反结账人自己的班次（原来的做法） */
  refundShiftId: z
    .number('钱箱班次不正确')
    .int('钱箱班次不正确')
    .positive('钱箱班次不正确')
    .nullish()
    .transform((v) => v ?? undefined),
});

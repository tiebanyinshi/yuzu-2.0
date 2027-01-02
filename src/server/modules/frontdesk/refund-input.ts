// 退款单的请求（docs/CASHIER.md 第 3 节）。单独一个文件：收银申请（cashier-requests.ts）加载时就要用它拼申请的格式，
// 而退款单核对团购券、次卡抵掉多少要用到的模块又绕回收银申请，放在 refunds.ts 里会循环引用、先加载退款单时取不到。

import { z } from 'zod';
import { REFUND_METHODS } from '@shared/checkout';
import { positiveCents } from '../../lib/validate';

const RefundItemInput = z.object({
  category: z.string('请选择要退的项目').trim().min(1, '请选择要退的项目').max(64),
  name: z.string('请选择要退的项目').trim().min(1, '请选择要退的项目').max(64),
  quantity: z.number('退的份数必须是整数').int('退的份数必须是整数').min(0, '退的份数不能是负数').max(99_999, '退的份数过大'),
  amount: positiveCents('退款金额'),
});
const RefundPaymentInput = z.object({
  method: z.enum(REFUND_METHODS, '退款方式只能是现金、微信、支付宝、银行卡或其他；储值、团购券、优惠与券抵扣请用反结账'),
  amount: positiveCents('退款金额'),
  /** 扫码、银行卡：商户后台的退款单号；其他：写明怎么退的 */
  ref: z.string().trim().max(64, '退款单号最多 64 字').default(''),
  /** 原路退回（8.0.21 支付直连）：微信、支付宝里扫码收的那部分，由系统去支付方退，不用登记退款单号。不带时不进入请求摘要 */
  viaTerminal: z.boolean().optional(),
});
export const GiftReason = z.string().trim().min(2, '「连门票一起送」的原因至少写 2 个字').max(60, '「连门票一起送」的原因最多 60 字').optional();
export const RefundInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  items: z.array(RefundItemInput).min(1, '请选择要退的项目').max(50, '一次最多退 50 项'),
  payments: z.array(RefundPaymentInput).min(1, '请填写退款方式').max(5, '退款方式最多 5 种'),
  reason: z.string('请填写退款原因').trim().min(2, '请填写退款原因（至少 2 个字）').max(200, '原因最多 200 字'),
  /** 「连门票一起送」的原因（JD8）：退掉换来免票的按摩、没有把门票钱扣回来时必填；用不上时带了也不记 */
  giftReason: GiftReason,
  /** 退现金从哪个钱箱退（所选钱箱当班的班次）；不带时记到经办人自己的班次 */
  refundShiftId: z
    .number('钱箱班次不正确')
    .int('钱箱班次不正确')
    .positive('钱箱班次不正确')
    .nullish()
    .transform((v) => v ?? undefined),
});

// 收银台 F4 整单减免 / F3 整单打折的金额说明（2026-12-27 对齐 WCP 四层级 + 每单总额统一池双封顶）：
//   · 把基数、服务费、抹零、现在应收分开写；敲了金额当场算出减免后的应收与折合整单几折；
//   · 授权框写明可优惠原价总额、本单已用人工优惠、加上本次累计人工优惠、折合整单几折，以及 WCP 哪几档可授权；
//   · 若叠加了开启「可与其他优惠同享」的券或会员折扣，预览中予以保留（不折上折），否则自动撤下非同享项。

import type { CheckoutPreview, MemberDiscountOption } from '@shared/checkout';
import type { CheckoutCouponOption } from '@shared/coupons';
import { approverTiersLabel, effectiveDiscountRateText, poolAfterPerkExclusion, resolveDiscountPolicy, type ManualDiscountPool, type WcpDiscountPolicy } from '@shared/line-discount';
import { formatYuan } from '@shared/money';
import { stagedHolds } from './cashierDeskGroupBuy';
import { stagedCharges } from './cashierDeskPay';

/** 应收是怎么来的（分）：基数（消费合计，已扣单项打折，不含服务费）+ 服务费 − 已有优惠 − 抹零 = 应收 */
export interface DueSplit {
  base: number;
  serviceFee: number;
  /** 已经算进应收的优惠：会员折扣、券、次卡、登记的团购券、记下的整单减免 */
  offsets: number;
  roundOff: number;
  due: number;
}

/** 「基数 ¥509.00 + 服务费 ¥50.90 − 抹零 ¥0.90 = 现在应收 ¥559.00」；没有的那一项不写 */
export function dueSplitText(s: DueSplit, label: string): string {
  const parts = [
    `基数 ${formatYuan(s.base)}`,
    s.serviceFee > 0 ? `+ 服务费 ${formatYuan(s.serviceFee)}` : '',
    s.offsets > 0 ? `− 已有优惠 ${formatYuan(s.offsets)}` : '',
    s.roundOff > 0 ? `− 抹零 ${formatYuan(s.roundOff)}` : '',
  ];
  return `${parts.filter(Boolean).join(' ')} = ${label} ${formatYuan(s.due)}`;
}

/**
 * 记下这么多整单减免以后应收是多少。
 * 未开启同享的会员折扣、券会被撤下；开启「可与其他优惠同享」的券或会员折扣予以保留，服务费与抹零按同一算法重算。
 */
export function reducePreviewOf(
  p: CheckoutPreview | undefined,
  due: number | null,
  amount: number,
  countCard: { amount: number; payments: readonly unknown[] } | null,
  stackablePerks?: { perkCoupon?: CheckoutCouponOption | null; autoDiscount?: MemberDiscountOption | null },
): DueSplit | null {
  if (!p || due === null || !(amount > 0)) return null;
  const keptCoupon = stackablePerks?.perkCoupon?.stackable ? stackablePerks.perkCoupon : null;
  const keptMd = !keptCoupon && !countCard && stackablePerks?.autoDiscount?.stackable ? stackablePerks.autoDiscount : null;
  const perkTotal = (keptCoupon?.amount ?? 0) + (keptMd?.amount ?? 0) + (countCard?.amount ?? 0);
  const coupons = stagedHolds(p, due, perkTotal);
  const staged = stagedCharges(p, due, { autoDiscount: keptMd, countCard, reduce: { amount }, perkCoupon: keptCoupon, coupons });
  const offsets = perkTotal + coupons.reduce((n, c) => n + c.amount, 0);
  return { base: due - amount, serviceFee: staged.serviceFee, offsets, roundOff: staged.roundOff, due: Math.max(0, due - amount + staged.serviceFee - offsets - staged.roundOff) };
}

/** 这一笔整单减免 / 整单打折合池后由哪几个 WCP 层级可授权 */
export function wcpApproversText(policy: WcpDiscountPolicy | undefined, baseCents: number, totalManualDiscountCents: number): string {
  return approverTiersLabel(resolveDiscountPolicy({ discountPolicy: policy }), baseCents, totalManualDiscountCents);
}

/** 问「减多少钱」时输入框下面那一行：敲了金额就写减免后的应收与折合整单几折 */
export function reduceLiveText(
  text: string,
  o: {
    now: DueSplit;
    reducible: number;
    preview: (amount: number) => DueSplit | null;
    parse: (t: string) => number | null;
    pool?: ManualDiscountPool;
    perkCoveredBaseCents?: number;
    policy?: WcpDiscountPolicy;
  },
): string {
  const t = text.trim();
  if (!t) return '敲金额，这里先算出减免后的应收与本单累计优惠；整单免掉敲「免单」';
  const amount = o.parse(t);
  if (amount === null || amount <= 0) return '金额没看懂：只输数字，例如 50';
  if (amount >= o.reducible) return `不比能减的 ${formatYuan(o.reducible)} 少：回车问要不要整单免掉`; // SY5
  const after = o.preview(amount);
  if (!after) return '';
  const less = o.now.due - after.due;
  const tail = less > 0 ? `比现在少收 ${formatYuan(less)}` : less < 0 ? `比现在多收 ${formatYuan(-less)}：未开同享的会员折扣、券不再带` : '和现在一样';
  let poolPart = '';
  if (o.pool) {
    const effPool = poolAfterPerkExclusion(o.pool, o.perkCoveredBaseCents ?? 0);
    const totalManual = effPool.lineUsedCents + effPool.ticketUsedCents + amount;
    poolPart = ` · 累计人工优惠 ${formatYuan(totalManual)}/${formatYuan(effPool.baseCents)}（${effectiveDiscountRateText(effPool.baseCents, totalManual)}，${wcpApproversText(o.policy, effPool.baseCents, totalManual)}）`;
  }
  return `减 ${formatYuan(amount)} 以后：${dueSplitText(after, '减免后应收')}（${tail}）${poolPart}`;
}

/** 授权框里给授权人看的几行：和收银员屏上同样的数，加上统一总额池与 WCP 可授权层级 */
export function reduceAuthLines(o: {
  tagCodes: readonly string[];
  reason: string;
  amount: number;
  now: DueSplit;
  after: DueSplit;
  policy: WcpDiscountPolicy | undefined;
  pool?: ManualDiscountPool;
  perkCoveredBaseCents?: number;
}): string[] {
  const effPool = o.pool ? poolAfterPerkExclusion(o.pool, o.perkCoveredBaseCents ?? 0) : null;
  const baseCents = effPool ? effPool.baseCents : Math.max(0, o.now.base - (o.perkCoveredBaseCents ?? 0));
  const usedBefore = effPool ? effPool.lineUsedCents + effPool.ticketUsedCents : 0;
  const totalManual = usedBefore + o.amount;
  return [
    `手牌 ${o.tagCodes.join('、')} · ${dueSplitText(o.now, '现在应收')}`,
    `${o.reason}：减 ${formatYuan(o.amount)}`,
    dueSplitText(o.after, '减免后应收'),
    `统一总额池：可优惠原价总额 ${formatYuan(baseCents)}${usedBefore > 0 ? ` · 已有单项/门票优惠 ${formatYuan(usedBefore)}` : ''} · 加上本次合计 ${formatYuan(totalManual)}（${effectiveDiscountRateText(baseCents, totalManual)}）`,
    wcpApproversText(o.policy, baseCents, totalManual),
  ];
}

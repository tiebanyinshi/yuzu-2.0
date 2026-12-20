// 收银台 F4 整单减免的金额说明（前台体验 07，店主 2026-12-15）：
//   原来问「减多少钱？现在应收 ¥509」，写的是能减的基数（消费合计，不含服务费），屏上的应收却是 ¥559（加了服务费、抹了零）；
//   授权框里也只写基数，授权人看到的数和收银员屏上的不一样，也看不出这个金额哪个岗位批得了。
//   现在：问的那一句把基数、服务费、抹零、现在应收分开写；敲了金额当场算出减免后的应收；授权框写同样的几个数，
//   并写明这一笔哪几档能批（限额在后台「前台规则」里设，QY1）。
// 只改说明，不改算法：服务费、抹零都用结账同一个算法（cashierDeskPay 的 stagedCharges），减免记下以后屏上的应收就是这里先算出的数。
// 计费与授权规矩照旧：减免不和会员折扣、店内券一起用（记了减免，会员折扣不再自动带、选好的券撤下）；限额签发时、核销时由服务端核对。

import type { CheckoutPreview } from '@shared/checkout';
import { compLimitOf, LINE_DISCOUNT_TIER_LABELS, type CompLimits } from '@shared/line-discount';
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
 * 记下这么多整单减免以后应收是多少。照页面记完减免以后的算法：会员折扣不再自动带、选好的券撤下，次卡和登记的团购券照旧，
 * 服务费按减免后的算、抹零重算。due 是应收（不含服务费）− 单项打折；减免算进基数里（基数 = due − 减免），别的优惠单列
 */
export function reducePreviewOf(p: CheckoutPreview | undefined, due: number | null, amount: number, countCard: { amount: number; payments: readonly unknown[] } | null): DueSplit | null {
  if (!p || due === null || !(amount > 0)) return null;
  const coupons = stagedHolds(p, due, countCard?.amount ?? 0);
  const staged = stagedCharges(p, due, { autoDiscount: null, countCard, reduce: { amount }, perkCoupon: null, coupons });
  const offsets = (countCard?.amount ?? 0) + coupons.reduce((n, c) => n + c.amount, 0);
  return { base: due - amount, serviceFee: staged.serviceFee, offsets, roundOff: staged.roundOff, due: Math.max(0, due - amount + staged.serviceFee - offsets - staged.roundOff) };
}

/**
 * 这一笔减免哪几档批得了：「部门负责人、店总（单笔 ¥1,000.00 以内）、店主可以授权；值班经理单笔 ¥200.00 以内，批不了这一笔」。
 * 限额与服务端同一份（shared/line-discount 的 compLimitOf）；最后谁能批以服务端核对为准
 */
export function compApproversText(limits: CompLimits | undefined, amount: number): string {
  const tiers = ['duty', 'lead', 'owner'] as const;
  const say = (t: (typeof tiers)[number]) => {
    const cap = compLimitOf(t, limits);
    return cap === null ? LINE_DISCOUNT_TIER_LABELS[t] : `${LINE_DISCOUNT_TIER_LABELS[t]}（单笔 ${formatYuan(cap)} 以内）`;
  };
  const ok = tiers.filter((t) => {
    const cap = compLimitOf(t, limits);
    return cap === null || amount <= cap;
  });
  const no = tiers.filter((t) => !ok.includes(t));
  return `${ok.map(say).join('、')}可以授权${no.length ? `；${no.map(say).join('、')}批不了这一笔` : ''}`;
}

/** 问「减多少钱」时输入框下面那一行：敲了金额就写减免后的应收，没敲、没看懂、减多了各有一句 */
export function reduceLiveText(text: string, o: { now: DueSplit; reducible: number; preview: (amount: number) => DueSplit | null; parse: (t: string) => number | null }): string {
  const t = text.trim();
  if (!t) return '敲金额，这里先算出减免后的应收；整单免掉敲「免单」';
  const amount = o.parse(t);
  if (amount === null || amount <= 0) return '金额没看懂：只输数字，例如 50';
  if (amount >= o.reducible) return `不比能减的 ${formatYuan(o.reducible)} 少：回车问要不要整单免掉`; // SY5
  const after = o.preview(amount);
  if (!after) return '';
  const less = o.now.due - after.due;
  // 记了减免，会员折扣不再自动带、选好的券撤下（二选一的老规矩）：减得比它们少时应收反而多，照实写出来
  const tail = less > 0 ? `比现在少收 ${formatYuan(less)}` : less < 0 ? `比现在多收 ${formatYuan(-less)}：记了减免，会员折扣、选好的券不再带` : '和现在一样';
  return `减 ${formatYuan(amount)} 以后：${dueSplitText(after, '减免后应收')}（${tail}）`;
}

/** 授权框里给授权人看的几行：和收银员屏上同样的数，加上这一笔谁能批 */
export function reduceAuthLines(o: { tagCodes: readonly string[]; reason: string; amount: number; now: DueSplit; after: DueSplit; limits: CompLimits | undefined }): string[] {
  return [`手牌 ${o.tagCodes.join('、')} · ${dueSplitText(o.now, '现在应收')}`, `${o.reason}：减 ${formatYuan(o.amount)}`, dueSplitText(o.after, '减免后应收'), compApproversText(o.limits, o.amount)];
}

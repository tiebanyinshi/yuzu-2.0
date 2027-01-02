// 次卡退卡、会员卡退押金照原来收的方式退（店主 2027-01-02，JD12，与手牌押金 DL3 同一个意思）：默认选原来的方式，换成别的方式要写原因。
// 查不到原来怎么收的（期初导入的旧次卡）任选、不用写；退 0 元没有钱要退，也不问。页面与服务端共用。

import { PAYMENT_METHOD_LABELS, type PaymentMethod } from './labels';

/** 换方式的原因最多多少字（接在退卡原因后面一起存，那一列最多 200 字） */
export const METHOD_REASON_MAX = 60;

interface RefundMethodChoice {
  /** 原来收的方式；查不到为 null */
  origin: PaymentMethod | null;
  method: PaymentMethod;
  /** 退多少（分） */
  amount: number;
}

export const refundMethodChanged = (o: RefundMethodChoice): boolean => o.origin !== null && o.amount > 0 && o.method !== o.origin;

/** 换了方式还没写原因：说清楚默认怎么退、要换怎么办；不用写、已经写了的为 null */
export function refundMethodProblem(o: RefundMethodChoice & { reason?: string }): string | null {
  if (!refundMethodChanged(o) || (o.reason ?? '').trim().length >= 2) return null;
  const from = PAYMENT_METHOD_LABELS[o.origin!];
  const how = o.origin === 'cash' ? '' : o.origin === 'other' ? '（写明怎么退的）' : '（在 POS 机或商户后台原路退，填退款单号）';
  return `这笔钱原来是${from}收的，默认照${from}退${how}；要换成${PAYMENT_METHOD_LABELS[o.method]}退，写明换方式的原因（至少 2 个字）`;
}

/** 换方式的原因接在退卡原因后面存：原因那一列放不下时截前面的退卡原因 */
export function reasonWithMethodChange(reason: string, o: RefundMethodChoice & { reason?: string }, max = 200): string {
  if (!refundMethodChanged(o)) return reason;
  const note = `（原来${PAYMENT_METHOD_LABELS[o.origin!]}收的，换成${PAYMENT_METHOD_LABELS[o.method]}退：${(o.reason ?? '').trim()}）`;
  return `${reason.slice(0, max - note.length)}${note}`;
}

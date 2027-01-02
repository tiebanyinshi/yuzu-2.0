// 退款区给员工看的一句话（前后端共用）：这一项有多少是团购券、次卡抵掉的、去哪里更正。退掉换来免票的按摩怎么扣回门票在 refund-gift.ts。

import { CHECKOUT_METHOD_LABELS, type RefundOptions } from './checkout';
import { formatYuan } from './money';

type Item = RefundOptions['items'][number];

/** 去哪里更正：有生效的退款单的结账单不能反结账（REFUND_EXISTS），要先作废退款单，不然两头互相推 */
export const correctByVoid = (items: readonly Pick<Item, 'refundedAmount'>[]) => (items.some((i) => i.refundedAmount > 0) ? '先作废这张单的退款单，再走反结账' : '走反结账');

/** 「¥88.00 由团购券抵掉，不能退现金；要更正请走反结账」；没有抵掉的为 null。items 是这张结账单的全部项目（看开没开过退款单） */
export function refundCoverText(i: Pick<Item, 'name' | 'covered' | 'coverUnsure'>, items: readonly Pick<Item, 'refundedAmount'>[]): string | null {
  if (!i.covered?.length) return null;
  const by = i.covered.map((c) => `${formatYuan(c.amount)} 由${CHECKOUT_METHOD_LABELS[c.method]}抵掉`).join('、');
  return i.coverUnsure ? `几项同名的「${i.name}」里有 ${by}，结账后改过类别、分不清是哪一项，先从每一项里扣掉；要更正请${correctByVoid(items)}` : `${by}，不能退现金；要更正请${correctByVoid(items)}`;
}

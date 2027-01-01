// 退款区给员工看的两句话（前后端共用）：这一项有多少是团购券、次卡抵掉的；退掉换来免票的按摩以后礼遇还够不够。
// 第二句只提醒：要不要收回那张票由经办人定，能退多少照 defaultRefundAmount 与服务端的核对，不因此改变。

import { CHECKOUT_METHOD_LABELS, defaultRefundAmount, type RefundOptions } from './checkout';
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

/**
 * 这次要退的里面有换来免票的按摩、退完以后剩下的按摩不够门槛时的提醒；还够、没退按摩、已经把金额改小到扣回免票的为 null。
 * 按退的份数整份算「退完剩多少」（份数 0 只退钱的按整项算）：改小金额是在收回免票，不是客人少退了按摩。
 * 几张手牌一起结的按整张单的按摩合计算，宁可少提醒，不说错「不够了」。approving：批准退款申请的人看的，金额要由申请人改
 */
export function refundGiftNotice(
  o: Pick<RefundOptions, 'items' | 'massageGift'>,
  picked: readonly { category: string; name: string; quantity: number; amount: number }[],
  approving = false,
): string | null {
  const g = o.massageGift;
  if (!g) return null;
  let whole = 0;
  let amount = 0;
  for (const p of picked) {
    const same = (i: { category: string; name: string }) => i.category === p.category && i.name === p.name;
    if (!g.items.some(same)) continue;
    const i = o.items.find(same);
    whole += i ? defaultRefundAmount(i, p.quantity > 0 ? p.quantity : i.remainingQuantity) : p.amount;
    amount += p.amount;
  }
  if (amount <= 0) return null;
  const kept = Math.min(g.count, Math.floor(Math.max(0, g.massage - whole) / g.every));
  if (kept >= g.count) return null;
  const lost = kept === 0 ? g.amount : g.each === null ? null : g.each * (g.count - kept);
  const max = lost === null ? null : whole - lost;
  if (max !== null && max > 0 && amount <= max) return null;
  const head = `这单因按摩满 ${formatYuan(g.every)} 免了 ${g.count > 1 ? `${g.count} 张门票共 ${formatYuan(g.amount)}` : `${formatYuan(g.amount)} 门票`}；退掉按摩后${kept > 0 ? `只够免 ${kept} 张` : '就不够了'}`;
  const redo = `${correctByVoid(o.items)}改单重结`;
  const keep = approving ? '不收回就照常批准' : '不收回就照常退';
  // 免的票比这次退的按摩还多、或分不清少的是哪一张：改小金额收不准，只能反结账
  if (max === null || max <= 0) return `${head}，要收回请${approving ? '驳回，' : ''}${redo}；${keep}`;
  const most = `把退款改小（按摩最多退 ${formatYuan(max)}）`;
  return approving ? `${head}，要收回请驳回，让申请人${most}再提交，或${redo}；${keep}` : `${head}，要收回可以${most}，或${redo}；${keep}`;
}

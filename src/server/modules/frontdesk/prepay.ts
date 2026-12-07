// 收银台「预付当前消费」的建议金额（8.3.28，店主 2026-12-03《发卡台与收银台优化 PRD》I05，D1；docs/CASHIER_V8326.md 第 9 节）：
// 客人外出、A 离场帮 B 先付——防逃单，按这张手牌此刻的应收收一笔预付（记成手牌押金，种类「预付当前消费」，结账时照押金抵扣）。
// 口径照结账核对的这一张手牌（previewCheckout：已挂明细、单项打折、此刻的门票、房费），店主 2026-12-07 CX06 起按结账同一套算法
// 算「现在结要付多少」（团购券、整单调整、会员折扣、折后的服务费、抹零，@shared/checkout-payable），减去已经押着的押金 / 预付。只读。

import { previewPayable } from '@shared/checkout-payable';
import type { PrepayQuote } from '@shared/tag-deposit';
import type { Tx } from '../../db';
import type { Deps } from '../../lib/context';
import { previewCheckout } from './checkout';

/** tx：锁牌外出不收钱时在锁住来访的那个事务里重算（不带就自己开一个只读的） */
export async function prepayQuote(deps: Deps, visitId: number, at = new Date(), tx?: Tx): Promise<PrepayQuote> {
  const p = await previewCheckout(deps, [visitId], at, tx);
  const v = p.visits[0]!;
  const held = (p.deposits ?? []).filter((d) => d.status === 'held').reduce((n, d) => n + d.amount, 0);
  const lineDiscount = v.lineDiscount ?? 0;
  const pay = previewPayable(p);
  return {
    visitId,
    tagCode: v.tagCode,
    billTotalCents: v.linesAmount,
    lineDiscountCents: lineDiscount,
    ticketCents: v.ticket?.amount ?? 0,
    roomFeeCents: v.roomFees.reduce((n, f) => n + f.amount, 0),
    groupBuyCents: pay.groupBuy,
    adjustmentCents: pay.adjustment,
    memberDiscountCents: pay.memberDiscount,
    serviceFeeCents: pay.serviceFee,
    serviceFeeBaseCents: pay.serviceFeeBase,
    serviceFeeBp: p.serviceFeeBp ?? 0,
    roundOffCents: pay.roundOff,
    payableCents: pay.payable,
    heldPrepayCents: held,
    currentDueCents: Math.max(0, pay.payable - held),
    nextJumpAt: v.ticket?.nextJumpAt ?? null,
  };
}

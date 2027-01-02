// 退款区给员工看的那句话与退款的默认金额：券、次卡抵掉的写清楚去路。退掉换来免票的按摩怎么扣回门票在 refund-gift-unit.test.ts。
import { describe, expect, it } from 'vitest';
import { defaultRefundAmount, type RefundOptions } from '../src/shared/checkout';
import { refundCoverText } from '../src/shared/refund-hints';

const item = (name: string, quantity: number, amount: number, refunded = { quantity: 0, amount: 0 }): RefundOptions['items'][number] => ({
  category: name === '果盘' ? '饮品' : 'SPA',
  name,
  quantity,
  amount,
  discount: 0,
  refundedQuantity: refunded.quantity,
  refundedAmount: refunded.amount,
  remainingQuantity: quantity - refunded.quantity,
  remainingAmount: amount - refunded.amount,
});

describe('退几份默认退多少', () => {
  it('没有券、次卡抵掉的与原来一样：按份数比例、舍到分，尾差留给最后一份', () => {
    expect([0, 1, 2, 3].map((q) => defaultRefundAmount({ remainingQuantity: 3, remainingAmount: 10_000 }, q))).toEqual([0, 3333, 6666, 10_000]);
  });
  it('有抵掉的：每份照扣抵以前的价，合计不超过客人自己付的', () => {
    const i = { remainingQuantity: 3, remainingAmount: 17_600, coveredAmount: 8800 };
    expect([1, 2, 3].map((q) => defaultRefundAmount(i, q))).toEqual([8800, 17_600, 17_600]);
    expect(defaultRefundAmount({ remainingQuantity: 1, remainingAmount: 0, coveredAmount: 8800 }, 1)).toBe(0);
  });
});

describe('券、次卡抵掉的怎么写', () => {
  it('写明谁抵的、抵了多少、去哪里更正；没有抵掉的不写', () => {
    expect(refundCoverText({ name: '果盘', covered: [{ method: 'coupon', amount: 8800 }] }, [])).toBe('¥88.00 由团购券抵掉，不能退现金；要更正请走反结账');
    expect(
      refundCoverText(
        {
          name: '果盘',
          covered: [
            { method: 'coupon', amount: 8800 },
            { method: 'count_card', amount: 19_800 },
          ],
        },
        [],
      ),
    ).toContain('¥88.00 由团购券抵掉、¥198.00 由次卡抵掉');
    expect(refundCoverText({ name: '果盘', covered: [{ method: 'coupon', amount: 8800 }], coverUnsure: true }, [])).toContain('分不清是哪一项');
    expect([refundCoverText({ name: '果盘' }, []), refundCoverText({ name: '果盘', covered: [] }, [])]).toEqual([null, null]);
  });
  it('开过退款单的结账单不能直接反结账：写明先作废退款单', () => {
    const refunded = [item('门票', 1, 8800, { quantity: 1, amount: 8800 })];
    expect(refundCoverText({ name: '果盘', covered: [{ method: 'coupon', amount: 8800 }] }, refunded)).toContain('要更正请先作废这张单的退款单，再走反结账');
  });
});

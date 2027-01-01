// 退款区给员工看的两句话与退款的默认金额：券、次卡抵掉的写清楚去路；退掉换来免票的按摩、剩下的不够门槛才提醒，够的、没退按摩的、已经改小的不提醒。
// 提醒说错了（明明还够却叫人收回门票）比不提醒更坏，所以「不提醒」的几种情形一并守着。
import { describe, expect, it } from 'vitest';
import { defaultRefundAmount, type RefundOptions } from '../src/shared/checkout';
import { refundCoverText, refundGiftNotice } from '../src/shared/refund-hints';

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
const gift = (g: Partial<NonNullable<RefundOptions['massageGift']>> = {}): RefundOptions['massageGift'] => ({
  amount: 49_900,
  count: 1,
  each: 49_900,
  every: 160_000,
  massage: 160_000,
  items: [{ category: 'SPA', name: '推背' }],
  ...g,
});
const pick = (name: string, quantity: number, amount: number) => ({ category: name === '果盘' ? '饮品' : 'SPA', name, quantity, amount });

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

describe('退掉换来免票的按摩', () => {
  const one = { items: [item('推背', 1, 160_000), item('果盘', 1, 8800)], massageGift: gift() };
  it('整项退：写明满多少、免了多少、最多退多少还能收回那张票；批准的人看到的是请申请人改小', () => {
    expect(refundGiftNotice(one, [pick('推背', 1, 160_000)])).toBe(
      '这单因按摩满 ¥1,600.00 免了 ¥499.00 门票；退掉按摩后就不够了，要收回可以把退款改小（按摩最多退 ¥1,101.00），或走反结账改单重结；不收回就照常退',
    );
    expect(refundGiftNotice(one, [pick('推背', 1, 160_000)], true)).toContain('要收回请驳回，让申请人把退款改小（按摩最多退 ¥1,101.00）再提交，或走反结账改单重结；不收回就照常批准');
  });
  it('不该提醒的：没礼遇、没选按摩、金额已经改小到收回那张票、升级前的服务端没有这一项', () => {
    expect(refundGiftNotice({ ...one, massageGift: null }, [pick('推背', 1, 160_000)])).toBeNull();
    expect(refundGiftNotice({ items: one.items }, [pick('推背', 1, 160_000)])).toBeNull();
    expect(refundGiftNotice(one, [])).toBeNull();
    expect(refundGiftNotice(one, [pick('果盘', 1, 8800)])).toBeNull();
    expect(refundGiftNotice(one, [pick('推背', 1, 110_100)])).toBeNull();
    expect(refundGiftNotice(one, [pick('推背', 1, 110_101)])).not.toBeNull();
    // 只退一点钱作补偿（份数填 0）：按摩做过了，票不用收回
    expect(refundGiftNotice(one, [pick('推背', 0, 5000)])).toBeNull();
  });
  it('退完剩下的还够门槛：不提醒；前一次已经退过一部分的按剩下的算', () => {
    const two = { items: [item('推背', 2, 320_000)], massageGift: gift({ massage: 320_000 }) };
    expect(refundGiftNotice(two, [pick('推背', 1, 160_000)])).toBeNull();
    const again = { items: [item('推背', 2, 320_000, { quantity: 1, amount: 160_000 })], massageGift: gift({ massage: 160_000 }) };
    expect(refundGiftNotice(again, [pick('推背', 1, 160_000)])).toContain('就不够了');
  });
  it('免了两张、退一份只丢一张：只扣那一张；几张价不一样分不清丢的是哪张时不写金额，只指反结账', () => {
    const both = { items: [item('推背', 2, 320_000)], massageGift: gift({ amount: 99_800, count: 2, massage: 320_000 }) };
    expect(refundGiftNotice(both, [pick('推背', 1, 160_000)])).toContain('免了 2 张门票共 ¥998.00；退掉按摩后只够免 1 张，要收回可以把退款改小（按摩最多退 ¥1,101.00）');
    const mixed = refundGiftNotice({ ...both, massageGift: gift({ amount: 90_000, count: 2, each: null, massage: 320_000 }) }, [pick('推背', 1, 160_000)]);
    expect(mixed).toContain('要收回请走反结账改单重结');
    expect(mixed).not.toContain('最多退');
  });
  it('免的票比这次退的按摩还多：改小也收不回，只指反结账', () => {
    const small = { items: [item('推背', 1, 130_000), item('肩颈', 1, 30_000)], massageGift: gift({ items: [pick('推背', 1, 0), pick('肩颈', 1, 0)] }) };
    const text = refundGiftNotice(small, [pick('肩颈', 1, 30_000)]);
    expect(text).toContain('要收回请走反结账改单重结');
    expect(text).not.toContain('最多退');
  });
});

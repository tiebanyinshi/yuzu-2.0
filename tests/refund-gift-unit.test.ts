// 退掉换来免票的按摩，门票钱怎么扣回（店主 2027-01-02，JD8）的纯算法，秒级：页面的默认金额、服务端的核对、给人看的话是同一份。
// 拦两头：该扣的没扣（连门票白送出去没人知道、拆成几次退绕过去）；不该扣的扣了（退完还够门槛、没有礼遇的单、只补偿一点、同一张票扣两次）。
import { describe, expect, it } from 'vitest';
import type { RefundOptions } from '../src/shared/checkout';
import { refundDefaults, refundGiftNotice, refundGiftOf, type RefundGiftSource, type RefundPick } from '../src/shared/refund-gift';

type Gift = NonNullable<RefundOptions['massageGift']>;
const category = (name: string) => (name === '果盘' ? '饮品' : 'SPA');
const item = (name: string, quantity: number, amount: number, more: Partial<RefundOptions['items'][number]> = {}): RefundOptions['items'][number] => {
  const i = { category: category(name), name, quantity, amount, discount: 0, refundedQuantity: 0, refundedAmount: 0, coveredAmount: 0, ...more };
  return { ...i, remainingQuantity: quantity - i.refundedQuantity, remainingAmount: Math.max(0, i.amount - i.discount - i.coveredAmount - i.refundedAmount) };
};
const part = (name: string, units: number, value: number, more: Partial<Gift['items'][number]> = {}): Gift['items'][number] => ({
  category: category(name),
  name,
  units,
  value,
  spare: 0,
  card: 0,
  ...more,
});
const pick = (name: string, quantity: number, amount: number): RefundPick => ({ category: category(name), name, quantity, amount });
const auto = (name: string, quantity: number) => ({ category: category(name), name, quantity, amount: null });
/** 会员一张牌，按摩 1,600 免了一张 499 的票 */
const one: RefundGiftSource = {
  items: [item('推背', 1, 160_000), item('果盘', 1, 8800)],
  massageGift: { cuts: [49_900], cards: [{ every: 160_000, massage: 160_000 }], items: [part('推背', 1, 160_000)] },
};
/** 退了一次以后这张单变成什么样 */
const after = (o: RefundGiftSource, done: RefundPick[]): RefundGiftSource => ({
  ...o,
  items: o.items.map((i) => {
    const d = done.find((p) => p.name === i.name && p.category === i.category);
    return d
      ? item(i.name, i.quantity, i.amount, { discount: i.discount, coveredAmount: i.coveredAmount, refundedQuantity: i.refundedQuantity + d.quantity, refundedAmount: i.refundedAmount + d.amount })
      : i;
  }),
});

describe('一次退完', () => {
  it('整项退：默认扣回门票；改回全额的说还有多少没扣回；只扣了一部分的差多少说多少', () => {
    expect(refundDefaults(one, [auto('推背', 1), auto('果盘', 1)])).toEqual([110_100, 8800]);
    expect(refundGiftOf(one, [pick('推背', 1, 110_100)])).toEqual({ back: 49_900, kept: 0, full: 160_000, max: 110_100, ticketsLeft: 0 });
    expect(refundGiftOf(one, [pick('推背', 1, 160_000)])).toMatchObject({ back: 0, kept: 49_900 });
    expect(refundGiftOf(one, [pick('推背', 1, 130_000)])).toMatchObject({ back: 30_000, kept: 19_900 });
  });
  it('不扣的：没有礼遇的单（升级以前的服务端没有这一项）、没退按摩、只补偿一点（份数 0）', () => {
    for (const massageGift of [null, undefined]) {
      expect(refundDefaults({ ...one, massageGift }, [auto('推背', 1), auto('果盘', 1)])).toEqual([160_000, 8800]);
      expect(refundGiftOf({ ...one, massageGift }, [pick('推背', 1, 160_000)])).toBeNull();
    }
    // 份数都退过了、钱没退完的：再勾上默认是剩下的钱
    expect(refundDefaults(after(one, [pick('果盘', 1, 5000)]), [auto('果盘', 0)])).toEqual([3800]);
    expect(refundGiftOf(one, [])).toBeNull();
    expect(refundGiftOf(one, [pick('果盘', 1, 8800)])).toBeNull();
    expect(refundGiftOf(one, [pick('推背', 0, 5000)])).toBeNull();
  });
  it('份数填 0 也绕不过去：只退钱超过一份的一半就当退掉了这一份', () => {
    expect(refundGiftOf(one, [pick('推背', 0, 80_000)])).toBeNull();
    expect(refundGiftOf(one, [pick('推背', 0, 110_100)])).toMatchObject({ kept: 0 });
    expect(refundGiftOf(one, [pick('推背', 0, 159_900)])).toMatchObject({ kept: 49_800 });
    expect(refundDefaults(one, [auto('推背', 0)])).toEqual([110_100]);
  });
  it('退完还够门槛的不扣；免了两张、退一份只扣一张；价钱不一样的先扣便宜的那张', () => {
    const three: RefundGiftSource = { items: [item('推背', 3, 480_000)], massageGift: { cuts: [49_900, 59_900], cards: [{ every: 160_000, massage: 480_000 }], items: [part('推背', 3, 480_000)] } };
    expect(refundDefaults(three, [auto('推背', 1)])).toEqual([160_000]);
    expect(refundGiftOf(three, [pick('推背', 1, 160_000)])).toBeNull();
    expect(refundDefaults(three, [auto('推背', 2)])).toEqual([320_000 - 49_900]);
    expect(refundGiftOf(three, [pick('推背', 2, 320_000)])).toMatchObject({ kept: 49_900, ticketsLeft: 1 });
    expect(refundDefaults(three, [auto('推背', 3)])).toEqual([480_000 - 109_800]);
  });
  it('会员折扣打过的：退掉的按摩按结账时算礼遇的价减，退的钱按客人付的算', () => {
    // 2 项按摩原价 1,600 + 900 换一张票，会员 9 折；退 900 那项（付了 810）以后还有 1,600，够一张
    const o: RefundGiftSource = {
      items: [item('推背', 1, 160_000, { discount: 16_000 }), item('肩颈', 1, 90_000, { discount: 9000 })],
      massageGift: { cuts: [49_900], cards: [{ every: 160_000, massage: 250_000 }], items: [part('推背', 1, 160_000), part('肩颈', 1, 90_000)] },
    };
    expect(refundDefaults(o, [auto('肩颈', 1)])).toEqual([81_000]);
    expect(refundDefaults(o, [auto('推背', 1)])).toEqual([144_000 - 49_900]);
  });
});

describe('扣不够、几项一起退', () => {
  const small: RefundGiftSource = {
    items: [item('推背', 1, 120_000), item('肩颈', 1, 30_000), item('足疗', 1, 30_000)],
    massageGift: { cuts: [49_900], cards: [{ every: 180_000, massage: 180_000 }], items: [part('推背', 1, 120_000), part('肩颈', 1, 30_000), part('足疗', 1, 30_000)] },
  };
  it('要扣的比退的还多：默认扣到 0，不会变成负数；说清楚三条路', () => {
    expect(refundDefaults(small, [auto('肩颈', 1)])).toEqual([0]);
    expect(refundGiftOf(small, [pick('肩颈', 1, 0)])).toEqual({ back: 30_000, kept: 0, full: 30_000, max: 0, ticketsLeft: 0 });
    expect(refundGiftOf(small, [pick('肩颈', 1, 30_000)])).toMatchObject({ kept: 30_000, max: 0 });
  });
  it('几项一起退：从钱多的一项里扣；一项不够扣的按金额摊，每一项都还有得退', () => {
    expect(refundDefaults(small, [auto('肩颈', 1), auto('推背', 1)])).toEqual([30_000, 120_000 - 49_900]);
    const two = refundDefaults(small, [auto('肩颈', 1), auto('足疗', 1)]);
    expect(two.reduce((n, x) => n + x, 0)).toBe(60_000 - 49_900);
    expect(Math.min(...two)).toBeGreaterThan(0);
  });
  it('改过的金额不动，新加的一项只担自己多出来的：已经决定连门票送的，再勾一项照全额', () => {
    expect(refundDefaults(small, [{ ...auto('推背', 1), amount: 120_000 }, auto('肩颈', 1)])).toEqual([120_000, 30_000]);
    expect(refundDefaults(small, [{ ...auto('推背', 1), amount: 70_100 }, auto('肩颈', 1)])).toEqual([70_100, 30_000]);
  });
});

describe('分几次退', () => {
  const two: RefundGiftSource = { items: [item('推背', 2, 360_000)], massageGift: { cuts: [49_900], cards: [{ every: 180_000, massage: 360_000 }], items: [part('推背', 2, 360_000)] } };
  it('第一份退完还够、第二份才扣；扣过的不再扣', () => {
    expect(refundDefaults(two, [auto('推背', 1)])).toEqual([180_000]);
    const second = after(two, [pick('推背', 1, 180_000)]);
    expect(refundDefaults(second, [auto('推背', 1)])).toEqual([130_100]);
    const small = after(
      {
        ...one,
        items: [...one.items, item('肩颈', 1, 10_000)],
        massageGift: { ...one.massageGift!, cards: [{ every: 160_000, massage: 170_000 }], items: [part('推背', 1, 160_000), part('肩颈', 1, 10_000)] },
      },
      [pick('推背', 1, 110_100)],
    );
    expect(refundDefaults(small, [auto('肩颈', 1)])).toEqual([10_000]);
  });
  it('扣过以后再开一张把那 ¥499 补退回去：一样要写原因', () => {
    const o = after(one, [pick('推背', 1, 110_100)]);
    expect(refundGiftOf(o, [pick('推背', 0, 49_900)])).toMatchObject({ kept: 49_900 });
    expect(refundGiftOf(o, [pick('推背', 0, 1)])).toMatchObject({ kept: 1 });
  });
  it('只退钱拆成几次：累计过了一半就算退掉，最多退到扣回门票以后的数', () => {
    const o = after(one, [pick('推背', 0, 79_000)]);
    expect(refundGiftOf(o, [pick('推背', 0, 31_100)])?.kept ?? 0).toBe(0);
    expect(refundGiftOf(o, [pick('推背', 0, 31_101)])).toMatchObject({ kept: 1 });
  });
  it('上次已经连门票送掉的、升级以前没扣就退掉的：再退别的不追', () => {
    const o = {
      ...one,
      items: [item('推背', 1, 160_000), item('肩颈', 1, 30_000)],
      massageGift: { ...one.massageGift!, cards: [{ every: 160_000, massage: 190_000 }], items: [part('推背', 1, 160_000), part('肩颈', 1, 30_000)] },
    };
    expect(refundDefaults(after(o, [pick('推背', 1, 160_000)]), [auto('肩颈', 1)])).toEqual([30_000]);
    // 先退小的那项、连门票送了：再退大的也不追
    const small: RefundGiftSource = { ...o, massageGift: { ...o.massageGift!, cards: [{ every: 190_000, massage: 190_000 }] } };
    expect(refundGiftOf(small, [pick('肩颈', 1, 30_000)])).toMatchObject({ kept: 30_000 });
    expect(refundDefaults(after(small, [pick('肩颈', 1, 30_000)]), [auto('推背', 1)])).toEqual([160_000]);
  });
});

describe('几张手牌一起结', () => {
  const cards = [
    { every: 160_000, massage: 180_000 },
    { every: 180_000, massage: 170_000 },
  ];
  it('两个人的按摩合起来还够、但得票的那位自己不够了：照扣；退的是没换票那位的：不扣', () => {
    const o: RefundGiftSource = {
      items: [item('推背', 1, 100_000), item('肩颈', 1, 80_000), item('足疗', 1, 170_000)],
      massageGift: { cuts: [49_900], cards: [cards[0]!], items: [part('推背', 1, 100_000), part('肩颈', 1, 80_000)] },
    };
    expect(refundDefaults(o, [auto('肩颈', 1)])).toEqual([80_000 - 49_900]);
    expect(refundDefaults(o, [auto('足疗', 1)])).toEqual([170_000]);
  });
  it('同名项目两个人都做了、只有一位换了票：先当退的是没换票的那份，两份都退才扣', () => {
    const o: RefundGiftSource = { items: [item('推背', 2, 360_000)], massageGift: { cuts: [49_900], cards: [{ every: 180_000, massage: 180_000 }], items: [part('推背', 1, 180_000, { spare: 1 })] } };
    expect(refundDefaults(o, [auto('推背', 1)])).toEqual([180_000]);
    expect(refundDefaults(o, [auto('推背', 2)])).toEqual([360_000 - 49_900]);
  });
  it('两个人各换了一张、同名项目分不清退的是谁的：退一份扣一张', () => {
    const o: RefundGiftSource = {
      items: [item('推背', 2, 360_000)],
      massageGift: {
        cuts: [49_900, 49_900],
        cards: [
          { every: 160_000, massage: 180_000 },
          { every: 180_000, massage: 180_000 },
        ],
        items: [part('推背', 2, 360_000, { card: null })],
      },
    };
    expect(refundDefaults(o, [auto('推背', 1)])).toEqual([180_000 - 49_900]);
    expect(refundDefaults(after(o, [pick('推背', 1, 130_100)]), [auto('推背', 1)])).toEqual([180_000 - 49_900]);
  });
  it('两份里一份团购券抵掉（不算礼遇）、一份付现金换的票：退付现金的那份要扣', () => {
    const o: RefundGiftSource = {
      items: [item('推背', 2, 360_000, { coveredAmount: 180_000 })],
      massageGift: { cuts: [49_900], cards: [{ every: 180_000, massage: 180_000 }], items: [part('推背', 1, 180_000)] },
    };
    expect(refundDefaults(o, [auto('推背', 1)])).toEqual([130_100]);
    expect(refundDefaults(o, [auto('推背', 2)])).toEqual([130_100]);
  });
});

describe('给人看的那一句', () => {
  const head = '这单因按摩满 ¥1,600.00 免了 ¥499.00 门票，退掉按摩后就不够了';
  it('退款区：扣回了怎么改成连门票送；没扣回差多少、改成多少', () => {
    expect(refundGiftNotice(one, [pick('推背', 1, 110_100)])).toBe(`${head}，已经扣回门票 ¥499.00；要连门票一起送，把金额改回 ¥1,600.00 并写原因`);
    expect(refundGiftNotice(one, [pick('推背', 1, 160_000)])).toBe(`${head}，还有 ¥499.00 门票没扣回。不送就把按摩的金额改成 ¥1,101.00；要连门票一起送，写上原因再退`);
    expect(refundGiftNotice(one, [pick('果盘', 1, 8800)])).toBeNull();
  });
  it('要扣的比退的还多：指连门票送、反结账、份数改 0 三条路；开过退款单的先作废', () => {
    const o: RefundGiftSource = {
      items: [item('推背', 1, 130_000), item('肩颈', 1, 30_000)],
      massageGift: { cuts: [49_900], cards: [{ every: 160_000, massage: 160_000 }], items: [part('推背', 1, 130_000), part('肩颈', 1, 30_000)] },
    };
    const text = refundGiftNotice(o, [pick('肩颈', 1, 0)]);
    expect(text).toContain('扣完没有可退的。要连门票一起送，把金额改回 ¥300.00 并写原因；要收回门票请走反结账改单重结；按摩做过了、只补偿一点的，把份数改成 0');
    expect(refundGiftNotice(after(o, [pick('果盘', 1, 0), pick('推背', 0, 1000)]), [pick('肩颈', 1, 0)])).toContain('要收回门票请先作废这张单的退款单，再走反结账改单重结');
  });
  it('批准的人：看得到是扣回了、申请人要送（带原因）、还是什么都没写', () => {
    expect(refundGiftNotice(one, [pick('推背', 1, 110_100)], { approving: true })).toContain('这张申请已经扣回门票 ¥499.00；要连门票一起送，就驳回，让申请人把按摩的金额改回 ¥1,600.00 并写原因');
    expect(refundGiftNotice(one, [pick('推背', 1, 160_000)], { approving: true, reason: '客人投诉' })).toContain(
      '申请人要连门票 ¥499.00 一起送，没有扣回，原因：客人投诉；不同意就驳回，让申请人把按摩的金额改成 ¥1,101.00 再提交',
    );
    expect(refundGiftNotice(one, [pick('推背', 1, 160_000)], { approving: true })).toContain('没有扣回门票 ¥499.00，也没写原因：同意连门票一起送，先写上原因再批准；不同意就驳回');
  });
});

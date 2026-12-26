// 收款区收的几笔钱按张拆（团员一起离场 CX80、锁牌外出 AW3，店主 2026-12-13「收钱方式跟收银一样就行」）：按张的先后每张收它那一份，
// 一笔不够一张的接着用下一笔，一笔给了一张有剩的接着给下一张；合计对不上报错；应收为 0 的那张不分。
// 外出收款区有会员卡的（AW19）：会员卡只付会员自己那张的，先分掉，别的几笔再分剩下的；刷多了、不是这几位的说出是哪一笔。不要数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { allocateOwned, allocatePayments } from '../src/shared/tag-deposit';

test('几笔钱按张拆（allocatePayments）', async ({ step }) => {
  await step('一笔一张；一笔拆给两张；两笔给一张', () => {
    expect(allocatePayments([8800], [8800])).toEqual([{ card: 0, payment: 0, amount: 8800 }]);
    expect(allocatePayments([10_000, 7_600], [8800, 8800])).toEqual([
      { card: 0, payment: 0, amount: 8800 },
      { card: 1, payment: 0, amount: 1200 },
      { card: 1, payment: 1, amount: 7600 },
    ]);
    expect(allocatePayments([5000, 3800], [8800])).toEqual([
      { card: 0, payment: 0, amount: 5000 },
      { card: 0, payment: 1, amount: 3800 },
    ]);
  });
  await step('应收为 0 的那张不分；正好用完一笔接着下一笔', () => {
    expect(allocatePayments([100, 200], [0, 100, 0, 200])).toEqual([
      { card: 1, payment: 0, amount: 100 },
      { card: 3, payment: 1, amount: 200 },
    ]);
  });
  await step('合计对不上报错（调用方先核对，这里兜底）', () => {
    expect(() => allocatePayments([100], [101])).toThrow();
    expect(() => allocatePayments([101], [100])).toThrow();
  });
  await step('随便拆：每张分到的正好是它的应收，每笔用掉的正好是它的金额', () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % n;
    };
    for (let round = 0; round < 200; round += 1) {
      const dues = Array.from({ length: 1 + rnd(6) }, () => (rnd(4) === 0 ? 0 : 1 + rnd(20_000)));
      const total = dues.reduce((a, b) => a + b, 0);
      if (total === 0) continue;
      const cuts = Array.from({ length: rnd(4) }, () => 1 + rnd(total - 1)).sort((a, b) => a - b);
      const marks = [...new Set([0, ...cuts, total])].sort((a, b) => a - b);
      const payments = marks.slice(1).map((m, i) => m - marks[i]!);
      const parts = allocatePayments(payments, dues);
      dues.forEach((d, card) => expect(parts.filter((p) => p.card === card).reduce((n, p) => n + p.amount, 0)).toBe(d));
      payments.forEach((amt, payment) => expect(parts.filter((p) => p.payment === payment).reduce((n, p) => n + p.amount, 0)).toBe(amt));
      expect(parts.every((p) => p.amount > 0)).toBe(true);
    }
  });
});

test('会员卡只付会员自己那张（allocateOwned）', async ({ step }) => {
  const cards = [
    { due: 6000, memberId: 7 },
    { due: 4000, memberId: null },
    { due: 5000, memberId: 9 },
  ];
  await step('现金写在前面也先把会员卡分给他自己那张；现金分剩下的；每张里照几笔的先后', () => {
    expect(allocateOwned([{ amount: 6000 }, { amount: 4000, memberId: 7 }, { amount: 5000, memberId: 9 }], cards)).toEqual({
      ok: true,
      parts: [
        { card: 0, payment: 0, amount: 2000 },
        { card: 0, payment: 1, amount: 4000 },
        { card: 1, payment: 0, amount: 4000 },
        { card: 2, payment: 2, amount: 5000 },
      ],
    });
  });
  await step('刷多了、不在这几张上、自己那张没有要收的：回是第几笔、最多多少', () => {
    expect(allocateOwned([{ amount: 8900 }, { amount: 6100, memberId: 7 }], cards)).toEqual({ ok: false, payment: 1, card: 0, own: 6000 });
    expect(allocateOwned([{ amount: 15_000, memberId: 8 }], cards)).toEqual({ ok: false, payment: 0, card: null, own: 0 });
    expect(
      allocateOwned(
        [{ amount: 100, memberId: 7 }],
        [
          { due: 0, memberId: 7 },
          { due: 100, memberId: null },
        ],
      ),
    ).toEqual({ ok: false, payment: 0, card: 0, own: 0 });
  });
  await step('随便拆：没有会员卡的与 allocatePayments 一模一样；有的，会员卡都在他自己那张上，每张、每笔都正好', () => {
    let seed = 11;
    const rnd = (n: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % n;
    };
    for (let round = 0; round < 300; round += 1) {
      const list = Array.from({ length: 1 + rnd(5) }, (_, i) => ({ due: rnd(5) === 0 ? 0 : 1 + rnd(20_000), memberId: rnd(2) ? i + 1 : null }));
      const byCard = list.flatMap((c) => (c.memberId !== null && c.due > 0 && rnd(3) > 0 ? [{ amount: 1 + rnd(c.due), memberId: c.memberId }] : []));
      const left = list.reduce((n, c) => n + c.due, 0) - byCard.reduce((n, p) => n + p.amount, 0);
      const cut = left > 1 ? rnd(left) : 0;
      const pays: { amount: number; memberId?: number }[] = [cut, left - cut].filter((n) => n > 0).map((amount) => ({ amount }));
      for (const p of byCard) pays.splice(rnd(pays.length + 1), 0, p);
      const got = allocateOwned(pays, list);
      if (!got.ok) throw new Error('会员卡没超过自己那张，应当分得下');
      list.forEach((c, i) => expect(got.parts.filter((p) => p.card === i).reduce((n, p) => n + p.amount, 0)).toBe(c.due));
      pays.forEach((x, i) => expect(got.parts.filter((p) => p.payment === i).reduce((n, p) => n + p.amount, 0)).toBe(x.amount));
      for (const p of got.parts) if (pays[p.payment]!.memberId !== undefined) expect(list[p.card]!.memberId).toBe(pays[p.payment]!.memberId);
      if (!byCard.length) {
        expect(got.parts).toEqual(
          allocatePayments(
            pays.map((p) => p.amount),
            list.map((c) => c.due),
          ),
        );
      }
    }
  });
});

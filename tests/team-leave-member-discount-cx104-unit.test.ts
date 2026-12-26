// 团员结账打会员折扣（店主 2026-12-25 CX104）页面与服务端共用的几个算法。秒级，不连数据库：
//   · 省下的合计按几行分：加起来正好是合计，每行不超过那一行；
//   · 自动抹零：打过离场折扣的那几行排在最后一档，别的都记不下时才记到它上面；
//   · 收银台上写的几句：本人应付、会员折扣省多少、团购券抵多少、抹零多少。
import { expect } from 'vitest';
import { selfNetOf, type TeamLeavePlan, type TeamSplit } from '../src/shared/group-reception';
import { discountOff } from '../src/shared/benefits';
import { checkoutRoundOff } from '../src/shared/frontdesk-billing';
import { leaveDiscountSplit } from '../src/shared/leave-discount';
import { prebillLineView, prebillTicketView } from '../src/shared/print';
import { leaveCouponText, leaveDueNote, leaveMemberText, leavePayRows } from '../src/client/features/frontline/cashierDeskTeamLeave';
import { test } from './steps';

test('离场折扣按几行分', async ({ step }) => {
  await step('¥39 + ¥15.80 九折省 ¥5.48：分成 ¥3.90 + ¥1.58；一行的就是整笔；都是 0 的不分', () => {
    expect(
      leaveDiscountSplit(
        [
          { ref: 'a', weight: 3900 },
          { ref: 'b', weight: 1580 },
        ],
        90,
      ),
    ).toEqual([
      { ref: 'a', weight: 3900, amount: 390 },
      { ref: 'b', weight: 1580, amount: 158 },
    ]);
    expect(leaveDiscountSplit([{ ref: 'a', weight: 8800 }], 80).map((r) => r.amount)).toEqual([1760]);
    expect(leaveDiscountSplit([{ ref: 'a', weight: 0 }], 80)).toEqual([]);
    expect(leaveDiscountSplit([], 80)).toEqual([]);
    // 省不到 1 分的不列
    expect(leaveDiscountSplit([{ ref: 'a', weight: 4 }], 90)).toEqual([]);
  });
  await step('随便几行、几折：加起来正好是省下的合计，每行不超过那一行、不是负的', () => {
    let seed = 20261225;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 20_000; i++) {
      const rows = Array.from({ length: 1 + rnd(5) }, (_, n) => ({ ref: String(n), weight: 1 + rnd(i % 2 ? 20 : 50_000) }));
      const rate = 10 + rnd(90);
      const out = leaveDiscountSplit(rows, rate);
      const want = discountOff(
        rows.reduce((n, r) => n + r.weight, 0),
        rate,
      );
      const ok = out.reduce((n, r) => n + r.amount, 0) === want && out.every((r) => r.amount > 0 && r.amount <= r.weight);
      if (!ok) throw new Error(`${JSON.stringify(rows)} 付 ${rate} 成：分成 ${JSON.stringify(out)}，应当合计 ${want}`);
    }
  });
});

test('抹零：折过的行排在最后一档', async ({ step }) => {
  const plan = {
    mode: 'jiao' as const,
    candidates: [
      { ref: 'line:1', amount: 99_000, coverable: false, last: true },
      { ref: 'fee:2', amount: 500, coverable: false },
    ],
  };
  await step('别的行记得下就记到别的行上，哪怕折过的那一行更大；都记不下才记到它上面', () => {
    expect(checkoutRoundOff(100_030, [], plan)).toEqual({ amount: 30, target: 'fee:2' });
    expect(checkoutRoundOff(100_030, [], { mode: 'ten', candidates: plan.candidates }, 600)).toEqual({ amount: 600 + 430, target: 'line:1' });
    expect(checkoutRoundOff(100_030, [], { mode: 'jiao', candidates: [plan.candidates[0]!] })).toEqual({ amount: 30, target: 'line:1' });
  });
  await step('用了券、会员折扣的也一样：折过的那一行券、折扣都碰不到，能记到折后那么多；记不下的不抹', () => {
    const only = { mode: 'jiao' as const, candidates: [{ ref: 'line:1', amount: 80, coverable: false, last: true }] };
    expect(checkoutRoundOff(1050, [{ method: 'member_discount', amount: 100 }], only)).toEqual({ amount: 50, target: 'line:1' });
    expect(checkoutRoundOff(1080, [{ method: 'store_coupon', amount: 0 }], only)).toEqual({ amount: 0, target: null });
  });
});

test('收银台上写的几句', async ({ step }) => {
  const split = { tagCode: 'A101', masterTagCode: 'A100', prepaid: 0, selfAmount: 5973, selfFee: 493, groupBuyAmount: 0, memberDiscount: { amount: 548 } } as TeamSplit;
  const plan = (extra: Partial<TeamLeavePlan> = {}): TeamLeavePlan => ({
    splits: [split],
    pays: [5425],
    needPrepay: 5425,
    roundOff: 25,
    collect: 5400,
    masterAmount: 19900,
    selfAmount: 5973,
    memberDiscountAmount: 548,
    groupBuyAmount: 0,
    blockers: [],
    ...extra,
  });
  await step('算例 1：本人应付 ¥59.73，会员折扣省 ¥5.48，抹零 ¥0.25；收款区的应收就是服务端给的 ¥54', () => {
    expect(leaveDueNote(plan())).toBe('本人应付 ¥59.73，会员折扣省 ¥5.48，抹零 ¥0.25 · 转给主手牌 A100 ¥199.00');
    expect(leavePayRows(plan())).toMatchObject({ total: 5400, memberDiscount: null, roundOff: null, serviceFee: null });
  });
  await step('再有团购券：先写折扣再写券；没有折扣、升级前的服务端不写', () => {
    expect(leaveDueNote(plan({ groupBuyAmount: 3000, roundOff: 0 }))).toBe('本人应付 ¥59.73，会员折扣省 ¥5.48，团购券抵 ¥30.00 · 转给主手牌 A100 ¥199.00');
    expect(leaveMemberText({ memberDiscountAmount: 0 })).toBe('');
    expect(leaveMemberText({})).toBe('');
    expect(leaveDueNote(plan({ memberDiscountAmount: undefined, roundOff: 0 }))).toBe(`本人应付 ¥59.73${leaveCouponText({})} · 转给主手牌 A100 ¥199.00`);
  });
  await step('账单上的大字写折后的（¥54.25）；没有折扣的不变', () => {
    expect(selfNetOf(split)).toBe(5425);
    expect(selfNetOf({ selfAmount: 8800, memberDiscount: null })).toBe(8800);
    expect(selfNetOf({ selfAmount: 8800 })).toBe(8800);
  });
  await step('预结单：折过的明细、门票标【折】、写原价与实收，门票带一句怎么来的', () => {
    expect(prebillLineView({ amount: 8800, discount: 880, discountRule: 'team_member' })).toEqual({ mark: '【折】', amount: 7920, detail: '原价 ¥88.00 · 实收 ¥79.20' });
    expect(prebillTicketView({ amount: 19900, leaveCut: { amount: 1990, note: '团员会员折扣 张三' } })).toEqual({
      mark: '【折】',
      amount: 17910,
      detail: '原价 ¥199.00 · 实收 ¥179.10',
      note: '团员会员折扣 张三',
    });
    expect(prebillTicketView({ amount: 19900, leaveCut: null })).toMatchObject({ mark: null, amount: 19900, note: null });
  });
});

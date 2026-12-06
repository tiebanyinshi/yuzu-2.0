// 门店需求 1205-00「服务费 10%」、1205-18「自动抹零」：前后端共用的算法（@shared/frontdesk-billing）与收银台带上的几笔。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { checkoutRoundOff, roundOffOf, serviceFeeOf, visitServiceFee, type RoundOffPlan } from '../src/shared/frontdesk-billing';
import { seedPresetsFor, stagedRoundOff } from '../src/client/features/frontline/cashierDeskPay';
import type { TagDeposit } from '../src/shared/tag-deposit';

describe('serviceFeeOf：基数 × 比例，四舍五入到分', () => {
  it('10%：¥123.45 → ¥12.35（12.345 进位）；¥0.04 → 0（0.4 分舍去）；0.05 → 1 分', () => {
    expect(serviceFeeOf(12_345, 1000)).toBe(1_235);
    expect(serviceFeeOf(4, 1000)).toBe(0);
    expect(serviceFeeOf(5, 1000)).toBe(1);
  });
  it('比例 0（默认不收）或基数不是正数：0', () => {
    expect(serviceFeeOf(12_345, 0)).toBe(0);
    expect(serviceFeeOf(0, 1000)).toBe(0);
    expect(serviceFeeOf(-500, 1000)).toBe(0);
  });
  it('一位客人：明细净额 + 门票净额 + 房费一起算', () => {
    expect(visitServiceFee({ lineNet: 10_000, ticketNet: 8_800, roomFee: 1_200 }, 1000)).toBe(2_000);
  });
});

describe('roundOffOf：按档抹掉零头', () => {
  it('fen 去分、jiao 去角和分、ten 抹到十元；none 不抹', () => {
    expect(roundOffOf(12_856, 'fen')).toBe(6);
    expect(roundOffOf(12_856, 'jiao')).toBe(56);
    expect(roundOffOf(12_856, 'ten')).toBe(856);
    expect(roundOffOf(12_856, 'none')).toBe(0);
  });
  it('不到一档的小额不抹成 0（待店主确认的默认做法）；整数不抹', () => {
    expect(roundOffOf(80, 'jiao')).toBe(0);
    expect(roundOffOf(999, 'ten')).toBe(0);
    expect(roundOffOf(12_800, 'jiao')).toBe(0);
    expect(roundOffOf(0, 'jiao')).toBe(0);
  });
});

describe('checkoutRoundOff：扣掉优惠以后抹零，记在能记得下的最大一行', () => {
  const plan: RoundOffPlan = {
    mode: 'jiao',
    candidates: [
      { ref: 'line:1', amount: 5_000, coverable: true },
      { ref: 'ticket:9', amount: 8_800, coverable: true },
      { ref: 'fee:9', amount: 1_380, coverable: false },
    ],
  };
  it('没有优惠：抹 ¥0.80，记在门票（最大）上', () => {
    expect(checkoutRoundOff(15_180, [{ method: 'cash', amount: 15_100 }], plan)).toEqual({ amount: 80, target: 'ticket:9' });
  });
  it('会员折扣、团购券、优惠先扣：按扣完的抹；储值、现金不算优惠', () => {
    const pays = [
      { method: 'member_discount', amount: 1_000 },
      { method: 'coupon', amount: 2_055 },
      { method: 'wallet', amount: 5_000 },
    ];
    // 15180 − 1000 − 2055 = 12125 → 抹 25；会员折扣的行最多记一成（门票 880 − 2），门票够
    expect(checkoutRoundOff(15_180, pays, plan)).toEqual({ amount: 25, target: 'ticket:9' });
  });
  it('会员折扣时能用券的行只剩一成：门票记不下 ¥9.80 就记到服务费那一行', () => {
    const small: RoundOffPlan = {
      mode: 'ten',
      candidates: [
        { ref: 'ticket:9', amount: 8_800, coverable: true },
        { ref: 'fee:9', amount: 1_380, coverable: false },
      ],
    };
    // 10980 − 1000 = 9980 → 抹 ¥9.80（980）；门票只能记 878，服务费 1380 够
    expect(checkoutRoundOff(10_980, [{ method: 'member_discount', amount: 1_000 }], small)).toEqual({ amount: 980, target: 'fee:9' });
  });
  it('用了券或次卡：能用券的行一分不记；没有服务费那一行就不抹', () => {
    const noFee: RoundOffPlan = { mode: 'jiao', candidates: [{ ref: 'line:1', amount: 5_000, coverable: true }] };
    expect(checkoutRoundOff(5_050, [{ method: 'store_coupon', amount: 1_000 }], noFee)).toEqual({ amount: 0, target: null });
    expect(checkoutRoundOff(5_050, [{ method: 'count_card', amount: 1_000 }], plan)).toEqual({ amount: 50, target: 'fee:9' });
  });
  it('不抹零、没有核对（升级前的服务端）、整数：0', () => {
    expect(checkoutRoundOff(15_180, [], { mode: 'none', candidates: plan.candidates })).toEqual({ amount: 0, target: null });
    expect(checkoutRoundOff(15_180, [], undefined)).toEqual({ amount: 0, target: null });
    expect(checkoutRoundOff(15_100, [], plan)).toEqual({ amount: 0, target: null });
  });
});

describe('收银台：收款前的应收与自动带上的押金按抹零以后的算', () => {
  const plan: RoundOffPlan = {
    mode: 'jiao',
    candidates: [
      { ref: 'fee:1', amount: 1_000, coverable: false },
      { ref: 'line:2', amount: 9_055, coverable: true },
    ],
  };
  const none = { autoDiscount: null, countCard: null, reduce: null, perkCoupon: null, coupons: [] };
  const dep = (amount: number) => ({ id: 1, depositNo: 'D1', method: 'cash', amount }) as unknown as TagDeposit;

  it('stagedRoundOff：按会自动带上的会员折扣算（与结账同一个算法）', () => {
    expect(stagedRoundOff(plan, 10_055, none)).toBe(55);
    expect(stagedRoundOff(plan, 10_055, { ...none, autoDiscount: { amount: 1_000 } })).toBe(55);
    expect(stagedRoundOff(plan, 10_055, { ...none, autoDiscount: { amount: 1_020 } })).toBe(35);
    expect(stagedRoundOff(undefined, 10_055, none)).toBe(0);
    expect(stagedRoundOff(plan, null, none)).toBe(0);
  });
  it('seedPresetsFor：押金 ¥200 只抵到抹零以后的 ¥100（不抹的话带 ¥100.55）', () => {
    expect(seedPresetsFor({ deposits: [dep(20_000)], roundOff: plan }, 10_055, none).map(([m, a]) => [m, a])).toEqual([['cash', 10_000]]);
    expect(seedPresetsFor({ deposits: [dep(20_000)] }, 10_055, none).map(([m, a]) => [m, a])).toEqual([['cash', 10_055]]);
  });
});

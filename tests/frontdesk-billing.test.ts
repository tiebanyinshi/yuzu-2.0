// 门店需求 1205-00「服务费 10%」、1205-18「自动抹零」：前后端共用的算法（@shared/frontdesk-billing）与收银台带上的几笔。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { checkoutRoundOff, checkoutServiceFee, roundOffOf, serviceFeeOf, visitFeeBase, withServiceFees, type RoundOffPlan, type ServiceFeePlan } from '../src/shared/frontdesk-billing';
import { seedPresetsFor, stagedCharges } from '../src/client/features/frontline/cashierDeskPay';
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
  it('一位客人的基数：明细净额 + 门票净额 + 房费 + 随票餐费', () => {
    expect(visitFeeBase({ lineNet: 10_000, ticketNet: 8_800, roomFee: 1_200 })).toBe(20_000);
    expect(visitFeeBase({ lineNet: 10_000, ticketNet: 8_800, roomFee: 1_200, mealExtra: 3_000 })).toBe(23_000);
  });
});

// 店主 2026-12-07 CX01–CX03：服务费一律折后——会员折扣、店内券、次卡、团购券、优惠 / 整单打折都先扣，再乘比例；服务费不再被打折
describe('checkoutServiceFee：优惠都扣完以后再算（CX03）', () => {
  const plan: ServiceFeePlan = {
    bp: 1000,
    visits: [
      { visitId: 1, base: 30_000 },
      { visitId: 2, base: 10_000 },
    ],
  };
  it('没有优惠：基数 ¥400 → ¥40，按基数 3 : 1 分到两位客人', () => {
    const f = checkoutServiceFee(plan, []);
    expect([f.amount, f.base]).toEqual([4_000, 40_000]);
    expect([...f.byVisit]).toEqual([
      [1, 3_000],
      [2, 1_000],
    ]);
  });
  it('会员折扣、团购券（CX01）、店内券、次卡、整单打折都从基数里扣；现金、储值、挂账不扣', () => {
    const pays = [
      { method: 'member_discount', amount: 2_000 },
      { method: 'coupon', amount: 5_000 },
      { method: 'store_coupon', amount: 1_000 },
      { method: 'count_card', amount: 1_000 },
      { method: 'discount', amount: 1_000 },
      { method: 'cash', amount: 99_999 },
      { method: 'wallet', amount: 99_999 },
      { method: 'on_account', amount: 99_999 },
    ];
    const f = checkoutServiceFee(plan, pays);
    expect([f.base, f.amount]).toEqual([30_000, 3_000]);
  });
  it('整单打折不再打到服务费上：九折后基数 ¥360、服务费 ¥36（原来按 ¥400 收 ¥40 再连服务费一起打九折）', () => {
    const f = checkoutServiceFee(plan, [{ method: 'discount', amount: 4_000 }]);
    expect(f.amount).toBe(3_600);
  });
  it('团购券把全部抵掉、免单：服务费 0', () => {
    expect(checkoutServiceFee(plan, [{ method: 'coupon', amount: 40_000 }]).amount).toBe(0);
    expect(checkoutServiceFee(plan, [{ method: 'discount', amount: 50_000 }]).amount).toBe(0);
  });
  it('分摊的零头：合计四舍五入一次，按余数大的先给，各人加起来正好是合计', () => {
    const three: ServiceFeePlan = { bp: 1000, visits: [1, 2, 3].map((visitId) => ({ visitId, base: 3_335 })) };
    const f = checkoutServiceFee(three, []);
    expect(f.amount).toBe(1_001);
    expect([...f.byVisit.values()]).toEqual([334, 334, 333]);
  });
  it('比例 0 或没有核对：不收', () => {
    expect(checkoutServiceFee({ bp: 0, visits: plan.visits }, []).amount).toBe(0);
    expect(checkoutServiceFee(undefined, []).amount).toBe(0);
  });
  it('withServiceFees：抹零能记的行换成这次各人的服务费那一行', () => {
    const r: RoundOffPlan = {
      mode: 'jiao',
      candidates: [
        { ref: 'line:9', amount: 500, coverable: true },
        { ref: 'fee:1', amount: 1, coverable: false },
      ],
    };
    expect(withServiceFees(r, new Map([[1, 3_000]]))!.candidates).toEqual([
      { ref: 'line:9', amount: 500, coverable: true },
      { ref: 'fee:1', amount: 3_000, coverable: false },
    ]);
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

  it('stagedCharges：抹零按会自动带上的会员折扣算（与结账同一个算法）', () => {
    const p = { roundOff: plan };
    expect(stagedCharges(p, 10_055, none).roundOff).toBe(55);
    expect(stagedCharges(p, 10_055, { ...none, autoDiscount: { amount: 1_000 } }).roundOff).toBe(55);
    expect(stagedCharges(p, 10_055, { ...none, autoDiscount: { amount: 1_020 } }).roundOff).toBe(35);
    expect(stagedCharges({}, 10_055, none).roundOff).toBe(0);
    expect(stagedCharges(p, null, none).roundOff).toBe(0);
  });
  it('stagedCharges：服务费按会自动带上的会员折扣、团购券扣完以后算', () => {
    const p = { serviceFee: { bp: 1000, visits: [{ visitId: 1, base: 10_000 }] } };
    expect(stagedCharges(p, 10_000, none).serviceFee).toBe(1_000);
    expect(stagedCharges(p, 10_000, { ...none, autoDiscount: { amount: 1_200 } })).toEqual({ serviceFee: 880, serviceFeeBase: 8_800, roundOff: 0 });
  });
  it('seedPresetsFor：押金抵到应收 + 折后的服务费', () => {
    const p = { deposits: [dep(20_000)], serviceFee: { bp: 1000, visits: [{ visitId: 1, base: 10_000 }] } };
    expect(seedPresetsFor(p, 10_000, { ...none, autoDiscount: { amount: 1_200 } }).map(([m, a]) => [m, a])).toEqual([['cash', 9_680]]);
  });
  it('seedPresetsFor：押金 ¥200 只抵到抹零以后的 ¥100（不抹的话带 ¥100.55）', () => {
    expect(seedPresetsFor({ deposits: [dep(20_000)], roundOff: plan }, 10_055, none).map(([m, a]) => [m, a])).toEqual([['cash', 10_000]]);
    expect(seedPresetsFor({ deposits: [dep(20_000)] }, 10_055, none).map(([m, a]) => [m, a])).toEqual([['cash', 10_055]]);
  });
});

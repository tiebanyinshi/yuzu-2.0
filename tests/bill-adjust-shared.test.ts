// 收银台抢救（店主 2026-12-05，docs/CASHIER_RESCUE.md 第 3.5 节）：整单打折的金额前台、服务端共用 @shared/bill-adjust 一份算法。
// 锁住原来两份一样的结果（特征化用例：照合并前的公式算，结果不许变）。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { discountAmountOf } from '../src/shared/bill-adjust';

describe('discountAmountOf：整单打折减多少（分）', () => {
  it('应收 − 四舍五入（应收 × 折扣）', () => {
    // ¥593.35 打 9 折：593.35 × 0.9 = 534.015 → 534.02，减 59.33
    expect(discountAmountOf(59_335, 9000)).toBe(5_933);
    // ¥100 打 8.8 折：减 12
    expect(discountAmountOf(10_000, 8800)).toBe(1_200);
    // 半分四舍五入往上：¥0.05 打 5 折 = 0.025 → 0.03，减 0.02
    expect(discountAmountOf(5, 5000)).toBe(2);
  });

  it('不打折（10 折）减 0；0 折全减', () => {
    expect(discountAmountOf(12_345, 10000)).toBe(0);
    expect(discountAmountOf(12_345, 0)).toBe(12_345);
  });

  it('金额都是整数分', () => {
    for (const base of [1, 99, 59_335, 1_234_567]) for (const bp of [1, 3333, 9500, 9999]) expect(Number.isInteger(discountAmountOf(base, bp))).toBe(true);
  });
});

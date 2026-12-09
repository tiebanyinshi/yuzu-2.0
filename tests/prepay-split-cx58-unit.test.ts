// 收银台改版 CX58（店主 2026-12-07）：几张手牌一起付的一笔预付按张拆，按各张此刻的应收分（最大余数法），都没有应收的平分。不要数据库。
import { describe, expect, it } from 'vitest';
import { splitPrepay } from '../src/shared/tag-deposit';

const parts = (...weights: number[]) => weights.map((weight, i) => ({ code: `A${i + 1}`, weight }));
const amounts = (r: { amount: number }[]) => r.map((x) => x.amount);

describe('预付按张拆（CX58）', () => {
  it('按各张的应收分，合计正好等于收的', () => {
    expect(amounts(splitPrepay(30_000, parts(20_000, 10_000)))).toEqual([20_000, 10_000]);
    // 多收的也按比例分
    expect(amounts(splitPrepay(40_000, parts(20_000, 10_000)))).toEqual([26_667, 13_333]);
    // 除不尽的零头给余数大的，一样大给前面的
    expect(amounts(splitPrepay(100, parts(1, 1, 1)))).toEqual([34, 33, 33]);
    for (const total of [1, 99, 12_345, 1_000_000]) {
      const r = splitPrepay(total, parts(3_333, 6_667, 1));
      expect(r.reduce((a, b) => a + b.amount, 0)).toBe(total);
    }
  });

  it('都没有应收的平分；没有应收的那张分不到；分到 0 的去掉', () => {
    expect(amounts(splitPrepay(1_000, parts(0, 0)))).toEqual([500, 500]);
    expect(splitPrepay(1_000, parts(5_000, 0))).toEqual([{ code: 'A1', weight: 5_000, amount: 1_000 }]);
    expect(splitPrepay(1, parts(1, 1))).toEqual([{ code: 'A1', weight: 1, amount: 1 }]);
    // 负的应收（已预付多了）按 0 算
    expect(amounts(splitPrepay(600, parts(-100, 300)))).toEqual([600]);
  });
});

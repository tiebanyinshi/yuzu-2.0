// 盲点交班报实点时记下的「现金进出」（试营业前排查，2026-12-31）：钱箱里进出过现金就变，不动钱箱的收款不变。不要数据库。
// 报过实点以后这一串变了，那次实点就作废、要重新点（tests/shift-recount.test.ts 走接口核对）。

import { expect } from 'vitest';
import { test } from './steps';
import type { ShiftSummary } from '../src/shared/checkout';
import { shiftCashMark } from '../src/shared/shift-cash';

const base: ShiftSummary = {
  from: '2026-12-31T02:00:00Z',
  to: '2026-12-31T10:00:00Z',
  checkouts: { count: 2, total: 50_000 },
  checkoutByMethod: [
    { method: 'cash', count: 1, amount: 20_000 },
    { method: 'wechat', count: 1, amount: 30_000 },
  ],
  recharges: { count: 0, paid: 0, bonus: 0, byMethod: [] },
  walletConsumes: { count: 0, total: 0 },
  coupons: [],
  voids: [],
  refunds: { count: 0, total: 0, byMethod: [] },
  cash: { opening: 10_000, checkout: 20_000, recharge: 0, refund: 0, expected: 30_000 },
};
const cashOf = (add: Partial<ShiftSummary['cash']>): ShiftSummary['cash'] => ({ ...base.cash, ...add });
const slip = { refundNo: 'TK1', checkoutNo: 'JZ1', reason: '多收', createdAt: '2026-12-31T09:00:00Z', refs: [] };

test('报实点以后的现金进出', async ({ step }) => {
  const mark = shiftCashMark(base);

  await step('时间往后走、扫码刷卡收款、扫码退款、储值消费：钱箱没动，这一串不变', () => {
    const quiet: Partial<ShiftSummary>[] = [
      { to: '2026-12-31T12:00:00Z' },
      {
        checkouts: { count: 3, total: 88_000 },
        checkoutByMethod: [
          { method: 'cash', count: 1, amount: 20_000 },
          { method: 'wechat', count: 2, amount: 68_000 },
        ],
      },
      { recharges: { count: 1, paid: 100_000, bonus: 0, byMethod: [{ method: 'alipay', count: 1, amount: 100_000 }] } },
      { walletConsumes: { count: 2, total: 9_900 } },
      { deposits: { received: [{ method: 'wechat', count: 1, amount: 50_000 }], refunded: [] } },
      // 有退款单但都是扫码退的：现金那一项是 0，不算进出
      {
        refundSlips: { count: 1, total: 3_000, byMethod: [{ method: 'wechat', count: 1, amount: 3_000 }], list: [{ ...slip, amount: 3_000, cash: 0 }] },
        cash: cashOf({ refundSlip: 0 }),
      },
    ];
    for (const change of quiet) expect(shiftCashMark({ ...base, ...change }), JSON.stringify(change)).toBe(mark);
  });

  await step('收了、退了现金，每一种都变', () => {
    const cash = (amount: number) => [{ method: 'cash' as const, count: 1, amount }];
    const moves: Record<string, Partial<ShiftSummary>> = {
      结账: { checkoutByMethod: [{ method: 'cash', count: 2, amount: 25_000 }], cash: cashOf({ checkout: 25_000, expected: 35_000 }) },
      充值: { recharges: { count: 1, paid: 5_000, bonus: 0, byMethod: cash(5_000) }, cash: cashOf({ recharge: 5_000, expected: 35_000 }) },
      反结账: {
        voids: [{ checkoutNo: 'JZ1', amount: 20_000, reason: '收错', voidedAt: '2026-12-31T09:00:00Z', cashRefund: 20_000 }],
        refunds: { count: 1, total: 20_000, byMethod: [{ method: 'cash', amount: 20_000 }] },
        cash: cashOf({ refund: 20_000, expected: 10_000 }),
      },
      收押金: { deposits: { received: cash(5_000), refunded: [] }, cash: cashOf({ deposit: 5_000, expected: 35_000 }) },
      退押金: { deposits: { received: [], refunded: cash(5_000) }, cash: cashOf({ deposit: -5_000, expected: 25_000 }) },
      退款单: { refundSlips: { count: 1, total: 3_000, byMethod: cash(3_000), list: [{ ...slip, amount: 3_000, cash: 3_000 }] }, cash: cashOf({ refundSlip: 3_000, expected: 27_000 }) },
      退储值: { memberRefunds: { count: 1, total: 3_000, byMethod: cash(3_000), list: [] }, cash: cashOf({ memberRefund: 3_000, expected: 27_000 }) },
      卖次卡: { countCards: { sales: { count: 1, total: 3_000, byMethod: cash(3_000) }, refunds: { count: 0, total: 0, byMethod: [] } }, cash: cashOf({ countCard: 3_000, expected: 33_000 }) },
      退次卡: { countCards: { sales: { count: 0, total: 0, byMethod: [] }, refunds: { count: 1, total: 3_000, byMethod: cash(3_000) } }, cash: cashOf({ countCard: -3_000, expected: 27_000 }) },
      收卡押金: { cardDeposits: { received: cash(2_000), refunded: [] }, cash: cashOf({ cardDeposit: 2_000, expected: 32_000 }) },
      退卡押金: { cardDeposits: { received: [], refunded: cash(2_000) }, cash: cashOf({ cardDeposit: -2_000, expected: 28_000 }) },
      收港元: { hkd: { count: 1, expected: 60_000, worth: 0 }, cash: cashOf({ hkd: 0 }) },
      扫码改现金退: { scanRefunds: { count: 1, total: 1_000, list: [] }, cash: cashOf({ scanRefund: 1_000, expected: 29_000 }) },
    };
    const seen = new Set([mark]);
    for (const [name, change] of Object.entries(moves)) {
      const now = shiftCashMark({ ...base, ...change });
      expect(seen.has(now), name).toBe(false);
      seen.add(now);
    }
  });

  await step('收一笔、退一笔正好相抵：应有现金没变，钱箱里的钱动过了，也算', () => {
    const cash = [{ method: 'cash' as const, count: 1, amount: 5_000 }];
    expect(shiftCashMark({ ...base, deposits: { received: cash, refunded: cash }, cash: cashOf({ deposit: 0 }) })).not.toBe(mark);
  });

  await step('以后新加的现金项目忘了写进来：应有现金变了，照样算进出过', () => {
    expect(shiftCashMark({ ...base, cash: cashOf({ expected: 31_000 }) })).not.toBe(mark);
  });
});

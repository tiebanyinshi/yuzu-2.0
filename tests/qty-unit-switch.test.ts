// 8.2.32 R9：领料单等库存单据切换录入单位（包 / 箱）时，有数字的先算好换算、问一句再换（@shared/quantity 的 planQtyUnitSwitch）。不要数据库，秒级。

import { describe, expect, it } from 'vitest';
import { planQtyUnitSwitch } from '../src/shared/quantity';

// 抽纸：库存单位包（整数），1 箱 = 20 包
const tissue = { inventoryUnit: '包', purchaseUnit: '箱', purchaseFactorMilli: 20_000, decimals: 0 };

describe('切换录入单位', () => {
  it('「包」下输入 20 切「箱」：提示按 1 箱 = 20 包换算为 1 箱，确认后填 1', () => {
    expect(planQtyUnitSwitch('20', 'base', 'pack', tissue)).toEqual({
      kind: 'convert',
      text: '1',
      prompt: '按 1 箱 = 20 包换算为 1 箱？',
      done: '已换算：20 包 = 1 箱',
    });
  });

  it('箱切回包：2 箱 → 40 包；半箱也能换（30 包 = 1.5 箱）', () => {
    expect(planQtyUnitSwitch('2', 'pack', 'base', tissue)).toMatchObject({ kind: 'convert', text: '40', prompt: '按 1 箱 = 20 包换算为 40 包？' });
    expect(planQtyUnitSwitch('30', 'base', 'pack', tissue)).toMatchObject({ kind: 'convert', text: '1.5' });
    expect(planQtyUnitSwitch('1,000', 'pack', 'base', tissue)).toMatchObject({ kind: 'convert', text: '20000', done: '已换算：1,000 箱 = 20,000 包' });
  });

  it('没填、填的不是数、单位没变：直接换，不问', () => {
    expect(planQtyUnitSwitch('', 'base', 'pack', tissue)).toEqual({ kind: 'plain' });
    expect(planQtyUnitSwitch('abc', 'base', 'pack', tissue)).toEqual({ kind: 'plain' });
    expect(planQtyUnitSwitch('20', 'pack', 'pack', tissue)).toEqual({ kind: 'plain' });
  });

  it('换不整的不给换算，只能清空或不换单位', () => {
    // 0.33 箱 = 6.6 包，不是整包
    expect(planQtyUnitSwitch('0.33', 'pack', 'base', tissue)).toEqual({ kind: 'inexact', prompt: '0.33 箱换算成包不是整包（1 箱 = 20 包），清空重填还是不换单位？' });
    // 1 包 ÷ 3 包/箱 除不尽
    expect(planQtyUnitSwitch('1', 'base', 'pack', { ...tissue, purchaseFactorMilli: 3_000 })).toMatchObject({ kind: 'inexact', prompt: '1 包换算成箱除不尽（1 箱 = 3 包），清空重填还是不换单位？' });
  });
});

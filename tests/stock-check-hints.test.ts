// 8.2.32 R6：核库弹窗领用一行的提示（@shared/stock-check）——换算、超过总仓可领拦下、剩下转采购、确认按钮的拆分摘要。不要数据库，秒级。

import { describe, expect, it } from 'vitest';
import type { RequestLineCentralStock } from '../src/shared/requests';
import { stockCheckSubmitLabel, stockIssueHint } from '../src/shared/stock-check';

// 棉柔巾：1 箱 = 20 包，总仓 20 包（约 1 箱），申请 2 箱
const tissue: RequestLineCentralStock = { stockMilli: 20_000, inventoryUnit: '包', purchaseUnit: '箱', factorMilli: 20_000, convertible: true, lineQtyMilli: 1_000 };
const line = { qtyMilli: 2_000, unit: '箱' };

describe('核库领用提示', () => {
  it('写清换算与总仓现有', () => {
    expect(stockIssueHint(line, tissue, null).conversion).toBe('1 箱 = 20 包，总仓现有 20 包');
    expect(stockIssueHint({ qtyMilli: 30_000, unit: '包' }, { ...tissue, lineQtyMilli: 20_000 }, 5_000).conversion).toBe('总仓现有 20 包');
  });

  it('输入 2（申请 2 箱、库存只有 1 箱）拦下并说明；输入 1 写剩余转采购', () => {
    const over = stockIssueHint(line, tissue, 2_000);
    expect(over.over).toBe('总仓只够领 1 箱（总仓现有 20 包），多的转采购');
    expect(over.restMilli).toBe(0);
    const ok = stockIssueHint(line, tissue, 1_000);
    expect(ok).toMatchObject({ over: null, restMilli: 1_000, rest: '剩余 1 箱将自动转采购', maxMilli: 1_000 });
    expect(stockIssueHint(line, { ...tissue, stockMilli: 100_000, lineQtyMilli: 5_000 }, 3_000).over).toBe('最多领 2 箱（申请的数量）');
    // 整行领用：没有剩下的
    expect(stockIssueHint(line, { ...tissue, stockMilli: 100_000, lineQtyMilli: 5_000 }, 2_000)).toMatchObject({ over: null, rest: null, restMilli: 0 });
  });

  it('单位换算不了：按库存单位领，不超过总仓', () => {
    const odd: RequestLineCentralStock = { ...tissue, convertible: false, lineQtyMilli: null };
    expect(stockIssueHint({ qtyMilli: 1_000, unit: '套' }, odd, 25_000).over).toBe('总仓只有 20 包，领不了 25 包');
    expect(stockIssueHint({ qtyMilli: 1_000, unit: '套' }, odd, 20_000)).toMatchObject({ over: null, restMilli: 0 });
  });

  it('确认按钮：部分领用时带拆分摘要', () => {
    expect(stockCheckSubmitLabel([])).toBe('核库完成');
    expect(stockCheckSubmitLabel([{ qtyMilli: 1_000, restMilli: 1_000, unit: '箱' }])).toBe('核库完成（领用 1 箱 + 1 箱转采购）');
    expect(
      stockCheckSubmitLabel([
        { qtyMilli: 1_000, restMilli: 1_000, unit: '箱' },
        { qtyMilli: 2_000, restMilli: 500, unit: '瓶' },
      ]),
    ).toBe('核库完成（2 行部分领用，剩下的转采购）');
  });
});

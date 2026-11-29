// 核库弹窗里「领用」一行的提示（8.2.32 R6，docs/V8232_PROCUREMENT.md 第 8 节）：数量换算、超过总仓可领时拦下、剩下的转采购、确认按钮上的拆分摘要。
// 前端弹窗与测试共用，服务端照旧在锁里再核对（ISSUE_EXCEEDS_REQUEST / INSUFFICIENT_STOCK）。

import { formatQty } from './quantity';
import type { RequestLineCentralStock } from './requests';

export interface StockIssueHint {
  /** 换算与总仓现有：「1 箱 = 20 包，总仓现有 20 包」；同一个单位只写总仓现有 */
  conversion: string;
  /** 这一行最多能领多少（这一行的单位；换算不了时是库存单位） */
  maxMilli: number;
  /** 超过可领量时拦下的原因 */
  over: string | null;
  /** 剩下要转采购的（这一行的单位）；整行领用、或填的不对时为 0 */
  restMilli: number;
  /** 「剩余 1 箱将自动转采购」 */
  rest: string | null;
}

const q = (milli: number) => formatQty(milli);

/** 领用一行的提示；qtyMilli 为空表示还没填（或填的不是数字） */
export function stockIssueHint(line: { qtyMilli: number; unit: string }, c: RequestLineCentralStock, qtyMilli: number | null): StockIssueHint {
  const stock = Math.max(0, c.stockMilli);
  const stockText = `总仓现有 ${q(stock)} ${c.inventoryUnit}`;
  // 这一行的单位换算不了：整行领用，按库存单位填实际领的，不超过总仓
  if (!c.convertible || c.lineQtyMilli === null) {
    const over = qtyMilli !== null && qtyMilli > stock ? `总仓只有 ${q(stock)} ${c.inventoryUnit}，领不了 ${q(qtyMilli)} ${c.inventoryUnit}` : null;
    return { conversion: stockText, maxMilli: stock, over, restMilli: 0, rest: null };
  }
  const conversion = line.unit !== c.inventoryUnit && c.factorMilli > 0 ? `1 ${line.unit} = ${q(c.factorMilli)} ${c.inventoryUnit}，${stockText}` : stockText;
  const maxMilli = Math.min(line.qtyMilli, Math.max(0, c.lineQtyMilli));
  let over: string | null = null;
  if (qtyMilli !== null && qtyMilli > line.qtyMilli) over = `最多领 ${q(line.qtyMilli)} ${line.unit}（申请的数量）`;
  else if (qtyMilli !== null && qtyMilli > maxMilli) over = `总仓只够领 ${q(maxMilli)} ${line.unit}（${stockText}），多的转采购`;
  const restMilli = qtyMilli !== null && qtyMilli > 0 && !over ? line.qtyMilli - qtyMilli : 0;
  return { conversion, maxMilli, over, restMilli, rest: restMilli > 0 ? `剩余 ${q(restMilli)} ${line.unit}将自动转采购` : null };
}

/** 确认按钮的文字：有部分领用时带上拆分摘要（一行写清领多少、转采购多少，几行写行数） */
export function stockCheckSubmitLabel(partials: { qtyMilli: number; restMilli: number; unit: string }[]): string {
  if (partials.length === 0) return '核库完成';
  if (partials.length === 1) {
    const p = partials[0]!;
    return `核库完成（领用 ${q(p.qtyMilli)} ${p.unit} + ${q(p.restMilli)} ${p.unit}转采购）`;
  }
  return `核库完成（${partials.length} 行部分领用，剩下的转采购）`;
}

// 导入表格：表里有公式坏了（#REF!、#N/A……）时，统一写一次是哪几列、为什么、怎么改（店主 2026-12-26「把提示改清楚」）。
// 物料导入、旧货入库、旧货出库共用；逐行的原因各页面自己写在那几行上。

import type { ReactNode } from 'react';
import { SquareFunction } from 'lucide-react';
import { formulaErrorWhy } from '@shared/formula-errors';
import type { MaterialImportFormulaError } from '@shared/inventory';
import { Notice } from '../../components/ui';

/** children：原表找不到时在这个页面上怎么办 */
export function FormulaErrors({ items, testId, children }: { items: MaterialImportFormulaError[]; testId: string; children: ReactNode }) {
  if (!items.length) return null;
  const blocks = items.some((x) => x.blocks);
  return (
    <Notice
      tone={blocks ? 'warning' : 'info'}
      icon={<SquareFunction className="size-4" aria-hidden />}
      title={blocks ? '表里有公式坏了，读不到内容' : '表里有公式坏了：这几格当没填，照常导入'}
      data-testid={testId}
    >
      <ul className="mt-1 space-y-1">
        {items.map((x) => (
          <li key={`${x.column}|${x.error}`} className="[overflow-wrap:anywhere]">
            <b className="text-ink">{x.column}</b>
            <span className="text-ink-3"> · {x.rows} 行</span>：表里是 {x.error}，{formulaErrorWhy(x.error)}
            {blocks && !x.blocks && '（当没填，不影响导入）'}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-ink-2">
        <b>怎么改：</b>打开公式还好的那份原表（没删过工作表的），选中这一列复制，在原处「粘贴为数值」，存好再选这个文件。{children}
      </p>
    </Notice>
  );
}

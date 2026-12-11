// 导入预览里「有问题、不会导入」的提醒（店主 2026-12-11「导入之后识别有问题的项需要提醒，然后可以支持只导入没问题的或取消导入」）：
// 放在写入按钮上面，写明有几项、每一项在表里哪几行、为什么；按钮由页面自己放（「只导入没问题的 N …」「取消导入」）。
// 供应商按模板导入（一家一项）、SKU 物料信息导入（一行一项）共用。

import type { ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Notice } from './ui';

export interface ImportProblem {
  key: string;
  /** 这一项是什么（供应商全称、物品编码与名称） */
  label: string;
  /** 在表里哪几行 */
  where: string;
  reasons: string[];
}

/** 最多列出的项数，其余写「等 N 项」由下面的明细看 */
const SHOWN = 8;

export function ImportProblems({ title, items, children, testId }: { title: string; items: ImportProblem[]; children?: ReactNode; testId: string }) {
  if (!items.length) return null;
  return (
    <Notice tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />} title={title} data-testid={testId}>
      <ul className="mt-1 space-y-1">
        {items.slice(0, SHOWN).map((p) => (
          <li key={p.key} className="[overflow-wrap:anywhere]">
            <b className="text-ink">{p.label || '（没写名称）'}</b>
            <span className="text-ink-3"> · {p.where}</span>：{p.reasons.join('；')}
          </li>
        ))}
      </ul>
      {items.length > SHOWN && <p className="mt-1 text-ink-3">等 {items.length} 项，全部见下面的明细</p>}
      {children && <div className="mt-1.5">{children}</div>}
    </Notice>
  );
}

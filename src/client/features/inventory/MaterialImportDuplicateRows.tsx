// 物料导入：表内名称、规格、品牌都一样的重复项提醒与选择保留行（默认保留最先出现的那一行，其余跳过不记为失败）。

import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { MaterialImportDuplicateGroup, MaterialImportDuplicateRow } from '@shared/inventory';
import { formatYuan } from '@shared/money';
import { Badge, Button, Notice } from '../../components/ui';

/** 顶部提醒最多列出的项数，其余在下方「表内重复项」明细里看 */
const SHOWN = 8;
/** 明细卡片每次展开的项数 */
const PAGE = 50;

export const duplicateExtraCount = (groups: readonly MaterialImportDuplicateGroup[]) => groups.reduce((n, g) => n + g.rows.length - 1, 0);

/** 写入按钮上方的醒目提醒：列出哪些商品在表里重复，说明可勾选「重复项只导入一项」继续或取消改表 */
export function DuplicateRowsNotice({ groups, hasWork }: { groups: MaterialImportDuplicateGroup[]; hasWork: boolean }) {
  if (!groups.length) return null;
  const extra = duplicateExtraCount(groups);
  return (
    <Notice
      tone="warning"
      icon={<TriangleAlert className="size-4" aria-hidden />}
      title={`表里有 ${groups.length} 项重复（名称、规格、品牌都一样，多出 ${extra} 行）`}
      data-testid="material-import-duplicate-notice"
    >
      <ul className="mt-1 space-y-1">
        {groups.slice(0, SHOWN).map((g) => {
          const skipped = g.rows.filter((r) => r.row !== g.keepRow).map((r) => `第 ${r.row} 行`);
          return (
            <li key={g.firstRow} className="[overflow-wrap:anywhere]">
              <b className="text-ink">{g.name}</b>
              <span className="text-ink-3">（{[g.specification, g.brand].filter(Boolean).join(' · ')}）</span>
              <span className="text-ink-3"> · {g.rows.map((r) => `第 ${r.row} 行`).join('、')}</span>：保留第 {g.keepRow} 行，跳过 {skipped.join('、')}
            </li>
          );
        })}
      </ul>
      {groups.length > SHOWN && <p className="mt-1 text-ink-3">等 {groups.length} 项，全部见下面的「表内重复项」明细（可逐项切换保留哪一行）</p>}
      <div className="mt-1.5">
        {hasWork
          ? '是同一样东西可勾选下方「重复项每组只导入一项」继续写入（其余重复行跳过，不记为失败）；不是同一样请「取消导入」，把规格或品牌写清楚再导。'
          : '重复项保留后没有要写入的行：请「取消导入」，改好表再导。'}
      </div>
    </Notice>
  );
}

/** 下方明细卡片：列出每组重复的全部行，支持按组切换要保留导入哪一行 */
export function DuplicateRowsList({ groups, busy, onPick }: { groups: MaterialImportDuplicateGroup[]; busy: boolean; onPick: (firstRow: number, keepRow: number) => void }) {
  const [shown, setShown] = useState(PAGE);
  if (!groups.length) return null;
  const extra = duplicateExtraCount(groups);
  return (
    <div className="space-y-3 rounded-lg border border-yuzu/50 bg-yuzu-soft/40 p-4" data-testid="material-import-duplicates">
      <div className="space-y-1">
        <p className="text-[13px] font-bold text-ink">
          表内重复项（{groups.length} 项，多出 {extra} 行）· 每组只导入选中的一行
        </p>
        <p className="text-[12.5px] leading-relaxed text-ink-2">
          默认保留表里最先出现的那一行，其余重复行跳过。如果几行的小类、参考价、报价或商品图不一样，可以在下面切换保留哪一行，切换后会自动重新核对。
        </p>
      </div>
      <ul className="max-h-[28rem] divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-md border border-line bg-card">
        {groups.slice(0, shown).map((g) => (
          <DuplicateGroupRow key={g.firstRow} g={g} busy={busy} onPick={(keepRow) => onPick(g.firstRow, keepRow)} />
        ))}
      </ul>
      {groups.length > shown && (
        <Button size="sm" variant="ghost" onClick={() => setShown(shown + PAGE)} data-testid="material-import-dup-more">
          再列 {Math.min(PAGE, groups.length - shown)} 项（共 {groups.length} 项）
        </Button>
      )}
    </div>
  );
}

function DuplicateGroupRow({ g, busy, onPick }: { g: MaterialImportDuplicateGroup; busy: boolean; onPick: (keepRow: number) => void }) {
  return (
    <li className="px-3 py-2.5" data-testid={`material-import-dup-${g.firstRow}`}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{g.name}</span>
        <span className="text-[12.5px] text-ink-3">{[g.specification, g.brand && `品牌 ${g.brand}`].filter(Boolean).join(' · ')}</span>
        <span className="text-[12.5px] text-ink-3">共 {g.rows.length} 行</span>
      </p>
      <div role="radiogroup" aria-label={`${g.name} 重复行保留哪一行`}>
        {g.rows.map((r) => (
          <DuplicateOption key={r.row} firstRow={g.firstRow} r={r} kept={g.keepRow === r.row} busy={busy} onPick={() => onPick(r.row)} />
        ))}
      </div>
    </li>
  );
}

function DuplicateOption({ firstRow, r, kept, busy, onPick }: { firstRow: number; r: MaterialImportDuplicateRow; kept: boolean; busy: boolean; onPick: () => void }) {
  const details = [r.category, r.unit, r.refPriceCents !== null ? `参考价 ${formatYuan(r.refPriceCents)}` : ''].filter(Boolean).join(' · ');
  return (
    <label className="tap relative flex min-h-9 cursor-pointer items-center gap-2 text-[13px]">
      <input
        type="radio"
        name={`material-import-dup-${firstRow}`}
        className="size-4 shrink-0 accent-pine"
        checked={kept}
        disabled={busy}
        onChange={onPick}
        data-testid={`material-import-dup-${firstRow}-${r.row}`}
      />
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 [overflow-wrap:anywhere]">
        <span className="num font-bold">保留第 {r.row} 行</span>
        {r.code && <span className="num text-[12.5px] text-ink-3">编码 {r.code}</span>}
        {details && <span className="text-[12.5px] text-ink-3">{details}</span>}
        {r.hasQuote && <Badge tone="ember">带报价</Badge>}
        {r.hasPictures && <Badge tone="lake">带商品图</Badge>}
        {kept ? <Badge tone="pine">将导入</Badge> : <Badge tone="neutral">将跳过</Badge>}
      </span>
    </label>
  );
}

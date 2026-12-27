// 物料导入：名称和规格与已有的相同、编码不同的行，逐行选是不是同一样（店主 2026-12-26「加上同名提醒」，ES51，docs/ERP_SUPPLY_1209.md 第 27 节）。
// 每行列出对上的那几样，点哪一样就是和它同一样（不新建），都不是就点「不是同一样，照建」；只对上一样的可以一次全选。

import { useState } from 'react';
import { samePickFits, type MaterialImportPreview, type MaterialImportSameMatch, type MaterialImportSameName, type MaterialImportSamePick } from '@shared/inventory';
import { Badge, Button } from '../../components/ui';

type Picks = Record<number, MaterialImportSamePick>;
/** 一次先列这么多行：几张大表合在一起导时同名的可能上千行 */
const PAGE = 50;

/** 还没选的行（选过、但列出来的那几样后来变了的也算没选） */
export const sameLeft = (list: readonly MaterialImportSameName[], picks: Picks) => list.filter((x) => !samePickFits(x.matches, picks[x.row]));

const pickOf = (x: MaterialImportSameName, same: string | null): MaterialImportSamePick => ({ row: x.row, same, seen: x.matches.map((m) => m.code) });
const withPicks = (picks: Picks, list: readonly MaterialImportSameName[], same: (x: MaterialImportSameName) => string | null): Picks => ({
  ...picks,
  ...Object.fromEntries(list.map((x) => [x.row, pickOf(x, same(x))])),
});

export function SameNames({ preview, picks, busy, onPick }: { preview: MaterialImportPreview; picks: Picks; busy: boolean; onPick: (next: Picks) => void }) {
  const [shown, setShown] = useState(PAGE);
  const list = preview.sameNames;
  const left = sameLeft(list, picks);
  const single = left.filter((x) => x.matches.length === 1);
  const gone = preview.mode === 'replace' ? '，原来那样表里没有的话会停用' : '';
  return (
    <div className="space-y-3 rounded-lg border border-yuzu/50 bg-yuzu-soft/40 p-4" data-testid="material-import-same">
      <div className="space-y-1">
        <p className="text-[13px] font-bold text-ink">
          有 {list.length} 行{preview.format === 'sku' ? '' : '编码不同，但'}名称和规格与已有的{preview.format === 'sku' ? '' : '或表里前面的'}相同，是不是同一样？
          {left.length > 0 ? `（还有 ${left.length} 行没选）` : '（都选好了，可以改）'}
        </p>
        <p className="text-[12.5px] leading-relaxed text-ink-2">
          {preview.mode === 'append'
            ? preview.format === 'sku'
              ? '同一样：不新建。原来那样还是旧编码的，换成系统编的新编码、按这一行补齐资料，库存和单据跟着它；已经是八位新编码的不改。不是同一样：另外编号新建一样，库存分开记。'
              : '同一样：这一行不新建，原来那样不改。不是同一样：照表里的编码新建一样，库存分开记。'
            : preview.format === 'sku'
              ? `同一样：不新建，把原来那样按这一行更新，库存跟着它；还是旧编码的换成系统编的新编码（表里另有一行已经对上它的，这一行就不导入）。不是同一样：另外编号新建${gone}。`
              : `同一样：不新建，把原来那样按这一行更新、改成表里的编码，库存跟着它（表里另有一行已经对上它的，这一行就不导入）。不是同一样：照建${gone}。`}
        </p>
      </div>
      {left.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {single.length > 0 && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onPick(withPicks(picks, single, (x) => x.matches[0]!.code))} data-testid="material-import-same-all">
              没选的都是同一样（{single.length} 行）
            </Button>
          )}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onPick(withPicks(picks, left, () => null))} data-testid="material-import-same-none">
            没选的都不是，照建（{left.length} 行）
          </Button>
          {single.length > 0 && single.length < left.length && <span className="self-center text-[12.5px] text-ink-3">另有 {left.length - single.length} 行对上了几样，要逐行点是哪一样</span>}
        </div>
      )}
      <ul className="max-h-[28rem] divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-md border border-line bg-card">
        {list.slice(0, shown).map((x) => (
          <SameRow key={x.row} x={x} pick={samePickFits(x.matches, picks[x.row]) ? picks[x.row] : undefined} busy={busy} onPick={(same) => onPick({ ...picks, [x.row]: pickOf(x, same) })} />
        ))}
      </ul>
      {list.length > shown && (
        <Button size="sm" variant="ghost" onClick={() => setShown(shown + PAGE)} data-testid="material-import-same-more">
          再列 {Math.min(PAGE, list.length - shown)} 行（共 {list.length} 行）
        </Button>
      )}
    </div>
  );
}

function SameRow({ x, pick, busy, onPick }: { x: MaterialImportSameName; pick: MaterialImportSamePick | undefined; busy: boolean; onPick: (same: string | null) => void }) {
  const option = (same: string | null, label: React.ReactNode, testId: string) => (
    <label key={same ?? ''} className="tap relative flex min-h-9 cursor-pointer items-center gap-2 text-[13px]">
      <input
        type="radio"
        name={`material-import-same-${x.row}`}
        className="size-4 shrink-0 accent-pine"
        checked={pick?.same === same}
        disabled={busy}
        onChange={() => onPick(same)}
        data-testid={testId}
      />
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 [overflow-wrap:anywhere]">{label}</span>
    </label>
  );
  return (
    <li className="px-3 py-2.5" data-testid={`material-import-same-${x.row}`}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
        <span className="num font-bold">第 {x.row} 行</span>
        {x.code && <span className="num text-ink-3">{x.code}</span>}
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{x.name}</span>
        <Detail specification={x.specification} unit={x.unit} />
      </p>
      <div role="radiogroup" aria-label={`第 ${x.row} 行 ${x.name} 是不是同一样`}>
        {x.matches.map((m) => option(m.code, <Match m={m} />, `material-import-same-${x.row}-${m.code}`))}
        {option(null, '不是同一样，照建', `material-import-same-${x.row}-new`)}
      </div>
    </li>
  );
}

function Match({ m }: { m: MaterialImportSameMatch }) {
  return (
    <>
      <span>和{m.existing ? '已有的' : `表里第 ${m.row} 行`}是同一样：</span>
      <span className="num text-ink-3">{m.code}</span>
      <span className="font-semibold">{m.name}</span>
      <Detail specification={m.specification} unit={m.unit} />
      {!m.active && <Badge>已停用</Badge>}
      {m.existing && m.row !== null && <Badge tone="lake">表里第 {m.row} 行也是它</Badge>}
    </>
  );
}

const Detail = ({ specification, unit }: { specification: string; unit: string }) => (
  <span className="text-[12.5px] text-ink-3">{[specification || '没写规格', unit].filter(Boolean).join(' · ')}</span>
);

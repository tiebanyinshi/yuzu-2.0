// 上传菜品表的问题就地改（SM43，店主 2026-12-15「这个很不智能……还要我退出重新弄，应该在这个弹窗里全部都弄好」）：
//   每一处问题下面直接给那一格的输入框（写法与表里一样），改完点「按改的重新核对」；只改这一次上传，选的文件不变；
//   一行不想要了点「这一行不要了」。表头、权限这类改不了的照旧列出来。

import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { DISH_SHEET_MEALS, DISH_SHEET_ROOMS, priceCellText, type DishSheetField, type DishSheetFix, type DishSheetIssue, type DishSheetPreview, type DishSheetRow } from '@shared/dish-sheet';
import { cn } from '../../lib/utils';
import { Button, Input, Options, Select } from '../../components/ui';

/** 一行还没核对的修改（格子 → 新写的） */
export type FixDraft = Omit<DishSheetFix, 'row' | 'skip'>;

/** 弹窗里给的几种输入：温度、糖度、自定义规格一起给（重名、上限的问题几格都可能要动） */
type Editor = Exclude<DishSheetField, 'temp' | 'sugar' | 'extraSpecs'> | 'water';
const editorOf = (f: DishSheetField): Editor => (f === 'temp' || f === 'sugar' || f === 'extraSpecs' ? 'water' : f);
const EDITOR_ORDER: readonly Editor[] = ['code', 'name', 'group', 'station', 'co', 'meals', 'zones', 'price', 'spec', 'water'];

/** 按行分开：能就地改的（这一行在表里、问题指着一格）和改不了的（表头、权限、整份的） */
export function splitIssues(p: DishSheetPreview): { rows: { row: DishSheetRow; issues: DishSheetIssue[] }[]; other: DishSheetIssue[] } {
  const byNo = new Map(p.rows.map((r) => [r.row, r]));
  const byRow = new Map<number, DishSheetIssue[]>();
  const other: DishSheetIssue[] = [];
  for (const i of p.issues) {
    if (i.field && byNo.has(i.row)) byRow.set(i.row, [...(byRow.get(i.row) ?? []), i]);
    else other.push(i);
  }
  return { rows: [...byRow].map(([row, issues]) => ({ row: byNo.get(row)!, issues })), other };
}

function Labeled({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={cn('flex min-w-0 flex-col gap-1 text-[12.5px] font-semibold text-ink-2', wide && 'sm:col-span-2')}>
      {label}
      {children}
    </label>
  );
}

function Chips({ label, items, testId }: { label: string; items: { key: string; label: string; on: boolean; toggle: () => void }[]; testId: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
      <span className="text-[12.5px] font-semibold text-ink-2">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5" data-testid={testId}>
        {items.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={c.on}
            onClick={c.toggle}
            className={cn(
              'tap relative flex min-h-11 items-center rounded-lg border px-3 text-[13.5px] font-semibold',
              c.on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong',
            )}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const toggled = <T,>(list: readonly T[], x: T): T[] => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

function StationSelect({ value, stations, empty, onChange, testId, label }: { value: string; stations: string[]; empty: string; onChange: (v: string) => void; testId: string; label: string }) {
  const known = value === '' || stations.includes(value);
  return (
    <Select value={known ? value : ''} onChange={(e) => onChange(e.target.value)} aria-label={label} data-testid={testId}>
      <option value="">{known ? empty : `${value}（不是现在的档口，换一个）`}</option>
      <Options of={stations} />
    </Select>
  );
}

function FieldEditor({ editor, row, draft, onDraft, preview }: { editor: Editor; row: DishSheetRow; draft: FixDraft; onDraft: (patch: FixDraft) => void; preview: DishSheetPreview }) {
  const id = (k: string) => `dish-sheet-fix-${row.row}-${k}`;
  switch (editor) {
    case 'code':
      return (
        <Labeled label="SKU 编码">
          <Input value={draft.code ?? row.code} onChange={(e) => onDraft({ code: e.target.value })} placeholder="新菜空着" maxLength={40} data-testid={id('code')} />
        </Labeled>
      );
    case 'name':
      return (
        <Labeled label="菜品名称">
          <Input value={draft.name ?? row.name} onChange={(e) => onDraft({ name: e.target.value })} maxLength={200} data-testid={id('name')} />
        </Labeled>
      );
    case 'group':
      return (
        <Labeled label="分类">
          <Input value={draft.group ?? row.group} onChange={(e) => onDraft({ group: e.target.value })} list="dish-sheet-group-list" maxLength={40} data-testid={id('group')} />
        </Labeled>
      );
    case 'station':
      return (
        <Labeled label="档口1">
          <StationSelect label="档口1" value={draft.station ?? row.station} stations={preview.stations} empty="选一个档口" onChange={(v) => onDraft({ station: v })} testId={id('station')} />
        </Labeled>
      );
    case 'co': {
      const co = draft.co ?? row.coStations;
      const set = (n: number, name: string) => {
        const next = [0, 1].map((k) => (k === n ? { name, task: co[k]?.name === name ? co[k]!.task : '' } : (co[k] ?? { name: '', task: '' })));
        onDraft({ co: next.filter((c) => c.name) });
      };
      return (
        <>
          {[0, 1].map((n) => (
            <Labeled key={n} label={`档口${n + 2}（同时出单）`}>
              <StationSelect label={`档口${n + 2}`} value={co[n]?.name ?? ''} stations={preview.stations} empty="不要" onChange={(v) => set(n, v)} testId={id(`co${n + 2}`)} />
            </Labeled>
          ))}
        </>
      );
    }
    case 'meals': {
      const meals = draft.meals ?? row.meals;
      return (
        <Chips
          label="出餐时间"
          testId={id('meals')}
          items={DISH_SHEET_MEALS.map((m) => ({ key: m.key, label: m.label, on: meals.includes(m.key), toggle: () => onDraft({ meals: toggled(meals, m.key) }) }))}
        />
      );
    }
    case 'zones': {
      const zones = draft.zones ?? row.zones;
      const rooms = draft.rooms ?? row.rooms;
      const names = [...new Set([...preview.zoneNames, ...row.zones])];
      return (
        <Chips
          label="出餐位置"
          testId={id('zones')}
          items={[
            ...names.map((z) => ({ key: z, label: preview.zoneNames.includes(z) ? z : `${z}（没有了）`, on: zones.includes(z), toggle: () => onDraft({ zones: toggled(zones, z) }) })),
            { key: '\u0000rooms', label: DISH_SHEET_ROOMS, on: rooms, toggle: () => onDraft({ rooms: !rooms }) },
          ]}
        />
      );
    }
    case 'price':
      return (
        <Labeled label="售价（元）">
          <Input
            value={draft.price ?? priceCellText(row.price)}
            onChange={(e) => onDraft({ price: e.target.value })}
            inputMode="decimal"
            placeholder="如 18 或 18.5"
            maxLength={40}
            data-testid={id('price')}
          />
        </Labeled>
      );
    case 'spec':
      return (
        <Labeled label="规格/容量">
          <Input value={draft.spec ?? row.spec ?? ''} onChange={(e) => onDraft({ spec: e.target.value })} placeholder="如 550ml，空着 = 不填" maxLength={40} data-testid={id('spec')} />
        </Labeled>
      );
    case 'water':
      return (
        <>
          <Labeled label="温度">
            <Input value={draft.temp ?? row.temp ?? ''} onChange={(e) => onDraft({ temp: e.target.value })} placeholder="正常冰/少冰/去冰，或只写 热" maxLength={400} data-testid={id('temp')} />
          </Labeled>
          <Labeled label="糖度">
            <Input value={draft.sugar ?? row.sugar ?? ''} onChange={(e) => onDraft({ sugar: e.target.value })} placeholder="正常糖/少糖/无糖，空着 = 不设" maxLength={400} data-testid={id('sugar')} />
          </Labeled>
          <Labeled label="自定义规格" wide>
            <Input
              value={draft.extraSpecs ?? row.extraSpecs ?? ''}
              onChange={(e) => onDraft({ extraSpecs: e.target.value })}
              placeholder="如 杯型（必选）：中杯/大杯+4；去奶盖/不要吸管"
              maxLength={600}
              data-testid={id('extraSpecs')}
            />
          </Labeled>
        </>
      );
  }
}

/** 问题列表：能就地改的每行下面给输入框，改不了的照旧列出来 */
export function IssueFixList({
  preview,
  drafts,
  onDraft,
  onSkip,
  onRecheck,
  busy,
}: {
  preview: DishSheetPreview;
  drafts: Record<number, FixDraft>;
  onDraft: (row: number, patch: FixDraft) => void;
  onSkip: (row: DishSheetRow) => void;
  onRecheck: () => void;
  busy: boolean;
}) {
  if (preview.issues.length === 0) return null;
  const { rows, other } = splitIssues(preview);
  const groups = [...new Set(preview.rows.map((r) => r.group).filter(Boolean))];
  const pending = Object.keys(drafts).length;
  return (
    <div className="space-y-2" data-testid="dish-sheet-issues">
      {other.length > 0 && (
        <ul className="max-h-40 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="dish-sheet-issues-other">
          {other.map((i, k) => (
            <li key={k} className="px-4 py-2 [overflow-wrap:anywhere]">
              {i.row > 0 && <span className="num font-bold">第 {i.row} 行</span>}
              {i.name && <span className="ml-2 font-semibold">{i.name}</span>}
              <span className="ml-2">{i.message}</span>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <>
          <p className="text-[12.5px] font-semibold text-ink-2">直接在这里改：改好点「按改的重新核对」。只改这一次上传，选的文件不变。</p>
          <ul className="max-h-[50dvh] divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-clay/40 bg-clay-soft/20 text-[13px]" data-testid="dish-sheet-fixes">
            {rows.map(({ row, issues }) => {
              const editors = EDITOR_ORDER.filter((e) => issues.some((i) => editorOf(i.field!) === e));
              const draft = drafts[row.row] ?? {};
              return (
                <li key={row.row} className="space-y-2 px-4 py-3 [overflow-wrap:anywhere]" data-testid={`dish-sheet-fix-${row.row}`}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="num font-bold">第 {row.row} 行</span>
                    <span className="font-semibold">{row.name || '（没写菜名）'}</span>
                    {drafts[row.row] && <span className="text-[12px] font-semibold text-yuzu-deep">改了，还没核对</span>}
                    <Button size="sm" variant="ghost" className="ml-auto min-h-11" disabled={busy} onClick={() => onSkip(row)} data-testid={`dish-sheet-skip-${row.row}`}>
                      这一行不要了
                    </Button>
                  </div>
                  <ul className="space-y-0.5 text-clay">
                    {issues.map((i, k) => (
                      <li key={k}>{i.message}</li>
                    ))}
                  </ul>
                  <fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2">
                    {editors.map((e) => (
                      <FieldEditor key={e} editor={e} row={row} draft={draft} preview={preview} onDraft={(patch) => onDraft(row.row, patch)} />
                    ))}
                  </fieldset>
                </li>
              );
            })}
          </ul>
          <datalist id="dish-sheet-group-list">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button variant="primary" className="min-h-11" icon={<RotateCcw className="size-4" />} disabled={pending === 0 || busy} loading={busy} onClick={onRecheck} data-testid="dish-sheet-recheck">
              按改的重新核对
            </Button>
            <span className="text-[12.5px] text-ink-3" data-testid="dish-sheet-pending">
              {pending > 0 ? `改了 ${pending} 行，还没核对` : '先在上面改'}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

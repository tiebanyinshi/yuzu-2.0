// 全品类价目表导入预览里的「按摩项目分类匹配核对」与「房间 → 项目与房间」实时同步预览。
// 遇到存疑项（新板块尚无对应分类、同板块内支持房型不同、或与既有项目手动分类不同）时，提醒人工核对或改选分类并确认后才可导入；
// 选好分类后实时预览将同步到「房间 → 项目与房间」面板的每一格（原有「首选」保留）。

import { useMemo, useState } from 'react';
import { MAX_ITEM_ROOM_GROUP_NAME } from '@shared/item-room-groups';
import { buildMatrixPreview, normalizeGroupName, type PriceImportRoomSyncPreview } from '@shared/price-room-sync';
import { ROOM_FIT_LABELS, type RoomFitLevel } from '@shared/room-waits';
import { cn } from '../../lib/utils';
import { Badge, Button, Input, Notice, Select } from '../../components/ui';

const CUSTOM_OPT = '__custom__';
const CELL_TONE: Record<RoomFitLevel, string> = { preferred: 'bg-pine-soft/70 font-semibold text-pine', ok: 'text-ink', no: 'bg-paper-2/70 text-ink-3' };

export function PriceImportRoomSyncPanel({
  sync,
  assignments,
  confirmed,
  onChangeAssignment,
  onConfirmItem,
  onConfirmAll,
}: {
  sync: PriceImportRoomSyncPreview;
  assignments: Readonly<Record<string, string>>;
  confirmed: ReadonlySet<string>;
  onChangeAssignment: (entryKey: string, groupName: string) => void;
  onConfirmItem: (entryKey: string) => void;
  onConfirmAll: () => void;
}) {
  const [showAllItems, setShowAllItems] = useState(false);
  const [showPanel, setShowPanel] = useState(sync.ambiguousCount > 0);
  const [customMode, setCustomMode] = useState<ReadonlySet<string>>(() => new Set());

  const pendingItems = useMemo(() => sync.items.filter((i) => i.ambiguous && !confirmed.has(i.entryKey)), [sync.items, confirmed]);
  const invalidItems = useMemo(() => sync.items.filter((i) => !normalizeGroupName(assignments[i.entryKey] ?? i.suggestedGroup)), [sync.items, assignments]);

  // 下拉可选的分类：已有分类 + 本次全部建议 / 已输入的分类名（去重）
  const groupChoices = useMemo(() => {
    const existing = new Set(sync.existingGroups);
    const extras = new Set<string>();
    for (const item of sync.items) {
      const s = normalizeGroupName(item.suggestedGroup);
      if (s && !existing.has(s)) extras.add(s);
      const picked = normalizeGroupName(assignments[item.entryKey] ?? '');
      if (picked && !existing.has(picked)) extras.add(picked);
    }
    return [...sync.existingGroups.map((name) => ({ name, isNew: false })), ...[...extras].map((name) => ({ name, isNew: true }))];
  }, [sync.existingGroups, sync.items, assignments]);

  const matrixRows = useMemo(() => buildMatrixPreview(sync.items, assignments, sync.columns, sync.existingGroups), [sync.items, assignments, sync.columns, sync.existingGroups]);
  const visibleItems = showAllItems || sync.ambiguousCount === 0 ? sync.items : sync.items.filter((i) => i.ambiguous);

  const toggleCustom = (entryKey: string, on: boolean) =>
    setCustomMode((prev) => {
      const next = new Set(prev);
      if (on) next.add(entryKey);
      else next.delete(entryKey);
      return next;
    });

  return (
    <div className="space-y-3 rounded-lg border border-line bg-paper/60 p-4" data-testid="price-room-sync-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-[14px] font-bold text-ink">按摩项目分类匹配与「房间 → 项目与房间」同步预览</h4>
          <p className="text-[12.5px] text-ink-3">切换生效后自动将按摩及助浴项目归入对应「按摩项目分类」，并按表格「支持房型」同步到「房间 → 项目与房间」可选面板（保留原有「首选」）。</p>
        </div>
        {sync.ambiguousCount === 0 && (
          <Button variant="ghost" size="sm" onClick={() => setShowPanel((v) => !v)} data-testid="price-room-sync-toggle">
            {showPanel ? '收起明细' : `查看 / 调整分类与房间预览（${sync.items.length} 项）`}
          </Button>
        )}
      </div>

      {sync.ambiguousCount === 0 ? (
        <Notice tone="success" title={`全部 ${sync.items.length} 项按摩及助浴项目已自动匹配「按摩项目分类」，可直接导入`} data-testid="price-room-sync-ok" />
      ) : pendingItems.length > 0 ? (
        <Notice
          tone="warning"
          title={`有 ${pendingItems.length} 项项目的「按摩项目分类」存疑，请核对分类并确认后再点击导入`}
          data-testid="price-room-sync-warning"
          action={
            <Button size="sm" variant="primary" disabled={invalidItems.length > 0} onClick={onConfirmAll} data-testid="price-room-sync-confirm-all">
              按当前选择全部确认（{pendingItems.length} 项）
            </Button>
          }
        >
          <p className="text-[12.5px]">同板块内支持房型不一致、或表格板块在现有分类中找不到时，建议拆成独立分类或改归已有分类，以免在「房间 → 项目与房间」混在同一行。</p>
        </Notice>
      ) : (
        <Notice tone="success" title={`存疑的 ${sync.ambiguousCount} 项分类已全部确认，现在可以点击「导入成草稿」`} data-testid="price-room-sync-confirmed" />
      )}

      {invalidItems.length > 0 && <Notice tone="error" title={`有 ${invalidItems.length} 项的新分类名称未填写，请先补填分类名`} />}

      {(showPanel || sync.ambiguousCount > 0) && (
        <>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-ink-2">
                {showAllItems || sync.ambiguousCount === 0 ? `全部按摩及助浴项目（${sync.items.length} 项）` : `存疑待核对项目（${sync.ambiguousCount} 项）`}
              </span>
              {sync.ambiguousCount > 0 && sync.ambiguousCount < sync.items.length && (
                <Button variant="ghost" size="sm" onClick={() => setShowAllItems((v) => !v)} data-testid="price-room-sync-show-all">
                  {showAllItems ? `只看存疑（${sync.ambiguousCount} 项）` : `展开全部 ${sync.items.length} 项（含已自动匹配）`}
                </Button>
              )}
            </div>

            <ul className="max-h-80 divide-y divide-line/70 overflow-y-auto rounded-lg border border-line bg-card text-[12.5px]" data-testid="price-room-sync-items">
              {visibleItems.map((item) => {
                const value = assignments[item.entryKey] ?? item.suggestedGroup;
                const isConfirmed = !item.ambiguous || confirmed.has(item.entryKey);
                const isCustom = customMode.has(item.entryKey);
                const inChoices = groupChoices.some((c) => c.name === value);
                return (
                  <li key={item.entryKey} className="flex flex-wrap items-center gap-2 px-3 py-2" data-testid={`price-sync-item-${item.name}`}>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-ink">{item.name}</span>
                        <Badge tone="neutral">表格板块 · {item.section}</Badge>
                        <Badge tone="neutral">{item.scopeLabel}</Badge>
                        {item.ambiguous && <Badge tone={isConfirmed ? 'pine' : 'ember'}>{isConfirmed ? '已确认' : '存疑'}</Badge>}
                      </div>
                      {item.reason && <p className="text-[12px] text-ink-3">{item.reason}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Select
                        fullWidth={false}
                        className="h-8 min-w-36 text-[12.5px]"
                        aria-label={`「${item.name}」的按摩项目分类`}
                        value={isCustom || !inChoices ? CUSTOM_OPT : value}
                        onChange={(e) => {
                          if (e.target.value === CUSTOM_OPT) {
                            toggleCustom(item.entryKey, true);
                          } else {
                            toggleCustom(item.entryKey, false);
                            onChangeAssignment(item.entryKey, e.target.value);
                          }
                        }}
                        data-testid={`price-sync-select-${item.name}`}
                      >
                        {groupChoices.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.isNew ? `${c.name}（新建）` : c.name}
                          </option>
                        ))}
                        <option value={CUSTOM_OPT}>+ 输入新分类名…</option>
                      </Select>
                      {(isCustom || !inChoices) && (
                        <Input
                          className="h-8 w-36 text-[12.5px]"
                          maxLength={MAX_ITEM_ROOM_GROUP_NAME}
                          placeholder="输入新分类名"
                          value={value}
                          onChange={(e) => onChangeAssignment(item.entryKey, e.target.value)}
                          data-testid={`price-sync-custom-${item.name}`}
                        />
                      )}
                      {item.ambiguous && !isConfirmed && (
                        <Button size="sm" variant="secondary" disabled={!normalizeGroupName(value)} onClick={() => onConfirmItem(item.entryKey)} data-testid={`price-sync-confirm-${item.name}`}>
                          确认
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          {sync.columns.length > 0 && matrixRows.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[12.5px] font-semibold text-ink-2">切换生效后将同步到「房间 → 项目与房间」面板预览（随上方分类选择实时变化）：</p>
              <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-line bg-card" role="table" aria-label="房间项目矩阵同步预览" data-testid="price-room-matrix-preview">
                <div className="grid min-w-max" style={{ gridTemplateColumns: `minmax(9rem, 13rem) repeat(${sync.columns.length}, minmax(6.5rem, 1fr))` }} role="row">
                  <span className="sticky left-0 z-10 bg-paper-2 px-3 py-1.5 text-[12px] font-semibold text-ink-2" role="columnheader">
                    按摩项目分类 \ 房间类型
                  </span>
                  {sync.columns.map((col) => (
                    <span key={col.key} className="border-l border-line bg-paper-2 px-2 py-1.5 text-[12px] font-semibold text-ink-2" role="columnheader">
                      {col.name}
                    </span>
                  ))}
                </div>
                {matrixRows.map((row) => (
                  <div
                    key={row.groupName}
                    className="grid min-w-max items-center border-t border-line text-[12px]"
                    style={{ gridTemplateColumns: `minmax(9rem, 13rem) repeat(${sync.columns.length}, minmax(6.5rem, 1fr))` }}
                    role="row"
                    data-testid={`price-matrix-preview-${row.groupName}`}
                  >
                    <span className="sticky left-0 z-10 flex flex-wrap items-center gap-1 bg-card px-3 py-1.5 font-semibold text-ink" role="rowheader">
                      <span>{row.groupName}</span>
                      {row.isNew && <Badge tone="ember">新建</Badge>}
                      <span className="text-[12px] font-normal text-ink-3">{row.itemCount} 项</span>
                      {row.hasMixedScope && <Badge tone="yuzu">含单项例外</Badge>}
                    </span>
                    {row.cells.map((cell) => (
                      <span key={cell.columnKey} className={cn('border-l border-line px-2 py-1.5 text-center', CELL_TONE[cell.level])} role="cell">
                        {cell.level === 'preferred' ? '首选（保留）' : ROOM_FIT_LABELS[cell.level]}
                        {cell.mixed ? ' · 部分' : ''}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

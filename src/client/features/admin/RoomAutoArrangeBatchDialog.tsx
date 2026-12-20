/**
 * 后台「房间 → 价格表 / 规则」批量设置自动排房（店主 2026-12-19）：
 * 默认所有房间参与自动排房，除非在此（或单间设置 / 价格表导入）勾选「不参加自动排房」。
 * 按房间类型（大类）→ 房型 → 单间三层批量勾选，支持一键「全部纳入自动排房」与按大类/房型整组切换，
 * 提交走既有 PUT /api/admin/room-center-rules（仅改 autoExcluded，带规则锁与审计日志）。
 */
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { DEPARTMENT_NAMES, MAX_AUTO_EXCLUDED, type RoomCenterRules } from '@shared/room-center-rules';
import type { RoomPriceRoomView, RoomPriceRowView, RoomPriceTableView } from '@shared/room-groups';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Notice, Skeleton } from '../../components/ui';
import { ROOM_PRICE_TABLE_KEY } from './RoomPriceTableCard';

const RULES_KEY = ['admin', 'room-center-rules'] as const;
const LARGE_ROW_THRESHOLD = 20;

type StatusFilter = 'all' | 'excluded' | 'included';

interface BatchGroup {
  key: string;
  groupId: number | null;
  name: string;
  department: string | null;
  rows: RoomPriceRowView[];
  spaceIds: number[];
}

function toBatchGroups(table: RoomPriceTableView): BatchGroup[] {
  const list: BatchGroup[] = table.groups
    .map((g) => {
      const rows = g.rows.filter((r) => r.rooms.length > 0);
      return {
        key: `g-${g.id}`,
        groupId: g.id,
        name: g.name,
        department: g.department ? DEPARTMENT_NAMES[g.department] : null,
        rows,
        spaceIds: rows.flatMap((r) => r.rooms.map((x) => x.spaceId)),
      };
    })
    .filter((g) => g.spaceIds.length > 0);
  const ungroupedRows = table.ungrouped.filter((r) => r.rooms.length > 0);
  if (ungroupedRows.length > 0) {
    list.push({
      key: 'g-ungrouped',
      groupId: null,
      name: '还没归组的房型',
      department: null,
      rows: ungroupedRows,
      spaceIds: ungroupedRows.flatMap((r) => r.rooms.map((x) => x.spaceId)),
    });
  }
  return list;
}

const roomText = (r: RoomPriceRoomView) => (r.displayName ? `${r.displayName}（${r.code}）` : r.code);

export function RoomAutoArrangeBatchDialog({
  onClose,
  initialGroupId = null,
}: {
  onClose: () => void;
  /** 从价格表某个房间类型组头点开时优先聚焦该组 */
  initialGroupId?: number | null;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const tableQ = useQuery({ queryKey: ROOM_PRICE_TABLE_KEY, queryFn: () => api.get<RoomPriceTableView>('/api/admin/room-price-table') });
  const rulesQ = useQuery({ queryKey: RULES_KEY, queryFn: () => api.get<RoomCenterRules>('/api/admin/room-center-rules') });

  const groups = useMemo(() => (tableQ.data ? toBatchGroups(tableQ.data) : []), [tableQ.data]);
  const allSpaceIds = useMemo(() => new Set(groups.flatMap((g) => g.spaceIds)), [groups]);
  const initialExcluded = useMemo(() => {
    const raw = rulesQ.data?.autoExcluded ?? [];
    return new Set(raw.filter((id) => allSpaceIds.has(id)));
  }, [rulesQ.data, allSpaceIds]);

  const [draft, setDraft] = useState<Set<number> | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [expandedRows, setExpandedRows] = useState<Set<number>>(() => new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = !!tableQ.data && !!rulesQ.data;
  const selected = draft ?? initialExcluded;

  const setMany = (ids: readonly number[], excluded: boolean) => {
    setError(null);
    setDraft((prev) => {
      const next = new Set(prev ?? initialExcluded);
      for (const id of ids) {
        if (excluded) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const toggleOne = (id: number) => {
    setError(null);
    setDraft((prev) => {
      const next = new Set(prev ?? initialExcluded);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const includeAll = () => {
    setError(null);
    setDraft(new Set());
  };

  const changedCount = useMemo(() => {
    let diff = 0;
    for (const id of allSpaceIds) {
      if (selected.has(id) !== initialExcluded.has(id)) diff += 1;
    }
    return diff;
  }, [allSpaceIds, selected, initialExcluded]);

  const rawRuleStaleCount = useMemo(() => (rulesQ.data?.autoExcluded ?? []).filter((id) => !allSpaceIds.has(id)).length, [rulesQ.data, allSpaceIds]);
  const canSave = ready && !busy && selected.size <= MAX_AUTO_EXCLUDED && (changedCount > 0 || rawRuleStaleCount > 0);

  const kw = query.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    const ordered = initialGroupId === null ? groups : [...groups.filter((g) => g.groupId === initialGroupId), ...groups.filter((g) => g.groupId !== initialGroupId)];
    return ordered
      .map((g) => {
        const groupMatch = !!kw && g.name.toLowerCase().includes(kw);
        const rows = g.rows
          .map((row) => {
            const rowMatch = groupMatch || (!!kw && row.name.toLowerCase().includes(kw));
            const rooms = row.rooms.filter((rm) => {
              if (filter === 'excluded' && !selected.has(rm.spaceId)) return false;
              if (filter === 'included' && selected.has(rm.spaceId)) return false;
              if (!kw || rowMatch) return true;
              return rm.code.toLowerCase().includes(kw) || rm.displayName.toLowerCase().includes(kw);
            });
            return { row, rooms };
          })
          .filter((x) => x.rooms.length > 0);
        return { ...g, filteredRows: rows };
      })
      .filter((g) => g.filteredRows.length > 0);
  }, [groups, initialGroupId, kw, filter, selected]);

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    const nextList = [...selected].sort((a, b) => a - b);
    try {
      const saved = await api.put<RoomCenterRules>('/api/admin/room-center-rules', { autoExcluded: nextList });
      qc.setQueryData(RULES_KEY, saved);
      await Promise.all([qc.invalidateQueries({ queryKey: ROOM_PRICE_TABLE_KEY }), qc.invalidateQueries({ queryKey: ['room-center'] })]);
      toast({
        tone: 'success',
        title: saved.autoExcluded.length === 0 ? '已全部纳入自动排房' : `已保存：${allSpaceIds.size - saved.autoExcluded.length} 间参与自动排房，${saved.autoExcluded.length} 间不参加`,
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const totalRooms = allSpaceIds.size;
  const excludedCount = selected.size;
  const includedCount = totalRooms - excludedCount;

  const isRowExpanded = (row: RoomPriceRowView) => expandedRows.has(row.categoryId) || row.rooms.length <= LARGE_ROW_THRESHOLD || !!kw;
  const toggleRowExpand = (categoryId: number) =>
    setExpandedRows((s) => {
      const next = new Set(s);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  const toggleGroupCollapse = (key: string) =>
    setCollapsedGroups((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-4xl"
      title="批量设置自动排房"
      description="默认所有房间都参与自动排房；勾选表示「不参加自动排房」（自动排房与排队自动留房会跳过，手动敲房号照常可选）。"
      footer={
        <>
          <Button onClick={onClose} disabled={busy} data-testid="auto-batch-cancel">
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!canSave} onClick={() => void save()} data-testid="auto-batch-save">
            {changedCount > 0 ? `保存（变更 ${changedCount} 间）` : rawRuleStaleCount > 0 ? '保存并清理停用残留' : '保存'}
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="space-y-3" data-testid="auto-batch-dialog">
        {(tableQ.isError || rulesQ.isError) && <Notice tone="error">房间或规则数据没取回来，请关闭重试。</Notice>}
        {!ready && !tableQ.isError && !rulesQ.isError && <Skeleton className="h-56" />}
        {ready && (
          <>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-paper-2 px-3 py-2 text-[13px]">
              <span className="font-semibold text-ink" data-testid="auto-batch-summary">
                共 <span className="num">{totalRooms}</span> 间 · 参与自动排房 <span className="num text-pine">{includedCount}</span> 间 · 不参加{' '}
                <span className={cn('num', excludedCount > 0 ? 'text-yuzu-deep' : 'text-ink-3')}>{excludedCount}</span> 间
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="secondary" disabled={excludedCount === 0 || busy} onClick={includeAll} data-testid="auto-batch-include-all">
                  全部纳入自动排房
                </Button>
              </div>
            </div>

            {excludedCount > MAX_AUTO_EXCLUDED && (
              <Notice tone="error">
                不参加自动排房的房间最多 {MAX_AUTO_EXCLUDED} 间，当前已勾选 {excludedCount} 间，请取消部分勾选。
              </Notice>
            )}
            {error && (
              <Notice tone="error" data-testid="auto-batch-error">
                {error}
              </Notice>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜房间类型、房型或房号（如 休息沙发、F301）"
                aria-label="搜索房间"
                className="min-w-52 flex-1"
                data-testid="auto-batch-search"
              />
              <div className="flex items-center gap-1" role="group" aria-label="按自动排房状态筛">
                {(
                  [
                    ['all', '全部'],
                    ['excluded', `不参加（${excludedCount}）`],
                    ['included', `参与中（${includedCount}）`],
                  ] as const
                ).map(([k, label]) => (
                  <Button key={k} size="sm" variant={filter === k ? 'primary' : 'ghost'} onClick={() => setFilter(k)} data-testid={`auto-batch-filter-${k}`}>
                    {label}
                  </Button>
                ))}
              </div>
            </div>

            {visibleGroups.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">没有对得上的房间</p>
            ) : (
              <div className="max-h-[52dvh] space-y-2.5 overflow-y-auto pr-1">
                {visibleGroups.map((g) => {
                  const groupExcluded = g.spaceIds.filter((id) => selected.has(id)).length;
                  const allGroupExcluded = g.spaceIds.length > 0 && groupExcluded === g.spaceIds.length;
                  const someGroupExcluded = groupExcluded > 0 && !allGroupExcluded;
                  const collapsed = !kw && collapsedGroups.has(g.key);
                  return (
                    <section key={g.key} className="rounded-lg border border-line bg-card" data-testid={`auto-batch-group-${g.name}`}>
                      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-paper-2 px-3 py-2">
                        <button
                          type="button"
                          onClick={() => toggleGroupCollapse(g.key)}
                          aria-expanded={!collapsed}
                          aria-label={`${collapsed ? '展开' : '收起'}${g.name}`}
                          className="tap relative inline-flex size-6 items-center justify-center rounded text-ink-3 hover:bg-paper hover:text-ink"
                        >
                          {collapsed ? <ChevronRight className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
                        </button>
                        <label className="flex cursor-pointer items-center gap-2 text-[14px] font-bold text-ink select-none">
                          <input
                            type="checkbox"
                            ref={(el) => {
                              if (el) el.indeterminate = someGroupExcluded;
                            }}
                            className="size-4 accent-[var(--color-pine)]"
                            checked={allGroupExcluded}
                            onChange={(e) => setMany(g.spaceIds, e.target.checked)}
                            data-testid={`auto-batch-group-check-${g.name}`}
                          />
                          {g.name}
                        </label>
                        {g.department && <Badge tone="neutral">{g.department}</Badge>}
                        <span className="num text-[12px] text-ink-3">
                          不参加 {groupExcluded} / 共 {g.spaceIds.length} 间
                        </span>
                        <div className="ml-auto flex items-center gap-1">
                          <Button size="sm" variant="ghost" disabled={groupExcluded === 0} onClick={() => setMany(g.spaceIds, false)} data-testid={`auto-batch-group-include-${g.name}`}>
                            全参加
                          </Button>
                          <Button size="sm" variant="ghost" disabled={allGroupExcluded} onClick={() => setMany(g.spaceIds, true)} data-testid={`auto-batch-group-exclude-${g.name}`}>
                            全不参加
                          </Button>
                        </div>
                      </div>
                      {!collapsed && (
                        <div className="divide-y divide-line">
                          {g.filteredRows.map(({ row, rooms }) => {
                            const rowIds = row.rooms.map((x) => x.spaceId);
                            const rowExcluded = rowIds.filter((id) => selected.has(id)).length;
                            const allRowExcluded = rowIds.length > 0 && rowExcluded === rowIds.length;
                            const someRowExcluded = rowExcluded > 0 && !allRowExcluded;
                            const showRooms = isRowExpanded(row);
                            return (
                              <div key={row.categoryId} className="space-y-2 px-3 py-2.5" data-testid={`auto-batch-row-${row.name}`}>
                                <div className="flex flex-wrap items-center gap-2">
                                  <label className="flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink select-none">
                                    <input
                                      type="checkbox"
                                      ref={(el) => {
                                        if (el) el.indeterminate = someRowExcluded;
                                      }}
                                      className="size-4 accent-[var(--color-pine)]"
                                      checked={allRowExcluded}
                                      onChange={(e) => setMany(rowIds, e.target.checked)}
                                      data-testid={`auto-batch-row-check-${row.name}`}
                                    />
                                    {row.name}
                                  </label>
                                  <span className="num text-[12px] text-ink-3">
                                    不参加 {rowExcluded} / 共 {rowIds.length} 间
                                  </span>
                                  {row.rooms.length > LARGE_ROW_THRESHOLD && !kw && (
                                    <Button size="sm" variant="quiet" onClick={() => toggleRowExpand(row.categoryId)} data-testid={`auto-batch-row-toggle-${row.name}`}>
                                      {showRooms ? '收起房号' : `展开逐间选（${rooms.length} 间）`}
                                    </Button>
                                  )}
                                </div>
                                {showRooms && (
                                  <div className="flex flex-wrap gap-1.5 pl-6">
                                    {rooms.map((rm) => {
                                      const ex = selected.has(rm.spaceId);
                                      return (
                                        <button
                                          key={rm.spaceId}
                                          type="button"
                                          aria-pressed={ex}
                                          onClick={() => toggleOne(rm.spaceId)}
                                          className={cn(
                                            'tap relative rounded-md border px-2 py-1 text-[12.5px] tabular-nums transition-colors',
                                            ex ? 'border-yuzu bg-yuzu-soft font-semibold text-yuzu-deep' : 'border-line bg-paper text-ink-2 hover:border-pine',
                                          )}
                                          title={ex ? '已勾选：不参加自动排房；点击恢复参加' : '参与自动排房；点击设为不参加'}
                                          data-testid={`auto-batch-room-${rm.code}`}
                                        >
                                          {roomText(rm)}
                                          {ex && <span className="ml-1 text-[12px]">不排</span>}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      </fieldset>
    </Dialog>
  );
}

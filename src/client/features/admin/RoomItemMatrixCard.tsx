// 后台「房间 → 项目与房间」（店主 2026-12-31 MC2/MC4 统一收口，docs/MASSAGE_CATEGORY_UNIFICATION.md）：
//   · 排房唯一闸门：横着是房间类型（技师房、休息大厅、按小时收的足浴包房、轰趴房），竖着是「项目分类」中 venue_scope = 'room' 的房厅分类（按唯一 ID 关联）；
//   · 浴区分类（泡池助浴、浴区护理）不进此表；去掉「不限 / 照价目表」隐式状态，每列每格显式为「首选 / 能做 / 不能做」（新分类、新房型默认「不能做」）；
//   · 点开任一分类行，仍可为单个项目显式设置房间例外（「单独设」）。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import type { RoomPriceTableView } from '@shared/room-groups';
import type { RoomCategoriesAdmin, RoomCategory } from '@shared/room-center';
import { itemColumnKind, pickedRooms, ROOM_FIT_LABELS, suggestedItemCategories, type ItemRooms, type RoomFitLevel } from '@shared/room-waits';
import type { Catalog, ServiceItem } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { qk, useCatalog } from '../../lib/queries';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { invalidateDomain } from '../../lib/queryDomains';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { ItemRoomsPicker, roomOptionsError, useItemRoomOptions } from './ItemRoomsPicker';
import { useItemRoomGroups } from './ItemRoomGroupsPane';
import { hostsItems } from './roomItemCategories';
import { useSaving } from './useSaving';
import { optionList } from './formParts';

const KEY = ['admin', 'room-categories'] as const;
const TABLE_KEY = ['admin', 'room-price-table'] as const;

/** 表里的一列：一个房间类型（组里能做项目的房型一起）；还没归组的旧房型一个一列 */
interface TypeColumn {
  key: string;
  name: string;
  ids: number[];
  businessTypes: string[];
  source: string;
  kind: 'normal' | 'party';
  problem: string | null;
}
const LEVELS: RoomFitLevel[] = ['preferred', 'ok', 'no'];
const LEVEL_TONE: Record<RoomFitLevel, string> = { preferred: 'border-pine bg-pine-soft text-pine', ok: 'text-ink', no: 'bg-paper-2 text-ink-3' };

/** MC4：每列显式落定允许的唯一分类 ID 与首选唯一分类 ID（无「不限 / 照价目表」隐式状态） */
interface Column {
  allowedIds: number[];
  preferredIds: number[];
}

const savedColumn = (d: RoomCategoriesAdmin, id: number): Column => ({
  allowedIds: d.itemCategoryIds?.[String(id)] ?? [],
  preferredIds: d.itemPreferredIds?.[String(id)] ?? [],
});
const levelOf = (c: Column, groupId: number): RoomFitLevel => (c.preferredIds.includes(groupId) ? 'preferred' : c.allowedIds.includes(groupId) ? 'ok' : 'no');
const sameIds = (a: readonly number[], b: readonly number[]) => [...a].sort((x, y) => x - y).join(',') === [...b].sort((x, y) => x - y).join(',');
const sameColumn = (a: Column, b: Column) => sameIds(a.allowedIds, b.allowedIds) && sameIds(a.preferredIds, b.preferredIds);

/** 改一格：首选一定同时在 allowedIds 中；设为不能做则同时移出 allowedIds 与 preferredIds */
function setLevel(c: Column, groupId: number, level: RoomFitLevel): Column {
  const without = (list: number[]) => list.filter((x) => x !== groupId);
  if (level === 'no') return { allowedIds: without(c.allowedIds), preferredIds: without(c.preferredIds) };
  const allowedIds = c.allowedIds.includes(groupId) ? c.allowedIds : [...c.allowedIds, groupId];
  return { allowedIds, preferredIds: level === 'preferred' ? [...without(c.preferredIds), groupId] : without(c.preferredIds) };
}

/** 单个项目在这一列：自己配了房间的照项目的（整类、部分房间、不在里面），没配的跟分类 */
function itemCell(item: ServiceItem, type: TypeColumn, rooms: ItemRooms & { spacesOfType: number[] }): string {
  if (item.roomCategoryIds.length === 0 && item.roomSpaceIds.length === 0) return '跟分类';
  if (type.ids.every((id) => item.roomCategoryIds.includes(id))) return '能做';
  const some = rooms.spacesOfType.filter((id) => item.roomSpaceIds.includes(id)).length;
  return some > 0 ? `能做 ${some} 间` : '不能做';
}

export function RoomItemMatrixCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const editable = can('settings.manage');
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<RoomCategoriesAdmin>('/api/admin/room-categories') });
  const table = useQuery({ queryKey: TABLE_KEY, queryFn: () => api.get<RoomPriceTableView>('/api/admin/room-price-table') });
  const catalog = useCatalog(true);
  const priceItems = useItemRoomGroups().data;
  const [edits, setEdits] = useState<Record<string, Column>>({});
  const [open, setOpen] = useState<number | null>(null);
  const [itemDialog, setItemDialog] = useState<ServiceItem | null>(null);
  const { busy, error, setError, run } = useSaving();
  const [hint, setHint] = useState<string | null>(null);
  const d = q.data;
  const types = useMemo((): TypeColumn[] => {
    if (!d) return [];
    const active = d.categories.filter((c) => c.active);
    const byId = new Map(active.map((c) => [c.id, c]));
    const typesOf = (id: number) => [...new Set([...(byId.get(id)?.businessTypes ?? []), ...d.spaces.filter((s) => s.categoryId === id).map((s) => s.businessType)])];
    const kindOf = (c: RoomCategory) => itemColumnKind(c.source, typesOf(c.id));
    const column = (key: string, name: string, cats: RoomCategory[], problem: string | null): TypeColumn => ({
      key,
      name,
      ids: cats.map((c) => c.id),
      businessTypes: [...new Set(cats.flatMap((c) => typesOf(c.id)))],
      source: cats[0]!.source,
      kind: cats.some((c) => kindOf(c) === 'normal') ? 'normal' : 'party',
      problem,
    });
    const out: TypeColumn[] = [];
    const used = new Set<number>();
    for (const g of table.data?.groups ?? []) {
      const cats = g.rows.map((r) => byId.get(r.categoryId)).filter((c) => c !== undefined);
      cats.forEach((c) => used.add(c.id));
      const hosts = cats.filter((c) => hostsItems(c));
      const pick = hosts.length ? hosts : g.dispatchTechnician ? cats : cats.filter((c) => kindOf(c) !== null);
      if (pick.length) out.push(column(`g${g.id}`, g.name, pick, hosts.length ? null : (g.businessTypeProblem ?? null)));
    }
    for (const c of active) if (!used.has(c.id) && kindOf(c) !== null) out.push(column(`c${c.id}`, c.name, [c], null));
    return out;
  }, [d, table.data]);
  // MC2 / MC4：仅列出 venue_scope = 'room' 的唯一项目分类（按 sort_order）
  const groupRows = useMemo(() => d?.itemRoomGroups ?? [], [d]);
  const items = useMemo(() => {
    const listed = priceItems?.priceList ? new Set(priceItems.items.map((i) => i.id)) : null;
    return (catalog.data?.items ?? []).filter((i) => i.active && i.technicianRequired && (listed === null || listed.has(i.id)));
  }, [catalog.data, priceItems]);
  const outside = priceItems?.priceList ? priceItems.outside.length : 0;
  if (q.isError) return <Notice tone="error" title={errorMessage(q.error)} />;
  if (!d) return <Skeleton className="h-64" />;
  const savedOf = (t: TypeColumn) => savedColumn(d, t.ids[0]!);
  const mixed = (t: TypeColumn) => t.ids.some((id) => !sameColumn(savedColumn(d, id), savedOf(t)));
  const col = (t: TypeColumn) => edits[t.key] ?? savedOf(t);
  const changed = types.filter((t) => edits[t.key] && (mixed(t) || !sameColumn(edits[t.key]!, savedOf(t))));
  const change = (t: TypeColumn, next: Column) => {
    setEdits((e) => ({ ...e, [t.key]: next }));
    setError(null);
  };
  const suggest = () => {
    let n = 0;
    const next = { ...edits };
    const idByName = new Map(groupRows.map((g) => [g.name, g.id]));
    const names = groupRows.map((g) => g.name);
    for (const t of types) {
      if (col(t).allowedIds.length > 0 || col(t).preferredIds.length > 0) continue;
      const s = suggestedItemCategories({ ...t, source: t.source === 'party' ? 'service' : t.source }, names);
      if (!s || s.length === 0) continue;
      const ids = s.map((name) => idByName.get(name)).filter((id): id is number => id !== undefined);
      if (!ids.length) continue;
      next[t.key] = { allowedIds: ids, preferredIds: [] };
      n += 1;
    }
    setEdits(next);
    setHint(n ? `照房型名称给 ${n} 个空白房型填好了能做的项目分类，核对一下再保存` : '没有空白房型或没有按名称自动对上的分类，请按需手动勾选');
  };
  const save = async () => {
    const sent = new Map(changed.map((t) => [t.key, col(t)]));
    await run(async () => {
      const body = {
        types: changed.flatMap((t) =>
          t.ids.map((categoryId) => ({
            categoryId,
            categoryIds: col(t).allowedIds,
            preferredIds: col(t).preferredIds,
          })),
        ),
      };
      const next = await api.put<RoomCategoriesAdmin>('/api/admin/room-item-matrix', body);
      qc.setQueryData(KEY, next);
      void invalidateDomain(qc, 'prices', { keep: KEY });
      setEdits((e) => Object.fromEntries(Object.entries(e).filter(([k, c]) => sent.get(k) !== c)));
      setHint(null);
      toast({ tone: 'success', title: `项目与房间已保存（${sent.size} 列）` });
    });
  };
  const spacesOf = (t: TypeColumn) => d.spaces.filter((s) => s.categoryId !== null && t.ids.includes(s.categoryId)).map((s) => s.spaceId);
  const grid = { gridTemplateColumns: `minmax(9rem, 12rem) repeat(${types.length}, minmax(7.5rem, 1fr))` };
  return (
    <Card className="space-y-4 p-5" data-testid="room-item-matrix">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle className="flex-1">项目与房间</SectionTitle>
        {editable && (
          <>
            <Button variant="ghost" size="sm" onClick={suggest} disabled={busy} data-testid="rim-suggest">
              空白列按房型名称填好
            </Button>
            <Button size="sm" loading={busy} disabled={changed.length === 0} onClick={() => void save()} data-testid="rim-save">
              保存{changed.length ? `（${changed.length} 列）` : ''}
            </Button>
          </>
        )}
      </div>
      <p className="text-[13px] text-ink-2">
        排房规则唯一以本表为准：每格明确设为「首选 / 能做 / 不能做」，新增房型或新项目分类默认「不能做」。前台先选房间只列能做的项目，先选项目只列能做的房间且首选排前面，自动排房优先排首选房型。
        仅对之后新安排的生效，已在做的不动。项目分类的新增、改名与排序在「价目与套餐 → 项目分类」维护，改名后本表自动同步。
        {!editable && '修改需要「系统设置」权限。'}
      </p>
      {outside > 0 && <Notice tone="info" title={`还有 ${outside} 个在用的技师项目不在全品类价目表里，这里不列：在「价目与套餐 → 项目分类」最下面停用`} data-testid="rim-outside" />}
      {hint && <Notice tone="info" title={hint} />}
      {error && <Notice tone="error" title={error} data-testid="rim-error" />}
      {types.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有技师服务的房型、休息大厅：先在「价格表」里建好。</p>
      ) : groupRows.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有「房厅可排房」的项目分类：先在「价目与套餐 → 项目分类」里建好分类。</p>
      ) : (
        <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-line" role="table" aria-label="项目与房间">
          <div className="grid min-w-max" style={grid} role="row">
            <span className="sticky left-0 z-10 bg-paper-2 px-3 py-2 text-[12.5px] font-semibold text-ink-2" role="columnheader">
              项目分类 \ 房间类型
            </span>
            {types.map((t) => (
              <span key={t.key} className="space-y-1 border-l border-line bg-paper-2 px-2 py-2 text-[12.5px] font-semibold" role="columnheader" data-testid={`rim-col-${t.name}`}>
                <span className="block truncate" title={t.ids.length > 1 ? `${t.ids.length} 个房型一起` : undefined}>
                  {t.name}
                </span>
                {mixed(t) && !edits[t.key] && <Badge tone="yuzu">组里不一样</Badge>}
                {t.problem && (
                  <span className="block" title={t.problem}>
                    <Badge tone="ember" data-testid={`rim-col-problem-${t.name}`}>
                      开不了房
                    </Badge>
                  </span>
                )}
              </span>
            ))}
          </div>
          {groupRows.map((g) => {
            const mine = items.filter((i) => i.roomGroupId === g.id);
            const expanded = open === g.id;
            return (
              <div key={g.id} className="border-t border-line" data-testid={`rim-row-${g.name}`}>
                <div className="grid min-w-max items-center" style={grid} role="row">
                  <span className="sticky left-0 z-10 bg-paper px-2 py-1.5" role="rowheader">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      disabled={mine.length === 0}
                      onClick={() => setOpen(expanded ? null : g.id)}
                      className="tap relative flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-[13.5px] font-semibold disabled:cursor-default"
                      data-testid={`rim-expand-${g.name}`}
                    >
                      <ChevronRight className={cn('size-4 shrink-0 text-ink-3 transition-transform', expanded && 'rotate-90', mine.length === 0 && 'invisible')} />
                      <span className="truncate">{g.name}</span>
                      <span className="ml-auto shrink-0 text-[12px] font-normal text-ink-3">{mine.length ? `${mine.length} 个` : '没有在用的'}</span>
                    </button>
                  </span>
                  {types.map((t) => {
                    const level = levelOf(col(t), g.id);
                    return (
                      <span key={t.key} className="border-l border-line px-1.5 py-1" role="cell">
                        <Select
                          aria-label={`${t.name} · ${g.name}`}
                          value={level}
                          disabled={!editable || busy}
                          onChange={(e) => change(t, setLevel(col(t), g.id, e.target.value as RoomFitLevel))}
                          className={cn('h-9 text-[13px]', LEVEL_TONE[level])}
                          data-testid={`rim-cell-${t.name}-${g.name}`}
                        >
                          {optionList(LEVELS, (l) => [l, ROOM_FIT_LABELS[l]])}
                        </Select>
                      </span>
                    );
                  })}
                </div>
                {expanded &&
                  mine.map((item) => (
                    <div key={item.id} className="grid min-w-max items-center border-t border-dashed border-line bg-paper-2/50" style={grid} role="row" data-testid={`rim-item-${item.name}`}>
                      <span className="sticky left-0 z-10 flex items-center gap-1 bg-paper-2 py-1.5 pr-2 pl-8 text-[13px]" role="rowheader">
                        <span className="truncate">{item.name}</span>
                        {can('catalog.manage') && (
                          <button
                            type="button"
                            className="tap relative ml-auto shrink-0 text-[12px] text-pine underline-offset-2 hover:underline"
                            onClick={() => setItemDialog(item)}
                            data-testid={`rim-item-edit-${item.name}`}
                          >
                            单独设
                          </button>
                        )}
                      </span>
                      {types.map((t) => {
                        const text = itemCell(item, t, { ...item, spacesOfType: spacesOf(t) });
                        return (
                          <span key={t.key} className={cn('border-l border-line px-3 py-1.5 text-[12.5px]', text === '跟分类' ? 'text-ink-3' : 'font-semibold')} role="cell">
                            {text}
                          </span>
                        );
                      })}
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      )}
      <p className="text-[12px] text-ink-3">浴区分类（泡池助浴、浴区护理）在浴区独立使用，不进入房间排房矩阵；若需为单个项目单独指定特定房型或房间，请点开对应分类行设置「单独设」。</p>
      {itemDialog && <ItemRoomsDialog item={itemDialog} onClose={() => setItemDialog(null)} />}
    </Card>
  );
}

/** 单个项目的例外：只在勾的房型、房间做；都不勾 = 跟分类（照上面那张表）。存的是项目上的两列（PUT /api/items/:id/rooms） */
function ItemRoomsDialog({ item, onClose }: { item: ServiceItem; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const options = useItemRoomOptions(true);
  const [rooms, setRooms] = useState<ItemRooms>({ roomCategoryIds: item.roomCategoryIds, roomSpaceIds: item.roomSpaceIds });
  const { busy, error, run } = useSaving();
  const none = options.data ? pickedRooms(rooms, options.data.groups).size === 0 : false;
  const save = () =>
    run(async () => {
      const next = await api.put<Catalog>(`/api/items/${item.id}/rooms`, rooms);
      qc.setQueryData(qk.catalog(true), next);
      void invalidateDomain(qc, 'prices', { keep: qk.catalog(true) });
      toast({ tone: 'success', title: none ? `「${item.name}」改回跟分类` : `「${item.name}」能在哪些房间做已保存` });
      onClose();
    });
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-2xl"
      title={`单独设 · ${item.name}`}
      description="勾了的：这个项目只在勾的房型、房间里做（不看上面那张表）。都不勾 = 跟分类，照表里「首选 / 能做」。只管以后新安排的。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button loading={busy} disabled={!options.data} onClick={() => void save()} data-testid="rim-item-save">
            {none ? '改回跟分类' : '保存'}
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="rim-item-dialog">
        {options.error ? (
          <Notice tone="error" title={roomOptionsError(options.error)} />
        ) : options.data ? (
          // 保存在路上时不让再勾（回来就关窗，路上勾的会丢）
          <fieldset disabled={busy} className="min-w-0 disabled:opacity-60">
            <ItemRoomsPicker groups={options.data.groups} value={rooms} onChange={setRooms} />
          </fieldset>
        ) : (
          <Skeleton className="h-20" />
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

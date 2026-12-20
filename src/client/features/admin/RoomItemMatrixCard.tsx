// 后台「房间 → 项目与房间」（店主 2026-12-15 FJ24、FJ35，docs/ROOM_BILLING_1215.md 第 5 节）：一张表——横着是房型（技师服务的房间、休息大厅），
// 店主 2026-12-16 JG9（docs/ROOM_PRICE_TABLE.md 第 5 节，5d-4）起一列一个房间类型（价格表的组）：改一格，这一组里的房型一起改（还没归组的旧房型照旧一个一列）；
// 组里几个房型原来设得不一样的，列头标「不一样」，改了就都照这一列。
// 竖着是项目分类（店主 2026-12-18 起是按摩项目分类，在「价目与套餐 → 按摩项目分类」里加、改名、归项目，docs/ITEM_ROOM_GROUPS.md；没归类的项目照原来的分类单列一行），每格「首选 / 能做 / 不能做」。房型能做的项目、首选的项目都存在房态中心规则里（按房型编号）；没设过的房型不限（全都能做）。
// 一行点开是这一类里的单个项目：项目自己配了可用房型、房间的（例外）照项目的，在这里单独设或改回跟分类（原来在「价目与套餐 → 消费项目」里配）。
// 前台先选房间只列能做的项目；先选项目只列能做的房间，首选的排前面；自动排房先排首选的，首选都满了推一间能做的、前台确认才排进去。
// 店主 2026-12-18（RF136，docs/CRM_ROOM_FLOW.md 第 72 节）：按小时收的足浴包房（业态是技师服务类）、轰趴房也进表。轰趴房那一列设过的照表（价目表的支持房型不再管它），
// 没设的照价目表（RF124：只做大堂按摩），表上照实写出来；改一格就照表。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import type { RoomPriceTableView } from '@shared/room-groups';
import { massageFits } from '@shared/massage-rooms';
import { isPartyHostType, type RoomCategoriesAdmin, type RoomCategory } from '@shared/room-center';
import { itemColumnKind, pickedRooms, ROOM_FIT_LABELS, roomGroupOf, suggestedItemCategories, type ItemRooms, type RoomFitLevel } from '@shared/room-waits';
import type { Catalog, ServiceItem } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { qk, useCatalog } from '../../lib/queries';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { ItemRoomsPicker, roomOptionsError, useItemRoomOptions } from './ItemRoomsPicker';
import { useItemRoomGroups } from './ItemRoomGroupsPane';
import { hostsItems } from './roomItemCategories';

const KEY = ['admin', 'room-categories'] as const;
const TABLE_KEY = ['admin', 'room-price-table'] as const;

/** 表里的一列：一个房间类型（组里能做项目的房型一起）；还没归组的旧房型一个一列 */
interface TypeColumn {
  key: string;
  name: string;
  ids: number[];
  businessTypes: string[];
  source: string;
  /** normal 照原来（没设的不限）；party 轰趴房（没设的照价目表，RF136） */
  kind: 'normal' | 'party';
  /** 价格表组头的业态让这一组的房开不了房时怎么改（第 69 节）；没问题、没归组的为 null */
  problem: string | null;
}
const LEVELS: RoomFitLevel[] = ['preferred', 'ok', 'no'];
const LEVEL_TONE: Record<RoomFitLevel, string> = { preferred: 'border-pine bg-pine-soft text-pine', ok: 'text-ink', no: 'bg-paper-2 text-ink-3' };

/** 一列（一个房型）在页面上改到一半的样子：limited = 按表（没设过的不限）；allowed 能做的分类；preferred 首选的分类 */
interface Column {
  limited: boolean;
  allowed: string[];
  preferred: string[];
}

const savedColumn = (d: RoomCategoriesAdmin, id: number): Column => {
  const allowed = d.itemCategories[String(id)];
  return { limited: allowed !== undefined, allowed: allowed ?? [], preferred: d.itemPreferred[String(id)] ?? [] };
};
const levelOf = (c: Column, cat: string): RoomFitLevel => (c.preferred.includes(cat) ? 'preferred' : !c.limited || c.allowed.includes(cat) ? 'ok' : 'no');
/**
 * 轰趴房那一列没设过时照价目表（RF124）：一类里的项目都能进轰趴房的（大堂按摩、不在价目表里的技师项目）写「能做」，别的「不能做」；没有在用项目的类写「不能做」。
 * partyType 是这一列轰趴房的业态
 */
const partyDefault = (rows: readonly string[], items: readonly ServiceItem[], partyType: string): string[] =>
  rows.filter((cat) => {
    const mine = items.filter((i) => roomGroupOf(i) === cat);
    return mine.length > 0 && mine.every((i) => massageFits(i, partyType) !== false);
  });
const sameColumn = (a: Column, b: Column) =>
  a.limited === b.limited && (!a.limited || [...a.allowed].sort().join('\n') === [...b.allowed].sort().join('\n')) && [...a.preferred].sort().join('\n') === [...b.preferred].sort().join('\n');

/** 改一格：首选的一定也能做；没设过的房型改成「不能做」时变成按表——别的类照旧能做 */
function setLevel(c: Column, cat: string, level: RoomFitLevel, all: readonly string[]): Column {
  const without = (list: string[]) => list.filter((x) => x !== cat);
  if (level === 'no') return { limited: true, allowed: c.limited ? without(c.allowed) : all.filter((x) => x !== cat), preferred: without(c.preferred) };
  const allowed = c.limited && !c.allowed.includes(cat) ? [...c.allowed, cat] : c.allowed;
  return { ...c, allowed, preferred: level === 'preferred' ? [...without(c.preferred), cat] : without(c.preferred) };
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
  // 有生效的全品类价目表时只列价目表里的项目（店主 2026-12-18「只列价目表的，其余停用」，XF7）；取不到（没权限等）照旧全列
  const priceItems = useItemRoomGroups().data;
  const [edits, setEdits] = useState<Record<string, Column>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [itemDialog, setItemDialog] = useState<ServiceItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const d = q.data;
  const types = useMemo((): TypeColumn[] => {
    if (!d) return [];
    const active = d.categories.filter((c) => c.active);
    const byId = new Map(active.map((c) => [c.id, c]));
    // 房型的房间实际的业态（价格表建的房型自己不写业态，房间照组头的），加上房型自己写的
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
      // 组里有技师服务的房间、休息大厅的只列它们（与服务端先读它们一样）；没有的列按小时收的足浴包房、轰趴房（RF136）
      const hosts = cats.filter((c) => hostsItems(c));
      const pick = hosts.length ? hosts : cats.filter((c) => kindOf(c) !== null);
      if (pick.length) out.push(column(`g${g.id}`, g.name, pick, hosts.length ? null : (g.businessTypeProblem ?? null)));
    }
    for (const c of active) if (!used.has(c.id) && kindOf(c) !== null) out.push(column(`c${c.id}`, c.name, [c], null));
    return out;
  }, [d, table.data]);
  // 行：在用、要技师的项目的分类；存过、现在没有在用项目的也列出来（改回去用）
  const rows = useMemo(() => {
    if (!d) return [];
    const saved = [...Object.values(d.itemCategories).flat(), ...Object.values(d.itemPreferred).flat()];
    return [...new Set([...d.itemCategoryOptions, ...saved])];
  }, [d]);
  const items = useMemo(() => {
    const listed = priceItems?.priceList ? new Set(priceItems.items.map((i) => i.id)) : null;
    return (catalog.data?.items ?? []).filter((i) => i.active && i.technicianRequired && (listed === null || listed.has(i.id)));
  }, [catalog.data, priceItems]);
  const outside = priceItems?.priceList ? priceItems.outside.length : 0;
  if (q.isError) return <Notice tone="error" title={errorMessage(q.error)} />;
  if (!d) return <Skeleton className="h-64" />;
  /** 一列现在的样子：组里第一个房型存的；组里几个不一样的看 mixed */
  const savedOf = (t: TypeColumn) => savedColumn(d, t.ids[0]!);
  const mixed = (t: TypeColumn) => t.ids.some((id) => !sameColumn(savedColumn(d, id), savedOf(t)));
  const col = (t: TypeColumn) => edits[t.key] ?? savedOf(t);
  /** 轰趴房那一列没设过：照价目表（RF124），表上照实写；normal 的没设照旧不限 */
  const byPrice = (t: TypeColumn) => t.kind === 'party' && !col(t).limited;
  const shown = (t: TypeColumn): Column => (byPrice(t) ? { limited: true, allowed: partyDefault(rows, items, t.businessTypes.find(isPartyHostType) ?? t.name), preferred: [] } : col(t));
  const changed = types.filter((t) => edits[t.key] && (mixed(t) || !sameColumn(edits[t.key]!, savedOf(t))));
  const change = (t: TypeColumn, next: Column) => {
    setEdits((e) => ({ ...e, [t.key]: next }));
    setError(null);
  };
  const suggest = () => {
    let n = 0;
    const next = { ...edits };
    for (const t of types) {
      // 轰趴房那一列没设的照价目表，不按名称猜（RF136）
      if (col(t).limited || t.kind === 'party') continue;
      // 按小时收的足浴包房（业态是技师服务类）照技师房猜
      const s = suggestedItemCategories({ ...t, source: t.source === 'party' ? 'service' : t.source }, d.itemCategoryOptions);
      if (s === null) continue;
      next[t.key] = { limited: true, allowed: s, preferred: col(t).preferred.filter((p) => s.includes(p)) };
      n += 1;
    }
    setEdits(next);
    setHint(n ? `照房型名称给 ${n} 个没设过的房型填好了能做的项目，核对一下再保存` : '没设过的房型都认不出该做哪几类（或店里还没有对得上的项目分类），请自己选');
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    // 送出去的这几列；回来以后只清这几列（请求在路上又改过的照留）
    const sent = new Map(changed.map((t) => [t.key, col(t)]));
    try {
      // 一列一个房间类型：组里的房型一起存
      const body = { types: changed.flatMap((t) => t.ids.map((categoryId) => ({ categoryId, categories: col(t).limited ? col(t).allowed : null, preferred: col(t).preferred }))) };
      const next = await api.put<RoomCategoriesAdmin>('/api/admin/room-item-matrix', body);
      qc.setQueryData(KEY, next);
      void qc.invalidateQueries({ queryKey: ['room-center'] });
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'price-catalog'] });
      void qc.invalidateQueries({ queryKey: ['price-catalog'] });
      setEdits((e) => Object.fromEntries(Object.entries(e).filter(([k, c]) => sent.get(k) !== c)));
      setHint(null);
      toast({ tone: 'success', title: `项目与房间已保存（${sent.size} 列）` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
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
              没设过的按房型名称填好
            </Button>
            <Button size="sm" loading={busy} disabled={changed.length === 0} onClick={() => void save()} data-testid="rim-save">
              保存{changed.length ? `（${changed.length} 列）` : ''}
            </Button>
          </>
        )}
      </div>
      <p className="text-[13px] text-ink-2">
        每格选「首选 / 能做 / 不能做」，与「全品类价目表」及「价目与套餐 →
        按摩项目分类」双向同步：价目表切换生效时自动按表格支持房型填好（保留原有「首选」），在这里手动调整保存后也立即同步回写生效中的支持房型。
        前台先选房间只列能做的项目；先选项目只列能做的房间，首选的排前面；自动排房先排首选的房型。没设过的房型写着「不限」，全都能做。轰趴房没设过的写着「照价目表」（只做大堂按摩），改一格以后照表；轰趴房、按小时收的足浴包房这两种列只管排房，不回写价目表。只管以后新安排的，已经在做的不动。行是按摩项目分类：加分类、改名、排先后、调整项目归哪一类在「价目与套餐
        → 按摩项目分类」里。
        {!editable && '改要「系统设置」权限。'}
      </p>
      {outside > 0 && <Notice tone="info" title={`还有 ${outside} 个在用的技师项目不在全品类价目表里，这里不列：在「价目与套餐 → 按摩项目分类」最下面停用`} data-testid="rim-outside" />}
      {hint && <Notice tone="info" title={hint} />}
      {error && <Notice tone="error" title={error} data-testid="rim-error" />}
      {types.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有技师服务的房型、休息大厅：先在「价格表」里建好。</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有在用、要技师的项目：先在「价目与套餐」里建好项目。</p>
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
                {byPrice(t) ? (
                  <span className="block" title="没设过：照价目表的支持房型，轰趴房只做大堂按摩。改一格以后这一列照表">
                    <Badge tone="neutral" data-testid={`rim-col-price-${t.name}`}>
                      照价目表
                    </Badge>
                  </span>
                ) : !col(t).limited ? (
                  <Badge tone="neutral">不限</Badge>
                ) : (
                  editable && (
                    <button
                      type="button"
                      className="tap relative text-[12px] font-normal text-pine underline-offset-2 hover:underline disabled:opacity-60"
                      disabled={busy}
                      onClick={() => change(t, { limited: false, allowed: [], preferred: t.kind === 'party' ? [] : col(t).preferred })}
                      data-testid={`rim-col-any-${t.name}`}
                    >
                      {t.kind === 'party' ? '改回照价目表' : '改回不限'}
                    </button>
                  )
                )}
              </span>
            ))}
          </div>
          {rows.map((cat) => {
            const mine = items.filter((i) => roomGroupOf(i) === cat);
            const expanded = open === cat;
            return (
              <div key={cat} className="border-t border-line" data-testid={`rim-row-${cat}`}>
                <div className="grid min-w-max items-center" style={grid} role="row">
                  <span className="sticky left-0 z-10 bg-paper px-2 py-1.5" role="rowheader">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      disabled={mine.length === 0}
                      onClick={() => setOpen(expanded ? null : cat)}
                      className="tap relative flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-[13.5px] font-semibold disabled:cursor-default"
                      data-testid={`rim-expand-${cat}`}
                    >
                      <ChevronRight className={cn('size-4 shrink-0 text-ink-3 transition-transform', expanded && 'rotate-90', mine.length === 0 && 'invisible')} />
                      <span className="truncate">{cat}</span>
                      <span className="ml-auto shrink-0 text-[12px] font-normal text-ink-3">{mine.length ? `${mine.length} 个` : '没有在用的'}</span>
                    </button>
                  </span>
                  {types.map((t) => {
                    const level = levelOf(shown(t), cat);
                    return (
                      <span key={t.key} className="border-l border-line px-1.5 py-1" role="cell">
                        <Select
                          aria-label={`${t.name} · ${cat}`}
                          value={level}
                          disabled={!editable || busy}
                          onChange={(e) => change(t, setLevel(shown(t), cat, e.target.value as RoomFitLevel, rows))}
                          className={cn('h-9 text-[13px]', LEVEL_TONE[level])}
                          data-testid={`rim-cell-${t.name}-${cat}`}
                        >
                          {LEVELS.map((l) => (
                            <option key={l} value={l}>
                              {ROOM_FIT_LABELS[l]}
                            </option>
                          ))}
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const none = options.data ? pickedRooms(rooms, options.data.groups).size === 0 : false;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.put<Catalog>(`/api/items/${item.id}/rooms`, rooms);
      qc.setQueryData(qk.catalog(true), next);
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      void qc.invalidateQueries({ queryKey: ['room-center'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'price-catalog'] });
      void qc.invalidateQueries({ queryKey: ['price-catalog'] });
      toast({ tone: 'success', title: none ? `「${item.name}」改回跟分类` : `「${item.name}」能在哪些房间做已保存` });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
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

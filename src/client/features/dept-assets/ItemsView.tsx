// 部门资产 → 物品（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：打开就是这个部门现有的东西，快用完的在前；
// 按大类筛、搜中文 / 编码 / 拼音首字母；每一样右边直接是能做的动作，用掉了、报损在行里填，勾几样一起填一张单。

import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Droplets, ListChecks, MapPin, PackageX, Search } from 'lucide-react';
import type { DeptStockMeta, WarehouseStockRow } from '@shared/inventory';
import { MANAGE_MODE_LABELS, takesConsumption, takesDamage } from '@shared/material-categories';
import { errorMessage } from '../../lib/api';
import { cn, relativeTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ImageThumbs } from '../../components/Images';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Input, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { VirtualAssetsView } from '../dept-items/VirtualAssets';
import { useDeptAssets, useDeptPlaces, useDeptStock } from '../dept-stock/queries';
import { useImeSearch } from '../../lib/imeSearch';
import { matchesMaterial, noMaterialText } from '../inventory/inputs';
import { Qty } from '../inventory/parts';
import { AssetsView } from './AssetsView';
import { requestLinkFor, useCanRequest } from './EntryActions';
import { AddHereDialog, BatchPlaceDialog, ItemPlacesDialog } from './PlaceDialogs';
import { PlacesSheet } from './PlacesSheet';
import { QUICK_LABEL, QuickDoc, type QuickKind } from './QuickDoc';

/** 一次先列这么多样，再多点一下接着列（部门的东西有几百样） */
const PAGE = 120;
export const FIXED = 'fixed';
export const VIRTUAL = 'virtual';
export const LOW = 'low';
/** 大类：归过类的是「大类/小类」，没归类的按原来的文字分类 */
const majorOf = (r: Pick<WarehouseStockRow, 'category'>) => r.category.split('/')[0]!.trim() || '没归类';

interface Can {
  use: boolean;
  damage: boolean;
}
/** 这一样现在能不能填耗用、报损：看管法、有没有库存、是谁 */
const allows = (r: WarehouseStockRow, can: Can, kind: QuickKind) =>
  r.stockMilli > 0 && !r.counterUse && (kind === 'direct_use' ? can.use && takesConsumption(r.manageMode) : can.damage && takesDamage(r.manageMode));

export function ItemsView({
  dept,
  meta,
  can,
  cat,
  onCat,
  place,
  onPlace,
  onVirtual,
}: {
  dept: { id: number; name: string; warehouseId: number };
  meta: DeptStockMeta;
  can: Can;
  cat: string | null;
  onCat: (c: string | null) => void;
  /** 按位置看：某一处、还没标的、全部 */
  place: number | 'none' | null;
  onPlace: (p: number | 'none' | null) => void;
  onVirtual: (id: number) => void;
}) {
  const stock = useDeptStock(dept.id);
  const assets = useDeptAssets(dept.id);
  const places = useDeptPlaces(dept.id).data;
  const canRequest = useCanRequest(meta.myDepartmentId === dept.id);
  const search = useImeSearch();
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<{ id: number; kind: QuickKind } | null>(null);
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [batch, setBatch] = useState<QuickKind | 'place' | null>(null);
  const [placing, setPlacing] = useState<{ kind: 'sheet' } | { kind: 'here'; placeId: number } | { kind: 'item'; item: WarehouseStockRow } | null>(null);
  const live = useMemo(() => places?.places.filter((p) => p.active) ?? [], [places]);
  const here = typeof place === 'number' ? (live.find((p) => p.id === place) ?? null) : null;
  /** 每样东西标在哪几处 */
  const at = useMemo(() => {
    const names = new Map(live.map((p) => [p.id, p.name]));
    const m = new Map<number, { id: number; name: string }[]>();
    for (const x of places?.materials ?? []) m.set(x.materialId, [...(m.get(x.materialId) ?? []), { id: x.placeId, name: names.get(x.placeId) ?? '' }]);
    return m;
  }, [places, live]);
  const canTag = !!places?.can.tag && live.length > 0;
  const inPlace = (r: WarehouseStockRow) => place === null || (place === 'none' ? !r.counterUse && !at.has(r.materialId) : !!at.get(r.materialId)?.some((p) => p.id === place));

  const all = useMemo(
    () =>
      [...(stock.data ?? [])].sort(
        (a, b) => Number(b.isLow) - Number(a.isLow) || Number(a.stockMilli === 0) - Number(b.stockMilli === 0) || Number(a.counterUse) - Number(b.counterUse) || a.code.localeCompare(b.code),
      ),
    [stock.data],
  );
  const majors = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of all) m.set(majorOf(r), (m.get(majorOf(r)) ?? 0) + 1);
    return [...m].sort((a, b) => (a[0] === '没归类' ? 1 : b[0] === '没归类' ? -1 : a[0].localeCompare(b[0], 'zh-CN')));
  }, [all]);
  const low = all.filter((r) => r.isLow).length;
  const rows = all.filter((r) => (cat === null || (cat === LOW ? r.isLow : majorOf(r) === cat)) && inPlace(r) && matchesMaterial(r, search.query));
  const unplaced = all.filter((r) => !r.counterUse && !at.has(r.materialId)).length;
  const chosen = picked ? all.filter((r) => picked.has(r.materialId)) : [];
  const chips: { key: string | null; label: string; n: number }[] = [
    { key: null, label: '全部', n: all.length },
    ...(low ? [{ key: LOW, label: '快用完', n: low }] : []),
    ...majors.map(([key, n]) => ({ key, label: key, n })),
    ...(assets.data?.items.length ? [{ key: FIXED, label: '固定资产', n: assets.data.items.length }] : []),
  ];
  const pick = (c: string | null) => {
    onCat(c);
    setLimit(PAGE);
    setEditing(null);
  };
  const toggle = (id: number) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="space-y-3">
      <div className="scroll-thin -mx-1 flex gap-1.5 overflow-x-auto overscroll-x-contain px-1 pb-1" role="radiogroup" aria-label="按大类看">
        {[...chips, { key: VIRTUAL, label: '虚拟资产', n: null }].map((c) => (
          <button
            key={c.key ?? 'all'}
            type="button"
            role="radio"
            aria-checked={cat === c.key}
            onClick={() => pick(c.key)}
            className={cn(
              'tap relative h-9 shrink-0 rounded-full border px-3.5 text-[13px] font-semibold whitespace-nowrap',
              cat === c.key ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-3',
            )}
            data-testid={`cat-${c.key ?? 'all'}`}
          >
            {c.label}
            {c.n !== null && <span className="num ml-1 opacity-75">{c.n}</span>}
          </button>
        ))}
      </div>
      {cat === VIRTUAL ? (
        <VirtualAssetsView dept={dept} people={meta.staff} onOpen={onVirtual} />
      ) : (
        <>
          <ErpPendingPanel types={['dept_place']} />
          {(live.length > 0 || places?.can.manage) && (
            <div className="flex items-center gap-2" data-testid="place-bar">
              {live.length > 0 && (
                <Select
                  aria-label="按位置看"
                  value={place ?? ''}
                  onChange={(e) => {
                    onPlace(e.target.value === 'none' ? 'none' : Number(e.target.value) || null);
                    setLimit(PAGE);
                    setEditing(null);
                  }}
                  fullWidth={false}
                  className="min-w-0 flex-1 sm:w-56 sm:flex-none"
                  data-testid="place-filter"
                >
                  <option value="">全部位置</option>
                  {live.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  <option value="none">没标位置的（{unplaced}）</option>
                </Select>
              )}
              <Button variant="secondary" icon={<MapPin className="size-4" />} onClick={() => setPlacing({ kind: 'sheet' })} data-testid="places-open">
                {live.length > 0 ? '位置' : '设位置'}
              </Button>
              {live.length === 0 && <span className="min-w-0 text-[12.5px] text-ink-3">设好更衣区、库房这些地方，东西就能按位置找、按位置盘。</span>}
            </div>
          )}
          {here && (
            <div className="flex items-center gap-3 rounded-lg border border-line bg-card px-3.5 py-2.5" data-testid="place-here">
              {here.photoUrl && <ImageThumbs images={[{ id: here.id, url: here.photoUrl }]} />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-bold">{here.name}</span>
                {here.note && <span className="block truncate text-[12px] text-ink-3">{here.note}</span>}
              </span>
              {canTag && (
                <Button variant="secondary" onClick={() => setPlacing({ kind: 'here', placeId: here.id })} data-testid="add-here">
                  勾这里的东西
                </Button>
              )}
            </div>
          )}
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
              <Input
                {...search.bind}
                onChange={(e) => {
                  search.bind.onChange(e);
                  setLimit(PAGE);
                }}
                placeholder="搜名称、编码、拼音首字母"
                aria-label="搜本部门的东西"
                className="h-10 pl-9"
                data-testid="dept-search"
              />
            </div>
            {cat !== FIXED && (can.use || can.damage || canTag) && all.length > 0 && (
              <Button
                variant={picked ? 'quiet' : 'secondary'}
                icon={<ListChecks className="size-4" />}
                aria-pressed={!!picked}
                onClick={() => setPicked(picked ? null : new Set())}
                data-testid="dept-pick"
              >
                {picked ? '不勾了' : '勾几样'}
              </Button>
            )}
            {/* 整张单：几十样一起填、改日期和经办人的用这里 */}
            {cat !== FIXED && can.use && (
              <Link to={`/erp/dept-assets/new/direct_use?dept=${dept.id}`} className="hidden sm:block" data-testid="dept-new-direct_use">
                <Button variant="secondary" icon={<Droplets className="size-4" />}>
                  耗用单
                </Button>
              </Link>
            )}
            {cat !== FIXED && can.damage && (
              <Link to={`/erp/dept-assets/new/damage?dept=${dept.id}`} className="hidden sm:block" data-testid="dept-new-damage">
                <Button variant="secondary" icon={<PackageX className="size-4" />}>
                  报损单
                </Button>
              </Link>
            )}
          </div>
          {cat === FIXED ? (
            assets.data ? (
              <AssetsView departmentId={dept.id} data={assets.data} places={places} placeId={place} people={meta.staff} query={search.query} />
            ) : (
              <Skeleton className="h-64" />
            )
          ) : stock.isPending ? (
            <Skeleton className="h-64" />
          ) : stock.error ? (
            <Notice tone="error" title={errorMessage(stock.error)} />
          ) : all.length === 0 ? (
            <EmptyState art="leaf" title="部门里还没有东西" description="仓库发来的签收以后，或者点「入库」补录现有的，这里就会列出来。" />
          ) : rows.length === 0 ? (
            <EmptyState art="search" title={search.query ? noMaterialText(search.query).replaceAll('库存物料', '东西') : here ? '这里还没标东西' : '这一类没有东西'} />
          ) : (
            <Card className="overflow-hidden">
              <ul className="divide-y divide-line/70" aria-label="本部门小仓结存" data-testid="dept-stock-list">
                {rows.slice(0, limit).map((r) => (
                  <ItemRow
                    key={r.materialId}
                    r={r}
                    picking={picked ? { on: picked.has(r.materialId), can: canTag || allows(r, can, 'direct_use') || allows(r, can, 'damage'), toggle: () => toggle(r.materialId) } : null}
                    at={live.length > 0 && !r.counterUse ? (at.get(r.materialId) ?? []).map((p) => p.name) : null}
                    onPlace={canTag ? () => setPlacing({ kind: 'item', item: r }) : undefined}
                    actions={
                      <>
                        {canRequest && (
                          <Link to={requestLinkFor(dept.id, r)}>
                            <Button size="sm" variant="ghost" aria-label={`申购${r.name}`}>
                              申购
                            </Button>
                          </Link>
                        )}
                        {(['direct_use', 'damage'] as const).map(
                          (kind) =>
                            allows(r, can, kind) && (
                              <Button
                                key={kind}
                                size="sm"
                                variant={kind === 'direct_use' ? 'secondary' : 'ghost'}
                                aria-label={`${r.name}${QUICK_LABEL[kind]}`}
                                aria-expanded={editing?.id === r.materialId && editing.kind === kind}
                                onClick={() => setEditing(editing?.id === r.materialId && editing.kind === kind ? null : { id: r.materialId, kind })}
                                data-testid={`row-${kind}-${r.code}`}
                              >
                                {QUICK_LABEL[kind]}
                              </Button>
                            ),
                        )}
                      </>
                    }
                  >
                    {editing?.id === r.materialId && (
                      <QuickDoc
                        key={editing.kind}
                        kind={editing.kind}
                        rows={[r]}
                        warehouseId={dept.warehouseId}
                        deptName={dept.name}
                        onDone={() => setEditing(null)}
                        onCancel={() => setEditing(null)}
                      />
                    )}
                  </ItemRow>
                ))}
              </ul>
              {rows.length > limit && (
                <div className="border-t border-line p-2 text-center">
                  <Button variant="ghost" onClick={() => setLimit(limit + PAGE)}>
                    还有 {rows.length - limit} 样，接着列
                  </Button>
                </div>
              )}
            </Card>
          )}
          {picked && cat !== FIXED && (
            <div className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-card px-4 py-2.5 shadow-card" data-testid="dept-pick-bar">
              <span className="mr-auto text-[13.5px] font-bold">
                已勾 <span className="num">{chosen.length}</span> 样
              </span>
              {/* 手机上没有地方放「耗用单」「报损单」两个按钮：还没勾的时候从这里去填整张 */}
              {chosen.length === 0 && (
                <span className="flex gap-4 text-[13px] font-semibold text-lake sm:hidden">
                  {can.use && <Link to={`/erp/dept-assets/new/direct_use?dept=${dept.id}`}>填整张耗用单</Link>}
                  {can.damage && <Link to={`/erp/dept-assets/new/damage?dept=${dept.id}`}>填整张报损单</Link>}
                </span>
              )}
              {(['direct_use', 'damage'] as const).map((kind) => {
                const ok = chosen.length > 0 && chosen.every((r) => allows(r, can, kind));
                return (
                  (kind === 'direct_use' ? can.use : can.damage) && (
                    <Button key={kind} variant={kind === 'direct_use' ? 'primary' : 'secondary'} disabled={!ok} onClick={() => setBatch(kind)} data-testid={`batch-${kind}`}>
                      {QUICK_LABEL[kind]}
                    </Button>
                  )
                );
              })}
              {canTag && (
                <Button disabled={chosen.length === 0} onClick={() => setBatch('place')} data-testid="batch-place">
                  标位置
                </Button>
              )}
              {chosen.some((r) => !takesConsumption(r.manageMode)) && can.use && <span className="basis-full text-[12.5px] text-ink-3">勾的里面有耐用的或商品，不用填耗用，坏了填报损。</span>}
            </div>
          )}
        </>
      )}
      <Dialog
        open={!!batch && batch !== 'place' && chosen.length > 0}
        onClose={() => setBatch(null)}
        title={batch === 'damage' ? `一起报损 ${chosen.length} 样` : `一起填耗用 ${chosen.length} 样`}
        width="max-w-2xl"
      >
        {batch && batch !== 'place' && (
          <QuickDoc
            key={batch}
            kind={batch}
            rows={chosen}
            warehouseId={dept.warehouseId}
            deptName={dept.name}
            onDone={() => {
              setBatch(null);
              setPicked(null);
            }}
            onCancel={() => setBatch(null)}
          />
        )}
      </Dialog>
      {here && cat === null && assets.data?.items.some((a) => a.placeId === here.id) && (
        <section>
          <SectionTitle>放在这里的设备</SectionTitle>
          <AssetsView departmentId={dept.id} data={assets.data} places={places} placeId={here.id} people={meta.staff} query={search.query} />
        </section>
      )}
      {places && (
        <PlacesSheet
          open={placing?.kind === 'sheet'}
          data={places}
          onClose={() => setPlacing(null)}
          onPick={(id) => {
            setPlacing(null);
            onPlace(id);
          }}
        />
      )}
      {places && placing?.kind === 'here' && <AddHereDialog placeId={placing.placeId} stock={all} data={places} onClose={() => setPlacing(null)} />}
      {places && placing?.kind === 'item' && <ItemPlacesDialog item={placing.item} data={places} onClose={() => setPlacing(null)} />}
      {places && batch === 'place' && chosen.length > 0 && (
        <BatchPlaceDialog
          rows={chosen}
          data={places}
          here={here?.id ?? null}
          onClose={() => setBatch(null)}
          onDone={() => {
            setBatch(null);
            setPicked(null);
          }}
        />
      )}
    </div>
  );
}

function ItemRow({
  r,
  picking,
  at,
  onPlace,
  actions,
  children,
}: {
  r: WarehouseStockRow;
  at: string[] | null;
  onPlace?: () => void;
  picking: { on: boolean; can: boolean; toggle: () => void } | null;
  actions: ReactNode;
  children?: ReactNode;
}) {
  const cover = r.daysOfCover !== null ? `可用 ${r.daysOfCover} 天${r.coverDays !== null ? ` · 提醒 ${r.coverDays} 天` : ''}` : null;
  const Row = picking ? 'label' : 'div';
  return (
    // 几百行时看不见的先不排版
    <li className={cn('px-3.5 py-2 [contain-intrinsic-size:auto_64px] [content-visibility:auto] md:px-4', r.stockMilli === 0 && 'opacity-60')}>
      {/* 手机上两行：名称与数量一行，编码与动作一行；从 md 起动作单独一列 */}
      <Row
        className={cn(
          'grid items-center gap-x-3 md:gap-x-6',
          picking ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto_auto] md:grid-cols-[minmax(0,1fr)_auto_200px]',
          picking && (picking.can ? 'cursor-pointer' : 'opacity-50'),
        )}
      >
        {picking && <input type="checkbox" className="row-span-2 size-5 accent-pine" checked={picking.on} disabled={!picking.can} onChange={picking.toggle} data-testid={`pick-${r.code}`} />}
        <span className={cn('flex min-w-0 items-center gap-2', !picking && 'col-span-2 md:col-span-1')}>
          <span className="truncate text-[14px] font-bold">{r.name}</span>
          {r.isLow && <Badge tone="clay">该补货了</Badge>}
          {/* 台面日耗品（v0.7.13）：领到即算耗用，小仓不留结存、不用盘点 */}
          {r.counterUse && <Badge tone="lake">台面日耗品 · 领到即耗用</Badge>}
        </span>
        <Qty milli={r.stockMilli} unit={r.inventoryUnit} className={cn('justify-self-end text-[17px] font-bold', r.isLow && 'text-clay')} />
        <span className={cn('flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3', !picking && 'md:col-start-1 md:row-start-2')}>
          {at &&
            (onPlace && !picking ? (
              // 自己截短、不靠外面裁：长的位置名在手机上照样点得到
              <button
                type="button"
                onClick={onPlace}
                className={cn('tap relative max-w-full min-w-0 shrink-0 font-semibold hover:underline', at.length ? 'text-lake' : 'text-ink-3')}
                data-testid={`row-place-${r.code}`}
              >
                <span className="block truncate">{at.join('、') || '标位置'}</span>
              </button>
            ) : (
              at.length > 0 && <span className="min-w-0 truncate">{at.join('、')}</span>
            ))}
          <span className="num min-w-0 truncate">
            {cover && <span className={cn('md:hidden', r.isLow && 'font-semibold text-clay')}>可用 {r.daysOfCover} 天 · </span>}
            {r.code}
            {r.specification && ` · ${r.specification}`}
            {r.manageMode !== 'consume' && ` · ${MANAGE_MODE_LABELS[r.manageMode]}`}
          </span>
        </span>
        <span className={cn('text-right text-[12px] text-ink-3', !picking && 'hidden md:col-start-2 md:row-start-2 md:block')}>{cover ?? relativeTime(r.lastMoveAt)}</span>
        {!picking && <div className="col-span-2 flex justify-end gap-0.5 md:col-span-1 md:col-start-3 md:row-span-2 md:row-start-1 md:gap-1.5">{actions}</div>}
      </Row>
      {children && <div className="mt-2 mb-1 rounded-lg border border-line bg-paper-2/60 p-3">{children}</div>}
    </li>
  );
}

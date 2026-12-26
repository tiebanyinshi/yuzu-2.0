// 盘一处（docs/DEPT_ASSETS.md 第 5.1 节）：只列放在这里的东西，写着应有多少；不对的填实际数，其余的看过以后点一下「都对」。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { MapPinOff, RotateCcw } from 'lucide-react';
import { fillOutdated, VIRTUAL_SPOT, type CountItem, type CountSpotDetail } from '@shared/dept-count';
import { formatQty, parseQty } from '@shared/quantity';
import { ApiError, errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, IconButton, Input, Notice, Skeleton } from '../../components/ui';
import { ErpPage } from '../erp/ErpHome';
import { deptMaterial } from '../inventory/DocFormPage';
import { MaterialPicker } from '../inventory/inputs';
import { useDeptMeta, useDeptStock } from '../dept-stock/queries';
import { BackTo, nextSpot } from './DeptCountPage';
import { SpotAssets, useSpotAssets } from './SpotAssets';
import { claimSpot, EMPTY_DRAFT, readSpotDraft, useCount, useCountSend, writeSpotDraft, type SpotDraft } from './queries';

export function CountSpotPage() {
  const params = useParams();
  const id = Number(params.id);
  const placeId = Number(params.placeId);
  return <Spot key={`${id}-${placeId}`} id={id} placeId={placeId} />;
}

function Spot({ id, placeId }: { id: number; placeId: number }) {
  const count = useCount(id);
  const navigate = useNavigate();
  const [data, setData] = useState<CountSpotDetail | null>(null);
  const [problem, setProblem] = useState<{ message: string; taken: boolean } | null>(null);
  const claim = useCallback(
    async (takeover: boolean) => {
      try {
        setData(await claimSpot(id, placeId, takeover));
        setProblem(null);
      } catch (e) {
        setProblem({ message: errorMessage(e), taken: e instanceof ApiError && e.code === 'COUNT_SPOT_TAKEN' });
      }
    },
    [id, placeId],
  );
  useEffect(() => void claim(false), [claim]);
  return (
    <ErpPage title={data?.spot.name ?? '盘点'} description={<BackTo to={`/erp/dept-count/${id}`}>回到盘点路线</BackTo>}>
      <div className="space-y-4" data-testid="count-spot-page">
        <ErpPendingPanel
          types={['stock_count']}
          onFound={(op) => {
            // 查回已经存上了：填到一半的不用再留，回路线看盘到哪
            if (op.url.endsWith(`/${id}/spots/${placeId}/save`)) writeSpotDraft(id, placeId, null);
            navigate(`/erp/dept-count/${id}`);
          }}
        />
        {problem && (
          <Notice
            tone={problem.taken ? 'warning' : 'error'}
            title={problem.message}
            action={
              <Button size="sm" variant="secondary" onClick={() => void claim(problem.taken)} data-testid="count-takeover">
                {problem.taken ? '我来接着盘' : '再试一次'}
              </Button>
            }
          >
            {problem.taken && '两个人各盘一处更快。他已经走开的，你可以接着盘，他存过的数都在。'}
          </Notice>
        )}
        {!data && !problem && <Skeleton className="h-64" />}
        {data && !problem && <SpotForm id={id} placeId={placeId} data={data} deptId={count.data?.department.id ?? null} withAssets={!!count.data?.withAssets} reload={() => claim(false)} />}
      </div>
    </ErpPage>
  );
}

interface Row {
  item: CountItem;
  /** 没动过的是 undefined */
  text: string | undefined;
  milli: number | null;
  /** fill 填的；match 要点「都对」；kept 上次存过、没动；must 还没填、算不出应有多少；bad 填错了 */
  state: 'fill' | 'match' | 'kept' | 'must' | 'bad';
  added: boolean;
}

function toRow(item: CountItem, d: SpotDraft, added: boolean): Row {
  const fill = d.fills[item.materialId];
  // 填了以后有过收发：原来的数不算，也不能当成「对的」，要重新填
  if (fillOutdated(fill, item.bookMilli)) return { item: { ...item, stale: true }, text: undefined, milli: null, added, state: 'must' };
  const text = fill?.text;
  const base = { item, text, milli: null, added };
  if (text === undefined && item.counted && !item.stale) return { ...base, milli: item.counted.milli, state: 'kept' };
  if (!text?.trim()) return { ...base, state: item.expectedMilli === null || added ? 'must' : 'match' };
  const milli = text.trim() === '0' ? 0 : parseQty(text, item.decimals);
  return milli === null || milli < 0 ? { ...base, state: 'bad' } : { ...base, milli, state: 'fill' };
}

function SpotForm({ id, placeId, data, deptId, withAssets, reload }: { id: number; placeId: number; data: CountSpotDetail; deptId: number | null; withAssets: boolean; reload: () => Promise<void> }) {
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const meta = useDeptMeta();
  const stock = useDeptStock(deptId);
  const pending = useErpPending(['stock_count']);
  const { send, busy, error, clearError } = useCountSend();
  const [draft, setDraft] = useState<SpotDraft>(() => readSpotDraft(id, placeId));
  useEffect(() => writeSpotDraft(id, placeId, draft), [id, placeId, draft]);

  const materials = useMemo(() => {
    const rows = new Map((stock.data ?? []).map((r) => [r.materialId, r]));
    return (meta.data?.materials ?? []).filter((m) => !m.counterUse).map((m) => deptMaterial(m, rows.get(m.id)));
  }, [meta.data, stock.data]);
  const byId = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);
  const listed = new Set(data.items.map((i) => i.materialId));
  const removed = draft.removed.filter((m) => listed.has(m));
  const adds = draft.adds.filter((m) => !listed.has(m) && byId.has(m));
  const rows: Row[] = [
    ...data.items.filter((i) => !removed.includes(i.materialId)).map((i) => toRow(i, draft, false)),
    ...adds.map((mid) => {
      const m = byId.get(mid)!;
      return toRow(
        {
          materialId: m.id,
          code: m.code,
          name: m.name,
          specification: m.specification,
          category: m.category,
          inventoryUnit: m.inventoryUnit,
          decimals: m.decimals,
          bookMilli: m.stockMilli,
          expectedMilli: null,
          others: [],
          counted: null,
          stale: false,
        },
        draft,
        true,
      );
    }),
  ];
  // 要重数的排最前：盘完以后又有收发的只有那几样
  rows.sort((a, b) => Number(b.item.stale) - Number(a.item.stale));
  const assets = useSpotAssets(data, draft);
  const matches = rows.filter((r) => r.state === 'match');
  const fills = rows.filter((r) => r.state === 'fill');
  /** 按「应有」算对的、没点的设备算在 */
  const agree = matches.length + assets.unmarked.length;
  const told = fills.length + assets.touched.length;
  const must = rows.find((r) => r.state === 'must');
  const bad = rows.find((r) => r.state === 'bad');
  const blocked = pending.length > 0 ? '上一次的结果待确认，请先在页面上方处理' : bad ? `「${bad.item.name}」的数量不对` : must ? `「${must.item.name}」要填这里有多少` : null;

  const patch = (p: Partial<SpotDraft>) => {
    clearError();
    setDraft((d) => ({ ...d, ...p }));
  };
  const setFill = (item: CountItem, v: string) => setDraft((d) => ({ ...d, fills: { ...d.fills, [item.materialId]: { text: v, bookMilli: item.bookMilli } } }));
  const drop = (r: Row) => {
    const { [r.item.materialId]: _gone, ...rest } = draft.fills;
    patch(r.added ? { adds: draft.adds.filter((m) => m !== r.item.materialId), fills: rest } : { removed: [...removed, r.item.materialId], fills: rest });
  };

  const save = async (done: boolean) => {
    const lines = [...fills, ...(done ? matches : [])].map((r) => ({
      materialId: r.item.materialId,
      countedMilli: r.state === 'fill' ? r.milli! : r.item.expectedMilli!,
      how: r.state,
      bookMilli: r.item.bookMilli,
      add: r.added,
    }));
    const r = await send({
      url: `/${id}/spots/${placeId}/save`,
      body: { version: data.spot.version, done, lines, removed, assets: assets.body(done) },
      summary: `${done ? '盘完' : '先存'}「${data.spot.name}」`,
    });
    if (r.ok) {
      writeSpotDraft(id, placeId, null);
      setDraft(EMPTY_DRAFT);
      toast({ tone: 'success', title: done ? `「${data.spot.name}」盘完了` : '存好了，下次接着盘' });
      const next = done ? nextSpot(r.count.spots, placeId) : null;
      const finished = done && r.count.spots.every((s) => s.done && s.recount === 0);
      navigate(next ? `/erp/dept-count/${id}/spot/${next.placeId}` : finished ? `/erp/dept-count/${id}/check` : `/erp/dept-count/${id}`);
      return;
    }
    if (r.uncertain) {
      // 结果要到上面查回：没存成的话填的还在本机，查回以后再决定
      return;
    }
    // 这几样的数变了：原来填的不算，要重数；别的照旧留着
    if (r.materialIds.length > 0) setDraft((d) => ({ ...d, fills: Object.fromEntries(Object.entries(d.fills).filter(([k]) => !r.materialIds.includes(Number(k)))) }));
    await Promise.all([reload(), stock.refetch(), qc.invalidateQueries({ queryKey: ['dept', 'count'] })]);
  };

  return (
    <>
      {/* 提交在路上时先不让改：改了也不会跟着这一次交上去（R37） */}
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        {data.spot.note && <p className="text-[13px] text-ink-3">{data.spot.note}</p>}
        {withAssets && <SpotAssets spotId={placeId} deptId={deptId} assets={assets} onChange={patch} />}
        {placeId === VIRTUAL_SPOT ? null : rows.length === 0 ? (
          <EmptyState art="calm" title="这里没有登记东西" description="看一眼，有的话在下面搜出来、填上数量；没有就点「盘完这一处」。" />
        ) : (
          <Card className="overflow-hidden">
            <p className="border-b border-line bg-paper-2/60 px-4 py-2 text-[12.5px] text-ink-2">和「应有」一样的不用填，不一样的填实际有多少。</p>
            <ul className="divide-y divide-line/70" data-testid="count-items">
              {rows.map((r) => (
                <ItemRow key={r.item.materialId} row={r} canDrop={r.added || placeId !== 0} onText={(v) => setFill(r.item, v)} onDrop={() => drop(r)} />
              ))}
            </ul>
          </Card>
        )}
        {removed.length > 0 && (
          <Card className="space-y-2 px-4 py-3">
            <p className="text-[12.5px] font-semibold text-ink-2">不在这里的（在别处或「没标位置的」里再盘）</p>
            <div className="flex flex-wrap gap-2">
              {removed.map((mid) => (
                <Button key={mid} size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" />} onClick={() => patch({ removed: removed.filter((m) => m !== mid) })}>
                  {data.items.find((i) => i.materialId === mid)?.name}
                </Button>
              ))}
            </div>
          </Card>
        )}
        {placeId !== VIRTUAL_SPOT && (
          <div>
            <p className="mb-1.5 text-[13px] font-semibold text-ink-2">这里还有没列出来的？</p>
            <MaterialPicker
              materials={materials}
              taken={new Set(rows.map((r) => r.item.materialId))}
              onPick={(m) => patch(removed.includes(m.id) ? { removed: removed.filter((x) => x !== m.id) } : { adds: [...draft.adds, m.id] })}
              placeholder="搜名称、编码或拼音首字母"
            />
          </div>
        )}
      </fieldset>
      {error && <Notice tone="error" title={error} data-testid="count-spot-error" />}
      <footer className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-line bg-card/95 px-4 py-3 backdrop-blur md:-mx-7 md:px-7">
        <p className="min-w-0 basis-full text-[12.5px] text-ink-2 empty:hidden sm:flex-1 sm:basis-40">
          {blocked ?? [told > 0 && `填了 ${told} 样`, agree > 0 && `${agree} 样算对的`].filter(Boolean).join('，')}
        </p>
        {(told > 0 || removed.length > 0) && (
          <Button variant="ghost" disabled={busy || !!bad || pending.length > 0} onClick={() => void save(false)} data-testid="count-save">
            先存着
          </Button>
        )}
        <Button variant="primary" size="lg" className="flex-1 sm:flex-none" loading={busy} disabled={!!blocked} onClick={() => void save(true)} data-testid="count-done">
          {agree > 0 ? `${told > 0 ? '其余 ' : ''}${agree} 样都对，盘完这一处` : '盘完这一处'}
        </Button>
      </footer>
    </>
  );
}

function ItemRow({ row, canDrop, onText, onDrop }: { row: Row; canDrop: boolean; onText: (v: string) => void; onDrop: () => void }) {
  const { item: i, state } = row;
  const value = row.text ?? (state === 'kept' && i.counted!.how === 'fill' ? formatQty(i.counted!.milli).replaceAll(',', '') : '');
  const shown = state === 'fill' || state === 'kept' ? row.milli : null;
  const off = shown !== null && i.expectedMilli !== null && shown !== i.expectedMilli;
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5', i.stale && 'bg-clay-soft/40')} data-testid={`count-item-${i.code}`}>
      <div className="min-w-0 flex-1 basis-28">
        <p className="text-[14px] font-bold [overflow-wrap:anywhere]">
          {i.name}
          {i.stale && (
            <Badge tone="clay" className="ml-2">
              刚有收发，重数
            </Badge>
          )}
        </p>
        <p className="text-[12.5px] text-ink-3">
          {i.expectedMilli !== null ? (
            <>
              应有{' '}
              <b className="num text-[14px] text-ink">
                {formatQty(i.expectedMilli)} {i.inventoryUnit}
              </b>
            </>
          ) : row.added ? (
            `填这里有多少，账上共 ${formatQty(i.bookMilli)} ${i.inventoryUnit}`
          ) : (
            <span className="font-semibold text-yuzu-deep">放在几处，填这里有多少</span>
          )}
          {i.specification && ` · ${i.specification}`}
        </p>
        {i.others.length > 0 && (
          <p className="text-[12px] text-ink-3">
            共 {formatQty(i.bookMilli)} {i.inventoryUnit}，也放在{i.others.map((o) => `${o.name}${o.countedMilli === null ? '' : `（点了 ${formatQty(o.countedMilli)}）`}`).join('、')}
          </p>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5 text-[13px]">
        <Input
          value={value}
          inputMode="decimal"
          fullWidth={false}
          className={cn('num h-11 w-20 text-right sm:w-24 text-[16px]', (off || state === 'bad') && 'border-clay text-clay')}
          placeholder={i.expectedMilli !== null && !row.added ? '对' : '数量'}
          aria-label={`${i.name}实际有多少`}
          aria-invalid={state === 'bad'}
          onChange={(e) => onText(e.target.value)}
          data-testid={`count-qty-${i.code}`}
        />
        <span className="min-w-6 whitespace-nowrap">{i.inventoryUnit}</span>
        {canDrop && (
          <IconButton label={row.added ? `去掉${i.name}` : `${i.name}不在这里`} onClick={onDrop} data-testid={`count-drop-${i.code}`}>
            <MapPinOff className="size-4" />
          </IconButton>
        )}
      </div>
    </li>
  );
}

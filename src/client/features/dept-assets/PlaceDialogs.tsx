// 给东西标位置（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：一样东西放在哪几处、各应放多少；勾好的几样一起标；站在一个位置往里加。

import { useMemo, useState } from 'react';
import type { WarehouseStockRow } from '@shared/inventory';
import type { DeptPlaces } from '@shared/dept-places';
import { formatQty, parseQty } from '@shared/quantity';
import { useErpPending } from '../../lib/erpPending';
import { useImeSearch } from '../../lib/imeSearch';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Button, Input, Notice, Segmented } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { CategoryCascader } from '../inventory/CategoryCascader';
import { matchesMaterial } from '../inventory/inputs';
import { categoryTree, inCategory, type CategoryPick } from '../inventory/materialCategories';
import { placesUrl } from './PlacesSheet';

const WAIT = '上一次的结果待确认，请先在页面上方处理';
const placeName = (data: DeptPlaces, id: number) => data.places.find((p) => p.id === id)?.name ?? '';
const plain = (milli: number | null) => (milli === null ? '' : formatQty(milli).replaceAll(',', ''));

/** 一样东西放在哪几处 */
export function ItemPlacesDialog({ item, data, onClose }: { item: WarehouseStockRow; data: DeptPlaces; onClose: () => void }) {
  const { submit, busy, error } = useDeptSubmit('dept_place');
  const waiting = useErpPending(['dept_place']).length > 0;
  const places = data.places.filter((p) => p.active);
  const [pars, setPars] = useState<Record<number, string>>(() => Object.fromEntries(data.materials.filter((m) => m.materialId === item.materialId).map((m) => [m.placeId, plain(m.parMilli)])));
  const [first, setFirst] = useState<number | null>(() => data.materials.find((m) => m.materialId === item.materialId && m.receiveHere)?.placeId ?? null);
  const on = places.filter((p) => p.id in pars);
  const parsed = on.map((p) => ({ p, milli: pars[p.id]!.trim() ? parseQty(pars[p.id]!, item.decimals) : null }));
  const bad = parsed.find((x) => pars[x.p.id]!.trim() && !x.milli);
  const problem = waiting ? WAIT : bad ? `「${bad.p.name}」的应放数量不对` : null;
  const save = async () => {
    const ok = await submit({
      url: placesUrl(data.departmentId),
      body: { action: 'set', materialId: item.materialId, places: parsed.map((x) => ({ placeId: x.p.id, parMilli: x.milli, receiveHere: on.length > 1 && first === x.p.id })) },
      summary: `${item.name} 放在 ${on.map((p) => p.name).join('、') || '（不标）'}`,
      done: '位置已标好',
    });
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`${item.name}放在哪`}
      description="只是标一下在哪，数量不变。放几处就勾几处。"
      footer={
        <>
          {problem && <p className="min-w-0 basis-full self-center text-[12.5px] text-ink-2 sm:flex-1 sm:basis-40">{problem}</p>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!!problem} onClick={() => void save()} data-testid="item-places-save">
            保存
          </Button>
        </>
      }
    >
      <ul className="space-y-1.5">
        {places.map((p) => {
          const checked = p.id in pars;
          return (
            <li key={p.id} className={cn('rounded-lg border px-3 py-2', checked ? 'border-pine/50' : 'border-line')}>
              <div className="flex min-h-9 items-center gap-3">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-pine"
                    checked={checked}
                    onChange={() =>
                      setPars((c) => {
                        const { [p.id]: _gone, ...rest } = c;
                        return checked ? rest : { ...c, [p.id]: '' };
                      })
                    }
                    data-testid={`at-${p.id}`}
                  />
                  <span className="truncate text-[14px] font-bold">{p.name}</span>
                </label>
                {checked && (
                  <span className="flex shrink-0 items-center gap-1.5 text-[12.5px] text-ink-3">
                    应放
                    <Input
                      value={pars[p.id]}
                      inputMode="decimal"
                      fullWidth={false}
                      className="num h-9 w-20 text-right"
                      placeholder="选填"
                      aria-label={`${p.name}应放多少`}
                      onChange={(e) => setPars((c) => ({ ...c, [p.id]: e.target.value }))}
                    />
                    {item.inventoryUnit}
                  </span>
                )}
              </div>
              {checked && on.length > 1 && (
                <label className="mt-1 flex min-h-8 cursor-pointer items-center gap-2 pl-8 text-[12.5px] text-ink-2">
                  <input type="checkbox" className="size-4 accent-pine" checked={first === p.id} onChange={() => setFirst(first === p.id ? null : p.id)} />
                  来货先放这里
                </label>
              )}
            </li>
          );
        })}
      </ul>
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Dialog>
  );
}

/** 勾好的几样一起标到一个位置 */
export function BatchPlaceDialog({ rows, data, here, onClose, onDone }: { rows: WarehouseStockRow[]; data: DeptPlaces; here: number | null; onClose: () => void; onDone: () => void }) {
  const { submit, busy, error } = useDeptSubmit('dept_place');
  const waiting = useErpPending(['dept_place']).length > 0;
  const [mode, setMode] = useState<'add' | 'move'>('add');
  const put = async (placeId: number, how: 'add' | 'move' | 'remove') => {
    const name = placeName(data, placeId);
    const ok = await submit({
      url: placesUrl(data.departmentId),
      body: { action: 'put', placeId, materialIds: rows.map((r) => r.materialId), mode: how },
      summary: `${rows.length} 样${how === 'remove' ? '不在' : '放在'} ${name}`,
      done: how === 'remove' ? '已去掉' : '位置已标好',
    });
    if (ok) onDone();
  };
  return (
    <Dialog open onClose={busy ? () => {} : onClose} title={`${rows.length} 样放在哪`} description="只是标一下在哪，数量不变。" footer={null}>
      <div className="space-y-3">
        <Segmented<'add' | 'move'>
          ariaLabel="怎么标"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'add', label: '这里也放' },
            { value: 'move', label: '只放这里' },
          ]}
        />
        <ul className="grid gap-2 sm:grid-cols-2">
          {data.places
            .filter((p) => p.active)
            .map((p) => (
              <li key={p.id}>
                <Button className="w-full" disabled={busy || waiting} onClick={() => void put(p.id, mode)} data-testid={`put-${p.id}`}>
                  {p.name}
                </Button>
              </li>
            ))}
        </ul>
        {here !== null && (
          <Button variant="ghost" className="text-clay" disabled={busy || waiting} onClick={() => void put(here, 'remove')} data-testid="put-remove">
            都不在{placeName(data, here)}
          </Button>
        )}
        {waiting && <p className="text-[12.5px] text-ink-3">{WAIT}</p>}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

/** 站在一个位置：勾这里有的东西 */
export function AddHereDialog({ placeId, stock, data, onClose }: { placeId: number; stock: WarehouseStockRow[]; data: DeptPlaces; onClose: () => void }) {
  const { submit, busy, error } = useDeptSubmit('dept_place');
  const waiting = useErpPending(['dept_place']).length > 0;
  const search = useImeSearch();
  const [cat, setCat] = useState<CategoryPick>('');
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const rest = useMemo(() => {
    const placed = new Map<number, number[]>();
    for (const m of data.materials) placed.set(m.materialId, [...(placed.get(m.materialId) ?? []), m.placeId]);
    // 还没标位置的在前：第一次整理时一处一处勾
    return stock
      .filter((r) => !r.counterUse && !placed.get(r.materialId)?.includes(placeId))
      .map((r) => ({ r, at: (placed.get(r.materialId) ?? []).map((p) => placeName(data, p)) }))
      .sort((a, b) => a.at.length - b.at.length || a.r.code.localeCompare(b.r.code));
  }, [stock, data, placeId]);
  const tree = useMemo(() => categoryTree(rest.map((x) => x.r)), [rest]);
  const rows = rest.filter(({ r }) => picked.has(r.materialId) || (inCategory(r.category, cat) && matchesMaterial(r, search.query))).slice(0, 200);
  const save = async () => {
    const ok = await submit({
      url: placesUrl(data.departmentId),
      body: { action: 'put', placeId, materialIds: [...picked], mode: 'add' },
      summary: `${placeName(data, placeId)} 加 ${picked.size} 样`,
      done: '位置已标好',
    });
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`${placeName(data, placeId)}里有什么`}
      description="勾这里放着的东西。没标过位置的在前。"
      width="max-w-xl"
      footer={
        <>
          {waiting && <p className="min-w-0 basis-full self-center text-[12.5px] text-ink-2 sm:flex-1 sm:basis-40">{WAIT}</p>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={picked.size === 0 || waiting} onClick={() => void save()} data-testid="add-here-save">
            加 {picked.size} 样
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Input {...search.bind} placeholder="搜名称、编码、拼音首字母" aria-label="搜东西" fullWidth={false} className="min-w-0 flex-1 basis-56" />
          <CategoryCascader tree={tree} total={rest.length} value={cat} onChange={setCat} className="w-48 max-sm:w-full" testId="here-category" />
        </div>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-ink-3">{rest.length === 0 ? '本部门的东西都标在这里了' : '没有找到，换个词试试'}</p>
        ) : (
          <ul className="scroll-thin max-h-[46dvh] divide-y divide-line/70 overflow-y-auto rounded-lg border border-line">
            {rows.map(({ r, at }) => (
              <li key={r.materialId}>
                <label className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-pine"
                    checked={picked.has(r.materialId)}
                    onChange={() =>
                      setPicked((c) => {
                        const next = new Set(c);
                        if (!next.delete(r.materialId)) next.add(r.materialId);
                        return next;
                      })
                    }
                    data-testid={`here-${r.code}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-bold">{r.name}</span>
                    <span className="num block truncate text-[12px] text-ink-3">
                      {r.code}
                      {at.length > 0 && ` · 现在标在 ${at.join('、')}`}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

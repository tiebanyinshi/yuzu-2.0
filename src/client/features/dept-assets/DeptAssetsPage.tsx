// 部门资产（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：原来的「本部门小仓」（v0.7.11，docs/WAREHOUSES.md）加上虚拟资产、设备并成一页。
// 从上到下：要处理的 → 按大类筛、搜索 → 东西列表 → 记录。数据都从 /api/erp/dept-stock 取：部门的员工没有「查看库存」，看不到总仓的结存与参考价。
// 地址里的 view 认得以前的几种（stock、sign、docs、use、returns、virtual）：旧链接与已经发出的提醒照样打得开。

import { useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router';
import { errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { useDeptStocktake } from '../cycles/queries';
import { StocktakeNotice } from '../cycles/StocktakeNotice';
import { ReturnSheet } from '../dept-items/DeptReturns';
import { useVirtualAssets } from '../dept-items/queries';
import { VirtualAssetSheet } from '../dept-items/VirtualAssets';
import { useDeptDocs, useDeptMeta, useDeptStock } from '../dept-stock/queries';
import { ErpPage } from '../erp/ErpHome';
import { DeptDocSheet } from './DocSheet';
import { EntryActions } from './EntryActions';
import { ItemsView, LOW, VIRTUAL } from './ItemsView';
import { RECORD_VIEWS, RecordsView, type RecordView } from './RecordsView';
import { TodoView, virtualDue } from './TodoView';

type Tab = 'items' | 'todo' | 'records';

export function DeptAssetsPage() {
  const session = useSession();
  const meta = useDeptMeta();
  const tabs = useRef<HTMLDivElement>(null);
  const [params, setParams] = useSearchParams();
  const departments = meta.data?.departments ?? [];
  const deptId = Number(params.get('dept')) || (meta.data?.myDepartmentId && departments.some((d) => d.id === meta.data!.myDepartmentId) ? meta.data.myDepartmentId : departments[0]?.id) || null;
  const dept = departments.find((d) => d.id === deptId) ?? null;
  const view = params.get('view');
  const record = RECORD_VIEWS.find((v) => v === view) ?? null;
  const tab: Tab = record ? 'records' : view === 'todo' || view === 'sign' ? 'todo' : 'items';
  const cat = view === 'virtual' ? VIRTUAL : params.get('cat');
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  const setCat = (c: string | null) => set(c === VIRTUAL ? { view: 'virtual', cat: null } : { view: null, cat: c });

  const unsigned = useDeptDocs(dept?.id ?? null, { unsigned: '1' }).data?.length ?? 0;
  const returned = useDeptDocs(dept?.id ?? null, { status: 'returned' }).data?.length ?? 0;
  const virtual = virtualDue(useVirtualAssets(dept?.id ?? null, null).data?.items ?? []);
  const low = (useDeptStock(dept?.id ?? null).data ?? []).filter((r) => r.isLow).length;
  const stocktake = useDeptStocktake(dept?.id ?? null);
  const expiring = virtual.filter((a) => a.status === 'active').length;
  const todo = unsigned + returned + virtual.length;

  // 从提醒点进来时，选中的页签可能在右边看不见的地方：滑到看得见
  const ready = !!dept;
  useEffect(() => {
    if (ready) tabs.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab, ready]);

  const mine = !!dept && !!meta.data?.canOperate && (session.staff.role === 'owner' || dept.id === meta.data.myDepartmentId);
  const audit = !!meta.data?.canAudit;
  const counting = stocktake.data?.active ? stocktake.data.warehouses.find((w) => !w.done) : undefined;
  const countLink = dept && (mine || audit) ? `/erp/dept-count?dept=${dept.id}` : null;
  const tiles: { key: string; label: string; n: string; to: () => void }[] = [
    ...(unsigned ? [{ key: 'sign', label: '待签收', n: String(unsigned), to: () => set({ view: 'todo', cat: null }) }] : []),
    ...(low ? [{ key: 'low', label: '快用完', n: String(low), to: () => setCat(LOW) }] : []),
    ...(expiring ? [{ key: 'expiring', label: '快到期', n: String(expiring), to: () => setCat(VIRTUAL) }] : []),
  ];

  return (
    <ErpPage title={dept ? `${dept.name} · 部门资产` : '部门资产'} actions={dept && meta.data ? <EntryActions dept={dept} mine={mine} canCount={mine || audit} unsigned={unsigned} /> : undefined}>
      <div className="space-y-3" data-testid="dept-stock-page">
        {meta.isPending ? (
          <Skeleton className="h-64" />
        ) : meta.error ? (
          <Notice tone="error" title={errorMessage(meta.error)} />
        ) : !dept ? (
          <Notice tone="warning" title="你的员工档案里还没有所属部门">
            请店主在「后台 → 员工」里给你选领料小仓，之后才能看本部门的东西。
          </Notice>
        ) : (
          <>
            <ErpPendingPanel types={['inv_doc']} />
            {(tiles.length > 0 || counting) && (
              <div className="flex flex-wrap gap-2" data-testid="dept-tiles">
                {tiles.map((t) => (
                  <button key={t.key} type="button" onClick={t.to} className={TILE} data-testid={`tile-${t.key}`}>
                    {t.label} <b className="num text-[17px] text-clay">{t.n}</b>
                  </button>
                ))}
                {counting &&
                  (countLink ? (
                    <Link to={countLink} className={TILE} data-testid="tile-count">
                      本月盘点{' '}
                      <b className="num text-[17px] text-clay">
                        {counting.counted}/{counting.required}
                      </b>
                    </Link>
                  ) : (
                    <span className={TILE}>
                      本月盘点{' '}
                      <b className="num text-[17px]">
                        {counting.counted}/{counting.required}
                      </b>
                    </span>
                  ))}
              </div>
            )}
            <div className="flex items-center gap-2 sm:gap-3">
              {departments.length > 1 && (
                <Select
                  aria-label="部门"
                  value={dept.id}
                  onChange={(e) => set({ dept: e.target.value, doc: null, cat: null, place: null })}
                  fullWidth={false}
                  className="w-24 min-w-0 flex-1 sm:w-40 sm:flex-none"
                  data-testid="dept-select"
                >
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              )}
              <div ref={tabs} className="scroll-thin -mx-1 flex min-w-0 shrink-0 overflow-x-auto overscroll-x-contain px-1">
                <Segmented<Tab>
                  className="shrink-0"
                  ariaLabel="部门资产视图"
                  value={tab}
                  onChange={(t) => set({ view: t === 'items' ? null : t === 'todo' ? 'todo' : 'docs', cat: null })}
                  options={[
                    { value: 'items', label: '物品' },
                    { value: 'todo', label: `待处理${todo ? ` ${todo}` : ''}` },
                    { value: 'records', label: '记录' },
                  ]}
                />
              </div>
            </div>
            {tab === 'items' && (
              <ItemsView
                key={dept.id}
                dept={dept}
                meta={meta.data}
                can={{ use: mine || audit, damage: mine }}
                cat={cat}
                onCat={setCat}
                place={params.get('place') === 'none' ? 'none' : Number(params.get('place')) || null}
                onPlace={(p) => set({ place: p === null ? null : String(p) })}
                onVirtual={(id) => set({ va: String(id) })}
              />
            )}
            {tab === 'todo' && (
              <>
                <StocktakeNotice data={stocktake.data} linkFor={() => countLink} />
                <TodoView deptId={dept.id} unsigned={unsigned} returned={returned} virtual={virtual} onDoc={(id) => set({ doc: String(id) })} onVirtual={(id) => set({ va: String(id) })} />
              </>
            )}
            {tab === 'records' && (
              <RecordsView
                dept={dept}
                meta={meta.data}
                mine={mine}
                view={record ?? 'docs'}
                onView={(v: RecordView) => set({ view: v })}
                onDoc={(id) => set({ doc: String(id) })}
                onReturn={(id) => set({ ret: String(id) })}
              />
            )}
          </>
        )}
      </div>
      {dept && meta.data && <DeptDocSheet id={Number(params.get('doc')) || null} dept={dept} meta={meta.data} onClose={() => set({ doc: null })} />}
      <ReturnSheet id={Number(params.get('ret')) || null} onClose={() => set({ ret: null })} />
      {/* 保管人不在这个部门也能从提醒点进来看自己保管的，所以不看 dept */}
      <VirtualAssetSheet id={Number(params.get('va')) || null} people={meta.data?.staff ?? []} onClose={() => set({ va: null })} />
    </ErpPage>
  );
}

const TILE = cn('tap relative flex h-9 items-center gap-2 rounded-lg sm:h-11 border border-line-strong bg-card px-3.5 text-[13px] font-semibold text-ink-2 hover:border-ink-3');

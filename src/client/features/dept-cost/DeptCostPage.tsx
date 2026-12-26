// 每月使用成本（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节）：每个部门一行，点进去按大类看每样东西，再点一样看是哪几张单。
// 总裁、总经办、店总、财务部负责人看全部；部门主管打开直接是自己部门（管几个部门的先选）；别人进不来（接口也拒绝）。
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { addMonths, COST_KIND_LABELS, monthOf, type DeptCostDetail, type DeptCostDoc, type DeptCostLine, type DeptCostMaterial, type DeptCostRow, type DeptCostSummary } from '@shared/dept-cost';
import { formatYuan } from '@shared/money';
import { formatQty } from '@shared/quantity';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Card, Field, IconButton, Input, Notice, Skeleton } from '../../components/ui';
import { ErpPage } from '../erp/ErpHome';

const API = '/api/erp/dept-cost';
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;

export function DeptCostPage() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const thisMonth = monthOf(session.calendarToday);
  const asked = params.get('month') ?? '';
  const month = /^20\d{2}-(0[1-9]|1[0-2])$/.test(asked) && asked <= thisMonth ? asked : thisMonth;
  const set = (patch: { month?: string; dept?: number | null }) => {
    const next = new URLSearchParams(params);
    if (patch.month) next.set('month', patch.month);
    if (patch.dept !== undefined) {
      if (patch.dept === null) next.delete('dept');
      else next.set('dept', String(patch.dept));
    }
    setParams(next);
  };
  const q = useQuery({ queryKey: ['dept-cost', month], queryFn: () => api.get<DeptCostSummary>(`${API}?month=${month}`) });
  const s = q.data;
  const deptParam = params.get('dept');
  // 主管只管一个部门的直接打开自己部门
  const only = s && !s.all && s.rows.length === 1 ? s.rows[0]!.departmentId : null;
  const dept = deptParam !== null && /^\d+$/.test(deptParam) ? Number(deptParam) : only;
  return (
    <ErpPage
      title="每月使用成本"
      description="用掉的、坏掉的、盘点差的、虚拟资产摊到这个月的，加起来就是这个部门这个月的使用成本。从总仓领到部门不算，工资、房租、水电、报销都不在里面。"
      actions={
        <a href={`${API}/export?month=${month}`} download data-testid="dept-cost-export">
          <Button size="sm" variant="secondary" icon={<Download className="size-4" />}>
            导出
          </Button>
        </a>
      }
    >
      <div className="space-y-4" data-testid="dept-cost">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <IconButton label="上个月" onClick={() => set({ month: addMonths(month, -1) })}>
              <ChevronLeft className="size-5" />
            </IconButton>
            <Input
              type="month"
              fullWidth={false}
              value={month}
              max={thisMonth}
              onChange={(e) => e.target.value && set({ month: e.target.value })}
              className="h-11 w-40"
              aria-label="月份"
              data-testid="dept-cost-month"
            />
            <IconButton label="下个月" disabled={month >= thisMonth} onClick={() => set({ month: addMonths(month, 1) })}>
              <ChevronRight className="size-5" />
            </IconButton>
          </div>
          {s && !s.beforeStart && month === thisMonth && <span className="text-[13px] text-ink-3">本月还没过完，算到 {s.through}</span>}
          {s && <StartMonth startMonth={s.startMonth} />}
        </div>
        {q.error ? (
          <LoadFailed title={errorMessage(q.error)} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : !s ? (
          <Skeleton className="h-64" />
        ) : s.beforeStart ? (
          <Notice tone="info" title={`从 ${monthText(s.startMonth!)}开始算，之前的月份不显示`} data-testid="dept-cost-before" />
        ) : dept !== null ? (
          <Detail key={`${month}-${dept}`} month={month} dept={dept} onBack={only === null ? () => set({ dept: null }) : undefined} />
        ) : (
          <Summary s={s} onOpen={(id) => set({ dept: id })} />
        )}
        {s && !s.beforeStart && s.unpriced.length > 0 && (
          <Notice tone="warning" title={`有 ${s.unpriced.length} 样没有成本，按 0 算了`} data-testid="dept-cost-unpriced">
            请采购在「信息管理 → SKU 维护」补上参考价，以后的单就有成本了：
            {s.unpriced
              .slice(0, 20)
              .map((u) => `${u.name}（${u.code}）`)
              .join('、')}
            {s.unpriced.length > 20 && ' 等，全部见导出的表'}
          </Notice>
        )}
      </div>
    </ErpPage>
  );
}

/** 从哪个月开始算：看得到全部部门的人能改 */
function StartMonth({ startMonth }: { startMonth: string | null }) {
  const can = useCan();
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!can('deptCost.read')) return null;
  const save = async (next: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await api.put(`${API}/start`, { startMonth: next, expected: startMonth });
      toast({ tone: 'success', title: next ? `从 ${monthText(next)}开始算` : '全部月份都算' });
      setOpen(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      // 没收到回答的也重新取：显示的以服务器上的为准
      void qc.invalidateQueries({ queryKey: ['dept-cost'] });
    }
  };
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto"
        onClick={() => {
          setValue(startMonth ?? monthOf(session.calendarToday));
          setError(null);
          setOpen(true);
        }}
        data-testid="dept-cost-start"
      >
        {startMonth ? `从 ${monthText(startMonth)}开始算` : '设从哪个月开始算'}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="从哪个月开始算"
        description="系统刚用起来的那几个月，数不全，可以不显示。随时能改回来。"
        width="max-w-sm"
        footer={
          <>
            {startMonth && (
              <Button variant="ghost" disabled={busy} onClick={() => void save(null)}>
                全部月份都算
              </Button>
            )}
            <Button variant="primary" loading={busy} disabled={!value} onClick={() => void save(value)} data-testid="dept-cost-start-save">
              保存
            </Button>
          </>
        }
      >
        <Field label="开始的月份" htmlFor="dc-start">
          <Input id="dc-start" type="month" value={value} max={monthOf(session.calendarToday)} onChange={(e) => setValue(e.target.value)} />
        </Field>
        {error && <Notice tone="error" title={error} className="mt-3" />}
      </Dialog>
    </>
  );
}

/** 和上个月比：多了几成、少了几成 */
function Compare({ now, before }: { now: number; before: number | null }) {
  if (before === null) return <span className="text-ink-4">—</span>;
  const diff = now - before;
  if (diff === 0) return <span className="text-ink-3">和上月一样</span>;
  return (
    <span className={cn('num whitespace-nowrap', diff > 0 ? 'text-clay' : 'text-pine')}>
      {diff > 0 ? '多 ' : '少 '}
      {formatYuan(Math.abs(diff))}
      {before > 0 && `（${Math.round((Math.abs(diff) / before) * 100)}%）`}
    </span>
  );
}

function Parts({ r }: { r: Omit<DeptCostRow, 'departmentId' | 'name'> }) {
  const parts = [
    ['耗用', r.consumeCents],
    ['报损', r.damageCents],
    ['盘点差异', r.countCents],
    ['虚拟资产', r.virtualCents],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-x-5 gap-y-1.5 text-[13px] sm:grid-cols-4">
      {parts.map(([label, cents]) => (
        <div key={label}>
          <dt className="text-ink-3">{label}</dt>
          <dd className="num text-[15px] font-semibold">{formatYuan(cents)}</dd>
        </div>
      ))}
    </dl>
  );
}

function TotalCard({ title, r, children }: { title: string; r: Omit<DeptCostRow, 'departmentId' | 'name'>; children?: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-end gap-x-4 gap-y-1">
        <div>
          <p className="text-[13px] font-semibold text-ink-3">{title}</p>
          <p className="num text-[28px] leading-tight font-bold" data-testid="dept-cost-total">
            {formatYuan(r.totalCents)}
          </p>
        </div>
        <p className="pb-1 text-[13px]">
          比上月 <Compare now={r.totalCents} before={r.previousCents} />
        </p>
      </div>
      <Parts r={r} />
      {children}
    </Card>
  );
}

function Summary({ s, onOpen }: { s: DeptCostSummary; onOpen: (dept: number) => void }) {
  const rows = [...s.rows].sort((a, b) => b.totalCents - a.totalCents);
  const aside = s.company ? asideOf(s.company) : [];
  return (
    <>
      {s.company && (
        <TotalCard title="全公司合计" r={s.company}>
          {aside.length > 0 && <Aside items={aside} />}
        </TotalCard>
      )}
      {/* 手机上一个部门一张卡，不用左右拖着看表 */}
      <ul className="space-y-2.5 md:hidden" data-testid="dept-cost-cards">
        {rows.map((r) => (
          <li key={r.departmentId}>
            <button type="button" onClick={() => onOpen(r.departmentId)} className="w-full rounded-lg border border-line bg-card px-4 py-3 text-left shadow-card">
              <span className="mb-2 flex items-baseline gap-3">
                <b className="min-w-0 flex-1 text-[15px]">{r.name}</b>
                <b className="num text-[18px]">{formatYuan(r.totalCents)}</b>
                <ChevronRight className="size-4 shrink-0 self-center text-ink-4" aria-hidden />
              </span>
              <Parts r={r} />
            </button>
          </li>
        ))}
      </ul>
      <div className="hidden md:block">
        <DataTable
          testId="dept-cost-table"
          tableClassName="min-w-[760px]"
          rows={rows}
          rowKey={(r) => r.departmentId}
          rowTestId={(r) => `dept-cost-row-${r.departmentId}`}
          onRowClick={(r) => onOpen(r.departmentId)}
          empty="还没有部门"
          columns={[
            { key: 'name', header: '部门', cellClassName: 'font-bold', cell: (r) => r.name },
            { key: 'consume', header: '耗用', numeric: true, cell: (r) => <Money cents={r.consumeCents} /> },
            { key: 'damage', header: '报损', numeric: true, cell: (r) => <Money cents={r.damageCents} /> },
            { key: 'count', header: '盘点差异', numeric: true, cell: (r) => <Money cents={r.countCents} /> },
            { key: 'virtual', header: '虚拟资产', numeric: true, cell: (r) => <Money cents={r.virtualCents} /> },
            { key: 'total', header: '合计', numeric: true, cellClassName: 'text-[16px] font-bold', cell: (r) => <Money cents={r.totalCents} /> },
            { key: 'prev', header: '比上月', numeric: true, cell: (r) => <Compare now={r.totalCents} before={r.previousCents} /> },
          ]}
        />
      </div>
    </>
  );
}

const asideOf = (r: Pick<DeptCostRow, 'saleCents' | 'recipeCents' | 'linenCents' | 'assetCents'>) =>
  (
    [
      ['卖出的商品', r.saleCents],
      ['出品时总仓自动扣的料', r.recipeCents],
      ['布草', r.linenCents],
      ['设备分摊', r.assetCents],
    ] as const
  ).filter(([, cents]) => cents !== 0);

function Aside({ items }: { items: readonly (readonly [string, number])[] }) {
  return (
    <p className="mt-3 border-t border-line pt-3 text-[13px] text-ink-3" data-testid="dept-cost-aside">
      不算在合计里：
      {items.map(([label, cents]) => `${label} ${formatYuan(cents)}`).join('，')}
    </p>
  );
}

function Detail({ month, dept, onBack }: { month: string; dept: number; onBack?: () => void }) {
  const q = useQuery({ queryKey: ['dept-cost', month, 'dept', dept], queryFn: () => api.get<DeptCostDetail>(`${API}/${dept}?month=${month}`) });
  const d = q.data;
  const majors = d
    ? [...new Set(d.materials.map((m) => m.major))]
        .map((major) => {
          const list = d.materials.filter((m) => m.major === major);
          return { major, list, cents: list.reduce((n, m) => n + m.totalCents, 0) };
        })
        .sort((a, b) => b.cents - a.cents)
    : [];
  return (
    <div className="space-y-4" data-testid="dept-cost-detail">
      {onBack && (
        <Button size="sm" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={onBack}>
          所有部门
        </Button>
      )}
      {q.error ? (
        <LoadFailed title={errorMessage(q.error)} onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : !d ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <TotalCard title={`${d.row.name} · ${monthText(month)}`} r={d.row} />
          {majors.map((g) => (
            <Group key={g.major} title={g.major} cents={g.cents} count={g.list.length}>
              {g.list.map((m) => (
                <MaterialRow key={m.materialId} m={m} month={month} dept={dept} />
              ))}
            </Group>
          ))}
          {d.virtuals.length > 0 && <Lines title="虚拟资产" lines={d.virtuals} />}
          {!majors.length && !d.virtuals.length && <Notice tone="info" title="这个月还没有用掉的东西" />}
          {(d.sales.length > 0 || d.recipes.length > 0 || d.assets.length > 0) && <p className="pt-2 text-[13px] font-semibold text-ink-3">下面这些不算在合计里</p>}
          {d.sales.length > 0 && <Lines title="卖出的商品" lines={d.sales} />}
          {d.recipes.length > 0 && <Lines title="出品时自动扣的料" lines={d.recipes} />}
          {d.assets.length > 0 && <Lines title="设备分摊" lines={d.assets} />}
        </>
      )}
    </div>
  );
}

/** 一个大类：默认展开花得最多的看得见，点标题收起 */
function Group({ title, cents, count, children }: { title: string; cents: number; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="overflow-hidden rounded-lg border border-line bg-card shadow-card" data-testid={`dept-cost-group-${title}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-center gap-2 bg-paper-2/60 px-4 py-2 text-left">
        <ChevronDown className={cn('size-4 shrink-0 text-ink-3 transition-transform', !open && '-rotate-90')} aria-hidden />
        <b className="min-w-0 flex-1 text-[14px]">
          {title} <span className="num font-semibold text-ink-3">{count} 样</span>
        </b>
        <b className="num text-[15px]">{formatYuan(cents)}</b>
      </button>
      {open && <ul className="divide-y divide-line/70 border-t border-line">{children}</ul>}
    </section>
  );
}

const Lines = ({ title, lines }: { title: string; lines: readonly DeptCostLine[] }) => (
  <Group title={title} count={lines.length} cents={lines.reduce((n, l) => n + l.cents, 0)}>
    {lines.map((l) => (
      <li key={l.id} className="flex items-baseline gap-3 px-4 py-2.5 text-[13.5px]">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <b>{l.name}</b> <span className="num text-[12px] text-ink-3">{l.code}</span>
        </span>
        <span className="num font-semibold">{formatYuan(l.cents)}</span>
      </li>
    ))}
  </Group>
);

function MaterialRow({ m, month, dept }: { m: DeptCostMaterial; month: string; dept: number }) {
  const [open, setOpen] = useState(false);
  const split = [
    ['耗用', m.consumeCents],
    ['报损', m.damageCents],
    ['盘点差异', m.countCents],
  ] as const;
  const shown = split.filter(([, c]) => c !== 0);
  return (
    <li data-testid={`dept-cost-material-${m.materialId}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-paper-2/60">
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold [overflow-wrap:anywhere]">{m.name}</span>
          <span className="block text-[12.5px] text-ink-3">
            <span className="num">
              {formatQty(m.qtyMilli)} {m.unit}
            </span>
            {shown.length > 1 && ` · ${shown.map(([l, c]) => `${l} ${formatYuan(c)}`).join('，')}`}
            {shown.length === 1 && shown[0]![0] !== '耗用' && ` · ${shown[0]![0]}`}
          </span>
        </span>
        <span className="num text-[14.5px] font-bold">{formatYuan(m.totalCents)}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-ink-4 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && <Docs month={month} dept={dept} m={m} />}
    </li>
  );
}

function Docs({ month, dept, m }: { month: string; dept: number; m: DeptCostMaterial }) {
  const q = useQuery({ queryKey: ['dept-cost', month, 'dept', dept, m.materialId], queryFn: () => api.get<DeptCostDoc[]>(`${API}/${dept}/materials/${m.materialId}?month=${month}`) });
  if (q.error) return <LoadFailed title={errorMessage(q.error)} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!q.data) return <Skeleton className="mx-4 mb-3 h-16" />;
  return (
    <ul className="mx-4 mb-3 divide-y divide-line/70 rounded-md border border-line bg-paper-2/40 text-[13px]" data-testid="dept-cost-docs">
      {q.data.map((d) => (
        <li key={`${d.docId}-${d.kind}-${d.voided}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2">
          <span className="num text-ink-3">{d.docDate.slice(5)}</span>
          <span className="num font-semibold">{d.docNo}</span>
          <span className="text-ink-2">
            {COST_KIND_LABELS[d.kind]}
            {d.voided && '（作废冲回）'}
          </span>
          <span className="num ml-auto text-ink-3">
            {formatQty(d.qtyMilli)} {m.unit}
          </span>
          <span className="num w-20 text-right font-semibold">{formatYuan(d.cents)}</span>
        </li>
      ))}
    </ul>
  );
}

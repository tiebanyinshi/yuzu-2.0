// 「信息管理 → 分类与编码」（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：按大类列小类，看编码、名称、管法、有几样 SKU。
// 财务部负责人维护（inventory.category）；归类采购也能做（inventory.master）；别的看得到库存的人只看。
import { useState } from 'react';
import { ChevronRight, Plus, Tags, Upload } from 'lucide-react';
import { MANAGE_MODE_HINTS, MANAGE_MODE_LABELS, MANAGE_MODES, majorCodeOf, type ManageMode, type MaterialCategoryRow } from '@shared/material-categories';
import { useCan, useSession } from '../../../lib/session';
import { cn } from '../../../lib/utils';
import { ErpPendingPanel } from '../../../components/ErpPendingPanel';
import { LoadFailed } from '../../../components/LoadFailed';
import { Badge, Button, Notice, Skeleton } from '../../../components/ui';
import { useInvalidateInventory } from '../queries';
import { CategoryDialog } from './CategoryDialog';
import { CategoryImportDialog } from './CategoryImportDialog';
import { UnclassifiedPanel } from './UnclassifiedPanel';
import { useMaterialCategories } from './useCategories';

const MODE_TONE: Record<ManageMode, 'pine' | 'yuzu' | 'lake' | 'neutral'> = { consume: 'pine', durable: 'yuzu', goods: 'lake', linen: 'neutral' };

export function CategoriesTab() {
  const can = useCan();
  const session = useSession();
  const invalidate = useInvalidateInventory();
  const editable = can('inventory.category');
  const assignable = editable || can('inventory.master');
  const q = useMaterialCategories();
  const [editing, setEditing] = useState<MaterialCategoryRow | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const rows = q.data?.rows ?? [];
  // 列表只列在用的（docs/CONVENTIONS.md 第 4 节）：停用的点「已停用 N」单独看
  const [inactiveOnly, setInactiveOnly] = useState(false);
  const inactiveCount = rows.filter((r) => !r.active).length;
  const inactiveOn = inactiveOnly && inactiveCount > 0;
  const shown = rows.filter((r) => r.active !== inactiveOn);
  const majors = [...new Set(shown.map((r) => majorCodeOf(r.code)))].map((code) => ({ code, rows: shown.filter((r) => majorCodeOf(r.code) === code) }));
  const left = q.data?.unclassified;
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7" data-testid="info-categories">
      <ErpPendingPanel types={['material_category']} filter={(op) => op.staffId === session.staff.id} onFound={() => void invalidate()} className="mb-3 space-y-2" />
      {q.isPending ? (
        <Skeleton className="h-64" />
      ) : q.error ? (
        <LoadFailed title="分类表没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : assigning ? (
        <UnclassifiedPanel categories={rows} onBack={() => setAssigning(false)} />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 basis-64 text-[13px] text-ink-3">
              SKU 编码 = 小类 4 位 + 流水 4 位，选了小类自动编，换了小类编码跟着换，旧编码照样搜得到。停用的小类不再给新 SKU 选，已经归好的不受影响。
            </p>
            {inactiveCount > 0 && (
              <Button size="sm" variant={inactiveOn ? 'primary' : 'secondary'} aria-pressed={inactiveOn} onClick={() => setInactiveOnly((v) => !v)} data-testid="category-inactive-filter">
                已停用 {inactiveCount}
              </Button>
            )}
            {editable && (
              <>
                <Button size="sm" variant="secondary" icon={<Upload className="size-4" />} onClick={() => setImporting(true)} data-testid="category-import-open">
                  导入分类表
                </Button>
                <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="category-new">
                  新增小类
                </Button>
              </>
            )}
          </div>
          {left!.active > 0 && (
            <Notice
              tone="warning"
              icon={<Tags className="size-4" aria-hidden />}
              title={`还有 ${left!.active} 样 SKU 没归类`}
              className="mb-4"
              data-testid="unclassified-notice"
              action={
                assignable && (
                  <Button size="sm" variant="secondary" onClick={() => setAssigning(true)} data-testid="unclassified-start">
                    去归类
                  </Button>
                )
              }
            >
              没归类的都按「消耗」管，用的还是旧编码。系统已经按名称先分好小类，核对以后一起换成新编码。
            </Notice>
          )}
          <dl className="mb-4 grid gap-x-5 gap-y-1 text-[12.5px] sm:grid-cols-2">
            {MANAGE_MODES.map((m) => (
              <div key={m} className="flex items-baseline gap-2">
                <dt className="shrink-0">
                  <Badge tone={MODE_TONE[m]}>{MANAGE_MODE_LABELS[m]}</Badge>
                </dt>
                <dd className="text-ink-3">{MANAGE_MODE_HINTS[m]}</dd>
              </div>
            ))}
          </dl>
          <div className="grid items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3">
            {majors.map((g) => (
              <section key={g.code} className="overflow-hidden rounded-lg border border-line bg-card shadow-card" data-testid={`category-major-${g.code}`}>
                <h2 className="flex items-baseline gap-2 border-b border-line bg-paper-2/60 px-4 py-2 text-[14px] font-bold">
                  <span className="num text-ink-3">{g.code}</span>
                  {g.rows[0]!.majorName}
                  <span className="num ml-auto text-[12.5px] font-semibold text-ink-3">{g.rows.reduce((n, r) => n + r.skuCount, 0)} 样</span>
                </h2>
                <ul className="divide-y divide-line/70">
                  {g.rows.map((r) => (
                    <CategoryRow key={r.id} r={r} onOpen={editable ? () => setEditing(r) : undefined} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
      <CategoryDialog editing={editing} rows={rows} onClose={() => setEditing(null)} />
      <CategoryImportDialog open={importing} onClose={() => setImporting(false)} />
    </div>
  );
}

function CategoryRow({ r, onOpen }: { r: MaterialCategoryRow; onOpen?: () => void }) {
  const body = (
    <>
      <span className="num w-11 shrink-0 text-[13px] font-semibold text-ink-3">{r.code}</span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] font-semibold">
          {r.name}
          <Badge tone={MODE_TONE[r.manageMode]}>{MANAGE_MODE_LABELS[r.manageMode]}</Badge>
          {!r.active && <Badge>已停用</Badge>}
        </span>
        {(r.definition || r.contents) && <span className="block text-[12.5px] leading-snug [overflow-wrap:anywhere] text-ink-3">{[r.definition, r.contents].filter(Boolean).join('；')}</span>}
      </span>
      <span className="num shrink-0 text-[13px] text-ink-2">{r.skuCount} 样</span>
      {onOpen && <ChevronRight className="size-4 shrink-0 text-ink-4" aria-hidden />}
    </>
  );
  const cls = cn('flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left', !r.active && 'opacity-60');
  return (
    <li data-testid={`category-row-${r.code}`}>
      {onOpen ? (
        <button type="button" onClick={onOpen} className={cn(cls, 'transition-colors hover:bg-paper-2/60')}>
          {body}
        </button>
      ) : (
        <div className={cls}>{body}</div>
      )}
    </li>
  );
}

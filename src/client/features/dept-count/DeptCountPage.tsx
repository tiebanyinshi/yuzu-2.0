// 部门盘点（docs/DEPT_ASSETS.md 第 5.1 节）：开始盘点、盘点路线（一处一处走）、以前盘过的。

import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { ArrowLeft, ArrowRight, Check, ClipboardCheck, MapPin, UserRound } from 'lucide-react';
import type { CountDetail, CountSpot } from '@shared/dept-count';
import { errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { cn, formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Card, ConfirmCheck, Notice, Select, Skeleton } from '../../components/ui';
import { ErpPage } from '../erp/ErpHome';
import { useCan } from '../../lib/session';
import { useDeptMeta } from '../dept-stock/queries';
import { CountHistory } from './CountHistory';
import { CountRecord } from './CountCheckPage';
import { useCount, useCountSend, useDeptCounts } from './queries';

export const BackTo = ({ to, children }: { to: string; children: string }) => (
  <Link to={to} className="tap relative inline-flex items-center gap-1 text-[13px] font-semibold text-ink-3 hover:text-ink">
    <ArrowLeft className="size-4" />
    {children}
  </Link>
);

/** 部门盘点的入口：正在盘的直接接着，没有就开始；下面是以前盘过的 */
export function DeptCountPage() {
  const meta = useDeptMeta();
  const [params, setParams] = useSearchParams();
  const departments = meta.data?.departments ?? [];
  const wanted = Number(params.get('dept')) || meta.data?.myDepartmentId;
  const dept = departments.find((d) => d.id === wanted) ?? departments[0] ?? null;
  const q = useDeptCounts(dept?.id ?? null);
  const navigate = useNavigate();
  const { send, busy, error } = useCountSend();
  const pending = useErpPending(['stock_count']);
  const can = useCan();
  // 没动过的按这一期该不该盘；换了部门重新按那个部门算
  const [picked, setPicked] = useState<{ dept: number; on: boolean } | null>(null);
  const withAssets = picked && picked.dept === dept?.id ? picked.on : !!q.data?.assets.due;
  const start = async () => {
    const r = await send({ url: '', body: { departmentId: dept!.id, withAssets }, summary: `${dept!.name}开始盘点` });
    if (r.ok) navigate(`/erp/dept-count/${r.count.id}`);
  };
  return (
    <ErpPage
      title={dept ? `${dept.name}盘点` : '部门盘点'}
      description="一处一处盘：对的不用填，只填有差异的。"
      actions={
        departments.length > 1 && dept ? (
          <div className="flex flex-wrap items-center gap-3">
            {can('deptStock.audit') && (
              <Link to="/erp/dept-count/overview" className="text-[13px] font-semibold text-lake underline-offset-2 hover:underline" data-testid="count-overview-link">
                各部门盘到哪
              </Link>
            )}
            <Select aria-label="部门" value={dept.id} onChange={(e) => setParams({ dept: e.target.value }, { replace: true })} fullWidth={false} className="w-40" data-testid="count-dept">
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4" data-testid="dept-count-page">
        <ErpPendingPanel types={['stock_count']} />
        {meta.error || q.error ? (
          <Notice tone="error" title={errorMessage(meta.error ?? q.error)} />
        ) : meta.isPending || (dept && q.isPending) ? (
          <Skeleton className="h-48" />
        ) : !dept ? (
          <Notice tone="warning" title="你的员工档案里还没有所属部门">
            请店主在「后台 → 员工」里给你选所属部门，之后才能盘点。
          </Notice>
        ) : (
          <>
            <Card className="flex flex-wrap items-center gap-x-5 gap-y-3 px-5 py-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-lake-soft text-lake">
                <ClipboardCheck className="size-5" />
              </span>
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-[15px] font-bold">{q.data!.open ? '有一次盘点还没盘完' : '开始一次盘点'}</p>
                <p className="mt-0.5 text-[12.5px] text-ink-3">
                  {q.data!.open
                    ? `${q.data!.open.startedByName} ${formatDateTime(q.data!.open.startedAt)} 开始的，接着盘就行，几个人可以各盘一处。`
                    : '中途可以退出，换个人、换台设备都能接着盘。提交以后才改库存。'}
                </p>
                {error && <p className="mt-1 text-[12.5px] font-semibold text-clay">{error}</p>}
              </div>
              {q.data!.open ? (
                <Link to={`/erp/dept-count/${q.data!.open.id}`} data-testid="count-continue">
                  <Button variant="primary" icon={<ArrowRight className="size-4" />}>
                    接着盘
                  </Button>
                </Link>
              ) : (
                q.data!.canCount && (
                  <Button variant="primary" loading={busy} disabled={pending.length > 0} onClick={() => void start()} data-testid="count-start">
                    开始盘点
                  </Button>
                )
              )}
            </Card>
            {!q.data!.open && q.data!.canCount && q.data!.assets.total > 0 && (
              <ConfirmCheck checked={withAssets} onChange={(on) => setPicked({ dept: dept.id, on })}>
                这次一起盘设备和软件账号（{q.data!.assets.total} 件，{q.data!.assets.lastOn ? `上次 ${q.data!.assets.lastOn} 盘的` : '还没盘过'}）
              </ConfirmCheck>
            )}
            {q.data!.recent.length > 0 ? <CountHistory list={q.data!.recent} /> : <EmptyState art="calm" title="还没有盘过" />}
          </>
        )}
      </div>
    </ErpPage>
  );
}

/** 一次盘点：正在盘的是路线，提交过的是结果 */
export function CountPage() {
  const id = Number(useParams().id);
  const q = useCount(id);
  if (!Number.isInteger(id) || id <= 0) return <Navigate to="/erp/dept-count" replace />;
  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} className="m-5" />;
  if (!q.data) return <Skeleton className="m-5 h-64" />;
  const c = q.data;
  return (
    <ErpPage title={c.status === 'open' ? `${c.department.name}盘点` : `${c.department.name}盘点结果`} description={<BackTo to={`/erp/dept-count?dept=${c.department.id}`}>回到盘点</BackTo>}>
      <div className="space-y-4">
        <ErpPendingPanel types={['stock_count']} />
        {c.status === 'open' ? <Route c={c} /> : <CountRecord c={c} />}
      </div>
    </ErpPage>
  );
}

/** 接下来该去哪一处：没盘的、没人在盘的先去；都有人盘就给别人在盘的 */
export const nextSpot = (spots: CountSpot[], after?: number) => {
  const from = spots.findIndex((s) => s.placeId === after) + 1;
  const order = [...spots.slice(from), ...spots.slice(0, from)].filter((s) => s.placeId !== after && (!s.done || s.recount > 0));
  return order.find((s) => !s.claimedBy) ?? null;
};

function Route({ c }: { c: CountDetail }) {
  const navigate = useNavigate();
  const { send, busy, error } = useCountSend();
  const [cancelling, setCancelling] = useState(false);
  const done = c.spots.filter((s) => s.done && s.recount === 0).length;
  const next = nextSpot(c.spots);
  const all = done === c.spots.length;
  return (
    <div className="space-y-4" data-testid="count-route">
      <Card className="flex flex-wrap items-center gap-x-5 gap-y-3 px-5 py-4">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[18px] font-bold">
            盘完 <span className="num">{done}</span> 处，共 <span className="num">{c.spots.length}</span> 处
          </p>
          <p className="num mt-0.5 text-[12.5px] text-ink-3">
            {c.countNo} · {c.startedByName} · {formatDateTime(c.startedAt)}
          </p>
        </div>
        {c.canCount && (
          <div className="flex flex-wrap gap-2">
            {done > 0 && (
              <Link to={`/erp/dept-count/${c.id}/check`} data-testid="count-check">
                <Button variant={all ? 'primary' : 'secondary'}>看差异、提交</Button>
              </Link>
            )}
            {next && (
              <Link to={`/erp/dept-count/${c.id}/spot/${next.placeId}`} data-testid="count-next">
                <Button variant="primary" icon={<ArrowRight className="size-4" />}>
                  {next.done ? '重数' : '去盘'}「{next.name}」
                </Button>
              </Link>
            )}
          </div>
        )}
      </Card>
      <Card className="overflow-hidden">
        <ol className="divide-y divide-line/70">
          {c.spots.map((s, i) => (
            <li key={s.placeId}>
              <button
                type="button"
                disabled={!c.canCount}
                onClick={() => navigate(`/erp/dept-count/${c.id}/spot/${s.placeId}`)}
                className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-paper-2"
                data-testid={`count-spot-${s.placeId}`}
              >
                <span
                  className={cn(
                    'num flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold',
                    s.done && s.recount === 0 ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 ring-1 ring-line-strong',
                  )}
                >
                  {s.done && s.recount === 0 ? <Check className="size-4" strokeWidth={3} aria-hidden /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-bold [overflow-wrap:anywhere]">{s.name}</span>
                  <span className="block text-[12.5px] text-ink-3">
                    {s.items > 0 ? `${s.items} 样` : '没有登记东西，去看一眼有没有漏的'}
                    {s.note && ` · ${s.note}`}
                    {s.done && s.doneByName && ` · ${s.doneByName}盘的`}
                  </span>
                </span>
                {s.recount > 0 ? (
                  <Badge tone="clay">要重数 {s.recount} 样</Badge>
                ) : s.done ? (
                  <Badge tone="pine">盘完了</Badge>
                ) : s.claimedBy ? (
                  <Badge tone="yuzu" icon={<UserRound className="size-3" aria-hidden />}>
                    {s.claimedBy.name}在盘
                  </Badge>
                ) : (
                  <Badge>没盘</Badge>
                )}
              </button>
            </li>
          ))}
        </ol>
      </Card>
      {c.spots.length === 1 && c.spots[0]!.placeId === 0 && (
        <Notice tone="info" icon={<MapPin className="size-5" />} title="还没有设位置">
          东西都列在一起。部门主管设好位置（更衣区、库房……）以后，就能一处一处盘。
        </Notice>
      )}
      {error && <Notice tone="error" title={error} />}
      {c.canCount && (
        <div className="flex justify-end">
          <Button variant="ghost" onClick={() => setCancelling(true)} data-testid="count-cancel">
            这次不盘了
          </Button>
        </div>
      )}
      <ReasonDialog
        open={cancelling}
        title="这次不盘了"
        description="已经点过的数作废，库存不变。以后可以重新开始。"
        confirmLabel="不盘了"
        danger
        busy={busy}
        testId="count-cancel"
        onClose={() => setCancelling(false)}
        onConfirm={async (reason) => {
          const r = await send({ url: `/${c.id}/cancel`, body: { reason }, summary: `取消盘点 ${c.countNo}` });
          setCancelling(false);
          if (r.ok) navigate(`/erp/dept-count?dept=${c.department.id}`);
        }}
      />
    </div>
  );
}

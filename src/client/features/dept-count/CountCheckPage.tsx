// 核对差异并提交、提交以后的结果（docs/DEPT_ASSETS.md 第 5.1 节）。

import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import type { CountAsset, CountDetail, CountGroup, CountResultRow } from '@shared/dept-count';
import { COUNT_REASON_LABELS, COUNT_REASONS, INV_DOC_META, type CountReason } from '@shared/inventory';
import { formatQty } from '@shared/quantity';
import { errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useCan } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Button, Card, ConfirmCheck, Input, Notice, Select, Skeleton } from '../../components/ui';
import { ErpPage } from '../erp/ErpHome';
import { Qty, StatusChip } from '../inventory/parts';
import { BackTo } from './DeptCountPage';
import { ASSET_STATE_LABELS } from './SpotAssets';
import { useCount, useCountResult, useCountSend } from './queries';

export function CountCheckPage() {
  const id = Number(useParams().id);
  const count = useCount(id);
  const q = useCountResult(id);
  const failed = count.error ?? q.error;
  if (failed) return <Notice tone="error" title={errorMessage(failed)} className="m-5" />;
  if (!count.data || !q.data) return <Skeleton className="m-5 h-64" />;
  if (count.data.status !== 'open') return <Navigate to={`/erp/dept-count/${id}`} replace />;
  return (
    <ErpPage title="看差异、提交" description={<BackTo to={`/erp/dept-count/${id}`}>回到盘点路线</BackTo>}>
      <Check c={count.data} />
    </ErpPage>
  );
}

function Check({ c }: { c: CountDetail }) {
  const r = useCountResult(c.id).data!;
  const navigate = useNavigate();
  const toast = useToast();
  const can = useCan();
  const pending = useErpPending(['stock_count']);
  const { send, busy, error } = useCountSend();
  const [reasons, setReasons] = useState<Record<number, { reason: CountReason | ''; note: string }>>({});
  const [leave, setLeave] = useState('');
  const [approveNow, setApproveNow] = useState(false);
  const diffs = r.rows.filter((x) => x.outcome === 'diff');
  const opening = r.rows.filter((x) => x.outcome === 'opening');
  const left = r.rows.filter((x) => x.outcome === 'left');
  const leftKey = r.leftSpots.map((s) => s.placeId).join(',');
  const need = diffs.find((x) => x.big && (!reasons[x.materialId]?.reason || reasons[x.materialId]!.note.trim().length < 2));
  const blocked =
    pending.length > 0
      ? '上一次的结果待确认，请先在上面处理'
      : r.recount.length > 0
        ? '有几样盘完以后又有收发，重数了才能提交'
        : need
          ? `「${need.name}」差得多，请选原因并写说明`
          : leftKey && leave !== leftKey
            ? '还有几处没盘，去盘完，或者勾「这几处这次不盘」'
            : null;
  const submit = async () => {
    const out = await send({
      url: `/${c.id}/submit`,
      body: {
        digest: r.digest,
        leaveOut: r.leftSpots.map((s) => s.placeId),
        reasons: diffs.flatMap((x) => {
          const v = reasons[x.materialId];
          return v?.reason ? [{ materialId: x.materialId, reason: v.reason, note: v.note.trim() }] : [];
        }),
        approveNow,
      },
      summary: `提交${c.department.name}盘点 ${c.countNo}`,
    });
    if (!out.ok) return;
    toast({ tone: 'success', title: '盘点已提交' });
    navigate(`/erp/dept-count/${c.id}`, { replace: true });
  };
  return (
    <div className="space-y-4" data-testid="count-check-page">
      <ErpPendingPanel types={['stock_count']} />
      <Groups groups={r.groups} />
      {r.recount.length > 0 && (
        <Notice tone="warning" title="盘完以后又有收发，重数这几样">
          <ul className="space-y-1">
            {r.recount.map((x) => (
              <li key={`${x.placeId}-${x.materialId}-${x.name}`}>
                <Link to={`/erp/dept-count/${c.id}/spot/${x.placeId}`} className="font-semibold underline underline-offset-2">
                  {x.placeName}：{x.name}
                </Link>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {diffs.length > 0 && (
        <Section title="有差异的" hint="小差异提交后马上改账；差得多的要写原因，等负责人批了再改。">
          {diffs.map((x) => (
            <DiffRow key={x.materialId} row={x}>
              <span className={cn('text-[12.5px] font-semibold', x.big ? 'text-clay' : 'text-ink-3')}>{x.big ? '差得多，要写原因' : '原因（选填）'}</span>
              <Select
                fullWidth={false}
                className="h-10 text-[13px]"
                aria-label={`${x.name}差异原因`}
                value={reasons[x.materialId]?.reason ?? ''}
                onChange={(e) => setReasons((v) => ({ ...v, [x.materialId]: { note: v[x.materialId]?.note ?? '', reason: e.target.value as CountReason | '' } }))}
              >
                <option value="">选原因</option>
                {COUNT_REASONS.map((k) => (
                  <option key={k} value={k}>
                    {COUNT_REASON_LABELS[k]}
                  </option>
                ))}
              </Select>
              <Input
                className="h-10 min-w-40 flex-1 text-[13px]"
                maxLength={100}
                aria-label={`${x.name}差异说明`}
                placeholder={x.big ? '说明（至少 2 个字）' : '说明（选填）'}
                value={reasons[x.materialId]?.note ?? ''}
                onChange={(e) => setReasons((v) => ({ ...v, [x.materialId]: { reason: v[x.materialId]?.reason ?? '', note: e.target.value } }))}
              />
            </DiffRow>
          ))}
        </Section>
      )}
      {opening.length > 0 && (
        <Section title="账上没有、补进来的" hint="提交后开初始库存单，金额大的要负责人批。">
          {opening.map((x) => (
            <DiffRow key={x.materialId} row={x} />
          ))}
        </Section>
      )}
      <AssetDiffs assets={r.assets} deptId={c.department.id} submitted={false} />
      {r.leftSpots.length > 0 && (
        <div className="space-y-2">
          <Notice tone="warning" title={`还有 ${r.leftSpots.length} 处没盘`}>
            {r.leftSpots.map((s) => `${s.name}（${s.items} 样）`).join('、')}
            {left.length > 0 &&
              `。这次提交不含：${left
                .slice(0, 20)
                .map((x) => x.name)
                .join('、')}${left.length > 20 ? ` 等 ${left.length} 样` : ''}`}
          </Notice>
          <ConfirmCheck checked={leave === leftKey} onChange={(v) => setLeave(v ? leftKey : '')} tone="clay">
            这几处这次不盘，里面的东西不算盘过
          </ConfirmCheck>
        </div>
      )}
      {error && <Notice tone="error" title={error} />}
      <footer className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-card/95 px-4 py-3 backdrop-blur md:-mx-7 md:px-7">
        <p className="min-w-0 flex-1 basis-40 text-[12.5px] text-ink-2">{blocked ?? (diffs.length + opening.length === 0 ? '库存都对得上，提交后留一条记录' : '提交以后按上面的差异改账')}</p>
        {can('inventory.approve') && diffs.length + opening.length > 0 && (
          <label className="flex min-h-10 cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink-2">
            <input type="checkbox" className="size-4 accent-pine" checked={approveNow} onChange={(e) => setApproveNow(e.target.checked)} />
            同时以负责人身份确认
          </label>
        )}
        <Button variant="primary" size="lg" loading={busy} disabled={!!blocked} onClick={() => void submit()} data-testid="count-submit">
          提交盘点
        </Button>
      </footer>
    </div>
  );
}

/** 一个总数，下面按大类各几样 */
function Groups({ groups }: { groups: CountGroup[] }) {
  const sum = (k: 'same' | 'diff' | 'left') => groups.reduce((n, g) => n + g[k], 0);
  return (
    <Card className="overflow-hidden">
      <p className="px-5 py-4 text-[18px] font-bold" data-testid="count-tally">
        对得上 <span className="num">{sum('same')}</span> 样，有差异 <span className="num">{sum('diff')}</span> 样
        {sum('left') > 0 && (
          <>
            ，没盘到 <span className="num">{sum('left')}</span> 样
          </>
        )}
      </p>
      {groups.length > 1 && (
        <ul className="divide-y divide-line/70 border-t border-line text-[13px]" data-testid="count-groups">
          {groups.map((g) => (
            <li key={g.name} className="flex flex-wrap items-baseline gap-x-4 px-5 py-2">
              <span className="min-w-0 flex-1 basis-24 font-semibold">{g.name}</span>
              <span className="num text-ink-3">共 {g.total}</span>
              <span className="num text-ink-3">对得上 {g.same}</span>
              <span className={cn('num', g.diff > 0 ? 'font-bold text-clay' : 'text-ink-3')}>有差异 {g.diff}</span>
              {g.left > 0 && <span className="num font-semibold text-yuzu-deep">没盘到 {g.left}</span>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** 设备、虚拟资产里和账上不一样的，以及现在到哪一步 */
function AssetDiffs({ assets, deptId, submitted }: { assets: CountAsset[]; deptId: number; submitted: boolean }) {
  const list = assets.filter((a) => a.otherDepartment || (a.mark && a.mark.state !== 'here' && a.mark.state !== 'left'));
  if (list.length === 0) return null;
  const step = (a: CountAsset): string => {
    if (a.otherDepartment) return `这是${a.otherDepartment}的，请和他们核对`;
    if (a.mark!.state === 'unused') return a.status === 'stopped' ? '已停用' : submitted ? '还没停用' : '提交后去停用';
    if (a.status === 'scrapped') return '已报废';
    if (submitted && a.scrap?.status === 'submitted') return '报损等审批';
    if (submitted && a.scrap?.status === 'returned') return `报损没批准：${a.scrap.handleNote}`;
    if (a.mark!.state === 'broken') return a.status === 'repair' ? '在维修' : submitted ? '等报修或报损' : '提交后去报损';
    if (a.resolution === 'found') return `找到了，在${a.resolveNote}`;
    if (a.resolution === 'lost') return '确认丢了，还没报损';
    return submitted ? '库管在查' : '提交后请库管查';
  };
  return (
    <Section title="设备和软件账号">
      {list.map((a) => (
        <li key={`${a.kind}-${a.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3" data-testid={`count-asset-diff-${a.no}`}>
          <div className="min-w-0 flex-1 basis-48">
            <p className="text-[14px] font-bold [overflow-wrap:anywhere]">{a.name}</p>
            <p className="text-[12.5px] text-ink-3">
              <span className="num">{a.no}</span>
              {a.mark?.note && ` · ${a.mark.note}`}
            </p>
          </div>
          <span className="text-[13px] font-semibold text-clay">{a.otherDepartment ? '不是本部门的' : ASSET_STATE_LABELS[a.mark!.state]}</span>
          <span className="text-[13px] text-ink-2">{step(a)}</span>
          {submitted && a.mark?.state === 'unused' && a.status === 'active' && (
            <Link to={`/erp/dept-assets?dept=${deptId}&view=virtual&va=${a.id}`} className="text-[13px] font-semibold text-lake underline-offset-2 hover:underline">
              去停用
            </Link>
          )}
          {submitted && a.kind === 'fixed' && !a.otherDepartment && a.status !== 'scrapped' && (a.scrap?.status === 'submitted' || a.mark?.state === 'broken') && (
            <Link
              to={`/erp/dept-assets?dept=${deptId}&cat=fixed${a.scrap?.status === 'submitted' ? '' : `&scrap=${a.id}`}`}
              className="text-[13px] font-semibold text-lake underline-offset-2 hover:underline"
              data-testid={`count-asset-scrap-${a.no}`}
            >
              {a.scrap?.status === 'submitted' ? '去看看' : '去报损'}
            </Link>
          )}
        </li>
      ))}
    </Section>
  );
}

const Section = ({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) => (
  <section>
    <h2 className="text-[14px] font-bold">{title}</h2>
    {hint && <p className="mb-2 text-[12.5px] text-ink-3">{hint}</p>}
    <Card className="overflow-hidden">
      <ul className="divide-y divide-line/70">{children}</ul>
    </Card>
  </section>
);

function DiffRow({ row: x, children }: { row: CountResultRow; children?: React.ReactNode }) {
  return (
    <li className="space-y-2 px-4 py-3" data-testid={`count-diff-${x.code}`}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-bold [overflow-wrap:anywhere]">{x.name}</p>
          <p className="num text-[12.5px] text-ink-3">
            账上 {formatQty(x.bookMilli)}
            {x.countedMilli !== null && `，实际 ${formatQty(x.countedMilli)}`} {x.inventoryUnit}
            {x.specification && ` · ${x.specification}`}
          </p>
        </div>
        {x.countedMilli !== null && (
          <Qty milli={x.countedMilli - x.bookMilli} unit={x.inventoryUnit} signed className={cn('text-[16px] font-bold', x.countedMilli < x.bookMilli ? 'text-clay' : 'text-lake')} />
        )}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </li>
  );
}

/** 提交以后：每条差异生成了哪张单、现在到哪一步 */
export function CountRecord({ c }: { c: CountDetail }) {
  const q = useCountResult(c.id);
  if (c.status === 'cancelled') return <Notice tone="info" title={`这次盘点取消了：${c.cancelReason}`} />;
  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} />;
  if (!q.data) return <Skeleton className="h-48" />;
  const changed = q.data.rows.filter((x) => x.outcome !== 'left');
  const left = q.data.rows.filter((x) => x.outcome === 'left');
  return (
    <div className="space-y-4" data-testid="count-record">
      <Groups groups={q.data.groups} />
      <p className="text-[12.5px] text-ink-3">
        <span className="num">{c.countNo}</span> · {c.submittedByName} {formatDateTime(c.submittedAt!)} 提交
      </p>
      {changed.length > 0 && (
        <Section title="差异">
          {changed.map((x) => (
            <DiffRow key={x.materialId} row={x}>
              {x.doc && (
                <>
                  <StatusChip status={x.doc.status} />
                  <Link to={`/erp/dept-assets?dept=${c.department.id}&view=counts&doc=${x.doc.id}`} className="text-[12.5px] font-semibold text-lake underline-offset-2 hover:underline">
                    {INV_DOC_META[x.doc.docType].title} <span className="num">{x.doc.docNo}</span>
                  </Link>
                  {x.reason && (
                    <span className="text-[12.5px] text-ink-3">
                      {COUNT_REASON_LABELS[x.reason]}
                      {x.reasonNote && `：${x.reasonNote}`}
                    </span>
                  )}
                </>
              )}
            </DiffRow>
          ))}
        </Section>
      )}
      <AssetDiffs assets={q.data.assets} deptId={c.department.id} submitted />
      {left.length > 0 && (
        <Section title="这次没盘到的">
          {left.map((x) => (
            <DiffRow key={x.materialId} row={x} />
          ))}
        </Section>
      )}
    </div>
  );
}

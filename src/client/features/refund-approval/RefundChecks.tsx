// 每日核对（docs/WALLET_LOTS.md 第 6 节）：前一营业日当场授权退的储值，财务逐张点「已核对」，有出入写备注。
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Check, TriangleAlert } from 'lucide-react';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { formatYuan } from '@shared/money';
import type { RefundCheckList, RefundCheckRow } from '@shared/refund-requests';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { DateNav } from '../../components/DateNav';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Notice, Skeleton } from '../../components/ui';
import { refundApprovalKeys, useRefundOp } from './useRefundOp';

export function RefundChecks() {
  const [params, setParams] = useSearchParams();
  const date = params.get('date');
  const go = (d: string) => setParams({ tab: 'checks', date: d }, { replace: true });
  const q = useQuery({ queryKey: [...refundApprovalKeys.checks, date], queryFn: () => api.get<RefundCheckList>(`/api/refund-checks${date ? `?date=${date}` : ''}`) });
  if (q.isPending) return <Skeleton className="h-40" />;
  if (!q.data) return <LoadFailed title={`没取到核对清单：${errorMessage(q.error)}`} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const { rows, otherDates } = q.data;
  const left = rows.filter((r) => r.check?.result !== 'ok').length;
  return (
    <div className="space-y-3" data-testid="refund-checks">
      <DateNav value={q.data.date} today={q.data.today} onChange={go} />
      {otherDates.length > 0 && (
        <Notice
          tone="warning"
          title={`还有 ${otherDates.reduce((s, d) => s + d.count, 0)} 张别的日子的没核对完`}
          action={otherDates.map((d) => (
            <Button key={d.date} size="sm" variant="secondary" onClick={() => go(d.date)}>
              {d.date}（{d.count}）
            </Button>
          ))}
        />
      )}
      {rows.length === 0 ? (
        <EmptyState art="calm" title="这一天没有当场退的储值" />
      ) : (
        <>
          <p className="text-[13px] text-ink-2">{left ? `${rows.length} 张，还有 ${left} 张没核对完` : `${rows.length} 张都核对过了`}</p>
          <ul className="space-y-3">
            {rows.map((r) => (
              <CheckRow key={r.refundId} r={r} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function CheckRow({ r }: { r: RefundCheckRow }) {
  const op = useRefundOp('refund_check');
  const [asking, setAsking] = useState(false);
  const send = async (result: 'ok' | 'issue', note = '') => {
    const ok = await op.submit({ url: `/api/refund-checks/${r.refundId}`, body: { result, note }, summary: `${r.refundNo} ${r.memberName}`, done: result === 'ok' ? '已核对' : '已记下出入' });
    if (ok) setAsking(false);
  };
  return (
    <li className="rounded-lg border border-line bg-card p-4 text-[13px]" data-testid={`refund-check-${r.refundNo}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[14px] font-bold [overflow-wrap:anywhere]">{r.memberName}</span>
        <Money cents={r.principal} size="key" />
        {r.check ? <Badge tone={r.check.result === 'ok' ? 'pine' : 'clay'}>{r.check.result === 'ok' ? '已核对' : '有出入'}</Badge> : <Badge tone="yuzu">没核对</Badge>}
        <span className="num ml-auto whitespace-nowrap text-ink-3">{r.refundNo}</span>
      </div>
      <p className="mt-1.5 text-ink-2">
        {r.operatorName} 办理，{r.approverName} 授权，{formatDateTime(r.createdAt)}
      </p>
      <p className="mt-0.5 text-ink-2 [overflow-wrap:anywhere]">
        {r.lines.map((l) => `${PAYMENT_METHOD_LABELS[l.method]} ${formatYuan(l.amount)}${l.ref ? `（${l.ref}）` : ''}`).join('、')}。原因：{r.reason}
      </p>
      {r.check && (
        <p className="mt-1 text-[12.5px] text-ink-3">
          {r.check.byName} {formatDateTime(r.check.at)} 核对{r.check.note && `：${r.check.note}`}
        </p>
      )}
      {r.check?.result !== 'ok' &&
        (r.mine ? (
          <p className="mt-2 text-[12.5px] text-ink-3">你办的或你授权的，要由别人核对。</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon={<Check className="size-4" />} loading={op.busy} onClick={() => void send('ok')} data-testid="refund-check-ok">
              已核对
            </Button>
            <Button size="sm" variant="ghost" icon={<TriangleAlert className="size-4" />} disabled={op.busy} onClick={() => setAsking(true)} data-testid="refund-check-issue">
              有出入
            </Button>
          </div>
        ))}
      {op.error && !asking && <Notice tone="error" className="mt-3" title={op.error} />}
      <ReasonDialog
        open={asking}
        title={`${r.refundNo} 有出入`}
        label="哪里对不上"
        confirmLabel="记下出入"
        busy={op.busy}
        extra={op.error ? <Notice tone="error" title={op.error} /> : undefined}
        onClose={() => {
          setAsking(false);
          op.clearError();
        }}
        onConfirm={(note) => void send('issue', note)}
      />
    </li>
  );
}

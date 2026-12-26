// 退储值审批（/crm/refund-requests，docs/WALLET_LOTS.md 第 6 节）：
//   · 「申请」：等我处理的排前面；财务核对、店主批准、收银员办理、财务打款都在这里，手机上也能办；
//   · 「每日核对」：前一营业日当场授权退的，财务逐张核对（RefundChecks）。
// 通知点进来带 ?r=申请单号，那一张排最前面并展开。
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, X } from 'lucide-react';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { lotRefundFormula, lotRefundGap } from '@shared/lot-refunds';
import { formatYuan } from '@shared/money';
import { REFUND_REQUEST_EVENT_LABELS, REFUND_REQUEST_STATUS_LABELS, type RefundRequestList, type RefundRequestStatus, type RefundRequestView } from '@shared/refund-requests';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useCan } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Notice, Segmented, Skeleton } from '../../components/ui';
import { RefundChecks } from './RefundChecks';
import { CompleteDialog, PayDialog, PayeeInfo } from './SettleDialogs';
import { refundApprovalKeys, useRefreshRefunds, useRefundOp } from './useRefundOp';

const TONE: Record<RefundRequestStatus, 'yuzu' | 'lake' | 'pine' | 'clay' | 'neutral'> = {
  submitted: 'yuzu',
  reviewed: 'yuzu',
  approved: 'lake',
  awaiting_payment: 'lake',
  done: 'pine',
  rejected: 'clay',
  withdrawn: 'neutral',
};

export function RefundRequestsPage() {
  const can = useCan();
  const qc = useQueryClient();
  const refresh = useRefreshRefunds();
  const [params, setParams] = useSearchParams();
  const checker = can('memberRefund.review');
  const tab = checker && params.get('tab') === 'checks' ? 'checks' : 'requests';
  const q = useQuery({ queryKey: refundApprovalKeys.requests, queryFn: () => api.get<RefundRequestList>('/api/refund-requests') });
  useLivePoll(
    async () => {
      await qc.invalidateQueries({ queryKey: refundApprovalKeys.requests });
    },
    [qc],
    { intervalMs: 15_000 },
  );
  const focus = Number(params.get('r')) || null;
  const first = (list: RefundRequestView[]) => [...list].sort((a, b) => Number(b.id === focus) - Number(a.id === focus));
  return (
    <div data-testid="refund-requests-page">
      <PageHeader title="退储值审批" subtitle="收银员提交，财务核对，店主批准，再退给客人。这三步不能是同一个人。" />
      <div className="mx-auto max-w-[1180px] space-y-4 px-5 py-5 md:px-7">
        {checker && (
          <Segmented
            value={tab}
            onChange={(v) => setParams(v === 'checks' ? { tab: 'checks' } : {}, { replace: true })}
            options={[
              { value: 'requests', label: `申请${q.data?.todo.length ? `（${q.data.todo.length}）` : ''}` },
              { value: 'checks', label: '每日核对' },
            ]}
          />
        )}
        <ErpPendingPanel types={['refund_request', 'refund_check']} onFound={() => void refresh()} />
        {tab === 'checks' ? (
          <RefundChecks />
        ) : q.isPending ? (
          <Skeleton className="h-40" />
        ) : !q.data ? (
          <LoadFailed title={`没取到申请单：${errorMessage(q.error)}`} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : q.data.todo.length + q.data.others.length === 0 ? (
          <EmptyState art="calm" title={q.data.enabled ? '还没有退储值申请' : '新的退款规则还没启用，现在没有申请单'} />
        ) : (
          <>
            <section className="space-y-3" aria-label="等我处理">
              <h2 className="text-[14px] font-bold">等我处理{q.data.todo.length ? `（${q.data.todo.length}）` : ''}</h2>
              {q.data.todo.length === 0 && <p className="text-[13px] text-ink-3">没有等你处理的。</p>}
              {first(q.data.todo).map((r) => (
                <RequestCard key={r.id} r={r} open focused={r.id === focus} />
              ))}
            </section>
            {q.data.others.length > 0 && (
              <section className="space-y-3" aria-label="其他申请">
                <h2 className="text-[14px] font-bold">其他申请</h2>
                {first(q.data.others).map((r) => (
                  <RequestCard key={r.id} r={r} open={r.id === focus} focused={r.id === focus} />
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function RequestCard({ r, open: initial, focused }: { r: RefundRequestView; open: boolean; focused: boolean }) {
  const op = useRefundOp();
  const [open, setOpen] = useState(initial);
  const [asking, setAsking] = useState<'reject' | 'withdraw' | 'approve' | null>(null);
  const [settling, setSettling] = useState(false);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) card.current?.scrollIntoView({ block: 'start' });
  }, [focused]);
  const act = (a: RefundRequestView['actions'][number]) => r.actions.includes(a);
  const invoiced = r.needs.some((n) => n.kind === 'invoice');
  const decide = async (action: 'review' | 'approve' | 'reject' | 'withdraw', note = '') => {
    const done = { review: '已核对，等店主批准', approve: r.route === 'transfer' ? '已批准，等财务打款' : '已批准，可以办理退款', reject: '已驳回', withdraw: '已撤回' }[action];
    const ok = await op.submit({ url: `/api/refund-requests/${r.id}/decide`, body: { action, note }, summary: `${r.requestNo} ${r.memberName} ${formatYuan(r.amount)}`, done });
    if (ok) setAsking(null);
  };
  return (
    <article ref={card} className={cn('scroll-mt-20 rounded-lg border bg-card p-4', focused ? 'border-pine' : 'border-line')} data-testid={`refund-request-${r.requestNo}`}>
      <button type="button" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="text-[14px] font-bold [overflow-wrap:anywhere]">{r.memberName}</span>
        <Money cents={r.amount} size="key" />
        <Badge tone={TONE[r.status]}>{REFUND_REQUEST_STATUS_LABELS[r.status]}</Badge>
        <span className="ml-auto flex items-center gap-2 text-[12.5px] text-ink-3">
          <span className="num whitespace-nowrap">{r.requestNo}</span>
          <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} aria-hidden />
        </span>
      </button>
      {open && <Details r={r} />}
      {r.notice && <Notice tone="info" className="mt-3" title={r.notice} />}
      {r.actions.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {act('review') && (
            <Button variant="primary" icon={<Check className="size-4" />} loading={op.busy} onClick={() => void decide('review')} data-testid="refund-review">
              核对无误
            </Button>
          )}
          {act('approve') && (
            <Button variant="primary" icon={<Check className="size-4" />} loading={op.busy} onClick={() => (invoiced ? setAsking('approve') : void decide('approve'))} data-testid="refund-approve">
              批准退款
            </Button>
          )}
          {act('complete') && (
            <Button variant="primary" onClick={() => setSettling(true)} data-testid="refund-complete">
              办理退款
            </Button>
          )}
          {act('pay') && (
            <Button variant="primary" onClick={() => setSettling(true)} data-testid="refund-pay">
              登记打款
            </Button>
          )}
          {act('reject') && (
            <Button variant="ghost" icon={<X className="size-4" />} disabled={op.busy} onClick={() => setAsking('reject')} data-testid="refund-reject">
              驳回
            </Button>
          )}
          {act('withdraw') && (
            <Button variant="ghost" disabled={op.busy} onClick={() => setAsking('withdraw')} data-testid="refund-withdraw">
              撤回申请
            </Button>
          )}
        </div>
      )}
      {op.error && !asking && <Notice tone="error" className="mt-3" title={op.error} />}
      <ReasonDialog
        open={asking !== null}
        title={asking === 'approve' ? `批准 ${r.requestNo}：发票还没红冲` : asking === 'withdraw' ? `撤回 ${r.requestNo}` : `驳回 ${r.requestNo}`}
        description={
          asking === 'approve'
            ? '先退款、后红冲，写明放行的原因。'
            : r.status === 'awaiting_payment'
              ? '先确认钱还没有转出去。驳回以后锁住的余额放开，客人可以继续消费。'
              : '锁住的余额会放开，客人可以继续消费。'
        }
        confirmLabel={asking === 'approve' ? '批准退款' : asking === 'withdraw' ? '撤回申请' : '驳回申请'}
        danger={asking !== 'approve'}
        busy={op.busy}
        extra={op.error ? <Notice tone="error" title={op.error} /> : undefined}
        onClose={() => {
          setAsking(null);
          op.clearError();
        }}
        onConfirm={(note) => void decide(asking!, note)}
      />
      {settling && act('complete') && <CompleteDialog r={r} onClose={() => setSettling(false)} />}
      {settling && act('pay') && <PayDialog r={r} onClose={() => setSettling(false)} />}
    </article>
  );
}

function Details({ r }: { r: RefundRequestView }) {
  const p = r.plan;
  return (
    <div className="mt-3 space-y-3 border-t border-line pt-3 text-[13px]" data-testid="refund-request-details">
      <ul className="list-disc space-y-0.5 pl-5 text-ink-2">
        {r.needs.map((n) => (
          <li key={n.text}>{n.text}</li>
        ))}
      </ul>
      <p className="text-ink-2">
        {r.mode === 'latest' ? '退最近一笔' : '全部结清'}，原因：{r.reasonName}
        {r.note && `。${r.note}`}
      </p>
      <p className="text-ink-2" data-testid="refund-formula">
        {lotRefundFormula(p)}
      </p>
      <ul className="divide-y divide-line/70 rounded-md ring-1 ring-line">
        {p.lots.map((l) => (
          <li key={l.lotId} className="px-3 py-2">
            <p className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="num font-semibold">{l.docNo}</span>
              <span className="text-ink-3">{l.date}</span>
            </p>
            <p className="mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5 text-ink-2">
              <span>充 {formatYuan(l.paid)}</span>
              <span>
                花了 {formatYuan(l.spent)}
                {lotRefundGap(l, p.bonusDeducted).bonusKept > 0 && `（其中赠金 ${formatYuan(lotRefundGap(l, p.bonusDeducted).bonusKept)} 不扣）`}
              </span>
              <span className="font-bold text-clay">退 {formatYuan(l.out)}</span>
              {l.bonusVoid > 0 && <span>作废赠金 {formatYuan(l.bonusVoid)}</span>}
            </p>
          </li>
        ))}
      </ul>
      {p.clawback > 0 && <p className="text-ink-2">已扣回享受过的折扣 {formatYuan(p.clawback)}</p>}
      {r.route === 'transfer' ? <PayeeInfo r={r} /> : <p className="text-ink-2">退回：{p.lines.map((l) => `${PAYMENT_METHOD_LABELS[l.method ?? 'other']} ${formatYuan(l.amount)}`).join('、')}</p>}
      {r.bankRef && (
        <p className="text-ink-2">
          银行流水号 <span className="num font-semibold [overflow-wrap:anywhere]">{r.bankRef}</span>
        </p>
      )}
      {r.vouchers.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {r.vouchers.map((v) => (
            <li key={v.id}>
              <a href={v.url} target="_blank" rel="noreferrer">
                <img src={v.thumbUrl ?? v.url} alt={`转账凭证 ${v.fileName}`} className="size-20 rounded-md border border-line object-cover" />
              </a>
            </li>
          ))}
        </ul>
      )}
      <ol className="space-y-1 text-[12.5px] text-ink-3" aria-label="经办记录">
        {r.events.map((e) => (
          <li key={e.id}>
            <span className="font-semibold text-ink-2">{REFUND_REQUEST_EVENT_LABELS[e.kind]}</span> {e.actorName} {formatDateTime(e.createdAt)}
            {e.note && `：${e.note}`}
          </li>
        ))}
      </ol>
      {r.refundNo && <p className="text-ink-3">退储值单 {r.refundNo}</p>}
    </div>
  );
}

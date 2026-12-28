import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { errorMessage, isRejected } from '../../lib/api';
import { Button, Card } from '../../components/ui';
import { formatDateTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';

const ops = createLocalOps('gf-payment-pending-v1', {
  keepRejectedRetry: true,
  accept: ({ method, url, key, body }) =>
    method === 'POST' &&
    typeof key === 'string' &&
    typeof url === 'string' &&
    /^\/api\/gf\/(payment-authorizations(\/draft)?|payments(\/\d+\/(pay|reauthorize|payouts\/\d+\/(evidence|return)))?)$/.test(url) &&
    (body as { clientKey?: string } | null)?.clientKey === key,
});
export function usePaymentOp() {
  const { staff, store } = useSession();
  const toast = useToast();
  const tag = `gf-payment:${store.id}`;
  return {
    send: <T,>(url: string, body: { clientKey: string } & Record<string, unknown>) => ops.send<T>({ key: body.clientKey, staffId: staff.id, summary: tag, method: 'POST', url, body }),
    onError: (e: unknown) =>
      toast({ tone: 'error', title: isRejected(e) ? '未办理' : ops.list().some((x) => x.staffId === staff.id && x.summary === tag) ? '结果待确认，请原样重提' : '未提交', body: errorMessage(e) }),
  };
}
export function PaymentPending() {
  const { staff, store } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const rows = ops.useOps().filter((o) => o.staffId === staff.id && o.summary === `gf-payment:${store.id}`);
  const retry = useMutation({
    mutationFn: (o: LocalOp) => ops.send(o),
    onError: (e) => toast({ tone: 'error', title: '原操作结果仍待确认，请核对原单和银行记录', body: errorMessage(e) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['gf'] }),
  });
  if (!rows.length) return null;
  return (
    <Card className="space-y-2 p-3 text-[14px] text-clay">
      <p>付款操作结果待确认。请先核对原单和银行记录，原样重提不会重复登记。</p>
      {rows.map((r) => (
        <div key={r.key} className="flex flex-wrap items-center gap-2">
          <span>
            {formatDateTime(r.createdAt)} · {r.url.endsWith('/pay') ? '实付' : r.url.endsWith('evidence') ? '补证' : r.url.endsWith('return') ? '退汇' : r.url.endsWith('payments') ? '申请' : '授权'} ·{' '}
            {r.key.slice(-8)}
          </span>
          <Button size="sm" loading={retry.isPending} onClick={() => retry.mutate(r)}>
            原样重提
          </Button>
        </div>
      ))}
    </Card>
  );
}

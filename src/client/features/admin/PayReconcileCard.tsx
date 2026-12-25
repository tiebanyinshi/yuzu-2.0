// 后台「对外接口」里的通联每天对账（docs/ALLINPAY.md 第 9 节）：最近两周每个营业日一行，
// 本店记到账的按收款方式汇总（对通联结算单用），本店记没收成、还在支付中的去通联查过的笔数，对不上的逐笔列出来。只看，不改账。

import { useQuery } from '@tanstack/react-query';
import { PAY_TX_STATUS_LABELS, type PayReconcileDay, type PayTxProvider, type PayTxStatus } from '@shared/integrations';
import { payReconcileVerdict } from '@shared/pay-reconcile';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { LoadFailed } from '../../components/LoadFailed';
import { Badge, Card, Skeleton } from '../../components/ui';

const PROVIDER: Record<PayTxProvider, string> = { wechat: '微信', alipay: '支付宝', bank_card: 'POS 刷卡' };
const status = (s: string) => PAY_TX_STATUS_LABELS[s as PayTxStatus] ?? (s === 'unknown' ? '查不到' : s);
/** 对不上红、没查到橙（提醒：还不知道）、对得上绿 */
const VERDICT_TONE = { mismatch: 'clay', unchecked: 'ember', ok: 'pine' } as const;

export function PayReconcileCard() {
  const q = useQuery({ queryKey: ['admin', 'integrations', 'pay-reconcile'], queryFn: () => api.get<PayReconcileDay[]>('/api/admin/integrations/pay-reconcile?days=14') });
  return (
    <Card className="p-5" data-testid="pay-reconcile">
      <h2 className="mb-1 text-[15px] font-bold">通联对账</h2>
      <p className="mb-3 text-[12.5px] text-ink-3">
        配了通联以后，每天 06:20 起把前一个营业日本店记「没付成」「已撤单」「支付中」的扫码与 POS
        交易逐笔去通联查，看客人是不是其实付了；到账的按收款方式汇总，好和通联的结算单对。只看不改账，对不上的照原来的流程补收或退款。
      </p>
      {!q.data ? (
        q.isError ? (
          <LoadFailed title="通联对账取不回来，请检查网络" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="pay-reconcile-error" />
        ) : (
          <Skeleton className="h-16" />
        )
      ) : q.data.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有对账记录。</p>
      ) : (
        <ul className="divide-y divide-line/70 text-[13px]">
          {q.data.map((d) => {
            const verdict = payReconcileVerdict(d);
            return (
              <li key={d.date} className="space-y-1 py-2" data-testid={`pay-reconcile-${d.date}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="num font-semibold">{d.date}</span>
                  <Badge tone={VERDICT_TONE[verdict.kind]} data-testid={`pay-reconcile-verdict-${d.date}`}>
                    {verdict.label}
                  </Badge>
                  <span className="text-ink-3">
                    到账：
                    {d.paid.length
                      ? d.paid.map((p) => `${PROVIDER[p.provider]} ${p.count} 笔 ${formatYuan(p.cents)}${p.refundCents ? `（已退 ${formatYuan(p.refundCents)}）` : ''}`).join('，')
                      : '没有'}
                    ；查了 {d.checked} 笔{d.unreachable ? `，${d.unreachable} 笔通联没回话` : ''}
                  </span>
                </div>
                {d.mismatches.map((m) => (
                  <p key={m.id} className="text-[12.5px] text-clay">
                    {PROVIDER[m.provider]} {formatYuan(m.amountCents)}（单号 {m.outTradeNo}，本店「{status(m.ours)}」，通联「{status(m.theirs)}」）：{m.note}
                  </p>
                ))}
                {d.mismatchCount > d.mismatches.length && <p className="text-[12.5px] text-ink-3">只列了前 {d.mismatches.length} 笔，其余的看对外调用记录（reconcile_query）。</p>}
                {verdict.kind === 'unchecked' && (
                  <p className="text-[12.5px] text-ember-deep">
                    通联没回话的 {d.unreachable} 笔还不知道客人付没付，这一天不算对完：在对外调用记录（reconcile_query）里找到是哪几笔，按单号到通联商户后台核对。
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

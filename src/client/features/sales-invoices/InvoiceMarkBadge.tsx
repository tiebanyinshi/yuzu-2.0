// 结账单、充值上直接显示「已开票 / 未开票」（CZT13，docs/WALLET_LOTS.md 第 8 节）：流水、会员的充值记录、结账记录共用。
// 状态由服务端随列表一次带回；没有能开票的（全用储值付的、反结账的）是 null，不显示。
import { formatAmount } from '@shared/money';
import { INVOICE_MARK_LABELS, type InvoiceMark, type InvoiceMarkState } from '@shared/sales-invoices';
import { Badge } from '../../components/ui';

const TONE = { none: 'neutral', requested: 'lake', sending: 'lake', issued: 'pine', red: 'clay', reversing: 'yuzu' } as const satisfies Record<InvoiceMarkState, string>;

/** 发票号码、金额写在徽标后面（detail），列表里只留徽标 */
export function InvoiceMarkBadge({ mark, detail = false }: { mark: InvoiceMark | null | undefined; detail?: boolean }) {
  if (!mark) return null;
  const more = [mark.invoiceNo && `发票号码 ${mark.invoiceNo}`, mark.amountCents !== null && `¥${formatAmount(mark.amountCents)}`].filter(Boolean).join(' · ');
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5" title={more || undefined}>
      <Badge tone={TONE[mark.state]} data-testid={`invoice-mark-${mark.state}`}>
        {INVOICE_MARK_LABELS[mark.state]}
      </Badge>
      {detail && more && <span className="num text-[12px] break-all text-ink-3">{more}</span>}
    </span>
  );
}

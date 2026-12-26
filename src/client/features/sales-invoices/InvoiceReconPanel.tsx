// 「财务 → 开票 → 对账表」（CZT13，docs/WALLET_LOTS.md 第 8 节）：当前门店按营业日逐日列收了多少、开了多少、没开多少、要红冲的。
// 数由服务端逐笔加出来，与申请时的可开金额同一处算；点一天看逐笔。

import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { formatAmount } from '@shared/money';
import { INVOICE_RECON_MAX_DAYS, INVOICE_SOURCE_LABELS, type InvoiceRecon, type InvoiceReconDay, type InvoiceReconItem, type InvoiceReconSums } from '@shared/sales-invoices';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { downloadUrl } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, Notice } from '../../components/ui';
import { InvoiceMarkBadge } from './InvoiceMarkBadge';

const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
const red = (cents: number) => (cents > 0 ? <span className="font-bold text-clay">{formatAmount(cents)}</span> : formatAmount(cents));

/** 逐日表与合计行同一套列：键、列名、怎么显示 */
const SUMS: { key: string; header: string; show: (s: InvoiceReconSums) => ReactNode }[] = [
  { key: 'recharge', header: '充值实收', show: (s) => formatAmount(s.rechargeCents) },
  { key: 'refunded', header: '退储值', show: (s) => formatAmount(s.rechargeRefundedCents) },
  { key: 'checkout', header: '结账可开', show: (s) => formatAmount(s.checkoutCents) },
  { key: 'invoiceable', header: '可开合计', show: (s) => <b>{formatAmount(s.invoiceableCents)}</b> },
  { key: 'issued', header: '已开', show: (s) => formatAmount(s.issuedCents) },
  { key: 'over', header: '其中要红冲', show: (s) => red(s.overCents) },
  { key: 'uninvoiced', header: '没开', show: (s) => <b>{formatAmount(s.uninvoicedCents)}</b> },
  { key: 'requested', header: '其中申请中', show: (s) => formatAmount(s.requestedCents) },
  { key: 'redCount', header: '要红冲张数', show: (s) => (s.redCount > 0 ? <Badge tone="clay">{s.redCount} 张</Badge> : '0') },
];
const DAY_COLUMNS: DataColumn<InvoiceReconDay>[] = [
  { key: 'date', header: '营业日', cell: (d) => <span className="num font-semibold">{d.date}</span>, sticky: 'left' },
  ...SUMS.map((c) => ({ key: c.key, header: c.header, cell: c.show, numeric: true })),
];
const ITEM_COLUMNS: DataColumn<InvoiceReconItem>[] = [
  {
    key: 'no',
    header: '单号',
    cell: (i) => (
      <>
        <span className="num font-semibold">{i.no}</span>
        <span className="block text-[12px] text-ink-3">
          {INVOICE_SOURCE_LABELS[i.type]} · <span className="num">{i.date}</span>
        </span>
      </>
    ),
  },
  { key: 'received', header: '实收', cell: (i) => formatAmount(i.receivedCents), numeric: true },
  { key: 'refunded', header: '已退', cell: (i) => formatAmount(i.refundedCents), numeric: true },
  { key: 'invoiceable', header: '可开', cell: (i) => formatAmount(i.invoiceableCents), numeric: true },
  { key: 'issued', header: '已开', cell: (i) => formatAmount(i.issuedCents), numeric: true },
  { key: 'over', header: '要红冲', cell: (i) => red(i.overCents), numeric: true },
  { key: 'uninvoiced', header: '没开', cell: (i) => formatAmount(i.uninvoicedCents), numeric: true },
  {
    key: 'state',
    header: '状态',
    cell: (i) => (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {i.voided && <Badge tone="clay">已反结账</Badge>}
        <InvoiceMarkBadge mark={i.mark} />
        {i.mark?.invoiceNo && <span className="num text-[12px] text-ink-3">{i.mark.invoiceNo}</span>}
      </span>
    ),
  },
];

export function InvoiceReconPanel() {
  const { today } = useSession();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [day, setDay] = useState<string | null>(null);
  const problem = !from || !to ? '请选择日期' : from > to ? '开始日期不能晚于结束日期' : days(from, to) > INVOICE_RECON_MAX_DAYS ? `一次最多看 ${INVOICE_RECON_MAX_DAYS} 天` : null;
  const recon = useQuery({
    queryKey: ['sales-invoices', 'recon', from, to],
    queryFn: () => api.get<InvoiceRecon>(`/api/erp/sales-invoices/recon?from=${from}&to=${to}`),
    enabled: !problem,
  });
  const items = useQuery({
    queryKey: ['sales-invoices', 'recon-items', day],
    queryFn: () => api.get<InvoiceReconItem[]>(`/api/erp/sales-invoices/recon/items?date=${day}`),
    enabled: day !== null,
  });
  const d = problem ? undefined : recon.data;
  return (
    <div className="space-y-4" data-testid="invoice-recon">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="从" htmlFor="recon-from">
          <Input id="recon-from" type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} fullWidth={false} className="h-9 w-40" />
        </Field>
        <Field label="到" htmlFor="recon-to">
          <Input id="recon-to" type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} fullWidth={false} className="h-9 w-40" />
        </Field>
        <Button
          variant="secondary"
          icon={<Download className="size-4" />}
          disabled={!!problem || !d}
          onClick={() => downloadUrl(`/api/erp/sales-invoices/recon/export?from=${from}&to=${to}`)}
          data-testid="invoice-recon-export"
        >
          导出 CSV
        </Button>
        {problem && <span className="pb-2 text-[12.5px] font-semibold text-clay">{problem}</span>}
      </div>
      <p className="text-[12.5px] text-ink-3">
        当前门店，按充值、结账的营业日列；发票也记在那一天，不按开票日。可开 = 充值实收 − 退储值 + 结账的现金类收款（减退款，反结账的不算）。储值付的在充值时开，不重复算；协议单位回款不在这张表。
      </p>
      {d && d.duplicates.length > 0 && (
        <Notice tone="warning" title={`有 ${d.duplicates.length} 个发票号码登记在几笔上，请核对`} data-testid="invoice-recon-duplicates">
          <ul className="space-y-0.5">
            {d.duplicates.map((x) => (
              <li key={`${x.invoiceNo}-${x.requests[0]!.requestNo}`} className="break-all">
                <span className="num font-semibold">{x.invoiceNo}</span>：{x.requests.map((r) => `${INVOICE_SOURCE_LABELS[r.sourceType]} ${r.sourceNo}（¥${formatAmount(r.amountCents)}）`).join('、')}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {!problem && (
        <DataTable
          columns={DAY_COLUMNS}
          rows={d?.days}
          rowKey={(r) => r.date}
          onRowClick={(r) => setDay(r.date)}
          rowLabel={(r) => `${r.date} 的逐笔`}
          rowTestId={(r) => `invoice-recon-day-${r.date}`}
          onPage
          caption="逐日开票对账"
          empty="这几天没有充值，也没有能开票的结账"
          failed={recon.isError}
          onRetry={() => void recon.refetch()}
          retrying={recon.isFetching}
          failedTitle={`对账表取不回来：${recon.error ? errorMessage(recon.error) : ''}`}
          footer={
            d && (
              <tr className="font-bold" data-testid="invoice-recon-totals">
                <td className="px-3 py-2.5">合计</td>
                {SUMS.map((c) => (
                  <td key={c.key} className="num px-3 py-2.5 text-right">
                    {c.show(d.totals)}
                  </td>
                ))}
              </tr>
            )
          }
          testId="invoice-recon-days"
        />
      )}
      {d && d.red.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-[14px] font-bold text-clay">要红冲的 {d.red.length} 张</h3>
          <DataTable columns={ITEM_COLUMNS} rows={d.red} rowKey={(i) => `${i.type}-${i.id}`} onPage caption="要红冲的发票" testId="invoice-recon-red" />
        </section>
      )}
      <Dialog open={day !== null} onClose={() => setDay(null)} title={`${day ?? ''} 逐笔`} description="这一天的充值与能开票的结账，合计与对账表那一行一致。" width="max-w-4xl" footer={null}>
        <DataTable
          columns={ITEM_COLUMNS}
          rows={items.data}
          rowKey={(i) => `${i.type}-${i.id}`}
          empty="这一天没有"
          failed={items.isError}
          onRetry={() => void items.refetch()}
          retrying={items.isFetching}
          caption="当天逐笔"
          testId="invoice-recon-items"
        />
      </Dialog>
    </div>
  );
}

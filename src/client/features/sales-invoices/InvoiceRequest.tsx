// 8.0.21 申请开票（docs/FINANCE_V8021.md 第 3 节，CW-B）：前台结账记录、会员充值记录、协议单位回款上的「申请开票」。
// 可开金额由服务端算（CW13）；同一笔只能有一张申请中 / 已开的。提交走 ERP 的「结果待确认」（业务类型 invoice_request）。

import { useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { FileOutput } from 'lucide-react';
import { centsToInput, formatAmount, parseYuan } from '@shared/money';
import {
  INVOICE_SOURCE_LABELS,
  SALES_INVOICE_KIND_LABELS,
  SALES_INVOICE_STATUS_LABELS,
  TAX_NO_PATTERN,
  canOpenInvoice,
  type InvoiceMark,
  type InvoiceSourceInfo,
  type InvoiceSourceType,
  type InvoiceTitleType,
  type SalesInvoice,
  type SalesInvoiceKind,
} from '@shared/sales-invoices';
import { api, errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { formatDateTime } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Notice, Segmented, Skeleton } from '../../components/ui';
import { useErpSubmit } from '../inventory/useErpSubmit';
import { TextField, MoneyField } from '../inventory/formParts';

const STATUS_TONE = { requested: 'lake', issued: 'pine', rejected: 'clay', voided: 'neutral' } as const;

export function SalesInvoiceStatus({ inv }: { inv: SalesInvoice }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={STATUS_TONE[inv.status]}>
        {inv.issuedVia === 'sending' && inv.status === 'requested' ? (inv.allinpay ? inv.allinpay.label : '服务商开票中') : SALES_INVOICE_STATUS_LABELS[inv.status]}
      </Badge>
      {inv.allinpay && inv.issuedVia !== 'sending' && inv.allinpay.label !== '没交通联' && (
        <Badge tone={/失败|没收到/.test(inv.allinpay.label) ? 'clay' : inv.allinpay.reversing ? 'yuzu' : 'lake'}>{inv.allinpay.label}</Badge>
      )}
      {inv.status === 'issued' && inv.sourceVoided && <Badge tone="clay">来源已作废，要红冲</Badge>}
      {inv.status === 'issued' && !inv.sourceVoided && inv.sourceReduced && <Badge tone="clay">开票后退了款，要红冲</Badge>}
      {inv.status === 'requested' && (inv.sourceVoided || inv.sourceReduced) && <Badge tone="clay">金额超过现在可开的，要驳回重申</Badge>}
    </span>
  );
}

/** 申请、处理以后：开票页，还有流水、会员的充值记录、结账记录上的「已开票 / 未开票」一起刷新 */
export const refreshInvoiceViews = (qc: QueryClient) =>
  Promise.all([['sales-invoices'], ['ledger'], ['activity'], ['frontdesk', 'checkouts'], ['frontdesk', 'checkout']].map((queryKey) => qc.invalidateQueries({ queryKey })));

const sourceKey = (type: InvoiceSourceType, id: number) => ['sales-invoices', 'source', type, id] as const;

/** mark：列表、详情带回来的开票状态，没有能开的不放按钮（canOpenInvoice）；手上没有这个状态的不传，照旧放 */
export function InvoiceRequestButton({ sourceType, sourceId, mark, size = 'sm' }: { sourceType: InvoiceSourceType; sourceId: number; mark?: InvoiceMark | null; size?: 'sm' | 'md' }) {
  const [open, setOpen] = useState(false);
  if (!open && !canOpenInvoice(mark)) return null;
  return (
    <>
      <Button
        size={size}
        variant="ghost"
        icon={<FileOutput className="size-4" />}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        data-testid={`invoice-request-${sourceType}-${sourceId}`}
      >
        开票
      </Button>
      <InvoiceRequestDialog open={open} sourceType={sourceType} sourceId={sourceId} onClose={() => setOpen(false)} />
    </>
  );
}

export function InvoiceRequestDialog({ open, sourceType, sourceId, onClose }: { open: boolean; sourceType: InvoiceSourceType; sourceId: number; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const info = useQuery({ queryKey: sourceKey(sourceType, sourceId), queryFn: () => api.get<InvoiceSourceInfo>(`/api/invoice-requests/source?type=${sourceType}&id=${sourceId}`), enabled: open });
  const pending = useErpPending(['invoice_request']);
  const [titleType, setTitleType] = useState<InvoiceTitleType>('personal');
  const [title, setTitle] = useState('');
  const [taxNo, setTaxNo] = useState('');
  const [kind, setKind] = useState<SalesInvoiceKind>('normal');
  const [amount, setAmount] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const { submit: send, busy, error, setError } = useErpSubmit('invoice_request', { onSettled: () => refreshInvoiceViews(qc) });
  const [filledFor, setFilledFor] = useState<number | null>(null);
  useResetOnOpen(open, () => {
    setTitleType(sourceType === 'ar_collection' ? 'company' : 'personal');
    setTitle('');
    setTaxNo('');
    setKind('normal');
    setAmount('');
    setEmail('');
    setPhone('');
    setNote('');
    setError(null);
    setFilledFor(null);
  });
  const d = info.data;
  if (d && filledFor !== d.id && open) {
    setFilledFor(d.id);
    setAmount(d.invoiceableCents > 0 ? centsToInput(d.invoiceableCents) : '');
    if (d.partyName) setTitle(d.partyName);
  }
  const cents = amount.trim() ? parseYuan(amount) : null;
  const tax = taxNo.trim().toUpperCase().replace(/\s/g, '');
  const problem = !d
    ? null
    : d.voided
      ? '这一笔已反结账或作废，不能申请'
      : d.active
        ? '这一笔已经有开票申请'
        : d.invoiceableCents <= 0
          ? '这一笔没有能开票的金额'
          : !title.trim()
            ? '请填写抬头'
            : titleType === 'company' && tax && !TAX_NO_PATTERN.test(tax)
              ? '税号是 15–20 位数字或大写字母'
              : kind === 'special' && !tax
                ? '专票要填税号'
                : !cents || cents <= 0
                  ? '请填写开票金额'
                  : cents > d.invoiceableCents
                    ? `开票金额不能超过可开的 ¥${formatAmount(d.invoiceableCents)}`
                    : pending.length > 0
                      ? '上一份申请结果待确认，请先在上面查回或作废'
                      : null;
  const submit = async () => {
    if (!d || problem) return;
    await send({
      url: '/api/invoice-requests',
      body: {
        sourceType,
        sourceId,
        amountCents: cents,
        titleType,
        title: title.trim(),
        taxNo: titleType === 'company' ? tax : '',
        email: email.trim(),
        phone: phone.trim(),
        invoiceKind: titleType === 'company' ? kind : 'normal',
        note: note.trim(),
      },
      summary: `${INVOICE_SOURCE_LABELS[sourceType]} ${d.no} 开票 ¥${formatAmount(cents!)}`,
      ok: () => toast({ tone: 'success', title: '已提交开票申请', body: '财务在 ERP「开票」里处理；开好以后这里看得到发票号码' }),
      unsure: { tone: 'error', title: '开票申请没收到结果', body: '记在这个窗口上方的「结果待确认」里，查回或按原内容重新提交' },
    });
  };
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={d ? `开票 · ${INVOICE_SOURCE_LABELS[sourceType]} ${d.no}` : '开票'}
      description="给客人开发票：这里只登记申请，财务开好以后填发票号码。同一笔只能开一次，开错了由财务作废后重新申请。"
      footer={
        <>
          {problem && d && !d.active && <span className="mr-auto text-[12.5px] font-semibold text-clay">{problem}</span>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {d?.active ? '关闭' : '取消'}
          </Button>
          {d && !d.active && !d.voided && (
            <Button variant="primary" loading={busy} disabled={!!problem} onClick={() => void submit()} data-testid="invoice-request-submit">
              提交申请
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4" data-testid="invoice-request-dialog">
        <ErpPendingPanel types={['invoice_request']} onFound={() => void info.refetch()} />
        {!d ? (
          info.error ? (
            <LoadFailed title={`可开票的金额取不回来：${errorMessage(info.error)}`} onRetry={() => void info.refetch()} retrying={info.isFetching} testId="invoice-request-error" />
          ) : (
            <Skeleton className="h-40" />
          )
        ) : (
          <>
            <div className="rounded-lg bg-paper-2/60 px-4 py-3 text-[13px]">
              <p>
                可开金额 <span className="num text-[15px] font-bold">¥{formatAmount(d.invoiceableCents)}</span>
                <span className="ml-2 text-ink-3">{d.date}</span>
              </p>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{d.basis.join('；')}</p>
            </div>
            {d.active ? (
              <ActiveCard inv={d.active} />
            ) : d.voided ? (
              <Notice tone="warning" title="这一笔已反结账或作废，不能申请开票" />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="抬头类型" className="sm:col-span-2">
                  <Segmented
                    ariaLabel="抬头类型"
                    value={titleType}
                    onChange={(v) => {
                      setTitleType(v);
                      if (v === 'personal') setKind('normal');
                    }}
                    options={[
                      { value: 'personal', label: '个人' },
                      { value: 'company', label: '单位' },
                    ]}
                  />
                </Field>
                <TextField label="抬头" id="ir-title" value={title} onValue={setTitle} maxLength={100} className="h-10" data-testid="ir-title" fieldClassName="sm:col-span-2" />
                {titleType === 'company' && (
                  <>
                    <TextField label="税号" id="ir-tax" value={taxNo} onValue={setTaxNo} maxLength={24} className="num h-10" data-testid="ir-tax" hint="统一社会信用代码；普票可以不填" />
                    <Field label="发票种类">
                      <Segmented
                        ariaLabel="发票种类"
                        value={kind}
                        onChange={setKind}
                        options={[
                          { value: 'normal', label: '普票' },
                          { value: 'special', label: '专票' },
                        ]}
                      />
                    </Field>
                  </>
                )}
                <MoneyField label="开票金额" id="ir-amount" value={amount} onValue={setAmount} data-testid="ir-amount" hint="默认可开的全部，可以少开" />
                <TextField label="接收邮箱" id="ir-email" type="email" value={email} onValue={setEmail} maxLength={100} className="h-10" hint="电子发票发到这里（可选）" />
                <TextField label="手机号" id="ir-phone" value={phone} onValue={setPhone} maxLength={20} className="num h-10" hint="可选" />
                <TextField label="备注" id="ir-note" value={note} onValue={setNote} maxLength={200} placeholder="可选" className="h-10" />
              </div>
            )}
            {d.history.filter((h) => h.id !== d.active?.id).length > 0 && (
              <div>
                <p className="mb-1 text-[12.5px] font-semibold text-ink-2">以前的申请</p>
                <ul className="space-y-1 text-[12.5px] text-ink-3">
                  {d.history
                    .filter((h) => h.id !== d.active?.id)
                    .map((h) => (
                      <li key={h.id} className="flex flex-wrap items-center gap-2">
                        <span className="num">{h.requestNo}</span>
                        <SalesInvoiceStatus inv={h} />
                        <span>{h.rejectReason ?? h.voidReason ?? ''}</span>
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

function ActiveCard({ inv }: { inv: SalesInvoice }) {
  return (
    <div className="rounded-lg border border-line px-4 py-3 text-[13px]" data-testid="invoice-request-active">
      <p className="flex flex-wrap items-center gap-2">
        <span className="num font-semibold">{inv.requestNo}</span>
        <SalesInvoiceStatus inv={inv} />
        <span className="num font-bold">¥{formatAmount(inv.amountCents)}</span>
      </p>
      <p className="mt-1 text-ink-2">
        {inv.title}
        {inv.taxNo ? ` · ${inv.taxNo}` : ''} · {SALES_INVOICE_KIND_LABELS[inv.invoiceKind]}
      </p>
      {inv.status === 'issued' && (
        <p className="num mt-1 text-ink-2">
          发票号码 {inv.invoiceNo} · 开票日 {inv.invoiceDate}
        </p>
      )}
      <p className="mt-1 text-[12px] text-ink-3">
        {inv.requestedByName} 申请于 {formatDateTime(inv.requestedAt)}
        {inv.handledByName && inv.handledAt ? ` · ${inv.handledByName} 处理于 ${formatDateTime(inv.handledAt)}` : ''}
      </p>
    </div>
  );
}

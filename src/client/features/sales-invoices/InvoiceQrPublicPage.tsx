// 结账单开票码（8.3.35 I20，docs/CASHIER_V8326.md 第 23 节）：客人扫结账小票上的码打开（不用登录），看这一笔能开多少、填抬头申请开票、
// 看进度，开好的发票有文件的直接下载。只有门店、单号、时间与金额，不给消费明细。
// 提交前先把这一次的编号与内容存在手机上（存不了就不发）；没收到结果（断网、服务器出错）时只能原样重提（同一个编号，服务端只记一张），
// 刷新以后也在。同一笔同时只能有一张申请中 / 已开的（库里唯一索引兜底），所以不会重复开。

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { formatAmount } from '@shared/money';
import { SALES_INVOICE_KIND_LABELS, TAX_NO_PATTERN, type InvoiceQrView, type InvoiceTitleType, type SalesInvoiceKind } from '@shared/sales-invoices';
import { ApiError, isRejected } from '../../lib/api';
import { formatDateTime, uuid } from '../../lib/utils';
import { Badge, Button, Field, Input, Notice, Segmented, Skeleton } from '../../components/ui';

const yuan = (cents: number) => `¥${formatAmount(cents)}`;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 没收到结果：断网、服务器出错（这一次可能已经生效） */
class Uncertain extends Error {}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  } catch {
    if (init?.method === 'POST') throw new Uncertain('网络断了，没收到结果');
    throw new Error('网络不通，请稍后再试');
  }
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (res.ok) return body as T;
  const error = new ApiError(res.status, body?.error?.code ?? 'HTTP_ERROR', body?.error?.message ?? `出错了（${res.status}），请稍后再试`);
  // 写请求服务器出错（不是明确拒绝的）：这一次可能已经生效
  if (init?.method === 'POST' && !isRejected(error)) throw new Uncertain('服务器出错，没收到结果');
  throw error;
}

interface Draft {
  clientKey: string;
  amountCents: number;
  titleType: InvoiceTitleType;
  title: string;
  taxNo: string;
  invoiceKind: SalesInvoiceKind;
  email: string;
  phone: string;
  note: string;
}

const draftKey = (token: string) => `yuzu.invoice-qr.${token}`;
function loadDraft(token: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(token));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}
/** 存好并读回核对；存不了返回 false（不发请求） */
function saveDraft(token: string, d: Draft): boolean {
  try {
    const raw = JSON.stringify(d);
    localStorage.setItem(draftKey(token), raw);
    return localStorage.getItem(draftKey(token)) === raw;
  } catch {
    return false;
  }
}
function clearDraft(token: string) {
  try {
    localStorage.removeItem(draftKey(token));
  } catch {
    // 存不了也删不了：下次打开照样按服务端的进度显示
  }
}

export function InvoiceQrPublicPage() {
  const { token = '' } = useParams();
  const url = `/api/public/invoice-qr/${encodeURIComponent(token)}`;
  const [view, setView] = useState<InvoiceQrView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [titleType, setTitleType] = useState<InvoiceTitleType>('personal');
  const [title, setTitle] = useState('');
  const [taxNo, setTaxNo] = useState('');
  const [kind, setKind] = useState<SalesInvoiceKind>('normal');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 没收到结果的那一次（只能原样重提） */
  const [pending, setPending] = useState<Draft | null>(() => loadDraft(token));

  const reload = useCallback(async () => {
    try {
      const v = await call<InvoiceQrView>(url);
      setView(v);
      setLoadError(null);
      // 这一笔已经有申请中 / 已开的：没收到结果的那一次不用再提了（是它也好、不是它也好，同一笔只能有一张）
      if (v.active) {
        clearDraft(token);
        setPending(null);
      }
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [url, token]);
  useEffect(() => {
    document.title = '开具电子发票';
    void reload();
  }, [reload]);

  const tax = taxNo.trim().toUpperCase().replace(/\s/g, '');
  const problem = !title.trim()
    ? '请填写发票抬头'
    : titleType === 'company' && tax && !TAX_NO_PATTERN.test(tax)
      ? '税号是 15–20 位数字或大写字母'
      : titleType === 'company' && kind === 'special' && !tax
        ? '专票要填税号'
        : !EMAIL.test(email.trim())
          ? '请填写接收电子发票的邮箱'
          : phone.trim() && !/^[0-9+\-\s]{6,20}$/.test(phone.trim())
            ? '手机号格式不对'
            : null;

  const send = async (d: Draft) => {
    setBusy(true);
    setError(null);
    try {
      setView(await call<InvoiceQrView>(`${url}/request`, { method: 'POST', body: JSON.stringify(d) }));
      clearDraft(token);
      setPending(null);
    } catch (e) {
      if (e instanceof Uncertain) setPending(d);
      else {
        // 明确拒绝：按服务端现在的进度重新显示（之前那次已经生效的，这里会显示申请中）
        setError((e as Error).message);
        if (!pending) clearDraft(token);
        await reload();
      }
    } finally {
      setBusy(false);
    }
  };
  const submit = () => {
    if (!view || problem) return;
    const d: Draft = {
      clientKey: uuid(),
      amountCents: view.invoiceableCents,
      titleType,
      title: title.trim(),
      taxNo: titleType === 'company' ? tax : '',
      invoiceKind: titleType === 'company' ? kind : 'normal',
      email: email.trim(),
      phone: phone.trim(),
      note: note.trim(),
    };
    if (!saveDraft(token, d)) {
      setError('这个浏览器不让保存填写的内容（例如无痕模式），为免重复提交没有发出；请换个浏览器打开，或请门店前台帮您申请');
      return;
    }
    void send(d);
  };

  return (
    <div className="min-h-screen bg-paper px-4 py-6 text-ink">
      <div className="mx-auto max-w-md space-y-4" data-testid="invoice-qr-page">
        {loadError && !view ? (
          <Notice tone="error" title={loadError} />
        ) : !view ? (
          <Skeleton className="h-80" />
        ) : (
          <>
            <header className="space-y-1">
              <p className="text-[13px] text-ink-3">{view.storeName}</p>
              <h1 className="text-[20px] font-bold">开具电子发票</h1>
            </header>
            <div className="rounded-xl border border-line bg-card px-4 py-3 text-[14px]">
              <p className="flex justify-between">
                <span className="text-ink-3">结账单</span>
                <span className="num">{view.checkoutNo}</span>
              </p>
              <p className="mt-1 flex justify-between">
                <span className="text-ink-3">结账时间</span>
                <span className="num">{formatDateTime(view.checkoutAt)}</span>
              </p>
              <p className="mt-1 flex justify-between">
                <span className="text-ink-3">可开票金额</span>
                <span className="num text-[16px] font-bold" data-testid="invoice-qr-amount">
                  {yuan(view.invoiceableCents)}
                </span>
              </p>
              <p className="mt-1 text-[12px] text-ink-3">现金、微信、支付宝、银行卡的实收（减去退款）；储值在充值时开，团购券、店内券不开票。</p>
            </div>
            {view.active ? (
              <div className="rounded-xl border border-line bg-card px-4 py-3 text-[14px]" data-testid="invoice-qr-active">
                <p className="flex items-center gap-2">
                  <Badge tone={view.active.status === 'issued' ? 'pine' : 'lake'}>{view.active.status === 'issued' ? '已开票' : '已提交，等门店开票'}</Badge>
                  <span className="num text-ink-3">{view.active.requestNo}</span>
                </p>
                <p className="mt-2">
                  {view.active.title} · {SALES_INVOICE_KIND_LABELS[view.active.invoiceKind]} · <span className="num font-semibold">{yuan(view.active.amountCents)}</span>
                </p>
                {view.active.status === 'issued' ? (
                  <>
                    <p className="num mt-1 text-ink-2">
                      发票号码 {view.active.invoiceNo} · 开票日 {view.active.invoiceDate}
                    </p>
                    {view.active.hasFile && (
                      <a className="mt-2 inline-block font-semibold text-pine underline" href={`${url}/file`} target="_blank" rel="noreferrer" data-testid="invoice-qr-file">
                        下载发票
                      </a>
                    )}
                  </>
                ) : (
                  <p className="mt-1 text-[12.5px] text-ink-3">开好以后发到您填的邮箱；也可以再扫这个码看进度。抬头填错了请联系门店前台。</p>
                )}
              </div>
            ) : view.voided ? (
              <Notice tone="warning" title="这一笔已反结账，不能开票">
                请联系门店前台
              </Notice>
            ) : view.invoiceableCents <= 0 ? (
              <Notice tone="info" title="这一笔没有能开票的金额">
                储值消费在充值时开票；团购券、店内券不开票
              </Notice>
            ) : pending ? (
              <div className="space-y-3 rounded-xl border border-clay/40 bg-card px-4 py-3" data-testid="invoice-qr-pending">
                <Notice tone="warning" title="刚才的申请没收到结果">
                  可能已经提交成功，也可能没有。请按原样再提交一次（不会重复开票）。
                </Notice>
                <p className="text-[13px]">
                  {pending.title} · {SALES_INVOICE_KIND_LABELS[pending.invoiceKind]} · {pending.email}
                </p>
                <Button variant="primary" loading={busy} onClick={() => void send(pending)} className="w-full" data-testid="invoice-qr-resubmit">
                  原样再提交一次
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                {view.lastRejected && (
                  <Notice tone="warning" title={`上次的申请 ${view.lastRejected.requestNo} 被退回`}>
                    {view.lastRejected.reason}
                  </Notice>
                )}
                <Field label="抬头类型">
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
                <Field label="发票抬头" htmlFor="iq-title">
                  <Input id="iq-title" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} className="h-11" data-testid="iq-title" />
                </Field>
                {titleType === 'company' && (
                  <>
                    <Field label="税号" htmlFor="iq-tax" hint="统一社会信用代码；普票可以不填">
                      <Input id="iq-tax" value={taxNo} maxLength={24} onChange={(e) => setTaxNo(e.target.value)} className="num h-11" data-testid="iq-tax" />
                    </Field>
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
                <Field label="接收邮箱" htmlFor="iq-email" hint="电子发票发到这里">
                  <Input id="iq-email" type="email" value={email} maxLength={100} onChange={(e) => setEmail(e.target.value)} className="h-11" data-testid="iq-email" />
                </Field>
                <Field label="手机号" htmlFor="iq-phone" hint="可选，开票有问题时联系您">
                  <Input id="iq-phone" inputMode="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} className="num h-11" />
                </Field>
                <Field label="备注" htmlFor="iq-note">
                  <Input id="iq-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="可选" className="h-11" />
                </Field>
                {problem && <p className="text-[12.5px] font-semibold text-clay">{problem}</p>}
                <Button variant="primary" loading={busy} disabled={!!problem} onClick={submit} className="h-11 w-full" data-testid="invoice-qr-submit">
                  申请开票 {yuan(view.invoiceableCents)}
                </Button>
              </div>
            )}
            {error && <Notice tone="error" title={error} />}
          </>
        )}
      </div>
    </div>
  );
}

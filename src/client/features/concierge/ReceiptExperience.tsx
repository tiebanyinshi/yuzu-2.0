import { receiptSubmission } from './receipt-submission';
import { useCan } from '../../lib/session';
import { money } from './format';
import { conciergeFetch as fetch } from './api';

import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Check, ChevronRight, CircleHelp, Eye, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import type { Receipt, CatalogItem, WorkspaceData } from './types';
import { runReceiptOcr } from './receipt-ocr';
import { matchCatalogName, reviewReceipt, catalogDisplayName } from './receipt-review';
import { CatalogApprovalPanel } from './CatalogManager';
import type { SaveCatalog } from './CatalogManager';
import { Options } from '../../components/ui';
import { Field, iso } from './WorkspaceParts';
import { EvidenceImages } from './ReceiptEvidence';
import { Dialog, Notice, date, displayMoney, DETAILS_LABELS, detailTime, localTime } from './ReceiptParts';
import { applyDraftCatalog, inputReceiptItems, moneyCents } from './receipt-input';
import type { ReceiptDraft, ReceiptDetailsInput, ReceiptItemInput, ReceiptTotalsInput, PaymentInput } from './receipt-input';

export { EvidenceImages, prepareEvidence } from './ReceiptEvidence';
export { BalanceDetail } from './BalanceDetail';
export { ReceiptDetail } from './ReceiptDetail';
export type { ReceiptDraft, ReceiptDetailsInput, ReceiptItemInput, ReceiptTotalsInput, PaymentInput } from './receipt-input';

const EMPTY_DETAILS: ReceiptDetailsInput = {
  cashier: '',
  shift: '',
  wristbands: '',
  partySize: '',
  printCount: '',
  printedAt: '',
  printedBy: '',
  coupons: '',
};
const METHOD_OPTIONS = ['会员扣卡', '微信', '支付宝', '现金', '银行卡', '其他待核'];
function value(n: number | null | undefined) {
  return n == null ? '' : (n / 100).toFixed(2);
}
function day(s: string) {
  return localTime(s).slice(0, 10);
}
function normalizeMethod(s: string) {
  return /会员|储值|余额|卡扣|扣卡/.test(s) ? '会员扣卡' : s.includes('微信') ? '微信' : s.includes('支付宝') ? '支付宝' : s.includes('银行卡') ? '银行卡' : s.includes('现金') ? '现金' : '其他待核';
}

export function ReceiptEditor({
  receipt,
  seed,
  data,
  busy,
  error,
  onClose,
  onSave,
  onSaveCatalog,
}: {
  receipt?: Receipt;
  seed?: ReceiptDraft;
  data: WorkspaceData;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => Promise<boolean>;
  onSaveCatalog: SaveCatalog;
}) {
  const canNative = useCan();
  const [nativeCheckoutId, setNativeCheckoutId] = useState(receipt?.nativeCheckoutId ? String(receipt.nativeCheckoutId) : '');
  const catalog = data.catalog || [];
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const [memberId, setMemberId] = useState(receipt?.memberId || seed?.memberId || '');
  const [number, setNumber] = useState(receipt?.number || seed?.number || '');
  const [store, setStore] = useState(receipt?.store || seed?.store || '');
  const [occurredAt, setOccurredAt] = useState(localTime(receipt?.occurredAt || seed?.occurredAt));
  const [occurredEdited, setOccurredEdited] = useState(false);
  const [kind, setKind] = useState<Receipt['kind']>(receipt?.kind || '结算单');
  const [status, setStatus] = useState<Receipt['status']>(receipt?.status || '待核对');
  const [total, setTotal] = useState(receipt ? value(receipt.amountCents) : seed?.amount || '');
  const [payments, setPayments] = useState<PaymentInput[]>(
    receipt?.payments.length
      ? receipt.payments.map((p) => ({
          method: normalizeMethod(p.method),
          amount: value(p.amountCents),
          memberId: p.memberId,
          originalMethod: p.originalMethod || p.method,
        }))
      : seed?.payments?.length
        ? seed.payments.map((p) => ({
            ...p,
            method: normalizeMethod(p.method),
            memberId: p.memberId || '',
            originalMethod: p.originalMethod || p.method,
          }))
        : [
            {
              method: '其他待核',
              amount: '',
              memberId: '',
              originalMethod: '',
            },
          ],
  );
  const [itemsTouched, setItemsTouched] = useState(false);
  const legacyConfirmed = receipt?.status === '已确认' && receipt.items === undefined;
  const [items, setItems] = useState<ReceiptItemInput[]>(() => {
    const rows =
      receipt?.items?.map((i) => ({
        name: i.name,
        quantity: i.quantity,
        unitPrice: value(i.unitPriceCents),
        amount: value(i.amountCents),
        rawText: i.rawText,
        ocrName: i.ocrName ?? i.name,
        catalogItemId: i.catalogItemId || '',
        packageIncluded: !!i.packageIncluded,
      })) ||
      seed?.items ||
      [];
    return receipt && ['已确认', '已作废'].includes(receipt.status)
      ? rows.map((i) => ({
          ...i,
          unitPrice: i.unitPrice ?? '',
          amount: i.amount ?? '',
          rawText: i.rawText ?? '',
        }))
      : applyDraftCatalog(rows, catalog);
  });
  const [totals, setTotals] = useState<ReceiptTotalsInput>(
    receipt?.totals
      ? {
          subtotal: value(receipt.totals.subtotalCents),
          due: value(receipt.totals.dueCents),
          rounding: value(receipt.totals.roundingCents),
          paid: value(receipt.totals.paidCents),
        }
      : {
          subtotal: seed?.totals?.subtotal ?? '',
          due: seed?.totals?.due ?? '',
          rounding: seed?.totals?.rounding ?? '',
          paid: seed?.totals?.paid ?? '',
        },
  );
  const [details, setDetails] = useState<ReceiptDetailsInput>(() => {
    const source = receipt?.details || seed?.details;
    return Object.fromEntries(
      (Object.keys(EMPTY_DETAILS) as Array<keyof ReceiptDetailsInput>).map((k) => [k, k === 'printedAt' ? detailTime(source?.[k] ?? '') : (source?.[k] ?? '')]),
    ) as ReceiptDetailsInput;
  });
  const [warnings, setWarnings] = useState<string[]>(receipt?.warnings || seed?.warnings || []);
  const [itemsText, setItemsText] = useState(receipt?.itemsText || seed?.itemsText || '');
  const [rawText, setRawText] = useState(receipt?.rawText || seed?.rawText || '');
  const [note, setNote] = useState(receipt?.note || '');
  const [originalId, setOriginalId] = useState(receipt?.originalReceiptId || '');
  const [reason, setReason] = useState('');
  const [summaryConfirmed, setSummaryConfirmed] = useState(false);
  const [checkedIssueKeys, setCheckedIssueKeys] = useState<string[]>(receipt?.review?.checkedIssueKeys || seed?.review?.checkedIssueKeys || []);
  const [localError, setLocalError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [showAllItems, setShowAllItems] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [approvalIndex, setApprovalIndex] = useState<number | null>(null);
  const [showMetadata, setShowMetadata] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrMessage, setOcrMessage] = useState('');
  const [ocrCompleted, setOcrCompleted] = useState(false);
  const ocrRunning = useRef(false);
  const uploadIds = receipt?.uploadIds || seed?.uploadIds || [];
  const manager = data.user.role === 'manager';
  const restricted = !!receipt && ['已确认', '已作废'].includes(receipt.status) && !manager;
  const canReRecognize = uploadIds.length > 0 && ['待核对', '待补全', '待复核'].includes(receipt?.status || '待核对') && ['待核对', '待补全', '待复核'].includes(status);
  const currentOccurredAt = !occurredEdited && (receipt?.occurredAt || seed?.occurredAt) ? receipt?.occurredAt || seed?.occurredAt : occurredAt ? iso(occurredAt) : '';
  const snapshot: Partial<Receipt> = {
    ...receipt,
    memberId,
    number,
    store,
    occurredAt: currentOccurredAt || '',
    kind,
    status,
    amountCents: moneyCents(total),
    items: inputReceiptItems(items),
    payments: payments
      .filter((p) => p.amount.trim() !== '')
      .map((p) => ({
        method: p.method,
        amountCents: moneyCents(p.amount) ?? Number.NaN,
        memberId: p.method === '会员扣卡' ? p.memberId : '',
        originalMethod: p.originalMethod,
      })),
    totals: {
      subtotalCents: moneyCents(totals.subtotal),
      dueCents: moneyCents(totals.due),
      roundingCents: moneyCents(totals.rounding, true),
      paidCents: moneyCents(totals.paid),
    },
    details,
    uploadIds,
    rawText,
    itemsText,
    warnings,
    originalReceiptId: originalId,
    note,
  };
  const report = reviewReceipt(snapshot, catalog);
  const currentIssueKeys = new Set(report.issues.map((i) => i.key));
  const pendingIssues = report.issues.filter((i) => i.blocking && (i.requiresFix || !checkedIssueKeys.includes(i.key)));
  const itemIssueIndexes = new Set(report.issues.filter((i) => i.itemIndex !== undefined).map((i) => i.itemIndex!));
  const visibleItems = items.map((item, index) => ({ item, index })).filter((x) => showAllItems || itemIssueIndexes.has(x.index));
  const generalIssues = report.issues.filter((i) => i.itemIndex === undefined);
  const knownItemTotal = items.reduce((n, i) => n + (moneyCents(i.amount) || 0), 0);
  const paymentTotal = payments.reduce((n, p) => n + (moneyCents(p.amount) || 0), 0);
  const headerIssue = generalIssues.some((i) => i.scope === 'header');
  const paymentIssue = generalIssues.some((i) => i.scope === 'payment' || i.scope === 'total');
  const duplicate = data.receipts.find(
    (r) =>
      r.id !== (receipt?.id || seed?.receiptId) &&
      r.number &&
      r.number === number.trim() &&
      r.store === store.trim() &&
      (!r.occurredAt || !occurredAt || day(r.occurredAt) === occurredAt.slice(0, 10)),
  );
  function change() {
    setDirty(true);
    setLocalError('');
    setSummaryConfirmed(false);
  }
  function close() {
    if (busy || ocrRunning.current) return;
    if (dirty && !confirm('有尚未保存的核对内容，确定关闭吗？')) return;
    onClose();
  }
  function updateItem(index: number, key: keyof ReceiptItemInput, v: string | boolean) {
    setItemsTouched(true);
    setItems((old) =>
      old.map((item, i) =>
        i === index
          ? {
              ...item,
              [key]: v,
              ...(key === 'name' ? { catalogItemId: '' } : {}),
            }
          : item,
      ),
    );
    change();
  }
  function chooseCatalog(index: number, item: CatalogItem) {
    setItemsTouched(true);
    setItems((old) =>
      old.map((row, i) =>
        i === index
          ? {
              ...row,
              name: catalogDisplayName(item),
              ocrName: row.ocrName ?? row.name,
              catalogItemId: item.id,
              packageIncluded: item.packageIncluded,
            }
          : row,
      ),
    );
    change();
  }
  function checkIssue(key: string, checked: boolean) {
    setCheckedIssueKeys((old) => (checked ? [...new Set([...old, key])] : old.filter((x) => x !== key)));
    setDirty(true);
    setSummaryConfirmed(false);
  }
  function updatePayment(index: number, key: keyof PaymentInput, v: string) {
    setPayments((old) => old.map((p, i) => (i === index ? { ...p, [key]: v } : p)));
    change();
  }
  function issueControl(issue: (typeof report.issues)[number]) {
    return (
      <div className={`exception-message ${issue.requiresFix ? 'requires-fix' : ''}`} key={issue.key}>
        <CircleHelp size={14} />
        <span>{issue.message}</span>
        {issue.blocking && !issue.requiresFix ? (
          <label>
            <input type="checkbox" checked={checkedIssueKeys.includes(issue.key)} onChange={(e) => checkIssue(issue.key, e.target.checked)} />
            已对照原图核实此异常
          </label>
        ) : issue.requiresFix ? (
          <b>需修正</b>
        ) : (
          <b>提示</b>
        )}
      </div>
    );
  }
  function itemIssueControls(issues: typeof report.issues) {
    const acknowledgment = issues.filter((i) => i.blocking && !i.requiresFix);
    const allChecked = acknowledgment.length > 0 && acknowledgment.every((i) => checkedIssueKeys.includes(i.key));
    return (
      <div className="item-exception-group">
        {issues.map((issue) => (
          <div className={`exception-message ${issue.requiresFix ? 'requires-fix' : ''}`} key={issue.key}>
            <CircleHelp size={14} />
            <span>{issue.message}</span>
            {issue.requiresFix && <b>需修正</b>}
          </div>
        ))}
        {acknowledgment.length > 0 && (
          <label className={`item-exception-ack ${allChecked ? 'acknowledged' : ''}`}>
            <input
              type="checkbox"
              checked={allChecked}
              onChange={(e) => {
                const keys = acknowledgment.map((i) => i.key);
                setCheckedIssueKeys((old) => (e.target.checked ? [...new Set([...old, ...keys])] : old.filter((k) => !keys.includes(k))));
                setDirty(true);
                setSummaryConfirmed(false);
              }}
            />
            <span>
              已对照原图核实以上异常
              <small>本项一次确认；项目字段修改后需重新核实</small>
            </span>
          </label>
        )}
      </div>
    );
  }
  async function recognizeAgain() {
    if (busy || ocrRunning.current || !canReRecognize) return;
    if (dirty && !confirm('重新识别会覆盖当前未保存的识别字段与异常核对状态。关联会员、原图和记录编号不变。是否继续？')) return;
    ocrRunning.current = true;
    setOcrBusy(true);
    setOcrCompleted(false);
    setOcrProgress(0);
    setOcrMessage('正在读取已保存原图');
    setLocalError('');
    try {
      const files: File[] = [];
      for (let i = 0; i < uploadIds.length; i++) {
        setOcrMessage(`正在读取原图 ${i + 1}/${uploadIds.length}`);
        const response = await fetch(`/api/concierge/uploads/${encodeURIComponent(uploadIds[i]!)}`, { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error(`第${i + 1}张原图读取失败，请稍后重试。`);
        const blob = await response.blob();
        const savedUpload = data.uploads.find((u) => u.id === uploadIds[i]);
        const mime = blob.type || savedUpload?.mime || '';
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) throw new Error('原图格式暂不支持重新识别。');
        files.push(new File([blob], `receipt-page-${i + 1}.${mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'}`, { type: mime }));
        setOcrProgress((0.1 * (i + 1)) / uploadIds.length);
      }
      const result = await runReceiptOcr(files, (progress, message) => {
        setOcrProgress(0.1 + 0.9 * Math.min(1, Math.max(0, progress)));
        setOcrMessage(message || '正在重新识别原图');
      });
      setNumber(result.number ?? '');
      setStore(result.store ?? '');
      setOccurredAt(localTime(result.occurredAt));
      setOccurredEdited(true);
      setTotal(result.amount ?? '');
      setRawText(result.rawText);
      setWarnings(result.warnings || []);
      setItemsText(result.itemsText ?? '');
      setItems(applyDraftCatalog(result.items || [], catalogRef.current));
      setItemsTouched(true);
      setTotals({
        subtotal: result.totals?.subtotal ?? '',
        due: result.totals?.due ?? '',
        rounding: result.totals?.rounding ?? '',
        paid: result.totals?.paid ?? '',
      });
      setDetails(
        Object.fromEntries(
          (Object.keys(EMPTY_DETAILS) as Array<keyof ReceiptDetailsInput>).map((k) => [k, k === 'printedAt' ? detailTime(result.details?.[k] ?? '') : (result.details?.[k] ?? '')]),
        ) as ReceiptDetailsInput,
      );
      setPayments(
        result.payments?.length
          ? result.payments.map((p) => ({
              method: normalizeMethod(p.method),
              amount: p.amount,
              originalMethod: 'originalMethod' in p && typeof p.originalMethod === 'string' ? p.originalMethod : p.method,
              memberId: '',
            }))
          : [
              {
                method: '其他待核',
                amount: '',
                originalMethod: '',
                memberId: '',
              },
            ],
      );
      setCheckedIssueKeys([]);
      setSummaryConfirmed(false);
      setDirty(true);
      setShowAllItems(false);
      setApprovalIndex(null);
      setOcrCompleted(true);
      setOcrProgress(1);
      setOcrMessage('识别已填入并匹配名称，请处理标红异常，再确认整单。尚未保存。');
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : '重新识别未完成，原图与此前内容保留。');
      setOcrMessage('识别未完成，原图与此前内容保留。');
    } finally {
      ocrRunning.current = false;
      setOcrBusy(false);
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || ocrRunning.current) return;
    const mode = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('data-submit-mode');
    const keepLegacyItems = legacyConfirmed && !itemsTouched;
    const decision = receiptSubmission({ mode, previousStatus: receipt?.status, kind, status, manager, reason, pendingCount: pendingIssues.length, summaryConfirmed, keepLegacyItems });
    setLocalError('');
    if ('error' in decision) {
      setLocalError(decision.error);
      return;
    }
    await onSave({
      ...(receipt ? { id: receipt.id, version: receipt.version } : seed?.receiptId ? { id: seed.receiptId, version: seed.version } : {}),
      ...(canNative('frontdesk.read') ? { nativeCheckoutId } : {}),
      memberId,
      number: number.trim(),
      store: store.trim(),
      occurredAt: currentOccurredAt || '',
      kind,
      status: decision.status,
      amount: total.trim(),
      payments: payments
        .filter((p) => p.amount.trim() !== '')
        .map((p) => ({
          ...p,
          amount: p.amount.trim(),
          memberId: p.method === '会员扣卡' ? p.memberId : '',
        })),
      ...(keepLegacyItems
        ? {}
        : {
            items: items.map((i) => ({ ...i, ocrName: i.ocrName ?? i.name })),
            review: {
              mode: 'exceptions',
              checkedIssueKeys: checkedIssueKeys.filter((k) => currentIssueKeys.has(k)),
              summaryConfirmed,
            },
          }),
      totals,
      details,
      warnings,
      itemsText,
      rawText,
      note,
      uploadIds,
      originalReceiptId: originalId,
      reason,
    });
  }
  return (
    <Dialog title={receipt ? '核对本单异常' : '识别草稿 · 只处理异常'} subtitle="自动匹配已核准名称，处理标红项，再核对整单。" onClose={close} wide locked={busy || ocrBusy}>
      <form onSubmit={submit} onChange={() => setDirty(true)}>
        <div className="modal-content receipt-editor-content exception-editor-content">
          {(error || localError) && (
            <div className="alert alert-error" role="alert">
              {localError || error}
            </div>
          )}
          {restricted && <Notice>此凭证已确认或作废。普通员工可查看，更正请由管理员处理。</Notice>}
          {duplicate && <Notice warm>发现同门店、同单号记录：{duplicate.number}，请核实是否重复。</Notice>}
          <div className={`exception-overview ${pendingIssues.length ? 'has-issues' : 'is-clear'}`}>
            <div>
              <span>{pendingIssues.length ? <CircleHelp size={23} /> : <ShieldCheck size={23} />}</span>
              <div>
                <strong>{pendingIssues.length ? `${pendingIssues.length}项异常待处理` : '当前没有未处理的必核异常'}</strong>
                <p>
                  共{items.length}项明细 · {report.normalItemIndexes.length}
                  项正常 · 无需逐行勾选
                </p>
              </div>
            </div>
            <button type="button" className="text-btn" onClick={() => setEvidenceOpen((v) => !v)}>
              <Eye size={15} />
              {evidenceOpen ? '收起原图' : '查看原图'}
            </button>
          </div>
          <details className="receipt-evidence-fold" open={evidenceOpen} onToggle={(e) => setEvidenceOpen(e.currentTarget.open)}>
            <summary>
              原始照片与识别原文 <span>{uploadIds.length}张图</span>
            </summary>
            <div className="fold-evidence-grid">
              <EvidenceImages ids={uploadIds} />
              <details className="ocr-text-details">
                <summary>完整识别原文与保留提示</summary>
                <pre>{rawText || '尚无识别原文。'}</pre>
                {warnings.length > 0 && (
                  <ul>
                    {warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
              </details>
            </div>
          </details>
          {canReRecognize && (
            <section className="receipt-rerun-ocr compact-rerun">
              <button type="button" className="text-btn" disabled={busy || ocrBusy} onClick={() => void recognizeAgain()}>
                <RefreshCw size={14} className={ocrBusy ? 'spin' : ''} />
                {ocrBusy ? '正在重新识别…' : '识别不完整？重新识别本单原图'}
              </button>
              {(ocrBusy || ocrCompleted) && (
                <div className="ocr-progress" aria-live="polite">
                  <div>
                    <span>{ocrMessage}</span>
                    <strong>{Math.round(ocrProgress * 100)}%</strong>
                  </div>
                  <progress max={1} value={ocrProgress} />
                  <small>不会另建消费单；结果仍需核对后保存。</small>
                </div>
              )}
            </section>
          )}
          <fieldset className="exception-main-fieldset" disabled={restricted || busy || ocrBusy}>
            <section className="receipt-whole-summary">
              <h3>核对整单</h3>
              <div className="form-grid">
                <Field label="关联接待会员">
                  <select
                    value={memberId}
                    onChange={(e) => {
                      setMemberId(e.target.value);
                      change();
                    }}
                  >
                    <option value="">待核实会员</option>
                    <Options of={data.members} label={(m) => `${m.code} · ${m.name}${m.cardNo ? ` · 卡${m.cardNo}` : ''}`} />
                  </select>
                </Field>
                <Field label="实际结算金额（元）">
                  <div className="amount-input">
                    <span>¥</span>
                    <input
                      value={total}
                      onChange={(e) => {
                        setTotal(e.target.value);
                        change();
                      }}
                      inputMode="decimal"
                      pattern="[0-9]+(\.[0-9]{1,2})?"
                      placeholder="按票面实付核对"
                    />
                  </div>
                </Field>
              </div>
              <div className="receipt-summary-line">
                <span>
                  {store || '门店待核'} · {number || '单号待核'}
                </span>
                <span>{occurredAt ? date(currentOccurredAt) : '时间待核'}</span>
              </div>
            </section>
            {generalIssues.length > 0 && (
              <section className="general-review-issues">
                <h3>整单异常</h3>
                {generalIssues.map(issueControl)}
              </section>
            )}
            <details
              className="receipt-header-fold"
              open={headerIssue || showMetadata}
              onToggle={(e) => {
                if (!headerIssue) setShowMetadata(e.currentTarget.open);
              }}
            >
              <summary>
                票头、单号与详细信息 <span>{headerIssue ? '需补充' : '可展开核对'}</span>
              </summary>
              <div className="form-grid">
                <Field label="门店">
                  <input
                    value={store}
                    onChange={(e) => {
                      setStore(e.target.value);
                      change();
                    }}
                    maxLength={100}
                  />
                </Field>
                <Field label="收银单号">
                  <input
                    value={number}
                    onChange={(e) => {
                      setNumber(e.target.value);
                      change();
                    }}
                    maxLength={100}
                  />
                </Field>
                <Field label="发生时间（中国时间）" wide>
                  <input
                    type="datetime-local"
                    step={1}
                    value={occurredAt}
                    onChange={(e) => {
                      setOccurredAt(e.target.value);
                      setOccurredEdited(true);
                      change();
                    }}
                  />
                </Field>
                <Field label="凭证类型">
                  <select
                    value={kind}
                    onChange={(e) => {
                      setKind(e.target.value as Receipt['kind']);
                      if (e.target.value === '退款单') setStatus('待复核');
                      change();
                    }}
                  >
                    {['结算单', '消费清单', '退款单', '作废单'].map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                </Field>
                <Field label="业务状态">
                  <select
                    value={status}
                    onChange={(e) => {
                      setStatus(e.target.value as Receipt['status']);
                      change();
                    }}
                  >
                    {['待核对', '待补全', '待复核', '已确认', ...(manager && receipt ? ['已作废'] : [])].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </Field>
                {(Object.keys(DETAILS_LABELS) as Array<keyof ReceiptDetailsInput>).map((key) => (
                  <Field key={key} label={DETAILS_LABELS[key]} wide={key === 'coupons' || key === 'wristbands'}>
                    <input
                      value={details[key]}
                      onChange={(e) => {
                        setDetails((d) => ({ ...d, [key]: e.target.value }));
                        change();
                      }}
                      maxLength={key === 'coupons' ? 1000 : 200}
                      placeholder="票面未显示请留空"
                    />
                  </Field>
                ))}
              </div>
            </details>
            <section className="exception-items-section">
              <div className="exception-section-heading">
                <div>
                  <h3>{showAllItems ? '全部项目明细' : '需要处理的项目'}</h3>
                  <span>{showAllItems ? items.length : itemIssueIndexes.size}项</span>
                </div>
                <button type="button" className="text-btn" onClick={() => setShowAllItems((v) => !v)}>
                  {showAllItems ? '只看异常' : `展开全部${items.length}项`}
                  <ChevronRight size={14} />
                </button>
              </div>
              {!catalog.length && (
                <div className="catalog-first-calibration">
                  <ShieldCheck size={18} />
                  <span>{manager ? '名称库尚未校准。首次请对照原图核准常用名称；后续唯一别名即可自动带入。' : '名称库尚未校准，可先对照原图核实本单原名；经理核准常用名称后，下次自动匹配。'}</span>
                </div>
              )}
              <div className="receipt-item-editor exception-item-editor">
                {visibleItems.map(({ item, index }) => {
                  const issues = report.issues.filter((i) => i.itemIndex === index);
                  const match = matchCatalogName(item.name, catalog);
                  const selected = match.status === 'matched' ? match.item : undefined;
                  const candidates = match.candidates.filter((c) => c.active).slice(0, 4);
                  return (
                    <article
                      className={`receipt-item-row ${issues.some((i) => i.requiresFix || (i.blocking && !checkedIssueKeys.includes(i.key))) ? 'has-exception' : issues.length ? 'exception-reviewed' : 'normal-item'}`}
                      key={index}
                    >
                      <div className="receipt-item-row-top">
                        <strong>项目 {index + 1}</strong>
                        <span className={`item-match-state ${selected ? 'matched' : 'unknown'}`}>{selected ? '已核准名称' : match.status === 'ambiguous' ? '名称有歧义' : '名称待校准'}</span>
                        <button
                          type="button"
                          className="text-btn danger-text"
                          onClick={() => {
                            setItemsTouched(true);
                            setItems((v) => v.filter((_, i) => i !== index));
                            setApprovalIndex(null);
                            change();
                          }}
                        >
                          删除
                        </button>
                      </div>
                      <div className="receipt-item-grid">
                        <Field label="项目名称" wide>
                          <input value={item.name} onChange={(e) => updateItem(index, 'name', e.target.value)} maxLength={300} />
                        </Field>
                        <Field label="数量">
                          <input value={item.quantity} onChange={(e) => updateItem(index, 'quantity', e.target.value)} maxLength={80} />
                        </Field>
                        <Field label="项目金额（元）">
                          <input
                            value={item.amount}
                            onChange={(e) => updateItem(index, 'amount', e.target.value)}
                            inputMode="decimal"
                            pattern="[0-9]+(\.[0-9]{1,2})?"
                            placeholder={item.packageIncluded ? '套餐内未单独标价' : '未知留空，需核对'}
                          />
                        </Field>
                      </div>
                      <p className="item-ocr-name">
                        识别原名：{item.ocrName || item.name || '未识别'}
                        {selected?.spec && <span>核准规格：{selected.spec}</span>}
                      </p>
                      {candidates.length > 0 && !selected && (
                        <div className="catalog-candidates">
                          <span>{match.status === 'ambiguous' ? '多个核准项目符合，请选择：' : '可能的核准项目，需你选择：'}</span>
                          {candidates.map((c) => (
                            <button type="button" key={c.id} onClick={() => chooseCatalog(index, c)}>
                              {c.name}
                              {c.spec && <small>{c.spec}</small>}
                              <Check size={12} />
                            </button>
                          ))}
                        </div>
                      )}
                      <label className="package-included-toggle">
                        <input type="checkbox" checked={!!item.packageIncluded} onChange={(e) => updateItem(index, 'packageIncluded', e.target.checked)} />
                        <span>
                          套餐内未单独标价<small>金额保持空白，不补成0</small>
                        </span>
                      </label>
                      {itemIssueControls(issues)}
                      <details className="item-raw-text">
                        <summary>单价与此项原文</summary>
                        <Field label="单价（元，票面没有可留空）">
                          <input value={item.unitPrice} onChange={(e) => updateItem(index, 'unitPrice', e.target.value)} inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?" />
                        </Field>
                        <p>{item.rawText || '此项目没有独立识别原文。'}</p>
                      </details>
                      {manager && (
                        <button type="button" className="text-btn catalog-approve-trigger" onClick={() => setApprovalIndex(approvalIndex === index ? null : index)}>
                          <ShieldCheck size={14} />
                          核准并记住名称
                        </button>
                      )}
                      {manager && approvalIndex === index && (
                        <CatalogApprovalPanel
                          key={`${index}-${selected?.id || 'new'}`}
                          ocrName={item.ocrName || item.name}
                          initialName={item.name}
                          packageIncluded={!!item.packageIncluded}
                          existing={selected}
                          onSave={onSaveCatalog}
                          onCancel={() => setApprovalIndex(null)}
                          onApplied={(approved, fresh) => {
                            setItemsTouched(true);
                            setItems((old) =>
                              applyDraftCatalog(old, fresh).map((row, i) =>
                                i === index
                                  ? {
                                      ...row,
                                      name: catalogDisplayName(approved),
                                      catalogItemId: approved.id,
                                      packageIncluded: approved.packageIncluded,
                                    }
                                  : row,
                              ),
                            );
                            setApprovalIndex(null);
                            change();
                          }}
                        />
                      )}
                    </article>
                  );
                })}
              </div>
              {!visibleItems.length && (
                <div className="normal-items-collapsed">
                  <ShieldCheck size={24} />
                  <strong>{items.length ? `${items.length}项明细已匹配，正常项目已折叠` : '尚无结构化项目'}</strong>
                  <p>{items.length ? '无需逐项勾选，可展开查看全部明细及原识别名。' : '请重新识别或保存待补全，不从整单金额补造项目。'}</p>
                </div>
              )}
              <div className="items-controls">
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setItemsTouched(true);
                    setItems((old) => [
                      ...old,
                      {
                        name: '',
                        ocrName: '',
                        quantity: '',
                        unitPrice: '',
                        amount: '',
                        rawText: '',
                        catalogItemId: '',
                        packageIncluded: false,
                      },
                    ]);
                    setShowAllItems(true);
                    change();
                  }}
                >
                  <Plus size={14} />
                  手工补一项
                </button>
                <span>已记录项目合计 ¥{money(knownItemTotal)} · 与实付分别保存</span>
              </div>
            </section>
            {canNative('frontdesk.read') && (
              <Field label="关联企业结账编号（可选）">
                <input
                  type="number"
                  min="1"
                  value={nativeCheckoutId}
                  onChange={(e) => {
                    setNativeCheckoutId(e.target.value);
                    change();
                  }}
                />
                <small>只关联同一企业会员的结账；不会再次收款或扣余额。</small>
              </Field>
            )}
            <details
              className="payment-review-fold"
              open={paymentIssue || paymentOpen}
              onToggle={(e) => {
                if (!paymentIssue) setPaymentOpen(e.currentTarget.open);
              }}
            >
              <summary>
                支付分录与票面合计 <span>分录合计 ¥{money(paymentTotal)}</span>
              </summary>
              <div className="payment-inputs">
                {payments.map((p, i) => (
                  <div className="payment-input-row" key={i}>
                    <div className="payment-row-top">
                      <span>支付分录 {i + 1}</span>
                      {payments.length > 1 && (
                        <button
                          type="button"
                          className="text-btn danger-text"
                          onClick={() => {
                            setPayments((v) => v.filter((_, n) => n !== i));
                            change();
                          }}
                        >
                          移除
                        </button>
                      )}
                    </div>
                    <div className="payment-row-grid">
                      <select aria-label={`支付分录${i + 1}方式`} value={p.method} onChange={(e) => updatePayment(i, 'method', e.target.value)}>
                        {METHOD_OPTIONS.map((m) => (
                          <option key={m}>{m}</option>
                        ))}
                      </select>
                      <input
                        aria-label={`支付分录${i + 1}金额`}
                        value={p.amount}
                        onChange={(e) => updatePayment(i, 'amount', e.target.value)}
                        inputMode="decimal"
                        pattern="[0-9]+(\.[0-9]{1,2})?"
                        placeholder="金额（元）"
                      />
                    </div>
                    <Field label="票面支付原文">
                      <input value={p.originalMethod || ''} onChange={(e) => updatePayment(i, 'originalMethod', e.target.value)} maxLength={200} />
                    </Field>
                    {p.method === '会员扣卡' && (
                      <select className="payment-member" value={p.memberId} onChange={(e) => updatePayment(i, 'memberId', e.target.value)} aria-label={`支付分录${i + 1}实际扣卡会员`}>
                        <option value="">选择实际扣卡会员</option>
                        <Options of={data.members} label={(m) => `${m.code} · ${m.name}${m.cardNo ? ` · 卡${m.cardNo}` : ''}`} />
                      </select>
                    )}
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  setPayments((v) => [
                    ...v,
                    {
                      method: '其他待核',
                      amount: '',
                      memberId: '',
                      originalMethod: '',
                    },
                  ]);
                  change();
                }}
              >
                <Plus size={14} />
                增加组合支付
              </button>
              <div className="form-grid totals-review-grid">
                {(
                  [
                    ['subtotal', '票面小计（元）'],
                    ['due', '票面应付（元）'],
                    ['rounding', '票面抹零 / 舍入（元）'],
                    ['paid', '票面支付合计（元）'],
                  ] as const
                ).map(([key, label]) => (
                  <Field key={key} label={label}>
                    <input
                      value={totals[key]}
                      onChange={(e) => {
                        setTotals((t) => ({ ...t, [key]: e.target.value }));
                        change();
                      }}
                      inputMode="decimal"
                      placeholder="票面未显示请留空"
                    />
                  </Field>
                ))}
              </div>
            </details>
            <details className="optional-fields">
              <summary>补充说明、关联原单与项目原文</summary>
              <Field label="业务说明">
                <textarea
                  value={note}
                  onChange={(e) => {
                    setNote(e.target.value);
                    change();
                  }}
                  rows={3}
                  maxLength={2000}
                />
              </Field>
              <Field label="识别项目原文">
                <textarea
                  value={itemsText}
                  onChange={(e) => {
                    setItemsText(e.target.value);
                    change();
                  }}
                  rows={4}
                  maxLength={60000}
                />
              </Field>
              {['退款单', '作废单'].includes(kind) && (
                <Field label="关联原消费单">
                  <select
                    value={originalId}
                    onChange={(e) => {
                      setOriginalId(e.target.value);
                      change();
                    }}
                  >
                    <option value="">选择原单</option>
                    <Options of={data.receipts.filter((r) => r.id !== receipt?.id && r.kind === '结算单')} label={(r) => `${r.number || r.id} · ${displayMoney(r.amountCents)}`} />
                  </select>
                </Field>
              )}
            </details>
            {(receipt || seed?.receiptId) && (
              <Field label="本次更正 / 作废原因">
                <input
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    change();
                  }}
                  maxLength={1000}
                  placeholder="已确认记录更正或作废时必填"
                />
              </Field>
            )}
          </fieldset>
          {kind === '退款单' && <Notice warm>退款仅保存待复核凭证，不执行自动退款或改余额。</Notice>}
          {!restricted && (
            <label className="receipt-confirm-check whole-receipt-confirm">
              <input
                type="checkbox"
                checked={summaryConfirmed}
                disabled={busy || ocrBusy}
                onChange={(e) => {
                  setSummaryConfirmed(e.target.checked);
                  setDirty(true);
                }}
              />
              <span>
                {legacyConfirmed && !itemsTouched ? '我已核实本次更正内容，历史明细保持原记录。' : '我已核对本单会员、实付总额和必要异常，确认整单记录。'}
                <small>字段修改后，旧的异常核对与整单确认会失效。</small>
              </span>
            </label>
          )}
          <Notice>名称库不含价格，金额只按本张票面核对；确认消费不改变余额。</Notice>
          {receipt && (
            <p className="form-history">
              登记：{receipt.createdByName} · {date(receipt.createdAt)}
              {receipt.confirmedByName ? `\n确认：${receipt.confirmedByName} · ${date(receipt.confirmedAt)}` : ''}
            </p>
          )}
        </div>
        <div className="modal-footer">
          <span className="muted small">{pendingIssues.length ? `${pendingIssues.length}项异常待处理` : '正常项无需逐行确认'}</span>
          <button type="button" className="btn btn-secondary" disabled={busy || ocrBusy} onClick={close}>
            关闭
          </button>
          {!restricted && (
            <>
              <button type="submit" data-submit-mode="draft" className="btn btn-secondary" disabled={busy || ocrBusy}>
                {receipt && ['已确认', '已作废'].includes(receipt.status) ? '保存调整' : '保存草稿'}
              </button>
              <button type="submit" data-submit-mode="confirm" className="btn btn-primary" disabled={busy || ocrBusy}>
                {busy || ocrBusy ? <RefreshCw size={15} className="spin" /> : <Check size={15} />}{' '}
                {ocrBusy ? '等待重新识别' : busy ? '正在保存…' : status === '已作废' ? '保存作废状态' : kind === '退款单' ? '保存待复核' : '确认整单'}
              </button>
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}

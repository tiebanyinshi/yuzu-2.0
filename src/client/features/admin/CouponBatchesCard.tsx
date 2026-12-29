// 门店会员工作台的无记名券。按批次生成、导出，作废未用券还要「作废券」权限。
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, Download } from 'lucide-react';
import { COUPON_STATE_LABELS, MAX_BATCH_COUPONS, type CouponBatch, type CouponTemplate } from '@shared/coupons';
import { shiftDate } from '@shared/labels';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { formatDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, PendingBadge, SectionTitle, Skeleton, Textarea } from '../../components/ui';
import {
  COUPON_STATE_ORDER,
  COUPON_STATE_TONES,
  couponKeys,
  couponRangeText,
  templateExpired,
  templateValidityText,
  useCouponBatches,
  useCouponTemplates,
  useInvalidateCoupons,
} from '../coupons/queries';
import { AddButton, DialogActions } from './formParts';
import { useSaving } from './useSaving';
import { pendingToast, digits, IdSelect, templateOptions, EMPTY_BOX } from './couponFormParts';

/** 「导出券码」是普通的下载链接，样子与小号的次要按钮一致 */
const LINK_BUTTON =
  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-sm border border-line-strong bg-card px-3 text-[13px] font-semibold whitespace-nowrap text-ink transition-colors hover:border-ink-3 hover:bg-paper';

/** 还没用的（含未生效、已过期）：按批次作废的就是这些 */
const unusedOf = (b: CouponBatch) => b.counts.available + b.counts.pending + b.counts.expired;

/** 无记名券（8.0.19 起显示在门店「发券 → 无记名券」） */
export function BatchesCard() {
  const can = useCan();
  const batches = useCouponBatches();
  const templates = useCouponTemplates();
  // 上一次生成的结果待确认时先处理那一笔，免得多生成一批
  const pendingNew = useErpPending(['coupon_batch']).length > 0;
  const [creating, setCreating] = useState(false);
  const [voiding, setVoiding] = useState<CouponBatch | null>(null);
  const failed = batches.error ?? templates.error;
  if (failed) return <Notice tone="error" title={errorMessage(failed)} />;
  if (!batches.data || !templates.data) return <Skeleton className="h-64" />;
  const canVoid = can('coupon.void');
  return (
    <Card className="p-5" data-testid="coupon-batches">
      <SectionTitle
        aside={
          <AddButton
            label="生成一批"
            disabled={pendingNew}
            title={pendingNew ? '上一次生成的结果待确认：先在页面上方查回、重提或作废' : undefined}
            onClick={() => setCreating(true)}
            data-testid="coupon-batch-new"
          />
        }
      >
        <span className="inline-flex items-center gap-2">
          无记名券 <PendingBadge title="无记名纸质券的做法（一批张数、券码、按批作废）是默认做法，待店主确认" />
        </span>
      </SectionTitle>
      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">
        按模板生成一批纸质券的券码（一批 1–{MAX_BATCH_COUPONS} 张；券码 12 位，去掉易混的 0、O、1、I），导出清单交印刷。结账时在收款里输入券码使用，一码一次；没用的可以按批次作废
        {canVoid ? '' : '（要「作废券」权限）'}。限定了会员档级的模板不能用。
      </p>
      {batches.data.length === 0 ? (
        <p className={EMPTY_BOX}>还没有生成过无记名券。</p>
      ) : (
        <ul className="mt-3 divide-y divide-line/70 rounded-lg border border-line">
          {batches.data.map((b) => (
            <BatchRow key={b.id} b={b} canVoid={canVoid} onVoid={() => setVoiding(b)} />
          ))}
        </ul>
      )}
      {batches.data.length >= 100 && <p className="mt-2 text-[12px] text-ink-3">只列最近 100 批</p>}
      <BatchDialog open={creating} templates={templates.data} onClose={() => setCreating(false)} />
      <VoidBatchDialog batch={voiding} onClose={() => setVoiding(null)} />
    </Card>
  );
}

function BatchRow({ b, canVoid, onVoid }: { b: CouponBatch; canVoid: boolean; onVoid: () => void }) {
  const unused = unusedOf(b);
  return (
    <li className="space-y-1.5 px-3 py-3" data-testid={`coupon-batch-${b.id}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="num text-[14px] font-bold text-ink">{b.issueNo}</span>
        <span className="text-[14px] font-semibold break-all text-ink">{b.templateName}</span>
        <span className="min-w-0 text-[12.5px] text-ink-3">{b.summary}</span>
      </div>
      <p className="text-[12.5px] text-ink-2">
        共 {b.quantity} 张 · 有效期 {couponRangeText(b.validFrom, b.validTo)} · {formatDateTime(b.issuedAt)} {b.issuedByName ?? ''} 生成
        {b.note && <span className="break-all text-ink-3"> · {b.note}</span>}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {COUPON_STATE_ORDER.filter((s) => b.counts[s] > 0).map((s) => (
          <Badge key={s} tone={COUPON_STATE_TONES[s]}>
            {COUPON_STATE_LABELS[s]} {b.counts[s]}
          </Badge>
        ))}
        <span className="flex-1" />
        <a href={`/api/coupons/batches/${b.id}/codes.csv`} download className={LINK_BUTTON} data-testid={`coupon-batch-export-${b.id}`}>
          <Download className="size-4" />
          导出券码
        </a>
        {canVoid && (
          <Button size="sm" variant="ghost" icon={<Ban className="size-3.5" />} disabled={unused === 0} onClick={onVoid} data-testid={`coupon-batch-void-${b.id}`}>
            作废没用的
          </Button>
        )}
      </div>
    </li>
  );
}

function BatchDialog({ open, templates, onClose }: { open: boolean; templates: CouponTemplate[]; onClose: () => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = useInvalidateCoupons();
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(open, () => {
    setTemplateId(null);
    setQuantity('');
    setNote('');
    setError(null);
  });
  const blocked = (t: CouponTemplate) => (t.levels.length ? '限定了会员档级' : templateExpired(t, session.today) ? '有效期已过' : null);
  const choices = templates.filter((t) => t.active);
  const template = choices.find((t) => t.id === templateId) ?? null;
  const n = Number(quantity);
  const problem = !template
    ? '请选择券'
    : blocked(template)
      ? `「${template.name}」${blocked(template)}，不能生成无记名券`
      : !quantity || !Number.isInteger(n) || n < 1 || n > MAX_BATCH_COUPONS
        ? `张数请填 1 到 ${MAX_BATCH_COUPONS}`
        : null;

  const submit = async () => {
    if (problem || !template) return;
    setBusy(true);
    setError(null);
    // 发出前把操作编号与原请求存在本机并读回核对（存不了就不发）：没收到结果时到页面上方查回、按原内容重新提交（不会多生成一批）或作废
    const key = uuid();
    try {
      const batch = await sendErpOp<CouponBatch>({
        key,
        type: 'coupon_batch',
        url: '/api/coupons/batches',
        body: { clientKey: key, templateId: template.id, quantity: n, note: note.trim() },
        summary: `${template.name} × ${n} 张`,
        staffName: session.staff.displayName,
      });
      qc.setQueryData<CouponBatch[]>(couponKeys.batches, (list) => list && [batch, ...list.filter((b) => b.id !== batch.id)]);
      void invalidate();
      toast({ tone: 'success', title: `已生成 ${batch.quantity} 张「${batch.templateName}」`, body: `批次 ${batch.issueNo}：点「导出券码」交印刷` });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast(pendingToast('生成无记名券'));
        onClose();
      } else {
        setError(errorMessage(e));
        if (e instanceof ApiError && ['TEMPLATE_INACTIVE', 'TEMPLATE_EXPIRED', 'COUPON_LEVEL'].includes(e.code)) void qc.invalidateQueries({ queryKey: couponKeys.templates });
      }
      void qc.invalidateQueries({ queryKey: couponKeys.batches });
    } finally {
      setBusy(false);
    }
  };

  const days = template?.validity === 'days' ? (template.validDays ?? 1) : null;
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="生成一批无记名券"
      description="生成后在列表里导出券码交印刷；结账时输入券码使用，一码一次"
      footer={
        <DialogActions busy={busy} onCancel={onClose} onConfirm={submit} label={n >= 1 && n <= MAX_BATCH_COUPONS ? `生成 ${n} 张` : '生成'} disabled={!!problem} testId="coupon-batch-submit">
          {problem && <span className="mr-auto self-center text-[12.5px] text-ink-3">{problem}</span>}
        </DialogActions>
      }
    >
      <div className="space-y-4" data-testid="coupon-batch-dialog">
        <Field label="券" htmlFor="coupon-batch-template" hint={choices.length === 0 ? '还没有启用的券模板，先在「券模板」里建一个' : '限定了会员档级的模板不能做无记名券'}>
          <IdSelect id="coupon-batch-template" value={templateId} onChange={setTemplateId} placeholder="选择券模板" disabled={busy} testId="coupon-batch-template">
            {templateOptions(choices, blocked)}
          </IdSelect>
        </Field>
        {template && (
          <p className="rounded-md bg-paper-2 px-3 py-2 text-[12.5px] text-ink-2">
            {template.summary} · {days !== null ? `今天生成：有效期 ${couponRangeText(session.today, shiftDate(session.today, days - 1))}` : templateValidityText(template)}
          </p>
        )}
        <Field label="张数" htmlFor="coupon-batch-quantity" hint={`一批 1–${MAX_BATCH_COUPONS} 张`}>
          <Input
            id="coupon-batch-quantity"
            fullWidth={false}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_BATCH_COUPONS}
            value={quantity}
            onChange={(e) => setQuantity(digits(e.target.value))}
            disabled={busy}
            className="num w-32"
            data-testid="coupon-batch-quantity"
          />
        </Field>
        <Field label="备注" htmlFor="coupon-batch-note" hint="选填，例如用途、印刷批次，最多 200 字">
          <Textarea id="coupon-batch-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} disabled={busy} data-testid="coupon-batch-note" />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

function VoidBatchDialog({ batch, onClose }: { batch: CouponBatch | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = useInvalidateCoupons();
  const { busy, error, setError, run } = useSaving((e) => {
    void qc.invalidateQueries({ queryKey: couponKeys.batches });
    return errorMessage(e);
  });
  useResetOnOpen(!!batch, () => setError(null));
  const unused = batch ? unusedOf(batch) : 0;
  const confirm = async (reason: string) => {
    if (!batch) return;
    await run(async () => {
      const next = await api.post<CouponBatch>(`/api/coupons/batches/${batch.id}/void`, { reason });
      qc.setQueryData<CouponBatch[]>(couponKeys.batches, (list) => list?.map((b) => (b.id === next.id ? next : b)));
      void invalidate();
      const voided = next.counts.voided - batch.counts.voided;
      toast({ tone: 'success', title: voided > 0 ? `已作废 ${voided} 张没用的券` : '已作废没用的券', body: `批次 ${next.issueNo}；已用的不受影响` });
      onClose();
    });
  };
  return (
    <ReasonDialog
      open={!!batch}
      title={batch ? `作废批次 ${batch.issueNo} 里没用的券` : ''}
      description={batch ? `「${batch.templateName}」还没用的 ${unused} 张（含已过期的）作废后，结账时不能再用；已用的不受影响。` : undefined}
      label="作废原因"
      confirmLabel={`作废 ${unused} 张`}
      danger
      busy={busy}
      testId="coupon-batch-void"
      extra={error && <Notice tone="error" title={error} className="mt-3" />}
      onClose={busy ? () => {} : onClose}
      onConfirm={(reason) => void confirm(reason)}
    />
  );
}

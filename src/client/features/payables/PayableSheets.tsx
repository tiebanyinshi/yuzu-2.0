import { useState } from 'react';
import { Link } from 'react-router';
import { Ban, CircleCheck, CornerUpLeft, RotateCcw, Send } from 'lucide-react';
import { PAY_METHOD_LABELS, type OpeningPayableDoc, type PaymentDoc } from '@shared/purchasing';
import { formatAmount, parseYuan } from '@shared/money';
import { useErpPending } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { formatDateTime } from '../../lib/utils';
import { SupplierSelect } from '../../components/ItemPicker';
import { Money } from '../../components/Money';
import { Dialog, Sheet } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { ApprovalProgress, ApprovalResend, useApprovalGate } from '../approvals/ApprovalProgress';
import type { ApprovalBrief } from '@shared/approvals';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Notice, InfoItem as Info } from '../../components/ui';
import { SimRule } from '../inventory/parts';
import { useInvSettings, useSuppliers } from '../inventory/queries';
import { PayableStatusChip } from '../purchasing/parts';
import { useInvalidateAll, usePayment } from '../purchasing/queries';
import { DialogActions, MoneyField, TextField, CheckLine } from '../inventory/formParts';
import { useErpSubmit } from '../inventory/useErpSubmit';
import { useDocAction } from '../approvals/docActions';
import { SheetClose, waitingSheet, DocTimeline } from '../inventory/sheetParts';

const ACTION_LABELS: Record<string, string> = { create: '登记', submit: '提交', approve: '确认', return: '退回修改', cancel: '撤回', void: '冲销' };

type Act = 'approve' | 'return' | 'cancel' | 'void' | 'resubmit';

const ACT_DONE: Record<Act, string> = { approve: '已确认', return: '已退回修改', cancel: '已撤回', void: '已冲销', resubmit: '已重新提交' };

function useActions(base: string, docNo: string) {
  const { run, busy } = useDocAction(docNo, useInvalidateAll());
  return { busy, run: (act: Act, body: unknown = {}) => run(act, `${base}/${act}`, body, ACT_DONE[act]) };
}

function Footer({
  status,
  createdBy,
  approval,
  kind,
  busy,
  onAct,
  onReason,
}: {
  status: PaymentDoc['status'];
  createdBy: number;
  approval: ApprovalBrief | null;
  kind: 'payment' | 'opening_payable';
  busy: string | null;
  onAct: (a: Act) => void;
  onReason: (a: 'return' | 'cancel' | 'void') => void;
}) {
  const can = useCan();
  const session = useSession();
  const approve = can('inventory.approve');
  const manage = can('payable.manage');
  // 审批中心（v0.7.30）：这一级不归我审时只显示在等谁；上次确认、退回没收到结果时只能按原内容重新提交
  const gate = useApprovalGate(approval, kind);
  const invalidate = useInvalidateAll();
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-card px-5 py-3.5">
      {status === 'confirmed' && can('finance.void') && (
        <Button variant="ghost" size="sm" icon={<RotateCcw className="size-4" />} onClick={() => onReason('void')} className="text-clay hover:bg-clay-soft/60 hover:text-clay">
          冲销
        </Button>
      )}
      {(status === 'submitted' || status === 'returned') && (approve || (manage && createdBy === session.staff.id)) && (
        <Button variant="ghost" size="sm" icon={<Ban className="size-4" />} onClick={() => onReason('cancel')}>
          撤回
        </Button>
      )}
      {status === 'returned' && (manage || approve) && (
        <Button variant="primary" loading={busy === 'resubmit'} icon={<Send className="size-4" />} onClick={() => onAct('resubmit')}>
          按原内容重新提交
        </Button>
      )}
      {status === 'submitted' && approve && gate.uncertain && <ApprovalResend sent={gate.uncertain} onDone={invalidate} />}
      {status === 'submitted' && approve && !gate.uncertain && !gate.canActHere && gate.waiting && <span className="text-[12.5px] text-ink-3">{gate.waiting}</span>}
      {status === 'submitted' && approve && !gate.uncertain && gate.canActHere && (
        <>
          <Button variant="secondary" icon={<CornerUpLeft className="size-4" />} onClick={() => onReason('return')}>
            退回修改
          </Button>
          <Button variant="primary" loading={busy === 'approve'} icon={<CircleCheck className="size-4" />} onClick={() => onAct('approve')}>
            {approval && approval.levels > 1 ? `同意（第 ${approval.currentLevel}/${approval.levels} 级）` : '确认'}
          </Button>
        </>
      )}
    </footer>
  );
}

const REASON_TEXT = {
  return: { title: '退回修改', confirm: '退回修改', desc: '退回后经办人可撤回后重新登记，或按原内容重新提交。' },
  cancel: { title: '撤回', confirm: '确认撤回', desc: '撤回尚未确认的记录，不影响货款。' },
  void: { title: '冲销', confirm: '确认冲销', desc: '冲销保留原记录并反向记账，供应商余额恢复到这笔之前。' },
} as const;

export function PaymentSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const payment = usePayment(id);
  return (
    <Sheet open={!!id} onClose={onClose} label="付款详情" width="w-[min(560px,100vw)]">
      {waitingSheet(payment) ?? <PaymentBody p={payment.data!} onClose={onClose} />}
    </Sheet>
  );
}

function PaymentBody({ p, onClose }: { p: PaymentDoc; onClose: () => void }) {
  const { busy, run } = useActions(`/api/payables/payments/${p.id}`, p.docNo);
  const [reason, setReason] = useState<'return' | 'cancel' | 'void' | null>(null);
  return (
    <>
      <header className="flex items-start gap-3 border-b border-line bg-card px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-semibold text-ink-3">付款登记</p>
          <p className="num text-[18px] font-bold">{p.docNo}</p>
          <div className="mt-1 flex items-center gap-1.5">
            <PayableStatusChip status={p.status} />
            {p.isSynthetic && <Badge tone="ember">合成演示</Badge>}
          </div>
        </div>
        <SheetClose onClose={onClose} />
      </header>
      <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        {p.status === 'submitted' && (
          <Notice tone="warning" title="待负责人确认，确认前不计入已付款">
            付款审批安排为模拟规则 <SimRule className="align-middle" />
          </Notice>
        )}
        {p.status === 'returned' && p.returnedReason && (
          <Notice tone="warning" title="负责人退回修改">
            {p.returnedReason}
          </Notice>
        )}
        {p.status === 'voided' && (
          <Notice tone="error" title={`已冲销 · ${p.voidedByName ?? ''}`}>
            {p.voidReason}
          </Notice>
        )}
        <div className="rounded-lg border border-line bg-card px-4 py-3.5">
          <p className="text-[12px] font-semibold text-ink-3">付款金额</p>
          <Money cents={p.amountCents} className="text-[28px] font-bold text-lake" />
          <dl className="mt-2 grid grid-cols-2 gap-x-5 gap-y-2 text-[13px]">
            <Info label="供应商">{p.supplier.name}</Info>
            <Info label="付款日期">
              <span className="num">{p.payDate}</span>
            </Info>
            <Info label="方式">{PAY_METHOD_LABELS[p.method]}</Info>
            <Info label="凭据说明">{p.evidence}</Info>
            {p.note && (
              <Info label="备注" wide>
                {p.note}
              </Info>
            )}
            <Info label="登记">
              {p.createdByName} · {formatDateTime(p.createdAt)}
            </Info>
            <Info label="确认">{p.confirmedByName ? `${p.confirmedByName} · ${formatDateTime(p.confirmedAt!)}` : '—'}</Info>
          </dl>
        </div>
        {p.prepaidCents > 0 && (
          <div className="rounded-lg border border-line bg-card px-4 py-3 text-[13px]" data-testid="payment-prepay">
            <p className="font-bold text-ink-2">
              其中预付款 <Money cents={p.prepaidCents} />
            </p>
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ink-3">
              <span>
                已核销 <Money cents={p.prepayOffsetCents} />
              </span>
              <span>
                已退款 <Money cents={p.prepayRefundedCents} />
              </span>
              {p.status === 'confirmed' && (
                <span className="font-bold text-ember">
                  还可以抵扣 / 退款 <Money cents={p.prepayAvailableCents} />
                </span>
              )}
            </p>
            <p className="mt-1 text-[12px] text-ink-3">在「货款 → 对账单 → 可抵扣」里核销到以后的货款，或登记供应商退款。</p>
          </div>
        )}
        <section>
          <h3 className="mb-2 text-[13px] font-bold text-ink-2">核销到</h3>
          {p.allocations.length === 0 && <p className="text-[13px] text-ink-3">全部是预付款，没有核销到具体货款。</p>}
          <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card empty:hidden">
            {p.allocations.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                {a.kind === 'receipt' ? (
                  <Link to={`/inventory/docs?doc=${a.targetId}`} className="num font-semibold text-pine hover:underline">
                    {a.docNo}
                  </Link>
                ) : (
                  <span className="num font-semibold">{a.docNo}</span>
                )}
                <span className="text-ink-3">{a.kind === 'receipt' ? '收货货款' : '期初未付'}</span>
                <span className="flex-1" />
                <Money cents={a.amountCents} className="font-bold" />
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3 className="mb-2 text-[13px] font-bold text-ink-2">经办记录</h3>
          <DocTimeline items={p.approvals} labels={ACTION_LABELS} />
        </section>
        <ApprovalProgress approval={p.approval} />
      </div>
      <Footer
        status={p.status}
        createdBy={p.createdBy}
        approval={p.approval}
        kind="payment"
        busy={busy}
        onAct={(a) => void run(a, a === 'approve' && p.approval?.status === 'pending' ? { requestId: p.approval.requestId, level: p.approval.currentLevel } : {})}
        onReason={setReason}
      />
      <ReasonDialog
        open={!!reason}
        busy={!!busy}
        title={`${reason ? REASON_TEXT[reason].title : ''} ${p.docNo}`}
        description={reason ? REASON_TEXT[reason].desc : ''}
        confirmLabel={reason ? REASON_TEXT[reason].confirm : ''}
        danger={reason === 'void'}
        onClose={() => setReason(null)}
        onConfirm={async (text) => {
          const fence = reason === 'return' && p.approval?.status === 'pending' ? { requestId: p.approval.requestId, level: p.approval.currentLevel } : {};
          if (await run(reason!, { reason: text, ...fence })) setReason(null);
        }}
      />
    </>
  );
}

export function OpeningSheet({ doc, onClose }: { doc: OpeningPayableDoc | null; onClose: () => void }) {
  const { busy, run } = useActions(`/api/payables/openings/${doc?.id ?? 0}`, doc?.docNo ?? '');
  const [reason, setReason] = useState<'return' | 'cancel' | 'void' | null>(null);
  return (
    <Sheet open={!!doc} onClose={onClose} label="期初未付详情" width="w-[min(520px,100vw)]">
      {doc && (
        <>
          <header className="flex items-start gap-3 border-b border-line bg-card px-5 py-4">
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] font-semibold text-ink-3">期初未付</p>
              <p className="num text-[18px] font-bold">{doc.docNo}</p>
              <div className="mt-1">
                <PayableStatusChip status={doc.status} />
              </div>
            </div>
            <SheetClose onClose={onClose} />
          </header>
          <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            {doc.status === 'returned' && doc.returnedReason && (
              <Notice tone="warning" title="负责人退回修改">
                {doc.returnedReason}
              </Notice>
            )}
            {doc.status === 'voided' && (
              <Notice tone="error" title="已冲销">
                {doc.voidReason}
              </Notice>
            )}
            <div className="rounded-lg border border-line bg-card px-4 py-3.5">
              <p className="text-[12px] font-semibold text-ink-3">上期已收货未付</p>
              <Money cents={doc.amountCents} className="text-[26px] font-bold" />
              <dl className="mt-2 grid grid-cols-2 gap-x-5 gap-y-2 text-[13px]">
                <Info label="供应商">{doc.supplier.name}</Info>
                <Info label="截至日期">
                  <span className="num">{doc.asOfDate}</span>
                </Info>
                <Info label="已付款核销">
                  <Money cents={doc.paidCents} />
                </Info>
                {doc.offsetCents > 0 && (
                  <Info label="预付款 / 退货余额核销">
                    <Money cents={doc.offsetCents} />
                  </Info>
                )}
                <Info label="登记">{doc.createdByName}</Info>
                {doc.note && (
                  <Info label="说明" wide>
                    {doc.note}
                  </Info>
                )}
              </dl>
            </div>
            <p className="text-[12.5px] text-ink-3">期初未付只记已对账确认的上期欠款，不计入本期采购或收货。</p>
            <DocTimeline items={doc.approvals} labels={ACTION_LABELS} />
            <ApprovalProgress approval={doc.approval} />
          </div>
          <Footer
            status={doc.status}
            createdBy={doc.createdBy}
            approval={doc.approval}
            kind="opening_payable"
            busy={busy}
            onAct={(a) =>
              void run(a, a === 'approve' && doc.approval?.status === 'pending' ? { requestId: doc.approval.requestId, level: doc.approval.currentLevel } : {}).then((ok) => ok && onClose())
            }
            onReason={setReason}
          />
          <ReasonDialog
            open={!!reason}
            busy={!!busy}
            title={`${reason ? REASON_TEXT[reason].title : ''} ${doc.docNo}`}
            description={reason ? REASON_TEXT[reason].desc : ''}
            confirmLabel={reason ? REASON_TEXT[reason].confirm : ''}
            danger={reason === 'void'}
            onClose={() => setReason(null)}
            onConfirm={async (text) => {
              const fence = reason === 'return' && doc.approval?.status === 'pending' ? { requestId: doc.approval.requestId, level: doc.approval.currentLevel } : {};
              if (await run(reason!, { reason: text, ...fence })) {
                setReason(null);
                onClose();
              }
            }}
          />
        </>
      )}
    </Sheet>
  );
}

/** 登记期初未付：已对账确认的上期欠款 */
export function OpeningDialog({ open, onClose, supplierId }: { open: boolean; onClose: () => void; supplierId?: number | null }) {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const invalidate = useInvalidateAll();
  // 弹窗随应付首页挂载。只有库存可读时才预取供应商、库存设置，避免应付只读账号反复遇到 403。
  const read = can('inventory.read');
  const suppliers = useSuppliers(false, read);
  const settings = useInvSettings(read);
  const [form, setForm] = useState({ supplierId: '', amount: '', date: session.calendarToday, note: '' });
  const [approveNow, setApproveNow] = useState(false);
  const { submit: send, busy, error, setError } = useErpSubmit('opening_payable', { onClose });
  // 结果待确认的登记记在本机（AGENTS.md，v0.7.22；原来只提示「再点一次保存」，关掉对话框或刷新就丢）：
  // 在货款页上方查回、按原内容重新提交或作废之前，不能再登记新的一笔
  const pending = useErpPending(['opening_payable']);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) {
      setForm({ supplierId: supplierId ? String(supplierId) : '', amount: '', date: session.calendarToday, note: '' });
      setError(null);
    }
  }
  const cents = parseYuan(form.amount);
  const needsApproval = !!settings.data?.approvalRules.opening;
  const save = async () => {
    if (pending.length > 0) return setError('上一笔期初未付结果待确认：请先在货款页上方查回、按原内容重新提交或作废');
    if (!form.supplierId) return setError('请选择供应商');
    if (!cents) return setError('请填写正确的金额');
    const body = {
      supplierId: Number(form.supplierId),
      amountCents: cents,
      asOfDate: form.date,
      note: form.note.trim(),
      approveNow: needsApproval && approveNow,
    };
    const supplier = suppliers.data?.find((s) => s.id === body.supplierId);
    // 每次提交用新的操作编号：先记在本机并读回核对（记不下就不发请求），结果不明的那一笔由货款页上方按原编号处理
    await send<{ opening: OpeningPayableDoc }>({
      url: '/api/payables/openings',
      body,
      summary: `${supplier?.name ?? '供应商'} 期初未付 ¥${formatAmount(cents)}（截至 ${form.date}）`,
      ok: async (r) => {
        await invalidate();
        // 按服务端的结果说（不超过免确认门槛的登记即确认）
        toast({ tone: 'success', title: r.opening.status === 'confirmed' ? '期初未付已确认' : '已提交，等待负责人确认', body: `${r.opening.docNo} · ¥${formatAmount(r.opening.amountCents)}` });
      },
      unsure: { tone: 'info', title: '期初未付结果待确认', body: '已记在本机：请在货款页上方查回、按原内容重新提交或作废，不要重新填写。' },
    });
  };
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="登记期初未付"
      description="只登记已与供应商对账确认的上期欠款；不计入本期采购。"
      footer={
        <>
          {needsApproval && can('inventory.approve') && (
            <CheckLine checked={approveNow} onChange={setApproveNow} className="mr-auto flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink-2" label="同时确认" />
          )}
          <DialogActions onCancel={onClose} cancelVariant="secondary" busy={busy} disabled={pending.length > 0} onConfirm={save} testId="opening-submit" confirmLabel="保存" />
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {pending.length > 0 && (
          <Notice tone="warning" title="上一笔期初未付结果待确认" className="sm:col-span-2">
            请先在货款页上方查回、按原内容重新提交或作废，再登记新的一笔。
          </Notice>
        )}
        <Field label="供应商" htmlFor="op-sup" className="sm:col-span-2">
          <SupplierSelect
            id="op-sup"
            value={form.supplierId}
            items={suppliers.data}
            onChange={(id) => setForm({ ...form, supplierId: String(id) })}
            placeholder="选择供应商"
            testId="opening-supplier"
          />
        </Field>
        <MoneyField label="金额" id="op-amt" value={form.amount} onValue={(v) => setForm({ ...form, amount: v })} />
        <TextField label="截至日期" id="op-date" type="date" value={form.date} onValue={(v) => setForm({ ...form, date: v })} max={session.calendarToday} />
        <TextField label="说明" id="op-note" value={form.note} onValue={(v) => setForm({ ...form, note: v })} maxLength={200} fieldClassName="sm:col-span-2" hint="例如：截至 9 月底对账单确认" />
        {needsApproval && (
          <p className="flex items-center gap-2 text-[12.5px] text-ink-3 sm:col-span-2">
            提交后需负责人确认 <SimRule />
          </p>
        )}
        {error && <Notice tone="error" title={error} className="sm:col-span-2" />}
      </div>
    </Dialog>
  );
}

// 采购单行拒收后的两条路（8.2.32 R2，docs/V8232_PROCUREMENT.md 第 7 节）：
//   · 拒收待处理时显示「要求补发」「按实收关闭」两个互斥的动作，弹窗里物料、拒收数量、原因摘要、关联收货单预填不可改；
//   · 要求补发以后显示「补发中」，未到恢复成拒收的数量，照常按单收货；按实收关闭走原来的关单。
// 写入走「结果待确认」（po_reject_followup）：本机还有一笔没确认的，这张采购单的两个按钮灰掉。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, RotateCcw } from 'lucide-react';
import { REJECT_FOLLOWUP_LABELS, type PoLine, type PurchaseOrder } from '@shared/purchasing';
import { formatQty } from '@shared/quantity';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Input, InfoItem as Info, Notice } from '../../components/ui';

type Kind = 'reissue' | 'close';
const urlOf = (poId: number, lineId: number, kind: Kind) => `/api/purchase-orders/${poId}/lines/${lineId}/${kind === 'reissue' ? 'reject-reissue' : 'close-as-rejected'}`;

export function PoLineReject({ po, line }: { po: PurchaseOrder; line: PoLine }) {
  const can = useCan();
  const r = line.breakdown.reject;
  const [open, setOpen] = useState<Kind | null>(null);
  const recorded = useErpRecorded(['po_reject_followup']);
  const unsettled = recorded.some((op) => op.url.startsWith(`/api/purchase-orders/${po.id}/lines/`));
  const canAct = (can('purchase.manage') || can('inventory.approve')) && po.status === 'approved';
  if (r.state === 'none' && r.followUps.length === 0) return null;
  return (
    <div className="mt-1.5 space-y-1 text-[12.5px]" data-testid={`po-line-reject-${line.id}`} data-state={r.state}>
      <div className="flex flex-wrap items-center gap-2">
        {r.state === 'pending' && (
          <span data-testid={`po-line-reject-pending-${line.id}`}>
            <Badge tone="clay">拒收待处理 {formatQty(r.pendingMilli)}</Badge>
          </span>
        )}
        {r.state === 'reissue_pending' && <Badge tone="yuzu">补发中</Badge>}
        {r.state === 'closed_as_rejected' && <Badge tone="neutral">已按实收关闭</Badge>}
        {r.state === 'pending' && canAct && (
          <>
            <span className="flex-1" />
            <Button size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" />} disabled={unsettled} onClick={() => setOpen('reissue')} data-testid="po-line-reissue-request">
              要求补发
            </Button>
            <Button size="sm" variant="secondary" icon={<Ban className="size-3.5" />} disabled={unsettled} onClick={() => setOpen('close')} data-testid="po-line-close-as-rejected">
              按实收关闭
            </Button>
          </>
        )}
      </div>
      {unsettled && r.state === 'pending' && <p className="text-clay">上一次拒收处理还没确认结果：先在页面顶部查回、重新提交或确认作废</p>}
      {r.followUps.length > 0 && (
        <ul className="space-y-0.5 text-ink-3">
          {r.followUps.map((f) => (
            <li key={f.id}>
              {REJECT_FOLLOWUP_LABELS[f.kind]} {formatQty(f.qtyMilli)} {line.inventoryUnit}：{f.summary} · {f.byName} · {formatDateTime(f.at)}
            </li>
          ))}
        </ul>
      )}
      {open && <RejectDialog po={po} line={line} kind={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RejectDialog({ po, line, kind, onClose }: { po: PurchaseOrder; line: PoLine; kind: Kind; onClose: () => void }) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const r = line.breakdown.reject;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = po.lines.filter((l) => l.id !== line.id && l.breakdown.reject.pendingMilli > 0);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const key = uuid();
      await sendErpOp<PurchaseOrder>({
        key,
        type: 'po_reject_followup',
        method: 'POST',
        url: urlOf(po.id, line.id, kind),
        body: { clientKey: key, expectedQtyMilli: r.pendingMilli, note: note.trim() },
        summary: `${po.docNo} ${kind === 'reissue' ? '要求补发' : '按实收关闭'}：${r.pendingSummary}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: kind === 'reissue' ? '已要求供应商补发' : '采购单已按实收关闭', body: po.docNo });
      void qc.invalidateQueries();
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '结果待确认', body: '网络中断，记录留在本机；请在页面顶部查回结果、按原内容重新提交或确认作废。' });
        void qc.invalidateQueries();
        onClose();
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={kind === 'reissue' ? `要求补发：${line.materialName}` : `按实收关闭 ${po.docNo}`}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant={kind === 'close' ? 'danger' : 'primary'} loading={busy} onClick={() => void submit()} data-testid="po-reject-submit">
            {kind === 'reissue' ? '确认要求补发' : '确认关闭'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13.5px]" data-testid={kind === 'reissue' ? 'po-reject-reissue-modal' : 'po-reject-close-modal'}>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
          <Info label="物料">{line.materialName}</Info>
          <Info label="拒收数量">
            <span className="num">
              {formatQty(r.pendingMilli)} {line.inventoryUnit}
            </span>
          </Info>
          <Info label="关联收货单">
            <span className="num">{r.pendingReceipts.map((x) => x.docNo).join('、')}</span>
          </Info>
          {kind === 'close' && <Info label="关闭原因">拒收不合格-按实收结束</Info>}
        </dl>
        <p className="rounded-md bg-paper-2 px-3 py-2 text-ink-2" data-testid="po-reject-summary">
          {r.pendingSummary}
        </p>
        {kind === 'reissue' ? (
          <p className="text-[12.5px] text-ink-3">
            确认以后这一行「补发中」：未到恢复成拒收的数量，供应商协同区留一条「请补发不合格数量」给供应商，到货以后照常按单收货（可以再拒收）。货款仍按合格实收算。
          </p>
        ) : (
          <p className="text-[12.5px] text-ink-3" data-testid="po-reject-close-hint">
            剩余未到 / 拒收的数量不再收货，已收货与货款不变（应付与三单匹配按合格实收 × 单价）；关了以后不能再要求补发。
            {others.length > 0 && ` 另外 ${others.map((l) => l.materialName).join('、')} 的拒收也一起按实收结束。`}
          </p>
        )}
        <Field label="备注（选填）" htmlFor="po-reject-note">
          <Input id="po-reject-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}

/** 按单收货时（8.2.32 R2）：要求过补发、还没到齐的行，提示这次是拒收补发、预期多少、关联哪张收货单 */
export function ReissueReceiptHint({ po }: { po: PurchaseOrder }) {
  const lines = po.lines.filter((l) => l.breakdown.reject.state === 'reissue_pending');
  if (!lines.length) return null;
  return (
    <Notice tone="warning" title="本次为拒收补发" data-testid="receipt-reissue-context">
      <ul className="space-y-0.5">
        {lines.map((l) => {
          const expected = Math.min(l.breakdown.reject.reissueRequestedMilli, Math.max(0, l.baseQtyMilli - l.receivedMilli));
          const rks = [...new Set(l.breakdown.reject.followUps.filter((f) => f.kind === 'reissue_requested').map((f) => f.receipt.docNo))];
          return (
            <li key={l.id}>
              本次为拒收补发：预期 {l.materialName} {formatQty(expected)} {l.inventoryUnit}（关联 {rks.join('、')}）
            </li>
          );
        })}
      </ul>
      收货行已带出未到的数量；不合格的照样可以再拒收，再拒收的回到采购单上「要求补发 / 按实收关闭」。
    </Notice>
  );
}

// 去补发（8.2.32 R1，docs/V8232_PROCUREMENT.md 第 3.3 节）：采购到货以后把这一行剩下的给部门，开一张部门领料单（来源记「采购到货补发」）。
// 需求单详情、收货单详情、库存待办「到货待补发」三处都打开这一个弹窗。物料、部门、收货地点、领料人、来源收货单预填不可改；
// 数量默认 = 待补发，只能改小；库存不能出成负数（与出库规则一致），总仓不够时标红、不能提交。
// 走「结果待确认」：与 8.2.6「补发物料」同一类（request_dispatch），本机还有一笔没确认的不能再点。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PackageOpen } from 'lucide-react';
import type { ReissueLine, ReissueResult } from '@shared/dispatch';
import { formatQty, parseQty } from '@shared/quantity';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Field, Input, InfoItem as Info, Notice } from '../../components/ui';

export const reissueUrl = (lineId: number) => `/api/inventory/dispatch/lines/${lineId}/reissue`;

/** 能补发：库存经办或核库（与「补发物料」同一组） */
export function useCanReissue() {
  const can = useCan();
  return can('inventory.operate') || can('request.stock');
}

/** 本机这一行还有没确认结果的补发（「补发物料」或「去补发」）：先查回、重提或作废，不能另开一笔 */
export function useReissueUnsettled(lineId: number) {
  const recorded = useErpRecorded(['request_dispatch']);
  return recorded.some((op) => op.url === reissueUrl(lineId) || op.url === `/api/inventory/dispatch/lines/${lineId}/issue`);
}

/** 「去补发」按钮：有待补发、有权限才显示；点开弹窗 */
export function ReissueButton({ line, receiptId, testId, size = 'sm' }: { line: ReissueLine; receiptId?: number; testId: string; size?: 'sm' | 'md' }) {
  const canReissue = useCanReissue();
  const unsettled = useReissueUnsettled(line.lineId);
  const [open, setOpen] = useState(false);
  if (!canReissue || line.pendingMilli <= 0) return null;
  return (
    <>
      <Button
        size={size}
        variant="primary"
        icon={<PackageOpen className="size-4" />}
        disabled={unsettled}
        title={unsettled ? '上一次补发还没确认结果：先在页面顶部查回、重新提交或确认作废' : undefined}
        onClick={() => setOpen(true)}
        data-testid={testId}
        data-line={line.lineId}
      >
        去补发
      </Button>
      {open && <ReissueDialog line={line} receiptId={receiptId} onClose={() => setOpen(false)} />}
    </>
  );
}

const qtyText = (milli: number, unit: string | null) => `${formatQty(milli)}${unit ? ` ${unit}` : ''}`;

export function ReissueDialog({ line, receiptId, onClose }: { line: ReissueLine; receiptId?: number; onClose: () => void }) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const [amount, setAmount] = useState(formatQty(line.pendingMilli).replace(/,/g, ''));
  const [stockAmount, setStockAmount] = useState('');
  const [note, setNote] = useState(`${line.docNo} 采购到货补发`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = parseQty(amount);
  const sq = parseQty(stockAmount);
  const receipt = receiptId ? line.receipts.find((r) => r.id === receiptId) : line.receipts.at(-1);
  const tooMany = !!q && q > line.pendingMilli;
  // 这次要从总仓出多少（库存单位）：单位换不了的看另填的出库数
  const base = !q ? null : line.unitMode === 'inventory' ? q : line.unitMode === 'purchase' && line.factorMilli ? Math.ceil((q * line.factorMilli) / 1000) : sq;
  const short = base !== null && line.stockMilli !== null && base > line.stockMilli;
  const blocked = !q || tooMany || short || (line.unitMode === null && !sq) || !receipt;
  const submit = async () => {
    if (blocked || !q) return;
    setBusy(true);
    setError(null);
    try {
      const key = uuid();
      const res = await sendErpOp<ReissueResult>({
        key,
        type: 'request_dispatch',
        method: 'POST',
        url: reissueUrl(line.lineId),
        body: { clientKey: key, qtyMilli: q, ...(line.unitMode === null && sq ? { stockQtyMilli: sq } : {}), ...(receiptId ? { receiptId } : {}), note: note.trim() },
        summary: `到货补发 ${line.docNo} ${line.name} ${formatQty(q)} ${line.unit} 给${line.departmentName}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: `已生成领料单 ${res.doc.docNo}，等待部门签收`, body: `${line.departmentName} · ${line.name} ${formatQty(q)} ${line.unit}` });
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
      title={`去补发：${line.name}`}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={blocked} onClick={() => void submit()} data-testid="reissue-submit">
            生成领料单
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13.5px]" data-testid="request-reissue-modal">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
          <Info label="需求单">
            <span className="num">
              {line.docNo} 第 {line.lineNo} 行
            </span>
          </Info>
          <Info label="物料">{line.materialName ?? line.name}</Info>
          <Info label="部门">{line.departmentName}</Info>
          <Info label="收货地点">{line.deliveryAddress || '—'}</Info>
          <Info label="领料人">{line.requesterName}</Info>
          <Info label="来源收货单">
            <span className="num">{receipt?.docNo ?? '—'}</span>
          </Info>
        </dl>
        <p className="text-ink-2" data-testid="reissue-summary">
          申请 {qtyText(line.appliedMilli, line.unit)}
          {line.stockLegMilli > 0 && `（核库先领了 ${qtyText(line.stockLegMilli, line.unit)}）`}，到货 {qtyText(line.arrivedMilli, line.unit)}，已补发 {qtyText(line.reissuedMilli, line.unit)}，还能补{' '}
          <b className="whitespace-nowrap">{qtyText(line.pendingMilli, line.unit)}</b>；总仓现有 {line.stockMilli === null ? '—' : qtyText(line.stockMilli, line.inventoryUnit)}。
        </p>
        <Field label={`这次补发多少（${line.unit}，只能改小）`} htmlFor="reissue-qty">
          <Input id="reissue-qty" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} invalid={!q || tooMany} data-testid="reissue-qty" />
        </Field>
        {tooMany && <p className="text-[12.5px] font-semibold text-clay">最多补 {qtyText(line.pendingMilli, line.unit)}（到货待补发），不能改大。</p>}
        {line.unitMode === null && (
          <Field label={`实际出库多少（${line.inventoryUnit ?? '库存单位'}）`} htmlFor="reissue-stock-qty" hint={`申请的单位「${line.unit}」换不成库存单位，请另填出库数`}>
            <Input id="reissue-stock-qty" inputMode="decimal" value={stockAmount} onChange={(e) => setStockAmount(e.target.value)} />
          </Field>
        )}
        {short && (
          <p className="rounded-md bg-clay-soft/60 px-3 py-2 text-[12.5px] font-semibold text-clay" data-testid="reissue-stock-warning">
            总仓只有 {qtyText(line.stockMilli ?? 0, line.inventoryUnit)}，不够这次出 {qtyText(base ?? 0, line.inventoryUnit)}：库存不能出成负数（与出库规则一致），可以改小先补一部分。
          </p>
        )}
        <Field label="备注" htmlFor="reissue-note">
          <Input id="reissue-note" maxLength={100} value={note} onChange={(e) => setNote(e.target.value)} data-testid="reissue-note" />
        </Field>
        <p className="text-[12.5px] text-ink-3">与部门领料同一条路：开一张部门领料单、马上生效，部门在小仓「待签收」里签收（可以报差异）。</p>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}

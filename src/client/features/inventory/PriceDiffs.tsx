// 入库价格和采购单不一样（docs/DEPT_ASSETS.md 第 6 节）：收货单详情里的那一块，和「采购 → 价格确认」的清单。

import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import type { InvDoc } from '@shared/inventory';
import { formatAmount, parseYuan } from '@shared/money';
import { priceChangePercent } from '@shared/quantity';
import { PRICE_DIFF_STATUS_LABELS, seesReceiptPrices, type ReceiptPriceDiff } from '@shared/receipt-price';
import { errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useCan } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { cn, formatDateTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Card, Input, MoneyInput, Notice, Skeleton } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { PurchasingTabs } from '../purchasing/PurchasingTabs';
import { usePendingPriceDocs } from './receipt-price-queries';

const TONE = { pending: 'yuzu', accepted: 'pine', rejected: 'neutral', cancelled: 'neutral', voided: 'neutral' } as const;

function DiffLine({ d }: { d: ReceiptPriceDiff }) {
  const pct = d.poPriceCents !== null && d.actualPriceCents !== null ? priceChangePercent(d.poPriceCents, d.actualPriceCents) : null;
  return (
    <li className="px-4 py-2.5 text-[13px]" data-testid={`price-diff-${d.id}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 basis-40 font-bold">{d.materialName}</span>
        <Badge tone={TONE[d.status]}>{PRICE_DIFF_STATUS_LABELS[d.status]}</Badge>
      </div>
      {d.poPriceCents !== null && d.actualPriceCents !== null && (
        <p className="mt-0.5 text-ink-2">
          采购单 <Money cents={d.poPriceCents} /> → 送货单 <Money cents={d.actualPriceCents} className="font-bold" />/{d.purchaseUnit}
          {pct !== null && (
            <span className={cn('ml-1.5 font-semibold', pct > 0 ? 'text-clay' : 'text-pine')}>
              {pct > 0 ? '贵' : '便宜'} {Math.abs(pct)}%
            </span>
          )}
        </p>
      )}
      <p className="mt-0.5 text-[12px] [overflow-wrap:anywhere] text-ink-3">
        {d.raisedByName} {formatDateTime(d.raisedAt)} 填{d.note && `：${d.note}`}
        {d.handledByName && ` · ${d.handledByName} ${formatDateTime(d.handledAt!)} 处理${d.handleNote ? `：${d.handleNote}` : ''}`}
      </p>
      {d.adjustDoc && (
        <p className="mt-0.5 text-[12px] text-ink-3">
          差价 <Money cents={d.deltaCents ?? 0} className="font-semibold" /> 记在{' '}
          <Link to={`/inventory/docs?doc=${d.adjustDoc.id}`} className="num font-semibold text-pine hover:underline">
            {d.adjustDoc.docNo}
          </Link>
        </p>
      )}
    </li>
  );
}

/** 等确认的几条一起处理：采购按实际价 / 按采购价，库管撤回重填 */
function DiffActions({ docId, docNo, diffs }: { docId: number; docNo: string; diffs: ReceiptPriceDiff[] }) {
  const { submit, busy, error } = useDeptSubmit('receipt_price');
  const stuck = useErpPending(['receipt_price']).length > 0;
  const [rejecting, setRejecting] = useState(false);
  const decide = diffs.filter((d) => d.can.decide);
  const cancel = diffs.filter((d) => d.can.cancel);
  if (decide.length === 0 && cancel.length === 0) return null;
  const act = (body: Record<string, unknown>, label: string, done: string) => submit({ url: `/api/inventory/docs/${docId}/price`, body, summary: `${docNo} ${label}`, done });
  return (
    <div className="space-y-2 border-t border-line/70 px-4 py-3">
      {error && <Notice tone="error" title={error} />}
      <div className="flex flex-wrap justify-end gap-2">
        {cancel.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || stuck}
            onClick={() => void act({ action: 'cancel', ids: cancel.map((d) => d.id) }, '撤回填的价', '已撤回，可以重新填')}
            data-testid="price-cancel"
          >
            撤回重填
          </Button>
        )}
        {decide.length > 0 && (
          <>
            <Button size="sm" variant="secondary" disabled={busy || stuck} onClick={() => setRejecting(true)} data-testid="price-reject">
              按采购价
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={stuck}
              onClick={() => void act({ action: 'accept', ids: decide.map((d) => d.id) }, '按送货单的价', '已按实际价补好货款和成本')}
              data-testid="price-accept"
            >
              按送货单的价{decide.length > 1 ? `（${decide.length} 样）` : ''}
            </Button>
          </>
        )}
      </div>
      <ReasonDialog
        open={rejecting}
        onClose={() => setRejecting(false)}
        title="按采购价"
        description="货款和成本不变，原因会告诉库管。"
        confirmLabel="按采购价"
        busy={busy}
        onConfirm={async (note) => {
          if (await act({ action: 'reject', ids: decide.map((d) => d.id), note }, '按采购价', '已按采购价，账没有变')) setRejecting(false);
        }}
      />
    </div>
  );
}

/** 收货单详情：和采购单不一样的价。没有时，管入库价格的人能补报 */
export function DocPriceDiffs({ doc }: { doc: InvDoc }) {
  const can = useCan();
  const [raising, setRaising] = useState(false);
  if (doc.docType !== 'receipt' || doc.priceFixOf || !seesReceiptPrices(can)) return null;
  const diffs = doc.priceDiffs ?? [];
  const live = new Set(diffs.filter((d) => d.status === 'pending' || d.status === 'accepted').map((d) => d.lineId));
  const open = doc.lines.filter((l) => l.poLineId !== null && l.qtyMilli > 0 && !live.has(l.id));
  const canRaise = doc.status === 'confirmed' && !!doc.supplier && open.length > 0 && can('inventory.receiptPrice');
  if (diffs.length === 0 && !canRaise) return null;
  return (
    <section data-testid="doc-price-diffs">
      <ErpPendingPanel types={['receipt_price']} />
      <div className="mb-2 flex items-center gap-3">
        <h3 className="flex-1 text-[13px] font-bold text-ink-2">入库价格</h3>
        {canRaise && (
          <Button size="sm" variant="ghost" onClick={() => setRaising(true)} data-testid="price-raise">
            价格和送货单不一样
          </Button>
        )}
      </div>
      {diffs.length > 0 && (
        <div className="rounded-lg border border-line bg-card">
          <ul className="divide-y divide-line/70">
            {diffs.map((d) => (
              <DiffLine key={d.id} d={d} />
            ))}
          </ul>
          <DiffActions docId={doc.id} docNo={doc.docNo} diffs={diffs} />
        </div>
      )}
      <RaiseDialog open={raising} onClose={() => setRaising(false)} doc={doc} lines={open} />
    </section>
  );
}

function RaiseDialog({ open, onClose, doc, lines }: { open: boolean; onClose: () => void; doc: InvDoc; lines: InvDoc['lines'] }) {
  const { submit, busy, error, clearError } = useDeptSubmit('receipt_price');
  const stuck = useErpPending(['receipt_price']).length > 0;
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  useResetOnOpen(open, () => {
    clearError();
    setPrices({});
    setNote('');
  });
  const filled = lines.filter((l) => prices[l.id]?.trim()).map((l) => ({ l, cents: parseYuan(prices[l.id]!) }));
  const bad = filled.find((f) => f.cents === null || f.cents === f.l.priceCents);
  const problem = stuck
    ? '上一次的结果待确认，请先处理'
    : filled.length === 0
      ? '填和采购单不一样的那几样'
      : bad
        ? bad.cents === null
          ? `「${bad.l.materialName}」的价格格式不正确`
          : `「${bad.l.materialName}」和采购单一样，不用填`
        : null;
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="价格和送货单不一样"
      description="照送货单填实际价，采购确认后才改货款和成本。"
      footer={
        <>
          {problem && <p className="min-w-0 basis-full self-center text-[12.5px] text-ink-2 sm:flex-1 sm:basis-40">{problem}</p>}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!!problem}
            data-testid="price-raise-submit"
            onClick={async () => {
              const done = await submit({
                url: `/api/inventory/docs/${doc.id}/price`,
                body: { action: 'raise', lines: filled.map((f) => ({ lineId: f.l.id, priceCents: f.cents })), note: note.trim() },
                summary: `${doc.docNo} 填实际价 ${filled.length} 样`,
                done: '已交给采购确认',
              });
              if (done) onClose();
            }}
          >
            交给采购确认
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ul className="divide-y divide-line/70">
          {lines.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-[13px]">
              <span className="min-w-0 flex-1 basis-40">
                <span className="block font-bold">{l.materialName}</span>
                {l.priceCents !== null && (
                  <span className="text-[12px] text-ink-3">
                    采购单 ¥{formatAmount(l.priceCents)}/{l.purchaseUnit}
                  </span>
                )}
              </span>
              <MoneyInput
                value={prices[l.id] ?? ''}
                onChange={(e) => setPrices((p) => ({ ...p, [l.id]: e.target.value }))}
                aria-label={`${l.materialName}送货单上的价`}
                className="h-10 w-32 text-right"
                data-testid={`price-raise-${l.id}`}
              />
            </li>
          ))}
        </ul>
        <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="说明（选填）" aria-label="说明" />
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

/** 采购 → 价格确认 */
export function PriceDiffsPage() {
  const can = useCan();
  const allowed = can('purchase.manage') || can('inventory.receiptPrice');
  const q = usePendingPriceDocs(allowed);
  if (!allowed) return <Navigate to="/purchasing" replace />;
  return (
    <>
      <PageHeader dateMode="calendar" title="采购" subtitle="库管收货时照送货单填的价，和采购单不一样的在这里确认" />
      <PurchasingTabs active="prices" />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7" data-testid="price-diffs-page">
        <div className="max-w-3xl space-y-3">
          <ErpPendingPanel types={['receipt_price']} />
          {q.error ? (
            <Notice tone="error" title={errorMessage(q.error)} />
          ) : !q.data ? (
            <Skeleton className="h-48" />
          ) : q.data.length === 0 ? (
            <EmptyState art="calm" title="没有要确认的价格" description="库管收货时价格和采购单不一样，会出现在这里。" />
          ) : (
            q.data.map((d) => (
              <Card key={d.docId} className="overflow-hidden" data-testid={`price-doc-${d.docId}`}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line px-4 py-2.5 text-[13px]">
                  <Link to={`/inventory/docs?doc=${d.docId}`} className="num font-bold text-pine hover:underline">
                    {d.docNo}
                  </Link>
                  <span className="text-ink-2">{d.supplierName}</span>
                  <span className="num text-[12px] text-ink-3">
                    {d.docDate} 收货{d.purchaseOrderNo && ` · 采购单 ${d.purchaseOrderNo}`}
                  </span>
                </div>
                <ul className="divide-y divide-line/70">
                  {d.diffs.map((x) => (
                    <DiffLine key={x.id} d={x} />
                  ))}
                </ul>
                <DiffActions docId={d.docId} docNo={d.docNo} diffs={d.diffs} />
              </Card>
            ))
          )}
        </div>
      </div>
    </>
  );
}

// 采购单行的数量拆解（8.2.32 R3，docs/V8232_PROCUREMENT.md 第 2 节）：订 ｜ 已收 ｜ 拒收（原因）｜ 已领（LY）｜ 未到。
// 有值才显示（订、已收、未到一直显示）；已收、拒收、已领三段点开列出对应的收货单 / 领料单，点单号进单据详情。

import { useState } from 'react';
import { Link } from 'react-router';
import type { PoLine } from '@shared/purchasing';
import { formatQty } from '@shared/quantity';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Badge } from '../../components/ui';

type Seg = 'received' | 'rejected' | 'issued';

const SEG_TITLES: Record<Seg, string> = { received: '已收 · 收货单', rejected: '拒收 · 收货单', issued: '已领 · 到货补发的领料单' };

export function PoLineBreakdownBar({ line }: { line: PoLine }) {
  const b = line.breakdown;
  const [open, setOpen] = useState<Seg | null>(null);
  const unit = line.inventoryUnit;
  const q = (milli: number) => formatQty(milli);
  const segBtn = (seg: Seg, label: string, tone: string) => (
    <button
      type="button"
      onClick={() => setOpen(seg)}
      className={cn('num rounded px-1 font-semibold underline decoration-dotted underline-offset-2 hover:bg-paper-2', tone)}
      data-testid={`po-seg-${seg}-${line.id}`}
    >
      {label}
    </button>
  );
  const issueNos = b.issues.map((i) => i.docNo);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-ink-2" data-testid={`po-line-breakdown-${line.id}`}>
      <span className="num" data-testid={`po-seg-ordered-${line.id}`}>
        订 {q(b.orderedMilli)} {unit}
      </span>
      <Sep />
      {segBtn('received', `已收 ${q(b.receivedMilli)}`, 'text-pine')}
      {b.rejectedMilli > 0 && (
        <>
          <Sep />
          {segBtn('rejected', `拒收 ${q(b.rejectedMilli)}${b.rejectReasons.length ? `（${b.rejectReasons.join('、')}）` : ''}`, 'text-clay')}
        </>
      )}
      {b.holdMilli > 0 && (
        <>
          <Sep />
          <span className="num text-ember" data-testid={`po-seg-hold-${line.id}`}>
            待判 {q(b.holdMilli)}（算在未到里，验完合格的另做收货单）
          </span>
        </>
      )}
      {b.issuedMilli > 0 && (
        <>
          <Sep />
          {segBtn('issued', `已领 ${q(b.issuedMilli)}（${issueNos.slice(0, 2).join('、')}${issueNos.length > 2 ? ` 等 ${issueNos.length} 张` : ''}）`, 'text-lake')}
        </>
      )}
      <Sep />
      <span className={cn('num', b.notArrivedMilli > 0 ? 'font-semibold text-ember' : 'text-ink-3')} data-testid={`po-seg-pending-${line.id}`}>
        未到 {q(b.notArrivedMilli)}
      </span>
      {b.closedShortMilli > 0 && <span className="text-ink-3">（采购单已关闭，{q(b.closedShortMilli)} 不再到）</span>}
      {open && <SegDocs line={line} seg={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

const Sep = () => <span className="text-ink-4">｜</span>;

function SegDocs({ line, seg, onClose }: { line: PoLine; seg: Seg; onClose: () => void }) {
  const b = line.breakdown;
  const unit = line.inventoryUnit;
  const receipts = seg === 'rejected' ? b.receipts.filter((r) => r.rejectedMilli > 0) : b.receipts;
  return (
    <Dialog open onClose={onClose} title={`${line.materialName} · ${SEG_TITLES[seg]}`} width="max-w-md">
      <div data-testid="po-seg-docs">
        {seg === 'issued' ? (
          b.issues.length === 0 ? (
            <p className="text-[13px] text-ink-3">还没有到货补发的领料单。</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {b.issues.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
                  <Link to={`/inventory/docs?doc=${i.id}`} className="num font-semibold text-lake hover:underline" data-testid={`po-seg-doc-${i.id}`}>
                    {i.docNo}
                  </Link>
                  <span className="num text-ink-3">{i.docDate}</span>
                  <span className="text-ink-3">需求单 {i.requestNo}</span>
                  <span className="flex-1" />
                  <span className="num font-semibold">
                    {formatQty(i.qtyMilli)} {unit}
                  </span>
                  {i.signed ? <Badge tone="pine">已签收</Badge> : <Badge tone="yuzu">待签收</Badge>}
                </li>
              ))}
            </ul>
          )
        ) : receipts.length === 0 ? (
          <p className="text-[13px] text-ink-3">还没有收货单。</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {receipts.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
                <Link to={`/inventory/docs?doc=${r.id}`} className="num font-semibold text-lake hover:underline" data-testid={`po-seg-doc-${r.id}`}>
                  {r.docNo}
                </Link>
                <span className="num text-ink-3">{r.docDate}</span>
                <span className="flex-1" />
                {seg === 'rejected' ? (
                  <span className="num font-semibold text-clay">
                    拒收 {formatQty(r.rejectedMilli)} {unit}
                    {r.rejectReason && `（${r.rejectReason}）`}
                    {r.redeliverMilli > 0 && <span className="font-normal text-ink-3"> · 待补 {formatQty(r.redeliverMilli)}</span>}
                  </span>
                ) : (
                  <span className="num font-semibold">
                    合格 {formatQty(r.qtyMilli)} {unit}
                    {r.rejectedMilli > 0 && <span className="font-normal text-clay"> · 拒收 {formatQty(r.rejectedMilli)}</span>}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

// 单据详情里的采购链路（8.2.32 R1，docs/V8232_PROCUREMENT.md 第 3.4 节）：
//   · 收货单：来源需求单（收货行 → 采购单行 → 需求行），各行到货、已补发、待补发；有待补发时「去补发」（记这张收货单）；
//   · 领料单：来源（核库领用 / 采购到货补发 / 手工开单）与来源需求单、来源收货单。

import { Link } from 'react-router';
import { ISSUE_SOURCE_LABELS, type IssueSource } from '@shared/dispatch';
import type { InvDoc } from '@shared/inventory';
import { formatQty } from '@shared/quantity';
import { InfoItem as Info } from '../../components/ui';
import { ReissueButton } from '../requests/ReissueDialog';

export function IssueSourceInfo({ source }: { source: IssueSource }) {
  return (
    <Info label="来源" wide>
      <span data-testid="doc-issue-source" data-source={source.type}>
        {ISSUE_SOURCE_LABELS[source.type]}
        {source.request && (
          <>
            {' · 来源需求单 '}
            <Link to={`/erp/requests?request=${source.request.id}`} className="num font-semibold text-pine hover:underline">
              {source.request.docNo}
            </Link>
          </>
        )}
        {source.receipt && (
          <>
            {' · 来源收货单 '}
            <Link to={`/inventory/docs?doc=${source.receipt.id}`} className="num font-semibold text-pine hover:underline">
              {source.receipt.docNo}
            </Link>
          </>
        )}
      </span>
    </Info>
  );
}

export function ReceiptSourceRequests({ doc }: { doc: InvDoc }) {
  const lines = doc.procurement?.requests ?? [];
  return (
    <section data-testid="doc-source-requests">
      <h3 className="mb-2 text-[13px] font-bold text-ink-2">来源需求单</h3>
      <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card">
        {lines.map((l) => (
          <li key={l.lineId} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 text-[13px]">
            <Link to={`/erp/requests?request=${l.requestId}`} className="num font-semibold text-pine hover:underline" data-testid={`doc-source-request-${l.requestId}`}>
              {l.docNo}
            </Link>
            <span className="text-ink-2">
              {l.departmentName} · 第 {l.lineNo} 行 {l.name}
            </span>
            <span className="num text-[12.5px] text-ink-3">
              申请 {formatQty(l.appliedMilli)} · 到货 {formatQty(l.arrivedMilli)} · 已补发 {formatQty(l.reissuedMilli)}
              {l.pendingMilli > 0 && <b className="text-ember"> · 待补发 {formatQty(l.pendingMilli)}</b>} {l.unit}
            </span>
            <span className="ml-auto">{doc.status === 'confirmed' && <ReissueButton line={l} receiptId={doc.id} testId="receipt-reissue-btn" />}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

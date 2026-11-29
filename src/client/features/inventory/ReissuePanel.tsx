// 到货待补发（8.2.32 R1，docs/V8232_PROCUREMENT.md 第 3.4 节 (e)）：采购到了货、还没补发给申请部门的需求行，库管在这里逐行「去补发」。
// 库存首页待办「N 笔到货待补发」点进来（/inventory/dispatch?view=reissue）；没有待补发的行时不占地方（从待办点进来的写一句没有）。

import { Link } from 'react-router';
import { formatQty } from '@shared/quantity';
import { LoadFailed } from '../../components/LoadFailed';
import { Card, Skeleton } from '../../components/ui';
import { ReissueButton } from '../requests/ReissueDialog';
import { usePendingReissues } from './queries';

export function ReissuePanel({ focused }: { focused: boolean }) {
  const q = usePendingReissues();
  if (q.error) return <LoadFailed title="到货待补发没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!q.data) return focused ? <Skeleton className="h-24 w-full" /> : null;
  if (!q.data.lines.length) return focused ? <p className="text-[13px] text-ink-3">没有到货待补发的申请。</p> : null;
  return (
    <Card className="space-y-2 p-4" data-testid="reissue-list">
      <p className="text-[14px] font-bold text-ink">
        到货待补发 <span className="num text-ember">{q.data.lines.length}</span> 笔
        <span className="ml-2 text-[12.5px] font-normal text-ink-3">采购到了货、还没补发给申请部门的；补发开部门领料单，部门在小仓签收</span>
      </p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {q.data.lines.map((l) => (
          <li key={l.lineId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]" data-testid={`reissue-row-${l.lineId}`}>
            <Link to={`/erp/requests?request=${l.requestId}`} className="num font-semibold text-pine hover:underline">
              {l.docNo}
            </Link>
            <span className="text-ink-2">
              {l.departmentName} · {l.name}
            </span>
            <span className="num text-[12.5px] text-ink-3">
              到货 {formatQty(l.arrivedMilli)} · 已补发 {formatQty(l.reissuedMilli)} · <b className="text-ember">待补发 {formatQty(l.pendingMilli)}</b> {l.unit}
            </span>
            {l.po && <span className="num text-[12px] text-ink-3">{l.po.docNo}</span>}
            {l.receipts.length > 0 && (
              <span className="num text-[12px] text-ink-3">
                最近收货 {l.receipts.at(-1)!.docNo} · {l.receipts.at(-1)!.docDate}
              </span>
            )}
            <span className="ml-auto">
              <ReissueButton line={l} testId={`reissue-row-btn-${l.lineId}`} />
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

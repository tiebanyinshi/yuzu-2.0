// 部门小仓的单据清单：待签收、退回修改、全部单据都用这一份

import type { InvDocType } from '@shared/inventory';
import { INV_DOC_META } from '@shared/inventory';
import { DOC_ROW } from '../../lib/docRow';
import { errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { Money } from '../../components/Money';
import { Badge, Card, Notice, Skeleton } from '../../components/ui';
import { useDeptDocs, type DeptDocFilter } from '../dept-stock/queries';
import { StatusChip } from '../inventory/parts';

export const docTitle = (d: { docType: InvDocType; urgent: boolean }) => (d.urgent ? '急采' : INV_DOC_META[d.docType].title);

export function DocList({ deptId, filter, empty, onOpen }: { deptId: number; filter: DeptDocFilter; empty: string; onOpen: (id: number) => void }) {
  const docs = useDeptDocs(deptId, filter);
  if (docs.isPending) return <Skeleton className="h-48" />;
  if (docs.error) return <Notice tone="error" title={errorMessage(docs.error)} />;
  const list = docs.data!;
  if (list.length === 0) return <EmptyState art="calm" title={empty} />;
  return (
    <Card className="overflow-hidden">
      <ul className="divide-y divide-line/70">
        {list.map((d) => (
          <li key={d.id}>
            <button
              type="button"
              onClick={() => onOpen(d.id)}
              className={cn('grid w-full items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-paper-2 md:grid-cols-[150px_minmax(0,1fr)_auto]', DOC_ROW.grid)}
              data-testid={`dept-doc-${d.id}`}
            >
              <span className="num text-[13.5px] font-bold">
                {d.docNo}
                <span className="block font-sans text-[12px] font-medium text-ink-3">{d.docDate}</span>
              </span>
              <span className={DOC_ROW.summary}>
                <span className="block truncate text-[13.5px] font-semibold">
                  {docTitle(d)} · {d.summary || '—'}
                  {d.lineCount > 3 ? ` 等 ${d.lineCount} 行` : ''}
                </span>
                <span className="block truncate text-[12px] text-ink-3">
                  {d.partyName ?? ''} · {d.createdByName}
                  {d.amountCents !== null && d.amountCents > 0 && (
                    <>
                      {' '}
                      · <Money cents={d.amountCents} />
                    </>
                  )}
                </span>
              </span>
              <span className={DOC_ROW.status}>
                {d.deptSigned === false && <Badge tone="yuzu">待签收</Badge>}
                {d.deptSigned === true && <Badge tone="pine">已签收</Badge>}
                {d.needsBackfill && <Badge tone="clay">待补采购单</Badge>}
                <StatusChip status={d.status} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

import { DEPT_INBOUND_KIND_LABELS, DEPT_INBOUND_STATUS_LABELS, missingItems, type DeptInbound } from '@shared/dept-inbound';
import { formatQty } from '@shared/quantity';
import { errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { Badge, Button, Card, Notice, Skeleton } from '../../components/ui';
import { useInbounds, type InboundFilter } from './queries';

const TONE = { submitted: 'yuzu', received: 'pine', rejected: 'clay', cancelled: 'neutral' } as const;

export function InboundStatus({ b }: { b: DeptInbound }) {
  const waiting = b.status === 'submitted' && missingItems(b) > 0;
  return (
    <Badge tone={waiting ? 'lake' : TONE[b.status]} data-testid="inbound-status">
      {waiting ? '等采购建物料' : b.receipt?.voided ? '已冲销' : DEPT_INBOUND_STATUS_LABELS[b.status]}
    </Badge>
  );
}

/** 部门入库的登记：部门看自己的，库管、采购看全店的（showDept） */
export function InboundList({ filter, showDept, empty, onOpen }: { filter: InboundFilter; showDept?: boolean; empty: { title: string; description?: string }; onOpen: (id: number) => void }) {
  const q = useInbounds(filter);
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} />;
  const items = q.data.pages.flatMap((p) => p.items);
  if (items.length === 0) return <EmptyState art="calm" title={empty.title} description={empty.description} />;
  return (
    <div className="space-y-3">
      <Card className="overflow-hidden">
        <ul className="divide-y divide-line/70" data-testid="inbound-list">
          {items.map((b) => (
            <li key={b.id}>
              <button
                type="button"
                onClick={() => onOpen(b.id)}
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-3 text-left hover:bg-paper-2"
                data-testid={`inbound-${b.id}`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-bold">
                    {showDept && `${b.department.name} · `}
                    {b.lines
                      .slice(0, 3)
                      .map((l) => `${l.material?.name ?? l.itemName} ${formatQty(l.qtyMilli)} ${l.material?.inventoryUnit ?? l.itemUnit}`)
                      .join('、')}
                    {b.lines.length > 3 && ` 等 ${b.lines.length} 样`}
                  </span>
                  <span className="block truncate text-[12px] text-ink-3">
                    {DEPT_INBOUND_KIND_LABELS[b.kind]}
                    {(b.supplier?.name || b.shop) && ` · ${b.supplier?.name ?? b.shop}`} · {b.createdBy.name} · {formatDateTime(b.createdAt)}
                  </span>
                </span>
                <InboundStatus b={b} />
              </button>
            </li>
          ))}
        </ul>
      </Card>
      {q.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="ghost" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            看更早的
          </Button>
        </div>
      )}
    </div>
  );
}

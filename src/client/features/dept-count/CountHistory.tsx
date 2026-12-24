import { Link } from 'react-router';
import type { CountSummary } from '@shared/dept-count';
import { formatDateTime } from '../../lib/utils';
import { Badge, Card } from '../../components/ui';

/** 以前盘过的（盘点页、部门资产的记录里都用） */
export function CountHistory({ list }: { list: CountSummary[] }) {
  return (
    <section>
      <h2 className="mb-2 text-[13px] font-bold text-ink-2">以前盘过的</h2>
      <Card className="overflow-hidden">
        <ul className="divide-y divide-line/70">
          {list.map((c) => (
            <li key={c.id}>
              <Link to={`/erp/dept-count/${c.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-3 hover:bg-paper-2">
                <span className="min-w-0">
                  <span className="block text-[14px] font-bold">
                    {c.tally ? `对得上 ${c.tally.same} 样，差异 ${c.tally.diff + c.tally.opening} 样${c.tally.left ? `，没盘到 ${c.tally.left} 样` : ''}` : c.cancelReason}
                  </span>
                  <span className="block text-[12px] text-ink-3">
                    <span className="num">{c.countNo}</span> · {c.submittedByName ?? c.startedByName} · {formatDateTime(c.submittedAt ?? c.startedAt)}
                  </span>
                </span>
                <Badge tone={c.status === 'submitted' ? 'pine' : 'neutral'}>{c.status === 'submitted' ? '已提交' : '取消了'}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

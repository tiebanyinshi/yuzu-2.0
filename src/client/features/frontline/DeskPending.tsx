/**
 * 新版收银台里「结果待确认」的处理区：这张手牌上没收到结果的押金、退押金、锁牌外出、解锁、换牌、转项、加项目，
 * 各出一块柚子现成的处理面板（查回 / 按原内容重新提交 / 确认作废，features/frontdesk/pending.tsx）。
 * 结账的在收款区、单项打折的在那一行的单项操作里，各有自己的面板，不在这里重复。
 */
import type { VisitDetail } from '@shared/frontdesk';
import { Notice } from '../../components/ui';
import { PendingPanel, type useFrontdeskOp } from '../frontdesk/pending';

type VisitOp = ReturnType<typeof useFrontdeskOp<VisitDetail>>;

export function DeskPending({ items, hint, onResolved }: { items: { name: string; op: VisitOp }[]; hint?: string | null; onResolved: (name: string, visit: VisitDetail) => void }) {
  const waiting = items.filter((x) => x.op.pending);
  if (!waiting.length && !hint) return null;
  return (
    <div className="mx-4 mt-3 grid gap-2 lg:mx-6" data-testid="desk-pending">
      {hint && <Notice tone="warning" title={hint} />}
      {waiting.map(({ name, op }) => (
        <div key={name} className="rounded-[14px] border border-yuzu bg-card px-4 py-3" data-testid={`desk-pending-${op.pending!.type}`}>
          <p className="text-[13px] font-bold text-ink">「{name}」这一笔还没收到结果，先在这里处理完，这张手牌才能接着做同一种操作</p>
          <PendingPanel op={op} onResolved={(visit) => onResolved(name, visit)} />
          {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
        </div>
      ))}
    </div>
  );
}

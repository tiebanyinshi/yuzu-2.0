import type { UseQueryResult } from '@tanstack/react-query';
import type { RefundShiftOptions } from '@shared/checkout';
import { errorMessage } from '../../lib/api';
import { cn, formatTime } from '../../lib/utils';
import { Badge, Notice, Skeleton } from '../../components/ui';
import { StartShiftForm } from './ShiftGate';

/** 跨钱箱退款：退给客人的现金从哪个钱箱出（此刻当班的班次）；默认原单收款的班次，已交班时是自己的班次 */
export function RefundDrawerPicker({
  query,
  value,
  onChange,
  then = '再反结账',
}: {
  query: Pick<UseQueryResult<RefundShiftOptions>, 'isPending' | 'error' | 'data'> & { refetch: () => unknown };
  value: number | null;
  onChange: (id: number) => void;
  /** 没有当班钱箱时提示开班以后做什么 */
  then?: string;
}) {
  if (query.isPending) return <Skeleton className="h-16" />;
  if (query.error) return <Notice tone="error" title={errorMessage(query.error)} />;
  const list = query.data!.shifts;
  if (list.length === 0) {
    return (
      <div data-testid="refund-drawer-none">
        <Notice tone="warning" title="现在没有当班的钱箱">
          退给客人的现金要记到当班的交班表里：先开班（登记钱箱里的备用金），{then}。
          <StartShiftForm compact onStarted={() => void query.refetch()} />
        </Notice>
      </div>
    );
  }
  return (
    <div role="radiogroup" aria-label="从哪个钱箱退现金" className="space-y-1.5" data-testid="refund-drawer">
      <p className="text-[12.5px] font-bold text-ink-2">从哪个钱箱退现金</p>
      {list.map((x) => (
        <button
          key={x.id}
          type="button"
          role="radio"
          aria-checked={value === x.id}
          onClick={() => onChange(x.id)}
          className={cn(
            'flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 text-left text-[13px]',
            value === x.id ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-line-strong',
          )}
          data-testid={`refund-drawer-${x.shiftNo}`}
        >
          <span className="font-bold">{x.drawerName ?? `${x.staffName}的钱箱`}</span>
          <span className="text-[12px] text-ink-3">
            班次 {x.shiftNo} · {formatTime(x.startedAt)} 开班
          </span>
          {x.original && <Badge tone="pine">原单收款的班次</Badge>}
          {x.mine && <Badge tone="lake">{x.drawerName ? '你在这个钱箱' : '你的班次'}</Badge>}
        </button>
      ))}
    </div>
  );
}

/**
 * 结账区常驻的几个状态（CX59 G2）：原来靠一闪而过的提示，收银员一转头就看不到了。
 * 应收变了、有加入本单的别组手牌、锁单中、补录中、结果待确认：只要那个状态还在，就一直写在结账区最上面。
 */
import { formatYuan } from '@shared/money';
import { cn } from '../../lib/utils';

export type DeskStatus = { key: 'due' | 'merged' | 'lock' | 'backfill' | 'locked'; text: string; alarm?: boolean };

export function deskStatus(o: { dueChange: { was: number; now: number } | null; merged: number; billLock: boolean; backfill: boolean; locked: boolean }): DeskStatus[] {
  const out: DeskStatus[] = [];
  if (o.locked) out.push({ key: 'locked', text: '结果待确认：先查回', alarm: true });
  if (o.dueChange) out.push({ key: 'due', text: `应收变了 ${formatYuan(o.dueChange.was)} → ${formatYuan(o.dueChange.now)}`, alarm: true });
  if (o.merged > 0) out.push({ key: 'merged', text: `加入本单 ${o.merged} 张` });
  if (o.billLock) out.push({ key: 'lock', text: '锁单中' });
  if (o.backfill) out.push({ key: 'backfill', text: '补录中' });
  return out;
}

export function DeskStatusRow({ items }: { items: DeskStatus[] }) {
  if (!items.length) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-1.5" role="status" data-testid="desk-status">
      {items.map((s) => (
        <span
          key={s.key}
          className={cn('rounded-full px-2.5 py-0.5 text-[12.5px] font-bold', s.alarm ? 'bg-clay-soft text-clay' : 'bg-ember-soft text-ember-deep')}
          data-testid={`desk-status-${s.key}`}
        >
          {s.text}
        </span>
      ))}
    </div>
  );
}

/**
 * 餐饮桌台历史弹窗（2027-01-02 优化）：由原右下角 9 条纯文本选项升级为独立弹窗，
 * 按「开台 → 点菜/换台/并台/拆台/结账 → 清台」清晰分段展示每一轮用餐周期，维修/恢复单独成块。
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { segmentTableHistory, TABLE_HISTORY_LABELS, type TableCycleStatus, type TableHistory, type TableHistoryCycleBlock, type TableHistoryKind } from '@shared/dining-v8115';
import { api, errorMessage } from '../../lib/api';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { Badge, Notice } from '../../components/ui';

const CYCLE_STYLE: Record<TableCycleStatus, { label: string; tone: 'pine' | 'yuzu' | 'lake' | 'clay'; card: string; dot: string }> = {
  active: { label: '用餐中', tone: 'pine', card: 'border-l-4 border-l-pine bg-pine-tint/40', dot: 'bg-pine' },
  dirty: { label: '待清台', tone: 'yuzu', card: 'border-l-4 border-l-yuzu bg-yuzu-tint/50', dot: 'bg-yuzu' },
  done: { label: '已清台闭环', tone: 'lake', card: 'border-l-4 border-l-moss bg-card', dot: 'bg-moss' },
  cancelled: { label: '已撤台', tone: 'clay', card: 'border-l-4 border-l-clay/70 bg-paper-2/50', dot: 'bg-clay' },
};

const kindTone = (k: TableHistoryKind): 'pine' | 'lake' | 'yuzu' | 'clay' | 'neutral' => {
  if (k === 'open' || k === 'move_in' || k === 'merge' || k === 'room_reopen') return 'pine';
  if (k === 'checkout' || k === 'room_close') return 'lake';
  if (k === 'clear' || k === 'restore') return 'neutral';
  if (k === 'cancel' || k === 'checkout_void' || k === 'maintenance') return 'clay';
  return 'yuzu';
};

function tableSpanText(c: TableHistoryCycleBlock): string {
  const parts = [`${formatDateTime(c.startedAt)} 开台`];
  if (c.endedAt && c.clearedAt && c.endedAt !== c.clearedAt) parts.push(`${formatTime(c.endedAt)} 结账/结束`, `${formatTime(c.clearedAt)} 清台`);
  else if (c.clearedAt) parts.push(`${formatTime(c.clearedAt)} 清台`);
  else if (c.endedAt) parts.push(`${formatTime(c.endedAt)} 结账/结束`);
  else parts.push('用餐中');
  const endAt = c.clearedAt ?? c.endedAt;
  if (endAt) {
    const mins = Math.max(0, Math.round((new Date(endAt).getTime() - new Date(c.startedAt).getTime()) / 60_000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${parts.join(' → ')} · 全程 ${h > 0 ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分钟`}`;
  }
  return parts.join(' → ');
}

export function TableHistoryDialog({ table, onClose }: { table: { id: number; name: string }; onClose: () => void }) {
  const [chronological, setChronological] = useState(true);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const q = useQuery({
    queryKey: ['dining', 'table-history', table.id],
    queryFn: () => api.get<TableHistory>(`/api/dining/tables/${table.id}/history`),
    retry: false,
  });
  const segments = useMemo(() => (q.data ? segmentTableHistory(q.data.entries, chronological) : []), [q.data, chronological]);

  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-[920px]"
      title={
        <span className="flex flex-wrap items-center gap-2.5" data-testid="table-history-title">
          桌台房态记录
          <span className="inline-flex h-7 items-center rounded-full bg-pine px-3 text-[12.5px] font-bold text-paper">{table.name}</span>
        </span>
      }
      description="按「开台 → 换台/并台/结账 → 清台」清晰分段，最近的轮次在上面；维修与恢复单独标注"
    >
      <div className="space-y-3" data-testid="table-history-dialog">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12.5px] text-ink-3">
            {q.data
              ? `最近 ${q.data.entries.length} 条记录，分为 ${segments.filter((s) => s.type === 'cycle').length} 轮${q.data.truncated ? `（最多列 ${q.data.limit} 条）` : ''}`
              : '正在加载桌台记录……'}
          </p>
          <button
            type="button"
            onClick={() => setChronological((x) => !x)}
            className="tap relative flex h-8 items-center rounded-full border border-line bg-paper-2 px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
            data-testid="th-order-toggle"
          >
            轮内{chronological ? '正序' : '倒序'}
          </button>
        </div>

        {q.isError && <Notice tone="error" title={`没取到：${errorMessage(q.error)}`} />}
        {q.data && !segments.length && (
          <div className="rounded-xl border border-dashed border-line bg-paper-2/40 px-4 py-10 text-center text-[13.5px] text-ink-3">{table.name} 还没有开台或桌台状态记录</div>
        )}

        {segments.length > 0 && (
          <div className="relative max-h-[62dvh] space-y-3.5 overflow-y-auto pr-1" data-testid="th-cycles">
            {segments.map((seg) => {
              if (seg.type === 'standalone') {
                return (
                  <div key={seg.id} className="rounded-xl border border-dashed border-line-strong bg-paper-2/60 p-3">
                    <p className="mb-1.5 text-[12px] font-semibold text-ink-3">轮次间独立桌台事件（维修 / 恢复 / 单独清台）</p>
                    <ul className="space-y-1">
                      {seg.entries.map((e, i) => (
                        <li key={`${e.at}-${e.kind}-${i}`} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 rounded-lg border border-line bg-card px-3 py-2 text-[13px]">
                          <span className="num shrink-0 text-[12px] font-semibold text-ink-3">{formatDateTime(e.at)}</span>
                          <Badge tone={kindTone(e.kind)}>{TABLE_HISTORY_LABELS[e.kind]}</Badge>
                          <span className="min-w-0 flex-1 text-ink-2">{e.text}</span>
                          {e.operatorName && <span className="shrink-0 text-[12px] text-ink-3">· {e.operatorName}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              }
              const meta = CYCLE_STYLE[seg.status];
              const isCollapsed = !!collapsed[seg.id];
              return (
                <section key={seg.id} className={cn('overflow-hidden rounded-[14px] border border-line shadow-xs', meta.card)} data-testid={`th-cycle-${seg.round}`}>
                  <button
                    type="button"
                    onClick={() => setCollapsed((m) => ({ ...m, [seg.id]: !m[seg.id] }))}
                    className={cn(
                      'tap relative flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-paper-2/50',
                      !isCollapsed && 'border-b border-line',
                    )}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-bold text-ink">第 {seg.round} 轮</span>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        {seg.sessionNo && <span className="num text-[12.5px] font-semibold text-ink-2">{seg.sessionNo}</span>}
                        {seg.summary && <span className="text-[13px] font-semibold text-ink">{seg.summary}</span>}
                      </div>
                      <p className="num text-[12px] text-ink-3">{tableSpanText(seg)}</p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold text-pine">
                      {isCollapsed ? (
                        <>
                          展开 {seg.entries.length} 条 <ChevronRight className="size-3.5" aria-hidden />
                        </>
                      ) : (
                        <>
                          收起 ({seg.entries.length} 条) <ChevronDown className="size-3.5" aria-hidden />
                        </>
                      )}
                    </span>
                  </button>
                  {!isCollapsed && (
                    <ol className="relative space-y-1 px-4 py-2.5 before:absolute before:top-4 before:bottom-4 before:left-[23px] before:w-[2px] before:bg-line">
                      {seg.entries.map((e, i) => (
                        <li key={`${e.at}-${e.kind}-${i}`} className="relative flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 py-1.5 pl-5 text-[13px]">
                          <span className={cn('absolute top-3 left-[4px] size-2 rounded-full ring-2 ring-card', meta.dot)} aria-hidden />
                          <span className="num w-[96px] shrink-0 text-[12px] font-semibold text-ink-3">{formatDateTime(e.at)}</span>
                          <Badge tone={kindTone(e.kind)}>{TABLE_HISTORY_LABELS[e.kind]}</Badge>
                          <span className="min-w-0 flex-1 text-ink-2">{e.text}</span>
                          {e.operatorName && <span className="shrink-0 text-[12px] text-ink-3">· {e.operatorName}</span>}
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}

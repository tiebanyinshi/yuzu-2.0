// 实时动态（代码包第二版 2026-12-14「客服部 · 实时评查更新」下面那一栏）：全店差评的登记、评查、转发、部门回复按时间倒排，
// 一次转发、一次批量闭环涉及几条的并成一条。页面每分钟刷一次（useLivePoll），自己写了以后马上重取（useCsRefresh），
// 所以叫「实时」不靠推送。店主 2026-12-14（KF16）：全店都可以看——差评公示（全店）里点差评打开那一条，差评评查里跳到实时评查的那一条。

import { CS_EVENT_KIND_LABELS, type CsActivity } from '@shared/cs-reviews';
import { cn, formatDateTime, relativeTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Card, Skeleton } from '../../components/ui';
import { useCsActivity } from './csApi';
import { RecipientBadges, StatusBadge } from './csParts';

const DOT: Record<CsActivity['kind'], string> = { submit: 'bg-ember', review: 'bg-pine', forward: 'bg-lake', reply: 'bg-moss', edit: 'bg-yuzu' };

export function CsActivityFeed({ onOpen }: { onOpen: (id: number) => void }) {
  const q = useCsActivity();
  const items = q.data;
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="cs-activity">
      <div className="flex items-baseline gap-3">
        <h2 className="text-[15px] font-semibold">实时动态</h2>
        <span className="text-[12.5px] text-ink-3">登记、部门回复、对客回复、转发、修改，新的在前；每分钟刷新</span>
        {items && <span className="num ml-auto text-[12.5px] text-ink-3">{items.length} 条</span>}
      </div>
      {q.error && !items ? (
        <LoadFailed title="动态没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : !items ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有动态；登记第一条差评以后在这里看到。</p>
      ) : (
        <ol className="scroll-thin flex max-h-[min(420px,50dvh)] flex-col overflow-y-auto overscroll-contain pr-1">
          {items.map((a) => (
            <li key={a.id} className="flex gap-3 border-b border-line py-2 last:border-b-0">
              <span aria-hidden className={cn('mt-1.5 size-2 shrink-0 rounded-full', DOT[a.kind])} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-3">
                  <span className="font-semibold text-ink-2">{CS_EVENT_KIND_LABELS[a.kind]}</span>
                  {a.status && <StatusBadge status={a.status} />}
                  <span>{a.staffName}</span>
                  <time className="num" dateTime={a.createdAt} title={formatDateTime(a.createdAt)}>
                    {relativeTime(a.createdAt)}
                  </time>
                </p>
                <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-[13px]">
                  {a.reviews.slice(0, 3).map((r) => (
                    <button key={r.id} type="button" className="tap relative min-w-0 text-left [overflow-wrap:anywhere] hover:text-pine" onClick={() => onOpen(r.id)}>
                      <b className="font-semibold">{r.deptName}</b>：{r.content}
                    </button>
                  ))}
                  {a.reviews.length > 3 && <span className="text-[12.5px] text-ink-3">等 {a.reviews.length} 条</span>}
                </p>
                {a.note && a.kind !== 'submit' && <p className="text-[12.5px] text-ink-2 [overflow-wrap:anywhere]">{a.note}</p>}
                {a.recipients.length > 0 && <RecipientBadges recipients={a.recipients} />}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

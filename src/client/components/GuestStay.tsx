/**
 * 滴手牌看客人的页面都显示的一行：入场时间与在场时长（汤泉收银需求 1205-13，店主 2026-12-05：
 * 「在任何滴手牌查看客人消费的页面，都加入入场时间和在场时长」）。时长按服务器时钟算，每 30 秒刷新。
 * 点单、吧台、房态、泡池、餐厅入口、平板点餐、休闲娱乐用它；收银台、发卡台客人卡原来就有。
 */
import { useServerNow } from '../lib/serverClock';
import { cn, formatTime } from '../lib/utils';

/** 在场时长："45 分钟" / "2 小时 05 分" */
export function stayLabel(checkedInAt: string, now: number): string {
  const min = Math.max(0, Math.floor((now - new Date(checkedInAt).getTime()) / 60_000));
  if (min < 60) return `${min} 分钟`;
  return `${Math.floor(min / 60)} 小时 ${String(min % 60).padStart(2, '0')} 分`;
}

/** 入场时刻：今天的写时分，跨天的带上月日 */
function enteredLabel(checkedInAt: string, now: number): string {
  const d = new Date(checkedInAt);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? formatTime(checkedInAt) : `${d.getMonth() + 1}月${d.getDate()}日 ${formatTime(checkedInAt)}`;
}

export function GuestStay({ checkedInAt, className, testId = 'guest-stay' }: { checkedInAt: string | null | undefined; className?: string; testId?: string }) {
  const now = useServerNow(undefined);
  if (!checkedInAt) return null;
  return (
    <span className={cn('inline-flex flex-wrap items-baseline gap-x-1.5 text-[12.5px] text-ink-3', className)} data-testid={testId}>
      <span>
        入场 <b className="num font-semibold text-ink-2">{enteredLabel(checkedInAt, now)}</b>
      </span>
      <span aria-hidden>·</span>
      <span>
        在场 <b className="num font-semibold text-ink-2">{stayLabel(checkedInAt, now)}</b>
      </span>
    </span>
  );
}

// 房态中心七种状态的样子：颜色 + 文字 + 图标，卡片与状态章共用这一张表。
// 回测整改 P01（回测 3-2）：空闲 绿、在用 蓝、待清 黄、维修 红 四色固定，走样式表里只给房态用的 --color-room-*（值见 @shared/room-colors）；
// 卡片底色、左侧色条、状态点三处同源；已预订用中性灰、待查用湖蓝、占用（店主 2026-12-18）用提醒的橙色（字用 ember-deep），不占这四色。

import { CalendarClock, CircleCheck, ClipboardCheck, Lock, Sparkles, Timer, Wrench } from 'lucide-react';
import { ROOM_STATUS_LABELS, type RoomStatus } from '@shared/room-center';
import { cn } from '../../lib/utils';

export const STATUS_META: Record<RoomStatus, { icon: typeof Timer; card: string; bar: string; text: string; dot: string }> = {
  free: { icon: CircleCheck, card: 'border-room-free/40 bg-room-free-soft', bar: 'border-l-room-free', text: 'text-room-free-ink', dot: 'bg-room-free' },
  in_use: { icon: Timer, card: 'border-room-in-use/40 bg-room-in-use-soft', bar: 'border-l-room-in-use', text: 'text-room-in-use-ink', dot: 'bg-room-in-use' },
  dirty: { icon: Sparkles, card: 'border-room-dirty/50 bg-room-dirty-soft', bar: 'border-l-room-dirty', text: 'text-room-dirty-ink', dot: 'bg-room-dirty' },
  // 待查（店主 2026-12-14：待清 → 待查 → 空闲）：收拾好了等查房员看，用湖蓝（不占房态四色，照「已预订」用别的颜色）
  inspect: { icon: ClipboardCheck, card: 'border-lake/40 bg-lake-soft', bar: 'border-l-lake', text: 'text-lake', dot: 'bg-lake' },
  maintenance: {
    icon: Wrench,
    card: 'border-room-maintenance/40 bg-room-maintenance-soft',
    bar: 'border-l-room-maintenance',
    text: 'text-room-maintenance-ink',
    dot: 'bg-room-maintenance',
  },
  // 占用（店主 2026-12-18）：取消占用以前不能用；橙色只做色块、圆点，字用 ember-deep（docs/DESIGN.md）
  blocked: { icon: Lock, card: 'border-ember/50 bg-ember-soft', bar: 'border-l-ember', text: 'text-ember-deep', dot: 'bg-ember' },
  booked: { icon: CalendarClock, card: 'border-line-strong bg-paper-2', bar: 'border-l-ink-4', text: 'text-ink-2', dot: 'bg-ink-3' },
};

/** 状态章：图标 + 文字（16 像素），底色用卡片色、边线与字用状态色——放在哪种底色的卡片上都看得清 */
export function StatusChip({ status, className, compact = false }: { status: RoomStatus; className?: string; /** 卡片右下角用的小号（颜色一样，只是小一点） */ compact?: boolean }) {
  const m = STATUS_META[status];
  const Icon = m.icon;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border border-current/30 bg-card leading-none font-bold whitespace-nowrap',
        compact ? 'h-6 px-2 text-[13px]' : 'h-7 px-2.5 text-[16px]',
        m.text,
        className,
      )}
      data-testid="rc-status"
    >
      <span className={cn('size-2 shrink-0 rounded-full', m.dot)} aria-hidden data-testid="rc-status-dot" />
      {!compact && <Icon className="size-4" aria-hidden />}
      {ROOM_STATUS_LABELS[status]}
    </span>
  );
}

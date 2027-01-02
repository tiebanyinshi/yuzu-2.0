// 对客按摩双 APK 技师卡片与无照片工号占位卡：
//   · 实时跟随系统钟房，根据 plannedEndAt / upcomingAt 每秒精准倒计时（不依赖页面刷新）；
//   · 无照片技师自动渲染黑金工号占位卡，确保所有钟房在岗/上钟/即将上班（≤ 10 分钟）技师全部清晰呈现；
//   · 同步展示该技师对应的系统实时项目价（按后台专业/资深等级规则）。

import { memo } from 'react';
import { Check, ChevronRight, Clock3 } from 'lucide-react';
import type { GuestMassageTech } from '@shared/guest-massage';
import { formatYuan } from '@shared/money';

/** 按服务端同步时钟实时计算技师距离下钟还剩几分钟 */
export function liveRemainingMinutes(tech: Pick<GuestMassageTech, 'plannedEndAt' | 'freeInMinutes'>, now: number): number | null {
  if (tech.plannedEndAt) {
    const ts = Date.parse(tech.plannedEndAt);
    if (Number.isFinite(ts)) return Math.max(0, Math.ceil((ts - now) / 60_000));
  }
  return tech.freeInMinutes;
}

/** 按服务端同步时钟实时计算下一班次技师还剩几分钟可上钟 */
export function liveUpcomingMinutes(tech: Pick<GuestMassageTech, 'upcomingAt' | 'upcomingInMinutes'>, now: number): number | null {
  if (tech.upcomingAt) {
    const ts = Date.parse(tech.upcomingAt);
    if (Number.isFinite(ts)) return Math.max(0, Math.ceil((ts - now) / 60_000));
  }
  return tech.upcomingInMinutes;
}

export interface TechStatusBadge {
  dot: string;
  label: string;
  countdown: string | null;
  detail: string;
}

export function techStatusMeta(tech: GuestMassageTech, now: number): TechStatusBadge {
  if (tech.status === 'idle') {
    return { dot: 'bg-gm-ok', label: '空闲', countdown: null, detail: '当前空闲，可立即安排上钟' };
  }
  if (tech.status === 'upcoming') {
    const mins = liveUpcomingMinutes(tech, now);
    const shiftPrefix = tech.shiftName ? `${tech.shiftName} · ` : '';
    const countdown = mins !== null && mins > 0 ? `约 ${mins} 分后可上钟` : '即将开班可上钟';
    return {
      dot: 'bg-gm-gold-hi',
      label: '即将上班',
      countdown,
      detail: `${shiftPrefix}${countdown}（可提前下单预约）`,
    };
  }
  if (tech.status === 'busy') {
    const mins = liveRemainingMinutes(tech, now);
    const countdown = mins !== null ? (mins > 0 ? `约 ${mins} 分后下钟` : '即将下钟') : '上钟中 · 可预约';
    return {
      dot: 'bg-gm-warn',
      label: '上钟中',
      countdown,
      detail: mins !== null ? (mins > 0 ? `预计 ${mins} 分钟后下钟，可提前预约下一钟` : '即将下钟，可预约下一钟') : '正在上钟服务中，可提前预约下一钟',
    };
  }
  return { dot: 'bg-gm-locked-ink', label: '已下班', countdown: null, detail: '当前不在岗' };
}

/** 无照片技师的精致黑金工号占位卡（支持卡片大图与头像小图两种规格） */
export function TechPhotoFallback({ tech, compact = false }: { tech: Pick<GuestMassageTech, 'techNo' | 'name' | 'kind' | 'gradeLabel'>; compact?: boolean }) {
  if (compact) {
    return (
      <div className="flex size-full flex-col items-center justify-center bg-gradient-to-br from-gm-warm via-gm-card-hi to-gm-deep text-center">
        <span className="font-serif text-[20px] leading-none font-semibold text-gm-gold-hi tabular-nums 2xl:text-[26px]">{tech.techNo}</span>
        <span className="mt-0.5 text-[12px] tracking-wider text-gm-muted">号技师</span>
      </div>
    );
  }
  return (
    <div className="flex size-full flex-col items-center justify-center bg-gradient-to-br from-gm-warm via-gm-card-hi to-gm-deep px-3 text-center">
      <div className="flex size-16 flex-col items-center justify-center rounded-full border border-gm-gold/40 bg-gm-bg/65 shadow-[0_6px_22px_rgba(0,0,0,0.45)] 2xl:size-24">
        <span className="font-serif text-[24px] leading-none font-semibold tracking-wider text-gm-gold-hi tabular-nums 2xl:text-[36px]">{tech.techNo}</span>
        <span className="mt-1 text-[12px] tracking-[0.14em] text-gm-gold-mid">号</span>
      </div>
      <div className="mt-2 truncate max-w-full font-serif text-[16px] font-medium text-gm-ink 2xl:mt-3 2xl:text-[22px]">{tech.name}</div>
      <div className="mt-0.5 text-[12px] text-gm-muted 2xl:text-[13px]">
        {tech.kind || '技师'} · {tech.gradeLabel.replace('技师', '')}
      </div>
    </div>
  );
}

export const TechPhotoCard = memo(function TechPhotoCard({
  tech,
  rank,
  now,
  priceCents,
  tierLabel,
  actionLabel,
  selected = false,
  className = '',
  onPick,
}: {
  tech: GuestMassageTech;
  rank: number;
  now: number;
  priceCents?: number;
  tierLabel?: string;
  actionLabel?: string;
  selected?: boolean;
  className?: string;
  onPick: (techId: number) => void;
}) {
  const st = techStatusMeta(tech, now);
  return (
    <button
      type="button"
      onClick={() => onPick(tech.id)}
      data-testid={`gm-tech-${tech.id}`}
      className={`tap gm-card-gpu relative flex min-h-0 flex-col overflow-hidden rounded-xl border bg-gm-card text-left transition-colors 2xl:rounded-2xl ${
        selected ? 'border-gm-gold-mid ring-1 ring-gm-gold-mid/60' : 'border-gm-gold/12 hover:border-gm-gold/45'
      } ${className}`}
    >
      <div className="relative flex-1 min-h-0 w-full overflow-hidden bg-gm-bg">
        {tech.photos[0] ? (
          <img src={tech.photos[0]} alt={tech.name} loading="lazy" decoding="async" draggable={false} className="size-full object-cover object-top" />
        ) : (
          <TechPhotoFallback tech={tech} />
        )}

        <span className="absolute top-2 left-2 flex size-6 items-center justify-center rounded-full bg-gm-deep/85 text-[12px] font-medium text-gm-ink tabular-nums 2xl:top-3 2xl:left-3 2xl:size-8 2xl:text-[13px]">
          {String(rank).padStart(2, '0')}
        </span>

        <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-gm-deep/85 px-2 py-0.5 text-[12px] text-gm-ink 2xl:top-3 2xl:right-3 2xl:gap-1.5 2xl:px-3 2xl:py-1">
          <span className={`size-1.5 rounded-full 2xl:size-2 ${st.dot}`} />
          {st.label}
        </span>

        {tech.isRecommended && tech.status === 'idle' && (
          <span className="absolute bottom-2 left-2 rounded-full bg-gm-gold-hi px-2.5 py-0.5 text-[12px] font-semibold text-gm-ink-dark 2xl:bottom-3 2xl:left-3 2xl:px-3 2xl:py-1">店长推荐</span>
        )}

        {st.countdown && (
          <span
            data-testid={`gm-tech-countdown-${tech.id}`}
            className={`absolute right-2 bottom-2 left-2 inline-flex items-center justify-center gap-1 rounded-full border px-2 py-0.5 text-[12px] font-medium 2xl:right-3 2xl:bottom-3 2xl:left-3 2xl:px-3 2xl:py-1 ${
              tech.status === 'upcoming' ? 'border-gm-gold/45 bg-gm-deep/92 text-gm-gold-hi' : 'border-gm-warn/40 bg-gm-deep/92 text-gm-gold-pale'
            }`}
          >
            <Clock3 className="size-3 shrink-0 2xl:size-3.5" aria-hidden />
            <span className="truncate">{st.countdown}</span>
          </span>
        )}
      </div>

      <div className="shrink-0 px-2.5 py-2 2xl:px-4 2xl:py-3">
        <div className="flex items-baseline justify-between gap-1.5">
          <div className="min-w-0 truncate">
            <span className="text-[15px] font-medium text-gm-ink 2xl:text-[20px]">{tech.name}</span>
            <span className="ml-1.5 text-[12px] text-gm-muted 2xl:ml-2 2xl:text-[14px]">{tech.techNo} 号</span>
          </div>
          {priceCents !== undefined ? (
            <span className="shrink-0 text-[13px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[16px]">{formatYuan(priceCents)}</span>
          ) : selected ? (
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-gm-gold text-gm-ink-dark">
              <Check className="size-3.5" aria-hidden />
            </span>
          ) : actionLabel ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-[12px] font-medium text-gm-gold 2xl:text-[14px]">
              {actionLabel}
              <ChevronRight className="size-3.5 shrink-0 2xl:size-4" aria-hidden />
            </span>
          ) : (
            <ChevronRight className="size-4 shrink-0 text-gm-muted" aria-hidden />
          )}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-1 text-[12px] text-gm-muted 2xl:mt-1 2xl:text-[13px]">
          <span className="truncate">
            {tech.kind || '按摩'} · {tierLabel || tech.gradeLabel.replace('技师', '')}
          </span>
          {tech.status === 'upcoming' && tech.shiftName ? (
            <span className="shrink-0 text-gm-gold-mid">{tech.shiftName}</span>
          ) : tech.hiredDays !== null ? (
            <span className="shrink-0">入职 {tech.hiredDays} 天</span>
          ) : null}
        </div>
      </div>
    </button>
  );
});

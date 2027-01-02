// 对客按摩双 APK 子视图集合（提交完成页、项目详情页、技师资料页、确认安排与提前预约页）：
// 从 GuestMassagePage 拆出，保持主文件简洁易读，同时全部文字 ≥ 12px、双分辨率（1067×600 / 1920×1080）完整适配。

import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Check, ChevronLeft, ChevronRight, Clock3, Lock, Nfc } from 'lucide-react';
import { EXTEND_MODE_LABELS } from '@shared/clockroom';
import {
  filterGuestMassageItems,
  GUEST_MASSAGE_MODE_META,
  type GuestMassageItem,
  type GuestMassageMode,
  type GuestMassageOrderView,
  type GuestMassageTech,
  type GuestMassageUnlockView,
  type GuestMassageView,
} from '@shared/guest-massage';
import { formatYuan } from '@shared/money';
import { formatTime } from '../../lib/utils';
import { TechPhotoFallback, liveRemainingMinutes, liveUpcomingMinutes, techStatusMeta } from './GuestMassageTechCard';
import { useDragScroll } from './useDragScroll';

export interface ScheduleOptionItem {
  key: 'auto' | '+15' | '+30' | '+60';
  label: string;
  iso: string | null;
}

export function GuestMassageSubmittedView({ mode, order, onHome }: { mode: GuestMassageMode; order: GuestMassageOrderView; onHome: () => void }) {
  const meta = GUEST_MASSAGE_MODE_META[mode];
  return (
    <div
      className="mt-3 grid flex-1 min-h-0 grid-cols-[36%_1fr] overflow-hidden rounded-2xl border border-gm-gold/15 bg-gm-card-lo 2xl:mt-4 2xl:grid-cols-[38%_1fr] 2xl:rounded-3xl"
      data-testid="gm-submitted"
    >
      <div className="relative flex flex-col justify-end bg-gradient-to-br from-gm-warm via-gm-card to-gm-deep p-6 2xl:p-10">
        <div className="mb-3 flex gap-1.5 2xl:mb-4">
          <span className="h-[3px] w-7 rounded bg-gm-slate" />
          <span className="h-[3px] w-7 rounded bg-gm-gold-mid" />
          <span className="h-[3px] w-7 rounded bg-gm-amber" />
        </div>
        <p className="text-[12px] tracking-[0.2em] text-gm-gold-mid uppercase 2xl:text-[13px]">{order.orderKind === 'extend' ? 'EXTENSION CONFIRMED' : meta.subtitle}</p>
        <h2 className="mt-1.5 font-serif text-[26px] font-medium text-gm-ink 2xl:mt-2 2xl:text-[36px]">{order.itemName}</h2>
        <p className="mt-1.5 text-[13px] text-gm-ink-3 2xl:mt-2 2xl:text-[15px]">
          {order.orderKind === 'extend' && order.extendMode
            ? `${EXTEND_MODE_LABELS[order.extendMode]} · +${order.durationMinutes ?? 0} 分钟 · ${formatYuan(order.amountCents)}`
            : `${order.itemCategory}${order.durationMinutes ? ` · ${order.durationMinutes} 分钟` : ''} · ${formatYuan(order.amountCents)}`}
        </p>
      </div>
      <div className="flex flex-col items-center justify-center px-6 text-center 2xl:px-12">
        <div className="flex size-14 items-center justify-center rounded-full border border-gm-gold/40 bg-gm-gold/10 2xl:size-20">
          <Check className="size-7 text-gm-gold 2xl:size-9" aria-hidden />
        </div>
        <h1 className="mt-4 font-serif text-[28px] font-medium text-gm-ink 2xl:mt-6 2xl:text-[40px]">
          {order.orderKind === 'extend' ? '加钟已确认' : order.scheduledAt ? '预约安排已提交' : '安排已提交'}
        </h1>
        <p className="mt-2 max-w-xl text-[14px] text-gm-ink-3 2xl:mt-3 2xl:text-[17px]">
          {order.orderKind === 'extend'
            ? `已为您完成${order.extendMode ? EXTEND_MODE_LABELS[order.extendMode] : '加钟'}（+${order.durationMinutes ?? 0} 分钟，${formatYuan(order.amountCents)}），钟房倒计时与康美已实时同步更新。`
            : order.fulfillment === 'arrange_queue'
              ? order.scheduledAt
                ? `预约单（预计 ${formatTime(order.scheduledAt)}）已实时传达至康美「项目安排」，服务员将按时为您安排。`
                : '订单已实时传达至康美安排包房，服务员将尽快引导您前往包房。'
              : '订单已直连系统派钟并同步康美，技师将尽快前往您的床位为您服务。'}
        </p>
        <div className="mt-5 grid w-full max-w-2xl grid-cols-3 divide-x divide-gm-gold/12 rounded-2xl border border-gm-gold/15 bg-gm-bg py-3.5 2xl:mt-8 2xl:py-5">
          <div>
            <div className="text-[12px] text-gm-muted 2xl:text-[13px]">{order.scheduledAt ? '预计上钟' : mode === 'lounge' ? '床位' : '来源房号'}</div>
            <div className="mt-0.5 text-[16px] font-medium text-gm-ink 2xl:mt-1 2xl:text-[20px]">{order.scheduledAt ? formatTime(order.scheduledAt) : order.sourceSpaceLabel}</div>
          </div>
          <div>
            <div className="text-[12px] text-gm-muted 2xl:text-[13px]">{order.orderKind === 'extend' ? '加钟金额' : '服务项目'}</div>
            <div className="mt-0.5 truncate px-2 text-[16px] font-medium text-gm-gold-hi 2xl:mt-1 2xl:text-[20px]">{order.orderKind === 'extend' ? formatYuan(order.amountCents) : order.itemName}</div>
          </div>
          <div>
            <div className="text-[12px] text-gm-muted 2xl:text-[13px]">指定技师</div>
            <div className="mt-0.5 text-[16px] font-medium text-gm-ink 2xl:mt-1 2xl:text-[20px]">
              {order.techName} {order.techNo} 号
            </div>
          </div>
        </div>
        <p className="mt-3 text-[12px] text-gm-muted 2xl:mt-4 2xl:text-[13px]">
          手牌尾号 {order.tagHint} · 二次确认解锁：{order.unlockedByName} · 金额 {formatYuan(order.amountCents)}
        </p>
        <button
          type="button"
          onClick={onHome}
          data-testid="gm-submitted-home"
          className="tap relative mt-5 rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-10 py-2.5 text-[15px] font-semibold text-gm-ink-dark 2xl:mt-8 2xl:px-14 2xl:py-3.5 2xl:text-[18px]"
        >
          返回首页
        </button>
      </div>
    </div>
  );
}

export function GuestMassageProjectDetailView({
  mode,
  view,
  item,
  freeCount,
  onPickTech,
}: {
  mode: GuestMassageMode;
  view: GuestMassageView;
  item: GuestMassageItem;
  freeCount: number;
  onPickTech: () => void;
}) {
  return (
    <div className="grid flex-1 min-h-0 grid-cols-[38%_1fr] gap-5 pt-1 2xl:grid-cols-[44%_1fr] 2xl:gap-7">
      <div className="flex flex-col justify-end rounded-2xl border border-gm-gold/14 bg-gradient-to-br from-gm-warm via-gm-card to-gm-deep p-6 2xl:rounded-3xl 2xl:p-10">
        <p className="text-[12px] tracking-[0.18em] text-gm-gold-mid uppercase 2xl:text-[13px]">{item.groupName}</p>
        <h2 className="mt-1.5 font-serif text-[28px] font-medium text-gm-ink 2xl:mt-2 2xl:text-[40px]">{item.name}</h2>
        <div className="mt-2 font-serif text-[24px] font-semibold text-gm-gold-hi tabular-nums 2xl:mt-4 2xl:text-[34px]">
          {item.maxPriceCents > item.minPriceCents ? `${formatYuan(item.minPriceCents)} – ${formatYuan(item.maxPriceCents)}` : formatYuan(item.minPriceCents)}
        </div>
      </div>
      <div className="gm-scroll-y relative flex flex-col rounded-2xl border border-gm-gold/14 bg-gm-card-lo p-6 2xl:rounded-3xl 2xl:p-10">
        <h2 className="font-serif text-[26px] font-medium text-gm-ink 2xl:text-[36px]">{item.name}</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[14px] text-gm-gold-mid 2xl:mt-3 2xl:text-[16px]">
          <Clock3 className="size-4" aria-hidden />
          <span>{item.durationMinutes ? `${item.durationMinutes} 分钟` : '标准时长'}</span>
          <span className="rounded-full bg-gm-gold/12 px-3 py-0.5 text-[12px] 2xl:text-[13px]">{item.groupName}</span>
          <span className="rounded-full bg-gm-warm px-3 py-0.5 text-[12px] text-gm-gold-pale 2xl:text-[13px]">
            {item.clockCategory === 'double' ? `双钟项目（>${view.clockRules.singleClockMaxMinutes} 分可分单/双钟加钟）` : '单钟项目（整项加钟）'}
          </span>
        </div>
        <p className="mt-4 text-[14px] leading-relaxed text-gm-ink-3 2xl:mt-6 2xl:text-[16px]">
          {mode === 'room'
            ? '首次下单按整项安排，请呼叫服务员刷卡解锁后轻贴手牌提交，我们将尽快为您安排专属包房；服务中如需加钟，由服务员解锁后按门店单双钟规则计价。'
            : '首次下单按整项安排，请呼叫服务员刷卡解锁后轻贴手牌下单；服务中如需加钟，由服务员解锁后按门店单双钟规则计价。'}
        </p>
        {item.defaultExtendOptions.length > 0 && (
          <div className="mt-4 rounded-xl border border-gm-gold/14 bg-gm-card-hi p-4 2xl:mt-6 2xl:rounded-2xl 2xl:p-5">
            <div className="text-[12px] text-gm-muted 2xl:text-[13px]">加钟参考价（按实际选定技师等级与后台单双钟规则实时同步）</div>
            <div className="mt-2 grid grid-cols-2 gap-3">
              {item.defaultExtendOptions.map((opt) => (
                <div key={opt.mode} className="rounded-xl border border-gm-gold/12 bg-gm-bg/70 px-3.5 py-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[14px] font-medium text-gm-ink 2xl:text-[16px]">{EXTEND_MODE_LABELS[opt.mode]}</span>
                    <span className="font-serif text-[16px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[20px]">{formatYuan(opt.unitPrice)}</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-gm-muted 2xl:text-[13px]">+{opt.minutes} 分钟</div>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="mt-auto flex items-center justify-between border-t border-gm-gold/10 pt-4 2xl:pt-6">
          <span className="text-[14px] text-gm-muted 2xl:text-[16px]">
            {freeCount} 位空闲 · 共 {item.techIds.length} 位可预约
          </span>
          <button
            type="button"
            onClick={onPickTech}
            className="tap relative rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-9 py-2.5 text-[15px] font-semibold text-gm-ink-dark 2xl:px-12 2xl:py-3.5 2xl:text-[17px]"
          >
            选择技师
          </button>
        </div>
      </div>
    </div>
  );
}

/** 按技师选第二步：选定技师后左侧展示人物照（支持多图切换与无照工号兜底），右侧展示该技师可做服务项目选择 */
export function GuestMassageTechItemsView({
  tech,
  items,
  groupOrder,
  initialGroup,
  now,
  onSelectItem,
  onBack,
}: {
  tech: GuestMassageTech | undefined;
  items: GuestMassageItem[];
  groupOrder: readonly string[];
  initialGroup: string | null;
  now: number;
  onSelectItem: (itemId: number) => void;
  onBack: () => void;
}) {
  const [photoIndex, setPhotoIndex] = useState(0);
  const [localGroup, setLocalGroup] = useState<string | null>(initialGroup);
  const itemScroll = useDragScroll('y');
  const catScroll = useDragScroll('x');

  const availableGroups = useMemo(() => {
    const present = new Set(items.map((it) => it.groupName));
    const ordered = groupOrder.filter((g) => present.has(g));
    for (const g of present) {
      if (!ordered.includes(g)) ordered.push(g);
    }
    return ordered;
  }, [items, groupOrder]);

  useEffect(() => {
    setPhotoIndex(0);
    setLocalGroup(initialGroup);
    itemScroll.resetScroll();
  }, [tech?.id, initialGroup, itemScroll]);

  const effectiveGroup = localGroup && availableGroups.includes(localGroup) ? localGroup : null;
  const visibleItems = useMemo(() => filterGuestMassageItems(items, { group: effectiveGroup }), [items, effectiveGroup]);

  if (!tech) {
    return (
      <div className="mt-4 flex flex-1 flex-col items-center justify-center gap-4 rounded-2xl border border-gm-gold/15 bg-gm-card-lo p-8 text-center" data-testid="gm-tech-items-missing">
        <p className="text-[16px] text-gm-gold-pale">所选技师刚刚下班或钟房状态已更新，请返回重新选择技师。</p>
        <button type="button" onClick={onBack} className="tap relative rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-8 py-2.5 text-[15px] font-semibold text-gm-ink-dark">
          返回技师列表
        </button>
      </div>
    );
  }

  const st = techStatusMeta(tech, now);
  const photoCount = tech.photos.length;
  const activePhoto = photoCount > 0 ? tech.photos[photoIndex % photoCount] : null;
  const isReservable = tech.status === 'busy' || tech.status === 'upcoming';
  const showCategoryTabs = availableGroups.length > 1;
  const stepPhoto = (delta: number) => {
    if (photoCount <= 1) return;
    setPhotoIndex((cur) => (cur + delta + photoCount) % photoCount);
  };

  return (
    <div className="grid flex-1 min-h-0 grid-cols-[36%_minmax(0,1fr)] gap-4 pt-1 2xl:grid-cols-[38%_minmax(0,1fr)] 2xl:gap-7" data-testid="gm-tech-items-screen">
      {/* 左侧：技师人物照主视觉（无照回退黑金工号卡，底部深咖渐层承载称呼、等级、简介与擅长标签） */}
      <div className="relative flex min-h-0 flex-col overflow-hidden rounded-2xl border border-gm-gold/20 bg-gm-card-lo 2xl:rounded-3xl" data-testid="gm-tech-portrait-pane">
        {activePhoto ? (
          <img src={activePhoto} alt={tech.name} draggable={false} className="size-full object-cover object-top" />
        ) : (
          <div className="flex size-full flex-col items-center justify-center bg-gradient-to-br from-gm-warm via-gm-card-hi to-gm-deep px-6 pb-28 text-center 2xl:pb-36">
            <div className="flex size-28 flex-col items-center justify-center rounded-full border border-gm-gold/40 bg-gm-bg/65 shadow-[0_8px_28px_rgba(0,0,0,0.45)] 2xl:size-36">
              <span className="font-serif text-[36px] leading-none font-semibold tracking-wider text-gm-gold-hi tabular-nums 2xl:text-[44px]">{tech.techNo}</span>
              <span className="mt-1 text-[12px] tracking-[0.14em] text-gm-gold-mid 2xl:text-[14px]">号技师</span>
            </div>
            <div className="mt-3 text-[14px] text-gm-muted 2xl:text-[16px]">
              {tech.kind || '按摩'} · {tech.gradeLabel}
            </div>
          </div>
        )}

        <span
          data-testid="gm-tech-items-status"
          className={`absolute top-3.5 left-3.5 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] 2xl:top-5 2xl:left-5 2xl:gap-2 2xl:px-4 2xl:py-1.5 2xl:text-[14px] ${
            tech.status === 'idle'
              ? 'border-gm-ok/35 bg-gm-deep/85 text-gm-ok-ink'
              : tech.status === 'upcoming'
                ? 'border-gm-gold/45 bg-gm-deep/88 text-gm-gold-hi'
                : 'border-gm-warn/40 bg-gm-deep/88 text-gm-gold-pale'
          }`}
        >
          <span className={`size-2 rounded-full ${st.dot}`} />
          {tech.status === 'idle' ? '空闲 · 可立即安排' : `${st.label}${st.countdown ? ` · ${st.countdown}` : ''}`}
        </span>

        {tech.isRecommended && tech.status === 'idle' && (
          <span className="absolute top-3.5 right-3.5 rounded-full bg-gm-gold-hi px-3 py-1 text-[12px] font-semibold text-gm-ink-dark 2xl:top-5 2xl:right-5 2xl:px-3.5 2xl:text-[13px]">店长推荐</span>
        )}

        {photoCount > 1 && (
          <>
            <button
              type="button"
              aria-label="上一张照片"
              onClick={() => stepPhoto(-1)}
              data-testid="gm-photo-prev"
              className="tap absolute top-[42%] left-2.5 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-gm-gold/25 bg-gm-deep/75 text-gm-ink hover:border-gm-gold/60 2xl:left-4 2xl:size-11"
            >
              <ChevronLeft className="size-4 2xl:size-5" aria-hidden />
            </button>
            <button
              type="button"
              aria-label="下一张照片"
              onClick={() => stepPhoto(1)}
              data-testid="gm-photo-next"
              className="tap absolute top-[42%] right-2.5 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-gm-gold/25 bg-gm-deep/75 text-gm-ink hover:border-gm-gold/60 2xl:right-4 2xl:size-11"
            >
              <ChevronRight className="size-4 2xl:size-5" aria-hidden />
            </button>
          </>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-gm-deep via-gm-deep/85 to-transparent px-4 pt-14 pb-4 2xl:px-6 2xl:pt-20 2xl:pb-6">
          {photoCount > 1 && (
            <div className="pointer-events-auto mb-2 flex items-center gap-1.5">
              {tech.photos.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  aria-label={`查看第 ${idx + 1} 张照片`}
                  onClick={() => setPhotoIndex(idx)}
                  className={`relative h-1.5 rounded-full transition-colors ${idx === photoIndex % photoCount ? 'w-5 bg-gm-gold-hi' : 'w-1.5 bg-gm-ink/40'}`}
                />
              ))}
              <span className="ml-1 text-[12px] text-gm-ink-3 tabular-nums">
                {(photoIndex % photoCount) + 1}/{photoCount}
              </span>
            </div>
          )}
          <div className="flex items-baseline gap-2.5">
            <h2 className="truncate font-serif text-[26px] leading-tight font-medium text-gm-ink 2xl:text-[34px]">{tech.name}</h2>
            <span className="shrink-0 text-[15px] font-medium text-gm-gold-hi tabular-nums 2xl:text-[18px]">{tech.techNo} 号</span>
          </div>
          <div className="mt-1 truncate text-[12.5px] text-gm-ink-3 2xl:mt-1.5 2xl:text-[14px]">
            {tech.kind || '按摩'} · {tech.gradeLabel}
            {tech.hiredDays !== null ? `  |  入职 ${tech.hiredDays} 天` : ''}
            {tech.shiftName ? `  |  ${tech.shiftName}` : ''}
          </div>
          <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-gm-muted 2xl:mt-2 2xl:text-[14px]">
            {tech.intro || (isReservable ? `${st.detail}，点击右侧项目即可选择预约上钟时间。` : '手法专业细致，注重身心放松体验。')}
          </p>
          {tech.specialties.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5 2xl:mt-3">
              {tech.specialties.slice(0, 4).map((tag) => (
                <span key={tag} className="rounded-full border border-gm-gold/22 bg-gm-card-hi/85 px-2.5 py-0.5 text-[12px] text-gm-gold-pale 2xl:px-3 2xl:text-[13px]">
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 右侧：该技师可做服务项目选择列表 */}
      <div className="flex min-h-0 flex-col rounded-2xl border border-gm-gold/14 bg-gm-card-lo px-4 py-3.5 2xl:rounded-3xl 2xl:px-7 2xl:py-6" data-testid="gm-tech-items-pane">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-gm-gold/10 pb-2.5 2xl:pb-4">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h2 className="truncate text-[17px] font-medium text-gm-ink 2xl:text-[22px]">
              {tech.name}（{tech.techNo} 号）的服务项目
            </h2>
            <span className="shrink-0 text-[13px] text-gm-muted 2xl:text-[15px]">共 {visibleItems.length} 项</span>
          </div>
          <span className="hidden shrink-0 text-[12px] text-gm-muted sm:inline 2xl:text-[13px]">{isReservable ? '点击项目进入确认 / 提前预约' : '点击项目进入确认安排 · 上下滑动查看更多'}</span>
        </div>

        {showCategoryTabs && (
          <div ref={catScroll.ref} data-testid="gm-tech-items-cats" className="gm-scroll-x relative mt-2.5 flex shrink-0 items-center gap-2 pb-0.5 2xl:mt-3.5 2xl:gap-2.5">
            <button
              type="button"
              onClick={() => {
                setLocalGroup(null);
                itemScroll.resetScroll();
              }}
              data-testid="gm-tech-cat-all"
              className={`tap relative inline-flex h-[32px] shrink-0 items-center justify-center rounded-full px-4 text-[13px] transition 2xl:h-[40px] 2xl:px-5 2xl:text-[15px] ${
                effectiveGroup === null
                  ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark'
                  : 'border border-gm-gold/15 bg-gm-card-hi text-gm-ink-3 hover:border-gm-gold/45'
              }`}
            >
              全部
            </button>
            {availableGroups.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => {
                  setLocalGroup(g);
                  itemScroll.resetScroll();
                }}
                data-testid={`gm-tech-cat-${g}`}
                className={`tap relative inline-flex h-[32px] shrink-0 items-center justify-center rounded-full px-4 text-[13px] transition 2xl:h-[40px] 2xl:px-5 2xl:text-[15px] ${
                  effectiveGroup === g
                    ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark'
                    : 'border border-gm-gold/15 bg-gm-card-hi text-gm-ink-3 hover:border-gm-gold/45'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        )}

        {visibleItems.length === 0 ? (
          <div className="mt-3 flex flex-1 min-h-0 flex-col items-center justify-center gap-3 rounded-xl border border-gm-gold/12 bg-gm-card p-6 text-center text-[14px] text-gm-muted 2xl:text-[16px]">
            <span>当前分类下暂无该技师可做项目。</span>
            {effectiveGroup !== null && (
              <button type="button" onClick={() => setLocalGroup(null)} className="tap relative rounded-full border border-gm-gold/35 bg-gm-card-hi px-5 py-1.5 text-[13px] text-gm-gold-pale">
                查看全部可做项目
              </button>
            )}
          </div>
        ) : (
          <div ref={itemScroll.ref} data-testid="gm-by-tech-item-list" className="gm-scroll-y relative mt-3 grid flex-1 min-h-0 grid-cols-2 content-start gap-2.5 pr-0.5 2xl:mt-4 2xl:gap-3.5">
            {visibleItems.map((it) => {
              const q = it.priceByTech[tech.id];
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => onSelectItem(it.id)}
                  data-testid={`gm-tech-item-${it.id}`}
                  className="tap gm-card-gpu relative flex min-h-[84px] items-center justify-between gap-2.5 rounded-xl border border-gm-gold/14 bg-gradient-to-br from-gm-card-hi to-gm-card px-3.5 py-2.5 text-left transition-colors hover:border-gm-gold-mid 2xl:min-h-[108px] 2xl:rounded-2xl 2xl:px-5 2xl:py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-medium text-gm-ink 2xl:text-[19px]">{it.name}</div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-gm-muted 2xl:mt-2 2xl:gap-2 2xl:text-[13px]">
                      <span>{it.durationMinutes ? `${it.durationMinutes} 分钟` : '标准时长'}</span>
                      <span className="rounded bg-gm-gold/12 px-1.5 py-0.5 text-[12px] text-gm-gold-mid 2xl:px-2">{it.groupName}</span>
                      {it.clockCategory === 'double' && <span className="rounded bg-gm-warm px-1.5 py-0.5 text-[12px] text-gm-gold-pale">双钟</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end justify-between self-stretch">
                    <div className="text-right">
                      <div className="text-[17px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[21px]">{formatYuan(q?.priceCents ?? it.minPriceCents)}</div>
                      {q?.tierLabel && <div className="text-[12px] text-gm-muted">{q.tierLabel}</div>}
                    </div>
                    <span className="text-[12.5px] font-medium text-gm-gold 2xl:text-[14px]">选此项 →</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        <div className="mt-2.5 flex shrink-0 items-center justify-between text-[12px] text-gm-muted 2xl:mt-3.5 2xl:text-[13px]">
          <span>
            价格已按 {tech.techNo} 号{tech.gradeLabel}等级实时同步系统
          </span>
          {visibleItems.length > 6 && <span>上下滑动查看全部 {visibleItems.length} 项</span>}
        </div>
      </div>
    </div>
  );
}

export function GuestMassageConfirmView({
  mode,
  view,
  item,
  tech,
  now,
  unlock,
  unlockLeftSec,
  cardBusy,
  cardMessage,
  scheduleOptions,
  activeScheduleOption,
  onPickSchedule,
  onChangeItem,
  onClearUnlock,
  onBack,
}: {
  mode: GuestMassageMode;
  view: GuestMassageView;
  item: GuestMassageItem | undefined;
  tech: GuestMassageTech | undefined;
  now: number;
  unlock: GuestMassageUnlockView | null;
  unlockLeftSec: number;
  cardBusy: boolean;
  cardMessage: { tone: 'error' | 'warning' | 'info'; text: string } | null;
  scheduleOptions: ScheduleOptionItem[];
  activeScheduleOption: ScheduleOptionItem | null;
  onPickSchedule: (key: ScheduleOptionItem['key']) => void;
  onChangeItem: () => void;
  onClearUnlock: () => void;
  onBack: () => void;
}) {
  const meta = GUEST_MASSAGE_MODE_META[mode];
  if (!item || !tech) {
    return (
      <div className="mt-4 flex flex-1 flex-col items-center justify-center gap-4 rounded-2xl border border-gm-gold/15 bg-gm-card-lo p-8 text-center">
        <p className="text-[16px] text-gm-gold-pale">所选技师刚刚下班或项目状态已变更，已同步最新钟房列表。</p>
        <button type="button" onClick={onBack} className="tap relative rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-8 py-2.5 text-[15px] font-semibold text-gm-ink-dark">
          返回重新选择
        </button>
      </div>
    );
  }
  const quote = item.priceByTech[tech.id];
  const isUnlocked = unlock !== null && unlockLeftSec > 0;
  const st = techStatusMeta(tech, now);
  const remMin = liveRemainingMinutes(tech, now);
  const upMin = liveUpcomingMinutes(tech, now);

  return (
    <div className="grid flex-1 min-h-0 grid-cols-[36%_1fr] gap-4 pt-1 2xl:grid-cols-[42%_1fr] 2xl:gap-7" data-testid="gm-confirm-screen">
      {/* 左侧项目展示卡 */}
      <div className="relative flex flex-col justify-end overflow-hidden rounded-2xl border border-gm-gold/14 bg-gradient-to-br from-gm-warm via-gm-card to-gm-deep p-6 2xl:rounded-3xl 2xl:p-10">
        <div className="mb-3 flex gap-1.5 2xl:mb-4">
          <span className="h-[3px] w-7 rounded bg-gm-slate" />
          <span className="h-[3px] w-7 rounded bg-gm-gold-mid" />
          <span className="h-[3px] w-7 rounded bg-gm-amber" />
        </div>
        <h2 className="font-serif text-[26px] font-medium text-gm-ink 2xl:text-[40px]">{item.name}</h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-gm-ink-3 2xl:mt-2 2xl:text-[16px]">
          {item.groupName} {item.durationMinutes ? `· ${item.durationMinutes} 分钟` : ''} · {meta.badge}
        </p>
        {quote && (
          <div className="mt-3 border-t border-gm-gold/15 pt-3 2xl:mt-5 2xl:pt-4">
            <div className="font-serif text-[24px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[34px]">
              {formatYuan(quote.priceCents)}
              {quote.tierLabel && <span className="ml-2 font-sans text-[12px] font-normal text-gm-muted 2xl:text-[14px]">{quote.tierLabel}</span>}
            </div>
            {quote.extendOptions.length > 0 && (
              <p className="mt-1 text-[12px] text-gm-muted 2xl:text-[13px]">
                首次整项下单 · 后续加钟支持：{quote.extendOptions.map((o) => `${EXTEND_MODE_LABELS[o.mode]} ${formatYuan(o.unitPrice)}/${o.minutes}分`).join(' 或 ')}
              </p>
            )}
          </div>
        )}
      </div>

      {/* 右侧确认与双刷卡解锁区 */}
      <div className="gm-scroll-y relative flex min-h-0 flex-col rounded-2xl border border-gm-gold/14 bg-gm-card-lo px-5 py-3.5 2xl:rounded-3xl 2xl:px-9 2xl:py-7">
        <div className="flex items-center gap-3.5 rounded-xl border border-gm-gold/12 bg-gm-card-hi px-3.5 py-2.5 2xl:gap-5 2xl:rounded-2xl 2xl:px-5 2xl:py-4">
          <div className="size-14 shrink-0 overflow-hidden rounded-xl border border-gm-gold/15 bg-gm-bg 2xl:size-20">
            {tech.photos[0] ? <img src={tech.photos[0]} alt={tech.name} className="size-full object-cover object-top" /> : <TechPhotoFallback tech={tech} compact />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 2xl:gap-3">
              <span className="font-serif text-[20px] text-gm-ink 2xl:text-[26px]">{tech.name}</span>
              <span className="text-[13px] text-gm-muted 2xl:text-[16px]">{tech.techNo} 号</span>
              <span
                data-testid="gm-confirm-tech-status"
                className="inline-flex items-center gap-1.5 rounded-full border border-gm-gold/15 bg-gm-deep/70 px-2.5 py-0.5 text-[12px] text-gm-ink-2 2xl:px-3 2xl:text-[13px]"
              >
                <span className={`size-1.5 rounded-full 2xl:size-2 ${st.dot}`} />
                {st.label}
                {tech.status === 'busy' && remMin !== null ? ` · 约 ${remMin} 分后下钟` : tech.status === 'upcoming' && upMin !== null ? ` · 约 ${upMin} 分后可上钟` : ''}
              </span>
            </div>
            <div className="mt-0.5 text-[12px] text-gm-muted 2xl:mt-1 2xl:text-[14px]">
              {tech.kind || '按摩'} · {tech.gradeLabel}
              {tech.hiredDays !== null ? ` / 入职 ${tech.hiredDays} 天` : ''}
              {tech.shiftName ? ` / ${tech.shiftName}` : ''}
            </div>
          </div>
        </div>

        <div className="mt-2 divide-y divide-gm-gold/10 text-[13px] 2xl:mt-4 2xl:text-[17px]">
          <div className="flex items-center justify-between py-1.5 2xl:py-3">
            <span className="w-24 shrink-0 text-gm-muted 2xl:w-32">服务项目</span>
            <span className="min-w-0 flex-1 truncate font-medium text-gm-ink">
              {item.name}（{item.durationMinutes ? `${item.durationMinutes} 分钟` : '标准时长'}）
            </span>
            <button type="button" onClick={onChangeItem} className="tap relative shrink-0 bg-transparent text-[12px] text-gm-gold 2xl:text-[15px]">
              更换项目 ›
            </button>
          </div>
          <div className="flex items-center py-1.5 2xl:py-3">
            <span className="w-24 shrink-0 text-gm-muted 2xl:w-32">{mode === 'lounge' ? '服务床位' : '当前房号'}</span>
            <span className="min-w-0 flex-1 truncate font-medium text-gm-ink">{view.space.label}</span>
          </div>
          {view.config.showPriceOnConfirm && quote && (
            <div className="flex items-center py-1.5 2xl:py-3">
              <span className="w-24 shrink-0 text-gm-muted 2xl:w-32">系统标价</span>
              <span className="font-medium text-gm-gold-hi tabular-nums">
                {formatYuan(quote.priceCents)}
                <span className="ml-2 text-[12px] font-normal text-gm-muted 2xl:text-[14px]">{quote.tierLabel ? `${quote.tierLabel} · ` : ''}整项 1 份 · 记入手牌离店统一结算</span>
              </span>
            </div>
          )}
        </div>

        {/* 上钟中 / 即将上班技师：预约时间选择器 */}
        {scheduleOptions.length > 0 && (
          <div className="mt-2 rounded-xl border border-gm-gold/25 bg-gm-card-hi px-3.5 py-2 2xl:mt-3 2xl:rounded-2xl 2xl:px-4 2xl:py-3" data-testid="gm-schedule-picker">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-gm-gold-pale 2xl:text-[14px]">
              <CalendarClock className="size-3.5 text-gm-gold 2xl:size-4" aria-hidden />
              <span>{st.detail} · 请选择预约上钟时间</span>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5 2xl:mt-2 2xl:gap-2">
              {scheduleOptions.map((opt) => {
                const active = activeScheduleOption?.key === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => onPickSchedule(opt.key)}
                    data-testid={`gm-sched-${opt.key}`}
                    className={`tap relative rounded-full px-3 py-1 text-[12px] transition 2xl:px-4 2xl:py-1.5 2xl:text-[13px] ${
                      active ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark' : 'border border-gm-gold/18 bg-gm-card text-gm-ink-2 hover:border-gm-gold/45'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 两步解锁进度条 */}
        <div className="mt-2.5 flex items-center gap-2 2xl:mt-4 2xl:gap-3">
          <div
            className={`flex flex-1 items-center gap-2 rounded-xl border px-3 py-1.5 text-[12px] 2xl:px-4 2xl:py-2.5 2xl:text-[14px] ${
              isUnlocked ? 'border-gm-ok/45 bg-gm-ok/12 font-medium text-gm-ok-ink' : 'border-gm-gold-mid bg-gm-gold/14 font-semibold text-gm-gold-pale'
            }`}
          >
            <span className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${isUnlocked ? 'bg-gm-ok text-gm-ok-bg' : 'bg-gm-gold text-gm-ink-dark'}`}>
              {isUnlocked ? '✓' : '1'}
            </span>
            <span className="truncate">{isUnlocked ? `权限卡已解锁 · ${unlock.staffName}（${unlockLeftSec}s）` : '请呼叫服务员解锁下单'}</span>
          </div>
          <span className="text-gm-muted">→</span>
          <div
            className={`flex flex-1 items-center gap-2 rounded-xl border px-3 py-1.5 text-[12px] 2xl:px-4 2xl:py-2.5 2xl:text-[14px] ${
              isUnlocked ? 'border-gm-gold-mid bg-gm-gold/14 font-semibold text-gm-gold-pale' : 'border-gm-gold/12 bg-gm-card-hi text-gm-muted'
            }`}
          >
            <span className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${isUnlocked ? 'bg-gm-gold text-gm-ink-dark' : 'bg-gm-warm text-gm-muted'}`}>
              2
            </span>
            <span className="truncate">{isUnlocked ? '请客人刷手牌完成下单' : '客人刷手牌完成下单（待解锁）'}</span>
          </div>
        </div>

        {cardMessage && (
          <div
            className={`mt-2 rounded-xl border px-3.5 py-2 text-[12px] 2xl:mt-3 2xl:px-4 2xl:py-2.5 2xl:text-[14px] ${
              cardMessage.tone === 'error' ? 'border-gm-danger/55 bg-gm-danger/15 text-gm-danger-ink' : 'border-gm-warn/50 bg-gm-warn/14 text-gm-gold-pale'
            }`}
            data-testid="gm-card-message"
          >
            {cardMessage.text}
          </div>
        )}

        {/* 底部操作按钮：未解锁前为灰色禁用态 */}
        <div className="mt-auto pt-2.5 2xl:pt-4">
          <div className="grid grid-cols-[140px_1fr] gap-3 2xl:grid-cols-[210px_1fr] 2xl:gap-4">
            <button
              type="button"
              disabled={cardBusy}
              onClick={() => {
                if (isUnlocked) onClearUnlock();
                else onBack();
              }}
              className="tap relative h-[44px] rounded-full border border-gm-gold/20 bg-gm-card-hi text-[14px] text-gm-ink-2 2xl:h-[58px] 2xl:text-[17px]"
            >
              {isUnlocked ? '重新锁定' : '更换技师'}
            </button>

            {!isUnlocked ? (
              <button
                type="button"
                disabled
                data-testid="gm-order-locked-btn"
                className="flex h-[44px] cursor-not-allowed items-center justify-center gap-2 rounded-full border border-gm-gold/15 bg-gm-locked text-[14px] font-medium text-gm-locked-ink 2xl:h-[58px] 2xl:text-[18px]"
              >
                <Lock className="size-4" aria-hidden />
                {cardBusy ? '正在核验权限卡…' : scheduleOptions.length > 0 ? '确认预约（待解锁）' : '确认下单（待解锁）'}
              </button>
            ) : (
              <button
                type="button"
                disabled
                data-testid="gm-order-unlocked-btn"
                className="flex h-[44px] items-center justify-center gap-2 rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo text-[14px] font-semibold text-gm-ink-dark shadow-[0_8px_24px_rgba(210,174,112,0.26)] 2xl:h-[58px] 2xl:text-[18px]"
              >
                <Nfc className="size-4 2xl:size-5" aria-hidden />
                {cardBusy ? '正在提交…' : scheduleOptions.length > 0 ? '已解锁 · 请刷客人手牌确认预约' : '已解锁 · 请刷客人手牌下单'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

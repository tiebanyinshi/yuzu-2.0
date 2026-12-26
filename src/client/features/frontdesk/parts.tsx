import type { ReactNode } from 'react';
import { AlarmClock, Crown, DoorOpen, Link2, Lock, LockKeyhole, ShieldAlert, Sparkles, TriangleAlert, UserRound } from 'lucide-react';
import { awayDueMinutes, awayTicketShortLabel, awayUntilText } from '@shared/away-lock';
import { kidsCount, kidsLabel, tagArea, TAG_SERVICE_LABELS, ZONE_LABELS, type BoardTag, type HandTag, type TagKind, type TagServiceStatus, type TagZone } from '@shared/frontdesk';
import { overstayOf } from '@shared/frontdesk-risk';
import { categoryMark, highRiskOf } from '@shared/frontdesk-v8223';
import { cn, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { stayMinutes, stayText, useGuestRules } from './queries';

/** 分区配色：男宾湖水青、女宾杏橙（旧儿童区苔绿）；颜色始终配文字，不单靠颜色区分 */
export const ZONE_STYLE: Record<TagZone, { chip: string; strip: string; soft: string; text: string }> = {
  male: { chip: 'bg-lake-soft text-lake', strip: 'bg-lake', soft: 'bg-lake-soft/50', text: 'text-lake' },
  female: { chip: 'bg-ember-soft text-ember-deep', strip: 'bg-ember', soft: 'bg-ember-soft/50', text: 'text-ember-deep' },
  child: { chip: 'bg-moss-soft text-moss', strip: 'bg-moss', soft: 'bg-moss-soft/60', text: 'text-moss' },
};

/** 手牌柜「暂停使用 / 维修中」的颜色（后台手牌池、前台选牌一致）：暂停 = 柚黄，维修 = 深墨底（房态四色只给房态用） */
export const TAG_SERVICE_STYLE: Record<Exclude<TagServiceStatus, 'normal'>, string> = {
  paused: 'border-yuzu-deep/50 bg-yuzu-soft text-yuzu-deep',
  repair: 'border-ink-2 bg-ink-2 text-paper',
};

/** 没锁定、标了暂停 / 维修的牌（前台卡片、紧凑标签用）；其余为 null */
const outOf = (tag: BoardTag) => (!tag.locked && tag.serviceStatus !== 'normal' ? tag.serviceStatus : null);

export function ZoneChip({ zone, size = 'sm', className }: { zone: TagZone; size?: 'sm' | 'md'; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-bold leading-none',
        size === 'sm' ? 'h-[18px] px-1.5 text-[12px]' : 'h-6 px-2.5 text-[12.5px]',
        ZONE_STYLE[zone].chip,
        className,
      )}
    >
      {size === 'sm' ? ZONE_LABELS[zone].short : ZONE_LABELS[zone].title}
    </span>
  );
}

/** VIP 柜等级标记：会员等级不低于柜子等级才能使用 */
export function VipChip({ level, size = 'sm', className }: { level: number; size?: 'sm' | 'md'; className?: string }) {
  return (
    <span
      title={`VIP 第 ${level} 级柜`}
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 rounded-full bg-on-bright font-bold leading-none text-yuzu',
        size === 'sm' ? 'h-[18px] px-1.5 text-[12px]' : 'h-6 px-2.5 text-[12.5px]',
        className,
      )}
    >
      <Crown className={size === 'sm' ? 'size-3' : 'size-3.5'} strokeWidth={2.4} />
      {size === 'sm' ? level : `VIP ${level} 级`}
    </span>
  );
}

/** 柜型说明：普通柜「A 区」，VIP 柜「VIP 3 级」 */
export function tagKindText(tag: Pick<HandTag, 'code' | 'kind' | 'vipLevel'>) {
  if (tag.kind === 'vip') return `VIP 第 ${tag.vipLevel} 级柜`;
  const area = tagArea(tag.code);
  return area ? `${area} 区普通柜` : '普通柜';
}

/** 按柜型分组：普通柜按区号（A、B、C、D…），VIP 柜按等级；保持服务端的排序 */
export function groupTags<T extends HandTag>(tags: T[]) {
  const groups = new Map<string, { key: string; kind: TagKind; area: string; vipLevel: number | null; tags: T[] }>();
  for (const t of tags) {
    const area = t.kind === 'vip' ? '' : tagArea(t.code);
    const key = t.kind === 'vip' ? `vip-${t.vipLevel}` : `area-${area}`;
    const g = groups.get(key) ?? { key, kind: t.kind, area, vipLevel: t.vipLevel, tags: [] };
    g.tags.push(t);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** 同行组短号：TX20261026-0003 → 03 */
const groupShort = (groupNo: string) => groupNo.slice(-2);

export function GroupMark({ groupNo, count, className }: { groupNo: string; count?: number; className?: string }) {
  return (
    <span
      title={`同行组 ${groupNo}${count ? `，${count} 人在店` : ''}`}
      className={cn('inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-full bg-pine px-1.5 text-[12px] leading-none font-bold text-paper', className)}
    >
      {/* 店主 2026-12-05：「联」看不懂，改写「同行」并带「人」 */}
      <Link2 className="size-3" strokeWidth={2.6} />
      同行{groupShort(groupNo)}
      {count ? <span className="font-semibold opacity-75">·{count}人</span> : null}
    </span>
  );
}

/**
 * 状态小标（8.1.15 起新页面的规矩）：状态用颜色 + 文字 + 图标，字不小于 16 像素；颜色只用样式变量（深浅两套主题都看得清，
 * 这几对字 / 底都在 tests/theme-contrast.test.ts 里）。橙色的字用 ember-deep。
 */
const STATUS_TONES = {
  yuzu: 'bg-yuzu-soft text-yuzu-deep',
  ember: 'bg-ember-soft text-ember-deep',
  clay: 'bg-clay-soft text-clay',
  lake: 'bg-lake-soft text-lake',
  pine: 'bg-pine-soft text-pine',
  neutral: 'bg-paper-2 text-ink-2',
} as const;
export type StatusTone = keyof typeof STATUS_TONES;

export function StatusChip({
  tone,
  icon,
  children,
  className,
  title,
  testId,
  wrap = false,
}: {
  tone: StatusTone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  title?: string;
  testId?: string;
  /** 放不下时折成两行（手牌卡片底下的色带：卡片最窄 118 像素，「外出满 24 小时 · 待处理」一行放不下，#537 P2） */
  wrap?: boolean;
}) {
  return (
    <span
      className={cn(
        'inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-md px-2 text-[16px] font-bold',
        wrap ? 'py-1 text-center leading-tight whitespace-normal' : 'leading-none whitespace-nowrap',
        STATUS_TONES[tone],
        className,
      )}
      title={title}
      data-testid={testId}
      data-tone={tone}
    >
      {icon}
      {children}
    </span>
  );
}

/**
 * 超时在店（收银台改版 CX37 起按浴票，取代 8.1.15 的 12 / 24 / 72 小时三级）：每到一张新浴票开始（满 24、48……小时）标红「第 N 张浴票」，
 * 在店与外出一样；值班经理取消了这一张的提醒以后改成灰底（字照写），下一张浴票开始时照旧标红。都配文字与图标，不单靠颜色区分
 */
const overstayTone = (dismissed: boolean): StatusTone => (dismissed ? 'neutral' : 'clay');

/**
 * 一位在店客人现在的几样状态：超时在店、临时外出、有没处理完的异常待办；都没有时什么也不出。
 * 8.2.3（docs/V8223_FRONTDESK.md）：带了类别、挂账金额的，再标客人类别（默认类别不标）与高风险（在店超过、挂账超过后台设的阈值，标红）
 */
export function VisitStatusChips({
  visit,
  now,
  chipClass,
  testId,
  wrap = false,
}: {
  visit: {
    checkedInAt: string;
    awaySince: string | null;
    awayLockUntil?: string | null;
    awayLocked?: boolean;
    openTodos: number;
    guestCategory?: string;
    amountCents?: number;
    /** CX37：值班经理取消过的超时提醒到第几小时 */
    overtimeDismissedHours?: number;
  };
  now: number;
  /** 每个小标另加的样式（手牌卡片底下排成整行的色带） */
  chipClass?: string;
  /** 浏览器用例用：三样分别是 `${testId}-overstay`、`-away`、`-todo` */
  testId?: string;
  /** 小标放不下时折成两行（手牌卡片） */
  wrap?: boolean;
}) {
  const over = overstayOf(stayMinutes(visit.checkedInAt, now), visit.overtimeDismissedHours);
  // CX34：限时外出到点不自动解锁；外出改版 AW9 起和浴票超时一样标红、写清「外出到点」（原来变橙）
  const due = awayDueMinutes(visit.awayLockUntil ?? null, now);
  const rules = useGuestRules();
  const mark = categoryMark(visit.guestCategory, rules);
  const risk = visit.amountCents === undefined ? null : highRiskOf(stayMinutes(visit.checkedInAt, now), visit.amountCents, rules);
  return (
    <>
      {mark && (
        <StatusChip tone="lake" icon={<Sparkles className="size-4 shrink-0" />} className={chipClass} wrap={wrap} title={`客人类别：${mark}`} testId={testId && `${testId}-category`}>
          {mark}
        </StatusChip>
      )}
      {risk && (
        <StatusChip
          tone="clay"
          icon={<ShieldAlert className="size-4 shrink-0" />}
          className={chipClass}
          wrap={wrap}
          title={`${risk.text}：请去看看客人、提醒结账，防止跑单`}
          testId={testId && `${testId}-risk`}
        >
          高风险
        </StatusChip>
      )}
      {over && (
        <StatusChip
          tone={overstayTone(over.dismissed)}
          icon={<AlarmClock className="size-4 shrink-0" />}
          className={chipClass}
          wrap={wrap}
          title={`在店 ${stayText(visit.checkedInAt, now)}，满 ${over.hours} 小时开始第 ${over.ticketNo} 张浴票${over.dismissed ? '（这一张的提醒值班经理已取消）' : '，请去看看客人、提醒结账或续时'}`}
          testId={testId && `${testId}-overstay`}
        >
          {/* 外出改版 AW12：锁着牌外出、这一张没处理的写待处理；前台体验 11 起从入场算的写「在店满 24 小时」。小标写短的（旁边另有「锁牌」小标说明人在外面），整句在收银台外出清单 */}
          {(visit.awayLocked || visit.awayLockUntil) && !over.dismissed ? awayTicketShortLabel(over.hours) : over.label}
        </StatusChip>
      )}
      {visit.awayLocked || visit.awayLockUntil ? (
        // 锁牌外出（8.2.7）：锁着期间不能挂账；8.3.28 起另有不限时外出（只能人工解锁）；CX34 起限时的到点不自动解锁，AW9 起与超时同一种红、字写「外出到点」
        <StatusChip
          tone="clay"
          icon={<LockKeyhole className="size-4 shrink-0" />}
          className={chipClass}
          wrap={wrap}
          title={`锁牌外出，${awayUntilText(visit.awayLockUntil ?? null, formatTime)}${due === null ? '' : `，已到点 ${due} 分钟，不自动解锁`}；锁着不能挂账，客人回来在收银台解锁`}
          testId={testId && `${testId}-away-lock`}
        >
          {due === null ? `锁牌 ${visit.awayLockUntil ? formatTime(visit.awayLockUntil) : '不限时'}` : `外出到点 ${formatTime(visit.awayLockUntil!)}`}
        </StatusChip>
      ) : (
        visit.awaySince && (
          <StatusChip tone="lake" icon={<DoorOpen className="size-4 shrink-0" />} className={chipClass} wrap={wrap} title="临时外出，手牌仍占用，不能发给别人" testId={testId && `${testId}-away`}>
            外出
          </StatusChip>
        )
      )}
      {visit.openTodos > 0 && (
        <StatusChip
          tone="clay"
          icon={<TriangleAlert className="size-4 shrink-0" />}
          className={chipClass}
          wrap={wrap}
          title={`${visit.openTodos} 条异常待办没处理完`}
          testId={testId && `${testId}-todo`}
        >
          待办{visit.openTodos > 1 ? ` ${visit.openTodos}` : ''}
        </StatusChip>
      )}
    </>
  );
}

export function TagCard({
  tag,
  now,
  selected,
  matched,
  primaryMatch,
  companion,
  onClick,
}: {
  tag: BoardTag;
  now: number;
  selected: boolean;
  matched: boolean;
  primaryMatch: boolean;
  companion: boolean;
  onClick: () => void;
}) {
  const v = tag.visit;
  const style = ZONE_STYLE[tag.zone];
  const over = v ? overstayOf(stayMinutes(v.checkedInAt, now), v.overtimeDismissedHours) : null;
  const out = outOf(tag);
  const state = v ? (v.awaySince ? '在店（临时外出）' : '在店') : tag.locked ? '锁定' : out ? TAG_SERVICE_LABELS[out] : '空闲';
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={`tag-${tag.code}`}
      data-state={v ? 'in_use' : tag.locked ? 'locked' : (out ?? 'free')}
      aria-label={`手牌 ${tag.code}，${ZONE_LABELS[tag.zone].title}${tag.kind === 'vip' ? `，VIP ${tag.vipLevel} 级` : ''}，${state}${over ? `，${over.label}` : ''}${v?.memberGradeLabel ? `，会员 ${v.memberGradeLabel}` : ''}${v ? `，未结 ${(v.amountCents / 100).toFixed(2)} 元` : ''}${v && kidsCount(v.kids) ? `，带 1 米以下儿童 ${kidsLabel(v.kids)}` : ''}`}
      data-away={v?.awaySince ? 'true' : undefined}
      aria-pressed={selected}
      className={cn(
        // 8.1.15：有状态色带的卡片更高，同一排的卡片跟着拉齐（原来固定 92 高）
        'group relative flex min-h-[92px] min-w-0 flex-col overflow-hidden rounded-[14px] border text-left transition-[box-shadow,border-color,transform,background-color] duration-150 active:scale-[0.98]',
        v
          ? 'border-line bg-card shadow-card hover:border-line-strong hover:shadow-lift'
          : tag.locked
            ? 'border-line bg-[repeating-linear-gradient(135deg,var(--color-paper-2)_0_6px,var(--color-paper-3)_6px_7px)] text-ink-3'
            : out
              ? TAG_SERVICE_STYLE[out]
              : 'border-dashed border-line-strong bg-paper/60 hover:border-ink-4 hover:bg-card',
        selected && 'border-pine ring-2 ring-pine ring-offset-2 ring-offset-paper',
        !selected && companion && 'border-pine/60 ring-1 ring-pine/40',
        matched && !selected && 'ring-2 ring-yuzu ring-offset-1 ring-offset-paper',
        primaryMatch && !selected && 'shadow-lift',
      )}
    >
      {v && <span className={cn('absolute inset-y-0 left-0 w-[5px]', style.strip)} aria-hidden />}
      <span className={cn('flex items-center gap-1.5 pt-2 pr-2', v ? 'pl-3.5' : 'pl-3')}>
        <span className={cn('num min-w-0 truncate text-[19px] leading-none font-bold tracking-tight', v ? 'text-ink' : 'text-ink-3')}>{tag.code}</span>
        <span className="flex-1" />
        {/* VIP 柜卡片放不下两个标记：只显示等级，分区由所在分组与左侧色条表示 */}
        {tag.kind === 'vip' ? <VipChip level={tag.vipLevel!} /> : <ZoneChip zone={tag.zone} />}
      </span>
      {v ? (
        <>
          <span className="mt-1 flex min-w-0 items-center gap-1 pr-2 pl-3.5 text-[12px] text-ink-2">
            {v.memberName ? (
              <>
                <UserRound className="size-3 shrink-0 text-pine" />
                <span className="min-w-0 truncate font-semibold">{v.memberName}</span>
                {/* 会员等级识别（8.1.15）：档阶的短写，全称在客人卡上 */}
                {v.memberGradeLabel && (
                  <span className="shrink-0 rounded-sm bg-yuzu-soft px-1 text-[12px] leading-[15px] font-bold text-yuzu-deep" title={v.memberGradeLabel} data-testid={`tag-${tag.code}-grade`}>
                    {v.memberGradeLabel.split(/[\s·]/)[0]}
                  </span>
                )}
              </>
            ) : (
              <span className="min-w-0 truncate text-ink-3">{v.guestLabel || '散客'}</span>
            )}
            {/* 1 米以下儿童（店主 2026-12-17）：这张牌上记着几位（不发牌、跟着这张牌离店） */}
            {kidsCount(v.kids) > 0 && (
              <span
                className="ml-auto shrink-0 rounded-sm bg-yuzu-soft px-1 text-[12px] leading-[15px] font-bold text-yuzu-deep"
                title={`记着 1 米以下儿童：${kidsLabel(v.kids)}`}
                data-testid={`tag-${tag.code}-kids`}
              >
                童 {kidsCount(v.kids)}
              </span>
            )}
          </span>
          {v.groupNo && <GroupMark groupNo={v.groupNo} className="mt-1 ml-3.5 self-start" />}
          <span className="mt-auto flex items-end justify-between gap-1 pr-2.5 pb-2 pl-3.5">
            <span className="num text-[12px] font-semibold whitespace-nowrap text-ink-3">{stayText(v.checkedInAt, now)}</span>
            {v.amountCents > 0 ? <CardMoney cents={v.amountCents} /> : <span className="text-[12px] text-ink-4">未挂账</span>}
          </span>
          {/* 超时在店、临时外出、异常待办（8.1.15）：卡片底下各一条带字、带图标的色带（卡片窄，放不下并排的标记） */}
          <VisitStatusChips visit={v} now={now} chipClass="w-full justify-center rounded-none" testId={`tag-${tag.code}`} wrap />
        </>
      ) : (
        // 卡片上的当前状态不小于 16 像素（8.1.17 YS-2）
        <span className="mt-auto flex items-center gap-1 px-3 pb-2 text-[16px] font-semibold">
          {tag.locked ? (
            <>
              <Lock className="size-4 shrink-0 text-clay" />
              <span className="truncate text-clay">锁定 · {tag.lockReason}</span>
            </>
          ) : out ? (
            <span className="truncate">
              {state} {tag.serviceNote}
            </span>
          ) : (
            <>
              <span className="text-ink-4 group-hover:hidden">空闲</span>
              <span className="hidden text-pine group-hover:inline">＋ 点此发牌</span>
            </>
          )}
        </span>
      )}
    </button>
  );
}

/**
 * 空闲 / 锁定手牌的紧凑标签：全店 747 个柜，空闲柜只需看牌号与柜型，在店客人才用完整卡片。
 * 与完整卡片同样的 data-testid 与状态，点一下即可发牌。
 */
export function TagChip({
  tag,
  matched,
  primaryMatch,
  issuing,
  onClick,
}: {
  tag: BoardTag;
  matched: boolean;
  primaryMatch: boolean;
  /** 别处正在发这一张（防并发 BK19）：谁在发 */
  issuing?: string;
  onClick: () => void;
}) {
  const out = outOf(tag);
  const state = tag.locked ? `锁定（${tag.lockReason}）` : out ? `${TAG_SERVICE_LABELS[out]} ${tag.serviceNote ?? ''}` : (issuing ?? '空闲');
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={`tag-${tag.code}`}
      data-state={tag.locked ? 'locked' : (out ?? 'free')}
      aria-label={`手牌 ${tag.code}，${ZONE_LABELS[tag.zone].title}${tag.kind === 'vip' ? `，VIP ${tag.vipLevel} 级` : ''}，${state}`}
      title={tag.locked || out || issuing ? state : '空闲，点此发牌'}
      className={cn(
        'tap relative num flex h-[34px] min-w-[74px] items-center justify-center gap-1 rounded-[10px] border px-2 text-[14px] font-bold transition-[box-shadow,border-color,background-color] duration-150 active:scale-[0.98]',
        tag.locked
          ? 'border-clay/30 bg-[repeating-linear-gradient(135deg,var(--color-paper-2)_0_6px,var(--color-paper-3)_6px_7px)] text-clay'
          : out
            ? TAG_SERVICE_STYLE[out]
            : 'border-dashed border-line-strong bg-paper/60 text-ink-2 hover:border-pine hover:bg-card hover:text-pine',
        matched && 'ring-2 ring-yuzu ring-offset-1 ring-offset-paper',
        primaryMatch && 'shadow-lift',
      )}
    >
      {tag.locked && <Lock className="size-3" />}
      {out && <TriangleAlert className="size-3" />}
      {tag.code}
      {issuing && !matched && <span className="text-[12px] font-semibold text-yuzu-deep">在发</span>}
    </button>
  );
}

/** 卡片上的金额：整元时省略「.00」，给在店时长留出空间；有角分时照常显示 */
function CardMoney({ cents }: { cents: number }) {
  if (cents % 100 !== 0) return <Money cents={cents} className="text-[14px] font-bold text-ink" />;
  return (
    <span className="num inline-flex items-baseline text-[14px] font-bold whitespace-nowrap text-ink">
      <span className="mr-[0.12em] text-[length:max(12px,0.72em)] font-semibold opacity-70">¥</span>
      {(cents / 100).toLocaleString('en-US')}
    </span>
  );
}

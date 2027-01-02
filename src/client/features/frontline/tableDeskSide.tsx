/**
 * 前端线第三波：桌台新版的桌格子、分区标题与右栏几块（只管显示；动作都在 TableDeskPage 里，按钮等于按对应的键）。
 * 右栏常驻：「刚刚」、选中这桌（菜的出品状态，↑↓ 选菜）、要常看的（待催、待清台、维修过期、待审批）、这一页的规矩（照 demo，不弹窗）。
 */
import { useState, type ReactNode } from 'react';
import { formatYuan } from '@shared/money';
import { cn, formatDateTime } from '../../lib/utils';
import { DeskPresenceMark } from '../frontdesk/DeskPresence';
import { Money } from '../../components/Money';
import { HeldMark } from '../../components/RecordHold';
import { Kbd } from '../../components/ui';
import { pressKey } from './deskKit';
import { RecentEmpty, RecentText, recentTone, SIDE_BOX } from './deskSideParts';
import { guestOf, LINE_TONE_CHIP, mainTagOf, minutesLabel, payModeOf, TILE_META, waitedMinutes, type LineTone, type Tile, type TileFilter, type TileState, type ZoneStats } from './tableDeskModel';

/** 矮屏（1280×720 这种）把长句藏起来，给菜的明细留地方 */
const TALL_ONLY = '[@media(max-height:820px)]:hidden';

/** 「暂未开放」的小章（demo 里标「要主线补」的入口） */
function Soon({ children = '暂未开放' }: { children?: ReactNode }) {
  return <span className="ml-1 inline-flex h-5 items-center rounded-full bg-paper-3 px-1.5 text-[12px] font-semibold whitespace-nowrap text-ink-3">{children}</span>;
}

/** 手牌小图标（桌格、详情手牌条共用） */
function TagBadgeIcon({ className }: { className?: string }) {
  return (
    <svg className={cn('size-3.5 shrink-0', className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2" y="4" width="12" height="8" rx="2.5" />
      <circle cx="5.5" cy="8" r="1" />
      <path d="M8.5 8h3" />
    </svg>
  );
}

/** 一张桌：桌号、状态胶囊、手牌/客人徽章、菜品进度或消费、几位、开台多久 */
export function TableTile({
  t,
  busy,
  st,
  now,
  mainName,
  subCount,
  selected,
  just,
  dirtyAlert,
  onPick,
}: {
  t: Tile;
  /** 别处正在开这一桌、转到这一桌（防并发 BK24） */
  busy?: string;
  st: TileState;
  now: number;
  mainName: string | null;
  subCount: number;
  selected: boolean;
  just: boolean;
  dirtyAlert: number;
  onPick: () => void;
}) {
  const s = t.session;
  const m = TILE_META[st];
  const mainTag = mainTagOf(s?.guestLabel);
  const tagCode = s ? (s.kind === 'tag' ? (s.tagCode ?? s.guestLabel.replace(/^手牌\s*/, '').trim()) || null : mainTag) : null;
  const buffet = s?.kind === 'buffet';
  const tagged = s?.kind === 'tag';
  let identity = '';
  let line2 = '';
  let late = false;
  let line2Tone = 'text-ink';
  if (s) {
    const who = !tagCode && (s.memberName || s.guestLabel) ? guestOf(s) : '';
    identity = [buffet ? '自助' : tagged ? '平板' : !tagCode ? '桌台结账' : '', who, subCount ? `并 ${subCount} 桌` : ''].filter(Boolean).join(' · ');
    const w = waitedMinutes(t, now);
    if (mainName) {
      line2 = `并入 ${mainName}，在那边结账`;
      line2Tone = 'text-ink-2';
    } else if (st === 'late') {
      late = true;
      line2 = `待催 ${w} 分钟 · 待上 ${s.pendingDishes}`;
    } else if (s.tagLeft) {
      line2 = '客人已离店 · F9 清台';
      line2Tone = 'text-ember-deep';
    } else if (s.lineCount === 0) {
      line2 = '还没点菜';
      line2Tone = 'text-lake';
    } else if (tagged) {
      line2 = s.pendingDishes ? `待上 ${s.pendingDishes} · ${formatYuan(s.amount)} 记手牌` : `上齐了 · ${formatYuan(s.amount)} 记手牌`;
    } else if (buffet) {
      line2 = s.pendingDishes ? `${s.lineCount} 道 · 待上 ${s.pendingDishes}` : `${s.lineCount} 道 · 上齐了`;
      if (!s.pendingDishes) line2Tone = 'text-pine';
    } else {
      line2 = s.pendingDishes ? `待上 ${s.pendingDishes} · ${formatYuan(s.amount)}` : `上齐了 · ${formatYuan(s.amount)}`;
    }
  } else if (t.state === 'maintenance') {
    identity = t.maintenanceReason ?? '没写原因';
    const over = t.maintenanceUntil ? new Date(t.maintenanceUntil).getTime() < now : false;
    line2 = t.maintenanceUntil ? `预计 ${formatDateTime(t.maintenanceUntil)}${over ? ' · 已过时间' : ''}` : '';
    late = over;
  } else if (t.state === 'dirty') {
    const mins = t.stateSince ? Math.max(0, Math.floor((now - new Date(t.stateSince).getTime()) / 60_000)) : null;
    identity = '已结账，还没收拾';
    line2 = mins !== null ? `${minutesLabel(mins)}${mins >= dirtyAlert ? '（久了）' : ''} · 按 F9 清台` : '按 F9 清台';
    late = mins !== null && mins >= dirtyAlert;
  } else {
    identity = `${t.seats} 座`;
  }
  const openMin = s ? Math.max(0, Math.floor((now - new Date(s.openedAt).getTime()) / 60_000)) : null;
  return (
    <button
      type="button"
      onClick={onPick}
      data-testid={`tables-tile-${t.name}`}
      data-state={st}
      data-selected={selected ? 'true' : undefined}
      aria-label={`${t.name} ${m.label}`}
      className={cn('tap relative flex min-h-[108px] w-full flex-col rounded-xl border px-3 py-2.5 text-left transition-colors', m.card, selected && 'ring-2 ring-ink ring-offset-1')}
    >
      <span className="flex w-full items-center gap-1.5">
        <b className="num min-w-0 flex-1 truncate text-[17px] leading-tight text-ink">{t.name}</b>
        {just && <span className="shrink-0 rounded-full bg-yuzu px-1.5 py-0.5 text-[12px] leading-none font-bold text-on-bright">刚刚</span>}
        <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-[12px] leading-none font-bold', m.chip)}>{m.label}</span>
      </span>
      <DeskPresenceMark sessionIds={s ? [s.id] : []} className="mt-1 self-start">
        <span className="mt-1 flex w-full flex-wrap items-center gap-1">
          {tagCode && (
            <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-pine/20 bg-pine-tint px-1.5 py-0.5 text-[12px] leading-tight font-bold text-ink">
              <TagBadgeIcon className="text-pine" />
              <span className="num truncate">手牌 {tagCode}</span>
            </span>
          )}
          {identity && <span className="min-w-0 truncate text-[12px] text-ink-2">{identity}</span>}
        </span>
      </DeskPresenceMark>
      <HeldMark text={busy} testId={`tables-held-${t.name}`} />
      {line2 && <span className={cn('mt-1 w-full truncate text-[12.5px] font-semibold', late ? 'text-clay' : line2Tone)}>{line2}</span>}
      <span className="mt-auto flex w-full items-center justify-between border-t border-line/60 pt-1.5 text-[12px] text-ink-3">
        <span className="num">
          {s ? s.guests : 0}/{t.seats} 位{(t.shared?.length ?? 0) > 0 && ` · 拼台 +${t.shared!.length}`}
          {!t.active && ' · 已停用'}
        </span>
        <span className="num">{openMin !== null ? `${openMin} 分钟` : t.state === 'dirty' ? '待清' : t.state === 'maintenance' ? '维修' : '空闲'}</span>
      </span>
    </button>
  );
}

/** 分区标题：清爽的在用统计 + 模式短胶囊（不再重复拼一长串口号） */
export function ZoneHead({ label, area, stats, buffet = false }: { label: string; area: string; stats: ZoneStats; /** 自助餐区（餐厅第 3 批） */ buffet?: boolean }) {
  const payMode = payModeOf(area);
  const modePill = buffet
    ? { text: '自助免收', cls: 'bg-pine-tint text-pine' }
    : payMode === 'tag'
      ? { text: '开台感应主牌 · 桌台结账', cls: 'bg-yuzu-soft text-yuzu-deep' }
      : { text: '桌台结账', cls: 'bg-paper-2 text-ink-2' };
  const summary = [
    stats.busy ? `${stats.busy} 桌在用 · ${stats.guests} 人${stats.pending ? ` · 待上 ${stats.pending} 份` : ''}${!buffet && stats.amount > 0 ? ` · ${formatYuan(stats.amount)}` : ''}` : '',
    stats.free ? `空闲 ${stats.free}` : '',
    stats.dirty ? `待清台 ${stats.dirty}` : '',
    stats.fix ? `维修 ${stats.fix}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <h3 className="mb-2 flex flex-wrap items-center gap-2 text-[14px] font-bold text-ink" data-testid={`tables-zone-head-${label}`}>
      <span>{label}</span>
      <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-semibold', modePill.cls)}>{modePill.text}</span>
      <span className="num text-[12.5px] font-normal text-ink-2">{summary || '都空着'}</span>
    </h3>
  );
}

/** 状态色标与可点击快速筛选（保留「已去结账 / 待清台」，去掉末尾「暂未开放」冗余说明） */
export function Legend({ counts, warnMinutes, filter = 'all', onFilter }: { counts: Record<TileState, number>; warnMinutes: number; filter?: TileFilter; onFilter?: (next: TileFilter) => void }) {
  const busyTotal = counts.open + counts.eat + counts.late;
  const pick = (next: TileFilter) => onFilter?.(filter === next ? 'all' : next);
  const chipCls = (active: boolean) =>
    cn(
      'tap relative inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-semibold transition-colors',
      active ? 'border-ink bg-ink text-paper' : 'border-line bg-paper text-ink-2 hover:border-line-strong',
    );
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-2" data-testid="tables-legend">
      {onFilter && (
        <>
          <button type="button" aria-pressed={filter === 'all'} onClick={() => onFilter('all')} className={chipCls(filter === 'all')} data-testid="tables-filter-all">
            全部
          </button>
          <button type="button" aria-pressed={filter === 'busy'} onClick={() => pick('busy')} className={chipCls(filter === 'busy')} data-testid="tables-filter-busy">
            <span className={cn('size-2 rounded-full', filter === 'busy' ? 'bg-yuzu' : 'bg-yuzu-deep')} aria-hidden />
            在用 <b className="num">{busyTotal}</b>
          </button>
        </>
      )}
      {(Object.keys(TILE_META) as TileState[]).map((k) => {
        const active = filter === k;
        const label = k === 'dirty' ? '已去结账 / 待清台' : TILE_META[k].label;
        if (!onFilter) {
          return (
            <span key={k} className="flex items-center gap-1">
              <span className={cn('size-2.5 rounded-full', TILE_META[k].dot)} aria-hidden />
              {label}
              <b className="num text-ink">{counts[k]}</b>
            </span>
          );
        }
        return (
          <button key={k} type="button" aria-pressed={active} onClick={() => pick(k)} className={chipCls(active)} data-testid={`tables-filter-${k}`}>
            <span className={cn('size-2 rounded-full', active ? 'bg-yuzu' : TILE_META[k].dot)} aria-hidden />
            {label}
            <b className="num">{counts[k]}</b>
          </button>
        );
      })}
      <span className="ml-1 text-[12px] text-ink-3">待催 ≥ {warnMinutes} 分</span>
    </div>
  );
}

export type Recent = { title: string; body?: string; tableId: number | null; name: string | null; tone: 'ok' | 'warn' | 'error'; at: number };

/** 「刚刚」：一直留着，写上一次操作的结果（再列前面几条）；点它选中刚动过的那桌 */
export function RecentBox({ list, onGo }: { list: Recent[]; onGo: (r: Recent) => void }) {
  const r = list[0];
  if (!r) return <RecentEmpty testId="tables-recent">还没有。开台、加菜、划菜、退菜、清台……做完这里写清做了什么。</RecentEmpty>;
  return (
    <div className={cn('rounded-[14px] border px-4 py-2.5', recentTone(r.tone))} data-testid="tables-recent">
      <button type="button" onClick={() => onGo(r)} className="tap relative block w-full text-left">
        <RecentText tone={r.tone} title={r.title} body={r.body} pick={r.name} />
      </button>
      {list.length > 1 && (
        <ul className={cn('mt-1.5 grid gap-0.5 border-t border-dashed border-line pt-1.5 text-[12px] text-ink-3', TALL_ONLY)}>
          {list.slice(1, 4).map((x) => (
            <li key={x.at + x.title} className="truncate">
              {x.title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface DetailLine {
  id: number;
  name: string;
  quantity: number;
  amount: number;
  sub: string;
  postedAt?: string;
  state: { text: string; tone: LineTone };
  pending: boolean;
  voided: boolean;
  gift: boolean;
}

export interface DetailGuestBanner {
  tagCode: string | null;
  tagLabel?: string;
  subtitle: string;
  tone: 'pine' | 'neutral';
  action?: { label: string; key: string };
}

export interface DetailPrimaryAct {
  key: string;
  label?: string;
  name: string;
  on: boolean;
  why?: string;
  tone: 'pine' | 'yuzu' | 'outline';
}

export interface DetailLineAct {
  key: string;
  label: string;
  name: string;
  tone: 'pine' | 'lake' | 'ember' | 'clay';
}

const PRIMARY_TONE: Record<DetailPrimaryAct['tone'], string> = {
  pine: 'border-pine bg-pine text-paper hover:bg-pine-hover',
  yuzu: 'border-yuzu bg-yuzu text-on-bright hover:bg-yuzu-hover',
  outline: 'border-pine bg-card text-pine hover:bg-pine-tint',
};

const LINE_ACT_TONE: Record<DetailLineAct['tone'], string> = {
  pine: 'border-pine bg-pine text-paper hover:bg-pine-hover',
  lake: 'border-lake bg-lake-soft text-lake hover:border-lake',
  ember: 'border-ember bg-ember-soft text-ember-deep hover:border-ember',
  clay: 'border-clay/40 bg-card text-clay hover:bg-clay-soft',
};

/** 选中这桌：结构化标题与手牌条、下单明细（含下单时间与待上筛选）、当前菜品微操作条、整桌主次分层按钮 */
export function DetailBox({
  title,
  statusLabel,
  statusChip,
  modeBadge,
  amount,
  sessionNo,
  metaChips,
  guestBanner,
  info,
  note,
  buffet = false,
  lines,
  cur,
  curLineActions,
  onLine,
  primaryActs,
  acts,
  onHistory,
  empty,
  children,
}: {
  title: string;
  statusLabel?: string;
  statusChip?: string;
  modeBadge?: string;
  amount: number | null;
  sessionNo?: string | null;
  metaChips?: string[];
  guestBanner?: DetailGuestBanner | null;
  info: string;
  note?: ReactNode;
  buffet?: boolean;
  lines: DetailLine[] | null;
  cur: number;
  curLineActions?: DetailLineAct[];
  onLine: (i: number) => void;
  primaryActs?: DetailPrimaryAct[];
  acts: { key: string; label?: string; name: string; on: boolean; why?: string }[];
  onHistory?: () => void;
  empty?: string;
  children?: ReactNode;
}) {
  const [onlyPending, setOnlyPending] = useState(false);
  const activeLines = lines ? lines.filter((l) => !l.voided) : [];
  const pendingCount = activeLines.filter((l) => l.pending).length;
  const servedCount = activeLines.length - pendingCount;
  const showPendingToggle = pendingCount > 0 && servedCount > 0;
  const filtered = lines && onlyPending && showPendingToggle ? lines.map((l, idx) => ({ l, idx })).filter(({ l }) => !l.voided && l.pending) : lines ? lines.map((l, idx) => ({ l, idx })) : null;
  const selectedLine = lines && lines.length > 0 ? lines[Math.min(cur, lines.length - 1)] : null;

  return (
    <div className={cn(SIDE_BOX, 'flex flex-col gap-2.5')} data-testid="tables-detail">
      {/* 头部：桌号 + 状态胶囊 + 模式标签 + 金额（自助桌不显示刺眼的 ¥0.00） */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <b className="num text-[18px] leading-tight text-ink">{title}</b>
            {statusLabel && <span className={cn('rounded-full px-2 py-0.5 text-[12px] leading-none font-bold', statusChip ?? 'bg-paper-2 text-ink-2')}>{statusLabel}</span>}
            {modeBadge && <span className="rounded-full bg-paper-2 px-2 py-0.5 text-[12px] leading-none font-medium text-ink-2">{modeBadge}</span>}
            {onHistory && (
              <button
                type="button"
                onClick={onHistory}
                className="tap relative flex h-6 items-center rounded-full border border-pine/40 bg-pine-tint px-2 text-[12px] font-semibold text-pine hover:border-pine"
                data-testid="tables-detail-history"
              >
                房态记录
              </button>
            )}
          </div>
          {metaChips && metaChips.length > 0 && (
            <p className="num mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-3">
              {metaChips.map((chip, i) => (
                <span key={chip}>
                  {i > 0 && <span className="mr-2 opacity-50">·</span>}
                  {chip}
                </span>
              ))}
            </p>
          )}
        </div>
        {amount !== null ? (
          <Money cents={amount} size="key" className="shrink-0" />
        ) : sessionNo ? (
          <span className="num shrink-0 text-[12px] text-ink-3" title={sessionNo}>
            #{sessionNo.slice(-4)}
          </span>
        ) : null}
      </div>

      {/* 独立客人/手牌信息条 */}
      {guestBanner && (
        <div className={cn('rounded-xl border px-3 py-2', guestBanner.tone === 'pine' ? 'border-pine/25 bg-pine-tint' : 'border-line bg-paper')} data-testid="tables-detail-guest">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {guestBanner.tagCode ? (
                <span className="inline-flex items-center gap-1 rounded-lg bg-pine px-2 py-0.5 text-[12px] font-bold text-paper">
                  <TagBadgeIcon className="text-yuzu" />
                  <span className="num">{guestBanner.tagLabel ?? `手牌 ${guestBanner.tagCode}`}</span>
                </span>
              ) : (
                <span className="text-[12.5px] font-semibold text-ink-2">{guestBanner.tagLabel ?? '未登记手牌'}</span>
              )}
            </div>
            {guestBanner.action && (
              <button
                type="button"
                onClick={() => pressKey(guestBanner.action!.key)}
                className="tap relative h-7 shrink-0 rounded-lg border border-line-strong bg-card px-2 text-[12px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
              >
                {guestBanner.action.label}
              </button>
            )}
          </div>
          {guestBanner.subtitle && <p className="mt-1 text-[12px] text-ink-2">{guestBanner.subtitle}</p>}
        </div>
      )}

      {info && (
        <p className="text-[12.5px] leading-relaxed text-ink-2" data-testid="tables-detail-info">
          {info}
        </p>
      )}
      {note}

      {/* 下单明细：带数量统计与「只看待上」快捷切换 */}
      {filtered && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="num text-[12.5px] font-bold text-ink">
              下单明细
              {lines && lines.length > 0 && (
                <span className="ml-1 font-normal text-ink-3">
                  （{activeLines.length} 道{pendingCount > 0 ? ` · 待上 ${pendingCount}` : ' · 已上齐'}）
                </span>
              )}
            </span>
            {showPendingToggle && (
              <button type="button" onClick={() => setOnlyPending((v) => !v)} className="tap relative text-[12px] font-semibold text-pine hover:underline">
                {onlyPending ? '显示全部' : `只看待上 (${pendingCount})`}
              </button>
            )}
          </div>
          {/* grid-cols-1（一列 minmax(0, 1fr)）：长菜名截断，不把右栏撑宽 */}
          <div className="relative grid max-h-[38dvh] min-h-0 grid-cols-1 gap-1 overflow-y-auto lg:max-h-none" role="listbox" aria-label="这一桌的菜" data-testid="tables-lines">
            {filtered.length === 0 && (
              <p className="rounded-xl border border-dashed border-line bg-paper px-3 py-3 text-center text-[12.5px] text-ink-3">{empty ?? '还没点菜，按回车或点下方「加菜」下单。'}</p>
            )}
            {filtered.map(({ l, idx }) => (
              <button
                key={l.id}
                type="button"
                role="option"
                aria-selected={idx === cur}
                onClick={() => onLine(idx)}
                data-testid={`tables-line-${l.name}`}
                className={cn(
                  'tap relative flex w-full flex-col gap-0.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors',
                  idx === cur ? 'border-pine bg-pine-tint/70' : 'border-line/70 bg-card hover:bg-paper',
                  l.voided && 'opacity-60',
                )}
              >
                <span className="flex w-full items-center gap-2 max-sm:flex-wrap max-sm:justify-end max-sm:gap-y-0.5">
                  <span className={cn('min-w-0 flex-1 truncate text-[13.5px] font-semibold text-ink max-sm:basis-full', l.voided && !l.gift && 'line-through')}>
                    {l.name} <span className="num text-ink-3">×{l.quantity}</span>
                  </span>
                  {l.state.text && <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-[12px] leading-none font-semibold', LINE_TONE_CHIP[l.state.tone])}>{l.state.text}</span>}
                  {(!buffet || l.amount > 0 || l.gift) && <span className="num w-16 shrink-0 text-right text-[13px] font-bold text-ink">{l.gift ? '赠' : formatYuan(l.amount)}</span>}
                </span>
                {(l.postedAt || l.sub) && <span className="block w-full truncate text-[12px] text-ink-3">{[l.postedAt ? `${l.postedAt} 下单` : '', l.sub].filter(Boolean).join(' · ')}</span>}
              </button>
            ))}
          </div>

          {/* 当前选中菜品的上下文操作条：只出现这道菜此刻真正能做的动作 */}
          {selectedLine && !selectedLine.voided && curLineActions && curLineActions.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl border border-line bg-paper px-2.5 py-1.5" data-testid="tables-line-acts">
              <span className="min-w-0 flex-1 truncate text-[12px] text-ink-2">
                选中：<b className="text-ink">{selectedLine.name}</b>
              </span>
              <div className="flex flex-wrap items-center gap-1">
                {curLineActions.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    onClick={() => pressKey(a.key)}
                    className={cn('tap relative inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[12px] font-semibold transition-colors', LINE_ACT_TONE[a.tone])}
                  >
                    <span>{a.name}</span>
                    <span className="opacity-75">{a.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 整桌主次分层操作区 */}
      <div className="space-y-2 border-t border-line pt-2" data-testid="tables-acts">
        {primaryActs && primaryActs.length > 0 && (
          <div className={cn('grid gap-2', primaryActs.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
            {primaryActs.map((a) => (
              <button
                key={a.key}
                type="button"
                title={a.on ? undefined : a.why}
                onClick={() => pressKey(a.key)}
                className={cn(
                  'tap relative flex h-10 items-center justify-center gap-1.5 rounded-xl border px-3 text-[13px] font-bold transition-colors',
                  a.on ? PRIMARY_TONE[a.tone] : 'border-line bg-paper-2 text-ink-4',
                )}
              >
                <span>{a.name}</span>
                <span className="text-[12px] font-normal opacity-80">{a.label ?? a.key}</span>
              </button>
            ))}
          </div>
        )}
        {acts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {acts.map((a) => (
              <button
                key={a.key}
                type="button"
                title={a.on ? undefined : a.why}
                onClick={() => pressKey(a.key)}
                className={cn(
                  'tap relative flex h-8 items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 text-[12.5px] font-semibold transition-colors',
                  a.on ? 'text-ink-2 hover:border-line-strong hover:bg-paper-2' : 'text-ink-4',
                )}
              >
                <Kbd>{a.label ?? a.key}</Kbd> {a.name}
              </button>
            ))}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

export interface WatchItem {
  tableId: number;
  text: string;
  side: string;
  late: boolean;
}
/** 要常看的：待催、已去结账 / 待清台（久了标红）、维修过了预计时间、待审批（暂未开放）；点一条选中那桌 */
export function WatchBox({ late, dirty, overdue, onGo }: { late: WatchItem[]; dirty: WatchItem[]; overdue: WatchItem[]; onGo: (tableId: number) => void }) {
  const list = (items: WatchItem[], testId: string) =>
    items.length ? (
      <ul className="grid grid-cols-1 gap-0.5" data-testid={testId}>
        {items.map((x) => (
          <li key={x.tableId + x.text} className="flex items-baseline gap-2 text-[12.5px]">
            <button type="button" onClick={() => onGo(x.tableId)} className="tap relative min-w-0 flex-1 truncate text-left font-semibold hover:underline">
              {x.text}
            </button>
            <span className={cn('shrink-0', x.late ? 'font-semibold text-clay' : 'text-ink-3')}>{x.side}</span>
          </li>
        ))}
      </ul>
    ) : (
      <p className="text-[12.5px] text-ink-3">没有</p>
    );
  return (
    <div className={SIDE_BOX} data-testid="tables-watch">
      <h2 className="text-[13px] font-bold">要常看的</h2>
      <h3 className="mt-1 text-[12px] font-semibold text-ink-3">待催</h3>
      {list(late, 'tables-watch-late')}
      <h3 className="mt-1 text-[12px] font-semibold text-ink-3">已去结账 / 待清台</h3>
      {list(dirty, 'tables-watch-dirty')}
      {overdue.length > 0 && (
        <>
          <h3 className="mt-1 text-[12px] font-semibold text-ink-3">维修过了预计时间</h3>
          {list(overdue, 'tables-watch-overdue')}
        </>
      )}
      <h3 className="mt-1 text-[12px] font-semibold text-ink-3">
        待审批（退菜、赠送）
        <Soon />
      </h3>
    </div>
  );
}

/** 这一页的规矩 */
export const TABLE_RULES = [
  '敲桌号回车：空桌就开台，在用的桌就选中；感应手牌（或敲牌号）找它当主牌的那桌。',
  '开台：散桌、景观包厢三步（桌号 → 人数，回车按座位数 → 感应主牌，没有手牌的空着回车两次）；别的区两步（桌号 → 人数）。不问称呼、会员，要登记在 F5 第三步。主牌记在称呼里，餐费记在桌上、在这里结；收银台结这张手牌时会提醒桌上还有多少没结。挂手牌、收银台一起结暂未开放。',
  '一张手牌不能在两张桌当主牌；没有在店客人的手牌不能挂。',
  '回车加菜：跳到新版点单页，带着这一桌；能点哪些出品口照点单页（你的岗位不能下的菜在那边灰掉）。',
  'F2 起菜：这一桌（含并进来的桌）等叫的菜一起起。F3 催菜：催选中的这道。F4 划菜：厨房出餐以后才能划，几份的问上了几份，一次输完。加料跟着主菜一起起、一起划；主菜先上了的，加料出餐以后在这一行再按 F4。',
  'Del 退菜：照柚子选责任岗位、写原因；不超过小额上限直接退，超过的经理当场授权（经理输自己的账号密码）。按出品状态分（没出品直接撤、水吧制作中撤单）、只退其中几份、提交审批、退菜单暂未开放。没有那个出品口退菜权限的退不了。',
  'F5 人数备注：人数 → 桌台备注（暂未开放）→ 称呼、会员（挂着主牌的只登记会员，要能查会员的岗位）。F6 转台：只能转到空闲桌，原因必填（数字键选）。F7 并台：一组最多 10 桌，结账时在主台一起结。',
  'F8 更多：结账、合并结账（敲另外几桌的桌号，一张结账单）、赠送选中的这道（店员要经理当场授权）、这道菜的标记（等叫 / 起菜、加急、打包、整单等叫）、拆台、撤台（还没点菜时，原因必填）、转挂账、拼台、换到同桌另一张单、看小票、设为维修（原因、预计恢复时间都必填）、恢复使用、桌台历史；待清台的桌有返台补低消、结账单（补打、反结账）。没选桌时按 F8 看挂账中的单、结账记录。',
  '结账：每桌写服务费、房费、低消；低消不够的选「补足低消」一起收，或转挂账；收款可以人民币现金、POS机、会员储值、用券（会员的券或敲券码，一单 1 张，余下的再选）；没点菜、菜都退了的能结 ¥0。组合收款、优惠、免单、扫码打开柚子的结账面板。补打结账单、反结账在页头「结账记录」。没有收款权限的岗位请客人到收银台报桌号，收银员敲桌号就到这张桌。',
  '挂账中（右栏）：转了挂账的单桌台已经空出来，只能结账、退菜、催菜、划菜、改标记；低消没够的可以返台补低消（要「返台」权限）。待清台的桌刚补了低消结账的，返台同时反结账那张结账单（还要「反结账」权限）。',
  'F9 清台：结了账的桌（待清台）收拾好清台。挂手牌的桌不等结账直接清暂未开放。',
  '自助桌（后台「电子菜单 → 自助餐」勾的自助餐区开的台，格子上写「自助」）：只能点餐厅的菜、自动不收钱，平板上只填桌号就能点；不结账、不并台、不转挂账，转台只能转到自助餐区的空桌。吃完按 F9 清台，桌子直接空出来；还有没上的菜会先问：按 Esc 先去上菜，或写原因全部退掉（厨房出退菜单）再清台。',
  '读卡器刷卡等于敲了这个牌号，光标在不在输入框里都认；开台问主牌时刷卡就填进去；同一次开台再刷这一张只提示「本次已刷」；问人数、桌号、原因时刷卡不读。卡没绑手牌的到后台「手牌与前台 → 手牌池」绑定，这一次先手输牌号。',
  '开台、清台、维修、恢复、并台、拆台、结账、返台带操作编号：网络断了没收到结果的，右下「结果待确认」查回、按原内容重提或确认作废，处理完之前不能做别的写操作；顶上提醒的「去处理」也回到这里。',
];

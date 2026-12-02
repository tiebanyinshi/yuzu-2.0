// 大屏新版（ScreenDeskPage）左边下面那一块「这块屏现在放的」：上钟播报（声音的样子、播报记录、叫了没到的）、
// 休息区电视（顶上大字最新叫号 + 柚子的看板：左边排钟顺序、右边按项目或区域分列，需求方第 1 条 B）、大堂导览屏（楼层图、图例、轮播）。
// 全屏投屏时同一块铺满整屏，这台电脑就是那块屏。只画；翻页、换层、筛选由页面管。
import { useEffect, useState } from 'react';
import type { ClockroomBoard } from '@shared/clockroom';
import { CALL_KIND_LABELS } from '@shared/technician-admin';
import { TECH_FILTER_LABELS } from '@shared/clockroom';
import type { GuideData, GuideFloor } from '@shared/guide';
import { TECH_BOARD_MODE_LABELS, type TechBoardMode, type TechBoardSession, type TechBoardStatus } from '@shared/tech-board';
import { cn, formatTime } from '../../lib/utils';
import { GuideLegend, GuideMap } from '../guide/GuidePage';
import { callArrival, durationText, firstCalledAt, LATE_MINUTES, latestWaitingCall, minutesSince, waitingSessions, type BoardShape, type Tone } from './screenDeskModel';
import type { ScreenAnnouncer } from './screenDeskAnnouncer';

const TONE_TEXT: Record<Tone, string> = { ok: 'text-pine', warn: 'text-ember-deep', bad: 'font-bold text-clay', off: 'text-ink-3' };

/** 进度条（轮播翻页、导览换层）：key 换了就重来 */
export function Progress({ seconds, running, keyId }: { seconds: number; running: boolean; keyId: string }) {
  return (
    <span className="block h-1 w-full overflow-hidden rounded-full bg-line" aria-hidden>
      {running && <span key={keyId} className="block h-full origin-left bg-pine/70" style={{ animation: `screens-progress ${seconds}s linear forwards` }} />}
      <style>{'@keyframes screens-progress { from { transform: scaleX(0) } to { transform: scaleX(1) } }'}</style>
    </span>
  );
}

// ───────────── 上钟播报 ─────────────

export function CallStage({ board, ann, now, canRecall }: { board: ClockroomBoard; ann: ScreenAnnouncer; now: number; canRecall: boolean }) {
  const { claim, mine, pref, missed, speech, stale, awayMinutes } = ann;
  const muted = mine && pref.muted;
  const last = board.calls.at(-1) ?? null;
  const calls = [...board.calls].reverse();
  const waits = waitingSessions(board);
  const title = !speech.supported ? '这个浏览器不能朗读' : mine ? (muted ? '已静音：叫号不会出声' : '本机播报中') : claim ? `播报在另一台终端：${claim.label || '另一台终端'}` : '还没有终端负责播报';
  const sub = !speech.supported
    ? '换一台能朗读的终端（门店电脑的浏览器）来播报。'
    : mine
      ? muted
        ? `静音期间有 ${missed} 次叫号没有念；取消静音后不补念。`
        : speech.blocked
          ? '浏览器还没让出声：按 F3 试音（点一下页面也行）。'
          : !speech.hasVoice
            ? '没找到中文的朗读声音，可能念不出来：按 F3 试音听一下。'
            : '派钟、重叫时念一遍；只有这一台出声。'
      : claim
        ? `${claim.claimedByName} ${formatTime(claim.claimedAt)} 起在念，本机不出声；要换到这里按 F2「由本机接管」。`
        : '派钟不会出声：按 F2「由本机播报」。';
  return (
    <div className="space-y-3" data-testid="screens-call">
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-5 gap-y-2 rounded-[14px] border px-4 py-3',
          muted ? 'border-clay bg-clay-soft' : mine ? 'border-line bg-card' : 'border-ember/40 bg-ember-soft',
        )}
        data-testid="screens-call-state"
        data-announcer={mine ? (muted ? 'muted' : 'on') : claim ? 'other' : 'none'}
      >
        <div className="min-w-0 flex-1 basis-64">
          <p className={cn('text-[16px] font-bold', muted ? 'text-clay' : mine ? 'text-pine' : 'text-ember-deep')} role="status">
            {title}
          </p>
          <p className="mt-0.5 text-[13px] text-ink-2">{sub}</p>
          {stale && (
            <p className="mt-0.5 text-[13px] font-semibold text-ember-deep" data-testid="screens-call-stale">
              那台终端已经 {awayMinutes} 分钟没有报到，可能关掉了；不会自动转到本机，要的话按 F2 接管。
            </p>
          )}
          <p className="mt-1 text-[13px] break-words text-ink-2" data-testid="screens-call-last">
            <span className="text-ink-3">上一条{last ? ` ${formatTime(last.at)}` : ''}：</span>
            <span className="text-[15px] font-bold text-ink">{last ? last.text : '最近 10 分钟没有叫号'}</span>
          </p>
        </div>
        <div className="flex items-center gap-2 text-[13px] whitespace-nowrap text-ink-2" title="音量只记在本机">
          音量
          <span className="block h-2 w-20 overflow-hidden rounded-full bg-line sm:w-28">
            <span className="block h-full bg-pine" style={{ width: `${muted ? 0 : pref.volume}%` }} />
          </span>
          <b className="num w-10 text-right text-ink" data-testid="screens-call-volume">
            {muted ? '静音' : pref.volume}
          </b>
        </div>
      </div>
      <div className="rounded-[14px] border border-line bg-card" data-testid="screens-call-log">
        <div className="flex flex-wrap items-baseline gap-x-2 border-b border-line px-4 py-2">
          <h3 className="text-[14px] font-bold">播报记录</h3>
          <span className="text-[12.5px] text-ink-3">最近 10 分钟，最新的在上；后面写技师到没到（叫了 {LATE_MINUTES} 分钟没到标红）</span>
        </div>
        {calls.length === 0 ? (
          <p className="px-4 py-5 text-center text-[13px] text-ink-3">最近 10 分钟没有叫号</p>
        ) : (
          <ul className="divide-y divide-line">
            {calls.map((c) => {
              const a = callArrival(board, c, now);
              return (
                <li key={c.id} className={cn('flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2 text-[13px]', a?.late && 'bg-clay-soft')} data-testid="screens-call-row">
                  <span className="num w-11 shrink-0 text-ink-3">{formatTime(c.at)}</span>
                  <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[12px] font-semibold', c.kind === 'manual' ? 'bg-ember-soft text-ember-deep' : 'bg-paper-2 text-ink-2')}>
                    {CALL_KIND_LABELS[c.kind]}
                  </span>
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block font-semibold break-words text-ink">{c.text}</span>
                    <span className="block text-[12px] text-ink-3">{c.staffName}</span>
                  </span>
                  <span className={cn('shrink-0 text-[12.5px]', a ? TONE_TEXT[a.tone] : 'text-ink-4')} data-testid="screens-call-arrive">
                    {a?.text ?? '—'}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="px-1 text-[12.5px] text-ink-3" data-testid="screens-call-rules">
        页面刚打开时已有的、超过一分半钟的、静音期间的叫号都不补念；三位以上的数字一位一位念（「201」念「二零一」）。
        {waits.length > 0 && (
          <span className="mt-1 block text-ink-2" data-testid="screens-call-waiting">
            叫了还没到的：
            {waits.map((s, i) => {
              const m = minutesSince(firstCalledAt(board, s), now);
              return (
                <span key={s.id}>
                  {i > 0 && '、'}
                  <b className={m >= LATE_MINUTES ? 'text-clay' : undefined}>
                    {s.techNo} 号 {s.techName}
                  </b>
                  （{m} 分钟{m >= LATE_MINUTES ? '，超时' : ''}）
                </span>
              );
            })}
            {canRecall ? ' · 输技师号或 Enter 菜单里重叫' : ' · 你的岗位不能重叫'}
          </span>
        )}
      </p>
    </div>
  );
}

// ───────────── 休息区电视（上钟轮播） ─────────────

const STATUS_CHIP: Record<TechBoardStatus, string> = {
  serving: 'bg-lake-soft text-lake',
  waiting: 'bg-ember-soft text-ember-deep',
  idle: 'bg-pine-tint text-pine',
  rest: 'bg-paper-2 text-ink-3',
  suspended: 'bg-clay/15 text-clay',
};
/** 一列至少多宽（em，跟着字号一起放大），同旧版 */
const COLUMN_EM = 15;
const LEFT_EM = 12;
/** 列头一行、技师一行多高（em）：全屏投屏时按这个算一屏放几行 */
const HEAD_EM = 2.6;
const ROW_EM = 3.6;

export interface BoardStageProps {
  shape: BoardShape | null;
  /** 叫号（读得到 /api/clockroom 的岗位才有）：顶上大字、待上钟写叫了几分钟 */
  clock: ClockroomBoard | null;
  next: { techNo: string; name: string } | null;
  mode: TechBoardMode;
  /** 第几页的列（项目、区域） */
  page: number;
  perPage: number;
  onPerPage: (n: number) => void;
  /** 全屏投屏时第几页的行（技师）；不全屏时整列都画、这一块自己滚（同旧版） */
  rowPage: number;
  rowsPerPage: number;
  /** 全屏投屏时一屏放得下几行（不全屏报 0 = 不按行分页） */
  onRows: (n: number) => void;
  now: number;
  full: boolean;
  foot: string;
  progress: { seconds: number; running: boolean; keyId: string };
  loading: boolean;
  empty: string;
}

export function BoardStage(p: BoardStageProps) {
  const { shape, clock, mode, page, perPage, now, full } = p;
  const [columnsEl, setColumnsEl] = useState<HTMLDivElement | null>(null);
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
  const { onPerPage, onRows } = p;
  // 一屏放几列：按右边的宽度与字号算（同旧版上钟轮播）
  useEffect(() => {
    const el = columnsEl;
    if (!el) return;
    const measure = () => {
      const font = parseFloat(getComputedStyle(el).fontSize) || 16;
      onPerPage(Math.max(1, Math.floor(el.clientWidth / (COLUMN_EM * font))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [columnsEl, onPerPage, full]);
  // 全屏投屏（电视那头没人滚）：按高度算一屏放几行，放不下的按行翻页；不全屏时这一块能滚
  useEffect(() => {
    const el = bodyEl;
    if (!el || !full) {
      onRows(0);
      return;
    }
    const measure = () => {
      const font = parseFloat(getComputedStyle(el).fontSize) || 16;
      onRows(Math.max(1, Math.floor((el.clientHeight - HEAD_EM * font) / (ROW_EM * font))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [bodyEl, onRows, full]);
  const latest = clock ? latestWaitingCall(clock) : null;
  const latestMin = latest ? minutesSince(firstCalledAt(clock!, latest.session), now) : 0;
  const late = latestMin >= LATE_MINUTES;
  const shown = shape ? shape.columns.slice(page * perPage, page * perPage + perPage) : [];
  const slots = Array.from({ length: perPage }, (_, i) => shown[i] ?? null);
  const rows = shape ? (full && p.rowsPerPage > 0 ? shape.techs.slice(p.rowPage * p.rowsPerPage, p.rowPage * p.rowsPerPage + p.rowsPerPage) : shape.techs) : [];
  const waitMinutes = (s: TechBoardSession) => {
    const b = clock?.sessions.find((x) => x.id === s.id);
    return b ? minutesSince(firstCalledAt(clock!, b), now) : null;
  };
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-paper text-ink" style={{ fontSize: full ? 'clamp(15px, 1.05vw, 46px)' : 'clamp(13px, 0.85vw, 22px)' }} data-testid="screens-board">
      <div className="flex flex-wrap items-center gap-x-[1em] gap-y-1 border-b border-line bg-card px-[1em] py-[0.4em]">
        <span className="font-bold">技师休息区 · 上钟轮播 · {TECH_BOARD_MODE_LABELS[mode]}</span>
        <span className="text-ink-2" data-testid="screens-board-next">
          下一位排钟：<b>{p.next ? `${p.next.techNo} 号 ${p.next.name}` : '—'}</b>
        </span>
        <span className="num ml-auto text-ink-3">{formatTime(new Date(now).toISOString())}</span>
      </div>
      {/* 顶上一行大字：最新叫号（店主 TC-35；需求方第 1 条 B） */}
      <div className={cn('border-b border-line px-[1em] py-[0.45em]', late ? 'bg-clay-soft' : 'bg-card')} data-testid="screens-board-call" data-late={late ? 'true' : undefined}>
        {!clock ? (
          <p className="text-[1.05em] text-ink-3">最新叫号：你的岗位读不到叫号（要「上钟播报」或「钟房派钟」），暂未开放给只看轮播的岗位</p>
        ) : latest ? (
          <>
            <p className={cn('truncate text-[1.9em] leading-tight font-bold', late ? 'text-clay' : 'text-ink')}>{latest.call.text}</p>
            <p className={cn('truncate text-[1em] font-semibold', late ? 'text-clay' : 'text-ember-deep')}>
              {latest.session.itemName} · 手牌 {latest.session.tagCode} · 已叫 {latestMin} 分钟{late ? '（超时）' : ''}
              {latest.recalled ? ' · 重叫过' : ''}
            </p>
          </>
        ) : (
          <>
            <p className="text-[1.6em] leading-tight font-bold text-ink-3">现在没有叫号</p>
            <p className="text-[1em] text-ink-3">派钟以后这一行大字写叫的是谁</p>
          </>
        )}
      </div>
      {p.loading ? (
        <p className="m-auto p-6 text-ink-3">正在取…</p>
      ) : !shape || shape.techs.length === 0 ? (
        <p className="m-auto p-6 text-center text-[1.05em] text-ink-3" data-testid="screens-board-empty">
          {p.empty}
        </p>
      ) : (
        // 排钟顺序和格子在同一块里竖着滚（同旧版上钟轮播），两边一行对一行；全屏投屏时不滚、按行翻页
        <div ref={setBodyEl} className={cn('flex min-h-0 flex-1', full ? 'overflow-hidden' : 'scroll-thin overflow-x-hidden overflow-y-auto')} data-testid="screens-board-body">
          <div className="shrink-0 overflow-hidden border-r border-line bg-card" style={{ width: `${LEFT_EM}em` }} data-testid="screens-board-order">
            <div className="flex h-[2.6em] items-center border-b border-line px-[0.7em] font-bold text-ink-3">排钟顺序</div>
            {rows.map((t, i) => (
              <div key={t.id} className="flex h-[3.6em] items-center gap-[0.4em] border-b border-line/70 px-[0.7em]" data-testid={`screens-board-row-${t.techNo}`} data-status={t.status}>
                <span className="num w-[1.5em] shrink-0 text-right font-bold text-ink-3">{t.position ?? (full ? p.rowPage * p.rowsPerPage : 0) + i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="num block truncate font-bold">{t.techNo} 号</span>
                  <span className="block truncate text-[length:max(12px,0.9em)] text-ink-2">{t.name}</span>
                </span>
                <span className={cn('shrink-0 rounded-full px-[0.5em] py-[0.1em] text-[length:max(12px,0.85em)] font-bold whitespace-nowrap', STATUS_CHIP[t.status])}>
                  {TECH_FILTER_LABELS[t.status]}
                </span>
              </div>
            ))}
          </div>
          <div ref={setColumnsEl} className="min-w-0 flex-1 overflow-hidden" data-testid="screens-board-columns">
            {shape.columns.length === 0 ? (
              <p className="p-6 text-center text-ink-3">现在没有人在钟上</p>
            ) : (
              <div className="grid" style={{ gridTemplateColumns: `repeat(${perPage}, minmax(0, 1fr))` }}>
                {slots.map((c, i) =>
                  c ? (
                    <div key={c.name} className="flex h-[2.6em] min-w-0 items-center gap-[0.4em] border-b border-l border-line px-[0.7em] first:border-l-0" data-testid="screens-board-col">
                      <span className="min-w-0 flex-1 truncate font-bold">{c.name}</span>
                      <span className="num shrink-0 text-[length:max(12px,0.9em)] text-ink-3">在钟 {c.serving}</span>
                    </div>
                  ) : (
                    <div key={`blank:${i}`} className="h-[2.6em] border-b border-l border-line first:border-l-0" aria-hidden />
                  ),
                )}
                {rows.map((t) =>
                  slots.map((c, i) => (
                    <div key={`${t.id}:${c?.name ?? `blank:${i}`}`} className="h-[3.6em] min-w-0 overflow-hidden border-b border-l border-line/70 p-[0.25em] first:border-l-0">
                      {c && <Cell sessions={shape.cellOf(t.id, c.name)} mode={mode} now={now} waitMinutes={waitMinutes} />}
                    </div>
                  )),
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-card px-[1em] py-[0.35em] text-[length:max(12px,0.85em)] text-ink-2">
        <span className="min-w-0 flex-1" data-testid="screens-board-foot">
          {p.foot}
        </span>
        <span className="w-24 shrink-0">
          <Progress {...p.progress} />
        </span>
      </div>
    </div>
  );
}

/** 一格里的钟单：上钟中的在前，超过两张写「另 N 单」（同旧版） */
function Cell({ sessions, mode, now, waitMinutes }: { sessions: TechBoardSession[]; mode: TechBoardMode; now: number; waitMinutes: (s: TechBoardSession) => number | null }) {
  if (sessions.length === 0) return null;
  const sorted = [...sessions].sort((a, b) => (a.status === b.status ? a.id - b.id : a.status === 'serving' ? -1 : 1));
  const shown = sorted.slice(0, 2);
  const more = sorted.length - shown.length;
  return (
    <div className="flex h-full min-w-0 gap-[0.25em]" data-testid="screens-board-cell">
      {shown.map((s) => {
        const left = s.plannedEnd ? Math.ceil((new Date(s.plannedEnd).getTime() - now) / 60_000) : null;
        const w = s.status === 'waiting' ? waitMinutes(s) : null;
        const late = w !== null && w >= LATE_MINUTES;
        return (
          <div
            key={s.id}
            className={cn(
              'flex h-full min-w-0 flex-1 flex-col justify-center overflow-hidden rounded-lg border px-[0.5em] leading-tight',
              s.status === 'serving' ? 'border-lake/40 bg-lake-soft' : late ? 'border-clay/50 bg-clay-soft' : 'border-ember/30 bg-ember-soft',
            )}
            data-testid="screens-board-card"
            data-status={s.status}
          >
            <p className="flex min-w-0 items-baseline gap-[0.4em]">
              <span className="num truncate font-bold">{s.room ?? '未选房间'}</span>
              <span className="truncate text-[length:max(12px,0.9em)] text-ink-2">{mode === 'item' ? (s.area ?? '') : s.itemName}</span>
            </p>
            {s.status === 'serving' && s.startedAt ? (
              // 一行写完（不另套小块）：窄屏上截断时不伸出格子
              <p className={cn('num truncate text-[length:max(12px,0.85em)]', left !== null && left < 0 ? 'font-bold text-clay' : 'text-ink-2')}>
                {`${formatTime(s.startedAt)} 上 · 已上 ${durationText(minutesBetween(s.startedAt, now))}`}
                {s.plannedEnd ? (left !== null && left < 0 ? ` · 超 ${-left} 分` : ` · 预计 ${formatTime(s.plannedEnd)}`) : ''}
              </p>
            ) : (
              <p className={cn('truncate text-[length:max(12px,0.85em)] font-semibold', late ? 'text-clay' : 'text-ember-deep')}>
                {w !== null ? `叫了 ${w} 分钟没到` : `已派待上 · ${s.minutes} 分钟`}
              </p>
            )}
          </div>
        );
      })}
      {more > 0 && <span className="num flex shrink-0 items-center text-[length:max(12px,0.85em)] font-semibold text-ink-3">另 {more} 单</span>}
    </div>
  );
}
const minutesBetween = (from: string, now: number) => Math.max(0, Math.floor((now - new Date(from).getTime()) / 60_000));

// ───────────── 大堂导览屏 ─────────────

export function GuideStage({
  data,
  floors,
  index,
  idleVideo,
  full,
  foot,
  progress,
}: {
  data: GuideData;
  floors: GuideFloor[];
  index: number;
  idleVideo: string | null;
  full: boolean;
  foot: string;
  progress: { seconds: number; running: boolean; keyId: string };
}) {
  const floor = floors.length ? floors[index % floors.length]! : null;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-paper-2 text-ink" data-testid="screens-guide" data-floor={floor?.code ?? ''}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-[3%] py-2">
        <div className="min-w-0 flex-1">
          <p className={cn('truncate font-semibold text-ink-3', full ? 'text-[18px]' : 'text-[13px]')}>{data.storeName}</p>
          <p className={cn('truncate leading-tight font-bold', full ? 'text-[36px]' : 'text-[20px]')} data-testid="screens-guide-title">
            {floor ? `${floor.code}${floor.title ? ` ${floor.title}` : ''}` : '对客导览'}
            {floor && <span className={cn('ml-2 font-semibold text-ink-3', full ? 'text-[20px]' : 'text-[13px]')}>Floor {floor.code}</span>}
          </p>
        </div>
        {floors.length > 1 && (
          <div className="flex flex-wrap gap-1" aria-label="楼层">
            {floors.map((f, i) => (
              <span key={f.code} className={cn('num rounded-full px-2.5 py-0.5 text-[13px] font-bold', i === index % floors.length ? 'bg-pine text-paper' : 'bg-card text-ink-2')}>
                {f.code}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 px-[3%] pb-2">
        {!floor ? (
          idleVideo ? (
            <video src={idleVideo} autoPlay muted loop playsInline className="h-full w-full rounded-xl bg-ink object-contain" data-testid="screens-guide-video" />
          ) : (
            <div className="flex h-full items-center justify-center rounded-xl bg-card p-4 text-center text-[15px] text-ink-3" data-testid="screens-guide-none">
              还没有在用的底图；素材库「门店大屏 · 待机视频」也没设，导览屏这时写「对客导览」
            </div>
          )
        ) : (
          <div className="h-full overflow-hidden rounded-xl bg-card p-2">
            <GuideMap key={floor.code} big={full} floor={floor} zones={data.zones.filter((z) => z.floorCode === floor.code)} markers={data.markers.filter((m) => m.floorCode === floor.code)} />
          </div>
        )}
      </div>
      {floor && (
        <div className="shrink-0 overflow-hidden px-[3%] pb-1">
          <GuideLegend big={full} zones={data.zones.filter((z) => z.floorCode === floor.code)} markers={data.markers.filter((m) => m.floorCode === floor.code)} />
        </div>
      )}
      <div className="flex shrink-0 items-center gap-3 px-[3%] pt-1 pb-2 text-[12.5px] text-ink-2">
        <span className="min-w-0 flex-1" data-testid="screens-guide-foot">
          {foot}
        </span>
        <span className="w-24 shrink-0">
          <Progress {...progress} />
        </span>
      </div>
    </div>
  );
}

/**
 * 钟房看板（技师板块第 1 批，docs/TECH_1216.md 第 3.1、3.3 节）：提醒条（缺技师、待接单、起钟超时、打白板、即将上班）、工种页签、
 * 准备 / 等待 / 服务三段卡片（勾「显示没当班的」多一段）。点卡片只选中这位：他的详情、操作按钮（同 F 键）与技师查询都在右栏
 * （店主 2026-12-17 定 JF26：原来点卡片还弹一个菜单，和右栏那排按钮重复，去掉了）。只读；规矩在 @shared/clockroom-board。
 * 倒计时按门店系统的钟（useServerNow），日子、钟点按门店时区。
 */
import { minuteOfDay } from '@shared/business-date';
import { techFilterOf, type BoardSession, type BoardTechnician, type ClockroomBoard } from '@shared/clockroom';
import { DEFAULT_CLOCKROOM_ALERTS } from '@shared/clockroom-alerts';
import {
  ENDING_SOON_MINUTES,
  isWhiteboard,
  boardPositionOf,
  inKind,
  kindName,
  boardKindsOf,
  laneOf,
  minutesUntil,
  PREP_STAGE_LABELS,
  prepLook,
  roundsOf,
  upcomingOf,
  type BoardLane,
  type PrepLook,
} from '@shared/clockroom-board';
import { spaceLabel } from '@shared/spaces';
import { useServerNow } from '../../lib/serverClock';
import { cn, displayTimeZone, formatTime } from '../../lib/utils';
import { clockText, servingLook } from './clockDeskModel';
import { HeldMark } from '../../components/RecordHold';

export type BoardAlert = 'short' | 'accept' | 'late' | 'white' | 'upcoming';
export const BOARD_ALERT_LABELS: Record<BoardAlert, string> = { short: '缺技师', accept: '待接单', late: '起钟超时', white: '打白板', upcoming: '即将上班' };

/** 看板上要用的几样（钟房页、右栏共用）：每位的准备倒计时、钟单、白板、提醒条的计数 */
export function boardFacts(board: ClockroomBoard, now: number) {
  // 时限、白板、即将上班、暂离标橙照后台「钟房提醒」（第 3 批）；老服务端没给的按默认
  const alerts = board.alerts ?? DEFAULT_CLOCKROOM_ALERTS;
  const serverMs = Date.parse(board.serverTime);
  const nowMinute = minuteOfDay(new Date(now), displayTimeZone());
  const sessionOf = (t: BoardTechnician): BoardSession | null => (t.busy ? (board.sessions.find((s) => s.id === t.busy!.sessionId) ?? null) : null);
  const prepOf = (t: BoardTechnician): PrepLook | null => {
    const s = sessionOf(t);
    return s && t.busy?.status === 'waiting' ? prepLook(s, board.rules, now, { ...alerts, arriveMinutes: board.arriveMinutes }) : null;
  };
  const white = (t: BoardTechnician) => isWhiteboard(t, serverMs, now, alerts.whiteboardHours);
  const listed = board.technicians.filter((t) => t.active && t.listed !== false);
  const preps = listed.map((t) => ({ t, p: prepOf(t) })).filter((x): x is { t: BoardTechnician; p: PrepLook } => x.p !== null);
  const shortage = board.shortage ?? [];
  const upcoming = upcomingOf(listed, nowMinute, alerts.upcomingShiftMinutes);
  return {
    alerts,
    serverMs,
    nowMinute,
    sessionOf,
    prepOf,
    white,
    preps,
    upcoming,
    whites: listed.filter(white),
    counts: {
      short: shortage.reduce((n, s) => n + s.short, 0),
      accept: preps.filter((x) => x.p.stage === 'accept' && x.p.tone !== 'over').length,
      late: preps.filter((x) => x.p.tone === 'over').length,
      white: listed.filter(white).length,
      upcoming: upcoming.length,
    } satisfies Record<BoardAlert, number>,
  };
}

/** 卡片上「20:00 下班」：今天的班 60 分钟内结束（提醒别派长钟） */
const offSoonText = (t: BoardTechnician, nowMinute: number) => {
  const end = t.shiftToday?.endMinute;
  if (end === undefined || t.state === 'off') return '';
  const left = minutesUntil(end, nowMinute);
  return left > 0 && left <= 60 ? `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')} 下班` : '';
};

const LANES: { key: BoardLane; name: string; note: string }[] = [
  { key: 'prep', name: '准备', note: '派了还没接、接了还没起钟的' },
  { key: 'wait', name: '等待', note: '按排位：「全部」写总排位，工种页签写本工种第几' },
  { key: 'serve', name: '服务', note: '先下钟的在前' },
  { key: 'off', name: '没当班', note: '休假、未上牌、停牌' },
];

export function ClockDeskKanban({
  board,
  list,
  offFound,
  kinds,
  kindTab,
  onKindTab,
  showOff,
  onShowOff,
  alert,
  onAlert,
  held,
  selId,
  onPick,
}: {
  board: ClockroomBoard;
  /** 搜索、工种页签筛过的技师 */
  list: BoardTechnician[];
  /** 当班的里一位都没搜到时，没当班的里搜到了谁（回车打开他） */
  offFound: string;
  kinds: string[];
  kindTab: string | null;
  onKindTab: (k: string | null) => void;
  showOff: boolean;
  onShowOff: (v: boolean) => void;
  alert: BoardAlert | null;
  onAlert: (a: BoardAlert | null) => void;
  /** 别处正在安排的技师（防并发 BK25） */
  held: (techId: number) => string | undefined;
  selId: number | null;
  onPick: (t: BoardTechnician) => void;
}) {
  // 倒计时每秒走（按门店系统的钟，前台电脑的钟不准也不影响）
  const now = useServerNow(board.serverTime, 1000);
  const f = boardFacts(board, now);
  const shortOf = new Map((board.shortage ?? []).map((s) => [s.kind, s]));
  const all = board.technicians.filter((t) => t.active && t.listed !== false);
  const onDuty = (k: string | null) => all.filter((t) => (k === null || inKind(t, k)) && laneOf(t) !== 'off').length;
  // 第 4 批：「全部」按总排位排，工种页签按本工种排位；暂离的照回来排第几（主工种）放在后面
  const waitPos = (t: BoardTechnician) => boardPositionOf(t, kindTab) ?? t.away?.position ?? 999;
  const lanes = LANES.filter((l) => l.key !== 'off' || showOff).map((l) => {
    let rows = list.filter((t) => laneOf(t) === l.key);
    if (l.key === 'wait')
      rows = [...rows].sort((a, b) => (a.state === 'rest' ? 1 : 0) - (b.state === 'rest' ? 1 : 0) || waitPos(a) - waitPos(b) || (a.state === 'rest' ? 1 : 0) - (b.state === 'rest' ? 1 : 0));
    if (l.key === 'serve') rows = [...rows].sort((a, b) => Date.parse(f.sessionOf(a)?.plannedEnd ?? '9999') - Date.parse(f.sessionOf(b)?.plannedEnd ?? '9999'));
    if (l.key === 'prep') rows = [...rows].sort((a, b) => (f.prepOf(a)?.left ?? 0) - (f.prepOf(b)?.left ?? 0));
    return { ...l, rows };
  });
  const prepCount = (stage: 'accept' | 'start' | 'over') =>
    lanes[0]!.rows.filter((t) => {
      const p = f.prepOf(t);
      return p && (stage === 'over' ? p.tone === 'over' : p.tone !== 'over' && (stage === 'accept' ? p.stage === 'accept' : p.stage !== 'accept'));
    }).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="clock-board">
      {/* 提醒条：点了右栏处理 */}
      <div className="grid shrink-0 grid-cols-5 gap-2 border-b border-line px-4 py-2" role="group" aria-label="提醒" data-testid="board-alerts">
        {(Object.keys(BOARD_ALERT_LABELS) as BoardAlert[]).map((a) => {
          const n = f.counts[a];
          const hot = n > 0 && (a === 'short' || a === 'late');
          return (
            <button
              key={a}
              type="button"
              onClick={() => onAlert(alert === a ? null : a)}
              aria-pressed={alert === a}
              className={cn(
                'tap relative flex min-w-0 flex-col rounded-[12px] border px-3 py-1.5 text-left',
                alert === a ? 'border-pine bg-pine-tint' : hot ? 'border-clay/50 bg-clay-soft/60' : n > 0 && a !== 'upcoming' ? 'border-ember/50 bg-ember-soft/50' : 'border-line bg-paper-2',
              )}
              data-testid={`board-alert-${a}`}
            >
              <span className="truncate text-[12px] font-semibold text-ink-2">{BOARD_ALERT_LABELS[a]}</span>
              <span className={cn('num text-[20px] leading-tight font-bold', hot ? 'text-clay' : n > 0 ? 'text-ink' : 'text-ink-4')}>
                {n}
                <span className="ml-1 text-[12px] font-semibold text-ink-3">{a === 'short' ? '单' : a === 'white' || a === 'upcoming' ? '人' : '位'}</span>
              </span>
            </button>
          );
        })}
      </div>
      {/* 工种页签：全部 + 每个工种，带在岗人数；缺人的挂红色「缺 n」 */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" role="tablist" aria-label="工种" data-testid="board-kinds">
        {[null, ...kinds].map((k) => {
          const s = k === null ? null : shortOf.get(k);
          const shortAll = k === null ? (board.shortage ?? []).reduce((n, x) => n + x.short, 0) : (s?.short ?? 0);
          return (
            <button
              key={k ?? '全部'}
              type="button"
              role="tab"
              aria-selected={kindTab === k}
              onClick={() => onKindTab(k)}
              className={cn(
                'flex h-9 items-center gap-1.5 rounded-full border px-3 text-[14px] font-semibold',
                kindTab === k ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong',
              )}
              data-testid={`board-kind-${k ?? 'all'}`}
            >
              {k ?? '全部'}
              <span className="num opacity-75">{onDuty(k)}</span>
              {shortAll > 0 && (
                <span className={cn('rounded-full px-1.5 text-[12px] font-bold', kindTab === k ? 'bg-paper text-clay' : 'bg-clay text-paper')} data-testid={`board-short-${k ?? 'all'}`}>
                  缺 {shortAll}
                </span>
              )}
            </button>
          );
        })}
        <label className="ml-auto flex h-9 items-center gap-2 text-[13px] font-semibold text-ink-2">
          <input type="checkbox" checked={showOff} onChange={(e) => onShowOff(e.target.checked)} className="size-4 accent-[var(--color-pine)]" data-testid="board-show-off" />
          显示没当班的
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 pb-4" data-testid="board-lanes">
        {offFound && (
          <p className="mt-3 text-[13px] font-semibold text-ink-2" data-testid="board-off-found">
            {offFound}
          </p>
        )}
        {lanes.map((l) => (
          <section key={l.key} className="mt-3" aria-label={l.name} data-testid={`board-lane-${l.key}`}>
            <h3 className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-bold text-ink">
              {l.name}
              <span className="num text-ink-3">{l.rows.length}</span>
              {l.key === 'prep' && l.rows.length > 0 && (
                <span className="text-[12px] font-normal text-ink-3">
                  待接单 {prepCount('accept')} · 待起钟 {prepCount('start')} · <span className={cn(prepCount('over') > 0 && 'font-semibold text-clay')}>超时 {prepCount('over')}</span>
                </span>
              )}
              <span className="text-[12px] font-normal text-ink-4">{l.note}</span>
            </h3>
            {l.rows.length === 0 ? (
              <p className="mt-1 text-[12.5px] text-ink-4">{l.key === 'prep' ? '没有派了还没上钟的' : l.key === 'serve' ? '没有人在钟上' : l.key === 'wait' ? '没有人在排位里' : '都在当班'}</p>
            ) : (
              <div className="mt-1.5 grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2">
                {l.rows.map((t) => (
                  <TechCard
                    key={t.id}
                    t={t}
                    lane={l.key}
                    board={board}
                    now={now}
                    facts={f}
                    held={held(t.id)}
                    picked={t.id === selId}
                    onPick={onPick}
                    kindTab={kindTab}
                    short={boardKindsOf(t).some((k) => (shortOf.get(k)?.short ?? 0) > 0)}
                  />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function TechCard({
  t,
  lane,
  board,
  now,
  facts,
  held,
  picked,
  onPick,
  kindTab,
  short,
}: {
  t: BoardTechnician;
  lane: BoardLane;
  board: ClockroomBoard;
  now: number;
  facts: ReturnType<typeof boardFacts>;
  held: string | undefined;
  picked: boolean;
  onPick: (t: BoardTechnician) => void;
  kindTab: string | null;
  short: boolean;
}) {
  const s = facts.sessionOf(t);
  const prep = lane === 'prep' ? facts.prepOf(t) : null;
  const serve = lane === 'serve' && s ? servingLook(s, now, board.rules.remindMinutes) : null;
  const white = facts.white(t);
  const r = roundsOf(t);
  const offSoon = offSoonText(t, facts.nowMinute);
  const awayMin = t.state === 'rest' && t.away?.since ? Math.max(0, Math.floor((now - Date.parse(t.away.since)) / 60_000)) : null;
  const room = s?.space ? spaceLabel(s.space.code, s.space.displayName) : null;
  const f = techFilterOf(t);
  // 第 4 批：「全部」是总排位，工种页签是本工种排位；暂离的写回来排第几（主工种队）
  const live = boardPositionOf(t, kindTab);
  const pos = live ?? (t.state === 'rest' ? (t.away?.position ?? null) : null);
  const posLabel = live !== null ? (kindTab ? `${kindTab}第 ${pos} 位` : `总第 ${pos} 位`) : `回来排${kindName(t.kind)}队第 ${pos} 位`;
  /** 这一页签的工种是他兼做的 */
  const secondary = kindTab !== null && kindTab !== kindName(t.kind);
  const extras = boardKindsOf(t).slice(1);
  let tone = 'border-line';
  let status = '';
  let statusTone = 'text-ink-2';
  if (prep) {
    tone = prep.tone === 'over' ? 'border-clay bg-clay-soft/50' : prep.tone === 'soon' ? 'border-ember bg-ember-soft/40' : 'border-line';
    status = `${PREP_STAGE_LABELS[prep.stage]} · ${prep.tone === 'over' ? `超时 ${clockText(prep.left)}` : `还剩 ${clockText(prep.left)}`}${room ? ` · ${room}` : ''}`;
    statusTone = prep.tone === 'over' ? 'text-clay font-semibold' : prep.tone === 'soon' ? 'text-ember-deep font-semibold' : 'text-ink-2';
  } else if (lane === 'serve' && serve) {
    const ending = !serve.over && serve.left <= ENDING_SOON_MINUTES * 60_000;
    tone = serve.over ? 'border-clay/60' : ending ? 'border-yuzu-deep/60' : 'border-line';
    status = `${serve.over ? '超时' : ending ? '即将结束 · 剩' : '剩'} ${serve.timer.replace('+', '')}${room ? ` · ${room}` : ''}`;
    statusTone = serve.over ? 'text-clay font-semibold' : ending ? 'text-yuzu-deep font-semibold' : 'text-lake';
  } else if (f === 'rest') {
    const long = awayMin !== null && awayMin > facts.alerts.awayWarnMinutes;
    tone = long ? 'border-ember/60 bg-paper-2' : 'border-line bg-paper-2';
    status = `暂离${t.away?.reason ? `（${t.away.reason}）` : ''}${awayMin !== null ? ` ${awayMin} 分钟` : ''}`;
    statusTone = long ? 'text-ember-deep font-semibold' : 'text-ink-3';
  } else if (f === 'idle') {
    tone = t.booking ? 'border-lake/50' : 'border-pine/40';
    status = t.booking ? `预约 ${formatTime(t.booking.startsAt)}${t.booking.locked ? '（已锁定）' : ''}` : '空闲';
    statusTone = t.booking ? 'text-lake font-semibold' : 'text-pine font-semibold';
  } else {
    tone = 'border-line bg-paper-2';
    status = t.suspendedAt ? `停牌：${t.suspendedReason ?? '没写原因'}` : f === 'leave' ? '休假' : t.restToday ? '今天排休' : '未上牌';
    statusTone = t.suspendedAt ? 'text-clay' : 'text-ink-3';
  }
  const bar = prep
    ? { w: prep.progress, c: prep.tone === 'over' ? 'bg-clay' : prep.tone === 'soon' ? 'bg-ember' : 'bg-pine' }
    : serve
      ? { w: serve.progress, c: serve.over ? 'bg-clay' : 'bg-lake' }
      : null;
  return (
    <button
      type="button"
      onClick={() => onPick(t)}
      aria-pressed={picked}
      className={cn(
        'tap relative flex w-full flex-col overflow-hidden rounded-[12px] border bg-card px-3 pt-2 pb-2.5 text-left',
        tone,
        picked && 'outline outline-2 -outline-offset-1 outline-yuzu',
        t.startOverdue && 'border-clay',
      )}
      data-testid={`board-card-${t.id}`}
      data-lane={lane}
    >
      <span className="flex items-baseline gap-1.5">
        <span className={cn('num text-[22px] leading-none font-bold', t.startOverdue && 'text-clay')}>{t.techNo}</span>
        <span className="min-w-0 flex-1 truncate text-[14px] font-bold">{t.name}</span>
        {pos !== null && lane === 'wait' && (
          <span className={cn('num text-[13px] font-bold', t.state === 'rest' ? 'text-ink-4' : 'text-ink-2')} title={posLabel} data-testid={`board-pos-${t.id}`}>
            {live !== null && !kindTab ? '总' : ''}#{pos}
          </span>
        )}
      </span>
      <span className="mt-1 flex flex-wrap items-center gap-1 text-[12px]">
        <span className="text-ink-3">{kindName(t.kind)}</span>
        {/* 第 4 批：兼做的工种带「兼」字；在兼做的那个工种页签里标出来 */}
        {extras.map((k) => (
          <span key={k} className={cn('rounded px-1', secondary && k === kindTab ? 'bg-lake-soft font-bold text-lake' : 'bg-paper-2 text-ink-2')} data-testid={`board-extra-${t.id}-${k}`}>
            兼{k}
          </span>
        ))}
        {/* 今日轮数小点：一钟一个，点钟、call 钟的湖蓝 */}
        <span className="flex items-center gap-0.5" aria-label={`今天 ${r.total} 轮，点钟或 call 钟 ${r.picked} 轮`} data-testid={`board-rounds-${t.id}`}>
          {(t.rounds ?? []).slice(0, 8).map((x, i) => (
            <span key={i} className={cn('size-2 rounded-full', x.callType === 'rotation' ? 'bg-ink-3' : 'bg-lake')} />
          ))}
          {r.total > 8 && <span className="num text-ink-3">+{r.total - 8}</span>}
          {r.total === 0 && <span className="text-ink-4">0 轮</span>}
        </span>
        {white && (
          <span className="rounded bg-yuzu-soft px-1 font-bold text-yuzu-deep" data-testid={`board-white-${t.id}`}>
            白板
          </span>
        )}
        {short && lane === 'wait' && f === 'idle' && <span className="rounded bg-pine-tint px-1 font-semibold text-pine">可派</span>}
        {offSoon && <span className="rounded bg-paper-3 px-1 font-semibold text-ink-2">{offSoon}</span>}
      </span>
      <HeldMark text={held} testId={`board-held-${t.id}`} />
      <span className={cn('mt-1 truncate text-[12.5px]', statusTone)} data-testid={`board-status-${t.id}`}>
        {status}
      </span>
      {bar && (
        <span className="absolute inset-x-0 bottom-0 block h-1 bg-paper-3" aria-hidden>
          <span className={cn('block h-full', bar.c)} style={{ width: `${bar.w * 100}%` }} />
        </span>
      )}
    </button>
  );
}

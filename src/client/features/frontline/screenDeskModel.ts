// 大屏新版（ScreenDeskPage）的纯逻辑：三块屏、播报记录后面「到没到」、休息区屏顶上的最新叫号、轮播的筛选与分列、
// 导览换层、输入框里敲的是什么（技师号、音量、秒数、楼层、筛选），以及这台电脑记住的几样（看哪块屏、轮播间隔、看法）。
// 不依赖 React，单元用例 tests/frontline-screens.test.ts。
import type { BoardSession, BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { prepText, TECH_FILTER_LABELS } from '@shared/clockroom';
import type { GuideFloor } from '@shared/guide';
import { toHalfWidth } from '@shared/halfwidth';
import type { ClockCall } from '@shared/technician-admin';
import {
  NO_AREA,
  TECH_BOARD_DEFAULT_INTERVAL,
  TECH_BOARD_INTERVALS,
  TECH_BOARD_STATUSES,
  type TechBoardMode,
  type TechBoardSession,
  type TechBoardStatus,
  type TechBoardTech,
  type TechBoardView,
} from '@shared/tech-board';

// ───────────── 三块屏 ─────────────

export type ScreenId = 'call' | 'rest' | 'guide';
export const SCREEN_IDS: readonly ScreenId[] = ['call', 'rest', 'guide'];
export const SCREEN_META: Record<ScreenId, { name: string; where: string }> = {
  call: { name: '上钟播报', where: '前台电脑音箱' },
  rest: { name: '上钟轮播', where: '技师休息区电视' },
  guide: { name: '对客导览', where: '大堂导览屏' },
};

/** 叫了多少分钟还没到房就标红（店主 TC-35、TC-24：超过 5 分钟变红） */
export const LATE_MINUTES = 5;

const SCREEN_STORE = 'yuzu.frontline.screens.screen';
const MODE_STORE = 'yuzu.frontline.screens.mode';
/** 轮播间隔与旧版上钟轮播同一个键（这台电脑记住；换过来照旧，不要改名） */
const INTERVAL_STORE = 'yuzu.techBoard.interval';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 存不了就只在这次打开时有效 */
  }
}

export const loadScreen = (): ScreenId => {
  const v = read(SCREEN_STORE);
  return v === 'rest' || v === 'guide' ? v : 'call';
};
export const saveScreen = (s: ScreenId) => write(SCREEN_STORE, s);
export const loadMode = (): TechBoardMode => (read(MODE_STORE) === 'area' ? 'area' : 'item');
export const saveMode = (m: TechBoardMode) => write(MODE_STORE, m);
export function loadInterval(): number {
  const n = Number(read(INTERVAL_STORE));
  return (TECH_BOARD_INTERVALS as readonly number[]).includes(n) ? n : TECH_BOARD_DEFAULT_INTERVAL;
}
export const saveInterval = (n: number) => write(INTERVAL_STORE, String(n));
/** 下一档翻页间隔（5 → 8 → 10 → 15 → 5） */
export const nextInterval = (n: number) => TECH_BOARD_INTERVALS[(TECH_BOARD_INTERVALS.indexOf(n as (typeof TECH_BOARD_INTERVALS)[number]) + 1) % TECH_BOARD_INTERVALS.length]!;

/** 看得到的屏里，从 cur 往后（往前）挪一块 */
export function stepScreen(list: readonly ScreenId[], cur: ScreenId, delta: number): ScreenId {
  if (!list.length) return cur;
  const i = Math.max(0, list.indexOf(cur));
  return list[(i + delta + list.length) % list.length]!;
}

// ───────────── 时间 ─────────────

export const minutesSince = (at: string, now: number) => Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000));
export const durationText = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分钟`);

// ───────────── 播报 ─────────────

export type Tone = 'ok' | 'warn' | 'bad' | 'off';

/** 这一次叫号叫的那张钟单还在不在看板上、是什么样 */
export const sessionOfCall = (board: ClockroomBoard, c: ClockCall): BoardSession | null => (c.sessionId ? (board.sessions.find((s) => s.id === c.sessionId) ?? null) : null);

/**
 * 这张钟单第一次叫号（「已叫几分钟」从这一次算）：只认派钟时的自动叫号；看板只带最近 10 分钟（至多 30 条）的叫号，
 * 自动叫号滚出去以后剩下的手动重叫不能当成第一次（12:00 派钟、12:12 重叫，应是已叫 12 分钟，Codex 审查 849d2e8），这时从派钟时刻算
 */
export function firstCalledAt(board: ClockroomBoard, s: BoardSession): string {
  let hit: ClockCall | null = null;
  for (const c of board.calls) if (c.sessionId === s.id && c.kind === 'dispatch' && (!hit || c.id < hit.id)) hit = c;
  return hit && new Date(hit.at).getTime() >= new Date(s.createdAt).getTime() ? hit.at : s.createdAt;
}

/**
 * 播报记录每条后面写什么（店主 TC-24）：派了钟还没到的「还没到，已叫 n 分钟」（超过 5 分钟标红）；到了房的「已到房，用了 n 分钟」；
 * 没到房就结束的（退钟、取消）写「钟已结束」；不带钟单的（手动叫号没选钟）不写。
 * 8.3.44 起服务端每条叫号带钟单现在的状态与到房时刻（sessionStatus、arrivedAt），钟单下了以后也写得出用了几分钟；
 * 升级前的服务端没有这两项，照旧按看板里还在的钟单算
 */
export function callArrival(board: ClockroomBoard, c: ClockCall, now: number): { text: string; tone: Tone; late: boolean } | null {
  if (!c.sessionId) return null;
  const s = sessionOfCall(board, c);
  const status = c.sessionStatus ?? s?.status ?? null;
  if (status === 'waiting') {
    // 12.08 第 2 批：泡池准备期派的写「准备中 · 还剩 n 分钟」，过了准备截止标红
    const prep = s ? prepText(s, now) : null;
    if (prep) {
      const over = now > Date.parse(s!.prepUntil!);
      return { text: prep, tone: over ? 'bad' : 'warn', late: over };
    }
    const m = minutesSince(s ? firstCalledAt(board, s) : c.at, now);
    const late = m >= LATE_MINUTES;
    return { text: `还没到，已叫 ${m} 分钟`, tone: late ? 'bad' : 'warn', late };
  }
  const arrived = c.arrivedAt ?? (s?.status === 'serving' ? s.startedAt : null);
  if (arrived) {
    const used = Math.round((new Date(arrived).getTime() - new Date(c.at).getTime()) / 60_000);
    return used >= 0 ? { text: `已到房，用了 ${used} 分钟`, tone: 'ok', late: false } : { text: '已在钟上', tone: 'ok', late: false };
  }
  if (status === 'serving') return { text: '已上钟', tone: 'ok', late: false };
  return { text: '钟已结束', tone: 'off', late: false };
}

/** 叫了还没到的钟单（派了钟、技师还没到房），叫得最早的在前 */
export function waitingSessions(board: ClockroomBoard): BoardSession[] {
  return board.sessions.filter((s) => s.status === 'waiting').sort((a, b) => new Date(firstCalledAt(board, a)).getTime() - new Date(firstCalledAt(board, b)).getTime() || a.id - b.id);
}

/**
 * 休息区屏顶上那一行大字（店主 TC-35）：最新的一次叫号（重叫也算），叫的那张钟单还没到房才放；都到了写「现在没有叫号」
 */
export function latestWaitingCall(board: ClockroomBoard): { call: ClockCall; session: BoardSession; recalled: boolean } | null {
  for (let i = board.calls.length - 1; i >= 0; i--) {
    const c = board.calls[i]!;
    const s = sessionOfCall(board, c);
    if (s?.status === 'waiting') return { call: c, session: s, recalled: board.calls.some((x) => x.sessionId === s.id && x.id !== c.id) };
  }
  return null;
}

/** 休息区屏顶上那一行要写的 */
export interface TopCall {
  text: string;
  itemName: string;
  tagCode: string;
  firstCalledAt: string;
  recalled: boolean;
}

/**
 * 顶上那一行（8.3.44 起 /api/tech-board 带 latestCall，只有「上钟轮播」权限的岗位也有）：服务端给了就用它；
 * 升级前的服务端没有这一项时照旧从排位里算（latestWaitingCall），读不到排位为 undefined（页面写「暂未开放」）
 */
export function topCall(view: TechBoardView | null, clock: ClockroomBoard | null): TopCall | null | undefined {
  if (view && 'latestCall' in view) {
    const l = view.latestCall;
    return l ? { text: l.text, itemName: l.itemName, tagCode: l.tagCode, firstCalledAt: l.firstCalledAt, recalled: l.recalled } : null;
  }
  if (!clock) return undefined;
  const l = latestWaitingCall(clock);
  return l ? { text: l.call.text, itemName: l.session.itemName, tagCode: l.session.tagCode, firstCalledAt: firstCalledAt(clock, l.session), recalled: l.recalled } : null;
}

/** 轮播格子里待上钟的叫了几分钟：8.3.44 起钟单带第一次叫号的时刻（calledAt）；升级前的服务端没有，读得到排位的按排位算，都没有为 null */
export function boardWaitMinutes(s: TechBoardSession, clock: ClockroomBoard | null, now: number): number | null {
  if (s.calledAt) return minutesSince(s.calledAt, now);
  const b = clock?.sessions.find((x) => x.id === s.id);
  return b && clock ? minutesSince(firstCalledAt(clock, b), now) : null;
}

/** 输入框里认技师号（大小写、全角都行，D3 也认 D03） */
export function findTech(techs: readonly BoardTechnician[], raw: string): BoardTechnician | null {
  const v = toHalfWidth(raw).trim().replace(/^#/, '').replace(/号$/, '').toUpperCase();
  if (!v) return null;
  const exact = techs.find((t) => t.techNo.toUpperCase() === v);
  if (exact) return exact;
  const m = /^([A-Z]*)0*(\d+)$/.exec(v);
  if (!m) return null;
  return (
    techs.find((t) => {
      const n = /^([A-Z]*)0*(\d+)$/.exec(t.techNo.toUpperCase());
      return !!n && n[1] === m[1] && n[2] === m[2];
    }) ?? null
  );
}

/** 输入框里的音量：0–100 的整数（也认「音量 80」） */
export function parseVolume(raw: string): number | null {
  const v = toHalfWidth(raw)
    .trim()
    .replace(/^音量\s*/, '');
  if (!/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n <= 100 ? n : null;
}

/** 一串像卡号（8 位以上的字母数字）：这一页没有敲手牌号的地方，刷卡不读 */
export const looksLikeCard = (raw: string) => /^[0-9A-Za-z]{8,}$/.test(toHalfWidth(raw).trim());

// ───────────── 轮播（休息区电视） ─────────────

export type BoardFilters = { kind: string; item: string; area: string; status: TechBoardStatus | '' };
export const NO_FILTERS: BoardFilters = { kind: '', item: '', area: '', status: '' };
export const filtersOn = (f: BoardFilters) => !!(f.kind || f.item || f.area || f.status);
export function filterText(f: BoardFilters): string {
  return [f.kind && `类型 ${f.kind}`, f.item && `项目 ${f.item}`, f.area && `区域 ${f.area}`, f.status && `状态 ${TECH_FILTER_LABELS[f.status]}`].filter(Boolean).join(' + ');
}

/** 输状态的几种说法 */
const STATUS_WORDS: Record<string, TechBoardStatus> = {
  空闲: 'idle',
  上钟: 'serving',
  在钟: 'serving',
  上钟中: 'serving',
  待中: 'waiting',
  待上钟: 'waiting',
  已派待上: 'waiting',
  叫号中: 'waiting',
  暂离: 'rest',
  停牌: 'suspended',
};
const squash = (s: string) => toHalfWidth(s).replace(/\s+/g, '').toUpperCase();

/** 输入框里认筛选：类型、项目、区域、状态（对得上一样就加一样）；「全部」「重置」是清掉 */
export function matchFilter(view: TechBoardView, raw: string): Partial<BoardFilters> | 'reset' | null {
  const v = squash(raw);
  if (!v) return null;
  if (v === '全部' || v === '重置') return 'reset';
  const kind = view.kinds.find((k) => squash(k) === v);
  if (kind) return { kind };
  const status = STATUS_WORDS[v] ?? TECH_BOARD_STATUSES.find((s) => squash(TECH_FILTER_LABELS[s]) === v);
  if (status) return { status };
  const item = view.items.find((k) => squash(k) === v);
  if (item) return { item };
  const area = view.areas.find((k) => squash(k) === v);
  if (area) return { area };
  return null;
}

/** 下一个（类型、状态轮着筛：全部 → 第一个 → … → 全部） */
export function cycleValue<T extends string>(list: readonly T[], cur: T | ''): T | '' {
  const all: (T | '')[] = ['', ...list];
  return all[(all.indexOf(cur) + 1) % all.length]!;
}

export interface BoardColumn {
  name: string;
  techs: number;
  serving: number;
}
export interface BoardShape {
  techs: TechBoardTech[];
  columns: BoardColumn[];
  cellOf: (techId: number, col: string) => TechBoardSession[];
  serving: number;
}

/** 照旧版上钟轮播（TechBoardPage，8.3.55 删了）：左边排钟顺序，右边一个项目（或区域）一列；筛选可以叠加 */
export function shapeBoard(d: TechBoardView, f: BoardFilters, mode: TechBoardMode): BoardShape {
  const sessionMatches = (s: TechBoardSession) => (!f.item || s.itemName === f.item) && (!f.area || (s.area ?? NO_AREA) === f.area);
  const sessions = d.sessions.filter(sessionMatches);
  const narrowed = !!f.item || !!f.area;
  const techs = d.techs.filter((t) => (!f.kind || t.kind === f.kind) && (!f.status || t.status === f.status) && (!narrowed || sessions.some((s) => s.technicianId === t.id)));
  const keyOf = (s: TechBoardSession) => (mode === 'item' ? s.itemName : (s.area ?? NO_AREA));
  const shown = new Set(techs.map((t) => t.id));
  const counts = new Map<string, { ids: Set<number>; serving: number }>();
  for (const s of sessions) {
    if (!shown.has(s.technicianId)) continue;
    const k = keyOf(s);
    const c = counts.get(k) ?? { ids: new Set<number>(), serving: 0 };
    c.ids.add(s.technicianId);
    if (s.status === 'serving') c.serving++;
    counts.set(k, c);
  }
  // 列：在钟人多的在前，一样多的按名字；没有钟的项目、区域不出列
  const columns = [...counts.entries()].sort((a, b) => b[1].ids.size - a[1].ids.size || a[0].localeCompare(b[0], 'zh-CN')).map(([name, c]) => ({ name, techs: c.ids.size, serving: c.serving }));
  return {
    techs,
    columns,
    cellOf: (techId, col) => sessions.filter((s) => s.technicianId === techId && keyOf(s) === col),
    serving: new Set(sessions.filter((s) => s.status === 'serving' && shown.has(s.technicianId)).map((s) => s.technicianId)).size,
  };
}

/** 「在岗 10 位」，有筛选时「在岗 10 位 · 筛出 3 位」 */
export const onDutyText = (all: number, shown: number, filtered: boolean) => (filtered ? `在岗 ${all} 位 · 筛出 ${shown} 位` : `在岗 ${all} 位`);

// ───────────── 导览 ─────────────

/** 楼层按编码排（L1、L2、L3……），同旧版导览 */
export const sortFloors = (floors: readonly GuideFloor[]) => [...floors].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));

const CN_DIGITS = '零一二三四五六七八九';
/** 输入框里认楼层：L2、2F、2、二层、二楼、或底图上写的楼层名；对不上为 -1 */
export function findFloor(floors: readonly GuideFloor[], raw: string): number {
  const v = toHalfWidth(raw).trim().toUpperCase();
  if (!v) return -1;
  const num = (() => {
    const m = /^L?(\d{1,2})F?$/.exec(v) ?? /^(\d{1,2})(层|楼)$/.exec(v);
    if (m) return Number(m[1]);
    const c = /^([一二三四五六七八九])(层|楼)?$/.exec(v);
    return c ? CN_DIGITS.indexOf(c[1]!) : null;
  })();
  return floors.findIndex((f) => {
    const floorCode = f.code.toUpperCase();
    if (floorCode === v || (f.title && f.title.trim() === raw.trim())) return true;
    if (num === null) return false;
    const m = /(\d{1,2})/.exec(floorCode);
    return !!m && Number(m[1]) === num;
  });
}

/** 每层停几秒（5–300 的整数，同后台「对客导览」设置） */
export function parseSeconds(raw: string, min: number, max: number): number | null {
  const v = toHalfWidth(raw).trim().replace(/秒$/, '');
  if (!/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

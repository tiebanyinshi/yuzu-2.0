/**
 * 客诉台账新版（ComplaintDeskPage）的纯逻辑：营业日范围、自选起止、状态字眼、超时、输入框筛、认牌号、刷卡时提示的话。
 * 不依赖 React 与 DOM，单元用例 tests/frontline-complaints.test.ts。
 */
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import type { ComplaintRow, ComplaintStatus } from '@shared/frontdesk-v8223';
import { toHalfWidth } from '@shared/halfwidth';

/** 客诉多久没处理标红（需求方 2026-12-01 第 2 条选 A：30 分钟；写死在前端，做成后台可设要主线） */
export const LATE_MINUTES = 30;
/** 「刚刚」那一条在列表里标「刚刚」多久 */
export const JUST_MS = 2 * 60_000;
/** 内容、处理结果的字数（服务端备注最多 200 字；这一页要求至少 2 个字，同快记） */
export const NOTE_MIN = 2;
export const NOTE_MAX = 200;
/** 一次最多查几天（服务端 checkDateRange） */
export const MAX_RANGE_DAYS = 366;

// ───────────── 营业日范围 ─────────────

export type RangeKey = 'today' | '7' | '30' | 'custom';
export const RANGE_PRESETS: readonly Exclude<RangeKey, 'custom'>[] = ['today', '7', '30'];
export const RANGE_LABELS: Record<Exclude<RangeKey, 'custom'>, string> = { today: '今天', '7': '近 7 天', '30': '近 30 天' };
export const STATUS_ORDER: readonly ComplaintStatus[] = ['open', 'resolved', 'all'];

const DAY_MS = 86_400_000;
const toMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 某天往前 n 天（YYYY-MM-DD） */
export const daysBefore = (date: string, n: number) => fromMs(toMs(date) - n * DAY_MS);
/** 两天之间差几天（b - a） */
export const daysBetween = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / DAY_MS);

/** 预设范围的起止（今天 / 近 7 天 / 近 30 天，都到今天为止） */
export function presetRange(key: Exclude<RangeKey, 'custom'>, today: string): { from: string; to: string } {
  return { from: key === 'today' ? today : daysBefore(today, key === '7' ? 6 : 29), to: today };
}

/** 「11-01」「2026-11-01」「11/1」「11.1」都认；没写年份的，比今天晚就算去年。认不出返回 null */
export function parseDay(raw: string, today: string): string | null {
  const m = /^(?:(\d{4})[-/.])?(\d{1,2})[-/.](\d{1,2})$/.exec(raw.trim());
  if (!m) return null;
  const mo = Number(m[2]);
  const da = Number(m[3]);
  if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
  let y = m[1] ? Number(m[1]) : Number(today.slice(0, 4));
  const make = (year: number) => `${String(year).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
  let d = make(y);
  if (Number.isNaN(toMs(d)) || fromMs(toMs(d)) !== d) return null;
  if (!m[1] && d > today) {
    y -= 1;
    d = make(y);
    if (fromMs(toMs(d)) !== d) return null;
  }
  return d;
}

/**
 * 自选起止：「11-01 11-30」「11-01 到 11-30」，只写一个就是那一天。
 * 返回起止，或给店员看的一句话（看不懂、开始晚于结束、晚于今天、超过 366 天）
 */
export function parseRange(raw: string, today: string): { from: string; to: string } | { error: string } {
  const parts = toHalfWidth(raw)
    .trim()
    .split(/\s+|到|至|~|–|—/)
    .filter(Boolean);
  if (!parts.length || parts.length > 2) return { error: '写一个或两个营业日，例如 11-01 11-30' };
  const from = parseDay(parts[0]!, today);
  const to = parts.length > 1 ? parseDay(parts[1]!, today) : from;
  if (!from || !to) return { error: '日期看不懂，写成 11-01 这样' };
  if (from > to) return { error: '开始日期不能晚于结束日期' };
  if (to > today) return { error: `结束日期不能晚于今天（${today.slice(5)}）` };
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return { error: `一次最多查 ${MAX_RANGE_DAYS} 天` };
  return { from, to };
}

/** 范围写成一句：「今天」「11-25 到 12-01」「11-30」；不在今年的带上年份（「2025-01-01」） */
export function rangeText(range: { from: string; to: string }, today: string): string {
  const day = (d: string) => (d === today ? '今天' : d.slice(0, 4) === today.slice(0, 4) ? d.slice(5) : d);
  if (range.from === range.to) return day(range.to);
  return `${day(range.from)} 到 ${day(range.to)}`;
}

/** 空表那一句：「今天没有没处理的」「营业日 2025-01-01 没有已处理的」 */
export function emptyText(range: { from: string; to: string }, today: string, status: ComplaintStatus): string {
  const r = rangeText(range, today);
  const what = status === 'open' ? '没处理的' : status === 'resolved' ? '已处理的' : '登记过的';
  return `${r === '今天' ? '今天' : `营业日 ${r} `}没有${what}；按 F2 登记`;
}

// ───────────── 一条的类型、状态 ─────────────

/** 客诉类（要人去处理、计时）还是关照类（大家注意就行）：标签里带「客诉」「投诉」的算客诉，别的（特殊关照……）算关照 */
export const isComplaintTag = (tag: string) => /客诉|投诉/.test(tag);

export const isOpen = (r: Pick<ComplaintRow, 'resolved' | 'removed'>) => !r.resolved && !r.removed;

/** 登记了几分钟 */
export const ageMinutes = (r: Pick<ComplaintRow, 'createdAt'>, nowMs: number) => Math.max(0, Math.floor((nowMs - Date.parse(r.createdAt)) / 60_000));

/** 客诉没处理、超过 30 分钟：超了几分钟；不算超时为 null */
export function lateBy(r: Pick<ComplaintRow, 'tag' | 'createdAt' | 'resolved' | 'removed'>, nowMs: number): number | null {
  if (!isComplaintTag(r.tag) || !isOpen(r)) return null;
  const over = ageMinutes(r, nowMs) - LATE_MINUTES;
  return over > 0 ? over : null;
}

export const lateText = (over: number) => (over >= 120 ? `超时 ${Math.floor(over / 60)} 小时没处理` : `超时 ${over} 分钟没处理`);

export type StatusTone = 'neutral' | 'pine' | 'clay' | 'yuzu' | 'lake';

/** 状态那一格（需求方第 8 条选 A：客诉叫「待处理」、特殊关照叫「已知悉」） */
export function statusOf(r: Pick<ComplaintRow, 'tag' | 'createdAt' | 'resolved' | 'removed'>, nowMs: number): { text: string; tone: StatusTone; late: boolean } {
  if (r.removed) return { text: '已撤下', tone: 'neutral', late: false };
  if (r.resolved) return { text: '已处理', tone: 'pine', late: false };
  const over = lateBy(r, nowMs);
  if (over !== null) return { text: lateText(over), tone: 'clay', late: true };
  return isComplaintTag(r.tag) ? { text: '待处理', tone: 'yuzu', late: false } : { text: '已知悉', tone: 'lake', late: false };
}

/** 统计：客诉待处理、超时、关照没标 */
export function ledgerStats(rows: readonly ComplaintRow[], nowMs: number) {
  const open = rows.filter(isOpen);
  return {
    waiting: open.filter((r) => isComplaintTag(r.tag)).length,
    late: open.filter((r) => lateBy(r, nowMs) !== null).length,
    care: open.filter((r) => !isComplaintTag(r.tag)).length,
  };
}

/** 某一刻在门店时区是哪一天（YYYY-MM-DD） */
export const dayIn = (at: string | number, timeZone: string) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(new Date(at));

/**
 * 时间那一格：登记的那一刻（按 createdAt 的日子，不按来访的营业日：过夜的客人今天记的照样只写几点）。
 * 今天的只写几点，昨天写「昨天」，更早的写月-日，不在今年的带年份
 */
export function whenText(r: Pick<ComplaintRow, 'createdAt'>, time: string, timeZone: string, nowMs: number): string {
  const day = dayIn(r.createdAt, timeZone);
  const now = dayIn(nowMs, timeZone);
  if (day === now) return time;
  if (day === daysBefore(now, 1)) return `昨天 ${time}`;
  return `${day.slice(0, 4) === now.slice(0, 4) ? day.slice(5) : day} ${time}`;
}

// ───────────── 输入框筛 ─────────────

/** 输入框里敲的字筛：手牌、类型、内容、客人、登记的人；不分大小写、全角半角 */
export function filterRows<T extends Pick<ComplaintRow, 'tagCode' | 'tag' | 'note' | 'guest' | 'createdByName' | 'storeName'>>(rows: readonly T[], raw: string): T[] {
  const q = toHalfWidth(raw).trim().toUpperCase();
  if (!q) return [...rows];
  return rows.filter((r) => `${r.tagCode} ${r.tag} ${r.note} ${r.guest} ${r.createdByName} ${r.storeName}`.toUpperCase().includes(q));
}

// ───────────── 打印（F9） ─────────────

/**
 * 打印页的地址（前台体验 10，店主 2026-12-15）：原来只带范围、状态，台账上按标签筛出 1 条，打出来却是全部标签的 2 条。
 * 现在带上标签和输入框里搜的字，打的就是台账上列着的这几条；都不带时地址和原来一样
 */
export function complaintsPrintUrl(o: { from: string; to: string; status: ComplaintStatus; tag?: string; q?: string }): string {
  const sp = new URLSearchParams();
  if (o.tag) sp.set('tag', o.tag);
  if (o.q?.trim()) sp.set('q', o.q.trim());
  sp.set('auto', '1');
  return `/print/complaints/${o.from}/${o.to}/${o.status}?${sp.toString()}`;
}

/** 现在是按什么筛的：「标签「客诉」」「搜「8061」」「标签「客诉」、搜「8061」」；没筛为空 */
export const narrowText = (tag: string, q: string) => [tag ? `标签「${tag}」` : '', q.trim() ? `搜「${q.trim()}」` : ''].filter(Boolean).join('、');

// ───────────── 认牌号（登记那一问） ─────────────

/**
 * 敲进来的牌号：完整的（A8061、小写、全角都行）直接用；只敲数字的（8061）按在店和今天来过的牌里数字对得上的那一张认，
 * 对上不止一张或一张都没有返回 { ambiguous } / null
 */
export function resolveTagInput(raw: string, known: readonly string[]): { code: string } | { ambiguous: string[] } | null {
  const t = normalizeTagCode(raw);
  if (!t) return null;
  if (/^\d{1,5}$/.test(t)) {
    const hits = [...new Set(known.filter((c) => c.replace(/[^0-9]/g, '') === t || c.replace(/[^0-9]/g, '').replace(/^0+/, '') === t.replace(/^0+/, '')))];
    if (hits.length === 1) return { code: hits[0]! };
    if (hits.length > 1) return { ambiguous: hits.sort() };
    return null;
  }
  return TAG_CODE_PATTERN.test(t) ? { code: t } : null;
}

/** 内容、处理结果不收读卡器打进来的；问的不是手牌（类型、内容、处理结果、选来访、日期、待确认）时滴卡不读 */
export { looksLikeScan, swipePaused as complaintSwipePaused } from './deskTagText';

// ───────────── 谁能做什么 ─────────────

/**
 * 需求方 2026-12-01 第 1 条选 B：前台都能看、能登记，处理仍要值班经理及以上。现在柚子一个「客诉台账」权限（frontdesk.complaints，
 * 店主、店总、值班经理）同时管看、处理、打印；主线拆出「看客诉台账」的权限以前，看、打印照旧要它（接口清单第 1 项）。
 * 登记用的是前台备注的接口（发卡台、收银台的快记同一个）：要「查看在店手牌」+「前台接待」或「前台结账」。
 */
export function complaintAccess(can: (p: 'frontdesk.complaints' | 'frontdesk.read' | 'frontdesk.operate' | 'frontdesk.checkout') => boolean) {
  const handle = can('frontdesk.complaints');
  // 主线补了「看客诉台账」的权限以后，这里改成 can(新权限) || handle：前台就能看台账、打印
  const see = handle;
  const register = can('frontdesk.read') && (can('frontdesk.operate') || can('frontdesk.checkout'));
  return { see, handle, print: see, register, enter: see || register };
}

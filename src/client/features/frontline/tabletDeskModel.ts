/**
 * 前端线第三波：平板点餐与上菜新版的纯逻辑（不依赖 React），页面在 TabletDeskPage.tsx。
 *   · 每桌还差几道：把厨房出品单（GET /api/kitchen）按「送到哪」归成一行——桌台的菜按桌号（tableName），
 *     平板、小程序扫桌上的码点的菜按送到的桌（deliverTo），送到客房的按房号，其余（送到客人手里）按手牌；
 *     桌台看板（GET /api/dining/tables）上开着的桌另外补进来（有人数、区）；
 *   · 「卡住了」（需求方 3 A：按每一步的时限）：能用现成数据算的就算——待做、制作中按柚子的「下单 N 分钟没出餐」（餐饮规则 warnMinutes），
 *     出餐以后没上按出餐时刻算（时限先照 demo 的 5 分钟）；每个档口各自的标准出品时长、各步时限的设置要主线补（docs/FRONTLINE_TABLET_API.md）；
 *   · 底部输入框敲的是桌号、房号、手牌，还是「桌号 手牌 手牌」（平板开台）。
 */
import { kitchenElapsed, type KitchenItem, type TablesBoard } from '@shared/dining';
import { mealPeriodAt, mealPeriodRange, MEAL_PERIOD_LABELS, type MealPeriod } from '@shared/dining-meals';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { swipePaused } from './deskTagText';

/** 出餐以后多少分钟还没上算卡住（demo 的数；后台设置要主线补） */
export const SERVE_LIMIT_MIN = 5;
/** 「刚刚」那一行标多久 */
export const JUST_MS = 2 * 60_000;

export type RowKind = 'table' | 'room' | 'tag';

/** 卡住的一道菜：卡在哪一步、为什么 */
export interface Stuck {
  item: KitchenItem;
  /** 卡了几分钟（排序用） */
  minutes: number;
  text: string;
}

/** 「每桌还差几道」的一行 */
export interface DeskRow {
  /** 't:A01' 桌、'r:301' 房、'g:A8062' 手牌 */
  key: string;
  kind: RowKind;
  /** 桌号（A01）、「房 301」、「手牌 A8062」 */
  label: string;
  area: string;
  /** 桌台开着的那一桌的人数（平板、手牌点的菜不知道人数：null） */
  guests: number | null;
  /** 桌台开着的那一次（退菜查明细用）；没有为 null */
  sessionId: number | null;
  openedAt: string | null;
  /** 今天这一行的菜（看板给的：没上的，和今天上过、退过的最近一些） */
  items: KitchenItem[];
  /** 还没上的：待做、制作中、已出餐（不含已上菜、已退） */
  open: KitchenItem[];
  /** 等叫的（还没起菜） */
  hold: KitchenItem[];
  /** 出餐了还没上齐的：能划菜 */
  ready: KitchenItem[];
  stuck: Stuck[];
  /** 点过菜的手牌 */
  tags: string[];
  /** 已结账离店的手牌（出品单 visitClosed） */
  closedTags: string[];
  /** 桌台开的台已经结了账、还有没上的（桌子还没清） */
  paid: boolean;
  /** 整单备注（下单时写的） */
  notes: string[];
  tone: 'bad' | 'warn' | 'busy' | 'ok';
  /** 搜索用：桌号、区、手牌，小写 */
  search: string;
}

/** 送到客房的「送到」（v8.1.15 deliverRoom 会写成「房 301」）：不算桌 */
const isRoomTarget = (s: string) => /^(房\s|客房)/.test(s);

/** 一道菜送到哪一行。平板刷手牌开的台清了台、客人还在店的：桌子不是他的了，归到他的手牌 */
export function rowKeyOf(k: KitchenItem): { key: string; kind: RowKind; label: string } {
  if (k.tableCleared && k.tagCode) return { key: `g:${k.tagCode}`, kind: 'tag', label: `手牌 ${k.tagCode}` };
  if (k.tableName) return { key: `t:${k.tableName}`, kind: 'table', label: k.tableName };
  if (k.deliverRoom) return { key: `r:${k.deliverRoom}`, kind: 'room', label: `房 ${k.deliverRoom}` };
  const to = k.deliverTo.trim();
  if (to && isRoomTarget(to)) {
    const room = to.replace(/^(房\s+|客房\s*)/, '');
    return { key: `r:${room}`, kind: 'room', label: `房 ${room}` };
  }
  if (to) return { key: `t:${to}`, kind: 'table', label: to };
  const tag = k.tagCode ?? `#${k.orderNo}`;
  return { key: `g:${tag}`, kind: 'tag', label: `手牌 ${tag}` };
}

/** 没上齐的几份 */
export const leftOf = (k: KitchenItem) => k.quantity - (k.servedQty ?? 0);
/** 能划菜：厨房出餐了、还有没上的（柚子四步，需求方 1 B） */
export const servable = (k: KitchenItem) => k.status === 'done' && leftOf(k) > 0;
/** 还没上（看板里待做、制作中、已出餐） */
export const isOpen = (k: KitchenItem) => k.status === 'queued' || k.status === 'cooking' || k.status === 'done';

/** 这一道卡住了没有（需求方 3 A）：卡住了写一句，没有为 null */
export function stuckOf(k: KitchenItem, now: number, warnMinutes: number): Stuck | null {
  if (k.hold) return null;
  if (k.status === 'queued' || k.status === 'cooking') {
    const w = kitchenElapsed(k.createdAt, now);
    if (w < warnMinutes) return null;
    return { item: k, minutes: w, text: `下单 ${w} 分钟还没${k.status === 'queued' ? '开始做' : '出餐'}` };
  }
  // 厨房屏停用（SM22）：餐厅的菜出单就算出餐，「出餐几分钟还没上」不算
  if (servable(k) && k.doneAt && !k.paper) {
    const w = kitchenElapsed(k.doneAt, now);
    if (w < SERVE_LIMIT_MIN) return null;
    return { item: k, minutes: w, text: `出餐 ${w} 分钟还没上${(k.servedQty ?? 0) > 0 ? `（已上 ${k.servedQty}/${k.quantity}）` : ''}` };
  }
  return null;
}

type BoardTable = TablesBoard['tables'][number];

/**
 * 没上的菜是不是上一拨客人的（试营业前排查，2026-12-31）：同一张桌一天换几拨人，桌名一样，要按开台分——
 *   · 桌上开着的是更晚的另一次开台（上一拨结了账、转挂账走了，桌子已经给了别人）；没记是哪次开台的，看是不是这次开台以前点的、客人又已经结账离店；
 *   · 桌上没人了：结了账、桌子也清好了的（clears：「结账后先待清台」开着，回到空闲就是清过；平板刷手牌开的台看 tableCleared）。
 * 结了账、桌子还没清的不算上一拨：没上的照样列，提醒「已结账离店」，先和前台确认（docs/FRONTLINE_TABLET.md B-7）
 */
function leftBehind(k: KitchenItem, t: BoardTable | undefined, clears: boolean): boolean {
  if (k.tableCleared) return k.visitClosed;
  if (!t) return false;
  const opening = k.tableSessionId ?? k.tagSessionId ?? null;
  if (t.session) {
    // 只算更早的：桌台看板比出品单刷新得慢，刚开的台可能还没到，不能把它点的菜当成上一拨的
    if (opening !== null) return opening < t.session.id && !t.shared?.some((s) => s.id === opening);
    return k.visitClosed && Date.parse(k.createdAt) < Date.parse(t.session.openedAt);
  }
  return clears && opening !== null && k.visitClosed && t.state === 'available';
}

const naturally = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });
const KIND_ORDER: Record<RowKind, number> = { table: 0, room: 1, tag: 2 };

/**
 * 按桌汇总：厨房的出品单归到各行，桌台看板上开着的桌补进来（没点菜也有一行）；只有退了的菜、没开着的不列；
 * 上一拨客人没划掉的不列（leftBehind；clears 是餐饮规则「结账后先待清台」）。
 * 排序固定（桌、房、手牌，各按号码），方向键上下走不跳来跳去
 */
export function buildRows(items: readonly KitchenItem[], tables: readonly BoardTable[], now: number, warnMinutes: number, clears = false): DeskRow[] {
  const byKey = new Map<string, DeskRow>();
  const tableByName = new Map(tables.map((t) => [t.name, t]));
  const ensure = (key: string, kind: RowKind, label: string): DeskRow => {
    let r = byKey.get(key);
    if (!r) {
      const t = kind === 'table' ? tableByName.get(label) : undefined;
      r = {
        key,
        kind,
        label,
        area: t?.area ?? '',
        guests: t?.session?.guests ?? null,
        sessionId: t?.session?.id ?? null,
        openedAt: t?.session?.openedAt ?? null,
        items: [],
        open: [],
        hold: [],
        ready: [],
        stuck: [],
        tags: [],
        closedTags: [],
        paid: false,
        notes: [],
        tone: 'ok',
        search: '',
      };
      byKey.set(key, r);
    }
    return r;
  };
  for (const t of tables) if (t.session) ensure(`t:${t.name}`, 'table', t.name);
  for (const k of items) {
    // 上过的、退了的，客人已经结账走了：是上一拨客人的（同一张牌、同一张桌一天里会换人），不列
    if (!isOpen(k) && k.visitClosed) continue;
    const at = rowKeyOf(k);
    if (leftBehind(k, at.kind === 'table' ? tableByName.get(at.label) : undefined, clears)) continue;
    const r = ensure(at.key, at.kind, at.label);
    r.items.push(k);
    if (k.tagCode && !r.tags.includes(k.tagCode)) r.tags.push(k.tagCode);
    if (k.orderNote && !r.notes.includes(k.orderNote)) r.notes.push(k.orderNote);
    if (!isOpen(k)) continue;
    // 结账离店只看还没上的菜（退了的、上过的那一次来访早结账了不用提醒）
    if (k.tagCode && k.visitClosed && !r.closedTags.includes(k.tagCode)) r.closedTags.push(k.tagCode);
    if (k.tableSessionId !== null && k.visitClosed) r.paid = true;
    r.open.push(k);
    if (k.hold && k.status === 'queued') r.hold.push(k);
    if (servable(k)) r.ready.push(k);
    const s = stuckOf(k, now, warnMinutes);
    if (s) r.stuck.push(s);
  }
  const rows = [...byKey.values()].filter((r) => r.sessionId !== null || r.items.some((k) => k.status !== 'cancelled'));
  for (const r of rows) {
    r.stuck.sort((a, b) => b.minutes - a.minutes);
    r.tone = r.stuck.length ? 'bad' : r.hold.length || r.closedTags.length || r.paid ? 'warn' : r.open.length ? 'busy' : 'ok';
    r.search = [r.label, r.area, ...r.tags].join(' ').toLowerCase();
  }
  return rows.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || naturally(a.label, b.label));
}

/** 全店卡住的（最久的在前） */
export const allStuck = (rows: readonly DeskRow[]) => rows.flatMap((r) => r.stuck.map((s) => ({ row: r, ...s }))).sort((a, b) => b.minutes - a.minutes);

/** 输入框里敲的字筛行（桌号、区、手牌，忽略大小写；手牌只敲数字也认得：8062 → A8062） */
export function filterRows(rows: readonly DeskRow[], q: string): DeskRow[] {
  const t = q.trim().toLowerCase();
  if (!t) return [...rows];
  return rows.filter((r) => r.search.includes(t));
}

/**
 * 表里一行都没显示时写什么：敲了筛选字就说「没有对得上」（出品单里一行都没有时补半句「现在还没有点菜的桌」），
 * 没敲字才写空状态。q 传筛选用的字（就地问一句时传空，那时表不筛）。
 */
export function emptyNote(total: number, q: string): { kind: 'none' } | { kind: 'nomatch'; text: string } {
  const t = q.trim();
  if (!t) return { kind: 'none' };
  return {
    kind: 'nomatch',
    text: total ? `没有对得上「${t}」的桌（是空桌的话按 F2 平板开台）` : `没有对得上「${t}」的桌：现在还没有点菜的桌（空桌按 F2 平板开台）`,
  };
}

/** 敲的是不是某一行的桌号、房号（完全一样，或字母一样、数字一样：a5 → A05） */
export function matchRow(raw: string, rows: readonly DeskRow[]): DeskRow | null {
  const t = normalizeTagCode(raw);
  if (!t) return null;
  const pick = rows.filter((r) => r.kind !== 'tag');
  const plain = (s: string) => normalizeTagCode(s.replace(/^房\s*/, ''));
  const exact = pick.find((r) => plain(r.label) === t || normalizeTagCode(r.label) === t);
  if (exact) return exact;
  const m = /^([A-Z]*)0*(\d+)$/.exec(t);
  if (!m) return null;
  return (
    pick.find((r) => {
      const x = /^([A-Z]*)0*(\d+)$/.exec(plain(r.label));
      return !!x && x[1] === m[1] && x[2] === m[2];
    }) ?? null
  );
}

/** 手牌的数字部分（A8062 → 8062） */
const digitsOf = (code: string) => code.replace(/^[A-Z]+/, '');
/** 只敲了数字（8062）：要补成全号才查得到客人 */
export const isDigitsOnly = (raw: string) => /^\d{3,5}$/.test(normalizeTagCode(raw));

/** 按手牌找它的菜在哪一行（敲全号，或只敲数字：8062 认 A8062，对上一行才算） */
export function rowOfTag(raw: string, rows: readonly DeskRow[]): DeskRow | null {
  const t = normalizeTagCode(raw);
  if (!t) return null;
  const exact = rows.filter((r) => r.tags.includes(t));
  if (exact.length) return exact.find((r) => r.kind !== 'tag') ?? exact[0]!;
  if (!isDigitsOnly(t)) return null;
  const tail = rows.filter((r) => r.tags.some((c) => digitsOf(c) === t));
  return tail.length === 1 ? tail[0]! : null;
}

/** 这一行里对上的那张手牌的全号（敲 8062 找到的行提示里写 A8062）；对不上照敲的写 */
export function tagInRow(raw: string, row: DeskRow): string {
  const t = normalizeTagCode(raw);
  return row.tags.find((c) => c === t) ?? row.tags.find((c) => isDigitsOnly(t) && digitsOf(c) === t) ?? t;
}

/** 只敲数字时在出品单的手牌里补全号：数字对上唯一一张才认（8062 → A8062），对不上或有几张为 null */
export function tagByDigits(raw: string, rows: readonly DeskRow[]): string | null {
  const t = normalizeTagCode(raw);
  if (!isDigitsOnly(t)) return null;
  const hits = [...new Set(rows.flatMap((r) => r.tags.filter((c) => digitsOf(c) === t && !r.closedTags.includes(c))))];
  return hits.length === 1 ? hits[0]! : null;
}

export type ParsedInput =
  /** 桌号（或房号）：选中这一行 */
  | { kind: 'row'; row: DeskRow }
  /** 「桌号 手牌 手牌」：在这一桌平板开台 */
  | { kind: 'seat'; table: string; tags: string[] }
  /** 手牌：选中它的菜在的那一行 */
  | { kind: 'tag'; code: string; row: DeskRow | null }
  /** 都对不上：按筛出来的第一行 */
  | { kind: 'search'; rows: DeskRow[] }
  | { kind: 'none' };

/** 牌号：字母加数字（A8062），只敲数字的也收（8062） */
export const looksLikeTag = (s: string) => TAG_CODE_PATTERN.test(normalizeTagCode(s)) && /\d{3,}/.test(s);

/** 底部输入框回车时敲的是什么 */
export function parseInput(raw: string, rows: readonly DeskRow[], tableNames: readonly string[]): ParsedInput {
  const v = raw.trim();
  if (!v) return { kind: 'none' };
  const parts = v.split(/[\s,，、]+/).filter(Boolean);
  if (parts.length > 1) {
    const [head, ...rest] = parts;
    const table = tableOf(head!, tableNames);
    if (table && rest.every(looksLikeTag)) return { kind: 'seat', table, tags: rest.map(normalizeTagCode) };
  }
  const row = matchRow(v, rows);
  if (row) return { kind: 'row', row };
  if (looksLikeTag(v)) {
    const hit = rowOfTag(v, rows);
    if (hit || !tableOf(v, tableNames)) return { kind: 'tag', code: hit ? tagInRow(v, hit) : normalizeTagCode(v), row: hit };
  }
  // 只敲了一张空桌的桌号（没点菜、表里没有这一行）：在这一桌平板开台，接着问手牌（照 demo）
  const table = tableOf(v, tableNames);
  if (table) return { kind: 'seat', table, tags: [] };
  const f = filterRows(rows, v);
  return f.length ? { kind: 'search', rows: f } : { kind: 'none' };
}

/** 敲的桌号是哪一张桌（桌台看板上的名称；忽略大小写，a5 认 A05） */
export function tableOf(raw: string, names: readonly string[]): string | null {
  const t = normalizeTagCode(raw);
  if (!t) return null;
  const exact = names.find((n) => normalizeTagCode(n) === t);
  if (exact) return exact;
  const m = /^([A-Z]*)0*(\d+)$/.exec(t);
  if (!m) return null;
  const hits = names.filter((n) => {
    const x = /^([A-Z]*)0*(\d+)$/.exec(normalizeTagCode(n));
    return !!x && x[1] === m[1] && x[2] === m[2];
  });
  return hits.length === 1 ? hits[0]! : null;
}

/** 现在是哪一餐（表头写；不在供餐时间为 null） */
export function mealNow(periods: readonly MealPeriod[], minute: number): { label: string; range: string } | null {
  const p = mealPeriodAt(periods, minute);
  return p ? { label: MEAL_PERIOD_LABELS[p.key], range: mealPeriodRange(p) } : null;
}

/** 一道菜现在在哪一步（柚子四步） */
export function stepText(k: KitchenItem): string {
  if (k.status === 'cancelled') return '已退';
  if (k.status === 'served') return '已上菜';
  if (k.hold && k.status === 'queued') return '等叫';
  if (k.status === 'queued') return '待做';
  if (k.status === 'cooking') return '制作中';
  return (k.servedQty ?? 0) > 0 ? `已出餐 · 已上 ${k.servedQty}/${k.quantity}` : '已出餐';
}

/** 这一步等了几分钟（待做、等叫按下单，制作中按开始做，已出餐按出餐） */
export function waitedOf(k: KitchenItem, now: number): number {
  const from = k.status === 'cooking' ? (k.startedAt ?? k.createdAt) : k.status === 'done' ? (k.doneAt ?? k.createdAt) : k.createdAt;
  return kitchenElapsed(from, now);
}

/** 详情里菜的顺序：等叫、待做、制作中、已出餐、已上菜、已退 */
const STEP_ORDER = (k: KitchenItem) => (k.status === 'queued' ? (k.hold ? 0 : 1) : k.status === 'cooking' ? 2 : k.status === 'done' ? 3 : k.status === 'served' ? 4 : 5);
export const sortForDetail = (list: readonly KitchenItem[]) => [...list].sort((a, b) => STEP_ORDER(a) - STEP_ORDER(b) || a.id - b.id);

/**
 * 认刷卡这一页怎么交（共用部件已查过绑定、去过重）：
 *   · fill：正在问「刷这一桌客人的手牌」——填进去（加进这一桌）；
 *   · busy：正在问别的（份数、人数、原因、选哪一道……）——不读，提示一句；
 *   · find：没在问——按手牌找它的菜在哪一桌（同敲牌号回车）
 */
export type TabletSwipeRoute = { kind: 'fill' } | { kind: 'busy'; text: string } | { kind: 'find' };
export function tabletSwipeRoute(s: { askTitle: string | null; askingTags: boolean; busy: string | null }): TabletSwipeRoute {
  if (s.askTitle !== null && s.askingTags) return { kind: 'fill' };
  if (s.askTitle !== null) return { kind: 'busy', text: swipePaused(s.askTitle) };
  if (s.busy) return { kind: 'busy', text: `正在${s.busy}，刷卡没有读；等这一步做完再刷` };
  return { kind: 'find' };
}

/** 平板开台人数：空着是手牌张数；1–99 */
export function parseGuests(raw: string, tags: number): number | null {
  const t = raw.trim();
  if (!t) return tags;
  if (!/^\d{1,2}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 99 ? n : null;
}

/** 划菜「上了几份」：空着是全部；1–剩余 */
export function parseServeQty(raw: string, left: number): number | null {
  const t = raw.trim();
  if (!t) return left;
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= left ? n : null;
}

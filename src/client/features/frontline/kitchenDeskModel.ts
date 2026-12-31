// 后厨出品新版（KitchenDeskPage）的纯逻辑：哪些档口上档口屏、一个档口排哪些菜、先做哪一道、传菜口一格一格怎么分、
// 卡住了的、F7 撤回这块屏最近一步怎么撤、这台屏记住看哪个档口。不依赖 React，单测在 tests/frontline-kitchen.test.ts。
//
// 需求方 2026-12-01 定的（docs/FRONTLINE_KITCHEN.md 第 0 节）：
//   ① 先做哪一道：加急 → 被催 → 等得最久（前端排；等叫的灰着排最后）；
//   ② 卡住了按每一步各自的时限；格子、档口屏的「超时」标红照旧一个数（后台「下单多少分钟还没出餐标红」，默认 15）；
//   ⑤ 等叫的菜灰着显示「等叫」，不能开始做；⑥ F7 撤这块屏（这个档口）最近一步；
//   ⑧ 没有桌号的菜也进传菜口：一张手牌、一个房间一格；⑨ 水吧、果吧不在档口屏（用吧台页）。
// 8.3.24 照旧版补的（docs/FRONTLINE_MERGE.md 第 4 节第 2 步，docs/FRONTLINE_KITCHEN.md 第 7 节）：「全部档口」、新单高亮、
// 传菜口 F6 上菜（只有点单权限的也能上）、水吧果吧的档口提示去吧台。
import { readPref, savePref } from './devicePref';
import { kitchenElapsed, type KitchenBoard, type KitchenItem, type KitchenPartItem, type KitchenStation, type KitchenStatus, type MenuDish } from '@shared/dining';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { toHalfWidth } from '@shared/halfwidth';

/** 档口屏上的一行：一道菜（一条出品单），或套餐在这个档口单独出的一样（子项单，8.1.17） */
export type DeskRow = { kind: 'item'; k: KitchenItem } | { kind: 'part'; p: KitchenPartItem };

/** 压在传菜口多少分钟算卡住（需求方第 2 条 A：每一步各自的时限；原型「压传菜口 3 分钟」） */
export const PASS_STUCK_MINUTES = 3;
/** 「刚退的（别做了）」留多少分钟（原型 10 分钟） */
export const CANCELLED_KEEP_MINUTES = 10;
/** F7 撤回最多记几步（照 demo：只在这一页里，刷新就没了） */
export const UNDO_KEEP = 30;

// ───────────── 一行的样子 ─────────────

export const rowKey = (r: DeskRow) => (r.kind === 'item' ? `i${r.k.id}` : `p${r.p.id}`);
export const rowName = (r: DeskRow) => (r.kind === 'item' ? r.k.name : r.p.name);
export const rowQty = (r: DeskRow) => (r.kind === 'item' ? r.k.quantity : r.p.quantity);
export const rowStatus = (r: DeskRow): KitchenStatus => (r.kind === 'item' ? r.k.status : r.p.status === 'cancelled' ? 'cancelled' : r.p.status);
export const rowHold = (r: DeskRow) => (r.kind === 'item' ? !!r.k.hold : r.p.hold);
export const rowUrgent = (r: DeskRow) => r.kind === 'item' && !!r.k.urgent;
export const rowRush = (r: DeskRow) => (r.kind === 'item' ? r.k.rushCount : 0);
export const rowCreated = (r: DeskRow) => (r.kind === 'item' ? r.k.createdAt : r.p.createdAt);
export const rowStarted = (r: DeskRow) => (r.kind === 'item' ? r.k.startedAt : r.p.startedAt);
export const rowNote = (r: DeskRow) => (r.kind === 'item' ? r.k.note : r.p.note);
export const rowOrderNote = (r: DeskRow) => (r.kind === 'item' ? r.k.orderNote : r.p.orderNote);
export const rowClosed = (r: DeskRow) => (r.kind === 'item' ? r.k.visitClosed : r.p.visitClosed);
export const rowTag = (r: DeskRow) => (r.kind === 'item' ? r.k.tagCode : r.p.tagCode);
export const rowId = (r: DeskRow) => (r.kind === 'item' ? r.k.id : r.p.id);
export const rowStation = (r: DeskRow) => (r.kind === 'item' ? r.k.stationName : r.p.stationName);

/** 菜送到哪里：桌号、房号、手牌号（照旧版 whereOf；送房的写房号） */
export function whereOf(x: { tableName: string | null; tagCode: string | null; deliverRoom?: string; deliverTo?: string }): string {
  if (x.tableName !== null) return `桌 ${x.tableName}`;
  if (x.deliverRoom) return `房 ${x.deliverRoom}`;
  if (x.tagCode) return `手牌 ${x.tagCode}`;
  if (x.deliverTo) return x.deliverTo.startsWith('客房') ? x.deliverTo : `${x.deliverTo} 桌`;
  return '散客';
}
/** 厨房看的「送到哪」：手牌点的菜送到桌的（平板、点单页），桌号写在前面，和厨房单上印的一样（试营业前排查，2026-12-31） */
export const placeOf = (x: Parameters<typeof whereOf>[0]): string =>
  x.tableName === null && x.tagCode && x.deliverTo && !x.deliverRoom ? `${whereOf({ ...x, tagCode: null })} · 手牌 ${x.tagCode}` : whereOf(x);
/** 没有桌号、也没说送到哪的，客人这会儿在哪张台位、哪张床位上：「人在 R201」（试营业前排查，2026-12-31）；不在的为空 */
export const spotNote = (k: Pick<KitchenItem, 'guestAt'>): string => (k.guestAt ? `人在 ${k.guestAt}` : '');
/** 厨房看的「给谁」：地方，加上人在哪；套餐的子项单写哪一份套餐 */
export const rowWhere = (r: DeskRow) => (r.kind === 'item' ? [placeOf(r.k), spotNote(r.k)].filter(Boolean).join(' · ') : `${placeOf(r.p)} · 套餐「${r.p.comboName}」`);
/** 传菜口的一格：客人在哪（一格是同一单、同一位客人） */
export const cellSpot = (c: Pick<PassCell, 'items'>): string => c.items.map(spotNote).find(Boolean) ?? '';

/** 水吧、果吧的饮品（需求方第 9 条 A：不在档口屏，用吧台页）；手工的临时项目没有点单分类，算后厨 */
export const isBarItem = (k: Pick<KitchenItem, 'outlet'>) => k.outlet === 'water' || k.outlet === 'fruit';

/** 「刚退的（别做了）」一条：哪一道、几点退的（毫秒） */
export type Gone = { k: KitchenItem; at: number };

/**
 * 刚退的（别做了）：8.3.46 起看板带退菜时间（后厨接口清单第 11 项）——还没做好就退了的（没出餐）按退菜时间留 10 分钟，刷新以后照样在；
 * 这一页开着时看到从待做、在做变成已退的也算（看板只带今天最近上过、退过的 30 道，忙的时候早退的那几道会挤出去）。吧台的饮品不算。新退的在上面
 */
export function goneList(seen: readonly Gone[], items: readonly KitchenItem[], now: number): Gone[] {
  const out = new Map<number, Gone>();
  for (const k of items) if (k.status === 'cancelled' && k.cancelledAt && !k.doneAt && !isBarItem(k)) out.set(k.id, { k, at: new Date(k.cancelledAt).getTime() });
  for (const g of seen) if (!out.has(g.k.id)) out.set(g.k.id, g);
  return [...out.values()].filter((g) => now - g.at < CANCELLED_KEEP_MINUTES * 60_000).sort((a, b) => b.at - a.at);
}
const isBarDish = (d: Pick<MenuDish, 'outlet'>) => d.outlet === 'water' || d.outlet === 'fruit';
/** 只出水吧、果吧饮品的档口：挂着菜，而且全是水吧果吧的（一道菜都没挂的新档口不算） */
const barOnlyStation = (board: KitchenBoard, stationId: number) => {
  const dishes = board.dishes.filter((d) => d.stationId === stationId);
  return dishes.length > 0 && dishes.every(isBarDish);
};

/** 新单高亮（照旧版厨房出品：下单 60 秒内的套一圈黄；新版再写「新单」两个字，不只靠颜色）；吧台同一个时长 */
export const FRESH_MS = 60_000;
export const rowFresh = (r: DeskRow, now: number) => now - new Date(rowCreated(r)).getTime() < FRESH_MS;

/** 这一行这一步做了多久：待做「排了 N 分钟」，在做「做了 N 分钟」，等叫「等叫 N 分钟」；超时按后台一个数（下单起算，照旧版） */
export function rowClock(r: DeskRow, now: number, warnMinutes: number): { text: string; late: boolean } {
  const waited = kitchenElapsed(rowCreated(r), now);
  const late = !rowHold(r) && waited >= warnMinutes;
  if (rowHold(r)) return { text: `等叫 ${waited} 分钟`, late: false };
  const st = rowStatus(r);
  const started = rowStarted(r);
  if (st === 'cooking' && started) return { text: `做了 ${kitchenElapsed(started, now)} 分钟${late ? ` · 下单 ${waited} 分钟` : ''}`, late };
  return { text: `排了 ${waited} 分钟${waited >= warnMinutes ? '没开始' : ''}`, late };
}

export const statusText = (r: DeskRow) =>
  rowHold(r) ? '等叫' : rowStatus(r) === 'cooking' ? '在做' : rowStatus(r) === 'queued' ? '待做' : rowStatus(r) === 'done' ? '做好了' : rowStatus(r) === 'served' ? '已上' : '已退';

// ───────────── 先做哪一道（需求方第 1 条 A） ─────────────

/** 等叫的排最后；其余加急 → 被催 → 等得最久（下单早的在前）；都一样按编号 */
export function compareRows(a: DeskRow, b: DeskRow): number {
  const held = Number(rowHold(a)) - Number(rowHold(b));
  if (held) return held;
  const urgent = Number(rowUrgent(b)) - Number(rowUrgent(a));
  if (urgent) return urgent;
  const rushed = Number(rowRush(b) > 0) - Number(rowRush(a) > 0);
  if (rushed) return rushed;
  const t = new Date(rowCreated(a)).getTime() - new Date(rowCreated(b)).getTime();
  if (t) return t;
  return a.kind === b.kind ? rowId(a) - rowId(b) : a.kind === 'item' ? -1 : 1;
}

/** 一个档口排着的：待做、在做（等叫的也列，灰着）；水吧、果吧的不列；套餐在这个档口单独出的一样也列 */
export function stationRows(board: KitchenBoard, stationId: number): DeskRow[] {
  const items: DeskRow[] = board.items.filter((k) => k.stationId === stationId && !isBarItem(k) && (k.status === 'queued' || k.status === 'cooking')).map((k) => ({ kind: 'item', k }));
  const parts: DeskRow[] = (board.parts ?? []).filter((p) => p.stationId === stationId && (p.status === 'queued' || p.status === 'cooking')).map((p) => ({ kind: 'part', p }));
  return [...items, ...parts].sort(compareRows);
}

/** 敲的字（全角按半角）对不对得上这几样文字：原文包含，或拼音首字母包含；空的都对得上 */
export const textMatches = (query: string, fields: readonly string[]) => matchesQuery(normalizeQuery(toHalfWidth(query)), fields);

/** 敲的字对不对得上这一行：菜名（首字母或原文）、桌号、手牌号、房号 */
export function rowMatches(r: DeskRow, query: string): boolean {
  return textMatches(query, [rowName(r), r.kind === 'item' ? (r.k.tableName ?? '') : (r.p.tableName ?? ''), rowTag(r) ?? '', r.kind === 'item' ? r.k.deliverRoom : '']);
}

/**
 * 「全部档口」（照旧版厨房出品的「全部档口」）：后厨所有排着的菜放在一张表里，先后照一个档口里的排法；
 * 水吧、果吧的饮品照样不列（需求方第 9 条 A），只出饮品的档口的子项单也不列；停用了的档口还有没做完的照样列（旧版也列）
 */
export function everyRows(board: KitchenBoard): DeskRow[] {
  const items: DeskRow[] = board.items.filter((k) => !isBarItem(k) && (k.status === 'queued' || k.status === 'cooking')).map((k) => ({ kind: 'item', k }));
  const parts: DeskRow[] = (board.parts ?? []).filter((p) => !barOnlyStation(board, p.stationId) && (p.status === 'queued' || p.status === 'cooking')).map((p) => ({ kind: 'part', p }));
  return [...items, ...parts].sort(compareRows);
}

// ───────────── 哪些档口上档口屏 ─────────────

/**
 * 档口屏的档口：启用的；只出水吧、果吧饮品的档口不上（需求方第 9 条 A）——这个档口挂着菜、而且全是水吧果吧的，
 * 并且现在没有后厨的菜排着。一道菜都没挂的新档口照样列（店长刚建、还没给菜选档口）
 */
export function deskStations(board: KitchenBoard): KitchenStation[] {
  return board.stations.filter((s) => {
    if (!s.active) return false;
    if (!barOnlyStation(board, s.id)) return true;
    return board.items.some((k) => k.stationId === s.id && !isBarItem(k) && (k.status === 'queued' || k.status === 'cooking'));
  });
}

/** 启用的、只出水吧果吧饮品的档口（不上档口屏的那几个）：页签行写「去吧台」，这台屏记着看它的提示去吧台 */
export function barStations(board: KitchenBoard): KitchenStation[] {
  const desk = new Set(deskStations(board).map((s) => s.id));
  return board.stations.filter((s) => s.active && !desk.has(s.id) && barOnlyStation(board, s.id));
}

/** 档口屏「设置」页签列的菜：后厨的（水吧、果吧的在吧台页） */
export const deskDishes = (board: KitchenBoard) => board.dishes.filter((d) => !isBarDish(d));

export interface StationSummary {
  station: KitchenStation;
  queued: number;
  cooking: number;
  held: number;
  late: number;
  /** 做好了压在传菜口超过 3 分钟（要服务员划菜时） */
  pressed: number;
}

/** 厨师长总控：各档口待做、在做、等叫几道，超时几道（超时照旧一个数） */
export function stationSummaries(board: KitchenBoard, now: number): StationSummary[] {
  return deskStations(board).map((station) => {
    const rows = stationRows(board, station.id);
    // 上一拨客人没划掉的不算（和传菜口、「卡住了」一个判断；试营业前排查，2026-12-31：原来这里还数着、标红，传菜口却没有）
    const done = board.items.filter((k) => k.stationId === station.id && !isBarItem(k) && !leftBehind(k) && k.status === 'done');
    return {
      station,
      queued: rows.filter((r) => !rowHold(r) && rowStatus(r) === 'queued').length,
      cooking: rows.filter((r) => rowStatus(r) === 'cooking').length,
      held: rows.filter(rowHold).length,
      late: rows.filter((r) => rowClock(r, now, board.rules.warnMinutes).late).length,
      // 厨房屏停用（SM22）：餐厅的菜出单就算出餐，不算「压在传菜口」
      pressed: board.rules.trackServed ? done.filter((k) => !k.paper && k.doneAt && kitchenElapsed(k.doneAt, now) >= PASS_STUCK_MINUTES).length : 0,
    };
  });
}

// ───────────── 传菜口：一桌、一张手牌、一个房间一格（需求方第 8 条 A） ─────────────

export type CellGroup = 'table' | 'room' | 'tag' | 'other';
export const CELL_GROUP_LABEL: Record<CellGroup, string> = { table: '桌台', room: '送房', tag: '手牌', other: '别的' };

export interface PassCell {
  key: string;
  label: string;
  group: CellGroup;
  /** 这一格还没上的菜（待做、在做、做好了），按下单先后 */
  items: KitchenItem[];
  ready: KitchenItem[];
  waiting: KitchenItem[];
  /** 全做好了：可以走 */
  allReady: boolean;
  /** 做好的压了超过 3 分钟（要划菜时） */
  pressed: boolean;
  /** 到店 / 开台已结账（柚子现成的 visitClosed） */
  closed: boolean;
  orderNote: string;
  /** 这一格的手牌（手牌客人的；桌台、送房为 null） */
  tagCode: string | null;
}

const cellOf = (k: KitchenItem): { key: string; label: string; group: CellGroup } => {
  if (k.tableSessionId !== null) return { key: `t${k.tableSessionId}`, label: `桌 ${k.tableName ?? k.tableSessionId}`, group: 'table' };
  // 平板刷手牌开的台：按那次开台一格，和桌台开台的一样写桌号（转了台跟着变）
  if (k.tagSessionId) return { key: `t${k.tagSessionId}`, label: `桌 ${k.deliverTo}`, group: 'table' };
  if (k.deliverRoom) return { key: `r${k.deliverRoom}`, label: `房 ${k.deliverRoom}`, group: 'room' };
  if (k.visitId !== null) return { key: `v${k.visitId}`, label: `手牌 ${k.tagCode ?? k.visitId}`, group: 'tag' };
  return { key: `o${k.orderNo}`, label: placeOf(k), group: 'other' };
};

const GROUP_ORDER: CellGroup[] = ['table', 'room', 'tag', 'other'];

/** 上一拨客人没划掉的：人走了、桌子又给了别人或清好了台（tableReused；平板刷手牌开的台看 tableCleared）。不再列在传菜口、「卡住了」，也不算总控的「压在传菜口」 */
const leftBehind = (k: KitchenItem) => k.visitClosed && !!(k.tableReused || k.tableCleared);

/** 传菜口一格一格：后厨的菜（水吧、果吧不进），还没上的；有做好了的格子排前面，可以走的最前 */
export function passCells(board: KitchenBoard, now: number): PassCell[] {
  const map = new Map<string, PassCell>();
  for (const k of board.items) {
    if (isBarItem(k) || leftBehind(k) || !(k.status === 'queued' || k.status === 'cooking' || k.status === 'done')) continue;
    const c = cellOf(k);
    let cell = map.get(c.key);
    if (!cell) {
      cell = { ...c, items: [], ready: [], waiting: [], allReady: false, pressed: false, closed: false, orderNote: '', tagCode: c.group === 'tag' ? k.tagCode : null };
      map.set(c.key, cell);
    }
    cell.items.push(k);
    if (k.status === 'done') cell.ready.push(k);
    else cell.waiting.push(k);
    if (k.visitClosed) cell.closed = true;
    if (k.orderNote && !cell.orderNote) cell.orderNote = k.orderNote;
    if (k.status === 'done' && !k.paper && board.rules.trackServed && k.doneAt && kitchenElapsed(k.doneAt, now) >= PASS_STUCK_MINUTES) cell.pressed = true;
  }
  const cells = [...map.values()];
  for (const c of cells) c.allReady = c.ready.length > 0 && c.waiting.length === 0;
  const rank = (c: PassCell) => (c.allReady ? 0 : c.ready.length ? 1 : 2);
  return cells.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || rank(a) - rank(b) || a.label.localeCompare(b.label, 'zh-CN'));
}

export function cellMatches(c: PassCell, query: string): boolean {
  return textMatches(query, [c.label.replace(/^(桌|房|手牌) /, ''), c.tagCode ?? '', ...c.items.map((k) => k.tagCode ?? '')]);
}

export const cellState = (c: PassCell) => (c.allReady ? '可以走' : c.ready.length ? '等齐' : '在做');

// ───────────── 传菜口 F6 上菜（照旧版「待上菜」的「上菜」） ─────────────

/** 一道菜还有几份没上 */
const leftOf = (k: KitchenItem) => k.quantity - (k.servedQty ?? 0);
/** 这一格能上菜的：做好了、还没上齐的 */
export const servableIn = (c: PassCell) => c.ready.filter((k) => leftOf(k) > 0);

/**
 * 上哪几道：只有一道直接上（照旧版一点就上）；几道的就地问，第一项「全部 n 道」。
 * 一道整道上（旧版的上菜就是上齐，带看到的已上份数）；分次上几份在上菜页
 */
export function serveChoices(c: PassCell): { label: string; sub?: string; value: string }[] {
  const list = servableIn(c);
  if (list.length < 2) return [];
  return [
    { label: `全部 ${list.length} 道`, sub: list.map((k) => `${k.name} ×${leftOf(k)}`).join('、'), value: 'all' },
    ...list.slice(0, 8).map((k) => ({ label: `${k.name} ×${leftOf(k)}`, sub: `${(k.servedQty ?? 0) > 0 ? `已上 ${k.servedQty} 份 · ` : ''}${k.stationName}`, value: `#${k.id}` })),
  ];
}
/** 就地问答了以后上哪几道；对不上的为空 */
export function servePicked(c: PassCell, value: string): KitchenItem[] {
  const list = servableIn(c);
  return value === 'all' ? list : list.filter((k) => `#${k.id}` === value);
}

// ───────────── 卡住了（需求方第 2 条 A：每一步各自的时限） ─────────────

export interface Stuck {
  key: string;
  text: string;
  sub: string;
}

/**
 * 现在能算的卡点：做好了压在传菜口超过 3 分钟没划菜（要划菜时）、下单超过后台的分钟数还没做好。
 * 「排队过标准一半、在做过标准」要档口的标准出品时长（柚子档口没有这一项），暂未开放，页面上写明
 */
export function stuckList(board: KitchenBoard, now: number): Stuck[] {
  const out: Stuck[] = [];
  const stations = new Set(deskStations(board).map((s) => s.id));
  for (const k of board.items) {
    if (isBarItem(k) || leftBehind(k) || !stations.has(k.stationId)) continue;
    if (k.status === 'done' && board.rules.trackServed && k.doneAt) {
      if (k.paper) continue;
      const m = kitchenElapsed(k.doneAt, now);
      if (m >= PASS_STUCK_MINUTES) out.push({ key: `d${k.id}`, text: `${placeOf(k)} ${k.name} ×${leftOf(k)}`, sub: `做好 ${m} 分钟还没上（压在传菜口）· ${k.stationName}` });
    } else if ((k.status === 'queued' || k.status === 'cooking') && !k.hold) {
      const m = kitchenElapsed(k.createdAt, now);
      if (m >= board.rules.warnMinutes)
        out.push({ key: `w${k.id}`, text: `${placeOf(k)} ${k.name} ×${k.quantity}`, sub: `下单 ${m} 分钟还没做好（${k.status === 'cooking' ? '在做' : '没开始'}）· ${k.stationName}` });
    }
  }
  return out;
}

/** 传菜口右栏「卡住了（这个传菜口）」：只要压在传菜口的那一种 */
export const passStuck = (list: readonly Stuck[]) => list.filter((s) => s.key.startsWith('d'));

// ───────────── F7 撤回这块屏最近一步（需求方第 6 条 A） ─────────────

export interface UndoStep {
  /** 哪个档口的屏（这块屏 = 这个档口） */
  stationId: number;
  kind: DeskRow['kind'];
  id: number;
  name: string;
  qty: number;
  where: string;
  action: 'start' | 'done';
  at: number;
}

/** 撤回要发的几下（每一下带页面看到的状态，别人刚改过就被拒绝）；撤不了写原因 */
export type UndoCall = { from: KitchenStatus; servedQty?: number };
export type UndoPlan = { calls: UndoCall[] } | { reason: string };

/**
 * 按这道菜现在的状态撤回那一步：开始做 → 回到待做；做好 → 回到在做（没开始过的回到待做）。
 * 「已上」要看后台「出餐即算上菜」（需求方第 3 条 B）：
 *   · 开着（trackServed=false，做好就算已上）：已上是这块屏做好时自动记的，先撤回上菜、再撤回出餐，两下；
 *   · 关着（trackServed=true，默认要划菜）：已上是服务员在上菜页划的菜，不是这块屏的一步，不撤（撤回划菜在上菜页）。
 * 已经分次上了几份的同样不撤（上菜页撤）
 */
export function undoPlan(step: UndoStep, now: { status: KitchenStatus; servedQty?: number } | null, trackServed: boolean): UndoPlan {
  if (!now) return { reason: `${step.name}（${step.where}）已经不在屏上了，撤不回` };
  if (now.status === 'cancelled') return { reason: `${step.name}（${step.where}）已经退了，撤不回` };
  if (step.action === 'start') {
    if (now.status === 'cooking') return { calls: [{ from: 'cooking', servedQty: 0 }] };
    return { reason: `${step.name}（${step.where}）现在是「${statusWord(now.status)}」，不是刚开始做的样子，没撤` };
  }
  if (now.status === 'done') {
    if ((now.servedQty ?? 0) > 0) return { reason: `${step.name}（${step.where}）已经先上了 ${now.servedQty} 份，在上菜页撤回划菜` };
    return { calls: [{ from: 'done', servedQty: 0 }] };
  }
  if (now.status === 'served' && step.kind === 'item') {
    if (trackServed) return { reason: `${step.name}（${step.where}）已经上桌了（服务员划了菜），没撤；撤回划菜在上菜页做` };
    return {
      calls: [
        { from: 'served', servedQty: now.servedQty ?? 0 },
        { from: 'done', servedQty: 0 },
      ],
    };
  }
  return { reason: `${step.name}（${step.where}）现在是「${statusWord(now.status)}」，没撤` };
}
/** 状态写成店员看的字 */
export const statusWord = (s: KitchenStatus) => ({ queued: '待做', cooking: '在做', done: '做好了', served: '已上', cancelled: '已退' })[s];

/**
 * 开始做、做好以后应该是什么状态（结果不确定、重新取一次时对照）：开始做 → 在做；做好 → 做好了，
 * 一道菜（不是套餐子项单）在后台开着「出餐即算上菜」时是已上；要划菜时服务员已经划了的（已上）也算做好了
 */
export function cookReached(kind: DeskRow['kind'], action: 'start' | 'done', status: KitchenStatus, trackServed: boolean): boolean {
  if (action === 'start') return status === 'cooking';
  if (kind === 'part') return status === 'done';
  return trackServed ? status === 'done' || status === 'served' : status === 'served';
}

/** 现在这道菜（或子项单）的状态，撤回、待确认查回时用 */
export function currentOf(board: KitchenBoard, kind: DeskRow['kind'], id: number): { status: KitchenStatus; servedQty?: number } | null {
  if (kind === 'item') {
    const k = board.items.find((x) => x.id === id);
    return k ? { status: k.status, servedQty: k.servedQty ?? 0 } : null;
  }
  const p = (board.parts ?? []).find((x) => x.id === id);
  return p ? { status: p.status === 'cancelled' ? 'cancelled' : p.status } : null;
}

// ───────────── 这台屏看哪个档口（照旧版：只记在这台设备上） ─────────────

/** 沿用旧版厨房屏的键（旧版 8.3.24 删了，QM9、QM10）：换版前这台屏选过的档口照旧打开；总控、「全部档口」不存这个键 */
export const STATION_PREF = 'yuzu.kitchen.station';
/** 新版的「全部档口」另记一个键（8.3.24）：记着的档口优先，没有档口时有它是「全部档口」，都没有是总控 */
const EVERY_PREF = 'yuzu.frontline.kitchen.every';
const SCREEN_PREF = 'yuzu.frontline.kitchen.screen';
export type DeskTab = number | 'all' | 'every' | 'cfg';
export type Screen = 'station' | 'pass';

export function loadTab(): DeskTab {
  const v = Number(readPref(STATION_PREF));
  if (Number.isInteger(v) && v > 0) return v;
  return readPref(EVERY_PREF) ? 'every' : 'all';
}
export function saveTab(t: DeskTab) {
  if (t === 'cfg') return;
  try {
    if (typeof t === 'number') localStorage.setItem(STATION_PREF, String(t));
    else localStorage.removeItem(STATION_PREF);
    if (t === 'every') localStorage.setItem(EVERY_PREF, '1');
    else localStorage.removeItem(EVERY_PREF);
  } catch {
    // 存不了只是不记住
  }
}
export const loadScreen = (): Screen => (readPref(SCREEN_PREF) === 'pass' ? 'pass' : 'station');
export const saveScreen = (s: Screen) => savePref(SCREEN_PREF, s);

/** 页签：总控 →（两个档口以上时）全部档口 → 各档口 → 设置；只有一个档口时「全部档口」就是它，不另列（照旧版） */
export const deskTabs = (stations: readonly KitchenStation[]): DeskTab[] => ['all', ...(stations.length > 1 ? (['every'] as const) : []), ...stations.map((s) => s.id), 'cfg'];

/** Tab / Shift+Tab 换档口：总控 → 全部档口 → 各档口 → 设置 → 总控 */
export function nextTab(tabs: readonly DeskTab[], cur: DeskTab, delta: number): DeskTab {
  if (!tabs.length) return 'all';
  const i = Math.max(0, tabs.indexOf(cur));
  return tabs[(i + delta + tabs.length) % tabs.length]!;
}

/** 敲的像不像一张手牌号（印着的牌号）：刷卡、敲牌号都按它筛 */
export const normTag = (s: string) => toHalfWidth(s).trim().toUpperCase();

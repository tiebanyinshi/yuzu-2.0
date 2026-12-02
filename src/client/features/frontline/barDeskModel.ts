// 吧台新版（BarDeskPage）的纯逻辑：出品单按「一单 · 一个出品口」合成一张卡、这一单到哪一步了、在哪一栏、先后、超时、
// 空格推进一步要动哪几杯、撤一杯按什么规矩、敲的字对不对得上。不发请求、不依赖 React，单元用例 tests/frontline-bar.test.ts。
import { kitchenElapsed, type KitchenBoard, type KitchenItem, type KitchenStatus } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { toHalfWidth } from '@shared/halfwidth';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { whereOf } from './kitchenDeskModel';

/** 这一页管的两个出品口（需求方第 7 条 B：Tab 换水吧 / 果吧） */
export type BarOutlet = 'water' | 'fruit';
export const BAR_OUTLETS: readonly BarOutlet[] = ['water', 'fruit'];
export const BAR_OUTLET_LABELS: Record<BarOutlet, string> = { water: '水吧', fruit: '果吧' };
export const isBarOutlet = (o: unknown): o is BarOutlet => o === 'water' || o === 'fruit';

/** 一单走到哪一步：待制作（都没开始）→ 制作中 → 待取餐（做好了）→ 已取；都撤了是已撤 */
export type TicketState = 'queued' | 'cooking' | 'done' | 'served' | 'gone';
export const STATE_LABELS: Record<TicketState, string> = { queued: '待制作', cooking: '制作中', done: '待取餐', served: '已取', gone: '已撤' };
export const CUP_STATE_LABELS: Record<KitchenStatus, string> = { queued: '待制作', cooking: '制作中', done: '做好了', served: '已取', cancelled: '已撤' };

/** 栏：制作（待制作 + 制作中）、待取餐两栏并排，已取、已撤收在页签（需求方第 1 条 B） */
export type BarTab = 'make' | 'ready' | 'served' | 'gone';
export const BAR_TABS: readonly BarTab[] = ['make', 'ready', 'served', 'gone'];
export const TAB_LABELS: Record<BarTab, string> = { make: '制作', ready: '待取餐', served: '已取', gone: '已撤' };
export const TAB_OF: Record<TicketState, BarTab> = { queued: 'make', cooking: 'make', done: 'ready', served: 'served', gone: 'gone' };

/** 一张卡：同一单（出品单号）里同一个出品口的饮品 */
export interface BarTicket {
  key: string;
  orderNo: string;
  outlet: BarOutlet;
  /** 这一单这个出品口的每一杯（一行一杯；老单一行几杯的照样一行），按下单先后 */
  items: KitchenItem[];
  /** 没撤的 */
  live: KitchenItem[];
  state: TicketState;
  createdAt: string;
  /** 最近一杯做好、取走、撤掉的时刻（已取、已撤两栏按它排） */
  doneAt: string | null;
  servedAt: string | null;
  where: string;
  tagCode: string | null;
  tableName: string | null;
  guest: string;
  visitId: number | null;
  tableSessionId: number | null;
  orderNote: string;
  urgent: boolean;
  /** 标了等叫、还没开始做的几杯 */
  held: KitchenItem[];
  visitClosed: boolean;
  postedByName: string;
}

const latest = (list: (string | null)[]) =>
  list
    .filter((x): x is string => !!x)
    .sort()
    .at(-1) ?? null;

/** 一单的状态：都撤了 = 已撤；还有制作中的 = 制作中；还有待制作的 = 待制作；还有做好没取的 = 待取餐；都取了 = 已取（同 8.2.19 叫号屏的算法，只是把「制作中」拆成两步） */
export function ticketState(items: readonly Pick<KitchenItem, 'status'>[]): TicketState {
  const live = items.filter((k) => k.status !== 'cancelled');
  if (!live.length) return 'gone';
  if (live.some((k) => k.status === 'cooking')) return 'cooking';
  if (live.some((k) => k.status === 'queued')) return 'queued';
  if (live.some((k) => k.status === 'done')) return 'done';
  return 'served';
}

/** 看板里这个出品口的饮品合成一张一张的卡（手工的临时项目没有出品口，不在这一页） */
export function barTickets(board: Pick<KitchenBoard, 'items'>, outlet: BarOutlet): BarTicket[] {
  const by = new Map<string, KitchenItem[]>();
  for (const k of board.items) {
    if (k.outlet !== outlet) continue;
    const list = by.get(k.orderNo) ?? [];
    list.push(k);
    by.set(k.orderNo, list);
  }
  return [...by.entries()].map(([orderNo, raw]) => {
    const items = [...raw].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
    const live = items.filter((k) => k.status !== 'cancelled');
    const first = items[0]!;
    return {
      key: `${outlet}:${orderNo}`,
      orderNo,
      outlet,
      items,
      live,
      state: ticketState(items),
      createdAt: first.createdAt,
      doneAt: latest(items.map((k) => k.doneAt)),
      servedAt: latest(items.map((k) => k.servedAt)),
      where: whereOf(first),
      tagCode: first.tagCode,
      tableName: first.tableName,
      guest: first.guest,
      visitId: first.visitId,
      tableSessionId: first.tableSessionId,
      orderNote: items.find((k) => k.orderNote)?.orderNote ?? '',
      urgent: live.some((k) => !!k.urgent),
      held: live.filter((k) => k.status === 'queued' && !!k.hold),
      visitClosed: items.some((k) => k.visitClosed),
      postedByName: first.postedByName,
    };
  });
}

/** 一栏里的卡：制作栏加急的在前、再按下单先后；待取餐按下单先后；已取、已撤最近的在前 */
export function tabList(tickets: readonly BarTicket[], tab: BarTab): BarTicket[] {
  const list = tickets.filter((t) => TAB_OF[t.state] === tab);
  if (tab === 'served') return list.sort((a, b) => (b.servedAt ?? b.createdAt).localeCompare(a.servedAt ?? a.createdAt));
  if (tab === 'gone') return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return list.sort((a, b) => (tab === 'make' ? Number(b.urgent) - Number(a.urgent) : 0) || a.createdAt.localeCompare(b.createdAt) || a.orderNo.localeCompare(b.orderNo));
}

/** 等了多久标红（需求方第 5 条 A：照柚子一个数，后台「下单多少分钟还没出餐标红」，默认 15）：待制作、制作中的从下单算 */
export const ticketLate = (t: Pick<BarTicket, 'state' | 'createdAt'>, now: number, warnMinutes: number) =>
  (t.state === 'queued' || t.state === 'cooking') && kitchenElapsed(t.createdAt, now) >= warnMinutes;

/** 卡片上的一句时间：等了 N 分钟 / 做好 N 分钟 / 已取 时刻 / 已撤 */
export function ticketClock(t: BarTicket, now: number, hm: (iso: string) => string): string {
  if (t.state === 'done') return `做好 ${kitchenElapsed(t.doneAt ?? t.createdAt, now)} 分钟`;
  if (t.state === 'served') return t.servedAt ? `已取 ${hm(t.servedAt)}` : '已取';
  if (t.state === 'gone') return '已撤';
  return `等了 ${kitchenElapsed(t.createdAt, now)} 分钟`;
}

/** 卡片上的一行一杯：第几杯 / 一共几杯（一行几杯的老单写「1–2/3」） */
export function cupRows(t: Pick<BarTicket, 'items'>): { k: KitchenItem; seq: string }[] {
  const total = t.items.reduce((n, k) => n + k.quantity, 0);
  let at = 0;
  return t.items.map((k) => {
    const from = at + 1;
    at += k.quantity;
    return { k, seq: `${k.quantity > 1 ? `${from}–${at}` : from}/${total}` };
  });
}

/** 出品单号的后半截（CD20261201-0004 → 0004），果吧单、还没取到取餐号的水吧单用它 */
export const orderTail = (orderNo: string) => orderNo.split('-').at(-1) ?? orderNo;

/** 卡片的号：水吧照柚子的取餐号（需求方第 6 条 A：A012）；果吧不发取餐号，写「果吧单 0004」；水吧单的取餐号还没取到写「单 0004」 */
export function ticketLabel(t: Pick<BarTicket, 'outlet' | 'orderNo'>, pickupNo: number | null | undefined): string {
  if (t.outlet === 'fruit') return `果吧单 ${orderTail(t.orderNo)}`;
  return pickupNo ? pickupLabel(pickupNo) : `单 ${orderTail(t.orderNo)}`;
}

/** 敲的取餐号（A012、a12、012、12）是几号；不像取餐号的为 null */
export function parsePickupNo(raw: string): number | null {
  const m = /^A?(\d{1,4})$/i.exec(toHalfWidth(raw).trim());
  return m ? Number(m[1]) || null : null;
}

export const normTag = (s: string) => toHalfWidth(s).trim().toUpperCase();

/** 敲的字对不对得上这一单：取餐号（A012 / 12）、单号、手牌号、桌号、饮品名（首字母或原文） */
export function ticketMatches(t: BarTicket, query: string, pickupNo: number | null | undefined): boolean {
  const q = normalizeQuery(toHalfWidth(query));
  if (!q) return true;
  const n = parsePickupNo(query);
  if (n !== null && pickupNo === n) return true;
  return matchesQuery(q, [pickupNo ? pickupLabel(pickupNo) : '', orderTail(t.orderNo), t.tagCode ?? '', t.tableName ?? '', ...t.items.map((k) => k.name)]);
}

// ───────────── 空格推进一步 ─────────────

export type AdvanceAction = 'start' | 'done' | 'serve';
export const ADVANCE_LABELS: Record<AdvanceAction, string> = { start: '开始做', done: '做好了', serve: '已取餐' };

/**
 * 空格推进这一单（照原型 bAdvance）：待制作 → 开始做；制作中 → 做好了（还没开始的几杯一起做好，柚子照旧版允许待做直接出餐）；
 * 待取餐 → 已取。标了等叫的几杯不动（页面先问起不起做）。没有能推的写原因
 */
export function advancePlan(t: BarTicket): { action: AdvanceAction; cups: KitchenItem[] } | { reason: string } {
  const free = t.live.filter((k) => !(k.status === 'queued' && k.hold));
  // 同一单里有等叫的几杯时，卡片照旧按「待制作」留在制作栏；没等叫的几杯按它们自己到哪一步往下推，
  // 做好了照样能取餐，等叫的那几杯不动（Codex 审查 8ad0089：原来做好以后卡在「都在等叫」，没等叫的取不了）
  if (t.state === 'queued' && t.held.length && free.length) {
    const own = ticketState(free);
    if (own === 'done') return { action: 'serve', cups: free.filter((k) => k.status === 'done') };
    if (own === 'served') return { reason: '没等叫的都取走了，剩下的在等叫' };
  }
  if (t.state === 'queued') {
    const cups = free.filter((k) => k.status === 'queued');
    return cups.length ? { action: 'start', cups } : { reason: '都在等叫' };
  }
  if (t.state === 'cooking') return { action: 'done', cups: free.filter((k) => k.status === 'queued' || k.status === 'cooking') };
  if (t.state === 'done') return { action: 'serve', cups: t.live.filter((k) => k.status === 'done') };
  return { reason: t.state === 'served' ? '已经取走了，没有下一步' : '已经撤了，没有下一步' };
}

/** 推了一步以后这一杯应该是什么样（重新取看板时核对「到底推上了没有」） */
export const advancedStatus: Record<AdvanceAction, readonly KitchenStatus[]> = { start: ['cooking', 'done', 'served'], done: ['done', 'served'], serve: ['served'] };

// ───────────── 撤一杯（需求方第 3 条 A、第 4 条 A） ─────────────

/**
 * 撤饮品按这一杯的状态分（照原型 bVoid，需求方第 4 条 A）：
 *   · queued 排队中：直接撤（柚子的退菜要写一句原因，给几个常用的选）；
 *   · cooking 制作中：先选责任方；
 *   · done / served 做好的、已取的：选责任方、写原因，再经理当场授权（柚子现成），或提交审批（暂未开放）
 */
export type VoidKind = 'direct' | 'blame' | 'grant';
export function voidKind(status: KitchenStatus): VoidKind | null {
  if (status === 'queued') return 'direct';
  if (status === 'cooking') return 'blame';
  if (status === 'done' || status === 'served') return 'grant';
  return null;
}

/** 撤单常用的原因（照原型 WHY；也能自己敲） */
export const BAR_VOID_REASONS: readonly string[] = ['客人不要了', '做错了', '等太久不要了', '点错了', '饮品质量'];
/** 口味备注常用的几句（照原型 NOTE_WORDS） */
export const BAR_NOTE_WORDS: readonly string[] = ['去冰', '少冰', '少糖', '不要吸管', '打包带走'];

/** 加料是按 n 杯算的（每杯几份 × n）：主饮品被限量压到 fit 杯时，加料跟着按杯数缩（Codex 审查 ed038fe） */
export const addonsForCups = <T extends { quantity: number }>(addons: readonly T[], n: number, fit: number): T[] =>
  addons.map((x) => ({ ...x, quantity: n > 0 ? Math.round((x.quantity * fit) / n) : 0 }));

/** 改一杯的杯数：吧台的加料是按杯算的（选规格时每杯几份 × 杯数），挂在这一杯上的加料跟着按杯数改，至少留 1 份（Codex 审查 e758adc） */
export function withCups<T extends { key: string; quantity: number; addonOf?: string }>(cart: readonly T[], key: string, cups: number): T[] {
  const from = cart.find((x) => x.key === key)?.quantity ?? 0;
  if (from <= 0) return [...cart];
  return cart.map((x) => (x.key === key ? { ...x, quantity: cups } : x.addonOf === key ? { ...x, quantity: Math.max(1, Math.round((x.quantity * cups) / from)) } : x));
}

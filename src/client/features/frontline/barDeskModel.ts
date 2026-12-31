// 吧台新版（BarDeskPage）的纯逻辑：出品单按「一单 · 一个出品口」合成一张卡、这一单到哪一步了、在哪一栏、先后、超时、
// 空格推进一步要动哪几杯、撤一杯按什么规矩、敲的字对不对得上；餐饮第 1 步（docs/FRONTLINE_MERGE.md 第 3 节）照旧版补的：
// F4 撤回一步、新单高亮、F5 待做直接做好、全店今日、套餐在水吧果吧做的子项单、按档口看、送到哪张桌。
// 不发请求、不依赖 React，单元用例 tests/frontline-bar.test.ts。
import { kitchenElapsed, servedTrackedFor, type KitchenBoard, type KitchenItem, type KitchenPartItem, type KitchenStation, type KitchenStatus } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { toHalfWidth } from '@shared/halfwidth';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { FRESH_MS, spotNote, whereOf } from './kitchenDeskModel';

/** 这一页管的两个出品口（需求方第 7 条 B：Tab 换水吧 / 果吧） */
export type BarOutlet = 'water' | 'fruit';
export const BAR_OUTLETS: readonly BarOutlet[] = ['water', 'fruit'];
export const BAR_OUTLET_LABELS: Record<BarOutlet, string> = { water: '水吧', fruit: '果吧' };
export const isBarOutlet = (o: unknown): o is BarOutlet => o === 'water' || o === 'fruit';

/** 一单走到哪一步：待制作（都没开始）→ 制作中 → 待取餐（做好了）→ 已取；都撤了是已撤 */
export type TicketState = 'queued' | 'cooking' | 'done' | 'served' | 'gone';
export const STATE_LABELS: Record<TicketState, string> = { queued: '待制作', cooking: '制作中', done: '待取餐', served: '已取', gone: '已撤' };
export const CUP_STATE_LABELS: Record<KitchenStatus, string> = { queued: '待制作', cooking: '制作中', done: '做好了', served: '已取', cancelled: '已撤' };

/** 栏：制作中（待制作 + 制作中）、待取餐、已取、已撤各是一页，点一下或 ← → 切换（水吧功能变更需求第 3 条：制作中、待取餐不再并排） */
export type BarTab = 'make' | 'ready' | 'served' | 'gone';
export const BAR_TABS: readonly BarTab[] = ['make', 'ready', 'served', 'gone'];
export const TAB_LABELS: Record<BarTab, string> = { make: '制作中', ready: '待取餐', served: '已取', gone: '已撤' };
export const TAB_OF: Record<TicketState, BarTab> = { queued: 'make', cooking: 'make', done: 'ready', served: 'served', gone: 'gone' };

/** 一张卡：同一单（出品单号）里同一个出品口的饮品 */
export interface BarTicket {
  kind: 'ticket';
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
  /** 送到哪（小程序扫了桌码的「送 A3 桌」、送达房号「送到房 8201」）；where 已经写了的为空 */
  deliver: string;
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
      kind: 'ticket' as const,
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
      deliver: deliverNote(live.find((k) => k.deliverRoom || k.deliverTo) ?? live.find((k) => k.guestAt) ?? first),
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

/**
 * 每一单的取餐号（单号 → 号）：8.3.46 起看板的每一杯带 pickupNo（吧台接口清单第 1 项），一单的几杯同一个号；
 * 桌台的、果吧的、没有水吧饮品的单为 null
 */
export function pickupNosOf(board: Pick<KitchenBoard, 'items'> | null | undefined): Map<string, number | null> {
  const map = new Map<string, number | null>();
  for (const k of board?.items ?? []) if (k.pickupNo != null || !map.has(k.orderNo)) map.set(k.orderNo, k.pickupNo ?? null);
  return map;
}

/**
 * 送到哪（照旧版出品单）：送达房号写「送到房 8201」，小程序扫了桌码的写「送 A3 桌」（「客房 …」照原文）；卡上的 where 已经是这个地方的不重复。
 * 没说送到哪、客人在台位或床位上的写「人在 R201」（试营业前排查，2026-12-31：只写手牌，端过去找不到人）
 */
export function deliverNote(k: Pick<KitchenItem, 'tableName' | 'tagCode' | 'deliverRoom' | 'deliverTo' | 'guestAt'>): string {
  const where = whereOf(k);
  if (k.deliverRoom) return where === `房 ${k.deliverRoom}` ? '' : `送到房 ${k.deliverRoom}`;
  if (!k.deliverTo) return spotNote(k);
  // 房态里点的送到房里，服务端记的是「房 Q201」；不是桌（试营业前排查，2026-12-31：卡上写「送 房 Q201 桌」）
  const to = /^(客房|房 )/.test(k.deliverTo) ? k.deliverTo : `${k.deliverTo} 桌`;
  return where === to ? '' : `送 ${to}`;
}

/** 拼进「送到……」里的地方：「送到房 8201」→ 房 8201，「送 A3 桌」→ A3 桌，「人在 R201」→ R201（手牌 A8077）；都没有的写给谁 */
export const bringTo = (t: Pick<BarTicket, 'where' | 'deliver'>): string =>
  t.deliver.startsWith('人在') ? `${t.deliver.replace(/^人在/, '')}（${t.where}）` : t.deliver ? t.deliver.replace(/^送到?\s*/, '') : t.where;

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

export const normTag = (s: string) => toHalfWidth(s).trim().toUpperCase();

/** 门店的桌名；没开桌台点单的是空的，还没取到为 null */
export type TableNames = readonly { name: string }[] | null;
/**
 * 敲的正好是一张桌的桌名（试营业前排查，2026-12-31）：正式桌名就是 A01–A12，取餐号屏上印 A 加三位数（A001）。桌台还没取到时，
 * A 加一两位数先当桌名，不猜成取餐号——猜错了选中的是别人那一单，再按空格就把它记成已取
 */
export function tableNamed(raw: string, tables: TableNames): boolean {
  const name = normTag(raw);
  return tables ? tables.some((x) => normTag(x.name) === name) : /^A\d{1,2}$/.test(name);
}

/** 敲的取餐号（A012、a12、012、12）是几号；不像取餐号的、正好是桌名的为 null */
export function parsePickupNo(raw: string, tables: TableNames = []): number | null {
  if (tableNamed(raw, tables)) return null;
  const m = /^A?(\d{1,4})$/i.exec(toHalfWidth(raw).trim());
  return m ? Number(m[1]) || null : null;
}

/** 敲的字对不对得上这一单：取餐号（A012 / 12）、单号、手牌号、桌号、饮品名（首字母或原文）；敲的是桌名的只看那一桌（不带上取餐号 A010–A019） */
export function ticketMatches(t: BarTicket, query: string, pickupNo: number | null | undefined, tables: TableNames = []): boolean {
  const q = normalizeQuery(toHalfWidth(query));
  if (!q) return true;
  if (tableNamed(query, tables)) return [t.tableName, t.tagCode].some((c) => !!c && normTag(c) === normTag(query));
  const n = parsePickupNo(query);
  if (n !== null && pickupNo === n) return true;
  return matchesQuery(q, [pickupNo ? pickupLabel(pickupNo) : '', orderTail(t.orderNo), t.tagCode ?? '', t.tableName ?? '', ...t.items.map((k) => k.name)]);
}

// ───────────── 空格推进一步 ─────────────

export type AdvanceAction = 'start' | 'done' | 'serve';
/** 按钮、「刚刚」里写的：这一单到哪一步了 */
export const ADVANCE_LABELS: Record<AdvanceAction, string> = { start: '开始做', done: '做好了', serve: '已取餐' };
/** 拼在句子里用的动词（撤回一步也走同一套话） */
export const STEP_VERBS: Record<AdvanceAction | 'undo', string> = { start: '开始做', done: '做好', serve: '取餐', undo: '撤回' };

/**
 * 一步没推上、或没收到回话时的几句话（空格、F5、F4、套餐的子项单共用）。用动词拼（试营业前排查，2026-12-31：
 * 原来拿「做好了」「已取餐」去拼，写成「做好了了没有不确定」「没做好了上」「已经已取餐了」）。again 是再按哪个键
 */
export const stepTexts = (action: AdvanceAction | 'undo', label: string, unit: string, again: string) => {
  const verb = STEP_VERBS[action];
  const press = `再按一次${/^[A-Z]/.test(again) ? ' ' : ''}${again}`;
  return {
    /** 被拒绝（原因另写） */
    refused: `${label} 没记上「${verb}」`,
    /** 断网、超时、服务器出错 */
    unsure: `${label}：${verb}了没有不确定`,
    /** 重新取了一次看板：total 杯里 got 杯推上了 */
    found: (got: number, total: number) =>
      got >= total
        ? `刚重新取了一次，已经${verb}了（不用再按）`
        : got
          ? `刚重新取了一次，${got} ${unit}已经${verb}，还有 ${total - got} ${unit}没有：${press}`
          : `刚重新取了一次，还没${verb}：${press}`,
  };
};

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

/** 单里几杯：小料跟着它那杯饮品走，不另算（下单键、换人、Esc 问的、提交时写的都用它；原来下单键把小料也算成杯数，试营业前排查 2026-12-31） */
export const cupsOf = (cart: readonly { quantity: number; addonOf?: string }[]): number => cart.reduce((n, l) => (l.addonOf ? n : n + l.quantity), 0);

/** 改一杯的杯数：吧台的加料是按杯算的（选规格时每杯几份 × 杯数），挂在这一杯上的加料跟着按杯数改，至少留 1 份（Codex 审查 e758adc） */
export function withCups<T extends { key: string; quantity: number; addonOf?: string }>(cart: readonly T[], key: string, cups: number): T[] {
  const from = cart.find((x) => x.key === key)?.quantity ?? 0;
  if (from <= 0) return [...cart];
  return cart.map((x) => (x.key === key ? { ...x, quantity: cups } : x.addonOf === key ? { ...x, quantity: Math.max(1, Math.round((x.quantity * cups) / from)) } : x));
}

// ───────────── 照旧版补的（餐饮第 1 步，docs/FRONTLINE_MERGE.md 第 3 节） ─────────────

/** 新单高亮（照旧版：下单 60 秒内的套一圈黄，时长与后厨出品同一个）：还在制作栏的才亮 */
export const ticketFresh = (t: { state: TicketState; createdAt: string }, now: number) => (t.state === 'queued' || t.state === 'cooking') && now - new Date(t.createdAt).getTime() < FRESH_MS;

/** 全店今日（照旧版厨房屏一行；服务端的数是全店的，不分出品口、档口） */
export const todayLine = (t: KitchenBoard['today']) =>
  `全店今日 ${t.orders} 单 · ${t.dishes} 份 · 已上 ${t.served} · 退 ${t.cancelled}${t.avgMinutes !== null ? ` · 平均 ${t.avgMinutes} 分钟出餐` : ''}`;

/** F5 直接做好（照旧版「待做」栏的「出餐」）：待制作的一单跳过开始做，没等叫的几杯一起做好；制作中的照空格；做好了的不取餐（那是空格） */
export function finishPlan(t: BarTicket): ReturnType<typeof advancePlan> {
  const plan = advancePlan(t);
  if (!('action' in plan)) return plan;
  if (plan.action === 'serve') return { reason: '已经做好了；客人取走按空格（已取餐）' };
  if (plan.action !== 'start') return plan;
  return { action: 'done', cups: t.live.filter((k) => (k.status === 'queued' && !k.hold) || k.status === 'cooking') };
}

/** F4 撤回一步的一杯：现在是什么样、撤回到什么样（服务端带着看到的状态核对，连按两下不会撤两步） */
export type UndoCup = { k: KitchenItem; seq: string; from: KitchenStatus; servedQty: number; to: KitchenStatus };

/** 这一杯撤回一步到哪（照服务端 kitchenAction undo）：制作中 → 待制作；做好了 → 制作中（没开始过的回待制作；先取了几份的只清掉取了的）；已取 → 做好了 */
export function undoTo(k: Pick<KitchenItem, 'status' | 'startedAt' | 'servedQty'>): KitchenStatus | null {
  if (k.status === 'cooking') return 'queued';
  if (k.status === 'done') return (k.servedQty ?? 0) > 0 ? 'done' : k.startedAt ? 'cooking' : 'queued';
  if (k.status === 'served') return 'done';
  return null;
}

/** 撤回以后这一杯算撤上了没有（重新取看板时核对）：到了该到的状态，做好了的还要取了的清零 */
export const undoReached = (c: Pick<UndoCup, 'to'>, now: { status: KitchenStatus; servedQty?: number }) => now.status === c.to && (c.to !== 'done' || (now.servedQty ?? 0) === 0);

/**
 * F4 撤回这一单一步（照旧版每道菜的「撤回」「撤回上菜」）：能撤的是没撤的、在做的、做好的；已取的只有后台要划菜时
 * （没开「出餐即算上菜」）能撤——开着时已取是做好时自动记的，旧版也不给撤。group 是这一单自己那一步的几杯（默认一起撤），all 是能撤的每一杯
 */
export function undoPlanOf(t: BarTicket, trackServedRule: boolean): { group: UndoCup[]; all: UndoCup[] } | { reason: string } {
  // 水吧、果吧的已取是客人取走（送到）时按的（水吧功能变更需求第 2 条），不管后台「出餐即算上菜」都能撤回
  const trackServed = servedTrackedFor(t.outlet, trackServedRule);
  if (t.state === 'gone') return { reason: '已经撤了' };
  if (t.state === 'served' && !trackServed) return { reason: '后台开着「出餐即算上菜」：已取是做好时自动记的，不在这里撤' };
  const all: UndoCup[] = [];
  for (const { k, seq } of cupRows(t)) {
    const to = undoTo(k);
    if (!to || (k.status === 'served' && !trackServed)) continue;
    all.push({ k, seq, from: k.status, servedQty: k.servedQty ?? 0, to });
  }
  if (!all.length) return { reason: t.state === 'queued' ? '还没开始做，没有可以撤回的' : '没有可以撤回的' };
  const own = all.filter((c) => c.from === t.state);
  return { group: own.length ? own : all.filter((c) => c.from === all[0]!.from), all };
}

/** 撤回这几杯以后这一单到哪一步（撤完换到那一栏） */
export const stateAfter = (t: Pick<BarTicket, 'items'>, cups: readonly Pick<UndoCup, 'k' | 'to'>[]): TicketState =>
  ticketState(t.items.map((k) => ({ status: cups.find((c) => c.k.id === k.id)?.to ?? k.status })));

// ───────────── 套餐在水吧、果吧做的子项单（8.1.17 BW7） ─────────────

/**
 * 子项单是哪个出品口的：看板的子项单不带出品口，按菜品找——同名、同档口的那道菜的出品口；找不到的按档口：
 * 这个档口挂的菜全是水吧（或全是果吧）的就算那个出品口。都不是的不在吧台（在后厨档口屏）
 */
export function partOutlet(board: Pick<KitchenBoard, 'dishes'>, p: Pick<KitchenPartItem, 'name' | 'stationId'>): BarOutlet | null {
  const named = board.dishes.find((d) => d.name === p.name && d.stationId === p.stationId);
  if (named) return isBarOutlet(named.outlet) ? named.outlet : null;
  const here = board.dishes.filter((d) => d.stationId === p.stationId);
  const o = here[0]?.outlet;
  return isBarOutlet(o) && here.every((d) => d.outlet === o) ? o : null;
}

/** 吧台上的一张子项单：在制作栏（待做、制作中）或待取餐栏（做好了，随套餐上、不叫号） */
export interface BarPart {
  kind: 'part';
  key: string;
  p: KitchenPartItem;
  outlet: BarOutlet;
  state: TicketState;
  createdAt: string;
  where: string;
  tagCode: string | null;
  tableName: string | null;
}
/** 制作屏上的一张卡：一单饮品，或套餐里的一样 */
export type BarCard = BarTicket | BarPart;

/** 一张卡现在什么样（每一杯到哪一步、取了几份）：推上了、屏还没换过来时认得出还是推之前的样子（deskStepGuard.ts） */
export const cardMark = (c: BarCard): string => (c.kind === 'part' ? c.p.status : c.items.map((k) => `${k.id}${k.status}${k.servedQty ?? 0}`).join());

/** 这个出品口（选了档口的只要这个档口）的子项单；退了的不列 */
export function barParts(board: Pick<KitchenBoard, 'dishes' | 'parts'>, outlet: BarOutlet, station: number | 'all'): BarPart[] {
  return (board.parts ?? [])
    .filter((p) => p.status !== 'cancelled' && (station === 'all' || p.stationId === station) && partOutlet(board, p) === outlet)
    .map((p) => ({
      kind: 'part',
      key: `part:${p.id}`,
      p,
      outlet,
      state: p.status === 'cancelled' ? 'gone' : p.status,
      createdAt: p.createdAt,
      where: whereOf(p),
      tagCode: p.tagCode,
      tableName: p.tableName,
    }));
}

/** 一栏里的卡（饮品 + 子项单）：子项单只在制作、待取餐两栏，和饮品一起按下单先后（加急的饮品照样在前） */
export function tabCards(tickets: readonly BarTicket[], parts: readonly BarPart[], tab: BarTab): BarCard[] {
  const list = tabList(tickets, tab);
  const mine = parts.filter((x) => TAB_OF[x.state] === tab);
  if (!mine.length) return list;
  const urgent = (c: BarCard) => Number(c.kind === 'ticket' && tab === 'make' && c.urgent);
  return [...list, ...mine].sort((a, b) => urgent(b) - urgent(a) || a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key));
}

/** 敲的字对不对得上这一样子项单：名字、套餐名、手牌号、桌号 */
export const partMatches = (x: BarPart, query: string) => matchesQuery(normalizeQuery(toHalfWidth(query)), [x.p.name, x.p.comboName, x.p.tagCode ?? '', x.p.tableName ?? '']);

// ───────────── 按档口看（照旧版厨房屏的档口，一个出品口几个档口的一台屏看一个） ─────────────

/** 这个出品口的档口：启用的、挂着这个出品口的菜，或今天有这个出品口的单、子项单的；按后台的先后 */
export function barStations(board: Pick<KitchenBoard, 'stations' | 'dishes' | 'items' | 'parts'>, outlet: BarOutlet): KitchenStation[] {
  const ids = new Set<number>([
    ...board.dishes.filter((d) => d.outlet === outlet).map((d) => d.stationId),
    ...board.items.filter((k) => k.outlet === outlet).map((k) => k.stationId),
    ...(board.parts ?? []).filter((p) => partOutlet(board, p) === outlet).map((p) => p.stationId),
  ]);
  return board.stations.filter((s) => s.active && ids.has(s.id)).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

/** 这台屏每个出品口看哪个档口（只记在这台设备上）；没记、记坏了的看全部 */
export type StationPref = Partial<Record<BarOutlet, number>>;
export function parseStationPref(raw: string | null): StationPref {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== 'object') return {};
    const out: StationPref = {};
    for (const o of BAR_OUTLETS) {
      const id = (v as Record<string, unknown>)[o];
      if (typeof id === 'number' && Number.isInteger(id) && id > 0) out[o] = id;
    }
    return out;
  } catch {
    return {};
  }
}
/**
 * 现在看的档口：记的那个还在这个出品口的档口里才算，否则看全部。只剩一个档口的也看全部：那排档口不显示、F3 不让换，
 * 停用了的档口还有没做完的单照样要列出来（停用的不在 barStations 里）
 */
export const pickStation = (pref: StationPref, outlet: BarOutlet, stations: readonly Pick<KitchenStation, 'id'>[]): number | 'all' => {
  const id = pref[outlet];
  return id !== undefined && stations.length > 1 && stations.some((s) => s.id === id) ? id : 'all';
};
/** F3 换档口：全部 → 第一个 → … → 最后一个 → 全部 */
export function nextStation(cur: number | 'all', stations: readonly Pick<KitchenStation, 'id'>[]): number | 'all' {
  if (!stations.length) return 'all';
  const i = cur === 'all' ? -1 : stations.findIndex((s) => s.id === cur);
  return i + 1 >= stations.length ? 'all' : stations[i + 1]!.id;
}

// 「没加上的单」的本机一份（防并发第二期 BK16，docs/PENDING_DECISIONS.md「防并发」）：加项目、点单、加钟被明确拒绝（客人刚被别处结了账、
// 价格变了、断网没发出去……）以后记一条，顶上一直列着，直到同样的东西加上了，或员工点「不用加了」。只是提醒：
//   · 不是「结果待确认」——这几笔都没有入账，不能也不用查回、重提；要加回到原来那一页重新加（那时重新核对价格、手牌）；
//   · 只记在这台设备的这个浏览器里，换人登录、刷新以后还在；别处加上了的这里不知道，由员工点掉；
//   · 本机存不了时只记在这一页（刷新就没了），不影响下单。
import { useSyncExternalStore } from 'react';
import { serverNowMs } from '../../lib/serverClock';
import type { FrontdeskPendingOp } from './pending';

/** 要加的东西：项目编号（i12）、临时项目名（c:清洁费）、加钟（s55）、新生乐园门票（park）→ 几份 */
type Wants = Record<string, number>;
type Op = Pick<FrontdeskPendingOp, 'key' | 'type' | 'url' | 'body' | 'visitId' | 'tagCodes' | 'summary' | 'amount' | 'staffName'> &
  Partial<Pick<FrontdeskPendingOp, 'visitIds' | 'sessionIds' | 'detail'>>;

export interface Unplaced {
  key: string;
  /** 哪家店的（同一台设备换了店不列） */
  storeId: number;
  /** 加给谁：来访 v12、开台 t5，都没有的按牌号 */
  target: string;
  wants: Wants;
  /** 在哪一页加的（「去处理」回那里） */
  href: string;
  /** 在点单页加的：那一页可能还记着这一单的菜篮（orderDeskCart.ts 的 keptCartFor） */
  orderPage?: boolean;
  tagCodes: string[];
  summary: string;
  detail?: string;
  amount: number | null;
  /** 为什么没加上（服务端写的） */
  message: string;
  staffName: string;
  at: string;
}

const STORE = 'yuzu.frontdeskUnplaced.v1';
const MAX = 30;
export const ORDER_PAGE = '/crm/dining/order';

const VISIT_URL = /^\/api\/frontdesk\/visits\/(\d+)\/charges$/;
const TABLE_URL = /^\/api\/dining\/tables\/sessions\/(\d+)\/orders$/;
const ROOM_URL = /^\/api\/room-center\/rooms\/([^/]+)\/(orders|goods|add-item|queue-item|extend)$/;
const OTHER_URLS: readonly string[] = ['/api/dining/orders', '/api/clockroom/dispatch', '/api/leisure/park-tickets'];

/**
 * 往账单上加东西的才算「单」：补单与下单、手牌点单、桌台点单、房里点单 / 零售 / 加项目 / 排队 / 加钟、派钟、新生乐园门票。
 * 补派（前台已经点了、还列在「待派钟」里）、换技师、换项目、整批项目安排（填好的留在那一页）不算，返回 null
 */
export function wantsOf(url: string, body: unknown): Wants | null {
  if (!VISIT_URL.test(url) && !TABLE_URL.test(url) && !ROOM_URL.test(url) && !OTHER_URLS.includes(url)) return null;
  const b = (body ?? {}) as { itemId?: number; quantity?: number; sessionId?: number; lines?: { itemId: number; quantity?: number }[]; customLines?: { name: string; quantity?: number }[] };
  const wants: Wants = {};
  const put = (k: string, n = 1) => (wants[k] = (wants[k] ?? 0) + n);
  for (const l of b.lines ?? []) put(`i${l.itemId}`, l.quantity);
  for (const l of b.customLines ?? []) put(`c:${l.name}`, l.quantity);
  if (b.itemId) put(`i${b.itemId}`, b.quantity);
  else if (b.sessionId) put(`s${b.sessionId}`, b.quantity);
  if (url === '/api/leisure/park-tickets') put('park');
  return Object.keys(wants).length ? wants : null;
}

export function targetOf(op: Omit<Op, 'key'>): string {
  const table = TABLE_URL.exec(op.url)?.[1] ?? op.sessionIds?.[0];
  if (table) return `t${table}`;
  const visit = op.visitId ?? VISIT_URL.exec(op.url)?.[1] ?? (op.body as { visitId?: number } | null)?.visitId ?? op.visitIds?.[0];
  return visit ? `v${visit}` : op.tagCodes.join('、');
}

/** 后来加上的（got）是不是把这一条要的都加上了：同一位客人（一桌）、同样的东西、份数够 */
const covers = (got: Wants, want: Wants) => Object.entries(want).every(([k, n]) => (got[k] ?? 0) >= n);

/** 「去处理」去哪：回到加的那一页，带上那张手牌、那一桌 */
export function hrefOf(op: Omit<Op, 'key'>, page: string): string {
  const table = TABLE_URL.exec(op.url)?.[1];
  const visit = VISIT_URL.exec(op.url)?.[1];
  const room = ROOM_URL.exec(op.url)?.[1];
  const q = new URLSearchParams();
  // 房间点单是从房态带着房间过去的：回房态选中那一间，再从那里点
  if (page === ORDER_PAGE && room) return `/crm/room-center?rk=${encodeURIComponent(room)}`;
  if (page === ORDER_PAGE) {
    if (table) q.set('table', table);
    else q.set('tag', op.tagCodes[0]?.split(' · ')[0] ?? '');
  } else if (page === '/crm/cashier' && visit) q.set('v', visit);
  else if (room) q.set('rk', /^\d/.test(room) ? `s${room}` : room);
  return q.size ? `${page}?${q}` : page;
}

const listeners = new Set<() => void>();
/** 填好的内容还在那一页上、那一页自己写着没加上的：顶上先不列，离开那一页（或内容没了）才列 */
const onPage = new Set<string>();
let list: Unplaced[] = [];
let raw: string | null | undefined;
let shown: { from: Unplaced[]; result: Unplaced[] } | null = null;

const isUnplaced = (x: unknown): x is Unplaced => {
  const u = x as Unplaced;
  return (
    !!u &&
    typeof u === 'object' &&
    [u.key, u.target, u.href, u.summary, u.message, u.staffName, u.at].every((s) => typeof s === 'string') &&
    // 只回门店自己的页面：本机存储别人改得到，不照里面写的地址跳到别处
    /^\/crm\/[\w/-]+(\?[^#]*)?$/.test(u.href) &&
    Number.isInteger(u.storeId) &&
    Array.isArray(u.tagCodes) &&
    u.tagCodes.every((t) => typeof t === 'string') &&
    (u.detail === undefined || typeof u.detail === 'string') &&
    (u.amount === null || Number.isInteger(u.amount)) &&
    !!u.wants &&
    typeof u.wants === 'object'
  );
};

function readAll(): Unplaced[] {
  let now: string | null;
  try {
    now = localStorage.getItem(STORE);
  } catch {
    return list; // 存储不可用：用这一页记着的
  }
  if (now === raw) return list;
  raw = now;
  try {
    const parsed: unknown = now ? JSON.parse(now) : [];
    list = Array.isArray(parsed) ? parsed.filter(isUnplaced) : [];
  } catch {
    list = [];
  }
  return list;
}

const emit = () => {
  shown = null;
  listeners.forEach((fn) => fn());
};

function write(next: Unplaced[]): void {
  list = next;
  try {
    const text = next.length ? JSON.stringify(next) : null;
    if (text === null) localStorage.removeItem(STORE);
    else localStorage.setItem(STORE, text);
    raw = localStorage.getItem(STORE); // 被静默丢弃的读回来还是原来的：接着用这一页记着的
  } catch {
    // 存不了：只记在这一页，照样提醒
  }
  emit();
}

/** 这一页上已经加上了、说了不用加的那几条：留着的菜篮不再放回来（stillUnplaced） */
const done = new Set<string>();
/** 这一条是不是还没加上（房态记着的那一单要不要放回来，roomDeskExtras.ts）；后台关了提醒的照旧算没加上 */
export const stillUnplaced = (key: string) => !done.has(key);

/** 记一条没加上的；同一位客人同样的东西又被拒绝，换成最新的那一条。不算「单」的返回 null */
export function noteUnplaced(op: Op, message: string, storeId: number, held: ReadonlySet<string> = new Set()): string | null {
  const wants = wantsOf(op.url, op.body);
  if (!wants) return null;
  const target = targetOf(op);
  const rest = readAll().filter((u) => !(u.target === target && (held.has(u.key) || covers(wants, u.wants))));
  const one: Unplaced = {
    key: op.key,
    storeId,
    target,
    wants,
    href: hrefOf(op, window.location.pathname),
    ...(window.location.pathname === ORDER_PAGE ? { orderPage: true } : {}),
    tagCodes: op.tagCodes,
    summary: op.summary,
    ...(op.detail ? { detail: op.detail } : {}),
    amount: op.amount,
    message,
    staffName: op.staffName,
    at: new Date(serverNowMs()).toISOString(),
  };
  write([...rest, one].slice(-MAX));
  return op.key;
}

function drop(gone: (u: Unplaced) => boolean): void {
  const all = readAll();
  const rest = all.filter((u) => !gone(u));
  if (rest.length === all.length) return;
  for (const u of all) if (!rest.includes(u)) done.add(u.key);
  write(rest);
}

/** 加上了（或员工点了「先不加」）：同一位客人里这一页刚被拒绝的那几条、东西一样的那几条都去掉 */
export function settleUnplaced(op: Omit<Op, 'key'>, held: ReadonlySet<string> = new Set()): void {
  const got = wantsOf(op.url, op.body);
  if (!got) return;
  const target = targetOf(op);
  drop((u) => u.target === target && (held.has(u.key) || covers(got, u.wants)));
}

export function dropUnplaced(keys: Iterable<string>): void {
  const gone = new Set(keys);
  drop((u) => gone.has(u.key));
}

/** 后台关掉了提醒：这家店记着的都清掉，免得以后打开了又列出很久以前的 */
export function clearUnplaced(storeId: number): void {
  const all = readAll();
  const rest = all.filter((u) => u.storeId !== storeId);
  if (rest.length !== all.length) write(rest);
}

/** 点单页放回了记着的菜篮（离开过再回来）：这一位在点单页没加上的那几条，由那一页接着管 */
export const fromOrderPage = (target: string) => readAll().flatMap((u) => (u.orderPage && u.target === target ? [u.key] : []));

export function setOnPage(key: string, on: boolean): void {
  if (on === onPage.has(key)) return;
  if (on) onPage.add(key);
  else onPage.delete(key);
  emit();
}

function snapshot(): Unplaced[] {
  const from = readAll();
  if (shown?.from !== from) shown = { from, result: from.filter((u) => !onPage.has(u.key)) };
  return shown.result;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => e.key === STORE && emit();
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** 顶上要列的 */
export const useUnplaced = () => useSyncExternalStore(subscribe, snapshot);

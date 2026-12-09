// 平板点餐页存在这台平板上的东西（浏览器 localStorage）：
//   · 这一次点餐（手牌、桌号、人数、没下单的菜、备注）：页面被系统刷新了还在；没人动超过设置的分钟数就不要了；
//   · 「结果待确认」的下单：提交前先记下操作编号与原请求（不含点单密码）并读回核对，保存不了就不发请求；
//     只有确认了结果（成功、门店系统明确拒绝、确认作废）才删。与前台的待确认记录同一套做法（frontdesk/pending.tsx），
//     只是重提、作废都要再输点单密码，所以密码不存在平板上；
//   · 这台平板上一次下单用的桌号（平板一般固定在一张桌上，下次预先填好）。

import { useSyncExternalStore } from 'react';
import type { DishSwapChoice } from '@shared/dishes';
import { MAX_TABLE_NAME } from '@shared/dining';
import { EMENU_MAX_GUESTS, type EmenuOrderBody } from '@shared/emenu';

export interface CartLine {
  itemId: number;
  dishId: number;
  quantity: number;
  /**
   * 8.1.17（BW9）：这一行的标识（同一道菜做法不同的另起一行；加料挂在主菜那一行上）——没选做法、加料的老样子没有，用 itemId；
   * 选的做法（名字）；加料挂在哪一行主菜上（那一行的 key）
   */
  key?: string;
  methods?: string[];
  addonOf?: string;
  /** 套餐换菜（8.1.17 BW7）：套餐里的哪一样换成哪一样 */
  swaps?: DishSwapChoice[];
}

/** 「未下单」一行的标识：老的一行（没选做法、加料）就是项目编号 */
export const cartKey = (l: Pick<CartLine, 'key' | 'itemId'>): string => l.key ?? String(l.itemId);

export interface Remark {
  avoid: string[];
  serve: string | null;
  custom: string;
}

export const EMPTY_REMARK: Remark = { avoid: [], serve: null, custom: '' };

export interface TableSession {
  visitId: number;
  tagCode: string;
  tableName: string;
  guests: number;
  /** 只填桌号的：下单前核对桌号时门店系统答的时刻（checkedAt），下单时带回 seenAt（#332）；断网的、带手牌的没有 */
  seenAt?: string;
}

interface SavedState {
  session: TableSession;
  cart: CartLine[];
  remark: Remark;
  /** 这一次点餐的语言（8.0.13；旧版本存下来的没有这一项，当中文） */
  lang?: 'zh' | 'en';
  touchedAt: number;
}

const STATE_KEY = 'yuzu.emenu.state.v1';
const TABLE_KEY = 'yuzu.emenu.table.v1';
const PENDING_KEY = 'yuzu.emenu.pending.v1';

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  const raw = value === null ? null : JSON.stringify(value);
  try {
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
    return localStorage.getItem(key) === raw;
  } catch {
    return false;
  }
}

/** 这一次点餐：maxIdleMs 之内动过的才要（0 为不限）；格式不对的当没有 */
export function loadState(maxIdleMs: number): SavedState | null {
  const s = read<SavedState>(STATE_KEY);
  if (!s || typeof s.session?.visitId !== 'number' || typeof s.session.tagCode !== 'string' || !Array.isArray(s.cart)) return null;
  if (maxIdleMs > 0 && Date.now() - (s.touchedAt ?? 0) > maxIdleMs) return null;
  return { session: s.session, cart: s.cart.filter((l) => l && l.quantity > 0), remark: { ...EMPTY_REMARK, ...s.remark }, lang: s.lang === 'en' ? 'en' : 'zh', touchedAt: s.touchedAt };
}

export function saveState(state: Omit<SavedState, 'touchedAt'> | null) {
  write(STATE_KEY, state ? { ...state, touchedAt: Date.now() } : null);
}

export const lastTable = () => read<string>(TABLE_KEY) ?? '';
export const rememberTable = (name: string) => void write(TABLE_KEY, name);

// ───────────────────────── 结果待确认 ─────────────────────────

export interface OrderOrigin {
  storeId: number;
  staffId: number;
}

export interface PendingOrder {
  key: string;
  /** 原请求（不含点单密码）：重新提交时原样再发 */
  body: EmenuOrderBody;
  /** 展示用：几份、多少钱 */
  quantity: number;
  createdAt: string;
  /** 断网时存在平板上、补发时门店系统明确拒绝了转过来的（餐厅第 3b 批）：拒绝的原因（中文） */
  refused?: string;
  /** 从离线队列转来时沿用原门店和原平板账号。 */
  origin?: OrderOrigin;
}

export function pendingIsHere(order: PendingOrder, here: OrderOrigin): boolean {
  if (order.origin) return order.origin.storeId === here.storeId && order.origin.staffId === here.staffId;
  // 旧版已转出的离线单没有来源，保留原记录，不能猜是哪家店。旧在线单照常处理。
  return order.body.queuedAt === undefined && order.refused === undefined;
}

/** 传给门店系统的是请求前提，原请求体及编号照旧。 */
export function orderUrl(path: string, origin?: OrderOrigin): string {
  return origin ? `${path}?pendingStoreId=${origin.storeId}&pendingStaffId=${origin.staffId}` : path;
}

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: PendingOrder | null = null;
/** 已有结论、但本机删不掉记录的编号：本页先当它没有 */
const settled = new Set<string>();

function current(): PendingOrder | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(PENDING_KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const p = raw ? (JSON.parse(raw) as PendingOrder) : null;
    cached = p && typeof p.key === 'string' && p.body && !settled.has(p.key) ? p : null;
  } catch {
    cached = null;
  }
  return cached;
}

function notify() {
  cachedRaw = undefined;
  listeners.forEach((fn) => fn());
}

/**
 * 提交前保存。saved 以外都不得发出请求：
 *   failed 存不进这台平板；other 这台平板上还有另一单结果待确认（不覆盖它——覆盖了那一单的编号就找不回来了）。
 */
export function savePending(p: PendingOrder): 'saved' | 'failed' | 'other' {
  const cur = current();
  if (cur?.key === p.key) {
    if (!cur.origin && !p.origin) return 'saved';
    if (!p.origin) return 'other';
    if (cur.origin) return pendingIsHere(cur, p.origin) ? 'saved' : 'other';
    // 旧版可能已另存待确认却未删原队列。只有同编号、同原请求才能补回来源。
    if (cur.body.queuedAt === undefined || JSON.stringify(cur.body) !== JSON.stringify(p.body)) return 'other';
    p = { ...cur, origin: p.origin };
  } else if (cur) {
    return 'other';
  }
  if (!write(PENDING_KEY, p)) return 'failed';
  notify();
  return 'saved';
}

export function removePending(key: string) {
  if (current()?.key !== key) return;
  if (!write(PENDING_KEY, null)) settled.add(key);
  notify();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === PENDING_KEY) {
      cachedRaw = undefined;
      fn();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** 这台平板上结果待确认的那一单（没有为 null）。没处理完之前这台平板不能再下新的一单 */
export function usePendingOrder(): PendingOrder | null {
  return useSyncExternalStore(subscribe, current, () => null);
}

// ───────────────────────── 断网存在平板上的单（餐厅第 3b 批） ─────────────────────────
//
// 平板连不上门店系统时，只填桌号的单先存在这里（存不下不让下），回到起始页给下一位；网通了按存下的先后自动补发（不再输点单密码，ZB20）。
// 补发成功才删；门店系统明确拒绝的转进「结果待确认」（那里由服务员查回、作废），那一格被占着的先留在这里、标上拒绝的原因。
// 断网期间别刷新页面：菜单在页面里，刷新就没了；存下的单还在，网通了打开页面照样补发。

export interface QueuedOrder {
  key: string;
  /** 原请求（带 queuedAt：平板上点下单的那一刻）：补发时原样发 */
  body: EmenuOrderBody;
  /** 展示用：几份 */
  quantity: number;
  createdAt: string;
  /** 存下这一单时登录的账号：只补发本账号存的（换了账号登录的不发，lib/localOps 同一个道理） */
  staffId: number;
  /** 存下这一单时所在的门店：换了店的不发（桌号、厨房按门店分；能进几家店的账号换店后不能把上一家的单发到这一家） */
  storeId: number;
  /** 门店系统明确拒绝了、「结果待确认」那一格又被占着：拒绝的原因（中文）。有这一项的不再补发，等那一格空出来转过去 */
  refused?: string;
}

const QUEUE_KEY = 'yuzu.emenu.queue.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_KEYS = new Set(['clientKey', 'visitId', 'tagCode', 'tableName', 'guests', 'lines', 'avoid', 'serve', 'customNote', 'expectedTotal', 'queuedAt']);
const LINE_KEYS = new Set(['itemId', 'quantity', 'methods', 'addonOf', 'swaps']);
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const intIn = (x: unknown, min: number, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(x) && (x as number) >= min && (x as number) <= max;
const strings = (x: unknown) => Array.isArray(x) && x.every((v) => typeof v === 'string');
const lineOk = (l: unknown) =>
  isObject(l) &&
  Object.keys(l).every((k) => LINE_KEYS.has(k)) &&
  intIn(l.itemId, 1) &&
  intIn(l.quantity, 1) &&
  (l.methods === undefined || strings(l.methods)) &&
  (l.addonOf === undefined || intIn(l.addonOf, 0)) &&
  (l.swaps === undefined || (Array.isArray(l.swaps) && l.swaps.every((w) => isObject(w) && Object.keys(w).length === 2 && intIn(w.from, 1) && intIn(w.to, 1))));

/**
 * 只认这台平板断网时自己存下的那一种单（封闭格式）：本机存储谁都能改，网通了这里是自动发、不要点单密码的，
 * 认不出的、格式多一项少一项的都不列、不发（lib/localOps 的 accept 同一个道理）
 */
function wellFormed(q: unknown): q is QueuedOrder {
  if (!isObject(q) || !isObject(q.body) || typeof q.key !== 'string' || !UUID.test(q.key) || !intIn(q.staffId, 1) || !intIn(q.storeId, 1) || !intIn(q.quantity, 1)) return false;
  if (typeof q.createdAt !== 'string' || (q.refused !== undefined && typeof q.refused !== 'string')) return false;
  const b = q.body;
  return (
    Object.keys(b).every((k) => BODY_KEYS.has(k)) &&
    b.clientKey === q.key &&
    b.visitId === 0 &&
    b.tagCode === '' &&
    typeof b.tableName === 'string' &&
    b.tableName.length >= 1 &&
    b.tableName.length <= MAX_TABLE_NAME &&
    intIn(b.guests, 1, EMENU_MAX_GUESTS) &&
    Array.isArray(b.lines) &&
    b.lines.length >= 1 &&
    b.lines.every(lineOk) &&
    strings(b.avoid) &&
    (b.serve === null || typeof b.serve === 'string') &&
    typeof b.customNote === 'string' &&
    intIn(b.expectedTotal, 0) &&
    typeof b.queuedAt === 'string' &&
    !Number.isNaN(Date.parse(b.queuedAt))
  );
}

let queueRaw: string | null | undefined;
/** 本机存着的原样（认不出的也在里面：不发、不列，也不删——比如新版本存的、回退以后认不出的，lib/localOps 同样留着） */
let queueStored: unknown[] = [];
let queueCache: QueuedOrder[] = [];

function readQueue() {
  let raw: string | null;
  try {
    raw = localStorage.getItem(QUEUE_KEY);
  } catch {
    raw = null;
  }
  if (raw === queueRaw) return;
  queueRaw = raw;
  try {
    const list: unknown = raw ? JSON.parse(raw) : [];
    queueStored = Array.isArray(list) ? list : [];
  } catch {
    queueStored = [];
  }
  queueCache = queueStored.filter(wellFormed).filter((q) => !settled.has(q.key));
}

/** 认得出的、存着的单（所有账号的，按存下的先后） */
function allQueued(): QueuedOrder[] {
  readQueue();
  return queueCache;
}

let mineCache: { from: QueuedOrder[]; staffId: number; storeId: number; list: QueuedOrder[] } | null = null;

/** 这个账号在这家店存着、还没补发的单（按存下的先后）；同一份存储没变时返回同一个数组 */
export function queuedOrders(staffId: number, storeId: number): QueuedOrder[] {
  const all = allQueued();
  if (mineCache && mineCache.from === all && mineCache.staffId === staffId && mineCache.storeId === storeId) return mineCache.list;
  const list = all.filter((q) => q.staffId === staffId && q.storeId === storeId);
  mineCache = { from: all, staffId, storeId, list };
  return list;
}

const keyOf = (x: unknown) => (isObject(x) ? x.key : undefined);

/** 改存着的原样：认不出的条目原样留着 */
function writeQueue(change: (stored: unknown[]) => unknown[]): boolean {
  readQueue();
  const list = change(queueStored);
  const ok = write(QUEUE_KEY, list.length ? list : null);
  queueRaw = undefined;
  listeners.forEach((fn) => fn());
  return ok;
}

/** 存下一单：存进去并读回核对过才算（false 的不得当作下了单）；格式不对的不存 */
export function enqueueOrder(q: QueuedOrder): boolean {
  if (!wellFormed(q)) return false;
  if (allQueued().some((x) => x.key === q.key)) return true;
  return writeQueue((stored) => [...stored.filter((x) => keyOf(x) !== q.key), q]);
}

/** 补发有了结论（成功、转进了结果待确认）：删掉；删不掉的本页先当它没有 */
export function dequeueOrder(key: string) {
  if (!allQueued().some((x) => x.key === key)) return;
  if (!writeQueue((stored) => stored.filter((x) => keyOf(x) !== key))) settled.add(key);
}

/** 门店系统拒绝了、结果待确认那一格又被占着：标上原因，先不补发 */
export function markQueuedRefused(key: string, reason: string) {
  writeQueue((stored) => stored.map((x) => (keyOf(x) === key && wellFormed(x) ? { ...x, refused: reason } : x)));
}

function subscribeQueue(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === QUEUE_KEY) {
      queueRaw = undefined;
      fn();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

const NO_QUEUE: QueuedOrder[] = [];

/** 这台平板上这个账号在这家店存着、还没补发的单 */
export function useQueuedOrders(staffId: number, storeId: number): QueuedOrder[] {
  return useSyncExternalStore(
    subscribeQueue,
    () => queuedOrders(staffId, storeId),
    () => NO_QUEUE,
  );
}

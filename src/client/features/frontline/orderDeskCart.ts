// 下单新版（OrderDeskPage）的菜篮：一行的字段、常用口味、离开再回来菜篮还在（8.3.24 照旧版补的，docs/FRONTLINE_ORDER.md 第 8 节）。
//   · 旧版点单页在餐饮页里一直挂着（换到别的页签再回来菜篮还在，刷新、离开餐饮页就没了）；新版换到原地址以后页签一换就卸下，
//     所以把没下单的菜篮记在这个浏览器标签页里（sessionStorage：关掉标签页就没了，别的设备、别的人看不到），只是本机的方便；
//   · 记着的是点给谁（手牌按原来怎么找的再找一次、桌按开台号）、菜篮、整单备注、送到客房；回来时先核对还是不是那位客人、那一桌还在不在用餐中，
//     对不上的不放回（不会把菜挂到别人头上）；换了账号、过了 4 小时不放回；存不了、读不了只是不记住。
import { useEffect, useRef } from 'react';
import type { DiningGuest, MenuDish } from '@shared/dining';
import { comboChoice, methodsExtra, type DishSwapChoice } from '@shared/dishes';
import { weighedAmount } from '@shared/dish-price-mode';
import { formatYuan } from '@shared/money';
import { methodOptionsOf } from '../dining/DishOptionsDialog';
import { isCustomItem, type CustomItem } from './orderDeskCustom';
import { isRoomSpot, type RoomSpot } from './orderDeskRoom';

/** 点给谁：手牌（或按房号找到的客人），或者一张已开台的桌（closed：那一桌已经不能再点了，只为处理它那一笔「结果待确认」进来的） */
/** room：从康美养生的房间点进来的（店主 2026-12-15，orderDeskRoom.ts）——「桌号」是这间房，水吧、果吧照房态点单交 */
export type Target = { kind: 'guest'; g: DiningGuest; room?: RoomSpot } | { kind: 'table'; sessionId: number; name: string; guests: number; label: string; closed?: string };
/** 菜篮里的一行（字段和柚子原来的点单页一样；一道菜一个售价，不再记规格档：3d）：做法、套餐换菜、加料挂在哪一行、时价 / 每斤单价、斤数（0.01 斤） */
export type CartLine = {
  key: string;
  dishId: number;
  quantity: number;
  note: string;
  methods?: string[];
  swaps?: DishSwapChoice[];
  addonOf?: string;
  customPrice?: number;
  weight?: number;
  hold?: boolean;
  urgent?: boolean;
  takeaway?: boolean;
  /** 包房套餐里单独等叫的几道（套餐内容里的菜品编号，2026-12-12 RS4） */
  holdParts?: number[];
  /** F6 临时项目（orderDeskCustom.ts）：带了它的 dishId 是负数、只在这一单里用 */
  custom?: CustomItem;
};
export type Flag = 'hold' | 'urgent' | 'takeaway';
export const FLAG_LABELS: Record<Flag, string> = { hold: '等叫', urgent: '加急', takeaway: '打包' };
export const FLAGS: readonly Flag[] = ['hold', 'urgent', 'takeaway'];

// ───────────── 常用口味（照旧版点单页的那一排） ─────────────

export const QUICK_NOTES = ['少辣', '不辣', '不要香菜', '不要葱', '少冰', '去冰', '热的'] as const;
const noteParts = (note: string) => note.split(/[，,、\s]+/).filter(Boolean);
export const hasNote = (note: string, word: string) => noteParts(note).includes(word);
/** 点一下加上（照旧版：拆开再用「，」连起来，最多 max 个字）；触屏上再点一下去掉 */
export function toggleNote(note: string, word: string, max: number): string {
  const parts = noteParts(note);
  return (parts.includes(word) ? parts.filter((p) => p !== word) : [...parts, word]).join('，').slice(0, max);
}

/** 单里都是哪几样：「柠檬茶 ×1、酸梅汤 ×2」（加料跟着主菜，不单独写）；没加上时顶上的提醒里写（frontdesk/unplaced.ts） */
export const cartNames = (cart: readonly Pick<CartLine, 'dishId' | 'quantity' | 'addonOf'>[], nameOf: (dishId: number) => string | undefined): string =>
  cart
    .filter((l) => !l.addonOf)
    .map((l) => `${nameOf(l.dishId) ?? '一道菜'} ×${l.quantity}`)
    .join('、');

// ───────────── 客人要付多少 ─────────────

/** 一行的单价（和服务端同样算）：时价按填的价；称重按每斤单价 × 斤数；其余按售价 + 做法加价 + 换菜差价 */
export const unitOf = (l: CartLine, d: MenuDish | null) => {
  if (!d) return 0;
  const base = d.priceMode === 'open' && l.customPrice ? l.customPrice : d.priceMode === 'weight' && l.weight ? weighedAmount(l.customPrice ?? d.price, l.weight) : d.price;
  return base + methodsExtra(methodOptionsOf(d), l.methods ?? []) + comboChoice(d.combo ?? [], l.swaps).extra;
};

/**
 * 开了「果吧免费供应」，果吧的这一行客人不用付（试营业前排查，2026-12-31）：服务端照售价记账、同一笔里折成 0（dining-meals.ts 的
 * applyFruitFree，手牌、桌台一样；做法加价一起折，配的小料看它自己的出品口），点菜单、账单上都是 0。原来吧台、点单页的菜篮、合计、下单键写原价
 */
export const freeFruit = (d: Pick<MenuDish, 'outlet'> | null, rules: { fruitFree?: boolean } | undefined): boolean => !!rules?.fruitFree && d?.outlet === 'fruit';

/** 这一单客人要付的：免费的那几行算 0。交给服务端核对的合计（expectedTotal）照旧是折前的，不用这个 */
export const dueOf = <L extends { dish: Pick<MenuDish, 'outlet'> | null; quantity: number }>(lines: readonly L[], unitOf: (l: L) => number, rules: { fruitFree?: boolean } | undefined): number =>
  lines.reduce((sum, l) => (freeFruit(l.dish, rules) ? sum : sum + unitOf(l) * l.quantity), 0);

/** 下单键、「刚刚」写的金额：全是免费的写明白，不光写 ¥0.00（同房态点单） */
export const dueText = (due: number): string => (due === 0 ? '免费（¥0.00）' : formatYuan(due));

// ───────────── 离开再回来菜篮还在 ─────────────

const KEY = 'yuzu.frontline.order.cart';
/** 记着的菜篮多久不放回 */
export const CART_KEEP_MS = 4 * 3600_000;
/** 记着点给谁：手牌按原来怎么找的（手牌号、送到的房号）再找一次，对上同一次来访才算；桌按开台号 */
type SavedTarget = { kind: 'guest'; visitId: number; tag: string | null; room: string | null; label: string; spot?: RoomSpot } | { kind: 'table'; sessionId: number; label: string };
/** toTable：问「客人坐哪桌」时去桌台页开台的那张桌（桌名） */
export type SavedCart = { staffId: number; at: number; target: SavedTarget; lines: CartLine[]; orderNote: string; toRoom: boolean; toTable?: string };
export type CartState = { target: Target | null; cart: CartLine[]; orderNote: string; toRoom: boolean };

export function savedTargetOf(t: Target): SavedTarget {
  if (t.kind === 'table') return { kind: 'table', sessionId: t.sessionId, label: `桌 ${t.name}` };
  const g = t.g;
  return {
    kind: 'guest',
    visitId: g.visitId,
    tag: g.via === 'room' ? null : g.tagCode,
    room: g.deliverRoom ?? null,
    label: t.room ? `房 ${t.room.code} · 手牌 ${g.tagCode}` : `手牌 ${g.tagCode}`,
    ...(t.room ? { spot: t.room } : {}),
  };
}

const isLine = (x: unknown): x is CartLine => {
  const l = x as CartLine;
  return (
    !!l &&
    typeof l.key === 'string' &&
    Number.isInteger(l.dishId) &&
    Number.isInteger(l.quantity) &&
    l.quantity > 0 &&
    typeof l.note === 'string' &&
    (l.dishId < 0 ? isCustomItem(l.custom) : !l.custom)
  );
};
/** 读出来的是不是这一位、没过期、长得对；不对的当没有 */
export function parseSaved(raw: string | null, staffId: number, now: number): SavedCart | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as SavedCart;
    const t = s?.target;
    const okTarget = t && ((t.kind === 'guest' && Number.isInteger(t.visitId)) || (t.kind === 'table' && Number.isInteger(t.sessionId)));
    if (s.staffId !== staffId || typeof s.at !== 'number' || now - s.at > CART_KEEP_MS || now < s.at || !okTarget) return null;
    if (!Array.isArray(s.lines) || !s.lines.length || !s.lines.every(isLine)) return null;
    return { ...s, orderNote: typeof s.orderNote === 'string' ? s.orderNote : '', toRoom: s.toRoom === true };
  } catch {
    return null;
  }
}

const store = () => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};
function readSaved(staffId: number): SavedCart | null {
  try {
    return parseSaved(store()?.getItem(KEY) ?? null, staffId, Date.now());
  } catch {
    return null;
  }
}
function writeSaved(s: SavedCart | null) {
  try {
    if (s) store()?.setItem(KEY, JSON.stringify(s));
    else store()?.removeItem(KEY);
  } catch {
    // 存不了只是不记住
  }
}

/**
 * 去桌台页给这张桌开台以前：菜篮上记着它。add 是触发「客人坐哪桌」、还没放进菜篮的那一道，一起记下（试营业前排查，2027-01-01：
 * 原来开好台回来别的都在、就缺它；第一道就问的，回来整单是空的）
 */
export function keepCartFor(staffId: number, tableName: string, add?: { target: Target; line: CartLine } | null) {
  const s = readSaved(staffId);
  if (add) writeSaved({ staffId, at: Date.now(), target: savedTargetOf(add.target), lines: [...(s?.lines ?? []), add.line], orderNote: s?.orderNote ?? '', toRoom: false, toTable: tableName });
  else if (s) writeSaved({ ...s, toTable: tableName });
}
/**
 * 记着的菜篮这次放回给谁：去桌台页开好台、从那一桌点「加菜」回来的，改点给那张桌（试营业前排查，2026-12-31：
 * 原来当成从别的页带了别的桌进来，菜不放回、要重敲）；别的照记着的那一位
 */
export function savedFor(s: SavedCart, params: URLSearchParams, openSession: (sessionId: number) => { sessionId: number; name: string } | null): SavedCart {
  const sid = Number(params.get('table')) || 0;
  const bill = sid && s.toTable ? openSession(sid) : null;
  return bill && bill.name === s.toTable ? { ...s, toRoom: false, target: { kind: 'table', sessionId: bill.sessionId, label: `桌 ${bill.name}` } } : s;
}

/** 地址里带了点给谁（从桌台、房态过来）：是不是记着的那一位（是就照样放回菜篮，不是就不放回） */
export function urlMatches(s: SavedCart, params: URLSearchParams): boolean {
  const table = Number(params.get('table')) || null;
  const tag = params.get('tag');
  const room = params.get('room');
  if (!table && !tag && !room) return true;
  if (s.target.kind === 'table') return table === s.target.sessionId && !tag && !room;
  // 康美养生「点单」带来的房间（rk）与记着的要是同一处：普通点餐的菜篮不放进房间点单，反过来也一样（店主 2026-12-15）
  return !table && (tag ?? null) === s.target.tag && (room || null) === s.target.room && (params.get('rk') || null) === (s.target.spot?.key ?? null);
}

/** 这个标签页还记着这一位（v来访 / t开台，同 frontdesk/unplaced.ts）没下单的菜篮 */
export function keptCartFor(staffId: number, target: string): boolean {
  const t = readSaved(staffId)?.target;
  return !!t && target === (t.kind === 'table' ? `t${t.sessionId}` : `v${t.visitId}`);
}

/**
 * 开始下单就删掉记着的菜篮（Codex 审查 b2fdde2：下单途中换了餐饮页签，点单页卸下了，成了以后清菜篮的那一步不会跑；
 * 回来时又放回、当成没下单，再按一次就换了操作编号、又记一次账）。不等页面重画，在发请求以前同步删；
 * 这一笔下单在「结果待确认」的本机记录里（原编号、原内容），不靠菜篮兜着。下单回来以前、有待确认的点单时都不再记（useKeptCart 的 hold）
 */
export function forgetKeptCart() {
  writeSaved(null);
}

/**
 * 页面一打开取回记着的菜篮（只取一次）；之后菜篮一变就记下（空了就删）。核对点给谁：桌在看板上还开着，手牌照原来的找法找到同一次来访。
 * 取回之前已经点了新菜的、地址带了别人的、对不上的都不放回，写一句为什么
 */
export function useKeptCart(o: {
  staffId: number;
  /** 菜单到了，桌台点单开着的话看板也到了 */
  ready: boolean;
  tablesOn: boolean;
  params: URLSearchParams;
  openSession: (sessionId: number) => Omit<Extract<Target, { kind: 'table' }>, 'kind'> | null;
  findGuest: (tag: string | null, room: string | null) => Promise<DiningGuest>;
  state: CartState;
  /** 现在单里已经有菜了（取回之前就开始点了） */
  started: () => boolean;
  /** 正在下单、或者有一笔点单结果待确认：这时不记菜篮（放开以后照现在的菜篮再记；被拒绝了的菜篮还在，照样记上） */
  hold: boolean;
  /** 这一位（这一桌、这次来访）还有一笔点单结果待确认：记着的菜篮不放回，先处理那一笔 */
  pendingAt: (target: Target) => boolean;
  apply: (s: CartState) => void;
  say: (title: string, body?: string) => void;
}) {
  const saved = useRef<SavedCart | null | undefined>(undefined);
  if (saved.current === undefined) saved.current = readSaved(o.staffId);
  const deciding = useRef(saved.current !== null);
  const urlAtOpen = useRef(o.params);
  const live = useRef(o);
  live.current = o;

  useEffect(() => {
    const kept = saved.current;
    const c = live.current;
    if (!deciding.current || !kept || !o.ready) return;
    const s = savedFor(kept, urlAtOpen.current, c.openSession);
    saved.current = null;
    const n = s.lines.reduce((sum, l) => sum + l.quantity, 0);
    const drop = (why: string) => {
      deciding.current = false;
      writeSaved(null);
      live.current.say(`上次没下单的 ${n} 份没放回（${s.target.label}）`, why);
    };
    const put = (target: Target) => {
      deciding.current = false;
      if (live.current.started()) return drop('你已经开始点新的了');
      if (live.current.pendingAt(target)) return drop('这一位还有一笔点单结果待确认，先处理那一笔');
      live.current.apply({ target, cart: s.lines, orderNote: s.orderNote, toRoom: s.toRoom });
      live.current.say(`上次没下单的 ${n} 份放回来了（${s.target.label}）`, `${s === kept ? '核对过还是这一位' : '改点给这张桌了，核对一遍再下单'}；不要了按两次 Esc 清空`);
    };
    if (!urlMatches(s, urlAtOpen.current)) return drop('这次从别的页带了别的桌、客人进来');
    const t = s.target;
    if (t.kind === 'table') {
      if (!c.tablesOn) return drop('桌台点单没有开启');
      const x = c.openSession(t.sessionId);
      return x ? put({ kind: 'table', ...x }) : drop('那一桌已经结账，或者不在用餐中了');
    }
    c.findGuest(t.tag, t.room).then(
      (g) => (g.visitId === t.visitId ? put({ kind: 'guest', g, ...(isRoomSpot(t.spot) ? { room: t.spot } : {}) }) : drop('这张手牌现在是别的客人了')),
      () => drop('那位客人已经离店，或者没找到'),
    );
  }, [o.ready]);

  const { target, cart, orderNote, toRoom } = o.state;
  useEffect(() => {
    if (deciding.current || o.hold) return;
    writeSaved(target && cart.length ? { staffId: live.current.staffId, at: Date.now(), target: savedTargetOf(target), lines: cart, orderNote, toRoom } : null);
  }, [target, cart, orderNote, toRoom, o.hold]);
}

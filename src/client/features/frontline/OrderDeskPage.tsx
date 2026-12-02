/**
 * 下单（一线前端调整 · 样板）：按「收银员工作台」demo 的下单页整页重做，不弹窗。
 *
 * 版面：上面左是菜单（出品口 Tab 换、小分类 ← → 换、一格一格的菜），右是这一单；
 * 下面左是整页唯一的输入框（感应手牌 / 敲桌号、房号 / 搜菜）和一排 F 键，右是「就地问一句」。
 * 接口都用现成的（/api/dining/menu、/api/dining/guest、/api/dining/orders、桌台点单），服务端一行没动。
 *
 * 第 1 批：点给谁（一个框依次查手牌、桌号、房号）、找菜、加菜、单里加减、口味备注、整单备注、下单。
 * 有做法 / 规格 / 套餐 / 称重 / 时价的菜、等叫加急打包、临时项目、点菜单和退菜在后面几批。
 * 认刷卡（需求方 2026-12-01）：滴卡 = 敲了这个牌号回车，怎么读见 orderDeskCard.ts。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink, useSearchParams } from 'react-router';
import { FrontlineLinks } from './FrontlineNav';
import { LEGACY_PATHS } from './frontlinePaths';
import { defaultTier, itemCategoryKey, itemCategoryTabs, PRICE_TIER_LABELS, type PriceTier } from '@shared/catalog';
import {
  DINING_OUTLET_LABELS,
  diningOutletsOf,
  MAX_DISH_NOTE,
  type DiningGuest,
  type DiningOutlet,
  type DiningGroupSummary,
  type DiningReceipt,
  type DiningReceiptLine,
  type MenuDish,
  type PendingDish,
  type TableSessionDetail,
} from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { MAX_ORDER_NOTE, outletBlockedText, VOID_BLAME_LABELS, VOID_BLAMES, type VoidBlame } from '@shared/dining-v8115';
import { MAX_OPEN_PRICE, parseWeight, weighedAmount, weightText } from '@shared/dish-price-mode';
import { comboChoice, composeLineNote, methodChoiceProblem, methodsExtra, pickedMethods, type DishSwapChoice } from '@shared/dishes';
import { windowsText } from '@shared/dining-v8139';
import { voidBlockedText, voidOutletsOf } from '@shared/frontdesk-v8117';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan, parseYuan } from '@shared/money';
import { matchesQuery, normalizeQuery, pinyinInitials } from '@shared/pinyin-initials';
import { api, ApiError, errorMessage } from '../../lib/api';
import { useCan, useReasons, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget, uuid } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Button, Kbd, Notice, Skeleton } from '../../components/ui';
import { useLoneKey, useOrderCardSwipe } from './orderDeskCard';
import { AskPanel, useAsk } from './deskKit';
import { GuestNoteStrip } from '../frontdesk/guest';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { DINING_TABS } from '../dining/DiningPage';
import { methodOptionsOf, needsOptions, swappableOf, tierPriceOf } from '../dining/DishOptionsDialog';
import { guestParams, orderExtras, useOrderOutlets } from '../dining/OrderExtras';
import { useDiningMenu, useTablesBoard } from '../dining/queries';
import { useSubmitLatch } from './submitLatch';

/** 点给谁：手牌（或按房号找到的客人），或者一张已开台的桌 */
type Target = { kind: 'guest'; g: DiningGuest } | { kind: 'table'; sessionId: number; name: string; guests: number; label: string };
/** 菜篮里的一行（字段和柚子原来的点单页一样）：规格、做法、套餐换菜、加料挂在哪一行、时价 / 每斤单价、斤数（0.01 斤） */
type CartLine = {
  key: string;
  dishId: number;
  quantity: number;
  note: string;
  tier?: PriceTier;
  methods?: string[];
  swaps?: DishSwapChoice[];
  addonOf?: string;
  customPrice?: number;
  weight?: number;
  hold?: boolean;
  urgent?: boolean;
  takeaway?: boolean;
};
type Flag = 'hold' | 'urgent' | 'takeaway';
const FLAG_LABELS: Record<Flag, string> = { hold: '等叫', urgent: '加急', takeaway: '打包' };
const FLAGS: readonly Flag[] = ['hold', 'urgent', 'takeaway'];
const STATE_LABELS: Record<DiningReceiptLine['state'], string> = { waiting: '未上', cooking: '制作中', done: '已出餐', served: '已上', voided: '已退' };
/** 点菜单（F8）：看的是谁的、只看没上的还是全部、光标在第几行、小票和还没上的菜（标记要用出品单的编号） */
type Sheet = { t: Target; all: boolean; cur: number; receipt: DiningReceipt; pending: PendingDish[] };
/** 一次退菜：退哪一行、留几份（只退其中几份时）、责任岗位、原因 */
type Voiding = { t: Target; line: DiningReceiptLine; p: PendingDish | null; keep: number; blame: VoidBlame; reason: string };
/** 一行的单价（和服务端同样算）：时价按填的价；称重按每斤单价 × 斤数；其余按这一档的价 + 做法加价 + 换菜差价 */
const unitOf = (l: CartLine, d: MenuDish | null) => {
  if (!d) return 0;
  const base =
    d.priceMode === 'open' && l.customPrice ? l.customPrice : d.priceMode === 'weight' && l.weight ? weighedAmount(l.customPrice ?? tierPriceOf(d, l.tier), l.weight) : tierPriceOf(d, l.tier);
  return base + methodsExtra(methodOptionsOf(d), l.methods ?? []) + comboChoice(d.combo ?? [], l.swaps).extra;
};
/** 就地选做法的面板：一组一步（规格、做法组、不分组的做法、套餐里能换的一样、加料） */
type Step = {
  kind: 'tier' | 'group' | 'loose' | 'swap' | 'addon';
  name: string;
  required: boolean;
  multi: boolean;
  from?: number;
  opts: { label: string; sub?: string; value: string; off?: string }[];
};
type Picking = { dish: MenuDish; qty: number; steps: Step[]; at: number; chosen: string[][] };
/** 下单页的 F 键（照 demo 的键位）。st：ok 已接上；todo 柚子有现成接口、后面几批接；wait 要等主线加接口 */
const KEYS: { key: string; name: string; st: 'ok' | 'todo' | 'wait'; line?: boolean }[] = [
  { key: 'F2', name: '等叫', st: 'ok', line: true },
  { key: 'F3', name: '加急', st: 'ok', line: true },
  { key: 'F4', name: '打包', st: 'ok', line: true },
  { key: 'F5', name: '口味备注', st: 'ok', line: true },
  { key: 'F6', name: '临时项目', st: 'wait' },
  { key: 'F7', name: '整单等叫', st: 'ok' },
  { key: 'F8', name: '点菜单', st: 'ok' },
  { key: 'F9', name: '整单备注', st: 'ok' },
];
const ALL = '';
/** 长得像牌号、桌号、房号：0–2 个字母加 1–5 位数字（柚子的牌号可以带字母），回车时先当它们查 */
const codeLike = (s: string) => /^[A-Za-z]{0,2}\d{2,5}$/.test(s.trim());
const doneOnFound = () => true as const;

export function OrderDeskPage() {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  const menu = useDiningMenu(session.dining);
  const allowed = useOrderOutlets();
  const outlets = useMemo(() => diningOutletsOf(menu.data?.rules).filter((o) => allowed.includes(o.key)), [menu.data?.rules, allowed]);
  const tablesOn = !!menu.data?.rules.tablesEnabled;
  const board = useTablesBoard(session.dining && tablesOn);

  const [text, setText] = useState('');
  const [target, setTarget] = useState<Target | null>(null);
  const [finding, setFinding] = useState(false);
  const [outlet, setOutlet] = useState<DiningOutlet | null>(null);
  const [group, setGroup] = useState(ALL);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cur, setCur] = useState(0);
  const [hitCur, setHitCur] = useState(0);
  const [orderNote, setOrderNote] = useState('');
  const [armed, setArmed] = useState(false); // 单里有菜时 Esc 要按两次才清空
  const cartNow = useRef(cart);
  const latch = useSubmitLatch(); // 同步的「正在提交」锁：防连按下两单（submitLatch.ts）
  cartNow.current = cart;
  const [picking, setPicking] = useState<Picking | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [voidAuth, setVoidAuth] = useState<Voiding | null>(null);
  // 柚子原有：按餐段、菜品分类筛（平时收着）；住店客人送到客房；点菜单里看同组汇总
  const [filterOpen, setFilterOpen] = useState(false);
  const [period, setPeriod] = useState(ALL);
  const [dishCat, setDishCat] = useState(ALL);
  const [toRoom, setToRoom] = useState(false);
  const [groupSum, setGroupSum] = useState<DiningGroupSummary | null>(null);
  const voidReasons = useReasons('voidReasons');
  const can = useCan();
  const [params, setParams] = useSearchParams();
  /** 马上生效的单键动作（就地问里按数字选、点菜单里 C / S）先等一下，看是不是读卡器的头一个字（orderDeskCard.ts） */
  const lone = useLoneKey();
  const atOutlet = outlet ?? outlets[0]?.key ?? null;
  const dishes = useMemo(() => menu.data?.dishes ?? [], [menu.data]);
  const dishOf = (id: number) => dishes.find((d) => d.id === id) ?? null;
  const unsellable = (d: MenuDish) => {
    if (d.offSale) return `现在不卖${d.saleWindows?.length ? `（${windowsText(d.saleWindows)}供应）` : ''}`;
    if (d.remaining === 0) return '已售罄';
    // 套餐里固定的一样卖完了、又没有能换的：后端会拒，这里提前写明
    const out = (d.combo ?? []).find((p) => (dishOf(p.itemId)?.remaining ?? Infinity) < p.quantity && !(p.swaps ?? []).some((w) => w.available));
    return out ? `里的「${out.name}」已售罄` : null;
  };

  // ── 输入框里的字：像牌号 / 桌号 / 房号的回车去找人；其余是搜菜（「hl 2」= 2 份） ──
  const parts = text.trim().match(/^(.*?)(?:\s+(\d{1,2}))?$/);
  const word = normalizeQuery(parts?.[1] ?? '');
  const qty = Math.max(1, Math.min(99, Number(parts?.[2] ?? 1) || 1));
  // 桌台看板上有这个桌名（A1、1、包1……桌名随门店起，不一定像牌号）也按找桌（Codex 审查 849d2e8）
  const typedTable = tablesOn && !!text.trim() && (board.data?.tables ?? []).some((x) => x.name.toUpperCase() === text.trim().toUpperCase());
  const asCode = codeLike(text) || typedTable;
  const searching = !!word && !asCode;
  const inOutlet = useMemo(() => dishes.filter((d) => d.outlet === atOutlet), [dishes, atOutlet]);
  const groups = useMemo(() => [...new Set(inOutlet.map((d) => d.group).filter(Boolean))], [inOutlet]);
  const hits = useMemo(() => {
    if (!searching) return [];
    const head = (d: MenuDish) => pinyinInitials(d.name).startsWith(word) || normalizeQuery(d.name).startsWith(word);
    // 搜菜不分出品口（这个岗位能下单的都搜）；能卖的排前面，开头对上的排前面
    return dishes.filter((d) => allowed.includes(d.outlet) && matchesQuery(word, [d.name])).sort((a, b) => Number(!!unsellable(a)) - Number(!!unsellable(b)) || Number(!head(a)) - Number(!head(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dishes, searching, word, allowed]);
  const periods = useMemo(() => [...new Set(inOutlet.map((d) => d.catalogCategory?.group ?? '').filter(Boolean))], [inOutlet]);
  const catTabs = useMemo(() => itemCategoryTabs(inOutlet.filter((d) => period === ALL || d.catalogCategory?.group === period)), [inOutlet, period]);
  const passes = (d: MenuDish) => (group === ALL || d.group === group) && (period === ALL || d.catalogCategory?.group === period) && (dishCat === ALL || itemCategoryKey(d) === dishCat);
  const shown = searching ? hits : inOutlet.filter((d) => passes(d) && !unsellable(d));
  const hidden = searching ? [] : inOutlet.filter((d) => passes(d) && unsellable(d));
  const filterText = [period, catTabs.find((c) => c.key === dishCat)?.label ?? ''].filter(Boolean).join(' · ');
  useEffect(() => setHitCur(0), [text]);

  const lines = cart.map((l) => ({ ...l, dish: dishOf(l.dishId) }));
  const total = lines.reduce((sum, l) => sum + unitOf(l, l.dish) * l.quantity, 0);
  const count = cart.reduce((sum, l) => sum + l.quantity, 0);
  const who = target ? (target.kind === 'guest' ? `手牌 ${target.g.tagCode}` : `桌 ${target.name}`) : '';

  const op = useFrontdeskOp<DiningGuest | TableSessionDetail | true>({
    type: target?.kind === 'table' ? 'table_post' : 'bill_post',
    visitId: target?.kind === 'guest' ? target.g.visitId : null,
    sessionId: target?.kind === 'table' ? target.sessionId : null,
    staffName: session.staff.displayName,
    pick: doneOnFound,
  });

  /** 「挂到哪张手牌」「看谁的点菜单」是滴卡答的：答的这个牌号只按手牌找 */
  const viaCard = useRef<string | null>(null);
  /** 找人（需求方 2026-11-30 定）：一个框，手牌、桌号、房号都查一遍；只对上一个直接用，对上不止一个就地问是哪个。滴卡来的（tagOnly）只按手牌找 */
  const find = async (raw: string, tagOnly = false): Promise<Target | null> => {
    const code = raw.trim().toUpperCase();
    if (!code) return null;
    if (viaCard.current === code) tagOnly = true;
    viaCard.current = null;
    setFinding(true);
    if (tagOnly) {
      try {
        return { kind: 'guest', g: await api.get<DiningGuest>(`/api/dining/guest?${guestParams(code, null)}`) };
      } catch (e) {
        toast({ tone: 'error', title: `手牌 ${code} 没找到在店的客人`, body: errorMessage(e) });
        return null;
      } finally {
        setFinding(false);
      }
    }
    const [byTag, byRoom] = await Promise.allSettled([api.get<DiningGuest>(`/api/dining/guest?${guestParams(code, null)}`), api.get<DiningGuest>(`/api/dining/guest?${guestParams(null, code)}`)]);
    setFinding(false);
    const found: { label: string; sub: string; t: Target }[] = [];
    if (byTag.status === 'fulfilled') found.push({ label: `手牌 ${byTag.value.tagCode}`, sub: byTag.value.guest, t: { kind: 'guest', g: byTag.value } });
    const table = tablesOn ? (board.data?.tables ?? []).find((x) => x.name.toUpperCase() === code) : undefined;
    if (table?.session)
      found.push({
        label: `桌 ${table.name}`,
        sub: `${table.session.guests} 位 · 桌台结账`,
        t: { kind: 'table', sessionId: table.session.id, name: table.name, guests: table.session.guests, label: table.session.memberName ?? table.session.guestLabel },
      });
    if (byRoom.status === 'fulfilled' && !(byTag.status === 'fulfilled' && byTag.value.visitId === byRoom.value.visitId))
      found.push({ label: `房 ${code}`, sub: `${byRoom.value.guest} · 手牌 ${byRoom.value.tagCode}`, t: { kind: 'guest', g: byRoom.value } });
    if (found.length === 1) return found[0]!.t;
    if (found.length > 1) {
      const pick = await kit.askFor({ title: '点给谁', prompt: `「${code}」对上 ${found.length} 个，是哪一个？`, options: found.map((f, i) => ({ label: f.label, sub: f.sub, value: String(i) })) });
      return pick === null ? null : (found[Number(pick)]?.t ?? null);
    }
    if (table && !table.session) toast({ tone: 'error', title: `桌 ${table.name} 还没开台`, body: '先到桌台页开台，再回来点菜' });
    else toast({ tone: 'error', title: `没找到「${code}」`, body: byTag.status === 'rejected' ? errorMessage(byTag.reason) : '手牌、桌号、房号都没对上' });
    return null;
  };
  /** 选人 / 换人：单里有菜还没下单时先问一句 */
  const choose = async (raw: string) => {
    const next = await find(raw);
    if (next) await switchTo(next);
  };
  /** keepText：滴卡换的人，输入框里正在敲的菜名（「hl 2」）留着，回车照样加给新选的人 */
  const switchTo = async (next: Target, keepText = false) => {
    const same =
      target &&
      ((next.kind === 'guest' && target.kind === 'guest' && next.g.visitId === target.g.visitId) || (next.kind === 'table' && target.kind === 'table' && next.sessionId === target.sessionId));
    if (target && cart.length && !same) {
      const nextWho = next.kind === 'guest' ? `手牌 ${next.g.tagCode}` : `桌 ${next.name}`;
      const pick = await kit.askFor({
        title: '换人',
        prompt: `单里还有 ${count} 份没下单，现在点给的是${who}。换成${nextWho}？`,
        options: [
          { label: '保留并换人', sub: `这 ${count} 份改点给${nextWho}`, value: 'keep' },
          { label: '清空菜篮', sub: `不要这 ${count} 份了，给${nextWho}重新点`, value: 'empty' },
          { label: '不换', sub: `还是点给${who}`, value: 'stay' },
        ],
      });
      if (!pick || pick === 'stay') {
        if (!keepText) setText('');
        return false;
      }
      if (pick === 'empty') setCart([]);
    }
    setTarget(next);
    if (!keepText) setText('');
    setArmed(false);
    return true;
  };

  /** 加一道菜；还没选客人就先问挂到哪张手牌，答完照样加上 */
  const add = async (d: MenuDish, n = 1) => {
    const why = unsellable(d);
    if (why) return toast({ tone: 'error', title: `「${d.name}」${why}` });
    if (!target) {
      const raw = await kit.askFor({ title: '挂到哪张手牌', prompt: `「${d.name}」点给谁？感应手牌，或敲手牌号、桌号、房号再回车`, placeholder: '手牌号 / 桌号 / 房号' });
      if (!raw) return;
      const t = await find(raw);
      if (!t) return;
      setTarget(t);
    }
    // 搜菜的字用完就清掉：做法面板、称重时价的问答开着的时候输入框是空的，按 Esc 不加也不会留下刚才搜的字
    setText('');
    if (needsOptions(d)) return setPicking(startPick(d, n));
    const price = d.priceMode ? await askPrice(d) : {};
    if (price) push(d, { quantity: d.priceMode === 'weight' ? 1 : n, ...price }, []);
  };
  /** 放进菜篮：限量的不超过还剩的份数；和单里一模一样的一行（没做法、没备注、不是称重时价）合成一行；加料跟在主菜下面 */
  const push = (d: MenuDish, main: Omit<CartLine, 'key' | 'dishId' | 'note'>, addons: { dishId: number; quantity: number }[]) => {
    const list = cartNow.current;
    const left = d.remaining;
    const had = list.filter((l) => l.dishId === d.id).reduce((sum, l) => sum + l.quantity, 0);
    const n = main.quantity;
    const fit = left === null ? n : Math.max(0, Math.min(n, left - had));
    if (fit < n) toast({ tone: 'info', title: `「${d.name}」只剩 ${left} 份`, body: fit ? `先加了 ${fit} 份` : '单里已经点满了' });
    if (fit <= 0) return;
    const plain = !main.tier && !main.methods?.length && !main.swaps?.length && !main.customPrice && !main.weight && !addons.length;
    const i = plain
      ? list.findIndex((l) => l.dishId === d.id && !l.note && !l.tier && !l.methods?.length && !l.swaps?.length && !l.customPrice && !l.weight && !l.addonOf && !list.some((x) => x.addonOf === l.key))
      : -1;
    if (i >= 0) {
      setCur(i);
      setCart(list.map((l, k) => (k === i ? { ...l, quantity: Math.min(99, l.quantity + fit) } : l)));
    } else {
      const key = uuid();
      setCur(list.length);
      setCart([...list, { ...main, key, dishId: d.id, quantity: fit, note: '' }, ...addons.map((x) => ({ key: uuid(), dishId: x.dishId, quantity: x.quantity, note: '', addonOf: key }))]);
    }
    setText('');
    setArmed(false);
  };
  /** 称重、时价（就地问，不弹窗）：时价问今天的价；称重先问几斤，再问每斤单价（空着回车 = 价目上的价） */
  const askPrice = async (d: MenuDish, tier?: PriceTier): Promise<{ customPrice?: number; weight?: number } | null> => {
    if (d.priceMode === 'open') {
      const v = await kit.askFor({ title: '时价', prompt: `「${d.name}」今天每份多少钱？`, placeholder: '例如 128' });
      if (v === null) return null;
      const cents = parseYuan(v);
      if (!cents || cents <= 0 || cents > MAX_OPEN_PRICE) return (toast({ tone: 'error', title: '没看懂这个价', body: '敲一个大于 0 的金额，例如 128 或 128.5' }), null);
      return { customPrice: cents };
    }
    const w = await kit.askFor({ title: '称重', prompt: `「${d.name}」几斤？（最多两位小数）`, placeholder: '例如 1.35' });
    if (w === null) return null;
    const weight = parseWeight(w);
    if (weight === null) return (toast({ tone: 'error', title: '没看懂几斤', body: '敲斤数，最多两位小数，例如 1.35' }), null);
    const base = tierPriceOf(d, tier);
    const p = await kit.askFor({
      title: '称重',
      prompt: `「${d.name}」${weightText(weight)}：每斤 ${formatYuan(base)}，合 ${formatYuan(weighedAmount(base, weight))}。空着回车 = 就按这个价；今天的价不一样就敲每斤单价`,
      placeholder: '每斤单价（可以空着）',
      fallback: '',
    });
    if (p === null) return null;
    if (!p.trim()) return { weight };
    const cents = parseYuan(p);
    if (!cents || cents <= 0 || cents > MAX_OPEN_PRICE) return (toast({ tone: 'error', title: '没看懂每斤单价', body: '这道菜没有加上，重新点一次' }), null);
    return { weight, ...(cents !== base ? { customPrice: cents } : {}) };
  };
  /** 做法面板要问哪几步。必选的组默认带上排第一的那个（照 demo）；可不选的组默认不选 */
  const startPick = (d: MenuDish, qty: number): Picking => {
    const options = methodOptionsOf(d);
    const groupsOf = d.methodGroups ?? [];
    const steps: Step[] = [];
    const outOf = (id: number, need: number) => (dishOf(id)?.remaining ?? Infinity) < need;
    if (d.prices && d.prices.length > 1)
      steps.push({ kind: 'tier', name: '规格', required: true, multi: false, opts: d.prices.map((p) => ({ label: PRICE_TIER_LABELS[p.tier], sub: formatYuan(p.price), value: p.tier })) });
    for (const g of groupsOf) {
      const opts = options.filter((o) => o.group === g.name).map((o) => ({ label: o.name, sub: o.price ? `+${formatYuan(o.price)}` : undefined, value: o.name }));
      if (opts.length) steps.push({ kind: 'group', name: g.name, required: g.required, multi: false, opts });
    }
    const loose = options.filter((o) => !o.group || !groupsOf.some((g) => g.name === o.group));
    if (loose.length)
      steps.push({ kind: 'loose', name: '做法', required: false, multi: true, opts: loose.map((o) => ({ label: o.name, sub: o.price ? `+${formatYuan(o.price)}` : undefined, value: o.name })) });
    for (const p of swappableOf(d)) {
      steps.push({
        kind: 'swap',
        name: `套餐 · ${p.name}`,
        required: true,
        multi: false,
        from: p.itemId,
        opts: [
          { label: p.name, sub: '不换', value: String(p.itemId), off: outOf(p.itemId, p.quantity * qty) ? '今天卖完了' : undefined },
          ...(p.swaps ?? []).map((w) => ({
            label: w.name,
            sub: w.priceDiff ? `${w.priceDiff > 0 ? '+' : '−'}${formatYuan(Math.abs(w.priceDiff))}` : '同价',
            value: String(w.itemId),
            off: !w.available || outOf(w.itemId, p.quantity * qty) ? '今天没有' : undefined,
          })),
        ],
      });
    }
    if (d.addons?.length)
      steps.push({
        kind: 'addon',
        name: '加料',
        required: false,
        multi: true,
        opts: d.addons.map((x) => ({ label: x.name, sub: `+${formatYuan(x.price)}`, value: String(x.id), off: outletBlockedText(dishOf(x.id)?.outlet, allowed) ?? undefined })),
      });
    const chosen = steps.map((st) =>
      st.kind === 'tier'
        ? [defaultTier(d.prices ?? []) ?? st.opts[0]!.value]
        : st.kind === 'swap'
          ? [(st.opts.find((o) => !o.off) ?? st.opts[0]!).value]
          : st.kind === 'group' && st.required
            ? [st.opts[0]!.value]
            : [],
    );
    return { dish: d, qty, steps, at: 0, chosen };
  };
  /** 面板里选一个：单选的组换成这一个（可不选的再按一次是不选）；做法多选是选上 / 去掉；加料按一次加一份 */
  const pickOpt = (i: number) => {
    if (!picking) return;
    const st = picking.steps[picking.at]!;
    const o = st.opts[i];
    if (!o) return;
    if (o.off) return toast({ tone: 'info', title: `「${o.label}」${o.off}` });
    const cur0 = picking.chosen[picking.at]!;
    const next =
      st.kind === 'addon' ? [...cur0, o.value] : st.multi ? (cur0.includes(o.value) ? cur0.filter((v) => v !== o.value) : [...cur0, o.value]) : cur0.includes(o.value) && !st.required ? [] : [o.value];
    setPicking({ ...picking, chosen: picking.chosen.map((c, k) => (k === picking.at ? next : c)) });
  };
  /** 面板回车：到下一步；最后一步是加入（做法没选全会停在那一组；称重、时价接着问） */
  const pickNext = async () => {
    if (!picking) return;
    const { dish: d, steps, at, chosen, qty: n } = picking;
    if (steps[at]!.required && !chosen[at]!.length) return toast({ tone: 'info', title: `先选「${steps[at]!.name}」` });
    if (at < steps.length - 1) return setPicking({ ...picking, at: at + 1 });
    const pickOf = (kind: Step['kind']) => steps.flatMap((st, k) => (st.kind === kind ? chosen[k]! : []));
    const tier = pickOf('tier')[0] as PriceTier | undefined;
    const options = methodOptionsOf(d);
    const methods = pickedMethods(options, [...pickOf('group'), ...pickOf('loose')]).map((m) => m.name);
    const bad = methodChoiceProblem(d.name, options, d.methodGroups ?? [], methods, { requireAll: true });
    if (bad) {
      const k = steps.findIndex((st) => st.kind === 'group' && st.name === bad.group);
      if (k >= 0) setPicking({ ...picking, at: k });
      return toast({ tone: 'error', title: bad.message });
    }
    const swaps: DishSwapChoice[] = steps.flatMap((st, k) => (st.kind === 'swap' && chosen[k]![0] && Number(chosen[k]![0]) !== st.from ? [{ from: st.from!, to: Number(chosen[k]![0]) }] : []));
    const outStep = steps.findIndex((st, k) => st.kind === 'swap' && st.opts.find((o) => o.value === chosen[k]![0])?.off);
    if (outStep >= 0) {
      setPicking({ ...picking, at: outStep });
      return toast({ tone: 'error', title: `「${steps[outStep]!.opts.find((o) => o.value === chosen[outStep]![0])?.label ?? ''}」今天不够了，请换一样` });
    }
    const addonIds = pickOf('addon');
    const addons = [...new Set(addonIds)].map((id) => ({ dishId: Number(id), quantity: addonIds.filter((x) => x === id).length }));
    setPicking(null);
    const price = d.priceMode ? await askPrice(d, tier) : {};
    if (!price) return;
    push(d, { quantity: d.priceMode === 'weight' ? 1 : n, ...(tier ? { tier } : {}), ...(methods.length ? { methods } : {}), ...(swaps.length ? { swaps } : {}), ...price }, addons);
  };
  const bump = (delta: number) => {
    const l = cart[cur];
    if (!l) return toast({ tone: 'info', title: '先选中单里的一道菜', body: '↑ ↓ 或点一下' });
    const left = dishOf(l.dishId)?.remaining ?? null;
    const had = cart.filter((x) => x.dishId === l.dishId).reduce((sum, x) => sum + x.quantity, 0);
    if (delta > 0 && left !== null && had >= left) return toast({ tone: 'info', title: `「${dishOf(l.dishId)?.name ?? ''}」只剩 ${left} 份` });
    if (l.weight) return toast({ tone: 'info', title: '称重的菜一行就是一份', body: '斤数不对就去掉重新称；要再来一份就再点一次' });
    const q = l.quantity + delta;
    if (q <= 0) {
      setCart(cart.filter((x, i) => i !== cur && x.addonOf !== l.key));
      setCur(Math.max(0, cur - 1));
    } else setCart(cart.map((x, i) => (i === cur ? { ...x, quantity: Math.min(99, q) } : x)));
  };
  /** 直接敲份数（柚子原有）：选中一道按 *，问改成几份 */
  const setQty = async () => {
    const l = cart[cur];
    if (!l) return toast({ tone: 'info', title: '先选中单里的一道菜', body: '↑ ↓ 或点一下，再按 * 改份数' });
    if (l.weight) return toast({ tone: 'info', title: '称重的菜一行就是一份' });
    const d = dishOf(l.dishId);
    const others = cart.filter((x) => x.dishId === l.dishId && x.key !== l.key).reduce((sum, x) => sum + x.quantity, 0);
    const max = Math.min(99, d?.remaining === null || d?.remaining === undefined ? 99 : d.remaining - others);
    const v = await kit.askFor({ title: '改份数', prompt: `「${d?.name ?? ''}」现在 ${l.quantity} 份，改成几份？（1 到 ${max}）`, placeholder: '份数' });
    if (v === null) return;
    const q = Number(v.trim());
    if (!Number.isInteger(q) || q < 1 || q > max) return toast({ tone: 'error', title: '没看懂份数', body: `敲 1 到 ${max} 之间的数；不要这道菜按 Delete` });
    setCart((list) => list.map((x) => (x.key === l.key ? { ...x, quantity: q } : x)));
  };
  const remove = () => {
    const gone = cart[cur];
    if (!gone) return;
    setCart(cart.filter((x, i) => i !== cur && x.addonOf !== gone.key));
    setCur(Math.max(0, cur - 1));
  };
  /** 还没上的菜（带出品单编号）：标等叫 / 加急 / 打包要用 */
  const pendingOf = async (t: Target): Promise<PendingDish[]> =>
    t.kind === 'table'
      ? (await api.get<TableSessionDetail>(`/api/dining/tables/sessions/${t.sessionId}`)).pending
      : (await api.get<DiningGuest>(`/api/dining/guest?${guestParams(t.g.tagCode, null)}`)).pending;
  const loadSheet = async (t: Target, keep?: Pick<Sheet, 'all' | 'cur'>) => {
    try {
      const [receipt, pending] = await Promise.all([api.get<DiningReceipt>(`/api/dining/receipt?${t.kind === 'table' ? `session=${t.sessionId}` : `visit=${t.g.visitId}`}`), pendingOf(t)]);
      setSheet({ t, all: keep?.all ?? false, cur: keep?.cur ?? 0, receipt, pending });
    } catch (e) {
      toast({ tone: 'error', title: '点菜单没取到', body: errorMessage(e) });
    }
  };
  /** F8 点菜单：这位客人（这一桌）点过的菜；还没选客人就先问是谁 */
  const openSheet = async () => {
    setGroupSum(null);
    if (sheet) return setSheet(null);
    let t = target;
    if (!t) {
      const raw = await kit.askFor({ title: '点菜单', prompt: '看谁的点菜单？感应手牌，或敲手牌号、桌号、房号再回车', placeholder: '手牌号 / 桌号 / 房号' });
      if (!raw) return;
      t = await find(raw);
      if (!t) return;
    }
    await loadSheet(t);
  };
  const sheetRows = sheet
    ? sheet.receipt.orders.flatMap((o) => o.lines.map((line) => ({ o, line }))).filter((r) => sheet.all || r.line.state === 'waiting' || r.line.state === 'cooking' || r.line.state === 'done')
    : [];
  /** 点菜单里（柚子原有）：C 催单；S 上菜（厨房出餐以后）；Tab 第三下看同组每位客人点了什么 */
  const sheetAct = async (act: 'rush' | 'serve') => {
    if (!sheet) return;
    const row = sheetRows[Math.min(sheet.cur, sheetRows.length - 1)];
    const p = row ? sheet.pending.find((x) => x.billLineId === row.line.billLineId) : undefined;
    if (!row || !p) return toast({ tone: 'info', title: row ? `「${row.line.name}」${STATE_LABELS[row.line.state]}，不用${act === 'rush' ? '催' : '上菜'}了` : '点菜单里没有菜' });
    if (act === 'serve' && p.status !== 'done') return toast({ tone: 'info', title: `「${row.line.name}」厨房还没出餐`, body: '出餐以后才能点上菜' });
    try {
      await (act === 'rush' ? api.post(`/api/dining/items/${p.id}/rush`) : api.post(`/api/kitchen/items/${p.id}/serve`, { from: 'done' }));
      toast({ tone: 'success', title: act === 'rush' ? `已催「${row.line.name}」` : `「${row.line.name}」上菜了` });
    } catch (e) {
      toast({ tone: 'error', title: act === 'rush' ? '没催成' : '没上成', body: errorMessage(e) });
    }
    return loadSheet(sheet.t, sheet);
  };
  const sheetTab = async () => {
    if (!sheet) return;
    if (groupSum) return (setGroupSum(null), setSheet({ ...sheet, all: false, cur: 0 }));
    if (!sheet.all) return setSheet({ ...sheet, all: true, cur: 0 });
    if (sheet.t.kind !== 'guest') return setSheet({ ...sheet, all: false, cur: 0 });
    try {
      const g = await api.get<DiningGroupSummary>(`/api/dining/group?visit=${sheet.t.g.visitId}`);
      if (g.groupId === null || g.members.length < 2) return setSheet({ ...sheet, all: false, cur: 0 });
      setGroupSum(g);
    } catch (e) {
      toast({ tone: 'error', title: '同组汇总没取到', body: errorMessage(e) });
    }
  };
  /**
   * F2 等叫、F3 加急、F4 打包（再按一次取消）。
   * 点菜单开着：标在已经下单的那道菜上，马上生效（柚子现成的接口）。
   * 没开：标在单里选中的这道上；柚子下单时带不了标记，下单成功后页面紧跟着补标（需求方 2026-11-30 定：页面先顶着，同时请主线改成下单时一起带）
   */
  const flag = async (f: Flag) => {
    if (sheet) {
      const row = sheetRows[Math.min(sheet.cur, sheetRows.length - 1)];
      if (!row) return toast({ tone: 'info', title: '点菜单里没有能标的菜' });
      const p = sheet.pending.find((x) => x.billLineId === row.line.billLineId);
      if (!p) return toast({ tone: 'info', title: `「${row.line.name}」${STATE_LABELS[row.line.state]}，不能再标${FLAG_LABELS[f]}` });
      try {
        await api.post('/api/dining/items/flags', { ids: [p.id], [f]: !p[f] });
        toast({ tone: 'success', title: `「${row.line.name}」${p[f] ? (f === 'hold' ? '起菜了' : `不${FLAG_LABELS[f]}了`) : `标上${FLAG_LABELS[f]}`}` });
      } catch (e) {
        toast({ tone: 'error', title: `${FLAG_LABELS[f]}没标上`, body: errorMessage(e) });
      }
      return loadSheet(sheet.t, sheet);
    }
    const l = cart[cur];
    if (!l) return toast({ tone: 'info', title: '先选中单里的一道菜', body: `↑ ↓ 或点一下，再按键标${FLAG_LABELS[f]}` });
    if (l.addonOf) return toast({ tone: 'info', title: '加料跟着主菜走', body: `选中上面的主菜再标${FLAG_LABELS[f]}` });
    setCart(cart.map((x) => (x.key === l.key ? { ...x, [f]: !x[f] } : x)));
  };
  /** F7 整单等叫（再按一次全部取消）；点菜单开着时是把还没开始做的全部等叫 / 全部起菜 */
  const holdAll = async () => {
    if (sheet) {
      const queued = sheet.pending.filter((p) => p.status === 'queued' && !p.addonOf);
      if (!queued.length) return toast({ tone: 'info', title: '没有还没开始做的菜' });
      const on = !queued.every((p) => p.hold);
      try {
        await api.post('/api/dining/items/flags', { ids: queued.map((p) => p.id), hold: on });
        toast({ tone: 'success', title: on ? `${queued.length} 道都标上等叫` : `${queued.length} 道都起菜了` });
      } catch (e) {
        toast({ tone: 'error', title: '没标上', body: errorMessage(e) });
      }
      return loadSheet(sheet.t, sheet);
    }
    const mains = cart.filter((l) => !l.addonOf);
    if (!mains.length) return toast({ tone: 'info', title: '单里还没有菜' });
    const on = !mains.every((l) => l.hold);
    setCart(cart.map((l) => (l.addonOf ? l : { ...l, hold: on })));
    toast({ tone: 'info', title: on ? '整单等叫：这一单都先不做，客人叫了再起菜' : '整单等叫取消了' });
  };
  /**
   * 点菜单里回车 = 退这道菜（就地问，不弹窗）：几份的先问退几份，再问责任岗位、原因。
   * 规矩先按柚子现在的（需求方 2026-11-30 定：最终按 demo，交主线改；改好前页面按柚子顶着）：原因必填；超过小额上限、又不是自己刚点的，要值班经理及以上当场授权。
   * 只退其中几份：柚子只能整行退，页面先把整行退掉、把剩下的份数放回这一单，等回车重新下单（还没上的菜才行；已经上了的只能整行退）。
   */
  const voidRow = async () => {
    if (!sheet) return;
    const row = sheetRows[Math.min(sheet.cur, sheetRows.length - 1)];
    if (!row) return;
    const { line } = row;
    if (line.state === 'voided') return toast({ tone: 'info', title: `「${line.name}」已经退过了` });
    const blocked = voidBlockedText(line.outlet, voidOutletsOf(can));
    if (blocked) return toast({ tone: 'error', title: `「${line.name}」你的岗位退不了`, body: blocked });
    const p = sheet.pending.find((x) => x.billLineId === line.billLineId) ?? null;
    let keep = 0;
    if (line.quantity > 1) {
      const v = await kit.askFor({ title: '退菜', prompt: `「${line.name}」一共 ${line.quantity} 份，退几份？空着回车 = 全部退`, placeholder: '退几份', fallback: '' });
      if (v === null) return;
      const k = v.trim() ? Number(v.trim()) : line.quantity;
      if (!Number.isInteger(k) || k < 1 || k > line.quantity) return toast({ tone: 'error', title: '没看懂退几份', body: `敲 1 到 ${line.quantity} 之间的数` });
      keep = line.quantity - k;
      if (keep > 0 && (!p || p.itemId === null || p.status !== 'queued'))
        return toast({ tone: 'info', title: `「${line.name}」${STATE_LABELS[line.state]}，现在只能整行退`, body: '只退其中几份暂未开放；确实要退就再按回车，空着回车全部退' });
    }
    const blame = await kit.askFor({ title: '退菜', prompt: `「${line.name}」是谁的原因？`, options: VOID_BLAMES.map((b) => ({ label: VOID_BLAME_LABELS[b], value: b })) });
    if (!blame || !(VOID_BLAMES as readonly string[]).includes(blame)) return;
    const reason = await kit.askFor({
      title: '退菜',
      prompt: '退菜原因（至少 2 个字）：按数字键选，或自己敲一句',
      options: voidReasons.slice(0, 9).map((r) => ({ label: r, value: r })),
      placeholder: '退菜原因',
    });
    if (reason === null) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '退菜原因至少写 2 个字' });
    await doVoid({ t: sheet.t, line, p, keep, blame: blame as VoidBlame, reason: reason.trim() });
  };
  const doVoid = async (v: Voiding, grantId?: string) => {
    const url = v.t.kind === 'table' ? `/api/dining/tables/lines/${v.line.billLineId}/void` : `/api/frontdesk/lines/${v.line.billLineId}/void`;
    try {
      await api.post(url, { reason: v.reason, blame: v.blame, ...(v.p?.addons?.length ? { withAddons: true } : {}), ...(grantId ? { grantId } : {}) });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VOID_NEEDS_GRANT') return setVoidAuth(v);
      if (!(e instanceof ApiError && e.code === 'ALREADY_VOIDED')) {
        toast({ tone: 'error', title: `「${v.line.name}」没退成`, body: errorMessage(e) });
        return loadSheet(v.t, sheet ?? undefined);
      }
    }
    void qc.invalidateQueries({ queryKey: ['dining'] });
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
    // 限量菜已经上了还退：柚子现在一律把份数加回（需求方定按 demo「没上的才加回」，要主线改），先提醒一句
    const limited = (v.line.state === 'served' || v.line.state === 'done') && dishes.some((d) => d.name === v.line.name && d.remaining !== null);
    const note = limited ? '这是限量菜：系统会把份数加回去，厨房没料的话请到沽清页改' : undefined;
    const d = v.keep > 0 && v.p?.itemId ? dishOf(v.p.itemId) : null;
    if (v.keep > 0 && d) {
      // 只退其中几份：整行已退，剩下的放回这一单，回车重新下单
      setSheet(null);
      setTarget(v.t);
      if (needsOptions(d) || d.priceMode) {
        setPicking(startPick(d, v.keep));
        return toast({ tone: 'success', title: `「${v.line.name}」整行已退，留 ${v.keep} 份`, body: '这道菜有做法 / 规格：重新选一遍加入，再回车下单' });
      }
      push(d, { quantity: v.keep }, []);
      return toast({ tone: 'success', title: `「${v.line.name}」整行已退，留的 ${v.keep} 份放回了这一单`, body: '按回车重新下单（口味备注要重新写）；不下单就等于全部退了' });
    }
    toast({ tone: 'success', title: `「${v.line.name}」已退`, body: note });
    await loadSheet(v.t, sheet ?? undefined);
  };
  /** 下单成功后补标：找出这一次新下的出品单，按「同一道菜、同样份数」对上单里标过的行，一种标记调一次接口 */
  const applyFlags = async (t: Target, before: Set<number> | null, sent: CartLine[]): Promise<string> => {
    const marked = sent.filter((l) => !l.addonOf && FLAGS.some((f) => l[f]));
    if (!marked.length) return '';
    if (!before) return '等叫 / 加急 / 打包没标上（下单前没取到出品单），请按 F8 到点菜单里补标';
    let fresh: PendingDish[];
    try {
      fresh = (await pendingOf(t)).filter((p) => !before.has(p.id) && !p.addonOf).sort((a, b) => a.id - b.id);
    } catch {
      return '等叫 / 加急 / 打包没标上（没取到出品单），请按 F8 到点菜单里补标';
    }
    const used = new Set<number>();
    const ids: Record<Flag, number[]> = { hold: [], urgent: [], takeaway: [] };
    const lost: string[] = [];
    for (const l of sent.filter((x) => !x.addonOf)) {
      const p = fresh.find((x) => !used.has(x.id) && x.itemId === l.dishId && x.quantity === l.quantity);
      if (p) used.add(p.id);
      if (!FLAGS.some((f) => l[f])) continue;
      if (!p) lost.push(dishOf(l.dishId)?.name ?? '一道菜');
      else for (const f of FLAGS) if (l[f]) ids[f].push(p.id);
    }
    const said: string[] = [];
    for (const f of FLAGS) {
      if (!ids[f].length) continue;
      try {
        await api.post('/api/dining/items/flags', { ids: ids[f], [f]: true });
        said.push(`${FLAG_LABELS[f]} ${ids[f].length} 道已标上`);
      } catch (e) {
        said.push(`${FLAG_LABELS[f]}没标上：${errorMessage(e)}，请按 F8 到点菜单里补标`);
      }
    }
    if (lost.length) said.push(`「${lost.join('、')}」没对上出品单，标记没标上，请按 F8 到点菜单里补标`);
    return said.join('；');
  };
  /** F5 口味备注（选中的这道）、F9 整单备注（写进这一单每道菜的出品单） */
  const lineNote = async () => {
    const l = cart[cur];
    if (!l) return toast({ tone: 'info', title: '先选中单里的一道菜', body: '↑ ↓ 或点一下，再按 F5' });
    const v = await kit.askFor({
      title: '口味备注',
      prompt: `「${dishOf(l.dishId)?.name ?? ''}」：敲一句回车（最多 ${MAX_DISH_NOTE} 个字）；空着回车 = 清掉`,
      placeholder: '例如 少辣、不要香菜',
      fallback: '',
    });
    if (v === null) return;
    setCart((list) => list.map((x) => (x.key === l.key ? { ...x, note: v.trim().slice(0, MAX_DISH_NOTE) } : x)));
  };
  const wholeNote = async () => {
    const v = await kit.askFor({ title: '整单备注', prompt: `给厨房留一句话（最多 ${MAX_ORDER_NOTE} 个字）；空着回车 = 清掉`, placeholder: '例如 客人赶时间，一起上', fallback: '' });
    if (v !== null) setOrderNote(v.trim().slice(0, MAX_ORDER_NOTE));
  };

  const badLine = lines.find((l) => !l.dish || unsellable(l.dish) || !allowed.includes(l.dish.outlet));
  const lineProblem = !badLine
    ? null
    : !badLine.dish
      ? '单里有一道菜已经下架，请去掉'
      : unsellable(badLine.dish)
        ? `「${badLine.dish.name}」${unsellable(badLine.dish)}，请去掉`
        : `「${badLine.dish.name}」在${DINING_OUTLET_LABELS[badLine.dish.outlet]}，你的岗位不能在这里下单，请去掉`;
  const problem = picking ? `先选完${picking.dish.name}的做法` : !target ? '先感应手牌' : !cart.length ? '先点菜' : kit.ask ? '先完成右下角这一步' : lineProblem;
  const submit = async () => void (op.locked || (await latch.run(submitNow)));
  const submitNow = async () => {
    if (problem) return toast({ tone: 'info', title: problem, body: !target ? '感应手牌，或敲手牌号、桌号、房号再回车' : !cart.length ? '敲菜名首字母，回车加入' : undefined });
    const t = target!;
    // 饮品一杯一行（需求方 2026-11-30 定，页面下单时自己拆）：水吧的饮品几杯就拆成几行，以后撤一杯只撤这一杯。带加料的、称重的不拆
    const sent: CartLine[] = cart.flatMap((l) => {
      const d = dishOf(l.dishId);
      const split = d?.outlet === 'water' && !l.addonOf && !l.weight && l.quantity > 1 && !cart.some((x) => x.addonOf === l.key);
      return split ? Array.from({ length: l.quantity }, (_, i) => ({ ...l, key: `${l.key}#${i}`, quantity: 1 })) : [l];
    });
    if (sent.length > 30) return toast({ tone: 'error', title: '这一单太长了', body: `饮品一杯算一行，现在有 ${sent.length} 行，一次最多 30 行；分两次下单` });
    const orderLines = sent.map((l) => ({
      itemId: l.dishId,
      quantity: l.quantity,
      ...(l.tier ? { tier: l.tier } : {}),
      ...(l.methods?.length ? { methods: l.methods } : {}),
      ...(l.addonOf ? { addonOf: sent.findIndex((x) => x.key === l.addonOf) } : {}),
      ...(l.swaps?.length ? { swaps: l.swaps } : {}),
      ...(l.note ? { note: l.note } : {}),
      ...(l.customPrice ? { customPrice: l.customPrice } : {}),
      ...(l.weight ? { weight: l.weight } : {}),
    }));
    let before: Set<number> | null = null;
    if (sent.some((l) => FLAGS.some((f) => l[f]))) {
      try {
        before = new Set((await pendingOf(t)).map((p) => p.id));
      } catch {
        before = null;
      }
    }
    const room = t.kind === 'guest' && toRoom && !!t.g.roomNo && !t.g.deliverRoom;
    const done = await op.submit((key) =>
      t.kind === 'table'
        ? {
            url: `/api/dining/tables/sessions/${t.sessionId}/orders`,
            body: { clientKey: key, lines: orderLines, expectedTotal: total, ...(orderNote ? { orderNote } : {}) },
            tagCodes: [`桌 ${t.name}`],
            summary: `点单 ${count} 份（桌 ${t.name}）`,
            amount: total,
          }
        : {
            url: '/api/dining/orders',
            body: { clientKey: key, visitId: t.g.visitId, lines: orderLines, expectedTotal: total, ...(room ? { toRoom: true } : {}), ...orderExtras(t.g, orderNote) },
            tagCodes: [room ? `${t.g.tagCode} · 客房 ${t.g.roomNo}` : t.g.tagCode],
            summary: `点单 ${count} 份（手牌 ${t.g.tagCode}）`,
            amount: total,
          },
    );
    if (!done) return void qc.invalidateQueries({ queryKey: ['dining', 'menu'] });
    await after(t, cart.length, total, await applyFlags(t, before, sent));
  };
  /** 下单成了：提示挂到哪、取餐号、有没有折成 ¥0；然后照 demo 清空这一单和客人，等下一位 */
  const after = async (t: Target, n: number, _sent: number, marks = '') => {
    let tail = '';
    try {
      const r = await api.get<DiningReceipt>(`/api/dining/receipt?${t.kind === 'table' ? `session=${t.sessionId}` : `visit=${t.g.visitId}`}`);
      const last = r.orders[r.orders.length - 1];
      // 含餐 / 自助 / 首杯赠是后端在下单时自动折的，下单的回复和小票里都不带折了多少（要主线加），这里只报取餐号
      tail = last?.pickup ? `取餐号 ${pickupLabel(last.pickup.no)}` : '';
    } catch {
      tail = ''; // 小票没取到不影响下单，只是少一句提示
    }
    toast({
      tone: marks.includes('没标上') ? 'error' : 'success',
      title: `已下单 ${n} 道，${t.kind === 'table' ? `记到桌 ${t.name}` : `挂到手牌 ${t.g.tagCode}`}`,
      body: [tail, marks].filter(Boolean).join('；') || undefined,
    });
    setCart([]);
    setOrderNote('');
    setTarget(null);
    setToRoom(false);
    setText('');
    setCur(0);
    setArmed(false);
    void qc.invalidateQueries({ queryKey: ['dining'] });
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
  };

  const enter = async () => {
    if (kit.ask) return kit.enter();
    if (picking) return pickNext();
    if (!text.trim()) return submit();
    if (asCode) return choose(text);
    const d = hits[Math.min(hitCur, hits.length - 1)];
    if (d) return add(d, qty);
    // 桌号是后台随便起的名字（比如「大厅 1」），搜不到菜时再当桌号、房号找一次
    if (tablesOn && (board.data?.tables ?? []).some((x) => x.name.toUpperCase() === text.trim().toUpperCase())) return choose(text);
    toast({ tone: 'error', title: `没有找到「${text.trim()}」` });
  };
  const turnOutlet = (delta: number) => {
    if (outlets.length < 2) return toast({ tone: 'info', title: outlets[0] ? `你的岗位只能在${outlets[0].label}下单` : '你的岗位不能下单' });
    const i = outlets.findIndex((o) => o.key === atOutlet);
    setOutlet(outlets[(i + delta + outlets.length) % outlets.length]!.key);
    setGroup(ALL);
    setPeriod(ALL);
    setDishCat(ALL);
  };
  const turnGroup = (delta: number) => {
    const all = [ALL, ...groups];
    setGroup(all[(all.indexOf(group) + delta + all.length) % all.length]!);
  };

  // 全页按键（照 demo）：直接敲字进输入框；Enter 加菜 / 找人 / 下单；Esc 一层层退；Tab 换出品口；← → 换分类；↑ ↓ 选菜；+ − Delete 改份数；F 键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask || picking) return toast({ tone: 'info', title: '先完成右下角这一步，或按 Esc 返回' });
        if (e.key === 'F2') return void flag('hold');
        if (e.key === 'F3') return void flag('urgent');
        if (e.key === 'F4') return void flag('takeaway');
        if (e.key === 'F7') return void holdAll();
        if (e.key === 'F8') return void openSheet();
        if (sheet) return toast({ tone: 'info', title: '点菜单开着', body: '先按 Esc 关掉点菜单' });
        if (e.key === 'F5') return void lineNote();
        if (e.key === 'F9') return void wholeNote();
        const k = KEYS.find((x) => x.key === e.key);
        if (!k) return toast({ tone: 'info', title: '下单页的快捷键', body: KEYS.map((x) => `${x.key} ${x.name}`).join('　') });
        return toast({
          tone: 'info',
          title: k.st === 'wait' ? `「${k.name}」暂未开放` : `「${k.name}」新版暂未开放`,
          body: k.st === 'wait' ? undefined : '先点页头的「旧版下单」去做',
        });
      }
      // 就地问一句里焦点不在输入框时按数字选一项：先等一下，看是不是读卡器的头一个字（LONE_MS）
      if (kit.ask?.options?.length && e.target !== inputRef.current && /^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const k = e.key;
        return lone(() => kit.onInput(k));
      }
      if (kit.onWindowKey(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      // 做法面板开着：数字键选，← → 换组，Enter 下一步 / 加入，Esc 不加；别的键不理
      if (picking) {
        e.preventDefault();
        if (/^[1-9]$/.test(e.key)) pickOpt(Number(e.key) - 1);
        else if (e.key === 'Enter') void pickNext();
        else if (e.key === 'Escape') {
          setPicking(null);
          toast({ tone: 'info', title: `「${picking.dish.name}」没有加` });
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
          setPicking({ ...picking, at: Math.max(0, Math.min(picking.steps.length - 1, picking.at + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1))) });
        else if (e.key === 'Backspace') setPicking({ ...picking, chosen: picking.chosen.map((c, k) => (k === picking.at && !picking.steps[k]!.required ? [] : c)) });
        return;
      }
      // 点菜单开着：↑ ↓ 选，Tab 切「只看没上的 / 看全部」，Esc 关；别的键不理
      if (sheet) {
        e.preventDefault();
        if (e.key === 'Escape') {
          if (groupSum) setGroupSum(null);
          else setSheet(null);
        } else if (groupSum) {
          if (e.key === 'Tab') void sheetTab();
        } else if (e.key === 'c' || e.key === 'C') lone(() => void sheetAct('rush'));
        else if (e.key === 's' || e.key === 'S') lone(() => void sheetAct('serve'));
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setSheet({ ...sheet, cur: Math.max(0, Math.min(sheetRows.length - 1, sheet.cur + (e.key === 'ArrowDown' ? 1 : -1))) });
        else if (e.key === 'Tab') void sheetTab();
        else if (e.key === 'Enter') void voidRow();
        return;
      }
      const empty = !text;
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        if (op.locked) return;
        if (text) setText('');
        else if (cart.length && !armed) {
          setArmed(true);
          toast({ tone: 'info', title: `单里还有 ${count} 份没下单`, body: '再按一次 Esc 清空' });
        } else if (cart.length) {
          setCart([]);
          setOrderNote('');
          setArmed(false);
          toast({ tone: 'info', title: '菜篮清空了，没有下单' });
        } else if (target) {
          setTarget(null);
          toast({ tone: 'info', title: `不给${who} 点了` });
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnOutlet(e.shiftKey ? -1 : 1);
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && empty) {
        e.preventDefault();
        turnGroup(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        if (searching) setHitCur((c) => Math.max(0, Math.min(hits.length - 1, c + d)));
        else setCur((c) => Math.max(0, Math.min(cart.length - 1, c + d)));
      } else if (empty && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        bump(1);
      } else if (empty && e.key === '-') {
        e.preventDefault();
        bump(-1);
      } else if (empty && e.key === 'Delete') {
        e.preventDefault();
        remove();
      } else if (empty && e.key === '*') {
        e.preventDefault();
        void setQty();
      } else if (e.key.length === 1 && e.target !== inputRef.current) {
        // 焦点不在输入框时敲字：送进输入框（整页只有这一个输入框）
        e.preventDefault();
        inputRef.current?.focus();
        setText((t) => (t + e.key).slice(0, 30));
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText((t) => t.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 认刷卡（orderDeskCard.ts）：键盘式读卡器（光标在不在输入框里都认）与本机设备服务报的读卡
  useOrderCardSwipe(
    { active: !!session.dining && can('dining.order') && !voidAuth, kit, target, text, setText, picking, setPicking, finding, sheetOpen: !!sheet, busy: op.busy },
    { can, toast, findTag: (code) => find(code, true), switchTo: (t) => switchTo(t, true), answer: (code) => ((viaCard.current = code), kit.done(code)) },
  );

  // 从桌台页、房态页带着桌 / 客人过来（?table=开台号、?tag=手牌号&room=房号）：直接选好，然后把参数从地址里拿掉
  useEffect(() => {
    const tableId = Number(params.get('table')) || null;
    const tag = params.get('tag');
    const room = params.get('room');
    if (!tableId && !tag && !room) return;
    if (tableId) {
      if (!board.data) {
        if (!menu.data || tablesOn) return; // 桌台数据还没到，等下一轮
        toast({ tone: 'error', title: '桌台点单没有开启' });
      } else {
        const x = board.data.tables.find((t) => t.session?.id === tableId);
        if (x?.session) setTarget({ kind: 'table', sessionId: x.session.id, name: x.name, guests: x.session.guests, label: x.session.memberName ?? x.session.guestLabel });
        else toast({ tone: 'error', title: '这一桌已经不在用餐中了' });
      }
    } else {
      api
        .get<DiningGuest>(`/api/dining/guest?${guestParams(tag, room)}`)
        .then((g) => setTarget({ kind: 'guest', g }))
        .catch((e: unknown) => toast({ tone: 'error', title: '没找到这位客人', body: errorMessage(e) }));
    }
    const next = new URLSearchParams(params);
    for (const k of ['table', 'tag', 'room']) next.delete(k);
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, board.data, menu.data]);

  if (!session.dining) return <Notice tone="info" title="餐饮功能未开启" className="m-6" />;
  // 没有点单权限的回餐饮页（它按权限落到能看的页签或回首页）；侧栏里没有这一页的入口，门店外壳不会替它拦
  if (!can('dining.order')) return <Navigate to="/crm/dining" replace />;
  if (menu.isError) return <LoadFailed title="菜单没取到" onRetry={() => void menu.refetch()} />;
  const label = kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : picking ? '选做法' : sheet ? '点菜单' : !target ? '手牌' : '点菜';
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑ ↓ 再回车')
    : picking
      ? '数字键选 · Enter 下一项，最后一项 Enter 加入 · Esc 不加'
      : sheet
        ? '↑ ↓ 选 · Enter 退这道 · C 催单 · S 上菜 · F2 等叫 / 起菜 · F3 加急 · F4 打包 · F7 全部等叫 / 起菜 · Tab 没上的 / 全部 / 同组 · Esc 关'
        : !target
          ? '感应手牌，或敲手牌号 / 桌号 / 房号回车；也可以先敲菜名首字母'
          : '敲菜名首字母回车加入（hl 2 = 2 份）；空着回车 = 下单；敲牌号 = 换人';
  const mainText = problem ?? `下单 ${cart.length} 道 · ${formatYuan(total)} · ${target!.kind === 'table' ? `记到桌 ${target!.name}` : `挂手牌 ${target!.g.tagCode}`}`;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="order-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-6 py-2.5">
        <h1 className="text-[16px] font-bold">下单</h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
        <NavLink to={LEGACY_PATHS.order} className="text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="order-old">
          旧版下单
        </NavLink>
        <FrontlineLinks current="order" />
        <nav className="ml-auto flex flex-wrap items-center gap-1.5" aria-label="餐饮的其他页" data-testid="order-tabs">
          {DINING_TABS.filter((t) => t.key !== 'order' && t.perms.some((p) => can(p))).map((t) => (
            <NavLink
              key={t.key}
              to={`/crm/dining/${t.key}`}
              className="flex h-8 items-center rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左上：菜单 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[480px] flex-col rounded-[14px] border border-line bg-card" data-testid="order-menu">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
            <div role="tablist" aria-label="出品口" className="flex gap-1" data-testid="order-outlets">
              {outlets.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  role="tab"
                  aria-selected={o.key === atOutlet}
                  onClick={() => {
                    setOutlet(o.key);
                    setGroup(ALL);
                  }}
                  className={cn('h-9 rounded-full px-3.5 text-[14px] font-semibold', o.key === atOutlet ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="text-[12px] text-ink-3">
              <Kbd>Tab</Kbd> 换出品口
            </span>
            {outlets.length === 1 && <span className="ml-auto text-[12px] font-semibold text-ember-deep">你的岗位只能在{outlets[0]!.label}下单</span>}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="order-groups">
            {[ALL, ...groups].map((g) => (
              <button
                key={g || '*'}
                type="button"
                onClick={() => setGroup(g)}
                aria-pressed={!searching && g === group}
                className={cn('h-8 rounded-full border px-3 text-[13px] font-semibold', !searching && g === group ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2')}
              >
                {g || '全部'}
              </button>
            ))}
            <span className="text-[12px] text-ink-3">
              <Kbd>←</Kbd> <Kbd>→</Kbd> 换分类
            </span>
            {(periods.length > 0 || catTabs.length > 1) && (
              <button
                type="button"
                onClick={() => setFilterOpen((x) => !x)}
                aria-expanded={filterOpen}
                className={cn('h-8 rounded-full border px-3 text-[13px] font-semibold', filterText ? 'border-yuzu bg-yuzu-soft text-yuzu-deep' : 'border-line bg-paper-2 text-ink-2')}
                data-testid="order-filter"
              >
                筛选{filterText ? `：${filterText}` : ''}
              </button>
            )}
            {searching && (
              <span className="ml-auto text-[12.5px] font-semibold text-yuzu-deep">
                正在搜「{parts?.[1]?.trim()}」{qty > 1 ? ` × ${qty}` : ''}，不分出品口
              </span>
            )}
          </div>
          {filterOpen && !sheet && (
            <div className="grid shrink-0 gap-1.5 border-b border-line bg-paper-2 px-4 py-2" data-testid="order-filter-panel">
              {periods.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="w-[64px] text-[12.5px] text-ink-3">餐段</span>
                  {[ALL, ...periods].map((x) => (
                    <button
                      key={x || '*'}
                      type="button"
                      onClick={() => (setPeriod(x), setDishCat(ALL))}
                      aria-pressed={x === period}
                      className={cn('h-8 rounded-full border px-3 text-[12.5px] font-semibold', x === period ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-card text-ink-2')}
                    >
                      {x || '全部'}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="w-[64px] text-[12.5px] text-ink-3">菜品分类</span>
                <button
                  type="button"
                  onClick={() => setDishCat(ALL)}
                  aria-pressed={dishCat === ALL}
                  className={cn('h-8 rounded-full border px-3 text-[12.5px] font-semibold', dishCat === ALL ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-card text-ink-2')}
                >
                  全部
                </button>
                {catTabs.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setDishCat(c.key)}
                    aria-pressed={c.key === dishCat}
                    className={cn('h-8 rounded-full border px-3 text-[12.5px] font-semibold', c.key === dishCat ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-card text-ink-2')}
                  >
                    {c.label} <span className="num opacity-70">{c.count}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {sheet && (
            <div className="flex min-h-0 flex-1 flex-col" data-testid="order-sheet">
              <div className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line bg-pine-tint px-4 py-2">
                <h2 className="text-[15px] font-bold">点菜单 · {sheet.t.kind === 'guest' ? `手牌 ${sheet.t.g.tagCode}` : `桌 ${sheet.t.name}`}</h2>
                <span className="text-[12.5px] text-ink-2">
                  {sheet.receipt.guest} · 一共 {sheet.receipt.totals.quantity} 份 · 没上 {sheet.receipt.totals.waiting} 份 · {formatYuan(sheet.receipt.totals.amount)}
                </span>
                <span className="ml-auto text-[12px] text-ink-3">
                  {groupSum ? '同组汇总' : sheet.all ? '看全部' : '只看没上的'} · <Kbd>Tab</Kbd> 切换 · <Kbd>Enter</Kbd> 退这道 · <Kbd>C</Kbd> 催单 · <Kbd>S</Kbd> 上菜 · <Kbd>Esc</Kbd> 关
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                {groupSum && (
                  <div data-testid="sheet-group">
                    <p className="mb-2 px-1 text-[13px] font-semibold">
                      同组 {groupSum.members.length} 位 · 一共 {groupSum.quantity} 份 · {formatYuan(groupSum.amount)}
                    </p>
                    {groupSum.members.map((m) => (
                      <div key={m.visitId} className="mb-1.5 rounded-[10px] border border-line px-3 py-2">
                        <p className="flex items-baseline gap-2 text-[14px] font-semibold">
                          <span className="num">{m.tagCode}</span>
                          <span className="min-w-0 flex-1 truncate text-[12.5px] font-normal text-ink-3">
                            {m.guest}
                            {m.closed ? ' · 已结账离店' : ''}
                          </span>
                          <span className="num text-[13px] text-ink-2">{m.quantity} 份</span>
                          <Money cents={m.amount} className="w-[84px] text-right font-bold" />
                        </p>
                        <p className="mt-0.5 text-[12.5px] text-ink-3">
                          {m.lines.length ? m.lines.map((x) => `${x.name} × ${x.quantity}${x.state === 'voided' ? '（已退）' : ''}`).join('，') : '还没点菜'}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
                {!groupSum && !sheetRows.length && <p className="px-1 py-6 text-center text-[13px] text-ink-3">{sheet.all ? '还没点过菜' : '没有还没上的菜；按 Tab 看全部'}</p>}
                {(groupSum ? [] : sheetRows).map((r, i) => {
                  const p = sheet.pending.find((x) => x.billLineId === r.line.billLineId);
                  return (
                    <button
                      key={r.line.billLineId}
                      type="button"
                      onClick={() => setSheet({ ...sheet, cur: i })}
                      aria-pressed={i === sheet.cur}
                      className={cn(
                        'mb-1.5 block w-full rounded-[10px] border px-3 py-2 text-left',
                        i === sheet.cur ? 'border-yuzu ring-1 ring-yuzu' : 'border-line',
                        r.line.state === 'voided' && 'opacity-60',
                      )}
                      data-testid={`sheet-${i}`}
                    >
                      <span className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{r.line.name}</span>
                        <span className="num text-[13px] text-ink-2">× {r.line.quantity}</span>
                        <Money cents={r.line.amount} className="w-[84px] text-right text-[14px] font-bold" />
                        <span className={cn('w-[52px] text-right text-[12.5px] font-semibold', r.line.state === 'served' ? 'text-ink-3' : r.line.state === 'voided' ? 'text-clay' : 'text-pine')}>
                          {STATE_LABELS[r.line.state]}
                        </span>
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-3">
                        {p &&
                          FLAGS.filter((f) => p[f]).map((f) => (
                            <span key={f} className="rounded-full bg-yuzu-soft px-2 py-0.5 text-[12px] font-semibold text-yuzu-deep">
                              {FLAG_LABELS[f]}
                            </span>
                          ))}
                        {p && p.rushCount > 0 && <span className="font-semibold text-clay">催 {p.rushCount} 次</span>}
                        {r.line.note && <span>{r.line.note}</span>}
                        <span>
                          第 {r.o.seq} 次 · {formatTime(r.o.postedAt)} · {r.o.postedByName}
                          {r.o.pickup ? ` · 取餐号 ${pickupLabel(r.o.pickup.no)}` : ''}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className={cn('min-h-0 flex-1 overflow-y-auto p-3', sheet && 'hidden')}>
            {menu.isLoading ? (
              <Skeleton className="h-40" />
            ) : !outlets.length ? (
              <Notice tone="warning" title="你的岗位没有任何出品口的下单权限">
                请店主在「后台 → 员工与权限」里给这个岗位开餐厅、水吧或果吧的下单权限。
              </Notice>
            ) : !dishes.length ? (
              <Notice tone="info" title="后台还没有建菜">
                在「餐饮 → 菜品管理」里建好菜、挂到出品档口上，这里才有菜可点。
              </Notice>
            ) : (
              <>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2" data-testid="order-dishes">
                  {shown.map((d, i) => {
                    const why = unsellable(d);
                    const on = searching && i === Math.min(hitCur, hits.length - 1);
                    const small =
                      why ??
                      (d.remaining !== null
                        ? `剩 ${d.remaining} 份`
                        : d.priceMode === 'open'
                          ? '点的时候填价'
                          : d.priceMode === 'weight'
                            ? '按斤称'
                            : d.combo?.length
                              ? `含 ${d.combo.map((c) => c.name).join('、')}`
                              : needsOptions(d)
                                ? [d.prices && d.prices.length > 1 ? '规格' : '', ...(d.methodGroups ?? []).map((g) => g.name), d.addons?.length ? '加料' : ''].filter(Boolean).join(' · ') ||
                                  '可选做法'
                                : searching
                                  ? DINING_OUTLET_LABELS[d.outlet]
                                  : d.group);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => void add(d)}
                        disabled={!!why}
                        title={`出品档口：${d.stationName}`}
                        className={cn(
                          'relative flex min-h-[76px] flex-col rounded-[10px] border px-3 py-2 text-left',
                          on ? 'border-yuzu ring-2 ring-yuzu' : 'border-line hover:border-line-strong',
                          why ? 'bg-paper-2 opacity-70' : 'bg-paper-2',
                        )}
                        data-testid={`dish-${d.id}`}
                      >
                        <span className="text-[14px] leading-tight font-semibold">{d.name}</span>
                        {cart.some((l) => l.dishId === d.id) && (
                          <span className="num absolute top-1.5 right-1.5 min-w-5 rounded-full bg-yuzu px-1.5 text-center text-[12px] font-bold text-on-bright">
                            {cart.filter((l) => l.dishId === d.id).reduce((sum, l) => sum + l.quantity, 0)}
                          </span>
                        )}
                        <span className={cn('mt-0.5 line-clamp-1 text-[12px]', why ? 'font-semibold text-clay' : 'text-ink-3')}>
                          {small}
                          {!why && d.saleWindows?.length ? ` · ${windowsText(d.saleWindows)}供应` : ''}
                        </span>
                        <span className="num mt-auto self-end text-[14px] font-bold">
                          {d.priceMode === 'open' ? '时价' : d.priceMode === 'weight' ? `${formatYuan(d.price)}/斤` : formatYuan(d.price)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {!shown.length && <p className="px-1 py-6 text-center text-[13px] text-ink-3">{searching ? `没有找到「${parts?.[1]?.trim()}」` : '这一类没有能卖的'}</p>}
                {hidden.length > 0 && (
                  <p className="mt-3 px-1 text-[12px] text-ink-3" data-testid="order-hidden">
                    另有 {hidden.length} 道不在售卖时段或已售罄（
                    {hidden
                      .slice(0, 4)
                      .map((d) => d.name)
                      .join('、')}
                    {hidden.length > 4 ? '……' : ''}），搜名字能看到原因
                  </p>
                )}
              </>
            )}
          </div>
        </section>

        {/* 右上：这一单 */}
        <section className="flex min-h-0 w-full flex-col rounded-[14px] border border-line bg-card lg:w-[440px] lg:shrink-0" data-testid="order-cart">
          {!target ? (
            <div className="px-4 py-4 text-[13px] text-ink-2">
              <h2 className="text-[15px] font-bold text-ink">这一单</h2>
              <p className="mt-2">在底部输入框感应手牌，或敲手牌号、桌号、房号再回车，然后点菜。</p>
              <p className="mt-1.5 text-ink-3">餐费挂在手牌上，最后在收银台一起结；已开台的桌记在桌上，在桌台页结账。</p>
            </div>
          ) : (
            <div className="flex shrink-0 items-baseline justify-between gap-2 border-b border-line px-4 py-3" data-testid="order-target">
              <h2 className="min-w-0 truncate text-[15px] font-bold">
                {target.kind === 'guest' ? `手牌 ${target.g.tagCode}` : `桌 ${target.name}`}
                <span className="ml-2 text-[12.5px] font-normal text-ink-3">
                  {target.kind === 'guest' ? `${target.g.guest}${target.g.roomNo ? ` · 房 ${target.g.roomNo}` : ''}` : `桌台结账 · ${target.guests} 位${target.label ? ` · ${target.label}` : ''}`}
                </span>
              </h2>
              <span className="num shrink-0 text-[12.5px] text-ink-3">{count} 份</span>
            </div>
          )}
          {target?.kind === 'guest' && (
            <div className="shrink-0 px-3 pt-2">
              <GuestNoteStrip visitId={target.g.visitId} />
              {target.g.roomNo && !target.g.deliverRoom && (
                <button
                  type="button"
                  onClick={() => setToRoom((x) => !x)}
                  aria-pressed={toRoom}
                  className={cn('mt-1.5 h-8 rounded-full border px-3 text-[12.5px] font-semibold', toRoom ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2')}
                  data-testid="order-to-room"
                >
                  {toRoom ? `送到客房 ${target.g.roomNo}（出品单写房号）` : `送到客房 ${target.g.roomNo}？点一下`}
                </button>
              )}
              {target.g.deliverRoom && <p className="mt-1.5 text-[12.5px] font-semibold text-pine">送到 {target.g.deliverRoom} 房（出品单写房号）</p>}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2" data-testid="order-lines">
            {target && !cart.length && <p className="px-1 py-4 text-[13px] text-ink-3">还没点菜：输入菜名首字母，回车加入</p>}
            {lines.map((l, i) => (
              <button
                key={l.key}
                type="button"
                onClick={() => setCur(i)}
                aria-pressed={i === cur}
                className={cn('mb-1.5 block w-full rounded-[10px] border px-3 py-2 text-left', i === cur ? 'border-yuzu ring-1 ring-yuzu' : 'border-line')}
                data-testid={`cart-${i}`}
              >
                <span className="flex items-baseline gap-2">
                  <span className={cn('min-w-0 flex-1 truncate text-[14px] font-semibold', l.addonOf && 'pl-4 text-[13px] font-normal text-ink-2')}>
                    {l.addonOf ? '＋ ' : ''}
                    {l.dish?.name ?? '这道菜已经下架'}
                    {l.tier && l.dish?.prices && l.dish.prices.length > 1 ? `（${PRICE_TIER_LABELS[l.tier]}）` : ''}
                  </span>
                  <span className="num text-[13px] text-ink-2">{l.weight ? weightText(l.weight) : `× ${l.quantity}`}</span>
                  <Money cents={unitOf(l, l.dish) * l.quantity} className="w-[84px] text-right text-[14px] font-bold" />
                </span>
                {(() => {
                  const d = l.dish;
                  const small = d ? composeLineNote({ methods: pickedMethods(methodOptionsOf(d), l.methods ?? []), swaps: comboChoice(d.combo ?? [], l.swaps).texts, note: l.note }) : l.note;
                  const priced = d?.priceMode === 'open' ? '时价' : l.weight && d ? `每斤 ${formatYuan(l.customPrice ?? tierPriceOf(d, l.tier))}` : '';
                  return small || priced ? <span className="mt-0.5 block text-[12.5px] text-ink-3">{[priced, small].filter(Boolean).join(' · ')}</span> : null;
                })()}
                {FLAGS.some((f) => l[f]) && (
                  <span className="mt-1 flex flex-wrap gap-1">
                    {FLAGS.filter((f) => l[f]).map((f) => (
                      <span key={f} className="rounded-full bg-yuzu-soft px-2 py-0.5 text-[12px] font-semibold text-yuzu-deep">
                        {FLAG_LABELS[f]}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            ))}
            {orderNote && <p className="mt-1 rounded-md bg-paper-2 px-3 py-1.5 text-[12.5px] text-ink-2">整单备注：{orderNote}</p>}
          </div>
          {target && (
            <div className="shrink-0 border-t border-line px-3 pt-2 pb-3">
              <p className="text-[12px] text-ink-3">↑ ↓ 或点一下选中一道，再用下面的按钮或快捷键改</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="order-line-keys">
                {KEYS.filter((k) => k.line).map((k) => (
                  <button
                    key={k.key}
                    type="button"
                    onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
                    className={cn('flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold', k.st === 'ok' ? 'text-ink-2' : 'text-ink-4')}
                  >
                    <Kbd>{k.key}</Kbd> {k.name}
                  </button>
                ))}
                {(
                  [
                    ['+', '加一份', () => bump(1)],
                    ['−', '减一份', () => bump(-1)],
                    ['Del', '去掉', remove],
                    ['*', '改份数', () => void setQty()],
                  ] as const
                ).map(([k, name, run]) => (
                  <button key={k} type="button" onClick={run} className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold text-ink-2">
                    <Kbd>{k}</Kbd> {name}
                  </button>
                ))}
              </div>
              <PendingPanel
                op={op}
                onResolved={() =>
                  target && void after(target, cart.length, total, cart.some((l) => FLAGS.some((f) => l[f])) ? '等叫 / 加急 / 打包没标上（这一单是事后确认成功的），请按 F8 到点菜单里补标' : '')
                }
              />
              {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
            </div>
          )}
          <div className="shrink-0 px-3 pb-3">
            <Button variant="primary" size="lg" className="h-14 w-full text-[16px]" onClick={() => void submit()} disabled={!!problem || op.busy} data-testid="order-go">
              {op.busy ? '正在下单…' : mainText} {!problem && <Kbd>Enter</Kbd>}
            </Button>
          </div>
        </section>
      </main>

      <AuthorizeDialog<LineVoidGrantRequest>
        open={!!voidAuth}
        request={{ purpose: 'line_void', scope: { lineId: voidAuth?.line.billLineId ?? 0, amount: voidAuth?.line.amount ?? 0, name: voidAuth?.line.name ?? '', reason: voidAuth?.reason ?? '' } }}
        lines={
          voidAuth ? [`退菜「${voidAuth.line.name}」× ${voidAuth.line.quantity} · ${formatYuan(voidAuth.line.amount)}`, `责任：${VOID_BLAME_LABELS[voidAuth.blame]} · 原因：${voidAuth.reason}`] : []
        }
        onClose={() => setVoidAuth(null)}
        onGranted={(g) => {
          const v = voidAuth;
          setVoidAuth(null);
          if (v) void doVoid(v, g.grantId);
        }}
      />
      {/* 底部：左输入框 + F 键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="order-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="order-input-label">
              {finding ? '查找中' : label}
            </span>
            <input
              ref={inputRef}
              autoFocus
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                const v = e.target.value;
                if (!kit.ask) return setText(v.slice(0, 30));
                // 有选项时敲一个数字就是选那一项：先等一下，看是不是读卡器的头一个字（LONE_MS）
                if (kit.ask.options?.length && !kit.text && /^[1-9]$/.test(v)) return lone(() => kit.onInput(v));
                kit.onInput(v);
              }}
              onKeyDown={(e) => void kit.onInputKey(e)}
              placeholder={placeholder}
              aria-label={kit.ask ? kit.ask.title : '手牌号、桌号、房号，或菜名首字母'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="order-input"
            />
            {asCode && !kit.ask && <span className="shrink-0 text-[12.5px] text-ink-3">回车：找手牌 / 桌号 / 房号</span>}
          </div>
          <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="order-fkeys">
            {KEYS.filter((k) => !k.line).map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong',
                  k.st === 'ok' ? 'text-ink-2' : 'text-ink-4',
                )}
                title={k.st === 'wait' ? '暂未开放' : k.st === 'todo' ? '新版暂未开放，先用旧版' : undefined}
              >
                <Kbd>{k.key}</Kbd> {k.name}
              </button>
            ))}
            <span className="ml-1 text-[12px] text-ink-3">
              <Kbd>Tab</Kbd> 换出品口 · <Kbd>Enter</Kbd> {text ? '加菜 / 找人' : '下单'} · <Kbd>Esc</Kbd> 返回
            </span>
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[440px]" data-testid="order-ask">
          <AskPanel kit={kit} />
          {picking && !kit.ask && (
            <div className="rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift" role="group" aria-label={`${picking.dish.name}的做法`} data-testid="pick-panel">
              <div className="flex items-baseline gap-2">
                <span className="text-[14px] font-bold">{picking.dish.name}</span>
                {picking.qty > 1 && <span className="num text-[13px] text-ink-2">× {picking.qty}</span>}
                <span className="num ml-auto text-[14px] font-bold">
                  {(() => {
                    const d = picking.dish;
                    const of = (kind: Step['kind']) => picking.steps.flatMap((st, k) => (st.kind === kind ? picking.chosen[k]! : []));
                    const swaps = picking.steps.flatMap((st, k) => (st.kind === 'swap' && Number(picking.chosen[k]![0]) !== st.from ? [{ from: st.from!, to: Number(picking.chosen[k]![0]) }] : []));
                    const unit = tierPriceOf(d, of('tier')[0] as PriceTier | undefined) + methodsExtra(methodOptionsOf(d), [...of('group'), ...of('loose')]) + comboChoice(d.combo ?? [], swaps).extra;
                    const extra = of('addon').reduce((sum, id) => sum + (d.addons?.find((x) => String(x.id) === id)?.price ?? 0), 0);
                    return d.priceMode === 'open' ? '时价' : `${formatYuan(unit)}${d.priceMode === 'weight' ? '/斤' : ' 一份'}${extra ? `，加料 ${formatYuan(extra)}` : ''}`;
                  })()}
                </span>
              </div>
              <div className="mt-2 grid max-h-[38vh] gap-1 overflow-y-auto">
                {picking.steps.map((st, k) => (
                  <div
                    key={`${st.kind}-${st.name}`}
                    className={cn('flex flex-wrap items-center gap-1.5 rounded-[10px] px-2 py-1.5', k === picking.at ? 'bg-pine-tint' : '')}
                    data-testid={`pick-step-${k}`}
                  >
                    <button type="button" onClick={() => setPicking({ ...picking, at: k })} className="w-[92px] shrink-0 text-left text-[12.5px] font-semibold text-ink-2">
                      {st.name}
                      {st.required ? '' : '（可不选）'}
                    </button>
                    {st.opts.map((o, i) => {
                      const times = picking.chosen[k]!.filter((v) => v === o.value).length;
                      return (
                        <button
                          key={o.value}
                          type="button"
                          onClick={() => {
                            if (k !== picking.at) return setPicking({ ...picking, at: k });
                            pickOpt(i);
                          }}
                          className={cn(
                            'flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px]',
                            times ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2',
                            o.off && 'opacity-50',
                          )}
                        >
                          {k === picking.at && <span className="num opacity-70">{i + 1}</span>}
                          <span className="font-semibold">{o.label}</span>
                          {(o.off ?? o.sub) && <span className="opacity-80">{o.off ?? o.sub}</span>}
                          {st.kind === 'addon' && times > 0 && <span className="num">× {times}</span>}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[12px] text-ink-3">
                  数字键选 · <Kbd>←</Kbd> <Kbd>→</Kbd> 换组 · <Kbd>Enter</Kbd> 下一项，最后一项加入 · <Kbd>Esc</Kbd> 不加
                </span>
                <Button variant="primary" size="sm" className="ml-auto" onClick={() => void pickNext()} data-testid="pick-add">
                  {picking.at < picking.steps.length - 1 ? '下一项' : '加入'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}

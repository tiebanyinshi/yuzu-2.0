// 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）：放在餐桌上的平板，照 UI 设计师的《点餐系统版面模板-26.11.11》。
//
// 起始页 → 输入手牌、桌号、人数 → 翻菜单、加菜 → 订单抽屉（未下单 / 已下单）、备注 → 服务员输点单密码确认 → 下单成功。
// 下单与门店系统所有写操作一样带操作编号：提交前把编号与原请求（不含密码）存在这台平板上，断网、超时、服务器出错时进入
// 「结果待确认」——查回、原样重新提交（再输密码）或确认作废（再输密码）之后才能下新的一单。
// 菜单每 15 秒向门店系统取一次：价格、沽清、上下架、供应时段、后台改的版面都跟得上。
// 8.0.13（docs/EMENU.md 第 11 节）：「中 | EN」一键切换（i18n.tsx）、键盘弹起时页面不缩放（stage.tsx）、
// 跟手翻页（strip.tsx）与进入 / 退出的动效（motion.tsx、emenu.css）。

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { hasSelectableMethods, singleRequiredMethods } from '@shared/dishes';
import {
  dishBlock,
  EMENU_MAX_LINES,
  type EmenuDishView,
  type EmenuGuest,
  type EmenuMenu,
  type EmenuOpLookup,
  type EmenuOrderBody,
  type EmenuOrderResult,
  type EmenuSpecView,
  type EmenuTableCheck,
  emenuHasZh,
} from '@shared/emenu';
import { api, ApiError, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { connectionSnapshot, useConnection } from '../../lib/connection';
import { useLivePoll } from '../../lib/livePoll';
import { homeIsEmenu } from '../../lib/landing';
import { useCan, useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { Header } from './header';
import { blockLabel, both, bothText, dishNames, LangProvider, messages, optionLabel, specLabel, type Both, type Lang } from './i18n';
import { askRepeatAgain, EmenuRepeatAsk } from './repeat';
import { REPEAT_ORDER_CODE, REPEAT_SEEN_HEADER, seenHeaderValue } from '@shared/repeat-order';
import { answerRepeat } from '../../lib/repeatAsk';
import { ExitKey, LeaveSheet, type LeaveAction } from './exit';
import { TableDesk, type DeskResume } from './desk';
import type { TabletOpened, TabletTable } from '@shared/emenu-menus';
import { BiText, ModalButton, QueueBar, SmallDialog, SuccessModal, Toast } from './modals';
import { DishDetail, DishNoteDrawer, OrderDrawer, RemarkDrawer, SearchOverlay, type CartRow } from './overlays';
import { flyToOrder, overlayNav } from './motion';
import { PageCanvas, type PageCtx } from './pages';
import { EmenuTemplatesProvider } from './templates';
import { box, Stage } from './stage';
import { MenuStrip } from './strip';
import { LogoBlock, LogoRowBlock, PageWithImages, skipPageNodes, studioAssetUrl, studioPreviewOf, useEmenuLayout } from './studio';
import { StudioPreviewBand } from './previewBar';
import { EMENU_SURFACE, pageKeyOf, pagePinOf, resolveStartCover, studioPreviewMenuPath, studioPreviewPath, type StudioNode, type StudioPreviewView } from '@shared/studio';
import { StudioNodes } from '../../studio-render/StudioNodes';
import {
  cartKey,
  dequeueOrder,
  EMPTY_REMARK,
  enqueueOrder,
  loadState,
  markQueuedRefused,
  queuedOrders,
  rememberTable,
  parkCart,
  takeParked,
  removePending,
  savePending,
  saveState,
  usePendingOrder,
  orderUrl,
  pendingIsHere,
  useQueuedOrders,
  type CartLine,
  type PendingOrder,
  type QueuedOrder,
  type Remark,
  type TableSession,
} from './store';
import { OptionsDrawer, type PickedOptions } from './options';
import { cartRows, optionLineKeys, withLineNote, withOptionLines } from './cart';
import { dishDetail, indexMenu, type FlatPage } from './catalog';
import { NoMenu, PageDots, useMenuNavigation } from './navigation';
import { ConfirmOrder, PendingOrderModal, STAFF_EXTRA } from './orderDialogs';
import { StartBackdrop, StartPage } from './startPage';
import { buffetTablesOf, inStudioPreview, reasonOf } from './tableInfo';

/** 一页菜单页：内容（这一页的菜、这个分类的上下文）没变就不重画（8.1.6，QZ4）；语言、版面这些从上下文来，变了照样重画 */
const MemoPage = memo(PageCanvas);
const NO_NODES: StudioNode[] = [];

const ZH_M = messages('zh');
const EN_M = messages('en');

/** 服务员那一步的提示（8.1.6，QZ6）：两种语言都备好，显示时按当时的语言挑（切语言时跟着换） */
interface OpNote {
  error?: Both;
  hint?: Both;
}
const noteText = (note: OpNote | null, lang: Lang): { error?: string; hint?: string } | null =>
  note && { error: note.error && bothText(note.error, lang), hint: note.hint && bothText(note.hint, lang) };

const MENU_KEY = ['emenu', 'menu'] as const;
/** 「已下单」的缓存：手牌按来访；自助餐区的桌只填桌号的（餐厅第 3 批，visitId 为 0）按桌号 */
const guestKey = (visitId: number | null, tableName = '') => ['emenu', 'guest', visitId, visitId === 0 ? tableName : ''] as const;
const guestKeyOf = (g: EmenuGuest) => guestKey(g.visitId, g.table?.name ?? '');
/** 页面被系统刷新以后，这么久之内的那一次点餐接着用（之后再按设置的「多久没人动」核对） */
const RESTORE_MS = 3 * 3600_000;
const PIN_ERRORS = ['PIN_INVALID', 'PIN_LOCKED', 'PIN_NO_PERMISSION', 'BAD_REQUEST'];

/**
 * 工作台的预览点了欢迎页（MU43 起与客人一样点一下就进菜单）：一位样例客人，不找真的客人、不核对真的桌号；
 * 「已下单」是空的
 */
const previewGuest = (): EmenuGuest => ({ visitId: -1, tagCode: 'A8060', checkedInAt: new Date().toISOString(), ordered: [], orderedTotal: 0 });
const PREVIEW_SESSION: TableSession = { visitId: -1, tagCode: 'A8060', tableName: 'A01', guests: 2 };

type Overlay =
  | { kind: 'detail'; dishId: number; categoryId: number; origin?: { x: number; y: number } | null }
  /** 选做法、加料（8.1.17 BW9）：哪道菜的哪个规格、所在的分类现在能不能点 */
  | { kind: 'options'; dishId: number; itemId: number; open: boolean }
  | { kind: 'search' }
  | { kind: 'drawer'; tab: 'cart' | 'ordered' }
  | { kind: 'remark' }
  | { kind: 'dishNote'; key: string }
  | { kind: 'confirm'; total: number }
  | { kind: 'notice'; text: Both }
  /** queued：断网时存在了这台平板上（餐厅第 3b 批） */
  | { kind: 'success'; queued?: boolean }
  | { kind: 'pending' }
  | { kind: 'end' }
  | { kind: 'leave' }
  | null;

export function EmenuPage() {
  const qc = useQueryClient();
  const can = useCan();
  const { staff, store } = useSession();
  const saved = useMemo(() => loadState(RESTORE_MS), []);
  // 平板开台（第 E3 批）：服务员这一餐选的菜单（选桌页选好的；恢复的这一次点餐带着它）。没开平板开台的为 null，照以前自动挑的那份
  const [deskMenu, setDeskMenu] = useState<number | null>(saved?.session.menuId ?? null);
  // 服务员在选桌页选的桌（第 E4 批，MU30）：菜单只显示这张桌的出餐位置卖的菜
  const [deskTable, setDeskTable] = useState<string | null>(saved?.session.menuId !== undefined ? saved.session.tableName : null);
  // 工作台预览的条件（设计师 2026-12-17，链接上带的）：看哪份菜单、门店的几点、菜怎么显示（凭预览码另取），语言与字号
  // 第二步起在预览页里也能换（顶上那一条，previewBar.tsx），换了写回地址栏
  const studioPreview = useMemo(studioPreviewOf, []);
  const [previewView, setPreviewView] = useState<StudioPreviewView | null>(studioPreview?.view ?? null);
  const previewMenu = studioPreview && previewView ? studioPreviewMenuPath(studioPreview.code, previewView) : null;
  const homeLang: Lang = previewView?.lang === 'en' ? 'en' : 'zh';
  const menuQ = useQuery({
    queryKey: previewMenu ? [...MENU_KEY, previewMenu] : [...MENU_KEY, deskMenu, deskTable],
    queryFn: () => {
      if (previewMenu) return api.get<EmenuMenu>(previewMenu);
      const q = new URLSearchParams();
      if (deskMenu !== null) q.set('menu', String(deskMenu));
      if (deskMenu !== null && deskTable) q.set('table', deskTable);
      const s = q.toString();
      return api.get<EmenuMenu>(s ? `/api/emenu/menu?${s}` : '/api/emenu/menu');
    },
    refetchInterval: 15_000,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    // 预览码过期、菜单删了：别连试三次，早点写出来
    ...(previewMenu ? { retry: 1 } : {}),
  });
  const menu = menuQ.data ?? null;
  // 平板开台（第 E3 批起；第 E4 批删了旧起始页与开关）：平板打开是锁着的选桌页。工作台的预览（?studio=）照旧直接是欢迎页
  const deskOn = !inStudioPreview();
  // 选桌页锁着（MU9）：刚打开、客人页没人动回来的都锁；服务员输过点单密码下完单交回来的不锁
  const [deskLocked, setDeskLocked] = useState(true);
  // 服务员在选桌页开好台、交给客人的这张桌（店主 2026-12-16 MU43）：欢迎页只有氛围大图，点一下就进菜单。
  // 人数（收费区的桌连手牌）是服务员开台时填的，开台的结果待确认也在选桌页处理（desk.tsx）
  const handed = useRef<{ menuId: number; since: string; tableId: number; tableName: string } | null>(null);
  // 选桌页交给客人的第几次（#703 审查 P1）：接桌时要等门店系统回话，回来时已经换了一次（又点了别的桌、锁回选桌页）的不再接，
  // 免得晚到的那一份盖掉新的桌与会话、单记到别的桌上
  const handoff = useRef(0);
  // 断网点餐（ZB21）：选桌页上点了「断网点餐」——欢迎页只填桌号、点自助桌；下成或回去时清掉
  const walkIn = useRef(false);

  const [phase, setPhase] = useState<'desk' | 'start' | 'input' | 'menu'>(saved ? 'menu' : inStudioPreview() ? 'start' : 'desk');
  const [session, setSession] = useState<TableSession | null>(saved?.session ?? null);
  const [cart, setCart] = useState<CartLine[]>(saved?.cart ?? []);
  const [remark, setRemark] = useState<Remark>(saved?.remark ?? EMPTY_REMARK);
  const [overlay, setOverlayRaw] = useState<Overlay>(null);
  // 换层之前记下「从哪一层来、到哪一层去」：抽屉里换内容（未下单 ⇄ 备注）时旧的不播滑出、新的不重新滑进（motion.tsx）
  const cameFrom = useRef<string | null>(null);
  const setOverlay = useCallback((next: Overlay | ((cur: Overlay) => Overlay)) => {
    setOverlayRaw((cur) => {
      const to = typeof next === 'function' ? next(cur) : next;
      cameFrom.current = cur?.kind ?? null;
      overlayNav.to = to?.kind ?? null;
      return to;
    });
  }, []);
  const [lang, setLangRaw] = useState<Lang>(saved?.lang === 'en' ? 'en' : homeLang);
  const [toast, setToast] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<number | null>(null);
  const [bump, setBump] = useState(0);
  const storedPending = usePendingOrder();
  const pending = storedPending && pendingIsHere(storedPending, { storeId: store.id, staffId: staff.id }) ? storedPending : null;
  const hiddenPending = !!storedPending && !pending;
  // 断网应急（餐厅第 3b 批）：连不上门店系统（连续两次问不到，lib/connection）时，自助餐区的桌只填桌号照样能点，
  // 单先存在这台平板上（queued），网通了按先后自动补发。店里没设自助餐区的照旧（下单报连不上）
  const link = useConnection();
  const queued = useQueuedOrders(staff.id, store.id);
  const offlineMode = link.state === 'offline' && buffetTablesOf(menu).length > 0 && !inStudioPreview();
  /**
   * 结果待确认的那一单是从现在这份「未下单」发出去的（菜还留在这里；原样重提用记下的原请求，不用它）。
   * 刷新后恢复的（RESTORE_MS 内）有待确认的一律当作是它的
   */
  const [heldCart, setHeldCart] = useState<CartLine[] | null>(() => (pending && saved?.cart.length ? saved.cart : null));
  /**
   * 有一单结果待确认时先处理它、不加菜不下单。断网时例外（ZB27）：那一单要等网通了才处理得了，下一位照样能点、单存在平板上；
   * 但发出那一单的这份「未下单」不放开——再拿它下一单，那一单要是其实下成了就重复了。清空了（换下一位）才算新的
   */
  const holdForPending = !!pending && (!offlineMode || heldCart === cart);
  // UI 工作台的版面（8.1.1）：预览码 > 已发布的最新一版 > 内置的默认版面；新的一版只在停在起始页、没有弹窗时才换（GZ6）
  const layout = useEmenuLayout(menuQ.data ?? null, phase === 'start' && !overlay);
  const lastTouch = useRef(saved?.touchedAt ?? Date.now());

  // 这一次点餐随手存在平板上：页面被系统刷新了还在。
  // 下单成功、正在提示的那两秒里这一次点餐已经结束（马上回起始页），不再存——这时候页面被刷新也不会回到上一位客人的菜单里
  const ended = overlay?.kind === 'success';
  useEffect(() => {
    saveState(phase === 'menu' && session && !ended ? { session, cart, remark, lang } : null);
  }, [phase, session, cart, remark, lang, ended]);

  const say = useCallback((text: string, ms = 2200) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), ms);
  }, []);

  // 没下单的菜按桌留在平板上（MU23）：没人动锁回选桌页、服务员结束这一次点餐时存下。
  // 发出过一单、结果待确认的那一份不存（那一单要是其实下成了，再拿它下就重复了）
  const parkNow = useRef(() => {});
  parkNow.current = () => {
    if (session && cart.length && heldCart !== cart) parkCart(session.tableName, session.visitId, cart, remark);
  };
  const reset = useCallback(() => {
    answerRepeat(false);
    setPhase('start');
    handed.current = null;
    handoff.current++;
    walkIn.current = false;
    // 平板开台：回到选桌页一律锁着（解锁要服务员的点单密码）
    setDeskLocked(true);
    setSession(null);
    setCart([]);
    setRemark(EMPTY_REMARK);
    setOverlay(null);
    // 下一位客人从中文开始（EN8）；工作台预览从选的语言开始
    setLangRaw(homeLang);
  }, [setOverlay, homeLang]);

  // 预览页里换条件（设计师 2026-12-17 第二步）：写回地址栏，刷新不丢；换了语言从那个语言开始
  const changePreview = useCallback(
    (next: StudioPreviewView) => {
      if (!studioPreview) return;
      window.history.replaceState(window.history.state, '', studioPreviewPath(studioPreview.code, next));
      if (next.lang !== previewView?.lang) setLangRaw(next.lang === 'en' ? 'en' : 'zh');
      setPreviewView(next);
    },
    [studioPreview, previewView],
  );
  // 预览里画的菜单换了一份（选了别的、按时间自动换了一份）：回到欢迎页、清空没下单的菜，免得两份菜单的菜混在一起
  const previewMenuId = studioPreview ? (menu?.menuId ?? null) : null;
  const lastPreviewMenu = useRef(previewMenuId);
  useEffect(() => {
    if (previewMenuId === null) return;
    if (lastPreviewMenu.current !== null && lastPreviewMenu.current !== previewMenuId) reset();
    lastPreviewMenu.current = previewMenuId;
  }, [previewMenuId, reset]);

  // 回到开头就是选桌页；交给客人的空桌（或断网点餐）才显示欢迎页
  useEffect(() => {
    // 断网点餐时网通了：回选桌页（客人正在填的那一屏不打断）
    if (walkIn.current && !offlineMode && phase === 'start' && !overlay) walkIn.current = false;
    if (deskOn && phase === 'start' && !handed.current && !walkIn.current && !overlay) setPhase('desk');
  }, [deskOn, phase, overlay, offlineMode]);

  // 中英切换（8.0.13）：后台关掉以后只有中文
  const langOn = menu?.rules.langSwitch ?? false;
  const shown: Lang = langOn ? lang : homeLang;
  const m = messages(shown);
  // 回调里用的「现在的语言」：结果待确认那几步弹的提示条按点的那一刻的语言排
  const shownRef = useRef(shown);
  shownRef.current = shown;
  // 切换顺滑（8.1.6，QZ5）：浏览器支持页面转场（安卓 Chrome 111 起）、后台开着动效、平板没开「减少动态效果」时，
  // 旧画面先留着，新的排好以后整屏交叉淡入（0.25 秒，样式在 emenu.css 的 data-em-lang）；不然直接换
  const motionOn = menu?.rules.motion ?? false;
  const toggleLang = useCallback(() => {
    lastTouch.current = Date.now();
    const flip = () => setLangRaw((l) => (l === 'en' ? 'zh' : 'en'));
    const doc = document as Document & { startViewTransition?: (update: () => void) => { finished: Promise<unknown> } };
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (!motionOn || reduce || typeof doc.startViewTransition !== 'function') return flip();
    const root = document.documentElement;
    root.dataset.emLang = '';
    try {
      doc
        .startViewTransition(() => flushSync(flip))
        .finished.catch(() => undefined)
        .finally(() => delete root.dataset.emLang);
    } catch {
      delete root.dataset.emLang;
      flip();
    }
  }, [motionOn]);
  // 在起始页切到 EN 以后 1 分钟没人开始点：回到中文（EN8）；工作台预览回到选的语言
  useEffect(() => {
    if (phase !== 'start' || lang === homeLang) return;
    const t = window.setInterval(() => {
      if (Date.now() - lastTouch.current > 60_000) setLangRaw(homeLang);
    }, 5_000);
    return () => window.clearInterval(t);
  }, [phase, lang, homeLang]);

  // 没人动回到起始页（DC12）：清掉没下单的菜；「结果待确认」那一笔记在别处，不清
  const idleMinutes = menu?.rules.idleMinutes ?? 0;
  useEffect(() => {
    const touch = () => {
      lastTouch.current = Date.now();
    };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    return () => {
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
    };
  }, []);
  useEffect(() => {
    if (!idleMinutes || phase === 'start' || phase === 'desk') return;
    const check = () => {
      if (Date.now() - lastTouch.current > idleMinutes * 60_000) {
        parkNow.current();
        reset();
      }
    };
    check();
    const t = window.setInterval(check, 5_000);
    // 平板待机时定时器是停的：屏幕一亮（页面重新可见、回到前台）马上核对一次，不等下一个 5 秒——
    // 唤醒看到的直接是起始页，不会先闪一下上一位客人的菜单（店主 2026-11-14 的需求 7 第 5 点）
    const wake = () => {
      if (document.visibilityState !== 'hidden') check();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('focus', wake);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('focus', wake);
    };
  }, [idleMinutes, phase, reset]);

  // ───────────── 菜单：把各分类的页排成一条 ─────────────
  const categories = useMemo(() => menu?.categories ?? [], [menu]);

  const { flat, hitOf, searchHits } = useMemo(() => indexMenu(categories), [categories]);
  const { strip, index, setIndex, at, goTo } = useMenuNavigation(flat, phase === 'menu' && !overlay);
  const rows = useMemo<CartRow[]>(() => cartRows(cart, hitOf, shown, m), [cart, hitOf, shown, m]);
  const total = rows.reduce((s, r) => s + r.price * r.quantity, 0);
  const count = cart.reduce((s, l) => s + l.quantity, 0);
  const cartProblem = rows.length === 0 ? m.cartEmpty : rows.find((r) => r.problem) ? m.cartHasBlocked : null;
  // 页面上显示的备注（切到英文时选项显示英文）；送进厨房的仍是中文选项，由门店系统按交上去的选项拼
  const optionsEn = menu?.rules.optionsEn ?? {};
  // 下单要不要服务员输点单密码（后台设置，8.0.15 起默认不要）；菜单还没取到时按不要
  const requirePin = menu?.rules.requirePin ?? false;
  const remarkText = [
    ...remark.avoid.map((o) => optionLabel(o, shown, optionsEn)),
    ...(remark.serve ? [optionLabel(remark.serve, shown, optionsEn)] : []),
    ...(remark.custom.trim() ? [remark.custom.trim()] : []),
  ].join(shown === 'en' ? ', ' : '，');

  const addSpec = useCallback(
    (dish: EmenuDishView, spec: EmenuSpecView, open: boolean, from?: Element) => {
      const name = dishNames(dish, shown).main;
      if (holdForPending) return say(m.pendingFirst);
      const block = dishBlock(dish, open);
      if (block) return say(m.dishBlocked(name, blockLabel(block, shown, dish).main));
      if (spec.state === 'unavailable') return say(m.dishBlocked(name, blockLabel('unavailable', shown).main));
      if (spec.state !== 'ok') return say(m.specBlocked(name, spec.state === 'sold_out'));
      // 有需要挑选的做法、加料或可换套餐（8.1.17 BW9）：先在右边的抽屉里选，选好了再加；
      // 若全都是单选项必选组（例如奶茶温度只设了「热」且无糖度/其他标签），直接自动带上入篮，不再多弹一次
      if (spec.options) {
        const mustOpen = hasSelectableMethods(spec.options.methods, spec.options.groups) || spec.options.addons.length > 0 || (spec.options.swaps?.length ?? 0) > 0;
        if (mustOpen) return setOverlay({ kind: 'options', dishId: dish.id, itemId: spec.itemId, open });
        const picked: PickedOptions = { methods: singleRequiredMethods(spec.options.methods, spec.options.groups).map((o) => o.name), addons: [], swaps: [] };
        const keys = optionLineKeys(spec.itemId, picked);
        const mainKey = keys[0]!;
        const fresh = keys.filter((k) => !cart.some((l) => cartKey(l) === k)).length;
        if (cart.length + fresh > EMENU_MAX_LINES) return say(m.maxLines);
        const curOpt = cart.find((l) => cartKey(l) === mainKey);
        if ((curOpt?.quantity ?? 0) + 1 > 99) return say(m.maxPerDish);
        if (spec.remaining !== null && cart.filter((l) => l.itemId === spec.itemId).reduce((n, l) => n + l.quantity, 0) + 1 > spec.remaining) return say(m.onlyLeft(name, spec.remaining));
        setCart((c) => withOptionLines(c, dish.id, spec.itemId, picked));
        setBump((n) => n + 1);
        if (from) flyToOrder(from);
        say(m.added(name, specLabel(spec, shown)));
        return;
      }
      const cur = cart.find((l) => cartKey(l) === String(spec.itemId));
      const want = (cur?.quantity ?? 0) + 1;
      if (want > 99) return say(m.maxPerDish);
      if (spec.remaining !== null && want > spec.remaining) return say(m.onlyLeft(name, spec.remaining));
      if (!cur && cart.length >= EMENU_MAX_LINES) return say(m.maxLines);
      setCart((c) =>
        c.some((l) => cartKey(l) === String(spec.itemId))
          ? c.map((l) => (cartKey(l) === String(spec.itemId) ? { ...l, quantity: l.quantity + 1 } : l))
          : [...c, { itemId: spec.itemId, dishId: dish.id, quantity: 1 }],
      );
      setBump((n) => n + 1);
      // 一个小圆点从加号飞向右上角的订单图标
      if (from) flyToOrder(from);
      say(m.added(name, specLabel(spec, shown)));
    },
    [cart, holdForPending, say, shown, m, setOverlay],
  );

  /**
   * 选好做法、加料以后加进未下单（8.1.17 BW9）：同一道菜同一个规格同样的做法合成一行，做法不同的另起一行；
   * 加料各一行、挂在这一行主菜上（下单时带 addonOf，出品单上写「配 某菜」）
   */
  const addOptions = (dish: EmenuDishView, spec: EmenuSpecView, picked: PickedOptions) => {
    const name = dishNames(dish, shown).main;
    const keys = optionLineKeys(spec.itemId, picked);
    const mainKey = keys[0]!;
    const fresh = keys.filter((k) => !cart.some((l) => cartKey(l) === k)).length;
    if (cart.length + fresh > EMENU_MAX_LINES) return say(m.maxLines);
    const cur = cart.find((l) => cartKey(l) === mainKey);
    if ((cur?.quantity ?? 0) + 1 > 99) return say(m.maxPerDish);
    if (spec.remaining !== null && cart.filter((l) => l.itemId === spec.itemId).reduce((n, l) => n + l.quantity, 0) + 1 > spec.remaining) return say(m.onlyLeft(name, spec.remaining));
    setCart((c) => withOptionLines(c, dish.id, spec.itemId, picked));
    setBump((n) => n + 1);
    setOverlay(null);
    say(m.added(name, specLabel(spec, shown)));
  };

  const setQuantity = (key: string, quantity: number) => {
    const line = cart.find((l) => cartKey(l) === key);
    const main = line?.addonOf ? cart.find((l) => cartKey(l) === line.addonOf) : undefined;
    const left = line?.addonOf ? hitOf(main?.itemId ?? 0)?.spec.options?.addons.find((a) => a.itemId === line.itemId)?.remaining : hitOf(line?.itemId ?? 0)?.spec.remaining;
    const max = Math.min(99, left ?? 99);
    setCart((c) => {
      const next = c.flatMap((l) => (cartKey(l) !== key ? [l] : quantity <= 0 ? [] : [{ ...l, quantity: quantity > l.quantity ? Math.max(l.quantity, Math.min(quantity, max)) : quantity }]));
      // 主菜拿掉了：配它的加料一起拿掉
      return next.filter((l) => !l.addonOf || next.some((x) => cartKey(x) === l.addonOf));
    });
  };

  // ───────────── 已下单 ─────────────
  const drawerOrdered = overlay?.kind === 'drawer' && overlay.tab === 'ordered';
  const guestQ = useQuery({
    queryKey: guestKey(session?.visitId ?? null, session?.tableName),
    queryFn: async () =>
      session!.visitId > 0
        ? api.get<EmenuGuest>(`/api/emenu/guest?tag=${encodeURIComponent(session!.tagCode)}`)
        : // 只填桌号的：这张桌这次开台已经点了的
          ((await api.get<EmenuTableCheck>(`/api/emenu/table?table=${encodeURIComponent(session!.tableName)}`)).guest ?? null),
    // 工作台的预览不找真的客人（「已下单」一页是空的）
    enabled: !!session && drawerOrdered && session.visitId >= 0,
    refetchInterval: drawerOrdered ? 15_000 : false,
    retry: false,
  });
  const guest = guestQ.data && session && guestQ.data.visitId === session.visitId && (session.visitId > 0 || guestQ.data.table?.name === session.tableName) ? guestQ.data : null;

  // ───────────── 下单与结果待确认 ─────────────
  // 几件事在办（下单、查回、作废）：用计数，一件办完不会把另一件还没办完的也当成办完
  const [opCount, setOpCount] = useState(0);
  const opBusy = opCount > 0;
  const opBegin = () => setOpCount((n) => n + 1);
  const opEnd = () => setOpCount((n) => Math.max(0, n - 1));
  const [opNote, setOpNote] = useState<OpNote | null>(null);
  /** 正在发的那一单的操作编号（发出去到有答复之间） */
  const sending = useRef<string | null>(null);
  /** 已经自动查回过、或是这一页自己发出去的操作编号：不再自动查 */
  const autoChecked = useRef<string | null>(null);

  const finish = useCallback(
    (order: EmenuOrderResult) => {
      qc.setQueryData(guestKeyOf(order.guest), order.guest);
      void qc.invalidateQueries({ queryKey: MENU_KEY });
      rememberTable(order.tableName);
      setCart([]);
      setRemark(EMPTY_REMARK);
      setOpNote(null);
      setOverlay({ kind: 'success' });
    },
    [qc, setOverlay],
  );

  /**
   * 发出一单（新的一单或原样重提）。返回：ok 成功；rejected 被明确拒绝（message 是原因）；uncertain 结果不明。
   * 发出去到有答复之间，这一单已经记在平板上（pending 不为空）——这段时间不自动查回：查不到会把「下单」按钮放开，
   * 再点一次就是另一个操作编号的第二单。
   */
  const sendOnce = useCallback(
    async (p: PendingOrder, pin: string, isRetry: boolean, seen: readonly number[]): Promise<{ outcome: 'ok' | 'rejected' | 'uncertain'; message?: Both; error?: ApiError }> => {
      const rejected = (message: Both, error?: ApiError) => {
        // 「刚点过同样的」另外弹窗问（send），不写在这一步的提示里
        if (error?.code !== REPEAT_ORDER_CODE) setOpNote({ error: message });
        return { outcome: 'rejected' as const, message, error };
      };
      if (!pendingIsHere(p, { storeId: store.id, staffId: staff.id })) return rejected(both((t) => t.pendingOtherContext));
      const saved = savePending(p);
      // 这台平板上还有另一单结果待确认：先处理完，不发新的（也不覆盖那一单的记录）
      if (saved === 'other') {
        if (pending) setOverlay({ kind: 'pending' });
        return rejected(both((t) => (pending ? t.otherPending : t.pendingOtherContext)));
      }
      // 记录存不进这台平板：一旦回复丢了就找不回原编号，所以这一单不发
      if (saved === 'failed') return rejected(both((t) => t.storeFailed));
      autoChecked.current = p.key;
      sending.current = p.key;
      opBegin();
      try {
        const order = await api.post<EmenuOrderResult>(orderUrl('/api/emenu/orders', p.origin), { ...p.body, pin }, { headers: { [REPEAT_SEEN_HEADER]: seenHeaderValue(seen) } });
        removePending(p.key);
        finish(order);
        return { outcome: 'ok' };
      } catch (raw) {
        // 第一次发被「连不上服务器、没发出去」挡下（8.1.3）：等同明确拒绝，这一单没下、菜还在；重提时照旧待确认
        const error = isRetry ? raw : notSentAsRejection(raw);
        if (isRejected(error)) {
          // 另一页面换了店或账号时，原单仍待核对，不能作废或删除。
          if (error.code === 'EMENU_PENDING_CONTEXT_CHANGED') {
            setOpNote({ error: both((t) => t.pendingOtherContext) });
            return { outcome: 'uncertain' };
          }
          // 点单密码不对、锁了、这位员工没有权限：门店系统在动账单之前就拒绝了，这一次什么都没做
          const pinProblem = PIN_ERRORS.includes(error.code) || error.status === 401;
          if (!isRetry) {
            removePending(p.key);
            return rejected(reasonOf(error), error);
          }
          if (pinProblem) {
            // 后台刚把「点单密码」打开或关掉：取一次最新的设置，弹窗跟着变
            void qc.invalidateQueries({ queryKey: MENU_KEY });
            const reason = reasonOf(error);
            setOpNote({ error: both((t, l) => t.stillPending(reason[l])) });
            return { outcome: 'uncertain' };
          }
          if (error.code !== 'OP_ABANDONED') {
            // 重提被明确拒绝，不代表之前那次结果不明的请求不会随后生效：先在门店系统作废编号，再下结论
            let fenced: EmenuOpLookup | null = null;
            try {
              fenced = await api.post<EmenuOpLookup>(orderUrl(`/api/emenu/orders/by-key/${p.key}/abandon`, p.origin), { pin });
            } catch {
              /* 作废没有完成，下面按待确认处理 */
            }
            if (fenced?.found) {
              removePending(p.key);
              finish(fenced.order);
              return { outcome: 'ok' };
            }
            if (!fenced?.abandoned) {
              const reason = reasonOf(error);
              setOpNote({ error: both((t, l) => t.retryRefused(reason[l])) });
              return { outcome: 'uncertain' };
            }
          }
          // 门店系统明确拒绝（含这个编号已经作废）：没有生效
          removePending(p.key);
          return rejected(reasonOf(error), error);
        }
        const reason = error instanceof UncertainError && error.reason !== 'server' ? reasonOf(error) : both((t) => t.serverTrouble);
        setOpNote({ error: both((t, l) => t.unsure(reason[l])) });
        return { outcome: 'uncertain' };
      } finally {
        sending.current = null;
        opEnd();
      }
    },
    [finish, setOverlay, qc, pending, store.id, staff.id],
  );

  /** 发出一单；被「刚点过同样的」挡回来的（防并发 BK7）先问一句，再加一份的换个操作编号再发 */
  const send = useCallback(
    async (p: PendingOrder, pin: string, isRetry: boolean) => {
      let result = await sendOnce(p, pin, isRetry, []);
      for (let seen: readonly number[] = []; result.outcome === 'rejected'; ) {
        opBegin();
        const again = await askRepeatAgain(result.error, seen).finally(opEnd);
        if (again === null) break;
        if (again === 'stop') {
          setOpNote({ hint: both((t) => t.notPlaced(t.repeatStopped)) });
          return { outcome: 'rejected' as const, message: both((t) => t.repeatStopped) };
        }
        seen = again.seen;
        result = await sendOnce({ ...p, key: again.key, body: { ...p.body, clientKey: again.key }, createdAt: new Date().toISOString() }, pin, false, seen);
      }
      return result;
    },
    [sendOnce],
  );

  const settle = useCallback(
    (key: string, found: EmenuOpLookup, miss: Both) => {
      if (found.found) {
        removePending(key);
        finish(found.order);
      } else if (found.abandoned) {
        // 门店系统确认已经作废：原来那一单永远不会生效。这一笔到此结束，回到起始页、清掉手牌与没下单的菜，
        // 下一位直接开始（需求 7：下单成功、作废都算一笔结束；原来是留在这张手牌的菜单里）
        removePending(key);
        setOpNote(null);
        reset();
        say(
          bothText(
            both((t) => t.abandoned),
            shownRef.current,
          ),
          4000,
        );
      } else {
        setOpNote({ hint: miss });
      }
    },
    [finish, say, reset],
  );

  const checkPending = useCallback(async () => {
    if (!pending) return;
    opBegin();
    try {
      settle(
        pending.key,
        await api.get<EmenuOpLookup>(orderUrl(`/api/emenu/orders/by-key/${pending.key}`, pending.origin)),
        both((t) => t.checkMiss(requirePin)),
      );
    } catch (error) {
      const reason = reasonOf(error);
      setOpNote({ error: both((t, l) => t.checkFailed(reason[l])) });
    } finally {
      opEnd();
    }
  }, [pending, settle, requirePin]);

  const abandonPending = useCallback(
    async (pin: string) => {
      if (!pending) return;
      opBegin();
      try {
        settle(
          pending.key,
          await api.post<EmenuOpLookup>(orderUrl(`/api/emenu/orders/by-key/${pending.key}/abandon`, pending.origin), { pin }),
          both((t) => t.abandonUnfinished),
        );
      } catch (error) {
        const reason = reasonOf(error);
        setOpNote({ error: isRejected(error) ? reason : both((t, l) => t.abandonFailed(reason[l])) });
      } finally {
        opEnd();
      }
    },
    [pending, settle],
  );

  // 上一次留下的待确认记录（页面被刷新、平板重开）：进菜单时自动只读查一次。
  // 这一页自己发出去的一单不在这里查（send 已经记进 autoChecked）：正在发的时候查不到不说明什么，发完没有答复会弹出「结果待确认」
  useEffect(() => {
    if (!pending || phase !== 'menu' || sending.current || autoChecked.current === pending.key) return;
    autoChecked.current = pending.key;
    void checkPending();
  }, [pending, phase, checkPending]);

  // ───────────── 断网存在平板上的单：网通了自动补发（餐厅第 3b 批） ─────────────
  /**
   * 门店系统明确拒绝了补发的那一单：转进「结果待确认」，服务员在那里查回、作废（拒绝也不能断定之前哪一次没有生效，
   * 与原样重提被拒绝一样先作废再下结论）。那一格被占着的先留在存着的单里、标上原因，下一轮再转。
   */
  const handOver = useCallback((q: QueuedOrder, reason: string): boolean => {
    const origin = { storeId: q.storeId, staffId: q.staffId };
    const record = { key: q.key, body: q.body, quantity: q.quantity, createdAt: q.createdAt, refused: reason, origin };
    if (savePending(record) !== 'saved') {
      if (q.refused !== reason) markQueuedRefused(q.key, reason);
      return false;
    }
    dequeueOrder(q.key);
    return true;
  }, []);
  const flushing = useRef(false);
  /** 按存下的先后一单一单补发（不带点单密码，ZB20）；连不上、门店系统忙、出错的停下，下一轮原样再发（同一个操作编号只生效一次） */
  const flushQueue = useCallback(async () => {
    if (flushing.current || connectionSnapshot().state === 'offline') return;
    flushing.current = true;
    try {
      for (const q of queuedOrders(staff.id, store.id)) {
        if (q.refused) {
          handOver(q, q.refused);
          continue;
        }
        try {
          const order = await api.post<EmenuOrderResult>(orderUrl('/api/emenu/orders', q), q.body);
          dequeueOrder(q.key);
          qc.setQueryData(guestKeyOf(order.guest), order.guest);
        } catch (error) {
          const later =
            !isRejected(error) ||
            error.status === 401 ||
            error.status === 429 ||
            ['BUSY', 'RATE_LIMITED', 'OVERLOADED', 'BLOB_STORE_UNAVAILABLE', 'EMENU_PENDING_CONTEXT_CHANGED'].includes(error.code);
          if (later) break;
          handOver(q, reasonOf(error).zh);
        }
      }
    } finally {
      flushing.current = false;
    }
  }, [qc, handOver, staff.id, store.id]);
  const waiting = queued.length > 0;
  // 每 15 秒一轮；断网、页面在后台不发，网通了、切回来马上发；「结果待确认」那一格空出来也马上转（pending 变了重来）
  useLivePoll(
    async () => {
      if (waiting) await flushQueue();
    },
    [waiting, flushQueue, pending?.key],
    { intervalMs: 15_000 },
  );
  /** 最上面那一条：断网了、几单待补发、几单补发没成（点一下打开结果待确认） */
  const stuck = queued.filter((q) => q.refused).length + (pending?.refused ? 1 : 0);
  const bar = offlineMode
    ? { text: m.offlineBar(queued.length), tone: 'alert' as const }
    : stuck > 0
      ? { text: m.queueRefusedBar(stuck), tone: 'alert' as const, open: !!pending?.refused }
      : waiting
        ? { text: m.queueBar(queued.length), tone: 'calm' as const }
        : hiddenPending
          ? { text: m.pendingOtherContext, tone: 'alert' as const }
          : null;

  // 选桌页顶上那一条：有本店本账号的一单结果待确认（含补发被拒转进来的）就能点开处理
  const openPending = () => {
    setDeskLocked(true);
    setOverlay({ kind: 'pending' });
  };
  const deskNotice = pending ? { text: bar?.text ?? m.pendingAtDesk, onOpen: openPending } : bar ? { text: bar.text } : null;

  // ───────────── 页面 ─────────────
  // 每一页菜单页的上下文（8.1.6，QZ4）：按分类各一份、只在分类或「闪一下的那道菜」变了时换新的——菜单页用 memo 包着，
  // 开大图、开抽屉、加菜、弹提示时不再整组重画。点开、加菜的处理照最新的状态做（放在 ref 里）
  const pageActs = useRef({ addSpec, setOverlay });
  pageActs.current = { addSpec, setOverlay };
  const pageCtxs = useMemo(() => {
    const out = new Map<string, PageCtx>();
    for (const c of categories) {
      const base: PageCtx = {
        categoryName: c.name,
        categoryNameEn: c.nameEn,
        open: c.open,
        flashId,
        onOpen: (dish, origin) => pageActs.current.setOverlay({ kind: 'detail', dishId: dish.id, categoryId: c.id, origin }),
        onAdd: (dish, from) => {
          const usable = dish.specs.filter((s) => s.state === 'ok');
          // 有几个规格的进详情选；只有一个的直接加
          if (dish.specs.length > 1) pageActs.current.setOverlay({ kind: 'detail', dishId: dish.id, categoryId: c.id });
          else pageActs.current.addSpec(dish, usable[0] ?? dish.specs[0]!, c.open, from);
        },
      };
      // 每一页带上自己的编号（8.4.x）：工作台里单独改过的页叠上那一页的改动
      c.pages.forEach((_, pageNo) => out.set(pageKeyOf(c.id, pageNo), { ...base, pageKey: pageKeyOf(c.id, pageNo) }));
    }
    return out;
  }, [categories, flashId]);
  const pageCtx = (f: FlatPage): PageCtx => pageCtxs.get(pageKeyOf(f.category.id, f.pageNo))!;

  /**
   * 真的离开电子菜单（8.1.15，TC3、TC7）：记在平板上的这一次点餐先清掉（下一个人进来从起始页开始），再整页跳走——
   * 返回工作台去门店系统的首页；退出登录回登录页；退出预览回工作台的编辑页（没有工作台权限的回正常的菜单）
   */
  const leave = (action: LeaveAction) => {
    saveState(null);
    if (action === 'signout') return void api.post('/api/auth/logout').finally(() => window.location.assign('/login'));
    window.location.assign(action === 'preview' ? (can('studio.edit') ? '/studio/emenu' : '/emenu') : '/');
  };
  /**
   * 返回 / 退出那一层（8.1.15，TC1–TC10）：左下角的键 + 点开的退出界面。弹窗、抽屉、大图开着或正在输入信息时键不显示。
   * 菜单取不回来、平板点餐没开的那两种画面也有——原来卡在那里只能长按版权行，而那两屏没有版权行
   */
  // overDesk：选桌页盖在上面（菜单页那一屏）时不出这个键——选桌页自己有「退出平板点餐」；
  // 「平板点餐没有开启」「菜单取不回来」那两屏没有选桌页，照旧出。
  // atGuest：平板开台交到客人手上的欢迎页、菜单页——店主 2026-12-16（MU39、MU40）：
  // 这两屏不给返回工作台、退出登录（平板在客人手上），只在选桌页给。开了台的（MU43 起服务员在选桌页开好台才交出来，
  // 欢迎页也是开了台的）只有客人的「继续点餐」「结束点餐 · 回到选桌页」；断网点餐还没填的欢迎页给员工按住「回选桌页」
  const leaveLayer = (where: 'menu' | 'start', tone: string, overDesk = false, atGuest = false) => {
    const desk = atGuest && deskOn && !overDesk && !layout.preview && (where === 'menu' ? !!session : !!handed.current || walkIn.current);
    const opened = where === 'menu' || (desk && !!session && !!handed.current);
    return (
      <>
        {!overlay && phase !== 'input' && !overDesk && (
          <ExitKey kind={layout.preview ? 'preview' : where === 'menu' || desk ? 'back' : 'exit'} tone={tone} onClick={() => setOverlay({ kind: 'leave' })} />
        )}
        {overlay?.kind === 'leave' && (
          <LeaveSheet
            phase={opened ? 'menu' : 'start'}
            tagCode={session ? session.tagCode || session.tableName : null}
            byTable={session?.visitId === 0}
            cartCount={count}
            pending={!!pending}
            staffName={staff.displayName}
            hasHome={!homeIsEmenu(can)}
            preview={!!layout.preview}
            requirePin={menu?.rules.requirePin ?? false}
            desk={desk}
            onBackDesk={reset}
            onClose={() => setOverlay(null)}
            onEnd={() => {
              parkNow.current();
              reset();
            }}
            onLeave={leave}
          />
        )}
      </>
    );
  };

  if (!menu) {
    return (
      <Stage testId="emenu">
        <StartBackdrop coverUrl={null} />
        <div style={{ ...box(0, 480, 1024), textAlign: 'center', fontSize: 13, color: 'var(--em-mute)' }} data-testid="emenu-loading">
          {/* 菜单还没取到：不知道这台平板上次是哪种语言，两种都写（8.1.6，QZ6）；
              页面刷新前客人切到了英文的（记在这台平板上）只写英文（8.4.x EE4：英文页面不留中文） */}
          {menuQ.isError && layout.previewError ? (
            <div data-testid="emenu-preview-gone">{layout.previewError}</div>
          ) : menuQ.isError ? (
            <>
              {lang === 'en' ? <div className="em-en">{EN_M.cannotReach}</div> : ZH_M.cannotReach}
              {lang !== 'en' && <EnLine>{EN_M.cannotReach}</EnLine>}
              <button
                type="button"
                onClick={() => void menuQ.refetch()}
                style={{ marginTop: 14, height: 28, padding: '0 22px', border: '0.5px solid var(--em-mute)', background: 'transparent', fontSize: 14, color: 'var(--em-ink)' }}
                data-testid="emenu-loading-retry"
              >
                {lang === 'en' ? null : ZH_M.tryAgain} <span className="em-en">{EN_M.tryAgain}</span>
              </button>
            </>
          ) : lang === 'en' ? (
            <div className="em-en">{EN_M.opening}</div>
          ) : (
            <>
              {ZH_M.opening}
              <EnLine>{EN_M.opening}</EnLine>
            </>
          )}
        </div>
        {leaveLayer('start', 'var(--em-ink)')}
      </Stage>
    );
  }

  // 工作台的预览：平板点餐还没开也能看样子
  if (!menu.enabled && !layout.preview) {
    return (
      <Stage testId="emenu">
        <StartBackdrop coverUrl={null} />
        <div style={{ ...box(262, 470, 500), textAlign: 'center', fontSize: 14, lineHeight: '24px' }} data-testid="emenu-disabled">
          {lang === 'en' ? <div className="em-en">{EN_M.emenuOff}</div> : ZH_M.emenuOff}
          {lang !== 'en' && <EnLine>{EN_M.emenuOff}</EnLine>}
          <div style={{ fontSize: 12, color: 'var(--em-mute)' }}>
            {lang === 'en' ? 'Please ask the owner to turn it on in Admin → E-menu → Settings (dining must be on too)' : '请店主在「后台 → 电子菜单 → 设置」里打开（还要开着餐饮功能）'}
            {can('emenu.manage') && (
              <>
                <br />
                <a href="/admin/emenu" style={{ color: 'var(--em-tan)', textDecoration: 'underline' }}>
                  {lang === 'en' ? 'Open settings' : '去后台设置'}
                </a>
              </>
            )}
          </div>
        </div>
        {leaveLayer('start', 'var(--em-ink)')}
      </Stage>
    );
  }

  const detail = (() => {
    if (overlay?.kind !== 'detail') return null;
    const category = categories.find((c) => c.id === overlay.categoryId);
    if (!category) return null;

    const current = dishDetail(category, overlay.dishId);
    if (!current) return null;
    const move = (d: EmenuDishView) => () => {
      // 上一道 / 下一道：关掉时缩回屏幕正中（不是最初点开的那道菜的位置）
      setOverlay({ kind: 'detail', dishId: d.id, categoryId: category.id, origin: null });
      // 后面的菜单页跟着翻到这道菜所在的那一页
      const page = flat.findIndex((f) => f.category.id === category.id && f.page.dishes.some((x) => x?.id === d.id));
      if (page >= 0) goTo(page, 'jump');
    };

    return { dish: current.dish, category, origin: overlay.origin, prev: current.prev ? move(current.prev) : null, next: current.next ? move(current.next) : null };
  })();

  // 选桌页点了用餐中的桌（第 E3 批，MU7）：直接进菜单接着点
  const pickTable = async (t: TabletTable, menuId: number, resume: DeskResume) => {
    const mine = ++handoff.current;
    const since = new Date().toISOString();
    setDeskMenu(menuId);
    setDeskTable(t.name);
    const enter = (s: TableSession) => {
      setSession({ ...s, menuId, menuSince: since });
      // 这张桌上次没下单的菜还在（MU23）：接着点
      const parked = takeParked(s.tableName, s.visitId, t.since);
      setCart(parked?.cart ?? []);
      setRemark(parked?.remark ?? EMPTY_REMARK);
      setIndex(0);
      setPhase('menu');
      lastTouch.current = Date.now();
    };
    const tag = resume.tag;
    const guests = resume.info.guests ?? t.guests ?? 1;
    if (tag) return enter({ visitId: tag.visitId, tagCode: tag.code, tableName: resume.info.tableName, guests });
    if (resume.info.buffet) {
      try {
        const r = await api.get<EmenuTableCheck>(`/api/emenu/table?table=${encodeURIComponent(resume.info.tableName)}`);
        if (handoff.current !== mine) return;
        return enter({ visitId: 0, tagCode: '', tableName: r.tableName, guests, ...(r.checkedAt ? { seenAt: r.checkedAt, tableRevision: r.tableRevision } : {}) });
      } catch (e) {
        if (handoff.current !== mine) return;
        return say(errorMessage(e));
      }
    }
    // 门店系统只给这两种（手牌开的、自助桌）；后台刚把这一区改掉了自助位置之类：刷新再点
    say('这张桌刚变过，请刷新选桌页再点');
  };
  // 选桌页开好了台（店主 2026-12-16 MU43）：服务员填了人数（收费区的桌连手牌），把平板交给客人——
  // 欢迎页只有氛围大图，客人点一下就进菜单，什么都不用填
  const openedTable = async (t: TabletTable, menuId: number, opened: TabletOpened) => {
    const mine = ++handoff.current;
    const since = new Date().toISOString();
    let s: TableSession = opened.tag
      ? { visitId: opened.tag.visitId, tagCode: opened.tag.code, tableName: opened.tableName, guests: opened.guests }
      : { visitId: 0, tagCode: '', tableName: opened.tableName, guests: opened.guests };
    if (!opened.tag) {
      // 自助桌：与接着点一样带上核对桌号的那一刻（#332）——之后这张桌清台换了一拨，这台平板晚到的单不记到下一拨上。
      // 取不到的照以前欢迎页开台那样不带，下单照旧能记；最多等 5 秒（这时开台框还开着、服务员在等）
      try {
        const r = await api.get<EmenuTableCheck>(`/api/emenu/table?table=${encodeURIComponent(opened.tableName)}`, { timeoutMs: 5_000 });
        if (r.checkedAt) s = { ...s, tableName: r.tableName, seenAt: r.checkedAt, tableRevision: r.tableRevision };
      } catch {
        // 照以前不带
      }
    }
    if (handoff.current !== mine) return;
    setDeskMenu(menuId);
    setDeskTable(opened.tableName);
    rememberTable(opened.tableName);
    // 新开的一拨客人：这张桌上一拨留下没下单的菜扔掉（MU23 只给同一拨）
    parkCart(s.tableName, s.visitId, [], EMPTY_REMARK);
    handed.current = { menuId, since, tableId: t.id, tableName: s.tableName };
    setSession({ ...s, menuId, menuSince: since });
    setCart([]);
    setRemark(EMPTY_REMARK);
    setIndex(0);
    setPhase('start');
  };
  /** 欢迎页点了一下（MU43）：开好台的直接进菜单；工作台预览按一位样例客人进；断网点餐照旧填桌号、人数 */
  const startOrdering = () => {
    lastTouch.current = Date.now();
    if (session && handed.current) return setPhase('menu');
    if (inStudioPreview()) {
      qc.setQueryData(guestKeyOf(previewGuest()), previewGuest());
      setSession(PREVIEW_SESSION);
      setCart([]);
      setRemark(EMPTY_REMARK);
      setIndex(0);
      return setPhase('menu');
    }
    setPhase('input');
  };
  const inMenu = phase === 'menu' && !!session;
  const menuNodes = layout.doc.screens.menu?.nodes ?? NO_NODES;
  // 抽屉里换内容（未下单 ⇄ 备注 / 单品备注）：新的那一块不重新滑进来
  const swap = cameFrom.current === 'drawer' || cameFrom.current === 'remark' || cameFrom.current === 'dishNote';
  return (
    <Stage testId="emenu" motion={menu.rules.motion} lang={shown} big={previewView?.size ? previewView.size === 'big' : menu.rules.textSize !== 'design'} vars={layout.vars}>
      <LangProvider value={shown}>
        {/* 卡片模板（8.1.2）：菜单页 11 种版式里每一块的位置照版面里设计师改过的 */}
        <EmenuTemplatesProvider templates={layout.doc.templates} dishStates={layout.doc.dishStates} pages={layout.doc.pages} layouts={layout.doc.layouts}>
          {phase === 'desk' ? (
            // 退出界面、结果待确认开着时选桌页让开（它盖在整页上面）；关掉再回来是锁着的
            overlay ? null : (
              <TableDesk
                locked={deskLocked}
                onLock={setDeskLocked}
                onMenu={setDeskMenu}
                onPick={(t, menuId, resume) => pickTable(t, menuId, resume)}
                onOpened={(t, menuId, opened) => openedTable(t, menuId, opened)}
                onOffline={
                  offlineMode
                    ? () => {
                        walkIn.current = true;
                        setPhase('start');
                      }
                    : undefined
                }
                onExit={() => {
                  setDeskLocked(true);
                  setOverlay({ kind: 'leave' });
                }}
                notice={deskNotice}
              />
            )
          ) : inMenu ? (
            <>
              {/* 菜单页的几块（UI 工作台的版面，8.1.1）：菜单页、顶栏、翻页圆点，以及设计师加的装饰 */}
              <StudioNodes
                nodes={menuNodes}
                ctx={{
                  surface: EMENU_SURFACE,
                  lang: shown,
                  assetUrl: studioAssetUrl,
                  components: layout.doc.components,
                  // 嵌在某一页里的图（8.4.x 图片导入）画在那一页里面、跟着翻页，不在这一层
                  skip: skipPageNodes,
                  blocks: {
                    'menu.pages': () =>
                      flat.length === 0 ? (
                        <NoMenu />
                      ) : (
                        <div key={session.visitId} className="em-page-in" style={{ ...box(0, 0, 1024, 768) }}>
                          <MenuStrip
                            ref={strip}
                            count={flat.length}
                            index={Math.min(index, flat.length - 1)}
                            onIndex={setIndex}
                            pageKey={(i) => `${flat[i]!.category.id}-${flat[i]!.pageNo}`}
                            renderPage={(i) => (
                              <PageWithImages
                                screenNodes={menuNodes}
                                pageKey={pageKeyOf(flat[i]!.category.id, flat[i]!.pageNo)}
                                layoutPin={pagePinOf(layout.doc, pageKeyOf(flat[i]!.category.id, flat[i]!.pageNo), flat[i]!.page.layout)}
                                lang={shown}
                              >
                                <MemoPage page={flat[i]!.page} ctx={pageCtx(flat[i]!)} />
                              </PageWithImages>
                            )}
                          />
                        </div>
                      ),
                    'menu.header': () => (
                      <>
                        <Header
                          categories={categories}
                          activeId={detail?.category.id ?? at?.category.id ?? null}
                          onCategory={(id) => {
                            setOverlay(null);
                            const i = flat.findIndex((f) => f.category.id === id);
                            // 直接到那个分类的第一页（不横向滚过中间的页），那一页轻微放大缓入
                            if (i >= 0) goTo(i, 'zoom');
                          }}
                          tagCode={session.tagCode || session.tableName}
                          byTable={session.visitId === 0}
                          count={count}
                          bump={bump}
                          pending={!!pending}
                          onSearch={() => setOverlay({ kind: 'search' })}
                          onOrder={() => setOverlay(holdForPending ? { kind: 'pending' } : { kind: 'drawer', tab: 'cart' })}
                          onTag={() => setOverlay({ kind: 'end' })}
                          onLang={langOn ? toggleLang : undefined}
                        />
                      </>
                    ),
                    'menu.dots': (n) => (!detail && at ? <PageDots flat={flat} index={index} onGo={goTo} width={n.w} height={n.h} /> : null),
                    'brand.logo': (n) => <LogoBlock node={n} tone="var(--em-ink)" />,
                    'brand.logoRow': (n) => <LogoRowBlock node={n} tone="var(--em-ink)" />,
                  },
                }}
              />
              {/*
              菜品大图（8.1.6，QZ3）：单独一层，盖住整个菜单页与设计师加的装饰、翻页圆点，只让出顶栏那一条（顶栏里的几样照常能点）；
              原来开在顶栏那一块里，排在顶栏后面的装饰会画到大图上面
            */}
              {detail && (
                <DishDetail
                  dish={detail.dish}
                  open={detail.category.open}
                  origin={detail.origin}
                  onClose={() => setOverlay(null)}
                  onPrev={detail.prev}
                  onNext={detail.next}
                  onAdd={(spec, from) => addSpec(detail.dish, spec, detail.category.open, from)}
                />
              )}
            </>
          ) : (
            <StartPage
              menu={menu}
              doc={layout.doc}
              version={layout.version}
              asking={phase === 'input'}
              pending={!!pending}
              offline={offlineMode}
              onStart={startOrdering}
              onCancel={() => setPhase('start')}
              onReady={(s, g) => {
                // 断网点餐（ZB21）：客人填桌号、人数，单存在平板上、网通了补发。服务员开好台交来的不走这一步（MU43）
                qc.setQueryData(guestKeyOf(g), g);
                // 新开的一拨客人：这张桌上一拨留下没下单的菜扔掉（MU23 只给同一拨）
                parkCart(s.tableName, s.visitId, [], EMPTY_REMARK);
                setSession(s);
                setCart([]);
                setRemark(EMPTY_REMARK);
                setIndex(0);
                setPhase('menu');
                lastTouch.current = Date.now();
              }}
              onExit={() => setOverlay({ kind: 'leave' })}
              onLang={langOn ? toggleLang : undefined}
            />
          )}

          {inMenu && overlay?.kind === 'search' && (
            <SearchOverlay
              hits={searchHits}
              onClose={() => setOverlay(null)}
              onPick={(hit) => {
                setOverlay(null);
                goTo(hit.pageIndex, 'zoom');
                setFlashId(hit.dish.id);
                window.setTimeout(() => setFlashId((id) => (id === hit.dish.id ? null : id)), 2400);
              }}
            />
          )}
          {inMenu && overlay?.kind === 'drawer' && (
            <OrderDrawer
              tab={overlay.tab}
              swap={swap}
              onTab={(tab) => setOverlay({ kind: 'drawer', tab })}
              rows={rows}
              total={total}
              guest={guest}
              guestLoading={guestQ.isFetching}
              tableName={session.tableName}
              remarkText={remarkText}
              locked={holdForPending}
              problem={cartProblem}
              callStaff={requirePin}
              onQuantity={setQuantity}
              onDishNote={(key) => setOverlay({ kind: 'dishNote', key })}
              onRemark={() => setOverlay({ kind: 'remark' })}
              onSubmit={() => {
                // 工作台的预览（预览码打开的草稿）：不能下单
                if (layout.preview) {
                  say(m.previewOnly);
                  return;
                }
                setOpNote(null);
                // 记下客人这时看到的合计：输密码的这段时间菜单又取了一次、价格变了的话，门店系统按这个数拒绝（PRICE_CHANGED），不会按没看过的价格下单
                setOverlay({ kind: 'confirm', total });
              }}
              onClose={() => setOverlay(null)}
            />
          )}
          {inMenu &&
            overlay?.kind === 'options' &&
            (() => {
              const dish = categories.flatMap((c) => c.pages.flatMap((p) => p.dishes)).find((d) => d?.id === overlay.dishId);
              const spec = dish?.specs.find((x) => x.itemId === overlay.itemId);
              if (!dish || !spec?.options) return null;
              return <OptionsDrawer dish={dish} spec={spec} tableName={session.tableName} onClose={() => setOverlay(null)} onAdd={(picked) => addOptions(dish, spec, picked)} />;
            })()}
          {inMenu && overlay?.kind === 'remark' && (
            <RemarkDrawer
              remark={remark}
              avoidOptions={menu.rules.avoidOptions}
              serveOptions={menu.rules.serveOptions}
              optionsEn={optionsEn}
              swap={swap}
              tableName={session.tableName}
              onChange={setRemark}
              onDone={() => setOverlay({ kind: 'drawer', tab: 'cart' })}
            />
          )}
          {inMenu &&
            overlay?.kind === 'dishNote' &&
            (() => {
              const row = rows.find((r) => r.key === overlay.key);
              if (!row) return null;
              return (
                <DishNoteDrawer
                  dishName={row.names.main}
                  initialNote={row.note ?? ''}
                  avoidOptions={menu.rules.avoidOptions}
                  optionsEn={optionsEn}
                  swap={swap}
                  tableName={session.tableName}
                  onSave={(note) => {
                    setCart((c) => withLineNote(c, overlay.key, note));
                    setOverlay({ kind: 'drawer', tab: 'cart' });
                  }}
                  onClose={() => setOverlay({ kind: 'drawer', tab: 'cart' })}
                />
              );
            })()}
          {inMenu && overlay?.kind === 'confirm' && (
            <ConfirmOrder
              session={session}
              requirePin={requirePin}
              tagOptional={buffetTablesOf(menu).length > 0}
              offlineTables={offlineMode ? buffetTablesOf(menu) : null}
              busy={opBusy}
              note={noteText(opNote, shown)}
              onCancel={() => {
                setOpNote(null);
                setOverlay({ kind: 'drawer', tab: 'cart' });
              }}
              onResolved={(next) => setSession(next)}
              onSubmit={async (next, pin) => {
                // 断网（餐厅第 3b 批）：只填桌号的这一单先存在这台平板上（存不下不让下），回到起始页给下一位；网通了自动补发。
                // 不等「结果待确认」那一单处理完：那一单要等网通了才处理得了，断网期间照样要能点（发出那一单的这份未下单除外）
                if (holdForPending) {
                  setOverlay({ kind: 'pending' });
                  return;
                }
                const order = {
                  clientKey: uuid(),
                  tableName: next.tableName,
                  guests: next.guests,
                  // 8.1.17：做法、加料挂在哪一行主菜上（主菜在前，下标）；都没有的与以前一样
                  lines: cart.map((l) => ({
                    itemId: l.itemId,
                    quantity: l.quantity,
                    ...(l.methods?.length ? { methods: l.methods } : {}),
                    ...(l.addonOf ? { addonOf: cart.findIndex((x) => cartKey(x) === l.addonOf) } : {}),
                    ...(l.swaps?.length ? { swaps: l.swaps } : {}),
                    ...(l.note?.trim() ? { note: l.note.trim() } : {}),
                  })),
                  avoid: remark.avoid,
                  serve: remark.serve,
                  customNote: remark.custom.trim(),
                  expectedTotal: overlay.total,
                };
                if (offlineMode && next.visitId === 0) {
                  const placedAt = new Date().toISOString();
                  const queuedBody: EmenuOrderBody = { ...order, visitId: 0, tagCode: '', queuedAt: placedAt };
                  if (!enqueueOrder({ key: queuedBody.clientKey, body: queuedBody, quantity: count, createdAt: placedAt, staffId: staff.id, storeId: store.id })) {
                    setOpNote({ error: both((t) => t.queueFailed) });
                    return;
                  }
                  rememberTable(next.tableName);
                  setCart([]);
                  setRemark(EMPTY_REMARK);
                  setOpNote(null);
                  setOverlay({ kind: 'success', queued: true });
                  return;
                }
                // 还有一单结果待确认（正在发的也算）：不发新的
                if (pending) {
                  setOverlay({ kind: 'pending' });
                  return;
                }
                const body: EmenuOrderBody = {
                  ...order,
                  visitId: next.visitId,
                  tagCode: next.tagCode,
                  // 只填桌号的：核对桌号时门店系统答的时刻（#332）；结果待确认原样重提也带着它
                  ...(next.visitId === 0 && next.seenAt ? { seenAt: next.seenAt, tableRevision: next.tableRevision } : {}),
                  // 平板开台（第 E3 批）：服务员选的菜单、交给客人的那一刻
                  ...(session.menuId ? { menuId: session.menuId, ...(session.menuSince ? { menuSince: session.menuSince } : {}) } : {}),
                };
                // 从这份未下单发出：结果待确认期间（断网也一样）不能再拿它下一单
                setHeldCart(cart);
                const result = await send({ key: body.clientKey, body, quantity: count, createdAt: new Date().toISOString() }, pin, false);
                if (result.outcome === 'uncertain') setOverlay({ kind: 'pending' });
                // 价格、沽清、时段刚变过的：马上取一次最新的菜单
                if (result.outcome === 'rejected') void qc.invalidateQueries({ queryKey: MENU_KEY });
              }}
            />
          )}
          {overlay?.kind === 'pending' && pending && (
            <PendingOrderModal
              pending={pending}
              requirePin={requirePin}
              busy={opBusy}
              // 断网存的单补发被拒绝转过来的：没有别的提示时写清楚是怎么回事
              note={
                noteText(opNote, shown) ??
                (pending.refused
                  ? {
                      error: bothText(
                        // 存下的原因是门店系统给的中文：切到英文时写「门店系统拒绝了」（EE4）
                        both((t, l) => t.queuedRefused(l === 'en' && emenuHasZh(pending.refused!) ? t.refused : pending.refused!)),
                        shown,
                      ),
                    }
                  : null)
              }
              onClose={() => {
                setOpNote(null);
                setOverlay(null);
              }}
              onCheck={() => void checkPending()}
              onRetry={(pin) =>
                void send(pending, pin, true).then((r) => {
                  // 重新提交被明确拒绝：待确认的记录已经没有了（弹窗跟着关），要告诉服务员这一单没有下成、为什么
                  if (r.outcome === 'rejected') {
                    void qc.invalidateQueries({ queryKey: MENU_KEY });
                    const reason = r.message;
                    setOverlay({ kind: 'notice', text: both((t, l) => t.notPlaced(reason?.[l] ?? t.refused)) });
                  }
                })
              }
              onAbandon={(pin) => void abandonPending(pin)}
            />
          )}
          {/* 下单成功提示 2 秒（点一下马上关）之后回到起始页：手牌、桌号、人数、备注都清掉，下一位客人不用服务员先退出（需求 7）。
          下单没成（断网、超时、密码不对、被拒绝）不走这里：留在原页，菜还在 */}
          {overlay?.kind === 'success' && <SuccessModal onDone={reset} queued={overlay.queued} />}
          {overlay?.kind === 'notice' && (
            <SmallDialog
              title="没有下成"
              subtitle="ORDER NOT PLACED"
              testId="emenu-notice"
              extra={shown === 'en' ? STAFF_EXTRA.dialog : 0}
              actions={
                <ModalButton x={110} y={196} w={140} primary onClick={() => setOverlay(session ? { kind: 'drawer', tab: 'cart' } : null)} testId="emenu-notice-ok">
                  {m.gotIt}
                </ModalButton>
              }
            >
              <BiText text={bothText(overlay.text, shown)} />
            </SmallDialog>
          )}
          <EmenuRepeatAsk />
          {overlay?.kind === 'end' && session && (
            <SmallDialog
              title="结束点餐"
              subtitle="FINISH ORDERING"
              onClose={() => setOverlay(null)}
              testId="emenu-end"
              actions={
                <>
                  <ModalButton x={28} y={196} w={140} onClick={() => setOverlay(null)} testId="emenu-end-cancel">
                    {m.keepOrdering}
                  </ModalButton>
                  <ModalButton
                    x={192}
                    y={196}
                    w={140}
                    primary
                    onClick={() => {
                      parkNow.current();
                      reset();
                    }}
                    testId="emenu-end-ok"
                  >
                    {m.finish}
                  </ModalButton>
                </>
              }
            >
              <span className={shown === 'en' ? 'em-en' : undefined}>
                {m.endBody(session.tagCode || session.tableName, session.visitId === 0)[0]}
                <span className="em-en">{session.tagCode || session.tableName}</span>
                {m.endBody(session.tagCode || session.tableName, session.visitId === 0)[2]}
                <br />
                {count > 0 ? m.endCart(count) : m.endNoCart}
              </span>
            </SmallDialog>
          )}
          {leaveLayer(
            inMenu ? 'menu' : 'start',
            inMenu ? 'var(--em-mute)' : resolveStartCover(layout.doc, menu.menuId, menu.rules.coverUrl, studioAssetUrl).url ? 'var(--em-bg)' : 'var(--em-ink)',
            phase === 'desk',
            true,
          )}
          <StudioPreviewBand preview={layout.preview} error={layout.previewError} view={previewView} menuId={menu.menuId ?? null} onChange={changePreview} />
          <QueueBar text={bar?.text ?? null} tone={bar?.tone ?? 'calm'} onClick={bar && 'open' in bar && bar.open ? () => setOverlay({ kind: 'pending' }) : undefined} />
          <Toast text={toast} />
        </EmenuTemplatesProvider>
      </LangProvider>
    </Stage>
  );
}

/** 菜单取到之前、平板点餐没开时（还不知道用哪种语言）中文下面补的一行英文 */
function EnLine({ children }: { children: ReactNode }) {
  return (
    <div className="em-en" style={{ marginTop: 2, fontSize: 11, lineHeight: '16px', letterSpacing: '0.04em', color: 'var(--em-mute)' }}>
      {children}
    </div>
  );
}

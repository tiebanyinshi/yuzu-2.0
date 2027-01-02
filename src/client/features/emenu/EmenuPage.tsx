// 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）：放在餐桌上的平板，照 UI 设计师的《点餐系统版面模板-26.11.11》。
//
// 店主 2027-01-02 起（docs/EMENU_BUFFET_DRINKS.md 第 2 节）打开就能用、不输密码：
//   选桌页（desk.tsx：选区域 → 选桌 → 填手牌和人数，只读）→ 直接进菜单翻、加菜 → 订单抽屉（未下单 / 已下单）、备注
//   → 确认下单（核对桌、手牌、人数和钱，服务员输点单密码，这时才写库）→ 下好了自动回选桌页，接着给下一桌点。
//   · 离开一张桌（左下角「返回」、结束点餐、多久没人动）不要密码，没下单的菜按「桌 + 手牌」留在这台平板上 3 小时；
//   · 自助桌：酒水另收费、记客人手牌，别的菜 ¥0（paid.tsx、cart.ts）；页面写的数就是下单时交给门店系统核对的数；
//   · 没下成时人留在哪（landing.ts）：能改的留在原地改，桌变了的回选桌页，不知道成没成的是「结果待确认」（orderFlow.ts）；
//   · 断网点餐：只填自助桌的桌号与人数，酒水点不了，单存在平板上、网通了补发。
// 工作台的预览（?studio=）照旧从欢迎页开始，不找真的客人、不能下单。
// 菜单每 15 秒向门店系统取一次：价格、沽清、上下架、供应时段、后台改的版面都跟得上。
// 8.0.13（docs/EMENU.md 第 11 节）：「中 | EN」一键切换（i18n.tsx）、键盘弹起时页面不缩放（stage.tsx）、
// 跟手翻页（strip.tsx）与进入 / 退出的动效（motion.tsx、emenu.css）。

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { hasSelectableMethods, singleRequiredMethods } from '@shared/dishes';
import { dishBlock, EMENU_MAX_LINES, type EmenuDishView, type EmenuMenu, type EmenuOrderBody, type EmenuOrderResult, type EmenuSpecView, emenuHasZh } from '@shared/emenu';
import type { TabletOrdered } from '@shared/emenu-menus';
import { api, isRejected, type ApiError } from '../../lib/api';
import { useConnection } from '../../lib/connection';
import { homeIsEmenu } from '../../lib/landing';
import { serverNowMs } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { Header } from './header';
import { blockLabel, both, bothText, dishNames, LangProvider, messages, optionLabel, specLabel, type Both, type Lang } from './i18n';
import { EmenuRepeatAsk } from './repeat';
import { answerRepeat } from '../../lib/repeatAsk';
import { ExitKey, LeaveSheet, type LeaveAction } from './exit';
import { TableDesk, type DeskPick } from './desk';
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
import { cartKey, EMPTY_REMARK, enqueueOrder, loadState, parkCart, parkedCount, rememberTable, saveState, sentFrom, takeParked, type CartLine, type Remark, type TableSession } from './store';
import { OptionsDrawer, type PickedOptions } from './options';
import { cartRows, cartTotals, optionLineKeys, orderLines, withLineNote, withOptionLines } from './cart';
import { dishDetail, indexMenu, type FlatPage } from './catalog';
import { landingOf, refusedItems, type Landing } from './landing';
import { NoMenu, PageDots, useMenuNavigation } from './navigation';
import { useOrderFlow, type OpNote } from './orderFlow';
import { ConfirmOrder, PendingOrderModal, STAFF_EXTRA, type ConfirmTotals } from './orderDialogs';
import { OrderedTab } from './ordered';
import { StartBackdrop, StartPage } from './startPage';
import { buffetTablesOf, inStudioPreview, reasonOf } from './tableInfo';

/** 一页菜单页：内容（这一页的菜、这个分类的上下文）没变就不重画（8.1.6，QZ4）；语言、版面这些从上下文来，变了照样重画 */
const MemoPage = memo(PageCanvas);
const NO_NODES: StudioNode[] = [];

const ZH_M = messages('zh');
const EN_M = messages('en');

const noteText = (note: OpNote | null, lang: Lang): { error?: string; hint?: string } | null =>
  note && { error: note.error && bothText(note.error, lang), hint: note.hint && bothText(note.hint, lang) };

/** 菜单的缓存：下过单、被拒绝以后都重新取（价格、沽清跟着变） */
const MENU_KEY = ['emenu', 'menu'] as const;
/** 页面被系统刷新以后，这么久之内的那一次点餐接着用（之后再按设置的「多久没人动」核对） */
const RESTORE_MS = 3 * 3600_000;

/** 工作台的预览点了欢迎页：一位样例客人，不找真的客人、不核对真的桌号；「已下单」是空的 */
const PREVIEW_SESSION: TableSession = { visitId: -1, tagCode: 'A8060', tableName: 'A01', guests: 2 };
const PREVIEW_ORDERED: TabletOrdered = { at: new Date().toISOString(), table: null, tag: { visitId: -1, tagCode: 'A8060', lines: [], total: 0, due: 0 } };
/** 选桌页顶上「还有几道没下单」写多久 */
const DESK_NOTE_MS = 20_000;

type Overlay =
  | { kind: 'detail'; dishId: number; categoryId: number; origin?: { x: number; y: number } | null }
  /** 选做法、加料（8.1.17 BW9）：哪道菜的哪个规格、所在的分类现在能不能点 */
  | { kind: 'options'; dishId: number; itemId: number; open: boolean }
  | { kind: 'search' }
  /** refused：刚才那一单门店系统没收（价格变了、售罄……），写原因、标出是哪几样 */
  | { kind: 'drawer'; tab: 'cart' | 'ordered'; refused?: { text: Both; items: number[] } }
  | { kind: 'remark' }
  | { kind: 'dishNote'; key: string }
  | { kind: 'confirm'; totals: ConfirmTotals }
  /** toDesk：桌变了（清过台、别的手牌开了……），看完回选桌页 */
  | { kind: 'notice'; text: Both; toDesk?: boolean }
  /** queued：断网时存在了这台平板上（餐厅第 3b 批） */
  | { kind: 'success'; queued?: boolean; order?: EmenuOrderResult }
  | { kind: 'pending' }
  | { kind: 'end' }
  | { kind: 'leave' }
  | null;

/** 选桌页顶上那句：这张桌还有几道没下单 */
const keptText = (table: string, n: number): string | null => (n > 0 ? `${table} 还有 ${n} 道没下单，留在这台平板上 3 小时，同一张手牌再进来还在` : null);

export function EmenuPage() {
  const qc = useQueryClient();
  const can = useCan();
  const { staff, store } = useSession();
  const saved = useMemo(() => loadState(RESTORE_MS, { storeId: store.id, staffId: staff.id }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [session, setSession] = useState<TableSession | null>(saved?.session ?? null);
  // 工作台预览的条件（设计师 2026-12-17，链接上带的）：看哪份菜单、门店的几点、菜怎么显示（凭预览码另取），语言与字号
  // 第二步起在预览页里也能换（顶上那一条，previewBar.tsx），换了写回地址栏
  const studioPreview = useMemo(studioPreviewOf, []);
  const [previewView, setPreviewView] = useState<StudioPreviewView | null>(studioPreview?.view ?? null);
  const previewMenu = studioPreview && previewView ? studioPreviewMenuPath(studioPreview.code, previewView) : null;
  const homeLang: Lang = previewView?.lang === 'en' ? 'en' : 'zh';
  // 没选桌时的菜单：选桌页、断网点餐、工作台预览用
  const baseQ = useQuery({
    queryKey: previewMenu ? [...MENU_KEY, previewMenu] : MENU_KEY,
    queryFn: () => api.get<EmenuMenu>(previewMenu ?? '/api/emenu/menu'),
    refetchInterval: session?.menuId === undefined ? 15_000 : false,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    // 预览码过期、菜单删了：别连试三次，早点写出来
    ...(previewMenu ? { retry: 1 } : {}),
  });
  // 选好的这张桌的菜单（第 E4 批，MU30）：服务员选的那一份，只显示这张桌的出餐位置卖的菜。
  // 没取到之前写「正在打开菜单」，不拿上一张桌的先顶着——自助区与收费区的价格、另收费不一样
  const tableQ = useQuery({
    queryKey: [...MENU_KEY, session?.menuId, session?.tableName],
    queryFn: () => api.get<EmenuMenu>(`/api/emenu/menu?${new URLSearchParams({ menu: String(session!.menuId), table: session!.tableName })}`),
    enabled: session?.menuId !== undefined,
    refetchInterval: 15_000,
    staleTime: 5_000,
  });
  const menuQ = session?.menuId !== undefined ? tableQ : baseQ;
  // 断网点餐用的菜单：这台平板上一次打开的自助桌的那一份（照自助位置挑过菜、标着另收费）；没打开过的用没选桌时的那一份
  const lastBuffet = useRef<EmenuMenu | null>(null);
  useEffect(() => {
    if (session?.buffet && tableQ.data) lastBuffet.current = tableQ.data;
  }, [session?.buffet, tableQ.data]);

  const [phase, setPhase] = useState<'desk' | 'start' | 'input' | 'menu'>(saved ? 'menu' : inStudioPreview() ? 'start' : 'desk');
  /** 断网点餐（ZB21）：只填桌号、人数，没有手牌。网中途通了也照这样走完（先存再发，不用重填） */
  const walkIn = phase === 'input' || session?.visitId === 0;
  const menu = (walkIn ? lastBuffet.current : null) ?? menuQ.data ?? null;
  // 点过桌以后回到选桌页：直接是上次那个区域的桌，不从选区域开始
  const [deskBack, setDeskBack] = useState(false);
  /** 选桌页顶上写的（给服务员看，只有中文）：刚离开的那张桌还有几道没下单、刚作废了一单 */
  const [deskNote, setDeskNote] = useState<string | null>(null);
  /** 已下单（输过点单密码取的那一份）：离开这张桌就丢掉 */
  const [ordered, setOrdered] = useState<TabletOrdered | null>(null);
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
  const requirePin = menu?.rules.requirePin ?? true;
  const refreshMenu = () => void qc.invalidateQueries({ queryKey: MENU_KEY });
  const flow = useOrderFlow({
    staffId: staff.id,
    storeId: store.id,
    requirePin,
    inMenu: phase === 'menu',
    refreshMenu,
    onPlaced: (order) => {
      // 查回来的是上一张桌的单、这张桌还有没下单的菜：先留在平板上，别跟着清掉
      if (heldCart !== cart) keepCart();
      // 下成了的菜马上从平板上去掉，不等下一次画页面：中间页面被系统关掉，再打开就又成了没下单的
      saveState(null);
      rememberTable(order.tableName);
      setCart([]);
      setRemark(EMPTY_REMARK);
      setOverlay({ kind: 'success', order });
    },
    // 原来那一单永远不会生效：这一次点餐到此结束，回选桌页；那份没下成的菜留在平板上，同一张手牌再进来还在
    onAbandoned: () => leaveTable(true),
    onOtherPending: () => setOverlay({ kind: 'pending' }),
  });
  const { pending, queued } = flow;
  // 断网应急（餐厅第 3b 批）：连不上门店系统（连续两次问不到，lib/connection）时，自助餐区的桌只填桌号照样能点，
  // 单先存在这台平板上（queued），网通了按先后自动补发。店里没设自助餐区的照旧（下单报连不上）
  const link = useConnection();
  const offlineMode = link.state === 'offline' && buffetTablesOf(baseQ.data ?? menu).length > 0 && !inStudioPreview();
  /** 这一单按断网点餐走：存在平板上、不带手牌；酒水记不到手牌上，点不了（MX15） */
  const offlineOrder = offlineMode || session?.visitId === 0;
  const buffet = !!session?.buffet;
  const drinksOff = buffet && offlineOrder;
  /**
   * 结果待确认的那一单是从现在这份「未下单」发出去的（菜还留在这里；原样重提用记下的原请求，不用它）。
   * 刷新后恢复的（RESTORE_MS 内）按手牌和桌认（sentFrom）
   */
  const [heldCart, setHeldCart] = useState<CartLine[] | null>(() => (pending && saved?.cart.length && sentFrom(pending, saved.session) ? saved.cart : null));
  /**
   * 有一单结果待确认时先处理它、不加菜不下单。断网时例外（ZB27）：那一单要等网通了才处理得了，下一位照样能点、单存在平板上；
   * 但发出那一单的这份「未下单」不放开——再拿它下一单，那一单要是其实下成了就重复了。清空了（换下一位）才算新的
   */
  const holdForPending = !!pending && (!offlineMode || heldCart === cart);
  // UI 工作台的版面（8.1.1）：预览码 > 已发布的最新一版 > 内置的默认版面；新的一版只在停在选桌页（预览是起始页）、没有弹窗时才换（GZ6）
  const layout = useEmenuLayout(menu, (phase === 'start' || phase === 'desk') && !overlay);
  const lastTouch = useRef(saved?.touchedAt ?? Date.now());

  // 这一次点餐随手存在平板上：页面被系统刷新了还在。
  // 下单成功、正在提示的那两秒里这一次点餐已经结束（马上回选桌页），不再存——这时候页面被刷新也不会回到上一位客人的菜单里
  const ended = overlay?.kind === 'success';
  useEffect(() => {
    saveState(phase === 'menu' && session && !ended ? { session, cart, remark, lang } : null);
  }, [phase, session, cart, remark, lang, ended]);

  const say = useCallback((text: string, ms = 2200) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), ms);
  }, []);

  /** 这一次点餐结束：桌、手牌、菜、备注、已下单都清掉，回选桌页（工作台预览回欢迎页）。note 写在选桌页顶上 */
  const reset = useCallback(
    (note: string | null = null) => {
      answerRepeat(false);
      setPhase(inStudioPreview() ? 'start' : 'desk');
      setDeskBack(true);
      setDeskNote(note);
      setSession(null);
      setCart([]);
      setHeldCart(null);
      setRemark(EMPTY_REMARK);
      setOrdered(null);
      flow.setNote(null);
      setOverlay(null);
      // 下一位客人从中文开始（EN8）；工作台预览从选的语言开始
      setLangRaw(homeLang);
    },
    [setOverlay, flow.setNote, homeLang],
  );
  /**
   * 离开一张桌（返回、结束点餐、多久没人动、桌变了）：不要密码，没下单的菜按「桌 + 手牌」留在平板上（MU23）。
   * 发出过一单、结果待确认的那一份挂在那一单名下：确认没下成才给回（那一单要是其实下成了，再拿它下就重复了）；确认作废了的（abandoned）照常留。
   */
  const leave = useRef((_abandoned?: boolean) => {});
  leave.current = (abandoned = false) => {
    const kept = heldCart !== cart || abandoned ? keepCart() : pending && keepCart(pending.key);
    // 离开那张桌以后才作废的：挂在那一单名下的菜刚放开，写出来
    const back = abandoned && pending ? keptText(pending.body.tableName, parkedCount(pending.body.tableName)) : null;
    reset([abandoned ? ZH_M.abandoned : null, kept || back].filter(Boolean).join('。') || null);
  };
  /** 没下单的菜留在平板上，答复写在选桌页顶上的那句话。断网点餐没有手牌，再进这张桌认不出是不是同一位客人，不留（离开前先问一句） */
  const keepCart = (heldBy?: string): string | null => {
    if (!session || session.visitId <= 0 || !cart.length) return null;
    parkCart(session.tableName, session.visitId, cart, remark, { heldBy });
    // 同一份菜只留在一处：这一次点餐的记录当场清掉
    saveState(null);
    return heldBy
      ? null
      : keptText(
          session.tableName,
          cart.reduce((sum, l) => sum + l.quantity, 0),
        );
  };
  const leaveTable = useCallback((abandoned = false) => leave.current(abandoned), []);
  useEffect(() => {
    if (!deskNote || phase !== 'desk') return;
    const t = window.setTimeout(() => setDeskNote(null), DESK_NOTE_MS);
    return () => window.clearTimeout(t);
  }, [deskNote, phase]);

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

  // 中英切换（8.0.13）：后台关掉以后只有中文
  const langOn = menu?.rules.langSwitch ?? false;
  const shown: Lang = langOn ? lang : homeLang;
  const m = messages(shown);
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

  // 没人动回选桌页（DC12）：没下单的菜留在平板上；「结果待确认」那一笔记在别处，不清。选桌页自己管没人动（desk.tsx）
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
      if (Date.now() - lastTouch.current > idleMinutes * 60_000) leaveTable();
    };
    check();
    const t = window.setInterval(check, 5_000);
    // 平板待机时定时器是停的：屏幕一亮（页面重新可见、回到前台）马上核对一次，不等下一个 5 秒——
    // 唤醒看到的直接是选桌页，不会先闪一下上一位客人的菜单（店主 2026-11-14 的需求 7 第 5 点）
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
  }, [idleMinutes, phase, leaveTable]);

  // ───────────── 菜单：把各分类的页排成一条 ─────────────
  const categories = useMemo(() => menu?.categories ?? [], [menu]);

  const { flat, hitOf, isExtra, searchHits } = useMemo(() => indexMenu(categories), [categories]);
  const { strip, index, setIndex, at, goTo } = useMenuNavigation(flat, phase === 'menu' && !overlay);
  const refused = overlay?.kind === 'drawer' ? overlay.refused : undefined;
  const rows = useMemo<CartRow[]>(() => cartRows(cart, hitOf, shown, m, { buffet, drinksOff, refused: refused?.items }), [cart, hitOf, shown, m, buffet, drinksOff, refused]);
  const totals: ConfirmTotals = { ...cartTotals(rows, isExtra), split: buffet };
  const count = cart.reduce((s, l) => s + l.quantity, 0);
  const cartProblem = rows.length === 0 ? m.cartEmpty : rows.find((r) => r.problem) ? m.cartHasBlocked : null;
  // 页面上显示的备注（切到英文时选项显示英文）；送进厨房的仍是中文选项，由门店系统按交上去的选项拼
  const optionsEn = menu?.rules.optionsEn ?? {};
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
      if (drinksOff && spec.extraCharge) return say(m.offlineDrinks);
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
    [cart, holdForPending, drinksOff, say, shown, m, setOverlay],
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
    // 改过的那一样不再标「没下成」
    if (refused && line) setOverlay({ kind: 'drawer', tab: 'cart', refused: { ...refused, items: refused.items.filter((id) => id !== line.itemId) } });
    const main = line?.addonOf ? cart.find((l) => cartKey(l) === line.addonOf) : undefined;
    const left = line?.addonOf ? hitOf(main?.itemId ?? 0)?.spec.options?.addons.find((a) => a.itemId === line.itemId)?.remaining : hitOf(line?.itemId ?? 0)?.spec.remaining;
    const max = Math.min(99, left ?? 99);
    setCart((c) => {
      const next = c.flatMap((l) => (cartKey(l) !== key ? [l] : quantity <= 0 ? [] : [{ ...l, quantity: quantity > l.quantity ? Math.max(l.quantity, Math.min(quantity, max)) : quantity }]));
      // 主菜拿掉了：配它的加料一起拿掉
      return next.filter((l) => !l.addonOf || next.some((x) => cartKey(x) === l.addonOf));
    });
  };

  // ───────────── 下单 ─────────────
  /** 门店系统明确拒绝了、什么都没记：照 landing.ts 决定人留在哪。留在确认框的答复该改哪一项 */
  const landRefused = (error: ApiError | undefined, reason: Both): Landing | null => {
    // 明确没下成：这份未下单不再算「结果不明的那一份」，离开时照样留在平板上
    setHeldCart(null);
    // 价格、沽清、时段、「点单密码」开关刚变过的：马上取一次最新的菜单
    refreshMenu();
    const landing = error ? landingOf(error.code) : 'stay';
    if (landing === 'cart') {
      flow.setNote(null);
      setOverlay({ kind: 'drawer', tab: 'cart', refused: { text: reason, items: refusedItems(error!) } });
    } else if (landing === 'desk') {
      tableGone(reason);
    } else return landing;
    return null;
  };
  /** 桌变了（清过台、别的手牌开了……）：说清楚原因，看完回选桌页 */
  const tableGone = (reason: Both) => {
    flow.setNote(null);
    setOverlay({ kind: 'notice', text: both((t, l) => t.notPlacedDesk(reason[l])), toDesk: true });
  };
  const placeOrder = async (next: TableSession, pin: string, shownTotals: ConfirmTotals): Promise<Landing | null> => {
    // 不等「结果待确认」那一单处理完：断网期间照样要能点（发出那一单的这份未下单除外）
    if (holdForPending) {
      setOverlay({ kind: 'pending' });
      return null;
    }
    const order = {
      clientKey: uuid(),
      tableName: next.tableName,
      guests: next.guests,
      lines: orderLines(cart),
      avoid: remark.avoid,
      serve: remark.serve,
      customNote: remark.custom.trim(),
      expectedTotal: shownTotals.listTotal,
    };
    if (offlineOrder) {
      // 确认框开着时断了网：单里有酒水的记不到手牌上，回未下单（那几行写着「断网时点不了酒水」）
      if (shownTotals.paidQuantity > 0) {
        setOverlay({ kind: 'drawer', tab: 'cart' });
        return null;
      }
      // 断网（餐厅第 3b 批）：只填桌号的这一单先存在这台平板上（存不下不让下），回选桌页给下一位；网通了自动补发
      const placedAt = new Date(serverNowMs()).toISOString();
      const body: EmenuOrderBody = { ...order, visitId: 0, tagCode: '', queuedAt: placedAt };
      if (!enqueueOrder({ key: body.clientKey, body, quantity: count, createdAt: placedAt, staffId: staff.id, storeId: store.id })) {
        flow.setNote({ error: both((t) => t.queueFailed) });
        return 'stay';
      }
      saveState(null);
      rememberTable(next.tableName);
      setCart([]);
      setRemark(EMPTY_REMARK);
      flow.setNote(null);
      setOverlay({ kind: 'success', queued: true });
      return null;
    }
    // 还有一单结果待确认（正在发的也算）：不发新的
    if (pending) {
      setOverlay({ kind: 'pending' });
      return null;
    }
    const body: EmenuOrderBody = {
      ...order,
      visitId: next.visitId,
      tagCode: next.tagCode,
      // 确认框写的是两行（自助 ¥0、另收费多少）才带：门店系统按自己认的酒水重算，不一样整单不收（MX7）
      ...(shownTotals.split ? { expectedPaid: shownTotals.paidTotal } : {}),
      // 核对手牌与桌时门店系统答的时刻（#332）：这之后清过台、换过台的不记。结果待确认原样重提也带着它
      ...(next.seenAt ? { seenAt: next.seenAt, ...(next.tableRevision ? { tableRevision: next.tableRevision } : {}) } : {}),
      // 服务员选的菜单、进菜单的那一刻（第 E3 批）：到了下一餐照旧点完这一单
      ...(next.menuId ? { menuId: next.menuId, ...(next.menuSince ? { menuSince: next.menuSince } : {}) } : {}),
    };
    // 从这份未下单发出：结果待确认期间（断网也一样）不能再拿它下一单
    setHeldCart(cart);
    const result = await flow.send({ key: body.clientKey, body, quantity: count, createdAt: new Date().toISOString() }, pin, false);
    if (result.outcome === 'uncertain') setOverlay((cur) => (cur?.kind === 'success' ? cur : { kind: 'pending' }));
    return result.outcome === 'rejected' ? landRefused(result.error, result.message) : null;
  };
  /** 结果待确认里原样重提被明确拒绝：待确认的记录已经没有了（弹窗跟着关），要告诉服务员这一单没有下成、为什么 */
  const retryPending = async (pin: string) => {
    if (!pending) return;
    // 待确认的可能是上一张桌的：只有就是这张桌、这张手牌的，才说菜还在未下单里、桌变了才回选桌页
    const mine = session?.visitId === pending.body.visitId && session.tableName === pending.body.tableName;
    const result = await flow.send(pending, pin, true);
    if (result.outcome !== 'rejected') return;
    setHeldCart(null);
    flow.setNote(null);
    refreshMenu();
    // 离开过又回到这张桌的：那份菜刚从那一单名下放开，放回未下单
    const back = mine && !cart.length ? takeParked(session.tableName, session.visitId, null) : null;
    if (back) {
      setCart(back.cart);
      setRemark(back.remark);
    }
    const reason = result.message;
    if (mine && result.error && landingOf(result.error.code) === 'desk') tableGone(reason);
    else setOverlay({ kind: 'notice', text: both((t, l) => (mine ? t.notPlaced(reason[l]) : t.notPlacedOnly(reason[l]))) });
  };
  /** 已下单（MX5）：输一次点单密码取一次，密码不留 */
  const unlockOrdered = async (pin: string) => {
    const at = session!;
    const got = await api.post<TabletOrdered>('/api/emenu/ordered', { pin, visitId: at.visitId, tagCode: at.tagCode, tableName: at.tableName });
    // 取的时候已经离开这张桌、换了手牌：不要了
    if (current.current === at) setOrdered(got);
  };
  const current = useRef(session);
  current.current = session;

  /** 最上面那一条：断网了、几单待补发、几单补发没成（点一下打开结果待确认） */
  const stuck = queued.filter((q) => q.refused).length + (pending?.refused ? 1 : 0);
  const bar = offlineMode
    ? { text: m.offlineBar(queued.length), tone: 'alert' as const }
    : stuck > 0
      ? { text: m.queueRefusedBar(stuck), tone: 'alert' as const, open: !!pending?.refused }
      : queued.length > 0
        ? { text: m.queueBar(queued.length), tone: 'calm' as const }
        : flow.hiddenPending
          ? { text: m.pendingOtherContext, tone: 'alert' as const }
          : null;

  // 选桌页顶上那一条：刚离开的桌还有几道没下单；断网、补发；有本店本账号的一单结果待确认（含补发被拒转进来的）能点开处理
  const deskText = [deskNote, pending ? (bar?.text ?? m.pendingAtDesk) : bar?.text].filter(Boolean).join(' · ');
  const openPending = () => {
    setOverlay({ kind: 'pending' });
    flow.checkOnce();
  };
  const deskNotice = deskText ? { text: deskText, calm: !pending && bar?.tone !== 'alert', ...(pending ? { onOpen: openPending } : {}) } : null;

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
        buffet,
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
  }, [categories, flashId, buffet]);
  const pageCtx = (f: FlatPage): PageCtx => pageCtxs.get(pageKeyOf(f.category.id, f.pageNo))!;

  /**
   * 真的离开电子菜单（8.1.15，TC3、TC7）：整页跳走——返回工作台去门店系统的首页；退出登录回登录页；
   * 退出预览回工作台的编辑页（没有工作台权限的回正常的菜单）
   */
  const leaveApp = (action: LeaveAction) => {
    saveState(null);
    if (action === 'signout') return void api.post('/api/auth/logout').finally(() => window.location.assign('/login'));
    window.location.assign(action === 'preview' ? (can('studio.edit') ? '/studio/emenu' : '/emenu') : '/');
  };
  const leaveSheet = (unreachable = false) =>
    overlay?.kind === 'leave' && (
      <LeaveSheet
        pending={!!pending}
        staffName={staff.displayName}
        hasHome={!homeIsEmenu(can)}
        preview={!!layout.preview}
        unreachable={unreachable}
        onClose={() => setOverlay(null)}
        onLeave={leaveApp}
      />
    );
  /**
   * 「平板点餐没有开启」「菜单取不回来」两屏的左下角：点着桌的先「返回」选桌页；没点桌的「退出」。
   * 菜单取不回来是因为连不上门店系统、或这台平板的登录失效了的，点单密码也核对不了：按住就能离开，不卡在那里
   */
  const stuckExit = () => (
    <>
      {!overlay && (
        <ExitKey kind={layout.preview ? 'preview' : session ? 'back' : 'exit'} tone="var(--em-ink)" onClick={() => (session && !layout.preview ? leaveTable() : setOverlay({ kind: 'leave' }))} />
      )}
      {leaveSheet(!menu && (link.state === 'offline' || (menuQ.isError && !(isRejected(menuQ.error) && ![401, 403].includes(menuQ.error.status)))))}
    </>
  );

  if (!menu) {
    // 门店系统说了原因的（这份菜单停了、这张桌停用了）照写；没说的就是连不上
    const menuTrouble = isRejected(menuQ.error) ? reasonOf(menuQ.error) : both((t) => t.cannotReach);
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
              {lang === 'en' ? <div className="em-en">{menuTrouble.en}</div> : menuTrouble.zh}
              {lang !== 'en' && <EnLine>{menuTrouble.en}</EnLine>}
              <button
                type="button"
                onClick={() => void menuQ.refetch()}
                style={{ marginTop: 14, height: 46, padding: '0 26px', border: '0.5px solid var(--em-mute)', background: 'transparent', fontSize: 14, color: 'var(--em-ink)' }}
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
        {stuckExit()}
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
        {stuckExit()}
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

  /** 选桌页核对好了手牌（或服务员密码直进）：直接进菜单。同一张手牌上次在这张桌没下单的菜还在 */
  const enterTable = ({ session: s, since, ordered: seen }: DeskPick) => {
    const parked = takeParked(s.tableName, s.visitId, since);
    rememberTable(s.tableName);
    setSession({ ...s, menuSince: s.menuSince ?? new Date(serverNowMs()).toISOString() });
    setCart(parked?.cart ?? []);
    setRemark(parked?.remark ?? EMPTY_REMARK);
    setOrdered(seen ?? null);
    setDeskNote(null);
    setLangRaw(homeLang);
    setIndex(0);
    setPhase('menu');
    lastTouch.current = Date.now();
  };
  /** 工作台预览点了欢迎页、断网点餐填好了桌号人数：进菜单，从空的开始 */
  const startFresh = (s: TableSession) => {
    lastTouch.current = Date.now();
    setSession(s);
    setCart([]);
    setRemark(EMPTY_REMARK);
    setIndex(0);
    setPhase('menu');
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
            // 退出界面、结果待确认开着时选桌页让开（它盖在整页上面）
            overlay ? null : (
              <TableDesk
                back={deskBack}
                notice={deskNotice}
                onEnter={enterTable}
                onOffline={
                  offlineMode
                    ? () => {
                        lastTouch.current = Date.now();
                        setDeskNote(null);
                        setPhase('input');
                      }
                    : undefined
                }
                onExit={() => setOverlay({ kind: 'leave' })}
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
                        <div key={`${session.tableName}-${session.visitId}`} className="em-page-in" style={{ ...box(0, 0, 1024, 768) }}>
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
                          onOrder={() => {
                            setToast(null);
                            setOverlay(holdForPending ? { kind: 'pending' } : { kind: 'drawer', tab: 'cart' });
                          }}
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
                  buffet={buffet}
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
              onStart={() => startFresh(PREVIEW_SESSION)}
              onCancel={() => reset()}
              onReady={startFresh}
              onExit={() => setOverlay({ kind: 'leave' })}
              onLang={langOn ? toggleLang : undefined}
            />
          )}

          {inMenu && overlay?.kind === 'search' && (
            <SearchOverlay
              hits={searchHits}
              buffet={buffet}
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
              totals={totals}
              split={buffet ? { tagCode: session.tagCode } : null}
              refused={refused ? bothText(refused.text, shown) : null}
              ordered={
                <OrderedTab
                  ordered={layout.preview ? PREVIEW_ORDERED : ordered}
                  offline={offlineOrder}
                  onUnlock={unlockOrdered}
                  onRefresh={() => {
                    if (!layout.preview) setOrdered(null);
                  }}
                />
              }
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
                flow.setNote(null);
                // 「加进未下单了」还没消失的收掉：别盖住确认框底下的提示
                setToast(null);
                // 记下这时写着的几个数：输密码的这段时间菜单又取了一次、价格变了的话，门店系统按这几个数拒绝，不会按没看过的价格下单
                setOverlay({ kind: 'confirm', totals });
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
              return <OptionsDrawer dish={dish} spec={spec} buffet={buffet} tableName={session.tableName} onClose={() => setOverlay(null)} onAdd={(picked) => addOptions(dish, spec, picked)} />;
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
              totals={overlay.totals}
              requirePin={requirePin}
              offlineTables={offlineOrder ? buffetTablesOf(menu) : null}
              busy={flow.busy}
              note={noteText(flow.note, shown)}
              onCancel={() => {
                flow.setNote(null);
                setOverlay({ kind: 'drawer', tab: 'cart' });
              }}
              onResolved={(next) => {
                // 换了手牌：上一张手牌的已下单不能留给这一位看
                if (next.visitId !== session.visitId) setOrdered(null);
                setSession(next);
              }}
              onTableGone={tableGone}
              onSubmit={(next, pin) => placeOrder(next, pin, overlay.totals)}
            />
          )}
          {overlay?.kind === 'pending' && pending && (
            <PendingOrderModal
              pending={pending}
              requirePin={requirePin}
              busy={flow.busy}
              // 断网存的单补发被拒绝转过来的：没有别的提示时写清楚是怎么回事
              note={
                noteText(flow.note, shown) ??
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
                flow.setNote(null);
                setOverlay(null);
              }}
              onCheck={() => void flow.checkPending()}
              onRetry={(pin) => void retryPending(pin)}
              onAbandon={(pin) => void flow.abandonPending(pin)}
            />
          )}
          {/* 下单成功提示 2 秒（点一下马上关）之后回选桌页，接着给下一桌点（店主 2027-01-02）。
          下单没成（断网、超时、密码不对、被拒绝）不走这里 */}
          {overlay?.kind === 'success' && <SuccessModal order={overlay.order} onDone={() => reset()} queued={overlay.queued} />}
          {overlay?.kind === 'notice' && (
            <SmallDialog
              title="没有下成"
              subtitle="ORDER NOT PLACED"
              testId="emenu-notice"
              extra={shown === 'en' ? STAFF_EXTRA.dialog : 0}
              actions={
                <ModalButton x={110} y={196} w={140} primary onClick={() => (overlay.toDesk ? leaveTable() : setOverlay(session ? { kind: 'drawer', tab: 'cart' } : null))} testId="emenu-notice-ok">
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
                  <ModalButton x={192} y={196} w={140} primary onClick={() => leaveTable()} testId="emenu-end-ok">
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
                {count === 0 ? m.endNoCart : session.visitId === 0 ? m.endCartLost(count) : m.endCart(count)}
              </span>
            </SmallDialog>
          )}
          {/* 左下角的键：点着桌的「返回」直接回选桌页，不要密码（店主 2027-01-02）；工作台预览是「退出预览」。
              弹窗、抽屉、大图开着、正在输入信息、选桌页（自己有「退出平板点餐」）时不出 */}
          {!overlay && (inMenu || phase === 'start') && (
            <ExitKey
              kind={layout.preview ? 'preview' : inMenu ? 'back' : 'exit'}
              tone={inMenu ? 'var(--em-mute)' : resolveStartCover(layout.doc, menu.menuId, menu.rules.coverUrl, studioAssetUrl).url ? 'var(--em-bg)' : 'var(--em-ink)'}
              onClick={() => {
                if (!inMenu || layout.preview) return setOverlay({ kind: 'leave' });
                // 断网点餐没下单的菜留不住：先问一句
                if (session.visitId === 0 && count > 0) return setOverlay({ kind: 'end' });
                leaveTable();
              }}
            />
          )}
          {leaveSheet()}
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

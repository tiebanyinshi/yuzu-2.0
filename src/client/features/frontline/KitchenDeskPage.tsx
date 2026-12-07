/**
 * 前端线第三波（docs/FRONTLINE.md 第 9 节）：后厨出品新版。8.3.24 起换到餐饮的「厨房出品」页签 /crm/dining/kitchen、旧版删了
 * （店主 2026-12-03 QM9、QM10），/crm/new/kitchen 跳过来。
 * 照「收银员工作台」demo 的后厨出品（原型「档口屏」「传菜口」两页）整页重做，不弹窗。验收单 docs/FRONTLINE_KITCHEN.md，
 * 要主线补的接口 docs/FRONTLINE_KITCHEN_API.md。
 *
 * 两块屏（Alt+1 / Alt+2 换，这台屏记住）：
 *   · 档口屏：页签「总控 · 各档口 · 设置」（Tab / Shift+Tab 换，这台屏记住看哪个档口，与旧版同一个记法）。
 *     档口里一行一道菜，先做哪一道照需求方第 1 条 A（加急 → 被催 → 等得最久，等叫的灰着排最后，第 5 条 B）；
 *     Enter 开始做 / 再按做好，F5 做好，F7 撤这块屏最近一步（第 6 条 A），F8 缺料退回（先能沽清；退回暂未开放），F6 先出几份暂未开放。
 *     总控：各档口待做、在做、超时，卡住了的（第 2 条 A），Enter 进档口；F2 改传菜口、F3 改标准时长暂未开放。
 *     设置（第 7 条 A）：菜去哪个档口——店长（「菜品管理」）直接改，存的就是后台那一份；别人要店长授权暂未开放。
 *   · 传菜口：一桌、一张手牌、一个房间一格（第 8 条 A），做好的亮、全做好了「可以走」，压单标红；送出等暂未开放（第 3、4 条见验收单）。
 *   · 水吧、果吧的饮品不在这一页（第 9 条 A）。
 * 8.3.24 照旧版补的（docs/FRONTLINE_MERGE.md 第 4 节第 2 步，验收单第 7 节）：页签「全部档口」（两个档口以上，旧版的「全部档口」）；
 *   下单 60 秒内的写「新单」、整行浅亮；传菜口 F6 上菜（照旧版「待上菜」的「上菜」：整道上，只有点单权限的也能上，服务端本来就让）；
 *   窄屏（商米 V3 360×800）选中那一格下面就有上菜的按钮；只出水吧、果吧饮品的档口在页签下面写「去吧台」，这台屏记着看它的也提示去吧台。
 * 认刷卡（docs/FRONTLINE.md 第 6 节，共用部件 deskCard.ts）：档口里、传菜口敲手牌号筛的地方滴卡 = 敲了这个牌号；同一张再滴「本次已刷」。
 * 按芯片号查手牌用点单页的 orderCardLookup：8.3.46 起只有「厨房出品」的岗位（出品部厨师）也能查（接口清单第 12 项）。
 *
 * 接口都是旧版在用的，服务端一行没动：GET /api/kitchen（5 秒刷新）、POST /api/kitchen/items/:id/(start|done|serve|undo)、
 * POST /api/kitchen/parts/:id/(start|done|undo)（套餐在别的档口出的一样）、PUT /api/kitchen/limits/:id（沽清）、
 * PUT /api/admin/dining/items（菜去哪个档口，「菜品管理」）、GET /api/audit（出品设置的操作记录，「查看操作审计」）。出品的写没有操作编号，柚子的「结果待确认」接不上：
 * 照沽清新版，断网、超时时马上重新取一次、写清现在是什么样（每一下都带页面看到的状态，重按不会多走一步）。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink } from 'react-router';
import type { KitchenBoard, KitchenItem, MenuDish } from '@shared/dining';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, isTypingTarget } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Kbd, Notice } from '../../components/ui';
import { WasteQuickButton } from '../dining/KitchenWaste';
import { kitchenKey, menuKey, tablesKey, useKitchenBoard, useServerNow } from '../dining/queries';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { orderCardLookup } from './orderDeskCard';
import { AskPanel, useAsk, type AskOpt } from './deskKit';
import { useFrontlineAltKeys } from './frontlineAltKeys';
import { FRONTLINE_PATHS } from './frontlinePaths';
import {
  barStations,
  cellMatches,
  cookReached,
  currentOf,
  deskDishes,
  deskStations,
  deskTabs,
  everyRows,
  goneList,
  isBarItem,
  loadScreen,
  loadTab,
  nextTab,
  normTag,
  passCells,
  passStuck,
  rowHold,
  rowId,
  rowKey,
  rowMatches,
  rowName,
  rowQty,
  rowStatus,
  rowWhere,
  saveScreen,
  saveTab,
  servableIn,
  serveChoices,
  servePicked,
  stationRows,
  stationSummaries,
  statusWord,
  stuckList,
  textMatches,
  UNDO_KEEP,
  undoPlan,
  type DeskRow,
  type DeskTab,
  type PassCell,
  type Screen,
  type StationSummary,
  type UndoStep,
  type Gone,
} from './kitchenDeskModel';
import {
  ActButtons,
  CellDetail,
  CFG_LOG_KEY,
  CfgLogCard,
  DishDetail,
  GoneCard,
  HintCard,
  PassRuleCard,
  RecentCard,
  RowDetail,
  StationDetail,
  StuckCard,
  type Act,
  type Recent,
} from './kitchenDeskSide';
import { AllDayStrip, CfgTable, PassGrid, StationTable, SummaryTable } from './kitchenDeskViews';
import { createDigitHold } from './roomDeskModel';
import { KitchenPrintBanner } from '../dining/KitchenPrintBanner';
import { KitchenOpsPanel } from '../dining/kitchenOps';

const NEED_KITCHEN = '开始做、做好、撤回、沽清要「厨房出品」权限';
const NEED_CFG = '改出品设置要店长（「菜品管理」权限）';
const SOON = '暂未开放';
type Key = { key: string; name: string; soon?: boolean };
const KEY_LABEL: Record<string, string> = { Escape: 'Esc' };

export function KitchenDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  const boardQ = useKitchenBoard(5_000);
  const board = boardQ.data;
  const now = useServerNow(board?.serverTime, 15_000);
  const canCook = can('dining.kitchen');
  const canSee = canCook || can('dining.order');
  const canCfg = can('catalog.manage');

  const [screen, setScreenState] = useState<Screen>(loadScreen);
  const [tabPref, setTabPref] = useState<DeskTab>(loadTab);
  const [text, setText] = useState('');
  const [selKey, setSelKey] = useState<string | null>(null);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** F7 撤回：这一页做过的开始做、做好（每个档口的屏各撤各的，最近 30 步，刷新就没了） */
  const undo = useRef<UndoStep[]>([]);
  /** 刚退的（别做了）：看板带退菜时间（8.3.46），这一页开着时看到从待做、在做变成已退的也记下（goneList） */
  const openIds = useRef<Set<number> | null>(null);
  const [gone, setGone] = useState<Gone[]>([]);

  const stations = useMemo(() => (board ? deskStations(board) : []), [board]);
  const toBar = useMemo(() => (board ? barStations(board) : []), [board]);
  const tabs = useMemo(() => deskTabs(stations), [stations]);
  // 记着「全部档口」、可现在只有一个档口：就看那一个（旧版只有一个档口时也不列「全部档口」）
  const tab: DeskTab =
    tabPref === 'cfg'
      ? 'cfg'
      : tabPref === 'every'
        ? stations.length > 1
          ? 'every'
          : (stations[0]?.id ?? 'all')
        : typeof tabPref === 'number' && stations.some((s) => s.id === tabPref)
          ? tabPref
          : 'all';
  const station = typeof tab === 'number' ? (stations.find((s) => s.id === tab) ?? null) : null;
  const every = tab === 'every';
  /** 这台屏记着看的是只出水吧、果吧饮品的档口（旧版能选）：提示去吧台 */
  const barPref = typeof tabPref === 'number' && tab === 'all' ? (toBar.find((s) => s.id === tabPref) ?? null) : null;
  const deskName = every ? '全部档口' : (station?.name ?? '');
  /** F7 撤回按哪块屏记：一个档口一块；「全部档口」另算一块（0） */
  const undoScreen = every ? 0 : (station?.id ?? null);
  const view: 'rows' | 'sum' | 'cfg' | 'pass' = screen === 'pass' ? 'pass' : tab === 'all' ? 'sum' : tab === 'cfg' ? 'cfg' : 'rows';

  const allRows = useMemo(() => (board ? (every ? everyRows(board) : station ? stationRows(board, station.id) : []) : []), [board, station, every]);
  const rows = useMemo(() => allRows.filter((r) => rowMatches(r, text)), [allRows, text]);
  const sums = useMemo(() => (board ? stationSummaries(board, now) : []), [board, now]);
  const sumHits = useMemo(() => sums.filter((s) => textMatches(text, [s.station.name])), [sums, text]);
  const dishes = useMemo(() => (board ? deskDishes(board) : []), [board]);
  const dishHits = useMemo(() => dishes.filter((d) => textMatches(text, [d.name])), [dishes, text]);
  const allCells = useMemo(() => (board ? passCells(board, now) : []), [board, now]);
  const cells = useMemo(() => allCells.filter((c) => cellMatches(c, text)), [allCells, text]);
  const stuck = useMemo(() => (board ? stuckList(board, now) : []), [board, now]);

  /** 选中的那一项：记着键，列表变了还在就留着，不在了落到第一项 */
  const keysOf = (): string[] =>
    view === 'rows' ? rows.map(rowKey) : view === 'sum' ? sumHits.map((s) => `s${s.station.id}`) : view === 'cfg' ? dishHits.map((d) => `d${d.id}`) : cells.map((c) => c.key);
  const keys = keysOf();
  const curKey = selKey && keys.includes(selKey) ? selKey : (keys[0] ?? null);
  const selRow = view === 'rows' ? (rows.find((r) => rowKey(r) === curKey) ?? null) : null;
  const selSum = view === 'sum' ? (sumHits.find((s) => `s${s.station.id}` === curKey) ?? null) : null;
  const selDish = view === 'cfg' ? (dishHits.find((d) => `d${d.id}` === curKey) ?? null) : null;
  const selCell = view === 'pass' ? (cells.find((c) => c.key === curKey) ?? null) : null;

  useEffect(() => {
    if (!board) return;
    const prev = openIds.current;
    if (prev) {
      const fresh = board.items.filter((k) => k.status === 'cancelled' && prev.has(k.id) && !isBarItem(k));
      if (fresh.length)
        setGone((g) => [...fresh.map((k) => ({ k, at: k.cancelledAt ? new Date(k.cancelledAt).getTime() : Date.now() })), ...g.filter((x) => !fresh.some((f) => f.id === x.k.id))].slice(0, 30));
    }
    openIds.current = new Set(board.items.filter((k) => k.status === 'queued' || k.status === 'cooking').map((k) => k.id));
  }, [board]);
  const goneHere = goneList(gone, board?.items ?? [], Date.now()).filter((g) => every || g.k.stationId === station?.id);

  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const say = (r: Omit<Recent, 'id' | 'at'>) => setRecent((list) => [{ ...r, id: Date.now() + Math.random(), at: Date.now() }, ...list].slice(0, 6));
  const setScreen = (s: Screen) => {
    if (kit.ask) kit.done(null);
    setScreenState(s);
    saveScreen(s);
    setText('');
    setSelKey(null);
  };
  const setTab = (t: DeskTab) => {
    if (kit.ask) kit.done(null);
    setTabPref(t);
    saveTab(t);
    setText('');
    setSelKey(null);
  };
  const deny = (title: string, body?: string) => toast({ tone: 'error', title, body });
  const blocked = () => {
    if (busyRef.current) {
      no('上一笔正在提交', '等它回来再按');
      return true;
    }
    return false;
  };
  const begin = () => {
    busyRef.current = true;
    setBusy(true);
  };
  const end = () => {
    busyRef.current = false;
    setBusy(false);
  };
  const setBoard = (b: KitchenBoard) => {
    qc.setQueryData(kitchenKey, b);
    void qc.invalidateQueries({ queryKey: ['dining', 'guest'] });
    void qc.invalidateQueries({ queryKey: tablesKey });
  };
  const reason = (e: unknown) => (e instanceof UncertainError ? (e.reason === 'server' ? '服务器出了点问题' : e.message) : errorMessage(e));
  /** 断网、超时、服务器出错：结果不确定。马上重新取一次，写清现在是什么样；每一下都带看到的状态，重按不会多走一步 */
  const recheck = async (title: string, e: unknown, look: (b: KitchenBoard) => string) => {
    let state: string;
    try {
      const b = await api.get<KitchenBoard>('/api/kitchen');
      qc.setQueryData(kitchenKey, b);
      state = look(b);
    } catch {
      state = '现在什么样也没取到，屏每 5 秒自己刷新一次，看屏上的';
    }
    say({ tone: 'wait', title, sub: `${reason(e)}；${state}` });
    toast({ tone: 'info', title, body: `${reason(e)}；${state}` });
  };
  const post = (kind: DeskRow['kind'], id: number, action: 'start' | 'done' | 'undo', from: string, servedQty = 0) =>
    kind === 'item' ? api.post<KitchenBoard>(`/api/kitchen/items/${id}/${action}`, { from, servedQty }) : api.post<KitchenBoard>(`/api/kitchen/parts/${id}/${action}`, { from });

  // ───────────── 档口屏：开始做、做好、撤回、缺料 ─────────────

  const cook = async (r: DeskRow, action: 'start' | 'done') => {
    if (!canCook) return deny(NEED_KITCHEN, '你能看排着哪些菜；开始做、做好由厨房在这块屏上按');
    if (blocked()) return;
    const name = `${rowName(r)} ×${rowQty(r)}`;
    if (rowHold(r)) return no(`${name} 在等叫`, '服务员在上菜页点「起菜」以后才能做');
    const from = rowStatus(r);
    const label = action === 'start' ? '开始做' : '做好';
    begin();
    try {
      setBoard(await post(r.kind, rowId(r), action, from));
      if (undoScreen !== null)
        undo.current = [...undo.current, { stationId: undoScreen, kind: r.kind, id: rowId(r), name: rowName(r), qty: rowQty(r), where: rowWhere(r), action, at: Date.now() }].slice(-UNDO_KEEP);
      const sub =
        action === 'start'
          ? `${rowWhere(r)}；做好再按 Enter（或 F5）；点错了按 F7 撤回`
          : board?.rules.trackServed
            ? `${rowWhere(r)}：到传菜口，端上桌以后服务员在上菜页划菜；按桌出小票暂未开放；点错了按 F7`
            : `${rowWhere(r)}：后台开着「出餐即算上菜」，做好就算已上；点错了按 F7`;
      say({ tone: 'ok', title: `${label} ${name}`, sub });
      setText('');
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        say({ tone: 'err', title: `${name} 没${label}上`, sub: e.message });
        toast({ tone: 'error', title: `${name} 没${label}上`, body: e.message });
        void qc.invalidateQueries({ queryKey: kitchenKey });
      } else
        await recheck(`${name}：${label}了没有不确定`, e, (b) => {
          const c = currentOf(b, r.kind, rowId(r));
          if (!c) return '刚重新取了一次，这道菜已经不在屏上了';
          if (cookReached(r.kind, action, c.status, b.rules.trackServed)) return `刚重新取了一次，已经${label}了（不用再按）`;
          // 还在按之前的样子（开始做：待做；做好：待做、在做）才叫再按；别的（已上、已退……）照实写，不叫再按
          const before = c.status === 'queued' || (action === 'done' && c.status === 'cooking');
          return before ? `刚重新取了一次，还是「${statusWord(c.status)}」，要${label}再按一次` : `刚重新取了一次，现在是「${statusWord(c.status)}」`;
        });
    } finally {
      end();
    }
  };
  const enterRow = (r: DeskRow) => (rowStatus(r) === 'cooking' ? cook(r, 'done') : cook(r, 'start'));

  const undoLast = async () => {
    if (undoScreen === null) return no('进一个档口再撤回', 'F7 撤这个档口这块屏最近一步（Tab 换档口）');
    if (!canCook) return deny(NEED_KITCHEN);
    if (blocked()) return;
    const step = undo.current.filter((s) => s.stationId === undoScreen).at(-1);
    if (!step) return no('这块屏还没有可以撤回的', '只撤这一页里按过的开始做、做好（刷新以后就没了）；更早的、别的屏按的撤回暂未开放');
    undo.current = undo.current.filter((s) => s !== step);
    const what = `${step.action === 'start' ? '开始做' : '做好'} ${step.name} ×${step.qty}`;
    const plan = board ? undoPlan(step, currentOf(board, step.kind, step.id), board.rules.trackServed) : { reason: '屏还没取到' };
    if ('reason' in plan) {
      say({ tone: 'err', title: `没撤回「${what}」`, sub: plan.reason });
      return toast({ tone: 'error', title: `没撤回「${what}」`, body: plan.reason });
    }
    begin();
    try {
      let b: KitchenBoard | null = null;
      for (const c of plan.calls) b = await post(step.kind, step.id, 'undo', c.from, c.servedQty ?? 0);
      if (b) setBoard(b);
      const after = b ? currentOf(b, step.kind, step.id) : null;
      say({
        tone: 'ok',
        title: `撤回了「${what}」`,
        sub: `${step.where}：回到${after?.status === 'cooking' ? '在做' : '待做'}${undo.current.some((s) => s.stationId === undoScreen) ? '；再按 F7 撤再前一步' : ''}`,
      });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        say({ tone: 'err', title: `没撤回「${what}」`, sub: e.message });
        toast({ tone: 'error', title: `没撤回「${what}」`, body: e.message });
        void qc.invalidateQueries({ queryKey: kitchenKey });
      } else {
        // 结果不确定：这一步先放回去，重新取一次以后还是没撤的样子就能再按 F7
        undo.current = [...undo.current, step];
        await recheck(`撤回「${what}」：撤了没有不确定`, e, (b) => {
          const c = currentOf(b, step.kind, step.id);
          // 还没撤：开始做的还在做；做好的还是做好了（开着「出餐即算上菜」时还是已上）
          const still = c && (step.action === 'start' ? c.status === 'cooking' : c.status === 'done' || (!b.rules.trackServed && c.status === 'served'));
          if (!still) undo.current = undo.current.filter((s) => s !== step);
          return still ? '刚重新取了一次，还没撤回，要撤再按 F7' : '刚重新取了一次，已经撤回了（不用再按）';
        });
      }
    } finally {
      end();
    }
  };

  /** 有选项的就地问：数字键选项先等一下（读卡器打的头一个字不能把选项按下去），见下面 digitHold */
  const askOpts = (title: string, prompt: string, options: AskOpt[]) => kit.askFor({ title, prompt, options });

  const lack = async (r: DeskRow) => {
    if (!canCook) return deny(NEED_KITCHEN);
    if (blocked()) return;
    const dish = r.kind === 'item' && r.k.itemId !== null ? (board?.dishes.find((d) => d.id === r.k.itemId) ?? null) : null;
    const v = await askOpts(`缺料退回 · ${rowName(r)}`, `${rowWhere(r)} ×${rowQty(r)}。整道退回、通知服务员${SOON}；可以先把这道菜沽清，今天不再接单`, [
      { label: dish ? (dish.remaining === 0 ? `「${dish.name}」已经沽清了` : `沽清「${dish.name}」`) : '这一道不能沽清', sub: '平板、点单页今天点不了；屏上这一道照样在', value: 'soldout' },
      { label: '整道退回、通知服务员', sub: SOON, value: 'return' },
    ]);
    if (v === null) return;
    if (v === 'return') return no(`缺料退回${SOON}`, '现在退菜请服务员在上菜页、点单页退（要写原因）；不想再接单先选 1 沽清');
    if (v !== 'soldout') return;
    if (!dish) return no('这一道不能沽清', r.kind === 'part' ? '套餐里的一样在沽清页按菜沽清' : '手工下的临时项目没有菜品，不用沽清');
    if (dish.remaining === 0) return no(`「${dish.name}」已经沽清了`, '恢复在沽清页改');
    if (blocked()) return;
    begin();
    try {
      qc.setQueryData(kitchenKey, await api.put<KitchenBoard>(`/api/kitchen/limits/${dish.id}`, { remaining: 0 }));
      void qc.invalidateQueries({ queryKey: menuKey });
      say({ tone: 'ok', title: `${dish.name} 沽清了`, sub: `缺料：平板、点单页今天点不了；${rowWhere(r)} 这一道退不退请服务员问客人（退回${SOON}）；恢复在沽清页改` });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        say({ tone: 'err', title: `${dish.name} 没沽清`, sub: e.message });
        toast({ tone: 'error', title: `${dish.name} 没沽清`, body: e.message });
      } else
        await recheck(`${dish.name}：沽清了没有不确定`, e, (b) => {
          const d = b.dishes.find((x) => x.id === dish.id);
          return d?.remaining === 0 ? '刚重新取了一次，已经沽清了' : '刚重新取了一次，还没沽清，要沽清再按 F8';
        });
    } finally {
      end();
    }
  };

  // ───────────── 设置：菜去哪个档口（需求方第 7 条 A） ─────────────

  const cfgDish = async (d: MenuDish) => {
    if (!canCfg) return deny(NEED_CFG, `别人改要店长当场授权，${SOON}；先请店长在这里改，或在后台「餐饮 → 出品档口与菜品」改`);
    if (blocked()) return;
    const what = await askOpts(`出品设置 · ${d.name}`, '改哪一样', [
      { label: '出品档口', sub: `现在 ${d.stationName}`, value: 'station' },
      { label: '一锅最多几份', sub: SOON, value: 'pot' },
      { label: '在后厨分还是传菜口分', sub: SOON, value: 'split' },
    ]);
    if (what === null) return;
    if (what !== 'station') return no(`${what === 'pot' ? '一锅最多几份' : '在后厨分还是传菜口分'}${SOON}`, '现在一道一道做、做好整道送出');
    const list = (board?.stations ?? []).filter((s) => s.active && (stations.some((x) => x.id === s.id) || s.id === d.stationId));
    const to = await askOpts(
      `${d.name} 去哪个档口`,
      '以后下的单到哪个档口的屏上',
      list.map((s) => ({ label: s.name, sub: s.id === d.stationId ? '现在' : undefined, value: String(s.id) })),
    );
    if (to === null) return;
    const target = list.find((s) => String(s.id) === to);
    if (!target) return;
    if (target.id === d.stationId) return no(`${d.name} 已经在「${target.name}」`, '没改');
    if (blocked()) return;
    begin();
    try {
      await api.put('/api/admin/dining/items', { items: [{ id: d.id, stationId: target.id }] });
      void qc.invalidateQueries({ queryKey: kitchenKey });
      void qc.invalidateQueries({ queryKey: CFG_LOG_KEY });
      void qc.invalidateQueries({ queryKey: menuKey });
      say({
        tone: 'ok',
        title: `${d.name} 改到「${target.name}」出品`,
        sub: `${session.staff.displayName} 直接改的（店长）；已写进操作记录；以后下的单到「${target.name}」，已经下了的还在「${d.stationName}」`,
      });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        say({ tone: 'err', title: `${d.name} 没改成`, sub: e.message });
        toast({ tone: 'error', title: `${d.name} 没改成`, body: e.message });
      } else
        await recheck(`${d.name}：改了没有不确定`, e, (b) => {
          const x = b.dishes.find((y) => y.id === d.id);
          return x?.stationId === target.id ? `刚重新取了一次，已经在「${target.name}」了` : `刚重新取了一次，还在「${x?.stationName ?? d.stationName}」，要改再按 Enter`;
        });
    } finally {
      end();
    }
  };

  // ───────────── 传菜口（F6 上菜；送出等暂未开放） ─────────────

  const passSoon = (what: string) =>
    no(`${what}${SOON}`, board?.rules.trackServed === false ? '后台开着「出餐即算上菜」：做好就算已上' : '做好的菜端到桌上以后按 F6 上菜（或服务员在上菜页点「已上」）划掉');

  /**
   * F6 上菜（照旧版「待上菜」的「上菜」）：这一格做好的端上桌了，整道划掉。有点单权限的就能上（服务端只让这样的人上菜、撤回上菜）。
   * 一道直接上；几道的就地问「全部 n 道」还是哪一道；分次上几份在上菜页。每一道带页面看到的状态和已上份数，重按不会多上
   */
  const serve = async (c: PassCell) => {
    if (board?.rules.trackServed === false) return no('不用上菜', '后台开着「出餐即算上菜」：做好就算已上');
    const list = servableIn(c);
    if (!list.length) return no(`${c.label} 还没有做好的菜`, '做好了才能上菜；还在做的看「齐了几道」');
    if (blocked()) return;
    let picked = list;
    if (list.length > 1) {
      const v = await askOpts(`上菜 · ${c.label}`, '端上桌的整道划掉（分次上几份在上菜页）', serveChoices(c));
      if (v === null) return;
      picked = servePicked(c, v);
      if (!picked.length || blocked()) return;
    }
    const names = (ks: readonly KitchenItem[]) => ks.map((k) => `${k.name} ×${k.quantity - (k.servedQty ?? 0)}`).join('、');
    const sub = `${c.label}：已划掉；点错了到上菜页撤回`;
    const ok: KitchenItem[] = [];
    begin();
    try {
      let b: KitchenBoard | null = null;
      for (const k of picked) {
        b = await api.post<KitchenBoard>(`/api/kitchen/items/${k.id}/serve`, { from: 'done', servedQty: k.servedQty ?? 0 });
        ok.push(k);
      }
      if (b) setBoard(b);
      say({ tone: 'ok', title: `上菜 ${names(ok)}`, sub });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      const left = picked.filter((k) => !ok.includes(k));
      const head = ok.length ? `上了 ${names(ok)}；` : '';
      if (isRejected(e)) {
        say({ tone: 'err', title: `${left[0]!.name} 没上菜`, sub: `${head}${e.message}` });
        toast({ tone: 'error', title: `${left[0]!.name} 没上菜`, body: `${head}${e.message}` });
        void qc.invalidateQueries({ queryKey: kitchenKey });
        void qc.invalidateQueries({ queryKey: ['dining', 'guest'] });
      } else
        await recheck(`${names(left)}：上了没有不确定`, e, (b) => {
          const cur = left.map((k) => b.items.find((x) => x.id === k.id) ?? null);
          if (cur.every((x) => x?.status === 'served')) return `${head}刚重新取了一次，已经上了（不用再按）`;
          const still = cur.filter((x): x is KitchenItem => x?.status === 'done');
          return `${head}刚重新取了一次，${still.length ? `${still.map((x) => x.name).join('、')} 还没上，要上再按 F6` : '这几道已经不在传菜口了'}`;
        });
    } finally {
      end();
    }
  };

  // ───────────── 选、换、回车 ─────────────

  const move = (delta: number) => {
    if (!keys.length) return;
    const i = Math.max(0, keys.indexOf(curKey ?? ''));
    setSelKey(keys[(i + delta + keys.length) % keys.length]!);
  };
  const turnTab = (delta: number) => {
    if (screen === 'pass') return no(`分传菜口${SOON}`, '档口还没有「出到哪个传菜口」这一项：现在一个传菜口看全部后厨的菜');
    setTab(nextTab(tabs, tab, delta));
  };
  const notFound = () => no(`没有对得上「${text.trim()}」的${view === 'pass' ? '格子' : view === 'sum' ? '档口' : '菜'}`, view === 'rows' ? '敲菜名首字母、桌号或手牌号；Esc 清空' : 'Esc 清空');
  const enter = () => {
    if (kit.ask) return kit.enter();
    if (text.trim() && !keys.length) return notFound();
    if (view === 'rows') {
      if (!selRow) return no(deskName ? `「${deskName}」现在没有排着的菜` : '没有档口');
      return void enterRow(selRow);
    }
    if (view === 'sum') {
      if (!selSum) return no('还没有后厨档口');
      return setTab(selSum.station.id);
    }
    if (view === 'cfg') {
      if (!selDish) return no('没有后厨的菜');
      return void cfgDish(selDish);
    }
    if (!selCell) return no('传菜口现在没有菜');
    return passSoon('送出');
  };
  const fkey = (k: string) => {
    if (view === 'rows') {
      if (k === 'F5') return selRow ? void cook(selRow, 'done') : no('先选一道菜');
      if (k === 'F6') return no(`先出几份${SOON}`, '现在一道一道出；要先上几份，做好以后服务员在上菜页分次划菜');
      if (k === 'F7') return void undoLast();
      if (k === 'F8') return selRow ? void lack(selRow) : no('先选一道菜');
    } else if (view === 'sum') {
      if (k === 'F2') return no(`改档口出到哪个传菜口${SOON}`, '柚子的档口还没有这一项；现在一个传菜口看全部');
      if (k === 'F3') return no(`改标准出品时长${SOON}`, `现在超时按后台一个数：下单 ${board?.rules.warnMinutes ?? 15} 分钟还没做好标红`);
      if (k === 'F7') return no('进一个档口再撤回', 'F7 撤这个档口这块屏最近一步（Enter 进档口）');
    } else if (view === 'pass') {
      if (k === 'F6') return selCell ? void serve(selCell) : no('先选一格', '↑↓ 选一格（或敲桌号、手牌号、刷卡筛）');
      if (k === 'F5') return passSoon('同区一趟送');
      if (k === 'F7') return passSoon('撤回上一趟');
    }
    no(`${k} 在这一页没有用`, keyHelp());
  };
  const keyList = (): Key[] =>
    view === 'rows'
      ? [
          { key: 'Enter', name: '开始 / 做好' },
          { key: 'F5', name: '做好' },
          { key: 'F6', name: '先出几份', soon: true },
          { key: 'F7', name: '撤回' },
          { key: 'F8', name: '缺料退回' },
          { key: 'Tab', name: '换档口' },
        ]
      : view === 'sum'
        ? [
            { key: 'Enter', name: '进档口' },
            { key: 'F2', name: '改传菜口', soon: true },
            { key: 'F3', name: '改标准时长', soon: true },
            { key: 'Tab', name: '换档口' },
          ]
        : view === 'cfg'
          ? [
              { key: 'Enter', name: '改设置' },
              { key: 'Tab', name: '换档口' },
              { key: 'Escape', name: '清空' },
            ]
          : [
              { key: 'F6', name: '上菜' },
              { key: 'Enter', name: '送出', soon: true },
              { key: 'F5', name: '同区一趟送', soon: true },
              { key: 'F7', name: '撤回上一趟', soon: true },
              { key: 'Tab', name: '换传菜口', soon: true },
            ];
  const keyHelp = () =>
    keyList()
      .map((k) => `${KEY_LABEL[k.key] ?? k.key} ${k.name}${k.soon ? `（${SOON}）` : ''}`)
      .join('、') + '；Alt+1 档口屏、Alt+2 传菜口';

  // ───────────── 认刷卡（需求方 2026-12-01） ─────────────

  /**
   * 就地问一句有选项时按的单个数字先等一下再选（照休闲娱乐：roomDeskModel 的 createDigitHold，150 毫秒）：键盘式读卡器打卡号时
   * 头几个字先进页面，卡号以 1–9 开头就会把选项按下去；等的这一下里又来了字就不算
   */
  const digitHold = useRef(createDigitHold()).current;
  const digitHeld = useRef<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (digitHold.pending() && e.key.length === 1) digitHold.cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [digitHold]);
  useEffect(() => {
    digitHeld.current = null;
    digitHold.cancel();
  }, [kit.ask, digitHold]);

  const onReader = (m: CardMessage) => {
    toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  };
  // 档口里、传菜口「敲手牌号筛」的地方：滴卡 = 敲了这个牌号（筛出这张手牌的菜 / 那一格）；同一张再滴「本次已刷」；
  // 就地问一句（沽清、改档口）开着时不读；总控、设置里没有敲手牌号的地方，提示去档口或传菜口刷
  useDeskCardSwipe<{ text: string; askText: string }>({
    active: canSee && !!board,
    paused: kit.ask ? `正在「${kit.ask.title}」，刷卡没有读；先回车或 Esc 结束这一步` : null,
    lookup: orderCardLookup(can),
    opKey: `${screen}:${tab}`,
    isDuplicate: (c) => normTag(text) === c,
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      digitHold.cancel();
      digitHeld.current = null;
      setText(x.text);
      if (kit.ask && kit.text !== x.askText && !/^[1-9]$/.test(x.askText)) kit.onInput(x.askText);
    },
    onTag: (hit) => {
      if (view === 'sum' || view === 'cfg') {
        onReader({ tone: 'warn', text: `${view === 'sum' ? '总控' : '设置'}里刷卡不找菜：Tab 到一个档口，或 Alt+2 到传菜口再刷` });
        return false;
      }
      setText(hit.code);
      setSelKey(null);
      const n = view === 'pass' ? allCells.filter((c) => cellMatches(c, hit.code)).length : allRows.filter((r) => rowMatches(r, hit.code)).length;
      if (!n) no(`手牌 ${hit.code}`, view === 'pass' ? '传菜口现在没有这张手牌还没上的菜' : `「${deskName}」现在没有手牌 ${hit.code} 的菜；别的档口 Tab 换，或 Alt+2 看传菜口`);
      return true;
    },
    onMessage: onReader,
  });
  /** 问一句的输入框：有选项时敲了单个数字先等一下；接着又敲了字就连起来当一串 */
  const onAskInput = (v: string) => {
    const held = digitHeld.current;
    digitHeld.current = null;
    digitHold.cancel();
    const value = held !== null && v !== '' ? held + v : v;
    const a = kit.ask;
    if (a?.options?.length && !kit.text && /^[1-9]$/.test(value) && a.options[Number(value) - 1]) {
      digitHeld.current = value;
      return digitHold.defer(() => {
        digitHeld.current = null;
        kit.onInput(value);
      });
    }
    kit.onInput(value);
  };
  const onAskKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (digitHold.pending() && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      return digitHold.flush();
    }
    if (e.key === 'Escape') {
      digitHeld.current = null;
      digitHold.cancel();
    }
    void kit.onInputKey(e);
  };

  // ⌥1 档口屏、⌥2 传菜口（照 demo；排在全局快捷键前面，不跳页）
  useFrontlineAltKeys((k) => {
    if (k !== '1' && k !== '2') return false;
    setScreen(k === '1' ? 'station' : 'pass');
    return true;
  });

  // 全页按键（照 demo）：直接敲字筛；Enter 按选中的做；↑↓ 选；Tab 换档口；F 键；Esc 一层层退
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
        return fkey(e.key);
      }
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (kit.ask && digitHeld.current !== null && e.target !== inputRef.current) {
        if (e.key.length === 1 && plain) {
          e.preventDefault();
          const v = digitHeld.current + e.key;
          digitHeld.current = null;
          digitHold.cancel();
          inputRef.current?.focus();
          return kit.onInput(v);
        }
        if (e.key === 'Enter' && digitHold.pending()) {
          e.preventDefault();
          return digitHold.flush();
        }
        digitHeld.current = null;
        digitHold.cancel();
      }
      const opt = kit.ask && e.target !== inputRef.current && plain && /^[1-9]$/.test(e.key) ? kit.ask.options?.[Number(e.key) - 1] : undefined;
      if (opt) {
        e.preventDefault();
        digitHeld.current = e.key;
        return digitHold.defer(() => {
          digitHeld.current = null;
          kit.done(opt.value);
        });
      }
      if (e.key === 'Tab' && plain) {
        e.preventDefault();
        if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
        return turnTab(e.shiftKey ? -1 : 1);
      }
      if (kit.onWindowKey(e)) return;
      if (!plain) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        enter();
      } else if (e.key === 'Escape') {
        if (text) setText('');
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && view === 'pass' && !text)) {
        e.preventDefault();
        move(e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key.length === 1 && e.target !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        setText((x) => (x + e.key).slice(0, 30));
        setSelKey(null);
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText((x) => x.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    if (curKey) document.querySelector(`[data-sel-key="${curKey}"], [data-testid="kitchen-row-${curKey}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [curKey]);

  // 侧栏的导航表里没有这一页，门店外壳不替它按权限拦，这里自己拦：照旧版的读接口，「厨房出品」或「餐饮点单」
  if (!canSee) return <Navigate to="/crm" replace />;
  if (!session.dining) return <Notice tone="info" title="餐饮功能没有开启" className="m-6" />;
  if (boardQ.isError && !board) return <LoadFailed title="后厨出品没取到" onRetry={() => void boardQ.refetch()} />;

  // ───────────── 画 ─────────────

  const rowActs = (r: DeskRow): Act[] => {
    const hold = rowHold(r);
    const off = !canCook ? NEED_KITCHEN : hold ? '等叫中：服务员起菜以后才能做' : false;
    return [
      { key: 'Enter', name: hold ? '等叫中' : rowStatus(r) === 'cooking' ? '做好' : '开始做', run: () => void enterRow(r), off },
      { key: 'F5', name: '做好', run: () => void cook(r, 'done'), off },
      { key: 'F6', name: '先出几份', run: () => fkey('F6'), soon: true },
      { key: 'F7', name: '撤回', run: () => void undoLast(), off: !canCook && NEED_KITCHEN },
      { key: 'F8', name: '缺料退回', run: () => void lack(r), danger: true, off: !canCook && NEED_KITCHEN },
    ];
  };
  const sumActs = (s: StationSummary): Act[] => [
    { key: 'Enter', name: '进这个档口', run: () => setTab(s.station.id) },
    { key: 'F2', name: '改传菜口', run: () => fkey('F2'), soon: true },
    { key: 'F3', name: '改标准时长', run: () => fkey('F3'), soon: true },
  ];
  const dishActs = (d: MenuDish): Act[] => [{ key: 'Enter', name: canCfg ? '改设置' : '改设置（要店长）', run: () => void cfgDish(d) }];
  const cellActs = (c: PassCell): Act[] => [
    { key: 'F6', name: '上菜', run: () => void serve(c), off: board?.rules.trackServed === false ? '后台开着「出餐即算上菜」：做好就算已上' : !servableIn(c).length && '还没有做好的菜' },
    { key: 'Enter', name: '送出', run: () => passSoon('送出'), soon: true },
    { key: 'F5', name: '同区一趟送', run: () => passSoon('同区一趟送'), soon: true },
    { key: 'F7', name: '撤回上一趟', run: () => passSoon('撤回上一趟'), soon: true },
  ];

  const headLine = (() => {
    if (!board) return '正在取…';
    if (view === 'rows') {
      const q = allRows.filter((r) => !rowHold(r) && rowStatus(r) === 'queued').length;
      const c = allRows.filter((r) => rowStatus(r) === 'cooking').length;
      const held = allRows.filter(rowHold).length;
      const late = every ? sums.reduce((n, s) => n + s.late, 0) : (sums.find((s) => s.station.id === station?.id)?.late ?? 0);
      return `待做 ${q} 道 · 在做 ${c} 道 · 超时 ${late} 道${held ? ` · 等叫 ${held} 道` : ''}`;
    }
    if (view === 'sum')
      return `今日 ${board.today.orders} 单 · ${board.today.dishes} 份 · 已上 ${board.today.served}${board.today.avgMinutes !== null ? ` · 平均 ${board.today.avgMinutes} 分钟出餐` : ''}`;
    if (view === 'cfg') return `${dishes.length} 道后厨的菜`;
    return `可以走 ${allCells.filter((c) => c.allReady).length} 格 · 等齐 ${allCells.filter((c) => !c.allReady && c.ready.length).length} 格 · 压单 ${allCells.filter((c) => c.pressed).length} 格`;
  })();
  const headNote =
    view === 'rows'
      ? `${every ? '全部档口排着的菜放在一张表里。' : ''}先做哪一道：加急 → 被催 → 等得最久；等叫的灰着排最后；下单 1 分钟内的写「新单」。Enter 开始做，再按做好；点错了 F7 撤这块屏最近一步。超时：下单 ${board?.rules.warnMinutes ?? 15} 分钟还没做好标红。同一道菜合成一锅${SOON}`
      : view === 'sum'
        ? '各档口排了多少、谁超时；Enter 进那个档口的屏。档口出到哪个传菜口、标准出品时长（F2、F3）暂未开放'
        : view === 'cfg'
          ? '每道菜去哪个档口：店长直接改（存的就是后台那一份，后台、菜品页改的也跟着变）；别人要店长授权暂未开放。敲菜名或首字母找菜，Enter 改'
          : '一桌、一张手牌、一个房间一格；做好的亮，全做好了「可以走」，做好压了 3 分钟以上标红。端上桌了按 F6 上菜。敲桌号、手牌号或刷卡筛。水吧、果吧的饮品不进传菜口（用吧台页）';
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车')
    : view === 'rows'
      ? '敲菜名首字母、桌号或手牌号筛（也能刷卡），↑↓ 选，Enter 开始 / 做好'
      : view === 'sum'
        ? '↑↓ 选档口，Enter 进去'
        : view === 'cfg'
          ? '敲菜名或首字母找菜，Enter 改设置'
          : '敲桌号、手牌号筛（也能刷卡），↑↓ 选一格';
  const inputLabel = kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : view === 'pass' ? '传菜' : view === 'sum' ? '总控' : view === 'cfg' ? '设置' : deskName || '档口';
  const hint =
    view === 'rows'
      ? '↑↓ 选一道；Enter 开始做，再按 Enter 做好；F5 直接做好；F7 撤回这块屏最近一步；F8 缺料退回。敲字按菜名、桌号、手牌号筛'
      : view === 'sum'
        ? '↑↓ 选档口，Enter 进去；Tab 也能一个一个换'
        : view === 'cfg'
          ? '↑↓ 选一道菜，Enter 改它去哪个档口'
          : '↑↓ 选一格（或敲桌号、手牌号、刷卡筛）；端上桌了按 F6 上菜；送出暂未开放';
  const emptyRows = text.trim() ? `「${deskName}」没有对得上「${text.trim()}」的菜` : canCook ? `「${deskName}」现在没有排着的菜` : `「${deskName}」现在没有排着的菜（你能看，不能按）`;

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="kitchen-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">后厨出品</h1>
        <span className="text-[12.5px] text-ink-3" data-testid="kitchen-who">
          {session.storeName} · {session.staff.displayName}
          {!canCook && ' · 只能看（传菜口能上菜）'}
        </span>
        <div className="flex overflow-hidden rounded-full border border-line-strong" role="tablist" aria-label="哪块屏" data-testid="kitchen-screens">
          {(
            [
              ['station', '1', '档口屏'],
              ['pass', '2', '传菜口'],
            ] as const
          ).map(([s, k, name]) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={screen === s}
              onClick={() => setScreen(s)}
              className={cn('flex h-9 items-center gap-1.5 px-3 text-[13.5px] font-semibold', screen === s ? 'bg-pine text-paper' : 'bg-card text-ink-2 hover:text-ink')}
              data-testid={`kitchen-screen-${s}`}
            >
              <span className="hidden sm:inline">
                <Kbd>Alt {k}</Kbd>
              </span>
              {name}
            </button>
          ))}
        </div>
        {/* 损耗快记（8.4.5）：剩菜、变质、做坏掉了…… */}
        <span className="ml-auto">
          <WasteQuickButton />
        </span>
      </header>
      {/* 餐厅第 1 批：打印机缺纸、离线，厨房单没打出来时才出现（docs/DINING_BUFFET_ROOM.md 第 4.1 节） */}
      <KitchenPrintBanner alerts={board?.print} canAct={canSee} onChanged={() => void boardQ.refetch()} className="shrink-0 px-4 pt-3 lg:px-6" />
      {/* 补打、「不用打了」没收到结果的（本人的）：只能原样重提 */}
      <KitchenOpsPanel className="mx-4 mt-3 shrink-0 lg:mx-6" onSettled={() => void boardQ.refetch()} />
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：标题行、说明、页签、表或格子 */}
        <section className="flex min-h-[320px] min-w-0 flex-1 basis-[560px] flex-col rounded-[14px] border border-line bg-card lg:min-h-0" data-testid="kitchen-main">
          <div className="shrink-0 space-y-1.5 border-b border-line px-4 py-2.5">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-[16px] font-bold" data-testid="kitchen-title">
                {view === 'pass' ? '传菜口 · 全部后厨' : view === 'sum' ? '档口 · 厨师长总控' : view === 'cfg' ? '档口 · 出品设置' : `档口屏 · ${deskName}`}
              </h2>
              <span className="text-[13px] text-ink-2" data-testid="kitchen-stats">
                {headLine}
              </span>
            </div>
            <p className="hidden text-[12.5px] text-ink-3 sm:block" data-testid="kitchen-note">
              {headNote}
            </p>
            {!canCook && view !== 'pass' && view !== 'cfg' && <Notice tone="info" title={`你能看，不能按：${NEED_KITCHEN}`} data-testid="kitchen-readonly" />}
            {screen === 'station' && (
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="档口" data-testid="kitchen-tabs">
                {tabs.map((t) => {
                  const s = typeof t === 'number' ? stations.find((x) => x.id === t) : null;
                  const n = s && board ? stationRows(board, s.id).length : t === 'every' && board ? everyRows(board).length : 0;
                  return (
                    <button
                      key={String(t)}
                      type="button"
                      role="tab"
                      aria-selected={t === tab}
                      onClick={() => setTab(t)}
                      className={cn(
                        'tap relative h-9 rounded-full px-3.5 text-[14px] font-semibold',
                        t === tab ? 'bg-pine text-paper' : t === 'cfg' ? 'border border-dashed border-line-strong text-ink-2' : 'bg-paper-2 text-ink-2 hover:text-ink',
                      )}
                      data-testid={`kitchen-tab-${s ? s.name : t}`}
                    >
                      {t === 'all' ? '总控' : t === 'cfg' ? '设置' : t === 'every' ? '全部档口' : s?.name}
                      {(s || t === 'every') && <span className="num ml-1.5 opacity-80">{n}</span>}
                    </button>
                  );
                })}
                <span className="hidden text-[12px] text-ink-3 sm:inline">
                  <Kbd>Tab</Kbd> 换档口（这台屏记住）
                </span>
              </div>
            )}
            {screen === 'station' && toBar.length > 0 && (
              <p className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-3" data-testid="kitchen-to-bar">
                水吧、果吧的档口不在这里：
                {toBar.map((s) => (
                  <NavLink
                    key={s.id}
                    to={FRONTLINE_PATHS.bar}
                    className="tap relative inline-flex h-8 items-center rounded-full border border-dashed border-line-strong px-3 font-semibold text-ink-2 hover:text-ink"
                    data-testid={`kitchen-to-bar-${s.name}`}
                  >
                    {s.name} · 去吧台
                  </NavLink>
                ))}
              </p>
            )}
            {barPref && (
              <Notice tone="info" title={`这台屏记着看「${barPref.name}」：它只出水吧、果吧的饮品，不在后厨出品`} data-testid="kitchen-bar-pref">
                饮品在
                <NavLink to={FRONTLINE_PATHS.bar} className="mx-1 font-bold underline underline-offset-2">
                  吧台页
                </NavLink>
                做、出餐、取餐；这里先看总控
              </Notice>
            )}
          </div>
          {view === 'rows' && board && <AllDayStrip rows={rows} />}
          <div className="min-h-0 flex-1 overflow-auto" data-testid="kitchen-list">
            {view === 'rows' && board && (
              <StationTable
                rows={rows}
                selKey={curKey}
                now={now}
                warnMinutes={board.rules.warnMinutes}
                loading={boardQ.isLoading}
                empty={emptyRows}
                onPick={(r) => setSelKey(rowKey(r))}
                rowActs={(r) => <ActButtons acts={rowActs(r)} where="row" />}
                every={every}
              />
            )}
            {view === 'sum' && (
              <SummaryTable
                list={sumHits}
                selId={selSum?.station.id ?? null}
                onPick={(s) => setSelKey(`s${s.station.id}`)}
                empty={text.trim() ? `没有对得上「${text.trim()}」的档口` : '还没有后厨档口（店长在后台「餐饮 → 出品档口与菜品」建）'}
              />
            )}
            {view === 'cfg' && (
              <CfgTable
                dishes={dishHits}
                selId={selDish?.id ?? null}
                onPick={(d) => setSelKey(`d${d.id}`)}
                empty={text.trim() ? `没有对得上「${text.trim()}」的菜` : '还没有后厨的菜（店长在后台给菜选出品档口）'}
              />
            )}
            {view === 'pass' && (
              <PassGrid
                cells={cells}
                selKey={curKey}
                now={now}
                onPick={(c: PassCell) => setSelKey(c.key)}
                empty={text.trim() ? `没有对得上「${text.trim()}」的格子（桌号、手牌号）` : '传菜口现在没有菜'}
                cellActs={(c) => <ActButtons acts={cellActs(c)} where="cell" />}
              />
            )}
            {!board && <p className="px-4 py-10 text-center text-[13px] text-ink-3">正在取…</p>}
          </div>
        </section>

        {/* 右：刚刚、选中的、这一页常看的 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 lg:w-[clamp(270px,32cqw,400px)] lg:shrink-0 lg:overflow-y-auto" data-testid="kitchen-side">
          <RecentCard recent={recent} empty="还没有操作；开始做、做好、撤回、沽清、改档口、上菜以后，这里写清做了什么。" />
          {board && selRow && <RowDetail r={selRow} now={now} board={board} acts={rowActs(selRow)} />}
          {selSum && <StationDetail s={selSum} dishes={dishes} acts={sumActs(selSum)} />}
          {selDish && <DishDetail d={selDish} canCfg={canCfg} acts={dishActs(selDish)} />}
          {selCell && <CellDetail c={selCell} now={now} acts={cellActs(selCell)} />}
          {view === 'rows' && <GoneCard list={goneHere} />}
          {view === 'sum' && board && <StuckCard list={stuck} warnMinutes={board.rules.warnMinutes} />}
          {view === 'pass' && board && <StuckCard list={passStuck(stuck)} warnMinutes={board.rules.warnMinutes} pass trackServed={board.rules.trackServed} />}
          {(view === 'sum' || view === 'cfg') && <CfgLogCard canRead={can('audit.read')} />}
          {view === 'pass' && board && <PassRuleCard trackServed={board.rules.trackServed} />}
          <p className="px-1 text-[12px] text-ink-3">
            水吧、果吧的饮品不在这一页（需求方定的），用
            <NavLink to={FRONTLINE_PATHS.bar} className="tap relative mx-0.5 font-semibold text-ink-2 underline underline-offset-2" data-testid="kitchen-side-bar">
              吧台页
            </NavLink>
          </p>
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="kitchen-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="max-w-[8em] shrink-0 truncate rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="kitchen-input-label">
              {inputLabel}
            </span>
            <input
              ref={inputRef}
              autoFocus
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                if (kit.ask) return onAskInput(e.target.value);
                setText(e.target.value.slice(0, 30));
                setSelKey(null);
              }}
              onKeyDown={onAskKey}
              placeholder={placeholder}
              aria-label={kit.ask ? kit.ask.title : '筛菜、桌号、手牌号'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="kitchen-input"
            />
            {busy && <span className="shrink-0 text-[12.5px] text-ink-3">正在提交…</span>}
          </div>
          {/* 窄屏（商米 V3 没有键盘）照样显示这排键，一行横着滚 */}
          <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:overflow-visible md:pb-0" data-testid="kitchen-keys">
            {keyList().map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => (k.key === 'Tab' ? turnTab(1) : k.key === 'Enter' ? enter() : k.key === 'Escape' ? setText('') : fkey(k.key))}
                title={k.soon ? SOON : undefined}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong',
                  k.soon ? 'text-ink-3' : 'text-ink-2',
                )}
                data-testid={`kitchen-key-${k.key}`}
              >
                <Kbd>{KEY_LABEL[k.key] ?? k.key}</Kbd> {k.name}
                {k.soon && <span className="text-[12px] font-normal text-ink-4">暂未开放</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="kitchen-ask">
          {kit.ask ? (
            <AskPanel kit={kit} />
          ) : (
            <div className="hidden md:block">
              <HintCard text={hint} />
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}

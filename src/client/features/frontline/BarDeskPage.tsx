/**
 * 前端线第三波（docs/FRONTLINE.md 第 9 节）：吧台新版，放在 /crm/new/bar，旧版（餐饮页「取餐叫号」/crm/dining/pickup、
 * 「厨房出品」按出品口看水吧果吧）不动。照「收银员工作台」demo 的吧台页整页重做，不弹窗（只有柚子的「当场授权」是对话框）。
 * 验收单 docs/FRONTLINE_BAR.md，要主线补的接口 docs/FRONTLINE_BAR_API.md。
 *
 * 需求方 2026-12-01 的选择：
 *   1 B 制作、待取餐两栏并排，已取、已撤收在页签（← → 换栏，↑↓ 选单，空格推进：开始做 → 做好了 → 已取餐）；
 *   2 A 下单自动出杯贴（服务器直连打到后台选的那台标签机，docs/HARDWARE.md 第 11.4 节）、右栏列没打出来的、补打或「不用打了」（barCupLabels.tsx）；
 *     F7 重打选中这一单的杯贴（现成的打印页 /print/cup-labels/<单号>）；
 *   3 A 一杯一行（下单时水吧的饮品一杯拆一行，同新版点单页），撤一杯只撤这一杯；
 *   4 A 撤饮品按状态：排队中直接撤，制作中选责任方，做好的、已取的经理当场授权（没超过小额上限的柚子不发授权，照柚子直接撤；提交审批暂未开放）；
 *   5 A 等多久标红照柚子一个数（后台「下单多少分钟还没出餐标红」，默认 15）；
 *   6 A 取餐号照柚子 A012；7 B 这一页 Tab 换水吧 / 果吧（果吧不发取餐号、不打杯贴）。
 * 水吧功能变更需求（2026-12-17，预览）：
 *   一 顶层「取餐叫号」页签删了，叫号屏和 F2 叫号收进「待取餐」页（念一声「请 A004 号取餐」，不弹窗、不自动重复；
 *      叫了几次存在服务端 POST /api/dining/pickups/:orderNo/call，带操作编号，见 pickupCallOps.ts）；
 *   二 水吧、果吧做好了进「待取餐」，按空格（已取餐）才进「已取」，不跟后台「出餐即算上菜」（服务端 kitchenAction 同改）；
 *   三 制作中、待取餐拆成两页，点页签或 ← → 切换；四 「已取」一单一行横条显示（barDeskViews ServedRow）。
 * 点饮（刷手牌 / 输桌号开始）照新版点单页，见 barDeskOrder.ts；撤饮品见 barDeskVoid.ts。
 * 换到原地址前照旧版补的（餐饮第 1 步，docs/FRONTLINE_MERGE.md 第 3 节、docs/FRONTLINE_BAR.md 第 7 节）：F4 撤回一步（含撤回已取）、
 * F5 待制作直接做好、F3 换档口（按档口看）、新单高亮、全店今日、套餐在水吧果吧做的子项单、套餐卡写「含」和别的档口做到哪、送到哪张桌；
 * 出品的写（空格、F4、F5、子项单）见 barDeskSteps.ts。
 * 岗位：只有「厨房出品」的（出品部）不调要「餐饮点单」的接口：敲牌号、滴卡按看板在本地找他的单（叫号核对照样能做），
 * 不能点饮、看不了点菜单、不能起做等叫的；没有这个出品口退菜权限的 Del 直接说撤不了、不问。两样权限都没有的在外壳就跳走，不发请求。
 * 认刷卡（docs/FRONTLINE.md 第 6 节，共用部件 deskCard.ts）：制作屏上滴卡 = 敲了这个牌号回车（有做好待取的先问交没交给他：叫号核对；
 * 没有就给他点饮）；点饮时滴别的牌是换人；「挂到哪张手牌」「看谁的点菜单」里滴卡 = 答了这个牌号；同一张再滴「本次已刷」。
 *
 * 接口都是现成的，服务端一行没动：GET /api/kitchen（5 秒）、POST /api/kitchen/items/:id/(start|done|serve)（带看到的状态 from）、
 * POST /api/dining/items/flags（起做 = 把等叫关掉）、GET /api/dining/pickups、GET /api/kitchen 每一杯的取餐号（8.3.46）、
 * GET /api/dining/receipt（点菜单）、点饮与撤饮品的接口见那两个文件。出品的写没有操作编号，接不上「结果待确认」：
 * 照后厨出品新版，断网、超时时马上重新取一次，写清现在是什么样。下单走「结果待确认」（useFrontdeskOp）。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import type { CupLabelAlert, CupLabelStatus } from '@shared/cup-label-print';
import { servedTrackedFor, type DiningReceipt, type KitchenItem, type MenuDish } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { VOID_BLAME_LABELS } from '@shared/dining-v8115';
import { voidBlockedText, voidOutletsOf } from '@shared/frontdesk-v8117';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, isTypingTarget } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Kbd, Notice } from '../../components/ui';
import { PendingPanel } from '../frontdesk/pending';
import { useKitchenBoard, useServerNow } from '../dining/queries';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { AskPanel, useAsk } from './deskKit';
import { cardProblemForOrder, orderCardLookup } from './orderDeskCard';
import { createDigitHold } from './roomDeskModel';
import {
  ADVANCE_LABELS,
  advancedStatus,
  advancePlan,
  BAR_OUTLET_LABELS,
  BAR_OUTLETS,
  BAR_TABS,
  barParts,
  barStations,
  barTickets,
  CUP_STATE_LABELS,
  cupRows,
  finishPlan,
  isBarOutlet,
  nextStation,
  normTag,
  parsePickupNo,
  parseStationPref,
  partMatches,
  pickStation,
  pickupNosOf,
  STATE_LABELS,
  TAB_LABELS,
  TAB_OF,
  tabCards,
  ticketFresh,
  ticketLabel,
  ticketLate,
  ticketMatches,
  todayLine,
  type BarCard,
  type BarOutlet,
  type BarPart,
  type BarTab,
  type BarTicket,
  type StationPref,
} from './barDeskModel';
import { NEED_KITCHEN, useBarSteps } from './barDeskSteps';
import { useBarOrder, whoOf, type BarTarget, type Flag, type Placed } from './barDeskOrder';
import { usePickupBoard } from './barDeskQueries';
import { CupLabelCard, cupOpFor, sendCupOp, useCupPrintStatus, usePendingCupTickets } from './barCupLabels';
import { GuestDrinks, HintCard, PartDetail, PickupCallBoard, SideNote, TicketDetail, type BarRecent } from './barDeskSide';
import { RecentCard } from './kitchenDeskSide';
import { lineOfCup, useBarVoid, type VoidReq, type VoidWho } from './barDeskVoid';
import { CartPanel, MenuGrid, PartCard, PickPanel, ServedList, ServedRow, SheetView, sheetRows, StationChips, TicketCard, TicketGrid, type BarAct } from './barDeskViews';
import { autoFocusOn } from '../../lib/keysMode';
import { useSpeech } from '../../lib/speech';
import { sendPickupCall } from './pickupCallOps';

const SOON = '暂未开放';

/** 下单以后提示里的杯贴一句：自动出到哪台，或为什么不自动出（右栏「杯贴」同一套判断） */
function cupPlacedText(s: CupLabelStatus | null, selected: boolean): string {
  const f7 = selected ? '要重打选中这一单按 F7' : '要重打在制作栏里选中这一单按 F7';
  if (!s) return `杯贴见右栏「杯贴」，${f7}`;
  if (s.localMode || !s.printer) return `杯贴不自动出（见右栏「杯贴」），${f7}`;
  if (s.printer.problem || s.printer.status !== 'online') return `杯贴自动出到「${s.printer.name}」，那台现在打不了，恢复后补打（见右栏「杯贴」）`;
  return `杯贴自动出到「${s.printer.name}」，${f7}`;
}
const OUTLET_PREF = 'yuzu.frontline.bar.outlet';
/** 每个出品口看哪个档口（照旧版厨房屏只记在这台设备上；不用旧版的 yuzu.kitchen.station：后厨新版也读它） */
const STATION_PREF = 'yuzu.frontline.bar.station';
/** 两句就地问问的就是手牌号：滴卡 = 答了这个牌号（照新版点单页） */
const TAG_ASKS: readonly string[] = ['挂到哪张手牌', '看谁的点菜单'];
type Key = { key: string; name: string; soon?: boolean };
/** F8 点菜单：看的是谁的、只看没上的还是全部、光标在第几行 */
type Sheet = { title: string; who: VoidWho; target: BarTarget; receipt: DiningReceipt; all: boolean; cur: number };

const loadOutlet = (): BarOutlet => {
  try {
    const v = localStorage.getItem(OUTLET_PREF);
    return isBarOutlet(v) ? v : 'water';
  } catch {
    return 'water';
  }
};
const saveOutlet = (o: BarOutlet) => {
  try {
    localStorage.setItem(OUTLET_PREF, o);
  } catch {
    // 存不了就算了：下次打开回到水吧
  }
};
const loadStations = (): StationPref => {
  try {
    return parseStationPref(localStorage.getItem(STATION_PREF));
  } catch {
    return {};
  }
};
const saveStations = (v: StationPref) => {
  try {
    localStorage.setItem(STATION_PREF, JSON.stringify(v));
  } catch {
    // 存不了就算了：下次打开看全部档口
  }
};

/** 外壳：先按权限、餐饮开关拦（两样都没有的不发任何请求就跳走），过了才取数据 */
export function BarDeskPage() {
  const session = useSession();
  const can = useCan();
  // 侧栏的导航表里没有这一页，门店外壳不替它按权限拦，这里自己拦：照旧版取餐叫号，「厨房出品」或「餐饮点单」
  if (!(can('dining.kitchen') || can('dining.order'))) return <Navigate to="/crm" replace />;
  if (!session.dining) return <Notice tone="info" title="餐饮功能没有开启" className="m-6" />;
  return <BarDesk />;
}

function BarDesk() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  const canCook = can('dining.kitchen');
  /** 能点饮、能找客人（GET /api/dining/guest）、能看点菜单、能起做等叫的：「餐饮点单」 */
  const canOrder = can('dining.order');
  const canSee = canCook || canOrder;
  const boardQ = useKitchenBoard(5_000);
  const board = boardQ.data;
  const now = useServerNow(board?.serverTime, 15_000);
  const warn = board?.rules.warnMinutes ?? 15;
  const [pickBump, setPickBump] = useState(0);
  const pickups = usePickupBoard(canSee && !!session.dining, pickBump);
  const [cupBump, setCupBump] = useState(0);
  const cups = useCupPrintStatus(canSee && !!session.dining, pickBump + cupBump);
  const cupPending = usePendingCupTickets(session.staff.id);
  const missedCups = !!cups?.tickets.length;
  const cupCard = <CupLabelCard status={cups} onChanged={() => setCupBump((n) => n + 1)} />;

  const [outlet, setOutletState] = useState<BarOutlet>(loadOutlet);
  const [stationPref, setStationPref] = useState<StationPref>(loadStations);
  const [mode, setMode] = useState<'idle' | 'order'>('idle');
  // 旧地址 /crm/dining/pickup（门口大屏的书签）跳到 ?view=ready：一打开就是待取餐（水吧功能变更需求第 1 条）
  const [search] = useSearchParams();
  const [tab, setTab] = useState<BarTab>(() => {
    const v = search.get('view');
    return v && (BAR_TABS as readonly string[]).includes(v) ? (v as BarTab) : 'make';
  });
  /** 取餐叫号：这台电脑念一声「请 A004 号取餐」，每单叫了几次存在服务端（pickup_calls，店主 2026-12-17） */
  const speech = useSpeech();
  const [selKey, setSelKey] = useState<string | null>(null);
  const [text, setTextState] = useState('');
  const [recent, setRecent] = useState<BarRecent[]>([]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusyState] = useState(false);
  const busyRef = useRef(false);
  const setBusy = (b: boolean) => {
    busyRef.current = b;
    setBusyState(b);
  };

  const info = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const deny = (title: string, body?: string) => toast({ tone: 'error', title, body });
  const say = (r: Omit<BarRecent, 'id' | 'at'>) => setRecent((list) => [{ ...r, id: Date.now() + Math.random(), at: Date.now() }, ...list].slice(0, 6));
  const setOutlet = (o: BarOutlet) => {
    setOutletState(o);
    saveOutlet(o);
  };

  const onPlaced = (p: Placed) => {
    setMode('idle');
    const first = p.outlets.includes(outlet) ? outlet : (p.outlets[0] ?? outlet);
    setOutlet(first);
    setTab('make');
    if (p.orderNo) setSelKey(`${first}:${p.orderNo}`);
    const parts = p.outlets.map((x) => (x === 'water' ? (p.pickupNo ? `取餐号 ${pickupLabel(p.pickupNo)}` : '水吧') : '果吧（不发取餐号）'));
    say({
      tone: /没标上|没认出来/.test(p.marks) ? 'err' : 'ok',
      title: `已下单 ${p.who} · ${parts.join('，')} · ${p.cups} 杯 · ${formatYuan(p.amount)}`,
      sub: [p.who.startsWith('桌') ? '记在桌上，在桌台结账' : '挂在手牌上，最后在收银台一起结', p.outlets.includes('water') ? cupPlacedText(cups, !!p.orderNo) : '', '进了制作栏，空格开始做', p.marks]
        .filter(Boolean)
        .join('；'),
    });
  };
  const setText = (v: string) => {
    setTextState(v);
    ord.setHitCur(0);
  };
  const ord = useBarOrder({ kit, outlet, setOutlet, text, setText: (v) => setText(v), onPlaced });
  const voider = useBarVoid({
    kit,
    say,
    busy: () => busyRef.current,
    setBusy,
    rules: () => board?.rules ?? null,
    afterVoid: () => {
      if (sheet) void reloadSheet(sheet);
    },
  });

  // ───────────── 制作屏 ─────────────
  // 按档口看（照旧版厨房屏）：只筛制作屏上列的；取餐号、叫号核对、敲取餐号找单照旧看这个出品口的全部
  const stations = useMemo(() => (board ? barStations(board, outlet) : []), [board, outlet]);
  const station = pickStation(stationPref, outlet, stations);
  const tickets = useMemo(() => (board ? barTickets({ items: station === 'all' ? board.items : board.items.filter((k) => k.stationId === station) }, outlet) : []), [board, outlet, station]);
  const parts = useMemo(() => (board ? barParts(board, outlet, station) : []), [board, outlet, station]);
  const pickupNos = useMemo(() => pickupNosOf(board), [board]);
  const noOf = (t: BarTicket) => (t.outlet === 'water' ? pickupNos.get(t.orderNo) : null);
  // 子项单没有取餐号（套餐是餐厅的单，随套餐上）
  const labelOf = (t: BarCard) => (t.kind === 'part' ? `套餐 · ${t.where}` : ticketLabel(t, noOf(t)));
  const query = mode === 'idle' ? text.trim() : '';
  const shownOf = (tb: BarTab) => tabCards(tickets, parts, tb).filter((t) => (t.kind === 'part' ? partMatches(t, query) : ticketMatches(t, query, noOf(t))));
  const lists: Record<BarTab, BarCard[]> = { make: shownOf('make'), ready: shownOf('ready'), served: shownOf('served'), gone: shownOf('gone') };
  // 制作中、待取餐、已取、已撤各是一页（水吧功能变更需求第 3 条：制作中、待取餐不再并排）
  const cols: BarTab[] = [tab];
  const visible = cols.flatMap((c) => lists[c]);
  const sel = visible.find((t) => t.key === selKey) ?? lists[tab][0] ?? visible[0] ?? null;
  const selTab: BarTab = sel ? TAB_OF[sel.state] : tab;

  /** 选中别的档口的单（叫号核对、敲取餐号找到的）：换出品口，档口不对的换回全部 */
  const showTicket = (t: BarTicket) => {
    if (t.outlet !== outlet) setOutlet(t.outlet);
    const at = pickStation(stationPref, t.outlet, board ? barStations(board, t.outlet) : []);
    if (at !== 'all' && t.items.every((k) => k.stationId !== at)) setStation(t.outlet, 'all');
  };
  const setStation = (o: BarOutlet, v: number | 'all') => {
    const next = { ...stationPref };
    if (v === 'all') delete next[o];
    else next[o] = v;
    setStationPref(next);
    saveStations(next);
  };
  /** F3 换档口（照旧版厨房屏的档口）：全部 → 一个一个 → 全部；只有一个档口的不用换 */
  const turnStation = (to?: number | 'all') => {
    if (stations.length < 2) return info(`${BAR_OUTLET_LABELS[outlet]}只有${stations.length ? `「${stations[0]!.name}」一个` : '一个'}档口，不用换`);
    const v = to ?? nextStation(station, stations);
    setStation(outlet, v);
    setSelKey(null);
    info(v === 'all' ? `制作屏列${BAR_OUTLET_LABELS[outlet]}全部档口` : `制作屏只列「${stations.find((x) => x.id === v)?.name ?? ''}」档口`, '再按 F3 换下一个');
  };

  const turnOutlet = () => {
    if (kit.ask) return info('先完成右下这一步，或按 Esc 返回');
    if (ord.picking) return info(`先选完「${ord.picking.dish.name}」的规格`, 'Enter 加入，Esc 不加');
    const next = BAR_OUTLETS[(BAR_OUTLETS.indexOf(outlet) + 1) % BAR_OUTLETS.length]!;
    setOutlet(next);
    setSelKey(null);
    ord.setGroup('');
    if (mode === 'order') info(`换到${BAR_OUTLET_LABELS[next]}`, `菜单只列${BAR_OUTLET_LABELS[next]}的，单里已点的都留着`);
    else if (next === 'fruit') info('制作屏换到果吧', '果吧不发取餐号、不打杯贴，做好了送到客人那里');
  };
  const turnTab = (delta: number) => {
    const i = BAR_TABS.indexOf(selTab);
    const next = BAR_TABS[(i + delta + BAR_TABS.length) % BAR_TABS.length]!;
    setTab(next);
    setSelKey(lists[next][0]?.key ?? null);
  };
  const moveSel = (delta: number) => {
    const list = lists[selTab];
    if (!list.length) return;
    const i = Math.max(
      0,
      list.findIndex((t) => t.key === sel?.key),
    );
    setSelKey(list[(i + delta + list.length) % list.length]!.key);
  };

  const blocked = () => {
    if (busyRef.current) {
      info('上一笔正在提交', '等它回来再按');
      return true;
    }
    return false;
  };
  const steps = useBarSteps({
    kit,
    canCook,
    trackServed: () => board?.rules.trackServed ?? true,
    blocked,
    setBusy,
    say,
    info,
    deny,
    labelOf,
    landed: (key, tb) => {
      setPickBump((n) => n + 1);
      setTab(tb);
      setSelKey(key);
    },
  });

  /**
   * 空格推进一步（照原型 bAdvance）：待制作 → 开始做，制作中 → 做好了，待取餐 → 已取餐。标了等叫的先问起不起做。
   * want = 'done' 是 F5 直接做好（照旧版「待做」栏的「出餐」）：待制作的跳过开始做
   */
  const advance = async (c: BarCard | null, want?: 'done') => {
    if (!c) return info(text.trim() ? `没有对得上「${text.trim()}」的单` : `${TAB_LABELS[tab]}这一栏没有单`);
    if (c.kind === 'part') return steps.partStep(c, want);
    const t = c;
    if (blocked()) return;
    const label = labelOf(t);
    let plan = want ? finishPlan(t) : advancePlan(t);
    // 没等叫的几杯已经做好的（serve）：能起做的照样问（起做等叫的，或只取做好的）；不能起做的直接取（Codex 审查 8ad0089 修后自查）
    const serving = 'action' in plan && plan.action === 'serve';
    if (t.state === 'queued' && t.held.length && (!serving || canOrder)) {
      const free = 'cups' in plan ? plan.cups.length : 0;
      const unit = t.outlet === 'fruit' ? '份' : '杯';
      // 起做 = 把等叫关掉（POST /api/dining/items/flags 要「餐饮点单」）：只有厨房出品的照旧版厨房屏，等点单的同事起做
      if (!canOrder && !free) return info(`${label} 标了等叫，客人叫了再做`, '等叫要点单的同事在点单页或这里起做');
      const v = await kit.askFor({
        title: `${label} 有 ${t.held.length} ${unit}标了等叫`,
        prompt: canOrder ? '点单时按了 F2 等叫：客人叫了再做。现在起做吗？' : '点单时按了 F2 等叫：客人叫了再做。等叫要点单的同事在点单页或这里起做',
        options: [
          ...(canOrder ? [{ label: '起做（取消等叫）', sub: t.held.map((k) => k.name).join('、'), value: 'all' }] : []),
          ...(free ? [{ label: serving ? '只取没等叫的' : want ? '只做好没等叫的' : '只做没等叫的', sub: serving ? `${free} ${unit}做好了，客人取走` : `${free} ${unit}`, value: 'free' }] : []),
          { label: '先不做', sub: '等客人叫', value: 'wait' },
        ],
      });
      if (v === null || v === 'wait') return info(`${label} 还在等叫`);
      if (v === 'all') {
        if (blocked()) return;
        setBusy(true);
        try {
          await api.post('/api/dining/items/flags', { ids: t.held.map((k) => k.id), hold: false });
          say({ tone: 'ok', title: `${label} 取消等叫，起做`, sub: t.held.map((k) => k.name).join('、') });
        } catch (e) {
          setBusy(false);
          return deny(`${label} 没起做`, errorMessage(e));
        }
        setBusy(false);
        plan = { action: want ?? 'start', cups: t.live.filter((k) => k.status === 'queued' || (want && k.status === 'cooking')) };
      }
    }
    if ('reason' in plan) return info(`${label} ${plan.reason}`);
    const { action, cups } = plan;
    if (action !== 'serve' && !canCook) return deny(NEED_KITCHEN, '你能看、能点「已取餐」；开始做、做好了由吧台员在这块屏上按');
    if (!cups.length) return info(`${label} 没有能推的`);
    if (blocked()) return;
    const what = ADVANCE_LABELS[action];
    const ok = await steps.run(
      cups.map((k) => ({ url: `/api/kitchen/items/${k.id}/${action}`, body: { from: k.status }, kind: 'item', id: k.id, reached: (n) => advancedStatus[action].includes(n.status) })),
      { label, what, again: want ? ' F5' : '空格', unit: '杯' },
    );
    if (!ok) return;
    setPickBump((n) => n + 1);
    // 送到哪：卡上写的给谁，加上小程序扫的桌码、送达房号（照旧版出品单）
    const where = [t.where, t.deliver].filter(Boolean).join(' · ');
    const sub =
      action === 'start'
        ? `${where}；做好了再按空格`
        : action === 'done'
          ? t.outlet === 'water'
            ? `进了「待取餐」，叫号屏显示「请 ${label} 取餐」；在待取餐页按 F2 叫号，客人取走按空格（已取餐）`
            : `果吧不发取餐号：送到${t.deliver ? t.deliver.replace(/^送到?\s*/, '') : t.where}，送到了按空格`
          : `${where}；进「已取」`;
    say({ tone: 'ok', title: `${label} ${what}${action === 'done' && t.outlet === 'water' ? '，请取餐' : ''}`, sub });
    setSelKey(t.key);
  };

  /** Del 撤单（第 3、4 条 A）：几杯的先问撤哪一杯，对上账单明细再按状态问 */
  const voidTicket = async (t: BarCard | null) => {
    if (!t) return info('先选中一单', '↑↓ 选，或点一下');
    // 套餐里的一样不单独撤（旧版也没有）：在点菜单里撤套餐那一行
    if (t.kind === 'part') return info('套餐里的一样不单独撤', 'F8 在点菜单里撤套餐那一行');
    if (t.state === 'gone') return info(`${labelOf(t)} 已经撤了`);
    // 没有这个出品口退菜权限的先说撤不了，不问撤哪一杯（R-3）
    const cannot = voidBlockedText(t.outlet, voidOutletsOf(can));
    if (cannot) return deny(`${labelOf(t)} 你的岗位撤不了`, `${cannot}：请有这个出品口退菜权限的同事或店长来撤`);
    if (blocked()) return;
    let k: KitchenItem | undefined = t.live[0];
    if (t.live.length > 1) {
      const rows = cupRows(t).filter((r) => r.k.status !== 'cancelled');
      const v = await kit.askFor({
        title: `撤 ${labelOf(t)} 的哪一杯`,
        prompt: '一杯一杯撤，没选的照常做',
        options: rows.map((r) => ({ label: `${r.seq} ${r.k.name}`, sub: [r.k.note, CUP_STATE_LABELS[r.k.status]].filter(Boolean).join(' · '), value: String(r.k.id) })),
      });
      if (v === null) return;
      k = t.live.find((x) => String(x.id) === v);
    }
    if (!k) return;
    setBusy(true);
    let line: Awaited<ReturnType<typeof lineOfCup>> = null;
    try {
      line = await lineOfCup(k);
    } catch (e) {
      setBusy(false);
      return deny(`没对上「${k.name}」的账单明细`, errorMessage(e));
    }
    setBusy(false);
    if (!line) return deny(`没对上「${k.name}」的账单明细`, '按 F8 在点菜单里撤这一道');
    const who: VoidWho | null = k.tableSessionId
      ? { kind: 'table', sessionId: k.tableSessionId, name: k.tableName ?? '' }
      : k.visitId
        ? { kind: 'guest', visitId: k.visitId, tagCode: k.tagCode ?? '' }
        : null;
    if (!who) return deny(`「${k.name}」不知道是谁的`, '按 F8 在点菜单里撤');
    const req: VoidReq = {
      who,
      label: labelOf(t),
      billLineId: line.billLineId,
      name: k.name,
      quantity: k.quantity,
      amount: line.amount,
      status: k.status,
      outlet: k.outlet ?? null,
      withAddons: line.withAddons,
      kitchenId: k.id,
    };
    await voider.start(req);
  };

  // ───────────── F8 点菜单 ─────────────
  const loadReceipt = (t: BarTarget) => api.get<DiningReceipt>(`/api/dining/receipt?${t.kind === 'table' ? `session=${t.sessionId}` : `visit=${t.g.visitId}`}`);
  const reloadSheet = async (s: Sheet) => {
    try {
      const receipt = await loadReceipt(s.target);
      setSheet((cur) => (cur && cur.title === s.title ? { ...cur, receipt, cur: Math.min(cur.cur, Math.max(0, sheetRows(receipt, cur.all).length - 1)) } : cur));
    } catch {
      // 取不到等下一次（关了再开）
    }
  };
  /** 看谁的点菜单的那一问是滴卡答的：答的这个牌号只按手牌找 */
  const viaCard = useRef<string | null>(null);
  const openSheet = async () => {
    if (sheet) return setSheet(null);
    // 找客人、点菜单都要「餐饮点单」（有「前台结账」的岗位都有它）：只有厨房出品的不发请求
    if (!canOrder) return deny('你的岗位看不了点菜单', '点菜单要「餐饮点单」权限；这一单的饮品看右栏「选中这一单」');
    let t = mode === 'order' ? ord.target : null;
    if (!t) {
      const fb = sel?.tagCode ?? sel?.tableName ?? '';
      const raw = await kit.askFor({
        title: '看谁的点菜单',
        prompt: `感应手牌，或敲手牌号、桌号再回车${fb ? `；空着回车 = 选中这一单的${sel?.where}` : ''}`,
        placeholder: '手牌号 / 桌号',
        ...(fb ? { fallback: fb } : {}),
      });
      if (!raw) return;
      const card = viaCard.current === raw.trim().toUpperCase();
      viaCard.current = null;
      t = await ord.find(raw, card);
      if (!t) return;
    }
    try {
      const receipt = await loadReceipt(t);
      const who: VoidWho = t.kind === 'table' ? { kind: 'table', sessionId: t.sessionId, name: t.name } : { kind: 'guest', visitId: t.g.visitId, tagCode: t.g.tagCode };
      const pend = sheetRows(receipt, false).length;
      setSheet({ title: whoOf(t), who, target: t, receipt, all: pend === 0, cur: 0 });
      if (!pend) info(`${whoOf(t)} 的都上齐了，没有没上的`, '列的是全部');
    } catch (e) {
      deny('点菜单没取到', errorMessage(e));
    }
  };
  const sheetVoid = async () => {
    if (!sheet) return;
    const row = sheetRows(sheet.receipt, sheet.all)[sheet.cur];
    if (!row) return info('点菜单里没有能撤的');
    const { o, line } = row;
    if (line.state === 'voided') return info(`「${line.name}」已经退了`);
    if (sheet.receipt.closed) return info('这一单已经结账了', '结了账的在收银台「结账记录」里处理');
    const status = line.kitchenStatus ?? (line.state === 'served' ? 'served' : 'queued');
    await voider.start({
      who: sheet.who,
      label: o.pickup ? pickupLabel(o.pickup.no) : `第 ${o.seq} 次点的`,
      billLineId: line.billLineId,
      name: line.name,
      quantity: line.quantity,
      amount: line.amount,
      status,
      outlet: line.outlet,
      // 点菜单上撤一杯：挂在它上面、还没退的小料一起退（同制作屏，Codex 审查 849d2e8）；点的是小料那一行时它下面没有小料，服务端不多退
      withAddons: true,
      kitchenId: null,
    });
  };

  // ───────────── 找人：叫号核对，或开始点饮 ─────────────
  /**
   * 制作屏上敲牌号（桌号、房号）回车或滴卡：这位客人有做好待取的单，先问交没交给他（叫号核对）；没有就开始给他点饮。
   * viaCard：滴卡来的，只按手牌找
   */
  const guestFlow = async (raw: string, card: boolean) => {
    if (!canOrder) return localGuestFlow(raw);
    const t = await ord.find(raw, card);
    if (!t) return false;
    setText('');
    const mine = (x: BarTicket) => (t.kind === 'guest' ? x.visitId === t.g.visitId : x.tableSessionId === t.sessionId);
    const all = board ? BAR_OUTLETS.flatMap((o) => barTickets(board, o)) : [];
    const ready = all.filter((x) => mine(x) && x.state === 'done');
    if (ready.length) {
      const v = await kit.askFor({
        title: `${whoOf(t)} · 叫号核对`,
        prompt: `有 ${ready.length} 单做好了待取：交给客人就选那一单（记已取）`,
        options: [
          ...ready.slice(0, 6).map((x) => ({ label: `交给客人：${labelOf(x)}`, sub: x.live.map((k) => k.name).join('、'), value: `give:${x.key}` })),
          { label: '给他点饮', sub: '开始点', value: 'order' },
          { label: '只看他的单', sub: '制作屏只列他的', value: 'look' },
        ],
      });
      if (v === null) return true;
      if (v.startsWith('give:')) {
        const x = ready.find((r) => `give:${r.key}` === v);
        if (x) {
          showTicket(x);
          setTab('ready');
          setSelKey(x.key);
          await advance(x);
        }
        return true;
      }
      if (v === 'look') {
        setText(t.kind === 'guest' ? t.g.tagCode : t.name);
        return true;
      }
    }
    if (!ord.allowed.length) {
      setText(t.kind === 'guest' ? t.g.tagCode : t.name);
      info('你的岗位不能在水吧、果吧下单', '制作屏只列他的单');
      return true;
    }
    if (await ord.switchTo(t)) {
      setMode('order');
      ord.setGroup('');
      if (!ord.allowed.includes(outlet)) setOutlet(ord.allowed[0]!);
    }
    return true;
  };

  /**
   * 只有「厨房出品」的岗位（找客人的接口要「餐饮点单」）：按看板里的手牌号、桌号在本地找他的单。有做好待取的照样叫号核对
   * （已取餐只要「厨房出品」），没有就筛出他的单；都提示不能在水吧、果吧下单
   */
  const localGuestFlow = async (raw: string) => {
    const code = normTag(raw);
    const all = board ? BAR_OUTLETS.flatMap((o) => barTickets(board, o)) : [];
    const mine = all.filter((x) => x.state !== 'gone' && [x.tagCode, x.tableName].some((c) => !!c && normTag(c) === code));
    if (!mine.length) {
      deny(`${code} 在吧台没有单`, '你的岗位不能在水吧、果吧下单：给他点饮请点单的同事来');
      return false;
    }
    setText('');
    const who = mine[0]!.where;
    const ready = mine.filter((x) => x.state === 'done');
    if (ready.length) {
      const v = await kit.askFor({
        title: `${who} · 叫号核对`,
        prompt: `有 ${ready.length} 单做好了待取：交给客人就选那一单（记已取）`,
        options: [
          ...ready.slice(0, 6).map((x) => ({ label: `交给客人：${labelOf(x)}`, sub: x.live.map((k) => k.name).join('、'), value: `give:${x.key}` })),
          { label: '只看他的单', sub: '制作屏只列他的', value: 'look' },
        ],
      });
      if (v === null) return true;
      const x = ready.find((r) => `give:${r.key}` === v);
      if (x) {
        showTicket(x);
        setTab('ready');
        setSelKey(x.key);
        await advance(x);
        return true;
      }
    }
    if (!mine.some((x) => x.outlet === outlet)) setOutlet(mine[0]!.outlet);
    setText(code);
    info('你的岗位不能在水吧、果吧下单', `制作屏只列${who}的单；给他点饮请点单的同事来`);
    return true;
  };

  // ───────────── F2 取餐叫号（水吧功能变更需求第 1 条：叫号收进待取餐；店主 2026-12-17：叫号次数存下来） ─────────────
  /** A004 念成「A 零零四」：数字一个一个念，不念成「四」 */
  const spoken = (label: string) => label.replace(/\d/g, (d) => '零一二三四五六七八九'[Number(d)]!);
  /** 这张取餐号叫过几次（服务端 pickup_calls 的行数，随看板来） */
  const callsOf = (c: BarCard) => (c.kind === 'ticket' ? Math.max(0, ...c.items.map((k) => k.pickupCalls ?? 0)) : 0);
  /** 正在记的那几单：同一单上一次还没回来不再发（服务端按操作编号兜底，这里只是不连发） */
  const calling = useRef(new Set<string>());
  /**
   * 叫号：这台电脑马上念一声，同时记一次（带操作编号，结果待确认照催菜：没收到结果原样重提一次，还不确定留在本机，下次叫这一单原样重提）。
   * 不弹窗、不自动重复（做好了不自动叫，免得和叫号屏重复提醒）
   */
  const callNo = async (c: BarCard | null) => {
    if (c?.kind === 'part') return info('套餐里的一样不叫号', '随套餐上');
    if (c?.outlet === 'fruit') return info('果吧的单不发取餐号，不用叫号', '做好了送到客人那里，送到了按空格');
    if (!c || c.state !== 'done') return info('做好了（待取餐）才能叫号', '在「待取餐」页选中一单再按 F2');
    if (!noOf(c)) return info(`${labelOf(c)} 没有取餐号，不用叫号`, '桌台的单做好了直接送过去');
    const label = labelOf(c);
    if (speech.supported) speech.speak(`请 ${spoken(label)} 号取餐`, 1);
    setSelKey(c.key);
    const voice = speech.supported ? `念了一声「请 ${label} 号取餐」${speech.blocked ? '（没出声的先点一下页面再按）' : ''}` : '这台浏览器不能朗读，请直接喊一声';
    if (calling.current.has(c.key)) return say({ tone: 'wait', title: `叫号 ${label}`, sub: `${voice}；上一次叫号还在记，这一次不另记` });
    calling.current.add(c.key);
    try {
      const r = await sendPickupCall(c.orderNo, session.staff.id);
      say({ tone: 'ok', title: `叫号 ${label}（第 ${r.calls} 次）`, sub: `${voice}；客人取走按空格（已取餐）` });
    } catch (e) {
      const uncertain = e instanceof UncertainError;
      say({
        tone: uncertain ? 'wait' : 'err',
        title: `叫号 ${label}：${uncertain ? '次数没确认记上' : '次数没记上'}`,
        sub: `${voice}；${uncertain ? '下次再叫这一单会原样重提这一次，不会多记' : errorMessage(e)}`,
      });
    } finally {
      calling.current.delete(c.key);
      void boardQ.refetch();
    }
  };

  /** F7：选中的这一单在右栏「没打出来」里的，补打到标签机（同右栏「补打」）；别的重打这一单（现成的打印页，同右栏「打这一单杯贴」） */
  const printLabels = (t: BarCard | null) => {
    if (!t) return info('先选中水吧的一单再按 F7', '↑↓ 选单，或点一下');
    if (t.kind === 'part') return info('子项单不打杯贴', '套餐是餐厅的单，随套餐上');
    if (t.outlet === 'fruit') return info('果吧的单不打杯贴');
    if (t.state === 'gone') return info(`${labelOf(t)} 已经撤了，不打杯贴`);
    const missed = cups?.tickets.find((x) => x.orderNo === t.orderNo);
    if (missed) return void reprintMissed(t, missed);
    const w = window.open(`/print/cup-labels/${encodeURIComponent(t.orderNo)}?auto=1`, '_blank', 'popup,width=420,height=760');
    if (!w) return deny('打印窗口被浏览器拦下了', '请在地址栏右侧允许本站弹出窗口，再按一次 F7');
    say({ tone: 'ok', title: `打 ${labelOf(t)} 的杯贴`, sub: '开了现成的打印页（浏览器打印）；下单自动出没打出来的，在右栏「杯贴」里补打' });
  };

  /** 补打没打出来的那张（带操作编号、走「结果待确认」；没收到结果的只能在右栏原样重提） */
  const reprintMissed = async (t: BarCard, missed: CupLabelAlert) => {
    if (cupPending.has(missed.ticketId)) return deny(`${labelOf(t)} 的杯贴上次补打没收到结果`, '在右栏「杯贴」里点「原样重提」核对，不会多打');
    try {
      await sendCupOp(cupOpFor(missed, 'reprint', session.staff.id));
      say({ tone: 'ok', title: `补打 ${labelOf(t)} 的杯贴（${missed.cups} 张）`, sub: cups?.printer ? `打到「${cups.printer.name}」` : '打到上一次那台标签机' });
    } catch (e) {
      const uncertain = e instanceof UncertainError;
      say({
        tone: uncertain ? 'wait' : 'err',
        title: `补打 ${labelOf(t)} 的杯贴${uncertain ? '没收到结果' : '没成'}`,
        sub: uncertain ? '记录留在本机：在右栏「杯贴」里原样重提，不会多打' : errorMessage(e),
      });
    } finally {
      setCupBump((n) => n + 1);
    }
  };

  // ───────────── 回车、F 键 ─────────────
  const idleEnter = async () => {
    const q = text.trim();
    if (!q) return sel ? info(`选中 ${labelOf(sel)}（${STATE_LABELS[sel.state]}）`, '空格下一步、Del 撤单、F8 点菜单；要点饮先感应手牌') : info('感应手牌开始点饮', '或敲手牌号、桌号回车');
    const n = parsePickupNo(q);
    const byNo = n !== null ? BAR_OUTLETS.flatMap((o) => (board ? barTickets(board, o) : [])).find((t) => t.outlet === 'water' && pickupNos.get(t.orderNo) === n) : undefined;
    if (byNo) {
      setText('');
      showTicket(byNo);
      setTab(TAB_OF[byNo.state]);
      setSelKey(byNo.key);
      return info(`${labelOf(byNo)}：${STATE_LABELS[byNo.state]}`, byNo.state === 'done' ? '客人来取了按空格（已取餐）' : byNo.where);
    }
    if (ord.asCode) return void guestFlow(q, false);
    const d = ord.hits[0];
    if (!d) return info(`没有对得上「${q}」的单或饮品`, '先感应手牌（或敲手牌号、桌号）开始点饮；Esc 清空');
    if (!ord.allowed.length) return deny('你的岗位不能在水吧、果吧下单');
    const want = ord.qty;
    setText('');
    const raw = await kit.askFor({ title: '挂到哪张手牌', prompt: `给谁点「${d.name}」${want > 1 ? ` ×${want}` : ''}？感应手牌，或敲手牌号、桌号回车`, placeholder: '手牌号 / 桌号' });
    if (!raw) return;
    const card = viaCard.current === raw.trim().toUpperCase();
    viaCard.current = null;
    const t = await ord.find(raw, card);
    if (!t) return;
    if (!(await ord.switchTo(t))) return;
    setMode('order');
    await ord.add(d, want, t);
  };
  const orderEnter = async () => {
    const q = text.trim();
    if (!q) return ord.submit();
    if (ord.asCode) {
      const next = await ord.find(q);
      if (next) await ord.switchTo(next);
      return;
    }
    const d = ord.hit;
    if (d) return ord.add(d, ord.qty);
    info(`没有找到「${q}」`, '敲饮品名首字母（bqcz），要几杯写 bqcz 2；Esc 清空');
  };
  const addDish = (d: MenuDish) => void ord.add(d, 1);

  const idleKeys: Key[] = [
    { key: '空格', name: '下一步' },
    { key: 'F2', name: '叫号' },
    { key: 'F3', name: '换档口' },
    { key: 'F4', name: '撤回一步' },
    { key: 'F5', name: '直接做好' },
    { key: 'Del', name: '撤单' },
    { key: 'F7', name: '打杯贴' },
    { key: 'F8', name: '点菜单' },
    { key: 'Tab', name: '水吧 / 果吧' },
  ];
  const orderKeys: Key[] = [
    { key: 'Enter', name: '下单' },
    { key: 'F2', name: '等叫' },
    { key: 'F3', name: '加急' },
    { key: 'F4', name: '打包' },
    { key: 'F5', name: '口味备注' },
    { key: 'F6', name: '临时项目', soon: true },
    { key: 'F7', name: '整单等叫' },
    { key: 'F8', name: '点菜单' },
    { key: 'F9', name: '整单备注' },
    { key: 'Tab', name: '换出品口' },
    { key: 'Esc', name: '取消点单' },
  ];
  const keyList = mode === 'order' ? orderKeys : idleKeys;
  const keyHelp = () => keyList.map((k) => `${k.key} ${k.name}${k.soon ? `（${SOON}）` : ''}`).join('、');
  const fkey = (k: string) => {
    if (k === 'F8') return void openSheet();
    if (sheet) return info('点菜单开着', '先按 Esc 关掉点菜单');
    if (mode === 'order') {
      const flagOf: Record<string, Flag> = { F2: 'hold', F3: 'urgent', F4: 'takeaway' };
      if (flagOf[k]) return ord.flag(flagOf[k]);
      if (k === 'F5') return void ord.lineNote();
      if (k === 'F6') return info(`临时项目${SOON}`, '菜单里没有的先在点单页、收银台加');
      if (k === 'F7') return ord.holdAll();
      if (k === 'F9') return void ord.wholeNote();
      return info(`${k} 在点饮时没有用`, keyHelp());
    }
    if (k === 'F3') return turnStation();
    if (k === 'F4') return void steps.undo(sel);
    if (k === 'F5') return void advance(sel, 'done');
    if (k === 'F2') return void callNo(sel);
    if (k === 'F7') return printLabels(sel);
    if (k === 'F6') return info(`临时项目${SOON}`, '先感应手牌开始点饮');
    info(`${k} 在这一页没有用`, keyHelp());
  };
  const runKey = (k: string) => {
    if (k === 'Tab') return turnOutlet();
    if (k === '空格') return void advance(sel);
    if (k === 'Del') return void voidTicket(sel);
    if (k === 'Enter') return void (mode === 'order' ? orderEnter() : idleEnter());
    if (k === 'Esc') return escape();
    fkey(k);
  };
  /** Esc 一层层退：问句（AskPanel 自己收）→ 选规格面板 → 点菜单 → 框里的字 → 点饮的单（两次清空）→ 回制作屏 */
  const escape = () => {
    if (ord.picking) return ord.pickCancel();
    if (sheet) return setSheet(null);
    if (mode === 'order') {
      if (ord.op.locked || ord.submitting()) return info('这一单还在提交或「结果待确认」', '先在右栏处理');
      const m = ord.escape();
      if (m) info(m);
      if (!text && (!ord.cart.length || ord.armed)) setMode('idle');
      return;
    }
    if (text) setText('');
  };

  // ───────────── 认刷卡（需求方 2026-12-01） ─────────────
  /** 就地问一句有选项时按的单个数字先等一下（照休闲娱乐 createDigitHold）：读卡器打的头一个字不能把选项按下去 */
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
  const tagAsk = !!kit.ask && TAG_ASKS.includes(kit.ask.title);
  const onReader = (m: CardMessage) => {
    toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  };
  const swipe = useDeskCardSwipe<{ text: string; askText: string }>({
    active: canSee && !!session.dining && !!board && !voider.auth,
    paused:
      busy || ord.op.busy
        ? '正在提交：刷卡没有读，等它回来再刷'
        : ord.finding
          ? '正在找客人：刷卡没有读，稍等再刷'
          : kit.ask && !tagAsk
            ? `正在「${kit.ask.title}」，刷卡没有读；先回车或 Esc 结束这一步`
            : ord.picking
              ? `正在选「${ord.picking.dish.name}」的规格：刷卡没有读；选完或按 Esc 以后再刷`
              : sheet
                ? '点菜单开着：刷卡没有读；按 Esc 关掉再刷'
                : null,
    lookup: orderCardLookup(can),
    opKey: mode === 'order' && ord.target ? (ord.target.kind === 'guest' ? `v${ord.target.g.visitId}` : `t${ord.target.sessionId}`) : `idle:${outlet}`,
    // 同一次：点饮时点给的就是这张牌；制作屏上正筛着这张牌
    isDuplicate: (c) => !tagAsk && (mode === 'order' ? ord.target?.kind === 'guest' && ord.target.g.tagCode.toUpperCase() === c : normTag(text) === c),
    check: cardProblemForOrder,
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      digitHold.cancel();
      digitHeld.current = null;
      setText(x.text);
      if (kit.ask && kit.text !== x.askText && !/^[1-9]$/.test(x.askText)) kit.onInput(x.askText);
    },
    onTag: async (hit) => {
      if (tagAsk) {
        viaCard.current = hit.code;
        kit.done(hit.code);
        return true;
      }
      if (mode === 'order') {
        const next = await ord.find(hit.code, true);
        if (!next) return false;
        void Promise.resolve(ord.switchTo(next, true)).then((ok) => {
          if (!ok) swipe.forget(hit.code);
        });
        return true;
      }
      // 不等就地问句答完（叫号核对问着的时候再滴卡是 paused）；没找到客人的，从「本次已刷」里拿掉
      void guestFlow(hit.code, true).then((found) => {
        if (!found) swipe.forget(hit.code);
      });
      return true;
    },
    onMessage: onReader,
  });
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
  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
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

  // 全页按键（照 demo）：直接敲字进输入框；F 键；Esc 一层层退；Tab 换水吧 / 果吧；制作屏 ← → 换栏、↑↓ 选单、空格推进、Delete 撤单
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask || ord.picking) return info('先完成右下这一步，或按 Esc 返回');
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
      // Tab 一律拦下，焦点不离开输入框（读卡器的回车才不会落到按钮上）
      if (e.key === 'Tab' && plain) {
        e.preventDefault();
        inputRef.current?.focus();
        if (sheet && !kit.ask) return setSheet({ ...sheet, all: !sheet.all, cur: 0 });
        return turnOutlet();
      }
      if (kit.onWindowKey(e)) return;
      if (!plain) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      // 选规格面板：数字键选，← → ↑ ↓ 换组，Enter 下一组 / 加入，Esc 不加，Backspace 清掉这一组
      if (ord.picking) {
        if (e.key.length === 1 || ['Enter', 'Escape', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) e.preventDefault();
        if (/^[1-9]$/.test(e.key)) ord.pickOpt(Number(e.key) - 1);
        else if (e.key === 'Enter') ord.pickNext();
        else if (e.key === 'Escape') ord.pickCancel();
        else if (e.key === 'Backspace') ord.pickClear();
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ord.pickMove(-1);
        else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') ord.pickMove(1);
        else if (e.key === 'Delete') info(`先选完「${ord.picking.dish.name}」的规格`, 'Enter 加入，Esc 不加');
        return;
      }
      // F8 点菜单：↑↓ 选，Enter / Delete 撤这一道，Esc 关
      if (sheet) {
        e.preventDefault();
        const n = sheetRows(sheet.receipt, sheet.all).length;
        if (e.key === 'Escape') setSheet(null);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setSheet({ ...sheet, cur: Math.max(0, Math.min(n - 1, sheet.cur + (e.key === 'ArrowDown' ? 1 : -1))) });
        else if (e.key === 'Enter' || e.key === 'Delete') void sheetVoid();
        return;
      }
      const empty = !text;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (busyRef.current) return info('上一笔正在提交', '等它回来再按');
        return void (mode === 'order' ? orderEnter() : idleEnter());
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        return escape();
      }
      if (mode === 'order') {
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && empty) {
          e.preventDefault();
          return ord.turnGroup(e.key === 'ArrowRight' ? 1 : -1);
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const d = e.key === 'ArrowDown' ? 1 : -1;
          if (ord.searching) return ord.setHitCur((c) => Math.max(0, Math.min(ord.hits.length - 1, c + d)));
          return ord.setCur((c) => Math.max(0, Math.min(ord.cart.length - 1, c + d)));
        }
        if (empty && (e.key === '+' || e.key === '=')) {
          e.preventDefault();
          return ord.bump(1);
        }
        if (empty && e.key === '-') {
          e.preventDefault();
          return ord.bump(-1);
        }
        if (empty && e.key === 'Delete') {
          e.preventDefault();
          return ord.remove();
        }
      } else {
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && empty) {
          e.preventDefault();
          return turnTab(e.key === 'ArrowRight' ? 1 : -1);
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          return moveSel(e.key === 'ArrowDown' ? 1 : -1);
        }
        if (e.key === ' ' && empty) {
          e.preventDefault();
          return void advance(sel);
        }
        if (e.key === 'Delete' && empty) {
          e.preventDefault();
          return void voidTicket(sel);
        }
      }
      if (e.key.length === 1 && e.target !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        setText((text + e.key).slice(0, 30));
        setSelKey(null);
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText(text.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    if (sel && mode === 'idle') document.querySelector(`[data-sel-key="${CSS.escape(sel.key)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.key, mode]);

  if (boardQ.isError && !board) return <LoadFailed title="吧台的单没取到" onRetry={() => void boardQ.refetch()} />;

  // ───────────── 画 ─────────────
  const trackServed = board?.rules.trackServed ?? true;
  const undoAct = (c: BarCard, off: string | false): BarAct => ({ key: 'F4', name: '撤回一步', run: () => void steps.undo(c), off });
  const finishAct = (c: BarCard, off: string | false): BarAct => ({ key: 'F5', name: '直接做好', run: () => void advance(c, 'done'), off });
  /** 子项单（只给「厨房出品」）：待做 → 开始做 / 直接做好，制作中 → 做好了 / 撤回，做好了 → 撤回（上菜在套餐那一张上点） */
  const partActs = (x: BarPart): BarAct[] => {
    const off = canCook ? false : NEED_KITCHEN;
    const held = x.p.hold ? '这份套餐在等叫' : false;
    if (x.p.status === 'done') return [undoAct(x, off)];
    if (x.p.status === 'cooking') return [undoAct(x, off), { key: '空格', name: '做好了', main: true, run: () => void advance(x), off: off || held }];
    return [finishAct(x, off || held), { key: '空格', name: '开始做', main: true, run: () => void advance(x), off: off || held }];
  };
  const cardActs = (c: BarCard): BarAct[] => {
    if (c.kind === 'part') return partActs(c);
    const t = c;
    const plan = advancePlan(t);
    const acts: BarAct[] = [];
    if (t.state === 'done' && t.outlet === 'water') acts.push({ key: 'F2', name: callsOf(t) ? `再叫号（叫过 ${callsOf(t)} 次）` : '叫号', run: () => void callNo(t) });
    if (t.state !== 'gone') acts.push({ key: 'Del', name: '撤单', run: () => void voidTicket(t), off: voidBlockedText(t.outlet, voidOutletsOf(can)) ?? false });
    // F4 撤回一步：在做、做好了的要「厨房出品」；已取的（后台要划菜时，水吧果吧一直算）谁都能撤回
    if (t.state === 'cooking' || t.state === 'done' || (t.state === 'served' && servedTrackedFor(t.outlet, trackServed)))
      acts.push(undoAct(t, t.state !== 'served' && !canCook ? '撤回开始做、做好了要「厨房出品」权限' : false));
    if (t.state === 'queued' && 'action' in plan && plan.action === 'start') acts.push(finishAct(t, canCook ? false : NEED_KITCHEN));
    if ('action' in plan || t.held.length)
      acts.push({
        key: '空格',
        name: 'action' in plan ? ADVANCE_LABELS[plan.action] : '起做',
        main: true,
        run: () => void advance(t),
        off: 'action' in plan ? (plan.action !== 'serve' && !canCook ? NEED_KITCHEN : false) : canOrder ? false : '等叫要点单的同事起做',
      });
    return acts;
  };
  const sideActs = (t: BarCard): BarAct[] => [
    ...cardActs(t).reverse(),
    ...(t.kind === 'ticket' && t.outlet === 'water' && t.state !== 'gone' ? [{ key: 'F7', name: '打杯贴', run: () => printLabels(t) }] : []),
    { key: 'F8', name: '点菜单', run: () => void openSheet(), off: canOrder ? false : '点菜单要「餐饮点单」权限' },
  ];
  const cartActs: BarAct[] = [
    { key: 'F2', name: '等叫', run: () => ord.flag('hold') },
    { key: 'F3', name: '加急', run: () => ord.flag('urgent') },
    { key: 'F4', name: '打包', run: () => ord.flag('takeaway') },
    { key: 'F5', name: '口味备注', run: () => void ord.lineNote() },
    { key: '+', name: '加一份', run: () => ord.bump(1) },
    { key: '−', name: '减一份', run: () => ord.bump(-1) },
    { key: 'Del', name: '去掉', run: () => ord.remove() },
  ];
  const count = (tb: BarTab) => tabCards(tickets, parts, tb).length;
  const late = (t: BarCard) => ticketLate(t, now, warn);
  const guestList =
    mode === 'order' && ord.target && board
      ? BAR_OUTLETS.flatMap((o) => barTickets(board, o)).filter(
          (x) =>
            (x.state === 'queued' || x.state === 'cooking' || x.state === 'done') && (ord.target!.kind === 'guest' ? x.visitId === ord.target!.g.visitId : x.tableSessionId === ord.target!.sessionId),
        )
      : [];
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车')
    : ord.picking
      ? '数字键选 · Enter 下一组，最后一组 Enter 加入 · Esc 不加'
      : sheet
        ? '↑↓ 选 · Enter 撤这一道 · Tab 没上的 / 全部 · Esc 关'
        : mode === 'order'
          ? '输首字母找饮品（bqcz），要几杯写 bqcz 2；空着回车下单；输别的手牌是换人'
          : canOrder
            ? '感应手牌开始点饮（A8061）；敲取餐号找单；↑↓ 选单，空格推进'
            : '感应手牌或敲手牌号找他的单；敲取餐号找单；↑↓ 选单，空格推进';
  const inputLabel = kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : ord.picking ? '选规格' : sheet ? '点菜单' : mode === 'order' && ord.target ? whoOf(ord.target) : '吧台';
  const hint = sheet
    ? '↑↓ 选一道，Enter 撤（按这一杯的状态问）；Tab 只看没上的 / 看全部；Esc 关'
    : mode === 'order'
      ? `给${ord.target ? whoOf(ord.target) : '客人'}点${BAR_OUTLET_LABELS[outlet]}：单里 ${ord.count} 杯；首字母找饮品回车加入，空着回车下单；Esc 两次清空`
      : sel
        ? `选中 ${labelOf(sel)}（${STATE_LABELS[sel.state]}）：空格下一步、F5 跳过开始做直接做好、F4 撤回一步、Del 撤单、F8 点菜单；撤单要追问时在这里问，不弹窗`
        : canOrder
          ? '感应手牌开始点饮；↑↓ 选单，空格推进，Del 撤单'
          : '感应手牌找他的单（你的岗位不能点饮）；↑↓ 选单，空格推进';
  const emptyText = (tb: BarTab) => (query ? `没有对得上「${query}」的单` : { make: '没有在做、在排队的单', ready: '没有等取餐的', served: '今天还没有取走的', gone: '今天没有撤掉的单' }[tb]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="bar-desk" data-busy={busy ? '' : undefined}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">吧台</h1>
        <span className="text-[12.5px] text-ink-3" data-testid="bar-who">
          {session.storeName} · {session.staff.displayName}
          {!canCook && ' · 只能看、点饮'}
          {!canOrder && ' · 不能点饮'}
        </span>
        <div className="flex overflow-hidden rounded-full border border-line-strong" role="tablist" aria-label="出品口" data-testid="bar-outlets">
          {BAR_OUTLETS.map((o) => (
            <button
              key={o}
              type="button"
              role="tab"
              aria-selected={outlet === o}
              onClick={() => outlet !== o && turnOutlet()}
              className={cn('flex h-9 items-center px-3.5 text-[13.5px] font-semibold', outlet === o ? 'bg-pine text-paper' : 'bg-card text-ink-2 hover:text-ink')}
              data-testid={`bar-outlet-${o}`}
            >
              {BAR_OUTLET_LABELS[o]}
            </button>
          ))}
        </div>
        <span className="hidden text-[12px] text-ink-3 sm:inline">
          <Kbd>Tab</Kbd> 换水吧 / 果吧
        </span>
        {board && (
          <span className="text-[12.5px] text-ink-3" data-testid="bar-today">
            {todayLine(board.today)}
          </span>
        )}
      </header>
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        <section className="flex min-h-[360px] min-w-0 flex-1 basis-[560px] flex-col rounded-[14px] border border-line bg-card lg:min-h-0" data-testid="bar-main">
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-2.5">
            <h2 className="text-[16px] font-bold" data-testid="bar-title">
              {mode === 'order' ? `点饮 · ${BAR_OUTLET_LABELS[outlet]}` : `制作屏 · ${BAR_OUTLET_LABELS[outlet]}`}
            </h2>
            {mode === 'idle' && stations.length > 1 && <StationChips stations={stations} cur={station} onPick={(v) => v !== station && turnStation(v)} />}
            {mode === 'idle' && (
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="栏" data-testid="bar-tabs">
                {BAR_TABS.map((tb) => (
                  <button
                    key={tb}
                    type="button"
                    role="tab"
                    aria-selected={cols.includes(tb)}
                    onClick={() => {
                      setTab(tb);
                      setSelKey(lists[tb][0]?.key ?? null);
                    }}
                    className={cn('h-8 rounded-full px-3 text-[13.5px] font-semibold', cols.includes(tb) ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 hover:text-ink')}
                    data-testid={`bar-tab-${tb}`}
                  >
                    {TAB_LABELS[tb]}
                    <span className="num ml-1.5 opacity-80">{count(tb)}</span>
                  </button>
                ))}
              </div>
            )}
            <span className="ml-auto hidden text-[12px] text-ink-3 sm:inline">
              {mode === 'idle' ? (
                <>
                  <Kbd>←</Kbd> <Kbd>→</Kbd> 换页 · <Kbd>↑</Kbd> <Kbd>↓</Kbd> 选单 · <Kbd>空格</Kbd> 下一步 · <Kbd>F5</Kbd> 跳过开始做直接做好
                  {stations.length > 1 && (
                    <>
                      {' '}
                      · <Kbd>F3</Kbd> 换档口
                    </>
                  )}
                </>
              ) : (
                <>
                  <Kbd>←</Kbd> <Kbd>→</Kbd> 换分类 · <Kbd>Tab</Kbd> 换水吧 / 果吧
                </>
              )}
            </span>
          </div>
          {!canCook && mode === 'idle' && !sheet && <Notice tone="info" title={`你能看、能点「已取餐」：${NEED_KITCHEN}`} className="mx-4 mt-2" data-testid="bar-readonly" />}
          {sheet ? (
            <SheetView title={sheet.title} r={sheet.receipt} all={sheet.all} cur={sheet.cur} onPick={(i) => setSheet({ ...sheet, cur: i })} />
          ) : mode === 'order' ? (
            <div className="flex min-h-0 flex-1 flex-wrap gap-3 overflow-y-auto p-3 lg:flex-nowrap lg:overflow-hidden">
              <div className="flex min-h-[260px] min-w-0 flex-1 basis-[300px] flex-col rounded-[12px] border border-line">
                {ord.picking ? (
                  <PickPanel
                    p={ord.picking}
                    onOpt={(i, k) => ord.pickOpt(i, k)}
                    onStep={(i) => ord.setPicking({ ...ord.picking!, at: i })}
                    onAdd={() => ord.pickNext(true)}
                    onCancel={() => ord.pickCancel()}
                  />
                ) : (
                  <MenuGrid ord={ord} onAdd={addDish} />
                )}
              </div>
              <CartPanel
                ord={ord}
                acts={cartActs}
                onSubmit={() => void ord.submit()}
                pending={
                  <>
                    <PendingPanel op={ord.op} onResolved={() => ord.target && void ord.after(ord.target, ord.resolvedText)} />
                    {ord.op.state.phase === 'error' && <Notice tone="error" title={ord.op.state.message} className="mt-2" />}
                  </>
                }
              />
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-3" data-testid="bar-board">
              {!board ? (
                <p className="px-4 py-10 text-center text-[13px] text-ink-3">正在取…</p>
              ) : (
                <div className="grid gap-3">
                  {/* 待取餐页顶上是取餐叫号（原来顶层的「取餐叫号」页签收到这里，水吧功能变更需求第 1 条） */}
                  {tab === 'ready' && outlet === 'water' && <PickupCallBoard board={pickups ?? undefined} speech={speech} />}
                  {tab === 'ready' && outlet === 'fruit' && <SideNote>果吧不发取餐号、不叫号：做好了送到客人那里，送到了按空格记已取</SideNote>}
                  {cols.map((c) => (
                    <section key={c} className={cn('min-w-0 rounded-[12px] border p-2.5', selTab === c ? 'border-line-strong bg-paper-2' : 'border-line')} data-testid={`bar-col-${c}`}>
                      <h3 className="mb-2 flex items-baseline gap-2 px-1 text-[13.5px] font-bold whitespace-nowrap">
                        {TAB_LABELS[c]}
                        <span className="num text-ink-3">{lists[c].length}</span>
                        {c === 'make' && <span className="hidden text-[12px] font-normal text-ink-3 sm:inline">待制作 + 制作中 · 加急在前 · 新单套黄圈 · {warn} 分钟标红 · 做好了进「待取餐」</span>}
                        {c === 'ready' && <span className="hidden text-[12px] font-normal text-ink-3 sm:inline">F2 叫号 · 客人取走按空格（已取餐）进「已取」</span>}
                        {c === 'served' && <span className="hidden text-[12px] font-normal text-ink-3 sm:inline">最近取走的在前 · 一单一行</span>}
                      </h3>
                      {c === 'served' ? (
                        <ServedList empty={emptyText(c)} testId={`bar-list-${c}`}>
                          {lists[c].flatMap((t) =>
                            t.kind === 'part'
                              ? []
                              : [
                                  <ServedRow
                                    key={t.key}
                                    t={t}
                                    label={labelOf(t)}
                                    sel={sel?.key === t.key}
                                    station={station === 'all' && stations.length > 1}
                                    onPick={() => setSelKey(t.key)}
                                    acts={cardActs(t)}
                                  />,
                                ],
                          )}
                        </ServedList>
                      ) : (
                        <TicketGrid empty={emptyText(c)} testId={`bar-list-${c}`}>
                          {lists[c].map((t) =>
                            t.kind === 'part' ? (
                              <PartCard key={t.key} x={t} sel={sel?.key === t.key} late={late(t)} fresh={ticketFresh(t, now)} now={now} onPick={() => setSelKey(t.key)} acts={cardActs(t)} />
                            ) : (
                              <TicketCard
                                key={t.key}
                                t={t}
                                label={labelOf(t)}
                                sel={sel?.key === t.key}
                                late={late(t)}
                                fresh={ticketFresh(t, now)}
                                station={station === 'all' && stations.length > 1}
                                now={now}
                                warnMinutes={warn}
                                onPick={() => setSelKey(t.key)}
                                acts={cardActs(t)}
                              />
                            ),
                          )}
                        </TicketGrid>
                      )}
                    </section>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
        <aside className="flex min-h-0 w-full flex-col gap-3 lg:w-[clamp(240px,29cqw,360px)] lg:shrink-0 lg:overflow-y-auto" data-testid="bar-side">
          <RecentCard recent={recent} testId="bar-recent" empty="还没有操作；空格推进一单、Del 撤单、下单以后，这里写清做了什么。" />
          {/* 有没打出来的杯贴：提到「刚刚」下面（水吧、果吧都显示），不压在叫号屏预览底下 */}
          {missedCups && cupCard}
          {mode === 'idle' &&
            sel &&
            !sheet &&
            (sel.kind === 'part' ? (
              <PartDetail x={sel} label={labelOf(sel)} now={now} acts={sideActs(sel)} />
            ) : (
              <TicketDetail t={sel} label={labelOf(sel)} now={now} warnMinutes={warn} late={late(sel)} station={station === 'all' && stations.length > 1} acts={sideActs(sel)} />
            ))}
          {mode === 'order' && ord.target && <GuestDrinks who={whoOf(ord.target)} list={guestList} labelOf={labelOf} />}
          {outlet === 'water' && !missedCups && cupCard}
          {outlet === 'fruit' && <SideNote>果吧不发取餐号、不打杯贴、不赠饮（柚子只给水吧）；做好了送到客人那里，送到了按空格记已取</SideNote>}
          {busy && <SideNote>正在提交…</SideNote>}
        </aside>
      </main>
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="bar-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="max-w-[9em] shrink-0 truncate rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="bar-input-label">
              {inputLabel}
            </span>
            <input
              ref={inputRef}
              autoFocus={autoFocusOn()}
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                if (kit.ask) return onAskInput(e.target.value);
                setText(e.target.value.slice(0, 30));
                if (mode === 'idle') setSelKey(null);
              }}
              onKeyDown={onInputKey}
              placeholder={placeholder}
              aria-label={kit.ask ? kit.ask.title : '手牌号、取餐号、饮品首字母'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="bar-input"
            />
            {(busy || ord.op.busy || ord.finding) && <span className="shrink-0 text-[12.5px] text-ink-3">{ord.finding ? '正在找…' : '正在提交…'}</span>}
          </div>
          {/* 窄屏（商米 V3 没有键盘）照样显示这排键，一行横着滚 */}
          <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:overflow-visible md:pb-0" data-testid="bar-keys">
            {keyList.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => runKey(k.key)}
                title={k.soon ? SOON : undefined}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong',
                  k.soon ? 'text-ink-3' : 'text-ink-2',
                )}
                data-testid={`bar-key-${k.key}`}
              >
                <Kbd>{k.key}</Kbd> {k.name}
                {k.soon && <span className="text-[12px] font-normal text-ink-4">暂未开放</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[360px]" data-testid="bar-ask">
          {kit.ask ? (
            <AskPanel kit={kit} />
          ) : (
            <div className="hidden md:block">
              <HintCard text={hint} />
            </div>
          )}
        </div>
      </footer>
      <AuthorizeDialog<LineVoidGrantRequest>
        open={!!voider.auth}
        request={{ purpose: 'line_void', scope: { lineId: voider.auth?.billLineId ?? 0, amount: voider.auth?.amount ?? 0, name: voider.auth?.name ?? '', reason: voider.auth?.reason ?? '' } }}
        lines={
          voider.auth
            ? [
                `撤「${voider.auth.name}」${voider.auth.quantity > 1 ? ` × ${voider.auth.quantity}` : ''} · ${formatYuan(voider.auth.amount)} · ${voider.auth.label}`,
                `${voider.auth.blame ? `责任：${VOID_BLAME_LABELS[voider.auth.blame]} · ` : ''}原因：${voider.auth.reason}`,
              ]
            : []
        }
        onClose={() => voider.setAuth(null)}
        onGranted={(g) => {
          const v = voider.auth;
          voider.setAuth(null);
          if (v) void voider.send(v, g.grantId);
        }}
      />
    </div>
  );
}

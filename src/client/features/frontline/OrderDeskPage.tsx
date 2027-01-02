/**
 * 下单（一线前端调整 · 样板）：按「收银员工作台」demo 的下单页整页重做，不弹窗。
 *
 * 版面：上面左是菜单（出品口 Tab 换、小分类 ← → 换、一格一格的菜），右是这一单；
 * 下面左是整页唯一的输入框（感应手牌 / 敲桌号、房号 / 搜菜）和一排 F 键，右是「就地问一句」。
 * 接口都用现成的（/api/dining/menu、/api/dining/guest、/api/dining/orders、桌台点单），服务端一行没动。
 *
 * 第 1 批：点给谁（一个框依次查手牌、桌号、房号）、找菜、加菜、单里加减、口味备注、整单备注、下单。
 * 有做法 / 规格 / 套餐 / 称重 / 时价的菜、等叫加急打包、点菜单和退菜在后面几批；F6 临时项目见 orderDeskCustom.ts。
 * 认刷卡（需求方 2026-12-01）：滴卡 = 敲了这个牌号回车，怎么读见 orderDeskCard.ts。
 * 8.3.24 照旧版补的（docs/FRONTLINE_MERGE.md 第 4 节第 3 步，验收单第 8 节）：点菜单里触屏退菜、催菜、上菜（orderDeskSheet.tsx）；
 * 窄屏也排出 F6–F9（看点菜单、写整单备注）；菜篮标题行点两下清空；选中的菜下面一排常用口味；离开再回来菜篮还在（orderDeskCart.ts）；
 * 旧版记着的「结果待确认」接得住：同一个 useFrontdeskOp（类型、手牌、开台号都一样），处理完之前这一单锁着（照旧版）；
 * 横幅带来的桌（?table=）已经结账、桌台点单关了也进来，只为处理那一笔。
 * 8.3.24 起换到原地址 /crm/dining/order（在餐饮的页签行下面画）、旧版删了（店主 2026-12-03 QM9、QM10），/crm/new/order 跳过来。
 * 餐饮菜单与包房套餐第 1 批（店主 2026-12-12 RS1–RS3、RS5、RS10，docs/DINING_ROOM_SETS.md 第 3 节）：出品口下面先选餐段（按菜的售卖餐段自动归，
 * 默认停在现在这一餐；不是现在这一餐的菜灰着列出来），再选小分类；按楼层（分区）只列这一层的菜——选了桌跟着桌所在的分区，没选桌按「本机楼层」；
 * 去掉 F4 打包（吧台、桌台页照旧）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import {
  diningOutletsOf,
  MAX_DISH_NOTE,
  type DiningOutlet,
  type DiningGroupSummary,
  type DiningMenu,
  type DiningReceiptLine,
  type MenuDish,
  type PendingDish,
  type TableSessionDetail,
} from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { roomSetGuestsHint } from '@shared/room-sets';
import { canOrderSlot, MAX_ORDER_NOTE, orderDrinksOnly, orderOutletLabel, outletBlockedText, VOID_BLAME_LABELS, VOID_BLAMES, type VoidBlame } from '@shared/dining-v8115';
import { weighedAmount, weightText } from '@shared/dish-price-mode';
import { MAX_CUSTOM_DISHES } from '@shared/dining-custom';
import { comboChoice, composeLineNote, fixedMethodBadges, methodChoiceProblem, methodsExtra, pickedMethods, type DishSwapChoice } from '@shared/dishes';
import { windowsText } from '@shared/dining-v8139';
import { voidBlockedText } from '@shared/frontdesk-v8117';
import { isEntBarStaff } from '@shared/store-sections';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { matchesQuery, normalizeQuery, pinyinInitials } from '@shared/pinyin-initials';
import { api, ApiError, errorMessage } from '../../lib/api';
import { sendRush } from './rushOps';
import { useCan, useReasons, useSession } from '../../lib/session';
import { cn, uuid } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { LoadFailed } from '../../components/LoadFailed';
import { GuestStay } from '../../components/GuestStay';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Button, Kbd, Notice, Skeleton } from '../../components/ui';
import { useLoneKey, useOrderCardSwipe } from './orderDeskCard';
import { useDeskKeys } from './deskKeys';
import { AskPanel, DeskInput, KeyChip, pressKey, typeIntoInput, useAsk } from './deskKit';
import { DeskPresenceNote } from '../frontdesk/DeskPresence';
import { deskTargetOf, useDeskAction } from '../../lib/deskPresence';
import { GuestNoteStrip } from '../frontdesk/guest';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { autoMethodsOf, firstSelectableStep, methodOptionsOf, needsOptions, swappableOf } from '../dining/DishOptionsDialog';
import { DishBlockedNotice, OffSaleHint } from '../dining/DishBlockedNotice';
import { NoPaperCart, noPaperDishes } from '../dining/NoPaperNotice';
import { orderExtras, useOrderOutlets } from '../dining/OrderExtras';
import { useDiningMenu, useTablesBoard } from '../dining/queries';
import { afterPlaced, freeText, orderFound, recoveredOrder, sentFlags, type OrderResult, type Submission } from './placedOrder';
import { useRowPick } from './deskRowPick';
import { useSubmitLatch } from './submitLatch';
import { addonSteps, askPrice, guestAt, guestAtTagTable, guestByTag, methodSteps, orderNosBefore, pendingOf, receiptOf, splitDrinks, tableBillOf, toggleOpt, whichTarget } from './dishOrderKit';
import { cartNames, dueOf, dueText, FLAG_LABELS, FLAGS, forgetKeptCart, freeFruit, hasNote, QUICK_NOTES, toggleNote, useKeptCart, type CartLine, type Flag, type Target } from './orderDeskCart';
import { OrderSheet, putSheet, STATE_LABELS, useSheetPick, type Sheet } from './orderDeskSheet';
import { PickPanel, type Picking, type Step } from './orderDeskPick';
import { TeamCard } from './TeamCard';
import { FloorPicker, MealTabs, roomSetParts, roomSetSmall, useMenuTiers, type MenuTier } from './orderDeskTiers';
import { cartHold, holdPartsText, sheetHold } from './orderDeskRoomSet';
import { askCustom, customBlocked, customDishOf, customLinesOf, putCustom, stationsAt } from './orderDeskCustom';
import { autoFocusField } from '../../lib/keysMode';
import { askSeat, closedProblem, isTableDish, lacksSeat, RoomLine, SeatLine, seatOf, whoText } from './orderDeskSeat';
import { OrderBar } from './orderDeskBar';
import { holdAllBody, markBody } from './tableDeskAddons';
import { defaultOrderOutlet, orderBackOf, orderOutletOf, roomDishFilter, roomRoute, roomSpotOf, ROOM_SPOT_PARAMS } from './orderDeskRoom';

/** 一次退菜：退哪一行、留几份（只退其中几份时）、责任岗位、原因 */
type Voiding = { t: Target; line: DiningReceiptLine; p: PendingDish | null; keep: number; blame: VoidBlame; reason: string };
/** 一行的单价（和服务端同样算）：时价按填的价；称重按每斤单价 × 斤数；其余按售价 + 做法加价 + 换菜差价 */
const unitOf = (l: CartLine, d: MenuDish | null) => {
  if (!d) return 0;
  const base = d.priceMode === 'open' && l.customPrice ? l.customPrice : d.priceMode === 'weight' && l.weight ? weighedAmount(l.customPrice ?? d.price, l.weight) : d.price;
  return base + methodsExtra(methodOptionsOf(d), l.methods ?? []) + comboChoice(d.combo ?? [], l.swaps).extra;
};
/** 下单页的 F 键（照 demo 的键位）；line 是改选中那道的。F4 打包去掉了（RS5） */
const KEYS: { key: string; name: string; line?: boolean }[] = [
  { key: 'F2', name: '等叫', line: true },
  { key: 'F3', name: '加急', line: true },
  { key: 'F5', name: '口味备注', line: true },
  { key: 'F6', name: '临时项目' },
  { key: 'F7', name: '整单等叫' },
  { key: 'F8', name: '点菜单' },
  { key: 'F9', name: '整单备注' },
];
const ALL = '';
/** 长得像牌号、桌号、房号：0–2 个字母加 1–5 位数字（柚子的牌号可以带字母），回车时先当它们查 */
const codeLike = (s: string) => /^[A-Za-z]{0,2}\d{2,5}$/.test(s.trim());

export function OrderDeskPage() {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const cartRef = useRef<HTMLElement>(null);
  const kit = useAsk(inputRef);
  const menu = useDiningMenu(session.dining);
  const can = useCan();
  // 娱乐部日常从「水吧果吧」进入无房单时默认停在水吧；餐厅那一处只点酒水（店主 2026-12-31），页签叫「酒水」、餐品不列也搜不到
  const preferWater = isEntBarStaff(session.staff) && !can('dish.restaurant');
  const allowed = useOrderOutlets();
  const allOutlets = useMemo(
    () =>
      diningOutletsOf(menu.data?.rules)
        .filter((o) => allowed.includes(o.key))
        .map((o) => ({ ...o, label: orderOutletLabel(o.key, can) })),
    [menu.data?.rules, allowed, can],
  );
  const tablesOn = !!menu.data?.rules.tablesEnabled;
  const board = useTablesBoard(session.dining && tablesOn);

  const [text, setText] = useState('');
  const [target, setTarget] = useState<Target | null>(null);
  /** 从轰趴房 / 康美房选「餐饮」跳来时的安全回跳地址（仅白名单内的房态页，下完单自动回到那间房） */
  const [backTo, setBackTo] = useState<string | null>(null);
  /**
   * 从康美养生的房间点进来的（店主 2026-12-15，orderDeskRoom.ts）：「桌号」就是这间房；页签只列这间房开着的出品口，
   * 水吧、果吧只列房态点单能点的菜（服务端按权限与菜品表「其他包房」筛过），下单照房态点单交
   */
  const spot = target?.kind === 'guest' ? (target.room ?? null) : null;
  const roomMenu = useQuery({ queryKey: ['room-center', 'order-menu'], queryFn: () => api.get<DiningMenu>('/api/room-center/order-menu'), enabled: !!spot, staleTime: 30_000 });
  const roomIds = useMemo(() => (roomMenu.data ? new Set(roomMenu.data.dishes.map((d) => d.id)) : null), [roomMenu.data]);
  const outlets = useMemo(() => (spot ? allOutlets.filter((o) => spot.outlets.includes(o.key)) : allOutlets), [allOutlets, spot]);
  const [finding, setFinding] = useState(false);
  const [outlet, setOutlet] = useState<DiningOutlet | null>(null);
  const [group, setGroup] = useState(ALL);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cur, setCur] = useState(0);
  const [orderNote, setOrderNote] = useState('');
  const [armed, setArmed] = useState(false); // 单里有菜时 Esc 要按两次才清空
  const cartNow = useRef(cart);
  const latch = useSubmitLatch(); // 同步的「正在提交」锁：防连按下两单（submitLatch.ts）
  cartNow.current = cart;
  const [picking, setPicking] = useState<Picking | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [voidAuth, setVoidAuth] = useState<Voiding | null>(null);
  // 住店客人送到客房；点菜单里看同组汇总。菜品 SKU 表第 3 批（3c）：按价目表的「餐段、菜品分类」筛删掉，只按表里的分类分
  /** 选的餐段（RS3）；null 为跟着现在这一餐 */
  const [meal, setMeal] = useState<MenuTier | null>(null);
  const [toRoom, setToRoom] = useState(false);
  /** 平板开着台的客人这一单不送桌（人走开了、自己到吧台取）：记着是哪一次开台，换了人自动不算 */
  const [offSeat, setOffSeat] = useState<number | null>(null);
  const [groupSum, setGroupSum] = useState<DiningGroupSummary | null>(null);
  const voidReasons = useReasons('voidReasons');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  /** 马上生效的单键动作（就地问里按数字选、点菜单里 C / S）先等一下，看是不是读卡器的头一个字（orderDeskCard.ts） */
  const lone = useLoneKey();
  const hasRoomDelivery = !!spot || (target?.kind === 'guest' && !!target.g.deliverRoom);
  const atOutlet = (outlet && outlets.some((o) => o.key === outlet) ? outlet : null) ?? defaultOrderOutlet(outlets, { preferWater, hasRoomDelivery });
  const dishes = useMemo(() => menu.data?.dishes ?? [], [menu.data]);
  /** 列出来能点的菜：这个岗位点得了的（只点酒水的不列餐品，搜菜也从这里搜），房间点单再只列这间房能点的；菜篮里认菜照全部的 dishes */
  const listed = useMemo(() => {
    const mine = dishes.filter((d) => canOrderSlot(can, d));
    return spot ? mine.filter(roomDishFilter(spot, roomIds)) : mine;
  }, [dishes, spot, roomIds, can]);
  const dishOf = (id: number) => (id < 0 ? customDishOf(cart, id) : (dishes.find((d) => d.id === id) ?? null));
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
  // 楼层（RS1、RS2）与餐段（RS3、RS10）：只管列哪些菜，见 orderDeskTiers.tsx
  const zones = useMemo(() => menu.data?.zones ?? [], [menu.data]);
  // 送到哪张桌、要不要先选桌（orderDeskSeat.ts）。单里有餐厅的菜一定送桌
  const seatRules = { tablesOn, drinksOnly: orderDrinksOnly(can), toRoom };
  const openSeat = seatOf(target, seatRules);
  const tableDish = cart.map((l) => dishOf(l.dishId)).find(isTableDish) ?? null;
  const seat = openSeat && (tableDish || openSeat.sessionId !== offSeat) ? openSeat : null;
  const wantSeat = tableDish && lacksSeat(target, seatRules) ? tableDish : null;
  const tiers = useMenuTiers({
    dishes: listed,
    zones,
    target,
    seat,
    tables: board.data?.tables,
    outlet: atOutlet,
    mealPeriods: menu.data?.rules.mealPeriods ?? [],
    timeZone: session.timezone,
    storeId: session.store.id,
    meal,
  });
  const { visible, mealTabs, atMeal, browsing, inTab } = tiers;
  const groups = useMemo(() => [...new Set(inTab.map((d) => d.group).filter(Boolean))], [inTab]);
  const atGroup = groups.includes(group) ? group : ALL;
  const hits = useMemo(() => {
    if (!searching) return [];
    const head = (d: MenuDish) => pinyinInitials(d.name).startsWith(word) || normalizeQuery(d.name).startsWith(word);
    // 搜菜不分出品口（这个岗位能下单的都搜）；能卖的排前面，开头对上的排前面
    return visible.filter((d) => matchesQuery(word, [d.name])).sort((a, b) => Number(!!unsellable(a)) - Number(!!unsellable(b)) || Number(!head(a)) - Number(!head(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, searching, word]);
  const passes = (d: MenuDish) => atGroup === ALL || d.group === atGroup;
  const shown = searching ? hits : inTab.filter((d) => passes(d) && (browsing || !unsellable(d)));
  const hidden = searching || browsing ? [] : inTab.filter((d) => passes(d) && unsellable(d));
  // 高亮的是那一道菜，不是第几道：它刚好沽清、排到后面去了，回车说它卖完了，不加顶上来的另一道（内测复盘，2027-01-01）
  const hitIds = hits.map((d) => d.id);
  const hitPick = useRowPick(hitIds, { scope: searching ? word : null, gone: 'none' });

  const lines = cart.map((l) => ({ ...l, dish: dishOf(l.dishId) }));
  const total = lines.reduce((sum, l) => sum + unitOf(l, l.dish) * l.quantity, 0);
  /** 客人要付的（果吧免费供应的那几行是 0）：页面上写它；交给服务端核对的还是折前的 total */
  const due = dueOf(lines, (l) => unitOf(l, l.dish), menu.data?.rules);
  // 加料跟着主菜，不另算一份
  const count = cart.reduce((sum, l) => sum + (l.addonOf ? 0 : l.quantity), 0);
  const who = whoText(target, seat);
  /** 房间点单这一单怎么交：水吧、果吧照房态点单（记进这间房的点单），餐饮照点单页挂手牌；混了几处、这间房没开的写原因 */
  const route = spot
    ? roomRoute(
        spot,
        lines.flatMap((l) => (l.dish ? [l.dish.outlet] : [])),
      )
    : null;
  const roomOrder = route?.kind === 'room' ? route : null;
  /** 点给自助桌：菜不收钱，临时项目记不了 */
  const buffet = target?.kind === 'table' && !!tableBillOf(board.data?.tables ?? [], target.sessionId)?.buffet;

  const submitted = useRef<Submission | null>(null);
  const op = useFrontdeskOp<OrderResult>({
    type: target?.kind === 'table' ? 'table_post' : roomOrder ? 'room_order' : 'bill_post',
    visitId: target?.kind === 'guest' ? target.g.visitId : null,
    sessionId: target?.kind === 'table' ? target.sessionId : null,
    roomKey: roomOrder && spot ? spot.key : null,
    staffName: session.staff.displayName,
    pick: orderFound,
    keepsForm: !!target && cart.length > 0,
  });
  const deskTarget = deskTargetOf(target);
  useDeskAction(target && (cart.length ? 'add' : 'view'), deskTarget); // 别处看得到「正在加单」（防并发 BK12）；还没点菜写「已打开」（BK28）
  const pendSummary = op.pending?.summary;
  // 提交中（下单前查点菜单、下单、核对取餐号这一整段）改不了这一单：清空、换人、加减、标记、备注都先等它回来（Codex 审查 8ad0089）；
  // 上一笔「结果待确认」没处理完也改不了（照旧版：表单锁着，查回、按原内容重提或确认作废以后才能另下新单，重提的是原来那一单）
  const frozen = () =>
    latch.held()
      ? (toast({ tone: 'info', title: '正在下单', body: '等这一单回来再改' }), true)
      : !!op.pending && (toast({ tone: 'info', title: '上一笔点单结果待确认', body: '先在右边查回结果、按原内容重新提交，或确认作废' }), true);
  /** 这一桌（横幅带来的）还有没处理的桌台点单（与原来旧版点单的 tablePending 同一份本机记录，换版前留下的照样接得上） */
  const allPending = useFrontdeskPending();
  const tablePending = (sid: number) => allPending.some((p) => p.type === 'table_post' && !!p.sessionIds?.includes(sid));
  const openSession = (sid: number) => tableBillOf(board.data?.tables ?? [], sid)?.bill ?? null; // 拼台的另一张单也认（dishOrderKit.ts）
  // 离开再回来菜篮还在（orderDeskCart.ts）：取回时核对还是不是那位客人、那一桌还开着
  useKeptCart({
    staffId: session.staff.id,
    ready: !!menu.data && (!tablesOn || !!board.data),
    tablesOn,
    params,
    openSession,
    findGuest: guestAt,
    state: { target, cart, orderNote, toRoom },
    started: () => cartNow.current.length > 0,
    hold: latch.busy || op.busy || !!op.pending,
    pendingAt: (t) =>
      t.kind === 'table'
        ? tablePending(t.sessionId)
        : allPending.some((p) => (p.type === 'bill_post' && p.visitId === t.g.visitId) || (!!t.room && p.type === 'room_order' && p.url === `/api/room-center/rooms/${t.room.key}/orders`)),
    apply: (x) => {
      const back = x.target;
      if (back) op.takeBack(back.kind === 'table' ? `t${back.sessionId}` : `v${back.g.visitId}`);
      setTarget(x.target);
      setCart(x.cart);
      setOrderNote(x.orderNote);
      setToRoom(x.toRoom);
      setCur(0);
    },
    say: (title, body) => toast({ tone: 'info', title, body }),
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
    if (tagOnly) return guestByTag(code, toast).finally(() => setFinding(false));
    const [byTag, byRoom] = await Promise.allSettled([guestAt(code, null), guestAt(null, code)]);
    setFinding(false);
    const table = tablesOn ? (board.data?.tables ?? []).find((x) => x.name.toUpperCase() === code) : undefined;
    return whichTarget({ kit, toast, code, byTag, byRoom, table, again: '点菜' });
  };
  /** 选人 / 换人：单里有菜还没下单时先问一句 */
  const choose = async (raw: string) => {
    if (frozen()) return;
    const next = await find(raw);
    if (next) await switchTo(next);
  };
  /** keepText：滴卡换的人，输入框里正在敲的菜名（「hl 2」）留着，回车照样加给新选的人 */
  const switchTo = async (next: Target, keepText = false) => {
    if (frozen()) return false;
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
      if (pick === 'empty') setCart((cartNow.current = [])); // 换完人马上接着加菜的（seatFirst）：别接在清掉的那几道后面
      op.giveUp(); // 刚被拒绝的那一单：菜篮改点给别人了、或不要了，不用再提醒
    }
    setTarget(next);
    if (!keepText) setText('');
    setArmed(false);
    return true;
  };

  /** 从地址带过来的（顶上的「去处理」在这一页上也点得到）：单里已经有别人的菜时照样先问，不悄悄改点给带来的这一位 */
  const arrive = useRef(switchTo);
  arrive.current = switchTo;

  /** 点给谁：还没选客人就先问挂到哪张手牌；没答上来为 null */
  const askTarget = async (name: string): Promise<Target | null> => {
    if (target) return target;
    const raw = await kit.askFor({ title: '挂到哪张手牌', prompt: `「${name}」点给谁？感应手牌，或敲手牌号、桌号、房号再回车`, placeholder: '手牌号 / 桌号 / 房号' });
    const t = raw ? await find(raw) : null;
    if (t) setTarget(t);
    return t;
  };
  /** 没开台的手牌点餐厅的菜（送餐厅档口的临时项目也算）：就地问桌号，改点给那张桌；没换成为 null */
  const seatFirst = async (dish: string, t: Target, line?: CartLine | null): Promise<Target | null> => {
    if (t.kind !== 'guest') return null;
    const tables = async () => (await board.refetch()).data?.tables ?? board.data?.tables ?? [];
    const to = await askSeat({ kit, toast, tables, target: t, dish, line, hasCart: cartNow.current.length > 0, staffId: session.staff.id });
    if (to && 'href' in to) return (navigate(to.href), null); // 去桌台页给那张桌开台：桌号、手牌带过去
    return to && (await arrive.current(to)) ? to : null;
  };
  /** 加一道菜；还没选客人就先问挂到哪张手牌，答完照样加上 */
  const add = async (d: MenuDish, n = 1) => {
    if (frozen()) return;
    const why = unsellable(d);
    if (why) return toast({ tone: 'error', title: `「${d.name}」${why}` });
    // 包房套餐的人数只是标注（RS6）：这桌人数不在范围里提示一句，照样加
    const fit = d.roomSet && target?.kind === 'table' ? roomSetGuestsHint(d.roomSet, target.guests) : null;
    if (fit) toast({ tone: 'info', title: fit });
    const t = await askTarget(d.name);
    if (!t) return;
    // 按 Esc 先下单里的饮品：搜菜的字也清掉，回车就是下单（原来字还在，回车又问坐哪桌）
    const auto = needsOptions(d) ? [] : autoMethodsOf(d);
    const line = needsOptions(d) || d.priceMode ? null : { key: uuid(), dishId: d.id, quantity: Math.min(n, d.remaining ?? n), note: '', ...(auto.length ? { methods: auto } : {}) };
    if (isTableDish(d) && lacksSeat(t, seatRules) && !(await seatFirst(d.name, t, line))) return void (cartNow.current.length && setText(''));
    // 搜菜的字用完就清掉：做法面板、称重时价的问答开着的时候输入框是空的，按 Esc 不加也不会留下刚才搜的字
    setText('');
    if (needsOptions(d)) return setPicking(startPick(d, n));
    const price = d.priceMode ? await askPrice(d, kit, toast) : {};
    if (price) push(d, { quantity: d.priceMode === 'weight' ? 1 : n, ...price, ...(auto.length ? { methods: auto } : {}) }, []);
  };
  /** 放进菜篮：限量的不超过还剩的份数；和单里一模一样的一行（没做法、没备注、不是称重时价）合成一行；加料跟在主菜下面 */
  const push = (d: MenuDish, main: Omit<CartLine, 'key' | 'dishId' | 'note'>, addons: { dishId: number; quantity: number }[]) => {
    if (frozen()) return;
    const list = cartNow.current;
    const left = d.remaining;
    const had = list.filter((l) => l.dishId === d.id).reduce((sum, l) => sum + l.quantity, 0);
    const n = main.quantity;
    const fit = left === null ? n : Math.max(0, Math.min(n, left - had));
    if (fit < n) toast({ tone: 'info', title: `「${d.name}」只剩 ${left} 份`, body: fit ? `先加了 ${fit} 份` : '单里已经点满了' });
    if (fit <= 0) return;
    const plain = !main.methods?.length && !main.swaps?.length && !main.customPrice && !main.weight && !addons.length;
    const i = plain
      ? list.findIndex((l) => l.dishId === d.id && !l.note && !l.methods?.length && !l.swaps?.length && !l.customPrice && !l.weight && !l.addonOf && !list.some((x) => x.addonOf === l.key))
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
  /** F6 临时项目（orderDeskCustom.ts）：问名称价格、送到哪个档口，还没选客人再问挂到谁，放进这一单 */
  const addCustom = async () => {
    if (frozen()) return;
    if (!can('consume.customAmount')) return toast({ tone: 'info', title: '你的岗位不能点临时项目', body: '要有「手动输入消费金额」权限：请有权限的同事点，或请管理员在后台「岗位权限」里勾上' });
    // 没有小分类，按餐品算：在餐厅只能点酒水的岗位（娱乐部）加不了餐厅的
    const barred = atOutlet ? outletBlockedText({ outlet: atOutlet, group: '' }, can) : '不能下单';
    if (!atOutlet || barred) return toast({ tone: 'info', title: `你的岗位${barred}`, body: '临时项目请有权限的同事点' });
    const why = customBlocked({ roomOutlet: spot && atOutlet !== 'restaurant' ? atOutlet : null, buffet });
    if (why) return toast({ tone: 'info', title: '这里不能加临时项目', body: why });
    const got = await askCustom({ askFor: kit.askFor, toast, outlet: atOutlet, stations: stationsAt(menu.data, atOutlet) });
    const t = got && (await askTarget(got.item.name));
    if (!got || !t) return;
    const put = () => putCustom(cartNow.current, got.item, got.quantity, uuid());
    const asked = ((r) => ('error' in r ? null : (r.cart[r.at] as CartLine)))(put()); // 去桌台页开台时一起留着
    if ((isTableDish(got.item) && lacksSeat(t, seatRules) && !(await seatFirst(got.item.name, t, asked))) || frozen()) return;
    const next = put();
    if ('error' in next) return toast({ tone: 'error', title: '没有加上', body: next.error });
    setCart(next.cart as CartLine[]);
    setCur(next.at);
    setArmed(false);
  };
  /** 做法面板要问哪几步。必选的组默认带上排第一的那个（照 demo）；可不选的组默认不选 */
  const startPick = (d: MenuDish, qty: number): Picking => {
    const steps = methodSteps(d);
    const outOf = (id: number, need: number) => (dishOf(id)?.remaining ?? Infinity) < need;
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
    steps.push(...addonSteps(d, '加料', (id) => outletBlockedText(dishOf(id), can)));
    const chosen = steps.map((st) => (st.kind === 'swap' ? [(st.opts.find((o) => !o.off) ?? st.opts[0]!).value] : st.kind === 'group' && st.required ? [st.opts[0]!.value] : []));
    return { dish: d, qty, steps, at: firstSelectableStep(steps), chosen };
  };
  /** 面板里选一个：单选的组换成这一个（可不选的再按一次是不选）；做法多选是选上 / 去掉；加料按一次加一份。数字键选现在这一组的，手指点哪一组就是哪一组的 */
  const pickOpt = (i: number, at = picking?.at ?? 0) => {
    if (frozen()) return;
    if (!picking) return;
    const st = picking.steps[at]!;
    const o = st.opts[i];
    if (!o) return;
    if (o.off) return toast({ tone: 'info', title: `「${o.label}」${o.off}` });
    const next = toggleOpt(st, picking.chosen[at]!, o.value);
    setPicking({ ...picking, at, chosen: picking.chosen.map((c, k) => (k === at ? next : c)) });
  };
  const dropPick = () => {
    if (picking) toast({ tone: 'info', title: `「${picking.dish.name}」没有加` });
    setPicking(null);
  };
  /** 面板回车：到下一步；最后一步是加入（做法没选全会停在那一组；称重、时价接着问） */
  const pickNext = async () => {
    if (frozen()) return;
    if (!picking) return;
    const { dish: d, steps, at, chosen, qty: n } = picking;
    if (steps[at]!.required && !chosen[at]!.length) return toast({ tone: 'info', title: `先选「${steps[at]!.name}」` });
    if (at < steps.length - 1) return setPicking({ ...picking, at: at + 1 });
    const pickOf = (kind: Step['kind']) => steps.flatMap((st, k) => (st.kind === kind ? chosen[k]! : []));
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
    const price = d.priceMode ? await askPrice(d, kit, toast) : {};
    if (!price) return;
    push(d, { quantity: d.priceMode === 'weight' ? 1 : n, ...(methods.length ? { methods } : {}), ...(swaps.length ? { swaps } : {}), ...price }, addons);
  };
  const bump = (delta: number) => {
    if (frozen()) return;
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
    if (frozen()) return;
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
    if (frozen()) return;
    const gone = cart[cur];
    if (!gone) return;
    setCart(cart.filter((x, i) => i !== cur && x.addonOf !== gone.key));
    setCur(Math.max(0, cur - 1));
  };
  const { sheetRows, sheetPick, sheetRow, sheetAsked } = useSheetPick(sheet, toast);
  /** again：催完、上完、退完重取，只换内容（putSheet）；F8 是新开一张 */
  const loadSheet = async (t: Target, again = false) => {
    const mine = sheetAsked.take();
    try {
      const [receipt, pending] = await Promise.all([receiptOf(t), pendingOf(t)]);
      if (mine()) setSheet((s) => (again ? putSheet(s, t, { receipt, pending }) : { t, all: false, receipt, pending }));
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
  /** 点菜单里（柚子原有）：C 催单；S 上菜（厨房出餐以后）；Tab 第三下看同组每位客人点了什么 */
  const sheetAct = async (act: 'rush' | 'serve') => {
    if (!sheet) return;
    const row = sheetRow('点菜单里没有菜');
    if (!row) return;
    const p = sheet.pending.find((x) => x.billLineId === row.line.billLineId);
    if (!p) return toast({ tone: 'info', title: `「${row.line.name}」${STATE_LABELS[row.line.state]}，不用${act === 'rush' ? '催' : '上菜'}了` });
    if (act === 'serve' && p.status !== 'done') return toast({ tone: 'info', title: `「${row.line.name}」厨房还没出餐`, body: '出餐以后才能点上菜' });
    try {
      await (act === 'rush' ? sendRush(p.id, session.staff.id) : api.post(`/api/kitchen/items/${p.id}/serve`, { from: 'done' }));
      toast({ tone: 'success', title: act === 'rush' ? `已催「${row.line.name}」` : `「${row.line.name}」上菜了` });
    } catch (e) {
      toast({ tone: 'error', title: act === 'rush' ? '没催成' : '没上成', body: errorMessage(e) });
    }
    return loadSheet(sheet.t, true);
  };
  const sheetTab = async () => {
    if (!sheet) return;
    const show = (all: boolean) => setSheet((s) => s && { ...s, all });
    if (groupSum) return (setGroupSum(null), show(false));
    if (!sheet.all) return show(true);
    if (sheet.t.kind !== 'guest') return show(false);
    try {
      const g = await api.get<DiningGroupSummary>(`/api/dining/group?visit=${sheet.t.g.visitId}`);
      if (g.groupId === null || g.members.length < 2) return show(false);
      setGroupSum(g);
    } catch (e) {
      toast({ tone: 'error', title: '同组汇总没取到', body: errorMessage(e) });
    }
  };
  /**
   * F2 等叫、F3 加急、F4 打包（再按一次取消）。
   * 点菜单开着：标在已经下单的那道菜上，马上生效（柚子现成的接口）。
   * 没开：标在单里选中的这道上；随下单一起发
   */
  const flag = async (f: Flag) => {
    if (frozen()) return;
    if (sheet) {
      const row = sheetRow('点菜单里没有能标的菜');
      if (!row) return;
      const p = sheet.pending.find((x) => x.billLineId === row.line.billLineId);
      if (!p) return toast({ tone: 'info', title: `「${row.line.name}」${STATE_LABELS[row.line.state]}，不能再标${FLAG_LABELS[f]}` });
      // 包房套餐拆分等叫（RS4）：整套，还是其中一道（orderDeskRoomSet.ts）
      if (f === 'hold' && p.parts?.length && (await sheetHold(kit.askFor, toast, row.line.name, p)) === 'done') return loadSheet(sheet.t, true);
      try {
        await api.post('/api/dining/items/flags', markBody(p, sheet.pending, f)); // 名下的加料跟着主菜（tableDeskAddons.ts）
        toast({ tone: 'success', title: `「${row.line.name}」${p[f] ? (f === 'hold' ? '起菜了' : `不${FLAG_LABELS[f]}了`) : `标上${FLAG_LABELS[f]}`}` });
      } catch (e) {
        toast({ tone: 'error', title: `${FLAG_LABELS[f]}没标上`, body: errorMessage(e) });
      }
      return loadSheet(sheet.t, true);
    }
    const l = cart[cur];
    if (!l) return toast({ tone: 'info', title: '先选中单里的一道菜', body: `↑ ↓ 或点一下，再按键标${FLAG_LABELS[f]}` });
    if (l.addonOf) return toast({ tone: 'info', title: '加料跟着主菜走', body: `选中上面的主菜再标${FLAG_LABELS[f]}` });
    const room = f === 'hold' && dishOf(l.dishId)?.roomSet ? await cartHold(kit.askFor, toast, dishOf(l.dishId)!, l) : undefined;
    if (room !== null) setCart(cartNow.current.map((x) => (x.key === l.key ? { ...x, ...(room ?? { [f]: !x[f] }) } : x)));
  };
  /** F7 整单等叫（再按一次全部取消）；点菜单开着时是把还没开始做的全部等叫 / 全部起菜 */
  const holdAll = async () => {
    if (frozen()) return;
    if (sheet) {
      const all = holdAllBody(sheet.pending);
      if (!all) return toast({ tone: 'info', title: '没有还没开始做的菜' });
      try {
        await api.post('/api/dining/items/flags', all.body);
        toast({ tone: 'success', title: all.body.hold ? `${all.count} 道都标上等叫` : `${all.count} 道都起菜了` });
      } catch (e) {
        toast({ tone: 'error', title: '没标上', body: errorMessage(e) });
      }
      return loadSheet(sheet.t, true);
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
    const row = sheetRow('点菜单里没有菜');
    if (!row) return;
    const { line } = row;
    if (line.state === 'voided') return toast({ tone: 'info', title: `「${line.name}」已经退过了` });
    const blocked = voidBlockedText(line, can);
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
      tooShort: '退菜原因至少写 2 个字',
    });
    if (reason === null) return;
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
        return loadSheet(v.t, true);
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
    await loadSheet(v.t, true);
  };
  /** 常用口味（照旧版点单页那一排）：点一下加在选中的这道上，再点一下去掉 */
  const quickNote = (w: string) => {
    if (frozen()) return;
    const l = cart[cur];
    if (!l || l.addonOf) return;
    setCart((list) => list.map((x) => (x.key === l.key ? { ...x, note: toggleNote(x.note, w, MAX_DISH_NOTE) } : x)));
  };
  /** F5 口味备注（选中的这道）、F9 整单备注（写进这一单每道菜的出品单） */
  const lineNote = async () => {
    if (frozen()) return;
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
    if (frozen()) return;
    const v = await kit.askFor({ title: '整单备注', prompt: `给厨房留一句话（最多 ${MAX_ORDER_NOTE} 个字）；空着回车 = 清掉`, placeholder: '例如 客人赶时间，一起上', fallback: '' });
    if (v !== null) setOrderNote(v.trim().slice(0, MAX_ORDER_NOTE));
  };

  /** 单里厨房收不到纸单的菜（厨房屏停用、档口没绑打印机，NoPaperNotice.tsx）：下单前后都提醒口头告诉厨房 */
  const unseen = noPaperDishes(menu.data?.noPaper, lines);
  // 换人、放回菜篮以后，单里有餐厅的菜、这张手牌又没开台：下单键变成「先选桌」
  const pickSeat = async () => {
    const to = wantSeat && target && (await seatFirst(wantSeat.name, target));
    if (to) toast({ tone: 'info', title: `改点给${to.kind === 'table' ? `桌 ${to.name}` : `手牌 ${to.g.tagCode}`}了`, body: '核对一遍再下单' });
  };
  const badLine = lines.find((l) => !l.dish || unsellable(l.dish) || !canOrderSlot(can, l.dish));
  const lineProblem = !badLine
    ? null
    : !badLine.dish
      ? '单里有一道菜已经下架，请去掉'
      : unsellable(badLine.dish)
        ? `「${badLine.dish.name}」${unsellable(badLine.dish)}，请去掉`
        : `「${badLine.dish.name}」你的岗位${outletBlockedText(badLine.dish, can)}，请去掉`;
  const problem = picking
    ? `先选完${picking.dish.name}的做法`
    : !target
      ? '先感应手牌'
      : target.kind === 'table' && target.closed
        ? target.closed
        : !cart.length
          ? '先点菜'
          : kit.ask
            ? '先完成右下角这一步'
            : route?.kind === 'problem'
              ? route.text
              : (lineProblem ?? closedProblem(target, lines) ?? (cart.some((l) => l.custom) ? customBlocked({ roomOutlet: roomOrder?.outlet ?? null, buffet }) : null));
  // 抢到锁就先删掉记着的菜篮（forgetKeptCart，Codex 审查 b2fdde2）：下单途中换了页签、点单页卸下了，回来也不会把下过的菜当成没下单放回
  const submit = async () =>
    void (
      op.locked ||
      (await latch.run(async () => {
        forgetKeptCart();
        await submitNow();
      }))
    );
  const submitNow = async () => {
    if (wantSeat && !problem) return pickSeat();
    if (problem) return toast({ tone: 'info', title: problem, body: !target ? '感应手牌，或敲手牌号、桌号、房号再回车' : !cart.length ? '敲菜名首字母，回车加入' : undefined });
    const t = target!;
    const sent = splitDrinks(cart, dishOf);
    if (sent.length > 30) return toast({ tone: 'error', title: '这一单太长了', body: `饮品一杯算一行，现在有 ${sent.length} 行，一次最多 30 行；分两次下单` });
    const dishLines = sent.filter((l) => !l.custom);
    if (sent.length - dishLines.length > MAX_CUSTOM_DISHES) return toast({ tone: 'error', title: `临时项目一次最多 ${MAX_CUSTOM_DISHES} 样`, body: '水吧的一杯算一样；分两次下单' });
    const orderLines = dishLines.map((l) => ({
      itemId: l.dishId,
      quantity: l.quantity,
      ...(l.methods?.length ? { methods: l.methods } : {}),
      ...(l.addonOf ? { addonOf: dishLines.findIndex((x) => x.key === l.addonOf) } : {}),
      ...sentFlags(l),
      ...(l.holdParts?.length && !l.addonOf ? { holdParts: l.holdParts } : {}),
      ...(l.swaps?.length ? { swaps: l.swaps } : {}),
      ...(l.note ? { note: l.note } : {}),
      ...(l.customPrice ? { customPrice: l.customPrice } : {}),
      ...(l.weight ? { weight: l.weight } : {}),
    }));
    const before = await orderNosBefore(t);
    const room = t.kind === 'guest' && toRoom && !!t.g.roomNo && !t.g.deliverRoom;
    const sendTo = room ? { toRoom: true } : seat ? { tagTable: seat.sessionId } : {};
    const detail = cartNames(cart, (id) => dishOf(id)?.name);
    const toSpot = t.kind === 'guest' && t.room && roomOrder ? { ...t.room, tag: t.g.tagCode, visitId: t.g.visitId } : null;
    const done = await op.submit((key) => {
      submitted.current = { key, before, sent: sent.map((l) => (l.custom ? { ...l, dishId: null } : l)) };
      return toSpot && roomOrder
        ? {
            // 房间点单的水吧、果吧（店主 2026-12-15）：照房态点单交，记进这间房的点单（卡片单数、点单记录、撤点单照旧）
            url: `/api/room-center/rooms/${toSpot.key}/orders`,
            // 挂到选的那一位（几位客人同在一间时先问过）：服务端核对这位还在这间房（Codex 审查 ac0ad2d）
            body: { clientKey: key, outlet: roomOrder.outlet, lines: orderLines, expectedTotal: total, visitId: toSpot.visitId, ...(orderNote ? { orderNote } : {}) },
            tagCodes: [toSpot.tag],
            summary: `点单 ${count} 份（房 ${toSpot.code} · 手牌 ${toSpot.tag}）`,
            detail,
            amount: due,
          }
        : t.kind === 'table'
          ? {
              url: `/api/dining/tables/sessions/${t.sessionId}/orders`,
              body: { clientKey: key, lines: orderLines, ...customLinesOf(sent), expectedTotal: total, ...(orderNote ? { orderNote } : {}) },
              tagCodes: [`桌 ${t.name}`],
              summary: `点单 ${count} 份（桌 ${t.name}）`,
              detail,
              amount: due,
            }
          : {
              url: '/api/dining/orders',
              body: { clientKey: key, visitId: t.g.visitId, lines: orderLines, ...customLinesOf(sent), expectedTotal: total, ...sendTo, ...orderExtras(t.g, orderNote) },
              tagCodes: [room ? `${t.g.tagCode} · 客房 ${t.g.roomNo}` : t.g.tagCode],
              summary: `点单 ${count} 份（手牌 ${t.g.tagCode}${seat ? ` · 桌 ${seat.name}` : ''}）`,
              detail,
              amount: due,
            };
    });
    if (!done || !submitted.current) return void qc.invalidateQueries({ queryKey: ['dining', 'menu'] });
    await after(t, submitted.current, done);
    // 从房态页（康美养生 / 休闲娱乐轰趴房）跳进来的：下完自动回到那一页
    const backHref = t.kind === 'guest' && t.room ? `${t.room.back}?rk=${encodeURIComponent(t.room.key)}` : backTo;
    if (backHref) navigate(backHref);
  };

  /** 下单、按原内容重提和查回共用同一套核对。 */
  const after = async (t: Target, submission: Submission, result: OrderResult) => {
    const { order, marks } = await afterPlaced({
      ...submission,
      result,
      receipt: () => receiptOf(t),
      pending: () => pendingOf(t),
      unit: '道',
      check: '请按 F8 核对点菜单',
    });
    const tail = order?.pickup ? `取餐号 ${pickupLabel(order.pickup.no)}` : '';
    const n = (cart.length ? cart : submission.sent).filter((l) => !l.addonOf).length;
    toast({
      tone: order ? 'success' : 'info',
      title: `已下单 ${n} 道，${t.kind === 'table' ? `记到桌 ${t.name}` : t.room && roomOrder ? `记到房 ${t.room.code}（手牌 ${t.g.tagCode}）` : `挂到手牌 ${t.g.tagCode}${seat ? ` · 桌 ${seat.name}` : ''}`}`,
      body: [freeText(order), tail, marks].filter(Boolean).join('；') || undefined,
    });
    if (unseen) toast({ tone: 'error', title: `厨房没有收到纸单：${unseen}`, body: '请马上口头告诉厨房' });
    resetOrder();
  };
  const resolved = (result: OrderResult) => {
    if (!target || !op.pending) return;
    const submission = recoveredOrder(op.pending, submitted.current);
    if (submission.sent.length) return void latch.run(() => after(target, submission, result));
    // 旧记录没有可核对的菜品，不把当前菜篮当成上一笔。
    toast({ tone: 'info', title: '上一笔点单已生效', body: [pendSummary, '请按 F8 核对点菜单'].filter(Boolean).join('，') });
    resetOrder();
  };
  const resetOrder = () => {
    setCart([]);
    setOrderNote('');
    setTarget(null);
    setToRoom(false);
    setText((t) => (t === text ? '' : t)); // 提交那一刻框里的才清：没等回来就敲的下一位的牌号留着
    setCur(0);
    setArmed(false);
    void qc.invalidateQueries({ queryKey: ['dining'] });
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
  };

  /** 清空菜篮（Esc 按两次，或触屏点两下「清空」）：第一下只提示，第二下才清 */
  const clearCart = () => {
    if (op.locked || frozen() || !cart.length) return;
    if (!armed) {
      setArmed(true);
      return toast({ tone: 'info', title: `单里还有 ${count} 份没下单`, body: '再按一次 Esc 清空（触屏再点一下「清空」）' });
    }
    setCart([]);
    setOrderNote('');
    setArmed(false);
    op.giveUp();
    toast({ tone: 'info', title: '菜篮清空了，没有下单' });
  };
  const closeSheet = () => (groupSum ? setGroupSum(null) : setSheet(null));

  const enter = async () => {
    if (kit.ask) return kit.enter();
    if (picking) return pickNext();
    if (!text.trim()) return submit();
    if (asCode) return choose(text);
    const d = hits[hitPick.row];
    if (d) return add(d, qty);
    if (hits.length) return toast({ tone: 'info', title: '刚才高亮的那道菜搜不到了', body: '按 ↑ ↓ 选好是哪一道，再按回车' });
    // 桌号是后台随便起的名字（比如「大厅 1」），搜不到菜时再当桌号、房号找一次
    if (tablesOn && (board.data?.tables ?? []).some((x) => x.name.toUpperCase() === text.trim().toUpperCase())) return choose(text);
    toast({ tone: 'error', title: `没有找到「${text.trim()}」` });
  };
  const turnOutlet = (delta: number) => {
    if (outlets.length < 2) return toast({ tone: 'info', title: outlets[0] ? `你的岗位只能在${outlets[0].label}下单` : '你的岗位不能下单' });
    const i = outlets.findIndex((o) => o.key === atOutlet);
    setOutlet(outlets[(i + delta + outlets.length) % outlets.length]!.key);
    setGroup(ALL);
    setMeal(null);
  };
  const turnGroup = (delta: number) => {
    const all = [ALL, ...groups];
    setGroup(all[(all.indexOf(atGroup) + delta + all.length) % all.length]!);
  };
  /** Shift + ← →：换餐段（RS3） */
  const turnMeal = (delta: number) => {
    if (mealTabs.length < 2 || !atMeal) return;
    pickMeal(mealTabs[(mealTabs.indexOf(atMeal) + delta + mealTabs.length) % mealTabs.length]!);
  };
  const pickMeal = (k: MenuTier) => {
    setMeal(k);
    setGroup(ALL);
  };

  /** 问一句的输入框：有选项时敲一个数字就是选那一项，先等一下，看是不是读卡器的头一个字（LONE_MS） */
  const onAskInput = (v: string) => {
    if (kit.ask?.options?.length && !kit.text && /^[1-9]$/.test(v)) lone(() => kit.onInput(v));
    else kit.onInput(v);
  };

  // 全页按键（照 demo）：直接敲字进输入框；Enter 加菜 / 找人 / 下单；Esc 一层层退；Tab 换出品口；← → 换分类；↑ ↓ 选菜；+ − Delete 改份数；F 键
  useDeskKeys(kit, inputRef, {
    fkey: (key) => {
      if (kit.ask || picking) return toast({ tone: 'info', title: '先完成右下角这一步，或按 Esc 返回' });
      if (key === 'F2') return void flag('hold');
      if (key === 'F3') return void flag('urgent');
      if (key === 'F7') return void holdAll();
      if (key === 'F8') return void openSheet();
      if (sheet) return toast({ tone: 'info', title: '点菜单开着', body: '先按 Esc 关掉点菜单' });
      if (key === 'F5') return void lineNote();
      if (key === 'F6') return void addCustom();
      if (key === 'F9') return void wholeNote();
      return toast({ tone: 'info', title: '下单页的快捷键', body: KEYS.map((x) => `${x.key} ${x.name}`).join('　') });
    },
    // 就地问一句里焦点不在输入框时按数字选一项：先等一下，看是不是读卡器的头一个字（LONE_MS）
    first: (e, plain) => {
      if (!kit.ask?.options?.length || e.target === inputRef.current || !/^[1-9]$/.test(e.key) || !plain) return false;
      e.preventDefault();
      const k = e.key;
      lone(() => kit.onInput(k));
      return true;
    },
    key: (e) => {
      // 做法面板开着：数字键选，← → 换组，Enter 下一步 / 加入，Esc 不加；别的键不理
      if (picking) {
        e.preventDefault();
        if (/^[1-9]$/.test(e.key)) pickOpt(Number(e.key) - 1);
        else if (e.key === 'Enter') void pickNext();
        else if (e.key === 'Escape') dropPick();
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
          setPicking({ ...picking, at: Math.max(0, Math.min(picking.steps.length - 1, picking.at + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1))) });
        else if (e.key === 'Backspace') setPicking({ ...picking, chosen: picking.chosen.map((c, k) => (k === picking.at && !picking.steps[k]!.required ? [] : c)) });
        return;
      }
      // 点菜单开着：↑ ↓ 选，Tab 切「只看没上的 / 看全部」，Esc 关；别的键不理
      if (sheet) {
        e.preventDefault();
        if (e.key === 'Escape') closeSheet();
        else if (groupSum) {
          if (e.key === 'Tab') void sheetTab();
        } else if (e.key === 'c' || e.key === 'C') lone(() => void sheetAct('rush'));
        else if (e.key === 's' || e.key === 'S') lone(() => void sheetAct('serve'));
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') sheetPick.move(e.key === 'ArrowDown' ? 1 : -1);
        else if (e.key === 'Tab') void sheetTab();
        else if (e.key === 'Enter') void voidRow();
        return;
      }
      const empty = !text;
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        // 敲的字随时能清；单里的菜、点给谁在提交中、「结果待确认」没处理完时不动
        if (text) setText('');
        else if (op.locked || frozen()) return;
        else if (cart.length) clearCart();
        else if (target) {
          setTarget(null);
          toast({ tone: 'info', title: `不给${who} 点了` });
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnOutlet(e.shiftKey ? -1 : 1);
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && empty && e.shiftKey && mealTabs.length > 1) {
        e.preventDefault();
        turnMeal(e.key === 'ArrowRight' ? 1 : -1);
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && empty) {
        e.preventDefault();
        turnGroup(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        if (searching) hitPick.move(d);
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
      } else typeIntoInput(e, inputRef, setText, 30);
    },
  });

  // 认刷卡（orderDeskCard.ts）：键盘式读卡器（光标在不在输入框里都认）与本机设备服务报的读卡
  useOrderCardSwipe(
    { active: !!session.dining && can('dining.order') && !voidAuth, kit, target, text, setText, picking, setPicking, finding, sheetOpen: !!sheet, busy: op.busy || latch.busy },
    { can, toast, findTag: (code) => find(code, true), switchTo: (t) => switchTo(t, true), answer: (code) => ((viaCard.current = code), kit.done(code)) },
  );

  /**
   * 这一桌还有一笔「结果待确认」的桌台点单，可桌台点单关了、或者这一桌已经结账（照原来的旧版点单：照样进来，只为查回、原样重提或确认作废那一笔）：
   * 点给这一桌、标上「不能再点」，处理完不能另下新单
   */
  const recoverTable = (sid: number) => {
    const why = tablesOn ? '这一桌已经结账，或者不在用餐中了：只处理那一笔待确认的点单' : '桌台点单没有开启：只处理这一桌那笔待确认的点单';
    const named = (name: string, guests: number, label: string) => setTarget({ kind: 'table', sessionId: sid, name, guests, label, closed: why });
    const fromRecord = allPending.find((p) => p.type === 'table_post' && !!p.sessionIds?.includes(sid))?.tagCodes[0]?.replace(/^桌 /, '') ?? `开台 ${sid}`;
    api.get<TableSessionDetail>(`/api/dining/tables/sessions/${sid}`).then(
      (d) => named(d.tableName, d.guests, d.member?.name ?? d.guestLabel),
      () => named(fromRecord, 0, ''),
    );
    toast({ tone: 'info', title: '这一桌还有一笔点单结果待确认', body: `${why}；新的消费请挂手牌点单` });
  };
  // 从桌台页、房态页带着桌 / 客人过来（?table=开台号、?tag=手牌号&room=房号）：直接选好，然后把参数从地址里拿掉
  useEffect(() => {
    const tableId = Number(params.get('table')) || null;
    const tag = params.get('tag');
    const room = params.get('room');
    const fromRoom = roomSpotOf(params);
    const wantedOutlet = orderOutletOf(params);
    const wantedBack = orderBackOf(params);
    if (!tableId && !tag && !room && !wantedOutlet && !wantedBack) return;
    if (wantedOutlet) setOutlet(wantedOutlet);
    if (wantedBack) setBackTo(wantedBack);
    if (tableId) {
      if (!menu.data || (tablesOn && !board.data)) return; // 桌台数据还没到，等下一轮
      const open = tablesOn ? openSession(tableId) : null;
      const tagged = tablesOn ? board.data?.tables.find((t) => t.session?.id === tableId && t.session.kind === 'tag') : undefined;
      if (tagged) void guestAtTagTable(tagged, toast).then((t) => t && arrive.current(t, true));
      else if (open) void arrive.current({ kind: 'table', ...open }, true);
      else if (tablePending(tableId)) recoverTable(tableId);
      else toast({ tone: 'error', title: tablesOn ? '这一桌已经不在用餐中了' : '桌台点单没有开启' });
    } else if (tag || room) {
      guestAt(tag, room)
        .then((g) => void arrive.current({ kind: 'guest', g, ...(fromRoom && g.deliverRoom === fromRoom.code ? { room: fromRoom } : {}) }, true))
        .catch((e: unknown) => toast({ tone: 'error', title: '没找到这位客人', body: errorMessage(e) }));
    }
    const next = new URLSearchParams(params);
    for (const k of ['table', 'tag', 'room', 'outlet', 'backRoom', ...ROOM_SPOT_PARAMS]) next.delete(k);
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
        ? '↑ ↓ 选 · Enter 退这道 · C 催单 · S 上菜 · F2 等叫 / 起菜 · F3 加急 · F7 全部等叫 / 起菜 · Tab 没上的 / 全部 / 同组 · Esc 关'
        : !target
          ? '感应手牌，或敲手牌号 / 桌号 / 房号回车；也可以先敲菜名首字母'
          : '敲菜名首字母回车加入（hl 2 = 2 份）；空着回车 = 下单；敲牌号 = 换人';
  const mainText =
    problem ??
    (wantSeat
      ? `「${wantSeat.name}」是餐厅的菜：先选桌`
      : `下单 ${cart.length} 道 · ${dueText(due)} · ${target!.kind === 'table' ? `记到桌 ${target!.name}` : roomOrder && spot ? `记到房 ${spot.code}（手牌 ${target!.g.tagCode}）` : seat ? who : `挂手牌 ${target!.g.tagCode}`}`);

  const returnHref = spot ? `${spot.back}?rk=${encodeURIComponent(spot.key)}` : backTo;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="order-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-paper-2 px-6 py-2.5">
        {returnHref && (
          <Button size="sm" variant="secondary" onClick={() => navigate(returnHref)} data-testid="order-back-room">
            返回房间
          </Button>
        )}
        <h1 className="text-[16px] font-bold">下单</h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
      </header>
      <main ref={mainRef} className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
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
                    setMeal(null);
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
            {tiers.floorsOn && (
              <FloorPicker
                zones={zones}
                text={tiers.floorText}
                value={tiers.deviceZone}
                onPick={(id) => {
                  tiers.setDeviceFloor(id);
                  setGroup(ALL);
                  autoFocusField(inputRef.current);
                }}
              />
            )}
          </div>
          {mealTabs.length > 0 && <MealTabs tabs={mealTabs} at={atMeal} now={tiers.nowMeal} browsing={browsing} onPick={pickMeal} />}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="order-groups">
            {[ALL, ...groups].map((g) => (
              <button
                key={g || '*'}
                type="button"
                onClick={() => setGroup(g)}
                aria-pressed={!searching && g === atGroup}
                className={cn('h-8 rounded-full border px-3 text-[13px] font-semibold', !searching && g === atGroup ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2')}
              >
                {g || '全部'}
              </button>
            ))}
            <span className="text-[12px] text-ink-3">
              <Kbd>←</Kbd> <Kbd>→</Kbd> 换分类
            </span>
            {searching && (
              <span className="ml-auto text-[12.5px] font-semibold text-yuzu-deep">
                正在搜「{parts?.[1]?.trim()}」{qty > 1 ? ` × ${qty}` : ''}，不分出品口
              </span>
            )}
          </div>
          {sheet && (
            <OrderSheet
              sheet={sheet}
              rows={sheetRows}
              cur={sheetPick.row}
              groupSum={groupSum}
              onPick={sheetPick.pick}
              onTab={() => void sheetTab()}
              onClose={closeSheet}
              onVoid={() => void voidRow()}
              onRush={() => void sheetAct('rush')}
              onServe={() => void sheetAct('serve')}
            />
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
                    const on = searching && i === hitPick.row;
                    const specTags = [d.spec, ...fixedMethodBadges(methodOptionsOf(d), d.methodGroups ?? [])].filter(Boolean);
                    const small =
                      why ??
                      roomSetSmall(d) ??
                      (d.remaining !== null
                        ? `剩 ${d.remaining} 份`
                        : d.priceMode === 'open'
                          ? '点的时候填价'
                          : d.priceMode === 'weight'
                            ? '按斤称'
                            : d.combo?.length
                              ? `含 ${d.combo.map((c) => c.name).join('、')}`
                              : needsOptions(d)
                                ? [...specTags, ...(d.methodGroups ?? []).map((g) => g.name), d.addons?.length ? '加料' : ''].filter(Boolean).join(' · ') || '可选做法'
                                : [...specTags, searching ? orderOutletLabel(d.outlet, can) : d.group].filter(Boolean).join(' · '));
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => void add(d)}
                        disabled={!!why}
                        title={d.roomSet ? `含 ${roomSetParts(d)}` : `出品档口：${d.stationName}`}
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
                        {d.roomSet && <span className="mt-0.5 line-clamp-2 text-[12px] text-ink-2">{roomSetParts(d)}</span>}
                        <span className="num mt-auto self-end text-[14px] font-bold">
                          {menu.data?.rules.fruitFree && d.outlet === 'fruit' ? '免费' : d.priceMode === 'open' ? '时价' : d.priceMode === 'weight' ? `${formatYuan(d.price)}/斤` : formatYuan(d.price)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {searching && <OffSaleHint dish={hits[hitPick.row]} from="点单" />}
                {!shown.length && (
                  <div className="px-1 py-6 text-center text-[13px] text-ink-3">
                    <p>{searching ? `没有找到「${parts?.[1]?.trim()}」` : '这一类没有能卖的'}</p>
                    {!searching && tiers.deviceZone && (
                      <Button size="sm" variant="secondary" className="mt-2" onClick={() => tiers.setDeviceFloor(null)} data-testid="order-floor-reset">
                        当前按「{tiers.deviceZone.name}」筛着，点此查看全部楼层
                      </Button>
                    )}
                  </div>
                )}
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
        <section ref={cartRef} className="flex min-h-0 w-full flex-col rounded-[14px] border border-line bg-card lg:w-[clamp(300px,35cqw,440px)] lg:shrink-0" data-testid="order-cart">
          {!target ? (
            <div className="px-4 py-4 text-[13px] text-ink-2">
              <h2 className="text-[15px] font-bold text-ink">这一单</h2>
              <p className="mt-2">在底部输入框感应手牌，或敲手牌号、桌号、房号再回车，然后点菜。</p>
              <p className="mt-1.5 text-ink-3">餐费挂在手牌上，最后在收银台一起结；已开台的桌记在桌上，在桌台页结账。</p>
            </div>
          ) : (
            <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-2 border-b border-line px-4 py-3" data-testid="order-target">
              <h2 className="min-w-0 truncate text-[15px] font-bold">
                {target.kind === 'guest' ? (target.room ? `房 ${target.room.code}` : `手牌 ${target.g.tagCode}`) : `桌 ${target.name}`}
                <span className="ml-2 text-[12.5px] font-normal text-ink-3">
                  {target.kind === 'guest'
                    ? target.room
                      ? `手牌 ${target.g.tagCode} · ${target.g.guest}`
                      : `${target.g.guest}${target.g.roomNo ? ` · 房 ${target.g.roomNo}` : ''}`
                    : `桌台结账 · ${target.guests} 位${target.label ? ` · ${target.label}` : ''}`}
                </span>
              </h2>
              <DeskPresenceNote {...deskTarget} className="order-last basis-full" />
              {/* 1205-13：滴手牌看得到入场时间与在场时长 */}
              {target.kind === 'guest' && <GuestStay checkedInAt={target.g.checkedInAt} className="order-last basis-full" />}
              <span className="num shrink-0 text-[12.5px] text-ink-3">{count} 份</span>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={clearCart}
                  className={cn(
                    'tap relative h-8 shrink-0 self-center rounded-full border px-3 text-[12.5px] font-semibold',
                    armed ? 'border-clay bg-clay-soft text-clay' : 'border-line bg-paper-2 text-ink-2',
                  )}
                  data-testid="order-clear"
                >
                  {armed ? '再点一下清空' : '清空'}
                </button>
              )}
            </div>
          )}
          {target?.kind === 'guest' && (
            <div className="shrink-0 px-3 pt-2">
              <GuestNoteStrip visitId={target.g.visitId} />
              {/* 2026-12-04 收银需求 10：团队手牌的套餐与备注 */}
              <TeamCard visitId={target.g.visitId} className="mt-1.5" />
              {target.g.roomNo && !target.g.deliverRoom && (
                <button
                  type="button"
                  onClick={() => frozen() || setToRoom((x) => !x)}
                  aria-pressed={toRoom}
                  className={cn('mt-1.5 h-8 rounded-full border px-3 text-[12.5px] font-semibold', toRoom ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2')}
                  data-testid="order-to-room"
                >
                  {toRoom ? `送到客房 ${target.g.roomNo}（出品单写房号）` : `送到客房 ${target.g.roomNo}？点一下`}
                </button>
              )}
              <RoomLine g={target.g} spot={!!spot} />
              <SeatLine
                open={openSeat}
                seat={seat}
                lacks={lacksSeat(target, seatRules) && outlets.some((o) => o.key === 'restaurant')}
                onToggle={() => frozen() || tableDish || setOffSeat(seat ? seat.sessionId : null)}
              />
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
                  </span>
                  <span className="num text-[13px] text-ink-2">{l.weight ? weightText(l.weight) : `× ${l.quantity}`}</span>
                  {freeFruit(l.dish, menu.data?.rules) ? (
                    <span className="w-[84px] text-[14px] font-bold">免费</span>
                  ) : (
                    <Money cents={unitOf(l, l.dish) * l.quantity} className="w-[84px] text-right text-[14px] font-bold" />
                  )}
                </span>
                {(() => {
                  const d = l.dish;
                  const small = d ? composeLineNote({ methods: pickedMethods(methodOptionsOf(d), l.methods ?? []), swaps: comboChoice(d.combo ?? [], l.swaps).texts, note: l.note }) : l.note;
                  const priced = l.custom ? `临时项目 · ${l.custom.stationName}` : d?.priceMode === 'open' ? '时价' : l.weight && d ? `每斤 ${formatYuan(l.customPrice ?? d.price)}` : '';
                  return small || priced ? <span className="mt-0.5 block text-[12.5px] text-ink-3">{[priced, small].filter(Boolean).join(' · ')}</span> : null;
                })()}
                {(FLAGS.some((f) => l[f]) || !!l.holdParts?.length) && (
                  <span className="mt-1 flex flex-wrap gap-1">
                    {[...FLAGS.filter((f) => l[f]).map((f) => FLAG_LABELS[f]), holdPartsText(l.dish, l.holdParts)].filter(Boolean).map((t) => (
                      <span key={t} className="rounded-full bg-yuzu-soft px-2 py-0.5 text-[12px] font-semibold text-yuzu-deep">
                        {t}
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
                    onClick={() => pressKey(k.key)}
                    className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold text-ink-2"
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
              {cart[cur] && !cart[cur]!.addonOf && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="order-quick-notes">
                  <span className="text-[12px] text-ink-3">常用口味</span>
                  {QUICK_NOTES.map((w) => {
                    const on = hasNote(cart[cur]!.note, w);
                    return (
                      <button
                        key={w}
                        type="button"
                        onClick={() => quickNote(w)}
                        aria-pressed={on}
                        className={cn('tap relative h-8 rounded-full border px-2.5 text-[12.5px] font-semibold', on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2')}
                      >
                        {w}
                      </button>
                    );
                  })}
                </div>
              )}
              <PendingPanel op={op} onResolved={resolved} />
              <DishBlockedNotice state={op.state} from="点单" />
            </div>
          )}
          <div className="shrink-0 px-3 pb-3">
            <NoPaperCart dishes={unseen} />
            <Button
              variant="primary"
              size="lg"
              className="h-auto min-h-14 w-full py-2 text-[16px] whitespace-normal"
              onClick={() => void submit()}
              disabled={!!problem || op.busy || latch.busy}
              data-testid="order-go"
            >
              {op.busy || latch.busy ? '正在下单…' : mainText} {!problem && <Kbd>Enter</Kbd>}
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
      <OrderBar
        main={mainRef}
        cart={cartRef}
        dishes={cart.length}
        total={total}
        note={problem ?? who}
        go={op.busy || latch.busy ? '正在下单…' : wantSeat && !problem ? '先选桌' : '下单'}
        disabled={!!problem || op.busy || latch.busy}
        onGo={() => void submit()}
      />
      {/* 底部：左输入框 + F 键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="order-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <DeskInput
            id="order"
            kit={kit}
            keys={{ onInput: onAskInput, onInputKey: kit.onInputKey }}
            inputRef={inputRef}
            label={finding ? '查找中' : label}
            text={text}
            onText={(v) => setText(v.slice(0, 30))}
            placeholder={placeholder}
            name="手牌号、桌号、房号，或菜名首字母"
            onSubmit={() => void enter()}
          >
            {asCode && !kit.ask && <span className="shrink-0 text-[12.5px] text-ink-3">回车：找手牌 / 桌号 / 房号</span>}
          </DeskInput>
          {/* 窄屏（商米 V3）也排出来，一行横着滑：点菜单、整单备注只在这里 */}
          <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:overflow-visible md:pb-0" data-testid="order-fkeys">
            {KEYS.filter((k) => !k.line).map((k) => (
              <KeyChip key={k.key} k={k} className="shrink-0" />
            ))}
            <span className="ml-1 hidden text-[12px] text-ink-3 md:inline">
              <Kbd>Tab</Kbd> 换出品口 · <Kbd>Enter</Kbd> {text ? '加菜 / 找人' : '下单'} · <Kbd>Esc</Kbd> 返回
            </span>
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[440px]" data-testid="order-ask">
          <AskPanel kit={kit} />
          {picking && !kit.ask && <PickPanel picking={picking} onAt={(k) => setPicking({ ...picking, at: k })} onPick={pickOpt} onNext={() => void pickNext()} onCancel={dropPick} />}
        </div>
      </footer>
    </div>
  );
}

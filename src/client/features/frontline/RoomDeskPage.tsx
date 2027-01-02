/**
 * 前端线第二波（docs/FRONTLINE.md 第 8 节）：房态新版。8.3.23 换到原地址 /crm/room-center、旧版删了（店主 2026-12-03 QM9、QM10），
 * /crm/new/rooms 与 /crm/room-center-old 跳回原地址（查询参数照带）。
 * 照「收银员工作台」demo 的房态页整页重做：左边房间卡片，右边一栏常驻（这一单 / 选中这间房的详情、技师牌、今天的预约单），
 * 底部一个输入框走到底，需要追问时在右下就地问一句；除柚子的当场授权以外不弹窗。
 *
 * 需求方 2026-11-30 定：详情在右栏常驻；输入框把手牌、房号、技师、项目都查一遍，对上不止一个就地问；
 * 派钟、上钟、下钟、加钟、退钟、换技师从钟房搬到这一页；8.3.57 起排队的钟（F3 选「等现在的项目做完再做」）、安排记录（jl，能改做完的安排）也在这一页；
 * 等候名单、批量安排暂未开放（清单在 docs/FRONTLINE_ROOMS_API.md）。
 * 没有空闲技师时：有空房就先开房候排（柚子 8.2.37），有技师了按 F9 补排；没有空房要排队（等候名单）暂未开放。
 * 选了排第一以外的技师，就地问是客人点名（点钟）还是轮钟改派（写原因），照柚子。
 * 技师到房核对手牌（柚子 8.2.37，店主定的固定环节）：F5 对要核对的钟先问客人的手牌号（技师自己填），对上了才开始计时。
 *
 * 接口都用柚子现有的（/api/room-center、/api/clockroom 及其动作），写操作走「结果待确认」（frontdesk/pending.tsx）。
 * 8.3.23 换到原地址之前补的（docs/FRONTLINE_ROOMS.md 第 2.10 节）：登记时 F6 选开始时间、房内点单记录（dj）与撤点单（cd）、派对房撤单（cf）；
 * 第二批：各处选填的说明、备注，双价项目选资深价，搜客人姓名，右键改房态，「结果待确认」的「去处理」与地址上的筛选，房间历史看全部，
 * 到房核对异常点房号选中那间，预订一行的「去预约看板」。这一单在 roomDeskArrange.ts，筛选在 RoomDeskFilters.tsx。
 * 第三批：平面图视图（pm、?view=map，含人员位置，floormap/FloorMap.tsx）、房号倒序、客房改房态和撤回（ch）、按预约入住（?booking=）、
 * 客房详情的时间线（客房输 ls，RoomDeskTimeline.tsx）。旧版房态的目录（room-center/、rooms/）8.3.23 删了。
 * 8.3.42（QM13）：没有房间的钟列在房间卡片上方，选房间、上钟、下钟，输 wf 也行（roomDeskLoose.tsx，docs/FRONTLINE_ROOMS.md 第 2.11 节）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { Search } from 'lucide-react';
import { itemDurationText } from '@shared/catalog';
import type { ClockroomBoard } from '@shared/clockroom';
import type { ServiceItem } from '@shared/types';
import { formatYuan } from '@shared/money';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import type { RoomOrderOutlet } from '@shared/room-orders';
import { ROOM_STATUS_LABELS, type RoomCard as Room, type RoomCenterBoard, type RoomGuestLookup, type RoomGuestView, type RoomSellerLookup, type RoomTagAlert } from '@shared/room-center';
import { normalizeTagCode } from '@shared/frontdesk';
import { toHalfWidth } from '@shared/halfwidth';
import { MAX_ROOM_TIMELINE_DAYS } from '@shared/rooms';
import { api, errorMessage } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { useLivePoll } from '../../lib/livePoll';
import { useServerNow } from '../../lib/serverClock';
import { autoFocusField, keyed, noKeys } from '../../lib/keysMode';
import { useCan, useSession } from '../../lib/session';
import { cn, isTypingTarget } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Kbd, Notice, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { clockroomKey, foundPosted, lookupRoomCard, useClockFollowsRooms, useRefreshRoomCenter, useRoomAction, useRoomCenter } from './roomQueries';
import { TodayBookings } from './TodayBookings';
import { AskPanel, DeskInput, typeIntoInput, useAsk } from './deskKit';
import { defaultSwipeTarget, useDeskCardSwipe, type CardMessage, type DeskCardHit } from './deskCard';
import { useAskHold } from './deskDigitPick';
import { swipePaused } from './deskTagText';
import { canSeeRooms } from '../../components/storeNav';
import { FRONTLINE_PATHS, LEISURE_ROOMS_PATH } from './frontlinePaths';
import { LeisureSwitch } from './LeisureSwitch';
import { FloorMapView, type MapAction } from '../floormap/FloorMap';
import {
  actButton,
  actGrid,
  AwaitLateBar,
  BookingBox,
  HotelPending,
  IdleBox,
  KeyButtons,
  OrderBox,
  RecentBox,
  ResumeBox,
  RoomDetailBox,
  RoomGrid,
  RoomHistoryBox,
  TagAlertsBar,
  TechBox,
} from './RoomDeskSide';
import { feeConfirmActs, RoomFeeConfirmBox } from './RoomFeeConfirmBox';
import { RoomTimelineBox } from './RoomDeskTimeline';
import { DEPARTMENT_LABELS, RoomFilterBars, useRoomFilters } from './RoomDeskFilters';
import type { RoomDepartment } from '@shared/room-center-rules';
import { OpErrorNotice } from './roomDeskConflicts';
import { GuestProfileBox } from './roomDeskGuest';
import { historyWhy, parseDateRange, parseResume, resumeRoomOf, roomsByGuestName, tabElsewhere, type ResumeAt } from './roomDeskMerge';
import { invalidateBookingQueries, openTechBookingInDesk, OrderBookingBanner, useRoomBookingParam } from './roomDeskBooking';
import { useHotelOps } from './roomDeskHotel';
import { useSidePanel } from './roomDeskSidePanel';
import { useRoomOps } from './roomDeskOps';
import { justDone, useRoomSel } from './roomDeskSel';
import { useDesk1211 } from './roomDesk1211';
import { awaitIsLate } from '@shared/room-center-1211';
import { useRoomExtras, useRoomFromUrl } from './roomDeskExtras';
import { newOrder, useArrange } from './roomDeskArrange';
import { OrderPickDialogs } from './roomArrangePickers';
import { attachNightSlip, NightSlipDraft } from './NightSlip';
import { seatsLeft } from './roomDeskCrm';
import { ROOM_WAITS_PATH, useRoomWaitsBridge, WaitPendings, WaitsBar, WaitsEntryButton } from './RoomDeskWaits';
import { hallOrder } from './roomDeskHall';
import { askNextRoom, goElsewhere } from './roomDeskLeave';
import { RoomOrdersBox, useOrderVoid } from './roomDeskOrders';
import { useFeeRevokeGrant } from './roomDeskFeeGrant';
import { HeldNote, useRoomHolds } from './roomDeskHolds';
import { LooseClocksBar, useLooseClocks } from './roomDeskLoose';
import { roomOrderTarget, useRoomOrderOutlets } from './roomOutlets';
import { useCartPicker } from './roomCartPicker';
import { RoomCallAlerts, canViewRoomCalls } from './RoomCallAlerts';
import { GuestMassageAlerts, canViewGuestMassageOrders } from './GuestMassageAlerts';
import { RoomRecordsDialog, type RecordsRoom } from './RoomRecordsPanel';
import {
  askNote,
  askTag,
  awaitingOf,
  canHost,
  canHostByHand,
  canKeepRooms,
  chargeableRoom,
  enterEndsUsageDirectly,
  failText,
  feeActionsOf,
  HOTEL_NO_ITEMS,
  hotelBlocks,
  noHostBlocks,
  noHostText,
  createDigitHold,
  isPartyHost,
  isServiceRoom,
  KEEP_ROOMS_WHY,
  projectRoomActions,
  openSessionsOf,
  opensLikeTable,
  partyOpen,
  roomCardProblem,
  roomChargeTargets,
  ROOM_COMMANDS,
  ROOM_KEYS,
  roomItemsFor,
  roomName,
  splitTokens,
  stateHintOf,
  tagAskOf,
  tagLike,
  tagOptionsOf,
  techLabel,
  techPick,
  type RoomCommand,
} from './roomDeskModel';
import { roomDiningHref, roomOrderHref } from './orderDeskRoom';
import { DeskSideDrawer, DeskSideToggle, useStackHeight } from './DeskSideDrawer';
import { leisureDesk, type LaterPreset, type LeisureLater } from './roomDeskLeisure';
import { clockToggle } from './roomDeskClock';

/** 价目还没取到时（「这一单」的项目表跟着它算，给同一个空表免得每次重算） */
const NO_ITEMS: ServiceItem[] = [];
/** 选中一间以后再做的（右键改房态，平面图上点的开房、退房、改房态、开单、结束、撤单；休闲娱乐页刷手牌开、结束的，roomDeskLeisure.ts） */
type Later = 'menu' | 'checkin' | 'checkout' | 'housekeep' | 'open' | 'cancel' | 'stay' | 'gone' | LeisureLater;
/** 客房详情「换日子」那一问：敲的是日期（「2026-11-01 2026-11-30」至少 8 个字，手快时像慢的读卡器），这一问里不认刷卡 */
const RANGE_ASK = '客房详情 · 换日子';

/**
 * dept：这一页是哪个部门（板块）——侧栏「康美养生」（/crm/room-center）与休闲娱乐的「房间」（/crm/leisure/rooms）是同一个页面，
 * 只看各自部门的房间（第二份文档需求 3，店主 2026-12-09）
 */
export function RoomDeskPage({ dept = 'kangmei' }: { dept?: RoomDepartment }) {
  const session = useSession();
  const toast = useToast();
  const can = useCan();
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const kit = useAsk(inputRef);
  const navigate = useNavigate();
  const boardQ = useRoomCenter();
  const board = boardQ.data;
  const dispatcher = can('technician.dispatch');
  /**
   * 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 58 节，改第 57 节）：没有钟房派钟、有「项目安排」与前台操作的账户（康美部）在这里刷手牌、敲牌号、
   * 点空房的「开房」，就在这一页开这一单（与钟房同一套步骤，出单照「项目安排」一位出，roomDeskArrange.ts 的 arrangeOnly）；「项目安排」只管几位一起来的。
   * 这一页的卡片照旧只看房态与手牌号（FT-13）
   */
  const arranger = !dispatcher && can('room.arrange') && session.technicians;
  /** 退房、换房、撤房、有客人的房间转待清（走退房）：钟房派钟，或「房间调度」（店主 2026-12-16 给康美部，docs/CRM_ROOM_FLOW.md 第 60、61 节） */
  const turnover = dispatcher || can('room.dispatch');
  const roomActions = dispatcher || can('room.session');
  /** 改房态、维修、派清房员 / 查房员：客房打扫、维修，或房间调度（第 61 节；客房照旧只认前一样） */
  const keeps = (r: Pick<Room, 'hotel'>) => canKeepRooms(can, r);
  const clockOn = (roomActions || arranger) && session.technicians;
  const clock = useQuery({ queryKey: clockroomKey, queryFn: () => api.get<ClockroomBoard>('/api/clockroom'), enabled: clockOn });
  // 20 秒取一次（QM13）：收银台、钟房派的没有房间的钟要列出来；房间里的钟跟着房态看板走
  useLivePoll(
    async (isLive) => {
      if (clockOn && isLive()) await clock.refetch({ cancelRefetch: false });
    },
    [clockOn],
    { intervalMs: 20_000 },
  );
  const catalog = useCatalog();
  const refresh = useRefreshRoomCenter();
  const now = useServerNow(board?.serverTime, 20_000);
  /** 房间卡片那一片用的「现在」：取到 10 秒，敲字重画页面时不变（useServerNow 每次重画都是新的毫秒数），RoomGrid 才不跟着重画 */
  const gridNow = Math.floor(now / 10_000) * 10_000;
  // 出单员默认是自己（照 demo）；柚子登记与补单要核对出单员的工号
  const seller = useQuery({
    queryKey: ['room-center', 'seller', session.staff.username],
    queryFn: () => api.get<RoomSellerLookup>(`/api/room-center/seller?no=${encodeURIComponent(session.staff.username)}`),
    enabled: (dispatcher && can('frontdesk.operate')) || arranger || can('room.session'),
    retry: false,
    staleTime: 60_000,
  });

  const { selKey, setSelKey, stays } = useRoomSel();
  /** 平板竖屏 / 窄屏（< 1024px）右侧抽屉是否打开（方案 A：点房间或触发流程立即滑出，不把详情压到最底） */
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [text, setText] = useState('');
  const [recent, setRecent] = useState<{ text: string; roomKey: string | null; at: number } | null>(null);
  const [alertBusy, setAlertBusy] = useState<number | null>(null);
  /** 留给排队等房客人的房间（1206-05）：房间卡片上写「留给 H012」 */
  const heldTags = useMemo(() => new Map((board?.waits ?? []).flatMap((w) => (w.heldSpaceId === null ? [] : [[w.heldSpaceId, w.tagCode] as const]))), [board?.waits]);
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const fail = (title: string, e: unknown, act?: string) => toast({ tone: 'error', ...failText(title, e, act) });
  const bad = (title: string, body?: string) => toast({ tone: 'error', title, body });

  const rooms = useMemo(() => board?.rooms ?? [], [board]);
  const showMoney = !board?.statusOnly;
  // 筛选（RoomDeskFilters.tsx）：地址上的 ?tab= ?status= ?overnight=1 ?zone= 照旧版认，改了写回地址（R-13）
  const [params, setParams] = useSearchParams();
  // 第二份文档需求 3：旧链接 ?dept=leisure、或地址上的房型页签全在另一个部门的，带着地址跳到那一页（下面 return 之前）
  const away = dept === 'kangmei' && params.get('dept') === 'leisure' ? 'leisure' : board ? tabElsewhere(params, board, dept) : null;
  const leaving = !!away && away !== dept;
  const f = useRoomFilters({ board, rooms, now, gridNow, showMoney, params, setParams, no, dept, leaving });
  const { shown, cats } = f;
  const sel = shown.find((r) => r.key === selKey) ?? rooms.find((r) => r.key === selKey) ?? null;
  /**
   * 点房间卡片：选中（open 时光标回到输入框）。不随敲字变，房间卡片那一片敲字时不重画（RoomGrid）。
   * iPad（不用快捷键，lib/keysMode.ts）不放回光标：点一下就弹出软键盘、盖住半个屏幕；要敲字时点输入框，刷卡器照样认（全页按键送进输入框）
   */
  const cardNow = useRef<(key: string) => void>(() => undefined); // 正在安排的，点哪间就是选哪间（下面填上 arrange.clickRoom）
  const pickCard = useCallback((key: string, open: boolean) => {
    setSelKey(key);
    setDrawerOpen(true);
    if (open) cardNow.current(key);
    if (open && !noKeys()) inputRef.current?.focus();
  }, []);

  // ── 技师、项目（这一单的算法在 roomDeskArrange.ts，照柚子的登记框） ──
  const techs = useMemo(() => clock.data?.technicians ?? [], [clock.data]);
  useClockFollowsRooms(rooms, () => clock.refetch(), clockOn);
  // 房态优化需求 6：技师牌上标出在做 VIP 客人的
  const vipSessions = useMemo(() => new Set(rooms.flatMap((r) => r.guests.filter((g) => g.vip).flatMap((g) => g.sessions.map((x) => x.id)))), [rooms]);
  const sessionInfo = useMemo(() => new Map((clock.data?.sessions ?? []).map((s) => [s.id, s])), [clock.data]);
  const dispatchedAt = (id: number) => sessionInfo.get(id)?.createdAt ?? null;
  const plannedEndOf = useCallback((id: number) => sessionInfo.get(id)?.plannedEnd ?? null, [sessionInfo]);
  const itemsFor = (zone: RoomGuestLookup['zone'] | null) => roomItemsFor(catalog.data?.items ?? [], zone);

  const state = useRoomAction(sel ?? { spaceId: null, code: '' }, 'space_state');
  const moves = useRoomAction(sel ?? { spaceId: null, code: '' }, 'space_dispatch');
  /** 房里客人的记账动作（加钟、加项目、换技师、换项目）：按客人认「结果待确认」，提交时带 visitIds */
  const guestOp = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: null, claim: 'panel', staffName: session.staff.displayName, pick: foundPosted });
  /** 同房加人：按了 F8、还没刷第 2 位客人的手牌时记着是哪一间 */
  const [joinRoom, setJoinRoom] = useState<string | null>(null);
  // 先占住（防并发 BK19，roomDeskHolds.tsx）：别处正在用的房间写谁在用，自己选中的替自己占着
  const holds = useRoomHolds({ kit, rooms, clock: clock.data, no, bad, refetch: () => boardQ.refetch(), refetchClock: () => clock.refetch(), join: { key: joinRoom, clear: () => setJoinRoom(null) } });
  const say = (title: string, body: string | undefined, roomKey: string | null) => {
    setRecent({ text: body ? `${title}。${body}` : title, roomKey, at: Date.now() });
    toast({ tone: 'success', title, body });
    if (roomKey && stays(selKey, roomKey)) {
      setSelKey(roomKey);
      setDrawerOpen(true);
      // 派到的房间被页签、状态筛选挡住时放开，让它看得见（照 demo）
      f.reveal(
        rooms.find((x) => x.key === roomKey),
        true,
      );
    }
  };
  /** 详情里直接切换过夜、补传留夜确认单、查房内消费/打单、房内零售杂项、房态补单的权限判断 */
  const canNight = (dispatcher && can('frontdesk.operate')) || can('room.session');
  const canRoomBill = can('frontdesk.read') || can('room.session') || can('room.dispatch');
  const canRoomGoods = can('frontdesk.operate') || can('room.session') || can('room.dispatch');
  const canRoomBackfill = can('room.session') || (can('frontdesk.backfill') && dispatcher && can('frontdesk.operate'));
  /** 第二份文档需求 8：详情里切换过夜（带操作编号，与换技师、换房同一类 space_dispatch：超时进「结果待确认」，详情里那块照常处理） */
  const toggleNight = async (r: Room, g: RoomGuestView) => {
    if (r.spaceId === null || moves.busy || moves.locked) return;
    const to = g.overnight ? '不过夜' : '过夜';
    const ok = await moves.run('overnight', { visitId: g.visitId, overnight: !g.overnight }, `过夜（${r.code}）手牌 ${g.tagCode}：改为${to}`);
    if (ok) say(`手牌 ${g.tagCode} 改为${to}`, g.overnight ? '钟都做完以后照后台设的分钟数自动转待清' : '过夜的客人钟做完不自动转待清，第二天前台退房', r.key);
  };
  /** 详情里给过夜的客人补传留夜确认单（钟房、前台、客房保洁与康美 room.session 都能传，服务端同样核对） */
  const canSlip = can('room.session') || (!board?.statusOnly && (dispatcher || can('frontdesk.operate') || can('room.housekeep')));
  const addSlip = async (r: Room, g: RoomGuestView, photo: { id: number }) => {
    if (r.spaceId === null || g.registrationId === null) return;
    refresh(await attachNightSlip(r.spaceId, g.registrationId, photo.id));
  };

  const arrange = useArrange({
    kit,
    holds,
    board,
    arrangeOnly: arranger,
    canOverrideRoomFit: can('room.arrange'),
    rooms,
    sel,
    techs,
    clock: clock.data,
    catalogItems: catalog.data?.items ?? NO_ITEMS,
    seller,
    staffName: session.staff.displayName,
    now,
    say,
    no,
    bad,
    fail,
    refresh,
    cleared: () => setText(''),
    focusInput: () => autoFocusField(inputRef.current),
    onBookingUsed: () => invalidateBookingQueries(qc),
  });
  const { order, setOrder, item, op, waitOp } = arrange;
  cardNow.current = (key) => arrange.clickRoom(rooms.find((r) => r.key === key));

  // 按预约入住（客房 R-20）或按技师预约选房派钟（店主 2026-12-16）：认过 ?booking= 就从地址上去掉
  const qc = useQueryClient();
  const { forBooking, setForBooking } = useRoomBookingParam({
    bookingSig: params.get('booking'),
    boardReady: !!board && !catalog.isPending && (!clockOn || !clock.isPending), // 价目、钟房都到了（或取不到）再套用技师预约，不然项目与技师带不进来
    onHotelBooking: (bk) => (f.goHotel(), no(`预约 ${bk.bookingNo} 到店`, '选中一间空闲的客房回车入住（同房型的空房已标出）')),
    onTechBooking: (bk, guest) =>
      openTechBookingInDesk({ bk, guest, rooms, sel, canHost: canHostByHand, setSelKey, no, apply: (b, g, rk) => arrange.applyBooking(b, newOrder(g, rk)), refetchClock: () => void clock.refetch() }),
    onError: fail,
    onToast: (tone, title, body) => toast({ tone, title, body }),
  });
  const hotel = useHotelOps(sel, {
    kit,
    holds,
    staffName: session.staff.displayName,
    canOperate: can('room.operate'),
    canHousekeep: can('room.housekeep'),
    now,
    say,
    no,
    fail,
    refresh: () => refresh(),
    bookingDone: () => {
      setForBooking(null);
      void qc.invalidateQueries({ queryKey: ['bookings'] });
    },
  });

  /**
   * 敲了（或刷到）一位在店客人的手牌：已经登记在房里的选中那间、说一句；没登记的开一单（按了 F8 同房加人的，房间就是那一间）。
   * 正在给别的客人安排时不换人，返回 false
   */
  const openGuest = (g: RoomGuestLookup, into?: string): boolean => {
    // 退到「手牌」那一步（Esc，需求 7）时刷了另一位：换人，项目、房间这些都留着
    const swap = !!order && order.guest.visitId !== g.visitId && order.back === 'guest';
    if (order && order.guest.visitId !== g.visitId && !swap) {
      no(`正在给手牌 ${order.guest.tagCode} 安排`, keyed('一次排一位：先回车派掉这一单，或 Esc 退回', '一次排一位：先派掉这一单，或点「上一步」退回'));
      return false;
    }
    if (g.registeredIn && !(g.canLeave && (swap || into || joinRoom))) {
      const at = rooms.find((r) => r.guests.some((x) => x.visitId === g.visitId));
      if (at) setSelKey(at.key);
      if (at && g.canLeave) {
        void askNextRoom(kit, g, at, { stay: (x) => void ops.arrangeRoomItem(at, x), go: () => openGuestNow.current({ ...g, registeredIn: null }) });
        return true;
      }
      const open = at ? openSessionsOf(at).filter((x) => x.g.visitId === g.visitId) : [];
      no(`手牌 ${g.tagCode} 在 ${g.registeredIn}${open.length ? `：${open.map((x) => x.s.itemName).join('、')}` : ''}`, '已经选中那间房；同一位客人同时只登记在一间房（要去别的房先退房或换房）');
      return true;
    }
    if (swap) {
      arrange.swapGuest(g);
      no(`换成手牌 ${g.tagCode}`, '项目、房间这些照旧；回车往下走');
    } else if (into || joinRoom) {
      // into：休闲娱乐页给开着的轰趴房里的客人安排康美项目（店主 2026-12-16），与 F8 同房加人一样房间就是那一间、不换房
      setOrder(newOrder(g, into ?? joinRoom, true));
      setJoinRoom(null);
    } else setOrder(newOrder(g, order?.roomKey ?? (sel && canHostByHand(sel) ? sel.key : null))); // 点了一间空房（维修的也算，手动选的，第 70 节）再刷手牌：默认就是这间（需求 5）
    void clock.refetch();
    return true;
  };
  const openGuestNow = useRef(openGuest);
  openGuestNow.current = openGuest;
  /** 康美部点空房的「开房」（店主 2026-12-16，iPad 上不用刷卡器也能开）：问手牌，查到就在这一页开这一单，房间默认就是这间 */
  const openByTag = async () => {
    const v = await askTag(kit, { title: '开房', prompt: `${sel ? roomName(sel) : ''}：刷手牌或敲牌号`, placeholder: '手牌号' });
    if (!v?.trim()) return;
    try {
      openGuestNow.current(await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(normalizeTagCode(v))}`));
    } catch (e) {
      fail(`手牌 ${normalizeTagCode(v)}`, e);
    }
  };

  const canWaitOps = (dispatcher && can('frontdesk.operate')) || arranger;
  const waitsBridge = useRoomWaitsBridge({
    board,
    rooms,
    params,
    setParams,
    now,
    kit,
    order,
    setOrder,
    focusInput: () => inputRef.current?.focus(),
    refetchClock: () => void clock.refetch(),
    onSelectRoom: (r) => {
      setSelKey(r.key);
      f.reveal(r, true);
    },
    onOpenGuest: (g, into) => openGuestNow.current(g, into),
    refresh,
    no,
    say,
    fail,
  });

  /** 休闲娱乐「房间」页刷到手牌（leisureTag，定义在下面，选中一间以后再做的那一段旁边）：输入框、刷卡都经它 */
  const leisureTagNow = useRef<(tag: string, g: RoomGuestLookup | null) => boolean>(() => false);
  /** 能按手牌查客人（服务端 /api/room-center/guest：钟房派钟或项目安排） */
  const canLookup = dispatcher || can('room.arrange');
  const [alertsRef, alertsH] = useStackHeight(); // 右上角的提醒占多高，右栏往下让开
  // 店主 2026-12-21（第 76 节）：棋牌房、轰趴房的开房登记、轰趴房安排康美项目先选人，右栏就地做（roomDeskSidePanel.tsx）
  const side = useSidePanel({ kit, bad, sel, now, hotel, canLookup, canOperate: can('room.operate'), no, openGuest: (g, into) => openGuestNow.current(g, into) });
  /** 输入框里的一样东西：手牌、房号、技师、项目都查一遍；只对上一个直接用，对上不止一个就地问（需求方 2026-11-30 定） */
  const take = async (input: string): Promise<boolean> => {
    // 门店电脑的中文输入法开着全角时敲出来的「Ｆ３０３」「＃０１２」（店主 2026-12-15 真机）：房号、工号、项目都先按半角认（手牌本来就按半角认）
    const tok = toHalfWidth(input);
    const q = normalizeQuery(tok);
    const up = tok.toUpperCase();
    type Hit = { kind: '手牌' | '房间' | '客人' | '技师' | '项目'; label: string; sub?: string; run: () => void | Promise<void> };
    const hits: Hit[] = [];
    /** 像手牌、但不是在店的手牌：别的（房号、技师、项目）也都没对上时才把原因说出来 */
    let tagErr: unknown = null;
    // 休闲娱乐「房间」页没在安排时，手牌照台位走（店主 2026-12-16）：查不了客人的（没有钟房派钟、项目安排）照样能开电竞房、虫洞，服务端核对手牌
    const leisure = dept === 'leisure' && !order;
    const up0 = tok.toUpperCase();
    if (leisure && tagLike(tok) && !canLookup && !rooms.some((x) => x.code.toUpperCase() === up0))
      hits.push({ kind: '手牌', label: `手牌 ${normalizeTagCode(tok)}`, sub: '开台、结束', run: () => void leisureTagNow.current(normalizeTagCode(tok), null) });
    else if (tagLike(tok) && (dispatcher || arranger || (leisure && canLookup))) {
      try {
        const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(normalizeTagCode(tok))}`);
        hits.push({
          kind: '手牌',
          label: `手牌 ${g.tagCode}`,
          sub: g.registeredIn ? `在 ${g.registeredIn}` : g.guest,
          run: () => void (leisure ? leisureTagNow.current(g.tagCode, g) : openGuestNow.current(g)), // 查的时候可能已经刷了别人：按最新的走，不盖掉那一单
        });
      } catch (e) {
        // 不是在店的手牌：接着当房号、技师、项目查；只像手牌、别的都没对上时把原因说出来
        tagErr = e;
      }
    }
    const exact = (x: Room) => x.code.toUpperCase() === up || x.name === tok || x.name === input;
    for (const r of rooms.filter(exact))
      hits.push({
        kind: '房间',
        label: roomName(r),
        sub: ROOM_STATUS_LABELS[r.status],
        run: () => {
          if (order) void arrange.selectRoom(r);
          setSelKey(r.key);
          setDrawerOpen(true);
          f.reveal(r, false);
        },
      });
    // 客人姓名（照旧版房态的搜索，R-10）：没在安排时按客人的称呼、会员名、客房的入住人找房间
    if (!order)
      for (const r of roomsByGuestName(rooms, tok)
        .filter((x) => !exact(x))
        .slice(0, 9))
        hits.push({
          kind: '客人',
          label: roomName(r),
          sub: r.guestText ?? ROOM_STATUS_LABELS[r.status],
          run: () => {
            setSelKey(r.key);
            setDrawerOpen(true);
            f.reveal(r, false);
          },
        });
    const techNo = tok.replace(/^[#＃jJ]/, '').toUpperCase();
    for (const t of techs.filter((x) => x.techNo.toUpperCase() === techNo && (/^[#＃jJ]/.test(tok) || !!order)))
      hits.push({
        kind: '技师',
        label: techPick(t),
        sub: order ? '点钟' : t.busy ? '在忙' : t.state === 'on' ? '空闲' : '不在牌上',
        run: () => {
          if (!order)
            return no(
              `${techLabel(t)}：${t.busy ? (t.busy.status === 'serving' ? '在钟上' : '派了还没到房') : t.state === 'on' ? '空闲' : t.state === 'rest' ? '暂离' : '不在牌上'}`,
              '先刷手牌、定项目再点钟',
            );
          if (!item) return no('先定项目，再点技师');
          return arrange.chooseTech(t.id, true);
        },
      });
    if (!/^[#＃]/.test(tok))
      for (const i of (order ? arrange.itemChoices : itemsFor(null)).filter((x) => matchesQuery(q, [x.name, x.catalogCode ?? ''])).slice(0, 9))
        hits.push({
          kind: '项目',
          label: i.name,
          sub: `${itemDurationText(i)} · ${formatYuan(i.price)}`,
          run: () => arrange.pickItem(i),
        });
    if (!hits.length) {
      if (tagErr) {
        fail(`手牌 ${normalizeTagCode(tok)}`, tagErr);
        return false;
      }
      // 像手牌、却既没有「钟房派钟」也没有「项目安排」：这里不按手牌查客人、不开单，别只说「没有找到」
      if (!dispatcher && !arranger && tagLike(tok)) {
        toast({
          tone: 'error',
          title: `手牌 ${normalizeTagCode(tok)} 不在哪间房里；这里按手牌开单要有「钟房派钟」`,
          body: can('room.arrange') ? '要给客人安排项目、出单，点左边「项目安排」刷手牌' : '请钟房或前台开单',
        });
        return false;
      }
      // 价目里有、却不是「需要技师的项目」的（S2 流程测试 #1）：说清为什么找不到、去哪配，不只说「没有找到」
      const plain = !/^[#＃]/.test(tok) ? (catalog.data?.items ?? []).find((x) => x.active && !x.technicianRequired && matchesQuery(q, [x.name, x.catalogCode ?? ''])) : undefined;
      if (plain) {
        toast({ tone: 'error', title: `「${plain.name}」是普通项目，这里派不了技师`, body: '要派技师，先在后台「技师 → 需要技师的项目」把它勾上' });
        return false;
      }
      toast({ tone: 'error', title: `没有找到「${tok}」`, body: '可以输手牌号、房号、客人姓名、#工号（点钟），或项目名、首字母' });
      return false;
    }
    let hit = hits[0]!;
    if (hits.length > 1) {
      const v = await kit.askFor({
        title: `「${tok}」对上 ${hits.length} 个`,
        prompt: '是哪一个？',
        options: hits.slice(0, 9).map((h, k) => ({ label: `${h.kind} · ${h.label}`, sub: h.sub, value: String(k) })),
      });
      if (v === null) return false;
      hit = hits[Number(v)] ?? hit;
    }
    await hit.run();
    return true;
  };

  /** F5 上钟 / 下钟（roomDeskClock.ts） */
  const toggleClock = clockToggle({
    roomScoped: !dispatcher && roomActions,
    kit,
    say,
    no,
    bad,
    fail,
    refresh,
    refetchClock: () => void clock.refetch(),
  });
  /**
   * 房态动作（柚子现成的）：清洁完成、标待清、恢复使用。标待清、恢复使用照旧版先问一句选填的说明（R-8；恢复使用回车两下 = 不写说明、确认）；
   * note 给了就不问（右键改房态照旧版写「右键设置房态」）。客房走客房自己的改房态（R-19：已打扫、待打扫，改错了能撤回一次）。
   * 店主 2026-12-14：清洁完成以后先转待查（后台规则，默认开），查房员查好了回车「查房完成」才空闲；查房没过的 F10 标回待清
   */
  const roomState = async (r: Room, action: 'cleaned' | 'inspected' | 'dirty' | 'restore', note?: string) => {
    if (r.hotel) return action === 'inspected' ? undefined : hotel.housekeep(r, action === 'dirty' ? 'dirty' : 'clean', note !== undefined ? 'menu' : action === 'cleaned' ? 'quick' : 'ask');
    if (!keeps(r)) return no(`${roomName(r)}：${{ cleaned: '清洁完成', inspected: '查房完成', dirty: '标待清', restore: '恢复使用' }[action]}${KEEP_ROOMS_WHY}`);
    const why =
      action === 'cleaned' || action === 'inspected' || note !== undefined
        ? (note ?? '')
        : await askNote(
            kit,
            `${action === 'dirty' ? '标待清' : '恢复使用'} · ${roomName(r)}`,
            action === 'dirty' ? '说明，例如 客人打翻了茶' : `${r.maintenance ? `「${r.maintenance.reason}」修好了？` : ''}说明，例如 配件换好了`,
          );
    if (why === null) return;
    const name = { cleaned: '清洁完成', inspected: '查房完成', dirty: r.status === 'inspect' ? '标回待清' : '标了待清', restore: '恢复使用' }[action];
    const okDone = await state.run(action, { expectedVersion: r.version, ...(action === 'cleaned' || action === 'inspected' ? {} : { note: why }) }, `${name} ${roomName(r)}`);
    const after =
      action === 'cleaned'
        ? board?.inspectStep === false
          ? '可以排房了'
          : '转待查：查房员查好了选中它回车「查房完成」（虫洞位直接空闲）'
        : action === 'inspected'
          ? '可以排房了'
          : action === 'dirty'
            ? '清房员那边会看到；清洁完成后选中它按回车'
            : '回到维修以前的样子';
    if (okDone) say(`${roomName(r)}${name}`, after, r.key);
  };
  const handleAlert = async (a: RoomTagAlert) => {
    setAlertBusy(a.id);
    try {
      await api.post(`/api/room-center/tag-alerts/${a.id}/handle`);
      refresh();
      no(`${a.room} 的到房核对异常标了已处理`);
    } catch (e) {
      fail('没标上', e);
    } finally {
      setAlertBusy(null);
    }
  };

  // 没有房间的钟（QM13）：房间卡片上方列出来，选房间、上钟、下钟；输 wf 也行
  const loose = useLooseClocks({ kit, holds, rooms, items: catalog.data?.items ?? [], clock: clock.data, now, say, no, fail, refresh: () => refresh(), can });

  const feeGrant = useFeeRevokeGrant();
  const ops = useRoomOps({
    kit,
    holds,
    board,
    rooms,
    techs,
    clock: clock.data,
    itemsFor,
    categoryKeys: catalog.data?.categoryKeys,
    bill: guestOp,
    dispatchAct: moves,
    stateAct: state,
    can,
    now,
    say,
    no,
    fail,
    refresh,
    refetchClock: () => void clock.refetch(),
    loadAssignClock: async () => (await clock.refetch({ throwOnError: true })).data,
    startJoin: (r) => {
      // 开着的轰趴房（店主 2026-12-16，第 59 节）：房间由使用单占着，不按核定人数拦；刷哪位客人的手牌就给他安排
      if (isPartyHost(r)) return side.arrange(r); // 店主 2026-12-21（第 76 节）：右栏直接列出房里登记的客人，选一位
      if (canHostByHand(r)) return (setJoinRoom(r.key), no(`给 ${roomName(r)} 安排项目${r.status === 'maintenance' ? '（维修中，手动派）' : ''}`, '刷手牌或输牌号，再输项目首字母'));
      // CRM 房态 P01 需求 3：按核定人数拦（后台能关，服务端登记时同样拦）
      const left = seatsLeft(r);
      if (left === 0 && board?.capacityCheck !== false) return no(`已达房间人数上限：${roomName(r)}核定 ${r.capacity} 人`, '换一间，或等房里的客人退房');
      setJoinRoom(r.key);
      no(`同房加人 · ${roomName(r)}`, `刷第 ${r.guests.length + 1} 位客人的手牌，再输项目${left !== null ? `（核定 ${r.capacity} 人，还能进 ${left} 位）` : ''}`);
    },
    toggleClock,
    arrangeElsewhere: (tag) => goElsewhere(tag, { no, fail, open: (g) => openGuestNow.current(g) }),
    hotelState: (r, to, how) => hotel.housekeep(r, to, how),
    feeGrant: feeGrant.request,
  });
  // 房里点水吧果吧（按房间认「结果待确认」）、房间历史开没开
  const orderTarget = sel ? roomOrderTarget(sel) : null;
  const orderOp = useFrontdeskOp<unknown>({ type: 'room_order', visitId: orderTarget?.visitId ?? null, roomKey: sel?.key ?? null, staffName: session.staff.displayName, pick: () => true });
  const panelOutlets = useRoomOrderOutlets();
  const [showHist, setShowHist] = useState(false);
  const [showOrders, setShowOrders] = useState(false);
  // 记录查询的窗口（店主 2026-12-13，docs/CRM_ROOM_FLOW.md 第 48 节）：'all' 查全店（页头「记录查询」），一间房 = 只看那一间（选中房间点「房态记录」）
  const [records, setRecords] = useState<RecordsRoom | 'all' | null>(null);
  useEffect(() => {
    setShowHist(false);
    setShowOrders(false);
  }, [sel?.key]);
  const orderVoid = useOrderVoid({ kit, can, say, no, fail, refresh: () => refresh() });
  // 点单、零售 / 杂项弹出点选窗口（店主 2026-12-15，roomCartPicker.tsx）
  const cartPicker = useCartPicker();
  const extras = useRoomExtras({
    kit,
    board,
    clock: clock.data,
    catalogItems: catalog.data?.items ?? [],
    can,
    outletsAllowed: panelOutlets.filter((o): o is RoomOrderOutlet => o !== 'restaurant'),
    seller: arrange.sellerNow,
    bill: guestOp,
    order: orderOp,
    say,
    no,
    fail,
    refresh: () => refresh(),
    goDining: (r, asRoom) => void goDining(r, asRoom),
    orderPage: !!board?.statusOnly && can('dining.order'),
    pickCart: cartPicker.pick,
  });
  /** 选中一间房，被筛选挡住的放开（到房核对异常、候排超时的房号，照旧版房态点了打开那间） */
  const openRoom = (r: Room | null | undefined) => {
    if (!r) return no('这间房现在不在房态上', '可能刚改过房号或停用了；刷新一下再看');
    setSelKey(r.key);
    setDrawerOpen(true);
    f.reveal(r, false);
  };
  // 房态优化 2026-12-11：提醒、消费明细、打消费单、指派查房（roomDesk1211.tsx；2026-12-14 改成派给查房员；提成人 / 扩钟人已于 2026-12-19 下线）
  const d12 = useDesk1211({ kit, board, rooms, moves, state, can, now, say, no, fail, refresh, openRoom: (key) => openRoom(rooms.find((r) => r.key === key)) });
  const openAlertRoom = (spaceId: number | null) => openRoom(spaceId === null ? null : rooms.find((r) => r.spaceId === spaceId && r.kind !== 'hotel'));
  /**
   * 在房间卡片上点右键：选中那间、就地问改成什么（照旧版房态的右键菜单，选了马上生效，R-11）；RoomGrid 要不变的回调。
   * 平面图上点的开房、退房、改房态、开单、结束、撤单（R-17）同样先选中那间。选中以后下一次画页面时才做：房间动作（useRoomAction、useHotelOps）
   * 认的是画页面时选中的那间，同一下里直接做会提交到原来选中的那间
   */
  const [later, setLater] = useState<({ key: string; act: Later } & LaterPreset) | null>(null);
  const laterNow = useRef<(key: string | undefined, act: Later) => void>(() => undefined);
  laterNow.current = (key, act) => {
    if (!key || !rooms.some((x) => x.key === key)) return no('这间房现在不在房态上', '可能刚改过房号或停用了；刷新一下再看');
    setSelKey(key);
    if (kit.ask) return no(keyed('先完成右下这一步，或按 Esc 返回', '先完成右边这一步，或点「返回」'));
    if (order) return no(`正在给手牌 ${order.guest.tagCode} 安排`, keyed('先回车派掉这一单，或 Esc 退回，再做别的', '先派掉这一单，或点「上一步」退回，再做别的'));
    setLater({ key, act });
  };
  const menuCard = useCallback((key: string) => laterNow.current(key, 'menu'), []);
  useEffect(() => {
    if (!later || !sel || sel.key !== later.key) return;
    setLater(null);
    const run: Record<Later, () => Promise<void>> = {
      menu: () => ops.changeState(sel, roomState, true),
      checkin: () => hotel.checkIn(sel, forBooking),
      checkout: () => hotel.checkOut(sel),
      housekeep: () => hotel.housekeep(sel),
      open: () => leisure.openHere(sel, later),
      end: () => hotel.endUsage(sel),
      cancel: () => hotel.cancelUsage(sel),
      table: () => leisure.openHere(sel, later),
      leave: () => leisure.leave(sel),
      party: () => leisure.openHere(sel, later),
      ...feeConfirmActs(ops, sel),
    };
    void run[later.act]();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [later, sel?.key]);
  /** 休闲娱乐「房间」页刷手牌（店主 2026-12-16，第 59 节）：虫洞、电竞房照台位开、结束，开着的轰趴房给房里的客人安排康美项目（roomDeskLeisure.ts） */
  const leisure = leisureDesk({
    kit,
    holds,
    rooms,
    shown,
    sel,
    joinRoom,
    board,
    dispatcher,
    arranger,
    frontdesk: can('frontdesk.operate') || can('room.dispatch') || can('room.arrange') || can('room.session'),
    bill: guestOp,
    moves,
    hotel,
    say,
    no,
    refresh,
    select: setSelKey,
    later: (r, act, p = {}) => {
      setSelKey(r.key);
      f.reveal(r, false);
      setLater({ key: r.key, act, ...p });
    },
    openGuest: (g, into) => openGuestNow.current(g, into),
    openForm: (r, tag) => side.fits(r) && (side.openForm(r, tag), true),
  });
  leisureTagNow.current = leisure.tag;
  /** 平面图（R-17，照旧版房态的「视图 → 平面图」）：客房的颜色按房态上的客房；图上点的动作在这一页就地做，在住客房的续住、押金、换房不做 */
  const hotelBoard = useMemo(() => ({ rooms: rooms.flatMap((r) => (r.hotel ? [r.hotel] : [])) }), [rooms]);
  const keyOf = (pred: (r: Room) => boolean) => rooms.find(pred)?.key;
  const mapAction = (a: MapAction) => {
    if (a.kind === 'checkin')
      return laterNow.current(
        keyOf((r) => r.hotel?.id === a.roomId),
        'checkin',
      );
    if (a.kind === 'housekeep')
      return laterNow.current(
        keyOf((r) => r.hotel?.id === a.room.id),
        'housekeep',
      );
    if (a.kind === 'stay') {
      const key = keyOf((r) => r.hotel?.stay?.id === a.stayId);
      if (a.action === 'close') return laterNow.current(key, 'checkout');
      if (!a.action) return openRoom(rooms.find((r) => r.key === key));
      return no('此处不支持续住、收押金或换房', keyed('退房选中那间按 F6；以前收的押金到收银台退房时原路退', '退房选中那间点「退房」；以前收的押金到收银台退房时原路退'));
    }
    const key = keyOf((r) => r.kind !== 'hotel' && r.spaceId === a.space.id);
    laterNow.current(key, a.kind === 'usage_open' ? 'open' : a.mode === 'end' ? 'end' : 'cancel');
  };
  /** 图上点开一间：右栏跟着选中那间（客房按挂接的空间认） */
  const mapPick = (spaceId: number | null) => {
    const r = spaceId === null ? null : (rooms.find((x) => x.spaceId === spaceId && x.kind === 'hotel') ?? rooms.find((x) => x.spaceId === spaceId));
    if (r) {
      setSelKey(r.key);
      setDrawerOpen(true);
    }
  };
  /** 客房详情「换日子」（R-21）：右下敲起止日期 */
  const askRange = async (today: string) => {
    const v = await kit.askFor({
      title: RANGE_ASK,
      prompt: `起止日期，例如 ${today.slice(5)} 或 11-01 11-30；不写年份按今年，止日不晚于今天，一次最多 ${MAX_ROOM_TIMELINE_DAYS} 天`,
      placeholder: '开始 结束',
    });
    if (v === null || !v.trim()) return null;
    const r = parseDateRange(v, today);
    if ('error' in r) {
      no(r.error);
      return null;
    }
    return r;
  };

  // 顶部「结果待确认」的「去处理」（PendingBanner 带 ?resume=，R-12）：认出是哪一笔、选中那间房，在右栏处理（ResumeBox）；
  // 地址上的那几样由筛选写回地址时去掉（RoomDeskFilters.tsx）
  const resumeSig = params.get('resume') ? params.toString() : null;
  const [resume, setResume] = useState<(ResumeAt & { sig: string }) | null>(null);
  useEffect(() => {
    if (!resumeSig) return;
    const at = parseResume(new URLSearchParams(resumeSig));
    if (at) setResume({ ...at, sig: resumeSig });
    else no('顶上「结果待确认」带来的这一笔房态认不出来', '在顶上的提醒里再点一次「去处理」');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeSig]);
  useRoomFromUrl(params, board, openRoom);
  const resumeOpened = useRef<string | null>(null);
  useEffect(() => {
    if (!resume || !board || resumeOpened.current === resume.sig) return;
    resumeOpened.current = resume.sig;
    const r = resumeRoomOf(board.rooms, resume);
    if (r) {
      setSelKey(r.key);
      f.reveal(r, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume, board]);
  const resumeDone = (seen: boolean) => {
    setResume(null);
    refresh();
    if (!seen) no('这一笔已经处理过了', '顶上的「结果待确认」里已经没有这一笔');
  };
  /** 选中这间房的详情里已经列着的「结果待确认」（ResumeBox 不重复列） */
  const detailKeys = sel && !order ? [state.op, moves.op, ...Object.values(hotel.ops), orderOp].flatMap((o) => (o.pending ? [o.pending.key] : [])) : [];

  /** 这间房的状态用不上这个键时，说一句能用哪几个（roomDeskModel.ts 的 stateHintOf） */
  const stateHint = stateHintOf;
  /**
   * 点单的餐饮：带着手牌、房号去新版点单页（几位客人先问挂到谁）。asRoom：康美部的房间点单（店主 2026-12-15）整个去点单页，
   * 「桌号」就是这间房，水吧、果吧照房态点单记进这间房（orderDeskRoom.ts），下完回这一页
   */
  const goDining = async (r: Room, asRoom = false) => {
    // 开着使用单的（轰趴房、棋牌房）：主手牌排第一（与服务端 currentGuestOfSpace 同一个先后），再是房里登记着的、做康美项目的客人（店主 2026-12-20）
    const who = roomChargeTargets(r, (x) => (showMoney ? `账上 ${formatYuan(x.billAmount)}` : x.guest));
    const picked =
      who.length <= 1
        ? String(who[0]?.visitId ?? '')
        : await kit.askFor({
            title: `点餐 · ${roomName(r)}`,
            prompt: '挂到哪位客人的手牌上',
            options: who.map((x) => ({ label: `手牌 ${x.tagCode}`, sub: x.sub, value: String(x.visitId) })),
          });
    const g = who.find((x) => String(x.visitId) === picked);
    if (!g) return;
    const back = dept === 'leisure' ? LEISURE_ROOMS_PATH : FRONTLINE_PATHS.rooms;
    if (asRoom) return navigate(roomOrderHref(FRONTLINE_PATHS.order, g.tagCode, r, back));
    navigate(roomDiningHref(FRONTLINE_PATHS.order, g.tagCode, r, back));
  };
  /** 两个字母的命令 */
  const runCommand = async (cmd: RoomCommand) => {
    if (cmd === 'jl') return ops.records();
    // 房态优化需求 9：排房、下单、提醒、清扫记录的查询与导出。店主 2026-12-13：不跳页，就地开窗口——选中了房间只看这一间，没选中查全店
    if (cmd === 'cx') return void setRecords(sel ? { spaceId: sel.spaceId, name: roomName(sel), hotel: !!sel.hotel } : 'all');
    if (cmd === 'pm') {
      f.setView(f.view === 'map' ? 'cards' : 'map');
      return f.view === 'map' ? no('回到房间卡片') : no('平面图', '点图上的房间，右边看这间房；回车做选中这间的主操作；再输 pm 回到房间卡片');
    }
    if (cmd === 'fx') return can('settings.manage') || can('catalog.manage') ? void navigate('/admin/spaces/room-categories') : no('房型页签在后台配', '要「系统设置」权限：请楼面主管或店长来改');
    if (cmd === 'dt') {
      if (!dispatcher || !can('frontdesk.operate') || !session.technicians) return no('大厅开单要「钟房派钟」和「前台操作」权限');
      return hallOrder({ kit, holds, board, clock: clock.data, itemsFor, seller: seller.data ?? null, bill: guestOp, say, no, refresh }, sel && sel.kind === 'hall' && canHostByHand(sel) ? sel : null);
    }
    if (cmd === 'wf') return dispatcher && session.technicians ? loose.command() : no('没有房间的钟要「钟房派钟」权限');
    if (!sel) return no('先选中一间房', '方向键选，或敲房号回车');
    if (hotelBlocks(sel, cmd)) return no(HOTEL_NO_ITEMS, stateHint(sel));
    if (noHostBlocks(sel, cmd)) return no(noHostText(sel), stateHint(sel));
    if (cmd === 'dd') return extras.roomOrder(sel);
    if (cmd === 'zx') return extras.goods(sel);
    if (cmd === 'kp') return extras.corkage(sel);
    if (cmd === 'bd') return extras.backfill(sel);
    if (cmd === 'ls') {
      const why = historyWhy(sel, !!board?.statusOnly);
      return why ? no(`${roomName(sel)}的房间历史看不了`, why) : void setShowHist((x) => !x);
    }
    if (cmd === 'dj') return sel.status === 'in_use' ? void setShowOrders((x) => !x) : no(`${roomName(sel)}现在没有客人`, '点单记录看的是房里现在的客人');
    if (cmd === 'cd') return sel.status === 'in_use' ? orderVoid.voidLine(sel) : no(`${roomName(sel)}现在没有客人`, '撤的是房里现在的客人点的');
    if (cmd === 'cf') return sel.usage ? hotel.cancelUsage(sel) : ops.revoke(sel);
    if (cmd === 'jf') return ops.startFee(sel);
    if (cmd === 'cj') return ops.revokeFee(sel);
    if (cmd === 'hx') return sel.status === 'in_use' ? ops.changeItem(sel) : no(`${roomName(sel)}现在${ROOM_STATUS_LABELS[sel.status]}`, stateHint(sel));
    if (cmd === 'ft') return ops.changeState(sel, roomState);
    if (cmd === 'tx') return d12.remind(sel);
    if (cmd === 'xf') return d12.openBill(sel);
    if (cmd === 'dy') return d12.print(sel);
    if (cmd === 'qs') return d12.clean(sel);
    if (cmd === 'ch') return hotel.revertState(sel);
  };
  /** 回车（输入框空着）：正在安排就往下走一步；没在安排就做选中这间房的主操作 */
  const mainAct = async (byEnter = false) => {
    if (order) return arrange.step();
    if (!sel) return no('刷手牌开始安排，或选中一间房');
    if (byEnter && ['dirty', 'inspect'].includes(sel.status) && justDone(recent, sel.key)) return no(`${roomName(sel)}刚做完上一步，多按的这一下没算`, '看清现在是什么状态，再按一次');
    if (sel.status === 'dirty') return roomState(sel, 'cleaned');
    if (sel.status === 'inspect') return roomState(sel, 'inspected');
    if (sel.status === 'maintenance') return roomState(sel, 'restore');
    if (sel.status === 'blocked') return ops.unblock(sel); // 店主 2026-12-18（第 70 节）：占用的回车是取消占用（先确认一次）
    if (sel.status === 'in_use') {
      // 整间都在候排：回车就是排技师；有别的客人在做项目时回车打开客人的操作（候排的那位在里面「排技师」）
      const aw = awaitingOf(sel);
      if (aw.length && aw.length === sel.guests.length) return ops.assign(sel, aw[0]!);
      // 店主 2026-12-16（第 59 节）：虫洞、电竞房跟台位一样开着回车结束；按人按小时（JG8/JG43）回车进加人/移出/换付费人，
      // 棋牌房、轰趴房（店主 2026-12-20，第 75 节）回车进加人/移出/换主手牌，结束按 F6
      if (sel.wormhole?.stay) return leisure.leave(sel);
      if (enterEndsUsageDirectly(sel)) return hotel.endUsage(sel);
      if (partyOpen(sel)) return hotel.usageEnter(sel, keyed('康美项目按 F8 或刷他的手牌（挂他自己的手牌）；点单输 dd；结束按 F6', '康美项目点「安排康美项目」；点单点「点单」；结束点「结束计费」'));
      if (sel.usage) return hotel.usageEnter(sel, keyed('结束按 F6；开错了输 cf 撤单', '结束点「结束计费」；开错了点「撤单」'));
      if (sel.hotel) return no(`${roomName(sel)}有客人在住`, keyed('退房按 F6', '点「退房」办理退房'));
      return ops.guestMenu(sel);
    }
    if (sel.hotel) return hotel.checkIn(sel, forBooking);
    if (opensLikeTable(sel)) return leisure.openHere(sel);
    if (sel.kind === 'party' && sel.spaceId !== null) return side.fits(sel) ? side.openForm(sel) : hotel.openUsage(sel);
    if (ops.openRoomHere(sel)) return ops.openRoom(sel);
    no(`${roomName(sel)}空着`, canHost(sel) ? '刷手牌开始安排，会优先排到这间' : !isServiceRoom(sel) ? stateHint(sel) : undefined);
  };
  /** 回车动作对应的右栏主按钮（iPad / 触屏无回车键）：清洁/查房/恢复使用、按人按小时加人移出、棋牌房轰趴房登记客人换主手牌、整间候排排技师、能只开房的空房与开单计时的空房（棋牌房、轰趴房）开房（第 69、71 节） */
  const mainName = (r: Room): string | null => {
    const main = { dirty: '清洁完成', inspect: '查房完成', maintenance: '恢复使用', blocked: '取消占用' } as Partial<Record<Room['status'], string>>;
    if (main[r.status]) return keeps(r) ? main[r.status]! : null;
    if (r.status === 'in_use' && r.usage && !opensLikeTable(r) && can('room.operate')) return (r.usage.perPerson ?? !!r.usage.people) ? '加人 / 移出' : '登记客人 / 主手牌';
    const aw = r.status === 'in_use' ? awaitingOf(r) : [];
    // 补排技师有「房内项目操作」就能做（服务端 roomSessionGuard 同一项）：康美部没有钟房派钟，以前 iPad 上没有这个按钮（试营业前排查，2026-12-31）
    return aw.length && aw.length === r.guests.length && roomActions ? '排技师' : ops.opensHere(r) ? keyed('开房（回车）', '开房') : null;
  };
  const enter = async () => {
    if (kit.ask) return kit.enter();
    const raw = text.trim();
    if (!raw) return mainAct(true);
    setText('');
    // 两个字母的命令（照 demo；只在没在安排时认）
    const cmd = !order ? ROOM_COMMANDS[raw.toLowerCase()] : undefined;
    if (cmd) return runCommand(cmd);
    if (!order && f.trySpend(raw)) return;
    for (const tok of splitTokens(raw)) if (!(await take(tok))) break;
  };
  /** 方向键在房间之间移动：左右前后一间；上下按现在一行几间跳 */
  const move = (key: string) => {
    const i = shown.findIndex((r) => r.key === sel?.key);
    const first = gridRef.current?.querySelector('[data-room]') as HTMLElement | null;
    const cols = first && gridRef.current ? Math.max(1, Math.round(gridRef.current.clientWidth / (first.offsetWidth + 10))) : 1;
    const step = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : key === 'ArrowUp' ? -cols : cols;
    const next = shown[Math.max(0, Math.min(shown.length - 1, (i < 0 ? 0 : i) + step))];
    if (next) setSelKey(next.key);
  };

  // ── 认刷卡（需求方 2026-12-01，共用部件 deskCard.ts）：滴卡 = 敲了这张手牌的牌号 ──
  // 底部输入框（没在问的时候）：开一单 / 选中客人在的那间（同敲牌号回车）；这一单的客人再滴是「本次已刷」。
  // 就地问手牌的（大厅开单一行、包房开单、客房入住、补单、到房核对）：填进去，大厅开单前面几行用过的「本次已刷」；
  // 几位客人先问是哪一位的：滴谁的牌就选谁。别的问句（项目、房号、原因、金额……）不读，只提示一句
  const [reader, setReader] = useState<(CardMessage & { at: number }) | null>(null);
  const onReader = (m: CardMessage) => setReader({ ...m, at: Date.now() });
  /** 就地问一句有选项时敲的单个数字先等一下（createDigitHold）；askHold 是问一句的输入框里的那一段 */
  const digitHold = useRef(createDigitHold()).current;
  const askHold = useAskHold(kit, digitHold);
  const swipeTag = async (hit: DeskCardHit): Promise<boolean> => {
    const bad = (text: string) => {
      onReader({ tone: 'error', text });
      return false;
    };
    if (side.on) return side.swipe(hit, onReader);
    if (kit.ask) {
      if (tagAskOf(kit.ask)) {
        onReader({ tone: 'ok', text: `刷到手牌 ${hit.code}` });
        kit.done(hit.code);
        return true;
      }
      const os = tagOptionsOf(kit.ask, hit.code) ?? [];
      if (!os.length) return bad(`手牌 ${hit.code} 不是这里列的客人：刷列出来的客人的手牌，或按数字键选`);
      if (os.length > 1) {
        onReader({ tone: 'warn', text: `手牌 ${hit.code} 在这里有 ${os.length} 项：按数字键选是哪一项` });
        return false;
      }
      onReader({ tone: 'ok', text: `刷到手牌 ${hit.code}` });
      kit.done(os[0]!.value);
      return true;
    }
    if (dept === 'leisure' && !order) {
      // 休闲娱乐「房间」页（店主 2026-12-16）：照台位，刷到的手牌开着的问结束、没开的问开哪一间；轰趴房里的客人安排康美项目
      let found: RoomGuestLookup | null = null;
      if (canLookup)
        try {
          found = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(hit.code)}`);
        } catch (e) {
          return bad(`手牌 ${hit.code}：${errorMessage(e)}；可以换一张牌再刷，或手输牌号`);
        }
      const ok = leisureTagNow.current(found?.tagCode ?? hit.code, found);
      if (ok) onReader({ tone: 'ok', text: `刷到手牌 ${found?.tagCode ?? hit.code}` });
      return ok;
    }
    if (!dispatcher && !arranger) return bad('刷手牌安排项目要「钟房派钟」或「项目安排」权限');
    let g: RoomGuestLookup;
    try {
      g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(hit.code)}`);
    } catch (e) {
      return bad(`手牌 ${hit.code}：${errorMessage(e)}；可以换一张牌再刷，或手输牌号`);
    }
    // 查的时候页面可能已经变了（开了一单、问了一句）：按最新的走
    const ok = openGuestNow.current(g);
    if (ok) onReader({ tone: 'ok', text: `刷到手牌 ${g.tagCode}` });
    return ok;
  };
  useDeskCardSwipe<{ text: string; askText: string }>({
    active: !!board,
    lookup: lookupRoomCard,
    recognizer: { firstGapMs: 220, enterGapMs: 220 },
    paused: kit.ask && !tagAskOf(kit.ask) && tagOptionsOf(kit.ask, '') === undefined ? swipePaused(kit.ask.title) : op.busy ? '正在派钟，刷卡没有读；等一下再刷' : null,
    opKey: kit.ask ? `ask:${kit.ask.title}:${kit.ask.prompt}` : order ? `order:${order.guest.visitId}` : (side.opKey ?? 'idle'),
    // 这一单的客人再滴、大厅开单前面几行用过的再滴：不再读
    isDuplicate: (c) => (kit.ask ? (tagAskOf(kit.ask)?.used.includes(c) ?? false) : order?.guest.tagCode === c),
    check: roomCardProblem,
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      askHold.forget();
      setText(x.text);
      // 放回原来的字（不经 onInput：单个数字放回去不能当成选了那一项）；放回的是自动排房先填好的房号时照样全选着
      if (kit.ask && kit.text !== x.askText && (kit.ask.confirmDigit || !/^[1-9]$/.test(x.askText))) kit.restore(x.askText);
    },
    onTag: swipeTag,
    onMessage: onReader,
    accept: (t) => kit.ask?.title !== RANGE_ASK && defaultSwipeTarget(t),
  });
  // 全页按键（照 demo）：直接敲字进输入框；Enter 确认 / 往下走；Esc 一层层退；方向键选房；Tab 换房型；F 键做动作。
  // 每次渲染换上新的（读的是这一次的选中、输入）；用 useLayoutEffect 和页面同步换：刚选中一间马上回车，不能还按选中之前的那一份走
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 先等着的那一下数字键（createDigitHold）：又来了字 = 读卡器在打，那一下不算；人按了回车等别的键，先把那一下做了
      if (digitHold.pending() && e.target !== inputRef.current) {
        if (e.key.length === 1 || e.key === 'Escape') digitHold.cancel();
        else if (e.key !== 'Shift') {
          digitHold.flush();
          if (e.key === 'Enter') return e.preventDefault();
        }
      }
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if ((kit.ask || side.on) && e.key !== 'F12') return toast({ tone: 'info', title: keyed('先完成这一步，或按 Esc 返回', '先完成这一步，或点「返回」') });
        const k = ROOM_KEYS.find((x) => x.key === e.key);
        if (!k) return no('这个键在房态页没有用', ROOM_KEYS.map((x) => `${x.key} ${x.name}`).join('　'));
        if (e.key === 'F12') return f.turnStatus();
        if (e.key === 'F9') return void ops.assignNext(order ? null : sel);
        if (order) return arrange.fkey(e.key);
        if (k.st === 'wait') return no(`「${k.name}」暂未开放`);
        if (!sel) return no('先选中一间房', '方向键选，或敲房号回车');
        if (hotelBlocks(sel, e.key)) return no(HOTEL_NO_ITEMS, stateHint(sel));
        if (noHostBlocks(sel, e.key)) return no(noHostText(sel), stateHint(sel));
        if (sel.status !== 'in_use' && ['F2', 'F3', 'F4', 'F6', 'F7'].includes(e.key)) return no(`${roomName(sel)}现在${ROOM_STATUS_LABELS[sel.status]}`, stateHint(sel));
        if (e.key === 'F2') return void ops.extend(sel);
        if (e.key === 'F3') return void ops.addItem(sel);
        if (e.key === 'F4') return void ops.swapTech(sel);
        if (e.key === 'F6') return void (sel.wormhole?.stay ? leisure.leave(sel) : sel.usage ? hotel.endUsage(sel) : sel.hotel ? hotel.checkOut(sel) : ops.checkout(sel));
        if (e.key === 'F7') return void ops.move(sel);
        if (e.key === 'F8') return ops.join(sel);
        if (e.key === 'F11') return void ops.maintenance(sel);
        if (e.key === 'F5') return void toggleClock(sel);
        // 店主 2026-12-11 追加第 1 条：有客人的技师房钟都做完了，F10 马上退房转待清（按规则结房费），不用等自动转待清
        if (e.key === 'F10')
          return sel.status === 'free' || sel.status === 'booked' || sel.status === 'inspect'
            ? void roomState(sel, 'dirty')
            : sel.status === 'in_use' && isServiceRoom(sel) && !sel.usage
              ? void ops.checkout(sel, 'state')
              : no(`${roomName(sel)}现在${ROOM_STATUS_LABELS[sel.status]}`, '只有空闲、已预订、待查的房间，和钟都做完了的房间能标待清');
        return;
      }
      // 就地问一句有选项、光标不在输入框里：数字键选哪一项也先等一下
      const opt =
        kit.ask && !kit.ask.confirmDigit && e.target !== inputRef.current && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(e.key) ? kit.ask.options?.[Number(e.key) - 1] : undefined;
      if (opt) {
        e.preventDefault();
        return digitHold.defer(() => kit.done(opt.value));
      }
      if (kit.onWindowKey(e)) return;
      if (side.on && !order) return side.key(e);
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        if (op.locked) return;
        if (text) setText('');
        else if (order) arrange.back();
        else if (joinRoom) {
          setJoinRoom(null);
          no('不加人了');
        } else if (forBooking) {
          setForBooking(null);
          no('不按预约开房了');
        } else if (f.any) f.clear();
        else if (drawerOpen) setDrawerOpen(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        f.turnTab(e.shiftKey ? -1 : 1);
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && !text) {
        e.preventDefault();
        move(e.key);
      } else typeIntoInput(e, inputRef, setText, 40);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    gridRef.current?.querySelector(`[data-room="${sel?.key ?? ''}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.key]);
  // 刷卡开一单、进入开房登记 / 选人、顶部「去处理」或预约入住进入时自动展开窄屏抽屉
  useEffect(() => {
    if (order || side.on || resume || forBooking) setDrawerOpen(true);
  }, [order, side.on, resume, forBooking]);

  // 8.3.23 起在原地址，门店外壳照侧栏「房态中心」的入口拦；这里再拦一次（规矩同那个入口）
  if (!canSeeRooms(session)) return <Navigate to="/crm" replace />;
  // 第一份文档时休闲娱乐是这一页里的一个开关（?dept=leisure）：旧地址跳到休闲娱乐的「房间」，别的查询参数照带
  if (leaving) {
    const rest = new URLSearchParams(params);
    rest.delete('dept');
    return <Navigate to={`${away === 'leisure' ? LEISURE_ROOMS_PATH : FRONTLINE_PATHS.rooms}${rest.size ? `?${rest.toString()}` : ''}`} replace />;
  }
  if (boardQ.isError && !board) return <LoadFailed title="房态没取到" onRetry={() => void boardQ.refetch()} />;
  const fresh = recent && Date.now() - recent.at < 120_000 ? recent : null;
  const { need, mainText } = arrange;
  const label = kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : !order ? '房号 / 手牌' : (need ?? '确认');
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑ ↓ 再回车')
    : !order
      ? '刷手牌（或敲牌号）开始安排；敲房号选中一间；#工号查技师；空着回车 = 做选中这间房的主操作'
      : !item
        ? '敲项目名或首字母回车（可以连着敲：项目 房号 #工号，空格隔开）'
        : need
          ? '回车往下走；敲房号换房间，敲 #工号点钟'
          : '回车派钟；Esc 一步步退回';
  // 房态优化需求 6：VIP 候排按 VIP 的提醒分钟（预留时长）
  const awaitLate = rooms.filter((r) => awaitingOf(r).some((g) => !!board && awaitIsLate(g, now, board)));
  const acts = sel
    ? [
        ...projectRoomActions(sel, roomActions, dispatcher || arranger, ops, undefined, can('room.operate')),
        sel.status === 'in_use'
          ? { key: 'F10', name: '转待清', on: isServiceRoom(sel) && !sel.usage && openSessionsOf(sel).length === 0 && turnover, why: '钟做完才能转待清（走退房）；要「钟房派钟」或「房间调度」' }
          : {
              key: 'F10',
              name: sel.status === 'inspect' ? '标回待清' : '标待清',
              on: (sel.status === 'free' || sel.status === 'booked' || sel.status === 'inspect') && keeps(sel),
              why: `空闲、已预订、待查的才能标；${KEEP_ROOMS_WHY}`,
            },
        {
          key: 'F11',
          name: sel.status === 'maintenance' && !sel.hotel ? '改维修信息' : '维修',
          on: sel.status !== 'in_use' && sel.status !== 'blocked' && keeps(sel) && !(sel.hotel && sel.status === 'maintenance'),
          why: `有客人在用、占用中的不能设维修（维修中的客房先恢复，占用的先取消占用）；${KEEP_ROOMS_WHY}`,
        },
        sel.usage
          ? { key: 'cf', name: '撤单', on: can('room.operate'), why: '要「客房入住、退房」权限', run: () => void runCommand('cf') }
          : { key: 'cf', name: '撤房', on: ops.canRevoke(sel), why: '超过撤房时限、有钟下过或在计费；要「钟房派钟」或「房间调度」', run: () => void runCommand('cf') },
        ...feeActionsOf(sel, turnover, (k) => void runCommand(k)),
        {
          key: 'ft',
          name: '改房态',
          on: sel.hotel ? keeps(sel) && !sel.hotel.stay : sel.status === 'in_use' ? isServiceRoom(sel) && !sel.usage && openSessionsOf(sel).length === 0 && turnover : keeps(sel),
          why: `在住的客房、还有项目在做的房间不能改房态（下了钟马上能转待清）；${KEEP_ROOMS_WHY}`,
          run: () => void runCommand('ft'),
        },
        ...(sel.hotel
          ? [
              {
                key: 'ch',
                name: '撤回房态',
                on: !!sel.hotel.lastChange?.canRevert && can('room.housekeep'),
                why: '只有手动改的、之后房态没再变过的能撤回一次',
                run: () => void runCommand('ch'),
              },
            ]
          : []),
        {
          key: 'tx',
          name: '提醒',
          on: sel.status === 'in_use' && sel.guests.length > 0 && !sel.hotel && !sel.usage && dispatcher,
          why: '房里有客人才能设；要「钟房派钟」权限',
          run: () => void runCommand('tx'),
        },
        { key: 'xf', name: '消费明细', on: sel.guests.length > 0 && canRoomBill, why: '房里有客人才有；要「前台查看」或房态权限', run: () => void runCommand('xf') },
        { key: 'dy', name: '打消费单', on: sel.guests.length > 0 && canRoomBill, why: '房里有客人才有；要「前台查看」或房态权限', run: () => void runCommand('dy') },
        {
          key: 'qs',
          name: `${sel.cleanTask ? '改派' : '指派'}${sel.status === 'inspect' ? '查房员' : '清房员'}`,
          on: (sel.status === 'dirty' || sel.status === 'inspect') && !sel.hotel && keeps(sel),
          why: `待清（派清房员）、待查（派查房员）的技师房、床位才能派；${KEEP_ROOMS_WHY}`,
          run: () => void runCommand('qs'),
        },
        { key: 'dd', name: '点单', on: sel.status === 'in_use' && sel.orderOutlets.length > 0, why: '有客人、开了点单的房间才能点', run: () => void runCommand('dd') },
        { key: 'dj', name: showOrders ? '收起点单记录' : '点单记录', on: sel.status === 'in_use', why: '有客人的房间才有点单记录', run: () => void runCommand('dj') },
        { key: 'cd', name: '撤点单', on: sel.status === 'in_use' && !!sel.orders, why: '房里现在的客人还没点过单', run: () => void runCommand('cd') },
        { key: 'zx', name: '零售 / 杂项', on: chargeableRoom(sel) && canRoomGoods, why: '房里有客人才能挂', run: () => void runCommand('zx') },
        ...(sel.corkage ? [{ key: 'kp', name: '开瓶费', on: chargeableRoom(sel) && canRoomGoods, why: '房里有客人才能挂', run: () => void runCommand('kp') }] : []),
        { key: 'bd', name: '补单', on: isServiceRoom(sel) && canRoomBackfill, why: '技师房、有「房内项目操作」或「按实际时间补录纸质单」权限才能补', run: () => void runCommand('bd') },
        {
          key: 'ls',
          name: showHist ? (sel.hotel ? '收起客房详情' : '收起历史') : sel.hotel ? '客房详情' : '房间历史',
          on: historyWhy(sel, !!board?.statusOnly) === null,
          why: historyWhy(sel, !!board?.statusOnly) ?? '',
          run: () => void runCommand('ls'),
        },
        { key: 'cx', name: '房态记录', on: true, why: '', run: () => void runCommand('cx') },
        ...(sel.kind === 'hall' && isServiceRoom(sel)
          ? [{ key: 'dt', name: '大厅开单', on: canHostByHand(sel) && dispatcher && can('frontdesk.operate'), why: '空着的大厅床位才能开单', run: () => void runCommand('dt') }]
          : []),
      ].filter((a) => !hotelBlocks(sel, a.key) && !noHostBlocks(sel, a.key))
    : [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="room-desk">
      {/* 右上角的实时提醒叠成一列（试营业前排查 2026-12-31）：原来两样各自固定在右上角，按摩新单盖住呼叫的「响应」点不到；在页头下面，不挡页头的按钮 */}
      {dept !== 'leisure' && (
        <div ref={alertsRef} className="fixed top-20 right-3 z-[56] flex max-h-[46dvh] w-[min(370px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto print:hidden" data-testid="room-desk-alerts">
          {/* 12.13 第 2 条 / 12.18 方案 B2：包房一键呼叫服务，仅康美养生页右上角弹窗并响提示音、只能人工关 */}
          {canViewRoomCalls(can) && <RoomCallAlerts />}
          {/* 12.19 方式 C：对客按摩双 APK 实时新单（0.5 秒推送 + 提示音 + 立即刷新房态） */}
          {canViewGuestMassageOrders(can) && <GuestMassageAlerts surface="desk" onOrderArrived={() => void boardQ.refetch()} />}
        </div>
      )}
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-paper-2 px-4 py-2 lg:gap-x-6 lg:px-6 lg:py-2.5">
        {/* 第二份文档需求 3：房态中心改名「康美养生」；休闲娱乐的房间另是一页（侧栏「休闲娱乐」，页头可换到台位） */}
        <h1 className="shrink-0 text-[16px] font-bold" data-testid="room-desk-title">
          {DEPARTMENT_LABELS[dept]}
        </h1>
        {dept === 'leisure' && <LeisureSwitch at="rooms" />}
        <span className="min-w-0 flex-1 basis-20 truncate text-[12.5px] text-ink-3 lg:flex-none lg:basis-auto">
          {session.storeName} · {session.staff.displayName}
        </span>
        <DeskSideToggle
          label={order ? '回到这一单' : side.on && sel ? `回到登记 · ${sel.code}` : sel ? `查看 ${sel.code}` : '详情'}
          active={!!order || side.on || !!resume}
          onClick={() => setDrawerOpen((x) => !x)}
          testId="room-side-toggle"
        />
        {/* 店主 2026-12-13：记录查询的入口常驻在页头，不用先选房间（排房、下单、提醒、清扫，全店查、能导出） */}
        <Button size="sm" className="lg:ml-auto" icon={<Search className="size-4" aria-hidden />} onClick={() => setRecords('all')} data-testid="room-records-open">
          记录查询
        </Button>
        {dept === 'kangmei' && <WaitsEntryButton waits={board?.waits ?? []} onOpen={() => navigate(ROOM_WAITS_PATH)} />}
        {/* 店主 2026-12-14：先设今天的清房员、查房员（当天在班的康美部员工），待清的房只派给清房员、待查的只派给查房员；
            还没派的房、各人工作量、一键分配在点开的窗口里，状态小块选「待清」「待查」时下面一行也有，不在页面上常驻一行 */}
        {d12.heads}
      </header>
      <main className="@container relative flex min-h-0 flex-1 gap-4 overflow-hidden p-3 lg:p-6">
        {/* 左：房型页签、状态小块、房间卡片 */}
        <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto rounded-[14px] border border-line bg-card lg:overflow-hidden" data-testid="room-main">
          <RoomFilterBars f={f} board={board} showMoney={showMoney} below={d12.assignBar(f.status)} />
          {f.view === 'map' ? (
            <div className="p-3 lg:min-h-0 lg:flex-1 lg:overflow-y-auto" data-testid="room-map">
              <FloorMapView board={hotelBoard} onAction={mapAction} onSelect={mapPick} simpleStay />
            </div>
          ) : (
            <>
              {/* 第二份文档需求 3：两页各管各的部门——提醒、候排超时只列这一页部门的房间；排队等房、没有房间的钟（技师房的事）只在康美养生 */}
              {board && (
                <TagAlertsBar
                  alerts={board.tagAlerts.filter((a) => (rooms.find((r) => a.spaceId !== null && r.spaceId === a.spaceId)?.department ?? 'kangmei') === dept)}
                  onOpen={openAlertRoom}
                  onHandle={(a) => void handleAlert(a)}
                  busyId={alertBusy}
                />
              )}
              <AwaitLateBar
                rooms={awaitLate.filter((r) => r.department === dept)}
                minutes={board?.awaitTechAlertMinutes ?? 0}
                vipMinutes={board?.vipQueue?.enabled ? board.vipQueue.alertMinutes : 0}
                onOpen={(key) => openRoom(rooms.find((r) => r.key === key))}
              />
              {d12.bars}
              {board && dept === 'kangmei' && (
                <WaitsBar
                  waits={board.waits}
                  rooms={rooms}
                  now={now}
                  busyId={waitsBridge.waitBusy}
                  readOnly={!canWaitOps}
                  onArrange={(w, r) => void waitsBridge.arrangeWait(w, r)}
                  onCancel={(w) => void waitsBridge.cancelWait(w)}
                  onOpenPage={() => navigate(ROOM_WAITS_PATH)}
                />
              )}
              {board && canWaitOps && <WaitPendings exceptVisitId={order?.guest.visitId ?? null} staffName={session.staff.displayName} onResolved={() => refresh()} />}
              {/* 等房态到了再画（Issue #975）：钟房先到就画的话，上面的提醒一出来「选房间」就往下移，正好点空；房间里的钟也会先误列进来 */}
              {board && dept === 'kangmei' && <LooseClocksBar loose={loose} now={now} />}
              <div className="p-3 lg:min-h-0 lg:flex-1 lg:overflow-y-auto" ref={gridRef} data-testid="room-grid">
                {boardQ.isPending ? (
                  <Skeleton className="h-40" />
                ) : (
                  <RoomGrid
                    rooms={shown}
                    now={gridNow}
                    orderRoom={order?.roomKey ?? null}
                    recentRoom={recent && Date.now() - recent.at < 120_000 ? recent.roomKey : null}
                    cats={cats}
                    selKey={sel?.key ?? null}
                    awaitAlert={board?.awaitTechAlertMinutes ?? 0}
                    bookingType={forBooking ? forBooking.roomTypeName : null}
                    heldTags={heldTags}
                    busy={holds.texts}
                    onPick={pickCard}
                    onMenu={menuCard}
                  />
                )}
                {!boardQ.isPending && !shown.length && (
                  <p className="px-1 py-6 text-center text-[13px] text-ink-3">
                    {f.any ? `这一类里没有${f.status ? `「${ROOM_STATUS_LABELS[f.status]}」的` : '这样的'}房间；${keyed('按 Esc 清掉筛选', '点「全部」清掉筛选')}` : '这一类里还没有房间'}
                  </p>
                )}
              </div>
            </>
          )}
        </section>

        {/* 右：刚刚、这一单 / 选中这间房的详情、技师牌、今天的预约单（< 1024px 为右侧滑出抽屉） */}
        <DeskSideDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title={order ? `这一单 · 手牌 ${order.guest.tagCode}` : sel ? `房间信息 · ${roomName(sel)}` : '房间信息'}
          testId="room-side"
          returnFocusTo={inputRef}
          inset={alertsH}
        >
          {fresh && <RecentBox text={fresh.text} onClick={() => fresh.roomKey && setSelKey(fresh.roomKey)} />}
          <RoomFeeConfirmBox rooms={rooms} dept={dept} now={now} onOpen={openRoom} onAct={(r, act) => laterNow.current(r.key, act)} />
          {resume && <ResumeBox key={resume.sig} at={resume} staffName={session.staff.displayName} hidden={(k) => detailKeys.includes(k)} onDone={resumeDone} />}
          <HeldNote holds={holds} room={sel} />
          {arrange.planAsk}
          {forBooking && <BookingBox bk={forBooking} onCancel={() => setForBooking(null)} />}
          {order ? (
            <OrderBox
              need={need}
              at={arrange.at}
              rows={arrange.rows}
              visitId={order.guest.visitId}
              guest={
                <>
                  <GuestProfileBox guest={order.guest} showMoney={showMoney} />
                  <OrderBookingBanner
                    bookings={order.guest.pendingBookings ?? []}
                    active={order.booking}
                    callType={order.call}
                    onApply={(bk) => arrange.applyBooking(bk)}
                    onClear={arrange.clearBooking}
                  />
                </>
              }
              nightSlip={arrange.slip && <NightSlipDraft photos={arrange.slip.photos} onChange={arrange.slip.set} onBusyChange={arrange.slip.busy} testId="room-order-slip" />}
              note="一次登记一个项目；一次几个项目、排在后面做的暂未开放，要别的项目派完以后再加。"
            >
              {/* 店主 2026-12-15：这一单的操作也是一样大的格子（电脑两个一行带键，iPad 三个一行只写字） */}
              <div className={cn(actGrid, 'mt-3')} data-testid="room-order-acts">
                {(
                  [
                    { k: 'F2', name: '选技师', run: () => void arrange.pickTech(), testId: 'room-order-f2' },
                    ...(['F3 开单员', 'F4 档次', 'F5 过夜', 'F6 开始', 'F7 备注', 'F8 排房', 'F11 VIP'] as const).map((x) => ({
                      k: x.split(' ')[0]!,
                      name: x.split(' ')[1]!,
                      run: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: x.split(' ')[0]!, bubbles: true })),
                      testId: undefined,
                    })),
                    // CRM 房态 P01 需求 7：回到上一步，填过的都留着
                    { k: 'Esc', name: '上一步', run: () => !op.locked && arrange.back(), testId: 'room-order-back' },
                  ] as const
                ).map((x) => (
                  <button key={x.k} type="button" onClick={x.run} className={cn(actButton, 'text-ink-2 hover:border-line-strong')} data-testid={x.testId}>
                    <span className="min-w-0">{x.name}</span>
                    <Kbd className="shrink-0">{x.k}</Kbd>
                  </button>
                ))}
              </div>
              <PendingPanel
                op={op}
                onResolved={() => {
                  refresh();
                  // 查回已经生效（或按原内容重提成了）：开单时拍的留夜确认单照样挂上
                  void arrange.bindSlips(order, null);
                  setOrder(null);
                  say('这一单核对过了', undefined, order.roomKey);
                }}
              />
              <OpErrorNotice state={op.state} onRoom={openAlertRoom} />
              <PendingPanel
                op={waitOp}
                onResolved={() => {
                  refresh();
                  setOrder(null);
                  say(`手牌 ${order.guest.tagCode} 的排队等房核对过了：已经排上`, '看页面上方「排队等房」', null);
                }}
              />
              {waitOp.state.phase === 'error' && <Notice tone="error" title={`排队没排上：${waitOp.state.message}`} className="mt-2" />}
              {/* 店主 2026-12-15：派钟的大按钮贴在右栏最下面，这一单再长也不用往下滚找它（iPad 横屏原来在屏幕外） */}
              <div className="sticky bottom-0 -mx-4 mt-3 -mb-3 rounded-b-[14px] border-t border-line bg-card px-4 py-3" data-testid="room-go-bar">
                <Button variant="primary" size="lg" className="h-14 w-full gap-2 px-3 text-[15px]" onClick={() => void mainAct()} disabled={op.busy || op.locked || waitOp.busy} data-testid="room-go">
                  <span className="min-w-0 truncate">{op.busy ? '正在派钟…' : mainText}</span>
                  {!need && <Kbd className="shrink-0">Enter</Kbd>}
                </Button>
              </div>
              {/* 店主 2026-12-12：项目、房间两行点开的选项目、选房弹窗 */}
              {arrange.pick && <OrderPickDialogs pick={arrange.pick} />}
            </OrderBox>
          ) : side.node ? (
            side.node
          ) : sel ? (
            <>
              <RoomDetailBox
                room={sel}
                now={now}
                dispatchedAt={dispatchedAt}
                acts={acts}
                primary={
                  sel.hotel && (sel.status === 'free' || sel.status === 'booked') && can('room.operate')
                    ? {
                        label: keyed(forBooking ? '按预约入住（回车）' : '入住（回车）', forBooking ? '按预约入住' : '入住'),
                        run: () => void mainAct(),
                        disabled: !!kit.ask || hotel.ops.checkin.locked,
                        testId: 'room-checkin',
                      }
                    : mainName(sel)
                      ? { label: mainName(sel)!, run: () => void mainAct(), disabled: !!kit.ask || op.locked, testId: 'room-primary' }
                      : arranger && canHostByHand(sel) && !sel.hotel && !order
                        ? { label: '开房', run: () => void openByTag(), disabled: !!kit.ask, testId: 'room-open-tag' }
                        : undefined
                }
                roster={can('room.operate') ? { act: (a, w) => void hotel.rosterAct(sel, a, w), busy: !!kit.ask || hotel.ops.people.state.phase === 'busy' } : undefined}
                showMoney={showMoney || can('room.session')}
                canBook={can('booking.manage')}
                canPrint={can('room.arrange') || can('room.dispatch') || can('room.session') || dispatcher || can('room.operate')}
                onOvernight={canNight ? (g) => void toggleNight(sel, g) : undefined}
                overnightBusy={moves.busy || moves.locked}
                onNightSlip={canSlip ? (g, photo) => addSlip(sel, g, photo) : undefined}
                onProtectAwait={canWaitOps ? (g) => void waitsBridge.protectAwait(sel, g) : undefined}
                protectBusy={waitsBridge.protectBusy}
                orderActs={
                  roomActions
                    ? {
                        move: (x) => void ops.move(sel, x.g),
                        swap: (x) => void ops.swapTech(sel, x),
                        change: (x) => void ops.changeItem(sel, x),
                        extend: (x) => void ops.extend(sel, x),
                        voidItem: (x) => void ops.voidItem(sel, x),
                      }
                    : undefined
                }
              >
                <PendingPanel op={state.op} onResolved={() => state.resolved()} />
                {[hotel.ops.open, hotel.ops.end, hotel.ops.cancel, hotel.ops.people].map((o, i) => (
                  <HotelPending key={i} op={o} onResolved={() => refresh()} />
                ))}
                {[hotel.ops.checkin, hotel.ops.close].map((o, i) => (
                  <HotelPending key={i} op={o} onResolved={() => refresh()} />
                ))}
                <OpErrorNotice state={state.op.state} onRoom={openAlertRoom} />
                {op.pending && <PendingPanel op={op} onResolved={() => refresh()} />}
                <HotelPending op={guestOp} onResolved={() => refresh()} />
                <PendingPanel op={moves.op} onResolved={() => moves.resolved()} />
                <OpErrorNotice state={moves.op.state} onRoom={openAlertRoom} />
                <HotelPending op={orderOp} onResolved={() => refresh()} />
              </RoomDetailBox>
              {showOrders && sel.status === 'in_use' && <RoomOrdersBox room={sel} can={can} onVoid={(x) => void orderVoid.voidLine(sel, x)} onClose={() => setShowOrders(false)} />}
              {showHist && sel.hotel && <RoomTimelineBox key={sel.hotel.id} roomId={sel.hotel.id} name={roomName(sel)} askRange={askRange} onClose={() => setShowHist(false)} />}
              {showHist && !sel.hotel && sel.spaceId !== null && <RoomHistoryBox spaceId={sel.spaceId} name={roomName(sel)} onClose={() => setShowHist(false)} />}
            </>
          ) : (
            <IdleBox />
          )}
          {dispatcher && session.technicians && !side.hideTechs && <TechBox techs={techs} now={gridNow} plannedEnd={plannedEndOf} vipSessions={vipSessions} />}
          {!!board?.todayBookings.length && <TodayBookings bookings={board.todayBookings} />}
        </DeskSideDrawer>
      </main>

      {/* 撤点单超过小额退菜上限：柚子的当场授权（这一页唯一自己弹的对话框） */}
      {orderVoid.dialog}
      {loose.dialog}
      {feeGrant.dialog}
      {/* 房态优化需求 4、5：消费明细（输 xf） */}
      {d12.dialog}
      {/* 记录查询的窗口：全店，或只看选中的这一间（输 cx / 点「房态记录」） */}
      {cartPicker.dialog}
      {records && <RoomRecordsDialog room={records === 'all' ? null : records} onAllRooms={() => setRecords('all')} onClose={() => setRecords(null)} />}
      {/* 底部：左输入框 + F 键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="room-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <DeskInput
            id="room"
            kit={kit}
            keys={askHold}
            inputRef={inputRef}
            label={label}
            text={text}
            onText={(v) => setText(v.slice(0, 40))}
            placeholder={placeholder}
            name="手牌号、房号、技师工号或项目"
            active={!!order}
            onSubmit={() => void enter()}
          />
          {reader && Date.now() - reader.at < 120_000 && (
            <p
              role="status"
              className={cn('mt-1.5 text-[12.5px] font-semibold', reader.tone === 'ok' ? 'text-pine' : reader.tone === 'warn' ? 'text-ember-deep' : 'text-clay')}
              data-testid="reader-message"
            >
              {reader.text}
            </p>
          )}
          <KeyButtons keys={ROOM_KEYS} />
        </div>
        <div className="w-full min-w-0 lg:w-[420px]" data-testid="room-ask">
          <AskPanel kit={kit} />
        </div>
      </footer>
    </div>
  );
}

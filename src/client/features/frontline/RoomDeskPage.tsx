/**
 * 前端线第二波（docs/FRONTLINE.md 第 8 节）：房态新版，放在 /crm/new/rooms，旧版 /crm/room-center 不动。
 * 照「收银员工作台」demo 的房态页整页重做：左边房间卡片，右边一栏常驻（这一单 / 选中这间房的详情、技师牌、今天的预约单），
 * 底部一个输入框走到底，需要追问时在右下就地问一句；除柚子的当场授权以外不弹窗。
 *
 * 需求方 2026-11-30 定：详情在右栏常驻；输入框把手牌、房号、技师、项目都查一遍，对上不止一个就地问；
 * 派钟、上钟、下钟、加钟、退钟、换技师从钟房搬到这一页；一次登记几个项目、等候名单、批量安排、安排记录暂未开放（清单在 docs/FRONTLINE_ROOMS_API.md）。
 * 没有空闲技师时：有空房就先开房候排（柚子 8.2.37），有技师了按 F9 补排；没有空房要排队（等候名单）暂未开放。
 * 选了排第一以外的技师，就地问是客人点名（点钟）还是轮钟改派（写原因），照柚子。
 * 技师到房核对手牌（柚子 8.2.37，店主定的固定环节）：F5 对要核对的钟先问客人的手牌号（技师自己填），对上了才开始计时。
 *
 * 接口都用柚子现有的（/api/room-center、/api/clockroom 及其动作），写操作走「结果待确认」（frontdesk/pending.tsx）。
 * 8.3.22 换到原地址之前补的（docs/FRONTLINE_ROOMS.md 第 2.10 节）：登记时 F6 选开始时间、房内点单记录（dj）与撤点单（cd）、派对房撤单（cf）。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate, NavLink, useNavigate } from 'react-router';
import { PRICE_TIER_LABELS, type PriceTier } from '@shared/catalog';
import type { ClockroomBoard } from '@shared/clockroom';
import { formatYuan } from '@shared/money';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import type { RoomOrderOutlet } from '@shared/room-orders';
import { ROOM_SERVICE_EXCLUDED_CATEGORIES } from '@shared/price-catalog';
import {
  arrangeRooms,
  asksOvernight,
  ROOM_START_LABELS,
  ROOM_STATUS_LABELS,
  ROOM_STATUSES,
  type RoomCard as Room,
  type RoomCenterBoard,
  type RoomGuestLookup,
  type RoomSellerLookup,
  type RoomStartMode,
  type RoomStatus,
  type RoomTagAlert,
} from '@shared/room-center';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import { normalizeTagCode } from '@shared/frontdesk';
import { api, ApiError, errorMessage } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { serverNowMs, useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Kbd, Notice, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { clockroomKey, roomUrl, useRefreshRoomCenter, useRoomAction, useRoomCenter } from '../room-center/queries';
import { foundPosted } from '../room-center/RegisterDialog';
import { RoomCard } from '../room-center/RoomCard';
import { TodayBookings } from '../room-center/TodayBookings';
import { AskPanel, useAsk } from './deskKit';
import { useDeskCardSwipe, type CardMessage, type DeskCardHit } from './deskCard';
import { FrontlineLinks, canSeeRooms } from './FrontlineNav';
import { FRONTLINE_PATHS, LEGACY_PATHS } from './frontlinePaths';
import { IdleBox, KeyButtons, OrderBox, RecentBox, RoomDetailBox, RoomHistoryBox, TagAlertsBar, TechBox } from './RoomDeskSide';
import { useHotelOps } from './roomDeskHotel';
import { useRoomOps } from './roomDeskOps';
import { useRoomExtras } from './roomDeskExtras';
import { hallOrder } from './roomDeskHall';
import { START_AGO_CHOICES, startModeOf, startProblem, startText, startedAtOf } from './roomDeskMerge';
import { RoomOrdersBox, useOrderVoid } from './roomDeskOrders';
import { roomOrderTarget, useRoomOrderOutlets } from '../room-center/RoomOrders';
import {
  askTag,
  awaitingOf,
  byTechNo,
  canHost,
  cantServe,
  createDigitHold,
  dispatchable,
  isServiceRoom,
  isDual,
  openSessionsOf,
  overdueOf,
  priceFor,
  roomCardProblem,
  rotationQueue,
  roomName,
  splitTokens,
  swipePaused,
  tagAskOf,
  tagLike,
  tagOptionsOf,
  techLabel,
  type DeskKey,
} from './roomDeskModel';

/** 正在安排的这一单：手牌、项目、房间、技师。没点名时轮钟自动定；awaitTech 是没技师时先开房候排 */
type Order = {
  guest: RoomGuestLookup;
  itemId: number | null;
  roomKey: string | null;
  techId: number | null;
  call: CallType;
  skipReason: string | null;
  awaitTech: boolean;
  join: boolean;
  seller: RoomSellerLookup | null;
  tier: PriceTier | null;
  overnight: boolean;
  /** 开始时间（8.3.22，照柚子旧版登记框；新版默认稍后上钟）：ago 是「已经开始了」的几分钟前 */
  start: RoomStartMode;
  ago: number;
};
const KEYS: DeskKey[] = [
  { key: 'F2', name: '加钟 / 选技师', st: 'ok' },
  { key: 'F3', name: '加项目', st: 'ok' },
  { key: 'F4', name: '换技师', st: 'ok' },
  { key: 'F5', name: '上钟 / 下钟', st: 'ok' },
  { key: 'F6', name: '退房', st: 'ok' },
  { key: 'F7', name: '换房', st: 'ok' },
  { key: 'F8', name: '同房加人', st: 'ok' },
  { key: 'F9', name: '排候排的技师', st: 'ok' },
  { key: 'F10', name: '标待清', st: 'ok' },
  { key: 'F11', name: '维修', st: 'ok' },
  { key: 'F12', name: '按状态筛', st: 'ok' },
];
const ALL = 'all';
/** 房间消费的几档（照 demo）；输「500-1000」「>500」「<300」另加一档。金额是分 */
type Spend = { label: string; min: number | null; max: number | null };
const SPENDS: Spend[] = [
  { label: '不限', min: null, max: null },
  { label: '¥300 以下', min: null, max: 30_000 },
  { label: '¥300–800', min: 30_000, max: 80_000 },
  { label: '¥800 以上', min: 80_000, max: null },
];
/** 输入框里的消费范围：500-1000、>500、<300（元） */
function parseSpend(raw: string): Spend | null {
  const t = raw.replace(/\s+/g, '').replace(/[¥￥元]/g, '');
  let m = t.match(/^(\d+)[-–~～](\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
    return { label: `¥${a}–${b}`, min: a! * 100, max: b! * 100 };
  }
  m = t.match(/^[>＞](\d+)$/);
  if (m) return { label: `¥${m[1]} 以上`, min: Number(m[1]) * 100, max: null };
  m = t.match(/^[<＜](\d+)$/);
  if (m) return { label: `¥${m[1]} 以下`, min: null, max: Number(m[1]) * 100 };
  return null;
}
/** 两个字母的命令（F 键用完了，照 demo；也认汉字） */
type Command = 'jl' | 'pm' | 'dd' | 'cf' | 'ft' | 'ch' | 'fx' | 'zx' | 'bd' | 'ls' | 'dt' | 'dj' | 'cd';
const COMMANDS: Record<string, Command> = {
  jl: 'jl',
  记录: 'jl',
  pm: 'pm',
  平面图: 'pm',
  dd: 'dd',
  点单: 'dd',
  cf: 'cf',
  撤房: 'cf',
  ft: 'ft',
  房态: 'ft',
  ch: 'ch',
  撤回: 'ch',
  fx: 'fx',
  房型: 'fx',
  // 需求方 2026-12-01 第 7 条：柚子旧版房态有的几样搬进来
  zx: 'zx',
  零售: 'zx',
  杂项: 'zx',
  bd: 'bd',
  补单: 'bd',
  ls: 'ls',
  历史: 'ls',
  // 需求方 2026-12-01 第 9 条选 A：柚子的「休息大厅开单」现在搬进来
  dt: 'dt',
  大厅: 'dt',
  大厅开单: 'dt',
  // 8.3.22：房内点单记录、逐行撤点单（照柚子旧版房态的点单记录）
  dj: 'dj',
  点单记录: 'dj',
  cd: 'cd',
  撤点单: 'cd',
};

export function RoomDeskPage() {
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
  const clock = useQuery({ queryKey: clockroomKey, queryFn: () => api.get<ClockroomBoard>('/api/clockroom'), enabled: dispatcher && session.technicians });
  const catalog = useCatalog();
  const refresh = useRefreshRoomCenter();
  const now = useServerNow(board?.serverTime, 20_000);
  /** 房间卡片那一片用的「现在」：取到 10 秒，敲字重画页面时不变（useServerNow 每次重画都是新的毫秒数），RoomGrid 才不跟着重画 */
  const gridNow = Math.floor(now / 10_000) * 10_000;
  // 出单员默认是自己（照 demo）；柚子登记要核对出单员的工号
  const seller = useQuery({
    queryKey: ['room-center', 'seller', session.staff.username],
    queryFn: () => api.get<RoomSellerLookup>(`/api/room-center/seller?no=${encodeURIComponent(session.staff.username)}`),
    enabled: dispatcher && can('frontdesk.operate'),
    retry: false,
    staleTime: 60_000,
  });

  const [tab, setTab] = useState(ALL);
  const [status, setStatus] = useState<RoomStatus | null>(null);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [order, setOrder] = useState<Order | null>(null);
  const [recent, setRecent] = useState<{ text: string; roomKey: string | null; at: number } | null>(null);
  /** 要再按一次才做的（恢复使用……）：记着是哪一间的哪一件事 */
  const [armed, setArmed] = useState<string | null>(null);
  const [alertBusy, setAlertBusy] = useState<number | null>(null);

  const rooms = useMemo(() => board?.rooms ?? [], [board]);
  const cats = board?.categories ?? [];
  const inTab = useMemo(() => rooms.filter((r) => tab === ALL || r.categoryKey === tab), [rooms, tab]);
  const [extra, setExtra] = useState<'overdue' | 'overnight' | null>(null);
  const [spend, setSpend] = useState<Spend | null>(null);
  const [zone, setZone] = useState<number | 'none' | null>(null);
  const shown = useMemo(
    () =>
      arrangeRooms(
        inTab.filter(
          (r) =>
            (!status || r.status === status) &&
            (extra !== 'overdue' || overdueOf(r, gridNow)) &&
            (extra !== 'overnight' || r.guests.some((g) => g.overnight)) &&
            (!spend || (r.amount !== null && r.amount > 0 && (spend.min === null || r.amount >= spend.min) && (spend.max === null || r.amount < spend.max))) &&
            (zone === null || (r.kind === 'hall' && (zone === 'none' ? !r.hallZone : r.hallZone?.id === zone))),
        ),
        { order: 'asc', overnightOnly: false },
      ),
    [inTab, status, extra, spend, zone, gridNow],
  );
  const overdueN = inTab.filter((r) => overdueOf(r, now)).length;
  const nightN = inTab.filter((r) => r.guests.some((g) => g.overnight)).length;
  const hallBeds = inTab.filter((r) => r.kind === 'hall');
  const filtering = !!status || !!extra || !!spend || zone !== null;
  const clearFilters = () => {
    setStatus(null);
    setExtra(null);
    setSpend(null);
    setZone(null);
  };
  const sel = shown.find((r) => r.key === selKey) ?? rooms.find((r) => r.key === selKey) ?? null;
  /** 点房间卡片：选中（open 时光标回到输入框）。不随敲字变，房间卡片那一片敲字时不重画（RoomGrid） */
  const pickCard = useCallback((key: string, open: boolean) => {
    setSelKey(key);
    if (open) inputRef.current?.focus();
  }, []);
  const countOf = (s: RoomStatus) => inTab.filter((r) => r.status === s).length;
  const showMoney = !board?.statusOnly;

  // ── 技师、项目、价钱（算法照柚子的登记框） ──
  const rules = clock.data?.techRules;
  const techs = useMemo(() => clock.data?.technicians ?? [], [clock.data]);
  const sessionInfo = useMemo(() => new Map((clock.data?.sessions ?? []).map((s) => [s.id, s])), [clock.data]);
  const dispatchedAt = (id: number) => sessionInfo.get(id)?.createdAt ?? null;
  const plannedEndOf = useCallback((id: number) => sessionInfo.get(id)?.plannedEnd ?? null, [sessionInfo]);
  const itemsFor = (zone: RoomGuestLookup['zone'] | null) =>
    (catalog.data?.items ?? []).filter(
      (i) => i.active && i.technicianRequired && (!i.gender || !zone || i.gender === zone) && !ROOM_SERVICE_EXCLUDED_CATEGORIES.includes(i.catalogCategory?.code ?? ''),
    );
  const items = useMemo(() => itemsFor(order?.guest.zone ?? null), [catalog.data, order?.guest.zone]); // eslint-disable-line react-hooks/exhaustive-deps
  const item = order?.itemId ? (items.find((i) => i.id === order.itemId) ?? null) : null;
  const room = order?.roomKey ? (rooms.find((r) => r.key === order.roomKey) ?? null) : null;
  const queue = useMemo(() => rotationQueue(techs, item, rules, null), [techs, item, rules]);
  const named = order?.techId ? (techs.find((t) => t.id === order.techId) ?? null) : null;
  const tech = order?.awaitTech ? null : (named ?? queue[0] ?? null);
  const price = item ? priceFor(item, tech, rules, order?.tier ?? null) : null;
  /** 出单员：默认是自己，F3 改（业绩记在出单员名下） */
  const sellerNow = order?.seller ?? seller.data ?? null;
  const askNight = !!room && asksOvernight(room.kind, room.businessType);

  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: order?.guest.visitId ?? null, staffName: session.staff.displayName, pick: foundPosted });
  const state = useRoomAction(sel ?? { spaceId: null, code: '' }, 'space_state');
  const moves = useRoomAction(sel ?? { spaceId: null, code: '' }, 'space_dispatch');
  /** 房里客人的记账动作（加钟、加项目、换技师、换项目）：按客人认「结果待确认」，提交时带 visitIds */
  const guestOp = useFrontdeskOp<RoomCenterBoard | true>({ type: 'bill_post', visitId: null, staffName: session.staff.displayName, pick: foundPosted });
  /** 同房加人：按了 F8、还没刷第 2 位客人的手牌时记着是哪一间 */
  const [joinRoom, setJoinRoom] = useState<string | null>(null);
  const say = (title: string, body: string | undefined, roomKey: string | null) => {
    setRecent({ text: body ? `${title}。${body}` : title, roomKey, at: Date.now() });
    toast({ tone: 'success', title, body });
    if (roomKey) {
      setSelKey(roomKey);
      // 派到的房间被页签、状态筛选挡住时放开，让它看得见（照 demo）
      const r = rooms.find((x) => x.key === roomKey);
      if (r && tab !== ALL && r.categoryKey !== tab) setTab(ALL);
      if (status) setStatus(null);
    }
  };
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const fail = (title: string, e: unknown) => toast({ tone: 'error', title, body: errorMessage(e) });
  const newOrder = (guest: RoomGuestLookup, roomKey: string | null = null, join = false): Order => ({
    guest,
    itemId: null,
    roomKey,
    techId: null,
    call: 'rotation',
    skipReason: null,
    awaitTech: false,
    join,
    seller: null,
    tier: null,
    overnight: false,
    start: 'later',
    ago: 10,
  });

  /** 选房间（就地问）：选中的那间能用就排第一；其余按房号列空着的。柚子没有「项目在哪类房做」「离前台多远」的数据，推荐只按房号 */
  const pickRoom = async (cur: Order) => {
    const free = arrangeRooms(rooms.filter(canHost), { order: 'asc', overnightOnly: false });
    const list = sel && canHost(sel) ? [sel, ...free.filter((r) => r.key !== sel.key)] : free;
    if (!list.length) return no('现在没有空着的技师房、床位', '没有空房时排队（等候名单）暂未开放；先等房间清出来');
    const it = items.find((i) => i.id === cur.itemId);
    const v = await kit.askFor({
      title: `选房间${it ? ` · ${it.name}` : ''}`,
      prompt: '输入序号或房号后回车；直接回车用选中的房间',
      confirmDigit: true,
      options: list.slice(0, 9).map((r, i) => ({
        label: roomName(r),
        sub: [i === 0 ? (sel?.key === r.key ? '选中的这间（推荐）' : '按房号第一间（推荐）') : '', r.businessType, r.capacity ? `${r.capacity} 人间` : '', ROOM_STATUS_LABELS[r.status]]
          .filter(Boolean)
          .join(' · '),
        value: r.key,
      })),
      placeholder: '房号',
    });
    if (!v) return;
    const typed = rooms.find((r) => r.key === v) ?? rooms.find((r) => r.code.toUpperCase() === v.trim().toUpperCase());
    if (!typed) return no(`没有房间「${v}」`);
    if (!canHost(typed)) return no(`${roomName(typed)}现在是「${ROOM_STATUS_LABELS[typed.status]}」，不能安排`, typed.status === 'dirty' ? '先清洁完成再用' : '换一间空着的技师房或床位');
    setOrder((o) => (o ? { ...o, roomKey: typed.key } : o));
  };

  /** 定了一位技师：排第一的就是轮钟；点名的就是点钟；轮钟不派排第一的，问是客人点名还是轮钟改派（照柚子：改派写原因、记「跳过」） */
  const chooseTech = async (techId: number, direct: boolean) => {
    const t = techs.find((x) => x.id === techId);
    if (!order || !t) return;
    const why = cantServe(t, item, rules, null);
    if (why) return no(`${t.techNo} 号${why}`);
    if (direct || !queue[0] || queue[0].id === t.id || t.busy) {
      // 敲 #工号 是点钟；在钟上的只能点钟（要等钟）
      const call: CallType = queue[0]?.id === t.id && !direct ? 'rotation' : 'designated';
      return setOrder({ ...order, techId: t.id, call, skipReason: null, awaitTech: false });
    }
    const how = await kit.askFor({
      title: `${techLabel(t)} · 算点钟还是轮钟`,
      prompt: `轮钟现在轮到 ${techLabel(queue[0])}。客人点名要他，还是轮钟改派给他？`,
      options: [
        { label: '客人点名（点钟）', sub: '记点钟，按点钟算提成', value: 'designated' },
        { label: '轮钟改派', sub: clock.data?.rules.skipNeedsReason ? '记轮钟，要写改派原因；跳过的技师记进钟房日志' : '记轮钟；跳过的技师记进钟房日志', value: 'rotation' },
      ],
    });
    if (how === 'designated') return setOrder({ ...order, techId: t.id, call: 'designated', skipReason: null, awaitTech: false });
    if (how !== 'rotation') return;
    const reason = await kit.askFor({ title: `轮钟改派 · ${techLabel(t)}`, prompt: `为什么不派 ${techLabel(queue[0])}？至少 2 个字`, placeholder: '改派原因' });
    if (reason === null) return;
    if (clock.data?.rules.skipNeedsReason && reason.trim().length < 2) return toast({ tone: 'error', title: '写一下原因，至少 2 个字' });
    setOrder({ ...order, techId: t.id, call: 'rotation', skipReason: reason.trim() || null, awaitTech: false });
  };
  /** F3（正在安排时）改出单员：输工号（或系统账号的登录名），柚子核对是谁 */
  const pickSeller = async () => {
    if (!order) return;
    const v = await kit.askFor({ title: '出单员', prompt: `输出单员的工号（现在是 ${sellerNow ? `${sellerNow.no} ${sellerNow.name}` : '没有'}；业绩记在出单员名下）`, placeholder: '工号' });
    if (!v?.trim()) return;
    try {
      const got = await api.get<RoomSellerLookup>(`/api/room-center/seller?no=${encodeURIComponent(v.trim())}`);
      setOrder((o) => (o ? { ...o, seller: got } : o));
      no(`出单员改成 ${got.no} ${got.name}`);
    } catch (e) {
      fail(`员工名单里没有「${v.trim()}」`, e);
    }
  };
  /** F4（正在安排时）换档次：价目表上这个项目有几档就轮着换；价格跟技师等级走的不能选（照柚子） */
  const turnTier = () => {
    if (!order || !item) return no('先定项目，再换档次');
    if (item.prices.length < 2) return no(`${item.name}只有一档价格`);
    if (rules?.tierByGrade && !isDual(item)) return no('店里设的是价格跟技师等级走', '选了技师档次就定了，不能单独换');
    const tiers = item.prices.map((x) => x.tier);
    const cur = price?.tier ?? tiers[0]!;
    const next = tiers[(tiers.indexOf(cur) + 1) % tiers.length]!;
    setOrder({ ...order, tier: next, techId: rules?.tierByGrade ? null : order.techId });
    const unit = item.prices.find((x) => x.tier === next)?.price;
    no(`档次：${PRICE_TIER_LABELS[next]}${unit !== undefined ? ` · ${formatYuan(unit)}` : ''}`, '再按 F4 换下一档');
  };
  /** F5（正在安排时）过夜 / 不过夜：只有按摩房、足浴房、SPA 房问（照柚子；休息大厅的床位不记过夜） */
  const turnNight = () => {
    if (!order) return;
    if (!room) return no('先定房间，再定过不过夜');
    if (!askNight) return no(`${roomName(room)}不记过夜`, '过夜只记技师房（休息大厅的床位不记）');
    setOrder({ ...order, overnight: !order.overnight });
    no(order.overnight ? '改回不过夜' : '记为过夜：客人做完在房里过夜，卡片上会标「过夜」');
  };
  /** F6（正在安排时）开始时间（8.3.22，照柚子旧版登记框）：稍后上钟 / 现在开始 / 已经开始了（几分钟前）；到房核对开着、候排的一律稍后上钟 */
  const pickStart = async () => {
    if (!order) return;
    if (board?.tagCheck) return no('店里开了到房核对，开始时间不另选', '技师到房与客人当面核对手牌（技师自己填牌号）后开始计时');
    if (order.awaitTech) return no('开房候排的稍后开始', '补排技师、技师到房以后才开始计时');
    const v = await kit.askFor({
      title: '开始时间',
      prompt: `现在是「${ROOM_START_LABELS[order.start]}」`,
      options: [
        { label: ROOM_START_LABELS.later, sub: '先占房、挂账、派钟；技师到了选中这间按 F5 上钟', value: 'later' },
        { label: ROOM_START_LABELS.now, sub: '派钟同时开始计时（技师在钟上的等下钟以后）', value: 'now' },
        { label: ROOM_START_LABELS.at, sub: '补记：选几分钟前开始的', value: 'at' },
      ],
    });
    if (v !== 'later' && v !== 'now' && v !== 'at') return;
    let ago = order.ago;
    if (v === 'at') {
      const m = await kit.askFor({
        title: `${ROOM_START_LABELS.at} · 几分钟前`,
        prompt: '按数字键选一档',
        options: START_AGO_CHOICES.map((n) => ({ label: `${n} 分钟前`, sub: `按 ${formatTime(new Date(now - n * 60_000).toISOString())} 开始计时`, value: String(n) })),
      });
      if (m === null) return;
      const got = START_AGO_CHOICES.find((n) => String(n) === m);
      if (!got) return no('按数字键选一档');
      ago = got;
    }
    setOrder((o) => (o ? { ...o, start: v, ago } : o));
    const why = startProblem(v, tech);
    no(why ?? `开始时间：${ROOM_START_LABELS[v]}`, why ? '换一位空闲的技师，或按 F6 换开始时间' : '再按 F6 能改');
  };
  /** F2（正在安排时）选技师：第一项是轮钟，下面列能派的技师和此刻的状态 */
  const pickTech = async () => {
    if (!order) return;
    if (!item) return no('先定项目，再选技师');
    const list = techs.filter(dispatchable).sort(byTechNo);
    if (!list.length) return no('现在没有在牌上的技师', '上牌在钟房');
    const v = await kit.askFor({
      title: `选技师 · ${item.name}`,
      prompt: '按数字键选，或直接敲 #工号；「轮钟」是按排位自动定',
      options: [
        { label: '轮钟', sub: queue[0] ? `轮到 ${techLabel(queue[0])}` : '现在没有空闲、会做的', value: 'rotation' },
        ...list.slice(0, 8).map((t) => ({
          label: techLabel(t),
          sub: cantServe(t, item, rules, null) ?? (t.busy ? (t.busy.status === 'serving' ? '在钟上，点钟要等钟' : '派了还没到房，点钟要等钟') : t.state === 'rest' ? '暂离' : '空闲'),
          value: String(t.id),
        })),
      ],
      placeholder: '#工号',
    });
    if (v === null) return;
    if (v === 'rotation') return setOrder({ ...order, techId: null, call: 'rotation', skipReason: null, awaitTech: false });
    const t = list.find((x) => String(x.id) === v) ?? techs.find((x) => x.techNo.toUpperCase() === v.replace(/^[#＃jJ]/, '').toUpperCase());
    if (!t) return no(`没有 ${v.replace(/^[#＃jJ]/, '')} 号技师`);
    await chooseTech(t.id, /^[#＃jJ]/.test(v));
  };

  /**
   * 敲了（或刷到）一位在店客人的手牌：已经登记在房里的选中那间、说一句；没登记的开一单（按了 F8 同房加人的，房间就是那一间）。
   * 正在给别的客人安排时不换人，返回 false
   */
  const openGuest = (g: RoomGuestLookup): boolean => {
    if (order && order.guest.visitId !== g.visitId) {
      no(`正在给手牌 ${order.guest.tagCode} 安排`, '一次排一位：先回车派掉这一单，或 Esc 退回');
      return false;
    }
    if (g.registeredIn) {
      const at = rooms.find((r) => r.guests.some((x) => x.visitId === g.visitId));
      if (at) setSelKey(at.key);
      const open = at ? openSessionsOf(at).filter((x) => x.g.visitId === g.visitId) : [];
      no(`手牌 ${g.tagCode} 在 ${g.registeredIn}${open.length ? `：${open.map((x) => x.s.itemName).join('、')}` : ''}`, '已经选中那间房；同一位客人同时只登记在一间房（要去别的房先退房或换房）');
      return true;
    }
    if (joinRoom) {
      setOrder(newOrder(g, joinRoom, true));
      setJoinRoom(null);
    } else setOrder(newOrder(g, order?.roomKey ?? null));
    void clock.refetch();
    return true;
  };
  const openGuestNow = useRef(openGuest);
  openGuestNow.current = openGuest;

  /** 输入框里的一样东西：手牌、房号、技师、项目都查一遍；只对上一个直接用，对上不止一个就地问（需求方 2026-11-30 定） */
  const take = async (tok: string): Promise<boolean> => {
    const q = normalizeQuery(tok);
    const up = tok.toUpperCase();
    type Hit = { kind: '手牌' | '房间' | '技师' | '项目'; label: string; sub?: string; run: () => void | Promise<void> };
    const hits: Hit[] = [];
    /** 像手牌、但不是在店的手牌：别的（房号、技师、项目）也都没对上时才把原因说出来 */
    let tagErr: unknown = null;
    if (tagLike(tok) && dispatcher) {
      try {
        const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(normalizeTagCode(tok))}`);
        hits.push({
          kind: '手牌',
          label: `手牌 ${g.tagCode}`,
          sub: g.registeredIn ? `在 ${g.registeredIn}` : g.guest,
          run: () => void openGuest(g),
        });
      } catch (e) {
        // 不是在店的手牌：接着当房号、技师、项目查；只像手牌、别的都没对上时把原因说出来
        tagErr = e;
      }
    }
    for (const r of rooms.filter((x) => x.code.toUpperCase() === up || x.name === tok))
      hits.push({
        kind: '房间',
        label: roomName(r),
        sub: ROOM_STATUS_LABELS[r.status],
        run: () => {
          if (order && canHost(r)) setOrder({ ...order, roomKey: r.key });
          else if (order) no(`${roomName(r)}现在是「${ROOM_STATUS_LABELS[r.status]}」，不能安排`, r.status === 'dirty' ? '先清洁完成再用' : '换一间空着的技师房或床位');
          setSelKey(r.key);
          if (tab !== ALL && r.categoryKey !== tab) setTab(ALL);
          if (status && r.status !== status) setStatus(null);
        },
      });
    const techNo = tok.replace(/^[#＃jJ]/, '').toUpperCase();
    for (const t of techs.filter((x) => x.techNo.toUpperCase() === techNo && (/^[#＃jJ]/.test(tok) || !!order)))
      hits.push({
        kind: '技师',
        label: techLabel(t),
        sub: order ? '点钟' : t.busy ? '在忙' : t.state === 'on' ? '空闲' : '不在牌上',
        run: () => {
          if (!order)
            return no(
              `${techLabel(t)}：${t.busy ? (t.busy.status === 'serving' ? '在钟上' : '派了还没到房') : t.state === 'on' ? '空闲' : t.state === 'rest' ? '暂离' : '不在牌上'}`,
              '先刷手牌、定项目再点钟',
            );
          if (!item) return no('先定项目，再点技师');
          return chooseTech(t.id, true);
        },
      });
    if (!/^[#＃]/.test(tok))
      for (const i of itemsFor(order?.guest.zone ?? null)
        .filter((x) => matchesQuery(q, [x.name, x.catalogCode ?? '']))
        .slice(0, 9))
        hits.push({
          kind: '项目',
          label: i.name,
          sub: `${i.durationMinutes ?? '—'} 分钟 · ${formatYuan(i.price)}`,
          run: async () => {
            if (!order) return no('先刷手牌，再敲项目', `「${i.name}」要先知道是哪位客人做`);
            const next = { ...order, itemId: i.id, techId: null, call: 'rotation' as CallType, skipReason: null, awaitTech: false };
            setOrder(next);
            if (!next.roomKey) await pickRoom(next);
          },
        });
    if (!hits.length) {
      if (tagErr) {
        fail(`手牌 ${normalizeTagCode(tok)}`, tagErr);
        return false;
      }
      toast({ tone: 'error', title: `没有找到「${tok}」`, body: '可以输手牌号、房号、#工号（点钟），或项目名、首字母' });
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

  /** 派钟（或先开房候排）：项目挂到手牌、房间占住、通知技师到房；技师到房核对手牌以后才开始计时 */
  const dispatch = async () => {
    if (!order || !item || !room || !price || price.unit === null) return;
    if (!sellerNow) return toast({ tone: 'error', title: '出单员的工号没核对上', body: seller.isError ? errorMessage(seller.error) : '稍等一下再按回车' });
    const where = roomName(room);
    const waiting = order.awaitTech;
    if (!waiting && !tech) return;
    const start = startModeOf(order.start, { tagCheck: !!board?.tagCheck, awaitTech: waiting });
    const late = startProblem(start, waiting ? null : tech);
    if (late) return toast({ tone: 'error', title: late, body: '换一位空闲的技师，或按 F6 换开始时间' });
    const done = await op.submit((key) => ({
      url: roomUrl(room.spaceId!, 'register'),
      body: {
        clientKey: key,
        tagCode: order.guest.tagCode,
        itemId: item.id,
        tier: price.sendTier,
        quantity: 1,
        technicianId: waiting ? undefined : tech!.id,
        callType: waiting ? 'rotation' : order.call,
        skipReason: !waiting && order.call === 'rotation' && order.skipReason ? order.skipReason : undefined,
        awaitTech: waiting ? true : undefined,
        sellerNo: sellerNow.no,
        overnight: askNight && order.overnight,
        note: '',
        start,
        startedAt: startedAtOf(start, order.ago, serverNowMs()),
        join: order.join,
        expectedTotal: Math.max(1, price.unit!),
      },
      tagCodes: [order.guest.tagCode],
      summary: `房态登记 ${where}：${item.name}（${waiting ? '暂不指定技师 · 候排' : `${techLabel(tech!)} · ${CALL_TYPE_LABELS[order.call]}`}，出单员 ${sellerNow.no}）${askNight && order.overnight ? '（过夜）' : ''}${start === 'later' ? '' : `（${ROOM_START_LABELS[start]}）`}`,
      amount: waiting ? null : price.unit,
    }));
    if (!done) return;
    refresh(done === true ? null : done);
    setOrder(null);
    setText('');
    if (waiting) say(`${where}开房候排：手牌 ${order.guest.tagCode} · ${item.name}`, '还没挂账、没派钟；有空闲技师时选中这间回车或按 F9 排技师', room.key);
    else
      say(
        `已派钟：${techLabel(tech!)}请到 ${where}`,
        `手牌 ${order.guest.tagCode} · ${item.name} · ${formatYuan(price.unit)} 挂到手牌；${
          start === 'later'
            ? board?.tagCheck
              ? '技师到房跟客人核对手牌后开始计时（选中这间按 F5）'
              : '技师到房后选中这间按 F5 上钟'
            : tech!.busy
              ? `${tech!.techNo} 号在钟上，下钟以后接着做`
              : start === 'at'
                ? `按 ${order.ago} 分钟前开始计时`
                : '已经开始计时'
        }`,
        room.key,
      );
  };

  /** F5 上钟 / 下钟：要到房核对的先问客人的手牌号（技师自己填，不带入）；几个钟先问是哪一个 */
  const toggleClock = async (r: Room) => {
    const list = openSessionsOf(r);
    if (!list.length) return no(`${roomName(r)}没有可以上钟、下钟的项目`, awaitingOf(r).length ? '候排的客人还没排技师：按 F9 或回车排技师' : undefined);
    let one = list[0]!;
    if (list.length > 1) {
      const v = await kit.askFor({
        title: `上钟 / 下钟 · ${roomName(r)}`,
        prompt: '哪一个钟？',
        options: list.map((x, k) => ({
          // 手牌放在最前面：滴客人的手牌就选这一个钟（tagOptionsOf）
          label: `手牌 ${x.g.tagCode} · ${x.s.techNo} 号 ${x.s.techName} · ${x.s.itemName}`,
          sub: x.s.status === 'waiting' ? (x.s.needsTagCheck ? '等到房核对' : '待上钟') : '在钟上',
          value: String(k),
        })),
      });
      if (v === null) return;
      one = list[Number(v)] ?? one;
    }
    const { s } = one;
    if (s.status === 'waiting' && s.needsTagCheck) {
      // 滴客人的手牌也行（认刷卡）：等于技师敲了这个牌号，照样由柚子核对
      const tag = await askTag(kit, {
        title: `到房核对 · ${s.techNo} 号 ${s.techName}`,
        prompt: `${roomName(r)} · ${s.itemName}：技师到客人跟前当面核对手牌，自己填客人的手牌号；对上了这一刻开始计时`,
        placeholder: '客人的手牌号（技师填）',
      });
      if (!tag?.trim()) return;
      try {
        await api.post(`/api/clockroom/sessions/${s.id}/arrive`, { tagCode: tag.trim() });
        refresh();
        void clock.refetch();
        return say(`${s.techNo} 号到房核对通过，开始计时`, `${roomName(r)} · ${s.itemName} · ${s.minutes} 分钟`, r.key);
      } catch (e) {
        refresh();
        if (e instanceof ApiError && e.code === 'TAG_MISMATCH') return toast({ tone: 'error', title: '手牌号对不上，没有开始计时', body: `${errorMessage(e)}（已记一条异常，前台在页面顶上核实）` });
        return fail('没核对上', e);
      }
    }
    const start = s.status === 'waiting';
    try {
      await api.post(`/api/clockroom/sessions/${s.id}/${start ? 'start' : 'finish'}`);
      refresh();
      void clock.refetch();
      say(
        start ? `${s.techNo} 号 ${s.techName}上钟，开始计时` : `${s.techNo} 号 ${s.techName}下钟`,
        start ? `${roomName(r)} · ${s.itemName} · ${s.minutes} 分钟` : `${roomName(r)} · ${s.itemName}；技师按店里的规则回排位`,
        r.key,
      );
    } catch (e) {
      fail(start ? '没上钟' : '没下钟', e);
    }
  };
  /** 房态动作（柚子现成的）：清洁完成、标待清、恢复使用（恢复要再按一次，照 demo） */
  const roomState = async (r: Room, action: 'cleaned' | 'dirty' | 'restore') => {
    if (r.hotel) return no(`${roomName(r)}是客房：打扫、维修在客房自己的房态里改`, '先用旧版房态（客房的房态改错了还能撤回一次）');
    if (!can('room.housekeep')) return no(`${roomName(r)}：${{ cleaned: '清洁完成', dirty: '标待清', restore: '恢复使用' }[action]}要「客房打扫、维修」权限`);
    if (action === 'restore' && armed !== `restore-${r.key}`) {
      setArmed(`restore-${r.key}`);
      return no(`${roomName(r)}恢复使用${r.maintenance ? `（「${r.maintenance.reason}」修好了）` : ''}`, '再按一次回车确认；Esc 不做');
    }
    setArmed(null);
    const name = { cleaned: '清洁完成', dirty: '标了待清', restore: '恢复使用' }[action];
    const okDone = await state.run(action, { expectedVersion: r.version, ...(action === 'cleaned' ? {} : { note: '' }) }, `${name} ${roomName(r)}`);
    if (okDone) say(`${roomName(r)}${name}`, action === 'cleaned' ? '可以排房了' : action === 'dirty' ? '保洁那边会看到；清洁完成后选中它按回车' : '回到维修以前的样子', r.key);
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

  const ops = useRoomOps({
    kit,
    board,
    rooms,
    techs,
    clock: clock.data,
    itemsFor,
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
    startJoin: (r) => {
      if (r.status === 'free' || r.status === 'booked') {
        setJoinRoom(r.key);
        return no(`给 ${roomName(r)} 安排项目`, '刷手牌或输牌号，再输项目首字母');
      }
      setJoinRoom(r.key);
      no(`同房加人 · ${roomName(r)}`, `刷第 ${r.guests.length + 1} 位客人的手牌，再输项目${r.capacity ? `（${r.capacity} 人间；柚子现在不按人数拦）` : ''}`);
    },
    toggleClock,
  });
  const hotel = useHotelOps(sel, { kit, staffName: session.staff.displayName, canOperate: can('room.operate'), now, say, no, fail, refresh: () => refresh() });
  // 房里点水吧果吧（按房间认「结果待确认」）、房间历史开没开
  const orderTarget = sel ? roomOrderTarget(sel) : null;
  const orderOp = useFrontdeskOp<unknown>({ type: 'room_order', visitId: orderTarget?.visitId ?? null, roomKey: sel?.key ?? null, staffName: session.staff.displayName, pick: () => true });
  const panelOutlets = useRoomOrderOutlets();
  const [showHist, setShowHist] = useState(false);
  const [showOrders, setShowOrders] = useState(false);
  useEffect(() => {
    setShowHist(false);
    setShowOrders(false);
  }, [sel?.key]);
  const orderVoid = useOrderVoid({ kit, can, say, no, fail, refresh: () => refresh() });
  const extras = useRoomExtras({
    kit,
    board,
    clock: clock.data,
    catalogItems: catalog.data?.items ?? [],
    can,
    outletsAllowed: panelOutlets.filter((o): o is RoomOrderOutlet => o !== 'restaurant'),
    seller: sellerNow ?? null,
    bill: guestOp,
    order: orderOp,
    say,
    no,
    fail,
    refresh: () => refresh(),
    goDining: (r) => void goDining(r),
  });
  /** 这间房的状态用不上这个键时，说一句能用哪几个 */
  const stateHint = (r: Room) =>
    r.status === 'free' || r.status === 'booked'
      ? '刷手牌安排项目，F8 指定这间，F10 标待清，F11 维修'
      : r.status === 'dirty'
        ? '回车清洁完成，F11 报修'
        : r.status === 'maintenance'
          ? '回车恢复使用，F11 改维修信息'
          : '回车打开客人的操作';
  /** 点单（输 dd）：RM-11 按柚子。餐饮带着手牌、房号去点单页（新版）；水吧、果吧在旧版房态卡片上的「点单」里点 */
  /** 点单的餐饮：带着手牌、房号去新版点单页（几位客人先问挂到谁） */
  const goDining = async (r: Room) => {
    const picked =
      r.guests.length <= 1
        ? String(r.guests[0]?.visitId ?? '')
        : await kit.askFor({
            title: `点餐 · ${roomName(r)}`,
            prompt: '挂到哪位客人的手牌上',
            options: r.guests.map((x) => ({ label: `手牌 ${x.tagCode}`, sub: showMoney ? `账上 ${formatYuan(x.billAmount)}` : x.guest, value: String(x.visitId) })),
          });
    const g = r.guests.find((x) => String(x.visitId) === picked);
    if (!g) return;
    navigate(`${FRONTLINE_PATHS.order}?tag=${encodeURIComponent(g.tagCode)}&room=${encodeURIComponent(r.code)}`);
  };
  /** 两个字母的命令 */
  const runCommand = async (cmd: Command) => {
    if (cmd === 'jl') return no('安排记录暂未开放', '每间房的历史在旧版房态的房间详情里；技师的钟在钟房记录里');
    if (cmd === 'pm') return void navigate(`${LEGACY_PATHS.rooms}?view=map`);
    if (cmd === 'fx') return can('settings.manage') || can('catalog.manage') ? void navigate('/admin/spaces/room-categories') : no('房型页签在后台配', '要「系统设置」权限：请楼面主管或店长来改');
    if (cmd === 'ch') return no('撤回房态只有客房有', '客房的房态在旧版房态里改、撤回');
    if (cmd === 'dt') {
      if (!dispatcher || !can('frontdesk.operate') || !session.technicians) return no('大厅开单要「钟房派钟」和「前台操作」权限');
      return hallOrder({ kit, board, clock: clock.data, itemsFor, seller: seller.data ?? null, bill: guestOp, say, no, refresh }, sel && sel.kind === 'hall' && canHost(sel) ? sel : null);
    }
    if (!sel) return no('先选中一间房', '方向键选，或敲房号回车');
    if (cmd === 'dd') return extras.roomOrder(sel);
    if (cmd === 'zx') return extras.goods(sel);
    if (cmd === 'bd') return extras.backfill(sel);
    if (cmd === 'ls') return void setShowHist((x) => !x);
    if (cmd === 'dj') return sel.status === 'in_use' ? void setShowOrders((x) => !x) : no(`${roomName(sel)}现在没有客人`, '点单记录看的是房里现在的客人');
    if (cmd === 'cd') return sel.status === 'in_use' ? orderVoid.voidLine(sel) : no(`${roomName(sel)}现在没有客人`, '撤的是房里现在的客人点的');
    if (cmd === 'cf') return sel.usage ? hotel.cancelUsage(sel) : ops.revoke(sel);
    if (cmd === 'ft') return ops.changeState(sel, roomState);
  };
  /** 回车（输入框空着）：正在安排就往下走一步；没在安排就做选中这间房的主操作 */
  const mainAct = async () => {
    if (order) {
      if (!item) return no('敲项目名或首字母，回车', `手牌 ${order.guest.tagCode} 要做什么项目？`);
      if (!room) return pickRoom(order);
      if (!tech && !order.awaitTech) {
        if (!rules) return no('技师排位还没取到', '稍等一下再按回车');
        const v = await kit.askFor({
          title: `${item.name}现在没有空闲技师`,
          prompt: `${roomName(room)}空着：可以先开房候排，有技师了再排（还没挂账、不派钟）；客人点名的话敲 #工号（在钟上的要等钟）`,
          options: [{ label: '先开房候排', sub: `占住 ${roomName(room)}，有空闲技师时按 F9 排`, value: 'await' }],
        });
        if (v === 'await') setOrder({ ...order, techId: null, call: 'rotation', skipReason: null, awaitTech: true });
        return;
      }
      return dispatch();
    }
    if (!sel) return no('刷手牌开始安排，或选中一间房');
    if (sel.status === 'dirty') return roomState(sel, 'cleaned');
    if (sel.status === 'maintenance') return roomState(sel, 'restore');
    if (sel.status === 'in_use') {
      // 整间都在候排：回车就是排技师；有别的客人在做项目时回车打开客人的操作（候排的那位在里面「排技师」）
      const aw = awaitingOf(sel);
      if (aw.length && aw.length === sel.guests.length) return ops.assign(sel, aw[0]!);
      if (sel.usage) return no(`${roomName(sel)}在开单计时`, '结束按 F6；开错了输 cf 撤单');
      if (sel.hotel) return no(`${roomName(sel)}有客人在住`, '退房按 F6；续住、押金在客房页');
      return ops.guestMenu(sel);
    }
    if (sel.hotel) return hotel.checkIn(sel);
    if (sel.kind === 'party' && sel.spaceId !== null) return hotel.openUsage(sel);
    no(`${roomName(sel)}空着`, canHost(sel) ? '刷手牌开始安排，会优先排到这间' : undefined);
  };
  const enter = async () => {
    if (kit.ask) return kit.enter();
    const raw = text.trim();
    if (!raw) return mainAct();
    setText('');
    setArmed(null);
    // 两个字母的命令（照 demo；只在没在安排时认）
    const cmd = !order ? COMMANDS[raw.toLowerCase()] : undefined;
    if (cmd) return runCommand(cmd);
    const sp = !order ? parseSpend(raw) : null;
    if (sp) {
      if (!showMoney) return no('你的岗位看不到房间消费');
      setSpend(sp);
      const n = inTab.filter((r) => r.amount !== null && r.amount > 0 && (sp.min === null || r.amount >= sp.min) && (sp.max === null || r.amount < sp.max)).length;
      return n ? no(`按房间消费筛：${sp.label}`, 'Esc 取消') : no(`没有消费在 ${sp.label} 的房间`, 'Esc 取消');
    }
    for (const tok of splitTokens(raw)) if (!(await take(tok))) break;
  };
  const turnTab = (delta: number) => {
    const all = [ALL, ...cats.map((c) => c.key)];
    setTab(all[(all.indexOf(tab) + delta + all.length) % all.length]!);
    setStatus(null);
  };
  /** F12 按状态轮着筛：全部、各状态、下钟超时、过夜（照 demo） */
  const turnStatus = () => {
    const all: (RoomStatus | 'overdue' | 'overnight' | null)[] = [
      null,
      ...ROOM_STATUSES.filter((s) => countOf(s) > 0),
      ...(overdueN ? (['overdue'] as const) : []),
      ...(nightN ? (['overnight'] as const) : []),
    ];
    const cur = extra ?? status;
    const next = all[(all.indexOf(cur) + 1) % all.length] ?? null;
    setStatus(next === 'overdue' || next === 'overnight' ? null : next);
    setExtra(next === 'overdue' || next === 'overnight' ? next : null);
    no(next ? `只看「${next === 'overdue' ? '下钟超时' : next === 'overnight' ? '过夜' : ROOM_STATUS_LABELS[next]}」` : '看全部状态', '再按 F12 换下一种');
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
  /** 就地问一句有选项时敲的单个数字先等一下（createDigitHold）；问一句的输入框里先压着的那个数字 */
  const digitHold = useRef(createDigitHold()).current;
  const askHeld = useRef<string | null>(null);
  const swipeTag = async (hit: DeskCardHit): Promise<boolean> => {
    const bad = (text: string) => {
      onReader({ tone: 'error', text });
      return false;
    };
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
    if (!dispatcher) return bad('刷手牌安排项目要「钟房派钟」权限');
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
  useDeskCardSwipe<{ text: string; askText: string; armed: string | null }>({
    active: !!board,
    recognizer: { firstGapMs: 220, enterGapMs: 220 },
    paused: kit.ask && !tagAskOf(kit.ask) && tagOptionsOf(kit.ask, '') === undefined ? swipePaused(kit.ask.title) : op.busy ? '正在派钟，刷卡没有读；等一下再刷' : null,
    opKey: kit.ask ? `ask:${kit.ask.title}:${kit.ask.prompt}` : order ? `order:${order.guest.visitId}` : 'idle',
    // 这一单的客人再滴、大厅开单前面几行用过的再滴：不再读
    isDuplicate: (c) => (kit.ask ? (tagAskOf(kit.ask)?.used.includes(c) ?? false) : order?.guest.tagCode === c),
    check: roomCardProblem,
    snapshot: () => ({ text, askText: kit.text, armed }),
    restore: (x) => {
      digitHold.cancel();
      askHeld.current = null;
      setText(x.text);
      setArmed(x.armed);
      if (kit.ask && kit.text !== x.askText && (kit.ask.confirmDigit || !/^[1-9]$/.test(x.askText))) kit.onInput(x.askText);
    },
    onTag: swipeTag,
    onMessage: onReader,
  });
  /** 问一句的输入框：有选项时敲了单个数字先等一下（卡号以 1–9 开头时不能把选项按下去）；接着又敲了字就连起来当一串 */
  const onAskInput = (v: string) => {
    const held = askHeld.current;
    askHeld.current = null;
    digitHold.cancel();
    const value = held !== null && v !== '' ? held + v : v;
    const a = kit.ask;
    if (!a?.confirmDigit && a?.options?.length && /^[1-9]$/.test(value) && a.options[Number(value) - 1]) {
      askHeld.current = value;
      return digitHold.defer(() => {
        askHeld.current = null;
        kit.onInput(value);
      });
    }
    kit.onInput(value);
  };
  const onAskKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (askHeld.current !== null && e.key === 'Enter') {
      // 人敲了数字马上回车：就是选这一项
      e.preventDefault();
      e.stopPropagation();
      return digitHold.flush();
    }
    if (askHeld.current !== null && e.key === 'Escape') {
      askHeld.current = null;
      digitHold.cancel();
    }
    kit.onInputKey(e);
  };

  // 全页按键（照 demo）：直接敲字进输入框；Enter 确认 / 往下走；Esc 一层层退；方向键选房；Tab 换房型；F 键做动作
  useEffect(() => {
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
        if (kit.ask && e.key !== 'F12') return toast({ tone: 'info', title: '先完成右下这一步，或按 Esc 返回' });
        const k = KEYS.find((x) => x.key === e.key);
        if (!k) return no('这个键在房态页没有用', KEYS.map((x) => `${x.key} ${x.name}`).join('　'));
        if (e.key === 'F12') return turnStatus();
        if (e.key === 'F9') return void ops.assignNext();
        if (order) {
          if (e.key === 'F2') return void pickTech();
          if (e.key === 'F3') return void pickSeller();
          if (e.key === 'F4') return turnTier();
          if (e.key === 'F5') return turnNight();
          if (e.key === 'F6') return void pickStart();
          return no('正在安排项目', 'F2 选技师 / 改点钟，F3 出单员，F4 档次，F5 过夜，F6 开始时间，Enter 确认，Esc 退回');
        }
        if (k.st === 'wait') return no(`「${k.name}」暂未开放`);
        if (k.st === 'todo') return no(`「${k.name.split(' / ')[0]}」新版还没接上`, '先用旧版房态（页头「旧版房态」）');
        if (!sel) return no('先选中一间房', '方向键选，或敲房号回车');
        setArmed(null);
        if (sel.status !== 'in_use' && ['F2', 'F3', 'F4', 'F6', 'F7'].includes(e.key)) return no(`${roomName(sel)}现在${ROOM_STATUS_LABELS[sel.status]}`, stateHint(sel));
        if (e.key === 'F2') return void ops.extend(sel);
        if (e.key === 'F3') return void ops.addItem(sel);
        if (e.key === 'F4') return void ops.swapTech(sel);
        if (e.key === 'F6') return void (sel.usage ? hotel.endUsage(sel) : sel.hotel ? hotel.checkOut(sel) : ops.checkout(sel));
        if (e.key === 'F7') return void ops.move(sel);
        if (e.key === 'F8') return ops.join(sel);
        if (e.key === 'F11') return void ops.maintenance(sel);
        if (e.key === 'F5') return void toggleClock(sel);
        if (e.key === 'F10')
          return sel.status === 'free' || sel.status === 'booked'
            ? void roomState(sel, 'dirty')
            : no(`${roomName(sel)}现在${ROOM_STATUS_LABELS[sel.status]}`, sel.status === 'in_use' ? '不用标待清，退房以后自动转待清' : '只有空闲、已预订的房间能标待清');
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
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        if (op.locked) return;
        if (text) setText('');
        else if (armed) {
          setArmed(null);
          no('不做了');
        } else if (order) {
          // 一步一步退回这一单：技师 → 房间 → 项目 → 手牌
          if (order.techId || order.awaitTech) setOrder({ ...order, techId: null, call: 'rotation', skipReason: null, awaitTech: false });
          else if (order.roomKey) setOrder({ ...order, roomKey: null });
          else if (order.itemId) setOrder({ ...order, itemId: null });
          else {
            setOrder(null);
            no('已取消这一单，没有安排', `手牌 ${order.guest.tagCode}`);
          }
        } else if (joinRoom) {
          setJoinRoom(null);
          no('不加人了');
        } else if (filtering || tab !== ALL) {
          clearFilters();
          setTab(ALL);
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnTab(e.shiftKey ? -1 : 1);
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && !text) {
        e.preventDefault();
        setArmed(null);
        move(e.key);
      } else if (e.key.length === 1 && e.target !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        setText((x) => (x + e.key).slice(0, 40));
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText((x) => x.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    gridRef.current?.querySelector(`[data-room="${sel?.key ?? ''}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.key]);

  // 侧栏的导航表里没有这一页（docs/FRONTLINE.md 第 5 节：新版先放新地址），门店外壳不会替它按权限拦，这里自己拦：规矩同旧版房态中心的入口
  if (!canSeeRooms(session, can)) return <Navigate to="/crm" replace />;
  if (boardQ.isError && !board) return <LoadFailed title="房态没取到" onRetry={() => void boardQ.refetch()} />;
  const fresh = recent && Date.now() - recent.at < 120_000 ? recent : null;
  const chip = (on: boolean) =>
    cn('tap relative flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold', on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2');
  const need = !order ? null : !item ? '项目' : !room ? '房间' : !tech && !order.awaitTech ? '技师' : null;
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
  const awaitLate = rooms.filter((r) => awaitingOf(r).some((g) => board && board.awaitTechAlertMinutes > 0 && now - new Date(g.since).getTime() >= board.awaitTechAlertMinutes * 60_000));
  const mainText = !order
    ? ''
    : !item
      ? '还差项目'
      : !room
        ? '还差房间'
        : order.awaitTech
          ? `开房候排 · ${roomName(room)} · 有技师了再排`
          : !tech
            ? '还差技师'
            : `派钟 · 通知 ${tech.techNo} 号到 ${roomName(room)} · ${price?.unit !== null && price ? formatYuan(price.unit) : ''}`;
  const acts = sel
    ? [
        { key: 'F2', name: '加钟', on: openSessionsOf(sel).some((x) => x.s.status === 'serving'), why: '只有在钟上的能加钟' },
        { key: 'F3', name: '加项目', on: sel.guests.some((g) => g.registrationId !== null), why: '房里没有登记的客人' },
        { key: 'F4', name: '换技师', on: openSessionsOf(sel).some((x) => ops.swapLeft(x.s) > 0), why: '没有能换技师的项目（超过时限的不能换）' },
        { key: 'F5', name: '上钟 / 下钟', on: openSessionsOf(sel).length > 0 && dispatcher, why: '房里没有待上钟、在钟上的项目' },
        {
          key: 'F6',
          name: sel.usage ? '结束计费' : '退房',
          on: sel.status === 'in_use' && (!!sel.usage || !!sel.hotel?.stay || (isServiceRoom(sel) && openSessionsOf(sel).length === 0)),
          why: '房里的项目都下钟了才能退房',
        },
        { key: 'F7', name: '换房', on: sel.status === 'in_use' && isServiceRoom(sel), why: '有客人的技师房才能换房' },
        { key: 'F8', name: '同房加人', on: isServiceRoom(sel) && sel.kind !== 'hall' && (sel.status === 'in_use' || sel.status === 'free' || sel.status === 'booked'), why: '有位置的技师房才能加人' },
        { key: 'F9', name: '排候排的技师', on: awaitingOf(sel).length > 0, why: '这间没有候排的客人' },
        { key: 'F10', name: '标待清', on: (sel.status === 'free' || sel.status === 'booked') && can('room.housekeep'), why: '空闲、已预订的才能标；要「客房打扫、维修」权限' },
        { key: 'F11', name: sel.status === 'maintenance' ? '改维修信息' : '维修', on: sel.status !== 'in_use' && can('room.housekeep'), why: '有客人在用的不能设维修；要「客房打扫、维修」权限' },
        sel.usage
          ? { key: 'cf', name: '撤单', on: can('room.operate'), why: '要「客房入住、退房」权限', run: () => void runCommand('cf') }
          : { key: 'cf', name: '撤房', on: ops.revokeLeft(sel) > 0, why: '开房超过撤房时限、或已经有钟下过', run: () => void runCommand('cf') },
        { key: 'ft', name: '改房态', on: sel.status !== 'in_use' && !sel.hotel && can('room.housekeep'), why: '有客人在用的不能改房态', run: () => void runCommand('ft') },
        { key: 'dd', name: '点单', on: sel.status === 'in_use' && sel.orderOutlets.length > 0, why: '有客人、开了点单的房间才能点', run: () => void runCommand('dd') },
        { key: 'dj', name: showOrders ? '收起点单记录' : '点单记录', on: sel.status === 'in_use', why: '有客人的房间才有点单记录', run: () => void runCommand('dj') },
        { key: 'cd', name: '撤点单', on: sel.status === 'in_use' && !!sel.orders, why: '房里现在的客人还没点过单', run: () => void runCommand('cd') },
        { key: 'zx', name: '零售 / 杂项', on: sel.status === 'in_use' && sel.guests.length > 0 && can('frontdesk.operate'), why: '房里有客人才能挂', run: () => void runCommand('zx') },
        { key: 'bd', name: '补单', on: isServiceRoom(sel) && can('frontdesk.backfill'), why: '技师房、有「按实际时间补录纸质单」权限才能补', run: () => void runCommand('bd') },
        { key: 'ls', name: showHist ? '收起历史' : '房间历史', on: sel.spaceId !== null, why: '这间没有房间历史', run: () => void runCommand('ls') },
        ...(sel.kind === 'hall' && isServiceRoom(sel)
          ? [{ key: 'dt', name: '大厅开单', on: canHost(sel) && dispatcher && can('frontdesk.operate'), why: '空着的大厅床位才能开单', run: () => void runCommand('dt') }]
          : []),
      ]
    : [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="room-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-6 py-2.5">
        <h1 className="text-[16px] font-bold">房态</h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
        <NavLink to={LEGACY_PATHS.rooms} className="text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="room-old">
          旧版房态
        </NavLink>
        <FrontlineLinks current="rooms" />
      </header>
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：房型页签、状态小块、房间卡片 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card" data-testid="room-main">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
            <div role="tablist" aria-label="房型" className="flex flex-wrap gap-1" data-testid="room-tabs">
              {[{ key: ALL, name: '全部', n: rooms.length }, ...cats.map((c) => ({ key: c.key, name: c.name, n: c.counts.total }))].map((c) => (
                <button
                  key={c.key}
                  type="button"
                  role="tab"
                  aria-selected={c.key === tab}
                  onClick={() => {
                    setTab(c.key);
                    setStatus(null);
                  }}
                  className={cn('tap relative h-9 rounded-full px-3.5 text-[14px] font-semibold', c.key === tab ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                >
                  {c.name} <span className="num ml-1 opacity-80">{c.n}</span>
                </button>
              ))}
            </div>
            <span className="text-[12px] text-ink-3">
              <Kbd>Tab</Kbd> 换房型
            </span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="room-chips">
            <button type="button" onClick={() => setStatus(null)} aria-pressed={!status} className={chip(!status)}>
              全部 <span className="num opacity-70">{inTab.length}</span>
            </button>
            {ROOM_STATUSES.map((s) => (
              <button key={s} type="button" onClick={() => setStatus(s === status ? null : s)} aria-pressed={s === status} className={chip(s === status)} data-testid={`chip-${s}`}>
                {ROOM_STATUS_LABELS[s]} <span className="num opacity-70">{countOf(s)}</span>
              </button>
            ))}
            {overdueN > 0 && (
              <button
                type="button"
                onClick={() => setExtra(extra === 'overdue' ? null : 'overdue')}
                aria-pressed={extra === 'overdue'}
                className={cn(chip(extra === 'overdue'), 'text-clay')}
                data-testid="chip-overdue"
              >
                下钟超时 <span className="num opacity-70">{overdueN}</span>
              </button>
            )}
            {nightN > 0 && (
              <button
                type="button"
                onClick={() => setExtra(extra === 'overnight' ? null : 'overnight')}
                aria-pressed={extra === 'overnight'}
                className={chip(extra === 'overnight')}
                data-testid="chip-overnight"
              >
                过夜 <span className="num opacity-70">{nightN}</span>
              </button>
            )}
            <span className="text-[12px] text-ink-3">
              <Kbd>F12</Kbd> 按状态筛
            </span>
          </div>
          {showMoney && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-1.5" data-testid="room-spend">
              <span className="text-[12px] text-ink-3">房间消费</span>
              {SPENDS.map((x) => (
                <button
                  key={x.label}
                  type="button"
                  onClick={() => setSpend(x.min === null && x.max === null ? null : x)}
                  aria-pressed={spend?.label === x.label || (!spend && x.min === null && x.max === null)}
                  className={chip(spend?.label === x.label || (!spend && x.min === null && x.max === null))}
                >
                  {x.label}
                </button>
              ))}
              {spend && !SPENDS.some((x) => x.label === spend.label) && (
                <button type="button" onClick={() => setSpend(null)} aria-pressed className={chip(true)} data-testid="room-spend-custom">
                  {spend.label} ✕
                </button>
              )}
              <span className="text-[12px] text-ink-3">也可以输 500-1000、&gt;500、&lt;300</span>
            </div>
          )}
          {hallBeds.length > 0 && board && board.hallZones.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-1.5" data-testid="room-zones">
              <span className="text-[12px] text-ink-3">休息大厅分区</span>
              {[
                { id: null as number | 'none' | null, name: '全部', n: hallBeds.length },
                { id: 'none' as const, name: '未分区', n: hallBeds.filter((r) => !r.hallZone).length },
                ...board.hallZones.map((z) => ({ id: z.id, name: z.name, n: hallBeds.filter((r) => r.hallZone?.id === z.id).length })),
              ].map((z) => (
                <button key={String(z.id)} type="button" onClick={() => setZone(z.id)} aria-pressed={zone === z.id} className={chip(zone === z.id)}>
                  {z.name} <span className="num opacity-70">{z.n}</span>
                </button>
              ))}
            </div>
          )}
          {board && <TagAlertsBar alerts={board.tagAlerts} onHandle={(a) => void handleAlert(a)} busyId={alertBusy} />}
          {awaitLate.length > 0 && (
            <p className="shrink-0 border-b border-line bg-ember/10 px-4 py-1.5 text-[12.5px] font-semibold text-ember-deep" data-testid="room-await-late">
              {awaitLate.length} 间房候排超过 {board!.awaitTechAlertMinutes} 分钟：{awaitLate.map(roomName).join('、')}
            </p>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-3" ref={gridRef} data-testid="room-grid">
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
                onPick={pickCard}
              />
            )}
            {!boardQ.isPending && !shown.length && (
              <p className="px-1 py-6 text-center text-[13px] text-ink-3">{status ? `这一类里没有「${ROOM_STATUS_LABELS[status]}」的房间；按 Esc 清掉筛选` : '这一类里还没有房间'}</p>
            )}
          </div>
        </section>

        {/* 右：刚刚、这一单 / 选中这间房的详情、技师牌、今天的预约单 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[420px] lg:shrink-0" data-testid="room-side">
          {fresh && <RecentBox text={fresh.text} onClick={() => fresh.roomKey && setSelKey(fresh.roomKey)} />}
          {order ? (
            <OrderBox
              need={need}
              rows={[
                {
                  k: '手牌',
                  v: `${order.guest.tagCode} · ${order.guest.guest}${order.guest.zone === 'female' ? ' · 女' : order.guest.zone === 'male' ? ' · 男' : ''}${order.guest.memberGradeLabel ? ` · ${order.guest.memberGradeLabel}` : ''}`,
                  ok: true,
                },
                { k: '项目', v: item ? `${item.name} · ${item.durationMinutes ?? '—'} 分钟${price?.unit != null ? ` · ${formatYuan(price.unit)}` : ''}` : '还没定：敲项目名或首字母', ok: !!item },
                { k: '房间', v: room ? `${roomName(room)}${room.capacity ? ` · ${room.capacity} 人间` : ''}` : '还没定：回车选，或敲房号', ok: !!room },
                {
                  k: '技师',
                  v: order.awaitTech
                    ? '先开房候排，有空闲技师时再排（F9）'
                    : tech
                      ? `${techLabel(tech)} · ${CALL_TYPE_LABELS[order.call]}${order.skipReason ? `（改派：${order.skipReason}）` : ''}${tech.busy ? '（在钟上，要等钟）' : ''}`
                      : item
                        ? '没有空闲、会做的：回车先开房候排，或敲 #工号点钟'
                        : '定了项目再定',
                  ok: (!!tech || order.awaitTech) && !!item,
                },
                {
                  k: '出单',
                  v: sellerNow
                    ? `${sellerNow.no} ${sellerNow.name}${order.seller ? '' : '（自己）'}${price && item && item.prices.length > 1 ? ` · ${PRICE_TIER_LABELS[price.tier]}` : ''}${askNight ? ` · ${order.overnight ? '过夜' : '不过夜'}` : ''}`
                    : seller.isError
                      ? '工号没核对上：按 F3 填出单员'
                      : '核对中…',
                  ok: !!sellerNow,
                },
                {
                  k: '开始',
                  v: `${startText(order.start, order.ago, now, { tagCheck: !!board?.tagCheck, awaitTech: order.awaitTech })}${startProblem(startModeOf(order.start, { tagCheck: !!board?.tagCheck, awaitTech: order.awaitTech }), tech) ? `（${tech?.techNo} 号在钟上，不能补记：按 F6 换）` : ''}`,
                  ok: true,
                },
              ]}
              visitId={order.guest.visitId}
              note="一次登记一个项目；一次几个项目、排在后面做的暂未开放，要别的项目派完以后再加。"
            >
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void pickTech()}
                  className="tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold text-ink-2"
                  data-testid="room-order-f2"
                >
                  <Kbd>F2</Kbd> 选技师
                </button>
                {(['F3 出单员', 'F4 档次', 'F5 过夜', 'F6 开始'] as const).map((x) => (
                  <button
                    key={x}
                    type="button"
                    onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: x.split(' ')[0]!, bubbles: true }))}
                    className="tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold text-ink-2"
                  >
                    <Kbd>{x.split(' ')[0]}</Kbd> {x.split(' ')[1]}
                  </button>
                ))}
              </div>
              <PendingPanel
                op={op}
                onResolved={() => {
                  refresh();
                  setOrder(null);
                  say('这一单核对过了', undefined, order.roomKey);
                }}
              />
              {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
              <Button variant="primary" size="lg" className="mt-3 h-14 w-full gap-2 px-3 text-[15px]" onClick={() => void mainAct()} disabled={op.busy || op.locked} data-testid="room-go">
                <span className="min-w-0 truncate">{op.busy ? '正在派钟…' : mainText}</span>
                {!need && <Kbd className="shrink-0">Enter</Kbd>}
              </Button>
            </OrderBox>
          ) : sel ? (
            <>
              <RoomDetailBox room={sel} now={now} dispatchedAt={dispatchedAt} acts={acts} showMoney={showMoney}>
                <PendingPanel op={state.op} onResolved={() => state.resolved()} />
                <HotelPending op={hotel.ops.open} onResolved={() => refresh()} />
                <HotelPending op={hotel.ops.end} onResolved={() => refresh()} />
                <HotelPending op={hotel.ops.cancel} onResolved={() => refresh()} />
                <HotelPending op={hotel.ops.checkin} onResolved={() => refresh()} />
                <HotelPending op={hotel.ops.close} onResolved={() => refresh()} />
                {state.op.state.phase === 'error' && <Notice tone="error" title={state.op.state.message} className="mt-2" />}
                {op.pending && <PendingPanel op={op} onResolved={() => refresh()} />}
                <HotelPending op={guestOp} onResolved={() => refresh()} />
                <HotelPending op={moves.op} onResolved={() => moves.resolved()} />
                <HotelPending op={orderOp} onResolved={() => refresh()} />
              </RoomDetailBox>
              {showOrders && sel.status === 'in_use' && <RoomOrdersBox room={sel} can={can} onVoid={(x) => void orderVoid.voidLine(sel, x)} onClose={() => setShowOrders(false)} />}
              {showHist && sel.spaceId !== null && <RoomHistoryBox spaceId={sel.spaceId} name={roomName(sel)} onClose={() => setShowHist(false)} />}
            </>
          ) : (
            <IdleBox />
          )}
          {dispatcher && session.technicians && <TechBox techs={techs} now={gridNow} plannedEnd={plannedEndOf} />}
          {!!board?.todayBookings.length && <TodayBookings bookings={board.todayBookings} />}
        </aside>
      </main>

      {/* 撤点单超过小额退菜上限：柚子的当场授权（这一页唯一自己弹的对话框） */}
      {orderVoid.dialog}
      {/* 底部：左输入框 + F 键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="room-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask || order ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="room-input-label">
              {label}
            </span>
            <input
              ref={inputRef}
              autoFocus
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                if (kit.ask) return onAskInput(e.target.value);
                setArmed(null);
                setText(e.target.value.slice(0, 40));
              }}
              onKeyDown={onAskKey}
              placeholder={placeholder}
              aria-label={kit.ask ? kit.ask.title : '手牌号、房号、技师工号或项目'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="room-input"
            />
          </div>
          {reader && Date.now() - reader.at < 120_000 && (
            <p
              role="status"
              className={cn('mt-1.5 text-[12.5px] font-semibold', reader.tone === 'ok' ? 'text-pine' : reader.tone === 'warn' ? 'text-ember-deep' : 'text-clay')}
              data-testid="reader-message"
            >
              {reader.text}
            </p>
          )}
          <KeyButtons keys={KEYS} />
        </div>
        <div className="w-full min-w-0 lg:w-[420px]" data-testid="room-ask">
          <AskPanel kit={kit} />
        </div>
      </footer>
    </div>
  );
}

/**
 * 房间卡片那一片。单独拿出来、props 不随输入框里的字变：一整页房间卡片每敲一个字都重画一遍时，读卡器（尤其是慢的）
 * 字与字的间隔在页面上被拉长（本机 delay 80 量到 110–138 毫秒），超过 deskCard 认慢读卡器的 120 毫秒就认不出来
 */
const RoomGrid = memo(function RoomGrid({
  rooms,
  now,
  orderRoom,
  recentRoom,
  cats,
  selKey,
  awaitAlert,
  onPick,
}: {
  rooms: Room[];
  now: number;
  orderRoom: string | null;
  recentRoom: string | null;
  cats: RoomCenterBoard['categories'];
  selKey: string | null;
  awaitAlert: number;
  onPick: (key: string, open: boolean) => void;
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2.5">
      {rooms.map((r) => (
        <div key={r.key} data-room={r.key} data-testid={`room-${r.code}`} className={cn('rounded-[14px]', overdueOf(r, now) && 'ring-2 ring-clay')}>
          <RoomCard
            room={r}
            now={now}
            hint={orderRoom === r.key ? '这一单排在这间' : recentRoom === r.key ? '刚派钟' : null}
            area={cats.find((c) => c.key === r.categoryKey)?.name}
            selected={r.key === selKey}
            highlight={orderRoom === r.key}
            awaitAlert={awaitAlert}
            onOpen={() => onPick(r.key, true)}
            onDetail={() => onPick(r.key, false)}
          />
        </div>
      ))}
    </div>
  );
});

/** 包房、客房那几笔的「结果待确认」与拒绝原因 */
function HotelPending<T>({ op, onResolved }: { op: ReturnType<typeof useFrontdeskOp<T>>; onResolved: () => void }) {
  if (!op.pending && op.state.phase !== 'error') return null;
  return (
    <>
      <PendingPanel op={op} onResolved={onResolved} />
      {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
    </>
  );
}

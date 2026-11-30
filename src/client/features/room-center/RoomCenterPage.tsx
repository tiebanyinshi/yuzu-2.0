// 房态中心（8.1.15 / 8.1.16，《浴族系统需求汇总》房态中心 1–4，docs/ROOM_CENTER_V8115.md 第 7 节）：
//   · 按房型分页签，另有「总览」；每个页签顶上是空闲、在用、待清、维修、已预订各几间的筛选条（点一下只看这一种）；
//     8.2.37（店主 2026-11-30《房态中心改造》第一项）：顶部五张彩色统计卡与筛选条重复，去掉了，卡片网格上移；
//   · 每间房一张卡片（房号、状态、客人、技师、已用时长、金额）：技师服务的房间点卡片登记、派对房点卡片开单、客房点卡片入住或看入住单，
//     别的（以及卡片右上角的「详情」）打开房间详情——上钟、下钟、续钟、换房、退房、并房、维修、标待清、清洁完成、房间历史；
//   · 原来的「客房」页（房态看板、平面图、派对房）并进来：客房在「客房」页签里（入住、入住单、改房态、夜审都是原来的对话框），
//     平面图是「视图 → 平面图」，派对房在自己的房型页签里；旧地址 /rooms 跳到这里（App.tsx 的 RoomsMoved）；
//   · 地址里记着页签、状态筛选、视图（?tab=c3&status=dirty、?view=map），刷新、返回都还在；顶部「结果待确认」的「去处理」带 ?resume=
//     回到那间房（入住、入住单、开单、使用单、房间动作），预约到店带 ?booking=（客房页签里同房型的空房标出来）。
//   · 排版优化（店主 2026-11-24《房态中心排版优化需求说明》，docs/ROOM_CENTER_V8115.md 第 12 节）：顶部五张统计卡 → 筛选条（区域页签、
//     状态数量、搜索）→ 按区域分组的卡片网格（分组头写共几间与各状态几间，每行最多 5 张）→ 点卡片在右侧展开详情栏（手机是底部抽屉），
//     原来点卡片做的那一下（登记、开单、入住……）是详情栏的主按钮。只改排版：颜色、功能、权限、接口都不变。
//   · 当天的预约单（8.1.44，《前台系统开发》）：筛选条下面列今天的技师、派对房、客房预约（TodayBookings，只读）。

import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BedDouble, History, LayoutGrid, Map as MapIcon, MoonStar, Settings2 } from 'lucide-react';
import type { BookingDetail } from '@shared/bookings';
import {
  arrangeRooms,
  isLobbyBusinessType,
  isOvernightRoom,
  matchesRoomSearch,
  ROOM_ORDER_LABELS,
  ROOM_ORDERS,
  ROOM_STATUSES,
  ROOM_STATUS_LABELS,
  type RoomCard,
  type RoomCategoryView,
  type RoomCenterBoard,
  type RoomOrder,
  type RoomStatus,
} from '@shared/room-center';
import { ROOM_BOARD_LABELS, type RoomBoard } from '@shared/rooms';
import { spaceLabel } from '@shared/spaces';
import { api, errorMessage } from '../../lib/api';
import { useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Input, Notice, Segmented, Skeleton } from '../../components/ui';
import { FLOOR_MAP_REFRESH_MS } from '../rooms/floormap-api';
import { FloorMapView, type MapAction } from '../rooms/FloorMap';
import { AuditDialog, AuditStrip, CheckinDialog } from '../rooms/HotelDialogs';
import { useRoomBoard } from '../rooms/queries';
import { HousekeepingDialog, RoomDetailDialog } from '../rooms/RoomDetail';
import { StayDialog, type StayAction } from '../rooms/StayDialog';
import { CloseUsageDialog, CloseUsageFor, EndUsageById, OpenUsageDialog } from '../rooms/UsageDialogs';
import { roomUrl, useRefreshRoomCenter, useRoomCenter } from './queries';
import { CheckoutRoomDialog, ExtendRoomDialog, MaintenanceDialog, MergeRoomDialog, MoveRoomDialog, NoteActionDialog } from './RoomActions';
import { BackfillRoomDialog, RevokeRoomDialog, SwapTechDialog } from './RoomFutianDialogs';
import { AddItemDialog, GoodsDialog, WormholeDialog } from './RoomExtrasDialogs';
import { HallOrderDialog } from './HallOrderDialog';
import { ArriveDialog, AssignDialog } from './AwaitDialogs';
import { RoomCard as RoomTile } from './RoomCard';
import { RoomDialog, type RoomDialogAction } from './RoomDialog';
import { roomPanelOutlets, RoomOrderPanel, RoomOrdersDialog, useRoomOrderOutlets, type PanelOutlet } from './RoomOrders';
import { RegisterDialog } from './RegisterDialog';
import { RoomStateMenu, type MenuAt } from './RoomStateMenu';
import { TodayBookings } from './TodayBookings';
import { CountChips, GroupHead } from './status';

/** 「总览」页签的键（房型页签是 c<编号>、没归类的是 other；地址里 tab=hotel、tab=party 指第一个客房、派对房房型） */
const OVERVIEW = 'all';
/** 客房功能没开时平面图用的空看板（平面图只用它的房间） */
const NO_HOTEL_ROOMS: Pick<RoomBoard, 'rooms'> = { rooms: [] };
/** 房号排序记在这台设备上（8.1.40）：存不进、读不出时按默认（从小到大） */
const ORDER_PREF = 'yuzu.roomCenter.order';
const readOrder = (): RoomOrder => {
  try {
    return localStorage.getItem(ORDER_PREF) === 'desc' ? 'desc' : 'asc';
  } catch {
    return 'asc';
  }
};
const saveOrder = (v: RoomOrder) => {
  try {
    if (v === 'asc') localStorage.removeItem(ORDER_PREF);
    else localStorage.setItem(ORDER_PREF, v);
  } catch {
    /* 存不进只影响下次打开 */
  }
};
/** 卡片按什么筛：状态（地址里的 status）与只看过夜（地址里的 overnight=1） */
interface RoomPick {
  status: RoomStatus | null;
  overnight: boolean;
}
const picks = (p: RoomPick) => (r: RoomCard) => (!p.status || r.status === p.status) && (!p.overnight || isOvernightRoom(r));
/**
 * 休息大厅的分区筛选（8.2.37，店主 2026-11-30《房态中心改造》第二项 2.2）：地址里的 zone——不带是全部，none 是未分区，数字是分区编号。
 * 只筛休息大厅的床位，别的房间不受影响
 */
type ZonePick = 'all' | 'none' | number;
const isLobbyBed = (r: RoomCard) => r.kind === 'hall' && isLobbyBusinessType(r.businessType);
const zonePicks = (z: ZonePick) => (r: RoomCard) => z === 'all' || !isLobbyBed(r) || (z === 'none' ? r.hallZone === null : r.hallZone?.id === z);
const picking = (p: RoomPick) => !!p.status || p.overnight;

const STAY_RESUME: Record<string, StayAction> = { room_extend: 'extend', room_deposit: 'deposit', room_refund: 'refund', room_close: 'close' };

export function RoomCenterPage() {
  return (
    <>
      <PageHeader title="房态中心" subtitle="按房型看每间房的状态：点卡片登记、开单、入住；卡片右上角看详情、做加钟、换房、退房、并房、维修与清洁完成" />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <RoomCenterBody />
      </div>
    </>
  );
}

type Action = { spaceId: number; a: RoomDialogAction };
type MapUsage = Extract<MapAction, { kind: 'usage_open' | 'usage_close' }>;

function RoomCenterBody() {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = useRoomCenter();
  const view = params.get('view') === 'map' ? 'map' : 'cards';
  const canOperate = can('room.operate');
  const canHousekeep = can('room.housekeep');
  // 客房的房态看板（入住、入住单、夜审要它的规则与房间；平面图上客房的颜色也按它）：客房功能开着、看得了客房的才取
  const hotelQ = useRoomBoard(session.rooms && (canOperate || canHousekeep || can('frontdesk.checkout')), view === 'map' ? FLOOR_MAP_REFRESH_MS : 15_000);
  const hotel = hotelQ.data ?? null;
  const refresh = useRefreshRoomCenter();
  const now = useServerNow(q.data?.serverTime, 30_000);

  const [detail, setDetail] = useState<number | null>(null);
  // FT-08（福田店 2026-11-26）：右键菜单开在哪一间、鼠标在哪
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [hall, setHall] = useState(false);
  // 搜索（重做第五批）：房号、手牌号、客人姓名，命中的跨房型列出来
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [checkinRoomId, setCheckinRoomId] = useState<number | null>(null);
  const [stay, setStay] = useState<{ id: number; action?: StayAction | 'move' } | null>(null);
  const [housekeepRoomId, setHousekeepRoomId] = useState<number | null>(null);
  // 客房的房间详情（房态与入住的时间线）：null 关着；0 为没选房间（默认第一间）
  const [hotelDetail, setHotelDetail] = useState<number | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [mapUsage, setMapUsage] = useState<MapUsage | null>(null);
  const [usageById, setUsageById] = useState<{ id: number; mode: 'end' | 'cancel' } | null>(null);
  const [forBooking, setForBooking] = useState<BookingDetail | null>(null);
  // 房态点单（回测整改 P08）：点单面板、点单记录；记卡片的 key，看板刷新以后照样对得上
  const [ordering, setOrdering] = useState<{ key: string; view: 'order' | 'history'; outlet?: PanelOutlet } | null>(null);
  const orderOutlets = useRoomOrderOutlets();
  // 8.1.40：房号排序（记在这台设备上）
  const [order, setOrderState] = useState<RoomOrder>(readOrder);
  const setOrder = (v: RoomOrder) => {
    setOrderState(v);
    saveOrder(v);
  };

  const setParam = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  // 顶部「结果待确认」的「去处理」（?resume=）：回到那间房的对话框——客房的入住、入住单，派对房的开单、使用单，房间动作的房间详情
  const resume = params.get('resume');
  useEffect(() => {
    if (!resume) return;
    const num = (k: string) => Number(params.get(k)) || null;
    const [r, s, sp, u] = [num('r'), num('s'), num('sp'), num('u')];
    if (resume === 'room_checkin' && r) setCheckinRoomId(r);
    else if (s && STAY_RESUME[resume]) setStay({ id: s, action: STAY_RESUME[resume] });
    else if (resume === 'usage_open' && sp) setAction({ spaceId: sp, a: { kind: 'usage_open' } });
    else if ((resume === 'usage_end' || resume === 'usage_cancel') && u) setUsageById({ id: u, mode: resume === 'usage_end' ? 'end' : 'cancel' });
    else if ((resume === 'space_state' || resume === 'space_dispatch') && sp) setDetail(sp);
    else if (resume === 'room_order' && params.get('rk')) setOrdering({ key: params.get('rk')!, view: 'order' });
    const next = new URLSearchParams(params);
    for (const k of ['resume', 'r', 's', 'sp', 'u', 'v', 'rk']) next.delete(k);
    setParams(next, { replace: true });
  }, [resume, params, setParams]);

  // 预约到店（8.0.8，A04）：从预约页过来带 ?booking=，到「客房」页签、标出预约的房型，点一间空房就入住（手牌、人数带好，入住记到这张预约）
  const bookingParam = Number(params.get('booking')) || null;
  const bookingQ = useQuery({ queryKey: ['bookings', 'one', bookingParam], queryFn: () => api.get<BookingDetail>(`/api/bookings/${bookingParam}`), enabled: !!bookingParam });
  useEffect(() => {
    const bk = bookingQ.data;
    if (!bk || bk.id !== bookingParam) return;
    const next = new URLSearchParams(params);
    next.delete('booking');
    if (bk.kind !== 'room' || bk.status !== 'arrived') toast({ tone: 'error', title: `预约 ${bk.bookingNo} 不是已到店的客房预约` });
    else if (bk.service) toast({ tone: 'info', title: `预约 ${bk.bookingNo} 已经入住了（${bk.service.no}）` });
    else {
      setForBooking(bk);
      next.set('tab', 'hotel');
      next.delete('status');
      next.delete('view');
    }
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingQ.data, bookingParam]);

  if (q.isPending) return <Skeleton className="m-4 h-64 md:m-7" />;
  if (q.isError && !q.data) return <LoadFailed title="房态没取回来" className="m-4 md:m-7" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const board = q.data!;
  const cats = board.categories;
  const tabParam = params.get('tab');
  const wanted = tabParam === 'hotel' || tabParam === 'party' ? cats.find((c) => c.source === tabParam)?.key : tabParam;
  const tab = wanted && cats.some((c) => c.key === wanted) ? wanted : OVERVIEW;
  const statusParam = params.get('status');
  const filter = (ROOM_STATUSES as readonly string[]).includes(statusParam ?? '') ? (statusParam as RoomStatus) : null;
  // 8.1.40：只看有过夜客人的房间
  const pick: RoomPick = { status: filter, overnight: params.get('overnight') === '1' };
  const zoneParam = params.get('zone');
  const zone: ZonePick = zoneParam === 'none' ? 'none' : board.hallZones.some((z) => String(z.id) === zoneParam) ? Number(zoneParam) : 'all';
  const zoneBar = (list: RoomCard[]) => <ZoneChips board={board} beds={list.filter(isLobbyBed)} zone={zone} onPick={(z) => setParam({ zone: z === 'all' ? null : String(z) })} />;
  const cat = cats.find((c) => c.key === tab) ?? null;
  const hotelTab = cat?.source === 'hotel';

  const byKey = (spaceId: number | null) => board.rooms.find((r) => r.spaceId === spaceId && r.kind !== 'hotel') ?? null;
  const detailRoom = detail === null ? null : byKey(detail);
  const orderingRoom = ordering ? (board.rooms.find((r) => r.key === ordering.key) ?? null) : null;
  const actionRoom = action ? byKey(action.spaceId) : null;
  const checkinRoom = checkinRoomId === null ? null : (hotel?.rooms.find((r) => r.id === checkinRoomId) ?? null);
  const housekeepRoom = housekeepRoomId === null ? null : (hotel?.rooms.find((r) => r.id === housekeepRoomId) ?? null);
  const closeAction = () => setAction(null);
  /** 客房原来的对话框关上时：客房、房态中心两份看板一起刷新 */
  const hotelClosed = () => refresh();
  /** 平面图、「结果待确认」打开的使用单对话框做完了 */
  const usageDone = () => {
    setMapUsage(null);
    setUsageById(null);
    refresh();
  };

  /** 客房的卡片：在住的看入住单，空闲的入住，待打扫、维修的改房态（与原来的「客房」页一样） */
  const openHotel = (room: RoomCard) => {
    const h = room.hotel;
    if (!h) return;
    if (!hotel) return toast({ tone: 'info', title: '客房的房态还在取，请稍等一下再点' });
    if (h.stay) {
      if (canOperate) setStay({ id: h.stay.id });
      else toast({ tone: 'info', title: `${h.roomNo} 在住`, body: '客人退房后房间变为待打扫，打扫好了再点「已打扫」' });
    } else if (h.status === 'vacant' && canOperate) setCheckinRoomId(h.id);
    else if (canHousekeep) setHousekeepRoomId(h.id);
    else toast({ tone: 'info', title: `${h.roomNo} ${ROOM_BOARD_LABELS[h.status]}`, body: '入住要有「客房入住、退房」权限，改房态要有「客房打扫、维修」权限' });
  };
  /**
   * FT-01（福田店 2026-11-26）：点房间直接弹出「详情与动作」——房态、客人信息与操作按钮（登记 / 开单、换房、撤房、退房、设置房态……）一步到位，
   * 去掉了右侧详情栏；客房照旧打开客房自己的对话框（入住、入住单、改房态）
   */
  const open = (room: RoomCard) => (room.kind === 'hotel' ? openHotel(room) : setDetail(room.spaceId));
  const openDetail = (room: RoomCard) => (room.kind === 'hotel' ? setHotelDetail(room.hotel?.id ?? 0) : setDetail(room.spaceId));
  const mapAction = (a: MapAction) => {
    if (a.kind === 'checkin') setCheckinRoomId(a.roomId);
    else if (a.kind === 'stay') setStay({ id: a.stayId, action: a.action });
    else if (a.kind === 'housekeep') setHousekeepRoomId(a.room.id);
    else setMapUsage(a);
  };
  const highlighted = (room: RoomCard) => !!forBooking && room.kind === 'hotel' && room.hotel?.status === 'vacant' && room.hotel.typeName === forBooking.roomTypeName;
  const areaOf = (room: RoomCard) => cats.find((c) => c.key === room.categoryKey)?.name ?? '';
  // 卡片网格：按这一块的宽度排，最多 5 张一行，窄了减到 4 / 3 / 2 / 1 张（右侧详情栏打开时也跟着减）
  const grid = (list: RoomCard[]) => (
    <div className="@container">
      <div className="grid grid-cols-1 gap-2.5 @min-[420px]:grid-cols-2 @min-[640px]:grid-cols-3 @min-[860px]:grid-cols-4 @min-[1080px]:grid-cols-5" data-testid="rc-grid">
        {arrangeRooms(list, { order, overnightOnly: false }).map((r) => (
          <RoomTile
            key={r.key}
            room={r}
            now={now}
            hint={null}
            area={areaOf(r)}
            highlight={highlighted(r)}
            awaitAlert={board.awaitTechAlertMinutes}
            onOpen={() => open(r)}
            onMenu={(x, y) => setMenu({ room: r, x, y })}
            onDetail={() => openDetail(r)}
            onOrder={roomPanelOutlets(r, orderOutlets).length ? () => setOrdering({ key: r.key, view: 'order' }) : undefined}
          />
        ))}
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1600px] space-y-4 px-4 py-4 md:px-7 md:py-5" data-testid="room-center" data-tab={tab}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented<'cards' | 'map'>
          size="sm"
          ariaLabel="视图"
          value={view}
          onChange={(v) => setParam({ view: v === 'map' ? 'map' : null })}
          options={[
            {
              value: 'cards',
              label: (
                <span className="flex items-center gap-1">
                  <LayoutGrid className="size-3.5" />
                  房态
                </span>
              ),
            },
            {
              value: 'map',
              label: (
                <span className="flex items-center gap-1" data-testid="rc-view-map">
                  <MapIcon className="size-3.5" />
                  平面图
                </span>
              ),
            },
          ]}
        />
        <span className="flex-1" />
        {/* 休息大厅开单（FT-16）：有空着的大厅床位、能登记的岗位 */}
        {can('technician.dispatch') && can('frontdesk.operate') && board.rooms.some((r) => r.kind === 'hall' && isLobbyBusinessType(r.businessType)) && (
          <Button variant="secondary" className="h-11" icon={<BedDouble className="size-4" />} onClick={() => setHall(true)} data-testid="rc-hall-open">
            大厅开单
          </Button>
        )}
        {(can('settings.manage') || can('catalog.manage')) && (
          <Link
            to="/admin/spaces/room-categories"
            className="flex h-11 items-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold text-ink-2 hover:bg-paper-2 hover:text-ink"
            data-testid="rc-admin-link"
          >
            <Settings2 className="size-4" /> 房型配置
          </Link>
        )}
      </div>

      {view === 'map' ? (
        <FloorMapView board={hotel ?? NO_HOTEL_ROOMS} onAction={mapAction} />
      ) : (
        <>
          {/* FT-05（福田店 2026-11-26）：筛选类别（区域页签）挪到房态选项（统计卡与状态数量）上面 */}
          <div className="rounded-xl border border-line bg-card p-3" data-testid="rc-category-filter">
            <Tabs cats={cats} total={board.total.total} active={tab} onPick={(key) => setParam({ tab: key === OVERVIEW ? null : key, status: null, zone: null })} />
          </div>
          <div className="space-y-2.5 rounded-xl border border-line bg-card p-3" data-testid="rc-filters">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <CountChips counts={cat ? cat.counts : board.total} filter={filter} onFilter={(st) => setParam({ status: st })} testId="rc-counts" />
              </div>
              <button
                type="button"
                aria-pressed={pick.overnight}
                onClick={() => setParam({ overnight: pick.overnight ? null : '1' })}
                className={cn(
                  'tap relative inline-flex h-10 items-center gap-1 rounded-full border px-3 text-[13px] font-semibold',
                  pick.overnight ? 'border-lake bg-lake-soft text-lake' : 'border-line-strong text-ink-2 hover:border-ink-4',
                )}
                data-testid="rc-overnight-filter"
              >
                <MoonStar className="size-3.5" /> 只看过夜 {board.rooms.filter((r) => (!cat || r.categoryKey === cat.key) && isOvernightRoom(r)).length}
              </button>
              <Segmented<RoomOrder> size="sm" ariaLabel="房号排序" value={order} onChange={setOrder} options={ROOM_ORDERS.map((o) => ({ value: o, label: ROOM_ORDER_LABELS[o] }))} />
              <Input
                fullWidth={false}
                className="h-10 w-full sm:w-64"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜房号、手牌号、客人姓名"
                aria-label="搜房态"
                data-testid="rc-search"
              />
            </div>
          </div>
          {/* 8.2.37 第五项：到房核对的异常（手牌填错）与候排超时 */}
          <TagAlerts board={board} now={now} onOpen={(spaceId) => spaceId !== null && setDetail(spaceId)} />
          {/* 8.1.44：当天的预约单（跟着看板一起取，只读） */}
          {(board.todayBookings ?? []).length > 0 && <TodayBookings bookings={board.todayBookings} />}
          {cat?.hint && (
            <Notice tone="info" title={cat.hint} data-testid="rc-tab-hint">
              {hotelTab && '客房照旧走入住单：点卡片入住、看入住单、改房态。'}
            </Notice>
          )}
          {hotelTab && hotel && (
            <div className="space-y-2" data-testid="rc-hotel-tools">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button size="sm" variant="ghost" icon={<History className="size-4" />} className="h-11" onClick={() => setHotelDetail(0)} data-testid="rooms-detail">
                  客房详情
                </Button>
                {canOperate && (
                  <Button size="sm" variant="secondary" icon={<MoonStar className="size-4" />} className="h-11" onClick={() => setAuditing(true)} data-testid="rooms-audit">
                    夜审
                  </Button>
                )}
              </div>
              <AuditStrip board={hotel} onRun={canOperate ? () => setAuditing(true) : undefined} />
              {forBooking && (
                <Notice
                  tone="info"
                  title={`预约 ${forBooking.bookingNo} 到店：${forBooking.roomTypeName ?? ''} · 手牌 ${forBooking.arrivalTagCode ?? ''} · ${forBooking.guests} 人`}
                  data-testid="rooms-for-booking"
                  action={
                    <Button size="sm" variant="ghost" onClick={() => setForBooking(null)}>
                      不按预约开房
                    </Button>
                  }
                >
                  点一间空闲的房入住（同房型的空房已标出）；手牌、人数已带好，入住记到这张预约，同一张预约不会重复开房。
                </Notice>
              )}
            </div>
          )}
          <div className="grid gap-4">
            <div className="min-w-0">
              {search.trim() ? (
                <SearchRooms board={board} q={search} pick={pick} grid={grid} onClear={() => setSearch('')} />
              ) : cat ? (
                <CategoryRooms board={board} cat={cat} pick={pick} zone={zone} zoneBar={zoneBar} grid={grid} onAll={() => setParam({ status: null, overnight: null, zone: null })} />
              ) : (
                <Overview board={board} pick={pick} zone={zone} zoneBar={zoneBar} grid={grid} onAll={() => setParam({ status: null, overnight: null, zone: null })} />
              )}
            </div>
          </div>
        </>
      )}

      {orderingRoom && ordering?.view === 'order' && (
        <RoomOrderPanel
          room={orderingRoom}
          outlets={roomPanelOutlets(orderingRoom, orderOutlets)}
          initial={ordering.outlet}
          onClose={() => setOrdering(null)}
          onHistory={() => setOrdering({ key: orderingRoom.key, view: 'history' })}
        />
      )}
      {orderingRoom && ordering?.view === 'history' && (
        <RoomOrdersDialog
          room={orderingRoom}
          onClose={() => setOrdering(null)}
          onOrder={roomPanelOutlets(orderingRoom, orderOutlets).length && orderingRoom.status === 'in_use' ? () => setOrdering({ key: orderingRoom.key, view: 'order' }) : undefined}
        />
      )}
      {menu && <RoomStateMenu at={menu} onClose={() => setMenu(null)} onMaintenance={(room) => room.spaceId !== null && setAction({ spaceId: room.spaceId, a: { kind: 'maintenance' } })} />}
      {detailRoom && (
        <RoomDialog
          room={detailRoom}
          now={now}
          limits={board.limits}
          statusOnly={board.statusOnly}
          onClose={() => setDetail(null)}
          onOrder={roomPanelOutlets(detailRoom, orderOutlets).length && detailRoom.status === 'in_use' ? () => (setDetail(null), setOrdering({ key: detailRoom.key, view: 'order' })) : undefined}
          onDining={roomPanelOutlets(detailRoom, orderOutlets).includes('restaurant') ? () => (setDetail(null), setOrdering({ key: detailRoom.key, view: 'order', outlet: 'restaurant' })) : undefined}
          onOrders={() => {
            setDetail(null);
            setOrdering({ key: detailRoom.key, view: 'history' });
          }}
          onAction={(a) => {
            setDetail(null);
            setAction({ spaceId: detailRoom.spaceId!, a });
          }}
        />
      )}
      {hall && board && (
        <HallOrderDialog
          board={board}
          onClose={() => setHall(false)}
          onDone={(next) => {
            setHall(false);
            refresh(next);
            toast({ tone: 'success', title: '大厅开单都提交了', body: '各自成单，技师下钟床位就空出来' });
          }}
        />
      )}
      {actionRoom && action && (
        <ActionDialog
          room={actionRoom}
          a={action.a}
          rooms={board.rooms}
          board={board}
          onClose={closeAction}
          onDetail={() => {
            closeAction();
            setDetail(actionRoom.spaceId);
          }}
        />
      )}
      {checkinRoom && hotel && (
        <CheckinDialog
          room={checkinRoom}
          board={hotel}
          booking={forBooking}
          onHousekeep={
            canHousekeep
              ? () => {
                  setHousekeepRoomId(checkinRoom.id);
                  setCheckinRoomId(null);
                }
              : undefined
          }
          onClose={() => setCheckinRoomId(null)}
          onDone={(d) => {
            setCheckinRoomId(null);
            setForBooking(null);
            setStay({ id: d.id });
            hotelClosed();
            void qc.invalidateQueries({ queryKey: ['bookings'] });
          }}
        />
      )}
      {stay && hotel && (
        <StayDialog
          id={stay.id}
          action={stay.action}
          board={hotel}
          onClose={() => {
            setStay(null);
            hotelClosed();
          }}
          onRoomDetail={(roomId) => {
            setStay(null);
            setHotelDetail(roomId);
          }}
        />
      )}
      {housekeepRoom && (
        <HousekeepingDialog
          room={housekeepRoom}
          onClose={() => {
            setHousekeepRoomId(null);
            hotelClosed();
          }}
          onDetail={() => {
            setHotelDetail(housekeepRoom.id);
            setHousekeepRoomId(null);
          }}
        />
      )}
      {hotelDetail !== null && hotel && <RoomDetailDialog rooms={hotel.rooms} roomId={hotelDetail || null} onClose={() => setHotelDetail(null)} />}
      {auditing && hotel && (
        <AuditDialog
          board={hotel}
          onClose={() => {
            setAuditing(false);
            hotelClosed();
          }}
        />
      )}
      {/* 平面图上的派对房：开单、结束、撤单照平面图原来的接口（docs/ROOM_CENTER_V8115.md 第 9 节：只拦维修） */}
      {mapUsage?.kind === 'usage_open' && <OpenUsageDialog space={mapUsage.space} onClose={() => setMapUsage(null)} onDone={usageDone} />}
      {mapUsage?.kind === 'usage_close' && <CloseUsageDialog usage={mapUsage.usage} space={mapUsage.space} mode={mapUsage.mode} onClose={() => setMapUsage(null)} onDone={usageDone} />}
      {usageById && <EndUsageById usageId={usageById.id} mode={usageById.mode} onClose={() => setUsageById(null)} onDone={usageDone} />}
    </div>
  );
}

/** 页签：总览 + 每个房型（带总间数）；手机上一行左右滑，宽屏折行 */
function Tabs({ cats, total, active, onPick }: { cats: RoomCategoryView[]; total: number; active: string; onPick: (key: string) => void }) {
  const tabs = [{ key: OVERVIEW, name: '总览', total }, ...cats.map((c) => ({ key: c.key, name: c.name, total: c.counts.total }))];
  return (
    <div role="tablist" aria-label="房型" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible" data-testid="rc-tabs">
      {tabs.map((t) => {
        const on = t.key === active;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onPick(t.key)}
            className={cn(
              'flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[14px] font-semibold whitespace-nowrap',
              on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-4',
            )}
            data-testid={`rc-tab-${t.key}`}
          >
            {t.name}
            <span className={cn('num rounded-full px-1.5 text-[13px]', on ? 'bg-paper/20' : 'bg-paper-2 text-ink-3')}>{t.total}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 搜索结果：全部房型里房号、手牌号、客人姓名对得上的（再按状态筛） */
function SearchRooms({ board, q, pick, grid, onClear }: { board: RoomCenterBoard; q: string; pick: RoomPick; grid: (list: RoomCard[]) => ReactNode; onClear: () => void }) {
  const list = board.rooms.filter((r) => matchesRoomSearch(r, q) && picks(pick)(r));
  if (list.length === 0) {
    return (
      <EmptyState
        art="calm"
        title={`没有搜到「${q.trim()}」`}
        description="按房号、客人手牌号或客人姓名搜；客人姓名要有查看客人的权限才搜得到。"
        action={
          <Button variant="secondary" className="h-11" onClick={onClear}>
            清空搜索
          </Button>
        }
      />
    );
  }
  return (
    <div data-testid="rc-search-results">
      <p className="mb-2 text-[13px] text-ink-3">搜到 {list.length} 间</p>
      {grid(list)}
    </div>
  );
}

/** 一个房型页签：卡片（按状态筛过的）；一间都没有、筛完没有的写明 */
function CategoryRooms({
  board,
  cat,
  pick,
  zone,
  zoneBar,
  grid,
  onAll,
}: {
  board: RoomCenterBoard;
  cat: RoomCategoryView;
  pick: RoomPick;
  zone: ZonePick;
  zoneBar: (list: RoomCard[]) => ReactNode;
  grid: (list: RoomCard[]) => ReactNode;
  onAll: () => void;
}) {
  const all = board.rooms.filter((r) => r.categoryKey === cat.key);
  const list = all.filter((r) => picks(pick)(r) && zonePicks(zone)(r));
  if (all.length === 0) {
    return (
      <EmptyState
        art="calm"
        title={`「${cat.name}」还没有房间`}
        description={
          cat.source === 'hotel'
            ? '客房的房间在「后台 → 客房」里建、挂接空间台账的空间；客房功能开启后，这里看客房的房态。'
            : `空间台账里还没有归到这个房型的空间：店主在「后台 → 空间台账」把房间的业态设好，在「房态中心房型」里把业态归到「${cat.name}」。`
        }
      />
    );
  }
  const beds = all.some(isLobbyBed);
  return (
    <section aria-label={cat.name} data-testid={`rc-group-${cat.key}`}>
      <GroupHead name={cat.name} counts={cat.counts} testId={`rc-group-head-${cat.key}`} />
      {beds && zoneBar(all)}
      {list.length === 0 ? <NoMatch pick={pick} zone={beds && zone !== 'all'} onAll={onAll} /> : grid(list)}
    </section>
  );
}

function NoMatch({ pick, zone = false, onAll }: { pick: RoomPick; zone?: boolean; onAll: () => void }) {
  const what = [pick.status ? ROOM_STATUS_LABELS[pick.status] : '', pick.overnight ? '有过夜客人' : ''].filter(Boolean).join('、');
  return (
    <EmptyState
      art="calm"
      title={zone ? `这个分区里没有${what}的床位` : `没有${what}的房间`}
      action={
        <Button variant="secondary" className="h-11" onClick={onAll}>
          看全部
        </Button>
      }
    />
  );
}

/** 总览：按区域（房态中心的房型）分组列全部的房间（按状态筛过的），每组一个分组头：区域名、共几间、各状态几间（排版优化第二节 3） */
function Overview({
  board,
  pick,
  zone,
  zoneBar,
  grid,
  onAll,
}: {
  board: RoomCenterBoard;
  pick: RoomPick;
  zone: ZonePick;
  zoneBar: (list: RoomCard[]) => ReactNode;
  grid: (list: RoomCard[]) => ReactNode;
  onAll: () => void;
}) {
  if (board.rooms.length === 0) {
    return <EmptyState art="calm" title="还没有房间" description="房间来自空间台账：店主在「后台 → 空间台账」导入或新建房间，在「房态中心房型」里把业态归到房型以后，这里按房型看房态。" />;
  }
  // 有休息大厅床位的分组带分区筛选：选了分区筛完没有床位的，分组照样列出来（不然分区条跟着不见了，换不回别的分区）
  const groups = board.categories
    .map((c) => {
      const all = board.rooms.filter((r) => r.categoryKey === c.key);
      return [c, all, all.filter((r) => picks(pick)(r) && zonePicks(zone)(r))] as const;
    })
    .filter(([, all, list]) => list.length > 0 || (zone !== 'all' && all.some(isLobbyBed) && all.some(picks(pick))));
  return (
    <div className="space-y-6" data-testid="rc-overview">
      {groups.length === 0 && picking(pick) ? (
        <NoMatch pick={pick} onAll={onAll} />
      ) : (
        groups.map(([c, all, list]) => (
          <section key={c.key} aria-label={c.name} data-testid={`rc-group-${c.key}`}>
            <GroupHead name={c.name} counts={c.counts} testId={`rc-group-head-${c.key}`} />
            {all.some(isLobbyBed) && zoneBar([...all])}
            {list.length === 0 ? <p className="py-6 text-center text-[13px] text-ink-3">这个分区里没有符合的床位</p> : grid([...list])}
          </section>
        ))
      )}
    </div>
  );
}

/** 房间详情里点的动作：登记、开单、结束 / 撤单、续钟、换房、并房、退房、维修、标待清、恢复 */
function ActionDialog({ room, a, rooms, board, onClose, onDetail }: { room: RoomCard; a: RoomDialogAction; rooms: RoomCard[]; board: RoomCenterBoard; onClose: () => void; onDetail: () => void }) {
  const toast = useToast();
  const refresh = useRefreshRoomCenter();
  const limits = board.limits;
  const done = (next?: RoomCenterBoard | null) => {
    refresh(next ?? null);
    onClose();
  };
  switch (a.kind) {
    case 'register':
      return (
        <RegisterDialog
          room={room}
          join={a.join}
          tagCheck={board.tagCheck}
          onClose={onClose}
          onDetail={onDetail}
          onDone={(board) => {
            toast({ tone: 'success', title: `${room.code} 已登记`, body: '挂账、派钟、占房一步做完' });
            done(board);
          }}
        />
      );
    case 'usage_open':
      return (
        <OpenUsageDialog
          space={{ id: room.spaceId!, code: room.code, displayName: room.name, businessType: room.businessType, capacity: room.capacity }}
          priced={room.usagePriced}
          url={roomUrl(room.spaceId!, 'usage')}
          onClose={onClose}
          onDone={() => done()}
        />
      );
    case 'usage_close':
      return room.usage ? <CloseUsageFor usage={room.usage} mode={a.mode} onClose={onClose} onDone={() => done()} /> : null;
    case 'extend':
      return <ExtendRoomDialog room={room} session={a.session} onClose={onClose} onDone={(board) => done(board)} />;
    case 'move':
      return <MoveRoomDialog room={room} rooms={rooms} onClose={onClose} onDone={onClose} />;
    case 'merge':
      return <MergeRoomDialog room={room} rooms={rooms} onClose={onClose} onDone={onClose} />;
    case 'checkout':
      return <CheckoutRoomDialog room={room} onClose={onClose} onDone={onClose} />;
    case 'maintenance':
      return <MaintenanceDialog room={room} onClose={onClose} onDone={onClose} />;
    case 'dirty':
    case 'restore':
      return <NoteActionDialog room={room} action={a.kind} onClose={onClose} onDone={onClose} />;
    case 'revoke':
      return <RevokeRoomDialog room={room} limits={limits} onClose={onClose} onDone={onClose} />;
    case 'swap':
      return (
        <SwapTechDialog
          room={room}
          session={a.session}
          limits={limits}
          onClose={onClose}
          onDone={() => {
            toast({ tone: 'success', title: `${room.code} 已换技师` });
            done();
          }}
        />
      );
    case 'add_item':
      return (
        <AddItemDialog
          room={room}
          onClose={onClose}
          onDone={(next) => {
            toast({ tone: 'success', title: `${room.code} 已加项目`, body: '另一位技师同时做，各自计费与业绩' });
            done(next);
          }}
        />
      );
    case 'goods':
      return (
        <GoodsDialog
          room={room}
          categories={board.goodsCategories}
          onClose={onClose}
          onDone={(next) => {
            toast({ tone: 'success', title: `已挂到手牌上` });
            done(next);
          }}
        />
      );
    case 'wormhole':
      return (
        <WormholeDialog
          room={room}
          fee={board.wormholeFee}
          onClose={onClose}
          onDone={(next) => {
            toast({ tone: 'success', title: `${room.code} 已下单` });
            done(next);
          }}
        />
      );
    case 'assign':
      return (
        <AssignDialog
          room={room}
          guest={a.guest}
          onClose={onClose}
          onDone={(next) => {
            toast({ tone: 'success', title: `${room.code} 已排技师`, body: board.tagCheck ? '技师到房与客人核对手牌后开始计时' : '已派钟' });
            done(next);
          }}
        />
      );
    case 'arrive':
      return (
        <ArriveDialog
          session={a.session}
          room={spaceLabel(room.code, room.name)}
          onClose={onClose}
          onDone={() => {
            toast({ tone: 'success', title: `${a.session.techNo} 号核对通过，开始计时`, body: `${room.code} · ${a.session.itemName}` });
            done();
          }}
        />
      );
    case 'backfill':
      return (
        <BackfillRoomDialog
          room={room}
          onClose={onClose}
          onDone={(board) => {
            toast({ tone: 'success', title: `${room.code} 已补单`, body: '挂在客人的手牌账单上，记「补单」' });
            done(board);
          }}
        />
      );
  }
}

/**
 * 休息大厅的分区筛选条（2.2）：全部 ｜ 未分区 ｜ 各分区（后台设的，按顺序），各带床位数；「未分区」计数 0 也显示（便于发现漏分的床位）。
 * 分区增删以后看板跟着刷新，这一条跟着变；选中的分区被删了，回到「全部」
 */
function ZoneChips({ board, beds, zone, onPick }: { board: RoomCenterBoard; beds: RoomCard[]; zone: ZonePick; onPick: (z: ZonePick) => void }) {
  const chips: { key: ZonePick; name: string; n: number; testId: string }[] = [
    { key: 'all', name: '全部', n: beds.length, testId: 'rc-zone-all' },
    { key: 'none', name: '未分区', n: beds.filter((b) => b.hallZone === null).length, testId: 'rc-zone-none' },
    ...board.hallZones.map((z) => ({ key: z.id as ZonePick, name: z.name, n: beds.filter((b) => b.hallZone?.id === z.id).length, testId: `rc-zone-${z.name}` })),
  ];
  return (
    <div role="group" aria-label="大厅分区" className="-mx-1 mb-2.5 flex gap-1.5 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible" data-testid="rc-zones">
      {chips.map((c) => {
        const on = zone === c.key;
        return (
          <button
            key={String(c.key)}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(c.key)}
            className={cn(
              'tap relative inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold whitespace-nowrap',
              on ? 'border-pine bg-pine-soft text-pine' : 'border-line-strong text-ink-2 hover:border-ink-4',
            )}
            data-testid={c.testId}
          >
            {c.name}
            <span className={cn('num', c.key === 'none' && c.n > 0 && !on ? 'text-clay' : 'text-ink-3')}>{c.n}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 到房核对的异常（8.2.37 5.2）：技师填的手牌号与钟单对不上的，前台核实后点「已处理」；候排超过提醒时长的房间也列在这里（点一下打开那间房）
 */
function TagAlerts({ board, now, onOpen }: { board: RoomCenterBoard; now: number; onOpen: (spaceId: number | null) => void }) {
  const toast = useToast();
  const refresh = useRefreshRoomCenter();
  const [busy, setBusy] = useState<number | null>(null);
  // 按每位候排客人算（同房另一位已在钟上时房间不是「待排钟」，候排的那位照样要提醒）
  const late = board.awaitTechAlertMinutes > 0 ? board.rooms.filter((r) => r.guests.some((g) => g.pending && (now - new Date(g.since).getTime()) / 60_000 >= board.awaitTechAlertMinutes)) : [];
  if (board.tagAlerts.length === 0 && late.length === 0) return null;
  const handle = async (id: number) => {
    setBusy(id);
    try {
      refresh(await api.post<RoomCenterBoard>(`/api/room-center/tag-alerts/${id}/handle`, {}));
      toast({ tone: 'success', title: '已标为处理' });
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-2" data-testid="rc-alerts">
      {board.tagAlerts.length > 0 && (
        <Notice tone="error" title={`到房核对异常 ${board.tagAlerts.length} 条：技师填的手牌号对不上，请核实`} data-testid="rc-tag-alerts">
          <ul className="mt-1 space-y-1.5">
            {board.tagAlerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]" data-testid={`rc-tag-alert-${a.id}`}>
                <button type="button" className="font-bold underline-offset-2 hover:underline" onClick={() => onOpen(a.spaceId)}>
                  {a.room}
                </button>
                <span>
                  {a.techNo} 号 {a.techName} 填 <b className="num">{a.enteredTag}</b>，钟单是 <b className="num">{a.expectedTag}</b>
                </span>
                <span className="text-ink-3">
                  {formatTime(a.at)} · {a.staffName}
                </span>
                <Button size="sm" variant="secondary" loading={busy === a.id} onClick={() => void handle(a.id)} data-testid={`rc-tag-alert-handle-${a.id}`}>
                  已处理
                </Button>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {late.length > 0 && (
        <Notice tone="warning" title={`${late.length} 间房候排超过 ${board.awaitTechAlertMinutes} 分钟还没排技师`} data-testid="rc-await-late">
          <span className="flex flex-wrap gap-2">
            {late.map((r) => (
              <button key={r.key} type="button" className="font-bold underline-offset-2 hover:underline" onClick={() => onOpen(r.spaceId)}>
                {r.code}
              </button>
            ))}
          </span>
        </Notice>
      )}
    </div>
  );
}

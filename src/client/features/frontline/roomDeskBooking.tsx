/**
 * 康美养生页与技师预约联动（店主 2026-12-16 确认按推荐方案）：
 *   · 刷手牌自动提示该客人待派钟的技师预约，一键套用项目、档次、固定技师与扩钟标记；
 *   · ?booking=<id> 既兼容原有客房预约入住（R-20），也支持技师预约直达康美选房派钟；
 *   · 只有「技师邀约（invite）」且派给原预约固定技师时默认记扩钟（bookingCallType），换人或到店/店外预约记点钟。
 */
import { useEffect, useState } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { BookingDetail } from '@shared/bookings';
import { stuckInRoom, type RoomCard as Room, type RoomGuestBooking, type RoomGuestLookup } from '@shared/room-center';
import { bookingCallType, TECH_BOOKING_TYPE_LABELS, TECH_ORDER_STATUS_LABELS } from '@shared/tech-bookings';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import { api } from '../../lib/api';
import { formatTime } from '../../lib/utils';
import { Badge, Button } from '../../components/ui';
import { bookingProblem } from './roomDeskMerge';

/** 预约派钟后统一刷新预约看板与技师预约列表缓存 */
export function invalidateBookingQueries(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ['bookings'] });
  void qc.invalidateQueries({ queryKey: ['tech-bookings'] });
}

/** 技师预约跳进康美页：客人已在房则选中该房提醒，未登记则直接带入「这一单」 */
export function openTechBookingInDesk(a: {
  bk: BookingDetail;
  guest: RoomGuestLookup;
  rooms: readonly Room[];
  sel: Room | null;
  canHost: (r: Room) => boolean;
  setSelKey: (key: string) => void;
  no: (title: string, body?: string) => void;
  apply: (bk: RoomGuestBooking, guest: RoomGuestLookup, roomKey: string | null) => void;
  refetchClock: () => void;
}): void {
  const { bk, guest } = a;
  if (stuckInRoom(guest)) {
    const at = a.rooms.find((r) => r.guests.some((x) => x.visitId === guest.visitId));
    if (at) a.setSelKey(at.key);
    return a.no(`手牌 ${guest.tagCode} 已在 ${guest.registeredIn}`, '已选中该房间：可点「安排项目」或按 F3 加项目，或先退房再开单');
  }
  a.apply(toGuestBooking(bk), guest, a.sel && a.canHost(a.sel) ? a.sel.key : null);
  a.refetchClock();
}

/** 从 BookingDetail 提取在店手牌号（已到店手牌 > 预约所报手牌 > 会员当前在店手牌） */
export const bookingTagOf = (bk: Pick<BookingDetail, 'arrivalTagCode' | 'tagCode' | 'memberOpenTag'>): string | null => bk.arrivalTagCode || bk.tagCode || bk.memberOpenTag || null;

/** 核对技师预约能否在康美页直接选房派钟；不能的返回一句原因 */
export function techBookingProblem(bk: Pick<BookingDetail, 'bookingNo' | 'kind' | 'status' | 'stage' | 'service'>): string | null {
  if (bk.kind !== 'technician') return `预约 ${bk.bookingNo} 不是技师预约`;
  if (bk.service) return `预约 ${bk.bookingNo} 已经派过钟（${bk.service.no}）`;
  if (bk.status === 'cancelled' || bk.status === 'no_show') return `预约 ${bk.bookingNo} 已取消或已爽约`;
  if (bk.status === 'pending') return `预约 ${bk.bookingNo} 还没确认，确认后才能开单`;
  if (bk.status === 'confirmed' && bk.stage && bk.stage !== 'ready') return `预约 ${bk.bookingNo} 还${TECH_ORDER_STATUS_LABELS[bk.stage]}，走完前面几步才能开单`;
  return null;
}

/** 把 /api/bookings/:id 返回的技师预约转成刷手牌同一套摘要形状 */
export function toGuestBooking(bk: BookingDetail): RoomGuestBooking {
  const bookingType = bk.bookingType ?? 'store';
  const techParts = bk.technicianText?.match(/^(\S+)\s*号\s*(.+)$/);
  return {
    id: bk.id,
    bookingNo: bk.bookingNo,
    bookingType,
    status: bk.status === 'arrived' ? 'arrived' : 'confirmed',
    stage: bk.stage ?? null,
    startsAt: bk.startsAt,
    technicianId: bk.technicianId,
    techNo: techParts?.[1] ?? null,
    techName: techParts?.[2] ?? (bk.technicianId ? bk.technicianText : null),
    itemId: bk.itemId,
    itemName: bk.itemName,
    itemTier: bk.itemTier ?? null,
    defaultCallType: bookingCallType(bookingType, bk.technicianId, bk.technicianId),
    note: bk.note,
  };
}

/**
 * 处理地址上的 ?booking=<id>：
 *   · 客房预约（kind = 'room'）：保持原有 R-20 按预约入住逻辑不变；
 *   · 技师预约（kind = 'technician'）：自动按手牌拉取在店客人并套用预约进入「这一单」选房派钟。
 */
export function useRoomBookingParam(a: {
  bookingSig: string | null;
  boardReady: boolean;
  onHotelBooking: (bk: BookingDetail) => void;
  onTechBooking: (bk: BookingDetail, guest: RoomGuestLookup) => void;
  onError: (title: string, err?: unknown) => void;
  onToast: (tone: 'info' | 'error', title: string, body?: string) => void;
}) {
  const [bookingId, setBookingId] = useState<number | null>(null);
  const [forBooking, setForBooking] = useState<BookingDetail | null>(null);
  useEffect(() => {
    const n = Number(a.bookingSig);
    if (a.bookingSig && Number.isSafeInteger(n) && n > 0) setBookingId(n);
  }, [a.bookingSig]);
  const bookingQ = useQuery({ queryKey: ['bookings', 'one', bookingId], queryFn: () => api.get<BookingDetail>(`/api/bookings/${bookingId}`), enabled: bookingId !== null, retry: false });
  useEffect(() => {
    if (bookingId === null) return;
    if (bookingQ.error) {
      setBookingId(null);
      return a.onError('预约没取到', bookingQ.error);
    }
    const bk = bookingQ.data;
    if (!bk || bk.id !== bookingId || !a.boardReady) return;
    setBookingId(null);
    if (bk.kind === 'technician') {
      const why = techBookingProblem(bk);
      if (why) return a.onToast(bk.service ? 'info' : 'error', why);
      const tag = bookingTagOf(bk);
      if (!tag) return a.onToast('error', `预约 ${bk.bookingNo} 还没绑手牌`, '先在发卡台给客人发手牌，或到技师预约页点「到店」填手牌号');
      void api
        .get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(tag)}`)
        .then((g) => a.onTechBooking(bk, g))
        .catch((e) => a.onError(`手牌 ${tag} 没取到`, e));
      return;
    }
    const why = bookingProblem(bk);
    if (why) return a.onToast(bk.service ? 'info' : 'error', why);
    setForBooking(bk);
    a.onHotelBooking(bk);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId, bookingQ.data, bookingQ.error, a.boardReady]);
  return { forBooking, setForBooking };
}

/** 康美养生「这一单」里的预约提示与一键套用条 */
export function OrderBookingBanner({
  bookings,
  active,
  callType,
  onApply,
  onClear,
}: {
  bookings: readonly RoomGuestBooking[];
  active: RoomGuestBooking | null;
  callType: CallType;
  onApply: (bk: RoomGuestBooking) => void;
  onClear: () => void;
}) {
  if (!active && bookings.length === 0) return null;
  if (active) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-pine/40 bg-pine-soft/40 px-3 py-2 text-[12.5px]" data-testid="room-order-booking-active">
        <Badge tone={callType === 'call' ? 'yuzu' : 'pine'}>
          {TECH_BOOKING_TYPE_LABELS[active.bookingType]} · {CALL_TYPE_LABELS[callType]}
        </Badge>
        <span className="min-w-0 flex-1 text-ink">
          已关联预约 {active.bookingNo}
          {active.techNo ? `（${active.techNo} 号 ${active.techName ?? ''}）` : ''}
          {active.status === 'confirmed' ? ' · 出单时自动核销到店' : ''}
        </span>
        <button type="button" onClick={onClear} className="tap relative text-[12px] font-semibold text-ink-3 hover:text-ink" data-testid="room-order-booking-clear">
          取消关联
        </button>
      </div>
    );
  }
  return (
    <div className="mt-2 grid gap-1.5 rounded-lg border border-yuzu bg-yuzu-soft/35 px-3 py-2 text-[12.5px]" data-testid="room-order-booking-list">
      <p className="font-semibold text-yuzu-deep">检测到这位客人的待派钟技师预约</p>
      {bookings.map((bk) => (
        <div key={bk.id} className="flex flex-wrap items-center justify-between gap-2" data-testid={`room-order-booking-${bk.bookingNo}`}>
          <span className="min-w-0 flex-1 text-ink">
            <span className="font-semibold">{TECH_BOOKING_TYPE_LABELS[bk.bookingType]}</span> · {formatTime(bk.startsAt)}
            {bk.techNo ? ` · ${bk.techNo} 号 ${bk.techName ?? ''}` : ''}
            {bk.itemName ? ` · ${bk.itemName}` : ''}
            {bk.status === 'confirmed' ? '（待使用）' : '（已到店）'}
          </span>
          <Button size="sm" variant="primary" onClick={() => onApply(bk)} data-testid={`room-order-booking-apply-${bk.bookingNo}`}>
            {bk.defaultCallType === 'call' ? '一键套用（记扩钟）' : '一键套用'}
          </Button>
        </div>
      ))}
    </div>
  );
}

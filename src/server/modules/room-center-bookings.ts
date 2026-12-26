// 康美养生 / 项目安排 / 大厅开单与技师预约联动（店主 2026-12-16 确认按推荐方案）：
//   · 刷手牌自动识别这位客人未派钟的技师预约（已到店优先，其次当日待使用且手牌 / 会员 / 手机号匹配）；
//   · 只有「技师邀约（invite）」且派给原预约固定技师时自动记「扩钟（call）」，到店 / 店外或换人记点钟 / 轮钟；
//   · 有对应技师邀约预约时康美部与钟房均可套用记扩钟；无预约手选扩钟仅限「钟房派钟」权限；
//   · 客人未先在预约页点「到店」但预约已「待使用」时，在开单事务最前面（锁房态行之前）按 id 升序锁 bookings 行，
//     自动核销为「已到店」并绑定当前来访与钟单（technician_sessions.booking_id），与 bookings 模块锁序同向、无死锁风险。

import type { PriceTier } from '@shared/catalog';
import type { RoomGuestBooking } from '@shared/room-center';
import { bookingCallType, TECH_ORDER_STATUS_LABELS, type TechBookingStage, type TechBookingType } from '@shared/tech-bookings';
import type { CallType } from '@shared/technicians';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';

interface GuestBookingRow {
  id: number;
  bookingNo: string;
  bookingType: TechBookingType;
  status: 'confirmed' | 'arrived';
  stage: TechBookingStage | null;
  startsAt: Date | string;
  technicianId: number | null;
  techNo: string | null;
  techName: string | null;
  itemId: number | null;
  itemName: string | null;
  itemTier: PriceTier | null;
  note: string;
}

/** 查这位在店客人未派钟的技师预约（已到店关联当前来访，或当日待使用且手牌 / 会员 / 会员手机号匹配） */
export async function findGuestPendingBookings(db: Db, a: { visitId: number; tagCode: string; memberId: number | null; memberPhone: string | null; today: string }): Promise<RoomGuestBooking[]> {
  const storeId = currentStoreId();
  const phone = a.memberPhone?.trim() || null;
  const rows = await db<GuestBookingRow[]>`
    SELECT b.id, b.booking_no, b.booking_type, b.status, b.stage, b.starts_at,
           b.technician_id, t.tech_no, t.name AS tech_name,
           b.item_id, i.name AS item_name, b.item_tier, b.note
    FROM bookings b
    LEFT JOIN technicians t ON t.id = b.technician_id
    LEFT JOIN service_items i ON i.id = b.item_id
    WHERE b.store_id = ${storeId}
      AND b.kind = 'technician'
      AND NOT EXISTS (
        SELECT 1 FROM technician_sessions s
        WHERE s.booking_id = b.id AND s.status IN ('waiting', 'serving', 'done')
      )
      AND (
        (b.status = 'arrived' AND b.arrival_visit_id = ${a.visitId})
        OR (
          b.status = 'confirmed'
          AND (b.stage IS NULL OR b.stage = 'ready')
          AND b.business_date = ${a.today}
          AND (
            (b.tag_code <> '' AND upper(b.tag_code) = upper(${a.tagCode}))
            ${a.memberId !== null ? db`OR b.member_id = ${a.memberId}` : db``}
            ${phone !== null ? db`OR (b.guest_phone <> '' AND b.guest_phone = ${phone})` : db``}
          )
        )
      )
    ORDER BY (b.status = 'arrived') DESC, (b.booking_type = 'invite') DESC, b.starts_at, b.id
    LIMIT 5`;
  return rows.map((r) => {
    const technicianId = r.technicianId === null ? null : Number(r.technicianId);
    return {
      id: Number(r.id),
      bookingNo: r.bookingNo,
      bookingType: r.bookingType,
      status: r.status,
      stage: r.stage,
      startsAt: new Date(r.startsAt).toISOString(),
      technicianId,
      techNo: r.techNo,
      techName: r.techName,
      itemId: r.itemId === null ? null : Number(r.itemId),
      itemName: r.itemName,
      itemTier: r.itemTier,
      defaultCallType: bookingCallType(r.bookingType, technicianId, technicianId),
      note: r.note,
    };
  });
}

export interface LockedRoomBooking {
  id: number;
  bookingNo: string;
  kind: string;
  status: string;
  stage: TechBookingStage | null;
  bookingType: TechBookingType;
  technicianId: number | null;
  arrivalVisitId: number | null;
  businessDate: string;
}

/**
 * 在锁房态行（space_room_states）之前按 id 升序锁住本次开单关联的预约单行：
 * 加锁顺序为 bookings → space_room_states → visits → bills → technician_queue，与 bookings 模块同向，不反向等锁。
 */
export async function lockBookingsForRoomTx(tx: Tx, bookingIds: readonly (number | undefined)[]): Promise<Map<number, LockedRoomBooking>> {
  const ids = [...new Set(bookingIds.filter((id): id is number => id !== undefined))].sort((a, b) => a - b);
  const out = new Map<number, LockedRoomBooking>();
  if (ids.length === 0) return out;
  const rows = await tx<LockedRoomBooking[]>`
    SELECT id, booking_no, kind, status, stage, booking_type, technician_id, arrival_visit_id, business_date::text AS business_date
    FROM bookings
    WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()}
    ORDER BY id FOR UPDATE`;
  for (const r of rows) {
    out.set(Number(r.id), {
      ...r,
      id: Number(r.id),
      technicianId: r.technicianId === null ? null : Number(r.technicianId),
      arrivalVisitId: r.arrivalVisitId === null ? null : Number(r.arrivalVisitId),
    });
  }
  return out;
}

/** 核对「扩钟」权限：有对应技师邀约预约且派给原预约固定技师时康美部与钟房均可；其余情况手选扩钟需「钟房派钟」权限 */
export function assertRoomCallTypeAllowed(a: { callType: CallType; technicianId?: number; booking: Pick<LockedRoomBooking, 'bookingType' | 'technicianId'> | null; canDispatch: boolean }): void {
  if (a.callType !== 'call' || a.canDispatch) return;
  if (a.booking && bookingCallType(a.booking.bookingType, a.booking.technicianId, a.technicianId ?? null) === 'call') return;
  throw forbidden(a.booking ? '只有「技师邀约」且派给原预约固定技师才自动记扩钟；手动指定「扩钟」需要「钟房派钟」权限' : '没有对应的技师邀约预约时，手动指定「扩钟」需要「钟房派钟」权限');
}

/**
 * 校验并核销关联的技师预约：
 * - 已到店：核对到店手牌来访一致、未派钟；
 * - 待使用（confirmed 且 stage 为空或 ready）：在同一事务内自动标为「已到店」并绑定当前来访，再由后续建钟单写入 booking_id。
 */
export async function prepareRoomBookingTx(
  tx: Tx,
  a: {
    /** 没带预约的只核对上钟方式，返回 null */
    bookingId: number | undefined;
    locked: Map<number, LockedRoomBooking>;
    visitId: number;
    tagCode: string;
    technicianId?: number;
    callType: CallType;
    canDispatch: boolean;
    actorId: number;
    at: Date;
    ip?: string;
  },
): Promise<{ bookingNo: string; bookingType: TechBookingType; autoArrived: boolean } | null> {
  if (a.bookingId === undefined) {
    assertRoomCallTypeAllowed({ callType: a.callType, technicianId: a.technicianId, booking: null, canDispatch: a.canDispatch });
    return null;
  }
  const b = a.locked.get(a.bookingId);
  if (!b) throw notFound('预约单不存在，请刷新后重试');
  if (b.kind !== 'technician') throw unprocessable('BOOKING_KIND', `预约 ${b.bookingNo} 不是技师预约`);
  const [dispatched] = await tx<{ sessionNo: string }[]>`
    SELECT session_no FROM technician_sessions WHERE booking_id = ${b.id} AND status IN ('waiting', 'serving', 'done') LIMIT 1`;
  if (dispatched) throw conflict('BOOKING_DISPATCHED', `预约 ${b.bookingNo} 已经派过钟（${dispatched.sessionNo}），不用再派`);
  assertRoomCallTypeAllowed({ callType: a.callType, technicianId: a.technicianId, booking: b, canDispatch: a.canDispatch });
  if (b.status === 'arrived') {
    if (b.arrivalVisitId === null || b.arrivalVisitId !== a.visitId) {
      throw conflict('BOOKING_VISIT_MISMATCH', `预约 ${b.bookingNo} 到店时登记的不是这张手牌，请刷新后再派`);
    }
    return { bookingNo: b.bookingNo, bookingType: b.bookingType, autoArrived: false };
  }
  if (b.status === 'confirmed') {
    if (b.stage !== null && b.stage !== 'ready') {
      throw conflict('BOOKING_STAGE_NOT_READY', `预约 ${b.bookingNo} 还${TECH_ORDER_STATUS_LABELS[b.stage]}，走完前面几步才能开单`);
    }
    await tx`
      UPDATE bookings
      SET status = 'arrived', arrived_by = ${a.actorId}, arrived_at = ${a.at}, arrival_visit_id = ${a.visitId},
          confirmed_by = coalesce(confirmed_by, ${a.actorId}), confirmed_at = coalesce(confirmed_at, ${a.at}), version = version + 1
      WHERE id = ${b.id} AND store_id = ${currentStoreId()}`;
    await writeAudit(tx, {
      staffId: a.actorId,
      action: 'booking_arrive',
      targetType: 'booking',
      targetId: b.id,
      detail: { bookingNo: b.bookingNo, tagCode: a.tagCode, via: 'room_register' },
      ip: a.ip,
      businessDate: b.businessDate,
    });
    return { bookingNo: b.bookingNo, bookingType: b.bookingType, autoArrived: true };
  }
  if (b.status === 'pending') throw conflict('BOOKING_STAGE_NOT_READY', `预约 ${b.bookingNo} 还没确认，确认后才能开单`);
  throw conflict('BOOKING_CLOSED', `预约 ${b.bookingNo} 已取消或已爽约，不能按预约开单`);
}

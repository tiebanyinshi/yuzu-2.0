// 前台派钟、挂技师项目、加钟与技师预约不重叠（v0.7.28，测试会话预检 ded1958 的 P2）。
//
// 预约新建、改时间时在「技师预约」这把咨询锁里核对技师没结束的钟单；这里反过来：建钟单、加钟前取同一把锁，
// 核对这位技师在这一钟计划的时段里有没有还占着时段的预约。两边串行，先提交的那边算数，后到的看得到、拒绝。
// 哪些预约占着技师的时段，只在 heldTechnicianBookings 写一处，约和派两边共用（店主 2027-01-02，JD7）：待确认、已确认的占着；
// 已到店的，客人还没离店、还没给他做过这一钟，照样占到约定结束——会员提早进店，一发牌预约就变「已到店」，
// 原来从那一刻起别人就能把他约好的技师约走、派走。这位客人自己约的不拦。
// 锁：技师队列锁（调用方已取）之后取这把咨询锁；预约新建、改时间只取这把锁、不取技师队列锁，不会互相等成环。已到店的只读来访与钟单，不多锁。

import { ACTIVE_BOOKING_STATUSES, DEFAULT_BOOKING_RULES, type BookingRules } from '@shared/bookings';
import { clockTextOf } from '@shared/business-date';
import { can } from '@shared/permissions';
import type { TechnicianBookingHint } from '@shared/technicians';
import type { Db, Fragment, Tx } from '../db';
import type { Actor } from '../lib/context';
import { conflict } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { settingRow } from '../lib/store-settings';
import { hidesGuestsWhenRefused, withoutBookedGuest } from './room-center-cards';

/**
 * 预约开始前锁技师多少毫秒（8.1.38，预约规则「技师预约开始前锁定技师」，默认 30 分钟）：预约占的时段从「开始 − 提前量」算起，
 * 这段等客人的时间里技师不会被当作空闲派给别人（店主 2026-11-25「扩钟预约状态漏洞」）。不 import bookings.ts（它 import 这里）
 */
export async function technicianHoldMs(db: Db): Promise<number> {
  const row = await settingRow<Partial<BookingRules>>(db, 'booking_rules');
  return (row?.value?.technicianHoldMinutes ?? DEFAULT_BOOKING_RULES.technicianHoldMinutes) * 60_000;
}

/** 技师预约全部串行的那把咨询锁（预约新建、改时间与建钟单、加钟共用） */
export const lockTechnicianBookings = (tx: Tx) => lockOpKey(tx, 'booking:technicians');

/**
 * 已到店的技师预约（a，到店手牌的来访是 arrival_visit_id）派过钟没有，没取消、没退的钟单才算：
 *   · 按这张预约派的；
 *   · 没带预约编号、同一来访里这位技师做了（或正在做）同一个项目的——约之前就做完的那一钟不算；不指定技师的，谁做的都算；
 *   · 到点改由别的技师做了同一个项目的（锁定期起才开始做）：客人分不了身，不再占着约的那位。早早另找人做过一钟、约的还没到点的，照样留着。
 */
const bookingServed = (db: Db, holdMs: number): Fragment => db`EXISTS (
  SELECT 1 FROM technician_sessions s WHERE s.visit_id = a.arrival_visit_id AND s.status IN ('waiting', 'serving', 'done')
    AND (s.booking_id = a.id
      OR (s.booking_id IS NULL AND s.item_id = a.item_id AND s.created_at >= a.created_at
          AND (a.technician_id IS NULL OR s.technician_id = a.technician_id
               OR coalesce(s.started_at, s.created_at) >= a.starts_at - ${`${holdMs} milliseconds`}::interval))))`;

/**
 * 占着技师时段的预约（接在 FROM 后面、起别名用）：待确认、已确认的；已到店、来访还没离店、还没派过钟的（arrived_visit 是他那一次来访）。
 * 过没过约定的结束时刻由用的地方按 ends_at 比
 */
export const heldTechnicianBookings = (db: Db, holdMs: number): Fragment => db`(
  SELECT id, booking_no, store_id, technician_id, member_id, guest_name, starts_at, ends_at, NULL::bigint AS arrived_visit
  FROM bookings WHERE kind = 'technician' AND status IN ${db(ACTIVE_BOOKING_STATUSES)}
  UNION ALL
  SELECT a.id, a.booking_no, a.store_id, a.technician_id, a.member_id, a.guest_name, a.starts_at, a.ends_at, a.arrival_visit_id
  FROM visits v JOIN bookings a ON a.arrival_visit_id = v.id
  WHERE v.status = 'open' AND a.kind = 'technician' AND a.status = 'arrived' AND NOT ${bookingServed(db, holdMs)}
)`;

/** 已到店的这张技师预约：'served' 派过钟了、'held' 还给他留着技师、'over' 客人离店了或过了约定的时间（取消时用，bookings.ts） */
export async function arrivedBookingState(db: Db, id: number, at: Date): Promise<'served' | 'held' | 'over'> {
  const [b] = await db<{ served: boolean; held: boolean }[]>`
    SELECT ${bookingServed(db, await technicianHoldMs(db))} AS served, (v.status = 'open' AND a.ends_at > ${at}) AS held
    FROM bookings a JOIN visits v ON v.id = a.arrival_visit_id WHERE a.id = ${id}`;
  return b?.served ? 'served' : b?.held ? 'held' : 'over';
}

/** 这一钟：计划的时段 [from, to)，是哪次来访、哪位会员（散客为 null）的 */
interface ClockSpan {
  from: number;
  to: number;
  visitId: number;
  memberId: number | null;
}

/** 这张预约（alias）是不是这位客人自己的：他是会员、约的就是他；或者到店挂的就是他这张手牌（电话、散客的预约只认得出这个） */
const ownBooking = (tx: Tx, alias: 'b' | 'o', a: ClockSpan): Fragment =>
  tx`(${tx(alias)}.member_id IS NOT NULL AND ${tx(alias)}.member_id IS NOT DISTINCT FROM ${a.memberId} OR ${tx(alias)}.arrived_visit IS NOT DISTINCT FROM ${a.visitId})`;

/**
 * 别人的预约（b）挡不挡这一钟：拒绝、轮钟算「该派给谁」共用一个条件，叫人派给他又拒绝的事不会有。
 * 客人自己也约了这位技师、约的不比那位晚、还没做的，已经到店的那位不挡他：一报多（一位技师同一时段约几位）、前后脚约的都到店了，
 * 一位一位照派，不然谁都派不出去。还没到店的照旧挡
 */
const blocksClock = (tx: Tx, a: ClockSpan, holdMs: number): Fragment => tx`(
  b.starts_at < ${new Date(a.to + holdMs)} AND b.ends_at > ${new Date(a.from)} AND NOT ${ownBooking(tx, 'b', a)}
  AND NOT (b.arrived_visit IS NOT NULL AND EXISTS (
    SELECT 1 FROM ${heldTechnicianBookings(tx, holdMs)} o
    WHERE o.technician_id = b.technician_id AND o.starts_at <= b.starts_at AND o.ends_at > ${new Date(a.from)} AND ${ownBooking(tx, 'o', a)})))`;

/**
 * 这位技师在 [from, to) 里有还占着时段的预约就拒绝（TECHNICIAN_BOOKED），这位客人自己约的不算冲突。
 * 约的客人已经在店的，写他的手牌与约的几点（不叫人去点到店）；他不做了的，在「技师预约」里取消就放开。
 * 康美部没有「预约技师」的、包房终端与对客按摩屏：照样拦、照样写几点到几点，不写预约的单号、称呼与手牌，也不带 details（RF158，待确认）
 */
export async function assertTechnicianNotBooked(tx: Tx, a: ClockSpan & { technicianId: number; techLabel: string; timeZone: string; actor: Actor }): Promise<void> {
  if (a.to <= a.from) return;
  await lockTechnicianBookings(tx);
  const hold = await technicianHoldMs(tx);
  const [b] = await tx<{ bookingNo: string; startsAt: Date; endsAt: Date; who: string; arrivedTag: string | null }[]>`
    SELECT b.booking_no, b.starts_at, b.ends_at, coalesce(m.name, nullif(b.guest_name, ''), '客人') AS who, h.code AS arrived_tag
    FROM ${heldTechnicianBookings(tx, hold)} b LEFT JOIN members m ON m.id = b.member_id
    LEFT JOIN visits av ON av.id = b.arrived_visit LEFT JOIN hand_tags h ON h.id = av.tag_id
    WHERE b.technician_id = ${a.technicianId} AND ${blocksClock(tx, a, hold)}
    ORDER BY b.starts_at LIMIT 1`;
  if (!b) return;
  const hide = hidesGuestsWhenRefused(a.actor) && !can(a.actor, 'booking.technician');
  const from = clockTextOf(b.startsAt, a.timeZone);
  const text =
    `${a.techLabel} ${from}–${clockTextOf(b.endsAt, a.timeZone)} 有预约（${b.bookingNo}，${b.who}），这一钟会和预约冲突：` +
    (b.arrivedTag
      ? `这位客人已经在店（手牌 ${b.arrivedTag}），约的是 ${from}，请换一位技师或等他做完；他不做了的，请前台在「技师预约」里取消这张预约`
      : '是预约的客人到了，请先在「预约」里点到店；否则请换一位技师或等预约之后') +
    (hold > 0 ? `（预约开始前 ${hold / 60_000} 分钟起技师就锁给预约的客人）` : '');
  throw hide ? conflict('TECHNICIAN_BOOKED', withoutBookedGuest(text)) : conflict('TECHNICIAN_BOOKED', text, { bookingNo: b.bookingNo });
}

/**
 * 这几位技师里，在 [from, to) 有还占着时段的预约的（8.1.37：轮钟「该派给谁」先把他们排除——真派给他会被上面拒绝，
 * 不排除的话排在他后面的人都得写原因跳过他，还给他记一条跳过）。只读，不取锁（调用方派钟时会取）
 */
export async function bookedTechnicianIds(tx: Tx, a: ClockSpan & { technicianIds: number[] }): Promise<Set<number>> {
  if (a.technicianIds.length === 0 || a.to <= a.from) return new Set();
  const hold = await technicianHoldMs(tx);
  const rows = await tx<{ technicianId: number }[]>`
    SELECT DISTINCT b.technician_id FROM ${heldTechnicianBookings(tx, hold)} b
    WHERE b.technician_id IN ${tx(a.technicianIds)} AND ${blocksClock(tx, a, hold)}`;
  return new Set(rows.map((r) => Number(r.technicianId)));
}

/**
 * 这位客人自己约了这位技师、这一段里还没做（bookedTechnicianIds 不算他自己约的）：'arrived' 已到店、'booked' 还没报到、没约为 null。
 * 轮钟核对时写明该怎么办，见 clockroom.ts
 */
export async function bookedByGuest(tx: Tx, a: ClockSpan & { technicianId: number }): Promise<'arrived' | 'booked' | null> {
  if (a.to <= a.from) return null;
  const hold = await technicianHoldMs(tx);
  const [b] = await tx<{ arrived: boolean }[]>`
    SELECT b.arrived_visit IS NOT NULL AS arrived FROM ${heldTechnicianBookings(tx, hold)} b
    WHERE b.technician_id = ${a.technicianId} AND ${ownBooking(tx, 'b', a)}
      AND b.starts_at < ${new Date(a.to + hold)} AND b.ends_at > ${new Date(a.from)} ORDER BY b.starts_at LIMIT 1`;
  return b ? (b.arrived ? 'arrived' : 'booked') : null;
}

/**
 * 每位技师今天接下来的预约（8.1.38：前台选技师、钟房派钟的格子上写「几点有预约」，锁定期内写「已锁给预约」）。
 * 只看还占着时段、还没结束的；只读、不取锁
 */
export async function upcomingTechnicianBookings(db: Db, at: Date, withinMs = 24 * 3600_000): Promise<Map<number, TechnicianBookingHint>> {
  const hold = await technicianHoldMs(db);
  const rows = await db<{ technicianId: number; startsAt: Date }[]>`
    SELECT DISTINCT ON (b.technician_id) b.technician_id, b.starts_at FROM ${heldTechnicianBookings(db, hold)} b
    WHERE b.technician_id IS NOT NULL
      AND b.ends_at > ${at} AND b.starts_at < ${new Date(at.getTime() + withinMs)}
    ORDER BY b.technician_id, b.starts_at`;
  return new Map(
    rows.map((r) => {
      const from = new Date(r.startsAt).getTime() - hold;
      return [Number(r.technicianId), { startsAt: new Date(r.startsAt).toISOString(), locked: from <= at.getTime(), lockFrom: new Date(from).toISOString() }];
    }),
  );
}

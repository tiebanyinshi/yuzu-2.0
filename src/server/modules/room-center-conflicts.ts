/**
 * CRM 房态流程优化 P02 需求 6（店主 2026-12-08，docs/CRM_ROOM_FLOW.md 第 6 节）：重房检查——同一间房、同一个时段不能有两张有效的单。
 * 开单（登记、项目安排一次出单）、换房（整间、只换一位）、续钟时按「房间 + 时间区间」查：
 *   · 有人用着的（登记了的客人、钟房派进来的钟）：除了同房加人，都拒绝（ROOM_IN_USE，原来就拦，这里补上单号、客人、时段）；
 *   · 今天还没到店的预约（待确认、已确认）和这一单的时段重叠：拒绝（ROOM_BOOKED）——是预约的客人到了，先在「预约」里点到店。
 * 拒绝时写出冲突的单号、客人、时段，details.conflicts 给页面的「查看冲突订单」。大厅类（休息大厅的床位）照旧不查预约。
 */
import type { Db, Tx } from '../db';
import { clockIn } from '../lib/dates';
import { conflict } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { guestName, type RoomFacts } from './room-center-core';
import { plannedEndMs } from '@shared/clockroom';

/** 一张冲突的单：在用的客人（钟单号，候排的是登记号）或预约（预约号） */
export interface RoomConflict {
  kind: 'guest' | 'booking';
  spaceId: number;
  room: string;
  no: string;
  guest: string;
  from: string;
  /** 计划什么时候结束；还没开始计时的为 null（写「未定」） */
  to: string | null;
}

const ms = (v: string | Date) => new Date(v).getTime();
const iso = (v: number) => new Date(v).toISOString();

/** 这间房里在用的客人，一位一条：单号、客人、从登记（派钟）起到计划下钟 */
export function guestConflicts(x: { room: RoomFacts; label: string }): RoomConflict[] {
  return x.room.guests.map((g) => {
    const first = g.sessions[0];
    const from = g.registration ? ms(g.registration.openedAt) : Math.min(...g.sessions.map((s) => ms(s.createdAt)));
    const live = g.sessions.filter((s) => s.status !== 'done');
    // 包房终端暂停计时（迁移 990）：计划下钟顺延暂停的时长
    const ends = live.map((s) => plannedEndMs(s, Date.now()));
    const to = live.length === 0 ? null : ends.some((e) => e === null) ? null : Math.max(...(ends as number[]));
    const name = guestName(g.visit);
    return {
      kind: 'guest' as const,
      spaceId: Number(x.room.space.id),
      room: x.label,
      no: first?.sessionNo ?? `登记 ${g.registration?.id ?? ''}`.trim(),
      guest: name.startsWith('手牌') ? name : `${name}（手牌 ${g.visit.tagCode}）`,
      from: iso(from),
      to: to === null ? null : iso(to),
    };
  });
}

/** 这间房 [from, to) 里重叠的预约（今天还没到店的：待确认、已确认） */
export async function bookingConflicts(db: Db | Tx, x: { room: RoomFacts; label: string }, from: Date, to: Date): Promise<RoomConflict[]> {
  const rows = await db<{ bookingNo: string; guestName: string; memberName: string | null; startsAt: Date; endsAt: Date }[]>`
    SELECT b.booking_no, b.guest_name, m.name AS member_name, b.starts_at, b.ends_at
    FROM bookings b LEFT JOIN members m ON m.id = b.member_id
    WHERE b.space_id = ${Number(x.room.space.id)} AND b.kind = 'space' AND b.status IN ('pending', 'confirmed') AND b.store_id = ${currentStoreId()}
      AND b.starts_at < ${to} AND b.ends_at > ${from}
    ORDER BY b.starts_at, b.id`;
  return rows.map((b) => ({
    kind: 'booking' as const,
    spaceId: Number(x.room.space.id),
    room: x.label,
    no: b.bookingNo,
    guest: b.memberName ?? (b.guestName || '预约的客人'),
    from: iso(ms(b.startsAt)),
    to: iso(ms(b.endsAt)),
  }));
}

/** 一张冲突的单写成一句：单号（客人，HH:MM–HH:MM） */
export function conflictText(c: RoomConflict, timeZone: string): string {
  return `${c.no}（${c.guest}，${clockIn(timeZone, new Date(c.from))}–${c.to ? clockIn(timeZone, new Date(c.to)) : '未定'}）`;
}

/**
 * 预约重叠就拒绝（ROOM_BOOKED）：这一单从 from 起做 minutes 分钟。大厅类（休息大厅的床位）照旧不查。
 * 有人用着的另由 assertOpenable 拦（ROOM_IN_USE，同房加人除外）
 */
export async function assertNoBookingClash(db: Db | Tx, x: { room: RoomFacts; label: string; kind: string }, from: Date, minutes: number, timeZone: string) {
  if (x.kind === 'hall') return;
  const list = await bookingConflicts(db, x, from, new Date(from.getTime() + Math.max(1, minutes) * 60_000));
  if (list.length === 0) return;
  throw conflict('ROOM_BOOKED', `${x.label} 这个时段已有预约 ${conflictText(list[0]!, timeZone)}，不能再排：是预约的客人到了，请先在「预约」里点到店；不是的请换一间`, { conflicts: list });
}

/** 这几张钟从现在起还要占房多久（分钟）：在钟上的按计划下钟，还没上的按钟长；一张都没有的按 60 分钟算 */
export function remainingMinutes(sessions: { status: string; startedAt: string | null; minutes: number; pausedAt?: string | null; pausedSeconds?: number | null }[], at: Date): number {
  const live = sessions.filter((s) => s.status !== 'done');
  if (live.length === 0) return 60;
  return Math.max(1, ...live.map((s) => (s.startedAt ? Math.ceil((plannedEndMs(s, at.getTime())! - at.getTime()) / 60_000) : s.minutes)));
}

/**
 * CRM 房态 P02 需求 9（店主 2026-12-08）：点钟（指定技师）只能派给当班、空闲的技师——没上牌、暂离、休假、停牌、在钟上、派了还没到的拒绝，
 * 提示重新选择（后台「房态中心规则」能关，关了照旧：在钟上的能点、等下钟）。括单（技师自己约的客人）不在这里拦。
 * 在挂账派钟（postChargesTx）之后查：那时技师队列锁在手里，别的终端同时派给他的看得到；这一单自己的钟单不算
 */
export async function assertDesignatedIdle(tx: Tx, a: { technicianId: number; sessionId: number; today: string }) {
  const [t] = await tx<{ techNo: string; name: string; state: string | null; suspended: boolean; busy: string | null }[]>`
    SELECT t.tech_no, t.name, CASE WHEN st.business_date = ${a.today} THEN st.state END AS state, t.suspended_at IS NOT NULL AS suspended,
           (SELECT s.status FROM technician_sessions s WHERE s.technician_id = t.id AND s.status IN ('waiting', 'serving') AND s.id <> ${a.sessionId}
            ORDER BY s.status = 'serving' DESC LIMIT 1) AS busy
    FROM technicians t LEFT JOIN technician_status st ON st.technician_id = t.id
    WHERE t.id = ${a.technicianId}`;
  if (!t) return;
  const why = t.suspended
    ? '停牌中'
    : t.state !== 'on'
      ? t.state === 'rest'
        ? '暂离'
        : t.state === 'leave'
          ? '休假'
          : '还没上牌'
      : t.busy === 'serving'
        ? '在钟上'
        : t.busy === 'waiting'
          ? '派了钟还没上'
          : null;
  if (why) throw conflict('TECHNICIAN_NOT_IDLE', `${t.techNo} 号 ${t.name}现在${why}，不是当班空闲：点钟只能选当班、空闲的技师，请重新选择（或按轮钟排）`);
}

// 钟房（S6 第二步，v0.7.1）：技师上牌与轮钟队列、派钟、上钟 / 下钟计时、加钟、退钟与取消、钟房日志。
//
// 钱只在账单明细里：派钟、加钟都走前台挂账（frontdesk/bills.ts 的 postCharges，同一个事务里建钟单），退钟、取消作废明细。
// 钟单（technician_sessions）只记钟数、计划时长与状态；技师在钟上还是空闲由钟单推出来，客人离店后他的钟单不再占着他。
//
// 并发：所有改排位的操作先拿同一把「技师队列」咨询锁，再锁钟单与技师状态行；挂账、作废时排在「来访 → 账单 → 明细」之后
// （前台的加锁顺序：手牌 → 同行组 → 来访 → 账单 → 钟单与技师状态 → 会员），不会反向加锁。
// 服务的房间（v0.7.16 房态图）：派钟在技师队列之后、建钟单之前给房间（空间台账的一行）加共享锁；换房间只锁钟单一行、再给房间加共享锁。
// 空间台账停用空间、改业态时锁空间一行（排他）再查里面还没结束的钟单，不锁钟单，不会反向加锁。

import { isLobbyBusinessType } from '@shared/room-center';
import { z } from 'zod';
import { CALL_TYPES, canServe, gradeLabel, technicianText, tierFor, type CallType, type Technician, type TechnicianBookingHint } from '@shared/technicians';
import { PRICE_TIER_LABELS, type PriceTier } from '@shared/catalog';
import { normalizeTagCode, TAG_CODE_PATTERN, ZONE_LABELS } from '@shared/frontdesk';
import { DEFAULT_CLOCKROOM_RULES, type BoardSession, type BoardTechnician, type ClockEventKind, type ClockroomBoard, type ClockroomRules, type PendingLine, type TechState } from '@shared/clockroom';
import type { ClockSpace } from '@shared/floormap';
import { isTechnicianBusinessType, spaceLabel, TECHNICIAN_BUSINESS_TYPES } from '@shared/spaces';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps, OpContext } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { parse, positiveCents } from '../lib/validate';
import { assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, nextDocNo, runIdempotent, saveKey, setTxTimeouts } from './frontdesk/common';
import { loadPricedItems } from './pricing';
import { loadTechnicianKinds, loadTechnicianRules, loadTechnicians } from './technicians';
import { announcerClaim, recentCalls, recordCall, spokenRoom } from './clock-calls';
import { approvedLeavesOn, groupNames, scheduleOn, type ApprovedLeave } from './technician-day';
import { assertTechnicianNotBooked, bookedTechnicianIds, upcomingTechnicianBookings } from './booking-guard';
import { locateSession, locateSessionEnd, locateSignIn, locateSignOut } from './locations';
import { settingRow } from '../lib/store-settings';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { assertSpaceNotInMaintenance } from './room-state';
import { applyItemChange, assertCanVoidSession } from './clockroom-change';
import { logRoomEvent } from './room-center-core';

export async function loadClockroomRules(db: Db): Promise<ClockroomRules> {
  const row = await settingRow<Partial<ClockroomRules>>(db, 'clockroom_rules');
  return { ...DEFAULT_CLOCKROOM_RULES, ...row?.value };
}

/** 改排位、派钟、上下钟都先拿这把锁：轮钟队列是全店共用的，按先后串行 */
// 轮牌按门店各一条队列（8.0.22）：本店照旧用原来的键
export const lockQueue = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext(${currentStoreId() === DEFAULT_STORE_ID ? 'technician_queue' : `technician_queue:${currentStoreId()}`}))`;

export interface Status {
  state: TechState;
  queueKey: Date | null;
  rejectStreak: number;
  /** 今天在已批准的休假里（8.1.15）：state 一定是 leave */
  approvedLeave?: ApprovedLeave;
}

/**
 * 当天记下的上牌状态（不看休假单）；换了营业日没有重新上牌的按「未上牌」。
 * 只读当前门店的技师（8.1.37）：上牌状态表每位技师一行、不带门店，不按技师的门店筛的话，第二家店的排位会把别店在岗的人也排进来
 * ——排位号、叫号念的号偏大，轮钟「该派给谁」还会撞上查不到的技师。停用的技师也不进排位（停用时会改成未上牌，这里兜底）。
 */
async function recordedStatusMap(db: Db, today: string): Promise<Map<number, Status>> {
  const rows = await db<{ technicianId: number; businessDate: string; state: TechState; queueKey: string; rejectStreak: number }[]>`
    SELECT ts.technician_id, ts.business_date::text AS business_date, ts.state, ts.queue_key, ts.reject_streak
    FROM technician_status ts JOIN technicians t ON t.id = ts.technician_id
    WHERE t.store_id = ${currentStoreId()} AND t.active`;
  return new Map(
    rows.map((r) => [
      r.technicianId,
      r.businessDate === today ? { state: r.state, queueKey: new Date(r.queueKey), rejectStreak: r.rejectStreak } : { state: 'off' as const, queueKey: null, rejectStreak: 0 },
    ]),
  );
}

/**
 * 今天的上牌状态。已批准的休假含今天的（8.1.15，技师管理的休假单），不管当天记的是什么都按休假：
 * 不进排位、不能派钟、「全部上牌」跳过；排位、派钟、看板都走这里，所以休假从今天开始的不用谁去点
 */
export async function statusMap(db: Db, today: string): Promise<Map<number, Status>> {
  const map = await recordedStatusMap(db, today);
  for (const leave of await approvedLeavesOn(db, today)) {
    map.set(leave.technicianId, { ...(map.get(leave.technicianId) ?? offStatus), state: 'leave', approvedLeave: leave });
  }
  return map;
}

export const offStatus: Status = { state: 'off', queueKey: null, rejectStreak: 0 };

export async function writeStatus(tx: Tx, technicianId: number, today: string, s: Status, staffId: number, at: Date) {
  await tx`
    INSERT INTO technician_status (technician_id, business_date, state, queue_key, reject_streak, updated_at, updated_by)
    VALUES (${technicianId}, ${today}, ${s.state}, ${s.queueKey ?? at}, ${s.rejectStreak}, ${at}, ${staffId})
    ON CONFLICT (technician_id) DO UPDATE SET business_date = EXCLUDED.business_date, state = EXCLUDED.state, queue_key = EXCLUDED.queue_key,
      reject_streak = EXCLUDED.reject_streak, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`;
}

export async function logEvent(
  tx: Tx,
  e: { technicianId: number | null; sessionId?: number | null; kind: ClockEventKind; detail?: Record<string, unknown>; staffId: number; businessDate: string; at: Date },
) {
  await tx`
    INSERT INTO technician_events (technician_id, session_id, kind, detail, business_date, staff_id, created_at)
    VALUES (${e.technicianId}, ${e.sessionId ?? null}, ${e.kind}, ${tx.json((e.detail ?? {}) as never)}, ${e.businessDate}, ${e.staffId}, ${e.at})`;
}

/** 在钟上或已派了钟（客人还在店）的钟单：技师编号 → 钟单 */
async function activeSessions(db: Db) {
  return db<{ id: number; technicianId: number; status: 'waiting' | 'serving'; callType: CallType; visitId: number }[]>`
    SELECT s.id, s.technician_id, s.status, s.call_type, s.visit_id
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.status IN ('waiting', 'serving') AND v.status = 'open' AND v.store_id = ${currentStoreId()}
    ORDER BY s.id`;
}

/**
 * 前台选技师用的排位快照（8.1.37）：每位技师今天的上牌状态、是不是在钟上或派了没上、在轮钟队列里排第几。
 * 只读、不取锁——真正挂账时按排位再核对一次
 */
export async function queueSnapshot(db: Db, today: string, at = new Date()): Promise<Map<number, { state: TechState; busy: boolean; position: number | null; booking: TechnicianBookingHint | null }>> {
  const statuses = await statusMap(db, today);
  const busy = new Set((await activeSessions(db)).map((s) => s.technicianId));
  const positions = queuePositions(statuses, await loadTechnicians(db));
  const bookings = await upcomingTechnicianBookings(db, at);
  const out = new Map<number, { state: TechState; busy: boolean; position: number | null; booking: TechnicianBookingHint | null }>();
  for (const [id, st] of statuses) out.set(id, { state: st.state, busy: busy.has(id), position: st.state === 'on' ? (positions.get(id) ?? null) : null, booking: bookings.get(id) ?? null });
  for (const id of busy) if (!out.has(id)) out.set(id, { state: 'off', busy: true, position: null, booking: bookings.get(id) ?? null });
  for (const [id, b] of bookings) if (!out.has(id)) out.set(id, { state: 'off', busy: false, position: null, booking: b });
  return out;
}

/** 在岗技师按排位排好：queue_key 越早越靠前，同一时刻按技师编号 */
function queueOrder(statuses: Map<number, Status>) {
  return [...statuses]
    .filter(([, s]) => s.state === 'on' && s.queueKey)
    .sort(([a, x], [b, y]) => x.queueKey!.getTime() - y.queueKey!.getTime() || a - b)
    .map(([id]) => id);
}

/**
 * 按工种分开的排位（8.1.38，店主 2026-11-25「排位按 SPA、中医等工种分开陈列，各队列互不干扰」）：
 * 工种就是技师档案里的「类型」（technicians.kind）；同一工种的在岗技师排一队，排第几只在本工种里数，轮钟「该派给谁」也只看同工种的。
 * 没填类型的技师算一队（不分工种的店与以前一样只有一队）
 */
export const queueKindOf = (techs: Map<number, Pick<Technician, 'kind'>>, id: number) => techs.get(id)?.kind.trim() ?? '';
export function queueOrderOfKind(statuses: Map<number, Status>, techs: Map<number, Pick<Technician, 'kind'>>, kind: string) {
  return queueOrder(statuses).filter((id) => queueKindOf(techs, id) === kind);
}
/** 每位在岗技师在本工种队列里排第几 */
function queuePositions(statuses: Map<number, Status>, techs: Map<number, Pick<Technician, 'kind'>>): Map<number, number> {
  const out = new Map<number, number>();
  const seen = new Map<string, number>();
  for (const id of queueOrder(statuses)) {
    const k = queueKindOf(techs, id);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.set(id, n);
  }
  return out;
}

// ───────────────────────── 挂账时建钟单（frontdesk/bills.ts 调用） ─────────────────────────

export interface SessionPostOptions {
  /** 加钟：明细挂到这张上钟中的钟单 */
  extendId?: number;
  /** 加钟时另选一个项目（房态中心加钟＝再选一个项目，店主 2026-11-23，PC27）：项目可以与钟单的不同，计划时长按新项目的时长累加 */
  extendAnyItem?: boolean;
  /**
   * 钟房派钟：立即上钟；轮钟不派给第一位时的原因；服务的房间（v0.7.16，可不选）；
   * 预约到店派钟（8.0.8，A04）记预约编号；assign 为给前台已点、交给钟房派钟的明细补派（8.0.8，A01：不另挂一笔）；
   * fixedTier：补派、转钟时价格档已经定了（不改金额），轮钟「该派给谁」只算这一档能做的技师；
   * excludeId：转钟时原技师（刚按退钟回到原位）不算在轮钟「该派给谁」里，与转钟对话框一致（Codex 审查 9470097）
   */
  dispatch?: {
    startNow: boolean;
    skipReason?: string;
    spaceId?: number;
    bookingId?: number;
    assign?: boolean;
    fixedTier?: PriceTier;
    excludeId?: number;
    /** 计划时长（分钟）照给的算，不按项目 × 钟数：转钟时原钟单挂了不同项目（房态中心加钟另选项目，PC27），照原来各项目的时长合计 */
    minutes?: number;
    /** 8.2.37 第五项：要技师到房核对手牌才开始计时——钟单先是待上钟，不立即上钟（startNow 不管用） */
    tagCheck?: boolean;
  };
  /** 按实际时间补录的纸质单：钟单直接记为已下钟，不动排位 */
  backfill?: boolean;
  /** 换项目（8.2.2，clockroom-change.ts）：同一位技师的这张钟单改成新挂的项目（原来的明细已作废），不另建钟单、不动排位 */
  changeId?: number;
}

export interface SessionLine {
  itemId: number;
  quantity: number;
  technicianId: number;
  callType: CallType;
}

interface ServiceSpace {
  id: number;
  code: string;
  displayName: string;
}

/**
 * 服务的房间（v0.7.16）：空间台账里在用、可售的技师服务类空间。加共享锁：与空间台账停用空间、改业态（排他锁）串行，
 * 停用时就看得到刚派进这间的钟单。房间满了不拦（容量只是参考，待确认），选房间时页面上显示占用。
 */
export async function lockServiceSpace(tx: Tx, spaceId: number): Promise<ServiceSpace> {
  const [sp] = await tx<(ServiceSpace & { businessType: string; active: boolean; sellable: boolean })[]>`
    SELECT id, coalesce(bed_no, code) AS code, display_name, business_type, active, sellable FROM spaces WHERE id = ${spaceId} AND store_id = ${currentStoreId()} FOR SHARE`;
  if (!sp) throw notFound('房间不存在，请刷新后重新选择');
  const name = spaceLabel(sp.code, sp.displayName);
  if (!sp.active) throw conflict('SPACE_INACTIVE', `房间 ${name} 已停用，请换一间`);
  // 休息大厅的床位也能派钟（福田店 FT-16：大厅开单选床位）
  if (!isTechnicianBusinessType(sp.businessType) && !isLobbyBusinessType(sp.businessType)) {
    throw unprocessable('SPACE_NOT_SERVICE', `${name} 是「${sp.businessType}」，不是技师服务的房间（${TECHNICIAN_BUSINESS_TYPES.join('、')}），请换一间`);
  }
  if (!sp.sellable) throw conflict('SPACE_NOT_SELLABLE', `房间 ${name} 在空间台账里不可售，请换一间`);
  // 房态中心（8.1.15）：维修中的房间不能派钟、不能换进来（设维修时锁空间一行，与这里的共享锁排队）
  await assertSpaceNotInMaintenance(tx, sp.id, `房间 ${name}`);
  return { id: sp.id, code: sp.code, displayName: sp.displayName };
}

/**
 * 预约到店派钟（8.0.8，A04）：只读核对（不锁预约单，不会与预约的改动反向加锁）——技师预约、已点到店、到店登记的是这位客人；
 * 已经有一张没取消的钟单的提示已派。并发时靠钟单上预约编号的部分唯一索引兜底（insertSession）
 */
async function assertBookingDispatchable(tx: Tx, bookingId: number, visitId: number) {
  const [b] = await tx<{ bookingNo: string; kind: string; status: string; arrivalVisitId: number | null }[]>`
    SELECT booking_no, kind, status, arrival_visit_id FROM bookings WHERE id = ${bookingId}`;
  if (!b) throw notFound('预约单不存在');
  if (b.kind !== 'technician') throw unprocessable('BOOKING_KIND', `预约 ${b.bookingNo} 不是技师预约`);
  if (b.status !== 'arrived') throw conflict('BOOKING_NOT_ARRIVED', `预约 ${b.bookingNo} 还没点到店，请先在预约里点到店`);
  if (b.arrivalVisitId === null || Number(b.arrivalVisitId) !== visitId) {
    throw conflict('BOOKING_VISIT_MISMATCH', `预约 ${b.bookingNo} 到店时登记的不是这张手牌，请刷新后再派`);
  }
  const [s] = await tx<{ sessionNo: string }[]>`
    SELECT session_no FROM technician_sessions WHERE booking_id = ${bookingId} AND status IN ('waiting', 'serving', 'done') LIMIT 1`;
  if (s) throw conflict('BOOKING_DISPATCHED', `预约 ${b.bookingNo} 已经派过钟（${s.sessionNo}），不用再派`);
}

/** 建钟单：同一张预约并发派两次时，后到的撞上部分唯一索引，按「已派过」拒绝（整笔回滚） */
async function insertSession<T>(_tx: Tx, bookingId: number | null, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (bookingId !== null && isUniqueViolation(e, 'technician_sessions_booking_uq')) throw conflict('BOOKING_DISPATCHED', '这张预约刚刚已经派过钟了，请刷新');
    throw e;
  }
}

/** 这位客人是会员时的会员（核对预约冲突时，这位会员自己约的不算） */
async function visitMember(tx: Tx, visitId: number): Promise<number | null> {
  const [v] = await tx<{ memberId: number | null }[]>`SELECT member_id FROM visits WHERE id = ${visitId}`;
  return v?.memberId === null || v?.memberId === undefined ? null : Number(v.memberId);
}

/**
 * 在挂账的事务里为每条技师明细建钟单（或加到正在上钟的钟单），返回各条明细的钟单编号。
 * 调用前已锁好来访与账单；这里再拿技师队列锁。
 */
export async function attachSessions(
  tx: Tx,
  deps: Deps,
  args: { visitId: number; tagCode: string; lines: SessionLine[]; date: string; at: Date; actor: Actor; options?: SessionPostOptions },
): Promise<number[]> {
  if (args.lines.length === 0) return [];
  const { at, actor, date, options = {} } = args;
  await lockQueue(tx);
  const space = options.dispatch?.spaceId !== undefined && options.extendId === undefined && !options.backfill ? await lockServiceSpace(tx, options.dispatch.spaceId) : null;
  if (space) {
    // 8.1.37：在房态中心登记了房间的客人，派钟只能派进登记的那间（换房到房态中心「换房」），不然客人会同时出现在两间房
    const [reg] = await tx<{ spaceId: number; code: string; displayName: string }[]>`
      SELECT r.space_id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id
      WHERE r.visit_id = ${args.visitId} AND r.status = 'open'`;
    if (reg && Number(reg.spaceId) !== space.id) {
      throw conflict('SESSION_REGISTERED', `这位客人在房态中心登记在 ${spaceLabel(reg.code, reg.displayName)}，钟要派进这间房；换房请到房态中心点「换房」`);
    }
  }
  const rules = await loadClockroomRules(tx);
  const today = await businessDate(tx, deps, at);
  const durations = new Map(
    (
      await tx<{ id: number; durationMinutes: number | null; name: string }[]>`
      SELECT id, duration_minutes, name FROM service_items WHERE id IN ${tx([...new Set(args.lines.map((l) => l.itemId))])}`
    ).map((r) => [r.id, r]),
  );
  const perClock = (itemId: number) => durations.get(itemId)?.durationMinutes ?? rules.defaultMinutes;
  const ids: number[] = [];
  if (options.changeId !== undefined) return applyItemChange(tx, { sessionId: options.changeId, visitId: args.visitId, lines: args.lines, perClock, actor, today, at });

  if (options.extendId !== undefined) {
    const [s] = await tx<{ id: number; sessionNo: string; technicianId: number; visitId: number; itemId: number; status: string }[]>`
      SELECT id, session_no, technician_id, visit_id, item_id, status FROM technician_sessions WHERE id = ${options.extendId} FOR UPDATE`;
    if (!s) throw notFound('钟单不存在');
    for (const l of args.lines) {
      if (s.status !== 'serving') throw conflict('SESSION_NOT_SERVING', `钟单 ${s.sessionNo} 不在上钟中，不能加钟`);
      if (s.visitId !== args.visitId || s.technicianId !== l.technicianId || (!options.extendAnyItem && s.itemId !== l.itemId)) {
        throw conflict('SESSION_MISMATCH', '加钟的技师、项目或客人与钟单不一致，请刷新后重试');
      }
      // 加的这段时间不能和这位技师的预约重叠（测试会话 ded1958 的 P2）
      const [cur] = await tx<{ endsAt: Date }[]>`
        SELECT coalesce(started_at, ${at}) + make_interval(mins => minutes) AS ends_at FROM technician_sessions WHERE id = ${s.id}`;
      const from = new Date(cur!.endsAt).getTime();
      const t = (await loadTechnicians(tx, [s.technicianId])).get(s.technicianId);
      await assertTechnicianNotBooked(tx, {
        technicianId: s.technicianId,
        techLabel: t ? `${t.techNo} 号 ${t.name}` : '这位技师',
        from,
        to: from + perClock(l.itemId) * l.quantity * 60_000,
        memberId: await visitMember(tx, args.visitId),
        timeZone: deps.config.timezone,
      });
      await tx`UPDATE technician_sessions SET clocks = clocks + ${l.quantity}, minutes = minutes + ${perClock(l.itemId) * l.quantity} WHERE id = ${s.id}`;
      await logEvent(tx, { technicianId: s.technicianId, sessionId: s.id, kind: 'extend', detail: { clocks: l.quantity, callType: l.callType }, staffId: actor.id, businessDate: today, at });
      ids.push(s.id);
    }
    return ids;
  }

  const statuses = await statusMap(tx, today);
  const active = await activeSessions(tx);
  const busyIds = new Set(active.map((s) => s.technicianId));
  const techs = await loadTechnicians(tx);
  for (const l of args.lines) {
    const t = techs.get(l.technicianId)!;
    const status = statuses.get(t.id) ?? offStatus;
    const minutes = options.dispatch?.minutes ?? perClock(l.itemId) * l.quantity;
    const item = durations.get(l.itemId)!;

    if (options.backfill) {
      // 补录的纸质单：服务早已做完，直接记为已下钟，不动排位
      const sessionNo = await nextDocNo(tx, 'technician_session', 'ZD', date);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO technician_sessions (session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, business_date,
                                         created_by, created_at, started_by, started_at, ended_by, ended_at)
        VALUES (${sessionNo}, ${t.id}, ${args.visitId}, ${l.itemId}, ${l.callType}, ${l.quantity}, ${minutes}, 'done', ${date},
                ${actor.id}, ${at}, ${actor.id}, ${at}, ${actor.id}, ${new Date(Math.min(at.getTime() + minutes * 60_000, Date.now()))})
        RETURNING id`;
      await logEvent(tx, {
        technicianId: t.id,
        sessionId: row!.id,
        kind: 'dispatch',
        detail: { item: item.name, clocks: l.quantity, callType: l.callType, tag: args.tagCode, backfill: true },
        staffId: actor.id,
        businessDate: today,
        at: new Date(),
      });
      ids.push(row!.id);
      continue;
    }

    // 停牌、休假（8.0.8，B01）：前台挂账选技师、钟房派钟都不能选
    if (t.suspendedAt) throw unprocessable('TECHNICIAN_SUSPENDED', `${t.techNo} 号 ${t.name}停牌中（${t.suspendedReason ?? ''}），复牌后才能派钟`);
    if (status.state === 'leave') throw unprocessable('TECHNICIAN_ON_LEAVE', `${t.techNo} 号 ${t.name}今天休假，请换一位技师`);
    // 叫号时念的排位号（8.1.15）：派钟之前在轮钟队列里排第几
    const calledPosition = status.state === 'on' ? (queuePositions(statuses, techs).get(t.id) ?? null) : null;
    let start = false;
    // 8.1.37：前台挂账选了技师的轮钟也按排位核对（上牌、在岗、不在钟上、轮到他）——以前只有钟房派钟查，
    // 前台按轮钟能把同一位技师派给几张手牌、派给没上牌的人，排在前面的被跳过也没有记录。前台没有写跳过原因的地方：
    // 轮不到他的提示选排在前面的那位，或者交给钟房派钟（钟房能写原因跳过）
    const frontdeskRotation = !options.dispatch && l.callType === 'rotation';
    if (options.dispatch || frontdeskRotation) {
      const check = options.dispatch ?? { skipReason: undefined, fixedTier: undefined, excludeId: undefined };
      if (status.state === 'off') throw unprocessable('TECHNICIAN_OFF', `${t.techNo} 号 ${t.name}今天还没上牌，请先上牌`);
      if (l.callType === 'rotation') {
        if (status.state !== 'on') throw unprocessable('TECHNICIAN_RESTING', `${t.techNo} 号 ${t.name}在休息，轮钟只派给在岗的技师`);
        if (busyIds.has(t.id)) throw conflict('TECHNICIAN_BUSY', `${t.techNo} 号 ${t.name}正在钟上，轮钟请派给空闲的技师`);
        const techRules = await loadTechnicianRules(tx);
        const prices = await tx<{ tier: 'standard' | 'professional' | 'premium' }[]>`SELECT tier FROM service_item_prices WHERE item_id = ${l.itemId}`;
        const [cat] = await tx<{ category: string }[]>`SELECT category FROM service_items WHERE id = ${l.itemId}`;
        const itemShape = { category: cat!.category, prices: prices.length ? prices : [{ tier: 'standard' as const }] };
        const fixed = check.fixedTier;
        const excluded = check.excludeId;
        // 8.1.38：只和同工种的比（中医的轮钟不会因为 SPA 队列里有人排在前面而要跳过）
        const candidates = queueOrderOfKind(statuses, techs, queueKindOf(techs, t.id)).filter((id) => techs.has(id));
        const booked = await bookedTechnicianIds(tx, {
          technicianIds: candidates.filter((id) => id !== t.id),
          from: at.getTime(),
          to: at.getTime() + minutes * 60_000,
          memberId: await visitMember(tx, args.visitId),
        });
        const eligible = candidates.filter(
          (id) =>
            id !== excluded &&
            !booked.has(id) &&
            !busyIds.has(id) &&
            !techs.get(id)!.suspendedAt &&
            !canServe(techs.get(id)!, itemShape, techRules.tierByGrade) &&
            (fixed === undefined || tierFor(techs.get(id)!, itemShape, fixed, techRules.tierByGrade) === fixed),
        );
        const ahead = eligible.slice(0, Math.max(0, eligible.indexOf(t.id)));
        if (ahead.length > 0) {
          const first = techs.get(ahead[0]!)!;
          if (frontdeskRotation) {
            throw unprocessable('SKIP_REASON_REQUIRED', `轮钟应派给排在前面的 ${first.techNo} 号 ${first.name}；要跳过请选「交给钟房派钟」，由钟房写原因跳过，或者客人点名的改选「点钟」`);
          }
          if (rules.skipNeedsReason && !check.skipReason?.trim()) {
            throw unprocessable('SKIP_REASON_REQUIRED', `轮钟应派给排在前面的 ${first.techNo} 号 ${first.name}；要跳过请写原因`);
          }
          for (const id of ahead) {
            const s = techs.get(id)!;
            await logEvent(tx, {
              technicianId: id,
              kind: 'skip',
              detail: { reason: check.skipReason?.trim() ?? '', to: `${t.techNo} 号 ${t.name}`, tag: args.tagCode, techNo: s.techNo },
              staffId: actor.id,
              businessDate: today,
              at,
            });
          }
        }
      }
      start = !!options.dispatch?.startNow && !busyIds.has(t.id) && !options.dispatch?.tagCheck;
    }

    // 排位：轮钟派钟时排到队尾（默认）；点钟按规则不动牌 / 算一轮；「点钟期间轮到就排尾」在派轮钟时处理排在前面、正在上点钟的技师
    const before = status.queueKey;
    if (status.state === 'on') {
      const toEnd = (l.callType === 'rotation' && rules.afterRotation === 'dispatch') || (l.callType === 'designated' && rules.afterDesignated === 'end');
      if (toEnd) statuses.set(t.id, { ...status, queueKey: at });
      if (toEnd) await writeStatus(tx, t.id, today, { ...status, queueKey: at }, actor.id, at);
      if (l.callType === 'rotation' && rules.afterDesignated === 'passed' && before) {
        const designatedBusy = new Set(active.filter((s) => s.callType === 'designated').map((s) => s.technicianId));
        for (const id of queueOrderOfKind(statuses, techs, queueKindOf(techs, t.id))) {
          const s = statuses.get(id)!;
          if (id !== t.id && designatedBusy.has(id) && s.queueKey! < before) {
            const moved = { ...s, queueKey: new Date(at.getTime() + 1) };
            statuses.set(id, moved);
            await writeStatus(tx, id, today, moved, actor.id, at);
            await logEvent(tx, { technicianId: id, kind: 'queue', detail: { reason: '点钟期间轮到，排到队尾' }, staffId: actor.id, businessDate: today, at });
          }
        }
      }
    }

    // 预约到店派钟（8.0.8，A04）：只读核对预约（已到店、到店手牌是这位客人、技师预约），一张预约同时只有一张没取消的钟单（唯一索引兜底）；
    // 在核对技师预约冲突之前，没点到店的提示先点到店（已到店的预约不再占技师的时段）
    const bookingId = options.dispatch?.bookingId ?? null;
    if (bookingId !== null) await assertBookingDispatchable(tx, bookingId, args.visitId);

    // 与技师预约不重叠（测试会话 ded1958 的 P2）：按这一钟计划的时段（马上上钟从此刻起，否则从这位技师手上的钟做完起）
    // 核对这位技师还占着时段的预约；这位客人自己约的不拦
    const [planned] = await tx<{ freeAt: Date | null }[]>`
      SELECT max(coalesce(started_at, ${at}) + make_interval(mins => minutes)) AS free_at FROM technician_sessions
      WHERE technician_id = ${t.id} AND status IN ('waiting', 'serving')`;
    const from = start ? at.getTime() : Math.max(at.getTime(), planned?.freeAt ? new Date(planned.freeAt).getTime() : 0);
    // 扩钟（8.2.2）：上的就是约这位技师的客人，他别的预约（一位技师同时约几位客人）不拦
    if (l.callType !== 'call')
      await assertTechnicianNotBooked(tx, {
        technicianId: t.id,
        techLabel: `${t.techNo} 号 ${t.name}`,
        from,
        to: from + minutes * 60_000,
        memberId: await visitMember(tx, args.visitId),
        timeZone: deps.config.timezone,
      });

    // 客人已离店、还记着在钟上的旧钟单先自动下钟，再上这一钟
    if (start) await closeStale(tx, deps, t.id, actor, at);
    const sessionNo = await nextDocNo(tx, 'technician_session', 'ZD', date);
    const [row] = await insertSession(
      tx,
      bookingId,
      () => tx<{ id: number }[]>`
      INSERT INTO technician_sessions (session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, business_date,
                                       queue_key_before, created_by, created_at, started_by, started_at, space_id, booking_id, tag_check)
      VALUES (${sessionNo}, ${t.id}, ${args.visitId}, ${l.itemId}, ${l.callType}, ${l.quantity}, ${minutes}, ${start ? 'serving' : 'waiting'}, ${date},
              ${before}, ${actor.id}, ${at}, ${start ? actor.id : null}, ${start ? at : null}, ${space?.id ?? null}, ${bookingId}, ${!!options.dispatch?.tagCheck})
      RETURNING id`,
    );
    await logEvent(tx, {
      technicianId: t.id,
      sessionId: row!.id,
      kind: 'dispatch',
      detail: {
        item: item.name,
        clocks: l.quantity,
        callType: l.callType,
        tag: args.tagCode,
        via: options.dispatch?.assign ? 'assign' : options.dispatch ? 'clockroom' : 'frontdesk',
        ...(space ? { room: spaceLabel(space.code, space.displayName) } : {}),
        ...(bookingId !== null ? { booking: bookingId } : {}),
      },
      staffId: actor.id,
      businessDate: today,
      at,
    });
    if (start) await logEvent(tx, { technicianId: t.id, sessionId: row!.id, kind: 'start', staffId: actor.id, businessDate: today, at });
    // 排位播报（8.1.15）：派了钟就叫一次号，主播报终端取看板时念
    await recordCall(tx, { technician: t, sessionId: row!.id, kind: 'dispatch', position: calledPosition || null, room: spokenRoom(space), businessDate: today, staffId: actor.id, at });
    busyIds.add(t.id);
    ids.push(row!.id);
  }
  return ids;
}

// ───────────────────────── 作废明细后同步钟单（前台作废、钟房退钟共用） ─────────────────────────

interface SessionRow {
  id: number;
  sessionNo: string;
  technicianId: number;
  visitId: number;
  itemId: number;
  callType: CallType;
  clocks: number;
  minutes: number;
  status: 'waiting' | 'serving' | 'done' | 'cancelled' | 'rejected';
  queueKeyBefore: string | null;
  startedAt: string | null;
  spaceId: number | null;
  bookingId: number | null;
  /** 8.2.37：要技师到房核对手牌；核对通过的时刻 */
  tagCheck?: boolean;
  tagCheckedAt?: string | null;
}

const lockSession = async (tx: Tx, id: number) =>
  (
    await tx<SessionRow[]>`
      SELECT id, session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, queue_key_before, started_at, space_id, booking_id,
             tag_check, tag_checked_at
      FROM technician_sessions WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`
  )[0];

/**
 * 钟单挂了不同项目时（房态中心加钟另选项目，PC27）按有效明细各自项目的时长合计；只挂过钟单本身那个项目的返回 null（照原来的算法）。
 * 「挂过」连已作废的明细一起看：作废了另选的那一行以后，剩下的也要按项目时长重算，不能再按平均每钟（Codex 审查 9101d88）。
 */
export async function mixedSessionMinutes(tx: Tx, sessionId: number, itemId: number): Promise<number | null> {
  const [mixed] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines WHERE session_id = ${sessionId} AND item_id IS DISTINCT FROM ${itemId}`;
  if (!mixed || mixed.n === 0) return null;
  const rules = await loadClockroomRules(tx);
  const [r] = await tx<{ minutes: number }[]>`
    SELECT coalesce(sum(l.quantity * coalesce(i.duration_minutes, ${rules.defaultMinutes})), 0)::int AS minutes
    FROM bill_lines l LEFT JOIN service_items i ON i.id = l.item_id
    WHERE l.session_id = ${sessionId} AND l.status = 'active'`;
  return r!.minutes;
}

/**
 * 钟单的明细作废之后：还剩有效明细时按剩下的钟数改钟单；一条都不剩时钟单作废（没上钟为取消，上了钟为被退钟），
 * 技师按规则回到原位，连续被退钟到次数排到队尾。调用前已锁好来访、账单与明细，并已拿技师队列锁。
 */
export async function syncSessionAfterVoid(tx: Tx, deps: Deps, sessionId: number, reason: string, actor: Actor, at: Date) {
  const s = await lockSession(tx, sessionId);
  if (!s || (s.status !== 'waiting' && s.status !== 'serving')) return;
  const [left] = await tx<{ clocks: number }[]>`
    SELECT coalesce(sum(quantity), 0)::int AS clocks FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active'`;
  const today = await businessDate(tx, deps, at);
  if (left!.clocks > 0) {
    const mixed = await mixedSessionMinutes(tx, s.id, Number(s.itemId));
    const minutes = mixed ?? Math.max(1, Math.round(s.minutes / s.clocks)) * left!.clocks;
    await tx`UPDATE technician_sessions SET clocks = ${left!.clocks}, minutes = ${Math.max(1, minutes)} WHERE id = ${s.id}`;
    return;
  }
  const rejected = s.status === 'serving';
  await tx`
    UPDATE technician_sessions SET status = ${rejected ? 'rejected' : 'cancelled'}, ended_at = ${at}, ended_by = ${actor.id}, void_reason = ${reason}
    WHERE id = ${s.id}`;
  await logEvent(tx, { technicianId: s.technicianId, sessionId: s.id, kind: rejected ? 'reject' : 'cancel', detail: { reason }, staffId: actor.id, businessDate: today, at });

  const rules = await loadClockroomRules(tx);
  const status = (await statusMap(tx, today)).get(s.technicianId) ?? offStatus;
  if (status.state !== 'off') {
    let next = { ...status };
    if (rules.rejectKeepsPlace && s.queueKeyBefore) next.queueKey = new Date(s.queueKeyBefore);
    if (rejected) {
      next.rejectStreak = status.rejectStreak + 1;
      if (rules.rejectEndAfter > 0 && next.rejectStreak >= rules.rejectEndAfter) {
        next = { ...next, queueKey: at, rejectStreak: 0 };
        await logEvent(tx, { technicianId: s.technicianId, kind: 'queue', detail: { reason: `连续被退钟 ${rules.rejectEndAfter} 次，排到队尾` }, staffId: actor.id, businessDate: today, at });
      }
    }
    await writeStatus(tx, s.technicianId, today, next, actor.id, at);
  }
  // 实时位置（v0.7.17）：上了钟被退钟，技师回休息区（没设的离开那间房）；没上钟的取消不动。
  // 业务行（钟单、技师状态）都锁好、写好之后最后记，之后不再等别的业务锁
  if (rejected) await locateSessionEnd(tx, [{ id: s.id, technicianId: s.technicianId, spaceId: s.spaceId }], { at, staffId: actor.id });
}

// ───────────────────────── 上钟、下钟、退钟 / 取消 ─────────────────────────

/** 客人已离店、却还记着在钟上的钟单：按离店时刻自动下钟（钟房忘了点下钟时，不再占着技师） */
async function closeStale(tx: Tx, deps: Deps, technicianId: number, actor: Actor, at: Date) {
  const stale = await tx<{ id: number; closedAt: string | null }[]>`
    SELECT s.id, v.closed_at FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${technicianId} AND s.status = 'serving' AND v.status <> 'open' FOR UPDATE OF s`;
  const today = await businessDate(tx, deps, at);
  for (const s of stale) {
    const end = s.closedAt ? new Date(s.closedAt) : at;
    await tx`UPDATE technician_sessions SET status = 'done', ended_at = ${end}, ended_by = ${actor.id} WHERE id = ${s.id}`;
    await logEvent(tx, { technicianId, sessionId: s.id, kind: 'finish', detail: { auto: '客人已离店' }, staffId: actor.id, businessDate: today, at });
  }
}

export async function startSession(deps: Deps, id: number, ctx: OpContext) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const s = await lockSession(tx, id);
    if (!s) throw notFound('钟单不存在');
    if (s.status !== 'waiting') throw conflict('SESSION_NOT_WAITING', `钟单 ${s.sessionNo} 已${s.status === 'serving' ? '上钟' : '结束'}，请刷新`);
    // 8.2.37 第五项：房态中心派出的钟要技师到房核对手牌（「到房核对」），核对通过才开始计时；这里不能直接上钟
    if (s.tagCheck && !s.tagCheckedAt) throw conflict('TAG_CHECK_REQUIRED', `钟单 ${s.sessionNo} 要技师到房与客人核对手牌后才能开始计时：请点「到房核对」`);
    const [v] = await tx<{ status: string; visitNo: string }[]>`SELECT status, visit_no FROM visits WHERE id = ${s.visitId}`;
    if (v!.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${v!.visitNo} 已离店，不能再上钟`);
    await closeStale(tx, deps, s.technicianId, ctx.actor, at);
    const [other] = await tx<{ sessionNo: string }[]>`
      SELECT session_no FROM technician_sessions WHERE technician_id = ${s.technicianId} AND status = 'serving' AND id <> ${s.id}`;
    if (other) throw conflict('TECHNICIAN_BUSY', `这位技师还在钟单 ${other.sessionNo} 上，请先下钟`);
    await tx`UPDATE technician_sessions SET status = 'serving', started_at = ${at}, started_by = ${ctx.actor.id} WHERE id = ${s.id}`;
    await logEvent(tx, { technicianId: s.technicianId, sessionId: s.id, kind: 'start', staffId: ctx.actor.id, businessDate: await businessDate(tx, deps, at), at });
    // 实时位置（v0.7.17）：技师与客人在钟单记的房间
    await locateSession(tx, s.id, 'session_start', { at, staffId: ctx.actor.id });
  });
  return clockroomBoard(deps.sql, deps);
}

/**
 * 技师到房核对手牌（8.2.37，店主 2026-11-30《房态中心改造》5.2）：技师到了客人跟前，当面核对、自己填手牌号（页面不带入）。
 * 对上了：记一条核对记录，这一刻开始计时（与上钟同一套：先把客人已离店的旧钟收尾、技师不能还在别的钟上、记上钟、记位置）；
 * 对不上：不开始，另起一个事务记一条异常（前台、管理端看得到），回 409。计时时长规则不变，只是起点在核对通过的这一刻
 */
export async function arriveSession(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const { tagCode } = parse(ArriveInput, raw);
  const at = ctx.at ?? new Date();
  const miss = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockQueue(tx);
    const s = await lockSession(tx, id);
    if (!s) throw notFound('钟单不存在');
    if (!s.tagCheck) throw conflict('TAG_CHECK_NOT_NEEDED', `钟单 ${s.sessionNo} 不用到房核对，请直接点「上钟」`);
    if (s.status !== 'waiting') throw conflict('SESSION_NOT_WAITING', `钟单 ${s.sessionNo} 已${s.status === 'serving' ? '上钟' : '结束'}，请刷新`);
    const [v] = await tx<{ status: string; visitNo: string; tagCode: string }[]>`
      SELECT v.status, v.visit_no, h.code AS tag_code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${s.visitId}`;
    if (v!.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${v!.visitNo} 已离店，不能再上钟`);
    if (v!.tagCode !== tagCode) return { expected: v!.tagCode, session: s };
    await closeStale(tx, deps, s.technicianId, ctx.actor, at);
    const [other] = await tx<{ sessionNo: string }[]>`
      SELECT session_no FROM technician_sessions WHERE technician_id = ${s.technicianId} AND status = 'serving' AND id <> ${s.id}`;
    if (other) throw conflict('TECHNICIAN_BUSY', `这位技师还在钟单 ${other.sessionNo} 上，请先下钟`);
    await tx`
      INSERT INTO room_tag_checks (session_id, space_id, visit_id, expected_tag, entered_tag, ok, staff_id, at)
      VALUES (${s.id}, ${s.spaceId}, ${s.visitId}, ${v!.tagCode}, ${tagCode}, true, ${ctx.actor.id}, ${at})`;
    await tx`UPDATE technician_sessions SET status = 'serving', started_at = ${at}, started_by = ${ctx.actor.id}, tag_checked_at = ${at} WHERE id = ${s.id}`;
    const today = await businessDate(tx, deps, at);
    await logEvent(tx, { technicianId: s.technicianId, sessionId: s.id, kind: 'start', detail: { tagCheck: tagCode }, staffId: ctx.actor.id, businessDate: today, at });
    if (s.spaceId !== null) {
      const [t] = await tx<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE id = ${s.technicianId}`;
      await logRoomEvent(tx, {
        spaceId: s.spaceId,
        kind: 'tag_check',
        detail: { tag: tagCode, technician: `${t!.techNo} 号 ${t!.name}`, sessionNo: s.sessionNo, ok: true },
        staffId: ctx.actor.id,
        at,
      });
    }
    await locateSession(tx, s.id, 'session_start', { at, staffId: ctx.actor.id });
    return null;
  });
  if (miss) {
    // 对不上：不开始服务，异常单独记下（上面的事务没有改任何东西）
    await deps.sql.begin(async (tx) => {
      await tx`
        INSERT INTO room_tag_checks (session_id, space_id, visit_id, expected_tag, entered_tag, ok, staff_id, at)
        VALUES (${miss.session.id}, ${miss.session.spaceId}, ${miss.session.visitId}, ${miss.expected}, ${tagCode}, false, ${ctx.actor.id}, ${at})`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'clock_change',
        targetType: 'technician_session',
        targetId: miss.session.id,
        detail: { tagCheck: 'mismatch', sessionNo: miss.session.sessionNo, entered: tagCode },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
    throw conflict('TAG_MISMATCH', `手牌号对不上（填的是 ${tagCode}）：不能开始服务，已上报前台处理；请与客人再核对一次`);
  }
  return clockroomBoard(deps.sql, deps);
}

/**
 * 下钟（钟单已锁、已拿技师队列锁）：记实际时长；轮钟按规则排到队尾，连续被退钟的次数清零。
 * auto 为自动下钟的原因；还没上钟的（只有结账时一起收尾才会）上钟、下钟都记在这一刻，实际 0 分钟。
 */
async function finishLocked(tx: Tx, deps: Deps, s: SessionRow, actor: Actor, at: Date, auto?: string, locate = true) {
  const start = s.startedAt ? new Date(s.startedAt) : at;
  const end = new Date(Math.max(at.getTime(), start.getTime()));
  await tx`
    UPDATE technician_sessions SET status = 'done', started_at = ${start}, started_by = coalesce(started_by, ${actor.id}), ended_at = ${end}, ended_by = ${actor.id}
    WHERE id = ${s.id}`;
  const today = await businessDate(tx, deps, at);
  const actual = Math.round((end.getTime() - start.getTime()) / 60_000);
  await logEvent(tx, {
    technicianId: s.technicianId,
    sessionId: s.id,
    kind: 'finish',
    detail: { minutes: actual, planned: s.minutes, ...(auto ? { auto } : {}) },
    staffId: actor.id,
    businessDate: today,
    at,
  });
  const rules = await loadClockroomRules(tx);
  const status = (await statusMap(tx, today)).get(s.technicianId) ?? offStatus;
  if (status.state !== 'off') {
    // 8.1.38：客人指定挑选（点钟）的下钟后排到队尾；加钟记在同一张钟单上，跟着这张钟单的叫法走，不另算
    const toEnd = (s.callType === 'rotation' && rules.afterRotation === 'finish') || (s.callType === 'designated' && rules.afterDesignated === 'finish');
    await writeStatus(tx, s.technicianId, today, { ...status, queueKey: toEnd ? at : status.queueKey, rejectStreak: 0 }, actor.id, at);
  }
  // 实时位置（v0.7.17）：在钟上的下钟，技师回休息区（没设的离开那间房）；还没上钟的（结账时一起收尾）不动。
  // 业务行（钟单、技师状态）都锁好、写好之后最后记，之后不再等别的业务锁
  if (locate && s.status === 'serving') await locateSessionEnd(tx, [{ id: s.id, technicianId: s.technicianId, spaceId: s.spaceId }], { at, staffId: actor.id });
}

export async function finishSession(deps: Deps, id: number, ctx: OpContext) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const s = await lockSession(tx, id);
    if (!s) throw notFound('钟单不存在');
    if (s.status !== 'serving') throw conflict('SESSION_NOT_SERVING', `钟单 ${s.sessionNo} 不在上钟中，请刷新`);
    await finishLocked(tx, deps, s, ctx.actor, at);
  });
  return clockroomBoard(deps.sql, deps);
}

/** 这几位客人还没结束的钟单（结账前核对时列出来：结账时一起收尾） */
export async function openSessionsOf(db: Db, visitIds: number[]) {
  return db<{ sessionNo: string; tagCode: string; techNo: string; techName: string; itemName: string; clocks: number; status: 'waiting' | 'serving' }[]>`
    SELECT s.session_no, h.code AS tag_code, t.tech_no, t.name AS tech_name, i.name AS item_name, s.clocks, s.status
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id JOIN service_items i ON i.id = s.item_id
    JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE s.visit_id IN ${db(visitIds)} AND s.status IN ('waiting', 'serving') ORDER BY s.id`;
}

/**
 * 结账（frontdesk/checkout.ts 调用，来访与账单已锁）：这几位客人还没结束的钟单一起收尾——在钟上的按结账时刻下钟；
 * 还没上钟的按已做完记（明细已经结进账单；客人没做的应在结账前取消派钟，结账核对里会列出来提醒）。
 * 客人离店后不再占着技师，反结账重开账单也不会再冒出来。没有钟单时不拿技师队列锁，平时结账不受影响。
 */
export async function settleSessionsAtCheckout(tx: Tx, deps: Deps, visitIds: number[], actor: Actor, at: Date): Promise<{ id: number; technicianId: number; spaceId: number | null }[]> {
  const [any] = await tx<{ id: number }[]>`SELECT id FROM technician_sessions WHERE visit_id IN ${tx(visitIds)} AND status IN ('waiting', 'serving') LIMIT 1`;
  if (!any) return [];
  await lockQueue(tx);
  const rows = await tx<SessionRow[]>`
    SELECT id, session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, queue_key_before, started_at, space_id, booking_id
    FROM technician_sessions WHERE visit_id IN ${tx(visitIds)} AND status IN ('waiting', 'serving') ORDER BY id FOR UPDATE`;
  // 实时位置在结账最后一起记（先客人离店、再技师回休息区，按固定顺序锁当前位置）：这里只返回在钟上的
  for (const r of rows) await finishLocked(tx, deps, r, actor, at, r.status === 'waiting' ? '结账时还没上钟，按已做完记' : '结账离店', false);
  return rows.filter((r) => r.status === 'serving').map((r) => ({ id: r.id, technicianId: r.technicianId, spaceId: r.spaceId }));
}

/** 到房核对（8.2.37）：技师自己填的客人手牌号（页面不带入） */
export const ArriveInput = z.object({
  tagCode: z
    .string('请填写客人的手牌号')
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().min(1, '请填写客人的手牌号').regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）')),
});

export const VoidSessionInput = z.object({
  reason: z.string().trim().min(2, '请填写原因（至少 2 个字）').max(180, '原因最多 180 字'),
});

/** 退钟（上了钟、客人不满意换人）/ 取消派钟（还没上钟）：作废这张钟单的全部明细，技师按规则回到原位 */
export async function voidSession(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const { reason } = parse(VoidSessionInput, raw);
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${id}`;
  if (!peek) throw notFound('钟单不存在');
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    // 来访 → 账单 → 明细 → 技师队列 → 钟单
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    const [cur] = await tx<{ status: string; sessionNo: string }[]>`SELECT status, session_no FROM technician_sessions WHERE id = ${id}`;
    if (cur!.status !== 'waiting' && cur!.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${cur!.sessionNo} 已结束，不能再退钟`);
    const text = `${cur!.status === 'serving' ? '退钟' : '取消派钟'}：${reason}`;
    const lines = await tx<{ id: number; name: string; quantity: number; amount: number; postedBy: number; postedAt: string }[]>`
      SELECT id, name, quantity, amount, posted_by, posted_at FROM bill_lines WHERE session_id = ${id} AND status = 'active' ORDER BY id FOR UPDATE`;
    const rules = await loadFrontdeskRules(tx);
    // 8.2.2：超过本人更正时限的，当班管理层（「超时退技师」权限）可以直接退；没有的提示走退项
    assertCanVoidSession(ctx.actor, lines, rules, at);
    for (const l of lines) {
      await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${text}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
    }
    const total = lines.reduce((t, l) => t + l.amount, 0);
    if (lines.length) await tx`UPDATE bills SET amount_cents = amount_cents - ${total}, line_count = line_count - ${lines.length} WHERE id = ${visit.billId}`;
    await lockQueue(tx);
    await syncSessionAfterVoid(tx, deps, id, reason, ctx.actor, at);
    for (const l of lines) {
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_void',
        targetType: 'visit',
        targetId: visit.id,
        detail: { visitNo: visit.visitNo, lineId: l.id, name: l.name, quantity: l.quantity, amount: l.amount, reason: text },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    }
  });
  return clockroomBoard(deps.sql, deps);
}

// ───────────────────────── 换房间（v0.7.16） ─────────────────────────

export const SessionSpaceInput = z.object({
  /** 换到的房间；null 为清掉房间 */
  spaceId: z.number().int().positive().nullable(),
  /**
   * 页面上看到的房间版本号（每换一次加 1）：对不上就拒绝，不悄悄覆盖。只比房间会漏掉「A 换成 C 又换回 A」，
   * 超时后迟到的「A → B」旧请求就会盖掉后来的修改；版本号只增不减，中间有过任何修改都对不上
   */
  expectedVersion: z.number().int().min(0),
});

/** 派钟后改服务的房间、补选房间（前台挂账建的钟单没有房间）、清掉房间：只锁钟单一行，再给新房间加共享锁 */
export async function setSessionSpace(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(SessionSpaceInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 8.1.37：在房态中心登记了房间的客人，钟单的房间跟着登记走——钟房这里只改钟单会让客人同时出现在两间房（登记那间、钟单那间），
    // 要换到房态中心「换房」（客人、钟单一起挪，锁两间房的房态）
    const [reg] = await tx<{ spaceId: number; code: string; displayName: string }[]>`
      SELECT r.space_id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name FROM technician_sessions s
      JOIN room_registrations r ON r.visit_id = s.visit_id AND r.status = 'open' AND s.id >= r.session_id
      JOIN spaces sp ON sp.id = r.space_id
      WHERE s.id = ${id}`;
    if (reg && Number(reg.spaceId) !== input.spaceId) {
      throw conflict('SESSION_REGISTERED', `这位客人在房态中心登记在 ${spaceLabel(reg.code, reg.displayName)}，换房请到房态中心点「换房」（客人和钟一起换）`);
    }
    await setSessionSpaceTx(tx, deps, id, input, ctx);
  });
  return clockroomBoard(deps.sql, deps);
}

/**
 * 换房间（调用方的事务里；钟房经 setSessionSpace，房态中心的「换房」经 room-center-ops.ts——它先锁好两间房的房态行）。
 * 锁：钟单一行 → 新房间（共享锁）→ 当前位置
 */
export async function setSessionSpaceTx(tx: Tx, deps: Deps, id: number, input: { spaceId: number | null; expectedVersion: number }, ctx: OpContext) {
  const { spaceId, expectedVersion } = input;
  const at = ctx.at ?? new Date();
  const [s] = await tx<{ id: number; sessionNo: string; technicianId: number; status: string; spaceId: number | null; spaceVersion: number; visitStatus: string }[]>`
    SELECT s.id, s.session_no, s.technician_id, s.status, s.space_id, s.space_version, v.status AS visit_status
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id WHERE s.id = ${id} AND s.store_id = ${currentStoreId()} FOR UPDATE OF s`;
  if (!s) throw notFound('钟单不存在');
  if (s.status !== 'waiting' && s.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${s.sessionNo} 已结束，不能再换房间`);
  if (s.visitStatus !== 'open') throw conflict('VISIT_CLOSED', `钟单 ${s.sessionNo} 的客人已离店，不能再换房间`);
  // 已经是这间：重发、两个人同时选了同一间都照常返回（不改、不记日志）
  if (s.spaceId === spaceId) return;
  if (s.spaceVersion !== expectedVersion) throw conflict('SESSION_SPACE_STALE', `钟单 ${s.sessionNo} 的房间刚被改过，请刷新后再选`);
  const to = spaceId === null ? null : await lockServiceSpace(tx, spaceId);
  const [from] = s.spaceId === null ? [] : await tx<{ code: string; displayName: string }[]>`SELECT code, display_name FROM spaces WHERE id = ${s.spaceId}`;
  await tx`UPDATE technician_sessions SET space_id = ${spaceId}, space_version = space_version + 1 WHERE id = ${s.id}`;
  // 8.1.37：换房间也进审计（以前只记在钟房日志里，审计查不到）
  await writeAudit(tx, {
    staffId: ctx.actor.id,
    action: 'clock_session_room',
    targetType: 'technician_session',
    targetId: s.id,
    detail: { sessionNo: s.sessionNo, from: from ? spaceLabel(from.code, from.displayName) : null, to: to ? spaceLabel(to.code, to.displayName) : null },
    ip: ctx.ip,
    businessDate: await businessDate(tx, deps, at),
  });
  await logEvent(tx, {
    technicianId: s.technicianId,
    sessionId: s.id,
    kind: 'room',
    detail: { from: from ? spaceLabel(from.code, from.displayName) : null, to: to ? spaceLabel(to.code, to.displayName) : null },
    staffId: ctx.actor.id,
    businessDate: await businessDate(tx, deps, at),
    at,
  });
  // 实时位置（v0.7.17）：在钟上换房间，技师与客人到新房间；还没上钟的、清掉房间的不动（业务都写好之后最后记）
  if (s.status === 'serving' && spaceId !== null) await locateSession(tx, s.id, 'session_room', { at, staffId: ctx.actor.id });
}

// ───────────────────────── 待派钟、转钟（8.0.8） ─────────────────────────

export const AssignInput = z.object({
  /** 操作编号（与派钟、转钟一样走「结果待确认」：超时、断网后按编号查回或确认作废，Codex 审查 fb67dca） */
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  technicianId: z.number().int().positive(),
  callType: z.enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟'),
  startNow: z.boolean().default(true),
  skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
  spaceId: z
    .number()
    .int()
    .positive()
    .nullish()
    .transform((v) => v ?? undefined),
  /** 预约到店派钟（A04）：前台已点、再按预约派的 */
  bookingId: z
    .number()
    .int()
    .positive()
    .nullish()
    .transform((v) => v ?? undefined),
});

/** 明细上记的价格档（只有一档、没记档的旧明细按标准档） */
const lineTier = (tier: PriceTier | null): PriceTier => tier ?? 'standard';

/** 这条明细的项目与技师：能不能做、价格档对不对得上（价格跟等级时，多档项目要与明细的档一样，不改金额） */
async function checkTechnicianForLine(tx: Tx, line: { itemId: number; tier: PriceTier | null; name: string }, technicianId: number) {
  const techRules = await loadTechnicianRules(tx);
  if (!techRules.enabled) throw unprocessable('TECHNICIAN_DISABLED', '技师功能已关闭，请刷新页面');
  const item = (await loadPricedItems(tx, [line.itemId])).get(line.itemId);
  if (!item) throw notFound('项目不存在');
  const t = (await loadTechnicians(tx, [technicianId])).get(technicianId);
  if (!t) throw notFound('技师不存在，请刷新后重新选择');
  const why = canServe(t, item, techRules.tierByGrade);
  if (why) throw unprocessable('TECHNICIAN_UNAVAILABLE', `${t.techNo} 号 ${t.name}：${why}，请换一位技师`);
  const tier = line.tier ?? item.prices[0]?.tier ?? 'standard';
  if (tierFor(t, item, tier, techRules.tierByGrade) !== tier) {
    throw conflict('TECHNICIAN_TIER', `${t.techNo} 号 ${t.name}是${gradeLabel(t.grade)}，「${line.name}」这一条按${PRICE_TIER_LABELS[tier]}档计价，请换一位同等级的技师（要换价格档请作废后重新点）`);
  }
  return t;
}

/**
 * 待派钟（8.0.8，A01）：前台已点、交给钟房派钟（没选技师）的技师明细，钟房补派——建钟单，把技师、上钟方式与钟单记到这条明细上，
 * 不另挂一笔（金额、价格档不变；明细保护触发器只放开这一种补记，补记过的不能再改）。
 * 锁：来访 → 账单 → 这条明细 → 技师队列 → 房间（共享锁）→ 技师状态 → 技师预约咨询锁（与派钟相同，只是不新增明细）。
 * 带操作编号（与派钟、转钟一样记成「挂账」类的编号，查回这位客人）：超时后同一编号重提返回原结果，作废了编号的原请求不会生效；
 * 换了编号再派给同一位技师照常返回，派给别人的拒绝。
 */
export async function assignLine(deps: Deps, lineId: number, raw: unknown, ctx: OpContext) {
  const input = parse(AssignInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ lineId, ...payload });
  const [peek] = await deps.sql<{ visitId: number }[]>`
    SELECT v.id AS visit_id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE l.id = ${lineId}`;
  if (!peek) throw notFound('这条明细不存在或不在手牌账单上');
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '账单已结束，不能再派钟');
    const [l] = await tx<
      {
        id: number;
        billId: number;
        source: string;
        status: string;
        itemId: number | null;
        name: string;
        tier: PriceTier | null;
        quantity: number;
        technicianId: number | null;
        sessionId: number | null;
      }[]
    >`SELECT id, bill_id, source, status, item_id, name, tier, quantity, technician_id, session_id FROM bill_lines WHERE id = ${lineId} FOR UPDATE`;
    if (!l || Number(l.billId) !== Number(visit.billId)) throw notFound('这条明细不存在');
    if (l.status !== 'active') throw conflict('LINE_VOIDED', `「${l.name}」已作废，不用再派钟`);
    if (l.technicianId !== null) {
      // 换了编号按原样重点：已经派给这位了，照常返回（这个编号也记下，查回得到）
      if (Number(l.technicianId) === input.technicianId && l.sessionId !== null) {
        await saveKey(tx, key, 'bill_post', requestHash, visit.id, ctx.actor.id);
        return visit.id;
      }
      const other = (await loadTechnicians(tx, [Number(l.technicianId)])).get(Number(l.technicianId));
      throw conflict('LINE_ASSIGNED', `「${l.name}」已经派给 ${other ? `${other.techNo} 号 ${other.name}` : '别的技师'}了，请刷新`);
    }
    if (l.source !== 'therapist' || l.itemId === null) throw unprocessable('LINE_NOT_THERAPIST', `「${l.name}」不是需要技师的项目，不能派钟`);
    const t = await checkTechnicianForLine(tx, { itemId: Number(l.itemId), tier: l.tier, name: l.name }, input.technicianId);
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    const date = await businessDate(tx, deps, at);
    const [sessionId] = await attachSessions(tx, deps, {
      visitId: visit.id,
      tagCode: tag!.code,
      lines: [{ itemId: Number(l.itemId), quantity: l.quantity, technicianId: t.id, callType: input.callType }],
      date,
      at,
      actor: ctx.actor,
      options: { dispatch: { startNow: input.startNow, skipReason: input.skipReason, spaceId: input.spaceId, bookingId: input.bookingId, assign: true, fixedTier: lineTier(l.tier) } },
    });
    await tx`UPDATE bill_lines SET technician_id = ${t.id}, call_type = ${input.callType}, session_id = ${sessionId!}, tech_star = ${t.star} WHERE id = ${l.id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'clock_assign',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, lineId: l.id, name: l.name, quantity: l.quantity, technician: technicianText({ ...t, callType: input.callType }) },
      ip: ctx.ip,
      businessDate: date,
    });
    // 实时位置（v0.7.17）：马上上钟的，技师与客人在钟单记的房间（业务都写好之后最后记）
    await locateSession(tx, sessionId!, 'session_start', { at, staffId: ctx.actor.id });
    await saveKey(tx, key, 'bill_post', requestHash, visit.id, ctx.actor.id);
    return visit.id;
  });
  return clockroomBoard(deps.sql, deps);
}

export const TransferInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  technicianId: z.number().int().positive(),
  callType: z.enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟'),
  reason: z.string().trim().min(2, '请填写转钟原因（至少 2 个字）').max(100, '原因最多 100 字'),
  skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
});

/**
 * 转钟（8.0.8，B05）：待上钟、上钟中的钟单转给另一位技师，一个事务里：原钟单的明细作废（原因「转钟：…」）、
 * 给新技师挂同项目同价格档同钟数的明细（金额不变）、建新钟单（原来在钟上的马上上钟，房间照旧），原技师按退钟 / 取消派钟的规则回到原位。
 * 带操作编号（新明细的挂账编号），超时重提返回原结果；同一张钟单只能转出一次（部分唯一索引兜底）。
 * 锁：来访 → 账单 → 原明细（id 升序）→ 技师队列 → 原钟单 → 房间（共享锁）→ 技师状态 → 技师预约咨询锁。
 */
export async function transferSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext) {
  const input = parse(TransferInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ sessionId, ...payload });
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${sessionId}`;
  if (!peek) throw notFound('钟单不存在');
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '账单已结束，不能再转钟');
    const [cur] = await tx<{ status: string; sessionNo: string; technicianId: number }[]>`
      SELECT status, session_no, technician_id FROM technician_sessions WHERE id = ${sessionId}`;
    if (cur!.status !== 'waiting' && cur!.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${cur!.sessionNo} 已结束，不能再转钟`);
    if (Number(cur!.technicianId) === input.technicianId) throw unprocessable('TRANSFER_SAME', '转给的是同一位技师，请换一位');
    const lines = await tx<
      {
        id: number;
        itemId: number;
        name: string;
        tier: PriceTier | null;
        unitPrice: number;
        quantity: number;
        amount: number;
        postedBy: number;
        postedAt: string;
        businessDate: string;
        clockExtension: boolean;
      }[]
    >`
      SELECT id, item_id, name, tier, unit_price, quantity, amount, posted_by, posted_at, business_date, clock_extension
      FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active' ORDER BY id FOR UPDATE`;
    if (lines.length === 0) throw conflict('SESSION_NO_LINES', `钟单 ${cur!.sessionNo} 没有有效的挂账，不能转钟（请刷新）`);
    const t = await checkTechnicianForLine(tx, { itemId: Number(lines[0]!.itemId), tier: lines[0]!.tier, name: lines[0]!.name }, input.technicianId);
    for (const l of lines.slice(1)) await checkTechnicianForLine(tx, { itemId: Number(l.itemId), tier: l.tier, name: l.name }, input.technicianId);
    const text = `转钟：${input.reason}`;
    // 挂了不同项目的钟单（房态中心加钟另选项目，PC27）：新钟单照各项目的时长合计，预约冲突也按它查（Codex 审查 9101d88）
    const [sessItem] = await tx<{ itemId: number }[]>`SELECT item_id FROM technician_sessions WHERE id = ${sessionId}`;
    const mixedMinutes = await mixedSessionMinutes(tx, sessionId, Number(sessItem!.itemId));
    for (const l of lines) {
      await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${text}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
    }
    // 原钟单收尾（技师队列锁在这里拿）：明细都作废了，按退钟（在钟上）/ 取消派钟（还没上钟）的规则让原技师回到原位
    await lockQueue(tx);
    const old = (await lockSession(tx, sessionId))!;
    // 钟单不锁来访、账单（上钟、下钟只锁技师队列与钟单）：锁住以后再核对一次还没结束，结束了整笔回滚
    if (old.status !== 'waiting' && old.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${old.sessionNo} 刚刚已经结束，不能再转钟`);
    await syncSessionAfterVoid(tx, deps, sessionId, text, ctx.actor, at);
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    const date = await businessDate(tx, deps, at);
    const quantity = lines.reduce((n, l) => n + l.quantity, 0);
    const [newId] = await attachSessions(tx, deps, {
      visitId: visit.id,
      tagCode: tag!.code,
      lines: [{ itemId: Number(old.itemId), quantity, technicianId: t.id, callType: input.callType }],
      date,
      at,
      actor: ctx.actor,
      options: {
        dispatch: {
          startNow: old.status === 'serving',
          skipReason: input.skipReason,
          spaceId: old.spaceId ?? undefined,
          bookingId: old.bookingId ?? undefined,
          fixedTier: lineTier(lines[0]!.tier),
          excludeId: Number(old.technicianId),
          // 8.2.37：还没核对就换了技师的，新技师到房照样要核对（已经在钟上的换技师接着做，不再核对）
          ...(old.tagCheck && old.status !== 'serving' ? { tagCheck: true } : {}),
          ...(mixedMinutes !== null ? { minutes: mixedMinutes } : {}),
        },
      },
    });
    await tx`UPDATE technician_sessions SET transferred_from = ${sessionId} WHERE id = ${newId!}`;
    // 新明细照原来的挂账人、挂账时间与营业日（只换技师）：转钟不受「本人 15 分钟内」的限制，但之后作废新明细、新钟单
    // 照旧按原来那一笔的挂账人与时间核对，不能借转钟绕过更正权限（Codex 审查 9470097）
    for (const l of lines) {
      await tx`
        INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at,
                                technician_id, call_type, session_id, clock_extension, tech_star)
        VALUES (${visit.billId}, 'therapist', ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${key}, ${l.businessDate},
                ${l.postedBy}, ${l.postedAt}, ${t.id}, ${input.callType}, ${newId!}, ${l.clockExtension}, ${t.star})`;
    }
    const [from] = await tx<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE id = ${old.technicianId}`;
    const [news] = await tx<{ sessionNo: string }[]>`SELECT session_no FROM technician_sessions WHERE id = ${newId!}`;
    await logEvent(tx, {
      technicianId: old.technicianId,
      sessionId,
      kind: 'transfer',
      detail: { to: `${t.techNo} 号 ${t.name}`, reason: input.reason, sessionNo: news!.sessionNo },
      staffId: ctx.actor.id,
      businessDate: date,
      at,
    });
    await logEvent(tx, {
      technicianId: t.id,
      sessionId: newId!,
      kind: 'transfer',
      detail: { from: `${from!.techNo} 号 ${from!.name}`, reason: input.reason, sessionNo: old.sessionNo },
      staffId: ctx.actor.id,
      businessDate: date,
      at,
    });
    const amount = lines.reduce((n, l) => n + l.amount, 0);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'clock_transfer',
      targetType: 'visit',
      targetId: visit.id,
      detail: {
        visitNo: visit.visitNo,
        from: `${from!.techNo} 号 ${from!.name}`,
        to: technicianText({ ...t, callType: input.callType }),
        sessions: [old.sessionNo, news!.sessionNo],
        quantity,
        amount,
        reason: input.reason,
      },
      ip: ctx.ip,
      businessDate: date,
    });
    // 实时位置：新技师马上上钟的到钟单的房间（原技师回休息区已在原钟单收尾时记）
    await locateSession(tx, newId!, 'session_start', { at, staffId: ctx.actor.id });
    await saveKey(tx, key, 'bill_post', requestHash, visit.id, ctx.actor.id);
    return visit.id;
  });
  return clockroomBoard(deps.sql, deps);
}

/** 派钟、换房间时可选的技师房：在用、可售的技师服务类空间，带现在的占用（客人在店、还没结束的钟单） */
export async function clockSpaces(db: Db): Promise<ClockSpace[]> {
  return db<ClockSpace[]>`
    SELECT sp.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name, f.code AS floor_code, z.name AS zone_name, sp.business_type, sp.capacity,
           count(s.id) FILTER (WHERE s.status = 'serving')::int AS serving,
           count(s.id) FILTER (WHERE s.status = 'waiting')::int AS waiting
    FROM spaces sp JOIN floors f ON f.id = sp.floor_id LEFT JOIN zones z ON z.id = sp.zone_id
    LEFT JOIN technician_sessions s ON s.space_id = sp.id AND s.status IN ('waiting', 'serving')
      AND EXISTS (SELECT 1 FROM visits v WHERE v.id = s.visit_id AND v.status = 'open')
    WHERE sp.active AND sp.sellable AND sp.business_type IN ${db([...TECHNICIAN_BUSINESS_TYPES])} AND sp.store_id = ${currentStoreId()}
    GROUP BY sp.id, f.code, f.sort_order, z.name
    ORDER BY f.sort_order, f.code, sp.code`;
}

// ───────────────────────── 上牌、休息、下牌、排到队尾 ─────────────────────────

export const StateInput = z.object({
  action: z.enum(['sign_in', 'rest', 'back', 'sign_out', 'to_end', 'leave', 'suspend', 'resume'], '操作不正确'),
  reason: z.string().trim().max(100, '原因最多 100 字').optional(),
  /** 操作编号：休假、停牌、复牌必带（8.0.8 合并前 Codex 审查 e2cb70d），其余动作不带 */
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试').optional(),
});

/** 带操作编号、走「结果待确认」的动作：停牌跨天，休假管一整天，结果不明时不能让迟到的原请求覆盖之后的操作 */
const KEYED_STATE_ACTIONS: readonly string[] = ['leave', 'suspend', 'resume'];

/**
 * 上牌、休息、回牌、下牌、排到队尾；8.0.8 加休假（只管当天）、停牌（跨天，到复牌为止）、复牌。
 * 锁：技师队列 → 技师一行（停牌、复牌要改这一行时加排他锁）→ 技师状态。
 * 休假、停牌、复牌带操作编号（technician_state）：同一编号原样重提返回第一次的结果（没变化的也记下编号），
 * 确认作废的编号原请求迟到也不生效（写编号前核对作废）；其余动作照旧不带。
 */
export async function changeState(deps: Deps, technicianId: number, raw: unknown, ctx: OpContext) {
  const { action, reason, clientKey } = parse(StateInput, raw);
  if (action === 'to_end' && (reason ?? '').length < 2) throw unprocessable('REASON_REQUIRED', '排到队尾请写原因（例如：叫了不在岗、拒钟）');
  if (action === 'suspend' && (reason ?? '').length < 2) throw unprocessable('REASON_REQUIRED', '停牌请写原因（至少 2 个字）');
  const keyed = KEYED_STATE_ACTIONS.includes(action);
  if (keyed && !clientKey) throw badRequest('缺少有效的操作编号，请刷新页面后重试');
  const apply = async (tx: Tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const [t] = await tx<{ id: number; techNo: string; name: string; active: boolean; suspendedAt: string | null; suspendedReason: string | null }[]>`
      SELECT id, tech_no, name, active, suspended_at, suspended_reason FROM technicians WHERE id = ${technicianId} AND store_id = ${currentStoreId()}
      ${action === 'suspend' || action === 'resume' ? tx`FOR UPDATE` : tx``}`;
    if (!t) throw notFound('技师不存在');
    if (!t.active) throw unprocessable('TECHNICIAN_INACTIVE', `${t.techNo} 号 ${t.name}已停用`);
    const label = `${t.techNo} 号 ${t.name}`;
    const today = await businessDate(tx, deps, at);
    const rules = await loadClockroomRules(tx);
    const s = (await statusMap(tx, today)).get(t.id) ?? offStatus;
    const inStore = s.state === 'on' || s.state === 'rest';
    const assertIdle = async (what: string) => {
      const [busy] = await tx<{ sessionNo: string; status: string }[]>`
        SELECT s.session_no, s.status FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
        WHERE s.technician_id = ${t.id} AND s.status IN ('waiting', 'serving') AND v.status = 'open' LIMIT 1`;
      if (busy) throw conflict('TECHNICIAN_BUSY', `${label}${busy.status === 'serving' ? '正在钟上' : '还有派了没上的钟'}（${busy.sessionNo}），先下钟或转钟再${what}`);
    };
    if (t.suspendedAt && action !== 'resume' && action !== 'sign_out') {
      throw unprocessable('TECHNICIAN_SUSPENDED', `${label}停牌中（${t.suspendedReason ?? ''}），请先复牌`);
    }
    // 8.1.15：休假单批了的，在钟房不能上牌、也不能在这里取消休假——先到技师管理里销假（停牌、复牌照旧）
    if (s.approvedLeave && action !== 'leave' && action !== 'suspend' && action !== 'resume') {
      const { fromDate, toDate } = s.approvedLeave;
      throw unprocessable('TECHNICIAN_LEAVE_APPROVED', `${label}在已批准的休假里（${fromDate === toDate ? fromDate : `${fromDate} 至 ${toDate}`}），要上牌请先到「技师管理 → 休假」销假`);
    }
    let next: Status | null;
    let detail: Record<string, unknown> = reason ? { reason } : {};
    switch (action) {
      case 'sign_in':
        if (s.state === 'on') return;
        // 当天休息后再上牌也按回牌处理；休假的上牌即取消休假
        next = { state: 'on', queueKey: s.state === 'rest' && !rules.backToEnd ? s.queueKey : at, rejectStreak: s.rejectStreak };
        if (s.state === 'leave') detail = { ...detail, from: 'leave' };
        break;
      case 'back':
        if (s.state !== 'rest') throw conflict('NOT_RESTING', `${label}不在休息`);
        next = { state: 'on', queueKey: rules.backToEnd ? at : s.queueKey, rejectStreak: s.rejectStreak };
        break;
      case 'rest':
        if (s.state !== 'on') throw conflict('NOT_ON', `${label}不在岗`);
        next = { ...s, state: 'rest' };
        break;
      case 'sign_out':
        if (s.state === 'off') return;
        // 休假的点「取消休假」也走这里：回到未上牌
        if (s.state === 'leave') detail = { ...detail, from: 'leave' };
        next = { ...s, state: 'off' };
        break;
      case 'to_end':
        if (s.state !== 'on') throw conflict('NOT_ON', `${label}不在岗`);
        next = { ...s, queueKey: at };
        break;
      case 'leave':
        if (s.state === 'leave') return;
        await assertIdle('设休假');
        next = { ...s, state: 'leave', queueKey: s.queueKey ?? at };
        break;
      case 'suspend':
        if (t.suspendedAt) return;
        await assertIdle('停牌');
        await tx`UPDATE technicians SET suspended_at = ${at}, suspended_reason = ${reason!}, suspended_by = ${ctx.actor.id}, updated_at = ${at} WHERE id = ${t.id}`;
        // 停牌的不在队列里：在岗、休息、休假的都回到未上牌
        next = s.state === 'off' ? null : { ...s, state: 'off' };
        break;
      case 'resume':
        if (!t.suspendedAt) return;
        await tx`UPDATE technicians SET suspended_at = NULL, suspended_reason = NULL, suspended_by = NULL, updated_at = ${at} WHERE id = ${t.id}`;
        detail = { ...detail, suspendedReason: t.suspendedReason };
        next = null;
        break;
    }
    if (next) await writeStatus(tx, t.id, today, next, ctx.actor.id, at);
    await logEvent(tx, { technicianId: t.id, kind: action, detail, staffId: ctx.actor.id, businessDate: today, at });
    // 实时位置（v0.7.17）：上牌（没在店的才算到店）在技师休息区；下牌、在店时设休假、停牌算离店
    if (action === 'sign_in' && !inStore) await locateSignIn(tx, [t.id], { at, staffId: ctx.actor.id });
    if ((action === 'sign_out' || action === 'leave' || action === 'suspend') && inStore) await locateSignOut(tx, t.id, { at, staffId: ctx.actor.id });
  };
  if (keyed) {
    const requestHash = hashRequest({ technicianId, action, reason: reason ?? null });
    await runIdempotent(deps, { key: clientKey!, opType: 'technician_state', requestHash }, async (tx) => {
      await apply(tx);
      await saveKey(tx, clientKey!, 'technician_state', requestHash, technicianId, ctx.actor.id);
      return technicianId;
    });
  } else {
    await deps.sql.begin(async (tx) => apply(tx));
  }
  return clockroomBoard(deps.sql, deps);
}

/** 全部上牌：在职、今天还没上牌的技师按名册顺序上牌（已在岗、休息、休假、停牌的不动；8.1.15 起今天排休的也不动） */
export async function signInAll(deps: Deps, ctx: OpContext) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const today = await businessDate(tx, deps, at);
    const statuses = await statusMap(tx, today);
    // 8.1.15：排班表上今天排休的跳过（要上可以单独点上牌）
    const schedule = await scheduleOn(tx, today);
    let i = 0;
    const signed: number[] = [];
    for (const t of (await loadTechnicians(tx)).values()) {
      if (!t.active || t.suspendedAt || (statuses.get(t.id)?.state ?? 'off') !== 'off' || schedule.get(t.id)?.rest) continue;
      const key = new Date(at.getTime() + i++);
      await writeStatus(tx, t.id, today, { state: 'on', queueKey: key, rejectStreak: 0 }, ctx.actor.id, at);
      await logEvent(tx, { technicianId: t.id, kind: 'sign_in', detail: { all: true }, staffId: ctx.actor.id, businessDate: today, at });
      signed.push(t.id);
    }
    await locateSignIn(tx, signed, { at, staffId: ctx.actor.id });
  });
  return clockroomBoard(deps.sql, deps);
}

// ───────────────────────── 休假单与今天的排位、手动叫号（8.1.15） ─────────────────────────

/**
 * 休假单批准、销假时同步今天的上牌状态（技师管理调用；调用前已拿技师队列锁、锁好技师一行与休假单）。
 * on：批准的休假含今天——在钟上、有派了没上的钟的拒绝（先下钟或转钟），当天记着在岗、休息的改成休假，在店的算离店；
 * off：销假——当天记着休假的回到未上牌，之后照常上牌。都记进钟房日志。
 */
export async function syncLeaveToday(tx: Tx, deps: Deps, t: { id: number; label: string }, mode: 'on' | 'off', leaveId: number, ctx: OpContext, at: Date) {
  const today = await businessDate(tx, deps, at);
  const s = (await recordedStatusMap(tx, today)).get(t.id) ?? offStatus;
  if (mode === 'off') {
    if (s.state === 'leave') await writeStatus(tx, t.id, today, { ...s, state: 'off' }, ctx.actor.id, at);
    await logEvent(tx, { technicianId: t.id, kind: 'sign_out', detail: { from: 'leave', reason: `休假单 ${leaveId} 销假` }, staffId: ctx.actor.id, businessDate: today, at });
    return;
  }
  const [busy] = await tx<{ sessionNo: string; status: string }[]>`
    SELECT s.session_no, s.status FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${t.id} AND s.status IN ('waiting', 'serving') AND v.status = 'open' LIMIT 1`;
  if (busy) {
    throw conflict('TECHNICIAN_BUSY', `${t.label}${busy.status === 'serving' ? '正在钟上' : '还有派了没上的钟'}（${busy.sessionNo}），先下钟或转钟再批准今天开始的休假`);
  }
  if (s.state === 'on' || s.state === 'rest') {
    await writeStatus(tx, t.id, today, { ...s, state: 'leave', queueKey: s.queueKey ?? at }, ctx.actor.id, at);
    await locateSignOut(tx, t.id, { at, staffId: ctx.actor.id });
  }
  await logEvent(tx, { technicianId: t.id, kind: 'leave', detail: { reason: `休假单 ${leaveId} 批准` }, staffId: ctx.actor.id, businessDate: today, at });
}

/**
 * 技师停用（离职）时收掉今天的上牌状态（8.1.37，技师管理调用；调用前已拿技师队列锁、锁好技师一行）。
 * 在钟上、有派了没上的钟的拒绝（先下钟、转钟或取消派钟）；当天记着在岗、休息、休假的改成未上牌——不然看板不列他，
 * 他却还占着一个排位号，后面的人号码都往后推一位。在店的算离店，记一条下牌。
 */
export async function signOutOnDeactivate(tx: Tx, deps: Deps, t: { id: number; label: string }, staffId: number, at: Date) {
  const [busy] = await tx<{ sessionNo: string; status: string }[]>`
    SELECT s.session_no, s.status FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${t.id} AND s.status IN ('waiting', 'serving') AND v.status = 'open' LIMIT 1`;
  if (busy) {
    throw conflict('TECHNICIAN_BUSY', `${t.label}${busy.status === 'serving' ? '正在钟上' : '还有派了没上的钟'}（${busy.sessionNo}），先下钟、转钟或取消派钟再停用`);
  }
  const today = await businessDate(tx, deps, at);
  const [row] = await tx<{ businessDate: string; state: TechState; queueKey: string; rejectStreak: number }[]>`
    SELECT business_date::text AS business_date, state, queue_key, reject_streak FROM technician_status WHERE technician_id = ${t.id}`;
  if (!row || row.businessDate !== today || row.state === 'off') return;
  await writeStatus(tx, t.id, today, { state: 'off', queueKey: new Date(row.queueKey), rejectStreak: row.rejectStreak }, staffId, at);
  if (row.state === 'on' || row.state === 'rest') await locateSignOut(tx, t.id, { at, staffId });
  await logEvent(tx, { technicianId: t.id, kind: 'sign_out', detail: { from: row.state, reason: '停用' }, staffId, businessDate: today, at });
}

const CallInput = z.object({
  technicianId: z.number().int().positive(),
  /** 叫的是哪一张钟单（念它的房间）；不带的念这位技师手上先派的那一张，没有就只念排位 */
  sessionId: z.number().int().positive().nullish(),
});

/** 手动叫号（8.1.15）：再叫一次这位技师。只记一条叫号（只追加），不动排位与钟单；主播报终端取看板时念 */
export async function callTechnician(deps: Deps, raw: unknown, ctx: OpContext) {
  const { technicianId, sessionId } = parse(CallInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    const t = (await loadTechnicians(tx, [technicianId])).get(technicianId);
    if (!t || !t.active) throw notFound('技师不存在或已停用');
    const today = await businessDate(tx, deps, at);
    const statuses = await statusMap(tx, today);
    const s = statuses.get(t.id) ?? offStatus;
    const why = t.suspendedAt ? '停牌中' : s.state === 'leave' ? '今天休假' : s.state === 'off' ? '今天还没上牌' : null;
    if (why) throw unprocessable('TECHNICIAN_NOT_ON', `${t.techNo} 号 ${t.name}${why}，不能叫号`);
    const [session] = await tx<{ id: number; code: string | null; displayName: string | null }[]>`
      SELECT s.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name FROM technician_sessions s JOIN visits v ON v.id = s.visit_id LEFT JOIN spaces sp ON sp.id = s.space_id
      WHERE s.technician_id = ${t.id} AND s.status IN ('waiting', 'serving') AND v.status = 'open' ${sessionId ? tx`AND s.id = ${sessionId}` : tx``}
      ORDER BY (s.status = 'waiting') DESC, s.id LIMIT 1`;
    if (sessionId && !session) throw conflict('SESSION_CLOSED', '这张钟单已经结束，或者不是这位技师的，请刷新');
    await recordCall(tx, {
      technician: t,
      sessionId: session?.id ?? null,
      kind: 'manual',
      position: s.state === 'on' ? (queuePositions(statuses, await loadTechnicians(tx)).get(t.id) ?? null) : null,
      room: spokenRoom(session?.code ? { code: session.code, displayName: session.displayName } : null),
      businessDate: today,
      staffId: ctx.actor.id,
      at,
    });
  });
  return clockroomBoard(deps.sql, deps);
}

// ───────────────────────── 看板与日志 ─────────────────────────

export async function clockroomBoard(db: Db, deps: Deps): Promise<ClockroomBoard> {
  const [now] = await db<{ now: string }[]>`SELECT now() AS now`;
  const at = new Date(now!.now);
  const today = await businessDate(db, deps, at);
  const rules = await loadClockroomRules(db);
  const techRules = await loadTechnicianRules(db);
  const statuses = await statusMap(db, today);
  const techs = await loadTechnicians(db);
  const positions = queuePositions(statuses, techs);
  const bookingHints = await upcomingTechnicianBookings(db, at);
  const sessions = await db<
    (Omit<BoardSession, 'plannedEnd' | 'guest' | 'space'> & { memberName: string | null; guestLabel: string; spaceId: number | null; spaceCode: string | null; spaceName: string | null })[]
  >`
    SELECT s.id, s.session_no, s.technician_id, t.tech_no, t.name AS tech_name, s.visit_id, h.code AS tag_code, v.zone,
           m.name AS member_name, v.guest_label, s.item_id, i.name AS item_name, s.call_type, s.clocks, s.minutes, s.status, s.created_at, s.started_at,
           s.space_id, s.space_version, coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name,
           EXISTS (SELECT 1 FROM technician_session_changes c WHERE c.session_id = s.id OR c.new_session_id = s.id) AS changed,
           (s.tag_check AND s.tag_checked_at IS NULL) AS needs_tag_check
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id JOIN visits v ON v.id = s.visit_id
    JOIN hand_tags h ON h.id = v.tag_id JOIN service_items i ON i.id = s.item_id LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.status IN ('waiting', 'serving') AND v.status = 'open' AND v.store_id = ${currentStoreId()}
    ORDER BY (s.status = 'serving') DESC, coalesce(s.started_at, s.created_at), s.id`;
  const clocks = await db<{ technicianId: number; callType: CallType; clocks: number }[]>`
    SELECT technician_id, call_type, sum(quantity)::int AS clocks FROM bill_lines
    WHERE technician_id IS NOT NULL AND status = 'active' AND business_date = ${today} GROUP BY 1, 2`;
  const todayOf = (id: number) => clocks.filter((c) => c.technicianId === id).reduce((n, c) => n + c.clocks, 0);
  // 待派钟（8.0.8，A01）：客人在店、还没有技师的技师明细，按点单先后
  const pending = await db<(Omit<PendingLine, 'guest' | 'postedAt'> & { memberName: string | null; guestLabel: string; postedAt: string })[]>`
    SELECT l.id AS line_id, v.id AS visit_id, h.code AS tag_code, v.zone, m.name AS member_name, v.guest_label, l.item_id, l.name AS item_name,
           l.tier, l.quantity, l.amount, l.posted_at, st.display_name AS posted_by_name
    FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id JOIN hand_tags h ON h.id = v.tag_id
    JOIN staff st ON st.id = l.posted_by LEFT JOIN members m ON m.id = v.member_id
    WHERE l.source = 'therapist' AND l.status = 'active' AND l.technician_id IS NULL AND l.item_id IS NOT NULL AND v.status = 'open'
      AND v.store_id = ${currentStoreId()}
    ORDER BY l.posted_at, l.id`;
  // 8.1.15：组别、今天的排班、休假单，筛选用的类型与项目分类，叫号与主播报终端
  const groups = await groupNames(db);
  const schedule = await scheduleOn(db, today);
  const categories = await db<{ category: string }[]>`
    SELECT coalesce(nullif(category, ''), '其他') AS category FROM service_items WHERE technician_required AND active GROUP BY 1 ORDER BY min(sort_order), min(id)`;
  const board: BoardTechnician[] = [...techs.values()]
    .filter((t) => t.active || sessions.some((s) => s.technicianId === t.id))
    .map((t) => {
      const st = statuses.get(t.id) ?? offStatus;
      const mine = sessions.filter((s) => s.technicianId === t.id);
      const serving = mine.find((s) => s.status === 'serving');
      const first = serving ?? mine[0];
      const day = schedule.get(t.id);
      const leave = st.approvedLeave;
      return {
        ...t,
        state: st.state,
        position: st.state === 'on' ? (positions.get(t.id) ?? null) : null,
        booking: bookingHints.get(t.id) ?? null,
        busy: first ? { sessionId: first.id, status: first.status } : null,
        waiting: mine.filter((s) => s.status === 'waiting').length,
        todayClocks: todayOf(t.id),
        rejectStreak: st.rejectStreak,
        groupName: t.groupId === null ? null : (groups.get(t.groupId) ?? null),
        shiftToday: day?.shift ?? null,
        restToday: day?.rest ?? false,
        approvedLeave: leave ? { id: leave.id, fromDate: leave.fromDate, toDate: leave.toDate, leaveType: leave.leaveType } : null,
      };
    });
  return {
    serverTime: at.toISOString(),
    businessDate: today,
    rules,
    techRules,
    technicians: board,
    sessions: sessions.map(({ memberName, guestLabel, spaceId, spaceCode, spaceName, ...s }) => ({
      ...s,
      space: spaceId !== null ? { id: spaceId, code: spaceCode!, displayName: spaceName! } : null,
      createdAt: new Date(s.createdAt).toISOString(),
      startedAt: s.startedAt ? new Date(s.startedAt).toISOString() : null,
      plannedEnd: s.startedAt ? new Date(new Date(s.startedAt).getTime() + s.minutes * 60_000).toISOString() : null,
      guest: memberName ?? (guestLabel || `${ZONE_LABELS[s.zone].title}散客`),
    })),
    pending: pending.map(({ memberName, guestLabel, ...p }) => ({ ...p, guest: memberName ?? (guestLabel || `${ZONE_LABELS[p.zone].title}散客`) })),
    today: {
      clocks: clocks.reduce((n, c) => n + c.clocks, 0),
      designated: clocks.filter((c) => c.callType === 'designated').reduce((n, c) => n + c.clocks, 0),
      rotation: clocks.filter((c) => c.callType === 'rotation').reduce((n, c) => n + c.clocks, 0),
      call: clocks.filter((c) => c.callType === 'call').reduce((n, c) => n + c.clocks, 0),
    },
    kinds: await loadTechnicianKinds(db),
    categories: categories.map((c) => c.category),
    calls: await recentCalls(db, at),
    announcer: await announcerClaim(db),
  };
}

// ───────────────────────── 路由 ─────────────────────────

export const DispatchInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number().int().positive(),
  itemId: z.number().int().positive(),
  tier: z.enum(['standard', 'professional', 'premium']).optional(),
  quantity: z.number().int().min(1, '钟数至少为 1').max(9, '一次最多派 9 个钟'),
  technicianId: z.number().int().positive(),
  callType: z.enum(CALL_TYPES),
  startNow: z.boolean().default(true),
  skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
  /** 服务的房间（v0.7.16，可不选）；不带时与升级前的请求完全相同（幂等摘要不变） */
  spaceId: z
    .number()
    .int()
    .positive()
    .nullish()
    .transform((v) => v ?? undefined),
  /** 预约到店派钟（8.0.8，A04）；不带时与升级前的请求完全相同（幂等摘要不变） */
  bookingId: z
    .number()
    .int()
    .positive()
    .nullish()
    .transform((v) => v ?? undefined),
  expectedTotal: positiveCents('本次合计'),
});

export const ExtendInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  quantity: z.number().int().min(1, '加钟至少 1 个').max(9, '一次最多加 9 个钟'),
  expectedTotal: positiveCents('本次合计'),
});

/**
 * 加钟要挂的那一条明细：同一位客人、同一个项目、同一个价格档（按钟单第一条明细）、原技师；上钟方式按规则（加钟记为点钟，或照原来的）。
 * 只读地核对钟单在上钟中——挂账的事务里锁住钟单以后还会再核对一次。钟房的加钟与房态中心的续钟共用
 */
export async function extensionLine(db: Db, sessionId: number, quantity: number, opts: { remapTier?: boolean } = {}) {
  const [s] = await db<{ visitId: number; itemId: number; technicianId: number; callType: CallType; status: string; tier: PriceTier | null }[]>`
    SELECT s.visit_id, s.item_id, s.technician_id, s.call_type, s.status,
           (SELECT l.tier FROM bill_lines l WHERE l.session_id = s.id ORDER BY l.id LIMIT 1) AS tier
    FROM technician_sessions s WHERE s.id = ${sessionId} AND s.store_id = ${currentStoreId()}`;
  if (!s) throw notFound('钟单不存在');
  if (s.status !== 'serving') throw conflict('SESSION_NOT_SERVING', '只有上钟中的钟单可以加钟');
  const rules = await loadClockroomRules(db);
  const callType: CallType = rules.extensionAsDesignated ? 'designated' : s.callType;
  // 上钟以后项目的价格档可能变了（全品类价目表把原有的双价项目换成「专业 / 优选」两档，PC28）：原来那一档没了的，
  // 「标准」改按「专业」加（价目表把专业价写在标准档上，同一个价），别的没了的不带档、按项目的默认档
  let tier = s.tier ?? undefined;
  if (tier && opts.remapTier !== false) {
    const tiers = new Set((await db<{ tier: PriceTier }[]>`SELECT tier FROM service_item_prices WHERE item_id = ${s.itemId}`).map((r) => r.tier));
    if (!tiers.has(tier)) tier = tier === 'standard' && tiers.has('professional') ? 'professional' : undefined;
  }
  return { visitId: Number(s.visitId), line: { itemId: Number(s.itemId), quantity, tier, technicianId: Number(s.technicianId), callType } };
}

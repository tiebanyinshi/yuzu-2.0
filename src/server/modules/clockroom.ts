// 钟房（S6 第二步，v0.7.1）：技师上牌与轮钟队列、派钟、上钟 / 下钟计时、加钟、退钟与取消、钟房日志。
//
// 钱只在账单明细里：派钟、加钟都走前台挂账（frontdesk/bills.ts 的 postCharges，同一个事务里建钟单），退钟、取消作废明细。
// 钟单（technician_sessions）只记钟数、计划时长与状态；技师在钟上还是空闲由钟单推出来，客人离店后他的钟单不再占着他。
//
// 并发：所有改排位的操作先拿同一把「技师队列」咨询锁，再锁钟单与技师状态行；挂账、作废时排在「来访 → 账单 → 明细」之后
// （前台的加锁顺序：手牌 → 同行组 → 来访 → 账单 → 钟单与技师状态 → 会员），不会反向加锁。
// 服务的房间（v0.7.16 房态图）：派钟在技师队列之后、建钟单之前给房间（空间台账的一行）加共享锁；换房间只锁钟单一行、再给房间加共享锁。
// 空间台账停用空间、改业态时锁空间一行（排他）再查里面还没结束的钟单，不锁钟单，不会反向加锁。

import { isPartyHostType, takesSessions } from '@shared/room-center';
import { z } from 'zod';
import { CALL_TYPES, canServe, gradeLabel, TECH_TIER_LABELS, technicianText, tierFor, unlistedText, type CallType, type Technician, type TechnicianBookingHint } from '@shared/technicians';
import type { PriceTier } from '@shared/catalog';
import { ZONE_LABELS } from '@shared/frontdesk';
import { DEFAULT_CLOCKROOM_RULES, designatedToEndAt, plannedEndIso, startOverdueAlertsOf } from '@shared/clockroom';
import type { BoardSession, BoardTechnician, ClockEventKind, ClockroomBoard, ClockroomRules, PendingLine, TechState } from '@shared/clockroom';
import type { ClockSpace } from '@shared/floormap';
import { spaceLabel, TECHNICIAN_BUSINESS_TYPES } from '@shared/spaces';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps, OpContext } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { NO_REASON, optionalReason, parse } from '../lib/validate';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, nextDocNo, runIdempotent, saveKey, setTxTimeouts } from './frontdesk/common';
import { loadPricedItems } from './pricing';
import { loadTechnicianKinds, loadTechnicianRules, loadTechnicians } from './technicians';
import { announcerClaim, recentCalls, recordCall, spokenRoom } from './clock-calls';
import { approvedLeavesOn, groupNames, scheduleOn, type ApprovedLeave } from './technician-day';
import { assertTechnicianNotBooked, bookedTechnicianIds, upcomingTechnicianBookings } from './booking-guard';
import { locateSession, locateSessionEnd, locateSignIn, locateSignOut } from './locations';
import { settingRow } from '../lib/store-settings';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { assertSpaceNotInMaintenance } from './room-state';
import { applyItemChange, assertCanVoidSession, mixedSessionMinutes, voidAnchor } from './clockroom-change';
import { awayInfo } from './clockroom-away';
import { releaseQueued } from './room-center-queue';
import { assertLinesFitSpace, assertSessionFitsSpace } from './room-waits';
import { markPrepLateOnStart, prepDeadline } from './clockroom-prep';
import { endPauseLocked, pausedSql } from './clockroom-pause';
import type { SessionLine, SessionPostOptions } from './clockroom-types';
import { crossedIntoNext, shiftEndMark } from './clockroom-shift-end';
import { armMobileDispatchTx } from './clockroom-mobile-timeout';
import { notifyClockEventTx } from './tech-mobile';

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
  /** 整班下班记了「下钟后下牌」（技师 12.02）：手上的钟都结束后自动下牌。只管当天 */
  offAfter?: boolean;
  /** 整班下班记了加班、留在牌上（技师 12.02）。只管当天 */
  overtime?: boolean;
}

/**
 * 当天记下的上牌状态（不看休假单）；换了营业日没有重新上牌的按「未上牌」。
 * 只读当前门店的技师（8.1.37）：上牌状态表每位技师一行、不带门店，不按技师的门店筛的话，第二家店的排位会把别店在岗的人也排进来
 * ——排位号、叫号念的号偏大，轮钟「该派给谁」还会撞上查不到的技师。停用的技师也不进排位（停用时会改成未上牌，这里兜底）。
 */
async function recordedStatusMap(db: Db, today: string): Promise<Map<number, Status>> {
  const rows = await db<{ technicianId: number; businessDate: string; state: TechState; queueKey: string; rejectStreak: number; offAfterSession: boolean; overtime: boolean }[]>`
    SELECT ts.technician_id, ts.business_date::text AS business_date, ts.state, ts.queue_key, ts.reject_streak, ts.off_after_session, ts.overtime
    FROM technician_status ts JOIN technicians t ON t.id = ts.technician_id
    WHERE t.store_id = ${currentStoreId()} AND t.active`;
  return new Map(
    rows.map((r) => [
      r.technicianId,
      r.businessDate === today
        ? { state: r.state, queueKey: new Date(r.queueKey), rejectStreak: r.rejectStreak, offAfter: r.offAfterSession, overtime: r.overtime }
        : { state: 'off' as const, queueKey: null, rejectStreak: 0 },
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

/**
 * 写今天的上牌状态。「下钟后下牌」「加班」两个当天标记跟着 s 走（技师 12.02）：照着原状态改的（{ ...status, … }）原样留着，
 * 新建的状态（上牌、全部上牌、休假到期上牌）不带就是清掉；下牌、休假、停牌由调用方明确清掉
 */
export async function writeStatus(tx: Tx, technicianId: number, today: string, s: Status, staffId: number, at: Date) {
  await tx`
    INSERT INTO technician_status (technician_id, business_date, state, queue_key, reject_streak, off_after_session, overtime, updated_at, updated_by)
    VALUES (${technicianId}, ${today}, ${s.state}, ${s.queueKey ?? at}, ${s.rejectStreak}, ${s.offAfter ?? false}, ${s.overtime ?? false}, ${at}, ${staffId})
    ON CONFLICT (technician_id) DO UPDATE SET business_date = EXCLUDED.business_date, state = EXCLUDED.state, queue_key = EXCLUDED.queue_key,
      reject_streak = EXCLUDED.reject_streak, off_after_session = EXCLUDED.off_after_session, overtime = EXCLUDED.overtime,
      updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`;
}

/** 这位技师手上还有没结束的钟（在钟上，或派了没上；客人还在店） */
export async function busySessionOf(tx: Tx, technicianId: number) {
  const [busy] = await tx<{ sessionNo: string; status: 'waiting' | 'serving' }[]>`
    SELECT s.session_no, s.status FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${technicianId} AND s.status IN ('waiting', 'serving') AND v.status = 'open' ORDER BY (s.status = 'serving') DESC, s.id LIMIT 1`;
  return busy ?? null;
}

/**
 * 整班下班记了「下钟后下牌」的（技师 12.02）：手上的钟都结束了就下牌，钟房日志记「整班下班：下钟后自动下牌」。
 * 12.13 第 6 条：班次结束自动记的，日志写「班次结束·自动下牌」；下钟时已进了下一个班次的不下牌、留在牌上（TO13，人工下牌）。
 * 调用前已拿技师队列锁、钟单已收尾、技师状态已写好；只看当天记下的状态。返回下了牌没有（调用方据此记位置：下钟即离店）
 */
export async function signOutIfDone(tx: Tx, technicianId: number, today: string, actor: Actor, at: Date): Promise<boolean> {
  const s = (await recordedStatusMap(tx, today)).get(technicianId);
  if (!s?.offAfter || s.state === 'off') return false;
  if (await busySessionOf(tx, technicianId)) return false;
  const mark = await shiftEndMark(tx, technicianId, today);
  const shift = mark ? { auto: 'shift_end', shiftId: mark.shiftId, shift: mark.shift } : { auto: 'shift_off' };
  if (crossedIntoNext(mark, at)) {
    await writeStatus(tx, technicianId, today, { ...s, offAfter: false }, actor.id, at);
    await logEvent(tx, { technicianId, kind: 'roll', detail: { ...shift, kept: mark!.nextShift ?? '' }, staffId: actor.id, businessDate: today, at });
    return false;
  }
  await writeStatus(tx, technicianId, today, { state: 'off', queueKey: s.queueKey, rejectStreak: s.rejectStreak }, actor.id, at);
  await logEvent(tx, { technicianId, kind: 'sign_out', detail: { ...shift, from: s.state }, staffId: actor.id, businessDate: today, at });
  return true;
}

export async function logEvent(
  tx: Tx,
  e: { technicianId: number | null; sessionId?: number | null; kind: ClockEventKind; detail?: Record<string, unknown>; staffId: number; businessDate: string; at: Date },
) {
  await tx`
    INSERT INTO technician_events (technician_id, session_id, kind, detail, business_date, staff_id, created_at)
    VALUES (${e.technicianId}, ${e.sessionId ?? null}, ${e.kind}, ${tx.json((e.detail ?? {}) as never)}, ${e.businessDate}, ${e.staffId}, ${e.at})`;
  await notifyClockEventTx(tx, e);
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
export function queuePositions(statuses: Map<number, Status>, techs: Map<number, Pick<Technician, 'kind'>>): Map<number, number> {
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

export type { SessionLine, SessionPostOptions } from './clockroom-types';

interface ServiceSpace {
  id: number;
  code: string;
  displayName: string;
}

/**
 * 服务的房间（v0.7.16）：空间台账里在用、可售的技师服务类空间。加共享锁：与空间台账停用空间、改业态（排他锁）串行，
 * 停用时就看得到刚派进这间的钟单。房间满了不拦（容量只是参考，待确认），选房间时页面上显示占用。
 * 开着的轰趴房（使用单在计时）也算（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 59 节：开了房才给房里的客人安排康美项目）；
 * 这里只读一下有没有开着的使用单、不锁它——房态中心登记时已经在房态行锁里核对过（PARTY_NOT_OPEN），别的路子（补排、加项目、换技师）跟着那一单走
 */
/** 这间（轰趴房）有没有开着的使用单 */
async function partyOpen(tx: Tx, spaceId: number): Promise<boolean> {
  const [u] = await tx`SELECT 1 FROM space_usages WHERE space_id = ${spaceId} AND status = 'open' AND store_id = ${currentStoreId()} LIMIT 1`;
  return !!u;
}

export async function lockServiceSpace(tx: Tx, spaceId: number): Promise<ServiceSpace> {
  const [sp] = await tx<(ServiceSpace & { businessType: string; active: boolean; sellable: boolean })[]>`
    SELECT id, coalesce(bed_no, code) AS code, display_name, business_type, active, sellable FROM spaces WHERE id = ${spaceId} AND store_id = ${currentStoreId()} FOR SHARE`;
  if (!sp) throw notFound('房间不存在，请刷新后重新选择');
  const name = spaceLabel(sp.code, sp.displayName);
  if (!sp.active) throw conflict('SPACE_INACTIVE', `房间 ${name} 已停用，请换一间`);
  // 休息大厅的床位也能派钟（福田店 FT-16：大厅开单选床位），开着的轰趴房也能；与空间台账改业态、每日自检同一条（takesSessions，#680）
  if (!takesSessions(sp.businessType, isPartyHostType(sp.businessType) && (await partyOpen(tx, sp.id)))) {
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
    // 店主 2026-12-15 需求 4：钟房派钟、补派、加项目、换工种派进这间房的项目，要是这间房能做的（只读，不加锁）
    if (!options.dispatch?.itemChecked) await assertLinesFitSpace(tx, space.id, args.lines);
  }
  const rules = await loadClockroomRules(tx);
  const today = await businessDate(tx, deps, at);
  const durations = new Map(
    (
      await tx<{ id: number; durationMinutes: number | null; prepMinutes: number | null; name: string }[]>`
      SELECT id, duration_minutes, prep_minutes, name FROM service_items WHERE id IN ${tx([...new Set(args.lines.map((l) => l.itemId))])}`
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
      if (s.visitId !== args.visitId || s.technicianId !== l.technicianId || s.itemId !== l.itemId) {
        throw conflict('SESSION_MISMATCH', '加钟的技师、项目或客人与钟单不一致，请刷新后重试');
      }
      // 加的这段时间不能和这位技师的预约重叠（测试会话 ded1958 的 P2）
      const [cur] = await tx<{ endsAt: Date }[]>`
        SELECT coalesce(started_at, ${at}) + make_interval(mins => minutes) + ${pausedSql(tx, at)} AS ends_at FROM technician_sessions WHERE id = ${s.id}`;
      const addMinutes = l.plannedMinutes ?? perClock(l.itemId) * l.quantity;
      const from = new Date(cur!.endsAt).getTime();
      const t = (await loadTechnicians(tx, [s.technicianId])).get(s.technicianId);
      await assertTechnicianNotBooked(tx, {
        technicianId: s.technicianId,
        techLabel: t ? `${t.techNo} 号 ${t.name}` : '这位技师',
        from,
        to: from + addMinutes * 60_000,
        memberId: await visitMember(tx, args.visitId),
        timeZone: deps.config.timezone,
      });
      await tx`UPDATE technician_sessions SET clocks = clocks + ${l.quantity}, minutes = minutes + ${addMinutes} WHERE id = ${s.id}`;
      await logEvent(tx, {
        technicianId: s.technicianId,
        sessionId: s.id,
        kind: 'extend',
        detail: { clocks: l.quantity, callType: l.callType, ...(l.extendMode ? { extendMode: l.extendMode, minutes: addMinutes } : {}) },
        staffId: actor.id,
        businessDate: today,
        at,
      });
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

    if (options.backfill || options.supplement) {
      // 补录的纸质单：服务早已做完，直接记为已下钟，不动排位（按纸质单上的时刻上钟）；
      // 收银台补单（店主 2026-12-16）：客人做完了才补挂，同样记为已下钟、不动排位，上钟时刻按挂账这一刻倒推计划时长
      const sessionNo = await nextDocNo(tx, 'technician_session', 'ZD', date);
      const startedAt = options.backfill ? at : new Date(at.getTime() - minutes * 60_000);
      const endedAt = options.backfill ? new Date(Math.min(at.getTime() + minutes * 60_000, Date.now())) : at;
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO technician_sessions (session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, business_date,
                                         created_by, created_at, started_by, started_at, ended_by, ended_at)
        VALUES (${sessionNo}, ${t.id}, ${args.visitId}, ${l.itemId}, ${l.callType}, ${l.quantity}, ${minutes}, 'done', ${date},
                ${actor.id}, ${at}, ${actor.id}, ${startedAt}, ${actor.id}, ${endedAt})
        RETURNING id`;
      await logEvent(tx, {
        technicianId: t.id,
        sessionId: row!.id,
        kind: 'dispatch',
        detail: { item: item.name, clocks: l.quantity, callType: l.callType, tag: args.tagCode, ...(options.backfill ? { backfill: true } : { supplement: true }) },
        staffId: actor.id,
        businessDate: today,
        at: new Date(),
      });
      ids.push(row!.id);
      continue;
    }

    // 未挂牌（1205-10）、停牌、休假（8.0.8，B01）：前台挂账选技师、钟房派钟、房态安排都不能选（补录纸质单、加钟、换项目除外）
    if (!t.listed) throw unprocessable('TECHNICIAN_UNLISTED', unlistedText(t));
    if (t.suspendedAt) throw unprocessable('TECHNICIAN_SUSPENDED', `${t.techNo} 号 ${t.name}停牌中（${t.suspendedReason ?? ''}），复牌后才能派钟`);
    if (status.state === 'leave') throw unprocessable('TECHNICIAN_ON_LEAVE', `${t.techNo} 号 ${t.name}今天休假，请换一位技师`);
    // 12.13 第 6 条：记了「下钟后下牌」的（班次结束、整班下班时还在钟上）不再接新的派钟、轮钟（加钟、换项目不走这里）
    if (status.offAfter && status.state !== 'off') throw unprocessable('TECHNICIAN_OFF_AFTER', `${t.techNo} 号 ${t.name}已到下班（下钟后下牌），不再接新的钟，请换一位技师`);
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
        const itemShape = { id: l.itemId, category: cat!.category, prices: prices.length ? prices : [{ tier: 'standard' as const }] };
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
            techs.get(id)!.listed &&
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
    // 12.08 第 2 批：泡池派钟先进「准备中」，记下准备截止，确认到岗才上钟（clockroom-prep.ts）
    const prepUntil = start && options.dispatch?.prep ? await prepDeadline(tx, rules, item.prepMinutes, args.visitId, at) : null;
    if (prepUntil) start = false;

    // 排位：轮钟派钟时排到队尾（默认）；点钟按规则不动牌 / 算一轮；「点钟期间轮到就排尾」在派轮钟时处理排在前面、正在上点钟的技师
    const before = status.queueKey;
    if (status.state === 'on') {
      const toEnd = (l.callType === 'rotation' && rules.afterRotation === 'dispatch') || (l.callType === 'designated' && designatedToEndAt(rules) === 'dispatch');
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
      SELECT max(coalesce(started_at, ${at}) + make_interval(mins => minutes) + ${pausedSql(tx, at)}) AS free_at FROM technician_sessions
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
                                       queue_key_before, created_by, created_at, started_by, started_at, space_id, booking_id, tag_check, prep_until)
      VALUES (${sessionNo}, ${t.id}, ${args.visitId}, ${l.itemId}, ${l.callType}, ${l.quantity}, ${minutes}, ${start ? 'serving' : 'waiting'}, ${date},
              ${before}, ${actor.id}, ${at}, ${start ? actor.id : null}, ${start ? at : null}, ${space?.id ?? null}, ${bookingId}, ${!!options.dispatch?.tagCheck}, ${prepUntil})
      RETURNING id`,
    );
    const mobilePending =
      !start &&
      space !== null &&
      (await armMobileDispatchTx(tx, {
        sessionId: row!.id,
        sessionNo,
        technicianId: t.id,
        itemName: item.name,
        clocks: l.quantity,
        callType: l.callType,
        tagCode: args.tagCode,
        roomLabel: spaceLabel(space.code, space.displayName),
        staffId: actor.id,
        at,
      }));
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
        ...(mobilePending ? { mobilePending: true } : {}),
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

export const lockSession = async (tx: Tx, id: number) =>
  (
    await tx<SessionRow[]>`
      SELECT id, session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, queue_key_before, started_at, space_id, booking_id,
             tag_check, tag_checked_at
      FROM technician_sessions WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`
  )[0];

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
  // 包房终端暂停计时（迁移 990）：退钟时还在暂停的，这一次暂停一并结束（暂停只能在上钟中）
  if (rejected) await endPauseLocked(tx, s.id, actor, at, '退钟时结束');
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
  // 技师 12.02：整班下班时记了「下钟后下牌」的，手上的钟都结束了就下牌
  const gone = await signOutIfDone(tx, s.technicianId, today, actor, at);
  // 实时位置（v0.7.17）：上了钟被退钟，技师回休息区（没设的离开那间房）；没上钟的取消不动；下了牌的离店。
  // 业务行（钟单、技师状态）都锁好、写好之后最后记，之后不再等别的业务锁
  if (rejected) await locateSessionEnd(tx, [{ id: s.id, technicianId: s.technicianId, spaceId: s.spaceId, signedOut: gone }], { at, staffId: actor.id });
  else if (gone) await locateSignOut(tx, s.technicianId, { at, staffId: actor.id });
}

// ───────────────────────── 上钟、下钟、退钟 / 取消 ─────────────────────────

/** 客人已离店、却还记着在钟上的钟单：按离店时刻自动下钟（钟房忘了点下钟时，不再占着技师） */
export async function closeStale(tx: Tx, deps: Deps, technicianId: number, actor: Actor, at: Date) {
  const stale = await tx<{ id: number; closedAt: string | null }[]>`
    SELECT s.id, v.closed_at FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${technicianId} AND s.status = 'serving' AND v.status <> 'open' FOR UPDATE OF s`;
  const today = await businessDate(tx, deps, at);
  for (const s of stale) {
    const end = s.closedAt ? new Date(s.closedAt) : at;
    await endPauseLocked(tx, s.id, actor, end, '客人已离店，自动结束');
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
    await startLocked(tx, deps, s, ctx.actor, at);
  });
  return clockroomBoard(deps.sql, deps);
}

/**
 * 上钟（已拿技师队列锁、已锁这张钟单）：核对、开始计时、记事件与位置。
 * 泡池准备超时「自动上钟」在标记超时的同一个事务里调（clockroom-prep.ts），中断了整笔回滚、下一分钟重来
 */
export async function startLocked(tx: Tx, deps: Deps, s: SessionRow, actor: Actor, at: Date) {
  if (s.status !== 'waiting') throw conflict('SESSION_NOT_WAITING', `钟单 ${s.sessionNo} 已${s.status === 'serving' ? '上钟' : '结束'}，请刷新`);
  // 8.2.37 第五项：房态中心派出的钟要技师到房核对手牌（「到房核对」），核对通过才开始计时；这里不能直接上钟
  if (s.tagCheck && !s.tagCheckedAt) throw conflict('TAG_CHECK_REQUIRED', `钟单 ${s.sessionNo} 要技师到房与客人核对手牌后才能开始计时：请点「到房核对」`);
  const [v] = await tx<{ status: string; visitNo: string }[]>`SELECT status, visit_no FROM visits WHERE id = ${s.visitId}`;
  if (v!.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${v!.visitNo} 已离店，不能再上钟`);
  await closeStale(tx, deps, s.technicianId, actor, at);
  const [other] = await tx<{ sessionNo: string }[]>`
    SELECT session_no FROM technician_sessions WHERE technician_id = ${s.technicianId} AND status = 'serving' AND id <> ${s.id}`;
  if (other) throw conflict('TECHNICIAN_BUSY', `这位技师还在钟单 ${other.sessionNo} 上，请先下钟`);
  await tx`UPDATE technician_sessions SET status = 'serving', started_at = ${at}, started_by = ${actor.id}, mobile_dispatch_status = CASE WHEN mobile_dispatch_status = 'pending' THEN 'accepted' ELSE mobile_dispatch_status END, mobile_accepted_at = CASE WHEN mobile_dispatch_status = 'pending' AND mobile_accepted_at IS NULL THEN ${at} ELSE mobile_accepted_at END, mobile_accepted_by = CASE WHEN mobile_dispatch_status = 'pending' AND mobile_accepted_by IS NULL THEN ${actor.id} ELSE mobile_accepted_by END WHERE id = ${s.id}`;
  await markPrepLateOnStart(tx, s.id, at);
  await logEvent(tx, { technicianId: s.technicianId, sessionId: s.id, kind: 'start', staffId: actor.id, businessDate: await businessDate(tx, deps, at), at });
  // 实时位置（v0.7.17）：技师与客人在钟单记的房间
  await locateSession(tx, s.id, 'session_start', { at, staffId: actor.id });
}

/**
 * 下钟（钟单已锁、已拿技师队列锁）：记实际时长；轮钟按规则排到队尾，连续被退钟的次数清零。
 * auto 为自动下钟的原因；还没上钟的（只有结账时一起收尾才会）上钟、下钟都记在这一刻，实际 0 分钟。
 */
export async function finishLocked(tx: Tx, deps: Deps, s: SessionRow, actor: Actor, at: Date, auto?: string, locate = true): Promise<boolean> {
  const start = s.startedAt ? new Date(s.startedAt) : at;
  const end = new Date(Math.max(at.getTime(), start.getTime()));
  // 包房终端暂停计时（迁移 990）：下钟时还在暂停的，这一次暂停到下钟为止；记的实际分钟不算暂停的时间
  await endPauseLocked(tx, s.id, actor, end, auto ? `${auto}，自动结束` : '下钟时结束');
  const [paused] = await tx<{ pausedSeconds: number }[]>`SELECT paused_seconds FROM technician_sessions WHERE id = ${s.id}`;
  await tx`
    UPDATE technician_sessions SET status = 'done', started_at = ${start}, started_by = coalesce(started_by, ${actor.id}), ended_at = ${end}, ended_by = ${actor.id}
    WHERE id = ${s.id}`;
  const today = await businessDate(tx, deps, at);
  const pausedSeconds = Number(paused?.pausedSeconds ?? 0);
  const actual = Math.max(0, Math.round((end.getTime() - start.getTime() - pausedSeconds * 1000) / 60_000));
  await logEvent(tx, {
    technicianId: s.technicianId,
    sessionId: s.id,
    kind: 'finish',
    detail: { minutes: actual, planned: s.minutes, ...(pausedSeconds > 0 ? { pausedMinutes: Math.round(pausedSeconds / 60) } : {}), ...(auto ? { auto } : {}) },
    staffId: actor.id,
    businessDate: today,
    at,
  });
  const rules = await loadClockroomRules(tx);
  const status = (await statusMap(tx, today)).get(s.technicianId) ?? offStatus;
  if (status.state !== 'off') {
    // 8.1.38：客人指定挑选（点钟）的下钟后排到队尾；加钟记在同一张钟单上，跟着这张钟单的叫法走，不另算
    const toEnd = (s.callType === 'rotation' && rules.afterRotation === 'finish') || (s.callType === 'designated' && designatedToEndAt(rules) === 'finish');
    await writeStatus(tx, s.technicianId, today, { ...status, queueKey: toEnd ? at : status.queueKey, rejectStreak: 0 }, actor.id, at);
  }
  // 技师 12.02：整班下班时记了「下钟后下牌」的，手上的钟都结束了就下牌
  const gone = await signOutIfDone(tx, s.technicianId, today, actor, at);
  // 实时位置（v0.7.17）：在钟上的下钟，技师回休息区（没设的离开那间房）；还没上钟的（结账时一起收尾）不动；下了牌的离店。
  // 业务行（钟单、技师状态）都锁好、写好之后最后记，之后不再等别的业务锁
  if (locate && s.status === 'serving') await locateSessionEnd(tx, [{ id: s.id, technicianId: s.technicianId, spaceId: s.spaceId, signedOut: gone }], { at, staffId: actor.id });
  return gone;
}

export async function finishSession(deps: Deps, id: number, ctx: OpContext) {
  const visitId = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const s = await lockSession(tx, id);
    if (!s) throw notFound('钟单不存在');
    if (s.status !== 'serving') throw conflict('SESSION_NOT_SERVING', `钟单 ${s.sessionNo} 不在上钟中，请刷新`);
    await finishLocked(tx, deps, s, ctx.actor, at);
    return s.visitId;
  });
  // 8.3.57 FL3（房2）：这位客人排着的钟到点了就派（各自一笔事务；派不成的记下原因，每分钟的任务再试）
  await releaseQueued(deps, { visitId: Number(visitId), actor: ctx.actor });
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
export async function settleSessionsAtCheckout(
  tx: Tx,
  deps: Deps,
  visitIds: number[],
  actor: Actor,
  at: Date,
): Promise<{ id: number; technicianId: number; spaceId: number | null; signedOut?: boolean }[]> {
  const [any] = await tx<{ id: number }[]>`SELECT id FROM technician_sessions WHERE visit_id IN ${tx(visitIds)} AND status IN ('waiting', 'serving') LIMIT 1`;
  if (!any) return [];
  await lockQueue(tx);
  const rows = await tx<SessionRow[]>`
    SELECT id, session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, queue_key_before, started_at, space_id, booking_id
    FROM technician_sessions WHERE visit_id IN ${tx(visitIds)} AND status IN ('waiting', 'serving') ORDER BY id FOR UPDATE`;
  // 实时位置在结账最后一起记（先客人离店、再技师回休息区，按固定顺序锁当前位置）：这里只返回在钟上的，
  // 与这一下因为「下钟后下牌」（技师 12.02）下了牌的技师（下钟即离店）
  const gone = new Set<number>();
  for (const r of rows) {
    if (await finishLocked(tx, deps, r, actor, at, r.status === 'waiting' ? '结账时还没上钟，按已做完记' : '结账离店', false)) gone.add(r.technicianId);
  }
  const out = rows.filter((r) => r.status === 'serving').map((r) => ({ id: r.id, technicianId: r.technicianId, spaceId: r.spaceId, signedOut: gone.has(r.technicianId) }));
  for (const r of rows) {
    if (gone.has(r.technicianId) && !out.some((o) => o.technicianId === r.technicianId)) out.push({ id: r.id, technicianId: r.technicianId, spaceId: null, signedOut: true });
  }
  return out;
}

export const VoidSessionInput = z.object({
  /** 还没上钟的（取消派钟）选填，不写记「未写原因」；上了钟的（退钟）照旧要写（店主 2026-12-04 FL6，房12） */
  reason: optionalReason(180),
});

/** 退钟（上了钟、客人不满意换人）/ 取消派钟（还没上钟）：作废这张钟单的全部明细，技师按规则回到原位 */
export async function voidSession(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const { reason: written } = parse(VoidSessionInput, raw);
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${id}`;
  if (!peek) throw notFound('钟单不存在');
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    // 来访 → 账单 → 明细 → 技师队列 → 钟单
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    // 8.3.27 结账锁单：退钟要作废明细，锁着的先解锁
    assertBillUnlocked(visit);
    await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    const [cur] = await tx<{ status: string; sessionNo: string }[]>`SELECT status, session_no FROM technician_sessions WHERE id = ${id}`;
    if (cur!.status !== 'waiting' && cur!.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${cur!.sessionNo} 已结束，不能再退钟`);
    if (cur!.status === 'serving' && !written) throw unprocessable('REASON_REQUIRED', '已经上钟的退钟请写原因（至少 2 个字）');
    const reason = written || NO_REASON;
    const text = `${cur!.status === 'serving' ? '退钟' : '取消派钟'}：${reason}`;
    const lines = await tx<{ id: number; name: string; quantity: number; amount: number; postedBy: number }[]>`
      SELECT id, name, quantity, amount, posted_by FROM bill_lines WHERE session_id = ${id} AND status = 'active' ORDER BY id FOR UPDATE`;
    const rules = await loadFrontdeskRules(tx);
    // 8.2.2：别人挂的、超过时限的，当班管理层（「超时退技师」权限）可以直接退；没有的提示走退项。时限从上钟算（店主 2026-12-04 FL6）
    assertCanVoidSession(ctx.actor, lines, await voidAnchor(tx, id), rules, at);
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
  await releaseQueued(deps, { visitId: Number(peek.visitId), actor: ctx.actor });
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
    // 店主 2026-12-15 需求 4：补选、改到的房间要能做这张钟单的项目（房态中心「换房」在那边核对）
    if (input.spaceId !== null) await assertSessionFitsSpace(tx, id, input.spaceId);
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
export async function checkTechnicianForLine(tx: Tx, line: { itemId: number; tier: PriceTier | null; name: string }, technicianId: number) {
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
    throw conflict('TECHNICIAN_TIER', `${t.techNo} 号 ${t.name}是${gradeLabel(t.grade)}，「${line.name}」这一条按${TECH_TIER_LABELS[tier]}档计价，请换一位同等级的技师（要换价格档请作废后重新点）`);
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
        noDispatch: boolean;
      }[]
    >`SELECT id, bill_id, source, status, item_id, name, tier, quantity, technician_id, session_id, no_dispatch FROM bill_lines WHERE id = ${lineId} FOR UPDATE`;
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
    // 1206-01：收银台补单时客人已经准备买单，这一行只记账、不派钟
    if (l.noDispatch) throw conflict('LINE_NO_DISPATCH', `「${l.name}」是收银台补单时记的「只记账、不派钟」，不用派钟`);
    // 8.3.57 FL3（房2）：排队的钟前一个下钟时自动派，钟房不派
    const [queued] = await tx<{ id: number }[]>`SELECT id FROM queued_clocks WHERE line_id = ${l.id} AND status = 'queued'`;
    if (queued) throw conflict('LINE_QUEUED', `「${l.name}」排在这位客人前一个钟后面，前一个下钟时自动派；要现在派请到房态点「现在就派」`);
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
 * 给新技师挂同项目同价格档同钟数的明细（金额不变）、建新钟单（回到「已派」、房间照旧，新技师上钟时重新计时：店主 2026-12-04 FL6），原技师按退钟 / 取消派钟的规则回到原位。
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
    // 8.3.27 结账锁单：转钟作废原明细、挂新明细，锁着的先解锁
    assertBillUnlocked(visit);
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
        plannedMinutes: number | null;
        clockExtendMode: string | null;
      }[]
    >`
      SELECT id, item_id, name, tier, unit_price, quantity, amount, posted_by, posted_at, business_date, clock_extension, planned_minutes, clock_extend_mode
      FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active' ORDER BY id FOR UPDATE`;
    if (lines.length === 0) throw conflict('SESSION_NO_LINES', `钟单 ${cur!.sessionNo} 没有有效的挂账，不能转钟（请刷新）`);
    const t = await checkTechnicianForLine(tx, { itemId: Number(lines[0]!.itemId), tier: lines[0]!.tier, name: lines[0]!.name }, input.technicianId);
    for (const l of lines.slice(1)) await checkTechnicianForLine(tx, { itemId: Number(l.itemId), tier: l.tier, name: l.name }, input.technicianId);
    const text = `转钟：${input.reason}`;
    // 挂了不同项目的钟单（2026-12-15 以前房态中心加钟能另选项目，PC27；留下的旧钟单照旧）：新钟单照各项目的时长合计，预约冲突也按它查（Codex 审查 9101d88）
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
          // 店主 2026-12-04「按需求方」（FL6，房12；与店主 11-28「从新技师上钟重新计时」一致）：换完回到「已派」，
          // 新技师到房（房态派的要核对手牌）或钟房点上钟时重新计时，不再接着原来的计时
          startNow: false,
          skipReason: input.skipReason,
          spaceId: old.spaceId ?? undefined,
          bookingId: old.bookingId ?? undefined,
          fixedTier: lineTier(lines[0]!.tier),
          excludeId: Number(old.technicianId),
          // 8.2.37：房态派的钟（要到房核对），换了技师的新技师到房照样要核对，核对通过才开始计时
          ...(old.tagCheck ? { tagCheck: true } : {}),
          itemChecked: true, // 需求 4：同一个项目换技师，进房时核对过
          ...(mixedMinutes !== null ? { minutes: mixedMinutes } : {}),
        },
      },
    });
    await tx`UPDATE technician_sessions SET transferred_from = ${sessionId} WHERE id = ${newId!}`;
    // 新明细照原来的挂账人、挂账时间与营业日（只换技师）：转钟不受「本人 15 分钟内」的限制，但之后作废新明细、新钟单
    // 照旧按原来那一笔的挂账人与时间核对，不能借转钟绕过更正权限（Codex 审查 9470097）。
    // 加单钟（半个项目）那一行的计划时长与加钟方式也照抄：不抄的话转过去的钟单作废这一行、再转一次都按整钟的时长算（2026-12-15）
    for (const l of lines) {
      await tx`
        INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at,
                                technician_id, call_type, session_id, clock_extension, tech_star, planned_minutes, clock_extend_mode)
        VALUES (${visit.billId}, 'therapist', ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${key}, ${l.businessDate},
                ${l.postedBy}, ${l.postedAt}, ${t.id}, ${input.callType}, ${newId!}, ${l.clockExtension}, ${t.star}, ${l.plannedMinutes}, ${l.clockExtendMode})`;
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
    const [t] = await tx<{ id: number; techNo: string; name: string; active: boolean; listed: boolean; suspendedAt: string | null; suspendedReason: string | null }[]>`
      SELECT id, tech_no, name, active, listed, suspended_at, suspended_reason FROM technicians WHERE id = ${technicianId} AND store_id = ${currentStoreId()}
      ${action === 'suspend' || action === 'resume' ? tx`FOR UPDATE` : tx``}`;
    if (!t) throw notFound('技师不存在');
    if (!t.active) throw unprocessable('TECHNICIAN_INACTIVE', `${t.techNo} 号 ${t.name}已停用`);
    if (!t.listed && (action === 'sign_in' || action === 'back')) throw unprocessable('TECHNICIAN_UNLISTED', unlistedText(t)); // 1205-10：拿了队列锁再核对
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
        // 技师 12.02：暂离回来照旧算加班（整班下班时记的，只管当天）
        next = { state: 'on', queueKey: rules.backToEnd ? at : s.queueKey, rejectStreak: s.rejectStreak, overtime: s.overtime };
        break;
      case 'rest':
        if (s.state !== 'on') throw conflict('NOT_ON', `${label}不在岗`);
        await assertIdle('暂离'); // 8.3.44：在钟上、派了钟没到房的不能暂离、下牌（钟房接口第 6 项）
        next = { ...s, state: 'rest' };
        break;
      case 'sign_out':
        if (s.state === 'off') return;
        await assertIdle('下牌');
        // 休假的点「取消休假」也走这里：回到未上牌
        if (s.state === 'leave') detail = { ...detail, from: 'leave' };
        next = { ...s, state: 'off', offAfter: false, overtime: false };
        break;
      case 'to_end':
        if (s.state !== 'on') throw conflict('NOT_ON', `${label}不在岗`);
        next = { ...s, queueKey: at };
        // 技师 12.02：记下原来的排位值，撤销时改回去（clockroom-queue.ts 的 undoQueueMove）
        if (s.queueKey) detail = { ...detail, moves: [{ id: t.id, from: s.queueKey.toISOString(), to: at.toISOString() }] };
        break;
      case 'leave':
        if (s.state === 'leave') return;
        await assertIdle('设休假');
        next = { ...s, state: 'leave', queueKey: s.queueKey ?? at, offAfter: false, overtime: false };
        break;
      case 'suspend':
        if (t.suspendedAt) return;
        await assertIdle('停牌');
        await tx`UPDATE technicians SET suspended_at = ${at}, suspended_reason = ${reason!}, suspended_by = ${ctx.actor.id}, updated_at = ${at} WHERE id = ${t.id}`;
        // 停牌的不在队列里：在岗、休息、休假的都回到未上牌
        next = s.state === 'off' ? null : { ...s, state: 'off', offAfter: false, overtime: false };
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

// ───────────────────────── 休假单与今天的排位、手动叫号（8.1.15） ─────────────────────────

/**
 * 休假单批准、销假时同步今天的上牌状态（技师管理调用；调用前已拿技师队列锁、锁好技师一行与休假单）。
 * on：批准的休假含今天——在钟上、有派了没上的钟的拒绝（先下钟或转钟），当天记着在岗、休息的改成休假，在店的算离店；
 * off：销假——当天记着休假的回到未上牌，之后照常上牌。都记进钟房日志。
 */
export async function syncLeaveToday(tx: Tx, today: string, t: { id: number; label: string }, mode: 'on' | 'off', leaveId: number, staffId: number, at: Date, source = '休假单') {
  const s = (await recordedStatusMap(tx, today)).get(t.id) ?? offStatus;
  if (mode === 'off') {
    if (s.state === 'leave') await writeStatus(tx, t.id, today, { ...s, state: 'off' }, staffId, at);
    await logEvent(tx, { technicianId: t.id, kind: 'sign_out', detail: { from: 'leave', reason: `${source} ${leaveId} 销假` }, staffId: staffId, businessDate: today, at });
    return;
  }
  const [busy] = await tx<{ sessionNo: string; status: string }[]>`
    SELECT s.session_no, s.status FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${t.id} AND s.status IN ('waiting', 'serving') AND v.status = 'open' LIMIT 1`;
  if (busy) {
    throw conflict('TECHNICIAN_BUSY', `${t.label}${busy.status === 'serving' ? '正在钟上' : '还有派了没上的钟'}（${busy.sessionNo}），先下钟或转钟再批准今天开始的休假`);
  }
  if (s.state === 'on' || s.state === 'rest') {
    await writeStatus(tx, t.id, today, { ...s, state: 'leave', queueKey: s.queueKey ?? at, offAfter: false, overtime: false }, staffId, at);
    await locateSignOut(tx, t.id, { at, staffId: staffId });
  }
  await logEvent(tx, { technicianId: t.id, kind: 'leave', detail: { reason: `${source} ${leaveId} 批准` }, staffId: staffId, businessDate: today, at });
}

/**
 * 技师停用（离职）时收掉今天的上牌状态（8.1.37，技师管理调用；调用前已拿技师队列锁、锁好技师一行）。
 * 在钟上、有派了没上的钟的拒绝（先下钟、转钟或取消派钟）；当天记着在岗、休息、休假的改成未上牌——不然看板不列他，
 * 他却还占着一个排位号，后面的人号码都往后推一位。在店的算离店，记一条下牌。
 */
export async function signOutOnDeactivate(tx: Tx, deps: Deps, t: { id: number; label: string }, staffId: number, at: Date, reason: '停用' | '未挂牌' = '停用') {
  const [busy] = await tx<{ sessionNo: string; status: string }[]>`
    SELECT s.session_no, s.status FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
    WHERE s.technician_id = ${t.id} AND s.status IN ('waiting', 'serving') AND v.status = 'open' LIMIT 1`;
  if (busy) {
    throw conflict(
      'TECHNICIAN_BUSY',
      `${t.label}${busy.status === 'serving' ? '正在钟上' : '还有派了没上的钟'}（${busy.sessionNo}），先下钟、转钟或取消派钟再${reason === '停用' ? '停用' : '设为未挂牌'}`,
    );
  }
  const today = await businessDate(tx, deps, at);
  const [row] = await tx<{ businessDate: string; state: TechState; queueKey: string; rejectStreak: number }[]>`
    SELECT business_date::text AS business_date, state, queue_key, reject_streak FROM technician_status WHERE technician_id = ${t.id}`;
  // 1205-10 设为未挂牌只收在牌上的（今天休假的照旧记休假）
  if (!row || row.businessDate !== today || row.state === 'off' || (reason === '未挂牌' && row.state === 'leave')) return;
  await writeStatus(tx, t.id, today, { state: 'off', queueKey: new Date(row.queueKey), rejectStreak: row.rejectStreak }, staffId, at);
  if (row.state === 'on' || row.state === 'rest') await locateSignOut(tx, t.id, { at, staffId });
  await logEvent(tx, { technicianId: t.id, kind: 'sign_out', detail: { from: row.state, reason }, staffId, businessDate: today, at });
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
  const away = await awayInfo(db, today, statuses, (id) => queueKindOf(techs, id), rules.backToEnd);
  const bookingHints = await upcomingTechnicianBookings(db, at);
  const sessions = await db<
    (Omit<BoardSession, 'plannedEnd' | 'guest' | 'space'> & {
      memberName: string | null;
      guestLabel: string;
      spaceId: number | null;
      spaceCode: string | null;
      spaceName: string | null;
      pausedSeconds: number;
    })[]
  >`
    SELECT s.id, s.session_no, s.technician_id, t.tech_no, t.name AS tech_name, s.visit_id, h.code AS tag_code, v.zone,
           m.name AS member_name, v.guest_label, s.item_id, i.name AS item_name, s.call_type, s.clocks, s.minutes, s.status, s.created_at, s.started_at,
           s.space_id, s.space_version, coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name,
           EXISTS (SELECT 1 FROM technician_session_changes c WHERE c.session_id = s.id OR c.new_session_id = s.id) AS changed,
           (s.tag_check AND s.tag_checked_at IS NULL) AS needs_tag_check, s.prep_until, s.prep_late, s.paused_at, s.paused_seconds,
           s.mobile_dispatch_status, s.mobile_accepted_at, s.mobile_start_overdue_at
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id JOIN visits v ON v.id = s.visit_id
    JOIN hand_tags h ON h.id = v.tag_id JOIN service_items i ON i.id = s.item_id LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.status IN ('waiting', 'serving') AND v.status = 'open' AND v.store_id = ${currentStoreId()}
    ORDER BY (s.status = 'serving') DESC, coalesce(s.started_at, s.created_at), s.id`;
  const clocks = await db<{ technicianId: number; callType: CallType; extension: boolean; clocks: number }[]>`
    SELECT technician_id, call_type, clock_extension AS extension, sum(quantity)::int AS clocks FROM bill_lines
    WHERE technician_id IS NOT NULL AND status = 'active' AND business_date = ${today} GROUP BY 1, 2, 3`;
  const todayOf = (id: number) => clocks.filter((c) => c.technicianId === id).reduce((n, c) => n + c.clocks, 0);
  // 待派钟（8.0.8，A01）：客人在店、还没有技师的技师明细，按点单先后；收银台补单「只记账、不派钟」的不列（1206-01）
  const pending = await db<(Omit<PendingLine, 'guest' | 'postedAt'> & { memberName: string | null; guestLabel: string; postedAt: string })[]>`
    SELECT l.id AS line_id, v.id AS visit_id, h.code AS tag_code, v.zone, m.name AS member_name, v.guest_label, l.item_id, l.name AS item_name,
           l.tier, l.quantity, l.amount, l.posted_at, st.display_name AS posted_by_name
    FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id JOIN hand_tags h ON h.id = v.tag_id
    JOIN staff st ON st.id = l.posted_by LEFT JOIN members m ON m.id = v.member_id
    WHERE l.source = 'therapist' AND l.status = 'active' AND l.technician_id IS NULL AND l.item_id IS NOT NULL AND v.status = 'open'
      AND NOT l.no_dispatch AND v.store_id = ${currentStoreId()} AND NOT EXISTS (SELECT 1 FROM queued_clocks q WHERE q.line_id = l.id AND q.status = 'queued')
    ORDER BY l.posted_at, l.id`;
  // 8.1.15：组别、今天的排班、休假单，筛选用的类型与项目分类，叫号与主播报终端
  const groups = await groupNames(db);
  const schedule = await scheduleOn(db, today);
  const categories = await db<{ category: string }[]>`
    SELECT coalesce(nullif(category, ''), '其他') AS category FROM service_items WHERE technician_required AND active GROUP BY 1 ORDER BY min(sort_order), min(id)`;
  const overdue = startOverdueAlertsOf(sessions.map((s) => ({ ...s, mobileAcceptedAt: s.mobileAcceptedAt ?? null, mobileStartOverdueAt: s.mobileStartOverdueAt ?? null })));
  const board: BoardTechnician[] = [...techs.values()]
    .filter((t) => (t.active && t.listed) || sessions.some((s) => s.technicianId === t.id))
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
        offAfterSession: st.state !== 'off' && !!st.offAfter,
        overtime: st.state !== 'off' && !!st.overtime,
        away: away.get(t.id) ?? null,
        startOverdue: overdue.byTech.get(t.id) ?? null,
      };
    });
  return {
    serverTime: at.toISOString(),
    businessDate: today,
    rules,
    techRules,
    technicians: board,
    sessions: sessions.map(({ memberName, guestLabel, spaceId, spaceCode, spaceName, pausedSeconds, ...s }) => ({
      ...s,
      space: spaceId !== null ? { id: spaceId, code: spaceCode!, displayName: spaceName! } : null,
      createdAt: new Date(s.createdAt).toISOString(),
      startedAt: s.startedAt ? new Date(s.startedAt).toISOString() : null,
      prepUntil: s.prepUntil ? new Date(s.prepUntil).toISOString() : null,
      // 包房终端暂停计时（迁移 990）：计划下钟顺延暂停的时长（正在暂停的算到此刻）
      plannedEnd: plannedEndIso({ startedAt: s.startedAt, minutes: s.minutes, pausedSeconds, pausedAt: s.pausedAt ?? null }, at.getTime()),
      pausedAt: s.pausedAt ? new Date(s.pausedAt).toISOString() : null,
      mobileAcceptedAt: s.mobileAcceptedAt ? new Date(s.mobileAcceptedAt).toISOString() : null,
      mobileStartOverdueAt: s.mobileStartOverdueAt ? new Date(s.mobileStartOverdueAt).toISOString() : null,
      guest: memberName ?? (guestLabel || `${ZONE_LABELS[s.zone].title}散客`),
    })),
    pending: pending.map(({ memberName, guestLabel, ...p }) => ({ ...p, guest: memberName ?? (guestLabel || `${ZONE_LABELS[p.zone].title}散客`) })),
    today: {
      clocks: clocks.reduce((n, c) => n + c.clocks, 0),
      designated: clocks.filter((c) => c.callType === 'designated').reduce((n, c) => n + c.clocks, 0),
      rotation: clocks.filter((c) => c.callType === 'rotation').reduce((n, c) => n + c.clocks, 0),
      // 不含加钟（与扩钟统计同一口径，12.08 TK9）
      call: clocks.filter((c) => c.callType === 'call' && !c.extension).reduce((n, c) => n + c.clocks, 0),
    },
    kinds: await loadTechnicianKinds(db),
    categories: categories.map((c) => c.category),
    calls: await recentCalls(db, at),
    announcer: await announcerClaim(db),
    startOverdueAlerts: overdue.alerts,
  };
}

// ───────────────────────── 路由 ─────────────────────────

export { DispatchInput, ExtendInput } from './clockroom-types';

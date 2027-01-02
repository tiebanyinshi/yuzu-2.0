// 包房技师终端第 1 批（店主 2026-12-09，docs/ROOM_TERMINAL.md）：每间技师房一台平板，只能看、只能操作绑给它的那一间房
// （BT5，店主 2026-12-09 定：每个平板只绑定一个房间）。
//   · 绑定（店主 2026-12-14《技师板块包房终端需求》）：全店共用一个终端号（岗位 room_terminal 的账号），每台设备用它登录，
//     在设备上选房型、房号确认绑定（登录后 BIND_LOGIN_MINUTES 分钟内）；设备生成一把随机钥匙放进只发给 /api/room-terminal 的 Cookie，
//     库里只存摘要；终端号 + 设备钥匙认出是哪间房。以前在后台按账号绑的（device_hash 为空）照旧按账号认，解绑以后不再有新的；
//   · 到房上钟：刷工牌认技师 → 当面核对客人手牌 → 开始计时（与到房核对同一个函数 arriveCore，终端模式多核对房间与技师）；
//   · 加钟：就是房态中心的续钟（extendRoom，操作编号类型 bill_post）：原项目再加一钟，价格照挂账，记到客人手牌上；
//     「5 秒内可撤销」在终端上做：确认后 5 秒才发请求，撤销什么都不发；
//   · 下钟（技师 12.13 第 1 条，docs/TECH_1213.md 第 2 节）：与钟房下钟同一个函数（finishLocked），同样 5 秒内可撤销；
//   · 暂停 / 恢复计时（BT2）：暂停的时间顺延下钟、不算提成（clockroom-pause.ts）；钟房能替终端恢复；
//   · 换技师 / 换项目 / 换房：只提交申请，钟房在房态里办好后标已处理或驳回（BT1）；退钟、加项目由钟房直接办，终端不能提交（BT11）；
//   · 呼叫服务：12.13 起只有一个「呼叫服务顾问」（TO2），前台、钟房、房务在后台「包房终端」里接单、完成，康美养生页右上角弹窗（room-terminal-live.ts）；
//   · 只读账单：这间房里客人的有效挂账，手牌号只露后两位；终端上不显示提成（BT3），不收款、不改价。
//
// 锁（docs/LOCKING.md「包房终端」）：暂停 / 恢复与上钟、下钟同一顺序——技师队列 → 钟单一行；申请与呼叫各锁自己那一行（不碰账、不碰钟单）。

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { PANEL_DEVICE_COOKIE } from '@shared/guest-massage-device';
import {
  BIND_LOGIN_MINUTES,
  DEVICE_KEY_PATTERN,
  ROOM_TERMINAL_DEVICE_COOKIE,
  MAX_TERMINAL_NOTE,
  MAX_TERMINAL_REASON,
  maskTag,
  SERVICE_CALL_TARGETS,
  CALL_BUTTON_LABEL,
  LIVE_CALL_WAIT_SECONDS,
  UNIFIED_CALL_TARGET,
  TERMINAL_OFFLINE_SECONDS,
  TERMINAL_REQUEST_KINDS,
  isTerminalSubmitKind,
  TERMINAL_REQUEST_LABELS,
  SERVICE_CALL_TARGET_LABELS,
  type ServiceCall,
  type ServiceCallLive,
  type TerminalAdminRequest,
  type TerminalAdminView,
  type TerminalBill,
  type TerminalBindOptions,
  type TerminalBindRoom,
  type TerminalBindType,
  type TerminalDeviceState,
  type TerminalRequest,
  type TerminalRoom,
  type TerminalRow,
  type TerminalSession,
  type TerminalView,
} from '@shared/room-terminal';
import type { ClockKind } from '@shared/catalog';
import { EXTEND_MODES, extensionOptionsFor, itemClockCategory, plannedEndIso } from '@shared/clockroom';
import { can } from '@shared/permissions';
import { isTechnicianBusinessType, spaceLabel, TECHNICIAN_BUSINESS_TYPES } from '@shared/spaces';
import { isLobbyBusinessType, lobbyRowOf } from '@shared/room-center';
import type { Db, Tx } from '../db';
import { isUniqueViolation } from '../db';
import { guard, guardAny } from '../auth/guard';
import { hashSessionToken, SESSION_COOKIE } from '../auth/session';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { AppError, conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId, staffInStore } from '../lib/store-context';
import { longPoll } from '../lib/long-poll';
import { sharedRead } from '../lib/shared-read';
import { withTx } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { finishLocked, loadClockroomRules, lockQueue, lockSession } from './clockroom';
import { arriveCore } from './clockroom-arrive';
import { endPauseLocked, startPauseLocked } from './clockroom-pause';
import { loadRoomFacts, type RoomFacts, type SessionFact } from './room-center-core';
import { extendRoom } from './room-center-ops';
import { poolTechnician } from './pool';
import { releaseQueued } from './room-center-queue';
import { settleQuietly } from './room-waits';
import { LIVE_RECHECK_MS, waitForCallChange, wakeCallWatchers } from './room-terminal-live';
import { wakeGuestMassageCatalogWatchers } from './guest-massage-live';
import { groupDispatchOf, groupDispatchSql } from './room-dispatch';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const reasonOf = (label: string, max: number) => z.string(`请填写${label}`).trim().min(2, `${label}至少 2 个字`).max(max, `${label}最多 ${max} 字`);
const noteOf = (max: number) => z.string().trim().max(max, `说明最多 ${max} 字`).default('');

/** 设备钥匙的 Cookie 留一年（终端每次取数据顺延；解绑、换设备时作废的是库里那一行） */
const DEVICE_COOKIE_DAYS = 365;

/** 终端取数据时最多每 15 秒记一次「最近在线」 */
const SEEN_THROTTLE_SECONDS = 15;

export interface Bound {
  id: number;
  spaceId: number;
  note: string;
  byDevice: boolean;
}

/** 设备钥匙的摘要（库里只存它）；没带、格式不对的为 null */
const deviceHashOf = (key: string | undefined): string | null => (key && DEVICE_KEY_PATTERN.test(key) ? createHash('sha256').update(key).digest('hex') : null);
export const deviceOf = (req: FastifyRequest) => deviceHashOf(req.cookies[ROOM_TERMINAL_DEVICE_COOKIE]);

/**
 * 这台设备绑的终端（只认本店、还在用的）；没绑为 null。
 * 按设备绑的：登录的账号（终端号）+ 这台设备的钥匙；旧做法（device_hash 为空）只认账号——一个账号有旧做法的那一行时绑不了设备（bindDevice 拦），两种不会同时有
 */
export async function boundOf(db: Db, actor: Actor, device: string | null): Promise<Bound | null> {
  const [t] = await db<Bound[]>`
    SELECT id, space_id, note, device_hash IS NOT NULL AS by_device FROM room_terminals
    WHERE staff_id = ${actor.id} AND active AND store_id = ${currentStoreId()} AND (device_hash IS NULL OR device_hash = ${device})
    ORDER BY device_hash NULLS FIRST LIMIT 1`;
  return t ? { id: Number(t.id), spaceId: Number(t.spaceId), note: t.note, byDevice: t.byDevice } : null;
}

export async function requireBound(db: Db, actor: Actor, device: string | null): Promise<Bound> {
  const t = await boundOf(db, actor, device);
  if (!t) throw conflict('TERMINAL_NOT_BOUND', '这台终端还没绑房间：请用终端号登录后在这台设备上选房型、房号');
  return t;
}

interface RoomRow {
  id: number;
  code: string;
  displayName: string;
  businessType: string;
  capacity: number | null;
  floorCode: string;
}
const roomOfRow = (r: RoomRow): TerminalRoom => ({
  id: Number(r.id),
  code: r.code,
  displayName: r.displayName,
  label: spaceLabel(r.code, r.displayName),
  businessType: r.businessType,
  capacity: r.capacity,
  floorCode: r.floorCode,
});
const roomsSql = (db: Db) => db`
  SELECT sp.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name, sp.business_type, sp.capacity, f.code AS floor_code
  FROM spaces sp JOIN floors f ON f.id = sp.floor_id`;

function sessionView(
  s: SessionFact,
  tagCode: string,
  at: number,
  pauseId: number | null,
  item: { durationMinutes: number | null; clockKind: ClockKind | null } | null,
  clockRules: { defaultMinutes: number; singleClockMaxMinutes: number },
): TerminalSession {
  const serving = s.status === 'serving';
  const perClockMinutes = Math.max(1, item?.durationMinutes ?? clockRules.defaultMinutes);
  // 单双钟（店主 2026-12-15）：项目标了钟型的按标的，没标的按时长与分界；价格是这张钟单的单价（客人做的这一档）
  const clockKind = item?.clockKind ?? null;
  const clockCategory = itemClockCategory(perClockMinutes, clockRules.singleClockMaxMinutes, clockKind);
  return {
    id: Number(s.id),
    sessionNo: s.sessionNo,
    technicianId: Number(s.technicianId),
    techNo: s.techNo,
    techName: s.techName,
    visitId: Number(s.visitId),
    tagHint: serving ? maskTag(tagCode) : '',
    itemId: Number(s.itemId),
    itemName: s.itemName,
    callType: s.callType,
    clocks: s.clocks,
    minutes: s.minutes,
    status: serving ? 'serving' : 'waiting',
    createdAt: s.createdAt,
    startedAt: s.startedAt,
    pausedAt: s.pausedAt,
    pauseId: s.pausedAt ? pauseId : null,
    pausedSeconds: s.pausedSeconds,
    plannedEnd: serving ? plannedEndIso(s, at) : null,
    unitPrice: s.unitPrice,
    perClockMinutes,
    clockCategory,
    extendOptions: s.unitPrice !== null ? extensionOptionsFor(perClockMinutes, s.unitPrice, clockRules.singleClockMaxMinutes, clockKind) : [],
  };
}

/** 这间房里还没结束的钟（同一个营业日的房态事实；做完的不给） */
async function roomSessions(deps: Deps, spaceId: number): Promise<{ sessions: TerminalSession[]; visitIds: number[]; facts: RoomFacts | undefined }> {
  const at = new Date();
  const [factsMap, clockRules] = await Promise.all([loadRoomFacts(deps.sql, await businessDate(deps.sql, deps, at), [spaceId]), loadClockroomRules(deps.sql)]);
  const facts = factsMap.get(spaceId);
  const sessions: TerminalSession[] = [];
  const visitIds: number[] = [];
  const open = (facts?.guests ?? []).flatMap((g) => g.sessions.filter((s) => s.pausedAt).map((s) => Number(s.id)));
  const itemIds = [...new Set((facts?.guests ?? []).flatMap((g) => g.sessions.filter((s) => s.status !== 'done').map((s) => Number(s.itemId))))];
  const pauses = new Map<number, number>();
  const durations = new Map<number, { durationMinutes: number | null; clockKind: ClockKind | null }>();
  if (open.length) {
    const rows = await deps.sql<{ id: number; sessionId: number }[]>`
      SELECT id, session_id FROM technician_session_pauses WHERE session_id = ANY(${open}::bigint[]) AND resumed_at IS NULL`;
    for (const r of rows) pauses.set(Number(r.sessionId), Number(r.id));
  }
  if (itemIds.length) {
    const rows = await deps.sql<{ id: number; durationMinutes: number | null; clockKind: ClockKind | null }[]>`
      SELECT id, duration_minutes, clock_kind FROM service_items WHERE id = ANY(${itemIds}::bigint[])`;
    for (const r of rows) durations.set(Number(r.id), { durationMinutes: r.durationMinutes, clockKind: r.clockKind });
  }
  for (const g of facts?.guests ?? []) {
    visitIds.push(Number(g.visit.id));
    for (const s of g.sessions) {
      if (s.status === 'done' || (s.spaceId !== null && Number(s.spaceId) !== spaceId)) continue;
      sessions.push(sessionView(s, g.visit.tagCode, at.getTime(), pauses.get(Number(s.id)) ?? null, durations.get(Number(s.itemId)) ?? null, clockRules));
    }
  }
  sessions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  return { sessions, visitIds: [...new Set(visitIds)], facts };
}

interface RequestRow {
  id: number;
  sessionId: number;
  sessionNo: string;
  techNo: string;
  techName: string;
  kind: TerminalRequest['kind'];
  reason: string;
  detail: string;
  status: TerminalRequest['status'];
  createdAt: string;
  handledAt: string | null;
  handledByName: string | null;
  handleNote: string;
  spaceId: number;
  roomCode: string;
  roomName: string;
}
const requestsSql = (db: Db) => db`
  SELECT r.id, r.session_id, s.session_no, t.tech_no, t.name AS tech_name, r.kind, r.reason, r.detail, r.status, r.created_at, r.handled_at,
         hs.display_name AS handled_by_name, r.handle_note, r.space_id, coalesce(sp.bed_no, sp.code) AS room_code, sp.display_name AS room_name
  FROM room_terminal_requests r
  JOIN technician_sessions s ON s.id = r.session_id
  JOIN technicians t ON t.id = s.technician_id
  JOIN spaces sp ON sp.id = r.space_id
  LEFT JOIN staff hs ON hs.id = r.handled_by`;
const requestView = (r: RequestRow): TerminalAdminRequest => ({
  id: Number(r.id),
  sessionId: Number(r.sessionId),
  sessionNo: r.sessionNo,
  techLabel: `${r.techNo} 号 ${r.techName}`,
  kind: r.kind,
  reason: r.reason,
  detail: r.detail,
  status: r.status,
  createdAt: r.createdAt,
  handledAt: r.handledAt,
  handledByName: r.handledByName,
  handleNote: r.handleNote,
  spaceId: Number(r.spaceId),
  roomLabel: spaceLabel(r.roomCode, r.roomName),
});

interface CallRow {
  id: number;
  spaceId: number;
  roomCode: string;
  roomName: string;
  target: ServiceCall['target'];
  note: string;
  status: ServiceCall['status'];
  createdAt: string;
  ackedAt: string | null;
  ackedByName: string | null;
  closedAt: string | null;
}
const callsSql = (db: Db) => db`
  SELECT c.id, c.space_id, coalesce(sp.bed_no, sp.code) AS room_code, sp.display_name AS room_name, c.target, c.note, c.status, c.created_at,
         c.acked_at, a.display_name AS acked_by_name, c.closed_at
  FROM room_service_calls c JOIN spaces sp ON sp.id = c.space_id LEFT JOIN staff a ON a.id = c.acked_by`;
const callView = (c: CallRow): ServiceCall => ({
  id: Number(c.id),
  spaceId: Number(c.spaceId),
  roomCode: c.roomCode,
  roomLabel: spaceLabel(c.roomCode, c.roomName),
  target: c.target,
  note: c.note,
  status: c.status,
  createdAt: c.createdAt,
  ackedAt: c.ackedAt,
  ackedByName: c.ackedByName,
  closedAt: c.closedAt,
});

// ───────────────────────── 终端 ─────────────────────────

/** 记录终端最近在线时间（每 SEEN_THROTTLE_SECONDS 秒最多写一次，供后台「包房终端」判断在线状态） */
export async function touchTerminalSeen(db: Db, terminalId: number): Promise<void> {
  await db`
    UPDATE room_terminals SET last_seen_at = now()
    WHERE id = ${terminalId} AND (last_seen_at IS NULL OR last_seen_at < now() - make_interval(secs => ${SEEN_THROTTLE_SECONDS}))`;
}

/**
 * 本房终端视图里要展示的呼叫记录（跟随包房订单周期刷新清空）：
 *   · 房里有在用订单（开着的登记单、未结束的钟单或开着的使用单）时，只带本笔订单开始以后的呼叫记录（待响应始终保留），换单自动清零；
 *   · 房里空闲（无在用订单）时，只带最近一次退房 / 结账 / 自动退房 / 撤房 / 钟单结束 / 使用单结束 / 换房标待清 / 清洁完成之后的呼叫，
 *     上一笔订单的呼叫次数记录随订单结束立即清空。
 */
async function terminalOrderCalls(sql: Db, t: Bound, facts: RoomFacts | undefined, sessions: TerminalSession[]): Promise<{ calls: CallRow[]; orderActive: boolean }> {
  const store = currentStoreId();
  const openRegIds = (facts?.guests ?? []).flatMap((g) => (g.registration ? [Number(g.registration.id)] : []));
  const activeSessionIds = sessions.map((s) => Number(s.id));
  const orderActive = openRegIds.length > 0 || activeSessionIds.length > 0 || Boolean(facts?.usageOpen);
  if (orderActive) {
    const calls = await sql<CallRow[]>`
      WITH scope AS (
        SELECT nullif(
          least(
            coalesce((SELECT min(r.opened_at) FROM room_registrations r WHERE r.id = ANY(${openRegIds}::bigint[])), 'infinity'::timestamptz),
            coalesce((SELECT min(s.created_at) FROM technician_sessions s WHERE s.id = ANY(${activeSessionIds}::bigint[])), 'infinity'::timestamptz),
            coalesce((SELECT min(u.opened_at) FROM space_usages u WHERE u.space_id = ${t.spaceId} AND u.store_id = ${store} AND u.status = 'open'), 'infinity'::timestamptz)
          ),
          'infinity'::timestamptz
        ) AS since
      )
      ${callsSql(sql)} CROSS JOIN scope
      WHERE c.terminal_id = ${t.id}
        AND (
          c.status = 'pending'
          OR (scope.since IS NOT NULL AND (c.created_at >= scope.since OR (c.status IN ('acked', 'done') AND c.acked_at >= scope.since)))
          OR (scope.since IS NULL AND c.created_at > now() - interval '12 hours')
        )
      ORDER BY c.id DESC LIMIT 20`;
    return { calls, orderActive: true };
  }
  const calls = await sql<CallRow[]>`
    WITH scope AS (
      SELECT nullif(
        greatest(
          coalesce((SELECT max(r.closed_at) FROM room_registrations r WHERE r.space_id = ${t.spaceId} AND r.store_id = ${store} AND r.status = 'closed'), '-infinity'::timestamptz),
          coalesce((SELECT max(s.ended_at) FROM technician_sessions s WHERE s.space_id = ${t.spaceId} AND s.store_id = ${store} AND s.status IN ('done', 'cancelled', 'rejected')), '-infinity'::timestamptz),
          coalesce((SELECT max(u.closed_at) FROM space_usages u WHERE u.space_id = ${t.spaceId} AND u.store_id = ${store} AND u.status IN ('closed', 'cancelled')), '-infinity'::timestamptz),
          coalesce((SELECT greatest(st.cleaned_at, coalesce(st.dirty_at, '-infinity'::timestamptz)) FROM space_room_states st WHERE st.space_id = ${t.spaceId} AND st.store_id = ${store}), '-infinity'::timestamptz)
        ),
        '-infinity'::timestamptz
      ) AS since
    )
    ${callsSql(sql)} CROSS JOIN scope
    WHERE c.terminal_id = ${t.id}
      AND (
        c.status = 'pending'
        OR (c.created_at > now() - interval '12 hours' AND (scope.since IS NULL OR c.created_at > scope.since))
      )
    ORDER BY c.id DESC LIMIT 20`;
  return { calls, orderActive: false };
}

/** 已知绑定行的终端整页视图（供旧登录绑房与 6 位设备码免登包房钟控面板共用） */
export async function terminalViewForBound(deps: Deps, t: Bound): Promise<TerminalView> {
  const { sql } = deps;
  const serverTime = new Date().toISOString();
  await touchTerminalSeen(sql, t.id);
  const [room] = await sql<RoomRow[]>`${roomsSql(sql)} WHERE sp.id = ${t.spaceId}`;
  const { sessions, facts } = await roomSessions(deps, t.spaceId);
  // 申请：还没办完的，加上最近 12 小时办完的（技师看得到钟房怎么回的）；呼叫：跟随本房订单周期刷新清空
  const requests = await sql<RequestRow[]>`
    ${requestsSql(sql)} WHERE r.terminal_id = ${t.id} AND (r.status = 'pending' OR r.handled_at > now() - interval '12 hours') ORDER BY r.id DESC LIMIT 20`;
  const { calls, orderActive } = await terminalOrderCalls(sql, t, facts, sessions);
  return {
    serverTime,
    terminal: { id: t.id, note: t.note, byDevice: t.byDevice },
    room: room ? roomOfRow(room) : null,
    sessions,
    requests: requests.map(requestView),
    calls: calls.map(callView),
    orderActive,
  };
}

/** 终端整页：绑的房间、房里还没结束的钟、今天的申请与呼叫（顺便记「最近在线」） */
export async function terminalView(deps: Deps, actor: Actor, deviceHash: string | null): Promise<TerminalView> {
  const { sql } = deps;
  const t = await boundOf(sql, actor, deviceHash);
  if (!t) return { serverTime: new Date().toISOString(), terminal: null, room: null, sessions: [], requests: [], calls: [], orderActive: false };
  return terminalViewForBound(deps, t);
}

// ───────────────────────── 设备绑房间（店主 2026-12-14） ─────────────────────────

/**
 * 这次登录（会话建立）以后，还剩几秒可以在设备上绑房间；没有会话、过了时间的为 0。
 * 频率限制在所有接口前面统一做（lib/protect.ts：每个会话每分钟有上限），这两个接口不另加
 */
interface BindWindow {
  secondsLeft: number;
}
export async function bindWindowOf(db: Db, req: FastifyRequest): Promise<BindWindow> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return { secondsLeft: 0 };
  const [row] = await db<{ secondsLeft: number }[]>`
    SELECT floor(extract(epoch FROM created_at + make_interval(mins => ${BIND_LOGIN_MINUTES}) - now()))::int AS seconds_left
    FROM sessions WHERE token_hash = ${hashSessionToken(token)}`;
  return { secondsLeft: Math.max(0, row?.secondsLeft ?? 0) };
}

/** 这个账号还按旧做法（后台按账号绑）绑着的房间；没有为 null。不分门店：旧做法的账号本来就是一间房专用的 */
async function legacyRoomOf(db: Db, staffId: number): Promise<string | null> {
  const [r] = await db<{ code: string; displayName: string }[]>`
    SELECT coalesce(sp.bed_no, sp.code) AS code, sp.display_name FROM room_terminals rt JOIN spaces sp ON sp.id = rt.space_id
    WHERE rt.staff_id = ${staffId} AND rt.active AND rt.device_hash IS NULL LIMIT 1`;
  return r ? spaceLabel(r.code, r.displayName) : null;
}

/** 这台设备现在能不能绑（换）房间：要终端号（岗位「包房终端」）、登录后 BIND_LOGIN_MINUTES 分钟内、这个账号没有旧做法的绑定 */
async function deviceState(db: Db, actor: Actor, bindable: BindWindow): Promise<TerminalDeviceState> {
  const no = (blocked: NonNullable<TerminalDeviceState['blocked']>): TerminalDeviceState => ({ account: actor.username, canBind: false, blocked, bindSecondsLeft: null });
  if (actor.role !== 'room_terminal') return no('not_terminal_account');
  if (await legacyRoomOf(db, actor.id)) return no('legacy');
  if (bindable.secondsLeft <= 0) return no('relogin');
  return { account: actor.username, canBind: true, blocked: null, bindSecondsLeft: bindable.secondsLeft };
}

/**
 * 绑房间时的房型与房号：本店在用的技师服务房间（含价格表组头选了「派」技师的房，JG57），按房态中心的房型分（按房号直接指定的房型在先，没指定的按业态归第一个管它的在用房型，
 * 与房态中心 categoryOfRoom 一样）；没归到房型的按业态分。已经有终端的房间带上那台在不在线（换成这台要确认）
 */
export async function bindOptions(db: Db, actor: Actor, bindable: BindWindow): Promise<TerminalBindOptions> {
  return { serverTime: new Date().toISOString(), device: await deviceState(db, actor, bindable), types: await bindRoomTypes(db) };
}

/**
 * 能绑终端的房型与房号（bindOptions 与对客按摩 APK 的后台绑定共用，店主 2026-12-23）：allowGuestRooms 另外放行「客房」（对客按摩电视，GM6）
 */
export async function bindRoomTypes(db: Db, opts?: { allowGuestRooms?: boolean }): Promise<TerminalBindType[]> {
  const store = currentStoreId();
  const rows = await db<
    (RoomRow & {
      categoryId: number | null;
      categoryName: string | null;
      categorySort: number | null;
      terminalId: number | null;
      lastSeenAt: string | null;
      online: boolean;
      legacy: boolean;
      groupDispatch: boolean;
    })[]
  >`
    SELECT sp.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name, sp.business_type, sp.capacity, f.code AS floor_code,
           ${groupDispatchSql(db)} AS group_dispatch,
           c.id AS category_id, c.name AS category_name, c.sort_order AS category_sort,
           rt.id AS terminal_id, rt.last_seen_at,
           coalesce(rt.last_seen_at > now() - make_interval(secs => ${TERMINAL_OFFLINE_SECONDS}), false) AS online,
           (rt.id IS NOT NULL AND rt.device_hash IS NULL) AS legacy
    FROM spaces sp JOIN floors f ON f.id = sp.floor_id
    LEFT JOIN LATERAL (
      SELECT rc.id, rc.name, rc.sort_order FROM room_categories rc
      WHERE rc.store_id = sp.store_id AND rc.active AND rc.deleted_at IS NULL
        AND (rc.id = sp.room_category_id OR sp.business_type = ANY(rc.business_types))
      ORDER BY (rc.id = sp.room_category_id) DESC NULLS LAST, rc.sort_order, rc.id LIMIT 1
    ) c ON true
    LEFT JOIN room_terminals rt ON rt.space_id = sp.id AND rt.active
    WHERE sp.store_id = ${store} AND sp.active AND sp.deleted_at IS NULL
    ORDER BY f.sort_order, f.code, coalesce(sp.bed_no, sp.code)`;
  const types = new Map<string, { key: string; label: string; order: [number, number, number]; rooms: TerminalBindRoom[] }>();
  for (const r of rows) {
    // 休息大厅的床位也能绑（JF17），按排分（L1 排……，与房态中心一样），排在技师房后面
    const lobby = isLobbyBusinessType(r.businessType);
    const guestRoom = Boolean(opts?.allowGuestRooms && r.businessType === '客房');
    // 价格表组头选了「派」技师的房（JG57）与技师服务类业态一样能绑；对客按摩 APK 另外放行「客房」
    if (!isTechnicianBusinessType(r.businessType) && !r.groupDispatch && !lobby && !guestRoom) continue;
    const row = lobby ? (lobbyRowOf(r.code) ?? '') : '';
    const key = lobby ? `lobby:${row}` : guestRoom ? 'guest_room' : r.categoryId !== null ? `c${Number(r.categoryId)}` : `t:${r.businessType}`;
    const order: [number, number, number] = lobby
      ? [2, 0, 0]
      : guestRoom
        ? [3, 0, 0]
        : r.categoryId !== null
          ? [0, Number(r.categorySort ?? 0), Number(r.categoryId)]
          : [1, TECHNICIAN_BUSINESS_TYPES.indexOf(r.businessType as (typeof TECHNICIAN_BUSINESS_TYPES)[number]), 0];
    const label = lobby ? (row ? `休息大厅 · ${row}排` : r.businessType) : guestRoom ? '客房' : (r.categoryName ?? r.businessType);
    const group = types.get(key) ?? { key, label, order, rooms: [] };
    group.rooms.push({ ...roomOfRow(r), taken: r.terminalId === null ? null : { online: r.online, lastSeenAt: r.lastSeenAt, legacy: r.legacy } });
    types.set(key, group);
  }
  const sorted = [...types.values()].sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2]);
  return sorted.map(({ key, label, rooms }) => ({ key, label, rooms }));
}

const BindDeviceInput = z.object({
  deviceKey: z.string('缺少设备钥匙，请刷新后重试').regex(DEVICE_KEY_PATTERN, '设备钥匙不正确，请刷新后重试'),
  spaceId: z.number('请选择房号').int().positive('请选择房号'),
  /** 这间房已经有一台终端：确认换成这一台（原来那台解绑） */
  replace: z.boolean().default(false),
});

/**
 * 在设备上绑房间（店主 2026-12-14「一个终端号绑多台设备，绑定时确认是哪个房型房号」）：终端号登录的设备，选好房号确认。
 *   · 设备钥匙是页面为这一次绑定新生成的随机数（就是操作编号：先存进本机、读回核对再发），库里只存摘要，回复时写进 Cookie。
 *     每次绑定一把新钥匙，绑定那一行解绑以后照旧留着，所以那一行就是这次操作的记录：原样重提按钥匙查（在用、不在用都算）——
 *     还在用的算成功；已经解绑、被换下的明确拒绝（BIND_ENDED，不再抢回来）；同一把钥匙换了房间、账号的明确拒绝（BIND_KEY_USED）；
 *   · 这台设备是谁：请求带的 Cookie（currentKey，上一次绑定的钥匙）。这台设备原来绑着别的房间：那一行解绑（换房间）；
 *     这间房就是这台设备现在绑着的：什么都不改，钥匙照旧；这间房已经有别的终端（别的设备、旧做法的账号）：要 replace 确认，原来那台解绑；
 *   · 只认终端号（岗位「包房终端」），要在登录后 BIND_LOGIN_MINUTES 分钟内——绑定就是用终端号确认这台设备属于哪一间房，登录久了的设备
 *     （谁都可能碰到）换房间要重新登录；这个终端号还按旧做法绑着一间房的，先在后台解绑那一行。
 * 锁：终端号一行 → 空间一行 → 这间房、这台设备（Cookie 与这把钥匙）在用的绑定（按编号）；部分唯一索引兜底。返回这台设备的钥匙（路由写进 Cookie）
 */
export async function bindDevice(deps: Deps, raw: unknown, ctx: OpContext, bindable: BindWindow, currentKey: string | null): Promise<string> {
  const input = parse(BindDeviceInput, raw);
  const hash = deviceHashOf(input.deviceKey)!;
  const current = deviceHashOf(currentKey ?? undefined);
  const store = currentStoreId();
  const actor = ctx.actor;
  /** 这把钥匙做过的那一次绑定：还在用 → 返回钥匙；解绑了、内容对不上 → 明确拒绝；没做过 → null */
  const replay = async (db: Db): Promise<string | null> => {
    const rows = await db<{ spaceId: number; staffId: number; storeId: number; active: boolean }[]>`
      SELECT space_id, staff_id, store_id, active FROM room_terminals WHERE device_hash = ${hash} ORDER BY id DESC LIMIT 1`;
    const r = rows[0];
    if (!r) return null;
    if (Number(r.spaceId) !== input.spaceId || Number(r.staffId) !== actor.id || Number(r.storeId) !== store) {
      throw conflict('BIND_KEY_USED', '这次绑定的编号已经用过：请刷新页面后重新选房间');
    }
    if (!r.active) throw conflict('BIND_ENDED', '这台设备那次已经绑上了，后来又被解绑或换成了别的设备：请重新选房间');
    return input.deviceKey;
  };
  // 原样重提排在最前：这把钥匙那一次已经生效（回复没收到），不再核对登录时长这些会变的前提
  const done = await replay(deps.sql);
  if (done) return done;
  if (actor.role !== 'room_terminal') throw unprocessable('NOT_TERMINAL_ACCOUNT', '只有终端号（岗位「包房终端」的账号）能在设备上绑房间：请退出后用终端号登录');
  if (bindable.secondsLeft <= 0) throw conflict('TERMINAL_RELOGIN', `绑房间要在用终端号登录以后 ${BIND_LOGIN_MINUTES} 分钟内：请点「重新登录」，用终端号登录后再选`);
  let result = input.deviceKey;
  try {
    await withTx(deps.sql, async (tx) => {
      // 终端号一行：同一个终端号的绑定排队做，锁住以后再核对旧做法的那一行
      const [acc] = await tx<{ active: boolean }[]>`SELECT active FROM staff WHERE id = ${actor.id} FOR UPDATE`;
      if (!acc?.active) throw notFound('账号不存在');
      const legacy = await legacyRoomOf(tx, actor.id);
      if (legacy) throw conflict('LEGACY_BINDING', `终端号「${actor.username}」以前在后台按账号绑着 ${legacy}：请店长先在「技师 → 包房终端」里解绑那一行，再在设备上绑`);
      const [sp] = await tx<{ businessType: string; active: boolean; deleted: boolean; code: string; displayName: string }[]>`
        SELECT business_type, active, deleted_at IS NOT NULL AS deleted, coalesce(bed_no, code) AS code, display_name
        FROM spaces WHERE id = ${input.spaceId} AND store_id = ${store} FOR UPDATE`;
      if (!sp) throw notFound('房间不存在');
      // 休息大厅的床位也能绑（JF17）
      // 价格表组头选了「派」技师的房（JG57）也能绑；锁住这一间以后再读组头
      if (!sp.active || sp.deleted || !(isTechnicianBusinessType(sp.businessType) || isLobbyBusinessType(sp.businessType) || (await groupDispatchOf(tx, input.spaceId)))) {
        throw unprocessable('NOT_TECHNICIAN_ROOM', '只能绑在用的技师服务房间（按摩、足浴、SPA 等，或价格表里房间类型选了「派」技师的）或休息大厅的床位', {
          field: 'spaceId',
        });
      }
      const room = spaceLabel(sp.code, sp.displayName);
      // 这间房原来的终端、这台设备（Cookie 里上一次的钥匙）原来绑的房间（可能在别的门店）：都锁住再看。
      // 这把钥匙的那一行（并发的同一次请求刚插入的）也锁上，锁住以后按钥匙再查一次
      const held = await tx<{ id: number; spaceId: number; staffId: number; deviceHash: string | null }[]>`
        SELECT id, space_id, staff_id, device_hash FROM room_terminals
        WHERE active AND (space_id = ${input.spaceId} OR device_hash = ${hash} OR device_hash = ${current}) ORDER BY id FOR UPDATE`;
      if (held.some((h) => h.deviceHash === hash)) {
        await replay(tx);
        return;
      }
      const thisDevice = (h: { deviceHash: string | null }) => current !== null && h.deviceHash === current;
      const occupant = held.find((h) => Number(h.spaceId) === input.spaceId);
      // 这间房就是这台设备现在绑着的：不换钥匙、不动那一行（终端上的申请、呼叫都挂在那一行上）
      if (occupant && thisDevice(occupant) && Number(occupant.staffId) === actor.id) {
        result = currentKey!;
        return;
      }
      if (occupant && !thisDevice(occupant) && !input.replace) throw conflict('TERMINAL_TAKEN', `${room} 已经有一台终端了：确认换成这台，原来那台就解绑`, { field: 'spaceId' });
      const moved = held.find((h) => thisDevice(h) && Number(h.spaceId) !== input.spaceId);
      const replaced = occupant && !thisDevice(occupant) ? occupant : undefined;
      const at = ctx.at ?? new Date();
      if (held.length) await tx`UPDATE room_terminals SET active = false, ended_by = ${actor.id}, ended_at = ${at} WHERE id IN ${tx(held.map((h) => Number(h.id)))}`;
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO room_terminals (store_id, staff_id, space_id, device_hash, created_by, created_at)
        VALUES (${store}, ${actor.id}, ${input.spaceId}, ${hash}, ${actor.id}, ${at}) RETURNING id`;
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'room_terminal_bind',
        targetType: 'room_terminal',
        targetId: Number(row!.id),
        detail: {
          room,
          byDevice: true,
          ...(replaced ? { replaced: Number(replaced.id), replacedLegacy: replaced.deviceHash === null } : {}),
          ...(moved ? { movedFrom: Number(moved.spaceId) } : {}),
        },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'room_terminals_space_active_uq') || isUniqueViolation(error, 'room_terminals_device_active_uq')) {
      // 同一台设备的两次请求撞在一起：另一次已经绑好了就算成功
      const again = await replay(deps.sql);
      if (again) return again;
      throw conflict('TERMINAL_TAKEN', '这间房刚刚被另一台设备绑了：请刷新后再选', { field: 'spaceId' });
    }
    throw error;
  }
  return result;
}

/** 只读账单：这间房里客人的有效挂账（手牌只露后两位；不显示提成） */
export async function terminalBill(deps: Deps, t: Bound): Promise<TerminalBill> {
  const { visitIds } = await roomSessions(deps, t.spaceId);
  if (visitIds.length === 0) return { lines: [], total: 0 };
  const rows = await deps.sql<{ id: number; tagCode: string; name: string; quantity: number; amount: number; techNo: string | null; techName: string | null; postedAt: string }[]>`
    SELECT l.id, ht.code AS tag_code, l.name, l.quantity, l.amount, t.tech_no, t.name AS tech_name, l.posted_at
    FROM visits v JOIN bill_lines l ON l.bill_id = v.bill_id JOIN hand_tags ht ON ht.id = v.tag_id
    LEFT JOIN technicians t ON t.id = l.technician_id
    WHERE v.id IN ${deps.sql(visitIds)} AND l.status = 'active'
    ORDER BY l.posted_at, l.id`;
  const lines = rows.map((r) => ({
    id: Number(r.id),
    tagHint: maskTag(r.tagCode),
    name: r.name,
    quantity: r.quantity,
    amount: Number(r.amount),
    technician: r.techNo ? `${r.techNo} 号 ${r.techName}` : null,
    postedAt: r.postedAt,
  }));
  return { lines, total: lines.reduce((sum, l) => sum + l.amount, 0) };
}

const StartInput = z.object({ technicianId: z.number('请先刷工牌').int().positive('请先刷工牌'), tagCode: z.string('请填写客人的手牌号') });

/** 到房上钟：刷了工牌的技师、这间房的钟、当面核对客人的手牌 */
export async function terminalStart(deps: Deps, t: Bound, sessionId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(StartInput, raw);
  await arriveCore(deps, sessionId, { tagCode: input.tagCode }, ctx, { spaceId: t.spaceId, technicianId: input.technicianId });
}

const ExtendInput = z.object({
  clientKey,
  expectedTotal: z.number().int().positive('价格不正确'),
  extendMode: z.enum(EXTEND_MODES, '加钟方式应为加单钟或加双钟').optional(),
});

/** 加钟：原项目再加钟（按单双钟规则区分加单钟 / 加双钟；与房态中心续钟同一个函数） */
export async function terminalExtend(deps: Deps, t: Bound, sessionId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(ExtendInput, raw);
  await extendRoom(deps, t.spaceId, { clientKey: input.clientKey, sessionId, quantity: 1, ...(input.extendMode ? { extendMode: input.extendMode } : {}), expectedTotal: input.expectedTotal }, ctx);
}

/**
 * 下钟（技师 12.13 第 1 条）：与钟房下钟同一个函数（技师队列 → 钟单一行，记实际分钟、排队尾、下钟后下牌），只认这间房里上钟中的钟。
 * 不带操作编号（TO1，与到房上钟一样）：原样重提时这张钟已经下了就算成功，刷新看到的就是结果
 */
export async function terminalFinish(deps: Deps, t: Bound, sessionId: number, ctx: OpContext): Promise<void> {
  const visitId = await withTx(deps.sql, async (tx) => {
    await lockQueue(tx);
    const s = await lockRoomSession(tx, sessionId, t.spaceId);
    if (s.status === 'done') return null;
    if (s.status !== 'serving') throw conflict('SESSION_NOT_SERVING', `钟单 ${s.sessionNo} 不在上钟中（${s.status === 'waiting' ? '还没上钟' : '已经退了'}），请刷新`);
    await finishLocked(tx, deps, s, ctx.actor, ctx.at ?? new Date());
    return Number(s.visitId);
  });
  if (visitId === null) return;
  // 与钟房下钟接口一样：这位客人排着的钟到点了就派、大厅床位空了接着留房（都不影响下钟本身）
  await releaseQueued(deps, { visitId, actor: ctx.actor });
  await settleQuietly(deps);
}

const PauseInput = z.object({ clientKey, reason: reasonOf('暂停原因', MAX_TERMINAL_NOTE) });
/** 恢复计时带上要恢复的是哪一次暂停（视图里的 pauseId）：只结束这一次——这一次早已结束（钟房先恢复了、下钟自动结束了）就什么都不做，
 *  以后同一张钟又暂停了，旧的恢复请求原样重提也碰不到新的那一次（Codex 审查 #355） */
const ResumeInput = z.object({ clientKey, pauseId: z.number('请刷新后再恢复').int().positive('请刷新后再恢复'), note: noteOf(MAX_TERMINAL_NOTE) });

/** 锁住这间房的一张钟单（已拿技师队列锁）；不在这间房的拒绝 */
async function lockRoomSession(tx: Tx, sessionId: number, spaceId: number | null) {
  const s = await lockSession(tx, sessionId);
  if (!s) throw notFound('钟单不存在');
  if (spaceId !== null && (s.spaceId === null || Number(s.spaceId) !== spaceId)) throw conflict('SESSION_NOT_IN_ROOM', `钟单 ${s.sessionNo} 不在这间房（可能刚换了房），请刷新`);
  return s;
}

/** 暂停计时（BT2）：原样重提（同一个操作编号）不再暂停一次 */
export async function terminalPause(deps: Deps, t: Bound, sessionId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(PauseInput, raw);
  await withTx(deps.sql, async (tx) => {
    const [done] = await tx<{ sessionId: number }[]>`SELECT session_id FROM technician_session_pauses WHERE pause_key = ${input.clientKey}`;
    if (done) {
      if (Number(done.sessionId) !== sessionId) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一张钟单，请刷新后重试');
      return;
    }
    await lockQueue(tx);
    const s = await lockRoomSession(tx, sessionId, t.spaceId);
    const at = ctx.at ?? new Date();
    await startPauseLocked(tx, s, { reason: input.reason, clientKey: input.clientKey, terminalId: t.id }, ctx.actor, at);
    await auditOp(tx, ctx, {
      action: 'room_terminal_pause',
      targetType: 'technician_session',
      targetId: sessionId,
      detail: { sessionNo: s.sessionNo, reason: input.reason, terminalId: t.id },
      businessDate: await businessDate(tx, deps, at),
    });
  });
  wakeGuestMassageCatalogWatchers();
}

/**
 * 恢复计时：终端（只能恢复自己这间房的）或钟房（spaceId 为 null，note 必填），都只结束请求里点名的那一次暂停。
 * 原样重提（同一个操作编号）不再恢复一次；那一次已经结束的（钟房先恢复了、下钟时自动结束了）终端算成功、钟房说明没在暂停——
 * 两种都不记操作编号，所以重提时照样按「那一次已结束」处理，不会去结束以后的另一次暂停
 */
export async function resumeSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext, terminal: Bound | null): Promise<void> {
  const input = parse(ResumeInput, raw);
  if (!terminal && input.note.length < 2) throw unprocessable('NOTE_REQUIRED', '钟房替终端恢复计时，请写一句说明（至少 2 个字）', { field: 'note' });
  await withTx(deps.sql, async (tx) => {
    const [done] = await tx<{ id: number; sessionId: number }[]>`SELECT id, session_id FROM technician_session_pauses WHERE resume_key = ${input.clientKey}`;
    if (done) {
      if (Number(done.sessionId) !== sessionId || Number(done.id) !== input.pauseId) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一次暂停，请刷新后重试');
      return;
    }
    await lockQueue(tx);
    const s = await lockRoomSession(tx, sessionId, terminal?.spaceId ?? null);
    // 钟单已锁：这张钟的暂停记录只在钟单锁里改，读到的就是现在的状态
    const [p] = await tx<{ sessionId: number; resumedAt: string | null }[]>`
      SELECT session_id, resumed_at FROM technician_session_pauses WHERE id = ${input.pauseId} AND store_id = ${currentStoreId()}`;
    if (!p || Number(p.sessionId) !== sessionId) throw notFound('这一次暂停不存在，请刷新');
    // 这一次已经结束（钟房先恢复了、下钟时自动结束了）：终端按恢复好了算；钟房那边说清楚，免得以为是自己恢复的
    if (p.resumedAt) {
      if (terminal) return;
      throw conflict('NOT_PAUSED', `钟单 ${s.sessionNo} 这一次暂停已经结束了，请刷新`);
    }
    const at = ctx.at ?? new Date();
    const seconds = await endPauseLocked(tx, Number(s.id), ctx.actor, at, terminal ? '' : `钟房恢复：${input.note}`, input.clientKey);
    if (seconds === null) throw conflict('NOT_PAUSED', `钟单 ${s.sessionNo} 没在暂停，请刷新`);
    await auditOp(tx, ctx, {
      action: 'room_terminal_resume',
      targetType: 'technician_session',
      targetId: sessionId,
      detail: { sessionNo: s.sessionNo, pausedSeconds: seconds, ...(terminal ? { terminalId: terminal.id } : { byClockroom: true, note: input.note }) },
      businessDate: await businessDate(tx, deps, at),
    });
  });
  wakeGuestMassageCatalogWatchers();
}

const RequestInput = z.object({
  clientKey,
  sessionId: z.number('请选择是哪一张钟').int().positive('请选择是哪一张钟'),
  kind: z.enum(TERMINAL_REQUEST_KINDS, '申请类型不正确'),
  reason: reasonOf('原因', MAX_TERMINAL_REASON),
  detail: noteOf(MAX_TERMINAL_REASON),
});

/** 提交给钟房的申请（BT1）：同一张钟、同一类还有没处理的不重复提交；原样重提拿回原来那一条 */
export async function createRequest(deps: Deps, t: Bound, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(RequestInput, raw);
  const run = () =>
    withTx(deps.sql, async (tx) => {
      const [same] = await tx<{ id: number; sessionId: number; kind: string; terminalId: number }[]>`
        SELECT id, session_id, kind, terminal_id FROM room_terminal_requests WHERE client_key = ${input.clientKey}`;
      if (same) {
        if (Number(same.sessionId) !== input.sessionId || same.kind !== input.kind || Number(same.terminalId) !== t.id) {
          throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一条申请，请刷新后重试');
        }
        return Number(same.id);
      }
      // 先认原样重提（2026-12-10 以前提交的退钟、加项目，结果待确认时重提照旧拿回原来那一条），再拦新提交的
      if (!isTerminalSubmitKind(input.kind)) {
        throw unprocessable('REQUEST_KIND_CLOSED', `「${TERMINAL_REQUEST_LABELS[input.kind]}」由钟房直接办，终端不能提交，请找钟房`, { field: 'kind' });
      }
      // 只锁这一张钟单读状态（不拿技师队列锁：申请不改钟单）
      const s = await lockRoomSession(tx, input.sessionId, t.spaceId);
      if (s.status !== 'waiting' && s.status !== 'serving') throw conflict('SESSION_ENDED', `钟单 ${s.sessionNo} 已结束，不用再申请`);
      const [open] = await tx<{ id: number }[]>`
        SELECT id FROM room_terminal_requests WHERE session_id = ${input.sessionId} AND kind = ${input.kind} AND status = 'pending' LIMIT 1`;
      if (open) throw conflict('REQUEST_PENDING', `这张钟的「${TERMINAL_REQUEST_LABELS[input.kind]}」已经提交过，钟房还没处理，请稍等`);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO room_terminal_requests (store_id, terminal_id, space_id, session_id, kind, reason, detail, client_key, created_by)
        VALUES (${currentStoreId()}, ${t.id}, ${t.spaceId}, ${input.sessionId}, ${input.kind}, ${input.reason}, ${input.detail}, ${input.clientKey}, ${ctx.actor.id})
        RETURNING id`;
      const at = ctx.at ?? new Date();
      await auditOp(tx, ctx, {
        action: 'room_terminal_request',
        targetType: 'room_terminal_request',
        targetId: Number(row!.id),
        detail: { kind: input.kind, sessionNo: s.sessionNo, reason: input.reason, ...(input.detail ? { detail: input.detail } : {}), spaceId: t.spaceId },
        businessDate: await businessDate(tx, deps, at),
      });
      return Number(row!.id);
    });
  return retryOnKey(run, 'room_terminal_requests_client_key_uq');
}

/** 两台设备（或一次超时重提）同时用同一个操作编号：唯一索引拦下的那一次重跑一遍，读回原来那一条 */
async function retryOnKey<T>(run: () => Promise<T>, constraint: string): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isUniqueViolation(error, constraint)) return run();
    throw error;
  }
}

/** 终端撤回自己还没处理的申请 */
export async function cancelRequest(deps: Deps, t: Bound, id: number, ctx: OpContext): Promise<void> {
  await withTx(deps.sql, async (tx) => {
    const [r] = await tx<{ status: string; terminalId: number }[]>`SELECT status, terminal_id FROM room_terminal_requests WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!r || Number(r.terminalId) !== t.id) throw notFound('申请不存在');
    if (r.status === 'cancelled') return;
    if (r.status !== 'pending') throw conflict('REQUEST_HANDLED', '钟房已经处理了这条申请，不能撤回');
    await tx`UPDATE room_terminal_requests SET status = 'cancelled', handled_by = ${ctx.actor.id}, handled_at = ${ctx.at ?? new Date()} WHERE id = ${id}`;
  });
}

const HandleInput = z.object({ status: z.enum(['done', 'rejected'], '请选择处理结果'), note: noteOf(MAX_TERMINAL_REASON) });

/** 钟房处理申请：在房态里办好后标已处理，或驳回（驳回要写原因） */
export async function handleRequest(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(HandleInput, raw);
  if (input.status === 'rejected' && input.note.length < 2) throw unprocessable('NOTE_REQUIRED', '驳回请写原因（至少 2 个字），终端上看得到', { field: 'note' });
  await withTx(deps.sql, async (tx) => {
    const [r] = await tx<{ status: string; kind: string; sessionId: number }[]>`
      SELECT status, kind, session_id FROM room_terminal_requests WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!r) throw notFound('申请不存在');
    if (r.status === input.status) return;
    if (r.status !== 'pending') throw conflict('REQUEST_HANDLED', r.status === 'cancelled' ? '终端已经撤回了这条申请' : '这条申请已经处理过了，请刷新');
    const at = ctx.at ?? new Date();
    await tx`UPDATE room_terminal_requests SET status = ${input.status}, handled_by = ${ctx.actor.id}, handled_at = ${at}, handle_note = ${input.note} WHERE id = ${id}`;
    await auditOp(tx, ctx, {
      action: 'room_terminal_request_handled',
      targetType: 'room_terminal_request',
      targetId: id,
      detail: { kind: r.kind, sessionId: Number(r.sessionId), status: input.status, ...(input.note ? { note: input.note } : {}) },
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

const CallInput = z.object({ clientKey, target: z.enum(SERVICE_CALL_TARGETS, '呼叫的类别不正确').default(UNIFIED_CALL_TARGET), note: noteOf(MAX_TERMINAL_NOTE) });

/**
 * 呼叫服务：同一间房还没完成的不重复呼叫；原样重提拿回原来那一条。12.13 起只有一个「呼叫服务顾问」（TO2）：
 * 新的呼叫只收这一类，别的类别是 12.13 以前本机「结果待确认」里留下的，按编号认出原来那一条就照旧拿回，没有的拒绝
 */
export async function createCall(deps: Deps, t: Bound, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(CallInput, raw);
  const run = () =>
    withTx(deps.sql, async (tx) => {
      const [same] = await tx<{ id: number; target: string; terminalId: number }[]>`
        SELECT id, target, terminal_id FROM room_service_calls WHERE client_key = ${input.clientKey}`;
      if (same) {
        if (same.target !== input.target || Number(same.terminalId) !== t.id) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一次呼叫，请刷新后重试');
        return Number(same.id);
      }
      if (input.target !== UNIFIED_CALL_TARGET) throw unprocessable('CALL_TARGET_CLOSED', `呼叫服务不再分类别，请刷新后点「${CALL_BUTTON_LABEL}」`, { field: 'target' });
      // 同一台终端的呼叫排队写：锁终端这一行；仅拦截尚未响应的待处理呼叫，康美响应后允许再次发起一键呼叫
      await tx`SELECT id FROM room_terminals WHERE id = ${t.id} FOR UPDATE`;
      const [open] = await tx<{ id: number }[]>`
        SELECT id FROM room_service_calls WHERE terminal_id = ${t.id} AND target = ${input.target} AND status = 'pending' LIMIT 1`;
      if (open) throw conflict('CALL_OPEN', `已经呼叫过${SERVICE_CALL_TARGET_LABELS[input.target]}，正在等待响应，请稍等`);
      const at = ctx.at ?? new Date();
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO room_service_calls (store_id, terminal_id, space_id, target, note, client_key, created_by, created_at)
        VALUES (${currentStoreId()}, ${t.id}, ${t.spaceId}, ${input.target}, ${input.note}, ${input.clientKey}, ${ctx.actor.id}, ${at})
        RETURNING id`;
      await auditOp(tx, ctx, {
        action: 'room_terminal_call',
        targetType: 'room_service_call',
        targetId: Number(row!.id),
        detail: { target: input.target, ...(input.note ? { note: input.note } : {}), spaceId: t.spaceId },
        businessDate: await businessDate(tx, deps, at),
      });
      return Number(row!.id);
    });
  const id = await retryOnKey(run, 'room_service_calls_client_key_uq');
  wakeCallWatchers();
  return id;
}

/** 呼叫的状态：终端取消（只能是自己的、还没被响应的），后台响应、完成 */
export async function moveCall(deps: Deps, id: number, to: 'acked' | 'done' | 'cancelled', ctx: OpContext, terminal: Bound | null): Promise<void> {
  await withTx(deps.sql, async (tx) => {
    const [c] = await tx<{ status: string; terminalId: number }[]>`SELECT status, terminal_id FROM room_service_calls WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!c || (terminal && Number(c.terminalId) !== terminal.id)) throw notFound('呼叫不存在');
    if (c.status === to || (to === 'acked' && c.status === 'done')) return;
    if (to === 'cancelled' && c.status === 'acked') throw conflict('CALL_CLOSED', '康美已经响应了这次呼叫，无需取消');
    if (c.status === 'done' || c.status === 'cancelled') throw conflict('CALL_CLOSED', c.status === 'done' ? '这次呼叫已经完成了' : '终端已经取消了这次呼叫');
    const at = ctx.at ?? new Date();
    if (to === 'acked') await tx`UPDATE room_service_calls SET status = 'acked', acked_by = ${ctx.actor.id}, acked_at = ${at} WHERE id = ${id}`;
    else {
      await tx`
        UPDATE room_service_calls SET status = ${to}, closed_by = ${ctx.actor.id}, closed_at = ${at},
               acked_by = coalesce(acked_by, ${to === 'done' ? ctx.actor.id : null}), acked_at = coalesce(acked_at, ${to === 'done' ? at : null})
        WHERE id = ${id}`;
    }
  });
  // 康美养生页的呼叫弹窗跟着改状态（写「已由 ×× 响应」）
  wakeCallWatchers();
}

/** 康美养生页的呼叫弹窗（TO3）：本店待响应的呼叫，与最近 2 小时已响应、完成、取消的；version 是这份名单（编号、状态、谁响应的）的摘要 */
async function liveCalls(db: Db): Promise<ServiceCallLive> {
  const rows = await db<CallRow[]>`
    ${callsSql(db)}
    WHERE c.store_id = ${currentStoreId()}
      AND (c.status = 'pending' OR (c.status = 'acked' AND c.acked_at > now() - interval '2 hours') OR c.closed_at > now() - interval '2 hours')
    ORDER BY c.id DESC LIMIT 60`;
  const calls = rows.map(callView);
  const version = createHash('sha256')
    .update(JSON.stringify(calls.map((c) => [c.id, c.status, c.ackedByName])))
    .digest('hex')
    .slice(0, 16);
  return { serverTime: new Date().toISOString(), version, calls };
}

const LiveQuery = z.object({ since: z.string().max(64).optional(), wait: z.enum(['0', '1']).optional() });

// ───────────────────────── 后台「技师 → 包房终端」 ─────────────────────────

export async function adminView(deps: Deps, canManage: boolean): Promise<TerminalAdminView> {
  const { sql } = deps;
  const store = currentStoreId();
  const rows = await sql<
    (RoomRow & { tid: number; staffId: number; username: string; accountName: string; byDevice: boolean; note: string; lastSeenAt: string | null; createdAt: string; seenRecently: boolean })[]
  >`
    SELECT rt.id AS tid, rt.staff_id, st.username, st.display_name AS account_name, rt.device_hash IS NOT NULL AS by_device, rt.note, rt.last_seen_at, rt.created_at,
           coalesce(rt.last_seen_at > now() - make_interval(secs => ${TERMINAL_OFFLINE_SECONDS}), false) AS seen_recently,
           sp.id, coalesce(sp.bed_no, sp.code) AS code, sp.display_name, sp.business_type, sp.capacity, f.code AS floor_code
    FROM room_terminals rt JOIN staff st ON st.id = rt.staff_id JOIN spaces sp ON sp.id = rt.space_id JOIN floors f ON f.id = sp.floor_id
    WHERE rt.active AND rt.store_id = ${store}
    ORDER BY f.sort_order, f.code, coalesce(sp.bed_no, sp.code)`;
  const at = new Date();
  const facts: Map<number, RoomFacts> = rows.length
    ? await loadRoomFacts(
        sql,
        await businessDate(sql, deps, at),
        rows.map((r) => Number(r.id)),
      )
    : new Map();
  const terminals: TerminalRow[] = rows.map((r) => {
    const spaceId = Number(r.id);
    const sessions = (facts.get(spaceId)?.guests ?? [])
      .flatMap((g) => g.sessions)
      .filter((s) => s.status !== 'done' && (s.spaceId === null || Number(s.spaceId) === spaceId))
      .map((s) => ({
        id: Number(s.id),
        sessionNo: s.sessionNo,
        techNo: s.techNo,
        techName: s.techName,
        itemName: s.itemName,
        status: s.status === 'serving' ? ('serving' as const) : ('waiting' as const),
        plannedEnd: s.status === 'serving' ? plannedEndIso(s, at.getTime()) : null,
        paused: !!s.pausedAt,
      }));
    return {
      id: Number(r.tid),
      staffId: Number(r.staffId),
      account: r.username,
      accountName: r.accountName,
      byDevice: r.byDevice,
      room: roomOfRow(r),
      note: r.note,
      online: r.seenRecently,
      lastSeenAt: r.lastSeenAt,
      sessions,
      createdAt: r.createdAt,
    };
  });
  const requests = await sql<RequestRow[]>`
    ${requestsSql(sql)} WHERE r.store_id = ${store} AND (r.status = 'pending' OR r.handled_at > now() - interval '12 hours') ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT 60`;
  const calls = await sql<CallRow[]>`
    ${callsSql(sql)}
    WHERE c.store_id = ${store}
      AND (c.status = 'pending' OR (c.status = 'acked' AND c.acked_at > now() - interval '12 hours') OR c.closed_at > now() - interval '12 hours')
    ORDER BY (c.status IN ('pending', 'acked')) DESC, c.id DESC LIMIT 60`;
  const paused = await sql<
    { sessionId: number; pauseId: number; sessionNo: string; roomCode: string | null; roomName: string | null; techNo: string; techName: string; pausedAt: string; reason: string }[]
  >`
    SELECT s.id AS session_id, p.id AS pause_id, s.session_no, coalesce(sp.bed_no, sp.code) AS room_code, sp.display_name AS room_name, t.tech_no, t.name AS tech_name, s.paused_at, p.reason
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id LEFT JOIN spaces sp ON sp.id = s.space_id
    JOIN technician_session_pauses p ON p.session_id = s.id AND p.resumed_at IS NULL
    WHERE s.store_id = ${store} AND s.paused_at IS NOT NULL
    ORDER BY s.paused_at`;
  // 终端号：岗位「包房终端」的账号与各绑了几台设备（只给能解绑的看；绑定在设备上做，店主 2026-12-14）
  let accounts: TerminalAdminView['accounts'] = null;
  if (canManage) {
    const list = await sql<{ id: number; username: string; displayName: string; devices: number; legacyCode: string | null; legacyName: string | null }[]>`
      SELECT s.id, s.username, s.display_name,
             (SELECT count(*)::int FROM room_terminals rt WHERE rt.staff_id = s.id AND rt.active AND rt.device_hash IS NOT NULL AND rt.store_id = ${store}) AS devices,
             l.code AS legacy_code, l.display_name AS legacy_name
      FROM staff s
      LEFT JOIN LATERAL (
        SELECT coalesce(sp.bed_no, sp.code) AS code, sp.display_name FROM room_terminals rt JOIN spaces sp ON sp.id = rt.space_id
        WHERE rt.staff_id = s.id AND rt.active AND rt.device_hash IS NULL LIMIT 1
      ) l ON true
      WHERE s.role = 'room_terminal' AND s.active AND NOT s.system AND ${staffInStore(sql, store)}
      ORDER BY s.username`;
    accounts = list.map((a) => ({
      id: Number(a.id),
      username: a.username,
      displayName: a.displayName,
      devices: a.devices,
      legacyRoom: a.legacyCode === null ? null : spaceLabel(a.legacyCode, a.legacyName ?? ''),
    }));
  }
  return {
    serverTime: at.toISOString(),
    terminals,
    requests: requests.map(requestView),
    calls: calls.map(callView),
    paused: paused.map((p) => ({
      sessionId: Number(p.sessionId),
      pauseId: Number(p.pauseId),
      sessionNo: p.sessionNo,
      roomLabel: p.roomCode ? spaceLabel(p.roomCode, p.roomName) : '（没记房间）',
      techLabel: `${p.techNo} 号 ${p.techName}`,
      pausedAt: p.pausedAt,
      reason: p.reason,
    })),
    accounts,
  };
}

/** 解绑（后台，要「维护技师名册」）：只把 active 改成 false（历史留着）；解绑以后这台终端什么都看不到，要在设备上用终端号重新绑。这个位置上绑着的对客按摩电视一起解绑（电视上重新出终端号） */
export async function unbindTerminal(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  await withTx(deps.sql, async (tx) => {
    const [t] = await tx<{ active: boolean; spaceId: number; staffId: number; byDevice: boolean }[]>`
      SELECT active, space_id, staff_id, device_hash IS NOT NULL AS by_device FROM room_terminals WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!t) throw notFound('终端不存在');
    if (!t.active) return;
    const at = ctx.at ?? new Date();
    await tx`UPDATE room_terminals SET active = false, ended_by = ${ctx.actor.id}, ended_at = ${at} WHERE id = ${id}`;
    // 这个位置上的对客按摩电视一起解绑（GM6「后台解绑该房后两包同时失效」；锁顺序：终端一行 → 这个位置已绑的对客按摩设备，与后台绑定同向）
    const devices = await tx<{ id: number }[]>`
      UPDATE guest_massage_devices SET status = 'ended', ended_by = ${ctx.actor.id}, ended_at = ${at}, end_reason = '位置的终端在后台解绑'
      WHERE space_id = ${t.spaceId} AND status = 'bound' RETURNING id`;
    await auditOp(tx, ctx, {
      action: 'room_terminal_unbind',
      targetType: 'room_terminal',
      targetId: id,
      detail: {
        staffId: Number(t.staffId),
        spaceId: Number(t.spaceId),
        byDevice: t.byDevice,
        ...(devices.length ? { guestMassageDevices: devices.map((d) => Number(d.id)) } : {}),
      },
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

// ───────────────────────── 路由 ─────────────────────────

export function registerRoomTerminalRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;
  const legacyTerminal = guard('technician.roomTerminal');
  /** 包房钟控面板 6 位码配对免登守卫（店主 2026-12-28）：带有效 yuzu_panel_device 钥匙且已绑 → 放行；没带钥匙照旧走终端号登录 */
  const terminal: preHandlerAsyncHookHandler = async function (this: FastifyInstance, req, reply) {
    const d = req.panelDevice;
    if (d) {
      if (d.bound && d.actor) return;
      if (d.bound) throw new AppError(403, 'TERMINAL_ACCOUNT_OFF', '这台面板背后的终端号账号停用了：请店长在后台处理');
      throw conflict('TERMINAL_NOT_BOUND', '这台面板还没绑房间：请管理员在后台输入面板上显示的 6 位设备码');
    }
    return legacyTerminal.call(this, req, reply);
  };
  const view = (req: FastifyRequest) => (req.panelDevice?.bound ? terminalViewForBound(deps, req.panelDevice.bound) : terminalView(deps, req.actor, deviceOf(req)));
  const bound = (req: FastifyRequest) => (req.panelDevice?.bound ? Promise.resolve(req.panelDevice.bound) : requireBound(sql, req.actor, deviceOf(req)));
  const id = (req: FastifyRequest) => parse(idParam, req.params).id;
  /** 设备钥匙的 Cookie：只发给 /api/room-terminal 下的接口，脚本读不到；一年，设备每次取数据都顺延（与饭堂门口终端同一个写法） */
  const setDeviceKey = (req: FastifyRequest, reply: FastifyReply, key: string, cookieName = ROOM_TERMINAL_DEVICE_COOKIE) =>
    reply.setCookie(cookieName, key, {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.protocol === 'https' || config.cookieSecure,
      path: '/api/room-terminal',
      maxAge: DEVICE_COOKIE_DAYS * 86_400,
    });

  app.get('/api/room-terminal', { preHandler: terminal }, async (req, reply) => {
    const v = await view(req);
    const panelKey = req.cookies[PANEL_DEVICE_COOKIE];
    if (req.panelDevice?.bound && panelKey) {
      setDeviceKey(req, reply, panelKey, PANEL_DEVICE_COOKIE);
    } else {
      const key = req.cookies[ROOM_TERMINAL_DEVICE_COOKIE];
      if (v.terminal?.byDevice && key) setDeviceKey(req, reply, key);
    }
    return v;
  });
  // 设备自助绑房间（旧版 GeckoView 壳 / 网页端登录 15 分钟内使用；免登 6 位码面板不允许自助改绑房间）
  app.get('/api/room-terminal/rooms', { preHandler: legacyTerminal }, async (req) => bindOptions(sql, req.actor, await bindWindowOf(sql, req)));
  app.post('/api/room-terminal/bind', { preHandler: legacyTerminal }, async (req, reply) => {
    const key = await bindDevice(deps, req.body, ctxOf(req), await bindWindowOf(sql, req), req.cookies[ROOM_TERMINAL_DEVICE_COOKIE] ?? null);
    setDeviceKey(req, reply, key);
    return terminalView(deps, req.actor, deviceHashOf(key));
  });
  app.get('/api/room-terminal/bill', { preHandler: terminal }, async (req) => terminalBill(deps, await bound(req)));
  app.get('/api/room-terminal/technician', { preHandler: terminal }, async (req) => {
    await bound(req);
    const q = parse(
      z.object({ code: z.string().trim().max(32).optional(), uid: z.string().trim().max(64).optional() }).refine((v) => !!v.code || !!v.uid, '请刷工牌或输入工号'),
      req.query,
    );
    return poolTechnician(sql, q);
  });
  app.post('/api/room-terminal/sessions/:id/start', { preHandler: terminal }, async (req) => {
    await terminalStart(deps, await bound(req), id(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/sessions/:id/extend', { preHandler: terminal }, async (req) => {
    await terminalExtend(deps, await bound(req), id(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/sessions/:id/finish', { preHandler: terminal }, async (req) => {
    await terminalFinish(deps, await bound(req), id(req), ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/sessions/:id/pause', { preHandler: terminal }, async (req) => {
    await terminalPause(deps, await bound(req), id(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/sessions/:id/resume', { preHandler: terminal }, async (req) => {
    await resumeSession(deps, id(req), req.body, ctxOf(req), await bound(req));
    return view(req);
  });
  app.post('/api/room-terminal/requests', { preHandler: terminal }, async (req) => {
    await createRequest(deps, await bound(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/requests/:id/cancel', { preHandler: terminal }, async (req) => {
    await cancelRequest(deps, await bound(req), id(req), ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/calls', { preHandler: terminal }, async (req) => {
    await createCall(deps, await bound(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/calls/:id/cancel', { preHandler: terminal }, async (req) => {
    await moveCall(deps, id(req), 'cancelled', ctxOf(req), await bound(req));
    return view(req);
  });

  // 后台：钟房、康美与名册维护看，钟房与康美响应呼叫（店主 2026-12-30 收窄去掉 frontdesk.operate / room.operate）；解绑要「维护技师名册」（绑定在设备上做，店主 2026-12-14）
  const dispatch = guard('technician.dispatch');
  const manage = guard('technician.manage');
  const callers = guardAny('technician.dispatch', 'room.arrange', 'room.dispatch');
  const admin = (req: FastifyRequest) => adminView(deps, can(req.actor, 'technician.manage'));

  app.get('/api/room-terminals', { preHandler: guardAny('technician.dispatch', 'technician.manage', 'room.arrange', 'room.dispatch') }, async (req) => admin(req));
  // 康美养生页的呼叫弹窗（12.13 第 2 条）：带上次的 version 与 wait=1 时，名单没变就等（最多 20 秒），一有变化马上回
  app.get('/api/room-terminals/calls/live', { preHandler: guardAny('technician.dispatch', 'technician.manage', 'room.arrange', 'room.dispatch') }, async (req, reply) => {
    const q = parse(LiveQuery, req.query ?? {});
    return longPoll(req, reply, {
      waitMs: q.wait === '1' ? LIVE_CALL_WAIT_SECONDS * 1000 : 0,
      read: () => sharedRead(sql, 'room-calls', () => liveCalls(sql)),
      changed: (live) => live.version !== q.since,
      sleep: waitForCallChange,
      recheckMs: LIVE_RECHECK_MS,
    });
  });
  app.post('/api/room-terminals/:id/unbind', { preHandler: manage }, async (req) => {
    await unbindTerminal(deps, id(req), ctxOf(req));
    return admin(req);
  });
  app.post('/api/room-terminals/requests/:id/handle', { preHandler: dispatch }, async (req) => {
    await handleRequest(deps, id(req), req.body, ctxOf(req));
    return admin(req);
  });
  app.post('/api/room-terminals/calls/:id/ack', { preHandler: callers }, async (req) => {
    await moveCall(deps, id(req), 'acked', ctxOf(req), null);
    return admin(req);
  });
  app.post('/api/room-terminals/calls/:id/done', { preHandler: callers }, async (req) => {
    await moveCall(deps, id(req), 'done', ctxOf(req), null);
    return admin(req);
  });
  app.post('/api/room-terminals/sessions/:id/resume', { preHandler: dispatch }, async (req) => {
    await resumeSession(deps, id(req), req.body, ctxOf(req), null);
    return admin(req);
  });
}

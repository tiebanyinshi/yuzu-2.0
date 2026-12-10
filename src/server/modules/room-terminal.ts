// 包房技师终端第 1 批（店主 2026-12-09，docs/ROOM_TERMINAL.md）：每间技师房一台平板，「包房终端」设备账号（岗位 room_terminal）登录，
// 只能看、只能操作后台绑给它的那一间房（BT5，店主 2026-12-09 定：每个平板只绑定一个房间）。
//   · 到房上钟：刷工牌认技师 → 当面核对客人手牌 → 开始计时（与到房核对同一个函数 arriveCore，终端模式多核对房间与技师）；
//   · 加钟：就是房态中心的续钟（extendRoom，操作编号类型 bill_post）：原项目再加一钟，价格照挂账，记到客人手牌上；
//     「5 秒内可撤销」在终端上做：确认后 5 秒才发请求，撤销什么都不发；
//   · 暂停 / 恢复计时（BT2）：暂停的时间顺延下钟、不算提成（clockroom-pause.ts）；钟房能替终端恢复；
//   · 换技师 / 换项目 / 换房 / 退钟 / 加项目：只提交申请，钟房在房态里办好后标已处理或驳回（BT1）；
//   · 呼叫服务：前台 / 水吧 / 保洁 / 服务台，前台、钟房、房务在后台「包房终端」里接单、完成；
//   · 只读账单：这间房里客人的有效挂账，手牌号只露后两位；终端上不显示提成（BT3），不收款、不改价。
//   · 第 2 批 · 茶水点单：就是房态点单（room-orders.ts 的 placeRoomOrder，操作编号类型 room_order_water / room_order_fruit）——
//     挂到这间房现在那位客人的手牌上、出品单送水吧 / 果吧；只能点绑的这一间、这间房开放的出品口与门店配置的分类，终端上不撤单。
//
// 锁（docs/LOCKING.md「包房终端」）：暂停 / 恢复与上钟、下钟同一顺序——技师队列 → 钟单一行；申请与呼叫各锁自己那一行（不碰账、不碰钟单）。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  MAX_TERMINAL_NOTE,
  MAX_TERMINAL_REASON,
  maskTag,
  SERVICE_CALL_TARGETS,
  TERMINAL_OFFLINE_SECONDS,
  TERMINAL_REQUEST_KINDS,
  TERMINAL_REQUEST_LABELS,
  SERVICE_CALL_TARGET_LABELS,
  type ServiceCall,
  type TerminalAdminRequest,
  type TerminalAdminView,
  type TerminalBill,
  type TerminalOrder,
  type TerminalOrderMenu,
  TERMINAL_ORDER_HISTORY,
  terminalOrderable,
  type TerminalRequest,
  type TerminalRoom,
  type TerminalRow,
  type TerminalSession,
  type TerminalView,
} from '@shared/room-terminal';
import { plannedEndIso } from '@shared/clockroom';
import { can } from '@shared/permissions';
import { isTechnicianBusinessType, spaceLabel } from '@shared/spaces';
import type { Db, Tx } from '../db';
import { isUniqueViolation } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { businessDate, setTxTimeouts } from './frontdesk';
import { lockQueue, lockSession } from './clockroom';
import { arriveCore } from './clockroom-arrive';
import { endPauseLocked, startPauseLocked } from './clockroom-pause';
import { loadRoomFacts, type RoomFacts, type SessionFact } from './room-center-core';
import { extendRoom } from './room-center-ops';
import { currentRoomOrders, placeRoomOrder, roomOrderMenuOf, roomOrderTarget } from './room-orders';
import { roomOrderCategoryOf } from '@shared/room-orders';
import { poolTechnician } from './pool';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const reasonOf = (label: string, max: number) => z.string(`请填写${label}`).trim().min(2, `${label}至少 2 个字`).max(max, `${label}最多 ${max} 字`);
const noteOf = (max: number) => z.string().trim().max(max, `说明最多 ${max} 字`).default('');

/** 账号 s 在不在这家店（没登记门店的算默认门店的，与员工名单、授权人名单同一个口径） */
const staffInStore = (db: Db, store: number) => db`(EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id AND x.store_id = ${store})
  OR (NOT EXISTS (SELECT 1 FROM staff_stores x WHERE x.staff_id = s.id) AND ${store}::bigint = ${DEFAULT_STORE_ID}::bigint))`;

/** 终端取数据时最多每 15 秒记一次「最近在线」 */
const SEEN_THROTTLE_SECONDS = 15;

interface Bound {
  id: number;
  spaceId: number;
  note: string;
}

/** 这个账号绑的终端（只认本店、还在用的）；没绑为 null */
async function boundOf(db: Db, actor: Actor): Promise<Bound | null> {
  const [t] = await db<Bound[]>`
    SELECT id, space_id, note FROM room_terminals WHERE staff_id = ${actor.id} AND active AND store_id = ${currentStoreId()}`;
  return t ? { id: Number(t.id), spaceId: Number(t.spaceId), note: t.note } : null;
}

async function requireBound(db: Db, actor: Actor): Promise<Bound> {
  const t = await boundOf(db, actor);
  if (!t) throw conflict('TERMINAL_NOT_BOUND', '这台终端还没绑房间：请店长在后台「技师 → 包房终端」里绑一间房');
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

function sessionView(s: SessionFact, tagCode: string, at: number, pauseId: number | null): TerminalSession {
  const serving = s.status === 'serving';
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
    perClockMinutes: Math.max(1, Math.round(s.minutes / Math.max(1, s.clocks))),
  };
}

/** 这间房里还没结束的钟（同一个营业日的房态事实；做完的不给） */
async function roomSessions(deps: Deps, spaceId: number): Promise<{ sessions: TerminalSession[]; visitIds: number[] }> {
  const at = new Date();
  const facts = (await loadRoomFacts(deps.sql, await businessDate(deps.sql, deps, at), [spaceId])).get(spaceId);
  const sessions: TerminalSession[] = [];
  const visitIds: number[] = [];
  const open = (facts?.guests ?? []).flatMap((g) => g.sessions.filter((s) => s.pausedAt).map((s) => Number(s.id)));
  const pauses = new Map<number, number>();
  if (open.length) {
    const rows = await deps.sql<{ id: number; sessionId: number }[]>`
      SELECT id, session_id FROM technician_session_pauses WHERE session_id = ANY(${open}::bigint[]) AND resumed_at IS NULL`;
    for (const r of rows) pauses.set(Number(r.sessionId), Number(r.id));
  }
  for (const g of facts?.guests ?? []) {
    visitIds.push(Number(g.visit.id));
    for (const s of g.sessions) {
      if (s.status === 'done' || (s.spaceId !== null && Number(s.spaceId) !== spaceId)) continue;
      sessions.push(sessionView(s, g.visit.tagCode, at.getTime(), pauses.get(Number(s.id)) ?? null));
    }
  }
  sessions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  return { sessions, visitIds: [...new Set(visitIds)] };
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

/** 终端整页：绑的房间、房里还没结束的钟、今天的申请与呼叫（顺便记「最近在线」） */
export async function terminalView(deps: Deps, actor: Actor): Promise<TerminalView> {
  const { sql } = deps;
  const t = await boundOf(sql, actor);
  const serverTime = new Date().toISOString();
  if (!t) return { serverTime, terminal: null, room: null, sessions: [], requests: [], calls: [] };
  await sql`
    UPDATE room_terminals SET last_seen_at = now()
    WHERE id = ${t.id} AND (last_seen_at IS NULL OR last_seen_at < now() - make_interval(secs => ${SEEN_THROTTLE_SECONDS}))`;
  const [room] = await sql<RoomRow[]>`${roomsSql(sql)} WHERE sp.id = ${t.spaceId}`;
  const { sessions } = await roomSessions(deps, t.spaceId);
  // 申请与呼叫：还没办完的，加上最近 12 小时办完的（技师看得到钟房怎么回的）
  const requests = await sql<RequestRow[]>`
    ${requestsSql(sql)} WHERE r.terminal_id = ${t.id} AND (r.status = 'pending' OR r.handled_at > now() - interval '12 hours') ORDER BY r.id DESC LIMIT 20`;
  const calls = await sql<CallRow[]>`
    ${callsSql(sql)} WHERE c.terminal_id = ${t.id} AND (c.status IN ('pending', 'acked') OR c.closed_at > now() - interval '12 hours') ORDER BY c.id DESC LIMIT 20`;
  return {
    serverTime,
    terminal: { id: t.id, note: t.note },
    room: room ? roomOfRow(room) : null,
    sessions,
    requests: requests.map(requestView),
    calls: calls.map(callView),
  };
}

/** 只读账单：这间房里客人的有效挂账（手牌只露后两位；不显示提成） */
export async function terminalBill(deps: Deps, actor: Actor): Promise<TerminalBill> {
  const t = await requireBound(deps.sql, actor);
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

// ───────────────────────── 茶水点单（第 2 批） ─────────────────────────

const roomKeyOf = (t: Bound) => `s${t.spaceId}`;

/** 点单面板：这间房开放的出品口、挂在哪张手牌（只露后两位）、能点的、本房客人点过的 */
export async function terminalOrderMenu(deps: Deps, actor: Actor): Promise<TerminalOrderMenu> {
  const t = await requireBound(deps.sql, actor);
  const key = roomKeyOf(t);
  const target = await roomOrderTarget(deps.sql, key);
  const [menu, orders] = await Promise.all([roomOrderMenuOf(deps.sql, deps, (o) => target.outlets.includes(o)), currentRoomOrders(deps.sql, key, TERMINAL_ORDER_HISTORY)]);
  return {
    outlets: target.outlets,
    tagHint: target.tagCode === null ? null : maskTag(target.tagCode),
    dishes: menu.dishes
      .filter(terminalOrderable)
      .flatMap((d) => (d.outlet === 'water' || d.outlet === 'fruit' ? [{ id: d.id, name: d.name, outlet: d.outlet, category: roomOrderCategoryOf(d), price: d.price, remaining: d.remaining }] : [])),
    orders: orders.map(
      (o): TerminalOrder => ({
        id: o.id,
        outlet: o.outlet,
        orderNo: o.orderNo,
        createdAt: o.createdAt,
        total: o.total,
        lines: o.lines.map((l) => ({ name: l.name, quantity: l.quantity, amount: l.amount, voided: l.status === 'voided' })),
      }),
    ),
  };
}

/** 下单：只能点绑的这一间（房间由服务端按绑定定，不从请求里取） */
export async function terminalOrder(deps: Deps, raw: unknown, ctx: OpContext): Promise<void> {
  const t = await requireBound(deps.sql, ctx.actor);
  await placeRoomOrder(deps, roomKeyOf(t), raw, ctx, { terminal: true });
}

const StartInput = z.object({ technicianId: z.number('请先刷工牌').int().positive('请先刷工牌'), tagCode: z.string('请填写客人的手牌号') });

/** 到房上钟：刷了工牌的技师、这间房的钟、当面核对客人的手牌 */
export async function terminalStart(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const t = await requireBound(deps.sql, ctx.actor);
  const input = parse(StartInput, raw);
  await arriveCore(deps, sessionId, { tagCode: input.tagCode }, ctx, { spaceId: t.spaceId, technicianId: input.technicianId });
}

const ExtendInput = z.object({ clientKey, expectedTotal: z.number().int().positive('价格不正确') });

/** 加钟：原项目再加一钟（与房态中心续钟同一个函数：价格核对、预约冲突、挂到客人手牌都在那里） */
export async function terminalExtend(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const t = await requireBound(deps.sql, ctx.actor);
  const input = parse(ExtendInput, raw);
  await extendRoom(deps, t.spaceId, { clientKey: input.clientKey, sessionId, quantity: 1, expectedTotal: input.expectedTotal }, ctx);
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
export async function terminalPause(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const t = await requireBound(deps.sql, ctx.actor);
  const input = parse(PauseInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [done] = await tx<{ sessionId: number }[]>`SELECT session_id FROM technician_session_pauses WHERE pause_key = ${input.clientKey}`;
    if (done) {
      if (Number(done.sessionId) !== sessionId) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一张钟单，请刷新后重试');
      return;
    }
    await lockQueue(tx);
    const s = await lockRoomSession(tx, sessionId, t.spaceId);
    const at = ctx.at ?? new Date();
    await startPauseLocked(tx, s, { reason: input.reason, clientKey: input.clientKey, terminalId: t.id }, ctx.actor, at);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_terminal_pause',
      targetType: 'technician_session',
      targetId: sessionId,
      detail: { sessionNo: s.sessionNo, reason: input.reason, terminalId: t.id },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

/**
 * 恢复计时：终端（只能恢复自己这间房的）或钟房（spaceId 为 null，note 必填），都只结束请求里点名的那一次暂停。
 * 原样重提（同一个操作编号）不再恢复一次；那一次已经结束的（钟房先恢复了、下钟时自动结束了）终端算成功、钟房说明没在暂停——
 * 两种都不记操作编号，所以重提时照样按「那一次已结束」处理，不会去结束以后的另一次暂停
 */
export async function resumeSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext, terminal: Bound | null): Promise<void> {
  const input = parse(ResumeInput, raw);
  if (!terminal && input.note.length < 2) throw unprocessable('NOTE_REQUIRED', '钟房替终端恢复计时，请写一句说明（至少 2 个字）', { field: 'note' });
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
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
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_terminal_resume',
      targetType: 'technician_session',
      targetId: sessionId,
      detail: { sessionNo: s.sessionNo, pausedSeconds: seconds, ...(terminal ? { terminalId: terminal.id } : { byClockroom: true, note: input.note }) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

const RequestInput = z.object({
  clientKey,
  sessionId: z.number('请选择是哪一张钟').int().positive('请选择是哪一张钟'),
  kind: z.enum(TERMINAL_REQUEST_KINDS, '申请类型不正确'),
  reason: reasonOf('原因', MAX_TERMINAL_REASON),
  detail: noteOf(MAX_TERMINAL_REASON),
});

/** 提交给钟房的申请（BT1）：同一张钟、同一类还有没处理的不重复提交；原样重提拿回原来那一条 */
export async function createRequest(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const t = await requireBound(deps.sql, ctx.actor);
  const input = parse(RequestInput, raw);
  const run = () =>
    deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [same] = await tx<{ id: number; sessionId: number; kind: string; terminalId: number }[]>`
        SELECT id, session_id, kind, terminal_id FROM room_terminal_requests WHERE client_key = ${input.clientKey}`;
      if (same) {
        if (Number(same.sessionId) !== input.sessionId || same.kind !== input.kind || Number(same.terminalId) !== t.id) {
          throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一条申请，请刷新后重试');
        }
        return Number(same.id);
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
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'room_terminal_request',
        targetType: 'room_terminal_request',
        targetId: Number(row!.id),
        detail: { kind: input.kind, sessionNo: s.sessionNo, reason: input.reason, ...(input.detail ? { detail: input.detail } : {}), spaceId: t.spaceId },
        ip: ctx.ip,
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
export async function cancelRequest(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  const t = await requireBound(deps.sql, ctx.actor);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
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
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [r] = await tx<{ status: string; kind: string; sessionId: number }[]>`
      SELECT status, kind, session_id FROM room_terminal_requests WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!r) throw notFound('申请不存在');
    if (r.status === input.status) return;
    if (r.status !== 'pending') throw conflict('REQUEST_HANDLED', r.status === 'cancelled' ? '终端已经撤回了这条申请' : '这条申请已经处理过了，请刷新');
    const at = ctx.at ?? new Date();
    await tx`UPDATE room_terminal_requests SET status = ${input.status}, handled_by = ${ctx.actor.id}, handled_at = ${at}, handle_note = ${input.note} WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_terminal_request_handled',
      targetType: 'room_terminal_request',
      targetId: id,
      detail: { kind: r.kind, sessionId: Number(r.sessionId), status: input.status, ...(input.note ? { note: input.note } : {}) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

const CallInput = z.object({ clientKey, target: z.enum(SERVICE_CALL_TARGETS, '请选择呼叫谁'), note: noteOf(MAX_TERMINAL_NOTE) });

/** 呼叫服务：同一间房呼叫同一处、还没完成的不重复呼叫；原样重提拿回原来那一条 */
export async function createCall(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const t = await requireBound(deps.sql, ctx.actor);
  const input = parse(CallInput, raw);
  const run = () =>
    deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [same] = await tx<{ id: number; target: string; terminalId: number }[]>`
        SELECT id, target, terminal_id FROM room_service_calls WHERE client_key = ${input.clientKey}`;
      if (same) {
        if (same.target !== input.target || Number(same.terminalId) !== t.id) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一次呼叫，请刷新后重试');
        return Number(same.id);
      }
      // 同一台终端的呼叫排队写：锁终端这一行
      await tx`SELECT id FROM room_terminals WHERE id = ${t.id} FOR UPDATE`;
      const [open] = await tx<{ id: number }[]>`
        SELECT id FROM room_service_calls WHERE terminal_id = ${t.id} AND target = ${input.target} AND status IN ('pending', 'acked') LIMIT 1`;
      if (open) throw conflict('CALL_OPEN', `已经呼叫过${SERVICE_CALL_TARGET_LABELS[input.target]}，还没完成，请稍等`);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO room_service_calls (store_id, terminal_id, space_id, target, note, client_key, created_by)
        VALUES (${currentStoreId()}, ${t.id}, ${t.spaceId}, ${input.target}, ${input.note}, ${input.clientKey}, ${ctx.actor.id})
        RETURNING id`;
      const at = ctx.at ?? new Date();
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'room_terminal_call',
        targetType: 'room_service_call',
        targetId: Number(row!.id),
        detail: { target: input.target, ...(input.note ? { note: input.note } : {}), spaceId: t.spaceId },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
      return Number(row!.id);
    });
  return retryOnKey(run, 'room_service_calls_client_key_uq');
}

/** 呼叫的状态：终端取消（只能是自己的、还没完成的），后台响应、完成 */
export async function moveCall(deps: Deps, id: number, to: 'acked' | 'done' | 'cancelled', ctx: OpContext, terminal: Bound | null): Promise<void> {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [c] = await tx<{ status: string; terminalId: number }[]>`SELECT status, terminal_id FROM room_service_calls WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!c || (terminal && Number(c.terminalId) !== terminal.id)) throw notFound('呼叫不存在');
    if (c.status === to || (to === 'acked' && c.status === 'done')) return;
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
}

// ───────────────────────── 后台「技师 → 包房终端」 ─────────────────────────

export async function adminView(deps: Deps, canBind: boolean): Promise<TerminalAdminView> {
  const { sql } = deps;
  const store = currentStoreId();
  const rows = await sql<(RoomRow & { tid: number; staffId: number; username: string; accountName: string; note: string; lastSeenAt: string | null; createdAt: string; seenRecently: boolean })[]>`
    SELECT rt.id AS tid, rt.staff_id, st.username, st.display_name AS account_name, rt.note, rt.last_seen_at, rt.created_at,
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
    ${callsSql(sql)} WHERE c.store_id = ${store} AND (c.status IN ('pending', 'acked') OR c.closed_at > now() - interval '12 hours') ORDER BY (c.status IN ('pending', 'acked')) DESC, c.id DESC LIMIT 60`;
  const paused = await sql<
    { sessionId: number; pauseId: number; sessionNo: string; roomCode: string | null; roomName: string | null; techNo: string; techName: string; pausedAt: string; reason: string }[]
  >`
    SELECT s.id AS session_id, p.id AS pause_id, s.session_no, coalesce(sp.bed_no, sp.code) AS room_code, sp.display_name AS room_name, t.tech_no, t.name AS tech_name, s.paused_at, p.reason
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id LEFT JOIN spaces sp ON sp.id = s.space_id
    JOIN technician_session_pauses p ON p.session_id = s.id AND p.resumed_at IS NULL
    WHERE s.store_id = ${store} AND s.paused_at IS NOT NULL
    ORDER BY s.paused_at`;
  let bindable: TerminalAdminView['bindable'] = null;
  if (canBind) {
    const accounts = await sql<{ id: number; username: string; displayName: string }[]>`
      SELECT s.id, s.username, s.display_name FROM staff s
      WHERE s.role = 'room_terminal' AND s.active AND NOT s.system
        AND ${staffInStore(sql, store)}
        AND NOT EXISTS (SELECT 1 FROM room_terminals rt WHERE rt.staff_id = s.id AND rt.active)
      ORDER BY s.username`;
    const rooms = await sql<RoomRow[]>`
      ${roomsSql(sql)} WHERE sp.store_id = ${store} AND sp.active
        AND NOT EXISTS (SELECT 1 FROM room_terminals rt WHERE rt.space_id = sp.id AND rt.active)
      ORDER BY f.sort_order, f.code, coalesce(sp.bed_no, sp.code)`;
    bindable = {
      accounts: accounts.map((a) => ({ ...a, id: Number(a.id) })),
      rooms: rooms.filter((r) => isTechnicianBusinessType(r.businessType)).map(roomOfRow),
    };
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
    bindable,
  };
}

const BindInput = z.object({
  staffId: z.number('请选择终端账号').int().positive('请选择终端账号'),
  spaceId: z.number('请选择房间').int().positive('请选择房间'),
  note: noteOf(MAX_TERMINAL_NOTE),
});

/** 绑定：「包房终端」账号绑一间技师房（一个账号一间、一间一台） */
export async function bindTerminal(deps: Deps, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(BindInput, raw);
  const store = currentStoreId();
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [s] = await tx<{ role: string; active: boolean; system: boolean; inStore: boolean }[]>`
        SELECT s.role, s.active, s.system, ${staffInStore(tx, store)} AS in_store
        FROM staff s WHERE s.id = ${input.staffId} FOR UPDATE`;
      if (!s || !s.inStore) throw notFound('账号不存在');
      if (s.role !== 'room_terminal' || !s.active || s.system) throw unprocessable('NOT_TERMINAL_ACCOUNT', '只能绑岗位是「包房终端」、在用的账号（在后台「员工」里建）', { field: 'staffId' });
      const [sp] = await tx<{ businessType: string; active: boolean; code: string; displayName: string }[]>`
        SELECT business_type, active, coalesce(bed_no, code) AS code, display_name FROM spaces WHERE id = ${input.spaceId} AND store_id = ${store} FOR UPDATE`;
      if (!sp) throw notFound('房间不存在');
      if (!sp.active || !isTechnicianBusinessType(sp.businessType)) throw unprocessable('NOT_TECHNICIAN_ROOM', '只能绑在用的技师服务房间（按摩、足浴、SPA 等）', { field: 'spaceId' });
      const [busy] = await tx<{ staffId: number; spaceId: number }[]>`
        SELECT staff_id, space_id FROM room_terminals WHERE active AND (staff_id = ${input.staffId} OR space_id = ${input.spaceId}) LIMIT 1`;
      if (busy) {
        throw conflict('TERMINAL_TAKEN', Number(busy.staffId) === input.staffId ? '这个账号已经绑了一间房，先解绑再换' : `${spaceLabel(sp.code, sp.displayName)} 已经有一台终端了，先解绑原来那台`);
      }
      const at = ctx.at ?? new Date();
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO room_terminals (store_id, staff_id, space_id, note, created_by, created_at)
        VALUES (${store}, ${input.staffId}, ${input.spaceId}, ${input.note}, ${ctx.actor.id}, ${at}) RETURNING id`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'room_terminal_bind',
        targetType: 'room_terminal',
        targetId: Number(row!.id),
        detail: { staffId: input.staffId, room: spaceLabel(sp.code, sp.displayName), ...(input.note ? { note: input.note } : {}) },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'room_terminals_staff_active_uq') || isUniqueViolation(error, 'room_terminals_space_active_uq')) {
      throw conflict('TERMINAL_TAKEN', '这个账号或这间房刚刚被绑了，请刷新');
    }
    throw error;
  }
}

/** 解绑：只把 active 改成 false（历史留着）；解绑以后这台终端什么都看不到 */
export async function unbindTerminal(deps: Deps, id: number, ctx: OpContext): Promise<void> {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [t] = await tx<{ active: boolean; spaceId: number; staffId: number }[]>`
      SELECT active, space_id, staff_id FROM room_terminals WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!t) throw notFound('终端不存在');
    if (!t.active) return;
    const at = ctx.at ?? new Date();
    await tx`UPDATE room_terminals SET active = false, ended_by = ${ctx.actor.id}, ended_at = ${at} WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_terminal_unbind',
      targetType: 'room_terminal',
      targetId: id,
      detail: { staffId: Number(t.staffId), spaceId: Number(t.spaceId) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
}

// ───────────────────────── 路由 ─────────────────────────

export function registerRoomTerminalRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const terminal = guard('technician.roomTerminal');
  const view = (req: FastifyRequest) => terminalView(deps, req.actor);
  const id = (req: FastifyRequest) => parse(idParam, req.params).id;

  app.get('/api/room-terminal', { preHandler: terminal }, async (req) => view(req));
  app.get('/api/room-terminal/bill', { preHandler: terminal }, async (req) => terminalBill(deps, req.actor));
  app.get('/api/room-terminal/technician', { preHandler: terminal }, async (req) => {
    await requireBound(sql, req.actor);
    const q = parse(
      z.object({ code: z.string().trim().max(32).optional(), uid: z.string().trim().max(64).optional() }).refine((v) => !!v.code || !!v.uid, '请刷工牌或输入工号'),
      req.query,
    );
    return poolTechnician(sql, q);
  });
  app.post('/api/room-terminal/sessions/:id/start', { preHandler: terminal }, async (req) => {
    await terminalStart(deps, id(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/sessions/:id/extend', { preHandler: terminal }, async (req) => {
    await terminalExtend(deps, id(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/sessions/:id/pause', { preHandler: terminal }, async (req) => {
    await terminalPause(deps, id(req), req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/sessions/:id/resume', { preHandler: terminal }, async (req) => {
    await resumeSession(deps, id(req), req.body, ctxOf(req), await requireBound(sql, req.actor));
    return view(req);
  });
  app.post('/api/room-terminal/requests', { preHandler: terminal }, async (req) => {
    await createRequest(deps, req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/requests/:id/cancel', { preHandler: terminal }, async (req) => {
    await cancelRequest(deps, id(req), ctxOf(req));
    return view(req);
  });
  app.get('/api/room-terminal/order-menu', { preHandler: terminal }, async (req) => terminalOrderMenu(deps, req.actor));
  app.post('/api/room-terminal/orders', { preHandler: terminal }, async (req) => {
    await terminalOrder(deps, req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/calls', { preHandler: terminal }, async (req) => {
    await createCall(deps, req.body, ctxOf(req));
    return view(req);
  });
  app.post('/api/room-terminal/calls/:id/cancel', { preHandler: terminal }, async (req) => {
    await moveCall(deps, id(req), 'cancelled', ctxOf(req), await requireBound(sql, req.actor));
    return view(req);
  });

  // 后台：钟房看、处理；绑定与解绑要「维护技师名册」
  const dispatch = guard('technician.dispatch');
  const manage = guard('technician.manage');
  const callers = guardAny('technician.dispatch', 'frontdesk.operate', 'room.operate');
  const admin = (req: FastifyRequest) => adminView(deps, can(req.actor, 'technician.manage'));

  app.get('/api/room-terminals', { preHandler: guardAny('technician.dispatch', 'technician.manage', 'frontdesk.operate', 'room.operate') }, async (req) => admin(req));
  app.post('/api/room-terminals', { preHandler: manage }, async (req) => {
    await bindTerminal(deps, req.body, ctxOf(req));
    return admin(req);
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

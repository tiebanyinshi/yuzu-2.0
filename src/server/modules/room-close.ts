// 餐厅第 4 批（docs/DINING_BUFFET_ROOM.md 第 5.3 节）· 包房结单：在原有的「转挂账」上补齐（店主 2026-12-07，ZB28）。
//   · 结单：包房（挂了房型的桌台）用完餐，账单挂起、到收银台结（ZB4）；包房变「待清台」，清台以后给下一拨客人。
//     还有没上的菜（排队、在做、出了没上桌的，按出品单算）不能结单：列出来，先去上菜或退掉（ZB14）；低消没够照样结单，到收银台结账时照现有规则补足。
//     结单以后不能加菜、改人数、换台（tables.ts 的 assertNotParked）；退菜、催菜、划菜照常（ZB29，与转挂账的单一样）。
//   · 撤销结单：包房还没开给下一拨客人时回到用餐中（待清台的包房回到可用），要写原因、记操作记录；和结单同一组权限（ZB30）。
//   · 散台照旧「转挂账」（table-charges.ts）；结单的单不走「返台补低消」（tables-v8224.ts），客人回来加菜用撤销结单。
//
// 加锁（docs/LOCKING.md 第 1 节）：与清台、维修同一个外壳（操作编号的咨询锁，runTableOp），之后 桌台 → 开台（与转挂账、换台同一个顺序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_TABLE_ACTION_REASON, type TableActionResult, type TableState } from '@shared/dining-v8115';
import type { Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { actionResult, assertSessionsStayed, insertEvent, lockTablesOfSessions, markTablesDirty, runTableOp } from './tables-v8115';

/** 结单时开台上记的原因（park_reason 有值才算转挂账；结单不用写原因） */
export const ROOM_CLOSE_REASON = '包房结单';

/** 没上的菜在提示里最多列几道 */
const MAX_LISTED = 5;

const CloseInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });
const ReopenInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  reason: z.string('请写撤销结单的原因').trim().min(2, '请写撤销结单的原因（至少 2 个字）').max(MAX_TABLE_ACTION_REASON, `原因最多 ${MAX_TABLE_ACTION_REASON} 字`),
});

interface RoomSession {
  id: number;
  sessionNo: string;
  tableId: number;
  tableName: string;
  roomTypeId: number | null;
  tableActive: boolean;
  tableState: TableState;
  status: string;
  kind: string;
  shared: boolean;
  parkedAt: Date | null;
  parkKind: 'park' | 'close';
  mergedInto: number | null;
}

/** ① 桌台 → ② 开台：锁住以后核对开台还在原来那张桌上 */
async function lockRoomSession(tx: Tx, sessionId: number): Promise<RoomSession> {
  const seen = await lockTablesOfSessions(tx, [sessionId]);
  const [s] = await tx<RoomSession[]>`
    SELECT s.id, s.session_no, s.table_id, t.name AS table_name, t.room_type_id, t.active AS table_active, t.state AS table_state,
           s.status, s.kind, s.shared, s.parked_at, s.park_kind, s.merged_into
    FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id
    WHERE s.id = ${sessionId} AND s.store_id = ${currentStoreId()} FOR UPDATE OF s`;
  if (!s) throw notFound('开台记录不存在，请刷新后重试');
  assertSessionsStayed(seen, [s]);
  return s;
}

/** 结单：返回记下的那一条桌台记录（room_close）；同一操作编号重提返回第一次的 */
export async function closeRoomSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<TableActionResult> {
  const { clientKey } = parse(CloseInput, raw);
  const run = await runTableOp(deps, ctx, { key: clientKey, opType: 'table_state', requestHash: hashRequest({ action: 'room_close', sessionId }) }, async (tx, at) => {
    const s = await lockRoomSession(tx, sessionId);
    if (s.status !== 'open') throw conflict('TABLE_CLOSED', `开台 ${s.sessionNo} 已${s.status === 'settled' ? '结账' : '撤台'}，请刷新`);
    if (s.kind === 'buffet') throw conflict('BUFFET_TABLE', `${s.sessionNo} 是自助桌，不用结单：吃完在桌台页点「清台」就行`);
    if (s.roomTypeId === null) throw conflict('NOT_ROOM_TABLE', `桌台「${s.tableName}」不是包房（后台没挂房型），用完餐直接结账；低消没结清、之后跟进的用「转挂账」`);
    if (s.parkedAt) throw conflict('TABLE_PARKED', s.parkKind === 'close' ? `包房「${s.tableName}」已经结单了，请刷新` : '这桌已经转挂账了，账单到收银台结');
    const [sub] = await tx<{ id: number }[]>`SELECT id FROM table_sessions WHERE merged_into = ${s.id} AND status = 'open' LIMIT 1`;
    if (s.mergedInto || sub) throw conflict('TABLE_MERGED', '并着台的先拆台，再结单');
    // ZB14：没上的菜按出品单算（赠送的那一行明细已作废、菜照出，也算；与自助桌清台同一个口径）
    const unserved = await tx<{ name: string; quantity: number; status: string }[]>`
      SELECT l.name, k.quantity - k.served_qty AS quantity, k.status FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id
      WHERE k.table_session_id = ${s.id} AND k.status IN ('queued', 'cooking', 'done') ORDER BY k.id`;
    if (unserved.length) {
      const names = unserved.slice(0, MAX_LISTED).map((d) => `${d.name}×${d.quantity}`);
      const more = unserved.length > MAX_LISTED ? ` 等 ${unserved.length} 道` : '';
      throw conflict('ROOM_UNSERVED', `还有 ${unserved.length} 道菜没上（${names.join('、')}${more}）：先去上菜，或者退掉再结单`, {
        dishes: unserved.map((d) => ({ name: d.name, quantity: d.quantity, status: d.status })),
      });
    }
    await tx`
      UPDATE table_sessions SET parked_at = ${at}, parked_by = ${ctx.actor.id}, park_reason = ${ROOM_CLOSE_REASON}, park_kind = 'close'
      WHERE id = ${s.id}`;
    // 包房变待清台（餐饮规则「结账后待清台」关着的直接可用，与结账一样）；包房里还有拼台的另一拨在吃的先不动
    const [other] = await tx<{ id: number }[]>`SELECT id FROM table_sessions WHERE table_id = ${s.tableId} AND status = 'open' AND parked_at IS NULL LIMIT 1`;
    if (!other) await markTablesDirty(tx, [s.tableId], at);
    const date = await businessDate(tx, deps, at);
    const eventId = await insertEvent(tx, { tableId: s.tableId, kind: 'room_close', sessionId: s.id }, { key: clientKey, actorId: ctx.actor.id, date, at });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'table_room_close',
      targetType: 'table_session',
      targetId: s.id,
      detail: { sessionNo: s.sessionNo, table: s.tableName },
      ip: ctx.ip,
      businessDate: date,
    });
    return eventId;
  });
  return actionResult(deps.sql, run);
}

/** 撤销结单：包房还没开给下一拨客人时，这张单回到用餐中（待清台的包房回到可用）；返回记下的那一条桌台记录（room_reopen） */
export async function reopenRoomSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<TableActionResult> {
  const input = parse(ReopenInput, raw);
  const requestHash = hashRequest({ action: 'room_reopen', sessionId, reason: input.reason });
  const run = await runTableOp(deps, ctx, { key: input.clientKey, opType: 'table_state', requestHash }, async (tx, at) => {
    const s = await lockRoomSession(tx, sessionId);
    if (s.status !== 'open') {
      throw conflict('TABLE_CLOSED', s.status === 'settled' ? `开台 ${s.sessionNo} 已经结账了，不能撤销结单；要改账在「结账记录」里反结账` : `开台 ${s.sessionNo} 已撤台`);
    }
    if (!s.parkedAt || s.parkKind !== 'close') throw conflict('NOT_ROOM_CLOSED', `开台 ${s.sessionNo} 没有结单（或已经撤销了），请刷新`);
    if (!s.tableActive) throw conflict('TABLE_INACTIVE', `包房「${s.tableName}」已停用，不能撤销结单；这张单照常到收银台结`);
    if (s.tableState === 'maintenance') throw conflict('TABLE_MAINTENANCE', `包房「${s.tableName}」在维修，不能撤销结单；这张单照常到收银台结`);
    // 包房已经开给下一拨客人的不能撤销（与返台同一个口径：拼台的那一张另算）
    const [busy] = await tx<{ sessionNo: string }[]>`
      SELECT session_no FROM table_sessions WHERE table_id = ${s.tableId} AND status = 'open' AND parked_at IS NULL AND NOT shared AND id <> ${s.id} LIMIT 1`;
    if (busy && !s.shared) throw conflict('ROOM_TAKEN', `包房「${s.tableName}」已经开给下一拨客人了（${busy.sessionNo}），不能撤销结单；这张单照常到收银台结`);
    await tx`UPDATE table_sessions SET parked_at = NULL, parked_by = NULL, park_reason = NULL, park_kind = 'park' WHERE id = ${s.id}`;
    await tx`UPDATE dining_tables SET state = 'available', state_since = ${at}, updated_at = now() WHERE id = ${s.tableId} AND state = 'dirty'`;
    const date = await businessDate(tx, deps, at);
    const eventId = await insertEvent(tx, { tableId: s.tableId, kind: 'room_reopen', sessionId: s.id, reason: input.reason }, { key: input.clientKey, actorId: ctx.actor.id, date, at });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'table_room_reopen',
      targetType: 'table_session',
      targetId: s.id,
      detail: { sessionNo: s.sessionNo, table: s.tableName, reason: input.reason, wasDirty: s.tableState === 'dirty' },
      ip: ctx.ip,
      businessDate: date,
    });
    return eventId;
  });
  return actionResult(deps.sql, run);
}

export function registerRoomCloseRoutes(app: FastifyInstance, deps: Deps) {
  // 与清台、开台、撤台同一组权限（ZB30：能点单的服务员）：点单 + 前台挂账；作废「结果待确认」也按 table_state 这一组核对
  const orderGuard = guard('dining.order', 'frontdesk.operate');
  app.post('/api/dining/tables/sessions/:id/room-close', { preHandler: orderGuard }, async (req) => closeRoomSession(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/dining/tables/sessions/:id/room-reopen', { preHandler: orderGuard }, async (req) => reopenRoomSession(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}

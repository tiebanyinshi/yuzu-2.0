// 钟房「休息按摩新单」2 分钟快速撤销（店主 2026-12-22 技师 0→1 断点 5，迁移 1072）：
//   · 彻底废除旧座位屏 seat_orders 表后，钟房 2 分钟内快速撤销休息按摩直连单直接读写 guest_massage_orders；
//   · 加锁顺序（docs/LOCKING.md）：来访 → 账单 → guest_massage_orders 一行 → 技师队列 → 钟单一行 → 明细；
//   · 撤销成功同时唤醒康美实时推送（wakeGuestMassageWatchers）与全店双 APK 技师墙（wakeGuestMassageCatalogWatchers），并触发 releaseQueued。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SEAT_CANCEL_MINUTES, SEAT_CANCEL_REASON_MAX, type SeatOrderAdmin, type SeatOrderList } from '@shared/guest-massage';
import { isLobbyBusinessType } from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import { guard } from '../auth/guard';
import type { Db } from '../db';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { lockQueue, lockSession, syncSessionAfterVoid } from './clockroom';
import { assertBillUnlocked, assertOpen, businessDate, lockVisits } from './frontdesk';
import { wakeGuestMassageCatalogWatchers, wakeGuestMassageWatchers } from './guest-massage-live';
import { releaseQueued } from './room-center-queue';

interface LoungeDispatchedRow {
  id: number;
  clientKey: string;
  status: 'dispatched' | 'cancelled';
  spaceCode: string;
  spaceName: string;
  businessType: string;
  tagCode: string;
  techId: number;
  techNo: string;
  techName: string;
  itemId: number;
  itemName: string;
  amountCents: number;
  queued: boolean;
  sessionId: number;
  sessionStatus: 'waiting' | 'serving' | 'done' | 'cancelled';
  createdAt: Date;
  cancelReason: string;
  cancelledByName: string | null;
  cancelledAt: Date | null;
}

const cancellableUntil = (r: LoungeDispatchedRow) =>
  r.status === 'dispatched' && r.sessionStatus === 'waiting' ? new Date(new Date(r.createdAt).getTime() + SEAT_CANCEL_MINUTES * 60_000).toISOString() : null;

export async function listLoungeDispatchedOrders(db: Db): Promise<SeatOrderList> {
  const rows = await db<LoungeDispatchedRow[]>`
    SELECT o.id::int AS id, o.client_key, o.status,
           coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name, sp.business_type,
           h.code AS tag_code, o.technician_id::int AS tech_id, t.tech_no, coalesce(nullif(t.nickname, ''), t.name) AS tech_name,
           o.item_id::int AS item_id, i.name AS item_name, o.amount_cents, o.queued,
           o.session_id::int AS session_id, s.status AS session_status, o.created_at,
           o.cancel_reason, cb.display_name AS cancelled_by_name, o.cancelled_at
    FROM guest_massage_orders o
    JOIN spaces sp ON sp.id = o.source_space_id
    JOIN hand_tags h ON h.id = o.tag_id
    JOIN technicians t ON t.id = o.technician_id
    JOIN service_items i ON i.id = o.item_id
    JOIN technician_sessions s ON s.id = o.session_id
    LEFT JOIN staff cb ON cb.id = o.cancelled_by
    WHERE o.store_id = ${currentStoreId()}
      AND o.mode = 'lounge'
      AND o.fulfillment = 'dispatched'
      AND o.order_kind = 'new'
      AND o.session_id IS NOT NULL
      AND o.status IN ('dispatched', 'cancelled')
      AND o.created_at > now() - interval '12 hours'
    ORDER BY o.id DESC
    LIMIT 50`;
  const orders: SeatOrderAdmin[] = rows.map((r) => ({
    id: r.id,
    clientKey: r.clientKey,
    status: r.status === 'cancelled' ? 'cancelled' : 'placed',
    bedLabel: isLobbyBusinessType(r.businessType) ? r.spaceCode : spaceLabel(r.spaceCode, r.spaceName),
    techId: r.techId,
    techNo: r.techNo,
    techName: r.techName,
    itemId: r.itemId,
    itemName: r.itemName,
    amountCents: Number(r.amountCents),
    queued: r.queued,
    sessionId: r.sessionId,
    sessionStatus: r.sessionStatus,
    createdAt: new Date(r.createdAt).toISOString(),
    tagCode: r.tagCode,
    cancellableUntil: cancellableUntil(r),
    cancelReason: r.cancelReason,
    cancelledBy: r.cancelledByName,
    cancelledAt: r.cancelledAt ? new Date(r.cancelledAt).toISOString() : null,
  }));
  return { serverTime: new Date().toISOString(), orders };
}

const CancelInput = z.object({
  reason: z.string('请写撤销原因').trim().min(2, '撤销原因至少 2 个字').max(SEAT_CANCEL_REASON_MAX, `撤销原因最多 ${SEAT_CANCEL_REASON_MAX} 字`),
});

/** 钟房 2 分钟内快速撤销休息按摩直连单：作废明细、取消钟单、回写 guest_massage_orders.status = 'cancelled' 并双向唤醒 */
export async function cancelLoungeDispatchedOrder(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { reason } = parse(CancelInput, raw);
  const store = currentStoreId();
  const [peek] = await deps.sql<{ visitId: number }[]>`
    SELECT visit_id::int AS visit_id FROM guest_massage_orders
    WHERE id = ${id} AND store_id = ${store} AND mode = 'lounge' AND fulfillment = 'dispatched' AND order_kind = 'new' AND session_id IS NOT NULL`;
  if (!peek) throw notFound('休息按摩直连单不存在');
  let released = false;
  await withTx(deps.sql, async (tx) => {
    const at = ctx.at ?? new Date();
    // 来访 → 账单 → guest_massage_orders → 技师队列 → 钟单 → 明细
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    const [o] = await tx<{ status: string; sessionId: number | null; createdAt: Date }[]>`
      SELECT status, session_id::int AS session_id, created_at FROM guest_massage_orders WHERE id = ${id} AND store_id = ${store} FOR UPDATE`;
    if (!o || o.sessionId === null) throw notFound('休息按摩直连单不存在');
    if (o.status === 'cancelled') return;
    assertOpen(visit);
    assertBillUnlocked(visit);
    if (at.getTime() > new Date(o.createdAt).getTime() + SEAT_CANCEL_MINUTES * 60_000) {
      throw conflict('SEAT_CANCEL_EXPIRED', `休息按摩单下单超过 ${SEAT_CANCEL_MINUTES} 分钟，不能在这里撤销：请在钟房按「取消派钟 / 退钟」办`);
    }
    const sessionId = o.sessionId;
    await lockQueue(tx);
    const s = await lockSession(tx, sessionId);
    if (!s || s.status !== 'waiting') {
      throw conflict('SEAT_ORDER_STARTED', `钟单 ${s?.sessionNo ?? ''} 已经开始或结束，不能在这里撤销：请在钟房按「退钟」办`);
    }
    const text = `休息按摩撤销：${reason}`;
    const lines = await tx<{ id: number; name: string; quantity: number; amount: number }[]>`
      SELECT id, name, quantity, amount FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active' ORDER BY id FOR UPDATE`;
    for (const l of lines) {
      await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${text}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
    }
    const total = lines.reduce((sum, l) => sum + Number(l.amount), 0);
    if (lines.length) await tx`UPDATE bills SET amount_cents = amount_cents - ${total}, line_count = line_count - ${lines.length} WHERE id = ${visit.billId}`;
    await syncSessionAfterVoid(tx, deps, sessionId, text, ctx.actor, at);
    await tx`
      UPDATE guest_massage_orders
      SET status = 'cancelled', cancelled_by = ${ctx.actor.id}, cancelled_at = ${at}, cancel_reason = ${reason},
          acked_by = coalesce(acked_by, ${ctx.actor.id}), acked_at = coalesce(acked_at, ${at})
      WHERE id = ${id}`;
    const date = await businessDate(tx, deps, at);
    for (const l of lines) {
      await auditOp(tx, ctx, {
        action: 'frontdesk_void',
        targetType: 'visit',
        targetId: visit.id,
        detail: { visitNo: visit.visitNo, lineId: Number(l.id), name: l.name, quantity: l.quantity, amount: Number(l.amount), reason: text },
        businessDate: date,
      });
    }
    await auditOp(tx, ctx, {
      action: 'seat_order_cancelled',
      targetType: 'visit',
      targetId: visit.id,
      detail: { guestMassageOrderId: id, sessionId, reason, amount: total },
      businessDate: date,
    });
    released = true;
  });
  if (released) {
    wakeGuestMassageWatchers();
    wakeGuestMassageCatalogWatchers();
    await releaseQueued(deps, { visitId: peek.visitId, actor: ctx.actor });
  }
}

export function registerGuestMassageLoungeCancelRoutes(app: FastifyInstance, deps: Deps) {
  const dispatch = guard('technician.dispatch');
  app.get('/api/seat-orders', { preHandler: dispatch }, async () => listLoungeDispatchedOrders(deps.sql));
  app.post('/api/seat-orders/:id/cancel', { preHandler: dispatch }, async (req) => {
    await cancelLoungeDispatchedOrder(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return listLoungeDispatchedOrders(deps.sql);
  });
}

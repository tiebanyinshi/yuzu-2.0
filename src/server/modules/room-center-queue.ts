// 排队的钟（8.3.57，店主 2026-12-04「按需求方」，PENDING_DECISIONS FL3，房2；设计见 docs/ROOM_FL_V8357.md 第 3 节）：
//   · 房态里给登记了的客人排一个「做完前一个接着做」的项目：排进去那一刻挂账（一条还没派技师的明细，金额照价目），不占技师；
//   · 前一个下钟（这位客人手上没有还没结束的钟、前面也没有排着的）时才派：同一位技师接着做的，派给前一个钟最后做的那位
//     （记点钟、回到「已派」，派钟时叫号；之后与别的钟一样单独上钟、下钟、换、退）；按轮钟的交给钟房（进待派钟），钟房按当时的轮钟派；
//   · 派之前可以退掉（明细作废，不限时：还没做）或「现在就派」；到点了派不成（技师下了牌、停牌……）的记下原因，下一分钟再试。
// 加锁顺序（docs/LOCKING.md「房态中心」「钟房」）：
//   排进去 = 房态行 → 来访 → 账单（postChargesTx）→ 排队行（新插入）；
//   派出、退掉 = 来访 → 账单 → 明细 → 排队行 → 技师队列 → 房间（共享锁）→ 技师状态（与钟房补派 assignLine 同一顺序，不锁房态行）。

import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { PRICE_TIERS, type PriceTier } from '@shared/catalog';
import { can } from '@shared/permissions';
import { MAX_SELLER_NO, QUEUE_MODE_LABELS, QUEUE_MODES, type QueueMode, type RoomQueuedClock } from '@shared/room-center';
import { technicianText } from '@shared/technicians';
import type { Db, Sql, Tx } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { currentStoreId, forEachStore } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { idParam, NO_REASON, optionalReason, parse, positiveCents } from '../lib/validate';
import { attachSessions, checkTechnicianForLine } from './clockroom';
import { assertCanVoidSession } from './clockroom-change';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadBills, loadFrontdeskRules, lockVisits, runIdempotent, saveKey } from './frontdesk';
import { bumpRoomVersion, logRoomEvent } from './room-center-core';
import { HOTEL_ELSEWHERE, openRooms, recordBillLineSellerTx, roomOf } from './room-center-ops';
import { assertRoomSessionSpace } from './room-session-actions';
import { assertItemsFitSpace } from './room-waits';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');

export const QueueItemInput = z.object({
  clientKey,
  visitId: z.number('请选择是哪位客人').int().positive(),
  /** 排在哪一张钟单后面（这位客人还没结束的钟） */
  afterSessionId: z.number('请选择排在哪个钟后面').int().positive(),
  itemId: z.number('请选择项目').int().positive('请选择项目'),
  tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
  quantity: z.number().int().min(1).max(9).default(1),
  mode: z.enum(QUEUE_MODES, '请选择同一位技师接着做，还是到时候按轮钟派'),
  expectedTotal: positiveCents('本次合计'),
  /** 店主 2026-12-19：房内排队加项目时独立指定的出单员工号（选填，留空默认继承首单开单员） */
  sellerNo: z.string('出单员的工号不正确').trim().max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 位`).optional(),
});

/** 同一位技师接着做的记点钟（与「加钟照旧记点钟」一样，T222；待确认）；按轮钟的交给钟房时由钟房选上钟方式 */
const SAME_CALL_TYPE = 'designated' as const;

interface QueueRow {
  id: number;
  visitId: number;
  lineId: number;
  spaceId: number | null;
  afterSessionId: number | null;
  mode: QueueMode;
  technicianId: number | null;
  status: 'queued' | 'dispatched' | 'released' | 'cancelled';
  holdReason: string | null;
}

/** 房态里排一个「做完前一个接着做」的项目：挂账（还没派技师的明细）+ 记一行排队 */
export async function queueRoomItem(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(QueueItemInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'room_queue_item', spaceId, ...payload });
  const { PostInput, postChargesTx } = await loadBills();
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    if (x.kind === 'hotel') throw unprocessable('ROOM_NOT_SERVICE', HOTEL_ELSEWHERE);
    const guest = x.room.guests.find((g) => Number(g.visit.id) === input.visitId && g.registration !== null);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', `这位客人没有登记在 ${x.label}（可能刚退房或换了房），请刷新`);
    const after = guest.sessions.find((s) => Number(s.id) === input.afterSessionId);
    if (!after || (after.status !== 'waiting' && after.status !== 'serving')) {
      throw conflict('SESSION_CLOSED', '前一个钟已经做完了（或不是这位客人的），不用排队：直接「加项目」');
    }
    // 店主 2026-12-15 需求 4：排的项目要是客人登记的那间房能做的（到点派钟时不再核对）
    await assertItemsFitSpace(tx, Number(guest.registration!.spaceId), [input.itemId]);
    const posted = await postChargesTx(
      tx,
      deps,
      input.visitId,
      parse(PostInput, { clientKey: key, lines: [{ itemId: input.itemId, quantity: input.quantity, tier: input.tier }], expectedTotal: input.expectedTotal }),
      { key, requestHash, backfill: null },
      ctx,
      { queued: true },
    );
    const line = posted.lines[0]!;
    const [l] = await tx<{ source: string; tier: PriceTier | null }[]>`SELECT source, tier FROM bill_lines WHERE id = ${line.lineId}`;
    if (l!.source !== 'therapist') throw unprocessable('TECHNICIAN_REQUIRED', `「${line.name}」不是需要技师的项目：零售商品、杂项请用「零售 / 杂项」`);
    const technicianId = input.mode === 'same' ? Number(after.technicianId) : null;
    // 同一位技师接着做的：这位能不能做、价格档对不对得上，排进去时就核对（到点了才发现做不了就晚了）
    if (technicianId !== null) await checkTechnicianForLine(tx, { itemId: input.itemId, tier: l!.tier, name: line.name }, technicianId);
    const regSpace = Number(guest.registration!.spaceId);
    await tx`
      INSERT INTO queued_clocks (visit_id, line_id, space_id, after_session_id, mode, technician_id, call_type, created_by, created_at)
      VALUES (${input.visitId}, ${line.lineId}, ${regSpace}, ${input.afterSessionId}, ${input.mode}, ${technicianId},
              ${input.mode === 'same' ? SAME_CALL_TYPE : 'rotation'}, ${ctx.actor.id}, ${at})`;
    const customSeller = await recordBillLineSellerTx(tx, { billLineId: line.lineId, sellerNo: input.sellerNo, actorId: ctx.actor.id, at });
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = {
      action: 'queued',
      room: x.label,
      tag: guest.visit.tagCode,
      item: line.name,
      mode: input.mode,
      after: after.sessionNo,
      technician: technicianId !== null ? `${after.techNo} 号 ${after.techName}` : '',
      ...(customSeller ? { seller: `${customSeller.no} ${customSeller.name}` } : {}),
      amount: posted.total,
    };
    await logRoomEvent(tx, { spaceId, kind: 'queue', registrationId: Number(guest.registration!.id), detail, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_add_item', targetType: 'space', targetId: spaceId, detail: { ...detail, queued: true }, ip: ctx.ip, businessDate: today });
    return input.visitId;
  });
}

/** 这几位客人还排着的钟（房态看板、退房预览用）：明细已作废的不算 */
export async function queuedClocksOf(db: Db, visitIds: number[]): Promise<Map<number, RoomQueuedClock[]>> {
  const out = new Map<number, RoomQueuedClock[]>();
  if (!visitIds.length) return out;
  const rows = await db<(Omit<RoomQueuedClock, 'id'> & { id: number; visitId: number })[]>`
    SELECT q.id, q.visit_id, l.name AS item_name, l.quantity, l.amount, q.mode, t.tech_no, t.name AS tech_name, s.session_no AS after_session_no,
           q.hold_reason, q.created_at
    FROM queued_clocks q JOIN bill_lines l ON l.id = q.line_id LEFT JOIN technicians t ON t.id = q.technician_id
    LEFT JOIN technician_sessions s ON s.id = q.after_session_id
    WHERE q.status = 'queued' AND l.status = 'active' AND q.visit_id IN ${db(visitIds)}
    ORDER BY q.id`;
  for (const r of rows) {
    const v = Number(r.visitId);
    const { visitId: _v, ...view } = r;
    out.set(v, [...(out.get(v) ?? []), { ...view, id: Number(r.id) }]);
  }
  return out;
}

const lockQueued = async (tx: Tx, id: number) =>
  (
    await tx<QueueRow[]>`
      SELECT id, visit_id, line_id, space_id, after_session_id, mode, technician_id, status, hold_reason
      FROM queued_clocks WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`
  )[0];

const endQueued = (tx: Tx, id: number, status: 'dispatched' | 'released' | 'cancelled', actorId: number, at: Date, sessionId: number | null = null) =>
  tx`UPDATE queued_clocks SET status = ${status}, session_id = ${sessionId}, ended_at = ${at}, ended_by = ${actorId}, hold_reason = NULL WHERE id = ${id}`;

/** 前一个钟最后做的那位：顺着转钟（transferred_from）、换工种（technician_session_changes）找到最后一张钟单 */
async function lastTechnicianAfter(tx: Tx, sessionId: number): Promise<number | null> {
  const [row] = await tx<{ technicianId: number }[]>`
    WITH RECURSIVE chain (id, depth) AS (
      SELECT id, 0 FROM technician_sessions WHERE id = ${sessionId}
      UNION ALL
      SELECT n.id, ch.depth + 1
      FROM chain ch
      JOIN technician_sessions n ON n.id = coalesce(
        (SELECT s.id FROM technician_sessions s WHERE s.transferred_from = ch.id ORDER BY s.id DESC LIMIT 1),
        (SELECT c.new_session_id FROM technician_session_changes c WHERE c.session_id = ch.id ORDER BY c.id DESC LIMIT 1))
      WHERE ch.depth < 50
    )
    SELECT s.technician_id FROM chain ch JOIN technician_sessions s ON s.id = ch.id ORDER BY ch.depth DESC LIMIT 1`;
  return row ? Number(row.technicianId) : null;
}

type DispatchOutcome = 'dispatched' | 'released' | 'cancelled' | 'not_due' | 'gone';

/**
 * 派出一个排队的钟（在调用方的事务里，已经锁好来访与账单）。force 为「现在就派」：不等前一个下钟。
 * 同一位技师的派不成时抛错（调用方记下原因、下一分钟再试，或把原因告诉点「现在就派」的人）
 */
async function dispatchLocked(tx: Tx, deps: Deps, q: QueueRow, visit: { id: number; tagCode: string }, actor: Actor, at: Date, force: boolean): Promise<DispatchOutcome> {
  const [l] = await tx<{ id: number; status: string; itemId: number; name: string; tier: PriceTier | null; quantity: number; technicianId: number | null; sessionId: number | null }[]>`
    SELECT id, status, item_id, name, tier, quantity, technician_id, session_id FROM bill_lines WHERE id = ${q.lineId} FOR UPDATE`;
  const row = await lockQueued(tx, q.id);
  if (!row || row.status !== 'queued') return 'gone';
  // 明细在收银台作废了：这一行排队也就取消了；被别处补派了（不该有，兜底）：记成已派
  if (l!.status !== 'active') return (await endQueued(tx, q.id, 'cancelled', actor.id, at), 'cancelled');
  if (l!.technicianId !== null) return (await endQueued(tx, q.id, 'dispatched', actor.id, at, l!.sessionId === null ? null : Number(l!.sessionId)), 'dispatched');
  if (!force) {
    const [busy] = await tx<{ id: number }[]>`
      SELECT id FROM technician_sessions WHERE visit_id = ${q.visitId} AND status IN ('waiting', 'serving')
      UNION ALL SELECT id FROM queued_clocks WHERE visit_id = ${q.visitId} AND status = 'queued' AND id < ${q.id}
      LIMIT 1`;
    if (busy) return 'not_due';
  }
  const today = await businessDate(tx, deps, at);
  const [reg] = await tx<{ spaceId: number; id: number }[]>`SELECT id, space_id FROM room_registrations WHERE visit_id = ${q.visitId} AND status = 'open'`;
  const roomId = reg ? Number(reg.spaceId) : q.spaceId;
  if (q.mode === 'rotation') {
    // 交给钟房：这条明细从此出现在钟房的「待派钟」里，钟房按当时的轮钟派（叫号在钟房派钟时）
    await endQueued(tx, q.id, 'released', actor.id, at);
    if (roomId !== null) {
      const detail = { action: 'released', tag: visit.tagCode, item: l!.name };
      await logRoomEvent(tx, { spaceId: roomId, kind: 'queue', registrationId: reg ? Number(reg.id) : null, detail, staffId: actor.id, at });
    }
    return 'released';
  }
  const technicianId = (q.afterSessionId !== null ? await lastTechnicianAfter(tx, Number(q.afterSessionId)) : null) ?? Number(q.technicianId);
  const t = await checkTechnicianForLine(tx, { itemId: Number(l!.itemId), tier: l!.tier, name: l!.name }, technicianId);
  const [sessionId] = await attachSessions(tx, deps, {
    visitId: q.visitId,
    tagCode: visit.tagCode,
    lines: [{ itemId: Number(l!.itemId), quantity: l!.quantity, technicianId: t.id, callType: SAME_CALL_TYPE }],
    date: today,
    at,
    actor,
    // 回到「已派」（派钟时叫号）：技师接着做时点上钟开始计时；同一位技师刚在房里核对过手牌，不再要到房核对
    // 需求 4：项目排进来的时候已经对这间房核对过（queueRoomItem），到点派不再核对
    options: { dispatch: { startNow: false, ...(roomId !== null ? { spaceId: roomId } : {}), assign: true, fixedTier: l!.tier ?? 'standard', itemChecked: true } },
  });
  await tx`UPDATE bill_lines SET technician_id = ${t.id}, call_type = ${SAME_CALL_TYPE}, session_id = ${sessionId!}, tech_star = ${t.star} WHERE id = ${l!.id}`;
  await endQueued(tx, q.id, 'dispatched', actor.id, at, sessionId!);
  await writeAudit(tx, {
    staffId: actor.id,
    action: 'clock_assign',
    targetType: 'visit',
    targetId: q.visitId,
    detail: { lineId: l!.id, name: l!.name, quantity: l!.quantity, technician: technicianText({ ...t, callType: SAME_CALL_TYPE }), queued: true, ...(force ? { force: true } : {}) },
    businessDate: today,
  });
  if (roomId !== null) {
    const detail = { action: 'dispatched', tag: visit.tagCode, item: l!.name, technician: `${t.techNo} 号 ${t.name}`, ...(force ? { force: true } : {}) };
    await logRoomEvent(tx, { spaceId: roomId, kind: 'queue', registrationId: reg ? Number(reg.id) : null, detail, staffId: actor.id, at });
  }
  return 'dispatched';
}

/** 锁来访与账单（与钟房补派同一顺序）；客人已离店的返回 null */
async function lockVisitBill(tx: Tx, visitId: number) {
  const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
  if (visit.status !== 'open') return null;
  const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
  if (bill!.status !== 'open') return null;
  const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
  return { visit, tagCode: tag!.code };
}

/**
 * 到点了的排队的钟一个个派（每个一笔事务，互不影响）：前一个下钟后马上调一次（只看这位客人），每分钟的任务再兜底扫一遍。
 * 派不成的记下原因（与上次一样就不重写），下一次再试。客人已离店的不再排着（明细照账单）。返回派出、交给钟房的个数
 */
export async function releaseQueued(deps: Deps, opts: { visitId?: number; actor?: Actor; at?: Date } = {}): Promise<number> {
  const due = await deps.sql<{ id: number; visitId: number; createdBy: number }[]>`
    SELECT q.id, q.visit_id, q.created_by FROM queued_clocks q
    WHERE q.status = 'queued' AND q.store_id = ${currentStoreId()} ${opts.visitId !== undefined ? deps.sql`AND q.visit_id = ${opts.visitId}` : deps.sql``}
      AND NOT EXISTS (SELECT 1 FROM technician_sessions s WHERE s.visit_id = q.visit_id AND s.status IN ('waiting', 'serving'))
      AND NOT EXISTS (SELECT 1 FROM queued_clocks e WHERE e.visit_id = q.visit_id AND e.status = 'queued' AND e.id < q.id)
    ORDER BY q.id LIMIT 100`;
  let n = 0;
  for (const d of due) {
    const at = opts.at ?? new Date();
    try {
      const out = await deps.sql.begin(async (tx) => {
        await setTxTimeouts(tx);
        const actor = opts.actor ?? (await creatorActor(tx, Number(d.createdBy)));
        const locked = await lockVisitBill(tx, Number(d.visitId));
        const q = await lockQueued(tx, Number(d.id));
        if (!q || q.status !== 'queued') return 'gone';
        if (!locked) return (await endQueued(tx, q.id, 'released', actor.id, at), 'released');
        return dispatchLocked(tx, deps, q, { id: locked.visit.id, tagCode: locked.tagCode }, actor, at, false);
      });
      if (out === 'dispatched' || out === 'released') n += 1;
    } catch (e) {
      const why = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      await deps.sql`UPDATE queued_clocks SET hold_reason = ${why} WHERE id = ${d.id} AND status = 'queued' AND hold_reason IS DISTINCT FROM ${why}`;
    }
  }
  return n;
}

/** 每分钟的任务：各店到点了的排队的钟（前一个下钟时的那一次没派成、或钟是在别处结束的） */
export async function sweepQueuedClocks(deps: Pick<Deps, 'sql' | 'config'>): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql as Sql, async () => {
    n += await releaseQueued(deps as Deps);
  });
  return n;
}

/** 每分钟的任务没有经办人：记成排进去的那位（派钟、叫号的记录写他） */
export async function creatorActor(tx: Tx, staffId: number): Promise<Actor> {
  const [s] = await tx<{ id: number; username: string; displayName: string; role: Actor['role'] }[]>`SELECT id, username, display_name, role FROM staff WHERE id = ${staffId}`;
  if (!s) throw notFound('排队的人的账号不在了');
  return { id: Number(s.id), username: s.username, displayName: s.displayName, role: s.role, duties: [], mustChangePassword: false, permissions: [] };
}

export const QueuedActInput = z.object({ clientKey, reason: optionalReason(100) });

/** 排队的钟：退掉（明细作废，还没做不限时，只能退自己排的；原因选填）或现在就派。都记成挂账一类的操作编号，原样重提得到同一个结果 */
export async function actOnQueued(deps: Deps, id: number, action: 'cancel' | 'dispatch', raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(QueuedActInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: `room_queue_${action}`, id, ...payload });
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM queued_clocks WHERE id = ${id} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('这个排队的钟不存在，请刷新');
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const locked = await lockVisitBill(tx, Number(peek.visitId));
    if (!locked) throw conflict('VISIT_CLOSED', '客人已经结账离店了，请刷新');
    assertOpen(locked.visit);
    // 与派出（dispatchLocked）同一顺序：明细 → 排队行（line_id 建了就不变，先不加锁读出来）
    await tx`SELECT id FROM bill_lines WHERE id = (SELECT line_id FROM queued_clocks WHERE id = ${id}) FOR UPDATE`;
    const q = await lockQueued(tx, id);
    if (!q || q.status !== 'queued') throw conflict('QUEUE_ENDED', '这个排队的钟已经派出去或退掉了，请刷新');
    if (action === 'dispatch') {
      const out = await dispatchLocked(tx, deps, q, { id: locked.visit.id, tagCode: locked.tagCode }, ctx.actor, at, true);
      if (out === 'cancelled') throw conflict('LINE_VOIDED', '这个项目在收银台作废了，不用再派');
    } else {
      // 8.3.27 结账锁单：作废明细前先解锁
      assertBillUnlocked(locked.visit, locked.tagCode);
      const [l] = await tx<{ id: number; status: string; name: string; quantity: number; amount: number; technicianId: number | null; postedBy: number }[]>`
        SELECT id, status, name, quantity, amount, technician_id, posted_by FROM bill_lines WHERE id = ${q.lineId} FOR UPDATE`;
      if (l!.technicianId !== null) throw conflict('QUEUE_ENDED', '这个排队的钟刚刚派出去了：到钟单上退');
      // 与取消派钟同一条：还没做不限时，但只能退自己排的；别人排的要当班管理层（Codex 安全审查 21cc63d）
      if (l!.status === 'active') assertCanVoidSession(ctx.actor, [l!], null, await loadFrontdeskRules(tx), at);
      const text = `退排队的钟：${input.reason || NO_REASON}`;
      if (l!.status === 'active') {
        await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${text}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l!.id}`;
        await tx`UPDATE bills SET amount_cents = amount_cents - ${l!.amount}, line_count = line_count - 1 WHERE id = ${locked.visit.billId}`;
      }
      await endQueued(tx, q.id, 'cancelled', ctx.actor.id, at);
      const today = await businessDate(tx, deps, at);
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_void',
        targetType: 'visit',
        targetId: locked.visit.id,
        detail: { visitNo: locked.visit.visitNo, lineId: l!.id, name: l!.name, quantity: l!.quantity, amount: l!.amount, reason: text },
        ip: ctx.ip,
        businessDate: today,
      });
      const [reg] = await tx<{ spaceId: number; id: number }[]>`SELECT id, space_id FROM room_registrations WHERE visit_id = ${q.visitId} AND status = 'open'`;
      const roomId = reg ? Number(reg.spaceId) : q.spaceId;
      if (roomId !== null) {
        const detail = { action: 'cancelled', tag: locked.tagCode, item: l!.name, amount: l!.amount, reason: input.reason };
        await logRoomEvent(tx, { spaceId: roomId, kind: 'queue', registrationId: reg ? Number(reg.id) : null, detail, staffId: ctx.actor.id, at });
      }
    }
    await saveKey(tx, key, 'bill_post', requestHash, locked.visit.id, ctx.actor.id);
    return locked.visit.id;
  });
}

/** 房间历史里排队的钟一行的说明 */
export function queueEventText(d: Record<string, unknown>, s: (k: string) => string, money: string): string {
  const mode = d.mode === 'same' || d.mode === 'rotation' ? QUEUE_MODE_LABELS[d.mode] : '';
  switch (d.action) {
    case 'queued':
      return [`手牌 ${s('tag')} 排队：做完 ${s('after')} 接着做 ${s('item')}`, s('technician') ? `${mode}（${s('technician')}）` : mode, money].filter(Boolean).join(' · ');
    case 'dispatched':
      return `手牌 ${s('tag')} 排队的 ${s('item')} 派给 ${s('technician')}${d.force ? '（现在就派）' : '（前一个下钟）'}`;
    case 'released':
      return `手牌 ${s('tag')} 排队的 ${s('item')} 交给钟房按轮钟派`;
    case 'cancelled':
      return [`手牌 ${s('tag')} 退掉排队的 ${s('item')}`, money, s('reason') ? `原因：${s('reason')}` : ''].filter(Boolean).join(' · ');
    default:
      return '排队的钟';
  }
}

/** 路由（房态中心 registerRoomCenterRoutes 里调）：与「加项目」同一组权限 */
export function registerQueueRoutes(
  app: FastifyInstance,
  deps: Deps,
  h: { post: preHandlerAsyncHookHandler; roomAction: preHandlerAsyncHookHandler[]; board: (req: { actor: Actor }) => Promise<unknown>; space: (req: { params: unknown }) => Promise<number> },
) {
  app.post('/api/room-center/rooms/:id/queue-item', { preHandler: h.roomAction }, async (req) => {
    await queueRoomItem(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  const queuedActionGuard: preHandlerAsyncHookHandler[] = [
    guardAny('technician.dispatch', 'room.session'),
    async (req) => {
      if (can(req.actor, 'technician.dispatch') && can(req.actor, 'frontdesk.operate')) return;
      if (!can(req.actor, 'room.session')) throw forbidden();
      const { id } = parse(idParam, req.params);
      const [row] = await deps.sql<{ spaceId: number | null }[]>`SELECT space_id FROM queued_clocks WHERE id = ${id} AND store_id = ${currentStoreId()}`;
      if (!row) throw notFound('这个排队的钟不存在，请刷新');
      if (row.spaceId === null) throw forbidden('请在技师房、休息床位或已开的轰趴房里操作排队项目');
      await assertRoomSessionSpace(deps, Number(row.spaceId));
    },
  ];
  for (const action of ['cancel', 'dispatch'] as const) {
    app.post(`/api/room-center/queued/:id/${action}`, { preHandler: queuedActionGuard }, async (req) => {
      await actOnQueued(deps, parse(idParam, req.params).id, action, req.body, ctxOf(req));
      return h.board(req);
    });
  }
}

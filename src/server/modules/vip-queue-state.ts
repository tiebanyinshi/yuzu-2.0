// 康美养生 VIP 优先服务（店主 2026-12-19 确认《康美养生 VIP 优先服务方案 V1.0》，迁移 1027–1028）：
// 仅作用于「安排项目开房候排（room_await）」与「排队等房（room_wait）」两个场景：
//   · 读写各队列桶的 2:1 实际插队计数（vip_queue_state）；
//   · 安排项目开房候排的 20 分钟手动优先保护（protectAwaiting，须等满 20 分钟、保留原登记时间 opened_at）。
// 加锁顺序（docs/LOCKING.md「房态中心」）：
//   · 写 vip_queue_state 一律在事务末尾执行（房态行 / 来访 / 登记单 / 排队行之后），无反向锁路径；
//   · protectAwaiting：房态行（openRooms）→ 来访（lockVisits）→ 登记单（FOR UPDATE），与 assignTechnician 同向。

import { z } from 'zod';
import type { RoomCenterRules } from '@shared/room-center-rules';
import { isPriorityMember, nextCutInCount, PRIORITY_PROTECT_MINUTES, VIP_CUT_IN_LIMIT, waitedMinutesAt, waitBucketKey, type VipQueueScope } from '@shared/vip-priority-queue';
import type { Db, Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { assertOpen, businessDate, lockVisits } from './frontdesk';
import { bumpRoomVersion, logRoomEvent } from './room-center-core';
import { openRooms, roomOf } from './room-center-ops';

export interface VipQueueStates {
  awaitCutInCount: number;
  waitCutIns: Record<string, number>;
}

/** 读取本店当前各场景队列桶的 2:1 实际插队名额计数（只读，供看板与自动留房使用） */
export async function loadVipQueueStates(db: Db): Promise<VipQueueStates> {
  const rows = await db<{ scope: VipQueueScope; bucketKey: string; cutInCount: number }[]>`
    SELECT scope, bucket_key, cut_in_count FROM vip_queue_state WHERE store_id = ${currentStoreId()}`;
  let awaitCutInCount = 0;
  const waitCutIns: Record<string, number> = {};
  for (const r of rows) {
    const n = Number(r.cutInCount);
    if (r.scope === 'room_await' && r.bucketKey === 'default') awaitCutInCount = n;
    else if (r.scope === 'room_wait') waitCutIns[r.bucketKey] = n;
  }
  return { awaitCutInCount, waitCutIns };
}

async function readBucketCutInTx(tx: Tx, scope: VipQueueScope, bucketKey: string): Promise<number> {
  const [row] = await tx<{ cutInCount: number }[]>`
    SELECT cut_in_count FROM vip_queue_state
    WHERE store_id = ${currentStoreId()} AND scope = ${scope} AND bucket_key = ${bucketKey}
    FOR UPDATE`;
  return row ? Number(row.cutInCount) : 0;
}

async function saveVipQueueStateTx(tx: Tx, scope: VipQueueScope, bucketKey: string, count: number, at: Date): Promise<void> {
  await tx`
    INSERT INTO vip_queue_state (store_id, scope, bucket_key, cut_in_count, updated_at)
    VALUES (${currentStoreId()}, ${scope}, ${bucketKey}, ${count}, ${at})
    ON CONFLICT (store_id, scope, bucket_key) DO UPDATE
      SET cut_in_count = EXCLUDED.cut_in_count, updated_at = EXCLUDED.updated_at`;
}

/** 排队的一位：since 是从什么时候排起的 */
interface QueuedGuest {
  id: number;
  vip: boolean;
  priorityProtectedAt: string | Date | null;
  since: string | Date;
}

/** 排到了 picked 这一位（others 是同一个桶里还在排的）：算这一次算不算插队，写回这个桶用掉的名额 */
async function recordCutInTx(tx: Tx, scope: VipQueueScope, bucketKey: string, picked: QueuedGuest, others: QueuedGuest[], rules: Pick<RoomCenterRules, 'vipQueue'>, at: Date) {
  const entry = (g: QueuedGuest) => ({ id: Number(g.id), vip: g.vip, priorityProtected: g.priorityProtectedAt !== null, since: new Date(g.since).toISOString() });
  const res = nextCutInCount(entry(picked), others.map(entry), await readBucketCutInTx(tx, scope, bucketKey), rules.vipQueue.enabled);
  await saveVipQueueStateTx(tx, scope, bucketKey, res.nextUsed, at);
  return res;
}

/**
 * 安排项目开房候排补排技师（assignTechnician）后，更新 room_await/default 的 2:1 实际插队计数。
 * 在 assignTechnician 同一事务末尾调用，确保与补排原子落库。
 */
export async function recordAwaitAssignCutInTx(
  tx: Tx,
  a: {
    assigned: { id: number; vip: boolean; priorityProtectedAt: string | Date | null; openedAt: string | Date };
    rules: Pick<RoomCenterRules, 'vipQueue'>;
    at: Date;
  },
): Promise<{ cutIn: boolean; nextUsed: number }> {
  const others = await tx<QueuedGuest[]>`
    SELECT r.id, r.vip, r.priority_protected_at, r.opened_at AS since
    FROM room_registrations r JOIN visits v ON v.id = r.visit_id
    WHERE r.store_id = ${currentStoreId()} AND r.status = 'open' AND v.status = 'open'
      AND r.session_id IS NULL AND r.pending_item_id IS NOT NULL AND r.id <> ${a.assigned.id}`;
  return recordCutInTx(tx, 'room_await', 'default', { ...a.assigned, since: a.assigned.openedAt }, others, a.rules, a.at);
}

/**
 * 排队等房自动留房（settleRoomWaits）给某位客人留好房间后，更新该房型桶的 2:1 实际插队计数。
 * 在单间房留房事务末尾调用。
 */
export async function recordWaitHoldCutInTx(
  tx: Tx,
  a: {
    held: { id: number; targetCategoryId: number | null; vip: boolean; priorityProtectedAt: string | Date | null; createdAt: string | Date };
    rules: Pick<RoomCenterRules, 'vipQueue'>;
    at: Date;
  },
): Promise<{ cutIn: boolean; nextUsed: number }> {
  const others = await tx<QueuedGuest[]>`
    SELECT w.id, w.vip, w.priority_protected_at, w.created_at AS since
    FROM room_waits w JOIN visits v ON v.id = w.visit_id
    WHERE w.store_id = ${currentStoreId()} AND w.status = 'waiting' AND v.status = 'open'
      AND w.target_category_id IS NOT DISTINCT FROM ${a.held.targetCategoryId}
      AND w.id <> ${a.held.id}`;
  return recordCutInTx(tx, 'room_wait', waitBucketKey(a.held.targetCategoryId), { ...a.held, since: a.held.createdAt }, others, a.rules, a.at);
}

/**
 * 留给普通客人的房又不空了、这一位放回排队（settleRoomWaits）：留房时清零的名额补回来——比他后登记、已经留过房的优先客人有几位就算用了几个（最多 2），
 * 不然他一间没用上，又要再让 2 位后来的优先客人。放回的是优先客人时不动。在放回那一间房的事务末尾调用。
 */
export async function restoreWaitCutInTx(
  tx: Tx,
  a: { released: { id: number; targetCategoryId: number | null; vip: boolean; priorityProtectedAt: string | Date | null }; rules: Pick<RoomCenterRules, 'vipQueue'>; at: Date },
): Promise<void> {
  const g = a.released;
  if (!a.rules.vipQueue.enabled || isPriorityMember({ vip: g.vip, priorityProtected: g.priorityProtectedAt !== null })) return;
  const [ahead] = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM room_waits w JOIN room_waits me ON me.id = ${g.id}
    WHERE w.store_id = ${currentStoreId()} AND w.target_category_id IS NOT DISTINCT FROM me.target_category_id
      AND w.created_at > me.created_at AND w.held_at IS NOT NULL AND (w.vip OR w.priority_protected_at IS NOT NULL)`;
  const used = Math.min(VIP_CUT_IN_LIMIT, ahead!.n);
  const bucket = waitBucketKey(g.targetCategoryId);
  if (used > (await readBucketCutInTx(tx, 'room_wait', bucket))) await saveVipQueueStateTx(tx, 'room_wait', bucket, used, a.at);
}

const ProtectAwaitInput = z.object({
  registrationId: z.number('请选择是哪位客人').int().positive(),
});

/**
 * 安排项目开房候排「手动加入优先保护」（店主 2026-12-19 V1.0）：
 * 普通客人主动反馈等候时间较长，员工核实系统已候排满 20 分钟后手动纳入优先服务队列；
 * 保留原项目登记时间 opened_at 不变，不改变会员等级，仅本次安排有效。未满 20 分钟服务端拦截（WAIT_TOO_SHORT）。
 */
export async function protectAwaiting(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(ProtectAwaitInput, raw);
  const at = ctx.at ?? new Date();
  await withTx(deps.sql, async (tx) => {
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    const guest = x.room.guests.find((g) => g.registration && Number(g.registration.id) === input.registrationId);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', `这位客人没有登记在 ${x.label}（可能刚退房或换了房），请刷新`);
    const visitId = Number(guest.visit.id);
    assertOpen((await lockVisits(tx, [visitId])).get(visitId)!);
    const [reg] = await tx<{ id: number; sessionId: number | null; pendingItemId: number | null; vip: boolean; priorityProtectedAt: Date | null; openedAt: Date }[]>`
      SELECT id, session_id, pending_item_id, vip, priority_protected_at, opened_at
      FROM room_registrations WHERE id = ${input.registrationId} AND status = 'open' FOR UPDATE`;
    if (!reg) throw conflict('GUEST_NOT_IN_ROOM', '这位客人已经退房了，请刷新');
    if (reg.sessionId !== null || reg.pendingItemId === null) throw conflict('ALREADY_ASSIGNED', `手牌 ${guest.visit.tagCode} 已经排了技师，无需加入优先保护`);
    if (reg.vip || reg.priorityProtectedAt !== null) return;
    const waited = waitedMinutesAt(new Date(reg.openedAt).toISOString(), at.getTime());
    if (waited < PRIORITY_PROTECT_MINUTES) {
      throw unprocessable('WAIT_TOO_SHORT', `手牌 ${guest.visit.tagCode} 当前已候排 ${waited} 分钟，须等满 ${PRIORITY_PROTECT_MINUTES} 分钟且客人主动反馈后才能加入优先保护`, {
        waitedMinutes: waited,
        requiredMinutes: PRIORITY_PROTECT_MINUTES,
      });
    }
    await tx`UPDATE room_registrations SET priority_protected_at = ${at}, priority_protected_by = ${ctx.actor.id} WHERE id = ${reg.id}`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    await logRoomEvent(tx, {
      spaceId,
      kind: 'amend',
      registrationId: Number(reg.id),
      detail: { tag: guest.visit.tagCode, summary: `加入优先保护（已候排 ${waited} 分钟，保留原登记时间）`, reason: '' },
      staffId: ctx.actor.id,
      at,
    });
    await auditOp(tx, ctx, {
      action: 'room_center_register',
      targetType: 'space',
      targetId: spaceId,
      detail: { op: 'await_priority_protect', room: x.label, tag: guest.visit.tagCode, registrationId: Number(reg.id), waitedMinutes: waited },
      businessDate: today,
    });
  });
}

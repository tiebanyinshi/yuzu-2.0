// 收银台改版 ⑤b（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 11 节）：外出在收银台。
//   · 几个人一起外出（CX32）：一张张滴牌，时长选一次；预付「滴一张付一张」——每张的应付加起来一次收，按张各记一笔
//     （一张手牌一笔「预付当前消费」，应付为 0 的那张不记）。一个操作编号、一个事务：要么都锁上，要么都没锁；
//     几张一起收不能用储值（储值只扣这张手牌上会员自己的，同 CX58）。
//   · 外出清单（CX31）：本店此刻锁着的外出，只读。
// 加锁顺序（docs/LOCKING.md 第 1 节）：经办人的班次（共享锁）→ 这几张手牌（id 升序 FOR UPDATE）→ 这几张来访（id 升序 FOR UPDATE）
// → 这几张来访上锁着的锁牌记录（FOR UPDATE，核对都没锁着）→ 按来访 id 升序写押金、锁牌记录。与单张锁牌外出（away-lock.ts）同一个方向。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AWAY_BATCH_MAX, type AwayList, type AwayListItem } from '@shared/away-lock';
import { ZONE_LABELS, type TagZone } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { MAX_TAG_DEPOSIT, PREPAY_REASON, TAG_DEPOSIT_METHODS, type TagDepositMethod } from '@shared/tag-deposit';
import { guard } from '../../auth/guard';
import { readSnapshot, type Db } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { cents, parse } from '../../lib/validate';
import { lockPaymentShift, openShiftOf } from '../shifts';
import { AwayKeepAt, AwayMinutes, NO_PREPAY_REASON } from './away-lock';
import { assertOpen, businessDate, hashRequest, lockTagsByCode, lockVisits, runIdempotent, saveKey } from './common';
import { derivedKey, insertDeposit } from './tag-deposits';
import { getVisit } from './visits';

export const BatchAwayInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    minutes: AwayMinutes,
    keepAt: AwayKeepAt,
    /** 一次收的方式；null = 这几张都不收预付（CX33：外出可以不收预付，进日报） */
    method: z
      .enum(TAG_DEPOSIT_METHODS, '请选择收款方式')
      .refine((m) => m !== 'wallet', '几张手牌一起收不能用储值（储值只扣这张手牌上会员自己的），请分开收')
      .nullable(),
    ref: z.string().trim().max(64, '收款备注最多 64 字').default(''),
    /** 每张手牌和它这次记的预付（分，0 = 这张不记） */
    items: z
      .array(
        z.object({
          visitId: z.number().int().positive(),
          amount: cents('预付')
            .min(0, '预付不能为负')
            .max(MAX_TAG_DEPOSIT, `一张最多 ${formatYuan(MAX_TAG_DEPOSIT)}`),
        }),
      )
      .min(2, '几个人一起外出至少两张手牌；一张的用「锁牌外出」')
      .max(AWAY_BATCH_MAX, `一次最多 ${AWAY_BATCH_MAX} 张手牌`),
  })
  .refine((v) => new Set(v.items.map((i) => i.visitId)).size === v.items.length, '同一张手牌只能滴一次')
  .refine((v) => v.method !== null || v.items.every((i) => i.amount === 0), '没选收款方式，不能记预付')
  .refine((v) => v.method === null || v.items.some((i) => i.amount > 0), '这几张都没有要收的，不用选收款方式');

/** 几个人一起外出：返回编号记在的那张来访（这几张里 id 最小的） */
export async function awayLockBatch(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(BatchAwayInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'away_batch', ...payload });
  const ids = input.items.map((i) => i.visitId).sort((a, b) => a - b);
  const amountOf = new Map(input.items.map((i) => [i.visitId, i.amount]));
  // 锁牌记录、押金一行一个编号：最小的那张用操作编号，其余由它推出来（重提时算得一样）
  const keyOf = (visitId: number) => (visitId === ids[0] ? key : derivedKey(key, `away:${visitId}`));
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  const { refId } = await runIdempotent(deps, { key, opType: 'tag_away_lock', requestHash }, async (tx) => {
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = ctx.at ?? new Date();
    // 手牌 → 来访（AGENTS.md：写锁牌记录会对手牌取外键锁，先锁手牌，免得与换牌互相等）
    const peek = await tx<{ id: number; tagId: number; code: string }[]>`
      SELECT v.id, v.tag_id, t.code FROM visits v JOIN hand_tags t ON t.id = v.tag_id
      WHERE v.id IN ${tx(ids)} AND v.store_id = ${currentStoreId()}`;
    if (peek.length !== ids.length) throw unprocessable('VISIT_NOT_FOUND', '有一张手牌的来访记录不存在，请刷新后重新滴');
    const peekOf = new Map(peek.map((p) => [Number(p.id), p]));
    await lockTagsByCode(
      tx,
      peek.map((p) => p.code),
    );
    const visits = await lockVisits(tx, ids);
    for (const id of ids) {
      const visit = visits.get(id)!;
      assertOpen(visit);
      if (visit.tagId !== peekOf.get(id)!.tagId) throw conflict('VISIT_CHANGED', `手牌 ${peekOf.get(id)!.code} 的客人刚刚换过牌，请刷新后重新滴`);
    }
    const held = await tx<{ visitId: number }[]>`
      SELECT visit_id FROM visit_tag_locks WHERE visit_id IN ${tx(ids)} AND released_at IS NULL ORDER BY visit_id FOR UPDATE`;
    if (held.length) {
      const codes = held.map((h) => peekOf.get(Number(h.visitId))!.code).join('、');
      throw conflict('TAG_AWAY_LOCKED', `手牌 ${codes} 已经锁着了（外出中），先把它去掉再一起锁`);
    }
    const until = input.minutes === null ? null : new Date(at.getTime() + input.minutes * 60_000);
    const date = await businessDate(tx, deps, at);
    const codes = ids.map((id) => peekOf.get(id)!.code);
    for (const id of ids) {
      const visit = visits.get(id)!;
      const code = peekOf.get(id)!.code;
      const amount = amountOf.get(id)!;
      const method = input.method as TagDepositMethod | null;
      // 收不到（超上限……）整笔不锁
      const depositId =
        amount > 0 && method
          ? await insertDeposit(tx, deps, {
              visit,
              input: { clientKey: keyOf(id), amount, method, reason: PREPAY_REASON, ref: input.ref, kind: 'current_bill_prepay', payerNote: '' },
              key: keyOf(id),
              shiftId,
              at,
              ctx,
            })
          : null;
      const [lock] = await tx<{ id: number }[]>`
        INSERT INTO visit_tag_locks (visit_id, tag_id, locked_at, lock_until, reason, tag_deposit_id, client_key, locked_by, keep_at)
        VALUES (${visit.id}, ${visit.tagId}, ${at}, ${until}, ${depositId ? PREPAY_REASON : NO_PREPAY_REASON}, ${depositId}, ${keyOf(id)}, ${ctx.actor.id}, ${input.keepAt})
        RETURNING id`;
      await tx`UPDATE visits SET away_since = ${at}, away_by = ${ctx.actor.id} WHERE id = ${visit.id} AND away_since IS NULL`;
      // 每张一条，与单张锁牌外出同一个样子（日报「外出没收预付」按它读）
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'tag_away_locked',
        targetType: 'visit',
        targetId: visit.id,
        detail: {
          lockId: Number(lock!.id),
          visitNo: visit.visitNo,
          tagCode: code,
          minutes: input.minutes,
          lockUntil: until?.toISOString() ?? null,
          deposit: depositId ? { amount, method, kind: 'current_bill_prepay' } : null,
          ...(input.keepAt ? { keepAt: input.keepAt } : {}),
          batch: codes,
        },
        ip: ctx.ip,
        businessDate: date,
      });
    }
    await saveKey(tx, key, 'tag_away_lock', requestHash, ids[0]!, ctx.actor.id);
    return ids[0]!;
  });
  return refId;
}

/** 外出清单（CX31）：本店此刻锁着的外出，先锁的在前 */
export async function listAwayLocks(db: Db): Promise<AwayList> {
  const rows = await db<
    {
      lockId: number;
      visitId: number;
      tagCode: string;
      memberName: string | null;
      guestLabel: string;
      zone: TagZone;
      checkedInAt: Date;
      lockedAt: Date;
      lockUntil: Date | null;
      keepAt: string;
      dueNotifiedAt: Date | null;
      lockedByName: string;
      depositId: number | null;
      depositNo: string | null;
      method: TagDepositMethod | null;
      amount: number | null;
      overtimeDismissedHours: number;
    }[]
  >`
    SELECT l.id AS lock_id, l.visit_id, t.code AS tag_code, m.name AS member_name, v.guest_label, v.zone, v.checked_in_at,
           l.locked_at, l.lock_until, l.keep_at, l.due_notified_at, s.display_name AS locked_by_name,
           d.id AS deposit_id, d.deposit_no, d.method, d.amount,
           coalesce((SELECT max(o.hours) FROM visit_overtime_dismissals o WHERE o.visit_id = v.id), 0)::int AS overtime_dismissed_hours
    FROM visit_tag_locks l
    JOIN visits v ON v.id = l.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = l.locked_by
    LEFT JOIN members m ON m.id = v.member_id LEFT JOIN tag_deposits d ON d.id = l.tag_deposit_id
    WHERE l.store_id = ${currentStoreId()} AND l.released_at IS NULL AND v.status = 'open'
    ORDER BY l.locked_at, l.id LIMIT 500`;
  const [now] = await db<{ now: Date }[]>`SELECT now() AS now`;
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const items: AwayListItem[] = rows.map((r) => ({
    lockId: Number(r.lockId),
    visitId: Number(r.visitId),
    tagCode: r.tagCode,
    guest: r.memberName ? `会员 ${r.memberName}` : r.guestLabel || ZONE_LABELS[r.zone].title,
    checkedInAt: iso(r.checkedInAt)!,
    lockedAt: iso(r.lockedAt)!,
    lockUntil: iso(r.lockUntil),
    keepAt: r.keepAt,
    deposit: r.depositId && r.depositNo && r.method ? { id: Number(r.depositId), depositNo: r.depositNo, method: r.method, amount: Number(r.amount) } : null,
    lockedByName: r.lockedByName,
    dueNotifiedAt: iso(r.dueNotifiedAt),
    overtimeDismissedHours: Number(r.overtimeDismissedHours),
  }));
  return { items, serverTime: new Date(now!.now).toISOString() };
}

export function registerAwayRoutes(app: FastifyInstance, deps: Deps) {
  // 外出清单（CX31）：收银台右上角「外出清单」，在中栏列出
  app.get('/api/frontdesk/away-locks', { preHandler: guard('frontdesk.read') }, async () => readSnapshot(deps.sql, (tx) => listAwayLocks(tx)));
  // 几个人一起外出（CX32）：返回编号记在的那张（几张里 id 最小的）
  app.post('/api/frontdesk/away-locks/batch', { preHandler: guard('frontdesk.operate') }, async (req) => getVisit(deps.sql, await awayLockBatch(deps, req.body, ctxOf(req)), deps.config.timezone));
}

// 收银台改版 ⑤b（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 11 节）：外出在收银台。
//   · 几个人一起外出（CX32）：一张张滴牌，时长选一次；预付「滴一张付一张」——每张的应付加起来一次收，按张各记一笔
//     （一张手牌一笔「预付当前消费」，应付为 0 的那张不记）。一个操作编号、一个事务：要么都锁上，要么都没锁；
//     不走收款区的老问法（method）几张一起收不能用储值（储值只扣这张手牌上会员自己的，同 CX58）。
//   · 外出清单（CX31）：本店此刻锁着的外出，只读。
//   · 外出改版第一版（店主 2026-12-13 AW2–AW7，docs/CASHIER_REVAMP.md 第 16 节）：收银台按 F2 锁勾上的那一张或几张，收预付走结账的收款区
//     （「收钱方式跟收银一样就行」AW3）——payments 是收款区收的几笔（现金、微信、支付宝、银行卡，扫码的带交易），合计正好等于各张此刻的应收；
//     在锁里重算各张应收（prepayQuote），对不上回 PREPAY_CHANGED；扫码的按交易 id 升序锁住核对、记成被这次外出用掉（迁移 956）；
//     几笔按张拆成各张自己的「预付当前消费」（与团员一起离场同一个拆法）。一张也走这里。
//     AW4 的会员储值也接进来了（细节 AW19 待确认，第 16.6 节）：会员卡只付会员自己那张的（allocateOwned），超过那张应收的整笔拒绝；
//     密码、余额、扣款构成的核对与团员结账刷卡共用（team-leave-wallet.ts）。记的是普通储值预付，结账时照旧退回原卡再扣；港元、挂账不收。
// 加锁顺序（docs/LOCKING.md 第 1 节）：经办人的班次（共享锁）→ 这几张手牌（id 升序 FOR UPDATE）→ 这几张来访（id 升序 FOR UPDATE）
// → 这几张来访上锁着的锁牌记录（FOR UPDATE，核对都没锁着）→ 刷卡的会员（id 升序 FOR UPDATE）→ 当天的消费单号（AW19，有会员卡才锁这两样）
// → 扫码收款（交易 id 升序 FOR UPDATE，AW3）→ 按来访 id 升序写押金、锁牌记录。
// 与单张锁牌外出（away-lock.ts）、团员一起离场（team-leave.ts）同一个方向。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AWAY_BATCH_MAX, type AwayList, type AwayListItem } from '@shared/away-lock';
import { ZONE_LABELS, type TagZone } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { PREPAY_REASON, TAG_DEPOSIT_METHODS, TAG_DEPOSIT_SAFE_MAX_CENTS, type TagDepositMethod } from '@shared/tag-deposit';
import { guard } from '../../auth/guard';
import { readSnapshot, type Db } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, forbidden, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { LARGE_GROUP_BODY_LIMIT, parse } from '../../lib/validate';
import { claimPrepayScans } from '../pay-terminal';
import { lockPaymentShift, openShiftOf } from '../shifts';
import { AwayKeepAt, AwayMinutes, lockDepositOf, lockPrepaysOf, NO_PREPAY_REASON } from './away-lock';
import { assertOpen, businessDate, hashRequest, lockTagsByCode, lockVisits, runIdempotent, saveKey } from './common';
import { withoutPins } from './pay-pin';
import { prepayQuote } from './prepay';
import { derivedKey, insertDeposit, PrepayPayment } from './tag-deposits';
import { LeaveWalletPayment, prepareLeaveCards, takeAwayCards } from './team-leave-wallet';
import { getVisit } from './visits';

export const BatchAwayInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    minutes: AwayMinutes,
    keepAt: AwayKeepAt,
    /**
     * 一次收的方式（CX32 的老问法，升级前没收到结果的原样重提还认）；null = 不收预付或用 payments 收（CX33：外出可以不收预付，进日报）
     */
    method: z
      .enum(TAG_DEPOSIT_METHODS, '请选择收款方式')
      .refine((m) => m !== 'wallet', '几张手牌一起收不能用储值（储值只扣这张手牌上会员自己的），请分开收')
      .nullable()
      .default(null),
    ref: z.string().trim().max(64, '收款备注最多 64 字').default(''),
    /**
     * 每张手牌和它这次记的预付（分，0 = 这张不记）。带 payments 时是页面看到的各张此刻应收（锁里重算核对，对不上回 PREPAY_CHANGED）
     */
    items: z
      .array(
        z.object({
          visitId: z.number().int().positive(),
          amount: z.number('预付必须是数字').int('预付必须精确到分').min(0, '预付不能为负').max(TAG_DEPOSIT_SAFE_MAX_CENTS, '预付过大'),
        }),
      )
      .min(1, '至少一张手牌')
      .max(AWAY_BATCH_MAX, `一次最多 ${AWAY_BATCH_MAX} 张手牌`),
    /**
     * AW3（店主 2026-12-13「收钱方式跟收银一样就行」）：收款区收的几笔（现金、微信、支付宝、银行卡，扫码的带交易；会员卡，AW19），
     * 合计正好等于各张应收的合计；不带时与原来完全一样（摘要不变）
     */
    payments: z
      .array(z.discriminatedUnion('method', [PrepayPayment, LeaveWalletPayment], '外出收预付收现金、微信、支付宝、银行卡、会员卡'))
      .min(1, '至少一笔')
      .max(4, '一次最多 4 笔')
      .refine((l) => new Set(l.flatMap((p) => (p.method === 'wallet' ? [p.memberId] : []))).size === l.filter((p) => p.method === 'wallet').length, '同一位会员的卡请合并为一笔')
      .optional(),
  })
  .refine((v) => new Set(v.items.map((i) => i.visitId)).size === v.items.length, '同一张手牌只能滴一次')
  .refine((v) => !(v.payments && v.method !== null), '收款区收的预付不再另选收款方式')
  .refine((v) => v.method !== null || v.payments || v.items.every((i) => i.amount === 0), '没选收款方式，不能记预付')
  .refine((v) => v.method === null || v.items.some((i) => i.amount > 0), '这几张都没有要收的，不用选收款方式')
  .refine((v) => !v.payments || v.items.some((i) => i.amount > 0), '这几张此刻都没有要收的，选「不收预付，只锁牌」')
  .refine((v) => !v.payments || v.payments.reduce((n, p) => n + p.amount, 0) === v.items.reduce((n, i) => n + i.amount, 0), '收的钱与这几张应收的合计对不上，请核对后重新收');

/** 几个人一起外出：返回编号记在的那张来访（这几张里 id 最小的） */
export async function awayLockBatch(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(BatchAwayInput, raw);
  if (input.payments?.some((p) => p.method === 'wallet') && !can(ctx.actor, 'consume.create')) throw forbidden('当前岗位不能用会员储值收预付');
  const { clientKey: key, ...payload } = input;
  // 消费密码不进摘要；没有会员卡的与原来一样
  const requestHash = hashRequest({ op: 'away_batch', ...payload, ...(payload.payments ? { payments: withoutPins(payload.payments) } : {}) });
  const ids = input.items.map((i) => i.visitId).sort((a, b) => a - b);
  const amountOf = new Map(input.items.map((i) => [i.visitId, i.amount]));
  // 锁牌记录、押金一行一个编号：最小的那张用操作编号，其余由它推出来（重提时算得一样）
  const keyOf = (visitId: number) => (visitId === ids[0] ? key : derivedKey(key, `away:${visitId}`));
  const pinProofs = await prepareLeaveCards(deps, { key, opType: 'tag_away_lock', requestHash }, input.payments, ctx.at ?? new Date());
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
    // AW3：收款区收的——锁住以后按此刻重算各张应收（与结账同一套算法），与页面看到的对上才收；扫码的锁住核对、记成被这次外出用掉；
    // 几笔按张拆（来访 id 升序），一张收到几笔就记几笔「预付当前消费」
    const paid = new Map<number, { depositIds: number[]; total: number; methods: TagDepositMethod[] }>();
    if (input.payments) {
      const dues: number[] = [];
      for (const id of ids) dues.push((await prepayQuote(deps, id, at, tx)).currentDueCents);
      const changed = ids.map((id, i) => ({ visitId: id, tagCode: peekOf.get(id)!.code, amount: dues[i]!, seen: amountOf.get(id)! })).filter((d) => d.amount !== d.seen);
      if (changed.length) {
        const d = changed[0]!;
        throw conflict('PREPAY_CHANGED', `手牌 ${d.tagCode} 现在应收 ${formatYuan(d.amount)}（刚才是 ${formatYuan(d.seen)}），请核对后重新收`, {
          dues: ids.map((id, i) => ({ visitId: id, tagCode: peekOf.get(id)!.code, amount: dues[i]! })),
        });
      }
      // AW19：会员卡只付会员自己那张的；锁会员、占消费单号要在扫码交易、押金取号以前（docs/LOCKING.md）
      const cards = ids.map((id, i) => ({ tagCode: peekOf.get(id)!.code, due: dues[i]!, memberId: visits.get(id)!.memberId }));
      const parts = await takeAwayCards(tx, deps, { payments: input.payments, cards, date, at });
      const cash = input.payments.flatMap((p) => (p.method === 'wallet' ? [] : [p]));
      const scanRefs = await claimPrepayScans(tx, deps, { payments: cash, visitIds: ids, kind: 'away_lock', consumedId: ids[0]!, actor: ctx.actor, date });
      const pool = input.payments.map((p) => (p.method === 'wallet' ? { method: p.method, ref: '', payTxId: undefined } : { ...p, ref: p.payTxId ? scanRefs.get(p.payTxId)!.slice(0, 64) : p.ref }));
      for (const [i, part] of parts.entries()) {
        const id = ids[part.card]!;
        const p = pool[part.payment]!;
        const n = parts.slice(0, i).filter((x) => x.card === part.card).length;
        const depositId = await insertDeposit(tx, deps, {
          visit: visits.get(id)!,
          input: {
            clientKey: key,
            amount: part.amount,
            method: p.method,
            reason: PREPAY_REASON,
            ref: p.ref,
            kind: 'current_bill_prepay',
            payerNote: '',
            ...(part.split ? { expectedSplit: part.split } : {}),
          },
          key: derivedKey(key, `away-pay:${id}:${n}`),
          shiftId,
          at,
          ctx,
          ...(part.split ? { pinProofs } : {}),
          ...(p.payTxId ? { link: { checkoutId: null, payTxId: p.payTxId } } : {}),
        });
        const c = paid.get(id) ?? { depositIds: [], total: 0, methods: [] };
        paid.set(id, { depositIds: [...c.depositIds, depositId], total: c.total + part.amount, methods: c.methods.includes(p.method) ? c.methods : [...c.methods, p.method] });
      }
    }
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
          : (paid.get(id)?.depositIds[0] ?? null);
      const got = paid.get(id);
      const [lock] = await tx<{ id: number }[]>`
        INSERT INTO visit_tag_locks (visit_id, tag_id, locked_at, lock_until, reason, tag_deposit_id, client_key, locked_by, keep_at)
        VALUES (${visit.id}, ${visit.tagId}, ${at}, ${until}, ${depositId ? PREPAY_REASON : NO_PREPAY_REASON}, ${depositId}, ${keyOf(id)}, ${ctx.actor.id}, ${input.keepAt})
        RETURNING id`;
      await tx`UPDATE visits SET away_since = ${at}, away_by = ${ctx.actor.id} WHERE id = ${visit.id} AND away_since IS NULL`;
      // 每张一条，与单张锁牌外出同一个样子（日报「外出没收预付」按它读：deposit 是对象 = 收了预付）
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
          deposit: got
            ? { amount: got.total, method: got.methods[0]!, kind: 'current_bill_prepay', methods: got.methods, depositIds: got.depositIds }
            : depositId
              ? { amount, method, kind: 'current_bill_prepay' }
              : null,
          ...(input.keepAt ? { keepAt: input.keepAt } : {}),
          ...(ids.length > 1 ? { batch: codes } : {}),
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
      methods: TagDepositMethod[] | null;
      overtimeDismissedHours: number;
      billLockedAt: Date | null;
    }[]
  >`
    SELECT l.id AS lock_id, l.visit_id, t.code AS tag_code, m.name AS member_name, v.guest_label, v.zone, v.checked_in_at,
           l.locked_at, l.lock_until, l.keep_at, l.due_notified_at, s.display_name AS locked_by_name,
           d.id AS deposit_id, d.deposit_no, d.method, coalesce(pp.amount, d.amount) AS amount, pp.methods,
           coalesce((SELECT max(o.hours) FROM visit_overtime_dismissals o WHERE o.visit_id = v.id), 0)::int AS overtime_dismissed_hours,
           v.bill_locked_at
    FROM visit_tag_locks l
    JOIN visits v ON v.id = l.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = l.locked_by
    LEFT JOIN members m ON m.id = v.member_id LEFT JOIN tag_deposits d ON d.id = l.tag_deposit_id LEFT JOIN LATERAL (${lockPrepaysOf(db)}) pp ON true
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
    deposit: lockDepositOf(r),
    lockedByName: r.lockedByName,
    dueNotifiedAt: iso(r.dueNotifiedAt),
    overtimeDismissedHours: Number(r.overtimeDismissedHours),
    billLockedAt: iso(r.billLockedAt),
  }));
  return { items, serverTime: new Date(now!.now).toISOString() };
}

export function registerAwayRoutes(app: FastifyInstance, deps: Deps) {
  // 外出清单（CX31）：收银台右上角「外出清单」，在中栏列出
  app.get('/api/frontdesk/away-locks', { preHandler: guard('frontdesk.read') }, async () => readSnapshot(deps.sql, (tx) => listAwayLocks(tx)));
  // 几个人一起外出（CX32）：返回编号记在的那张（几张里 id 最小的）
  app.post('/api/frontdesk/away-locks/batch', { preHandler: guard('frontdesk.operate'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) =>
    getVisit(deps.sql, await awayLockBatch(deps, req.body, ctxOf(req)), deps.config.timezone),
  );
}

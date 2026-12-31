// 代付离场（店主 2026-12-16，docs/CASHIER_REVAMP.md 第 20 节）：A 由 B 代付（F7，CX49）以后，A 能直接在收银台离场、不用付钱，
// 账记到 B——B 结账时一起付。
//
//   · 核对（只读，GET /api/frontdesk/pay-by-leave-plan?ids=…）：勾的这几张各自转给付钱的那张多少（这张此刻应收，扣掉它自己押着的预付）、
//     能不能走（拦截照团员离场：没选票种、押着现金押金、钟单没下钟、客房、房间登记、使用单；另加代付自己的几条）；
//   · 离场（POST /api/frontdesk/visits/:id/pay-by-leave，操作编号 visit_pay_by_leave；几张一起带 with）：照团员离场写来访的
//     team_left_at / team_left_by、门票计到这一刻（ticket_end_at）、账单锁住，手牌换到离场占位牌上（实体手牌马上能再发，1205-11 那一套），
//     记换牌记录与审计；不收钱、不出结账单。离场以后代付不能再撤、不能改给别人（pay-by.ts），付钱的那张结账时一定带上它
//     （assertPayByTogether），付钱的那张此刻应收算上它（prepay.ts：买单不离场、外出预付、F8 都照这个数）；
//   · 代付自己的拦截：这张没设代付；付钱的那张已先离场；团队的手牌（这张或付钱的那张在团队预订的同行组里，照团员离场走，店主定「不能」）；
//     这张锁牌外出中（客人回来先解锁）；付钱的那张外出、锁着单（账要记到它头上，先解锁）。
// 加锁顺序（docs/LOCKING.md「代付离场」）：这几张现在的手牌（id 升序 FOR UPDATE，与发牌、换牌、团员离场同一个方向）→ 这几张与付钱的
// 那几张的同行组（id 升序）→ 这几张与付钱的那几张的来访（id 升序 FOR UPDATE）→ 写离场那几行来访、占位牌、换牌记录。不碰账单、班次、会员。
// 核对在锁住以后用同一个事务重算，页面看到的不算数。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { MAX_GROUP_CHECKOUT_VISITS, type PayByLeaveItem, type PayByLeavePlan, type VisitDetail } from '@shared/frontdesk';
import { guard } from '../../auth/guard';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { dispatchClothesSync, stageClothesSyncTx } from '../locker-sync';
import { idParam, LARGE_GROUP_BODY_LIMIT, parse } from '../../lib/validate';
import { assertOpen, businessDate, hashRequest, lockGroups, lockVisits, runIdempotent, saveKey } from './common';
import { prepayQuote } from './prepay';
import { leaveChoresOf, markLeft, type HeldTag } from './team-leave';
import { getVisit } from './visits';

export const PayByLeaveInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 一起代付离场的另外几张（这张算第一张）；不带就只走这一张 */
  with: z
    .array(z.number().int().positive('手牌编号不正确'))
    .min(1, '至少一张')
    .max(MAX_GROUP_CHECKOUT_VISITS - 1, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张一起离场`)
    .optional(),
});

/** 离场时写在账单锁上的原因、换牌记录的原因 */
const WHY = { lock: '代付离场，账由付钱的手牌一起结', release: '代付离场，手牌收回' };

interface Row {
  id: number;
  status: string;
  tagCode: string;
  groupId: number | null;
  team: boolean;
  leftAt: string | null;
  needsTicket: boolean;
  awayLocked: boolean;
  payerId: number | null;
  payerCode: string | null;
  payerLeft: boolean;
  payerTeam: boolean;
  payerBillLock: string | null;
  payerAway: boolean;
}

async function rowsOf(tx: Tx, ids: readonly number[]): Promise<Row[]> {
  const rows = await tx<Row[]>`
    SELECT v.id, v.status, h.code AS tag_code, v.group_id, (g.group_booking_id IS NOT NULL) AS team, v.team_left_at AS left_at,
           (v.ticket_type_id IS NULL) AS needs_ticket,
           EXISTS (SELECT 1 FROM visit_tag_locks l WHERE l.visit_id = v.id AND l.released_at IS NULL) AS away_locked,
           p.id AS payer_id, ph.code AS payer_code, (p.team_left_at IS NOT NULL) AS payer_left,
           (pg.group_booking_id IS NOT NULL) AS payer_team,
           CASE WHEN p.bill_locked_at IS NOT NULL THEN coalesce(p.bill_lock_reason, '锁单') END AS payer_bill_lock,
           EXISTS (SELECT 1 FROM visit_tag_locks l WHERE l.visit_id = p.id AND l.released_at IS NULL) AS payer_away
    FROM visits v JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN visit_groups g ON g.id = v.group_id
    LEFT JOIN visits p ON p.id = v.pay_by_visit_id AND p.status = 'open' LEFT JOIN hand_tags ph ON ph.id = p.tag_id
    LEFT JOIN visit_groups pg ON pg.id = p.group_id
    WHERE v.id IN ${tx([...ids])} AND v.store_id = ${currentStoreId()}
    ORDER BY v.id`;
  if (rows.length !== new Set(ids).size) throw notFound('来访记录不存在，请刷新后重试');
  return rows.map((r) => ({ ...r, id: Number(r.id), groupId: r.groupId === null ? null : Number(r.groupId), payerId: r.payerId === null ? null : Number(r.payerId) }));
}

/** 一张的核对：转给付钱的那张多少、能不能走（调用方在只读事务或锁住以后调） */
async function itemOf(tx: Tx, deps: Deps, r: Row, at: Date): Promise<PayByLeaveItem> {
  const base = { visitId: r.id, tagCode: r.tagCode, payerVisitId: r.payerId, payerTagCode: r.payerCode };
  if (r.status !== 'open') return { ...base, amount: 0, prepaid: 0, blockers: [`手牌 ${r.tagCode} 已不在店`] };
  const blockers: string[] = [];
  if (r.leftAt) blockers.push(`手牌 ${r.tagCode} 已经离场了，等 ${r.payerCode ?? '付钱的手牌'} 结账时一起结`);
  if (r.payerId === null) blockers.push(`手牌 ${r.tagCode} 没有设代付，照常结账`);
  else {
    if (r.payerLeft) blockers.push(`代付的 ${r.payerCode} 已经先离场了：在 ${r.tagCode} 上按 F7 撤销代付，${r.tagCode} 照常结账`);
    if (r.payerBillLock) blockers.push(`代付的 ${r.payerCode} 的账单锁着（${r.payerBillLock}），先解锁再办 ${r.tagCode} 的代付离场`);
    if (r.payerAway) blockers.push(`代付的 ${r.payerCode} 外出了（牌锁着），客人回来解锁以后再办 ${r.tagCode} 的代付离场`);
  }
  if (r.team || r.payerTeam) blockers.push(`团队的手牌不能代付离场：${r.team ? `${r.tagCode} 照团员离场走` : `代付的 ${r.payerCode} 是团队的，${r.tagCode} 先撤销代付`}`);
  if (r.awayLocked) blockers.push(`手牌 ${r.tagCode} 锁牌外出中，客人回来先解锁再离场`);
  const chores = await leaveChoresOf(tx, { visitId: r.id, tagCode: r.tagCode, needsTicket: r.needsTicket }, at);
  blockers.push(...chores.blockers);
  // 记到付钱的那张的：这张此刻结要付多少（结账同一套算法），扣掉这张自己押着的押金、预付（B 结账时照押金抵扣）
  const q = await prepayQuote(deps, r.id, at, tx);
  return { ...base, amount: q.currentDueCents, prepaid: q.heldPrepayCents, blockers };
}

export async function payByLeavePlanOf(tx: Tx, deps: Deps, ids: readonly number[], at: Date): Promise<PayByLeavePlan> {
  const rows = await rowsOf(tx, ids);
  const items: PayByLeaveItem[] = [];
  for (const r of rows) items.push(await itemOf(tx, deps, r, at));
  const blockers = items.flatMap((i) => i.blockers);
  // 付钱的那张自己也勾在这几张里：一起结账就行，不是代付离场
  const payers = new Set(rows.map((r) => r.payerId).filter((x): x is number => x !== null));
  for (const r of rows) if (payers.has(r.id)) blockers.push(`勾了付钱的 ${r.tagCode}：两张一起结账就行，不是代付离场`);
  return { items, amount: items.reduce((n, i) => n + i.amount, 0), blockers: [...new Set(blockers)] };
}

export async function payByLeave(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<VisitDetail> {
  const input = parse(PayByLeaveInput, raw);
  const ids = [visitId, ...new Set((input.with ?? []).filter((x) => x !== visitId))];
  // 不带 with 的与只走一张的请求一样；带了按页面给的先后（第一张是编号记的那张）
  const requestHash = hashRequest({ op: 'visit_pay_by_leave', visitIds: ids });
  let releasedTagIds: number[] = [];
  const leaveRun = await runIdempotent(deps, { key: input.clientKey, opType: 'visit_pay_by_leave', requestHash }, async (tx) => {
    releasedTagIds = [];
    const at = ctx.at ?? new Date();
    // 手牌 → 同行组 → 来访：与团员离场、发牌、换牌同一个方向；锁住以后再核对手牌、同行组、代付都没变
    const peek = await tx<{ id: number; tagId: number; groupId: number | null; payBy: number | null }[]>`
      SELECT id, tag_id, group_id, pay_by_visit_id AS pay_by FROM visits WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()}`;
    if (peek.length !== ids.length) throw notFound('来访记录不存在，请刷新后重试');
    const tags = await tx<(HeldTag & { id: number })[]>`
      SELECT id, store_id, code, zone, kind, vip_level, is_synthetic FROM hand_tags WHERE id IN ${tx(peek.map((p) => Number(p.tagId)))} ORDER BY id FOR UPDATE`;
    const payerIds = [
      ...new Set(
        peek
          .map((p) => p.payBy)
          .filter((x): x is number => x !== null)
          .map(Number),
      ),
    ];
    const payerGroups = payerIds.length ? await tx<{ groupId: number | null }[]>`SELECT group_id FROM visits WHERE id IN ${tx(payerIds)}` : [];
    await lockGroups(tx, [...peek.map((p) => p.groupId), ...payerGroups.map((p) => p.groupId)]);
    const locked = await lockVisits(tx, [...ids, ...payerIds]);
    for (const p of peek) {
      const v = locked.get(Number(p.id))!;
      assertOpen(v);
      if (Number(v.tagId) !== Number(p.tagId) || v.groupId !== p.groupId) throw conflict('VISIT_CHANGED', '手牌或同行组刚刚有变化，请刷新后重试');
    }
    const plan = await payByLeavePlanOf(tx, deps, ids, at);
    // 锁住以后代付关系还是锁之前看到的那张（中间改了代付的，付钱的那张没锁上）
    for (const it of plan.items) {
      const was = peek.find((p) => Number(p.id) === it.visitId)!.payBy;
      if ((was === null ? null : Number(was)) !== it.payerVisitId) throw conflict('VISIT_CHANGED', `手牌 ${it.tagCode} 的代付刚刚改了，请刷新后重试`);
    }
    if (plan.blockers.length) throw conflict('PAY_BY_LEAVE_BLOCKED', plan.blockers[0]!, { blockers: plan.blockers });
    const date = await businessDate(tx, deps, at);
    for (const it of plan.items) {
      const v = locked.get(it.visitId)!;
      const tag = tags.find((t) => Number(t.id) === Number(v.tagId))!;
      // 反结账重结的（门票计到的时间已经有了）：门票不动，离场时刻就记成它（来访保护函数 851 那一版只许这样写）
      const placeholder = await markLeft(tx, { visitId: it.visitId, tag, master: false, reopened: false, at, actorId: ctx.actor.id, why: WHY });
      if (placeholder) releasedTagIds.push(Number(tag.id));
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_pay_by_leave',
        targetType: 'visit',
        targetId: it.visitId,
        detail: {
          visitNo: v.visitNo,
          tagCode: it.tagCode,
          payerVisitId: it.payerVisitId,
          payerTagCode: it.payerTagCode,
          amount: it.amount,
          prepaid: it.prepaid,
          ...(placeholder ? { releasedTag: tag.code, placeholder: placeholder.code } : {}),
          ...(ids.length > 1 ? { with: plan.items.filter((x) => x.visitId !== it.visitId).map((x) => x.tagCode) } : {}),
        },
        ip: ctx.ip,
        businessDate: date,
      });
    }
    await saveKey(tx, input.clientKey, 'visit_pay_by_leave', requestHash, visitId, ctx.actor.id);
    if (releasedTagIds.length) {
      releasedTagIds = await stageClothesSyncTx(
        tx,
        deps,
        releasedTagIds.map((tagId) => ({ tagId, mode: 'free' as const, source: 'pay_by_leave' as const, reason: '代付离场收牌关锁' })),
      );
    }
    return visitId;
  });
  if (!leaveRun.replayed && releasedTagIds.length) dispatchClothesSync(deps, releasedTagIds);
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

export function registerPayByLeaveRoutes(app: FastifyInstance, deps: Deps) {
  const PlanIds = z.object({
    ids: z
      .string('请选择手牌')
      .transform((v) => v.split(',').map(Number))
      .pipe(z.array(z.number().int().positive('手牌编号不正确')).min(1).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张`)),
  });
  const PlanBody = z.object({
    visitIds: z.array(z.number().int().positive('手牌编号不正确')).min(1, '请选择手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张`),
  });
  app.get('/api/frontdesk/pay-by-leave-plan', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { ids } = parse(PlanIds, req.query);
    return { plan: await deps.sql.begin('isolation level repeatable read read only', (tx) => payByLeavePlanOf(tx, deps, [...new Set(ids)], new Date())) };
  });
  app.post('/api/frontdesk/pay-by-leave-plan', { preHandler: guard('frontdesk.read'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => {
    const { visitIds } = parse(PlanBody, req.body);
    return { plan: await deps.sql.begin('isolation level repeatable read read only', (tx) => payByLeavePlanOf(tx, deps, [...new Set(visitIds)], new Date())) };
  });
  app.post('/api/frontdesk/visits/:id/pay-by-leave', { preHandler: guard('frontdesk.checkout'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) =>
    payByLeave(deps, parse(idParam, req.params).id, req.body, ctxOf(req)),
  );
}

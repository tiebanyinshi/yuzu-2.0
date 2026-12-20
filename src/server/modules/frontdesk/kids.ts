// 1 米以下儿童在店里改人数（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：免票、不发手牌，人数记在带孩子的那位大人的来访上。
// 接待发牌时一起记（visits.ts checkin，kind = checkin）；之后在客人卡上改走这里：
//   锁顺序：操作编号（runIdempotent）→ 这次来访一行 FOR UPDATE → 追加一行增减（visit_kids，只追加）→ 记编号、审计；
//   页面带上它看到的人数，和锁住以后的现数不一样就拒绝（别的终端刚改过），按最新的再改；
//   只加的记 add，有减的要说是敲错了还是孩子先走了。人数不碰门票、账单、钱包、交班。
// 「结果待确认」：业务类型 visit_kids，编号记在那次来访上（查回、作废同异常处置）。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { KID_DROP_REASONS, KID_DROP_REASON_LABELS, kidsLabel, MAX_KIDS_PER_VISIT } from '@shared/frontdesk';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { badRequest, conflict } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';
import { kidsOfVisit } from './kids-read';
import { getVisit } from './visits';

const kidCount = (what: string) => z.number(`请填${what}人数`).int(`${what}人数要是整数`).min(0, `${what}人数不能是负数`).max(MAX_KIDS_PER_VISIT, `一张牌上${what}最多记 ${MAX_KIDS_PER_VISIT} 位`);

export const KidsInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 改成几位 */
  boys: kidCount('男童'),
  girls: kidCount('女童'),
  /** 页面改之前看到的人数：别的终端刚改过时拒绝 */
  expectBoys: z.number().int().min(0),
  expectGirls: z.number().int().min(0),
  /** 有减少时要说明：敲错了 / 孩子先走了；只加时不看 */
  reason: z.enum(KID_DROP_REASONS, '请选减少的原因').nullable().default(null),
});

export async function setVisitKids(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const input = parse(KidsInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ visitId, ...payload });
  await runIdempotent(deps, { key, opType: 'visit_kids', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    const now = await kidsOfVisit(tx, visit.id);
    if (now.boys !== input.expectBoys || now.girls !== input.expectGirls) {
      throw conflict('KIDS_CHANGED', `这张牌上的儿童刚被改过，现在是${kidsLabel(now) || '没有'}，请看一下再改`, { kids: now });
    }
    const boys = input.boys - now.boys;
    const girls = input.girls - now.girls;
    if (boys === 0 && girls === 0) throw badRequest('人数没有变');
    const drop = boys < 0 || girls < 0;
    if (drop && !input.reason) throw badRequest('人数减少要选原因：敲错了，还是孩子先走了');
    const kind = drop ? input.reason! : 'add';
    const date = await businessDate(tx, deps, at);
    await tx`
      INSERT INTO visit_kids (visit_id, boys, girls, kind, op_key, business_date, created_by, created_at)
      VALUES (${visit.id}, ${boys}, ${girls}, ${kind}, ${key}, ${date}, ${ctx.actor.id}, ${at})`;
    await saveKey(tx, key, 'visit_kids', requestHash, visit.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'visit_kids',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, from: now, to: { boys: input.boys, girls: input.girls }, ...(drop ? { reason: KID_DROP_REASON_LABELS[kind as keyof typeof KID_DROP_REASON_LABELS] } : {}) },
      ip: ctx.ip,
      businessDate: date,
    });
    return visit.id;
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

export function registerKidsRoutes(app: FastifyInstance, deps: Deps) {
  // 客人卡上的「1 米以下儿童」：改记在这张牌上的男童、女童人数
  app.post('/api/frontdesk/visits/:id/kids', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return setVisitKids(deps, id, req.body, ctxOf(req));
  });
}

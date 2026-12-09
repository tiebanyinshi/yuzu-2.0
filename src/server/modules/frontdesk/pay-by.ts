// 代付（收银台改版 ⑦，店主 2026-12-07 CX49「代付（A11）存到服务端」；docs/CASHIER_REVAMP.md 第 13 节）。
//
//   · 原来只记在收银台这一页（刷新、换一台电脑就没了，别的电脑上被代付的那张还能单独结）；现在记在来访上（visits.pay_by_visit_id）。
//   · 设 / 撤（POST /api/frontdesk/visits/:id/pay-by，带操作编号 visit_pay_by）：两张都在店、本店；不能自己付自己；
//     只隔一层——付钱的那张不能再由别人代付，被代付的那张也不能再替别人付（与页面 choiceOf 只看一层一致）。
//   · 结账时（assertPayByTogether，结账锁住这几张来访以后）：被代付的只能和付钱的那张一起结；付钱的那张离场，
//     由它代付的在店手牌都要一起离场（页面「代付跟着付钱的那张走」）；被代付的不能「留下 · 先付到现在」。
//   · 结账后自然失效：两张都在店才算（读的地方都只认在店的），列不清空——反结账恢复在店时它照旧在。
// 加锁顺序（docs/LOCKING.md 前台）：两张来访（id 升序 FOR UPDATE，lockVisits）→ 写这一张的 pay_by_visit_id；
// 读付钱的那张身上有没有别人代付、被代付的那张有没有替别人付，都在两张都锁住以后。

import { z } from 'zod';
import type { VisitDetail } from '@shared/frontdesk';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';
import { getVisit } from './visits';

export const PayByInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 由哪张手牌（来访）代付；null = 撤销代付，自己结 */
  payerVisitId: z.number('请选由哪张手牌代付').int().positive().nullable(),
});

const codeOf = async (tx: Tx, visitId: number) => (await tx<{ code: string }[]>`SELECT h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${visitId}`)[0]?.code ?? '';

export async function setPayBy(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<VisitDetail> {
  const input = parse(PayByInput, raw);
  const payer = input.payerVisitId;
  if (payer === visitId) throw unprocessable('PAY_BY_SELF', '不能自己替自己代付');
  const requestHash = hashRequest({ op: 'visit_pay_by', visitId, payerVisitId: payer });
  await runIdempotent(deps, { key: input.clientKey, opType: 'visit_pay_by', requestHash }, async (tx) => {
    const locked = await lockVisits(tx, payer === null ? [visitId] : [visitId, payer]);
    const v = locked.get(visitId)!;
    assertOpen(v);
    const [cur] = await tx<{ payBy: number | null }[]>`SELECT pay_by_visit_id AS pay_by FROM visits WHERE id = ${visitId}`;
    const tagCode = await codeOf(tx, visitId);
    if (payer !== null) {
      assertOpen(locked.get(payer)!);
      const payerCode = await codeOf(tx, payer);
      // 只隔一层：付钱的那张不能再由别人（在店的）代付；这一张也不能正替别人付
      const [up] = await tx<{ code: string }[]>`
        SELECT h.code FROM visits p JOIN visits x ON x.id = p.pay_by_visit_id AND x.status = 'open' JOIN hand_tags h ON h.id = x.tag_id WHERE p.id = ${payer}`;
      if (up) throw conflict('PAY_BY_CHAIN', `${payerCode} 自己由 ${up.code} 代付，不能再替别人付；请直接选 ${up.code}`);
      const [down] = await tx<{ code: string }[]>`
        SELECT h.code FROM visits f JOIN hand_tags h ON h.id = f.tag_id WHERE f.pay_by_visit_id = ${visitId} AND f.status = 'open' ORDER BY f.id LIMIT 1`;
      if (down) throw conflict('PAY_BY_CHAIN', `有别的手牌（${down.code}）由 ${tagCode} 代付，${tagCode} 自己不能再让别人代付`);
      await tx`UPDATE visits SET pay_by_visit_id = ${payer} WHERE id = ${visitId}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_pay_by',
        targetType: 'visit',
        targetId: visitId,
        detail: { visitNo: v.visitNo, tagCode, payerVisitId: payer, payerTagCode: payerCode, before: cur?.payBy ?? null },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, ctx.at ?? new Date()),
      });
    } else if (cur?.payBy !== null && cur?.payBy !== undefined) {
      await tx`UPDATE visits SET pay_by_visit_id = NULL WHERE id = ${visitId}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_pay_by',
        targetType: 'visit',
        targetId: visitId,
        detail: { visitNo: v.visitNo, tagCode, payerVisitId: null, before: cur.payBy },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, ctx.at ?? new Date()),
      });
    }
    await saveKey(tx, input.clientKey, 'visit_pay_by', requestHash, visitId, ctx.actor.id);
    return visitId;
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

/**
 * 结账（调用方已锁住离场的 ids 与留下的 stayIds 这几张来访）：代付的两张要一起离场。
 *   · 被代付的离场或留下先付，付钱的那张要在这次离场里；
 *   · 付钱的离场，由它代付的在店手牌都要一起离场（不在这次结账里的拒绝，写明是哪几张）。
 * 只认两张都在店的（结过的、撤销的代付自然失效）。被代付的不在这次锁里时只读，它要结账得先锁它自己、再看到付钱的那张已经离店
 */
export async function assertPayByTogether(tx: Tx, ids: readonly number[], stayIds: readonly number[]) {
  const all = [...ids, ...stayIds];
  if (all.length === 0) return;
  const pairs = await tx<{ payeeId: number; payeeCode: string; payerId: number; payerCode: string }[]>`
    SELECT f.id AS payee_id, fh.code AS payee_code, p.id AS payer_id, ph.code AS payer_code
    FROM visits f JOIN visits p ON p.id = f.pay_by_visit_id JOIN hand_tags fh ON fh.id = f.tag_id JOIN hand_tags ph ON ph.id = p.tag_id
    WHERE f.status = 'open' AND p.status = 'open' AND (f.id IN ${tx([...all])} OR p.id IN ${tx([...ids])})
    ORDER BY f.id`;
  for (const x of pairs) {
    const payee = Number(x.payeeId);
    const payerId = Number(x.payerId);
    if ((ids.includes(payee) || stayIds.includes(payee)) && !ids.includes(payerId)) {
      throw conflict('PAY_BY_PAYER_MISSING', `手牌 ${x.payeeCode} 由 ${x.payerCode} 代付，要和 ${x.payerCode} 一起结账离场；要单独结，先撤销代付`, {
        visitId: payee,
        payerVisitId: payerId,
      });
    }
    if (ids.includes(payerId) && !ids.includes(payee)) {
      throw conflict('PAY_BY_FOLLOWER_MISSING', `${x.payerCode} 结账离场，由它代付的 ${x.payeeCode} 要一起离场：把 ${x.payeeCode} 一起结，或先撤销代付`, {
        visitId: payee,
        payerVisitId: payerId,
      });
    }
  }
}

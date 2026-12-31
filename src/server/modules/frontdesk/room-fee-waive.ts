// 店主 2026-12-15 需求 2：收银台免房费（已达过夜标准）（docs/CRM_ROOM_FLOW.md 第 56 节，判断在 @shared/room-overnight）。
//   · 房费照常按「房间价格」结；这间房客人的按摩合计（照按摩礼遇的口径）到了后台的今日过夜标准，收银的人可以免这间房的房费，没到不能免；
//   · 免 = 房费那一行记一条收 0 的单项折扣（原因写按摩多少、标准多少），结账、日结、部门营业额都照单项打折走，不另算；
//     还没记上的房费（客人没在房态退房、直接来结账）先照结账的算法记上那一行（与核对同一个算法、同一组手牌），再免；
//   · 房费那一行不能用单项打折赠送、打折、改价（line-discounts.ts 拒绝 ROOM_FEE_NO_DISCOUNT）；免了的可以恢复原价（撤下这条折扣）。
// 加锁顺序（docs/LOCKING.md 第 1 节）：来访（id 升序）→ 账单 → 房费那一行 → 这一行有效的折扣；与结账、单项打折同一个顺序。
// 带操作编号（line_discount），结果待确认照前台的做法：原样重提、按编号查回。

import { z } from 'zod';
import { MAX_GROUP_CHECKOUT_VISITS } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { OVERNIGHT_WAIVE_LABEL, overnightRefusal } from '@shared/room-overnight';
import type { Tx } from '../../db';
import type { Deps, OpContext } from '../../lib/context';
import { currentStoreId } from '../../lib/store-context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { cashierRoomFees, chargeCashierRoomFeesTx, loadRoomCenterRules, lockRoomFeeRoomsTx } from '../room-center-fees';
import { roomOvernightOf, waiveRoomFeeLineTx } from '../room-overnight';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';
import { getVisit } from './visits';

export const RoomFeeWaiveInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 收银台这次一起结账的几张手牌（来访编号）：还没记上的房费按它们一起算（与结账核对同一个算法） */
  visitIds: z.array(z.number().int().positive()).min(1, '请先选要结账的手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`),
  /** 哪一张登记单的房费（核对里每笔房费、账单上房费那一行都带着） */
  registrationId: z.number('请选要免的房费').int().positive('请选要免的房费'),
  /** 页面看到的房费（分）：对不上说明又变了（时间又过了一档、有人退了房），重新看一遍 */
  expectedAmount: z.number().int().min(1, '房费不正确'),
});

/** 这张登记单已经记上、还没免的房费（只看锁住的这几张账单上的） */
async function chargedLinesOf(tx: Tx, registrationId: number, billIds: number[]) {
  return tx<{ id: number; billId: number; amount: number; discounted: boolean }[]>`
    SELECT l.id, l.bill_id, l.amount, EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active') AS discounted
    FROM room_fee_charges c JOIN bill_lines l ON l.id = c.bill_line_id
    WHERE c.registration_id = ${registrationId} AND l.status = 'active' AND l.bill_id IN ${tx(billIds)}
    ORDER BY l.id FOR UPDATE OF l`;
}

/** 免房费（已达过夜标准）：返回付房费的那位客人此刻的详情 */
export async function waiveRoomFee(deps: Deps, raw: unknown, ctx: OpContext) {
  const input = parse(RoomFeeWaiveInput, raw);
  const { clientKey: key, ...payload } = input;
  const visitIds = [...new Set(payload.visitIds)].sort((a, b) => a - b);
  const requestHash = hashRequest({ op: 'room_fee_waive', ...payload, visitIds });
  const { refId } = await runIdempotent(deps, { key, opType: 'line_discount', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visits = await lockVisits(tx, visitIds);
    const [reg] = await tx<{ id: number; spaceId: number; visitId: number; code: string }[]>`
      SELECT r.id, r.space_id, r.visit_id, sp.code FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id
      WHERE r.id = ${payload.registrationId} AND sp.store_id = ${currentStoreId()}`;
    if (!reg) throw notFound('这笔房费不存在，请刷新后重试');
    const room = reg.code;
    // 账单按 id 升序锁（与结账同一个顺序），锁住以后再看这张登记单记上的房费
    const billIds = [...visits.values()].map((v) => Number(v.billId)).sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    // 账单之后锁这几位所在房间开着的登记单、在计费的计费单（与收银台结账同一把，同房的客人同时结账、免房费时排着队）
    await lockRoomFeeRoomsTx(tx, visitIds);
    const charged = await chargedLinesOf(tx, Number(reg.id), billIds);
    const date = await businessDate(tx, deps, at);
    const changed = (now: number) => conflict('ROOM_FEE_CHANGED', `${room} 的房费在你看过以后变了（现在 ${formatYuan(now)}），请重新看一遍`, { roomFee: now });
    const payerOf = (visitId: number) => {
      const v = visits.get(visitId)!;
      assertOpen(v);
      assertBillUnlocked(v);
      return v;
    };
    const ownerOf = (billId: number) => payerOf([...visits.values()].find((v) => Number(v.billId) === billId)!.id);
    // 先认清这几张手牌上确实有这张登记单的房费、金额与看到的一样，再算按摩比标准（不相干的登记单不去算别的房间）
    let lines: { lineId: number; billId: number; amount: number }[] = [];
    let pending: Awaited<ReturnType<typeof cashierRoomFees>> = [];
    let payer: ReturnType<typeof payerOf>;
    if (charged.length) {
      // 已经记上的（在房态退了房、自动转待清、先结了账的补差）：免还没免的那几行，每一行所在的账单都要在店、没锁单
      const open = charged.filter((l) => !l.discounted);
      if (open.length === 0) throw conflict('ROOM_FEE_WAIVED', `${room} 的房费已经免了（或打过折）：要改先恢复原价`);
      lines = open.map((l) => ({ lineId: Number(l.id), billId: Number(l.billId), amount: Number(l.amount) }));
      const total = lines.reduce((n, l) => n + l.amount, 0);
      if (total !== payload.expectedAmount) throw changed(total);
      for (const l of lines) ownerOf(l.billId);
      payer = ownerOf(lines[0]!.billId);
    } else {
      // 还没记上的：照结账的算法（这几张手牌一起算）算出这一笔，核对过再记上那一行、再免
      pending = (await cashierRoomFees(tx, visitIds, at)).filter((f) => f.registrationId === Number(reg.id));
      const fee = pending[0];
      if (!fee) throw conflict('NO_ROOM_FEE', `${room} 这次结账没有要收的房费，不用${OVERNIGHT_WAIVE_LABEL}`);
      if (fee.quote.amount !== payload.expectedAmount) throw changed(fee.quote.amount);
      payer = payerOf(fee.visitId);
    }
    const rules = await loadRoomCenterRules(tx);
    const check = await roomOvernightOf(tx, Number(reg.spaceId), [Number(reg.id)], rules.overnightStandard);
    if (!check.reached) throw unprocessable('OVERNIGHT_NOT_REACHED', overnightRefusal(room, check), { ...check });
    if (pending.length) {
      const added = await chargeCashierRoomFeesTx(tx, pending.slice(0, 1), { billOf: (id) => Number(visits.get(id)!.billId), key, at, today: date, staffId: ctx.actor.id });
      lines = added.map((l) => ({ lineId: l.lineId, billId: l.billId, amount: l.amount }));
    }
    for (const l of lines) await waiveRoomFeeLineTx(tx, { ...l, check, visit: ownerOf(l.billId), ctx, opKey: key, date, at });
    await saveKey(tx, key, 'line_discount', requestHash, payer.id, ctx.actor.id);
    return payer.id;
  });
  return getVisit(deps.sql, refId, deps.config.timezone);
}

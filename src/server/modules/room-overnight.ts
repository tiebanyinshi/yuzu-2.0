// 店主 2026-12-15 需求 2：过夜标准与免房费（docs/CRM_ROOM_FLOW.md 第 56 节，判断在 @shared/room-overnight）。
// 房态退房（room-center-ops.ts）与收银台免房费（frontdesk/room-fee-waive.ts）共用：这间房这一段客人的按摩合计、免房费记成房费那一行的单项折扣。
// 只读的在只读事务或结账事务里调；写的在调用方的锁里（来访 → 账单 → 明细，docs/LOCKING.md 第 1 节），这里不另加锁。

import { lineDiscountTierOf, rateLabel } from '@shared/line-discount';
import { overnightCheckOf, overnightWaiveReason, type OvernightCheck } from '@shared/room-overnight';
import type { Db, Tx } from '../db';
import type { OpContext } from '../lib/context';
import { derivedKey } from '../lib/derived-key';
import { auditOp } from '../lib/op-audit';
import { massageLinesOf } from './frontdesk';
import { roomSegmentOf } from './room-center-fees';

/**
 * 这间房这一段（与这几张登记单时间上连着的，同房加人里先走了的也算）客人的按摩合计（分）：照按摩礼遇的口径，
 * 他们账单上价目表按摩那几个板块的明细，打折、改价以后的（待确认 RF92：按一间房合计，不分是不是在这间房里做的）
 */
export async function roomMassageOf(db: Db, spaceId: number, regIds: readonly number[]): Promise<number> {
  if (regIds.length === 0) return 0;
  const seg = await roomSegmentOf(db, spaceId, [...regIds]);
  const bills = await db<{ billId: number }[]>`
    SELECT DISTINCT v.bill_id FROM room_registrations r JOIN visits v ON v.id = r.visit_id WHERE r.id IN ${db(seg.ids)} ORDER BY v.bill_id`;
  const rows = await massageLinesOf(
    db,
    bills.map((b) => Number(b.billId)),
  );
  return rows.reduce((n, r) => n + Number(r.finalAmount ?? r.amount), 0);
}

/** 这间房此刻够不够免房费（standard 是房态中心规则里的今日过夜标准） */
export async function roomOvernightOf(db: Db, spaceId: number, regIds: readonly number[], standard: number): Promise<OvernightCheck> {
  return overnightCheckOf(await roomMassageOf(db, spaceId, regIds), standard);
}

/**
 * 免房费：房费那一行记一条收 0 的单项折扣（原因写按摩多少、标准多少；经办人照记，这一条不按岗位下限与赠送限额——店主定的达标就能免），
 * 审计照单项打折记（frontdesk_line_discount，进每日敏感操作汇总与房间记录），多记按摩与标准。
 * 调用方已核对到了标准、这一行没有有效的折扣，并锁了来访、账单与这一行
 */
export async function waiveRoomFeeLineTx(
  tx: Tx,
  a: { lineId: number; billId: number; amount: number; check: OvernightCheck; visit: { id: number; visitNo: string }; ctx: OpContext; opKey: string; date: string; at: Date },
): Promise<number> {
  const tier = lineDiscountTierOf(a.ctx.actor);
  const reason = overnightWaiveReason(a.check);
  const [row] = await tx<{ id: number; name: string }[]>`
    WITH d AS (
      INSERT INTO bill_line_discounts (line_id, bill_id, list_amount, final_amount, rate, reason, tier, floor_pct, staff_id, client_key, business_date, created_at)
      VALUES (${a.lineId}, ${a.billId}, ${a.amount}, 0, 0, ${reason}, ${tier}, 0, ${a.ctx.actor.id}, ${derivedKey(`overnight-waive:${a.opKey}:${a.lineId}`)}, ${a.date}, ${a.at})
      RETURNING id, line_id)
    SELECT d.id, l.name FROM d JOIN bill_lines l ON l.id = d.line_id`;
  await auditOp(tx, a.ctx, {
    action: 'frontdesk_line_discount',
    targetType: 'visit',
    targetId: a.visit.id,
    detail: {
      visitNo: a.visit.visitNo,
      lineId: a.lineId,
      discountId: row!.id,
      name: row!.name,
      listAmount: a.amount,
      finalAmount: 0,
      discount: a.amount,
      rate: 0,
      rateText: rateLabel(0),
      reason,
      tier,
      floor: 0,
      overnight: { massage: a.check.massage, standard: a.check.standard },
    },
    businessDate: a.date,
  });
  return Number(row!.id);
}

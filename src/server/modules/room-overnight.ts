// 店主 2026-12-15 需求 2：过夜标准与免房费（docs/CRM_ROOM_FLOW.md 第 56 节，判断在 @shared/room-overnight）。
// 房态退房（room-center-ops.ts）与收银台免房费（frontdesk/room-fee-waive.ts）共用：这间房这一段客人的按摩合计、免房费记成房费那一行的单项折扣。
// 收银台结账与结账核对再用 staleOvernightWaives 核一遍：免了以后按摩又少了的不让结。
// 只读的在只读事务或结账事务里调；写的在调用方的锁里（来访 → 账单 → 明细，docs/LOCKING.md 第 1 节），这里不另加锁。

import { rateLabel, wcpDiscountTierOf } from '@shared/line-discount';
import { OVERNIGHT_WAIVE_LABEL, overnightCheckOf, overnightWaiveReason, waivedRoomMassage, type MassageLine, type OvernightCheck, type StaleOvernightWaive } from '@shared/room-overnight';
import type { Db, Tx } from '../db';
import type { OpContext } from '../lib/context';
import { derivedKey } from '../lib/derived-key';
import { auditOp } from '../lib/op-audit';
import { massageLinesOf } from './frontdesk';
import { loadStoredRoomCenterRules, roomSegmentOf } from './room-center-fees';

/** 这几张登记单所在的那一段有哪几张登记单、客人的账单有哪几张 */
async function segmentBillsOf(db: Db, spaceId: number, regIds: readonly number[]): Promise<{ regIds: number[]; billIds: number[] }> {
  const seg = await roomSegmentOf(db, spaceId, [...regIds]);
  const bills = await db<{ billId: number }[]>`
    SELECT DISTINCT v.bill_id FROM room_registrations r JOIN visits v ON v.id = r.visit_id WHERE r.id IN ${db(seg.ids)} ORDER BY v.bill_id`;
  return { regIds: seg.ids, billIds: bills.map((b) => Number(b.billId)) };
}

/**
 * 这间房这一段（与这几张登记单时间上连着的，同房加人里先走了的也算）客人的按摩合计（分）：照按摩礼遇的口径，
 * 他们账单上价目表按摩那几个板块的明细，打折、改价以后的（待确认 RF92：按一间房合计，不分是不是在这间房里做的）
 */
export async function roomMassageOf(db: Db, spaceId: number, regIds: readonly number[]): Promise<number> {
  if (regIds.length === 0) return 0;
  const rows = await massageLinesOf(db, (await segmentBillsOf(db, spaceId, regIds)).billIds);
  return rows.reduce((n, r) => n + Number(r.finalAmount ?? r.amount), 0);
}

/** 这间房此刻够不够免房费（standard 是房态中心规则里的今日过夜标准） */
export async function roomOvernightOf(db: Db, spaceId: number, regIds: readonly number[], standard: number): Promise<OvernightCheck> {
  return overnightCheckOf(await roomMassageOf(db, spaceId, regIds), standard);
}

/**
 * 免房费：房费那一行记一条收 0 的单项折扣（原因写按摩多少、标准多少；经办人照记，这一条不按岗位下限与赠送限额——店主定的达标就能免），
 * 审计照单项打折记（frontdesk_line_discount，进每日敏感操作汇总与房间记录），多记按摩、标准与算进去的是哪几张账单（结账时照它再核一遍：
 * 有按摩的同行之后换去别的房，也还算）。
 * 调用方已核对到了标准、这一行没有有效的折扣，并锁了来访、账单与这一行
 */
export async function waiveRoomFeeLineTx(
  tx: Tx,
  a: { lineId: number; billId: number; amount: number; check: OvernightCheck; visit: { id: number; visitNo: string }; ctx: OpContext; opKey: string; date: string; at: Date },
): Promise<number> {
  const tier = wcpDiscountTierOf(a.ctx.actor);
  const reason = overnightWaiveReason(a.check);
  const [reg] = await tx<{ id: number; spaceId: number }[]>`
    SELECT r.id, r.space_id FROM room_fee_charges c JOIN room_registrations r ON r.id = c.registration_id WHERE c.bill_line_id = ${a.lineId}`;
  const { billIds } = await segmentBillsOf(tx, Number(reg!.spaceId), [Number(reg!.id)]);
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
      overnight: { massage: a.check.massage, standard: a.check.standard, billIds },
    },
    businessDate: a.date,
  });
  return Number(row!.id);
}

/**
 * 这次要结的账单上，免过房费、此刻按摩又不够了的那几行（免了以后作废、打折、赠送了按摩，或转给了不一起结的手牌）。收银台结账与结账核对共用，只读。
 * 按摩算谁的：这间房这一段此刻的客人、免的那一刻算进去的几张账单（审计里的 billIds），再加上转给一起结的手牌的那几行（waivedRoomMassage）。
 * 标准取免的那一刻与现在的低的那个：后台之后调高、关掉都不算客人的。结账时系统自己挂的折扣（抹零、团队套餐抵扣）按原价算，
 * 不然同房先结走的那位会把后结的挡住。已经先离场的（团员离场、代付离场）账单锁着、恢复不了原价，不看。
 * 升级前免的审计里没有 billIds：之后这间房有人换进换出的，认不出当时算了谁，放过
 */
export async function staleOvernightWaives(db: Db, billIds: readonly number[]): Promise<StaleOvernightWaive[]> {
  if (billIds.length === 0) return [];
  const waives = await db<{ lineId: number; name: string; tagCode: string; registrationId: number; spaceId: number; overnight: { standard: number; billIds?: number[] }; moved: boolean }[]>`
    SELECT d.line_id, l.name, t.code AS tag_code, c.registration_id, r.space_id, a.detail->'overnight' AS overnight,
      EXISTS (SELECT 1 FROM space_room_events e WHERE e.space_id = r.space_id AND e.kind IN ('move_out', 'move_in') AND e.created_at >= d.created_at) AS moved
    FROM bill_line_discounts d
    JOIN bill_lines l ON l.id = d.line_id AND l.status = 'active'
    JOIN room_fee_charges c ON c.bill_line_id = l.id
    JOIN room_registrations r ON r.id = c.registration_id
    JOIN visits v ON v.bill_id = d.bill_id AND v.team_left_at IS NULL
    JOIN hand_tags t ON t.id = v.tag_id
    JOIN audit_logs a ON a.business_date = d.business_date AND a.action = 'frontdesk_line_discount' AND a.detail->>'discountId' = d.id::text
    WHERE d.bill_id IN ${db([...billIds])} AND d.status = 'active' AND d.tier <> 'auto' AND d.reason LIKE ${`${OVERNIGHT_WAIVE_LABEL}%`}
      AND a.detail ? 'overnight'
    ORDER BY d.line_id`;
  const known = waives.filter((w) => w.overnight.billIds || !w.moved);
  if (known.length === 0) return [];
  const now = (await loadStoredRoomCenterRules(db)).overnightStandard;
  // 同一段的房费可能分几行收、几行都免（起开费与余下的、补差）：合成一间房算，转走的按摩对它们只算一次
  const rooms = new Map<number, { bills: Set<number>; standard: number; lines: typeof known }>();
  for (const w of known) {
    const seg = await segmentBillsOf(db, Number(w.spaceId), [Number(w.registrationId)]);
    const key = Math.min(...seg.regIds);
    const room = rooms.get(key) ?? { bills: new Set<number>(), standard: w.overnight.standard, lines: [] };
    for (const id of [...seg.billIds, ...(w.overnight.billIds ?? [])]) room.bills.add(Number(id));
    room.standard = Math.min(room.standard, w.overnight.standard, now > 0 ? now : w.overnight.standard);
    room.lines.push(w);
    rooms.set(key, room);
  }
  const list = [...rooms.values()];
  const rows = await massageLinesOf(db, [...new Set([...billIds, ...list.flatMap((r) => [...r.bills])])]);
  const settling = new Set(billIds.map(Number));
  const from = await movedFromBills(
    db,
    rows.filter((r) => settling.has(Number(r.billId))).map((r) => Number(r.id)),
  );
  const lines = rows.map(
    (r): MassageLine => ({
      id: Number(r.id),
      billId: Number(r.billId),
      amount: Number(r.rule === null ? (r.finalAmount ?? r.amount) : r.amount),
      from: from.get(Number(r.id)) ?? [],
    }),
  );
  const massage = waivedRoomMassage(list, lines);
  return list.flatMap((r, i) => (massage[i]! >= r.standard ? [] : r.lines.map((w) => ({ lineId: Number(w.lineId), tagCode: w.tagCode, name: w.name, massage: massage[i]!, standard: r.standard }))));
}

/** 这几行是转单转过来的：转过来之前在哪几张账单上（转了几手的都算） */
async function movedFromBills(db: Db, lineIds: readonly number[]): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>();
  if (lineIds.length === 0) return out;
  const rows = await db<{ lineId: number; billId: number }[]>`
    WITH RECURSIVE back(line_id, from_line_id, from_visit_id) AS (
      SELECT to_line_id, from_line_id, from_visit_id FROM bill_line_moves WHERE to_line_id IN ${db([...lineIds])}
      UNION ALL
      SELECT b.line_id, m.from_line_id, m.from_visit_id FROM back b JOIN bill_line_moves m ON m.to_line_id = b.from_line_id
    )
    SELECT b.line_id, v.bill_id FROM back b JOIN visits v ON v.id = b.from_visit_id`;
  for (const r of rows) out.set(Number(r.lineId), [...(out.get(Number(r.lineId)) ?? []), Number(r.billId)]);
  return out;
}

// 拆项（房态功能优化需求 5，店主 2026-12-11；设计见 docs/CRM_ROOM_FLOW.md 第 33 节）：一行数量大于 1 的明细拆成两行（例如 3 瓶水拆成 2 + 1），
// 拆出来的那一行就能单独退项（作废）、转项（转单）、打折、赠送——这几样照旧走收银台原来的接口与权限。
// 做法与转单一样只追加：原明细作废（原因「拆项：…」），同一张账单上新增两行（来源、项目、名称、档位、单价、技师不变，数量分开），
// 账单合计不变、行数加一。钟单、加料与带加料的主菜、门票、房费、餐饮（有出品单）、进餐登记、排队的钟、使用单 / 客房 / 虫洞的计费、
// 打过单项折扣（含随门票结）、转单转来的、提成复核过的明细不拆（各自原来的处理方式不变）。
// 操作编号记成转单一类（line_move：查回是这位客人的来访，作废要前台的权限）。
// 加锁（与转单相同）：来访 → 账单 → 明细（id 升序）。

import { z } from 'zod';
import { formatYuan } from '@shared/money';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { assertBillUnlocked, assertCanFix, assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, runIdempotent, saveKey } from './common';
import { assertVisitWritable } from './away-lock';
import { getVisit } from './visits';

export const SplitLineInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 拆出来几份（1 到 原数量 − 1） */
  quantity: z.number('请写拆出几份').int('拆出几份要是整数').min(1, '至少拆出 1 份'),
  reason: z.string('请填写拆项原因').trim().min(2, '请填写拆项原因（至少 2 个字）').max(100, '原因最多 100 字'),
});

/** 引用了明细、拆了就对不上的几张表（每张写一句为什么不能拆） */
const LINKED: readonly { table: string; column: string; why: string }[] = [
  { table: 'kitchen_items', column: 'bill_line_id', why: '有出品单（厨房按这一行出）' },
  { table: 'room_stay_charges', column: 'line_id', why: '是客房的房费' },
  { table: 'space_usage_charges', column: 'line_id', why: '是使用单的计费' },
  { table: 'room_order_lines', column: 'bill_line_id', why: '是房态点单（按单记）' },
  { table: 'wormhole_stays', column: 'bill_line_id', why: '是虫洞的费用' },
  { table: 'room_fee_charges', column: 'bill_line_id', why: '是房费' },
  { table: 'meal_entries', column: 'line_id', why: '是餐厅入口登记的餐费' },
  { table: 'queued_clocks', column: 'line_id', why: '是排队的钟' },
  { table: 'commission_call_reviews', column: 'bill_line_id', why: '提成复核过' },
  { table: 'bill_line_moves', column: 'to_line_id', why: '是转单转来的（转单记录跟着这一行）' },
  { table: 'visit_incidents', column: 'bill_line_id', why: '挂着一条客人异常记录' },
];

export async function splitLine(deps: Deps, lineId: number, raw: unknown, ctx: OpContext) {
  const input = parse(SplitLineInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'line_split', lineId, ...payload });
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT v.id AS visit_id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE l.id = ${lineId}`;
  if (!peek) throw notFound('账单明细不存在');
  const visitId = Number(peek.visitId);
  await runIdempotent(deps, { key, opType: 'line_move', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    assertBillUnlocked(visit);
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    await assertVisitWritable(tx, visit.id, tag!.code);
    const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '账单已结束，不能再拆项');
    const [l] = await tx<
      {
        id: number;
        billId: number;
        source: string;
        itemId: number | null;
        tier: string | null;
        name: string;
        unitPrice: number;
        quantity: number;
        amount: number;
        status: string;
        postedBy: number;
        postedAt: string;
        technicianId: number | null;
        callType: string | null;
        sessionId: number | null;
        ticketTypeId: number | null;
        addonOf: number | null;
        chargeKind: string | null;
        clockExtension: boolean;
        techStar: number | null;
        noDispatch: boolean;
      }[]
    >`
      SELECT id, bill_id, source, item_id, tier, name, unit_price, quantity, amount, status, posted_by, posted_at, technician_id, call_type, session_id,
             ticket_type_id, addon_of, charge_kind, clock_extension, tech_star, no_dispatch
      FROM bill_lines WHERE id = ${lineId} FOR UPDATE`;
    if (!l || Number(l.billId) !== Number(visit.billId)) throw notFound('账单明细不存在，请刷新后重试');
    const what = `「${l.name}」`;
    if (l.status !== 'active') throw conflict('ALREADY_VOIDED', `${what}已作废，不能再拆`);
    if (l.quantity < 2) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}只有 1 份，不用拆`);
    if (input.quantity >= l.quantity) throw unprocessable('SPLIT_QUANTITY', `${what}共 ${l.quantity} 份，拆出来的要少于 ${l.quantity} 份`);
    if (l.sessionId !== null) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}是钟房派的钟（有钟单），不能拆；请在钟房处理`);
    if (l.ticketTypeId !== null) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}是门票，不能拆`);
    if (l.source === 'room' || l.source === 'dining') throw unprocessable('LINE_NOT_SPLITTABLE', `${what}是${l.source === 'room' ? '房费' : '餐饮（有出品单）'}，不能拆`);
    if (l.addonOf !== null) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}是加料，不能拆`);
    if (l.chargeKind !== null) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}是服务费、低消或补差，不能拆`);
    const [addon] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines WHERE addon_of = ${lineId} AND status = 'active'`;
    if (addon!.n > 0) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}带着加料，不能拆`);
    for (const t of LINKED) {
      const [hit] = await tx`SELECT 1 FROM ${tx(t.table)} WHERE ${tx(t.column)} = ${lineId} LIMIT 1`;
      if (hit) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}${t.why}，不能拆`);
    }
    const [discounted] = await tx`SELECT 1 FROM bill_line_discounts WHERE line_id = ${lineId} AND status = 'active' LIMIT 1`;
    if (discounted) throw unprocessable('LINE_NOT_SPLITTABLE', `${what}打过单项折扣，请先在收银台恢复原价再拆`);
    assertCanFix(ctx.actor, l.postedBy, l.postedAt, await loadFrontdeskRules(tx), at, what);
    const date = await businessDate(tx, deps, at);
    await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${`拆项：${input.reason}`}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${lineId}`;
    const parts = [l.quantity - input.quantity, input.quantity];
    const ids: number[] = [];
    for (const q of parts) {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at,
                                technician_id, call_type, clock_extension, tech_star, no_dispatch)
        VALUES (${l.billId}, ${l.source}, ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${q}, ${l.unitPrice * q}, ${key}, ${date}, ${ctx.actor.id}, ${at},
                ${l.technicianId}, ${l.callType}, ${l.clockExtension}, ${l.techStar}, ${l.noDispatch})
        RETURNING id`;
      ids.push(Number(row!.id));
    }
    // 两行合计与原来一样（明细的约束保证金额 = 单价 × 数量）；行数多一行
    await tx`UPDATE bills SET line_count = line_count + 1 WHERE id = ${l.billId}`;
    await saveKey(tx, key, 'line_move', requestHash, visit.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_line_split',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, tagCode: tag!.code, lineId, name: l.name, from: l.quantity, parts, newLineIds: ids, amount: formatYuan(Number(l.amount)), reason: input.reason },
      ip: ctx.ip,
      businessDate: date,
    });
    return visit.id;
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

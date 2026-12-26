// 团购券收款前登记（8.3.34，店主 2026-12-03《发卡台与收银台优化 PRD》I19；docs/CASHIER_V8326.md 第 21 节）：
//   · 收银台在账单上扫团购券（F11）：接了平台的先自动认平台、验券核销（platform-verify.ts），再登记；没接的照旧手输平台、面值，登记；
//     登记写明抵哪位客人的门票、账单上的哪几项（都不写是通用代金券）；
//   · 登记着的券在结账核对里按 @shared/group-buy 的算法算抵多少；它抵的门票、项目不再打会员折扣、不再用券和次卡
//     （couponLines 按登记排除明细，门票在核对里排除），整单打折、减免的基数扣掉团购券抵掉的；
//   · 结账时这几张必须一起结（checkout.ts 写团购券记录、记上抵的明细）；结账前能撤掉（写原因；验过券的回到「已验券没结账」，可以撤销核销）；
//   · 登记、撤掉都带操作编号（group_buy_hold / group_buy_hold_remove），结果待确认照前台的做法；
//   · 团员结账离场（店主 2026-12-18 CX100）：券只抵他自己付的部分，离场时记下抵了多少（leave_cents，team-leave.ts），最后一起结账照这个数抵；
//     离场以后不能再登记，抵过的也不能撤（最后那张单反结账以后要整团重收，才能更正）。
// 加锁顺序（docs/LOCKING.md 第 1 节）：来访（FOR UPDATE）→「平台 + 券码」咨询锁 → 验券一行（FOR UPDATE）；撤掉：来访 → 登记一行。
// 与结账同序（结账：来访 → … →「平台 + 券码」→ 验券 → 登记），对外调用（验券）在登记之前、事务外。

import { z } from 'zod';
import { COUPON_CODE_PATTERN, COUPON_PLATFORM_LABELS, COUPON_PLATFORMS, normalizeCouponCode, type CouponPlatform } from '@shared/checkout';
import { GROUP_BUY_MAX_LINES, GROUP_BUY_MAX_PER_VISIT, groupBuyCoverText, type GroupBuyHold } from '@shared/group-buy';
import { formatYuan } from '@shared/money';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { dealCoverOfVisit } from '../group-deal';
import { lockPlatformCode, redemptionOfCode } from '../platform-redemptions';
import { assertNotVerified, lockVerificationForUse } from '../platform-verify';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';

const HoldInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  platform: z.enum(COUPON_PLATFORMS, '请选择团购平台'),
  code: z.string('请填写完整券码').transform(normalizeCouponCode).pipe(z.string().regex(COUPON_CODE_PATTERN, '请填写完整券码（6–64 位数字或字母）')),
  dealName: z.string().trim().max(48, '团购项目最多 48 字').default(''),
  /** 面值：验过券的要与平台给的一样；手输的是券上的面值 */
  faceCents: z.number('请填团购券面值').int('金额要精确到分').min(1, '请填团购券面值').max(100_000_000, '面值过大'),
  coverTicket: z.boolean().default(false),
  lineIds: z.array(z.number().int().positive()).max(GROUP_BUY_MAX_LINES, `一张券最多抵 ${GROUP_BUY_MAX_LINES} 项`).optional(),
  /** 接了平台的：先验券核销的那一次 */
  verificationId: z.number().int().positive().optional(),
});

const RemoveInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  reason: z.string().trim().min(2, '请写撤掉的原因（至少 2 个字）').max(60, '原因最多 60 个字'),
});

async function tagCodeOf(db: Db, tagId: number): Promise<string> {
  const [t] = await db<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${tagId}`;
  return t?.code ?? '';
}

/** 这几位客人登记着的团购券（按登记先后） */
export async function groupBuyHoldsOf(db: Db, visitIds: number[]): Promise<GroupBuyHold[]> {
  if (visitIds.length === 0) return [];
  const rows = await db<(Omit<GroupBuyHold, 'lineIds'> & { lineIds: string[] | null })[]>`
    SELECT h.id, h.visit_id, t.code AS tag_code, h.platform, h.code, h.deal_name, h.face_cents, h.cover_ticket, h.line_ids, h.verification_id, h.leave_cents,
           (h.leave_cents IS NOT NULL AND v.team_left_at IS NOT NULL AND v.bill_locked_at IS NOT NULL) AS fixed,
           s.display_name AS created_by_name, h.created_at
    FROM visit_group_buys h JOIN visits v ON v.id = h.visit_id JOIN hand_tags t ON t.id = v.tag_id JOIN staff s ON s.id = h.created_by
    WHERE h.visit_id IN ${db(visitIds)} AND h.status = 'active' ORDER BY h.id`;
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    visitId: Number(r.visitId),
    faceCents: Number(r.faceCents),
    leaveCents: r.leaveCents === null || r.leaveCents === undefined ? null : Number(r.leaveCents),
    lineIds: r.lineIds ? r.lineIds.map(Number) : null,
    verificationId: r.verificationId === null ? null : Number(r.verificationId),
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

/**
 * 按摩礼遇还能减这张门票多少（massage-gift.ts 的 room）：团员离场时券已经抵过这张门票的（leaveCents，CX100），留够券抵的那些；
 * 没有这样的券不限。ticket 是此刻的门票，lineNet 是券一起抵的那几行此刻的金额
 */
export function giftRoomOf(holds: readonly GroupBuyHold[], visitId: number, ticket: number, lineNet: ReadonlyMap<number, number>): number | undefined {
  const h = holds.find((x) => x.visitId === visitId && x.coverTicket && x.leaveCents != null);
  return h ? Math.max(0, ticket + (h.lineIds ?? []).reduce((n, id) => n + (lineNet.get(id) ?? 0), 0) - h.leaveCents!) : undefined;
}

/** 这几张账单上有效明细此刻的金额（扣掉有效的单项打折）：只查给出的几行 */
export async function lineNetsOf(db: Db, billIds: number[], lineIds: number[]): Promise<Map<number, number>> {
  if (billIds.length === 0 || lineIds.length === 0) return new Map();
  const rows = await db<{ id: number; net: number }[]>`
    SELECT l.id, l.amount - coalesce((SELECT d.list_amount - d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active'
                                      ORDER BY d.id DESC LIMIT 1), 0) AS net
    FROM bill_lines l WHERE l.id IN ${db([...new Set(lineIds)])} AND l.bill_id IN ${db(billIds)} AND l.status = 'active'`;
  return new Map(rows.map((r) => [Number(r.id), Math.max(0, Number(r.net))]));
}

/**
 * CX100：团里已经先离场、等团队一起结账的客人（来访已锁）——他自己付的那次已经结完了，再登一张只会抵到主手牌的头上。
 * 离场时账单一定锁着；没锁的是最后那张单反结账了（结账解开、反结账不再锁）：各种预付都不回来、整团重收，这时登记、撤掉照常（更正用）。
 * 代付离场的不是团队，照旧
 */
async function teamLeft(tx: Tx, visitId: number): Promise<boolean> {
  const [r] = await tx<{ id: number }[]>`
    SELECT v.id FROM visits v JOIN visit_groups g ON g.id = v.group_id
    WHERE v.id = ${visitId} AND v.team_left_at IS NOT NULL AND v.bill_locked_at IS NOT NULL AND g.group_booking_id IS NOT NULL`;
  return !!r;
}

/** 登记一张：返回这位客人的来访编号 */
export async function holdGroupBuy(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(HoldInput, raw);
  const { clientKey: key, ...payload } = input;
  const lineIds = input.lineIds?.length ? [...new Set(input.lineIds)].sort((a, b) => a - b) : null;
  const requestHash = hashRequest({ op: 'group_buy_hold', visitId, ...payload, lineIds });
  const { refId } = await runIdempotent(deps, { key, opType: 'group_buy_hold', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    const tagCode = await tagCodeOf(tx, Number(visit.tagId));
    if (await teamLeft(tx, visitId)) throw conflict('TEAM_LEFT', `手牌 ${tagCode} 的客人已先离场，不能再登记团购券；要用登记在还在店的手牌上，团队一起结账时抵`);
    const held = await groupBuyHoldsOf(tx, [visitId]);
    if (held.length >= GROUP_BUY_MAX_PER_VISIT) throw conflict('GROUP_BUY_TOO_MANY', `手牌 ${tagCode} 已经登记了 ${held.length} 张团购券，先结账或撤掉几张`);
    // 店主 2026-12-11 TD10：团队套餐内的（门票、项目）按成交价收，不能用团购券
    const deal = await dealCoverOfVisit(tx, visit);
    if (deal && ((input.coverTicket && deal.ticket) || (lineIds ?? []).some((id) => deal.lines.has(id)))) {
      throw unprocessable('GROUP_DEAL_NO_GROUP_BUY', `手牌 ${tagCode} 要抵的${input.coverTicket && deal.ticket ? '门票' : '项目'}在团队「${deal.teamName}」的套餐内，按成交价收，不能用团购券`);
    }
    if (input.coverTicket) {
      const [v] = await tx<{ typeId: number | null }[]>`SELECT ticket_type_id AS type_id FROM visits WHERE id = ${visitId}`;
      if (!v?.typeId) throw conflict('TICKET_REQUIRED', `手牌 ${tagCode} 还没选票种，先选票种再登记抵门票的团购券`);
      const other = held.find((h) => h.coverTicket);
      if (other) throw conflict('GROUP_BUY_COVERED', `手牌 ${tagCode} 的门票已经由团购券 尾号 ${other.code.slice(-4)} 抵了`);
    }
    if (lineIds) {
      const ok = await tx<{ id: number }[]>`SELECT id FROM bill_lines WHERE id IN ${tx(lineIds)} AND bill_id = ${visit.billId} AND status = 'active'`;
      if (ok.length !== lineIds.length) throw conflict('GROUP_BUY_LINES', `要抵的项目不在手牌 ${tagCode} 的账单上（或已经作废），请刷新后重新选`);
      const other = held.find((h) => (h.lineIds ?? []).some((id) => lineIds.includes(id)));
      if (other) throw conflict('GROUP_BUY_COVERED', `有项目已经由团购券 尾号 ${other.code.slice(-4)} 抵了，一项只能用一张券抵`);
    }
    await lockPlatformCode(tx, input.platform, input.code);
    const label = `${COUPON_PLATFORM_LABELS[input.platform]}券码 ${input.code}`;
    const [used] = await tx<{ checkoutNo: string }[]>`
      SELECT c.checkout_no FROM group_buy_coupons g JOIN checkouts c ON c.id = g.checkout_id
      WHERE g.platform = ${input.platform} AND g.code = ${input.code} AND g.status = 'active'`;
    if (used) throw conflict('COUPON_USED', `${label} 已在结账单 ${used.checkoutNo} 用过`);
    const dup = await redemptionOfCode(tx, input.platform, input.code);
    if (dup) throw conflict('COUPON_USED', `${label} 已经补登记过（${dup}）`);
    const [live] = await tx<{ tagCode: string }[]>`
      SELECT t.code AS tag_code FROM visit_group_buys h JOIN visits v ON v.id = h.visit_id JOIN hand_tags t ON t.id = v.tag_id
      WHERE h.platform = ${input.platform} AND h.code = ${input.code} AND h.status = 'active'`;
    if (live) throw conflict('COUPON_HELD', `${label} 已经登记在手牌 ${live.tagCode} 的账单上`);
    let dealName = input.dealName;
    if (input.verificationId) {
      // 验过券的：已核销、没用过、面值一致；项目名用平台给的
      dealName = (await lockVerificationForUse(tx, input.verificationId, { platform: input.platform, code: input.code, amount: input.faceCents })).dealName;
      const [busy] = await tx<{ id: number }[]>`SELECT id FROM visit_group_buys WHERE verification_id = ${input.verificationId} AND status = 'active'`;
      if (busy) throw conflict('COUPON_HELD', '这次验券已经登记在别的账单上');
    } else {
      await assertNotVerified(tx, input.platform, input.code);
    }
    const day = await businessDate(tx, deps, at);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO visit_group_buys (visit_id, platform, code, deal_name, face_cents, cover_ticket, line_ids, verification_id, client_key, business_date,
                                    created_by, created_at)
      VALUES (${visitId}, ${input.platform}, ${input.code}, ${dealName}, ${input.faceCents}, ${input.coverTicket}, ${lineIds}::bigint[],
              ${input.verificationId ?? null}, ${key}, ${day}, ${ctx.actor.id}, ${at})
      RETURNING id`;
    await saveKey(tx, key, 'group_buy_hold', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_group_buy_hold',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        holdId: row!.id,
        visitNo: visit.visitNo,
        tagCode,
        platform: input.platform,
        code: input.code,
        dealName,
        faceCents: input.faceCents,
        cover: groupBuyCoverText({ coverTicket: input.coverTicket, lineIds }),
        ...(input.verificationId ? { verificationId: input.verificationId } : {}),
      },
      ip: ctx.ip,
      businessDate: day,
    });
    return visitId;
  });
  return refId;
}

/** 撤掉一张（结账前）：返回这位客人的来访编号 */
export async function removeGroupBuyHold(deps: Deps, holdId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(RemoveInput, raw);
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM visit_group_buys WHERE id = ${holdId}`;
  if (!peek) throw notFound('这张团购券的登记不存在');
  const visitId = Number(peek.visitId);
  const requestHash = hashRequest({ op: 'group_buy_hold_remove', id: holdId, reason: input.reason });
  const { refId } = await runIdempotent(deps, { key: input.clientKey, opType: 'group_buy_hold_remove', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // 别家店的（来访对不上）在这里按不存在拒
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    const [h] = await tx<{ status: string; platform: CouponPlatform; code: string; faceCents: number; leaveCents: number | null }[]>`
      SELECT status, platform, code, face_cents, leave_cents FROM visit_group_buys WHERE id = ${holdId} FOR UPDATE`;
    if (h!.status !== 'active') throw conflict('GROUP_BUY_CLOSED', h!.status === 'used' ? '这张团购券已经结过账了，请刷新' : '这张团购券已经撤掉了，请刷新');
    // CX100：离场时抵过他自己付的，撤了那部分就没人付了；没抵过的（升级前离场的、负责人的）照旧能撤，不然用不上的券会让整团结不了账
    if (h!.leaveCents !== null && (await teamLeft(tx, visitId))) {
      throw conflict('TEAM_LEFT', `这位客人已先离场，团购券 尾号 ${h!.code.slice(-4)} 抵了他自己付的 ${formatYuan(Number(h!.leaveCents))}，等团队一起结账时用，不能撤掉`);
    }
    await tx`UPDATE visit_group_buys SET status = 'removed', removed_by = ${ctx.actor.id}, removed_at = ${at}, remove_reason = ${input.reason} WHERE id = ${holdId}`;
    await saveKey(tx, input.clientKey, 'group_buy_hold_remove', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_group_buy_hold_remove',
      targetType: 'visit',
      targetId: visitId,
      detail: { holdId, visitNo: visit.visitNo, tagCode: await tagCodeOf(tx, Number(visit.tagId)), platform: h!.platform, code: h!.code, faceCents: Number(h!.faceCents), reason: input.reason },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return visitId;
  });
  return refId;
}

/**
 * 结账（来访、账单已锁，门票已挂到账单）：登记着的团购券按此刻算好的抵扣写成团购券记录、记上抵的明细（门票是刚挂上的那一行），
 * 验过券的记上用掉，登记记成已结账。按「平台 + 券码」排序逐张加锁（与登记、手输团购券同一把）。返回 登记 → 团购券记录
 */
export async function settleGroupBuyHolds(
  tx: Tx,
  a: {
    items: {
      id: number;
      visitId: number;
      platform: CouponPlatform;
      code: string;
      dealName: string;
      faceCents: number;
      amount: number;
      coverTicket: boolean;
      lineIds: number[] | null;
      verificationId: number | null;
    }[];
    ticketLineOf: ReadonlyMap<number, number>;
    activeLineIds: ReadonlySet<number>;
    checkoutId: number;
    date: string;
    at: Date;
    staffId: number;
  },
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  const sorted = [...a.items].sort((x, y) => (x.platform === y.platform ? (x.code < y.code ? -1 : x.code > y.code ? 1 : 0) : x.platform < y.platform ? -1 : 1));
  for (const h of sorted) {
    await lockPlatformCode(tx, h.platform, h.code);
    const label = `${COUPON_PLATFORM_LABELS[h.platform]}券码 ${h.code}`;
    const [used] = await tx<{ checkoutNo: string }[]>`
      SELECT c.checkout_no FROM group_buy_coupons g JOIN checkouts c ON c.id = g.checkout_id
      WHERE g.platform = ${h.platform} AND g.code = ${h.code} AND g.status = 'active'`;
    if (used) throw conflict('COUPON_USED', `${label} 已在结账单 ${used.checkoutNo} 用过`);
    const dup = await redemptionOfCode(tx, h.platform, h.code);
    if (dup) throw conflict('COUPON_USED', `${label} 已经补登记过（${dup}）`);
    if (h.verificationId) await lockVerificationForUse(tx, h.verificationId, { platform: h.platform, code: h.code, amount: h.faceCents });
    else await assertNotVerified(tx, h.platform, h.code);
    const [cur] = await tx<{ status: string }[]>`SELECT status FROM visit_group_buys WHERE id = ${h.id} FOR UPDATE`;
    if (cur?.status !== 'active') throw conflict('GROUP_BUY_CHANGED', `${label} 的登记刚刚撤掉了，请刷新后重新核对`);
    const ticketLine = h.coverTicket ? a.ticketLineOf.get(h.visitId) : undefined;
    const bound = [...(ticketLine ? [ticketLine] : []), ...(h.lineIds ?? []).filter((id) => a.activeLineIds.has(id))];
    const [g] = await tx<{ id: number }[]>`
      INSERT INTO group_buy_coupons (platform, code, deal_name, amount, checkout_id, business_date, registered_by, registered_at, verification_id, bound_line_ids)
      VALUES (${h.platform}, ${h.code}, ${h.dealName}, ${h.amount}, ${a.checkoutId}, ${a.date}, ${a.staffId}, ${a.at}, ${h.verificationId},
              ${bound.length ? bound : null}::bigint[])
      RETURNING id`;
    if (h.verificationId) await tx`UPDATE platform_verifications SET group_buy_coupon_id = ${g!.id}, updated_at = now() WHERE id = ${h.verificationId}`;
    await tx`UPDATE visit_group_buys SET status = 'used', checkout_id = ${a.checkoutId}, group_buy_coupon_id = ${g!.id} WHERE id = ${h.id}`;
    out.set(h.id, Number(g!.id));
  }
  return out;
}

/** 反结账（同一个事务已打开 yuzu.reopen、来访已锁、团购券记录已作废）：这张结账单结掉的登记回到登记着，重新结账时再一起结 */
export async function reopenGroupBuyHolds(tx: Tx, checkoutId: number): Promise<void> {
  await tx`UPDATE visit_group_buys SET status = 'active', checkout_id = NULL, group_buy_coupon_id = NULL WHERE checkout_id = ${checkoutId} AND status = 'used'`;
}

/** 手输的团购券（没带登记编号）：登记在账单上的要照登记结，不能再手输（调用方已取「平台 + 券码」咨询锁） */
export async function assertNotHeld(tx: Tx, platform: CouponPlatform, code: string): Promise<void> {
  const [live] = await tx<{ tagCode: string }[]>`
    SELECT t.code AS tag_code FROM visit_group_buys h JOIN visits v ON v.id = h.visit_id JOIN hand_tags t ON t.id = v.tag_id
    WHERE h.platform = ${platform} AND h.code = ${code} AND h.status = 'active'`;
  if (live) throw conflict('COUPON_HELD', `${COUPON_PLATFORM_LABELS[platform]}券码 ${code} 已经登记在手牌 ${live.tagCode} 的账单上，结那张手牌时会一起结，不用再手输`);
}

/** 结账核对与结账共用：收款里的团购券与登记对得上（每张登记都带了、金额是此刻算的、用不上的拒绝） */
export function assertHoldPayments(
  items: { id: number; platform: string; code: string; amount: number; problem: string | null; tagCode: string }[],
  pays: { holdId?: number | undefined; platform: string; code: string; amount: number }[],
): void {
  const byHold = new Map(pays.filter((p) => p.holdId !== undefined).map((p) => [p.holdId!, p]));
  if (byHold.size !== pays.filter((p) => p.holdId !== undefined).length) throw unprocessable('GROUP_BUY_DUP', '同一张登记的团购券不能收两次');
  for (const h of items) {
    const label = `手牌 ${h.tagCode} 登记的团购券 尾号 ${h.code.slice(-4)}`;
    if (h.problem) throw conflict('GROUP_BUY_UNUSABLE', `${label}：${h.problem}`);
    const p = byHold.get(h.id);
    if (!p) throw conflict('GROUP_BUY_PENDING', `${label}没算进这次收款，请刷新后重新核对，或先撤掉它`);
    if (p.platform !== h.platform || p.code !== h.code) throw unprocessable('GROUP_BUY_CHANGED', `${label}与收款里的券码对不上，请刷新后重新核对`);
    if (p.amount !== h.amount) throw conflict('GROUP_BUY_CHANGED', `${label}此刻抵 ${formatYuan(h.amount)}（账单有变化），请刷新后重新核对`, { amount: h.amount });
    byHold.delete(h.id);
  }
  if (byHold.size) throw conflict('GROUP_BUY_CHANGED', '收款里有团购券的登记已经撤掉或不在这几张手牌上，请刷新后重新核对');
}

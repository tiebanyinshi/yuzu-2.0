// 收银台优惠权限重构（2026-12-27，docs/CASHIER_DISCOUNT_WCP.md，PENDING_DECISIONS WCP-D1–WCP-D7）：
// 每单（或合结全组、或餐饮桌台）统一人工优惠总额池计算（服务端唯一口径，与 @shared/line-discount 配合实现 R36）：
//   · 人工优惠合池 = 有效人工单项折/赠（bill_line_discounts，tier <> 'auto' 且非 room_fee_charges 过夜免房费）
//                  + 有效人工门票折/改价/赠（visit_ticket_adjustments，kind <> 'downgrade_tier'）
//                  + 有效整单调整 / 结账「优惠 / 免单」；
//   · 可人工优惠原价总额 baseCents = 有效消费明细原价 + 有效门票（含随票餐/娱）+ 有效房费（不含 service_fee / group_package / group_min）
//                                  - 系统自动折扣（tier = 'auto'）- 按摩达标过夜免房费 - 团队套餐抵扣 - 按摩礼遇 - 团员离场会员折
//                                  - 团购券已抵金额 - 已命中可同享会员折扣/店内券的项目原价；
//   · 全程纯只读查询，不加任何锁（调用方按 docs/LOCKING.md 顺序持锁后调用）。

import { businessDateOf } from '@shared/business-date';
import { applyGroupBuys } from '@shared/group-buy';
import { highestWcpTier, normalizeStoredDiscountTier, wcpDiscountTierOf, type ManualDiscountPool, type WcpDiscountTier } from '@shared/line-discount';
import type { Role } from '@shared/permissions';
import { ticketDiscountNow, type TicketDiscountMode } from '@shared/ticket-discount';
import type { Db } from '../../db';
import { currentStoreId } from '../../lib/store-context';
import { dealPlanOf, passAmountsOf } from '../group-deal';
import { cashierRoomFees, loadRoomCenterRules } from '../room-center-fees';
import { cashierStayDues } from '../rooms';
import { loadSettings } from '../settings';
import { tableChargesOf } from '../table-charges';
import { leaveDiscountsOf } from '../team-leave-discounts';
import { memberTicketExtensions } from '../ticket-extensions';
import { cashierUsageDues } from '../usages';
import { loadFrontdeskRules } from './common';
import { giftRoomOf, groupBuyHoldsOf, lineNetsOf } from './group-buy-holds';
import { giftCutOf, massageGiftOf } from './massage-gift';
import { loadTicketPick, pickVisitTicket } from './ticket-pick';

/** 组装每单统一人工优惠池结构（所有入口共用同一公式，保证预览、单项操作、门票打折、整单调整、结账口径一致） */
export function buildManualDiscountPool(a: {
  grossPreFeeWithoutDeal: number;
  autoOrWaiverLineDiscountCents: number;
  dealCoveredTotal: number;
  giftTotal: number;
  leaveTotal: number;
  groupBuyTotal: number;
  extraGroupBuyCents?: number;
  perkCoveredBaseCents?: number;
  lineUsedCents: number;
  ticketUsedCents: number;
  adjustmentUsedCents: number;
}): ManualDiscountPool {
  const excluded = a.autoOrWaiverLineDiscountCents + a.dealCoveredTotal + a.giftTotal + a.leaveTotal + a.groupBuyTotal + (a.extraGroupBuyCents ?? 0) + (a.perkCoveredBaseCents ?? 0);
  const baseCents = Math.max(0, a.grossPreFeeWithoutDeal - excluded);
  const usedCents = a.lineUsedCents + a.ticketUsedCents + a.adjustmentUsedCents;
  return {
    baseCents,
    usedCents,
    lineUsedCents: a.lineUsedCents,
    ticketUsedCents: a.ticketUsedCents,
    adjustmentUsedCents: a.adjustmentUsedCents,
    hasManualDiscount: usedCents > 0,
  };
}

export interface ManualLineDiscountsSummary {
  /** 人工单项打折 / 赠送合计（分，不含 tier='auto'，也不含 room_fee_charges 过夜免房费） */
  manualTotal: number;
  /** 系统自动折扣 + 按摩达标过夜免房费合计（分，从人工优惠基数中剔除且不占人工额度） */
  autoOrWaiverTotal: number;
  /** 每行人工单项折扣金额（分） */
  manualByLine: Map<number, number>;
  /** 各条有效人工单项折扣经办人/授权人当前的 WCP 层级（供退项缩水防套利复检） */
  manualAuthorizedTiers: WcpDiscountTier[];
}

/**
 * 区分这几张账单上有效的「人工单项打折/赠送」与「自动折扣 / 按摩达标过夜免房费」。
 * 过夜免房费（room-overnight.ts waiveRoomFeeLineTx）记在 room_fee_charges 对应行上，
 * 而手动单项打折被 line-discounts.ts 严格禁止打在 room_fee_charges 行上（ROOM_FEE_NO_DISCOUNT），两者天然互斥。
 */
export async function manualLineDiscountsOf(db: Db, billIds: readonly number[]): Promise<ManualLineDiscountsSummary> {
  if (billIds.length === 0) {
    return { manualTotal: 0, autoOrWaiverTotal: 0, manualByLine: new Map(), manualAuthorizedTiers: [] };
  }
  const rows = await db<
    {
      lineId: number;
      amount: number;
      tier: string;
      isRoomFeeWaiver: boolean;
      authRole: Role | null;
      authPosition: string | null;
    }[]
  >`
    SELECT d.line_id,
           (d.list_amount - d.final_amount)::bigint AS amount,
           d.tier,
           EXISTS (SELECT 1 FROM room_fee_charges rfc WHERE rfc.bill_line_id = d.line_id) AS is_room_fee_waiver,
           s.role AS auth_role,
           s.position AS auth_position
    FROM bill_line_discounts d
    JOIN bill_lines l ON l.id = d.line_id
    LEFT JOIN staff s ON s.id = coalesce(d.approved_by, d.staff_id)
    WHERE d.bill_id IN ${db([...billIds])} AND d.status = 'active' AND l.status = 'active'`;

  let manualTotal = 0;
  let autoOrWaiverTotal = 0;
  const manualByLine = new Map<number, number>();
  const manualAuthorizedTiers: WcpDiscountTier[] = [];
  for (const r of rows) {
    const amount = Number(r.amount);
    if (r.tier === 'auto' || r.isRoomFeeWaiver) {
      autoOrWaiverTotal += amount;
      continue;
    }
    manualTotal += amount;
    manualByLine.set(Number(r.lineId), amount);
    const resolved = r.authRole ? wcpDiscountTierOf({ role: r.authRole, position: r.authPosition }) : (normalizeStoredDiscountTier(r.tier) ?? 'staff');
    manualAuthorizedTiers.push(resolved);
  }
  return { manualTotal, autoOrWaiverTotal, manualByLine, manualAuthorizedTiers };
}

/** 查一组员工编号当前对应的 WCP 折扣层级（用于门票打折经办人/授权人层级复检） */
export async function staffWcpTiersOf(db: Db, staffIds: readonly number[]): Promise<Map<number, WcpDiscountTier>> {
  const unique = [...new Set(staffIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return new Map();
  const rows = await db<{ id: number; role: Role; position: string | null }[]>`
    SELECT id, role, position FROM staff WHERE id IN ${db(unique)}`;
  return new Map(rows.map((r) => [Number(r.id), wcpDiscountTierOf({ role: r.role, position: r.position })]));
}

/**
 * 已命中的可同享会员折扣 / 可同享店内券所覆盖的账单明细原价合计（分）：
 * 从人工优惠基数 baseCents 与整单打折基数 discountBase 中刨除，防折上折与放大人工额度。
 */
export async function perkCoveredBaseCentsOf(db: Db, billIds: readonly number[], lineIds: readonly number[]): Promise<number> {
  const uniqueLines = [...new Set(lineIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (billIds.length === 0 || uniqueLines.length === 0) return 0;
  const [row] = await db<{ total: number }[]>`
    SELECT coalesce(sum(l.amount), 0)::bigint AS total
    FROM bill_lines l
    WHERE l.bill_id IN ${db([...billIds])} AND l.status = 'active' AND l.id IN ${db(uniqueLines)}`;
  return Number(row?.total ?? 0);
}

export interface VisitPoolOptions {
  /** 排除某一行上已有的手工单项折扣（算「把这一行改成新折扣后」的累计人工优惠） */
  excludeLineId?: number;
  /** 排除某张来访上已有的手工门票折扣（算「把这张门票改成新折扣后」的累计人工优惠） */
  excludeTicketVisitId?: number;
  /** 是否把当前与这几张手牌有交叉的有效整单调整算进 usedCents（默认 true；签发 checkout_discount 时传 false） */
  includeBillAdjustments?: boolean;
  /** 按摩礼遇开关（默认 true） */
  massageGift?: boolean;
  /** 一步退房/结束使用要挂的房费合计（分，默认 0；与自动核算的待挂房费相加） */
  extraRoomFeesCents?: number;
  /** 是否自动把「新房费计价」开启时可一步「退房并结账 / 结束并结账」的待挂房费算进基数（默认 true，与 checkout-preview.ts / checkout.ts 同口径） */
  includePendingRoomCheckout?: boolean;
  /** 可同享券/会员折扣已命中的项目原价合计（分，默认 0） */
  perkCoveredBaseCents?: number;
  /** 未预先登记的手工团购券收款合计（分，默认 0） */
  extraGroupBuyCents?: number;
}

export interface VisitDiscountPoolResult {
  pool: ManualDiscountPool;
  /** 当前有效人工单项折/门票折的经办人或授权人中最高 WCP 层级 */
  highestAuthorizedTier: WcpDiscountTier;
  visitsFound: number;
  openCount: number;
  /** 各在店手牌此刻的门票摘要（供 ticket_line_discount 授权复用，避免重复查库与循环引用） */
  tickets: Map<number, { tagCode: string; name: string; amount: number; dealCovered: boolean } | null>;
}

interface PoolVisitRow {
  id: number;
  billId: number;
  tagCode: string;
  memberId: number | null;
  status: string;
  checkedInAt: string;
  ticketTypeId: number | null;
  ticketName: string | null;
  price12h: number | null;
  price24h: number | null;
  ticketEndAt: string | null;
  ticketSegmentsDelta: number;
  windowStart: number | null;
  windowEnd: number | null;
  linesGross: number;
}

/**
 * 计算单张手牌或合并结账一组手牌的统一人工优惠总额池（纯只读）。
 * 用于：getVisit、line-discounts、ticket-line-discount、bill-adjustments、grants（line_discount / ticket_line_discount / checkout_discount）。
 */
export async function computeVisitDiscountPool(db: Db, timezone: string, visitIds: readonly number[], at: Date, opts: VisitPoolOptions = {}): Promise<VisitDiscountPoolResult> {
  const ids = [...new Set(visitIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
  if (ids.length === 0) {
    return {
      pool: { baseCents: 0, usedCents: 0, lineUsedCents: 0, ticketUsedCents: 0, adjustmentUsedCents: 0, hasManualDiscount: false },
      highestAuthorizedTier: 'staff',
      visitsFound: 0,
      openCount: 0,
      tickets: new Map(),
    };
  }
  const rows = await db<PoolVisitRow[]>`
    SELECT v.id, v.bill_id, t.code AS tag_code, v.member_id, v.status, v.checked_in_at,
           v.ticket_type_id, tt.name AS ticket_name, v.ticket_price_12h AS price12h, v.ticket_price_24h AS price24h,
           v.ticket_end_at, v.ticket_segments_delta, tt.window_start, tt.window_end,
           coalesce((
             SELECT sum(l.amount) FROM bill_lines l
             WHERE l.bill_id = v.bill_id AND l.status = 'active'
               AND (l.charge_kind IS NULL OR l.charge_kind NOT IN ('service_fee', 'group_package', 'group_min'))
           ), 0)::bigint AS lines_gross
    FROM visits v
    JOIN hand_tags t ON t.id = v.tag_id
    LEFT JOIN ticket_types tt ON tt.id = v.ticket_type_id
    WHERE v.id IN ${db(ids)} AND v.store_id = ${currentStoreId()}
    ORDER BY v.id`;
  const openRows = rows.filter((r) => r.status === 'open');
  if (openRows.length === 0) {
    return {
      pool: { baseCents: 0, usedCents: 0, lineUsedCents: 0, ticketUsedCents: 0, adjustmentUsedCents: 0, hasManualDiscount: false },
      highestAuthorizedTier: 'staff',
      visitsFound: rows.length,
      openCount: 0,
      tickets: new Map(),
    };
  }
  const openIds = openRows.map((r) => Number(r.id));
  const billIds = openRows.map((r) => Number(r.billId));
  const rules = await loadFrontdeskRules(db);
  const settings = await loadSettings(db);
  const date = businessDateOf(at, timezone, settings.businessDayStartHour);
  const extensions = await memberTicketExtensions(
    db,
    openRows.map((r) => r.memberId),
    date,
  );
  const pickCtx = await loadTicketPick(db, openIds, timezone);
  const roomFees = await cashierRoomFees(db, openIds, at);
  const lineDisc = await manualLineDiscountsOf(db, billIds);

  const ticketAdjRows = await db<
    {
      visitId: number;
      discountMode: TicketDiscountMode;
      rateBp: number | null;
      listAmountCents: number;
      discountAmountCents: number;
      tier: string;
      authRole: Role | null;
      authPosition: string | null;
    }[]
  >`
    SELECT a.visit_id, a.discount_mode, a.rate_bp, a.list_amount_cents, a.discount_amount_cents, a.tier,
           s.role AS auth_role, s.position AS auth_position
    FROM visit_ticket_adjustments a
    LEFT JOIN staff s ON s.id = coalesce(a.approved_by, a.operator_id)
    WHERE a.visit_id IN ${db(openIds)} AND a.kind <> 'downgrade_tier' AND a.status = 'active'`;
  const ticketAdjByVisit = new Map(ticketAdjRows.map((r) => [Number(r.visitId), r]));

  const visitsPriced = openRows.map((r) => {
    const visitId = Number(r.id);
    const billId = Number(r.billId);
    const ext = r.memberId ? (extensions.get(Number(r.memberId)) ?? null) : null;
    const graceMinutes = rules.overtimeGraceMinutes + (ext?.minutes ?? 0);
    const endAt = r.ticketEndAt ? new Date(r.ticketEndAt) : at;
    const pick = pickVisitTicket(pickCtx, r, endAt, graceMinutes);
    const feeAmount = roomFees.filter((f) => f.visitId === visitId).reduce((n, f) => n + f.quote.amount, 0);
    const adj = ticketAdjByVisit.get(visitId) ?? null;
    let ticketDiscountCents = 0;
    let ticketAuthorizedTier: WcpDiscountTier | null = null;
    if (pick && pick.ticketAmount > 0 && adj) {
      const rate = adj.rateBp === null ? null : Math.round(Number(adj.rateBp) / 100);
      const fixedAmount = adj.discountMode === 'fixed' ? Number(adj.listAmountCents) - Number(adj.discountAmountCents) : null;
      const now = ticketDiscountNow({ mode: adj.discountMode, rate, listAmount: Number(adj.listAmountCents), fixedAmount }, pick.ticketAmount);
      ticketDiscountCents = now.discount;
      if (now.discount > 0) {
        ticketAuthorizedTier = adj.authRole ? wcpDiscountTierOf({ role: adj.authRole, position: adj.authPosition }) : (normalizeStoredDiscountTier(adj.tier) ?? 'staff');
      }
    }
    return {
      visitId,
      billId,
      tagCode: r.tagCode,
      memberId: r.memberId,
      linesGross: Number(r.linesGross),
      pick,
      feeAmount,
      hasTicketDiscount: !!adj,
      ticketDiscountCents,
      ticketAuthorizedTier,
    };
  });

  const dealPlan = await dealPlanOf(
    db,
    visitsPriced.map((v) => ({
      visitId: v.visitId,
      billId: v.billId,
      tagCode: v.tagCode,
      ticket: v.pick
        ? {
            typeId: v.pick.typeId,
            name: v.pick.name,
            amount: v.pick.ticketAmount,
            discounted: v.hasTicketDiscount,
            passes: passAmountsOf(v.pick.cards),
            leisure: v.pick.leisureAmount,
          }
        : null,
    })),
  );
  let dealCoveredTotal = 0;
  for (const v of visitsPriced) {
    const d = dealPlan.visits.get(v.visitId);
    if (d) dealCoveredTotal += d.coveredTotal;
  }

  const holds = await groupBuyHoldsOf(db, openIds);
  const lineNet = await lineNetsOf(
    db,
    billIds,
    holds.flatMap((h) => h.lineIds ?? []),
  );
  const ticketTaken = (v: (typeof visitsPriced)[number]) =>
    v.hasTicketDiscount || (dealPlan.visits.get(v.visitId)?.ticketCovered ?? 0) > 0 || holds.some((h) => h.coverTicket && h.visitId === v.visitId);
  const leave = await leaveDiscountsOf(
    db,
    visitsPriced.map((v) => ({ visitId: v.visitId, ticket: ticketTaken(v) ? 0 : (v.pick?.ticketAmount ?? 0), dealLines: dealPlan.visits.get(v.visitId)?.lineCovered })),
  );
  const gift = await massageGiftOf(
    db,
    rules.massageGift,
    visitsPriced.map((v) => ({
      visitId: v.visitId,
      billId: v.billId,
      tagCode: v.tagCode,
      member: v.memberId !== null,
      cards: v.pick?.cards ?? null,
      ticketExcluded: v.hasTicketDiscount || (dealPlan.visits.get(v.visitId)?.ticketCovered ?? 0) > 0 || leave.tickets.has(v.visitId),
      dealCovered: dealPlan.visits.get(v.visitId)?.lineCovered,
      room: giftRoomOf(holds, v.visitId, v.pick?.ticketAmount ?? 0, lineNet),
    })),
    { holdLineIds: new Set(holds.flatMap((h) => h.lineIds ?? [])), off: opts.massageGift === false },
  );

  // 5e-4a（JG45）：门店打开「新房费计价」以后，收银台一步「退房并结账」（无押金入住单）与「结束并结账」（价格表轰趴/棋牌等）
  // 要补挂的房费与 checkout-preview.ts / checkout.ts 同口径计入可人工优惠原价总额（但按 JG52 不进团购券抵扣上限）
  let pendingRoomCheckoutCents = opts.extraRoomFeesCents ?? 0;
  if (opts.includePendingRoomCheckout !== false && (await loadRoomCenterRules(db)).newRoomFee.enabled) {
    const stayDues = await cashierStayDues(db, { config: { timezone } }, openIds, at);
    const oneStepStayCents = stayDues.filter((d) => d.depositBalance === 0).reduce((n, d) => n + d.dueAmount, 0);
    const usageDues = await cashierUsageDues(db, openIds, at);
    const usageCents = usageDues.reduce((n, d) => n + d.amount, 0);
    pendingRoomCheckoutCents += oneStepStayCents + usageCents;
  }

  const grossPreFeeWithoutDeal = visitsPriced.reduce((s, v) => s + v.linesGross + (v.pick?.amount ?? 0) + v.feeAmount, 0) + pendingRoomCheckoutCents;
  const ticketUsedCentsAll = visitsPriced.reduce((s, v) => s + v.ticketDiscountCents, 0);
  const ticketNet = new Map(visitsPriced.map((v) => [v.visitId, v.pick ? v.pick.ticketAmount - v.ticketDiscountCents - giftCutOf(gift, v.visitId) : 0]));
  const dueForGroupBuys = grossPreFeeWithoutDeal - pendingRoomCheckoutCents - lineDisc.manualTotal - lineDisc.autoOrWaiverTotal - ticketUsedCentsAll - dealCoveredTotal - gift.plan.total - leave.total;
  const groupBuys = applyGroupBuys(holds, { lineNet, ticketNet, due: Math.max(0, dueForGroupBuys) });

  let adjustmentUsedCents = 0;
  if (opts.includeBillAdjustments !== false) {
    const [adjRow] = await db<{ total: number }[]>`
      SELECT coalesce(sum(amount_cents), 0)::bigint AS total
      FROM visit_bill_adjustments
      WHERE status = 'active' AND visit_ids && ${openIds}::bigint[]`;
    adjustmentUsedCents = Number(adjRow?.total ?? 0);
  }

  const lineUsedCents = lineDisc.manualTotal - (opts.excludeLineId ? (lineDisc.manualByLine.get(opts.excludeLineId) ?? 0) : 0);
  const ticketUsedCents = visitsPriced.reduce((s, v) => s + (v.visitId === opts.excludeTicketVisitId ? 0 : v.ticketDiscountCents), 0);

  const pool = buildManualDiscountPool({
    grossPreFeeWithoutDeal,
    autoOrWaiverLineDiscountCents: lineDisc.autoOrWaiverTotal,
    dealCoveredTotal,
    giftTotal: gift.plan.total,
    leaveTotal: leave.total,
    groupBuyTotal: groupBuys.total,
    extraGroupBuyCents: opts.extraGroupBuyCents ?? 0,
    perkCoveredBaseCents: opts.perkCoveredBaseCents ?? 0,
    lineUsedCents,
    ticketUsedCents,
    adjustmentUsedCents,
  });

  const tiers: WcpDiscountTier[] = [...lineDisc.manualAuthorizedTiers];
  const tickets = new Map<number, { tagCode: string; name: string; amount: number; dealCovered: boolean } | null>();
  for (const v of visitsPriced) {
    if (v.ticketAuthorizedTier) tiers.push(v.ticketAuthorizedTier);
    const dealCovered = (dealPlan.visits.get(v.visitId)?.ticketCovered ?? 0) > 0;
    tickets.set(v.visitId, v.pick ? { tagCode: v.tagCode, name: v.pick.name, amount: v.pick.ticketAmount, dealCovered } : null);
  }
  return {
    pool,
    highestAuthorizedTier: highestWcpTier(tiers),
    visitsFound: rows.length,
    openCount: openRows.length,
    tickets,
  };
}

/**
 * 餐饮桌台结账的可人工优惠原价总额池（纯只读）：
 * 包含各桌有效菜品原价 + 房费 + 低消补足（不含服务费），扣掉系统自动折扣、团购券与可同享店内券覆盖的原价。
 */
export async function computeTableDiscountPool(
  db: Db,
  timezone: string,
  sessionIds: readonly number[],
  opts: { perkCoveredBaseCents?: number; extraGroupBuyCents?: number } = {},
): Promise<{ pool: ManualDiscountPool; sessionsFound: number; openCount: number }> {
  const ids = [...new Set(sessionIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
  if (ids.length === 0) {
    return {
      pool: { baseCents: 0, usedCents: 0, lineUsedCents: 0, ticketUsedCents: 0, adjustmentUsedCents: 0, hasManualDiscount: false },
      sessionsFound: 0,
      openCount: 0,
    };
  }
  const rows = await db<{ id: number; billId: number; status: string }[]>`
    SELECT id, bill_id, status FROM table_sessions WHERE id IN ${db(ids)} AND store_id = ${currentStoreId()} ORDER BY id`;
  const openRows = rows.filter((r) => r.status === 'open');
  if (openRows.length === 0) {
    return {
      pool: { baseCents: 0, usedCents: 0, lineUsedCents: 0, ticketUsedCents: 0, adjustmentUsedCents: 0, hasManualDiscount: false },
      sessionsFound: rows.length,
      openCount: 0,
    };
  }
  const openIds = openRows.map((r) => Number(r.id));
  const billIds = openRows.map((r) => Number(r.billId));
  const charges = await tableChargesOf(db, openIds, timezone);
  const lineDisc = await manualLineDiscountsOf(db, billIds);
  let grossPreFee = 0;
  for (const id of openIds) {
    const c = charges.get(id);
    if (c) grossPreFee += c.subtotal + c.roomFee + c.shortfall;
  }
  const pool = buildManualDiscountPool({
    grossPreFeeWithoutDeal: grossPreFee,
    autoOrWaiverLineDiscountCents: lineDisc.autoOrWaiverTotal,
    dealCoveredTotal: 0,
    giftTotal: 0,
    leaveTotal: 0,
    groupBuyTotal: 0,
    extraGroupBuyCents: opts.extraGroupBuyCents ?? 0,
    perkCoveredBaseCents: opts.perkCoveredBaseCents ?? 0,
    lineUsedCents: lineDisc.manualTotal,
    ticketUsedCents: 0,
    adjustmentUsedCents: 0,
  });
  return { pool, sessionsFound: rows.length, openCount: openRows.length };
}

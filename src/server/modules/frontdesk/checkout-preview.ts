// 结账前核对（从 checkout.ts 拆出，收银台抢救 2026-12-05）：按此刻算每张手牌的门票、明细、优惠、押金、会员权益；结账在同一事务里再算一遍。

import type { CheckoutPreview, RoomFeeOvernight } from '@shared/checkout';
import { massageGiftNote } from '@shared/cashier-gifts';
import { applyGroupBuys } from '@shared/group-buy';
import { spendRuleOf } from '@shared/spend-quota';
import type { TicketDiscountView } from '@shared/ticket-discount';
import type { Db, Tx } from '../../db';
import type { Deps } from '../../lib/context';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { expireMemberBonus } from '../bonus';
import { openSessionsOf } from '../clockroom';
import { countCardOptions } from '../count-cards';
import { couponLines, couponMomentOf, memberCouponOptions, withTicketLines } from '../coupon-checkout';
import { unservedDishesOf } from '../dining';
import { dealAmountsOf, dealGroupViews, dealPlanOf, passAmountsOf } from '../group-deal';
import { memberDiscountPreview } from '../member-discounts';
import { otaPrepaidHints } from '../ota';
import { cashierRoomFees, loadStoredRoomCenterRules } from '../room-center-fees';
import { cashierStayDues } from '../rooms';
import { roomOvernightOf, staleOvernightWaives } from '../room-overnight';
import { loadSettings } from '../settings';
import { withSpendQuota } from '../spend-quota';
import { openTableBillsOf } from '../table-tag-bills';
import { leaveDiscountsOf } from '../team-leave-discounts';
import { previewLots } from '../wallet-lots';
import { memberTicketExtensions } from '../ticket-extensions';
import { cashierUsageDues, openUsagesOf } from '../usages';
import { assertNotReused } from './backfill';
import { activeAdjustmentsOf } from './bill-adjustments';
import { lessLeaveDiscounts, roundOffPlanOf, serviceFeePlanOf } from './checkout-charges';
import { businessDate, loadFrontdeskRules } from './common';
import { assertVisitNotClosedBy } from './who-did';
import { buildManualDiscountPool, manualLineDiscountsOf } from './discount-pool';
import { giftRoomOf, groupBuyHoldsOf, lineNetsOf } from './group-buy-holds';
import { lineDiscountsOf } from './line-discount-read';
import { giftCutOf, massageGiftOf } from './massage-gift';
import { depositsOf } from './tag-deposit-read';
import { ticketDiscountsOf, ticketDiscountView } from './ticket-line-discount';
import { loadTicketPick, pickVisitTicket, pickViewOf } from './ticket-pick';

// ───────────────────────── 结账前核对 ─────────────────────────

export interface VisitRow {
  id: number;
  visitNo: string;
  billId: number;
  billNo: string;
  billStatus: string;
  tagCode: string;
  zone: CheckoutPreview['visits'][number]['zone'];
  memberId: number | null;
  memberName: string | null;
  guestLabel: string;
  checkedInAt: string;
  groupId: number | null;
  status: string;
  linesAmount: number;
  ticketTypeId: number | null;
  ticketName: string | null;
  price12h: number | null;
  price24h: number | null;
  /** 反结账后重结：门票计到第一次结账的时刻 */
  ticketEndAt: string | null;
  /** 门票一键降档（8.3.31 I16）：降了几档 */
  ticketSegmentsDelta: number;
  /** 时段票（1205-00 夜间票）的起止，按票种现在的设置；不是时段票为 null */
  windowStart: number | null;
  windowEnd: number | null;
}

export async function loadVisitRows(db: Db, ids: number[]): Promise<VisitRow[]> {
  return db<VisitRow[]>`
    SELECT v.id, v.visit_no, v.bill_id, b.bill_no, b.status AS bill_status, t.code AS tag_code, v.zone, v.member_id,
           m.name AS member_name, v.guest_label, v.checked_in_at, v.group_id, v.status, b.amount_cents AS lines_amount,
           v.ticket_type_id, tt.name AS ticket_name, v.ticket_price_12h AS price12h, v.ticket_price_24h AS price24h, v.ticket_end_at,
           v.ticket_segments_delta, tt.window_start, tt.window_end
    FROM visits v JOIN bills b ON b.id = v.bill_id JOIN hand_tags t ON t.id = v.tag_id
    LEFT JOIN members m ON m.id = v.member_id LEFT JOIN ticket_types tt ON tt.id = v.ticket_type_id
    WHERE v.id IN ${db(ids)} AND v.store_id = ${currentStoreId()} ORDER BY t.code`;
}

/**
 * 结账前核对：所选手牌的已挂明细与按此刻计算的门票（只读）。
 * inTx：在调用方的事务里算（8.3.28 Codex 审查 a0def7b P1：锁牌外出不收钱时，锁住来访以后用同一个事务重算此刻应收，
 * 押金退了、单项打折撤了、门票跳了档都算进去）；这时不作废到期赠金（那要另开事务，余额与应收无关）
 */
export async function previewCheckout(
  deps: Deps,
  visitIds: number[],
  at = new Date(),
  inTx?: Tx,
  /** roomCheckout（5e-4a，JG45）：收银台结账核对——还住着客房的按「退房并结账」算进要补的房费（买单不离场、团员离场不带） */
  opts: { massageGift?: boolean; roomCheckout?: boolean } = {},
): Promise<CheckoutPreview> {
  const ids = [...new Set(visitIds)];
  if (ids.length === 0) throw badRequest('请选择要结账的手牌');
  // 会员到期的赠金先作废，员工核对的余额与入账时一致；只筛选真有到期未作废赠金的会员，避免大团里为无过期赠金的会员空跑循环查询
  if (!inTx) {
    const memberIds = await deps.sql<{ memberId: number }[]>`
      SELECT DISTINCT v.member_id FROM visits v JOIN bonus_lots b ON b.member_id = v.member_id
      WHERE v.id IN ${deps.sql(ids)} AND v.member_id IS NOT NULL AND b.remaining > 0 AND b.expires_at <= ${at}`;
    for (const m of memberIds) await expireMemberBonus(deps, Number(m.memberId), at);
  }
  const run = async (tx: Tx): Promise<CheckoutPreview> => {
    const rules = await loadFrontdeskRules(tx);
    const rows = await loadVisitRows(tx, ids);
    if (rows.length !== ids.length) throw notFound('有手牌的来访记录不存在，请刷新后重试');
    const closed = rows.find((v) => v.status !== 'open');
    if (closed) {
      await assertVisitNotClosedBy(tx, closed, { at: new Date(), timeZone: deps.config.timezone }, '请刷新后重新选择'); // 防并发 BK15
      throw conflict('VISIT_CLOSED', `手牌 ${closed.tagCode} 已不在店，请刷新后重新选择`);
    }
    // 补录接待的客人：手牌之后又发给了别人时，先提示按纸质单补录结账时间（与结账时同一核对）
    await assertNotReused(tx, at, ids, deps.config.timezone);
    const lines = await tx<{ id: number; billId: number; name: string; quantity: number; amount: number }[]>`
      SELECT id, bill_id, name, quantity, amount FROM bill_lines
      WHERE status = 'active' AND bill_id IN ${tx(rows.map((r) => r.billId))} ORDER BY id`;
    const date = await businessDate(tx, deps, at);
    const memberRows = rows.some((r) => r.memberId)
      ? await tx<Omit<CheckoutPreview['members'][number], 'spendQuota'>[]>`
          SELECT id, name, member_no, status, principal_balance, bonus_balance FROM members
          WHERE id IN ${tx(rows.flatMap((r) => (r.memberId ? [r.memberId] : [])))} ORDER BY id`
      : [];
    // 充值当日的储值额度（8.0.4 需求表 04）：选储值支付时页面显示剩余额度、超了先拦。
    // 押着的储值押金结账时先退回原卡（撤销那笔消费）再扣：额度也按退回以后的算（8.2.5，Codex 审查）。
    // 团员离场时刷会员卡付的（carried，CX103）不退、直接转到结账单：余额、额度、各批都不加回来
    // 没有会员时不核算储值额度和充值批次。所有来访的押金仍由后面的 depositsOf 单独查全。
    const reversing =
      memberRows.length === 0
        ? []
        : (
            await tx<{ consumptionId: number }[]>`
        SELECT consumption_id FROM tag_deposits WHERE visit_id IN ${tx(ids)} AND status = 'held' AND consumption_id IS NOT NULL AND NOT carried`
          ).map((r) => Number(r.consumptionId));
    const members: CheckoutPreview['members'] = memberRows.length === 0 ? [] : await withSpendQuota(tx, memberRows, date, spendRuleOf(await loadSettings(tx)), reversing);
    // 按每笔充值分批的会员：带上各批余额，押着的储值押金按退回原卡以后的给；没启用时不带
    for (const m of members) {
      const lots = await previewLots(tx, deps.config.timezone, m.id, new Date(), reversing);
      if (lots) m.lots = lots;
    }
    // 浴票延迟（v0.7.25 续）：会员的门票在跳档宽限之上多给几分钟（按此刻推算的档阶，与结账时同一算法）
    const extensions = await memberTicketExtensions(
      tx,
      rows.map((r) => r.memberId),
      date,
    );
    // 房费（福田店：只在收银台收）：与结账时同一个算法，按此刻算
    const roomFees = await cashierRoomFees(tx, ids, at);
    // 5e-4a（JG45）：收银台「退房并结账」——门店打开「新房费计价」以后，还住着客房的按此刻退房要补的房费算（与前台退房、结账入账同一个算法）
    const newRoomFee = opts.roomCheckout ? (await loadStoredRoomCenterRules(tx)).newRoomFee.enabled : false;
    const stayDues = newRoomFee ? await cashierStayDues(tx, deps, ids, at) : [];
    const oneStep = stayDues.filter((d) => d.depositBalance === 0);
    // 5e-4a：按价格表开的轰趴房「结束并结账」——结束要收的房费（与「结束使用」同一个算法）算进付费那位的应收
    const usageDues = newRoomFee ? await cashierUsageDues(tx, ids, at) : [];
    // 店主 2026-12-15 需求 2：每笔房费（还没记上的、已经记在账单上的房费那一行）带上这间房客人的按摩合计与今日过夜标准，到了收银台可以免
    const feeLines = await tx<{ lineId: number; registrationId: number; spaceId: number }[]>`
      SELECT c.bill_line_id AS line_id, c.registration_id, r.space_id FROM room_fee_charges c JOIN room_registrations r ON r.id = c.registration_id
      WHERE c.bill_line_id IN ${tx(lines.length ? lines.map((l) => Number(l.id)) : [0])}`;
    const overnightOf = new Map<number, RoomFeeOvernight>();
    if (roomFees.length || feeLines.length) {
      const standard = (await loadStoredRoomCenterRules(tx)).overnightStandard;
      for (const f of [...roomFees.map((x) => ({ registrationId: x.registrationId, spaceId: x.spaceId })), ...feeLines]) {
        const id = Number(f.registrationId);
        if (!overnightOf.has(id)) overnightOf.set(id, { registrationId: id, overnight: await roomOvernightOf(tx, Number(f.spaceId), [id], standard) });
      }
    }
    const feeLineOf = new Map(feeLines.map((f) => [Number(f.lineId), overnightOf.get(Number(f.registrationId))!]));
    // 单项打折（8.2.1）：每张账单折掉多少；押着的手牌押金（结账时一起退，储值扣的退回原卡——余额按退回以后的给）
    const lineDiscounts = await lineDiscountsOf(
      tx,
      rows.map((r) => Number(r.billId)),
    );
    // 免过的房费（已达过夜标准）此刻按摩又不够了的：与结账同一个核对，页面在收钱之前就写出来
    const overnightStale = feeLines.some((f) => lineDiscounts.lineIds.has(Number(f.lineId)))
      ? await staleOvernightWaives(
          tx,
          rows.map((r) => Number(r.billId)),
        )
      : [];
    const deposits = await depositsOf(tx, ids, true);
    // 1206-06 / 07 / 08：门票按实际定票种（与结账同一个算法、同一份数据）
    const pickCtx = await loadTicketPick(tx, ids, deps.config.timezone);
    const memberById = new Map(members.map((m) => [m.id, m]));
    for (const d of deposits) {
      const m = d.memberId === null ? undefined : memberById.get(d.memberId);
      if (m && d.split && !d.carried) {
        m.principalBalance += d.split.principal;
        m.bonusBalance += d.split.bonus;
      }
    }
    const linesByBill = new Map<number, (typeof lines)[number][]>();
    for (const l of lines) {
      const list = linesByBill.get(l.billId);
      if (list) list.push(l);
      else linesByBill.set(l.billId, [l]);
    }
    const roomFeesByVisit = new Map<number, typeof roomFees>();
    for (const f of roomFees) {
      const list = roomFeesByVisit.get(f.visitId);
      if (list) list.push(f);
      else roomFeesByVisit.set(f.visitId, [f]);
    }
    const oneStepByVisit = new Map<number, typeof oneStep>();
    for (const d of oneStep) {
      const list = oneStepByVisit.get(d.visitId);
      if (list) list.push(d);
      else oneStepByVisit.set(d.visitId, [d]);
    }
    const usageDuesByVisit = new Map<number, typeof usageDues>();
    for (const d of usageDues) {
      const list = usageDuesByVisit.get(d.visitId);
      if (list) list.push(d);
      else usageDuesByVisit.set(d.visitId, [d]);
    }
    const visits = rows.map((r) => {
      const extension = r.memberId ? (extensions.get(Number(r.memberId)) ?? null) : null;
      const graceMinutes = rules.overtimeGraceMinutes + (extension?.minutes ?? 0);
      const vid = Number(r.id);
      const fees = roomFeesByVisit.get(vid) ?? [];
      const stayFees = (oneStepByVisit.get(vid) ?? []).map((d) => ({ stayId: d.stayId, stayNo: d.stayNo, roomNo: d.roomNo, amount: d.dueAmount }));
      const usageFees = (usageDuesByVisit.get(vid) ?? []).map((d) => ({ usageId: d.usageId, usageNo: d.usageNo, spaceCode: d.spaceCode, amount: d.amount }));
      const feeAmount = fees.reduce((n, f) => n + f.quote.amount, 0) + stayFees.reduce((n, f) => n + f.amount, 0) + usageFees.reduce((n, f) => n + f.amount, 0);
      const t = pickVisitTicket(pickCtx, r, ticketEnd(r, at), graceMinutes);
      return {
        visitId: r.id,
        visitNo: r.visitNo,
        billId: r.billId,
        tagCode: r.tagCode,
        zone: r.zone,
        memberId: r.memberId,
        memberName: r.memberName,
        guestLabel: r.guestLabel,
        checkedInAt: r.checkedInAt,
        groupId: r.groupId,
        linesAmount: r.linesAmount,
        lines: (linesByBill.get(r.billId) ?? []).map(({ billId: _b, ...l }) => {
          const roomFee = feeLineOf.get(Number(l.id));
          return { ...l, discount: lineDiscounts.byLine.get(Number(l.id)) ?? 0, discountRule: lineDiscounts.ruleByLine.get(Number(l.id)) ?? null, ...(roomFee ? { roomFee } : {}) };
        }),
        ticket: t
          ? {
              typeId: t.typeId,
              name: t.name,
              segments: t.segments,
              tierLabel: t.tierLabel,
              amount: t.ticketAmount,
              stayMinutes: t.stayMinutes,
              nextJumpAt: t.nextJumpAt,
              nextAmount: t.nextTicketAmount,
              endAt: r.ticketEndAt ? new Date(r.ticketEndAt).toISOString() : null,
              segmentsDelta: t.segmentsDelta,
              rawSegments: t.rawSegments,
              discount: null as TicketDiscountView | null,
              pick: pickViewOf(pickCtx, r, t, ticketEnd(r, at), graceMinutes),
              gift: null as { amount: number; note: string } | null,
              leaveCut: null as { amount: number; note: string } | null,
            }
          : null,
        graceMinutes,
        extension,
        needsTicket: r.ticketTypeId === null,
        roomFees: fees.map((f) => ({ room: f.label, chargedMinutes: f.quote.chargedMinutes, amount: f.quote.amount, ...overnightOf.get(f.registrationId)! })),
        ...(newRoomFee ? { stayFees, usageFees } : {}),
        lineDiscount: lineDiscounts.byBill.get(Number(r.billId)) ?? 0,
        // 随票餐费（1206-07）结账时另记一行，算进这位客人的应收
        amount: r.linesAmount + (t?.amount ?? 0) + feeAmount,
      };
    });
    // 门票打折（8.3.32 I16）：按此刻的门票算，算进这位客人的单项打折（失效的改价按不打折算，页面提醒、结账时拒绝）
    const ticketDiscounts = await ticketDiscountsOf(tx, ids);
    let ticketDiscountTotal = 0;
    for (const v of visits) {
      const row = ticketDiscounts.get(Number(v.visitId));
      if (!v.ticket || !row) continue;
      v.ticket.discount = ticketDiscountView(row, v.ticket.amount);
      v.lineDiscount += v.ticket.discount.discount;
      ticketDiscountTotal += v.ticket.discount.discount;
    }
    // 团队套餐（店主 2026-12-11 TD7–TD10，group-deal.ts，与结账同一个算法）：套餐团每张牌收 1 份成交价、套餐内的抵掉（算进这位客人的应收与
    // 单项打折）；主手牌在这次里的收保底差额。不能结的原因（主手牌不在这次里、套餐内的打过折或登了团购券）给页面，结账时整笔拒绝
    const dealPlan = await dealPlanOf(
      tx,
      visits.map((v) => ({
        visitId: Number(v.visitId),
        billId: Number(v.billId),
        tagCode: v.tagCode,
        ticket: v.ticket
          ? {
              typeId: v.ticket.typeId,
              name: v.ticket.name,
              amount: v.ticket.amount,
              discounted: !!v.ticket.discount,
              passes: passAmountsOf(v.ticket.pick?.cards),
              leisure: v.ticket.pick?.leisureAmount ?? 0,
            }
          : null,
      })),
    );
    let dealCoveredTotal = 0;
    let dealAddTotal = 0;
    const visitsOut = visits.map((v) => {
      const d = dealPlan.visits.get(Number(v.visitId));
      if (!d) return { ...v, deal: null };
      const { add, covered } = dealAmountsOf(dealPlan, Number(v.visitId));
      dealCoveredTotal += covered;
      dealAddTotal += add;
      return {
        ...v,
        amount: v.amount + add,
        lineDiscount: v.lineDiscount + covered,
        lines: v.lines.map((l) => ({ ...l, dealCovered: d.lineCovered.get(Number(l.id)) ?? 0 })),
        deal: { price: d.deal, covered: d.covered, coveredTotal: d.coveredTotal, shortfall: dealPlan.shortfalls.get(Number(v.visitId))?.amount ?? 0 },
      };
    });
    // 按摩礼遇（店主 2026-12-12 至 12-13，massage-gift.ts，与结账同一个算法）：团队套餐算好以后，按每张牌按摩打完折的金额减裸票；
    // 打过折的门票、团队套餐抵到的门票不减，团队套餐与登记的团购券抵掉的按摩算 0。减掉的算进这位客人的单项打折（门票那一行的自动折扣）
    const holds = await groupBuyHoldsOf(tx, ids);
    const lineNet = await lineNetsOf(
      tx,
      rows.map((r) => Number(r.billId)),
      holds.flatMap((h) => h.lineIds ?? []),
    );
    // 团员结账离场时打过的会员折扣（CX104，与结账同一个算法）：照离场时存的落到那几行，算进这位客人的单项打折；折过的门票不再减按摩礼遇
    const ticketTaken = (v: (typeof visits)[number]) =>
      !!v.ticket?.discount || (dealPlan.visits.get(Number(v.visitId))?.ticketCovered ?? 0) > 0 || holds.some((h) => h.coverTicket && h.visitId === Number(v.visitId));
    const leave = await leaveDiscountsOf(
      tx,
      visits.map((v) => ({ visitId: Number(v.visitId), ticket: ticketTaken(v) ? 0 : (v.ticket?.amount ?? 0), dealLines: dealPlan.visits.get(Number(v.visitId))?.lineCovered })),
    );
    for (const v of visitsOut) {
      const off = leave.byVisit.get(Number(v.visitId)) ?? 0;
      if (off === 0) continue;
      v.lineDiscount += off;
      if (v.ticket) v.ticket.leaveCut = leave.tickets.get(Number(v.visitId)) ?? null;
      v.lines = v.lines.map((l) => (leave.byLine.has(Number(l.id)) ? { ...l, discount: leave.byLine.get(Number(l.id))!, discountRule: 'team_member' as const } : l));
    }
    const gift = await massageGiftOf(
      tx,
      rules.massageGift,
      visits.map((v) => ({
        visitId: Number(v.visitId),
        billId: Number(v.billId),
        tagCode: v.tagCode,
        member: v.memberId !== null,
        cards: v.ticket?.pick?.cards ?? null,
        ticketExcluded: !!v.ticket?.discount || (dealPlan.visits.get(Number(v.visitId))?.ticketCovered ?? 0) > 0 || leave.tickets.has(Number(v.visitId)),
        dealCovered: dealPlan.visits.get(Number(v.visitId))?.lineCovered,
        room: giftRoomOf(holds, Number(v.visitId), v.ticket?.amount ?? 0, lineNet),
      })),
      { holdLineIds: new Set(holds.flatMap((h) => h.lineIds ?? [])), off: opts.massageGift === false },
    );
    const giftByVisit = new Map(gift.plan.visits.map((x) => [x.visitId, x]));
    let giftTotal = 0;
    for (const v of visitsOut) {
      const g = giftByVisit.get(Number(v.visitId));
      if (!v.ticket || !g || g.amount <= 0) continue;
      v.ticket.gift = { amount: g.amount, note: massageGiftNote(g) };
      v.lineDiscount += g.amount;
      giftTotal += g.amount;
    }
    // 门店需求 1205-00：手牌结账的服务费（结账时每位客人挂一行）。店主 2026-12-07 CX03 一律折后：这里只给每位客人的计费基数，
    // 收款里的会员折扣、券、次卡、团购券、优惠扣完以后再乘比例（页面与结账都用 @shared/frontdesk-billing checkoutServiceFee），
    // 所以 amount、totalAmount 不含服务费
    const serviceFee = lessLeaveDiscounts(
      await serviceFeePlanOf(
        tx,
        rules.serviceFeeBp,
        visits.map((v) => ({
          visitId: Number(v.visitId),
          billId: Number(v.billId),
          ticketNet: v.ticket ? v.ticket.amount - (v.ticket.discount?.discount ?? 0) - giftCutOf(gift, Number(v.visitId)) : 0,
          roomFee: v.roomFees.reduce((n, f) => n + f.amount, 0) + (v.stayFees ?? []).reduce((n, f) => n + f.amount, 0) + (v.usageFees ?? []).reduce((n, f) => n + f.amount, 0),
          mealExtra: (v.ticket?.pick?.mealAmount ?? 0) + (v.ticket?.pick?.leisureAmount ?? 0),
          dealCovered: dealPlan.visits.get(Number(v.visitId))?.covered ?? [],
        })),
      ),
      leave.byVisit,
    );
    // 团购券收款前登记（8.3.34 I19）：按此刻的明细算每张抵多少；抵掉的明细由 couponLines 排除，抵掉的门票在下面排除（AY12：先减按摩礼遇，团购券抵剩下的）
    const ticketNet = new Map(visits.map((v) => [Number(v.visitId), v.ticket ? v.ticket.amount - (v.ticket.discount?.discount ?? 0) - giftCutOf(gift, Number(v.visitId)) : 0]));
    const dueNow = visitsOut.reduce((s, v) => s + v.amount, 0) - lineDiscounts.total - ticketDiscountTotal - dealCoveredTotal - giftTotal - leave.total;
    // 团队套餐的成交价与保底差额不再用团购券（通用代金券）、整单打折（TD10）
    // 5e-4a（JG52 待确认）：一步退房、一步结束要挂的房费不进团购券的抵扣（通用团购券能抵的上限不含它们，与结账同一个口径，Codex #808 P1）
    const oneStepTotal = visitsOut.reduce((n, v) => n + (v.stayFees ?? []).reduce((m, f) => m + f.amount, 0) + (v.usageFees ?? []).reduce((m, f) => m + f.amount, 0), 0);
    const groupBuys = applyGroupBuys(holds, { lineNet, ticketNet, due: dueNow - dealAddTotal - oneStepTotal });
    // 打过折的门票、团购券抵掉的门票、团队套餐抵到的门票、按摩礼遇减过的门票（AY13）、团员离场时折过的门票（CX104）不再用券、次卡、会员折扣、抹零
    const couponTicket = (v: (typeof visits)[number]) => (v.ticket && !ticketTaken(v) && !giftCutOf(gift, Number(v.visitId)) && !leave.ticketHit.has(Number(v.visitId)) ? v.ticket : null);
    // 会员折扣另外不打团员离场时他自己付过的门票（没折到的也不打，与 member-discounts.ts 对已挂明细的排除一致）
    const memberTicket = (v: (typeof visits)[number]) => {
      const t = leave.ticketPaid.has(Number(v.visitId)) ? null : couponTicket(v);
      return t ? (withTicketLines([], [{ visitId: v.visitId, typeId: t.typeId, name: t.name, amount: t.amount }])[0] ?? null) : null;
    };
    // 门店需求 1205-18 自动抹零：抹零的档与能记的行，页面按收款里的优惠用同一个算法算抹多少（@shared/frontdesk-billing）
    const roundOff = await roundOffPlanOf(
      tx,
      rules.roundOff,
      rows.map((r) => Number(r.billId)),
      visits.map((v) => ({ visitId: Number(v.visitId), ticket: couponTicket(v)?.amount ?? 0 })),
      leave,
    );
    // 会员的券（v0.7.20）：按已挂的明细加上此刻的门票算能抵多少（打过折的门票、团购券抵掉的门票不再用券、次卡、会员折扣）
    const memberIds = members.map((m) => m.id);
    const couponBase = withTicketLines(
      await couponLines(
        tx,
        rows.map((r) => r.billId),
      ),
      visits.flatMap((v) => {
        const t = couponTicket(v);
        return t ? [{ visitId: v.visitId, typeId: t.typeId, name: t.name, amount: t.amount }] : [];
      }),
    );
    const billIds = rows.map((r) => Number(r.billId));
    const manualLineDisc = await manualLineDiscountsOf(tx, billIds);
    const billAdjustments = await activeAdjustmentsOf(tx, ids);
    const manualDiscountPool = buildManualDiscountPool({
      grossPreFeeWithoutDeal: visits.reduce((s, v) => s + v.amount, 0),
      autoOrWaiverLineDiscountCents: manualLineDisc.autoOrWaiverTotal,
      dealCoveredTotal,
      giftTotal,
      leaveTotal: leave.total,
      groupBuyTotal: groupBuys.total,
      lineUsedCents: manualLineDisc.manualTotal,
      ticketUsedCents: ticketDiscountTotal,
      adjustmentUsedCents: billAdjustments.reduce((s, a) => s + a.amount, 0),
    });
    // 5e-4a（JG52 待确认）：这次有一步「退房并结账」的，认客房房费的券带提醒（补的那笔不进券的抵扣）
    const storeCoupons = await memberCouponOptions(tx, memberIds, couponBase, date, couponMomentOf(date, at, deps.config.timezone), oneStep.length > 0, manualDiscountPool.hasManualDiscount);
    // 次卡（v0.7.28）：与券同一套明细（已挂的明细 + 此刻的门票）
    const countCards = await countCardOptions(tx, memberIds, couponBase, date);
    // 会员折扣（v0.7.25）：按会员本人账单上的明细加上此刻的门票算，省得最多的在前（本单已有人工优惠时仅 stackable = true 可用）
    const mdPreview = await memberDiscountPreview(
      tx,
      visits.flatMap((v) =>
        v.memberId
          ? [
              {
                visitId: v.visitId,
                billId: v.billId,
                memberId: v.memberId,
                memberName: v.memberName ?? '',
                tagCode: v.tagCode,
                ticket: memberTicket(v),
              },
            ]
          : [],
      ),
      date,
      // 同行优惠（v0.7.26，QY-041）：这张结账单里不是会员的客人
      visits.flatMap((v) =>
        v.memberId
          ? []
          : [
              {
                billId: v.billId,
                tagCode: v.tagCode,
                ticket: memberTicket(v),
              },
            ],
      ),
      manualDiscountPool.hasManualDiscount,
    );
    return {
      visits: visitsOut,
      totalAmount: visitsOut.reduce((s, v) => s + v.amount, 0),
      groupDeals: dealGroupViews(dealPlan, ids),
      ...(overnightStale.length ? { overnightStale } : {}),
      lineDiscountAmount: lineDiscounts.total + ticketDiscountTotal + dealCoveredTotal + giftTotal + leave.total,
      serviceFeeBp: rules.serviceFeeBp,
      serviceFee,
      roundOff,
      billAdjustments,
      groupBuys: groupBuys.items,
      groupBuyAmount: groupBuys.total,
      massageGift: rules.massageGift.enabled
        ? {
            off: gift.off,
            plan: gift.plan,
            notes: gift.plan.visits.map((g) => ({ visitId: g.visitId, tagCode: g.tagCode, note: massageGiftNote(g) })),
          }
        : null,
      discountBase: Math.max(0, dueNow - dealAddTotal - groupBuys.total),
      manualDiscountPool,
      deposits,
      members,
      storeCoupons,
      memberDiscounts: mdPreview.options,
      ...(mdPreview.blocked.length ? { blockedMemberDiscounts: mdPreview.blocked } : {}),
      countCards,
      countCardLines: couponBase.map(({ id, itemId, ticketTypeId, name, unitPrice, quantity, amount }) => ({ id, itemId, ticketTypeId, name, unitPrice, quantity, amount })),
      graceMinutes: rules.overtimeGraceMinutes,
      pricedAt: at.toISOString(),
      sessions: await openSessionsOf(tx, ids),
      dishes: await unservedDishesOf(tx, ids),
      // 这几张牌当主牌的桌上还有多少餐费没结（记在桌上、不在手牌账单里）：收银台结手牌前提醒
      tables: await openTableBillsOf(tx, ids),
      // 5e-4a（JG45）：门店打开「新房费计价」以后才带能不能一步退房、要补多少；关着照旧（一字不变）
      rooms: (await openRoomsOf(tx, ids)).map((r) => {
        if (!newRoomFee) return r;
        const d = stayDues.find((x) => x.stayId === Number(r.stayId));
        const blocked = d && d.depositBalance > 0 ? '有押金：请先到前台退房（押金原路退回）' : null;
        return { ...r, due: blocked || !d ? null : d.dueAmount, blocked };
      }),
      // 5e-4a：门店打开「新房费计价」以后才带能不能一步结束、结束要收多少；关着照旧（一字不变）
      usages: (await openUsagesOf(tx, ids, at)).map((u) => {
        if (!newRoomFee || !u.priced || ('guest' in u && u.guest)) return u;
        const d = usageDues.find((x) => x.usageId === Number(u.usageId));
        return { ...u, due: d ? d.amount : null };
      }),
      otaPrepaid: await otaPrepaidHints(tx, ids),
    };
  };
  return inTx ? run(inTx) : deps.sql.begin('isolation level repeatable read read only', run);
}

/** 这几位客人还在住的客房（S7）：结账前要先退房（补齐房费挂到手牌账单、退押金） */
export async function openRoomsOf(db: Db, visitIds: number[]) {
  return db<{ stayId: number; tagCode: string; roomNo: string; stayNo: string }[]>`
    SELECT s.id AS stay_id, ht.code AS tag_code, r.room_no, s.stay_no
    FROM room_stays s JOIN rooms r ON r.id = s.room_id JOIN visits v ON v.id = s.visit_id JOIN hand_tags ht ON ht.id = v.tag_id
    WHERE s.visit_id IN ${db(visitIds)} AND s.status = 'open' ORDER BY ht.code, r.room_no`;
}

/** 门票计到的时刻：反结账后重结按第一次结账的时刻，平时按此刻 */
export const ticketEnd = (r: Pick<VisitRow, 'ticketEndAt'>, at: Date) => (r.ticketEndAt ? new Date(r.ticketEndAt) : at);

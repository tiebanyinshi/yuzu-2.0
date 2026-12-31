// 团队成员先离场（8.3.39 I09，店主 2026-12-03《发卡台与收银台优化 PRD》Package 5；docs/CASHIER_V8326.md 第 31 节）。
//
//   · 分账（只读，GET /api/frontdesk/visits/:id/team-split）：照这个团的买单方式，把这张手牌此刻的账单分成主手牌付、自付两份——
//     全部挂主的都由主手牌付；部分自付的按预订抄来的规则（门票、项目、项目分类，自付的项目优先，见 masterCovers）；主手牌自己的都算主手牌的。
//     1206-10 起的清单套餐：清单里的份数挂主手牌、超出的自付（每人一份，见 quotaCover；一笔里只挂一部分的拆成主手牌付、自付两行）。
//     金额是单项打折、门票打折以后的；团购券、整单调整在最后一起结账时照常算（只会让应收更少）；
//   · 离场（POST /api/frontdesk/visits/:id/team-leave，操作编号 team_leave）：
//       - 全部挂主的成员：直接离场；
//       - 部分自付的成员：先在收银台把自付的那部分收成一笔「预付当前消费」（F8 那一套，现金类；储值扣的结账时退回原卡，不算），够了才能离场；
//       - 主手牌先走：收一笔「团队主牌预付」，连同团里押着的现金类预付够全团此刻应收才能离场；
//     离场写来访的 team_left_at / team_left_by，门票计到这一刻（ticket_end_at，来访保护函数只许在这里写一次），账单锁住（不能再挂账、改票种、
//     打折、转单；解锁也拒绝），手牌照旧挂在团里，最后一起结账时一并结清（预付照押金抵扣），结账自动解锁；
//     还有在钟的钟单、住着的客房、房态中心还登记着的房间、开着的使用单、押着的现金类押金（是押金不是预付：要当面退给客人）、没选票种、
//     反结账重结的负责人（主手牌），都不能离场；放行用的预付离场以后不能单独退（tag-deposits.ts），最后一起结账时照押金抵扣；
//     团里最后一位没离场的不办离场——请团队一起买单；
//   · 收银台「团队待结」（GET /api/frontdesk/team-leaves）：有人先离场、还没一起结账的团。
//   · 1205-11（店主 2026-12-05，迁移 856 / 857）：不是主手牌的成员离场时手牌交回、马上能发给别的客人——离场那一次来访在同一个事务里
//     换到一张「离场占位牌」上（牌号「原牌号离」，停用、已删除、没有芯片号；记一条换牌记录），实体手牌上就没有在店的来访了，
//     按牌号、芯片号找在店客人的地方都只会找到实体手牌上的新客人；离场那位锁着的账照旧挂在团里，跟主手牌一起结。主手牌先走不收回手牌。
//   · 收银台改版 ⑥（店主 2026-12-07 CX20–CX24，docs/CASHIER_REVAMP.md 第 12 节）：
//       - CX20 / CX21 团员离场走结账：收银台对团员按 F12 / 回车就是离场——挂主的记在团里、由主手牌最后一起结（页面写「转给主手牌 ¥x」），
//         自付的这一次当场收（带 payments，与离场同一个操作编号、同一个事务，记成这张牌的「预付当前消费」，最后一起结账时抵扣）；
//         没有自付的直接放牌、门票停表，不出 ¥0 的单。页面带上看到的转给主手牌、自己付的金额（expectedMaster / expectedSelf），对不上拒绝；
//       - CX23 负责人（主手牌）先走：定金按 estimateOf 估（全团此刻应收，套餐团再比套餐价 × 人数，取大的），这一次一起收（payments，
//         记成「团队主牌预付」），可以多收、不能少收；预授权为辅（team-preauth.ts）；
//       - CX24 负责人走后：分账带 exposure（挂主合计、定金、预授权、超出多少），超出时页面提醒、站内通知值班经理（每个团一次，alertOverage）。
//   · CX97–CX99（店主 2026-12-16，docs/CASHIER_REVAMP.md 第 15.7 节，迁移 851）：反结账重结的团员（不是主手牌）也能团员结账——
//     门票照旧按第一次结账那一刻计（反结账时写的 ticket_end_at 不动），离场时刻就记成它（分账带 ticketFixedAt）；主手牌反结账的照旧拦。
//   · CX104（店主 2026-12-25，docs/CASHIER_REVAMP.md 第 15.9 节，迁移 1139）：会员团员自己付的那几行按他本人的档阶打省得最多的一种会员折扣——
//     先折、再抵通用券、再算服务费、再抹零；离场时把打的这一份存下来，最后一起结账照它记，这几行不再打第二次（team-leave-discounts.ts）。
//   · CX103（店主 2026-12-18 CX100 会员卡那一种，docs/CASHIER_REVAMP.md 第 15.10 节）：自付的能刷会员卡，这时就扣，最后结账单直接认这张消费单（team-leave-wallet.ts）。
// 加锁顺序（docs/LOCKING.md 第 1 节「团队接待」）：这张来访的手牌（FOR UPDATE，与发牌、换牌同一把）→ 同行组 → 这个团在店的来访
// （id 升序 FOR UPDATE）；不碰账单、会员。分账在锁住以后用同一个事务重算（与结账核对同一个口径），页面看到的不算数。
// 离场带 payments（CX20 / CX23）的，最前面先对经办人未交班的班次加共享锁（与收押金同一协议），锁住来访以后插押金行；挂账的（CX100）在来访之后、
// 扫码交易与押金取号之前锁协议单位一行（与结账同一个先后，见 prepareLeaveTenders）；团购券离场时抵了多少写在登记上（登记、撤掉都先锁来访）；
// 会员折扣（CX104）在锁住来访、分账对上以后、收钱以前插入 team_leave_discounts（外键对会员一行加共享锁，几位的按会员 id 升序），收完再算一次，不一样就整笔回滚；
// 刷会员卡的（CX103）在存折扣以前先把要刷卡、要打折的会员按 id 升序一次锁好，占住当天的消费单号，再锁协议单位（team-leave-wallet.ts），折扣改在扣钱以前再算；
// 超额预警只插入 team_overage_alerts（同行组一行一条，主键兜底只记一次），不另加锁。

import { previewPayable } from '@shared/checkout-payable';
import { applyGroupBuys } from '@shared/group-buy';
import { can } from '@shared/permissions';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import {
  capByTeamGap,
  exposureText,
  masterCovers,
  quotaCover,
  quotaTotal,
  selfNetOf,
  type GroupCoverRules,
  type GroupPayMode,
  type QuotaCharge,
  type TeamExposure,
  type TeamLeavePlan,
  type TeamPendingItem,
  type TeamPrepayEstimate,
  type TeamSplit,
  type TeamSplitLine,
} from '@shared/group-reception';
import type { PriceTier } from '@shared/catalog';
import { MAX_GROUP_CHECKOUT_VISITS, TAG_PLACEHOLDER_MARK } from '@shared/frontdesk';
import type { CheckoutPreview } from '@shared/checkout';
import { dealLineName } from '@shared/group-deal';
import type { LeaveMemberDiscount } from '@shared/leave-discount';
import { leaveRoundOffs, serviceFeeOf } from '@shared/frontdesk-billing';
import { formatYuan } from '@shared/money';
import { splitPassFromTicket } from '@shared/play-pass';
import { serviceFeeText } from '@shared/table-charges';
import { discountShare } from '@shared/wallet-lots';
import { allocatePayments, countsAtCheckout, PREPAY_REASON, TAG_DEPOSIT_KIND_LABELS, TAG_DEPOSIT_SAFE_MAX_CENTS, waivedOf, type HeldDepositMethod } from '@shared/tag-deposit';
import { cardPassAmounts, leisureExtraLineName, mealExtraName } from '@shared/ticket-pick';
import { guard } from '../../auth/guard';
import type { Db, Tx } from '../../db';
import { dispatchClothesSync, stageClothesSyncTx } from '../locker-sync';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId, forEachStore } from '../../lib/store-context';
import { eachIsolated } from '../../lib/throttle';
import { idParam, LARGE_GROUP_BODY_LIMIT, parse } from '../../lib/validate';
import { openSessionsOf } from '../clockroom';
import { notify } from '../oa/index';
import { claimPrepayScans } from '../pay-terminal';
import { lockAccountForCharge } from '../receivables';
import { lockPaymentShift, openShiftOf } from '../shifts';
import { cashierRoomFees } from '../room-center-fees';
import { loadPlayPass } from '../play-pass-data';
import { withTicketLines } from '../coupon-checkout';
import { leaveMemberDiscount } from '../member-discounts';
import { leaveDiscountsOf, saveLeaveDiscount } from '../team-leave-discounts';
import { openUsagesOf } from '../usages';
import { previewCheckout } from './checkout';
import { LOST_TAG_PREFIX } from './checkout-charges';
import { HkdTender, OnAccountPayment } from './checkout-input';
import { hkdOf, type HkdPaid } from './checkout-payments';
import { dutyManagers } from './away-lock';
import { assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockGroups, lockVisits, runIdempotent, saveKey, setTxTimeouts } from './common';
import { rulesOf } from './group-reception';
import { withDishAnyTier } from '../group-deal';
import { depositsOf } from './tag-deposit-read';
import { withoutPins } from './pay-pin';
import { derivedKey, insertDeposit, PrepayPayment } from './tag-deposits';
import { LeaveWalletPayment, prepareLeaveCards, takeLeaveCards } from './team-leave-wallet';
import { activePreauthCents, registerTeamPreauthRoutes } from './team-preauth';
import { getVisit } from './visits';

/**
 * CX20 / CX23：离场这一次一起收的钱（成员收自付的部分、主手牌收定金）；CX89 起团员的能扫码收（与锁牌外出 AW3 同一个模式）；
 * CX100 起团员的现金能收港元（格式与结账一样，外出收预付不收）。不带港元时不进请求摘要
 */
const LeaveCashPayment = PrepayPayment.safeExtend({ hkd: HkdTender.optional() }).refine((p) => !p.hkd || p.method === 'cash', { message: '只有现金能收港元', path: ['hkd'] });
/** CX100：团员的还能挂到协议单位（格式与结账的挂账一样；这时还没有结账单，不带押金编号）、刷会员卡（CX103） */
const LeavePayment = z.discriminatedUnion('method', [LeaveCashPayment, OnAccountPayment.omit({ depositNo: true }), LeaveWalletPayment], '团员结账收现金、微信、支付宝、银行卡、挂账、会员卡');
type LeavePay = z.infer<typeof LeavePayment>;
const expectedLeaveCents = (label: string) => z.number(`${label}必须是数字`).int(`${label}必须精确到分`).nonnegative(`${label}不能为负数`).max(TAG_DEPOSIT_SAFE_MAX_CENTS, `${label}过大`);
const TeamLeaveInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 不带时照 8.3.39：要收的预付先另收好（收押金），再办离场 */
  payments: z
    .array(LeavePayment)
    .min(1, '至少一笔')
    .max(4, '一次最多 4 笔')
    .refine((l) => l.filter((p) => p.method === 'on_account').length <= 1, '一次只能挂一笔账，请合并金额')
    .refine((l) => new Set(l.flatMap((p) => (p.method === 'wallet' ? [p.memberId] : []))).size === l.filter((p) => p.method === 'wallet').length, '同一位会员的卡请合并为一笔')
    .optional(),
  /** CX20：页面看到的转给主手牌、自己付的（分）；带了就核对，对不上拒绝（页面过时了） */
  expectedMaster: expectedLeaveCents('转给主手牌的金额').optional(),
  expectedSelf: expectedLeaveCents('自己付的金额').optional(),
  /**
   * CX80（店主 2026-12-12）：同一个团的另外几张团员一起离场（这张算第一张）与页面看到的各张分账；不带的与原来完全一样（摘要不变）。
   * 带了以后 payments 是这几张自付的合计，服务端按张拆成各张自己的「预付当前消费」
   */
  with: z
    .array(
      z.object({
        visitId: z.number().int().positive('手牌编号不正确'),
        expectedMaster: expectedLeaveCents('转给主手牌的金额').optional(),
        expectedSelf: expectedLeaveCents('自己付的金额').optional(),
      }),
    )
    .min(1, '至少一张')
    .max(MAX_GROUP_CHECKOUT_VISITS - 1, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张一起离场`)
    .optional(),
});
type TeamLeaveData = z.infer<typeof TeamLeaveInput>;

interface TeamRow {
  groupId: number;
  bookingNo: string;
  teamName: string;
  payMode: GroupPayMode;
  rules: Partial<GroupCoverRules> | null;
  masterVisitId: number | null;
}

/** 这张手牌所在的团（不是团队的返回 null） */
async function teamOf(db: Db, visitId: number): Promise<(TeamRow & { groupBookingId: number; tagCode: string; ticketEndAt: string | null; leftAt: string | null; status: string }) | null> {
  const [r] = await db<(TeamRow & { tagCode: string; ticketEndAt: string | null; leftAt: string | null; status: string; groupBookingId: number | null })[]>`
    SELECT v.group_id, g.group_booking_id, b.booking_no, b.team_name, g.pay_mode, g.master_cover_rules AS rules, g.master_visit_id,
           h.code AS tag_code, v.ticket_end_at, v.team_left_at AS left_at, v.status
    FROM visits v JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN visit_groups g ON g.id = v.group_id LEFT JOIN group_bookings b ON b.id = g.group_booking_id
    WHERE v.id = ${visitId} AND v.store_id = ${currentStoreId()}`;
  if (!r) throw notFound('来访记录不存在，请刷新后重试');
  if (r.groupBookingId === null || r.groupId === null) return null;
  return { ...r, groupId: Number(r.groupId), groupBookingId: Number(r.groupBookingId), masterVisitId: r.masterVisitId === null ? null : Number(r.masterVisitId) };
}

/** 押着的预付里能抵这次结账的（countsAtCheckout：现金类、挂账；储值扣的结账时退回原卡、不抵，照原方式转记的除外） */
const offsetOf = (ds: { method: string; kind?: string; amount: number; carried?: boolean }[], kinds: readonly string[]) =>
  ds.filter((d) => countsAtCheckout(d) && kinds.includes(d.kind ?? 'deposit')).reduce((n, d) => n + d.amount, 0);

type TeamInfo = NonNullable<Awaited<ReturnType<typeof teamOf>>>;

/**
 * 这张牌此刻的每一笔（明细、此刻的门票、房态中心的房费）按买单方式分成主手牌付、自付（口径同结账核对 previewCheckout）。
 * 主手牌自己的、全部挂主的团都算主手牌的；部分自付的按预订抄来的规则（清单套餐按份数）。
 * 自己付的那几行先打会员折扣（CX104）、再抵登记的券（CX100），服务费按都减完的算（CX94）；selfAmount 是减这两样以前的
 */
async function splitLinesOf(tx: Tx, deps: Deps, team: Pick<TeamInfo, 'payMode' | 'rules'>, visitId: number, master: boolean, at: Date) {
  const rules = rulesOf(team.rules);
  const p = await previewCheckout(deps, [visitId], at, tx);
  const v = p.visits[0]!;
  const rows = await tx<
    {
      id: number;
      name: string;
      amount: number;
      quantity: number;
      tier: PriceTier | null;
      itemId: number | null;
      ticketTypeId: number | null;
      category: string | null;
      discount: number;
      chargeKind: string | null;
      source: string | null;
      noServiceFee: boolean;
    }[]
  >`
    SELECT l.id, l.name, l.amount, l.quantity, l.tier, l.item_id, l.ticket_type_id, si.category, l.charge_kind, l.source, coalesce(si.no_service_fee, false) AS no_service_fee,
           coalesce((SELECT d.list_amount - d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' ORDER BY d.id DESC LIMIT 1), 0) AS discount
    FROM bill_lines l LEFT JOIN service_items si ON si.id = l.item_id
    WHERE l.bill_id = ${v.billId} AND l.status = 'active' ORDER BY l.id`;
  const payerOf = (line: { ticket: boolean; itemId: number | null; category: string | null }): TeamSplitLine['payer'] =>
    master || team.payMode === 'all_master' || masterCovers(rules, line) ? 'master' : 'self';
  // 先把这张牌上的每一笔列出来（明细、此刻的门票、房态中心的房费），再按买单方式分
  // ref 与团队套餐的算法（group-deal.ts）同一个写法：line:明细编号 / ticket / pass:第几张 / meal / leisure / room:第几笔
  // fee：算不算服务费基数（与结账 serviceFeePlanOf 同一个口径：服务费、团队套餐、保底差额那几行、丢牌赔偿与「不收服务费」的项目不算，门票、房费、随票餐费算）
  const charges: { ref: string; lineId: number | null; name: string; amount: number; ticket: boolean; itemId: number | null; category: string | null; quota: QuotaCharge; fee: boolean }[] = rows.map(
    (r) => {
      const itemId = r.itemId === null ? null : Number(r.itemId);
      const ticket = r.ticketTypeId !== null;
      const amount = Number(r.amount) - Number(r.discount);
      return {
        ref: `line:${Number(r.id)}`,
        lineId: Number(r.id),
        name: r.name,
        amount,
        ticket,
        itemId,
        category: r.category || null,
        fee: feeableLine({ chargeKind: r.chargeKind, source: r.source, itemId, name: r.name, noServiceFee: r.noServiceFee }),
        quota: ticket ? { kind: 'ticket', refId: Number(r.ticketTypeId), tier: null, quantity: 1, amount } : { kind: 'item', refId: itemId, tier: r.tier, quantity: Number(r.quantity), amount },
      };
    },
  );
  if (v.ticket) {
    // 按摩礼遇（店主 2026-12-13）减掉的与门票打折一样，按减完的分
    const net = v.ticket.amount - (v.ticket.discount?.discount ?? 0) - (v.ticket.gift?.amount ?? 0);
    // 并进门票的畅玩券（WQ8）拆成单独一笔、按畅玩券项目判谁付（店主 2026-12-11）：团队套餐清单每人配了畅玩卷的挂主手牌（WQ19），
    // 没配的自付（WQ20），不再跟着门票挂主。每张一笔（清单配 1 份的只管第一张；一张票里分几次单独买、多出来照价收的每张各一笔）；
    // 门票打过折的按金额比例分摊，几笔加起来还是门票那一行
    const passes = (v.ticket.pick?.cards ?? []).flatMap((c) => cardPassAmounts(c));
    const leisureExtra = v.ticket.pick?.leisureAmount ?? 0;
    const pass = passes.length > 0 || leisureExtra > 0 ? await passItemOf(tx, rules) : null;
    const split = splitPassFromTicket(net, v.ticket.amount, pass ? passes : []);
    const passNets = split.passes;
    const amount = split.ticket;
    charges.push({
      ref: 'ticket',
      lineId: null,
      name: `门票（${v.ticket.name}）`,
      amount,
      ticket: true,
      itemId: null,
      category: null,
      quota: { kind: 'ticket', refId: v.ticket.typeId, tier: null, quantity: 1, amount },
      fee: true,
    });
    for (const [i, passNet] of passNets.entries()) {
      if (!pass || passNet <= 0) continue;
      charges.push({
        ref: `pass:${i}`,
        lineId: null,
        name: `${pass.name}（随门票）`,
        amount: passNet,
        ticket: false,
        itemId: pass.id,
        category: pass.category,
        quota: { kind: 'item', refId: pass.id, tier: pass.tier, quantity: 1, amount: passNet },
        fee: true,
      });
    }
    // 随票餐费（1206-07）：定出来的票不含、另收的那几餐；与入口照价收的餐一样没有项目编号，部分自付时自付
    const mealExtra = v.ticket.pick?.mealAmount ?? 0;
    if (mealExtra > 0) {
      charges.push({
        ref: 'meal',
        lineId: null,
        name: mealExtraName(v.ticket.pick!.cards),
        amount: mealExtra,
        ticket: false,
        itemId: null,
        category: null,
        quota: { kind: 'item', refId: null, tier: null, quantity: 1, amount: mealExtra },
        fee: true,
      });
    }
    // 随票娱乐费（2026-12-10，WQ9）：这张票没有畅玩券、娱乐费不到券价照实另收的；与畅玩券同一个判法（WQ20）：
    // 清单套餐里没配畅玩卷的自付（配了的那张票有畅玩券、不会有这一笔），按项目、分类挂主的团跟着畅玩券项目走
    if (leisureExtra > 0) {
      charges.push({
        ref: 'leisure',
        lineId: null,
        name: leisureExtraLineName(v.ticket.pick!.cards),
        amount: leisureExtra,
        ticket: false,
        itemId: pass?.id ?? null,
        category: pass?.category ?? null,
        quota: { kind: 'item', refId: pass?.id ?? null, tier: pass?.tier ?? null, quantity: 1, amount: leisureExtra },
        fee: true,
      });
    }
  }
  // 房态中心的房费（福田店：只在收银台结账时挂账，Codex 审查 0fc9eca）：与结账核对同一个算法，按房费项目的挂主规则分；
  // 还登记着的房间在 teamSplitOf 里拦下（离场后房费不能接着涨），在房态中心退了房的到退房那一刻为止，以后不再变
  const fees = await cashierRoomFees(tx, [visitId], at);
  if (fees.length) {
    const cats = await tx<{ id: number; category: string | null }[]>`SELECT id, category FROM service_items WHERE id IN ${tx(fees.map((f) => f.quote.itemId))}`;
    for (const [i, f] of fees.entries()) {
      const category = cats.find((c) => Number(c.id) === f.quote.itemId)?.category || null;
      const amount = f.quote.amount;
      charges.push({
        ref: `room:${i}`,
        lineId: null,
        name: `${f.label} 房费`,
        amount,
        ticket: false,
        itemId: f.quote.itemId,
        category,
        quota: { kind: 'item', refId: f.quote.itemId, tier: null, quantity: 1, amount },
        fee: true,
      });
    }
  }
  const lines: TeamSplitLine[] = [];
  // 算服务费基数的那几行（明细里的服务费、丢牌赔偿与团队套餐那一行不算）
  const feeable = new Set<TeamSplitLine>();
  // 每一笔里他自己付的多少（团购券只抵这部分，CX100）
  const selfOf = new Map<string, number>();
  const add = (l: TeamSplitLine, c: { ref: string; fee: boolean }, fee = c.fee) => {
    lines.push(l);
    if (fee) feeable.add(l);
    if (l.payer === 'self') selfOf.set(c.ref, (selfOf.get(c.ref) ?? 0) + l.amount);
  };
  if (v.deal) {
    // 团队套餐按成交价收（店主 2026-12-11 TD7，与结账核对同一份 v.deal）：1 份成交价由主手牌付（套餐内用掉的都在里面），主手牌再加保底差额；
    // 套餐外的、超出份数的照买单方式——全部挂主的、主手牌自己的挂主手牌，部分自付的团员自付
    const covered = new Map(v.deal.covered.map((c) => [c.ref, c.amount]));
    const outside: TeamSplitLine['payer'] = master || team.payMode === 'all_master' ? 'master' : 'self';
    lines.push({ lineId: null, name: dealLineName(null), amount: v.deal.price, payer: 'master' });
    if (v.deal.shortfall > 0) lines.push({ lineId: null, name: '团队套餐保底差额', amount: v.deal.shortfall, payer: 'master' });
    for (const c of charges) {
      const m = Math.min(Math.max(c.amount, 0), covered.get(c.ref) ?? 0);
      if (m > 0) add({ lineId: c.lineId, name: `${c.name}（套餐内）`, amount: 0, payer: 'master' }, c, false);
      if (c.amount - m !== 0 || m === 0) add({ lineId: c.lineId, name: m > 0 ? `${c.name}（超出套餐）` : c.name, amount: c.amount - m, payer: outside }, c);
    }
  } else if (!master && team.payMode === 'partial_self' && rules.lines) {
    // 清单套餐（1206-10）：清单里的份数挂主手牌、超出的自付；一笔里只挂一部分的拆成两行
    // 清单里的菜不按档位对（3d SM11，与团队套餐结账同一份 withDishAnyTier）
    const covered = quotaCover(
      await withDishAnyTier(tx, rules.lines),
      charges.map((c) => c.quota),
    );
    charges.forEach((c, i) => {
      const m = covered[i]!;
      if (m > 0 || c.amount === 0) add({ lineId: c.lineId, name: c.name, amount: m, payer: 'master' }, c);
      if (c.amount - m !== 0) add({ lineId: c.lineId, name: m > 0 ? `${c.name}（超出套餐）` : c.name, amount: c.amount - m, payer: 'self' }, c);
    });
  } else {
    for (const c of charges) add({ lineId: c.lineId, name: c.name, amount: c.amount, payer: payerOf(c) }, c);
  }
  // CX100（店主 2026-12-18「团购券：只抵这位团员自己付的部分，挂主的部分不用团员的券抵」）：登记在这张牌上的券按自己付的那几笔算抵多少，
  // 与结账同一个算法（applyGroupBuys）；门票含并进它收的畅玩券。主手牌的券在最后一起结账时照常抵
  const selfSum = (pick: (ref: string) => boolean) => [...selfOf].reduce((n, [ref, amount]) => (pick(ref) ? n + amount : n), 0);
  const selfLines = [...selfOf].flatMap(([ref, amount]): [number, number][] => (ref.startsWith('line:') && amount > 0 ? [[Number(ref.slice('line:'.length)), amount]] : []));
  const selfTicket = selfSum((ref) => ref === 'ticket' || ref.startsWith('pass:'));
  const memberDiscount = master ? null : await selfDiscountOf(tx, deps, p, { lines: selfLines, ticket: selfTicket, at });
  const off = memberDiscount?.amount ?? 0;
  const groupBuys = applyGroupBuys(master ? [] : (p.groupBuys ?? []), {
    lineNet: new Map(selfLines),
    ticketNet: new Map([[visitId, selfTicket]]),
    due: selfSum(() => true),
    // 会员折扣按价钱算、先打，通用券抵折完剩下的（与结账同一个先后）
    benefit: off,
  });
  // CX94（店主 2026-12-14「团队自负的部分 服务费应该自己手牌付，不应该是在团队主手牌买单的时候才付款」）：自己付的那几行的服务费
  // 也是自己付——团员结账时一起收（原来不算进本人应付，留到主手牌最后结账时由主手牌付）。与结账同一个算法（基数 × 比例，四舍五入到分）；
  // 主手牌最后结账时这张牌的服务费照常按整单算，这里先收的是预付、照样抵（零头差一分由主手牌那一单补齐或少收）。挂主的那几行的服务费照旧主手牌付
  // CX03 一律折后：会员折扣省下的、团购券抵掉的不收服务费（与结账一样从基数里扣）
  const selfBase = lines.reduce((n, l) => (l.payer === 'self' && feeable.has(l) ? n + l.amount : n), 0);
  const bp = p.serviceFeeBp ?? 0;
  const selfFee = serviceFeeOf(Math.max(0, selfBase - groupBuys.total - off), bp);
  if (selfFee > 0) lines.push({ lineId: null, name: `${serviceFeeText(bp)}（自己付的部分）`, amount: selfFee, payer: 'self' });
  const sum = (who: TeamSplitLine['payer']) => lines.filter((l) => l.payer === who).reduce((n, l) => n + l.amount, 0);
  return { v, lines, masterAmount: sum('master'), selfAmount: sum('self'), selfFee, groupBuys, memberDiscount };
}

/**
 * CX104：这位团员自己付的那几行（明细、门票）打的会员折扣。已经离场的照离场时存的那一份（升级前离场的没有，照旧不打）；
 * 没离场的按他此刻的档阶算。随票餐费、随票娱乐费、房费与普通结账一样不打，不在 self 里
 */
async function selfDiscountOf(tx: Tx, deps: Deps, p: CheckoutPreview, self: { lines: [number, number][]; ticket: number; at: Date }): Promise<LeaveMemberDiscount | null> {
  const v = p.visits[0]!;
  const visitId = Number(v.visitId);
  // 手工打过折的、团购券或团队套餐抵了的、减过按摩礼遇的门票不打（与结账核对 couponTicket 同一套）
  const taken = !!v.ticket?.discount || (p.groupBuys ?? []).some((h) => h.coverTicket) || (v.deal?.covered ?? []).some((c) => c.ref === 'ticket' || c.ref.startsWith('pass:'));
  const dealLines = new Map((v.deal?.covered ?? []).flatMap((c): [number, number][] => (c.ref.startsWith('line:') ? [[Number(c.ref.slice('line:'.length)), c.amount]] : [])));
  const then = await leaveDiscountsOf(tx, [{ visitId, ticket: taken ? 0 : (v.ticket?.amount ?? 0), dealLines }]);
  if (then.left.has(visitId)) return then.saved.get(visitId) ?? null;
  if (v.memberId === null) return null;
  const ticket = v.ticket && !taken && !v.ticket.gift ? v.ticket : null;
  return leaveMemberDiscount(
    tx,
    {
      billId: v.billId,
      memberId: v.memberId,
      memberName: v.memberName ?? '',
      tagCode: v.tagCode,
      own: new Map(self.lines),
      ticket: { cents: self.ticket, line: ticket ? (withTicketLines([], [{ visitId, typeId: ticket.typeId, name: ticket.name, amount: ticket.amount }])[0] ?? null) : null },
    },
    await businessDate(tx, deps, self.at),
  );
}

/**
 * 账单明细算不算服务费基数（与 checkout-charges.ts serviceFeePlanOf 的 SQL 同一个条件）：服务费、团队套餐、保底差额那几行、丢牌赔偿，
 * 与消费项目勾了「不收服务费」的（开瓶费、赔偿费，FJ26）不算
 */
function feeableLine(l: { chargeKind: string | null; source: string | null; itemId: number | null; name: string; noServiceFee: boolean }): boolean {
  if (l.chargeKind === 'service_fee' || l.chargeKind === 'group_package' || l.chargeKind === 'group_min') return false;
  if (l.noServiceFee) return false;
  return !(l.source === 'other' && l.itemId === null && l.name.startsWith(LOST_TAG_PREFIX));
}

/** 畅玩券项目（团队分账判谁付用）：编号、名字、分类，清单套餐里配了它的那一行的档位（对得上才按整份挂主）；认不出来为 null */
async function passItemOf(tx: Tx, rules: GroupCoverRules) {
  const cfg = await loadPlayPass(tx, { withItems: true });
  if (!cfg.passItem) return null;
  const id = cfg.passItem.id;
  const [r] = await tx<{ category: string | null }[]>`SELECT category FROM service_items WHERE id = ${id}`;
  const tier = rules.lines?.find((l) => l.kind === 'item' && l.refId === id)?.tier ?? null;
  return { id, name: cfg.passItem.name, category: r?.category || null, tier };
}

/**
 * 全团此刻应收与团里押着的现金类预付（在店的都算，口径同结账：单项打折、团购券、整单调整、会员折扣扣过，加折后的服务费，CX06）。
 * CX100：部分自付的团，还没走的团员登记的券只算抵他自己付的那部分——面值大的不能先当成也抵挂主的，不然主手牌的定金、别的团员要补的都会少收
 */
async function teamDueOf(tx: Tx, deps: Deps, ids: number[], at: Date, team: Pick<TeamInfo, 'payMode' | 'rules' | 'masterVisitId'>) {
  const tp = await previewCheckout(deps, ids, at, tx);
  const waiting = (tp.groupBuys ?? []).filter((h) => team.payMode === 'partial_self' && h.leaveCents == null && h.visitId !== team.masterVisitId);
  for (const id of new Set(waiting.map((h) => h.visitId))) {
    const mine = (await splitLinesOf(tx, deps, team, id, false, at)).groupBuys.items;
    for (const h of waiting) if (h.visitId === id) tp.groupBuyAmount! -= Math.max(0, h.amount - (mine.find((m) => m.id === h.id)?.amount ?? 0));
  }
  return { tp, due: previewPayable(tp).payable, paid: offsetOf(await depositsOf(tx, ids, true), ['current_bill_prepay', 'group_master_prepay']) };
}

/**
 * CX23（店主 2026-12-07）：主手牌（负责人）先走的定金怎么估——全团此刻应收；选了套餐、套餐写了每人价（清单套餐是清单合计）的，
 * 再比「套餐价 × 人数」（人数 = 这个团发过的牌，撤销的不算、先走的也算），取大的（默认做法，待确认）。
 * 团队套餐按成交价收的（店主 2026-12-11 TD7）：比「成交价 × max(人数, 保底人数)」
 */
async function estimateOf(tx: Tx, team: Pick<TeamInfo, 'groupBookingId' | 'rules'>, teamDue: number): Promise<TeamPrepayEstimate> {
  const [b] = await tx<{ perPerson: number | null; deal: number | null; minCount: number | null; headcount: number }[]>`
    SELECT p.per_person_price_cents AS per_person, b.deal_price_cents AS deal, b.min_count,
           (SELECT count(*) FROM visits x WHERE x.group_booking_id = b.id AND x.status <> 'cancelled')::int AS headcount
    FROM group_bookings b LEFT JOIN group_packages p ON p.id = b.package_id WHERE b.id = ${team.groupBookingId}`;
  const lines = rulesOf(team.rules).lines;
  const deal = lines && b?.deal !== null && b?.deal !== undefined ? Number(b.deal) : null;
  const perPerson = deal ?? (lines ? quotaTotal(lines) : b?.perPerson === null || b?.perPerson === undefined ? null : Number(b.perPerson));
  const arrived = Number(b?.headcount ?? 0);
  const headcount = deal !== null ? Math.max(arrived, Number(b?.minCount ?? 0)) : arrived;
  return { teamDue, perPerson, headcount, amount: Math.max(teamDue, perPerson !== null && perPerson > 0 ? perPerson * headcount : 0) };
}

/**
 * CX24：负责人已先离场的团——挂主的合计与保额（定金 + 预授权）。全部挂主的团按全团此刻应收，部分自付的团按在店各张里主手牌付的部分相加。
 * 只读（在调用方的事务里）；负责人没离场的返回 null
 */
export async function teamExposureOf(tx: Tx, deps: Deps, groupId: number, at: Date): Promise<TeamExposure | null> {
  const [g] = await tx<{ payMode: GroupPayMode; rules: Partial<GroupCoverRules> | null; masterVisitId: number | null; masterLeft: boolean; notified: boolean }[]>`
    SELECT g.pay_mode, g.master_cover_rules AS rules, g.master_visit_id,
           EXISTS (SELECT 1 FROM visits m WHERE m.id = g.master_visit_id AND m.team_left_at IS NOT NULL AND m.status = 'open') AS master_left,
           EXISTS (SELECT 1 FROM team_overage_alerts a WHERE a.group_id = g.id) AS notified
    FROM visit_groups g WHERE g.id = ${groupId} AND g.group_booking_id IS NOT NULL`;
  if (!g || !g.masterLeft) return null;
  const open = (await tx<{ id: number }[]>`SELECT id FROM visits WHERE group_id = ${groupId} AND status = 'open' ORDER BY id`).map((r) => Number(r.id));
  let masterCovered = 0;
  if (g.payMode === 'all_master') masterCovered = (await teamDueOf(tx, deps, open, at, g)).due;
  else for (const id of open) masterCovered += (await splitLinesOf(tx, deps, g, id, id === Number(g.masterVisitId), at)).masterAmount;
  // 定金：团队主牌预付；全部挂主的团团员押着的「预付当前消费」也是替主手牌押着的（全团应收里都算），一起算。部分自付的团员预付抵的是自付的部分，不算
  const deposit = offsetOf(await depositsOf(tx, open, true), g.payMode === 'all_master' ? ['current_bill_prepay', 'group_master_prepay'] : ['group_master_prepay']);
  const preauth = await activePreauthCents(tx, groupId, at);
  return { masterCovered, deposit, preauth, over: Math.max(0, masterCovered - deposit - preauth), notified: g.notified };
}

/**
 * CX24：超出定金 + 预授权时记一条、通知值班经理——每个团只一次（team_overage_alerts 以同行组为主键，ON CONFLICT DO NOTHING 兜底，
 * 同时两笔只有一笔插得进去、只有它发通知）。不拦挂主。在调用方的事务里；返回这一次有没有发
 */
export async function alertOverage(tx: Tx, groupId: number, e: TeamExposure | null, link: { visitId: number }): Promise<boolean> {
  if (!e || e.over <= 0 || e.notified) return false;
  const [row] = await tx<{ groupId: number }[]>`
    INSERT INTO team_overage_alerts (group_id, exposure_cents, cover_cents) VALUES (${groupId}, ${e.masterCovered}, ${e.deposit + e.preauth})
    ON CONFLICT (group_id) DO NOTHING RETURNING group_id`;
  if (!row) return false;
  const [t] = await tx<{ teamName: string; bookingNo: string }[]>`
    SELECT b.team_name, b.booking_no FROM visit_groups g JOIN group_bookings b ON b.id = g.group_booking_id WHERE g.id = ${groupId}`;
  await notify(tx, await dutyManagers(tx), {
    kind: 'system',
    title: `团队挂主超过定金：${t?.teamName ?? ''}`,
    body: `团队「${t?.teamName ?? ''}」（${t?.bookingNo ?? ''}）负责人已先离场，${exposureText(e)}。只提醒、不拦，请跟进（补定金、加预授权或联系对接人）`,
    link: `/crm/cashier?v=${link.visitId}`,
    ref: { type: 'team_overage', id: groupId },
  });
  return true;
}

/**
 * 算分账（在调用方的事务里：离场时在锁住来访以后的同一个事务，只读接口在只读事务）。口径同结账核对（previewCheckout）。
 * 不是团队的手牌返回 null
 */
export async function teamSplitOf(tx: Tx, deps: Deps, visitId: number, at: Date): Promise<TeamSplit | null> {
  const team = await teamOf(tx, visitId);
  if (!team) return null;
  const master = team.masterVisitId === visitId;
  const blockers: string[] = [];
  const members = await tx<{ visitId: number; tagCode: string; guestLabel: string; leftAt: string | null }[]>`
    SELECT v.id AS visit_id, h.code AS tag_code, v.guest_label, v.team_left_at AS left_at
    FROM visits v JOIN hand_tags h ON h.id = v.tag_id
    WHERE v.group_id = ${team.groupId} AND v.status = 'open' ORDER BY v.id`;
  // 主手牌撤销了、还没重选的（同行组上还记着那次来访）：没有主手牌可转，当没有（试营业前排查，2026-12-31：
  // 收银台写「转给主手牌 B8186 ¥499、本人应付 ¥0」，按 F12 却照普通结账收他 ¥499）
  const masterTag =
    team.masterVisitId === null
      ? null
      : ((await tx<{ code: string }[]>`SELECT h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${team.masterVisitId} AND v.status <> 'cancelled'`)[0]?.code ?? null);
  const base = {
    visitId,
    tagCode: team.tagCode,
    groupId: team.groupId,
    bookingNo: team.bookingNo,
    teamName: team.teamName,
    payMode: team.payMode,
    master,
    masterTagCode: masterTag,
    leftAt: team.leftAt ? new Date(team.leftAt).toISOString() : null,
    // CX97：反结账重结、还没离场的，门票已按第一次结账那一刻计（团员结账时离场时刻也记成它）
    ticketFixedAt: team.ticketEndAt && !team.leftAt ? new Date(team.ticketEndAt).toISOString() : null,
    prepayKind: master ? ('group_master_prepay' as const) : ('current_bill_prepay' as const),
    members: members.map((m) => ({ visitId: Number(m.visitId), tagCode: m.tagCode, guestLabel: m.guestLabel, master: Number(m.visitId) === team.masterVisitId, left: m.leftAt !== null })),
  };
  if (team.status !== 'open') {
    return { ...base, lines: [], masterAmount: 0, selfAmount: 0, prepaid: 0, teamDue: null, teamPrepaid: null, needPrepay: 0, blockers: ['这张手牌已不在店'] };
  }
  if (team.leftAt) blockers.push(`手牌 ${team.tagCode} 已经离场了，等团队一起结账`);
  // CX97（店主 2026-12-16）：反结账重结的团员照常团员结账（离场时刻 = 第一次结账那一刻，门票不动）；负责人反结账说明整团结过一次，照旧整团一起重结（CX99 ④）
  if (master && team.ticketEndAt && !team.leftAt) blockers.push('反结账重结的负责人不办先离场，请团队一起买单');
  const staying = members.filter((m) => m.leftAt === null && Number(m.visitId) !== visitId);
  if (!team.leftAt && staying.length === 0) blockers.push('这是团里最后一位还在店的客人，请团队一起买单');

  // 这一张：明细（单项打折以后）、此刻的门票（门票打折以后）、房费，按买单方式分
  const { v, lines, masterAmount, selfAmount, selfFee, groupBuys, memberDiscount } = await splitLinesOf(tx, deps, team, visitId, master, at);
  const off = memberDiscount?.amount ?? 0;
  // 离场前要先收尾的（没选票种、押着现金押金、钟单没下钟、客房、房间登记、使用单），与代付离场同一份
  const chores = await leaveChoresOf(tx, { visitId, tagCode: team.tagCode, needsTicket: v.needsTicket }, at);
  blockers.push(...chores.blockers);
  // 代付离场（店主 2026-12-16）：由别人代付、或正替别人付的，团员离场前先撤销代付（团队的照团队的走，不与代付混着办）
  blockers.push(...(await payByLinksOf(tx, visitId, team.tagCode)));
  const held = chores.held;
  const prepaid = offsetOf(held, ['current_bill_prepay', 'group_master_prepay']);
  // CX95：之前团员结账时已抹掉的零头（记在押着的预付上）算它付过了
  const prepaidRoundOff = waivedOf(held);
  if (!team.leftAt) blockers.push(...couponBlockers(groupBuys, { selfAmount, off, paid: prepaid + prepaidRoundOff }));

  // 主手牌先走：全团此刻应收（在店的都算）与全团押着的现金类预付；CX23 定金按估的数（全团应收、套餐价 × 人数取大的）收
  let teamDue: number | null = null;
  let teamPrepaid: number | null = null;
  let needPrepay = 0;
  let noTicketTags: string[] = [];
  let estimate: TeamPrepayEstimate | null = null;
  if (master) {
    const ids = members.map((m) => Number(m.visitId));
    const t = await teamDueOf(tx, deps, ids, at, team);
    // 还没选票种的成员：门票不在全团应收里（CQ15 由最后结账的人补），只告诉收银员、不拦（收银台排查 2026-12-05 #11）
    noTicketTags = t.tp.visits.filter((x) => x.needsTicket && x.visitId !== visitId).map((x) => x.tagCode);
    teamDue = t.due;
    teamPrepaid = t.paid;
    estimate = await estimateOf(tx, team, t.due);
    needPrepay = Math.max(0, estimate.amount - t.paid);
  } else if (team.payMode === 'partial_self') {
    needPrepay = Math.max(0, selfAmount - off - groupBuys.total - prepaid - prepaidRoundOff);
    // 主手牌已经先走（收银台排查 2026-12-05）：那时收的全团预付已含这位的自付部分，原来照样要这位另收、同一笔收两次。
    // 但主手牌走了以后新加的消费没人押着（Codex 安全审查 #223）：按全团此刻应收与全团押着的现金类预付比，
    // 只要这位补「自付还差的」与「全团还差的」里小的那个——押着的够全团就不用再收，不够就照样收、不让新加的没人付就放行
    const masterLeft = members.some((m) => Number(m.visitId) === team.masterVisitId && m.leftAt !== null);
    if (masterLeft && needPrepay > 0) {
      const t = await teamDueOf(
        tx,
        deps,
        members.map((m) => Number(m.visitId)),
        at,
        team,
      );
      needPrepay = Math.min(needPrepay, Math.max(0, t.due - t.paid));
    }
  }
  // CX24：负责人已先离场的团，带上挂主合计与保额（超出时页面提醒）
  const exposure = await teamExposureOf(tx, deps, team.groupId, at);
  return {
    ...base,
    dealPrice: v.deal?.price ?? null,
    lines,
    masterAmount,
    selfAmount,
    selfFee,
    groupBuys: groupBuys.items.map((h) => ({ holdId: h.id, code: h.code, amount: h.amount })),
    groupBuyAmount: groupBuys.total,
    memberDiscount,
    prepaid,
    prepaidRoundOff,
    teamDue,
    teamPrepaid,
    needPrepay,
    blockers,
    ...(master ? { noTicketTags, estimate } : {}),
    exposure,
  };
}

/**
 * CX100：登记的团购券、CX104：会员折扣为什么不能这样离场——
 *   · 券抵不到自己付的部分（只抵挂主的、全部挂主的团、前一张已经抵完）：带着离场，最后一起结账就抵到主手牌的头上了，先撤掉；
 *   · 之前收过预付，加上会员折扣省的（off）、券抵的比自己付的还多：多的那些会落到主手牌那一单上，先退预付（或撤券）。
 */
function couponBlockers(g: ReturnType<typeof applyGroupBuys>, o: { selfAmount: number; off: number; paid: number }): string[] {
  const out = g.items.flatMap((h) => (h.amount === 0 ? [`团购券 尾号 ${h.code.slice(-4)} 抵不到自己付的部分，先撤掉它再结（挂主的不用团员的券抵）`] : []));
  const over = o.paid + o.off + g.total - o.selfAmount;
  if (o.off + g.total > 0 && over > 0) {
    const less = [...(o.off > 0 ? [`会员折扣省的 ${formatYuan(o.off)}`] : []), ...(g.total > 0 ? [`团购券抵的 ${formatYuan(g.total)}`] : [])].join('、');
    out.push(`已预付 ${formatYuan(o.paid)}，加上${less}，比自己付的多 ${formatYuan(over)}：先退预付${g.total > 0 ? '，或撤掉团购券' : ''}再结`);
  }
  return out;
}

/**
 * CX100：离场那一刻每张券抵了他自己付的多少，记在登记上（按 id 升序；来访已锁，登记、撤掉、结账都先锁来访），最后一起结账照这个数抵。
 * 只记这一次：一次来访只离场一次，反结账也不改
 */
async function saveLeaveCoupons(tx: Tx, s: Pick<TeamSplit, 'groupBuys'>): Promise<NonNullable<TeamSplit['groupBuys']>> {
  const used = s.groupBuys ?? [];
  for (const h of used) await tx`UPDATE visit_group_buys SET leave_cents = ${h.amount} WHERE id = ${h.holdId} AND status = 'active'`;
  return used;
}

/** 收的钱对不上时写清要收多少是怎么来的：会员折扣省了多少、团购券抵了多少、抹了多少零（都没有为空串） */
const collectNote = (off: number, coupon: number, roundOff: number): string => {
  const parts = [...(off > 0 ? [`会员折扣省 ${formatYuan(off)}`] : []), ...(coupon > 0 ? [`团购券抵 ${formatYuan(coupon)}`] : []), ...(roundOff > 0 ? [`抹零 ${formatYuan(roundOff)}`] : [])];
  return parts.length ? `（${parts.join('，')}）` : '';
};

/**
 * CX104：收完钱再核对一次折扣——存的那一份只挡得住改这位会员、这项权益，收钱的这一会儿正好发布了更省的另一项，就会收一个数、按另一个数结：
 * 整笔回滚，请刷新重办。刷会员卡的（CX103）挪到扣钱以前核对：扣储值会当场升阶、折扣跟着变大，收完再比的话这位会员永远离不了场；
 * 存的、收的、最后结账照的都是扣钱以前那一份，钱不会错
 */
function assertSameDiscount(after: TeamSplit, before: LeaveMemberDiscount | null | undefined): void {
  const [now, was] = [after.memberDiscount?.amount ?? 0, before?.amount ?? 0];
  if (now === was) return;
  throw conflict('TEAM_SPLIT_CHANGED', `手牌 ${after.tagCode} 的会员折扣刚刚有变化：原来省 ${formatYuan(was)}、现在省 ${formatYuan(now)}，请刷新后重新确认`, {
    tagCode: after.tagCode,
    memberDiscount: now,
  });
}

/** 审计里记的会员折扣（哪几行折到了在 team_leave_discounts 里） */
const auditDiscount = ({ memberId, benefitId, version, rate, base, amount }: LeaveMemberDiscount) => ({ memberId, benefitId, version, rate, base, amount });

/**
 * 先离场前要先收尾的（团员离场、代付离场共用，与结账前一样）：没选票种；押着的现金类押金（是押金不是预付：要当面退给客人，不跟着别人结）；
 * 在钟的钟单、住着的客房、房态中心还登记着的房间（房费按结账那一刻算，离场以后会接着涨，Codex 审查 0fc9eca）、开着的使用单。
 * 返回拦截与这张押着的押金、预付（调用方已锁住这张来访）
 */
export async function leaveChoresOf(tx: Tx, o: { visitId: number; tagCode: string; needsTicket: boolean }, at: Date) {
  const blockers: string[] = [];
  const { visitId, tagCode } = o;
  if (o.needsTicket) blockers.push(`手牌 ${tagCode} 还没选票种，先补选票种`);
  const held = await depositsOf(tx, [visitId], true);
  const cashDeposit = held.find((d) => d.method !== 'wallet' && (d.kind ?? 'deposit') === 'deposit');
  if (cashDeposit) blockers.push(`手牌 ${tagCode} 还押着押金 ${cashDeposit.depositNo}（${formatYuan(cashDeposit.amount)}），离场前先退给客人`);
  const [session] = await openSessionsOf(tx, [visitId]);
  if (session) blockers.push(`手牌 ${tagCode} 还有钟单 ${session.sessionNo}（${session.techNo} 号 ${session.techName}）没下钟，先到钟房处理`);
  const [room] = await tx<{ roomNo: string }[]>`SELECT r.room_no FROM room_stays s JOIN rooms r ON r.id = s.room_id WHERE s.visit_id = ${visitId} AND s.status = 'open' LIMIT 1`;
  if (room) blockers.push(`手牌 ${tagCode} 还住着客房 ${room.roomNo}，先退房`);
  const [reg] = await tx<{ code: string }[]>`
    SELECT sp.code FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id WHERE r.visit_id = ${visitId} AND r.status = 'open' ORDER BY r.id LIMIT 1`;
  if (reg) blockers.push(`手牌 ${tagCode} 还登记在房间 ${reg.code}（房态中心），先在房态中心退房`);
  const [usage] = await openUsagesOf(tx, [visitId], at);
  if (usage) blockers.push(usage.guest ? `手牌 ${tagCode} 还在 ${usage.spaceName} 按人计时，先在房态移出、把房费挂上` : `手牌 ${tagCode} 还开着 ${usage.spaceName} 的使用单，先结束使用`);
  return { blockers, held };
}

/** 团员离场前核对代付（店主 2026-12-16 代付离场「团队不能」）：这张由别人代付、或正替在店的别人付的，先撤销代付 */
async function payByLinksOf(tx: Tx, visitId: number, tagCode: string): Promise<string[]> {
  const [r] = await tx<{ payerCode: string | null; payeeCode: string | null }[]>`
    SELECT (SELECT h.code FROM visits p JOIN hand_tags h ON h.id = p.tag_id WHERE p.id = v.pay_by_visit_id AND p.status = 'open') AS payer_code,
           (SELECT h.code FROM visits f JOIN hand_tags h ON h.id = f.tag_id WHERE f.pay_by_visit_id = v.id AND f.status = 'open' ORDER BY f.id LIMIT 1) AS payee_code
    FROM visits v WHERE v.id = ${visitId}`;
  const out: string[] = [];
  if (r?.payerCode) out.push(`手牌 ${tagCode} 由 ${r.payerCode} 代付：团员离场前先在这张牌上按 F7 撤销代付`);
  if (r?.payeeCode) out.push(`手牌 ${r.payeeCode} 由 ${tagCode} 代付：团员离场前先撤销代付，或让 ${r.payeeCode} 一起结`);
  return out;
}

/** 一张牌的拦截写明是哪张（有的原句没写牌号） */
const withTag = (tagCode: string, msg: string) => (msg.includes(tagCode) ? msg : `手牌 ${tagCode}：${msg}`);

/**
 * CX78、CX80（店主 2026-12-12）：勾的几张团员一起离场的核对（只读，在调用方的事务里；离场时锁住以后再调一次）。
 * 每张照 teamSplitOf；整笔的拦截：跨团、勾了主手牌、勾的就是团里最后还在店的几位（一张时 teamSplitOf 已拦）。
 * 主手牌已先走、部分自付的团，几张合起来按全团还差的封顶（capByTeamGap，与一张一张办同一个数）。有一张不在团里返回 null
 */
export async function teamLeavePlanOf(tx: Tx, deps: Deps, visitIds: readonly number[], at: Date): Promise<TeamLeavePlan | null> {
  const splits: TeamSplit[] = [];
  for (const id of visitIds) {
    const s = await teamSplitOf(tx, deps, id, at);
    if (!s) return null;
    splits.push(s);
  }
  const blockers: string[] = [];
  if (new Set(splits.map((s) => s.groupId)).size > 1) blockers.push('勾的手牌不在同一个团里，分开办团员先走');
  for (const s of splits) {
    if (s.master) blockers.push(`手牌 ${s.tagCode} 是主手牌：勾了主手牌就是整团一起结账，不是团员先走`);
    for (const b of s.blockers) blockers.push(withTag(s.tagCode, b));
  }
  const ids = new Set(splits.map((s) => s.visitId));
  if (splits.length > 1 && !splits[0]!.members.some((m) => !m.left && !ids.has(m.visitId))) {
    blockers.push(`手牌 ${splits.map((s) => s.tagCode).join('、')} 是团里最后还在店的几位，请团队一起买单`);
  }
  let pays = splits.map((s) => s.needPrepay);
  // 主手牌已先走、部分自付的团：单张的 needPrepay 各自按全团还差的封顶，几张加起来会超——照一张一张办的先后重新分
  const first = splits[0]!;
  const masterLeft = first.members.some((m) => m.master && m.left);
  if (splits.length > 1 && masterLeft && first.payMode === 'partial_self' && blockers.length === 0) {
    const selfNeeds = splits.map((s) => Math.max(0, selfNetOf(s) - (s.groupBuyAmount ?? 0) - s.prepaid - (s.prepaidRoundOff ?? 0)));
    if (selfNeeds.some((n) => n > 0)) {
      const t = await teamDueOf(
        tx,
        deps,
        first.members.map((m) => m.visitId),
        at,
        (await teamOf(tx, first.visitId))!,
      );
      pays = capByTeamGap(selfNeeds, t.due - t.paid);
    }
  }
  const sum = (f: (s: TeamSplit) => number) => splits.reduce((n, s) => n + f(s), 0);
  const needPrepay = pays.reduce((n, p) => n + p, 0);
  // CX95：团员结账照门店的自动抹零收（几张合起来抹一次，零头按张记）；主手牌先走收定金不抹
  const roundOffs = splits.some((s) => s.master) ? pays.map(() => 0) : leaveRoundOffs(pays, (await loadFrontdeskRules(tx)).roundOff);
  const roundOff = roundOffs.reduce((n, r) => n + r, 0);
  return {
    splits,
    pays,
    needPrepay,
    roundOffs,
    roundOff,
    collect: needPrepay - roundOff,
    masterAmount: sum((s) => s.masterAmount),
    selfAmount: sum((s) => s.selfAmount),
    groupBuyAmount: sum((s) => s.groupBuyAmount ?? 0),
    memberDiscountAmount: sum((s) => s.memberDiscount?.amount ?? 0),
    blockers: [...new Set(blockers)],
  };
}

/** 离场收回手牌时换牌记录的原因（CX97：反结账重结的另写一句，操作记录里看得出来） */
const TAG_RELEASE_REASON = '团队成员先离场，手牌收回';
const TAG_RELEASE_REASON_REOPENED = '反结账重结的团员结账，手牌收回';

export interface HeldTag {
  id: number;
  storeId: number;
  code: string;
  zone: string;
  kind: string;
  vipLevel: number | null;
  isSynthetic: boolean;
}

/**
 * 离场占位牌（1205-11）：牌号「原牌号离」，同一张实体手牌第二次起「离2」「离3」……（一次离场一张，不重复用）；分区、柜型照抄（自检核对分区），
 * 停用、标已删除、没有芯片号（手牌池、手牌管理、柜况、导入都不列，发不出去）。调用方已锁住实体手牌：同一张牌的占位牌一张一张建，
 * 牌号不会撞（别的手牌的牌号不同，「离」前面的部分就不同）
 */
async function insertPlaceholder(tx: Tx, tag: HeldTag, staffId: number, at: Date): Promise<{ id: number; code: string }> {
  const prefix = `${tag.code}${TAG_PLACEHOLDER_MARK}`;
  const used = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE store_id = ${tag.storeId} AND code LIKE ${`${prefix}%`}`;
  const n = used.reduce((max, r) => Math.max(max, r.code === prefix ? 1 : Number(r.code.slice(prefix.length)) || 0), 0);
  const code = n === 0 ? prefix : `${prefix}${n + 1}`;
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO hand_tags (store_id, code, zone, kind, vip_level, active, is_synthetic, placeholder_of, deleted_at, deleted_by)
    VALUES (${tag.storeId}, ${code}, ${tag.zone}, ${tag.kind}, ${tag.vipLevel}, false, ${tag.isSynthetic}, ${tag.id}, ${at}, ${staffId})
    RETURNING id`;
  return { id: Number(row!.id), code };
}

/**
 * 写离场（一张、几张一起都走这里）：1205-11 不是主手牌的成员手牌收回（换到一张离场占位牌上，实体手牌马上能再发）；
 * 离场时间、门票计到此刻、账单锁住（已锁着的照旧）；收回的记一条换牌记录。调用方已锁住这张手牌与来访。
 * CX97：反结账重结的（门票计到的时间已经有了）门票不动，离场时刻就记成它（来访保护函数 851 那一版只许这样写）；锁单、占位牌、换牌照此刻记
 */
export async function markLeft(
  tx: Tx,
  o: { visitId: number; tag: HeldTag; master: boolean; reopened: boolean; at: Date; actorId: number; why?: { lock: string; release: string } },
): Promise<{ id: number; code: string } | null> {
  const placeholder = o.master ? null : await insertPlaceholder(tx, o.tag, o.actorId, o.at);
  // 来访保护函数只在这个事务里（yuzu.team_leave = on）许写离场与门票计到的时间
  await tx`SELECT set_config('yuzu.team_leave', 'on', true)`;
  // SET 右边读的都是改之前的值：门票计到的时间没写过的写此刻，写过的（反结账重结）不变，离场时刻与它相同
  await tx`
    UPDATE visits SET team_left_at = coalesce(ticket_end_at, ${o.at}), team_left_by = ${o.actorId}, ticket_end_at = coalesce(ticket_end_at, ${o.at}),
                      bill_locked_at = coalesce(bill_locked_at, ${o.at}), bill_locked_by = coalesce(bill_locked_by, ${o.actorId}),
                      bill_lock_reason = CASE WHEN bill_locked_at IS NULL THEN ${o.why?.lock ?? '团队成员已离场'} ELSE bill_lock_reason END,
                      tag_id = ${placeholder?.id ?? o.tag.id}
    WHERE id = ${o.visitId}`;
  await tx`SELECT set_config('yuzu.team_leave', 'off', true)`;
  if (placeholder) {
    // 换牌记录（同换牌）：操作记录里写「换牌 A012 → A012离」，按手牌核对来访时段（自检 ⑩、补录）也照它分段
    await tx`
      INSERT INTO visit_tag_changes (visit_id, from_tag_id, to_tag_id, reason, old_tag_locked, operator_id, created_at)
      VALUES (${o.visitId}, ${o.tag.id}, ${placeholder.id}, ${o.why?.release ?? (o.reopened ? TAG_RELEASE_REASON_REOPENED : TAG_RELEASE_REASON)}, false, ${o.actorId}, ${o.at})`;
  }
  return placeholder;
}

/** 离场收的一笔，核对过、可以记成预付的：扫码的参考号换成支付方单号，港元带折合与找零（没收港元为空），挂账的带协议单位、参考号是签单人，会员卡的带是哪位 */
interface LeaveTender {
  method: HeldDepositMethod;
  amount: number;
  ref: string;
  payTxId?: number;
  fx?: HkdPaid;
  arAccountId?: number;
  memberId?: number;
}

/** 挂账要「挂账」权限、刷会员卡要「登记消费扣款」权限（与普通结账 splitPayments 同一句） */
function assertLeaveRights(payments: readonly LeavePay[] | undefined, actor: OpContext['actor']): void {
  if (payments?.some((p) => p.method === 'on_account') && !can(actor, 'frontdesk.onAccount')) throw forbidden('当前岗位不能挂账，请值班经理以上结账');
  if (payments?.some((p) => p.method === 'wallet') && !can(actor, 'consume.create')) throw forbidden('当前岗位不能用会员储值收款');
}

/** 会员卡付的那一段记成预付要的：扣哪位、扣多少本金赠金、享受的会员折扣（这张手牌省的，按这一段占折后应付多少分）；别的方式为空 */
function walletPart(p: LeaveTender, s: TeamSplit, roundOff: number, amount: number, expectedSplit: { principal: number; bonus: number } | undefined) {
  if (p.memberId === undefined || !expectedSplit) return null;
  const off = s.memberDiscount?.amount ?? 0;
  return { expectedSplit, leaveWallet: { memberId: p.memberId, discountSaved: discountShare(off, amount, s.selfAmount - off - roundOff) } };
}

/**
 * 离场收的几笔在记成预付之前先核对（一张、几张一起都走这里；来访已锁、金额已对上）。先按门店此刻的汇率核对港元（不加锁），再锁协议单位一行，
 * 最后按交易 id 升序锁扫码的那几笔；都早于押金取号——结账是「协议单位 → 扫码交易 → 替买单不离场的手牌取押金号」，反过来两边会互相等。
 * CX89（店主 2026-12-13「团员正常买单离场，只付他自己该付的部分」，收款方式「和普通买单完全一样」）：团员离场时收的钱照普通买单的规矩核对——
 * 手工登记的微信、支付宝在扫码通道正常时不收（CX74，与结账同一个开关）；扫码收的那几笔在锁住来访以后按交易 id 升序锁住核对：到账、没用过、
 * 没退过、方式与金额一致、是这几张牌扫的（别的手牌扫的钱不能挪来，CX54），记成被这次离场用掉（迁移 943，consumed_id 是第一张牌的来访）。
 * 负责人先走的定金照原来的问法收，不收扫码、不管手工登记的开关。
 * CX100（店主 2026-12-18「港元：汇率与找零照普通结账」）：团员的现金能收港元，汇率、够不够付、找零与结账同一个函数（hkdOf）；负责人的定金照旧只收人民币
 * CX100（店主 2026-12-18「挂账：挂到协议单位，选单位与额度照普通结账」）：核对与结账同一个函数（lockAccountForCharge），这时只占额度、不生成应收；
 * 负责人的定金不挂账
 */
async function prepareLeaveTenders(
  tx: Tx,
  deps: Deps,
  a: { payments: readonly LeavePay[]; visitIds: readonly number[]; leadId: number; master: boolean; ctx: OpContext; date: string },
): Promise<LeaveTender[]> {
  if (a.master) {
    const cash = a.payments.flatMap((p) => (p.method === 'on_account' || p.method === 'wallet' ? [] : [p]));
    if (cash.length < a.payments.length) throw unprocessable('TEAM_LEAVE_ACCOUNT_MASTER', '负责人先走的定金不能挂账：请收现金、银行卡，或手工登记微信、支付宝');
    if (cash.some((p) => p.payTxId)) throw unprocessable('TEAM_LEAVE_SCAN_MASTER', '负责人先走的定金不能扫码收：请收现金、银行卡，或手工登记微信、支付宝');
    if (cash.some((p) => p.hkd)) throw unprocessable('TEAM_LEAVE_HKD_MASTER', '负责人先走的定金不能收港元：请收人民币现金、银行卡，或手工登记微信、支付宝');
    return cash.map((p) => ({ method: p.method, amount: p.amount, ref: p.ref }));
  }
  const cash = a.payments.flatMap((p) => (p.method === 'on_account' || p.method === 'wallet' ? [] : [p]));
  const rate = cash.some((p) => p.hkd) ? (await loadFrontdeskRules(tx)).hkdRatePpm : null;
  const fx = a.payments.map((p) => ('hkd' in p && p.hkd ? hkdOf(rate, p.amount, p.hkd) : undefined));
  for (const p of a.payments) if (p.method === 'on_account') await lockAccountForCharge(tx, p.accountId, p.amount); // 一次最多一笔
  const scanRefs = await claimPrepayScans(tx, deps, { payments: cash, visitIds: a.visitIds, kind: 'team_leave', consumedId: a.leadId, actor: a.ctx.actor, date: a.date });
  return a.payments.map(
    (p, i): LeaveTender =>
      p.method === 'on_account'
        ? { method: p.method, amount: p.amount, ref: p.signer, arAccountId: p.accountId }
        : p.method === 'wallet'
          ? { method: p.method, amount: p.amount, ref: '', memberId: p.memberId }
          : {
              method: p.method,
              amount: p.amount,
              ref: p.payTxId ? scanRefs.get(p.payTxId)!.slice(0, 64) : p.ref,
              ...(p.payTxId ? { payTxId: p.payTxId } : {}),
              ...(fx[i] ? { fx: fx[i] } : {}),
            },
  );
}

/** 办离场：返回这张手牌的来访详情 */
export async function teamLeave(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const input = parse(TeamLeaveInput, raw);
  assertLeaveRights(input.payments, ctx.actor);
  if (input.with) return teamLeaveTogether(deps, visitId, input as TeamLeaveData & { with: NonNullable<TeamLeaveData['with']> }, ctx);
  const { clientKey: key, payments, expectedMaster, expectedSelf } = input;
  // 不带收款、不带核对金额的与 8.3.39 的请求完全一样（摘要不变，升级前没收到结果的原样重提照样对得上）
  const requestHash = hashRequest({
    op: 'team_leave',
    visitId,
    ...(payments ? { payments: withoutPins(payments) } : {}),
    ...(expectedMaster !== undefined ? { expectedMaster } : {}),
    ...(expectedSelf !== undefined ? { expectedSelf } : {}),
  });
  const pinProofs = await prepareLeaveCards(deps, { key, opType: 'team_leave', requestHash }, payments, ctx.at ?? new Date());
  // CX20 / CX23：这一次一起收钱的，收款开始时经办人所在的班次（入账前已交班则整笔拒绝，同收押金）
  const seenShift = payments ? await openShiftOf(deps.sql, ctx.actor.id) : null;
  let overage = false;
  let releasedTagId: number | null = null;
  const singleRun = await runIdempotent(deps, { key, opType: 'team_leave', requestHash }, async (tx) => {
    overage = false;
    releasedTagId = null;
    const at = ctx.at ?? new Date();
    // 收钱的先对班次加共享锁（与收押金、结账同一协议），再锁手牌、同行组、来访
    const shiftId = payments ? await lockPaymentShift(tx, ctx.actor.id, seenShift) : null;
    // 手牌 → 同行组 → 这个团在店的来访（id 升序）：手牌与发牌、换牌同一个方向，同行组 → 来访与结账同一个顺序，两边排队
    const [peek] = await tx<{ groupId: number | null; tagId: number }[]>`SELECT group_id, tag_id FROM visits WHERE id = ${visitId} AND store_id = ${currentStoreId()}`;
    if (!peek) throw notFound('来访记录不存在，请刷新后重试');
    if (peek.groupId === null) throw conflict('NOT_TEAM', '这张手牌不在团队里，照常结账');
    const [tag] = await tx<HeldTag[]>`SELECT id, store_id, code, zone, kind, vip_level, is_synthetic FROM hand_tags WHERE id = ${peek.tagId} FOR UPDATE`;
    await lockGroups(tx, [peek.groupId]);
    const mates = await tx<{ id: number }[]>`SELECT id FROM visits WHERE group_id = ${peek.groupId} AND status = 'open'`;
    const locked = await lockVisits(tx, [visitId, ...mates.map((m) => Number(m.id))]);
    const me = locked.get(visitId)!;
    assertOpen(me);
    // 锁住以后再核对：同行组没变、这期间没换过牌（换牌先锁手牌，换走了的这里看得到）
    if (me.groupId !== peek.groupId || Number(me.tagId) !== Number(peek.tagId)) throw conflict('VISIT_CHANGED', '同行组或手牌刚刚有变化，请刷新后重试');
    let split = await teamSplitOf(tx, deps, visitId, at);
    if (!split) throw conflict('NOT_TEAM', '这张手牌不在团队里，照常结账');
    // CX104：照它收钱、也照它存的那一份。先存再收：外键要对会员一行加共享锁，会员在来访之后、协议单位与押金取号之前（docs/LOCKING.md）
    const discount = split.memberDiscount;
    if (split.blockers.length) throw conflict('TEAM_LEAVE_BLOCKED', split.blockers[0]!, { blockers: split.blockers });
    // CX20：页面写的「转给主手牌 ¥x、自己付 ¥y」要与此刻的对得上（中间又挂了账、门票跳了档的，刷新再办）
    if ((expectedMaster !== undefined && expectedMaster !== split.masterAmount) || (expectedSelf !== undefined && expectedSelf !== split.selfAmount)) {
      throw conflict('TEAM_SPLIT_CHANGED', `分账刚刚有变化：现在转给主手牌 ${formatYuan(split.masterAmount)}、自己付 ${formatYuan(split.selfAmount)}，请核对后重新确认`, {
        masterAmount: split.masterAmount,
        selfAmount: split.selfAmount,
      });
    }
    // 收钱、存券抵了多少都照这一刻的分账：刷会员卡会当场升阶（CX103），收完再算折扣可能更大、券就抵得少了
    const asked = split;
    const day = await businessDate(tx, deps, at);
    let collected: { depositIds: number[]; total: number; roundOff: number } | null = null;
    let roundOff = 0;
    let cards: Awaited<ReturnType<typeof takeLeaveCards>> = [];
    if (payments) {
      const total = payments.reduce((n, p) => n + p.amount, 0);
      if (split.needPrepay === 0) throw unprocessable('TEAM_LEAVE_NO_PAY', '这张手牌离场不用收钱，直接离场');
      // CX95：成员照门店的自动抹零收（锁住以后读的规则；与离场核对 teamLeavePlanOf 同一个算法），抹掉的零头记在第一笔预付上；主手牌的定金不抹
      roundOff = split.master ? 0 : leaveRoundOffs([split.needPrepay], (await loadFrontdeskRules(tx)).roundOff)[0]!;
      const collect = split.needPrepay - roundOff;
      // 成员：自付的部分照此刻还差的收（抹零以后），不多不少（CX20「自付的自己付」）；主手牌：定金不能少于估的数，可以多收（CX23）
      if (split.master ? total < split.needPrepay : total !== collect) {
        throw conflict(
          'PREPAY_REQUIRED',
          split.master
            ? `定金不能少于估的数：还差 ${formatYuan(split.needPrepay)}，这次收 ${formatYuan(total)}；可以多收、不能少收`
            : `自付的部分现在要收 ${formatYuan(collect)}${collectNote(discount?.amount ?? 0, split.groupBuyAmount ?? 0, roundOff)}，这次收 ${formatYuan(total)} 对不上，请刷新后重新确认`,
          { needPrepay: split.needPrepay, roundOff, collect },
        );
      }
      // CX103：刷会员卡的先锁好会员、核对余额，算出从卡里扣多少本金、多少赠金
      cards = await takeLeaveCards(tx, deps, { payments, dues: [collect], visits: [me], discountMembers: [discount?.memberId], master: split.master, shiftId, date: day, at, ctx });
    }
    await saveLeaveDiscount(tx, { visitId, discount, key, date: day, staffId: ctx.actor.id, at });
    if (payments) {
      // CX89：扫码收的先锁住核对、记成被这次离场用掉；手工登记的微信、支付宝照结账的开关；CX100：港元按此刻的汇率核对，挂账核对单位与额度
      const tenders = await prepareLeaveTenders(tx, deps, { payments, visitIds: [visitId], leadId: visitId, master: split.master, ctx, date: day });
      if (cards.length) assertSameDiscount((await teamSplitOf(tx, deps, visitId, at))!, discount);
      // 记成这张牌的预付（成员「预付当前消费」、主手牌「团队主牌预付」），最后一起结账时照押金抵扣；每笔押金的编号由操作编号推出来
      const kind = split.prepayKind;
      const depositIds: number[] = [];
      for (const [i, p] of tenders.entries()) {
        const wallet = walletPart(p, asked, roundOff, p.amount, cards[i]);
        depositIds.push(
          await insertDeposit(tx, deps, {
            visit: me,
            input: {
              clientKey: key,
              amount: p.amount,
              method: p.method,
              reason: kind === 'group_master_prepay' ? TAG_DEPOSIT_KIND_LABELS[kind] : PREPAY_REASON,
              ref: p.ref,
              kind,
              payerNote: kind === 'group_master_prepay' ? '负责人先离场的定金' : '团员离场自付',
              ...(wallet ? { expectedSplit: wallet.expectedSplit } : {}),
            },
            key: derivedKey(key, `team-leave:${i}`),
            shiftId,
            at,
            ctx,
            ...(wallet ? { leaveWallet: wallet.leaveWallet, pinProofs } : {}),
            ...(p.payTxId ? { link: { checkoutId: null, payTxId: p.payTxId } } : {}),
            ...(p.fx ? { fx: p.fx } : {}),
            ...(p.arAccountId ? { arAccountId: p.arAccountId } : {}),
            ...(i === 0 && roundOff > 0 ? { roundOff } : {}),
          }),
        );
      }
      collected = { depositIds, total: tenders.reduce((n, p) => n + p.amount, 0), roundOff };
      split = (await teamSplitOf(tx, deps, visitId, at))!;
      if (!cards.length) assertSameDiscount(split, discount);
    }
    // 刷过会员卡的不看收完再算的「还差」：当场升了阶、折扣跟着变，算出来的不是收钱时那一份；收的数在上面已经按收钱以前的核对到分
    if (split.needPrepay > 0 && !cards.length) {
      const what = split.master
        ? `主手牌先走要先收定金：估 ${formatYuan(split.estimate?.amount ?? split.teamDue ?? 0)}（全团此刻应收 ${formatYuan(split.teamDue ?? 0)}${split.estimate?.perPerson ? `，套餐 ${formatYuan(split.estimate.perPerson)} × ${split.estimate.headcount} 人` : ''}），已预付 ${formatYuan(split.teamPrepaid ?? 0)}，还差 ${formatYuan(split.needPrepay)}`
        : `自付的部分 ${formatYuan(split.selfAmount)}${collectNote(discount?.amount ?? 0, split.groupBuyAmount ?? 0, 0)}，已预付 ${formatYuan(split.prepaid)}，还差 ${formatYuan(split.needPrepay)}`;
      throw conflict('PREPAY_REQUIRED', `${what}；在离场时一起收，再离场`, { needPrepay: split.needPrepay });
    }
    const coupons = await saveLeaveCoupons(tx, asked);
    const placeholder = await markLeft(tx, { visitId, tag: tag!, master: split.master, reopened: !!split.ticketFixedAt, at, actorId: ctx.actor.id });
    if (placeholder) releasedTagId = Number(tag!.id);
    // CX24：负责人已先离场（含这一次就是负责人走）的团，挂主超出定金 + 预授权的通知值班经理（每个团一次，只提醒、不拦）
    overage = await alertOverage(tx, peek.groupId, await teamExposureOf(tx, deps, peek.groupId, at), { visitId });
    await saveKey(tx, key, 'team_leave', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_team_leave',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        visitNo: me.visitNo,
        tagCode: split.tagCode,
        bookingNo: split.bookingNo,
        teamName: split.teamName,
        payMode: split.payMode,
        master: split.master,
        masterAmount: split.masterAmount,
        selfAmount: split.selfAmount,
        prepaid: split.prepaid,
        ...(split.master ? { teamDue: split.teamDue, teamPrepaid: split.teamPrepaid, ...(split.estimate ? { estimate: split.estimate.amount } : {}) } : {}),
        ...(collected ? { collected: collected.total, depositIds: collected.depositIds, ...(collected.roundOff > 0 ? { roundOff: collected.roundOff } : {}) } : {}),
        ...(coupons.length ? { groupBuys: coupons } : {}),
        ...(discount ? { memberDiscount: auditDiscount(discount) } : {}),
        ...(placeholder ? { releasedTag: tag!.code, placeholder: placeholder.code } : {}),
        ...(split.ticketFixedAt ? { reopenedTicketEndAt: split.ticketFixedAt } : {}),
        ...(overage ? { overageAlerted: true } : {}),
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    if (releasedTagId !== null) {
      const staged = await stageClothesSyncTx(tx, deps, [{ tagId: releasedTagId, mode: 'free', source: 'team_leave', reason: '团员先走收牌关锁' }]);
      releasedTagId = staged[0] ?? null;
    }
    return visitId;
  });
  if (!singleRun.replayed && releasedTagId !== null) dispatchClothesSync(deps, [releasedTagId]);
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

/**
 * CX80（店主 2026-12-12）：几张团员一起离场——一个操作编号、一个事务。挂主的（含套餐份）留在团里由主手牌最后结；自付的合计一次收，
 * 按张拆成各张自己的「预付当前消费」（押金单号由操作编号与来访编号推出来）；几张一起停表、收牌、各记审计。
 * 加锁同一张时的顺序（docs/LOCKING.md）：班次（带收款时）→ 这几张现在的手牌（id 升序）→ 同行组 → 这个团在店的来访（id 升序）。
 * 锁住以后按此刻重算（teamLeavePlanOf）：有一张办不了整笔拒绝（CX81），页面看到的分账对不上、收的钱多了少了都拒绝
 */
async function teamLeaveTogether(deps: Deps, leadId: number, input: TeamLeaveData & { with: NonNullable<TeamLeaveData['with']> }, ctx: OpContext) {
  const { clientKey: key, payments, expectedMaster, expectedSelf } = input;
  const cards = [{ visitId: leadId, expectedMaster, expectedSelf }, ...input.with];
  const ids = cards.map((c) => c.visitId);
  if (new Set(ids).size !== ids.length) throw unprocessable('TEAM_LEAVE_DUPLICATE', '同一张手牌写了两次，请刷新后重试');
  const requestHash = hashRequest({
    op: 'team_leave',
    visitId: leadId,
    with: input.with,
    ...(payments ? { payments: withoutPins(payments) } : {}),
    ...(expectedMaster !== undefined ? { expectedMaster } : {}),
    ...(expectedSelf !== undefined ? { expectedSelf } : {}),
  });
  const pinProofs = await prepareLeaveCards(deps, { key, opType: 'team_leave', requestHash }, payments, ctx.at ?? new Date());
  const seenShift = payments ? await openShiftOf(deps.sql, ctx.actor.id) : null;
  let releasedTagIds: number[] = [];
  const batchRun = await runIdempotent(deps, { key, opType: 'team_leave', requestHash }, async (tx) => {
    releasedTagIds = [];
    const at = ctx.at ?? new Date();
    const shiftId = payments ? await lockPaymentShift(tx, ctx.actor.id, seenShift) : null;
    const peeks = await tx<{ id: number; groupId: number | null; tagId: number }[]>`
      SELECT id, group_id, tag_id FROM visits WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()}`;
    if (peeks.length !== ids.length) throw notFound('来访记录不存在，请刷新后重试');
    const groupId = peeks[0]!.groupId;
    if (peeks.some((p) => p.groupId === null)) throw conflict('NOT_TEAM', '勾的手牌有不在团队里的，照常结账');
    if (peeks.some((p) => p.groupId !== groupId)) throw conflict('TEAM_LEAVE_MIXED', '勾的手牌不在同一个团里，分开办团员先走');
    // 手牌一次锁这几张（id 升序，与反结账锁几张手牌同一个方向）→ 同行组 → 这个团在店的来访（id 升序）
    const tagIds = [...new Set(peeks.map((p) => Number(p.tagId)))].sort((a, b) => a - b);
    const tags = await tx<HeldTag[]>`
      SELECT id, store_id, code, zone, kind, vip_level, is_synthetic FROM hand_tags WHERE id IN ${tx(tagIds)} ORDER BY id FOR UPDATE`;
    await lockGroups(tx, [groupId]);
    const mates = await tx<{ id: number }[]>`SELECT id FROM visits WHERE group_id = ${groupId} AND status = 'open'`;
    const locked = await lockVisits(tx, [...ids, ...mates.map((m) => Number(m.id))]);
    for (const p of peeks) {
      const me = locked.get(Number(p.id));
      if (!me) throw notFound('来访记录不存在，请刷新后重试');
      assertOpen(me);
      // 锁住以后再核对：同行组没变、这期间没换过牌
      if (me.groupId !== groupId || Number(me.tagId) !== Number(p.tagId)) throw conflict('VISIT_CHANGED', '同行组或手牌刚刚有变化，请刷新后重试');
    }
    const plan = await teamLeavePlanOf(tx, deps, ids, at);
    if (!plan) throw conflict('NOT_TEAM', '勾的手牌有不在团队里的，照常结账');
    if (plan.splits.some((s) => s.master)) throw conflict('TEAM_LEAVE_MASTER', plan.blockers.find((b) => b.includes('主手牌')) ?? '勾了主手牌就是整团一起结账', { blockers: plan.blockers });
    if (plan.blockers.length) throw conflict('TEAM_LEAVE_BLOCKED', plan.blockers[0]!, { blockers: plan.blockers });
    // 页面写的每张「转给主手牌 ¥x、自己付 ¥y」要与此刻的对得上
    plan.splits.forEach((s, i) => {
      const c = cards[i]!;
      if ((c.expectedMaster !== undefined && c.expectedMaster !== s.masterAmount) || (c.expectedSelf !== undefined && c.expectedSelf !== s.selfAmount)) {
        throw conflict('TEAM_SPLIT_CHANGED', `手牌 ${s.tagCode} 的分账刚刚有变化：现在转给主手牌 ${formatYuan(s.masterAmount)}、自己付 ${formatYuan(s.selfAmount)}，请核对后重新确认`, {
          tagCode: s.tagCode,
          masterAmount: s.masterAmount,
          selfAmount: s.selfAmount,
        });
      }
    });
    const total = (payments ?? []).reduce((n, p) => n + p.amount, 0);
    if (payments && plan.needPrepay === 0) throw unprocessable('TEAM_LEAVE_NO_PAY', '这几张离场不用收钱，直接离场');
    // CX95：照门店的自动抹零收（teamLeavePlanOf 锁住以后按此刻的规则算好），抹掉的零头记在各张的第一笔预付上
    const roundOffs = plan.roundOffs ?? plan.pays.map(() => 0);
    const collect = plan.collect ?? plan.needPrepay;
    if (total !== collect) {
      throw conflict(
        'PREPAY_REQUIRED',
        `这几张自付的现在一共要收 ${formatYuan(collect)}${collectNote(plan.memberDiscountAmount ?? 0, plan.groupBuyAmount ?? 0, plan.roundOff ?? 0)}，这次收 ${formatYuan(total)} 对不上，请刷新后重新确认；在离场时一起收，再离场`,
        { needPrepay: plan.needPrepay, roundOff: plan.roundOff ?? 0, collect },
      );
    }
    const day = await businessDate(tx, deps, at);
    const dues = plan.pays.map((n, i) => n - roundOffs[i]!);
    // CX103：刷会员卡的先锁好会员（连同要打折扣的几位，按 id 升序）、核对余额，算出每一段从卡里扣多少本金、多少赠金
    const cardSplits = payments
      ? await takeLeaveCards(tx, deps, {
          payments,
          dues,
          visits: ids.map((id) => locked.get(id)!),
          discountMembers: plan.splits.map((s) => s.memberDiscount?.memberId),
          master: false,
          shiftId,
          date: day,
          at,
          ctx,
        })
      : [];
    // CX104：每位照收钱的那一份先存（会员一行的共享锁按会员 id 升序，在来访之后、协议单位与押金取号之前）
    for (const s of [...plan.splits].sort((a, b) => (a.memberDiscount?.memberId ?? 0) - (b.memberDiscount?.memberId ?? 0))) {
      await saveLeaveDiscount(tx, { visitId: s.visitId, discount: s.memberDiscount, key, date: day, staffId: ctx.actor.id, at });
    }
    // CX89：扫码收的先锁住核对、记成被这次离场用掉（一笔扫码拆给几张的，每张的预付都带这笔交易）；手工登记的微信、支付宝照结账的开关；
    // CX100：港元按此刻的汇率核对整笔够不够付，挂账按整笔核对额度
    const tenders = payments ? await prepareLeaveTenders(tx, deps, { payments, visitIds: ids, leadId, master: false, ctx, date: day }) : [];
    if (cardSplits.length) for (const s of plan.splits) assertSameDiscount((await teamSplitOf(tx, deps, s.visitId, at))!, s.memberDiscount);
    // 收的钱按张拆：按勾的先后，每张收它那一份；一笔不够一张的接着用下一笔（同一种收法、同一个备注）
    const collected = new Map<number, { depositIds: number[]; total: number }>();
    const parts = allocatePayments(
      tenders.map((p) => p.amount),
      dues,
    );
    for (const [i, part] of parts.entries()) {
      const s = plan.splits[part.card]!;
      const p = tenders[part.payment]!;
      const n = parts.slice(0, i).filter((x) => x.card === part.card).length;
      // 一笔港元付几张的，实给、折合、找零是整笔的，只记在它的第一段上（交班按它数港元，不会数重）
      const firstOfPayment = !parts.slice(0, i).some((x) => x.payment === part.payment);
      const wallet = walletPart(p, s, roundOffs[part.card]!, part.amount, cardSplits[i]);
      const depositId = await insertDeposit(tx, deps, {
        visit: locked.get(s.visitId)!,
        input: {
          clientKey: key,
          amount: part.amount,
          method: p.method,
          reason: PREPAY_REASON,
          ref: p.ref,
          kind: 'current_bill_prepay',
          payerNote: '团员离场自付',
          ...(wallet ? { expectedSplit: wallet.expectedSplit } : {}),
        },
        key: derivedKey(key, `team-leave:${s.visitId}:${n}`),
        shiftId,
        at,
        ctx,
        ...(p.payTxId ? { link: { checkoutId: null, payTxId: p.payTxId } } : {}),
        ...(p.fx && firstOfPayment ? { fx: p.fx } : {}),
        ...(p.arAccountId ? { arAccountId: p.arAccountId } : {}),
        ...(wallet ? { leaveWallet: wallet.leaveWallet, pinProofs } : {}),
        // 每张抹掉的零头记在它的第一笔上（抹了零的那张至少还收 1 分，一定有一笔，leaveRoundOffs）
        ...(n === 0 && roundOffs[part.card]! > 0 ? { roundOff: roundOffs[part.card]! } : {}),
      });
      const c = collected.get(s.visitId) ?? { depositIds: [], total: 0 };
      collected.set(s.visitId, { depositIds: [...c.depositIds, depositId], total: c.total + part.amount });
    }
    // 收完以后每张都不该再差（与一张时同一道核对；刷过会员卡的当场可能升阶，同样不看收完再算的）
    for (const s of cardSplits.length ? [] : plan.splits) {
      const after = (await teamSplitOf(tx, deps, s.visitId, at))!;
      assertSameDiscount(after, s.memberDiscount);
      if (after.needPrepay > 0) {
        throw conflict(
          'PREPAY_REQUIRED',
          `手牌 ${s.tagCode} 自付的部分 ${formatYuan(after.selfAmount)}，已预付 ${formatYuan(after.prepaid)}，还差 ${formatYuan(after.needPrepay)}；在离场时一起收，再离场`,
          {
            needPrepay: plan.needPrepay,
          },
        );
      }
    }
    const tagOf = new Map(tags.map((t) => [Number(t.id), t]));
    const together = plan.splits.map((s) => s.tagCode);
    for (const s of plan.splits) {
      const me = locked.get(s.visitId)!;
      const tag = tagOf.get(Number(me.tagId))!;
      const placeholder = await markLeft(tx, { visitId: s.visitId, tag, master: false, reopened: !!s.ticketFixedAt, at, actorId: ctx.actor.id });
      if (placeholder) releasedTagIds.push(Number(tag.id));
      const got = collected.get(s.visitId);
      const coupons = await saveLeaveCoupons(tx, s);
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_team_leave',
        targetType: 'visit',
        targetId: s.visitId,
        detail: {
          visitNo: me.visitNo,
          tagCode: s.tagCode,
          bookingNo: s.bookingNo,
          teamName: s.teamName,
          payMode: s.payMode,
          master: false,
          masterAmount: s.masterAmount,
          selfAmount: s.selfAmount,
          prepaid: s.prepaid,
          together,
          ...(got ? { collected: got.total, depositIds: got.depositIds } : {}),
          ...(coupons.length ? { groupBuys: coupons } : {}),
          ...(s.memberDiscount ? { memberDiscount: auditDiscount(s.memberDiscount) } : {}),
          ...(roundOffs[plan.splits.indexOf(s)]! > 0 ? { roundOff: roundOffs[plan.splits.indexOf(s)]! } : {}),
          ...(placeholder ? { releasedTag: tag.code, placeholder: placeholder.code } : {}),
          ...(s.ticketFixedAt ? { reopenedTicketEndAt: s.ticketFixedAt } : {}),
        },
        ip: ctx.ip,
        businessDate: day,
      });
    }
    // CX24：负责人已先离场的团，挂主超出定金 + 预授权的通知值班经理（每个团一次）
    await alertOverage(tx, groupId!, await teamExposureOf(tx, deps, groupId!, at), { visitId: leadId });
    await saveKey(tx, key, 'team_leave', requestHash, leadId, ctx.actor.id);
    if (releasedTagIds.length) {
      releasedTagIds = await stageClothesSyncTx(
        tx,
        deps,
        releasedTagIds.map((tagId) => ({ tagId, mode: 'free' as const, source: 'team_leave' as const, reason: '团员先走收牌关锁' })),
      );
    }
    return leadId;
  });
  if (!batchRun.replayed && releasedTagIds.length) dispatchClothesSync(deps, releasedTagIds);
  return getVisit(deps.sql, leadId, deps.config.timezone);
}

/**
 * CX24 的每 5 分钟扫一遍（jobs.ts）：负责人已先离场、还没预警过的团，挂主超过定金 + 预授权的通知值班经理（每个团一次）。
 * 团员挂账、点单不在这里拦也不在那些路径上算（只预警）；只读地算、只插入预警一行（主键兜底），不锁同行组、来访
 */
export async function sweepTeamOverage(deps: Deps, now = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql, async () => {
    const groups = await deps.sql<{ groupId: number; visitId: number }[]>`
      SELECT g.id AS group_id, g.master_visit_id AS visit_id FROM visit_groups g JOIN visits m ON m.id = g.master_visit_id
      WHERE g.group_booking_id IS NOT NULL AND m.status = 'open' AND m.team_left_at IS NOT NULL AND m.store_id = ${currentStoreId()}
        AND NOT EXISTS (SELECT 1 FROM team_overage_alerts a WHERE a.group_id = g.id)
      ORDER BY g.id LIMIT 100`;
    // 一个团推不了（整笔回滚、下一轮重来）不耽误后面的
    await eachIsolated(
      groups,
      async (g) => {
        const sent = await deps.sql.begin(async (tx) => {
          await setTxTimeouts(tx);
          return alertOverage(tx, Number(g.groupId), await teamExposureOf(tx, deps, Number(g.groupId), now), { visitId: Number(g.visitId) });
        });
        if (sent) n += 1;
      },
      (g) => `同行组 ${g.groupId}`,
    );
  });
  return n;
}

/** 收银台「团队待结」：有人先离场、还没一起结账的团（只读） */
export async function teamLeavesPending(db: Db): Promise<TeamPendingItem[]> {
  const rows = await db<(Omit<TeamPendingItem, 'leftCount' | 'openCount'> & { leftCount: number; openCount: number })[]>`
    SELECT g.id AS group_id, b.booking_no, b.team_name, g.master_visit_id,
           count(*) FILTER (WHERE v.team_left_at IS NOT NULL) AS left_count, count(*) AS open_count,
           (SELECT h.code FROM visits mv JOIN hand_tags h ON h.id = mv.tag_id WHERE mv.id = g.master_visit_id) AS master_tag_code,
           min(v.id) FILTER (WHERE v.team_left_at IS NULL) AS first_staying_visit_id
    FROM visits v JOIN visit_groups g ON g.id = v.group_id JOIN group_bookings b ON b.id = g.group_booking_id
    WHERE v.status = 'open' AND v.store_id = ${currentStoreId()}
      AND v.group_id IN (SELECT group_id FROM visits WHERE team_left_at IS NOT NULL AND status = 'open' AND group_id IS NOT NULL)
    GROUP BY g.id, b.booking_no, b.team_name, g.master_visit_id
    ORDER BY b.booking_no`;
  return rows.map((r) => ({
    groupId: Number(r.groupId),
    bookingNo: r.bookingNo,
    teamName: r.teamName,
    leftCount: Number(r.leftCount),
    openCount: Number(r.openCount),
    masterVisitId: r.masterVisitId === null ? null : Number(r.masterVisitId),
    masterTagCode: r.masterTagCode,
    firstStayingVisitId: r.firstStayingVisitId === null ? null : Number(r.firstStayingVisitId),
  }));
}

export function registerTeamLeaveRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/frontdesk/visits/:id/team-split', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return { split: await sql.begin('isolation level repeatable read read only', (tx) => teamSplitOf(tx, deps, id, new Date())) };
  });
  app.post('/api/frontdesk/visits/:id/team-leave', { preHandler: guard('frontdesk.checkout'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => {
    const { id } = parse(idParam, req.params);
    return teamLeave(deps, id, req.body, ctxOf(req));
  });
  // CX78、CX80（店主 2026-12-12）：收银台按勾选结账时取勾的几张的离场核对，定 F12 走团员离场还是照常结账
  const PlanIds = z.object({
    ids: z
      .string('请选择手牌')
      .transform((v) => v.split(',').map(Number))
      .pipe(z.array(z.number().int().positive('手牌编号不正确')).min(1).max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张`)),
  });
  const PlanBody = z.object({
    visitIds: z.array(z.number().int().positive('手牌编号不正确')).min(1, '请选择手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张`),
  });
  app.get('/api/frontdesk/team-leave-plan', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { ids } = parse(PlanIds, req.query);
    return { plan: await sql.begin('isolation level repeatable read read only', (tx) => teamLeavePlanOf(tx, deps, [...new Set(ids)], new Date())) };
  });
  app.post('/api/frontdesk/team-leave-plan', { preHandler: guard('frontdesk.read'), bodyLimit: LARGE_GROUP_BODY_LIMIT }, async (req) => {
    const { visitIds } = parse(PlanBody, req.body);
    return { plan: await sql.begin('isolation level repeatable read read only', (tx) => teamLeavePlanOf(tx, deps, [...new Set(visitIds)], new Date())) };
  });
  app.get('/api/frontdesk/team-leaves', { preHandler: guard('frontdesk.read') }, async () => ({ teams: await teamLeavesPending(sql) }));
  // 收银台改版 CX23：负责人先离场的预授权（登记、做单、撤销、清单）
  registerTeamPreauthRoutes(app, deps);
}

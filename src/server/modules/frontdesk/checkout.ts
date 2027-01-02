// 结账收款（S3.2–S3.3；店主 2026-10-27 #31 门票跳档、#32 结清才能离店、#34 团购券完整券码）。
//
//   · 单牌或同行合并结账：一张结账单结清所选手牌的账单，账单与来访一起结束，手牌释放；
//   · 门票：按每位客人选定的票种（接待时留存的票价）与在店时长计算，每 12 小时跳一档（宽限见前台规则），
//     结账时作为明细挂到账单（免票不挂明细，记在结账单上）；
//   · 收款：现金、微信、支付宝、银行卡、其他、会员储值、团购券、优惠 / 免单，可组合，合计必须等于应收；
//     「其他」必须填备注；「优惠 / 免单」最多一笔，须值班经理及以上当场授权（授权绑定这几张手牌与优惠金额，原因随授权填写），
//     不计入实收（R1.2，店主 2026-10-29 签认）；
//   · 会员储值：在结账的同一事务里生成标准消费单与余额流水（指向结账单），会员日结与自检原样适用；
//   · 团购券：记平台与完整券码，同一平台同一券码只能有一笔有效登记（数据库唯一约束兜底）；
//   · 员工确认时看到的应收合计与储值扣款构成，和服务端此刻计算的不一致时拒绝（门票跳档、改价、余额变化）；
//   · 同一操作编号只结一次；结果待确认时可查回或作废（与接待、挂账同一机制）；
//   · 反结账：作废结账单——储值消费按原单撤销、团购券登记作废、门票明细作废，账单与来访恢复为在店未结；
//     储值消费只能这样随结账单一起撤销，会员撤销接口拒绝单独撤销（CHECKOUT_LINKED）；
//     结账后超过「撤销时限」（默认 48 小时）只有店主可以反结账；恢复在店的客人，门票按第一次结账的时刻计算
//     （记在来访的 ticket_end_at，客人已离店、只是更正，不再随时间跳档）；
//   · 结账单、反结账记下经办人的班次（交班表按班次汇总）；开始处理时所在的班次在入账前已交班则整笔拒绝（见 shifts.ts）。
// 加锁顺序：经办人的班次（共享锁）→ 手牌（反结账）→ 团队预订（结账，团队套餐 2026-12-11）→ 同行组 → 来访 → 账单 → 会员（id 升序）→ 赠金批次；
// 交班只锁班次一行（排他）、不锁业务行，不会与这里成环。
// 拆分（收银台抢救 2026-12-05）：请求格式 checkout-input.ts、结账前核对 checkout-preview.ts、收款入账 checkout-payments.ts、
// 反结账 checkout-void.ts、查询 checkout-read.ts；这里只留结账本身。

import { assertPaySettled } from '../pay-settled';
import { dispatchClothesSync, stageClothesSyncTx } from '../locker-sync';
import { assertVisitNotClosedBy, recentBillChanges } from './who-did';
import { processRefunds } from '../pay-terminal';
import { normalizeTagCode } from '@shared/frontdesk';
import { isFreeTicket, type CheckoutDetail } from '@shared/checkout';
import { leisureExtraLineName, mealExtraName, passCharged } from '@shared/ticket-pick';
import { dealLineName, dealMinLineName } from '@shared/group-deal';
import { PLAY_PASS_SUFFIX } from '@shared/play-pass';
import { TICKET_AUTH_ENABLED } from '@shared/grants';
import { applyGroupBuys } from '@shared/group-buy';
import { benefitTotal, checkoutServiceFee } from '@shared/frontdesk-billing';
import { massageGiftNote } from '@shared/cashier-gifts';
import { effectiveDiscountRateText, highestWcpTier, normalizeStoredDiscountTier, tierCapLabel, WCP_DISCOUNT_TIER_SHORT_LABELS, withinTierCap } from '@shared/line-discount';
import { formatYuan } from '@shared/money';
import { overnightStaleText } from '@shared/room-overnight';
import { PREPAY_REASON } from '@shared/tag-deposit';
import { consumeDiscountGrant } from '../../auth/grants';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { can } from '@shared/permissions';
import { parse } from '../../lib/validate';
import { expireMemberBonus } from '../bonus';
import { settleSessionsAtCheckout } from '../clockroom';
import { assertDealSettlable, dealAmountsOf, dealPlanOf, lockTeamBookings, passAmountsOf } from '../group-deal';
import { locateGone, locateSessionEnd } from '../locations';
import { settleMemberDiscount } from '../member-discounts';
import { cashierRoomFees, chargeCashierRoomFeesTx, loadStoredRoomCenterRules, lockRoomFeeRoomsTx } from '../room-center-fees';
import { staleOvernightWaives } from '../room-overnight';
import { closeStaysAtCheckoutTx, lockStaysForCheckoutTx, planStayCheckoutsTx } from '../rooms';
import { lockPaymentShift, openShiftOf } from '../shifts';
import { recordSaleUsage } from '../stock-usage';
import { leaveDiscountsOf } from '../team-leave-discounts';
import { memberTicketExtensions } from '../ticket-extensions';
import { closeUsagesOfVisits, endUsagesAtCheckoutTx, planUsageCheckoutsTx } from '../usages';
import { releaseAwayLocksAtCheckout } from './away-lock';
import { assertAfterVisits, assertNotReused, backfillDetail, recordBackfill, resolveBackfill } from './backfill';
import { markAdjustmentApplied, takeAdjustment } from './bill-adjustments';
import { CheckoutInput, type CheckoutInputData } from './checkout-input';
import { absorbOverScan, isDepositOffset, peelStays, recordCheckoutPayments, snapshotCheckoutItems, splitPayments } from './checkout-payments';
import { loadVisitRows, openRoomsOf, ticketEnd } from './checkout-preview';
import { getCheckout } from './checkout-read';
import {
  applyAutoRoundOff,
  assertRoundedSettled,
  checkoutRoundOffOf,
  checkoutServiceFeePlan,
  insertGroupDealLine,
  insertLeisureExtraLine,
  insertMealExtraLine,
  insertServiceFeeLine,
  lessLeaveDiscounts,
  lineDiscountRef,
  postLeaveDiscounts,
} from './checkout-charges';
import { loadTicketPick, pickVisitTicket, ticketDetailOf } from './ticket-pick';
import { assertOpen, businessDate, closeGroupIfEmpty, hashRequest, loadFrontdeskRules, lockGroups, lockVisits, nextDocNo, runIdempotent, saveKey } from './common';
import { clearUnsettledOnCheckout, NOT_COLLECTED } from './guest-pending';
import { buildManualDiscountPool, manualLineDiscountsOf, perkCoveredBaseCentsOf, staffWcpTiersOf } from './discount-pool';
import { assertHoldPayments, giftRoomOf, groupBuyHoldsOf, lineNetsOf, settleGroupBuyHolds } from './group-buy-holds';
import { lineDiscountsOf } from './line-discount-read';
import { insertAutoDiscount } from './line-discounts';
import { giftMassageLines, massageGiftOf, massageGiftRecordOf } from './massage-gift';
import { prepayQuote } from './prepay';
import { withCashWindow } from './cash-window';
import { heldWaivedOf } from './tag-deposit-read';
import { derivedKey, insertDeposit, returnReleasedCards, settleDepositsAtCheckout } from './tag-deposits';
import { assertPayByTogether } from './pay-by';
import { verifyPayPinsForOp, walletPinsOf, withoutPins } from './pay-pin';
import { applyTicketDiscount, ticketDiscountsAtCheckout } from './ticket-line-discount';
import { applyVisitTicket, assertTicketWindow, resolveTicketType } from './tickets';

// 拆开以后（收银台抢救 2026-12-05）各段在 checkout-*.ts；调用方照旧从这里引
export { CheckoutInput, Payment, VoidCheckoutInput, type CheckoutInputData } from './checkout-input';
export { absorbOverScan, assertSettled, recordCheckoutPayments, snapshotCheckoutItems, splitPayments, type CheckoutPaymentInput } from './checkout-payments';
export { previewCheckout } from './checkout-preview';
export { getCheckout, listCheckouts } from './checkout-read';
export { voidCheckout, type VoidCheckoutHooks } from './checkout-void';

// ───────────────────────── 结账 ─────────────────────────

// 只在锁住本店这次来访后调用。查到任何可能需要处理的关联，都交回原流程，不在这里判断能否结账。
async function noVisitExtras(tx: Tx, id: number): Promise<boolean> {
  const [row] = await tx<{ empty: boolean }[]>`
    SELECT NOT EXISTS (SELECT 1 FROM visit_tag_locks WHERE visit_id = ${id} AND released_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM visit_incidents WHERE visit_id = ${id} AND kind = 'unsettled')
       AND NOT EXISTS (SELECT 1 FROM room_registrations WHERE visit_id = ${id} AND status = 'open')
       AND NOT EXISTS (SELECT 1 FROM space_usage_guests WHERE visit_id = ${id} AND left_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM space_usages WHERE visit_id = ${id} AND status = 'open')
       AND NOT EXISTS (SELECT 1 FROM tag_deposits WHERE visit_id = ${id} AND status = 'held') AS empty`;
  return row?.empty === true;
}

/** CX13：别人付的预付多出来、当面退现金时写的「退给谁」记在结账单备注后面（备注最多 200 字） */
/** 结账单备注：CX13 别人付的现金预付多出来退给谁；DL3 手工登记的微信、支付宝、银行卡多出的原路退回、各笔的退款参考号（押金上另记 refund_ref） */
function checkoutNote(note: string, returnNote: string | undefined, refs: readonly { depositNo: string; ref: string }[] | undefined): string {
  const parts = [
    note,
    returnNote ? `多出的预付退给：${returnNote}` : '',
    refs?.length ? `多出的预付原路退回（退款参考号）：${refs.map((r) => `${r.depositNo} ${normalizeTagCode(r.ref)}`).join('、')}` : '',
  ];
  return parts.filter(Boolean).join('；').slice(0, 200);
}

/**
 * 团里有人先离场的团只能整团一起结账：这次结账里有这样的团，团里在店的手牌都要勾上（调用方已锁同行组与这几位的来访）。
 * 这几位都不在同行组里的（多数结账）不用查。只看团队（按团队预订来的同行组）：普通同行组里有人代付离场（店主 2026-12-16），
 * 只要它和付钱的那张一起结（assertPayByTogether），同行的别人照常各自结
 */
async function assertTeamSettlesTogether(tx: Tx, ids: number[], groupIds: (number | null)[]) {
  const groups = [...new Set(groupIds.filter((g): g is number => g !== null))];
  if (groups.length === 0) return;
  const missing = await tx<{ tagCode: string; gone: boolean }[]>`
    SELECT h.code AS tag_code, v.team_left_at IS NOT NULL AS gone FROM visits v JOIN hand_tags h ON h.id = v.tag_id JOIN visit_groups g ON g.id = v.group_id
    WHERE v.status = 'open' AND v.id NOT IN ${tx(ids)} AND v.group_id IN ${tx(groups)} AND g.group_booking_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM visits l WHERE l.group_id = v.group_id AND l.status = 'open' AND l.team_left_at IS NOT NULL)
    ORDER BY h.code`;
  if (missing.length) {
    // CX79（店主 2026-12-12）：还在店的勾上由主手牌一起付或先办团员离场；已办团员离场的跟主手牌一起结
    const staying = missing.filter((m) => !m.gone).map((m) => m.tagCode);
    const gone = missing.filter((m) => m.gone).map((m) => m.tagCode);
    const parts = [
      staying.length ? `团里还在店的 ${staying.join('、')} 没勾：勾上由主手牌一起付，或先让他们走（只付自己的）` : '',
      gone.length ? `已办团员离场的 ${gone.join('、')} 要跟主手牌一起结：一起勾上` : '',
    ];
    throw conflict('TEAM_SETTLE_TOGETHER', `这个团已有人先离场，要整团一起结账：${parts.filter(Boolean).join('；')}`, {
      tagCodes: missing.map((m) => m.tagCode),
    });
  }
  // 2026-12-04 收银需求 12（默认做法，待店主确认）：团队的主手牌不能撇下团里还在店的人单独结——团员挂主的消费要算在主手牌上，
  // 单独结了主手牌就只结了它自己的（原来「主手牌结账却只有自己的消费」）。团员要先走的办「本人先离场」，主手牌要先走的办「主手牌先离场」
  const left = await tx<{ tagCode: string; gone: boolean }[]>`
    SELECT h.code AS tag_code, v.team_left_at IS NOT NULL AS gone FROM visits v JOIN hand_tags h ON h.id = v.tag_id JOIN visit_groups g ON g.id = v.group_id
    WHERE v.status = 'open' AND v.id NOT IN ${tx(ids)} AND v.group_id IN ${tx(groups)}
      AND g.group_booking_id IS NOT NULL AND g.master_visit_id IN ${tx(ids)}
    ORDER BY h.code`;
  if (left.length) {
    // CX79（店主 2026-12-12）：主手牌这一单收全团挂主的，带上的团员自己付的也一起付；没勾还在店的，勾上或先办团员离场
    const staying = left.filter((m) => !m.gone).map((m) => m.tagCode);
    const gone = left.filter((m) => m.gone).map((m) => m.tagCode);
    throw conflict(
      'TEAM_MASTER_LAST',
      [
        staying.length ? `团里还在店的 ${staying.join('、')} 没勾：勾上由主手牌一起付，或先让他们走（只付自己的）` : '',
        gone.length ? `已办团员离场的 ${gone.join('、')} 要跟主手牌一起结：一起勾上` : '',
      ]
        .filter(Boolean)
        .join('；') + '；主手牌要先走的按「本人买单」办主手牌先离场',
      { tagCodes: left.map((m) => m.tagCode) },
    );
  }
}

/**
 * 团队套餐挂账（结账事务里、门票那一行挂上以后，账单已锁）：这张牌挂「团队套餐 1 份」、主手牌再挂保底差额；套餐抵到的明细、门票、
 * 随票娱乐费各记一条「团队套餐」自动折扣（那一行收 原价 − 抵掉的）。不是套餐团的什么都不做
 */
async function postGroupDeal(
  tx: Tx,
  plan: Awaited<ReturnType<typeof dealPlanOf>>,
  a: { visitId: number; billId: number; ticketLine: number | null; ticketAmount: number; leisureLine: number | null; leisureAmount: number; key: string; date: string; staffId: number; at: Date },
) {
  const d = plan.visits.get(a.visitId);
  if (!d) return;
  const base = { billId: a.billId, key: a.key, date: a.date, staffId: a.staffId, at: a.at };
  await insertGroupDealLine(tx, { ...base, kind: 'group_package', name: dealLineName(d.team.packageName), amount: d.deal });
  const s = plan.shortfalls.get(a.visitId);
  if (s) await insertGroupDealLine(tx, { ...base, kind: 'group_min', name: dealMinLineName(s.count), amount: s.amount });
  const disc = { billId: a.billId, rule: 'group_package' as const, reason: '团队套餐', staffId: a.staffId, opKey: a.key, date: a.date, at: a.at };
  const amounts = d.lineCovered.size
    ? new Map(
        (await tx<{ id: number; amount: number }[]>`SELECT id, amount FROM bill_lines WHERE id IN ${tx([...d.lineCovered.keys()])} AND status = 'active'`).map((l) => [Number(l.id), Number(l.amount)]),
      )
    : new Map<number, number>();
  for (const [lineId, covered] of d.lineCovered) {
    const amount = amounts.get(lineId);
    // 核对时算的就是这几行（账单已锁）：对不上整笔回滚
    if (amount === undefined || covered > amount) throw conflict('PRICE_CHANGED', '团队套餐没能记上，账单可能刚刚有变化，请刷新后重新核对');
    await insertAutoDiscount(tx, { ...disc, lineId, amount, finalAmount: amount - covered });
  }
  if (d.ticketCovered > 0 && a.ticketLine !== null) await insertAutoDiscount(tx, { ...disc, lineId: a.ticketLine, amount: a.ticketAmount, finalAmount: a.ticketAmount - d.ticketCovered });
  if (d.leisureCovered > 0 && a.leisureLine !== null) await insertAutoDiscount(tx, { ...disc, lineId: a.leisureLine, amount: a.leisureAmount, finalAmount: a.leisureAmount - d.leisureCovered });
}

/**
 * options.history：演示数据补的历史单（只由 seed 传，接口不传），和钱包充值的 history 一样，不受「扫码通道正常时不能手工登记微信 / 支付宝」（CX74），
 * 储值那几笔不核对当场凭证（亮会员码结账 LM19：补的是以前的单，客人不在场）
 */
export async function checkout(deps: Deps, raw: CheckoutInputData, ctx: OpContext, options: { history?: boolean } = {}): Promise<CheckoutDetail> {
  const input = parse(CheckoutInput, raw);
  const ids = [...new Set(input.visitIds)];
  if (ids.length !== input.visitIds.length) throw badRequest('同一张手牌不能重复结账');
  const { wallets, discounts, storeCoupons, memberDiscounts, countCards } = splitPayments(input.payments, ctx.actor);
  for (const t of input.tickets) if (!ids.includes(t.visitId)) throw badRequest('补选票种的客人不在本次结账里');
  // 收银台改版 CX12：买单不离场（原「留下 · 先付到现在」）的几张（不在这次结账里、各写一次）；报错照页面的说法写「买单不离场」（#482）
  const stays = input.stays ?? [];
  const stayIds = stays.map((x) => x.visitId);
  if (new Set(stayIds).size !== stayIds.length) throw badRequest('同一张手牌只能买单不离场一次');
  if (stayIds.some((id) => ids.includes(id))) throw badRequest('结账离场的手牌不能同时「买单不离场」');
  // 补录纸质单：按纸质单上的实际离店时间结账；储值流水按发生顺序连续记账，不能插到过去，补录的结账不能用储值
  const backfill = resolveBackfill(input.backfill, ctx.actor);
  if (backfill && stays.length) throw badRequest('补录的结账不能带买单不离场的手牌');
  if (backfill && input.roomCheckouts?.length) throw badRequest('补录的结账不能同时退房：请先到前台退房，再补录结账');
  if (backfill && input.usageCheckouts?.length) throw badRequest('补录的结账不能同时结束使用：请先「结束使用」，再补录结账');
  // 5e-4a：一步退房要同时有客房操作的权限（与前台退房同一个，不放宽）
  if (input.usageCheckouts?.length && !can(ctx.actor, 'room.operate')) throw forbidden('结束使用要客房操作的权限：请有权限的同事结束，或先「结束使用」再结账');
  if (input.roomCheckouts?.length && !can(ctx.actor, 'room.operate')) throw forbidden('退房要客房操作的权限：请有客房权限的同事退房，或先到前台退房再结账');
  if (backfill && wallets.length) {
    throw unprocessable('BACKFILL_NO_WALLET', '补录的结账不能用会员储值（储值流水不能补记到过去）；请按纸质单上的实际收款方式登记，储值支付的单请联系店主处理');
  }

  const { clientKey: key, ...payload } = input;
  // 收银台改版 CX61：储值的消费密码不进请求摘要（同一笔原样重提，页面不存密码）
  const requestHash = hashRequest({ ...payload, payments: withoutPins(payload.payments) });
  // CX61：带了密码的先核对（事务外：scrypt 要几十毫秒；错了在自己的短事务里记次数），入账时锁住会员以后再核对要不要；
  // 同一编号已经入账的原样重提不再核对（改过密码也照样查回，不记输错）
  const pinProofs = await verifyPayPinsForOp(deps, { key, opType: 'checkout', requestHash }, walletPinsOf(input.payments), ctx.at ?? new Date());
  // 收款开始处理时经办人所在的班次：入账前这个班次已交班则整笔拒绝（见 shifts.ts lockPaymentShift）
  const seenShift = await openShiftOf(deps.sql, ctx.actor.id);
  // 会员到期的赠金先单独作废并提交（与会员消费一致），入账时核对的余额不含到期赠金
  for (const w of wallets) await expireMemberBonus(deps, w.memberId, ctx.at ?? new Date());

  const overScanRefunds: number[] = [];
  let checkoutTagIds: number[] = [];
  const tender = input.payments[0];
  const singleCash =
    ids.length === 1 &&
    !stays.length &&
    !backfill &&
    !options.history &&
    !input.roomCheckouts?.length &&
    !input.usageCheckouts?.length &&
    input.payments.length === 1 &&
    tender?.method === 'cash' &&
    !tender.depositNo &&
    !tender.payTxId &&
    !tender.hkd;
  const post = async (tx: Tx) => {
    overScanRefunds.length = 0; // 只认最后提交的那次
    checkoutTagIds = [];
    // ① 先对班次加共享锁，再锁手牌、来访、账单：交班等这笔提交后再汇总，这笔记入本班次（结账单除反结账外不可改）
    const shiftId = await lockPaymentShift(tx, ctx.actor.id, seenShift);
    const at = backfill?.at ?? ctx.at ?? new Date();
    const rules = await loadFrontdeskRules(tx);
    // ② 同行组 → ③ 来访 → 账单；加锁后核对同行组没有被其他终端改过
    // CX12：留下的几张与离场的一起锁（同行组、来访都按 id 升序）
    const allIds = [...ids, ...stayIds];
    const peek = await tx<{ id: number; groupId: number | null }[]>`SELECT id, group_id FROM visits WHERE id IN ${tx(allIds)}`;
    if (peek.length !== allIds.length) throw notFound('有手牌的来访记录不存在，请刷新后重试');
    // 团队套餐（店主 2026-12-11）：先锁这几个团的预订（与按预订发牌同一个顺序），成交价、保底人数、发牌都排在这一笔后面
    await lockTeamBookings(
      tx,
      peek.map((p) => p.groupId),
    );
    await lockGroups(
      tx,
      peek.map((p) => p.groupId),
    );
    // 5e-4a（JG45）：收银台「退房并结账」的入住单先锁（房间 → 入住单，与前台退房同一个顺序），再锁来访 → 账单
    const roomCheckouts = input.roomCheckouts ?? [];
    const lockedStays = await lockStaysForCheckoutTx(tx, roomCheckouts, roomCheckouts.length > 0 && (await loadStoredRoomCenterRules(tx)).newRoomFee.enabled);
    const lockedAll = await lockVisits(tx, allIds);
    for (const p of peek) {
      const v = lockedAll.get(p.id)!;
      await assertVisitNotClosedBy(tx, v, { at: ctx.at ?? new Date(), timeZone: deps.config.timezone }, '这次没有再结'); // 防并发 BK15
      assertOpen(v);
      if (v.groupId !== p.groupId) throw conflict('VISIT_CHANGED', '同行组刚刚有变化，请刷新后重试');
    }
    const locked = new Map(ids.map((id) => [id, lockedAll.get(id)!]));
    // 防并发 BK4：这几张（买单不离场的一起收，也算）还有别处在收、或收了没入账的钱，先处理掉再结
    if (!options.history)
      await assertPaySettled(
        tx,
        { visitIds: allIds, tableSessionIds: [] },
        { usedTxIds: input.payments.flatMap((p) => ('payTxId' in p && p.payTxId ? [p.payTxId] : [])), grantId: input.payConflictGrantId, actor: ctx.actor, key },
      );
    // 收银台改版 CX49：代付的两张一起离场（被代付的只能和付钱的那张一起结）
    await assertPayByTogether(tx, ids, stayIds);
    // CX12：留下的每张按此刻的全额先付（与结账同一套算法；页面看到的对不上就是过时了）
    for (const st of stays) {
      const q = await prepayQuote(deps, st.visitId, ctx.at ?? new Date(), tx);
      if (q.currentDueCents !== st.amount) {
        throw conflict('STAY_AMOUNT_CHANGED', `手牌 ${q.tagCode} 买单不离场现在要付 ${formatYuan(q.currentDueCents)}（刚才是 ${formatYuan(st.amount)}），请核对后重新确认`, {
          visitId: st.visitId,
          amount: q.currentDueCents,
        });
      }
    }
    // 留下的那部分从收款里取出来（现金、银行卡、微信、支付宝从后往前），剩下的按离场的应收核对
    const peeled = peelStays(input.payments, stays);
    // 团队先离场（8.3.39，Codex 安全审查 0fc9eca）：团里有人先离场了，这个团的手牌只能整团一起结（同行组已锁）——
    // 离场时收的预付是放行用的，单独结掉会把多的退出去，团里剩下的账就没了着落
    await assertTeamSettlesTogether(
      tx,
      ids,
      [...locked.values()].map((v) => v.groupId),
    );
    // 客房（S7）：还住着客房的先退房（补齐房费、退押金）；客房入住、退房也先锁这位客人的来访，两边不会交错。
    // 5e-4a（JG45）：收银员确认了「退房并结账」的，按此刻与前台退房同一个算法重算要补的房费，算进应收、结账时一起退房；别的照旧拒
    const stayPlans = await planStayCheckoutsTx(tx, deps, { visitIds: ids, open: await openRoomsOf(tx, ids), requests: roomCheckouts, locked: lockedStays, at });
    // 储值只能由本次结账的客人里的会员支付，不能扣不在这张结账单上的会员（串单）；会员替朋友付，把朋友的手牌合并进来一起结
    const guests = new Set([...locked.values()].map((v) => v.memberId));
    const outsider = wallets.find((w) => !guests.has(w.memberId));
    if (outsider) {
      throw unprocessable('WALLET_MEMBER_NOT_IN_CHECKOUT', '只能用本次结账客人里的会员储值支付；同行朋友请合并到同一张结账单', {
        memberId: outsider.memberId,
      });
    }
    const billIds = [...locked.values()].map((v) => v.billId).sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    // 补录：实际离店时间不能早于这几位客人的接待和已挂的明细；补录接待的客人，在店时段里手牌、会员不能已有别的来访
    if (backfill) await assertAfterVisits(tx, at, ids, 'checkout', deps.config.timezone);
    await assertNotReused(tx, at, ids, deps.config.timezone);
    // 8.1.37：还没上钟的钟单要收银员逐张确认「客人确实做完了」才按已做完结；没确认的拒绝（客人没做的先到钟房取消派钟）
    // 先只看有没有（与下面的收尾同一个查法），有了再取钟单号、技师与手牌
    const waitingIds = (await tx<{ id: number }[]>`SELECT id FROM technician_sessions WHERE visit_id IN ${tx(ids)} AND status = 'waiting' ORDER BY id`).map((r) => r.id);
    const unstarted = waitingIds.length
      ? await tx<{ sessionNo: string; techNo: string; techName: string; tagCode: string }[]>`
          SELECT s.session_no, t.tech_no, t.name AS tech_name, h.code AS tag_code
          FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id
          WHERE s.id IN ${tx(waitingIds)} ORDER BY s.id`
      : [];
    const unconfirmed = unstarted.filter((u) => !(input.confirmUnstarted ?? []).includes(u.sessionNo));
    if (unconfirmed.length) {
      throw conflict(
        'SESSIONS_NOT_STARTED',
        `${unconfirmed.map((u) => `手牌 ${u.tagCode} 的 ${u.techNo} 号 ${u.techName}（${u.sessionNo}）`).join('、')}还没上钟：客人没做的请先到钟房取消派钟；确实做完了请在结账核对里勾选确认`,
        { sessionNos: unconfirmed.map((u) => u.sessionNo) },
      );
    }
    // 钟房（v0.7.1，账单之后、会员之前加锁）：还没结束的钟单一起收尾，在钟上的按结账时刻下钟
    const endedSessions = await settleSessionsAtCheckout(tx, deps, ids, ctx.actor, at);

    const freePicks: { visitId: number; type: { id: number; name: string } }[] = [];
    // 补选票种（来访已锁）；免票要当场授权，请先在手牌详情里改票种并授权（8.3.50 起 TICKET_AUTH_ENABLED 关着，补选免票也直接选）
    for (const t of input.tickets) {
      const [cur] = await tx<{ ticketTypeId: number | null; checkedInAt: string }[]>`SELECT ticket_type_id, checked_in_at FROM visits WHERE id = ${t.visitId}`;
      if (cur!.ticketTypeId === t.ticketTypeId) continue;
      if (cur!.ticketTypeId !== null) throw conflict('TICKET_CHANGED', '这位客人的票种刚刚已选定，请刷新后重新核对');
      const type = (await resolveTicketType(tx, t.ticketTypeId))!;
      // 1205-00：补选时段票（夜间票）也要在时段里、客人在时段里入场
      assertTicketWindow(type, { at, checkedInAt: cur!.checkedInAt }, deps.config.timezone);
      if (TICKET_AUTH_ENABLED && isFreeTicket(type)) {
        throw unprocessable('TICKET_AUTH_REQUIRED', `「${type.name}」是免票，需要当场授权：请先在手牌详情里改票种并请值班经理授权，再结账`);
      }
      await applyVisitTicket(tx, t.visitId, null, type, ctx.actor.id, at);
      // 8.3.50：结账时补选免票照样记一条改票种，进日结异常与每日敏感操作汇总
      if (isFreeTicket(type)) freePicks.push({ visitId: t.visitId, type });
    }
    const rows = await loadVisitRows(tx, ids);
    const missing = rows.filter((r) => r.ticketTypeId === null);
    if (missing.length) {
      throw unprocessable('TICKET_REQUIRED', `手牌 ${missing.map((r) => r.tagCode).join('、')} 还没有选票种，请先选择票种再结账`, {
        tagCodes: missing.map((r) => r.tagCode),
      });
    }
    const date = await businessDate(tx, deps, at);
    for (const p of freePicks) {
      const row = rows.find((r) => r.id === p.visitId);
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_ticket',
        targetType: 'visit',
        targetId: p.visitId,
        detail: { visitNo: row?.visitNo, from: null, to: p.type.id, name: p.type.name, cut: true, atCheckout: true },
        ip: ctx.ip,
        businessDate: date,
      });
    }
    // 浴票延迟（v0.7.25 续）：会员此刻的档阶多给几分钟不跳档（只读、不加锁；会员一行仍在下面的会员折扣里按 id 升序锁）
    const extensions = await memberTicketExtensions(
      tx,
      rows.map((r) => r.memberId),
      date,
    );
    // 1206-06 / 07 / 08：门票按实际定票种（来访已锁，读到的进餐登记、票种就是这一刻的；与核对同一个算法）。
    // ticket.amount 是门票（几张票的档位价），随票餐费 meal 另记一行，两样都算进应收
    const pickCtx = await loadTicketPick(tx, ids, deps.config.timezone);
    const priced = rows.map((r) => {
      const extension = r.memberId ? (extensions.get(Number(r.memberId)) ?? null) : null;
      const p = pickVisitTicket(pickCtx, r, ticketEnd(r, at), rules.overtimeGraceMinutes + (extension?.minutes ?? 0))!;
      const t = { segments: p.segments, segmentsDelta: p.segmentsDelta, amount: p.ticketAmount, stayMinutes: p.stayMinutes };
      return { ...r, ticket: t, pick: p, extension, amount: r.linesAmount + p.amount };
    });
    // 房费（福田店：只在收银台收）：钟已在上面收尾，按结账这一刻算（与预览同一个算法），算进各自的应收。
    // 先锁这几位所在房间开着的登记单与在计费的计费单（同房的客人分开同时结账时排着队，后结的看得见先结的已经走了，见 lockRoomFeeRoomsTx）
    await lockRoomFeeRoomsTx(tx, ids);
    const roomFees = await cashierRoomFees(tx, ids, at);
    const roomFeeAmt = new Map<number, number>();
    for (const f of roomFees) roomFeeAmt.set(f.visitId, (roomFeeAmt.get(f.visitId) ?? 0) + f.quote.amount);
    for (const r of priced) r.amount += roomFeeAmt.get(Number(r.id)) ?? 0;
    // 5e-4a：退房要补的客房房费与收银台算的房态房费一样算进应收、服务费基数（不打会员折扣、不进券的抵扣，与预览同一个算法）
    // 5e-4a：轰趴房「结束并结账」——结束要收的房费同样算进付费那位的应收与服务费基数（使用单在入账时才锁，锁住以后再算一次）
    const usagePlans = await planUsageCheckoutsTx(tx, { visitIds: ids, requests: input.usageCheckouts ?? [], at });
    const stayFees = [...stayPlans.map((sp) => ({ visitId: sp.visitId, quote: { amount: sp.dueAmount } })), ...usagePlans.map((up) => ({ visitId: up.visitId, quote: { amount: up.amount } }))];
    const stayFeeAmt = new Map<number, number>();
    for (const f of stayFees) stayFeeAmt.set(f.visitId, (stayFeeAmt.get(f.visitId) ?? 0) + f.quote.amount);
    for (const r of priced) r.amount += stayFeeAmt.get(Number(r.id)) ?? 0;
    // 8.3.32 门票打折（改价失效的整笔拒绝）；门店需求 1205-00 服务费：店主 2026-12-07 CX03 一律折后——每位客人的计费基数（门票打折以后），
    // 再扣掉收款里的会员折扣、券、次卡、团购券、优惠（各自的金额在下面按自己的算法核对，对不上整笔拒绝），乘比例、按基数分到各人，
    // 算进各自的应收（checkout-charges.ts，与结账核对、页面同一个算法）
    const ticketDiscounts = await ticketDiscountsAtCheckout(tx, priced);
    // 团队套餐（店主 2026-12-11 TD7–TD10，与核对同一个算法）：套餐团每张牌收 1 份成交价、套餐内的抵掉（下面挂门票以后记成「团队套餐」自动折扣），
    // 主手牌收保底差额；主手牌不在这次里、套餐内的打过折或登了团购券的整笔拒绝
    const dealPlan = await dealPlanOf(
      tx,
      priced.map((r) => ({
        visitId: Number(r.id),
        billId: Number(r.billId),
        tagCode: r.tagCode,
        ticket: {
          typeId: r.pick.typeId,
          name: r.pick.name,
          amount: r.ticket.amount,
          discounted: ticketDiscounts.has(Number(r.id)),
          passes: passAmountsOf(r.pick.cards),
          leisure: r.pick.leisureAmount,
        },
      })),
    );
    const dealViews = assertDealSettlable(dealPlan, ids);
    let dealAddTotal = 0;
    let dealCoveredTotal = 0;
    for (const r of priced) {
      const d = dealAmountsOf(dealPlan, Number(r.id));
      r.amount += d.add;
      dealAddTotal += d.add;
      dealCoveredTotal += d.covered;
    }
    // 按摩礼遇（店主 2026-12-12 至 12-13，massage-gift.ts，与核对同一个算法）：来访、账单已锁，按此刻每张牌按摩打完折的金额减裸票。
    // 减掉的与门票打折一样算进服务费的基数、团购券、抹零（ticketCuts）与单项打折合计；门票挂上以后记成那一行的自动折扣
    const holds = await groupBuyHoldsOf(tx, ids);
    const holdLines = await lineNetsOf(
      tx,
      billIds,
      holds.flatMap((h) => h.lineIds ?? []),
    );
    // 团员结账离场时打过的会员折扣（CX104，与核对同一个算法）：照离场时存的落到那几行，和团队套餐抵扣、按摩礼遇一样算进单项打折合计，
    // 门票挂上以后记成那几行的自动折扣；折过的门票不再减按摩礼遇，这几行不再进会员折扣、券、次卡
    const leave = await leaveDiscountsOf(
      tx,
      priced.map((r) => {
        const id = Number(r.id);
        const deal = dealPlan.visits.get(id);
        const taken = ticketDiscounts.has(id) || (deal?.ticketCovered ?? 0) > 0 || holds.some((h) => h.coverTicket && h.visitId === id);
        return { visitId: id, ticket: taken ? 0 : r.ticket.amount, dealLines: deal?.lineCovered };
      }),
    );
    const gift = await massageGiftOf(
      tx,
      rules.massageGift,
      priced.map((r) => ({
        visitId: Number(r.id),
        billId: Number(r.billId),
        tagCode: r.tagCode,
        member: r.memberId !== null,
        cards: r.pick.cards,
        ticketExcluded: ticketDiscounts.has(Number(r.id)) || (dealPlan.visits.get(Number(r.id))?.ticketCovered ?? 0) > 0 || leave.tickets.has(Number(r.id)),
        dealCovered: dealPlan.visits.get(Number(r.id))?.lineCovered,
        room: giftRoomOf(holds, Number(r.id), r.ticket.amount, holdLines),
      })),
      { holdLineIds: new Set(holds.flatMap((h) => h.lineIds ?? [])), off: input.massageGift === false },
    );
    const ticketCuts = new Map<number, { discount: number }>([...ticketDiscounts].map(([id, d]) => [id, { discount: d.discount }]));
    for (const g of gift.plan.visits) if (g.amount > 0) ticketCuts.set(g.visitId, { discount: g.amount });
    const preFeeTotal = priced.reduce((s, r) => s + r.amount, 0);
    const feePlan = lessLeaveDiscounts(
      await checkoutServiceFeePlan(tx, rules.serviceFeeBp, priced, ticketCuts, [...roomFees, ...stayFees], (id) => dealPlan.visits.get(id)?.covered ?? []),
      leave.byVisit,
    );
    const fee = checkoutServiceFee(feePlan, input.payments);
    const serviceFees = fee.byVisit;
    for (const r of priced) r.amount += serviceFees.get(Number(r.id)) ?? 0;
    const total = priced.reduce((s, r) => s + r.amount, 0);
    if (total !== input.expectedTotal) {
      const changes = await recentBillChanges(tx, billIds, ctx, { at: ctx.at ?? new Date(), timeZone: deps.config.timezone });
      throw conflict('PRICE_CHANGED', `应收合计刚刚变为 ${formatYuan(total)}（${changes || '门票可能刚刚跳档，或账单明细有变化'}），请核对后重新确认`, {
        total,
        tickets: priced.map((r) => ({ tagCode: r.tagCode, segments: r.ticket.segments, amount: r.ticket.amount, mealAmount: r.pick.mealAmount, leisureAmount: r.pick.leisureAmount })),
      });
    }
    // 单项打折（8.2.1）：这几张账单上有效的折扣合计，结账时记一笔「单项折扣」（不是收款）；收款只要收到 应收 − 单项折扣
    const lineDiscount = await lineDiscountsOf(tx, billIds);
    // 2026-12-27：在挂门票行与 applyTicketDiscount 之前先分离手工单项折扣与自动折扣/过夜免房费，并记录手工门票折扣金额与授权人
    const manualLineDisc = await manualLineDiscountsOf(tx, billIds);
    // 免过的房费（已达过夜标准）再核一遍：免了以后把按摩作废、打折、转走的，先恢复原价才能结；没免过的不多查
    const staleWaives = manualLineDisc.autoOrWaiverTotal > 0 ? await staleOvernightWaives(tx, billIds) : [];
    if (staleWaives.length) throw conflict('OVERNIGHT_WAIVE_STALE', overnightStaleText(staleWaives), { tagCodes: staleWaives.map((w) => w.tagCode) });
    const manualTicketDiscountCents = [...ticketDiscounts.values()].reduce((n, d) => n + d.discount, 0);
    const ticketAuthStaffIds = [...ticketDiscounts.values()].map((d) => d.row.approvedBy ?? d.row.operatorId);
    // 8.3.32 门票打折：按结账这一刻的门票算（上面已算），与单项打折合在一起（门票挂上账单以后记成那一行的单项折扣）
    const lineDiscountTotal = lineDiscount.total + manualTicketDiscountCents + dealCoveredTotal + gift.plan.total + leave.total;
    if (input.expectedLineDiscount !== undefined && input.expectedLineDiscount !== lineDiscountTotal) {
      throw conflict('PRICE_CHANGED', `单项打折刚刚有变化（现在共折 ${formatYuan(lineDiscountTotal)}），请核对后重新确认`, { total, lineDiscount: lineDiscountTotal });
    }
    // 门店需求 1205-18 自动抹零：收款只要收 应收 − 单项打折 − 抹零（抹零在会员折扣、券都记好以后记成那一行的自动折扣）
    const dealTickets = new Set([...dealPlan.visits].filter(([, d]) => d.ticketCovered > 0).map(([id]) => id));
    // CX95：团员结账时已抹掉的零头（记在押着的预付上）算进全团的抹零，主手牌不再替团员补（来访已锁，押金的写入都先锁来访）
    const waived = await heldWaivedOf(tx, ids);
    const round = await checkoutRoundOffOf(tx, rules.roundOff, {
      visitIds: ids,
      billIds,
      priced,
      ticketDiscounts: ticketCuts,
      dealTickets,
      leave,
      serviceFees,
      due: total - lineDiscountTotal,
      payments: peeled.payments,
      waived,
    });
    // CX52：多扫的部分从扫码那几笔里扣掉、结账时原路退回（页面带的多扫金额要对得上）
    const scan = absorbOverScan(peeled.payments, total - lineDiscountTotal - round.amount, input.scanRefund);
    const payments = scan.payments;
    const paid = assertRoundedSettled(payments, total - lineDiscountTotal, round.amount) + lineDiscountTotal + round.amount;
    // 团购券收款前登记（8.3.34 I19）：按结账这一刻算每张抵多少（与核对同一个算法），收款里要一张不落、金额一致（上面已读）
    const groupBuys = applyGroupBuys(holds, {
      lineNet: holdLines,
      ticketNet: new Map(priced.map((r) => [Number(r.id), r.ticket.amount - (ticketCuts.get(Number(r.id))?.discount ?? 0)])),
      // 团队套餐的成交价、保底差额不用团购券（TD10）
      // 5e-4a（JG52 待确认）：一步退房、一步结束挂的房费不进券、团购券的抵扣——通用团购券能抵的上限不含它们（与核对同一个口径，Codex #808 P1）
      due: preFeeTotal - lineDiscountTotal - dealAddTotal - stayFees.reduce((n, f) => n + f.quote.amount, 0),
      // 会员折扣、店内券、次卡先抵，通用代金券抵剩下的（Codex #169）：按收款里的算；这几样各自的金额在下面按自己的算法核对，对不上整笔拒绝
      benefit: payments.reduce((n, p) => (p.method === 'member_discount' || p.method === 'store_coupon' || p.method === 'count_card' ? n + p.amount : n), 0),
    });
    assertHoldPayments(
      groupBuys.items,
      payments.flatMap((p) => (p.method === 'coupon' ? [p] : [])),
    );

    // 2026-12-27：优惠 / 免单授权与整单调整核销放在可同享会员折扣与店内券落定之后执行（同事务内最后加锁），
    // 以扣除已命中可同享券/会员折扣的项目原价后按最终统一池核对双封顶与退项缩水防套利
    const d0 = discounts[0];
    const hasManualDiscount = manualLineDisc.manualTotal > 0 || manualTicketDiscountCents > 0 || discounts.length > 0;

    // 门票作为明细挂到账单（免票不挂），与本次结账共用操作编号
    const ticketLineOf = new Map<number, number>();
    const feeLineOf = new Map<number, number>();
    const giftByVisit = new Map(gift.plan.visits.map((x) => [x.visitId, x]));
    const billIdByVisit = new Map(priced.map((r) => [Number(r.id), r.billId]));
    for (const r of priced) {
      if (r.ticket.amount > 0) {
        // 8.3.31 一键降档的在名字上写明降了几档（结账单、日结看得到）；1206-06 / 07 / 08 写定出来的票种（几张票的写「A + B」）与档；
        // 畅玩券（2026-12-10，WQ8）并进这一行收的写「+ 畅玩券」（套餐含的票种名里已经写了）
        const pass = passCharged(r.pick.cards) ? PLAY_PASS_SUFFIX : '';
        const name = `门票 · ${r.pick.name}（${r.pick.tierLabel}${r.ticket.segmentsDelta < 0 ? `，降 ${-r.ticket.segmentsDelta} 档` : ''}）${pass}`.slice(0, 48);
        const [line] = await tx<{ id: number }[]>`
          INSERT INTO bill_lines (bill_id, source, item_id, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at,
                                  ticket_type_id, ticket_segments)
          VALUES (${r.billId}, 'bath', NULL, ${name}, ${r.ticket.amount}, 1, ${r.ticket.amount}, ${key}, ${date}, ${ctx.actor.id}, ${at},
                  ${r.pick.typeId}, ${r.ticket.segments})
          RETURNING id`;
        ticketLineOf.set(Number(r.id), line!.id);
        await tx`UPDATE bills SET amount_cents = amount_cents + ${r.ticket.amount}, line_count = line_count + 1 WHERE id = ${r.billId}`;
        // 8.3.32 门票打折记成这一行的单项折扣（会员折扣、券、次卡按单项打折的规矩不再用到这一行）
        const td = ticketDiscounts.get(Number(r.id));
        if (td) {
          await applyTicketDiscount(tx, { lineId: line!.id, billId: r.billId, listAmount: r.ticket.amount, d: td, opKey: key, date, at });
          lineDiscount.lineIds.add(line!.id);
        }
        // 按摩礼遇（AY14）：减掉的记成门票那一行的自动折扣（与门票打折不会同时有：打过折的门票不减）
        const g = giftByVisit.get(Number(r.id));
        if (g && g.amount > 0) {
          await insertAutoDiscount(tx, {
            lineId: line!.id,
            billId: r.billId,
            amount: r.ticket.amount,
            finalAmount: r.ticket.amount - g.amount,
            rule: 'massage_gift',
            reason: massageGiftNote(g).slice(0, 64),
            staffId: ctx.actor.id,
            opKey: key,
            date,
            at,
          });
          lineDiscount.lineIds.add(line!.id);
        }
      }
      // 1206-07：随票餐费另记一行（餐饮；与服务费一样随结账挂、反结账作废，不打会员折扣、不用券，见 couponLines）
      if (r.pick.mealAmount > 0) await insertMealExtraLine(tx, { billId: r.billId, amount: r.pick.mealAmount, name: mealExtraName(r.pick.cards), key, date, staffId: ctx.actor.id, at });
      // 2026-12-10 WQ9：随票娱乐费另记一行（与随票餐费同一个规矩）
      const leisureLine =
        r.pick.leisureAmount > 0
          ? await insertLeisureExtraLine(tx, { billId: r.billId, amount: r.pick.leisureAmount, name: leisureExtraLineName(r.pick.cards), key, date, staffId: ctx.actor.id, at })
          : null;
      // 团队套餐（店主 2026-12-11 TD7）：挂「团队套餐 1 份」（主手牌再挂保底差额），套餐内的明细、门票、随票娱乐费记成「团队套餐」自动折扣
      await postGroupDeal(tx, dealPlan, {
        visitId: Number(r.id),
        billId: r.billId,
        ticketLine: ticketLineOf.get(Number(r.id)) ?? null,
        ticketAmount: r.ticket.amount,
        leisureLine,
        leisureAmount: r.pick.leisureAmount,
        key,
        date,
        staffId: ctx.actor.id,
        at,
      });
      // 门店需求 1205-00：服务费那一行与门票一起挂上（与本次结账共用操作编号）
      const fee = serviceFees.get(Number(r.id)) ?? 0;
      if (fee > 0) feeLineOf.set(Number(r.id), await insertServiceFeeLine(tx, { billId: r.billId, amount: fee, bp: rules.serviceFeeBp, key, date, staffId: ctx.actor.id, at }));
    }

    // CX104：团员离场时打过的会员折扣记成那几行的自动折扣（门票已挂上；在最后那一单的会员折扣、券之前，它们按有折扣的行排除）
    const leaveLines = await postLeaveDiscounts(tx, leave, round, {
      billOf: (visitId) => billIdByVisit.get(visitId)!,
      ticketLineOf,
      staffId: ctx.actor.id,
      opKey: key,
      date,
      at,
    });
    for (const id of leaveLines.values()) lineDiscount.lineIds.add(id);

    // 这些附属记录的新增都要先锁来访。一个普通散客没有这些记录时，在日流水号锁外一次排除
    // 外出锁、未结离店、登记、使用人、使用单的空查。命中任一项时仍走原来的加锁、复核和收尾。
    const plainCash =
      singleCash &&
      !endedSessions.length &&
      !stayPlans.length &&
      !roomFees.length &&
      !usagePlans.length &&
      !holds.length &&
      !dealPlan.visits.size &&
      guests.has(null) &&
      !hasManualDiscount &&
      !lineDiscountTotal &&
      !round.amount;
    const nothingToClose = plainCash && (await noVisitExtras(tx, ids[0]!));

    // 计数器行锁拿到事务结束。先挂门票与服务费，再取正式单号，一次插入，失败同事务回滚。
    const checkoutNo = await nextDocNo(tx, 'checkout', 'JZ', date);
    const [c] = await tx<{ id: number }[]>`
      INSERT INTO checkouts (checkout_no, client_key, total_amount, paid_amount, note, business_date, operator_id, created_at, shift_id)
      VALUES (${checkoutNo}, ${key}, ${total}, ${paid}, ${checkoutNote(input.note, input.depositReturnNote, input.depositRefundRefs)}, ${date}, ${ctx.actor.id}, ${at}, ${shiftId})
      RETURNING id`;
    const checkoutId = c!.id;

    for (const r of priced) {
      await tx`
        INSERT INTO checkout_bills (checkout_id, bill_id, visit_id, amount, stay_minutes, ticket_type_id, ticket_name, ticket_segments, ticket_amount,
                                    ticket_extension_minutes, ticket_extension_benefit_id, ticket_detail)
        VALUES (${checkoutId}, ${r.billId}, ${r.id}, ${r.amount}, ${r.ticket.stayMinutes}, ${r.pick.typeId}, ${r.pick.name.slice(0, 64)}, ${r.ticket.segments},
                ${r.ticket.amount}, ${r.extension?.minutes ?? 0}, ${r.extension?.benefitId ?? null}, ${tx.json({ ...ticketDetailOf(r.pick), ...massageGiftRecordOf(gift, Number(r.id)) } as never)})`;
    }

    // 团购券收款前登记（8.3.34）：门票挂上以后、会员折扣之前写成团购券记录、记上抵的明细（会员折扣、券、次卡按它排除这几行）
    const heldCoupons = await settleGroupBuyHolds(tx, { items: groupBuys.items, ticketLineOf, activeLineIds: new Set(holdLines.keys()), checkoutId, date, at, staffId: ctx.actor.id });

    const tagCodes = priced.map((r) => r.tagCode);
    const memberIds = [...guests].filter((m): m is number => m !== null);
    // 会员折扣（v0.7.25）：门票已挂到账单；在会员一行锁里（id 升序，储值随后锁同样的行）处理完到期再按此刻的明细核对（M45：必须带上省得最多的一种）
    const md = memberDiscounts[0];
    const memberDiscount = await settleMemberDiscount(tx, {
      guests: priced.flatMap((r) => (r.memberId ? [{ memberId: Number(r.memberId), memberName: r.memberName ?? '', tagCode: r.tagCode, billId: r.billId }] : [])),
      companions: priced.flatMap((r) => (r.memberId ? [] : [{ tagCode: r.tagCode, billId: r.billId }])),
      input: md ? { memberId: md.memberId, benefitId: md.benefitId, amount: md.amount } : null,
      // 店内券、次卡仍与会员折扣严格二选一；人工优惠按权益 stackable 开关控制是否可同享
      otherReduction: storeCoupons.length > 0 || countCards.length > 0,
      hasManualDiscount,
      hasBillDiscount: discounts.length > 0,
      date,
    });
    // 手牌押金（8.2.1）：会员一行已在上面锁住，押着的押金按 id 升序锁、一起退掉（储值扣的先退回原卡，下面的储值支付按退回以后的余额扣）
    // CX13：抵扣行带押金编号，按它算每笔用掉多少；扫码先付的多出的原路退回付款人（提交以后去退），别人付的现金多出的要写退给谁
    const settled = await settleDepositsAtCheckout(tx, deps, {
      visitIds: ids,
      checkoutId,
      shiftId,
      date,
      at,
      ctx,
      offsets: payments.flatMap((p) =>
        isDepositOffset(p)
          ? [
              {
                depositNo: p.depositNo,
                method: p.method,
                amount: p.amount,
                ...(p.method === 'on_account' ? { accountId: p.accountId, signer: p.signer } : p.method === 'wallet' ? { memberId: p.memberId } : {}),
              },
            ]
          : [],
      ),
      room: total - lineDiscountTotal - round.amount - benefitTotal(payments),
      returnNote: input.depositReturnNote,
      refundRefs: input.depositRefundRefs,
    });
    const deposits = settled.deposits;
    overScanRefunds.push(...settled.payRefunds);
    // 锁牌外出（8.2.7）：结了账的客人不再锁着（预售已经作为押金在上面一起抵扣）
    if (!nothingToClose) await releaseAwayLocksAtCheckout(tx, ids, ctx.actor.id, at);
    const recorded = await recordCheckoutPayments(tx, deps, {
      checkoutId,
      checkoutNo,
      payments,
      discount: null,
      tagCodes,
      billIds,
      memberIds,
      date,
      at,
      ctx,
      memberDiscount,
      companyScope: { visitIds: ids, tableSessionIds: [] },
      heldCoupons,
      skipScanGate: !!backfill || !!options.history,
      history: !!options.history,
      scanOver: scan.scanOver,
      overScanRefunds,
      stayScan: peeled.scanExtra,
      stayVisitIds: stayIds,
      pinProofs,
      giftLines: giftMassageLines(gift),
      carried: settled.carried,
      hasManualDiscount,
    });
    // 2026-12-27 WCP 四层级 + 统一池双封顶 + 同享权益不折上折 + 退项缩水防套利复检（锁顺序：在券/会员折扣之后、最后锁整单调整与授权凭据）
    const perkLineIds = [...(memberDiscount?.lineIds ?? []), ...recorded.storeCouponLineIds];
    const perkCoveredBaseCents = await perkCoveredBaseCentsOf(tx, billIds, perkLineIds);
    const unheldCouponTotal = payments.reduce((n, p) => n + (p.method === 'coupon' && p.holdId === undefined ? p.amount : 0), 0);
    const finalPool = buildManualDiscountPool({
      grossPreFeeWithoutDeal: preFeeTotal - dealAddTotal,
      autoOrWaiverLineDiscountCents: manualLineDisc.autoOrWaiverTotal,
      dealCoveredTotal,
      giftTotal: gift.plan.total,
      leaveTotal: leave.total,
      groupBuyTotal: groupBuys.total,
      extraGroupBuyCents: unheldCouponTotal,
      perkCoveredBaseCents,
      lineUsedCents: manualLineDisc.manualTotal,
      ticketUsedCents: manualTicketDiscountCents,
      adjustmentUsedCents: 0,
    });
    const totalManualDiscountCents = manualLineDisc.manualTotal + manualTicketDiscountCents + (d0?.amount ?? 0);
    const adjustment = await takeAdjustment(tx, {
      visitIds: ids,
      adjustmentId: d0?.adjustmentId ?? null,
      amount: d0?.amount ?? null,
      baseCents: finalPool.baseCents,
      totalManualDiscountCents,
    });
    // 8.3.34 / CX03 / TD10 / 2026-12-27：整单打折基数不含服务费、团队套餐成交价、团购券抵扣、团员离场折及可同享券/会员折扣命中原价
    const discountable = Math.max(0, preFeeTotal - lineDiscountTotal - groupBuys.total - dealAddTotal - perkCoveredBaseCents);
    if (adjustment && adjustment.rateBp !== null && (groupBuys.total > 0 || dealAddTotal > 0 || leave.total > 0 || perkCoveredBaseCents > 0) && adjustment.base > discountable) {
      const gone = [
        dealAddTotal > 0 ? `团队套餐按成交价收的 ${formatYuan(dealAddTotal)}` : '',
        groupBuys.total > 0 ? `团购券抵掉的 ${formatYuan(groupBuys.total)}` : '',
        leave.total > 0 ? `团员离场时打过的会员折扣 ${formatYuan(leave.total)}` : '',
        perkCoveredBaseCents > 0 ? `可同享券/会员折扣已命中的 ${formatYuan(perkCoveredBaseCents)}` : '',
      ].filter(Boolean);
      throw conflict('ADJUSTMENT_BASE', `整单打折是按 ${formatYuan(adjustment.base)} 打的；${gone.join('、')}不再打折，能打折的只剩 ${formatYuan(discountable)}：请撤销整单打折，按现在的重新打`);
    }
    if (d0 && !adjustment && !d0.grantId) throw badRequest('优惠 / 免单要带当场授权或整单调整');
    const discount = adjustment
      ? { approverId: adjustment.approverId, approverName: adjustment.approverName, reason: adjustment.reason, grantId: adjustment.grantId }
      : d0?.grantId
        ? {
            ...(await consumeDiscountGrant(tx, {
              grantId: d0.grantId,
              actor: ctx.actor,
              visitIds: ids,
              amount: d0.amount,
              baseCents: finalPool.baseCents,
              totalManualDiscountCents,
              usedRef: `checkout:${key}`,
            })),
            grantId: d0.grantId,
          }
        : null;
    if (adjustment) await markAdjustmentApplied(tx, adjustment.adjustmentId, checkoutId);
    if (discount && d0) {
      await tx`
        INSERT INTO checkout_payments (checkout_id, method, amount, ref, approved_by, grant_id)
        VALUES (${checkoutId}, 'discount', ${d0.amount}, ${discount.reason}, ${discount.approverId}, ${discount.grantId})`;
    } else if (manualLineDisc.manualTotal + manualTicketDiscountCents > 0) {
      // 防先折后退项/拆单/叠加同享权益导致基数缩水套利：复核全组累计人工优惠是否在最高批复层级承受范围内
      const ticketTierMap = await staffWcpTiersOf(tx, ticketAuthStaffIds);
      const allTiers = [
        ...manualLineDisc.manualAuthorizedTiers,
        ...[...ticketDiscounts.values()].map((d) => {
          const sid = d.row.approvedBy ?? d.row.operatorId;
          return ticketTierMap.get(sid) ?? normalizeStoredDiscountTier(d.row.tier) ?? 'staff';
        }),
      ];
      const highestTier = highestWcpTier(allTiers);
      if (!withinTierCap(highestTier, rules.discountPolicy, finalPool.baseCents, totalManualDiscountCents)) {
        throw conflict(
          'MANUAL_DISCOUNT_POOL_EXCEEDED',
          `原价变化或剔除同享优惠后，本单累计人工优惠 ${formatYuan(totalManualDiscountCents)}（可优惠原价总额 ${formatYuan(finalPool.baseCents)}，${effectiveDiscountRateText(finalPool.baseCents, totalManualDiscountCents)}）已超过已批复最高层级「${WCP_DISCOUNT_TIER_SHORT_LABELS[highestTier]}」（${tierCapLabel(rules.discountPolicy[highestTier])}）的本单上限，请先撤销部分优惠或请更高层级处理`,
          { baseCents: finalPool.baseCents, totalManualDiscountCents, highestTier },
        );
      }
    }
    await returnReleasedCards(tx, deps, settled.cards, { checkoutId, shiftId, date, at, ctx });
    // 房费挂到账单上，记哪张登记单收过、房间事件。挂在会员折扣与记收款以后：房费不打会员折扣、不进券的抵扣（与核对、预览一致）——
    // 先挂再记收款时，券、次卡按挂上以后的明细重算（redeemCoupon 重读 couponLines），限部门的折扣券多算房费那一行，整笔报「券额变了」（与 #803 客房同一个缺陷）
    if (roomFees.length) {
      await chargeCashierRoomFeesTx(tx, roomFees, { billOf: (visitId) => billIdByVisit.get(visitId)!, key, at, today: date, staffId: ctx.actor.id });
    }
    // 5e-4a（JG45）：退房并结账——要补的客房房费挂上、入住单退房、房间待打扫（与前台退房一样）。挂在记收款以后：券、次卡按核对时的明细
    // 重新核对与计算（redeemCoupon 重读 couponLines），补的这一行不进券的抵扣（与核对、预览一致，Codex #803 P1）；在部门快照之前，快照照样算进它
    if (stayPlans.length) await closeStaysAtCheckoutTx(tx, stayPlans, { key, actorId: ctx.actor.id, at, date, ip: ctx.ip });
    // 5e-4a：结束并结账——登记单 → 使用单（与结账收尾同一个顺序），挂房费、结束使用单；同样挂在记收款以后（不进券、次卡的抵扣）、部门快照以前
    await endUsagesAtCheckoutTx(tx, usagePlans, {
      visitIds: ids,
      billOf: (visitId) => billIdByVisit.get(visitId)!,
      at,
      date,
      key,
      actor: ctx.actor,
      ip: ctx.ip,
    });
    // CX12：留下的每张各记一笔「预付当前消费」，写付款人；扫码的那几笔记下是哪笔扫码的钱、在这张结账单里收的（CX13 退钱原路退回付款人）
    const stayRecords: { tagCode: string; amount: number; depositIds: number[] }[] = [];
    const payer = `由 ${tagCodes.join('、')} 结账时先付`.slice(0, 64);
    for (const st of stays) {
      const v = lockedAll.get(st.visitId)!;
      const depositIds: number[] = [];
      for (const [j, part] of (peeled.parts.get(st.visitId) ?? []).entries()) {
        depositIds.push(
          await insertDeposit(tx, deps, {
            visit: v,
            input: { clientKey: key, amount: part.amount, method: part.method, reason: PREPAY_REASON, ref: part.ref.slice(0, 64), kind: 'current_bill_prepay', payerNote: payer },
            key: derivedKey(key, `stay:${st.visitId}:${j}`),
            shiftId,
            at,
            ctx,
            link: { checkoutId, payTxId: part.payTxId },
            paySettled: true,
          }),
        );
      }
      const [h] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${v.tagId}`;
      stayRecords.push({ tagCode: h!.code, amount: st.amount, depositIds });
    }
    // 自动抹零记在那一行上（会员折扣、券、次卡、团购券都已记好），随单项打折记进同一笔「单项折扣」；落在团员折过的行上的已经合进那一条
    const roundLine = leaveLines.get(round.target ?? '') ?? (await applyAutoRoundOff(tx, round, { ticketLineOf, feeLineOf, staffId: ctx.actor.id, opKey: key, date, at }));
    if (lineDiscountTotal + round.amount > 0) {
      await tx`
        INSERT INTO checkout_payments (checkout_id, method, amount, ref)
        VALUES (${checkoutId}, 'line_discount', ${lineDiscountTotal + round.amount}, ${lineDiscountRef(lineDiscount.lineIds.size, round.amount, dealCoveredTotal, gift.plan.total, leave.total)})`;
    }
    await snapshotCheckoutItems(tx, checkoutId);
    // 扣库存（8.0.20）：不进厨房的明细按用料记「该扣多少」，只插入、不碰库存的锁；每分钟的任务再开耗用单
    await recordSaleUsage(tx, checkoutId, billIds, date);

    // 结清：账单与来访结束，手牌释放；同行组没有在店客人时关闭
    await tx`UPDATE bills SET status = 'settled', closed_at = ${at} WHERE id IN ${tx(billIds)}`;
    // 结账锁单（8.3.27 I04）在这里一并解开（同一个事务，已锁来访）；反结账恢复在店时就是没锁
    await tx`
      UPDATE visits SET status = 'settled', closed_at = ${at}, closed_by = ${ctx.actor.id}, bill_locked_at = NULL, bill_locked_by = NULL, bill_lock_reason = NULL
      WHERE id IN ${tx(ids)}`;
    // 钱收齐了：这几张手牌上没处理完的未结离店自动消掉（店主 2026-12-27 GP5，docs/GUEST_PENDING.md）；上报不动。
    // 免单、公司承担、挂到协议单位的没有收齐，照旧留着等前厅部负责人处理，会员下次发牌也照旧拦
    const collected = !payments.some((p) => NOT_COLLECTED.has(p.method));
    const unsettledCleared = collected && !nothingToClose ? await clearUnsettledOnCheckout(tx, ids, { actorId: ctx.actor.id, at, date }) : [];
    for (const g of new Set(priced.map((r) => r.groupId))) await closeGroupIfEmpty(tx, g, at);
    // 派对房等的使用单（v0.7.19）：使用人结账时一起结束（在结账已有的锁之后，按 id 升序锁）
    const usages = nothingToClose ? [] : await closeUsagesOfVisits(tx, ids, 'checkout', { at, staffId: ctx.actor.id });
    // 实时位置（v0.7.17）：客人离店、当前位置清掉；结账时一起下钟的技师回休息区（先客人、再技师，按固定顺序锁当前位置）
    await locateGone(tx, ids, 'checkout', { type: 'checkout', id: checkoutId }, { at, staffId: ctx.actor.id });
    await locateSessionEnd(tx, endedSessions, { at, staffId: ctx.actor.id });

    if (backfill) await recordBackfill(tx, backfill, { kind: 'checkout', opKey: key, checkoutId, businessDate: date, actor: ctx.actor });
    await saveKey(tx, key, 'checkout', requestHash, checkoutId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_checkout',
      targetType: 'checkout',
      targetId: checkoutId,
      detail: {
        docNo: checkoutNo,
        tags: tagCodes,
        total,
        payments: payments.map((p) => ({ method: p.method, amount: p.amount })),
        ...(scan.scanOver.size ? { scanRefund: input.scanRefund } : {}),
        tickets: priced.map((r) => ({
          tagCode: r.tagCode,
          ticket: r.ticketName,
          segments: r.ticket.segments,
          amount: r.ticket.amount,
          ...(r.extension ? { extension: { minutes: r.extension.minutes, benefitId: r.extension.benefitId, version: r.extension.version } } : {}),
        })),
        ...(discount ? { discount: { amount: discounts[0]!.amount, reason: discount.reason, approverId: discount.approverId, approverName: discount.approverName } } : {}),
        ...(memberDiscount ? { memberDiscount: { memberId: memberDiscount.memberId, benefitId: memberDiscount.benefitId, rate: memberDiscount.rate, amount: memberDiscount.amount } } : {}),
        ...(usages.length ? { usages } : {}),
        ...(roomFees.length ? { roomFees: roomFees.map((f) => ({ room: f.label, tagCode: f.quote.tagCode, amount: f.quote.amount, chargedMinutes: f.quote.chargedMinutes })) } : {}),
        ...(unsettledCleared.length ? { unsettledCleared } : {}),
        ...(unstarted.length ? { unstartedSessions: unstarted.map((u) => u.sessionNo) } : {}),
        ...(lineDiscountTotal ? { lineDiscount: { amount: lineDiscountTotal, lineIds: [...lineDiscount.lineIds] } } : {}),
        ...(serviceFees.size ? { serviceFee: { bp: rules.serviceFeeBp, base: fee.base, lines: [...feeLineOf.values()], amount: fee.amount } } : {}),
        ...(round.amount ? { roundOff: { mode: rules.roundOff, amount: round.amount, lineId: roundLine } } : {}),
        ...(dealViews.length
          ? {
              groupDeal: {
                teams: dealViews.map((g) => ({ bookingNo: g.bookingNo, price: g.price, arrived: g.arrived, minCount: g.minCount, shortfall: g.shortfall })),
                charged: dealAddTotal,
                covered: dealCoveredTotal,
              },
            }
          : {}),
        ...(deposits.length ? { depositsRefunded: deposits } : {}),
        // CX100：应收不够抵、整笔放掉的挂账（没生成应收）、会员卡（退回原卡）
        ...(settled.released.length ? { depositsReleased: settled.released } : {}),
        ...(stayRecords.length ? { stays: stayRecords } : {}),
        ...(settled.returned.length ? { depositReturned: { items: settled.returned, ...(input.depositReturnNote ? { note: input.depositReturnNote } : {}) } } : {}),
        ...backfillDetail(backfill),
      },
      ip: ctx.ip,
      businessDate: date,
    });
    checkoutTagIds = await stageClothesSyncTx(
      tx,
      deps,
      [...locked.values()].map((v) => ({ tagId: Number(v.tagId), mode: 'free' as const, source: 'checkout' as const, reason: '客人结账离场关锁' })),
    );
    return checkoutId;
  };
  // 先记下经办班次，再在事务和业务锁外等候。等待中若交班，仍由 lockPaymentShift 拦下。
  const submit = () => runIdempotent(deps, { key, opType: 'checkout', requestHash }, post);
  const run = singleCash ? await withCashWindow(deps.sql, submit) : await submit();
  if (!run.replayed && checkoutTagIds.length) dispatchClothesSync(deps, checkoutTagIds);
  // CX52：多扫自动原路退回的，提交以后去支付方退（没退成的每分钟再退）
  if (overScanRefunds.length) await processRefunds(deps, overScanRefunds);
  return getCheckout(deps.sql, run.refId);
}

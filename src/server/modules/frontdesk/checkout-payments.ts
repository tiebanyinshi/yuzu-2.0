// 结账的收款入账（从 checkout.ts 拆出，收银台抢救 2026-12-05）：收款的基本核对、合计核对、明细快照与逐笔入账（手牌结账与桌台结账共用）。
// 加锁顺序见 checkout.ts 开头与 docs/LOCKING.md。

import { formatHkd, hkdDue, rateText as hkdRateText, hkdWorth } from '@shared/cashier-v8230';
import { COUPON_PLATFORM_LABELS, isManualEpay, isPosRef, MANUAL_EPAY_REF_REQUIRED, type CouponPlatform } from '@shared/checkout';
import { MAX_COUNT_CARDS_PER_CHECKOUT } from '@shared/count-cards';
import { companyReasonText } from '@shared/dining-v8224';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { z } from 'zod';
import { consumeCompanyGrant, consumePayTxReuseGrant } from '../../auth/grants';
import type { Tx } from '../../db';
import type { Deps, OpContext } from '../../lib/context';
import { badRequest, conflict, forbidden, unprocessable } from '../../lib/errors';
import { redeemCountCards } from '../count-cards';
import { couponLines, redeemCoupon } from '../coupon-checkout';
import { assertNoGiftConflict } from './massage-gift';
import type { MemberDiscountEntry } from '../member-discounts';
import { assertManualScanPayAllowed, lockPayTxForUse, markPayTxUsed, refundOverScan } from '../pay-terminal';
import { lockPlatformCode, redemptionOfCode } from '../platform-redemptions';
import { assertNotVerified, lockVerificationForUse, markVerificationUsed } from '../platform-verify';
import { chargeOnAccount } from '../receivables';
import { discountShare } from '@shared/wallet-lots';
import { consumeForCheckout } from '../wallet';
import { assertWalletPayInTx, type PinProofs } from './pay-pin';
import type { CarriedDeposit } from './tag-deposits';
import { type HkdTender, Payment } from './checkout-input';
import { loadFrontdeskRules } from './common';
import { assertNotHeld } from './group-buy-holds';

// ───────────────────────── 结账 ─────────────────────────

export type CheckoutPaymentInput = z.infer<typeof Payment>;

/** 收款的基本核对（手牌结账与桌台结账共用）：优惠最多一笔、「其他」要备注、储值要有权限、同一会员与同一张券不重复 */
export function splitPayments(payments: CheckoutPaymentInput[], actor: OpContext['actor']) {
  // CX103：带押金编号的是团员离场时已经扣过、转到这张单上的，不算这次新扣的——权限、一位会员一笔、只能刷这次客人的卡、补录不能用储值、
  // 消费密码、到期赠金都只管新扣的（调用方按返回的 wallets 核对）
  const wallets = payments.flatMap((p) => (p.method === 'wallet' && !isDepositOffset(p) ? [p] : []));
  const coupons = payments.filter((p) => p.method === 'coupon');
  const discounts = payments.filter((p) => p.method === 'discount');
  const storeCoupons = payments.filter((p) => p.method === 'store_coupon');
  const memberDiscounts = payments.filter((p) => p.method === 'member_discount');
  const countCards = payments.filter((p) => p.method === 'count_card');
  // CX100：带押金编号的是团员结账离场时挂的、转到这张单上，离场时已经核对过权限，不算这次新挂的
  const onAccounts = payments.filter((p) => p.method === 'on_account' && !isDepositOffset(p));
  if (discounts.length > 1) throw badRequest('优惠 / 免单最多登记一笔，请合并金额后重新授权');
  // 挂账（8.0.7）：一张结账单最多挂一个协议单位、一笔
  if (onAccounts.length > 1) throw badRequest('一张结账单只能挂一笔账，请合并金额');
  if (onAccounts.length && !can(actor, 'frontdesk.onAccount')) throw forbidden('当前岗位不能挂账，请值班经理以上结账');
  // 券（v0.7.20）：每张结账单最多 1 张；2026-12-27 起开启「可与其他优惠同享」的券允许与优惠/减免同单且不折上折（在 redeemCoupon 按模板 stackable 强校验）
  if (storeCoupons.length > 1) throw badRequest('每张结账单最多用 1 张券');
  // 会员折扣（v0.7.25，M13）：一张结账单只享一种，仍与店内券严格二选一；2026-12-27 起开启同享的会员折扣允许与人工优惠同单（在 settleMemberDiscount 按 stackable 强校验）
  if (memberDiscounts.length > 1) throw badRequest('一张结账单只享一种会员折扣');
  if (memberDiscounts.length && storeCoupons.length) throw badRequest('会员折扣不能和券同时用，请二选一');
  // 次卡（v0.7.28，N5）：一张结账单最多几张卡、同一张卡合并成一笔；不和券、会员折扣、优惠 / 免单同时用（与它们之间一样二选一）
  if (countCards.length > MAX_COUNT_CARDS_PER_CHECKOUT) throw badRequest(`一张结账单最多用 ${MAX_COUNT_CARDS_PER_CHECKOUT} 张次卡`);
  if (new Set(countCards.map((c) => c.cardId)).size !== countCards.length) throw badRequest('同一张次卡请合并为一笔（抵几次写在一起）');
  if (countCards.length && (storeCoupons.length || discounts.length || memberDiscounts.length)) throw badRequest('次卡不能和券、会员折扣、优惠 / 免单同时用，请二选一');
  if (payments.some((p) => p.method === 'other' && !p.ref)) throw badRequest('「其他」收款请在备注里写明收的是什么');
  // 收银台改版 CX73：手工登记的微信、支付宝、银行卡（没挂扫码收款的）必填参考号，日报与每天的导出按它对账
  // CX13：押金 / 预付的抵扣行（带押金编号）不是新收的钱，不要参考号
  if (payments.some((p) => 'ref' in p && isManualEpay(p) && !isDepositOffset(p) && !isPosRef(p.ref))) throw badRequest(MANUAL_EPAY_REF_REQUIRED, { field: 'ref' });
  const offsets = payments.flatMap((p) => (isDepositOffset(p) ? [p] : []));
  if (offsets.some((p) => p.method !== 'on_account' && p.method !== 'wallet' && (p.method === 'other' || p.payTxId || p.hkd)))
    throw badRequest('押金抵扣只能是现金、微信、支付宝、银行卡，不能带扫码收款或港元');
  if (new Set(offsets.map((p) => p.depositNo)).size !== offsets.length) throw badRequest('同一笔押金的抵扣请合并为一笔');
  // 公司承担（8.2.4）：一张结账单最多一笔；选「其他」要写说明
  const companies = payments.filter((p) => p.method === 'company');
  if (companies.length > 1) throw badRequest('公司承担一张结账单只能登记一笔，请合并金额后重新授权');
  if (companies.some((p) => p.reason === 'other' && p.note.length < 2)) throw badRequest('公司承担选「其他」请写说明');
  // 扫码收款（8.0.21）：微信、支付宝能带；POS 推单刷的卡（银行卡，docs/ALLINPAY.md 第 7 节）也能带。同一笔不能登记两次
  if (payments.some((p) => 'hkd' in p && p.hkd && (p.method !== 'cash' || p.payTxId))) throw badRequest('只有现金能收港元');
  const payTxIds = payments.flatMap((p) => ('payTxId' in p && p.payTxId ? [{ method: p.method, id: p.payTxId }] : []));
  if (payTxIds.some((x) => x.method !== 'wechat' && x.method !== 'alipay' && x.method !== 'bank_card')) throw badRequest('只有微信、支付宝的扫码收款与 POS 推单刷的卡能这样登记');
  if (payments.some((p) => 'reuseGrantId' in p && p.reuseGrantId && !p.payTxId)) throw badRequest('挪用的授权只能跟扫码收款一起带');
  if (new Set(payTxIds.map((x) => x.id)).size !== payTxIds.length) throw badRequest('同一笔扫码收款不能登记两次');
  if (wallets.length && !can(actor, 'consume.create')) throw forbidden('当前岗位不能用会员储值收款');
  if (new Set(wallets.map((w) => w.memberId)).size !== wallets.length) throw badRequest('同一位会员的储值支付请合并为一笔');
  if (new Set(coupons.map((c) => `${c.platform}:${c.code}`)).size !== coupons.length) throw badRequest('同一张团购券不能登记两次');
  return { wallets, coupons, discounts, storeCoupons, memberDiscounts, countCards, onAccounts };
}

/**
 * 收银台改版 CX52：多扫了（店主：收银员搞错的不能让客人再付一次）。收款合计超过要收的、多出的不超过扫码到账的那几笔时，
 * 页面带上它看到的多扫金额（scanRefund），与服务端此刻算的一致才结：从最后几笔扫码里扣掉多出的部分、按要收的记，
 * 多出的结账时原路退回（recordCheckoutPayments 的 scanOver）。对不上的拒绝（页面已过时）；不带的照旧按「收款合计多了」拒绝。
 * 一笔扫码整笔都多了的，金额记成 0：不入账，整笔原路退回。
 */
export function absorbOverScan<P extends CheckoutPaymentInput>(payments: P[], due: number, declared: number | undefined): { payments: P[]; scanOver: Map<number, number> } {
  const scanOver = new Map<number, number>();
  if (declared === undefined) return { payments, scanOver };
  const over = payments.reduce((s, p) => s + p.amount, 0) - due;
  if (over !== declared) {
    throw conflict('SCAN_REFUND_CHANGED', over > 0 ? `多扫的金额变了（现在多 ${formatYuan(over)}），请核对后重新确认` : '现在没有多扫的了，请核对后重新确认', { over: Math.max(0, over) });
  }
  let left = over;
  const out = [...payments];
  for (let i = out.length - 1; i >= 0 && left > 0; i--) {
    const p = out[i]!;
    // POS 刷的卡不自动原路退（云MIS 不退款，TL15）：多出来的要收银员核对
    if (!('payTxId' in p) || !p.payTxId || p.method === 'bank_card') continue;
    const take = Math.min(left, p.amount);
    scanOver.set(p.payTxId, take);
    out[i] = { ...p, amount: p.amount - take };
    left -= take;
  }
  if (left > 0) throw unprocessable('NOT_SETTLED', `多出的 ${formatYuan(left)} 不是扫码收的，不能自动原路退：请核对现金、刷卡这几笔（POS 刷多了在 POS 上退）`, { total: due, paid: due + over });
  return { payments: out, scanOver };
}

/** CX13：押金 / 预付的抵扣行（收银台按押着的押金先填好的同样方式的收款，带押金编号） */
export const isDepositOffset = (p: CheckoutPaymentInput): p is Extract<CheckoutPaymentInput, { depositNo?: string }> & { depositNo: string } =>
  'depositNo' in p && typeof p.depositNo === 'string' && p.depositNo.length > 0;

/** 能替留下的手牌先付的收款方式（CX12）：现金、银行卡、微信、支付宝（手工登记或扫码）；储值、团购券、挂账这些不能替别人先付 */
const STAY_METHODS = ['cash', 'bank_card', 'wechat', 'alipay'] as const;
type StayMethod = (typeof STAY_METHODS)[number];
export interface StayPart {
  method: StayMethod;
  amount: number;
  ref: string;
  payTxId: number | null;
}

/**
 * 收银台改版 CX12（买单不离场按手牌）：留下的几张手牌此刻的全额从收款里取出来——按「从后往前」取现金、银行卡、微信、支付宝那几笔
 * （押金抵扣、港元现金不取：抵扣不是新收的钱），每张取到几种方式就记几笔预付。取完以后剩下的收款按离场的应收核对。
 * 取不够的拒绝（STAY_NOT_COVERED）。扫码那一笔取到 0 也留着（照样记成这张结账单用掉的），别的取到 0 的去掉。
 * scanExtra：每笔扫码替留下的先付了多少（入账核对的金额要加上它）
 */
export function peelStays<P extends CheckoutPaymentInput>(
  payments: P[],
  stays: readonly { visitId: number; amount: number }[],
): { payments: P[]; parts: Map<number, StayPart[]>; scanExtra: Map<number, number> } {
  const parts = new Map<number, StayPart[]>();
  const scanExtra = new Map<number, number>();
  if (!stays.length) return { payments, parts, scanExtra };
  const out = [...payments];
  let i = out.length - 1;
  for (const s of stays) {
    let left = s.amount;
    const mine: StayPart[] = [];
    while (left > 0 && i >= 0) {
      const p = out[i]!;
      // POS 推单刷的卡（带交易编号的银行卡）不替留下的先付：预付挂的交易只能是微信、支付宝扫的（tag_deposits_pay_tx_chk）
      const posPush = p.method === 'bank_card' && 'payTxId' in p && !!p.payTxId;
      const ok = (STAY_METHODS as readonly string[]).includes(p.method) && !isDepositOffset(p) && !('hkd' in p && p.hkd) && !posPush;
      if (!ok || p.amount <= 0) {
        i--;
        continue;
      }
      const take = Math.min(left, p.amount);
      const payTxId = 'payTxId' in p && p.payTxId ? p.payTxId : null;
      mine.push({ method: p.method as StayMethod, amount: take, ref: 'ref' in p && typeof p.ref === 'string' ? p.ref : '', payTxId });
      if (payTxId) scanExtra.set(payTxId, (scanExtra.get(payTxId) ?? 0) + take);
      out[i] = { ...p, amount: p.amount - take };
      left -= take;
    }
    if (left > 0) {
      const pos = payments.some((p) => p.method === 'bank_card' && 'payTxId' in p && !!p.payTxId) ? '；POS 推单刷的卡也不能替别人先付，请手输小票参考号登记' : '';
      throw unprocessable('STAY_NOT_COVERED', `买单不离场的手牌还差 ${formatYuan(left)} 没收到：买单不离场只能用现金、银行卡、微信、支付宝付（储值、团购券、挂账不能替别人付${pos}），请核对收款`, {
        visitId: s.visitId,
        short: left,
      });
    }
    parts.set(s.visitId, mine);
  }
  return { payments: out.filter((p) => p.amount > 0 || ('payTxId' in p && p.payTxId)), parts, scanExtra };
}

/** 一笔港元现金：客人实给的（港仙）、汇率、折成的人民币与找零（分） */
export interface HkdPaid {
  tendered: number;
  ratePpm: number;
  worth: number;
  change: number;
}

/**
 * 港元现金折多少、够不够付、找多少（8.2.30）：汇率要等于门店此刻的汇率（页面看到的已过时就拒绝），折成的人民币要够这笔收款，多的找人民币。
 * 结账与团员结账离场（CX100「汇率与找零照普通结账」）只有这一份；rate 是门店此刻的汇率，没设为 null
 */
export function hkdOf(rate: number | null, amount: number, hkd: z.output<typeof HkdTender>): HkdPaid {
  if (rate === null) throw unprocessable('HKD_DISABLED', '门店没有设港元汇率，不能收港元；请店长在后台「手牌与前台 → 收银台」设好汇率');
  if (hkd.ratePpm !== rate) throw conflict('HKD_RATE_CHANGED', `港元汇率已改成 ${hkdRateText(rate)}，请按新汇率重新核对`, { ratePpm: rate });
  const worth = hkdWorth(hkd.tendered, rate);
  if (worth < amount) {
    const due = hkdDue(amount, rate);
    throw unprocessable('HKD_SHORT', `客人给的 ${formatHkd(hkd.tendered)} 只折 ${formatYuan(worth)}，不够这笔 ${formatYuan(amount)}；至少要 ${formatHkd(due)}`, { worth, due });
  }
  return { tendered: hkd.tendered, ratePpm: rate, worth, change: worth - amount };
}

/** 收款合计必须等于应收（手牌结账与桌台结账共用） */
export function assertSettled(payments: CheckoutPaymentInput[], total: number) {
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  if (paid !== total) {
    throw unprocessable('NOT_SETTLED', paid < total ? `还差 ${formatYuan(total - paid)} 没有收，结清才能离店` : `收款合计多了 ${formatYuan(paid - total)}，请核对（现金找零不用登记，按应收金额记）`, {
      total,
      paid,
    });
  }
  return paid;
}

/**
 * 部门营业额快照（v0.7.6）：记好收款（含优惠 / 免单）之后调用，按这次要结的有效明细记下各部门、各项目的数量与金额，
 * 优惠按金额比例分摊到各项（数据库函数 yuzu_snapshot_checkout_items，升级时也用它给已有的结账单补记）。手牌、桌台结账共用。
 * 补录到更早时刻的结账也按这一刻的有效明细记：之后才转走、作废的明细不算进来，与结账金额一致
 */
export async function snapshotCheckoutItems(tx: Tx, checkoutId: number) {
  // 普通门票和价目项目没有优惠时，无需做分摊、排序和补尾差。只认这次结账实际写入的行，
  // 整单都符合才写入，任一行需要特殊归类或分摊就整单沿用 1200 的函数，不能只快照一部分。
  // 先取本单的账单号再按 bill_id 找明细，避免统计信息滞后时从全店有效明细反查本单。
  const plain = await tx`
    WITH lines AS MATERIALIZED (
      SELECT l.id, l.source, l.charge_kind, l.ticket_type_id, l.item_id, l.name, l.quantity, l.amount
      FROM bill_lines l
      WHERE l.bill_id = ANY(ARRAY(SELECT bill_id FROM checkout_bills WHERE checkout_id = ${checkoutId}))
        AND l.status = 'active'
    )
    INSERT INTO checkout_items (checkout_id, category, name, quantity, amount, discount)
    SELECT ${checkoutId}, CASE WHEN l.ticket_type_id IS NOT NULL THEN '门票' ELSE coalesce(nullif(si.category, ''), '未分类') END,
           l.name, sum(l.quantity)::int, sum(l.amount)::bigint, 0
    FROM lines l LEFT JOIN service_items si ON si.id = l.item_id
    WHERE NOT EXISTS (
      SELECT 1 FROM checkout_payments WHERE checkout_id = ${checkoutId} AND method NOT IN ('cash', 'wechat', 'alipay', 'bank_card')
    ) AND NOT EXISTS (
      SELECT 1 FROM lines x
      WHERE x.source NOT IN ('bath', 'dining', 'therapist') OR x.charge_kind IN ('group_package', 'group_min')
         OR (x.ticket_type_id IS NULL AND x.item_id IS NULL)
         OR EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = x.id AND d.status = 'active')
         OR EXISTS (SELECT 1 FROM room_stay_charges rc WHERE rc.line_id = x.id)
         OR EXISTS (SELECT 1 FROM space_usage_charges uc WHERE uc.line_id = x.id)
    )
    GROUP BY 2, 3`;
  if (plain.count === 0) await tx`SELECT yuzu_snapshot_checkout_items(${checkoutId}, true)`;
}
/**
 * 登记这张结账单的收款（手牌结账与桌台结账共用）：会员储值按会员 id 升序逐位记账（同一事务里生成消费单与余额流水），
 * 团购券（同一平台同一券码只能有一笔有效登记）、现金类、优惠 / 免单（已核销的当场授权）。
 */
export async function recordCheckoutPayments(
  tx: Tx,
  deps: Deps,
  a: {
    checkoutId: number;
    checkoutNo: string;
    payments: CheckoutPaymentInput[];
    discount: { reason: string; approverId: number; grantId: string } | null;
    /** 储值消费单备注里的手牌号；桌台结账时为桌号（tables） */
    tagCodes: string[];
    tables?: string[];
    /** 这次结的账单（券按这些账单上的明细算抵扣）与客人里的会员（会员的券只能用在自己结账时） */
    billIds: number[];
    memberIds: number[];
    date: string;
    at: Date;
    ctx: OpContext;
    /** 会员折扣（v0.7.25，手牌结账在会员锁里核对过的）；桌台结账没有 */
    memberDiscount?: MemberDiscountEntry | null;
    /** 公司承担（8.2.4）的授权对象：这次结账的手牌或桌台 */
    companyScope?: { visitIds: number[]; tableSessionIds: number[] };
    /** 收款前登记的团购券（8.3.34，手牌结账已写成团购券记录）：登记 → 团购券记录；桌台结账没有 */
    heldCoupons?: ReadonlyMap<number, number>;
    /** 补录纸质单、演示数据补的历史单：不管扫码通道此刻正不正常（CX74 只管当场收款） */
    skipScanGate?: boolean;
    /** 演示数据补的历史结账单（checkout 的 options.history）：储值那几笔不核对当场凭证（亮会员码结账 LM19） */
    history?: boolean;
    /** CX52：多扫的部分（交易编号 → 原路退回多少，absorbOverScan 算的）；写好的待退记录放进 overScanRefunds，提交以后去支付方退 */
    scanOver?: ReadonlyMap<number, number>;
    overScanRefunds?: number[];
    /** CX12：每笔扫码替留下的手牌先付了多少（peelStays 算的；入账核对的金额要加上）与留下的那几张（扫码的手牌范围算上它们，CX54） */
    stayScan?: ReadonlyMap<number, number>;
    stayVisitIds?: readonly number[];
    /** 收银台改版 CX61：事务外验过的消费密码（会员 → 那一版密码）；设了密码的会员用储值必须有。亮会员码结账：带来的当场凭证也在里面 */
    pinProofs?: PinProofs;
    /** 按摩礼遇（AY7）：得了礼遇的牌算进按摩的明细，这几行不能再用次卡、券抵（手牌结账才有） */
    giftLines?: ReadonlySet<number>;
    /** CX100：照原方式转记的挂账、会员卡（押金编号 → 应收上写的说明、离场时那张消费单；settleDepositsAtCheckout 核对过）；桌台结账没有 */
    carried?: ReadonlyMap<string, CarriedDeposit>;
    /** 2026-12-27：本单是否有任何人工优惠（单项折/赠、门票折/赠、整单减免/打折），传给 redeemCoupon 强校验 stackable */
    hasManualDiscount?: boolean;
  },
): Promise<{ storeCouponLineIds: number[] }> {
  // 收银台改版 CX74：扫码通道正常时不能手工登记微信 / 支付宝（后台开关默认开；通道故障时自动放开）。在结账的事务里、操作编号核对之后：
  // 已经提交过的那一笔原样重提照旧认
  if (!a.skipScanGate)
    await assertManualScanPayAllowed(
      tx,
      deps,
      a.payments.filter((p) => isManualEpay(p) && !isDepositOffset(p)).map((p) => p.method),
    );
  const wallets = a.payments.flatMap((p) => (p.method === 'wallet' && !isDepositOffset(p) ? [p] : []));
  const coupons = a.payments.filter((p) => p.method === 'coupon');
  const discounts = a.payments.filter((p) => p.method === 'discount');
  // 会员折扣省的钱按「储值付的 ÷ 折后应付」分给各笔储值消费（docs/WALLET_LOTS.md 第 2 节）
  const saved = a.payments.reduce((s, p) => s + (p.method === 'member_discount' ? p.amount : 0), 0);
  const payable = a.payments.reduce((s, p) => s + p.amount, 0) - saved;
  // 会员储值：按会员 id 升序逐位记账（锁顺序固定）
  for (const w of [...wallets].sort((x, y) => x.memberId - y.memberId)) {
    const r = await consumeForCheckout(tx, deps, {
      memberId: w.memberId,
      amount: w.amount,
      expectedSplit: w.expectedSplit,
      checkoutId: a.checkoutId,
      checkoutNo: a.checkoutNo,
      discountSaved: discountShare(saved, w.amount, payable),
      tagCodes: a.tagCodes,
      tables: a.tables,
      businessDate: a.date,
      ctx: a.ctx,
      at: a.at,
    });
    // 钱包已锁住这位会员：核销当场凭证（亮会员码结账，后台开了才核对），再核对消费密码（CX61：设了密码就要验过、验过以后没改过）
    await assertWalletPayInTx(tx, deps, { memberId: w.memberId, amount: w.amount, proofs: a.pinProofs, actor: a.ctx.actor, at: a.at, ip: a.ctx.ip, history: a.history });
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, member_id, consumption_id)
      VALUES (${a.checkoutId}, 'wallet', ${w.amount}, ${w.memberId}, ${r.consumptionId})`;
  }
  // CX103：团员离场时刷卡付的转过来——收款行直接指着离场那张消费单，会员余额、消费单、流水、批次都不再动；备注带押金编号（结账单认「此前先付」）
  for (const p of a.payments) {
    if (p.method !== 'wallet' || !isDepositOffset(p)) continue;
    const from = a.carried?.get(p.depositNo)?.wallet;
    if (!from) throw conflict('DEPOSIT_CHANGED', `预付 ${p.depositNo} 不在这次结账里，或已经退了，请刷新后重新核对`);
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, ref, member_id, consumption_id)
      VALUES (${a.checkoutId}, 'wallet', ${p.amount}, ${`预付 ${p.depositNo} 抵扣`}, ${from.memberId}, ${from.consumptionId})`;
  }
  // 团购券：同一平台同一券码只能有一笔有效登记；也不能是已在平台核销补登记过的（v0.7.28，先取「平台 + 券码」的咨询锁，与补登记串行）
  for (const cp of coupons) {
    // 收款前登记的（8.3.34）：结账已按登记写好团购券记录，这里只记收款
    if (cp.holdId !== undefined) {
      const couponId = a.heldCoupons?.get(cp.holdId);
      if (couponId === undefined) throw conflict('GROUP_BUY_CHANGED', '收款里有团购券的登记不在这次结账里，请刷新后重新核对');
      await tx`
        INSERT INTO checkout_payments (checkout_id, method, amount, ref, coupon_id)
        VALUES (${a.checkoutId}, 'coupon', ${cp.amount}, (SELECT deal_name FROM group_buy_coupons WHERE id = ${couponId}), ${couponId})`;
      continue;
    }
    await lockPlatformCode(tx, cp.platform, cp.code);
    await assertNotHeld(tx, cp.platform, cp.code);
    const registered = await redemptionOfCode(tx, cp.platform, cp.code);
    if (registered) {
      throw conflict('COUPON_USED', `${COUPON_PLATFORM_LABELS[cp.platform]}券码 ${cp.code} 已在平台核销补登记过（${registered}），同一张券不能重复使用`, { platform: cp.platform, code: cp.code });
    }
    const [used] = await tx<{ checkoutNo: string; registeredAt: string }[]>`
      SELECT c.checkout_no, g.registered_at FROM group_buy_coupons g JOIN checkouts c ON c.id = g.checkout_id
      WHERE g.platform = ${cp.platform} AND g.code = ${cp.code} AND g.status = 'active'`;
    if (used) throw couponUsed(cp.platform, cp.code, used.checkoutNo);
    // 平台验券（8.0.21）：带了验券编号的在「平台 + 券码」之后锁验券一行核对；手输的不能是已经验过的券
    const dealName = cp.verificationId ? (await lockVerificationForUse(tx, cp.verificationId, { platform: cp.platform, code: cp.code, amount: cp.amount })).dealName : cp.dealName;
    if (!cp.verificationId) await assertNotVerified(tx, cp.platform, cp.code);
    const [g] = await tx<{ id: number }[]>`
      INSERT INTO group_buy_coupons (platform, code, deal_name, amount, checkout_id, business_date, registered_by, registered_at
                                     ${cp.verificationId ? tx`, verification_id` : tx``})
      VALUES (${cp.platform}, ${cp.code}, ${dealName}, ${cp.amount}, ${a.checkoutId}, ${a.date}, ${a.ctx.actor.id}, ${a.at}
              ${cp.verificationId ? tx`, ${cp.verificationId}` : tx``})
      RETURNING id`;
    if (cp.verificationId) await markVerificationUsed(tx, cp.verificationId, g!.id);
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, ref, coupon_id)
      VALUES (${a.checkoutId}, 'coupon', ${cp.amount}, ${dealName}, ${g!.id})`;
  }
  // 券抵扣（v0.7.20）：在会员储值、赠金批次之后锁券一行，按此刻的明细核对抵扣；记下适用的明细（部门快照按它们分摊）
  const storeCouponLineIds: number[] = [];
  for (const sc of a.payments.filter((p) => p.method === 'store_coupon')) {
    const r = await redeemCoupon(tx, {
      code: sc.code,
      expectedAmount: sc.amount,
      memberIds: a.memberIds,
      billIds: a.billIds,
      checkoutId: a.checkoutId,
      date: a.date,
      at: a.at,
      staffId: a.ctx.actor.id,
      timeZone: deps.config.timezone,
      hasManualDiscount: a.hasManualDiscount,
    });
    if (a.giftLines) assertNoGiftConflict(a.giftLines, r.lineIds, '券');
    storeCouponLineIds.push(...r.lineIds);
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, ref, store_coupon_id, coupon_lines)
      VALUES (${a.checkoutId}, 'store_coupon', ${r.amount}, ${r.ref}, ${r.couponId}, ${r.lineIds}::bigint[])`;
  }
  // 次卡（v0.7.28）：在券之后按卡的 id 升序锁卡，按此刻的明细（门票已挂到账单）重新分配；会员的预付消费，与储值一样不分摊到部门快照
  const countCardPays = a.payments.filter((p) => p.method === 'count_card');
  if (countCardPays.length) {
    const used = await redeemCountCards(tx, {
      payments: countCardPays.map((p) => ({ cardId: p.cardId, uses: p.uses, amount: p.amount })),
      memberIds: a.memberIds,
      lines: await couponLines(tx, a.billIds),
      checkoutId: a.checkoutId,
      date: a.date,
      at: a.at,
      staffId: a.ctx.actor.id,
    });
    if (a.giftLines)
      assertNoGiftConflict(
        a.giftLines,
        used.flatMap((u) => u.lineIds),
        '次卡',
      );
    for (const u of used) {
      await tx`
        INSERT INTO checkout_payments (checkout_id, method, amount, ref, count_card_id, count_card_uses)
        VALUES (${a.checkoutId}, 'count_card', ${u.amount}, ${u.ref}, ${u.cardId}, ${u.uses})`;
    }
  }
  // 会员折扣（v0.7.25）：优惠、不是收款；记会员、权益与版本、折扣、适用明细（部门快照按这些明细分摊）
  if (a.memberDiscount) {
    const d = a.memberDiscount;
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, ref, discount_member_id, benefit_id, benefit_version, discount_rate, coupon_lines)
      VALUES (${a.checkoutId}, 'member_discount', ${d.amount}, ${d.ref}, ${d.memberId}, ${d.benefitId}, ${d.version}, ${d.rate}, ${d.lineIds}::bigint[])`;
  }
  // 挂账（8.0.7）：在已有的锁（含券、次卡）之后锁协议单位一行，额度在锁里核对。
  // CX100：几位团员离场时可能挂在不同单位——按单位 id 升序逐笔锁；同一个单位的先转离场时挂的、再核对这次新挂的，额度才算得上刚转过来的
  const onAccounts = a.payments.flatMap((p) => (p.method === 'on_account' ? [p] : []));
  for (const p of onAccounts.sort((x, y) => x.accountId - y.accountId || Number(!x.depositNo) - Number(!y.depositNo))) {
    const note = p.depositNo ? a.carried?.get(p.depositNo)?.note : undefined;
    if (p.depositNo && note === undefined) throw conflict('DEPOSIT_CHANGED', `预付 ${p.depositNo} 不在这次结账里，或已经退了，请刷新后重新核对`);
    await chargeOnAccount(tx, {
      checkoutId: a.checkoutId,
      accountId: p.accountId,
      signer: p.signer,
      amount: p.amount,
      date: a.date,
      staffId: a.ctx.actor.id,
      ...(p.depositNo && note !== undefined ? { carried: { depositNo: p.depositNo, note } } : {}),
    });
  }
  // 公司承担（8.2.4）：在已有的锁之后核销当场授权（这次结账的手牌或桌台、金额、原因），记原因与授权人
  for (const p of a.payments) {
    if (p.method !== 'company') continue;
    if (!a.companyScope) throw badRequest('这里不能用公司承担');
    const g = await consumeCompanyGrant(tx, { grantId: p.grantId, actor: a.ctx.actor, ...a.companyScope, amount: p.amount, reason: p.reason, note: p.note, usedRef: `checkout:${a.checkoutNo}` });
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, ref, approved_by, grant_id, company_reason)
      VALUES (${a.checkoutId}, 'company', ${p.amount}, ${companyReasonText(p.reason, p.note)}, ${g.approverId}, ${p.grantId}, ${p.reason})`;
  }
  // 现金类；扫码收款的（8.0.21）在已有的锁之后按交易 id 升序锁交易行，核对到账、没被用过、方式与金额一致，参考号记支付方单号
  const cashPays = a.payments.flatMap((p) =>
    p.method === 'wallet' ||
    p.method === 'coupon' ||
    p.method === 'discount' ||
    p.method === 'store_coupon' ||
    p.method === 'member_discount' ||
    p.method === 'count_card' ||
    p.method === 'on_account' ||
    p.method === 'company'
      ? []
      : [p],
  );
  // 港元现金（8.2.30）：按门店此刻的汇率核对（hkdOf）
  const hkdRate = cashPays.some((p) => p.hkd) ? (await loadFrontdeskRules(tx)).hkdRatePpm : null;
  for (const p of [...cashPays].sort((x, y) => (x.payTxId ?? 0) - (y.payTxId ?? 0))) {
    if (p.hkd) {
      const fx = hkdOf(hkdRate, p.amount, p.hkd);
      await tx`
        INSERT INTO checkout_payments (checkout_id, method, amount, ref, fx_currency, fx_tendered, fx_rate_ppm, fx_worth, fx_change)
        VALUES (${a.checkoutId}, 'cash', ${p.amount}, ${p.ref}, 'HKD', ${fx.tendered}, ${fx.ratePpm}, ${fx.worth}, ${fx.change})`;
      continue;
    }
    if (p.payTxId) {
      const over = a.scanOver?.get(p.payTxId) ?? 0;
      // CX54：结账扫的只回原来的手牌（桌），挪去结别的要带当场授权；CX12 替留下的先付的那部分也是这笔扫码的
      const providerTradeNo = await lockPayTxForUse(tx, p.payTxId, {
        provider: p.method,
        amountCents: p.amount + over + (a.stayScan?.get(p.payTxId) ?? 0),
        kind: 'checkout',
        target: {
          visitIds: a.companyScope?.visitIds ?? [],
          alsoVisitIds: a.stayVisitIds ?? [],
          tableSessionIds: a.companyScope?.tableSessionIds ?? [],
          docNo: a.checkoutNo,
          date: a.date,
          actor: a.ctx.actor,
          ...(p.reuseGrantId ? { reuse: { grantId: p.reuseGrantId, consume: consumePayTxReuseGrant } } : {}),
        },
      });
      // CX52：整笔都多了的不记收款、整笔原路退回；照样记成这张结账单用掉的（不再出现在「扫码到账未结」里）
      if (p.amount > 0) {
        await tx`
          INSERT INTO checkout_payments (checkout_id, method, amount, ref, pay_tx_id)
          VALUES (${a.checkoutId}, ${p.method}, ${p.amount}, ${providerTradeNo}, ${p.payTxId})`;
      }
      await markPayTxUsed(tx, p.payTxId, 'checkout', a.checkoutId, a.ctx.actor.id);
      if (over > 0) a.overScanRefunds?.push(await refundOverScan(tx, { txId: p.payTxId, amountCents: over, staffId: a.ctx.actor.id, checkoutNo: a.checkoutNo, date: a.date }));
      continue;
    }
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, ref)
      VALUES (${a.checkoutId}, ${p.method}, ${p.amount}, ${p.ref})`;
  }
  if (a.discount && discounts[0]) {
    await tx`
      INSERT INTO checkout_payments (checkout_id, method, amount, ref, approved_by, grant_id)
      VALUES (${a.checkoutId}, 'discount', ${discounts[0].amount}, ${a.discount.reason}, ${a.discount.approverId}, ${a.discount.grantId})`;
  }
  return { storeCouponLineIds };
}

const couponUsed = (platform: CouponPlatform, code: string, checkoutNo: string | null) =>
  conflict('COUPON_USED', `${COUPON_PLATFORM_LABELS[platform]}券码 ${code} 已登记过${checkoutNo ? `（结账单 ${checkoutNo}）` : ''}，同一张券不能重复使用`, {
    platform,
    code,
    checkoutNo,
  });

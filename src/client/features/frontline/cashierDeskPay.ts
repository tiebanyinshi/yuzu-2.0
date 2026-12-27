/**
 * 收银台「会员卡」收款（8.3.26，I15）与收款开始时自动带上的几笔：纯函数，页面与秒级用例共用。
 *
 * 原来选会员卡直接调 addRow('wallet')：手输的部分金额被忽略（Bug 4）、余额不够时悄悄扣到上限不展开明细（Bug 1）、
 * 同一会员已扣满再按回车插进一行没会员的坏行（Bug 2）、余额 ¥0 / 额度用完 / 会员停用时插进一行 ¥0 卡住结账（Bug 3）。
 * 现在先用 walletPick 算好这一笔扣谁、扣多少、还差多少，扣不了就直接说真实原因，不插行。
 */
import { formatYuan } from '@shared/money';
import type { CheckoutCouponOption } from '@shared/coupons';
import type { CheckoutMethod, CheckoutPreview } from '@shared/checkout';
import type { MemberAvailable } from '@shared/frontdesk';
import { fundsOf, spendable } from '@shared/wallet-lots';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees, type RoundOffPlan, type ServiceFeePlan } from '@shared/frontdesk-billing';
import { waivedOf, type TagDeposit } from '@shared/tag-deposit';
import type { PayMember, PayRow } from '../frontdesk/payments';
import type { StagedCoupon, StagedReduce } from './cashierDeskModel';

/** F4 整单免掉（SY5）收款时那一笔的原因写「整单免掉 · 原因」；授权的原因最多 64 字，原因本身最多 WAIVE_REASON_MAX 字 */
export const WAIVE_REASON_MAX = 56;
export const waiveRowReason = (reason: string) => `整单免掉 · ${reason}`;

/** 会员够不够这一单（会员条，I14）：cap 是这次最多能用储值付的（余额与当天额度取小）；due 是这次要收的 */
export function memberPayState(a: MemberAvailable, frozen: boolean, due: number | null): { state: 'frozen' | 'empty' | 'enough' | 'short' | 'unknown'; short: number } {
  if (frozen) return { state: 'frozen', short: 0 };
  if (a.cap <= 0) return { state: 'empty', short: due ?? 0 };
  if (due === null) return { state: 'unknown', short: 0 };
  const short = Math.max(0, due - a.cap);
  return { state: short > 0 ? 'short' : 'enough', short };
}

/** 这位会员这次最多能用储值付多少：可用余额（本金 + 赠金），当天充过值的再按储值额度封顶，外出收预付再按他自己那张封顶（与 payments.tsx 同一口径） */
const walletCapOf = (m: PayMember) => Math.min(spendable(fundsOf(m)), m.spendQuota ? m.spendQuota.remaining : Number.MAX_SAFE_INTEGER, m.payCap ?? Number.MAX_SAFE_INTEGER);

/** 已登记的储值里这位会员用了多少 */
const walletUsedOf = (rows: readonly PayRow[], rowCents: readonly (number | null)[], memberId: number) =>
  rows.reduce((s, r, i) => (r.method === 'wallet' && r.member?.id === memberId ? s + Math.max(0, rowCents[i] ?? 0) : s), 0);

/** 会员卡扣不了的真实原因（Bug 3）：停用 / 额度用完 / 余额 ¥0 */
export function walletBlockReason(m: PayMember): string | null {
  if (m.status !== 'active') return '会员已停用';
  if (m.payCap === 0) return '他自己那张没有要收的';
  if (walletCapOf(m) > 0) return null;
  return m.spendQuota && m.principalBalance + m.bonusBalance > 0 ? '今日充值可用额度已用完' : '储值余额为 ¥0';
}

/** capped：不是余额、额度不够，是只能付他自己那张（AW19 外出收预付）——充值也没用，别叫他去充 */
type WalletPick = { kind: 'error'; title: string; body: string } | { kind: 'add'; member: PayMember; amount: number; short: number; capped: boolean };

/**
 * 选「会员卡」收这一笔：按顺序找还能扣的会员；扣多少 = min(手输的金额（没输就是还差的）, 这位会员还能扣的, 还差的)；
 * short = 扣完还差多少（> 0 时页面展开明细、提示补差、换到下一种方式）
 */
export function walletPick(o: { members: readonly PayMember[]; rows: readonly PayRow[]; rowCents: readonly (number | null)[]; remaining: number; typed: number | null }): WalletPick {
  if (o.remaining <= 0) return { kind: 'error', title: '已经收齐了', body: '按回车确认结账' };
  let reason: string | null = null;
  /** 扣不了是因为只能付他自己那张（AW19） */
  let own = false;
  for (const m of o.members) {
    const why = walletBlockReason(m);
    if (why) {
      if (reason === null) own = m.payCap === 0;
      reason ??= why;
      continue;
    }
    const used = walletUsedOf(o.rows, o.rowCents, m.id);
    const left = walletCapOf(m) - used;
    /** 自己那张还能付的就是这么多（余额、额度都够） */
    const capped = m.payCap !== undefined && left === m.payCap - used;
    if (left <= 0) {
      own = capped;
      reason = own ? '他自己那张的已经付够了' : '该会员已达本次可扣上限';
      continue;
    }
    const want = o.typed !== null && o.typed > 0 ? Math.min(o.typed, o.remaining) : o.remaining;
    const amount = Math.min(want, left);
    return { kind: 'add', member: m, amount, short: o.remaining - amount, capped: capped && amount === left };
  }
  const title = reason ?? '这几张手牌上没有能用储值的会员';
  if (own) return { kind: 'error', title: `会员卡扣不了：${title}`, body: '会员卡只付会员自己那张手牌的，别人的换扫码、现金收' };
  return {
    kind: 'error',
    title: `会员卡扣不了：${title}`,
    body: title === '该会员已达本次可扣上限' ? '还差的用扫码、现金补齐，或给会员续充' : '换扫码、现金收；要用储值先给会员充值（不强制充值）',
  };
}

/** 底栏「会员卡」按钮上标的可扣金额（I14）：本次几位会员还能扣的合计；没会员时为 null */
export function walletLeftOf(members: readonly PayMember[] | null | undefined, rows: readonly PayRow[], rowCents: readonly (number | null)[]): number | null {
  if (!members?.length) return null;
  return members.reduce((s, m) => (walletBlockReason(m) ? s : s + Math.max(0, walletCapOf(m) - walletUsedOf(rows, rowCents, m.id))), 0);
}

/**
 * 收款开始时自动带上的几笔（从 CashierDeskPage 搬来）：登记在账单上的团购券（8.3.34 起排第一、整笔带）、整单减免（优惠 / 免单，要授权）、
 * 记下的券、预付的渠道订单、现金类押金抵扣（后两样和柚子结账弹窗里的做法一样）。渠道订单、押金每笔不超过还差的。
 * credited：收款区不用登记、自己就算进已收的（自动带上的会员折扣、次卡抵扣）；收银台抢救 2026-12-05：原来没扣它，
 * 押金够付时自动抵扣按折前应收带满，再加上会员折扣就多收了，「还差」变负数、回车结不了也没提示。
 * round（门店需求 1205-18 自动抹零）：押金只抵到抹零以后的还差（抹多少按 credited 那几样加上前面带上的团购券、减免、券算）
 * reduce 没有 adjustmentId 的是 F4 整单免掉（SY5，只记在页面上）：带一笔「优惠 / 免单」，团购券抵掉的以外全免，没授权，收款时当场授权
 */
export function seedPresets(
  p: Pick<CheckoutPreview, 'otaPrepaid'> & { deposits?: TagDeposit[] },
  due: number,
  reduce: StagedReduce | { reason: string; kept?: number } | null,
  perkCoupon: CheckoutCouponOption | null,
  coupons: readonly StagedCoupon[],
  credited = 0,
  round?: { plan: RoundOffPlan | null | undefined; pays: readonly RoundPay[]; fee?: ServiceFeePlan | null },
): [CheckoutMethod, number, Partial<PayRow>][] {
  const out: [CheckoutMethod, number, Partial<PayRow>][] = [];
  let left = due - credited;
  const take = (method: CheckoutMethod, amount: number, patch: Partial<PayRow>) => {
    out.push([method, amount, patch]);
    left -= amount;
  };
  // 登记在账单上的团购券（8.3.34 I19）先带上、按服务端算好的抵扣整笔带（不截断，金额对不上结账会拒）；整单调整的基数已经扣掉了它们
  for (const c of coupons) if (c.amount > 0) take('coupon', c.amount, { platform: c.platform, code: c.code, dealName: c.dealName, holdId: c.holdId });
  if (reduce && 'adjustmentId' in reduce) take('discount', reduce.amount, { reason: reduce.reason, adjustmentId: reduce.adjustmentId });
  else if (reduce && left > 0) {
    // 整单免掉：亲手登记、留着的几笔（kept）随后带回来，免的是扣掉它们以后剩下的；免完了别的（预付、押金）不再带
    const own = Math.min(left, reduce.kept ?? 0);
    if (left > own) take('discount', left - own, { reason: waiveRowReason(reduce.reason) });
    left -= own;
  }
  if (perkCoupon && (!reduce || perkCoupon.stackable)) take('store_coupon', perkCoupon.amount, { coupon: perkCoupon });
  for (const h of p.otaPrepaid ?? []) {
    const amount = Math.min(h.amountCents, left);
    if (amount <= 0) break;
    take('coupon', amount, { platform: 'other', code: h.couponCode, dealName: `${h.channelName}${h.roomTypeName ? ` · ${h.roomTypeName}` : ''}`.slice(0, 48) });
  }
  // 服务费（CX03 一律折后）按上面带上的优惠算，加进要收的；抹零再按加上服务费以后的算（与 usePayRows、结账同一个算法）
  if (round) {
    const pays = [...round.pays, ...out.map(([method, amount]) => ({ method, amount }))];
    const fee = checkoutServiceFee(round.fee, pays);
    left += fee.amount;
    left -= checkoutRoundOff(due + fee.amount, pays, withServiceFees(round.plan, fee.byVisit), waivedOf(p.deposits)).amount; // CX95：团员结账已抹的零头
  }
  // CX100：团员结账离场时挂的账、刷的会员卡先带，一笔一行整笔转；抵不下的不带——服务端整笔放掉：挂账的不生成应收，会员卡的退回原卡
  // （和 tag-deposits.ts 的 settleCarried 同一个判断）
  const carried = carriedFit(p.deposits, left).fit;
  for (const d of carried) {
    const own = { deposit: d.depositNo, depositKind: d.kind };
    if (d.method === 'wallet')
      take('wallet', d.amount, {
        ...own,
        ref: `会员「${d.memberName ?? ''}」离场时已扣 · 预付 ${d.depositNo} 抵扣`,
        leaveCard: { memberId: d.memberId ?? 0, ...(d.split ?? { principal: d.amount, bonus: 0 }) },
      });
    else take('on_account', d.amount, { ...own, ref: `${d.accountName ?? ''} · 签单人 ${d.ref} · 预付 ${d.depositNo} 抵扣`, accountId: d.accountId, signer: d.ref });
  }
  for (const d of p.deposits ?? []) {
    if (d.method === 'wallet' || d.method === 'on_account') continue;
    const amount = Math.min(d.amount, left);
    if (amount <= 0) break;
    const kind = d.kind ?? 'deposit';
    take(d.method, amount, { ref: `${kind === 'deposit' ? '押金' : '预付'} ${d.depositNo} 抵扣`, deposit: d.depositNo, depositKind: kind }); // deposit：这一笔的收款方式不能改（Codex #309）
  }
  return out;
}

/** 照原方式转记的（CX100）：团员挂的账、刷会员卡付的（CX103）。普通的储值预付不是：结账时退回原卡 */
const isCarried = (d: Pick<TagDeposit, 'method' | 'carried'>): boolean => d.method === 'on_account' || (d.method === 'wallet' && d.carried === true);

/** CX100：押着的、团员挂的账、刷的会员卡按先后整笔往应收里放：放得下的转，放不下的整笔放掉 */
function carriedFit(deposits: readonly TagDeposit[] | undefined, due: number): { fit: TagDeposit[]; dropped: TagDeposit[]; left: number } {
  const fit: TagDeposit[] = [];
  const dropped: TagDeposit[] = [];
  let left = due;
  for (const d of deposits ?? []) {
    if (!isCarried(d)) continue;
    if (d.amount > left) dropped.push(d);
    else {
      fit.push(d);
      left -= d.amount;
    }
  }
  return { fit, dropped, left };
}

/**
 * 押着的押金、预付结账时抵多少（收款前的大字、小票用）：储值扣的退回原卡、不抵；团员挂的账、离场时刷的会员卡（CX100）整笔转，
 * 应收抵不下的放掉、不算进来（dropped 是哪几笔）；现金类按押着的全数写，比应收多出来的是 surplus，结账时退给客人。due 没取到时都算上
 */
export function heldOffsetOf(deposits: readonly TagDeposit[] | undefined, due: number | null): { depositOffset: number; depositSurplus: number; offsetDeposits: TagDeposit[]; dropped: TagDeposit[] } {
  const carried = carriedFit(deposits, due ?? Number.MAX_SAFE_INTEGER);
  const cash = (deposits ?? []).filter((d) => d.method !== 'wallet' && d.method !== 'on_account');
  const sum = (ds: readonly TagDeposit[]) => ds.reduce((n, d) => n + d.amount, 0);
  const depositOffset = sum(carried.fit) + sum(cash);
  return { depositOffset, depositSurplus: due === null ? 0 : Math.max(0, depositOffset - due), offsetDeposits: [...carried.fit, ...cash], dropped: carried.dropped };
}

/** 小票上接着写：应收抵不下、整笔放掉的——挂的账不转成应收，离场时刷的会员卡退回他的卡；没有为空串 */
export function droppedText(dropped: readonly Pick<TagDeposit, 'method' | 'amount'>[]): string {
  const sum = (wallet: boolean) => dropped.reduce((n, d) => ((d.method === 'wallet') === wallet ? n + d.amount : n), 0);
  const [owed, card] = [sum(false), sum(true)];
  return `${owed > 0 ? `；团员挂的账 ${formatYuan(owed)} 应收不够抵，整笔不转` : ''}${card > 0 ? `；团员刷会员卡付的 ${formatYuan(card)} 应收不够抵，整笔退回他的卡` : ''}`;
}

/** 收款区不用登记、自己就算进已收的：自动带上的会员折扣、次卡抵扣（seedPresets 的 credited） */
export const creditedOf = (autoDiscount: { amount: number } | null, countCard: { amount: number; payments: readonly unknown[] } | null): number =>
  (autoDiscount?.amount ?? 0) + (countCard?.payments.length ? countCard.amount : 0);

type RoundPay = { method: string; amount: number };

/** 与 creditedOf 同一批，按收款方式列出（自动抹零按收款里的优惠算） */
const creditedPays = (autoDiscount: { amount: number } | null, countCard: { amount: number; payments: readonly unknown[] } | null): RoundPay[] => [
  ...(autoDiscount ? [{ method: 'member_discount', amount: autoDiscount.amount }] : []),
  ...(countCard?.payments.length ? [{ method: 'count_card', amount: countCard.amount }] : []),
];

/** 收银台收款开始时带上的几笔（seedPresets）：credited 与自动抹零都按会自动带上的会员折扣、次卡算 */
export function seedPresetsFor(
  p: Pick<CheckoutPreview, 'otaPrepaid' | 'roundOff' | 'serviceFee'> & { deposits?: TagDeposit[] },
  due: number,
  s: {
    reduce: StagedReduce | null;
    /** F4 整单免掉（SY5）：有整单减免时不算 */
    waive?: { reason: string } | null;
    /** 亲手登记、要跟着这次收款的钱（cashierDeskHeld 的 keptCents）：整单免掉扣掉它 */
    kept?: number;
    perkCoupon: CheckoutCouponOption | null;
    coupons: readonly StagedCoupon[];
    autoDiscount: { amount: number } | null;
    countCard: { amount: number; payments: readonly unknown[] } | null;
  },
): [CheckoutMethod, number, Partial<PayRow>][] {
  return seedPresets(p, due, s.reduce ?? (s.waive ? { ...s.waive, kept: s.kept ?? 0 } : null), s.perkCoupon, s.coupons, creditedOf(s.autoDiscount, s.countCard), {
    plan: p.roundOff,
    pays: creditedPays(s.autoDiscount, s.countCard),
    fee: p.serviceFee,
  });
}

/** 结账区常显的服务费（CX04）：收款中按登记的几笔算（usePayRows 的 serviceFee），收款前按 stagedCharges；不收服务费为 null */
export function serviceFeeView(
  plan: ServiceFeePlan | null | undefined,
  fee: { amount: number; base: number } | { serviceFee: number; serviceFeeBase: number },
): { bp: number; amount: number; base: number } | null {
  if (!plan?.bp) return null;
  return 'amount' in fee ? { bp: plan.bp, amount: fee.amount, base: fee.base } : { bp: plan.bp, amount: fee.serviceFee, base: fee.serviceFeeBase };
}

/**
 * 收款前小票、结账区写的服务费（CX03 一律折后）与自动抹零（门店需求 1205-18）：按收款开始时会自动带上的优惠（会员折扣、次卡、团购券、
 * 整单减免、券，与 seedPresets 同一批）用结账同一个算法算；收款中照 usePayRows 的 serviceFee、roundOff（按实际登记的几笔算）。
 * due 是应收（不含服务费）− 单项打折；没取到核对为 0
 */
export function stagedCharges(
  p: (Pick<CheckoutPreview, 'roundOff' | 'serviceFee'> & { deposits?: TagDeposit[] }) | null | undefined,
  due: number | null,
  s: {
    autoDiscount: { amount: number } | null;
    countCard: { amount: number; payments: readonly unknown[] } | null;
    reduce: Pick<StagedReduce, 'amount'> | null;
    perkCoupon: { amount: number; stackable?: boolean } | null;
    coupons: readonly StagedCoupon[];
  },
): { serviceFee: number; serviceFeeBase: number; roundOff: number } {
  if (due === null || !p) return { serviceFee: 0, serviceFeeBase: 0, roundOff: 0 };
  const pays: RoundPay[] = [
    ...creditedPays(s.autoDiscount, s.countCard),
    ...s.coupons.filter((c) => c.amount > 0).map((c) => ({ method: 'coupon', amount: c.amount })),
    ...(s.reduce ? [{ method: 'discount', amount: s.reduce.amount }] : []),
    ...(s.perkCoupon && (!s.reduce || s.perkCoupon.stackable) ? [{ method: 'store_coupon', amount: s.perkCoupon.amount }] : []),
  ];
  const fee = checkoutServiceFee(p.serviceFee, pays);
  // CX95：押着的团员预付上记的零头（团员结账时已抹）算进这次的抹零
  const roundOff = checkoutRoundOff(due + fee.amount, pays, withServiceFees(p.roundOff, fee.byVisit), waivedOf(p.deposits)).amount;
  return { serviceFee: fee.amount, serviceFeeBase: fee.base, roundOff };
}

/**
 * 非现金的几笔加起来比应收多（例如手改了押金抵扣）时回车的提示（收银台抢救 2026-12-05：原来回车没反应）；没多收为 null。
 * 现金多给的算找零，不会走到这里（还差按 0 算、另记找零）
 */
export function overPaidNotice(remaining: number | null): { tone: 'error'; title: string; body: string } | null {
  if (remaining === null || remaining >= 0) return null;
  return { tone: 'error', title: `多收了 ${formatYuan(-remaining)}`, body: '非现金的几笔加起来比应收多：点「改这几笔」把多的那笔改小，现金多给的才算找零' };
}

/** 回车结不了时：多收了就提示（overPaidNotice），别的情况照旧不出声（页面上已经写着为什么） */
export function notifyOverPaid(remaining: number | null, toast: (x: { tone: 'error'; title: string; body: string }) => void): void {
  const n = overPaidNotice(remaining);
  if (n) toast(n);
}

/**
 * 代付写进结账单的备注（收银台排查 2026-12-05）：原来只在这一页上，结账单、小票、审计里看不出谁替谁付的。
 * 「代付：A8060 由 B8186 买单」，几对用「；」隔开；备注最多 200 字（服务端校验），超出截断。ids：这次结账离场的几张（付钱的那张在里面才写）
 */
export function payByNote(payBy: Readonly<Record<number, number>>, codeOf: (id: number) => string, ids?: readonly number[]): string {
  // 只写这张结账单上付钱的那几对（原来组里别的代付也写进来）
  const pairs = Object.entries(payBy)
    .filter(([, payer]) => !ids || ids.includes(payer))
    .map(([payee, payer]) => `${codeOf(Number(payee))} 由 ${codeOf(payer)} 买单`);
  return pairs.length ? `代付：${pairs.join('；')}`.slice(0, 200) : '';
}

/**
 * 收银台「去充值」的至少充多少按哪个数推荐（收银台排查 2026-12-05：原来按整单应收，和会员条的「还差」口径不一样、推荐偏高）：
 * 还要这位会员用储值付的 = 应收 − 现金类押金自动抵的（收款中按还差，加回这位会员已登记的储值那几笔，充完值它们照样扣）
 * − 这位会员押着的储值押金（会员条把它算进可用储值，充值框的余额里没有；团员离场时刷卡付的不退回卡里，不算）。
 * 外出收预付（AW19）押着的不退、会员卡只付他自己那张：deposits 不传，own 是他自己那张的应收。不用再充时为 undefined（充值框照常、不推荐）
 */
export function rechargeNeedOf(
  memberId: number | null,
  dueShown: number | null,
  depositOffset: number,
  /** 收款中的收款登记（没在收款时为 null） */
  pay: { remaining: number | null; rows: readonly Pick<PayRow, 'method' | 'member'>[]; rowCents: readonly (number | null)[] } | null,
  deposits: readonly Pick<TagDeposit, 'method' | 'memberId' | 'amount' | 'carried'>[] | undefined,
  own = Number.MAX_SAFE_INTEGER,
): { cents: number; label: string } | undefined {
  if (memberId === null || dueShown === null) return undefined;
  const mine = pay ? pay.rows.reduce((s, r, i) => (r.method === 'wallet' && r.member?.id === memberId ? s + Math.max(0, pay.rowCents[i] ?? 0) : s), 0) : 0;
  const base = Math.min(own, pay && pay.remaining !== null ? Math.max(0, pay.remaining) + mine : Math.max(0, dueShown - depositOffset));
  const held = (deposits ?? []).filter((d) => d.method === 'wallet' && !d.carried && d.memberId === memberId).reduce((s, d) => s + d.amount, 0);
  const cents = base - held;
  return cents > 0 ? { cents, label: '还要用储值付的' } : undefined;
}

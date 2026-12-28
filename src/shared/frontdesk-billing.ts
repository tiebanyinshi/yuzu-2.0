// 手牌结账的服务费与自动抹零（门店需求 1205-00「服务费 10%：全场消费加 10%，配上了要在全部账单内体现」、
// 1205-18「后台加抹零配置，开启后所有账单自动抹零」）：前台规则里配，结账核对、结账、收银台、预结单打印共用这里的算法。
//   · 服务费（店主 2026-12-07 CX01–CX03，`docs/PENDING_DECISIONS.md`「收银台改版」）：**一律折后**。每位客人的计费基数 =
//     明细（扣掉单项打折）+ 门票（扣掉门票打折）+ 房费 + 随票餐费；不算进基数的：服务费本身、手牌丢失赔偿（押金、预付不是明细）；
//     赠送的（退菜选赠送、打折到 0、门票赠送）本来就不在基数里。整张结账单的基数再扣掉收款里的优惠——会员折扣、店内券、次卡、
//     团购券、优惠 / 整单打折——乘比例、四舍五入到分；服务费最后算，不再被打折。按每位客人的基数比例分到各人（每人一行「服务费」）。
//     桌台结账照旧用桌台自己的服务费；
//   · 自动抹零：收款要收的（应收 − 单项打折 − 会员折扣、券、次卡、团购券、优惠这几样）按档抹掉零头，
//     记成金额最大的一行上的自动折扣（规则 round_off，不用授权）；没有能记的行（例如用了券、次卡又没有服务费那一行）不抹。
// 默认值（店主待确认）：服务费 0（不收）、抹零「不抹」；不到一档的小额账单不抹成 0。

import { MIN_DISCOUNT_RATE } from './benefits';

/** 自动抹零的档：none 不抹 / fen 抹到角（去掉分）/ jiao 抹到元（去掉角和分）/ ten 抹到十元 */
export const ROUND_OFF_MODES = ['none', 'fen', 'jiao', 'ten'] as const;
export type RoundOffMode = (typeof ROUND_OFF_MODES)[number];

export const ROUND_OFF_LABELS: Record<RoundOffMode, string> = {
  none: '不抹零',
  fen: '抹掉分（收到角）',
  jiao: '抹掉角和分（收到元）',
  ten: '抹到十元',
};

/** 每一档抹掉多少以下的零头（分） */
const ROUND_OFF_UNIT: Record<RoundOffMode, number> = { none: 1, fen: 10, jiao: 100, ten: 1000 };

/** 要收的钱按档抹掉的零头（分）：不抹、要收的不到一档（例如抹到元、只收 ¥0.80）时为 0 */
export function roundOffOf(payable: number, mode: RoundOffMode): number {
  const unit = ROUND_OFF_UNIT[mode] ?? 1;
  if (unit <= 1 || payable < unit) return 0;
  return payable % unit;
}

/**
 * CX95（店主 2026-12-14 验收：团员应付 ¥12.10、抹零到元，该收 ¥12）：团员结账（一张或几张一起）也照门店的自动抹零收。
 * 几张一起的，自付合计抹一次零（与普通结账几张一起结一样）；抹掉的零头按张记，从要付最多的那张起，每张至少还收 1 分
 * （每张都有一笔预付记得下它）。返回每张抹掉多少，合计 = roundOffOf(合计)；分不下（几乎不会）时都不抹
 */
export function leaveRoundOffs(needs: readonly number[], mode: RoundOffMode): number[] {
  const out = needs.map(() => 0);
  let left = roundOffOf(
    needs.reduce((n, x) => n + x, 0),
    mode,
  );
  const order = needs.map((_, i) => i).sort((a, b) => needs[b]! - needs[a]! || a - b);
  for (const i of order) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, needs[i]! - 1));
    out[i] = take;
    left -= take;
  }
  return left > 0 ? needs.map(() => 0) : out;
}

/** 服务费：基数 × 比例（万分之几），四舍五入到分（与桌台服务费同一个算法）；比例为 0 或基数不是正数时为 0 */
export function serviceFeeOf(net: number, bp: number): number {
  if (bp <= 0 || net <= 0) return 0;
  return Math.floor((net * bp + 5000) / 10_000);
}

/** 一位客人的服务费计费基数：明细（扣掉单项打折、不含服务费与丢牌赔偿）+ 门票（扣掉门票打折）+ 房费 + 随票餐费 */
export function visitFeeBase(a: { lineNet: number; ticketNet: number; roomFee: number; mealExtra?: number }): number {
  return Math.max(0, a.lineNet + a.ticketNet + a.roomFee + (a.mealExtra ?? 0));
}

/**
 * 服务费的算法输入（结账核对给页面、结账时服务端按同样的算）：比例与每位客人的计费基数（还没扣收款里的优惠）。
 * 比例为 0 时不收；visits 的顺序就是结账核对里客人的顺序（分摊的零头按它定先后）
 */
export interface ServiceFeePlan {
  bp: number;
  visits: { visitId: number; base: number }[];
}

/** 收款里算「已经优惠掉、抵掉」的几样：会员折扣、店内券、次卡、团购券、优惠 / 免单（含整单打折） */
const BENEFIT_METHODS = new Set(['member_discount', 'store_coupon', 'count_card', 'coupon', 'discount']);

/** 收款里优惠、抵扣合计多少（分） */
export function benefitTotal(payments: readonly { method: string; amount: number }[]): number {
  return payments.reduce((n, p) => (BENEFIT_METHODS.has(p.method) ? n + p.amount : n), 0);
}

/**
 * 这次结账的服务费（CX03 一律折后）：基数 = 各位客人的计费基数合计 − 收款里的优惠（不小于 0），乘比例、四舍五入到分；
 * 按每位客人的基数比例分到各人（最大余数法，零头一样时排在前面的先得），byVisit 只有分到钱的客人
 */
export function checkoutServiceFee(plan: ServiceFeePlan | null | undefined, payments: readonly { method: string; amount: number }[]): { amount: number; base: number; byVisit: Map<number, number> } {
  const byVisit = new Map<number, number>();
  if (!plan || plan.bp <= 0) return { amount: 0, base: 0, byVisit };
  const gross = plan.visits.reduce((n, v) => n + Math.max(0, v.base), 0);
  const base = Math.max(0, gross - benefitTotal(payments));
  const amount = serviceFeeOf(base, plan.bp);
  if (amount <= 0 || gross <= 0) return { amount: 0, base, byVisit };
  const shares = plan.visits.map((v, i) => {
    const exact = Math.max(0, v.base) * amount;
    return { visitId: Number(v.visitId), cents: Math.floor(exact / gross), rest: exact % gross, i };
  });
  let left = amount - shares.reduce((n, x) => n + x.cents, 0);
  for (const x of [...shares].sort((a, b) => b.rest - a.rest || a.i - b.i)) {
    if (left <= 0) break;
    x.cents += 1;
    left -= 1;
  }
  for (const x of shares) if (x.cents > 0) byVisit.set(x.visitId, (byVisit.get(x.visitId) ?? 0) + x.cents);
  return { amount, base, byVisit };
}

/** 抹零能记的行加上这次各人的服务费那一行（fee:<来访编号>，会员折扣、券、次卡用不到）；原来带的 fee: 那几行换掉 */
export function withServiceFees(plan: RoundOffPlan | null | undefined, byVisit: Map<number, number>): RoundOffPlan | null | undefined {
  if (!plan || plan.mode === 'none') return plan;
  const fees = [...byVisit].filter(([, amount]) => amount > 0).map(([visitId, amount]) => ({ ref: `fee:${visitId}`, amount, coverable: false }));
  return { mode: plan.mode, candidates: [...plan.candidates.filter((c) => !c.ref.startsWith('fee:')), ...fees] };
}

/**
 * 自动抹零能记在哪一行：已挂的明细 line:<明细编号>、结账时挂上的门票 ticket:<来访编号>、服务费 fee:<来访编号>。
 * coverable：会员折扣、券、次卡能用到这一行（服务费那一行用不到）
 */
export interface RoundOffCandidate {
  ref: string;
  amount: number;
  coverable: boolean;
  /** CX104：团员离场时打过会员折扣的行（amount 是折后的）——别的行都记不下时才记到它上面，不然团员抹掉的零头没处记、成了主手牌多付 */
  last?: boolean;
}

/** 结账核对给页面的：抹零的档与能记的行（页面与结账用同一个算法算抹多少） */
export interface RoundOffPlan {
  mode: RoundOffMode;
  candidates: RoundOffCandidate[];
}

/**
 * 这一行还能记多少抹零（不让部门营业额快照里一行的优惠超过这一行的金额）：
 * 用了券、次卡的，能用券的行一分不记；用了会员折扣的，会员折扣最多折到一成，留下的一成（少 2 分防进位）能记
 */
function headroom(c: RoundOffCandidate, methods: Set<string>): number {
  if (!c.coverable) return c.amount;
  if (methods.has('store_coupon') || methods.has('count_card')) return 0;
  if (methods.has('member_discount')) return Math.max(0, Math.floor((c.amount * MIN_DISCOUNT_RATE) / 100) - 2);
  return c.amount;
}

/**
 * 这次结账自动抹掉多少、记在哪一行。due = 应收 − 单项打折；payments 是收款（会员折扣、券、次卡、团购券、优惠按已抵掉的算）。
 * 抹零记在能记得下的金额最大的那一行（一样大的取前面的；打过离场折扣的 last 排在最后一档）；一行都记不下时不抹（amount 为 0）
 */
export function checkoutRoundOff(
  due: number,
  payments: readonly { method: string; amount: number }[],
  plan: RoundOffPlan | null | undefined,
  /** CX95：押着的团员预付上记的、团员结账时已抹掉的零头合计（预付的 roundOff）；算进这次的抹零，剩下的再按档抹 */
  waived = 0,
): { amount: number; target: string | null } {
  if (!plan || plan.mode === 'none') return { amount: 0, target: null };
  // 已有整单调整等优惠可能把应收抵满。团员离场的零头最多抵到零，不能把整单应付变成负数。
  const remaining = Math.max(0, due - benefitTotal(payments));
  const carried = Math.min(waived, remaining);
  const amount = carried + roundOffOf(remaining - carried, plan.mode);
  if (amount <= 0) return { amount: 0, target: null };
  const methods = new Set(payments.map((p) => p.method));
  let best: RoundOffCandidate | null = null;
  for (const c of plan.candidates) {
    if (c.amount <= amount || headroom(c, methods) < amount) continue;
    if (!best || (!!best.last === !!c.last ? c.amount > best.amount : !c.last)) best = c;
  }
  return best ? { amount, target: best.ref } : { amount: 0, target: null };
}

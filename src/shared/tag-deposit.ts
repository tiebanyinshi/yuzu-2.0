// 手牌押金（8.2.1，docs/V8221_CASHIER.md 第 5 节）：客人外出留牌、去别的区域时收押金，一键退，结账时一起退掉抵扣。前后端共用。

/** 收押金的方式：现金、微信、支付宝、银行卡，或从会员储值扣 */
export const TAG_DEPOSIT_METHODS = ['cash', 'wechat', 'alipay', 'bank_card', 'wallet'] as const;
export type TagDepositMethod = (typeof TAG_DEPOSIT_METHODS)[number];
/** 押金、预付记的收款方式：上面几种，加上团员结账离场时挂账的（CX100）——挂账只有那里能收，F8、押金、外出的入口照旧不列 */
export type HeldDepositMethod = TagDepositMethod | 'on_account';
export const TAG_DEPOSIT_METHOD_LABELS: Record<HeldDepositMethod, string> = {
  cash: '现金',
  wechat: '微信',
  alipay: '支付宝',
  bank_card: '银行卡',
  wallet: '会员储值',
  on_account: '挂账',
};

/**
 * 押金 / 预付的技术防溢出上限（分，¥999,999,999.99 ≈ 10 亿元，与 @shared/money 的 parseYuan 9 位元 + 2 位分范围一致）。
 * 仅为防止整数溢出与异常大请求的技术阈值，不是业务上限（远低于 JS Number.MAX_SAFE_INTEGER 且 PostgreSQL bigint 充裕）；
 * 业务单笔上限由门店在后台「收银台」设（frontdesk_rules.tagDepositMaxCents），默认 null（不限金额，店主 2026-12-28 YJ1）。
 */
export const TAG_DEPOSIT_SAFE_MAX_CENTS = 99_999_999_999;

/**
 * 历史硬上限默认值（分，¥100,000，8.3.28 I05 至 2026-12-28）：
 * 存量门店升级前每次保存收银台规则时旧页面都会自动写进 tagDepositMaxCents: 10_000_000；
 * 读取未带新版标记（tagDepositMaxV2）的存量规则时，若正好等于此旧默认值则平滑视作 null（不限），刻意调过其他值的保留。
 */
export const LEGACY_TAG_DEPOSIT_MAX_CENTS = 10_000_000;

/**
 * 解析后台存的「一笔押金 / 预付最多多少（分）」（R36 前后端共用）：
 *   · null / 未设 → null（不限金额）；
 *   · 未带新版标记（tagDepositMaxV2 !== true）且值正好等于历史默认值 10_000_000 → 平滑升级为 null（不限）；
 *   · 未带新版标记但门店曾刻意调成别的值（如 50_000 = ¥500）→ 尊重保留原设值；
 *   · 带新版标记（tagDepositMaxV2 === true）→ 严格按存储值生效（即使店主特意填 100,000 元也按 10_000_000 分拦截）。
 */
export function resolveTagDepositMaxCents(raw: { tagDepositMaxCents?: unknown; tagDepositMaxV2?: unknown } | null | undefined): number | null {
  const v = raw?.tagDepositMaxCents;
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) return null;
  if (raw?.tagDepositMaxV2 !== true && v === LEGACY_TAG_DEPOSIT_MAX_CENTS) return null;
  return Math.min(v, TAG_DEPOSIT_SAFE_MAX_CENTS);
}

/**
 * 校验后台「手牌押金先填好的金额」与「一笔押金 / 预付最多多少」（R36 前后端共用）：
 *   · defaultCents：0（不预填）– TAG_DEPOSIT_SAFE_MAX_CENTS 的整数分；
 *   · maxCents：null（不限金额），或 100（¥1）– TAG_DEPOSIT_SAFE_MAX_CENTS 的整数分；
 *   · 填了单笔上限且 defaultCents > 0 时，上限不能小于先填好的默认押金。
 * 合规返回 null，不合规返回中文原因。
 */
export function validateTagDepositRules(defaultCents: number | null, maxCents: number | null): string | null {
  if (defaultCents === null || !Number.isInteger(defaultCents) || defaultCents < 0 || defaultCents > TAG_DEPOSIT_SAFE_MAX_CENTS) {
    return '押金金额不正确';
  }
  if (maxCents !== null) {
    if (!Number.isInteger(maxCents) || maxCents < 100 || maxCents > TAG_DEPOSIT_SAFE_MAX_CENTS) {
      return '一笔押金 / 预付的上限至少填 1 元，或留空表示不限';
    }
    if (defaultCents > 0 && defaultCents > maxCents) {
      return '一笔押金 / 预付的上限不能小于先填好的押金';
    }
  }
  return null;
}
/**
 * 押金的种类（8.3.28 I05）：deposit 押金；current_bill_prepay 预付当前消费（防逃单，按此刻应收收，客人外出、A 离场帮 B 先付）；
 * group_master_prepay 团队主牌先离场的预付（I09）。结账时都照押金抵扣
 */
export const TAG_DEPOSIT_KINDS = ['deposit', 'current_bill_prepay', 'group_master_prepay'] as const;
export type TagDepositKind = (typeof TAG_DEPOSIT_KINDS)[number];
export const TAG_DEPOSIT_KIND_LABELS: Record<TagDepositKind, string> = { deposit: '押金', current_bill_prepay: '预付当前消费', group_master_prepay: '团队主牌预付' };
/** 预付当前消费的原因（与押金共用一张表，原因写这个） */
export const PREPAY_REASON = '预付当前消费';

/**
 * 预付当前消费的建议金额（8.3.28 I05，GET /api/frontdesk/visits/:id/prepay-quote）：口径同结账核对的这一张手牌——
 * 已挂明细 − 单项打折 + 此刻的门票 + 房费 − 已押着的押金 / 预付 = 建议收的（不低于 0）
 */
export interface PrepayQuote {
  visitId: number;
  tagCode: string;
  /** 算进来的手牌（这张在前，带 also 时还有一起结的那几张）；下面的金额都是这几张合起来的 */
  tagCodes: string[];
  billTotalCents: number;
  lineDiscountCents: number;
  ticketCents: number;
  roomFeeCents: number;
  /** CX06：结账时默认会带的优惠（登记着的团购券、整单调整、省得最多的会员折扣）、折后的服务费与抹零（@shared/checkout-payable） */
  groupBuyCents: number;
  adjustmentCents: number;
  memberDiscountCents: number;
  serviceFeeCents: number;
  /** 服务费的基数（优惠都扣完以后）与比例（万分之几） */
  serviceFeeBaseCents: number;
  serviceFeeBp: number;
  roundOffCents: number;
  /** 现在结要付多少（还没减押着的预付） */
  payableCents: number;
  heldPrepayCents: number;
  /** 还要收多少：payableCents − 押着的押金 / 预付，不小于 0 */
  currentDueCents: number;
  /** 此刻的门票下一次跳档的时刻（没有门票为 null）：确认单上写「之后新增与超时门票照常计费」 */
  nextJumpAt: string | null;
}
/** 收押金的常见原因（也能手填） */
export const TAG_DEPOSIT_REASONS = ['外出留牌', '去其他区域', '借用物品'] as const;

export type TagDepositRefundKind = 'manual' | 'checkout' | 'cancel';
export const TAG_DEPOSIT_REFUND_LABELS: Record<TagDepositRefundKind, string> = { manual: '退押金', checkout: '结账时退', cancel: '撤销来访时退' };

/**
 * DL3（店主 2026-12-16「银行卡也要原路退」「微信支付宝也一样」）：手工登记的微信、支付宝、银行卡收的押金 / 预付，
 * 结账时多出的部分、单独退的整笔，都在 POS 机或商户后台原路退回，登记那次退款的参考号（账上本来就记成按原方式退，不进钱箱）。
 * 扫码收款自动记的照旧自动原路退；现金当面退；储值退回原卡
 */
export const refundsByOrigin = (d: { method: string; byScan?: boolean | null; payTxId?: number | string | null }): boolean =>
  (d.method === 'wechat' || d.method === 'alipay' || d.method === 'bank_card') && !d.byScan && !d.payTxId;
/** 退款参考号的格式与收款参考号相同（`isPosRef`，4–32 位字母或数字） */
export const DEPOSIT_REFUND_REF_REQUIRED = '手工登记的微信、支付宝、银行卡收的要原路退回：在 POS 机或商户后台退款，填退款小票上的参考号或退款单号（4–32 位字母或数字）';

export interface TagDeposit {
  id: number;
  depositNo: string;
  visitId: number;
  method: HeldDepositMethod;
  amount: number;
  memberId: number | null;
  memberName: string | null;
  /** 储值扣的：本金、赠金各扣了多少（退的时候原样退回原卡） */
  split: { principal: number; bonus: number } | null;
  reason: string;
  ref: string;
  /** 8.3.28 起：押金 / 预付当前消费 / 团队主牌预付；升级前的都是押金 */
  kind?: TagDepositKind;
  /** 谁付的（例如「由 A8075 代付当前消费」） */
  payerNote?: string;
  /** 收银台改版 CX12：在别的手牌结账时替这张先付的（发票由付款人开，CX14）；扫码付的多出、单独退都原路退回付款人（CX13）。8.4.50 以前的服务端不带 */
  paidByOther?: boolean;
  byScan?: boolean;
  /** CX95：团员结账时自动抹掉的零头（分），记在那次收的第一笔预付上；团队最后结账时算进自动抹零。没有为 0，682 以前的服务端不带 */
  roundOff?: number;
  /** CX100：照原方式转记——团员结账离场时挂账、刷会员卡付的，最后一起结账时照原来的方式转到结账单（1137） */
  carried?: boolean;
  /** CX100：挂账的挂到哪个协议单位（签单人写在 ref）；别的方式、升级前的服务端没有 */
  accountId?: number | null;
  accountName?: string | null;
  staffName: string;
  createdAt: string;
  status: 'held' | 'refunded';
  refundKind: TagDepositRefundKind | null;
  /** DL3：手工登记的微信、支付宝、银行卡原路退回时登记的退款参考号；没有为空串，705 以前的服务端不带 */
  refundRef?: string;
  refundedByName: string | null;
  refundedAt: string | null;
}

/**
 * 押着的这一笔最后结账时抵不抵应收：现金类的抵；会员储值扣的退回原卡、由客人再付，不抵——只有带「照原方式转记」标记的
 * （CX100 团员结账离场时付的）抵。分账算不算付过、能不能单独退、抹掉的零头算不算，都用这一个判断
 */
export const countsAtCheckout = (d: { method: string; carried?: boolean }): boolean => d.method !== 'wallet' || d.carried === true;

/**
 * CX95：押着的预付上记的、团员结账时已抹掉的零头合计（分）。结账时算进这次的自动抹零（checkoutRoundOff 的 waived），
 * 主手牌只按剩下的抹零；结账时不抵的（countsAtCheckout）不算
 */
export const waivedOf = (ds: readonly Pick<TagDeposit, 'method' | 'status' | 'roundOff' | 'carried'>[] | null | undefined): number =>
  (ds ?? []).reduce((n, d) => (d.status === 'held' && countsAtCheckout(d) ? n + (d.roundOff ?? 0) : n), 0);

/**
 * CX58：一笔钱按各张此刻的应收拆开（最大余数法，分到的合计正好等于 amount）；各张都没有应收的平分。分到 0 的去掉
 */
export function splitPrepay<T>(amount: number, parts: readonly (T & { weight: number })[]): (T & { amount: number })[] {
  const w = parts.map((p) => Math.max(0, p.weight));
  const sum = w.reduce((a, b) => a + b, 0);
  const weights = sum > 0 ? w : parts.map(() => 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const bigAmount = BigInt(amount);
  const bigTotal = BigInt(total);
  const base = weights.map((x) => Number((bigAmount * BigInt(x)) / bigTotal));
  let left = amount - base.reduce((a, b) => a + b, 0);
  const order = weights.map((x, i) => ({ i, rest: (bigAmount * BigInt(x)) % bigTotal })).sort((a, b) => (b.rest > a.rest ? 1 : b.rest < a.rest ? -1 : a.i - b.i));
  for (const o of order) {
    if (left <= 0) break;
    base[o.i]! += 1;
    left -= 1;
  }
  return parts.map((p, i) => ({ ...p, amount: base[i]! })).filter((p) => p.amount > 0);
}

/**
 * 收款区收的几笔钱按张拆成各张自己的「预付当前消费」（团员一起离场 CX80、锁牌外出 AW3）：按张的先后，每张收它那一份；
 * 一笔不够一张的接着用下一笔，一笔给了一张还有剩的接着给下一张。几笔的合计要正好等于各张的合计（调用方先核对，对不上这里报错）；
 * 应收为 0 的那张不分。返回每一段：第几张、用的第几笔、多少（分）
 */
export function allocatePayments(payments: readonly number[], dues: readonly number[]): { card: number; payment: number; amount: number }[] {
  const left = [...payments];
  if (left.reduce((a, b) => a + b, 0) !== dues.reduce((a, b) => a + b, 0)) throw new Error('收的钱与要收的合计对不上');
  const out: { card: number; payment: number; amount: number }[] = [];
  let j = 0;
  for (const [card, due] of dues.entries()) {
    let need = due;
    while (need > 0) {
      const take = Math.min(need, left[j]!);
      if (take > 0) out.push({ card, payment: j, amount: take });
      need -= take;
      left[j]! -= take;
      if (left[j] === 0) j += 1;
    }
  }
  return out;
}

/**
 * 外出收款区按张拆（AW19）：会员卡只付会员自己那张手牌的（一位会员同时只在一张在店手牌上），先分掉；剩下的应收再照 allocatePayments 分给别的几笔。
 * 结账时储值退回原卡、由客人再付，替别人那张押没有意义，还会让别人那张结账时少一笔抵扣。
 * payments 里带 memberId 的是会员卡；cards 是各张的应收与它上面的会员。有一张卡不在这几张上、或收的比他自己那张还多的，回是第几笔、
 * 他是第几张（没有为 null）、最多能付多少。没有会员卡时与 allocatePayments 一模一样
 */
export function allocateOwned(
  payments: readonly { amount: number; memberId?: number | undefined }[],
  cards: readonly { due: number; memberId: number | null }[],
): { ok: true; parts: { card: number; payment: number; amount: number }[] } | { ok: false; payment: number; card: number | null; own: number } {
  const left = cards.map((c) => c.due);
  const owned: { card: number; payment: number; amount: number }[] = [];
  for (const [payment, p] of payments.entries()) {
    if (p.memberId === undefined) continue;
    const card = cards.findIndex((c) => c.memberId === p.memberId);
    if (card < 0) return { ok: false, payment, card: null, own: 0 };
    if (p.amount > left[card]!) return { ok: false, payment, card, own: left[card]! };
    left[card]! -= p.amount;
    owned.push({ card, payment, amount: p.amount });
  }
  const rest = payments.flatMap((p, payment) => (p.memberId === undefined ? [{ payment, amount: p.amount }] : []));
  const parts = allocatePayments(
    rest.map((p) => p.amount),
    left,
  ).map((x) => ({ ...x, payment: rest[x.payment]!.payment }));
  return { ok: true, parts: [...owned, ...parts].sort((a, b) => a.card - b.card || a.payment - b.payment) };
}

// 充值当日的储值消费比例（8.0.4 需求表 04，docs/MEMBERSHIP_V804.md 第 4 节，PENDING_DECISIONS HY01–HY03）。
// 需求原话：「单次充值 10 万元，本次消费最高不得超过本次充值金额的 70%」。
// 会员在某个营业日充了值，这一天用储值付的钱不超过「当天第一笔充值前的余额 + 当天充值 × 比例」（当天充值按 8.3.37 D3 的基数：实收加赠金或只算实收）：
// 客人卡里原来的钱照常用，限的是新充的钱（新会员充 10 万，当天最多用 7 万储值）；没充值的日子不限。

import { formatYuan } from './money';
import { rechargeMinimum, rechargeOutcome, type Grade, type MembershipRules } from './membership';

/**
 * 当天充值按什么算（8.3.37，PRD D3）：paid_plus_bonus 本金加赠金（默认）/ paid_only 只算实收本金（8.3.36 以前的算法）。
 * 和比例一起管服务端的硬控与收银台的最低充值推荐，两边同一个算法
 */
export const RECHARGE_SPEND_BASES = ['paid_plus_bonus', 'paid_only'] as const;
export type RechargeSpendBase = (typeof RECHARGE_SPEND_BASES)[number];
export const RECHARGE_SPEND_BASE_LABELS: Record<RechargeSpendBase, string> = { paid_plus_bonus: '实收加赠金', paid_only: '只算实收' };

/** 储值消费比例的规则：比例（null 不限）与当天充值按什么算 */
export interface SpendRule {
  pct: number | null;
  base: RechargeSpendBase;
}
export const spendRuleOf = (s: { rechargeSpendPct: number | null; rechargeSpendBase: RechargeSpendBase }): SpendRule => ({ pct: s.rechargeSpendPct, base: s.rechargeSpendBase });

/** 一笔充值算进「当天充值」的金额 */
export const rechargedOf = (paid: number, bonus: number, base: RechargeSpendBase): number => (base === 'paid_plus_bonus' ? paid + bonus : paid);

export interface SpendQuota {
  /** 营业日 */
  businessDate: string;
  /** 当天充值合计（含线上）：按 base 是实收加赠金，或只算实收 */
  recharged: number;
  /** 当天充值按什么算（8.3.37 D3） */
  base: RechargeSpendBase;
  /** 当天第一笔充值入账前的余额（本金 + 赠金；当天第一笔充值以后合并、期初转进来的，撤销第一笔充值之前的消费退回来的也算在这里，随即作废的赠金不算） */
  priorBalance: number;
  /** 比例（%） */
  pct: number;
  /** 上限 = 充值前的余额 + 当天充值（按 base）× 比例（分以下舍去） */
  cap: number;
  /** 当天第一笔充值以后已经用掉的储值（撤销、反结账的不算） */
  spent: number;
  /** 剩余额度 = 上限 − 已用（不小于 0） */
  remaining: number;
}

export function spendCap(recharged: number, priorBalance: number, pct: number): number {
  return priorBalance + Math.floor((recharged * pct) / 100);
}

/** 「今日充值」怎么写：实收加赠金的写明 */
export const rechargedLabel = (base: RechargeSpendBase) => (base === 'paid_plus_bonus' ? '今日充值（含赠金）' : '今日充值');

/** 「今日储值可用 ¥70,000.00（充值前余额 ¥0.00 + 今日充值 ¥100,000.00 × 70%）」 */
export function spendQuotaText(q: SpendQuota): string {
  const used = q.spent > 0 ? `，已用 ${formatYuan(q.spent)}` : '';
  return `今日储值可用 ${formatYuan(q.remaining)}（充值前余额 ${formatYuan(q.priorBalance)} + ${rechargedLabel(q.base)} ${formatYuan(q.recharged)} × ${q.pct}%${used}）`;
}

// ───────── 最低充值推荐（8.3.37 I13）─────────

export interface RechargeTry {
  /** 实收（分） */
  paid: number;
  /** 按充值后所在档自动算的赠金 */
  bonus: number;
  /** 赠金比例（万分比） */
  bonusBp: number;
  gradeAfter: Grade;
  /** 充完今天最多能用的储值（充值前余额 + 这笔按基数 × 比例 − 今天已用） */
  usable: number;
  /** 拿储值付这一单还差多少（不差为 0）：差的要用别的方式付 */
  shortfall: number;
}

export interface RechargeContext {
  rules: MembershipRules;
  /** 这位会员此刻的档、滚动周期内的充值实收合计、是不是首充 */
  grade: Grade;
  rollingCents: number;
  first: boolean;
  /** 这一单要付多少（分） */
  dueCents: number;
  rule: SpendRule;
  /** 今天的额度（今天已经充过值的有；没有的按充值前余额 = 现在的余额、已用 0 算） */
  quota: Pick<SpendQuota, 'priorBalance' | 'recharged' | 'spent'> | null;
  /** 现在的余额（本金 + 赠金） */
  balance: number;
}

/** 试算充 paid 以后的赠金、今天能用多少、还差多少 */
export function tryRecharge(c: RechargeContext, paid: number): RechargeTry {
  const o = rechargeOutcome(c.rules, c.grade, c.rollingCents, paid);
  const bp = c.rules.grades[o.gradeAfter]?.bonusBp ?? 0;
  const after = c.balance + paid + o.bonusCents;
  // 不限比例：充完的余额都能用
  const usable =
    c.rule.pct === null
      ? after
      : Math.min(
          after,
          Math.max(0, spendCap((c.quota?.recharged ?? 0) + rechargedOf(paid, o.bonusCents, c.rule.base), c.quota ? c.quota.priorBalance : c.balance, c.rule.pct) - (c.quota?.spent ?? 0)),
        );
  return { paid, bonus: o.bonusCents, bonusBp: bp, gradeAfter: o.gradeAfter, usable, shortfall: Math.max(0, c.dueCents - usable) };
}

/**
 * 至少充多少，充完今天的储值够付这一单（PRD I13「按后台比例与基数反推最低推荐档位」）：
 * 不低于首充 / 续充最低；赠金按充值后所在档自动算（档越高比例越高，充得越多能用的只多不少），二分找最小的实收（分）。
 * 已经够付的为 0；超过上限（maxCents）都不够的为 null
 */
export function minRechargeFor(c: RechargeContext, maxCents: number): number | null {
  if (c.dueCents <= currentUsable(c)) return 0;
  const min = Math.max(1, rechargeMinimum(c.rules, c.first));
  if (tryRecharge(c, min).shortfall === 0) return min;
  if (min >= maxCents || tryRecharge(c, maxCents).shortfall > 0) return null;
  let lo = min;
  let hi = maxCents;
  // 不变式：lo 不够、hi 够
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (tryRecharge(c, mid).shortfall === 0) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** 不充值时今天能用多少储值 */
export function currentUsable(c: Pick<RechargeContext, 'rule' | 'quota' | 'balance'>): number {
  if (c.rule.pct === null || !c.quota) return c.balance;
  return Math.min(c.balance, Math.max(0, spendCap(c.quota.recharged, c.quota.priorBalance, c.rule.pct) - c.quota.spent));
}

/** 推荐的充值套餐：启用的套餐里充完够付的最便宜那一个（不低于最低充值）；都不够为 null */
export function recommendPlan<P extends { payAmount: number }>(c: RechargeContext, plans: readonly P[]): P | null {
  const min = rechargeMinimum(c.rules, c.first);
  let best: P | null = null;
  for (const p of plans) {
    if (p.payAmount < min || tryRecharge(c, p.payAmount).shortfall > 0) continue;
    if (!best || p.payAmount < best.payAmount) best = p;
  }
  return best;
}

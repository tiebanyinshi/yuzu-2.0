// 收银台优惠权限（2026-12-27 重构，docs/CASHIER_DISCOUNT_WCP.md，PENDING_DECISIONS WCP-D1–WCP-D7）：
//   · WCP 四层级：部门员工（管理员）/ 部门负责人（高级管理员）/ 总经办成员（高级管理员·跨部门）/ 总裁（超级管理员）；
//   · 每单总额统一池：单项打折/改价/赠送、门票打折/改价/赠送、整单打折/减免/免单全部合池核对；
//   · 双封顶纯整数分算法：同时满足最低折扣比例与可选单笔最高金额（两者取严）；
//   · 技术支持部（tech.lead / tech.staff）保留后台配置权，默认不列入门店前台收银优惠当场授权人名单且不得在前台授权（WCP-D7）；
//   · 历史未选岗老账号（staff.position 为空）平滑映射：owner → president、store_manager → gmo、duty_manager → dept_lead、其余 → staff。
// 前后端唯一口径（R36）。金额一律整数「分」。

import type { Role } from './permissions';
import type { PositionKey } from './positions';
import { formatYuan } from './money';

/** WCP 收银优惠四层级（从低到高） */
export const WCP_DISCOUNT_TIERS = ['staff', 'dept_lead', 'gmo', 'president'] as const;
export type WcpDiscountTier = (typeof WCP_DISCOUNT_TIERS)[number];

/** 后台与弹窗用的 WCP 四层级全称 */
export const WCP_DISCOUNT_TIER_LABELS: Record<WcpDiscountTier, string> = {
  staff: '部门员工（管理员）',
  dept_lead: '部门负责人（高级管理员）',
  gmo: '总经办成员（高级管理员·跨部门）',
  president: '总裁（超级管理员）',
};

/** 简短层级名（收银台提示与报错用） */
export const WCP_DISCOUNT_TIER_SHORT_LABELS: Record<WcpDiscountTier, string> = {
  staff: '部门员工',
  dept_lead: '部门负责人',
  gmo: '总经办成员',
  president: '总裁',
};

/** 后台每一行的 WCP 对应岗位说明 */
export const WCP_DISCOUNT_TIER_POSITIONS: Record<WcpDiscountTier, string> = {
  staff: '各部门员工、财务部库管（发起优惠须在「岗位权限」勾选收银结账）',
  dept_lead: '各部门负责人（不含技术支持部；当场授权须勾选「当场授权优惠」）',
  gmo: '总经办成员（跨部门高级管理员；当场授权须勾选「当场授权优惠」）',
  president: '总裁（超级管理员，默认可免单，金额固定不限）',
};

/** 单笔最高优惠金额的后台填报上限：¥1,000,000（分） */
export const MAX_COMP_LIMIT_CENTS = 100_000_000;

/** 单个层级的双封顶配置：最低折扣比例（0–100 整数，100 = 不可自批，0 = 可免单）+ 可选单笔最高金额（分；null = 不封顶） */
export interface WcpTierRule {
  floorPct: number;
  maxAmountCents: number | null;
}

/** WCP 四层级收银优惠配置（存进 frontdesk_rules.discountPolicy，按店隔离） */
export interface WcpDiscountPolicy {
  staff: WcpTierRule;
  dept_lead: WcpTierRule;
  gmo: WcpTierRule;
  president: { floorPct: number; maxAmountCents: null };
}

/** 店主 2026-12-27 拍板的默认配置：部门员工 100% / 部门负责人 90% / 总经办成员 80% / 总裁 0%，金额默认全部留空（不封顶） */
export const DEFAULT_WCP_DISCOUNT_POLICY: WcpDiscountPolicy = {
  staff: { floorPct: 100, maxAmountCents: null },
  dept_lead: { floorPct: 90, maxAmountCents: null },
  gmo: { floorPct: 80, maxAmountCents: null },
  president: { floorPct: 0, maxAmountCents: null },
};

/** 收银台优惠当场授权的三种用途（技术支持部排除与统一池校验范围） */
export const CASHIER_DISCOUNT_PURPOSES = ['line_discount', 'ticket_line_discount', 'checkout_discount'] as const;
export type CashierDiscountPurpose = (typeof CASHIER_DISCOUNT_PURPOSES)[number];
export const isCashierDiscountPurpose = (purpose: string): purpose is CashierDiscountPurpose => (CASHIER_DISCOUNT_PURPOSES as readonly string[]).includes(purpose);

/** 技术支持部岗位（WCP-D7）：保留后台配置权，默认不列入门店前台收银优惠当场授权人名单，也不得在前台授权优惠 */
export const isTechSupportPosition = (position: PositionKey | string | null | undefined): boolean => position === 'tech.lead' || position === 'tech.staff';

/**
 * 账号对应的 WCP 优惠层级：
 *   · 已选 WCP 岗位的按岗位认：president → president、gmo → gmo、非技术支持部 *.lead → dept_lead、其余（含技术支持部与普通员工）→ staff；
 *   · 历史未选岗老账号（position 为空）平滑兼容映射：owner → president、store_manager → gmo、duty_manager → dept_lead、其余 → staff。
 */
export function wcpDiscountTierOf(a: { role: Role; position?: PositionKey | string | null }): WcpDiscountTier {
  if (a.position) {
    if (isTechSupportPosition(a.position)) return 'staff';
    if (a.position === 'president') return 'president';
    if (a.position === 'gmo') return 'gmo';
    if (a.position.endsWith('.lead')) return 'dept_lead';
    return 'staff';
  }
  if (a.role === 'owner') return 'president';
  if (a.role === 'store_manager') return 'gmo';
  if (a.role === 'duty_manager') return 'dept_lead';
  return 'staff';
}

/** 数据库里存的 tier（含历史旧键 cashier/duty/lead/owner）归一成 WCP 四层级；auto 或未知为 null */
export function normalizeStoredDiscountTier(tier: string | null | undefined): WcpDiscountTier | null {
  switch (tier) {
    case 'staff':
    case 'cashier':
      return 'staff';
    case 'dept_lead':
    case 'duty':
      return 'dept_lead';
    case 'gmo':
    case 'lead':
      return 'gmo';
    case 'president':
    case 'owner':
      return 'president';
    default:
      return null;
  }
}

/** 层级顺序：0 部门员工 < 1 部门负责人 < 2 总经办成员 < 3 总裁 */
export const wcpTierRank = (tier: WcpDiscountTier): number => WCP_DISCOUNT_TIERS.indexOf(tier);

/** 一组层级里最高的那一档；空数组为部门员工 */
export function highestWcpTier(tiers: readonly WcpDiscountTier[]): WcpDiscountTier {
  let best: WcpDiscountTier = 'staff';
  for (const t of tiers) if (wcpTierRank(t) > wcpTierRank(best)) best = t;
  return best;
}

/**
 * 从前台规则 JSONB 解析 WCP 四层级优惠配置：
 * 尚未按新四层级保存过的存量门店（无 discountPolicy）默认启用店主 2026-12-27 新默认值，不承接旧 lineDiscountFloors / compLimits。
 */
export function resolveDiscountPolicy(raw: { discountPolicy?: Partial<WcpDiscountPolicy> | null } | null | undefined): WcpDiscountPolicy {
  const src = raw?.discountPolicy;
  if (!src || typeof src !== 'object') {
    return {
      staff: { ...DEFAULT_WCP_DISCOUNT_POLICY.staff },
      dept_lead: { ...DEFAULT_WCP_DISCOUNT_POLICY.dept_lead },
      gmo: { ...DEFAULT_WCP_DISCOUNT_POLICY.gmo },
      president: { ...DEFAULT_WCP_DISCOUNT_POLICY.president },
    };
  }
  const pick = (t: Exclude<WcpDiscountTier, 'president'>): WcpTierRule => {
    const r = src[t];
    const def = DEFAULT_WCP_DISCOUNT_POLICY[t];
    if (!r || typeof r !== 'object') return { ...def };
    return {
      floorPct: typeof r.floorPct === 'number' ? r.floorPct : def.floorPct,
      maxAmountCents: r.maxAmountCents === null || typeof r.maxAmountCents === 'number' ? r.maxAmountCents : def.maxAmountCents,
    };
  };
  const pr = src.president;
  return {
    staff: pick('staff'),
    dept_lead: pick('dept_lead'),
    gmo: pick('gmo'),
    president: { floorPct: pr && typeof pr.floorPct === 'number' ? pr.floorPct : DEFAULT_WCP_DISCOUNT_POLICY.president.floorPct, maxAmountCents: null },
  };
}

/** 校验 WCP 四层级配置合法性与单调性；合规返回 null，不合规返回中文原因 */
export function validateDiscountPolicy(policy: WcpDiscountPolicy): string | null {
  for (const t of WCP_DISCOUNT_TIERS) {
    const r = policy[t];
    if (!r || !Number.isInteger(r.floorPct) || r.floorPct < 0 || r.floorPct > 100) {
      return `${WCP_DISCOUNT_TIER_SHORT_LABELS[t]}的最低折扣请填 0–100 的整数（100 = 不可自批，90 = 最低 9 折，0 = 可免单）`;
    }
    if (t === 'president') {
      if (r.maxAmountCents !== null) return '总裁的单笔最高优惠金额固定为不限';
    } else if (r.maxAmountCents !== null) {
      if (!Number.isInteger(r.maxAmountCents) || r.maxAmountCents < 0 || r.maxAmountCents > MAX_COMP_LIMIT_CENTS) {
        return `${WCP_DISCOUNT_TIER_SHORT_LABELS[t]}的单笔最高优惠金额请留空（不封顶）或填 0–${MAX_COMP_LIMIT_CENTS / 100} 元`;
      }
    }
  }
  if (!(policy.staff.floorPct >= policy.dept_lead.floorPct && policy.dept_lead.floorPct >= policy.gmo.floorPct && policy.gmo.floorPct >= policy.president.floorPct)) {
    return '最低折扣下限不能倒挂（部门员工 ≥ 部门负责人 ≥ 总经办成员 ≥ 总裁）';
  }
  // null 视为无穷大（不封顶）；若该档 floorPct >= 100（不可自批）且留空则有效上限为 0，避免员工默认留空时阻碍高档填单笔上限
  const capVal = (r: WcpTierRule) => (r.maxAmountCents !== null ? r.maxAmountCents : r.floorPct >= 100 ? 0 : Number.POSITIVE_INFINITY);
  if (!(capVal(policy.staff) <= capVal(policy.dept_lead) && capVal(policy.dept_lead) <= capVal(policy.gmo))) {
    return '单笔最高优惠金额不能倒挂（部门员工 ≤ 部门负责人 ≤ 总经办成员 ≤ 总裁不限；可自批的低档留空不封顶时高档不能设有限金额）';
  }
  return null;
}

/**
 * 纯整数分双封顶校验（R36 前后端共用）：
 *   · 比例限制：totalManualDiscountCents * 100 <= baseCents * (100 - floorPct)
 *   · 金额限制：maxAmountCents === null || totalManualDiscountCents <= maxAmountCents
 *   · 若累计优惠 > 0 且可人工优惠原价总额 <= 0，或累计优惠 > baseCents，直接拒绝
 */
export function withinDiscountCap(o: { baseCents: number; totalManualDiscountCents: number; floorPct: number; maxAmountCents: number | null }): boolean {
  if (o.totalManualDiscountCents <= 0) return true;
  if (o.baseCents <= 0) return false;
  if (o.totalManualDiscountCents > o.baseCents) return false;
  if (o.floorPct >= 100) return false;
  if (o.maxAmountCents !== null && o.totalManualDiscountCents > o.maxAmountCents) return false;
  if (o.floorPct <= 0) return true;
  return BigInt(o.totalManualDiscountCents) * 100n <= BigInt(o.baseCents) * BigInt(100 - o.floorPct);
}

/** 指定层级在当前配置下是否承受得了该本单总人工优惠 */
export function withinTierCap(tier: WcpDiscountTier, policy: WcpDiscountPolicy, baseCents: number, totalManualDiscountCents: number): boolean {
  const rule = policy[tier];
  return withinDiscountCap({ baseCents, totalManualDiscountCents, floorPct: rule.floorPct, maxAmountCents: rule.maxAmountCents });
}

/** 指定层级在给定可优惠原价总额下，本单最多允许累计人工优惠多少分（比例封顶与金额封顶取较低者） */
export function maxManualDiscountCents(baseCents: number, rule: WcpTierRule): number {
  if (baseCents <= 0 || rule.floorPct >= 100) return 0;
  const byPct = rule.floorPct <= 0 ? baseCents : Number((BigInt(baseCents) * BigInt(100 - rule.floorPct)) / 100n);
  return rule.maxAmountCents === null ? byPct : Math.min(byPct, rule.maxAmountCents);
}

/** 按折扣算单行折后价：四舍五入到分 */
export const discountedAmount = (listAmount: number, rate: number) => Math.floor((listAmount * rate + 50) / 100);

/** 单行折后价在不在这个百分比下限以内（纯整数） */
export const withinFloor = (listAmount: number, finalAmount: number, floorPct: number) => BigInt(finalAmount) * 100n >= BigInt(listAmount) * BigInt(floorPct);

/** 「8 折」「8.5 折」「免单」：rate 是收原价的百分之几 */
export function rateLabel(rate: number): string {
  if (rate === 0) return '免单';
  const zhe = rate / 10;
  return `${Number.isInteger(zhe) ? zhe : zhe.toFixed(1)} 折`;
}

/** 下限的说法：「不可自批」「最低 9 折」「可免单」 */
export const floorLabel = (floorPct: number) => (floorPct === 0 ? '可免单' : floorPct >= 100 ? '不可自批' : `最低 ${rateLabel(floorPct)}`);

/** 层级双封顶的一句话说明 */
export function tierCapLabel(rule: WcpTierRule): string {
  if (rule.floorPct >= 100) return '不可自批';
  if (rule.floorPct <= 0) return rule.maxAmountCents === null ? '可免单，金额不限' : `可免单，单笔最高 ${formatYuan(rule.maxAmountCents)}`;
  return rule.maxAmountCents === null ? `最低 ${rateLabel(rule.floorPct)}（不封顶）` : `最低 ${rateLabel(rule.floorPct)} 且单笔最高 ${formatYuan(rule.maxAmountCents)}`;
}

/** 累计人工优惠折合整单几折的纯整数格式化（向下取整到 0.1 折，不虚高） */
export function effectiveDiscountRateText(baseCents: number, totalManualDiscountCents: number): string {
  if (baseCents <= 0) return '无可优惠原价';
  if (totalManualDiscountCents <= 0) return '原价';
  if (totalManualDiscountCents >= baseCents) return '整单免单';
  // paidTenth = floor((base - disc) * 100 / base) 表示 0..99（如 88 = 8.8 折），向下取整避免把 89.9% 显示成 9 折
  const paidTenth = Number((BigInt(baseCents - totalManualDiscountCents) * 100n) / BigInt(baseCents));
  const zhe = paidTenth / 10;
  return `折合整单 ${Number.isInteger(zhe) ? zhe : zhe.toFixed(1)} 折`;
}

/** 哪些可授权层级（部门负责人 / 总经办成员 / 总裁）承受得了该本单总人工优惠 */
export function eligibleApproverTiers(policy: WcpDiscountPolicy, baseCents: number, totalManualDiscountCents: number): WcpDiscountTier[] {
  const authTiers: readonly WcpDiscountTier[] = ['dept_lead', 'gmo', 'president'];
  return authTiers.filter((t) => withinTierCap(t, policy, baseCents, totalManualDiscountCents));
}

/** 「部门负责人、总经办成员、总裁可授权」或「仅总裁可授权」 */
export function approverTiersLabel(policy: WcpDiscountPolicy, baseCents: number, totalManualDiscountCents: number): string {
  if (baseCents <= 0) return '本单无可人工优惠原价，无法授权';
  if (totalManualDiscountCents > baseCents) return '累计优惠超过本单可优惠原价总额';
  const ok = eligibleApproverTiers(policy, baseCents, totalManualDiscountCents);
  if (ok.length === 0) return '当前规则下无层级可授权（请核对后台收银台规则）';
  if (ok.length === 1) return `仅${WCP_DISCOUNT_TIER_SHORT_LABELS[ok[0]!]}可授权`;
  return `${ok.map((t) => WCP_DISCOUNT_TIER_SHORT_LABELS[t]).join('、')}可授权`;
}

/** 统一总额池摘要（由服务端按当前账单/合结组算出，前端直接消费，R36） */
export interface ManualDiscountPool {
  /** 本单（或合结全组）可人工优惠原价总额（分，已排除服务费、自动折扣、按摩免房费、团队套餐覆盖、团购券抵扣；尚不含结账时可选同享券/会员折扣的扣除） */
  baseCents: number;
  /** 本单已用人工优惠合计（分）= lineUsedCents + ticketUsedCents + adjustmentUsedCents */
  usedCents: number;
  /** 有效人工单项打折 / 赠送合计（分） */
  lineUsedCents: number;
  /** 有效人工门票打折 / 改价 / 赠送合计（分） */
  ticketUsedCents: number;
  /** 有效整单调整合计（分） */
  adjustmentUsedCents: number;
  /** 是否已有人工优惠 */
  hasManualDiscount: boolean;
}

/** 叠加可同享券/会员折扣时，从人工优惠池基数中刨除被命中的行原价 */
export function poolAfterPerkExclusion(pool: ManualDiscountPool, perkCoveredBaseCents: number): ManualDiscountPool {
  if (perkCoveredBaseCents <= 0) return pool;
  return { ...pool, baseCents: Math.max(0, pool.baseCents - perkCoveredBaseCents) };
}

/** 收银台统一总额池额度提示（给单项操作、门票打折、F3/F4、桌台结账、授权框共用） */
export function manualPoolSummaryText(o: { tier: WcpDiscountTier; policy: WcpDiscountPolicy; baseCents: number; usedCents: number; nextTotalCents: number }): string {
  const maxSelf = maxManualDiscountCents(o.baseCents, o.policy[o.tier]);
  const remainSelf = Math.max(0, maxSelf - o.usedCents);
  const okSelf = withinTierCap(o.tier, o.policy, o.baseCents, o.nextTotalCents);
  const parts = [
    `本单可优惠原价总额 ${formatYuan(o.baseCents)}`,
    `已用人工优惠 ${formatYuan(o.usedCents)}`,
    `加上本次合计 ${formatYuan(o.nextTotalCents)}（${effectiveDiscountRateText(o.baseCents, o.nextTotalCents)}）`,
    `${WCP_DISCOUNT_TIER_SHORT_LABELS[o.tier]}本单剩余自批额度 ${formatYuan(remainSelf)}`,
  ];
  if (!okSelf) parts.push(approverTiersLabel(o.policy, o.baseCents, o.nextTotalCents));
  return parts.join(' · ');
}

/** 账单一行上的折扣（明细金额照旧是原价；结账时按折后价收） */
export interface LineDiscountInfo {
  id: number;
  listAmount: number;
  finalAmount: number;
  /** 按折扣打的几折（百分比）；按折后价填的为 null */
  rate: number | null;
  reason: string;
  byName: string;
  byEmpNo: string | null;
  approvedByName: string | null;
  at: string;
  /** 系统按规则打的自动折扣（8.2.8 / 8.2.19：含餐、自助、水吧赠饮；按摩礼遇）；人工打的为 null */
  rule?: import('./dining-meals').AutoDiscountRule | null;
}

/** 当场授权单项打折的对象：这一行、此刻的原价、要打到多少 */
export interface LineDiscountScope {
  lineId: number;
  name: string;
  listAmount: number;
  finalAmount: number;
  reason: string;
}

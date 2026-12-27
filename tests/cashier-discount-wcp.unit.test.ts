// 收银台优惠权限重构（2026-12-27）：WCP 四层级 + 比例与单笔金额双封顶 + 统一池纯规则单测（不连数据库，秒级）

import { describe, expect, it } from 'vitest';
import {
  approverTiersLabel,
  DEFAULT_WCP_DISCOUNT_POLICY,
  effectiveDiscountRateText,
  eligibleApproverTiers,
  highestWcpTier,
  isCashierDiscountPurpose,
  isTechSupportPosition,
  manualPoolSummaryText,
  MAX_COMP_LIMIT_CENTS,
  maxManualDiscountCents,
  normalizeStoredDiscountTier,
  poolAfterPerkExclusion,
  resolveDiscountPolicy,
  tierCapLabel,
  validateDiscountPolicy,
  wcpDiscountTierOf,
  withinDiscountCap,
  withinTierCap,
  type ManualDiscountPool,
  type WcpDiscountPolicy,
} from '../src/shared/line-discount';

describe('WCP 四层级映射、老账号兼容与技术支持部隔离', () => {
  it('按 WCP 岗位精确映射到 4 层级，并兼容自建部门与无岗位老账号', () => {
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'president' })).toBe('president');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'gmo' })).toBe('gmo');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'front.lead' })).toBe('dept_lead');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'dining.lead' })).toBe('dept_lead');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'hr.lead' })).toBe('dept_lead');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'front.staff' })).toBe('staff');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'dining.staff' })).toBe('staff');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'finance.keeper' })).toBe('staff');
    // 自建部门岗位
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'xabcdefghi.lead' })).toBe('dept_lead');
    expect(wcpDiscountTierOf({ role: 'clerk', position: 'xabcdefghi.staff' })).toBe('staff');
    // 历史未选岗老账号兜底
    expect(wcpDiscountTierOf({ role: 'owner' })).toBe('president');
    expect(wcpDiscountTierOf({ role: 'store_manager' })).toBe('gmo');
    expect(wcpDiscountTierOf({ role: 'duty_manager' })).toBe('dept_lead');
    expect(wcpDiscountTierOf({ role: 'clerk' })).toBe('staff');
    expect(wcpDiscountTierOf({ role: 'backoffice' })).toBe('staff');
  });

  it('技术支持部（tech.lead / tech.staff）归入 staff 且识别为排除岗位；三种收银优惠用途识别准确', () => {
    expect(isTechSupportPosition('tech.lead')).toBe(true);
    expect(isTechSupportPosition('tech.staff')).toBe(true);
    expect(isTechSupportPosition('front.lead')).toBe(false);
    expect(isTechSupportPosition(null)).toBe(false);
    // 即便旧 role 字段为 owner/store_manager，WCP 岗位为技术支持部时也强制归 staff
    expect(wcpDiscountTierOf({ role: 'owner', position: 'tech.lead' })).toBe('staff');
    expect(wcpDiscountTierOf({ role: 'store_manager', position: 'tech.staff' })).toBe('staff');
    expect(isCashierDiscountPurpose('line_discount')).toBe(true);
    expect(isCashierDiscountPurpose('ticket_line_discount')).toBe(true);
    expect(isCashierDiscountPurpose('checkout_discount')).toBe(true);
    expect(isCashierDiscountPurpose('company_charge')).toBe(false);
    expect(isCashierDiscountPurpose('line_void')).toBe(false);
  });
});

describe('规则解析与单调性校验（含平滑升级）', () => {
  it('未保存新版 discountPolicy 的旧规则默认采用 100/90/80/0 且金额留空，不被旧值污染', () => {
    const legacy = {
      lineDiscountFloors: { cashier: 90, duty: 70, lead: 50, owner: 0 },
      compLimits: { duty: 20000, lead: 100000 },
    };
    expect(resolveDiscountPolicy(legacy as never)).toEqual(DEFAULT_WCP_DISCOUNT_POLICY);
    expect(resolveDiscountPolicy(null)).toEqual(DEFAULT_WCP_DISCOUNT_POLICY);
    // 总裁金额固定不封顶（即使传入非空也会被强制为 null）
    const custom = resolveDiscountPolicy({
      discountPolicy: {
        staff: { floorPct: 95, maxAmountCents: 10000 },
        dept_lead: { floorPct: 90, maxAmountCents: 30000 },
        gmo: { floorPct: 80, maxAmountCents: 100000 },
        president: { floorPct: 0, maxAmountCents: 50000 as unknown as null },
      },
    });
    expect(custom.president.maxAmountCents).toBeNull();
    expect(custom.staff).toEqual({ floorPct: 95, maxAmountCents: 10000 });
  });

  it('校验折扣下限单调、单笔金额上限单调（含不封顶倒挂）与边界值', () => {
    expect(validateDiscountPolicy(DEFAULT_WCP_DISCOUNT_POLICY)).toBeNull();
    const okDual: WcpDiscountPolicy = {
      staff: { floorPct: 100, maxAmountCents: 0 },
      dept_lead: { floorPct: 90, maxAmountCents: 20000 },
      gmo: { floorPct: 80, maxAmountCents: 100000 },
      president: { floorPct: 0, maxAmountCents: null },
    };
    expect(validateDiscountPolicy(okDual)).toBeNull();
    // 员工默认 100%（不可自批）留空，部门负责人/总经办填单笔上限 -> 合规（员工有效上限为 0）
    expect(
      validateDiscountPolicy({
        staff: { floorPct: 100, maxAmountCents: null },
        dept_lead: { floorPct: 90, maxAmountCents: 20000 },
        gmo: { floorPct: 80, maxAmountCents: 100000 },
        president: { floorPct: 0, maxAmountCents: null },
      }),
    ).toBeNull();
    // 员工填了具体金额且高于部门负责人 -> 倒挂
    expect(
      validateDiscountPolicy({
        staff: { floorPct: 100, maxAmountCents: 30000 },
        dept_lead: { floorPct: 90, maxAmountCents: 20000 },
        gmo: { floorPct: 80, maxAmountCents: 100000 },
        president: { floorPct: 0, maxAmountCents: null },
      }),
    ).not.toBeNull();
    // 员工可自批（95%）且留空不封顶，但部门负责人设有限金额 -> 倒挂
    expect(
      validateDiscountPolicy({
        staff: { floorPct: 95, maxAmountCents: null },
        dept_lead: { floorPct: 90, maxAmountCents: 20000 },
        gmo: { floorPct: 80, maxAmountCents: 100000 },
        president: { floorPct: 0, maxAmountCents: null },
      }),
    ).not.toBeNull();
    // 部门负责人不封顶而总经办设有限金额 -> 倒挂
    expect(
      validateDiscountPolicy({
        staff: { floorPct: 100, maxAmountCents: null },
        dept_lead: { floorPct: 90, maxAmountCents: null },
        gmo: { floorPct: 80, maxAmountCents: 50000 },
        president: { floorPct: 0, maxAmountCents: null },
      }),
    ).not.toBeNull();
    // 折扣下限倒挂
    expect(validateDiscountPolicy({ ...okDual, dept_lead: { floorPct: 75, maxAmountCents: 20000 } })).not.toBeNull();
    // 单笔上限倒挂
    expect(validateDiscountPolicy({ ...okDual, dept_lead: { floorPct: 90, maxAmountCents: 100001 } })).not.toBeNull();
    // 非法数值
    expect(validateDiscountPolicy({ ...okDual, dept_lead: { floorPct: 90.5, maxAmountCents: 20000 } })).not.toBeNull();
    expect(validateDiscountPolicy({ ...okDual, dept_lead: { floorPct: -1, maxAmountCents: 20000 } })).not.toBeNull();
    expect(validateDiscountPolicy({ ...okDual, dept_lead: { floorPct: 101, maxAmountCents: 20000 } })).not.toBeNull();
    expect(validateDiscountPolicy({ ...okDual, dept_lead: { floorPct: 90, maxAmountCents: -1 } })).not.toBeNull();
    expect(validateDiscountPolicy({ ...okDual, dept_lead: { floorPct: 90, maxAmountCents: MAX_COMP_LIMIT_CENTS + 1 } })).not.toBeNull();
    expect(validateDiscountPolicy({ ...okDual, president: { floorPct: 0, maxAmountCents: 100000 as unknown as null } })).not.toBeNull();
  });
});

describe('纯整数双封顶（比例 + 可选金额取较低者，无浮点误差）', () => {
  it('奇数分舍入边界与 BigInt 大额安全', () => {
    // 原价 3333 分，90% 下限最多减 floor(3333 * 10 / 100) = 333 分
    expect(maxManualDiscountCents(3333, { floorPct: 90, maxAmountCents: null })).toBe(333);
    expect(withinDiscountCap({ baseCents: 3333, totalManualDiscountCents: 333, floorPct: 90, maxAmountCents: null })).toBe(true);
    expect(withinDiscountCap({ baseCents: 3333, totalManualDiscountCents: 334, floorPct: 90, maxAmountCents: null })).toBe(false);
    // 原价 10000000000 分（1 亿元），80% 下限最多减 2000000000 分
    const bigBase = 10_000_000_000;
    expect(withinDiscountCap({ baseCents: bigBase, totalManualDiscountCents: 2_000_000_000, floorPct: 80, maxAmountCents: null })).toBe(true);
    expect(withinDiscountCap({ baseCents: bigBase, totalManualDiscountCents: 2_000_000_001, floorPct: 80, maxAmountCents: null })).toBe(false);
  });

  it('双封顶取较低者、0 基数、超原价拦截、100% 与 0% 边界', () => {
    // 比例限制（¥100）< 金额限制（¥200）-> ¥100 生效
    expect(maxManualDiscountCents(100_000, { floorPct: 90, maxAmountCents: 20_000 })).toBe(10_000);
    expect(withinDiscountCap({ baseCents: 100_000, totalManualDiscountCents: 10_000, floorPct: 90, maxAmountCents: 20_000 })).toBe(true);
    expect(withinDiscountCap({ baseCents: 100_000, totalManualDiscountCents: 10_001, floorPct: 90, maxAmountCents: 20_000 })).toBe(false);
    // 金额限制（¥200）< 比例限制（¥500）-> ¥200 生效
    expect(maxManualDiscountCents(500_000, { floorPct: 90, maxAmountCents: 20_000 })).toBe(20_000);
    expect(withinDiscountCap({ baseCents: 500_000, totalManualDiscountCents: 20_000, floorPct: 90, maxAmountCents: 20_000 })).toBe(true);
    expect(withinDiscountCap({ baseCents: 500_000, totalManualDiscountCents: 20_001, floorPct: 90, maxAmountCents: 20_000 })).toBe(false);
    // 0 基数不允许任意正优惠
    expect(maxManualDiscountCents(0, { floorPct: 0, maxAmountCents: null })).toBe(0);
    expect(withinDiscountCap({ baseCents: 0, totalManualDiscountCents: 0, floorPct: 0, maxAmountCents: null })).toBe(true);
    expect(withinDiscountCap({ baseCents: 0, totalManualDiscountCents: 1, floorPct: 0, maxAmountCents: null })).toBe(false);
    // 优惠不能超过原价总额（即便总裁 0% 下限也不允许负数应收）
    expect(withinDiscountCap({ baseCents: 10_000, totalManualDiscountCents: 10_000, floorPct: 0, maxAmountCents: null })).toBe(true);
    expect(withinDiscountCap({ baseCents: 10_000, totalManualDiscountCents: 10_001, floorPct: 0, maxAmountCents: null })).toBe(false);
    // 100% 不可自批
    expect(withinDiscountCap({ baseCents: 100_000, totalManualDiscountCents: 0, floorPct: 100, maxAmountCents: null })).toBe(true);
    expect(withinDiscountCap({ baseCents: 100_000, totalManualDiscountCents: 1, floorPct: 100, maxAmountCents: null })).toBe(false);
  });

  it('可授权层级列表、统一池剔除可同享基数、历史层级兼容与文案汇总', () => {
    const policy: WcpDiscountPolicy = {
      staff: { floorPct: 100, maxAmountCents: null },
      dept_lead: { floorPct: 90, maxAmountCents: 10_000 },
      gmo: { floorPct: 80, maxAmountCents: 50_000 },
      president: { floorPct: 0, maxAmountCents: null },
    };
    expect(eligibleApproverTiers(policy, 100_000, 5_000)).toEqual(['dept_lead', 'gmo', 'president']);
    expect(eligibleApproverTiers(policy, 100_000, 15_000)).toEqual(['gmo', 'president']);
    expect(eligibleApproverTiers(policy, 100_000, 30_000)).toEqual(['president']);
    expect(approverTiersLabel(policy, 100_000, 30_000)).toBe('仅总裁可授权');
    expect(effectiveDiscountRateText(100_000, 10_000)).toBe('折合整单 9 折');
    expect(effectiveDiscountRateText(100_000, 15_000)).toBe('折合整单 8.5 折');
    expect(effectiveDiscountRateText(100_000, 100_000)).toBe('整单免单');
    expect(tierCapLabel(policy.staff)).toBe('不可自批');
    expect(tierCapLabel(policy.dept_lead)).toContain('9 折');
    expect(tierCapLabel(policy.dept_lead)).toContain('¥100.00');
    expect(tierCapLabel(policy.president)).toBe('可免单，金额不限');

    const pool: ManualDiscountPool = {
      baseCents: 100_000,
      usedCents: 5_000,
      lineUsedCents: 5_000,
      ticketUsedCents: 0,
      adjustmentUsedCents: 0,
      hasManualDiscount: true,
    };
    expect(poolAfterPerkExclusion(pool, 40_000).baseCents).toBe(60_000);
    expect(poolAfterPerkExclusion(pool, 120_000).baseCents).toBe(0);
    // 剔除 400 元可同享基数后，剩余可人工优惠原价 600 元：减 70 元超过部门负责人 9 折（60 元）
    expect(withinTierCap('dept_lead', policy, poolAfterPerkExclusion(pool, 40_000).baseCents, 7_000)).toBe(false);

    const summary = manualPoolSummaryText({ tier: 'staff', policy, baseCents: 100_000, usedCents: 5_000, nextTotalCents: 15_000 });
    expect(summary).toContain('¥1,000.00');
    expect(summary).toContain('¥150.00');
    expect(summary).toContain('总经办成员');

    // 历史 tier 键兼容 + 最高层级比较
    expect(normalizeStoredDiscountTier('cashier')).toBe('staff');
    expect(normalizeStoredDiscountTier('duty')).toBe('dept_lead');
    expect(normalizeStoredDiscountTier('lead')).toBe('gmo');
    expect(normalizeStoredDiscountTier('owner')).toBe('president');
    expect(normalizeStoredDiscountTier('gmo')).toBe('gmo');
    expect(normalizeStoredDiscountTier('auto')).toBeNull();
    expect(highestWcpTier(['staff', 'dept_lead'])).toBe('dept_lead');
    expect(highestWcpTier(['dept_lead', 'president', 'gmo'])).toBe('president');
    expect(highestWcpTier([])).toBe('staff');
  });
});

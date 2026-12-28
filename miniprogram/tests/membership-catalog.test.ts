import { describe, expect, it } from 'vitest';
import {
  MEMBERSHIP_TIERS,
  RECHARGE_TIERS,
  getTierConfig,
  matchTierByRechargeCents,
  normalizeToFiveTierGrade,
} from '../src/config/membership-catalog';
import { CURRENT_AGREEMENT } from '../src/utils/agreement';

describe('池里宝安店会员统一权益配置与协议', () => {
  it('覆盖 L0 青溪至 L5 归墟共 6 档，储值对比覆盖 L1–L5 共 5 档', () => {
    expect(MEMBERSHIP_TIERS).toHaveLength(6);
    expect(MEMBERSHIP_TIERS.map((t) => `${t.code} ${t.name}`)).toEqual([
      'L0 青溪',
      'L1 云润',
      'L2 观澜',
      'L3 望岳',
      'L4 山海',
      'L5 归墟',
    ]);
    expect(RECHARGE_TIERS).toHaveLength(5);
    expect(getTierConfig(1).hasStages).toBe(false);
    expect(getTierConfig(2).hasStages).toBe(true);
    expect(getTierConfig(5).benefits.some((b) => b.name.includes('巴厘岛') && b.stage === '尊阶可享')).toBe(true);
  });

  it('赠金注明单笔实充且单笔实充金额匹配正确档位', () => {
    for (const tier of RECHARGE_TIERS) {
      expect(tier.bonusNote).toContain('单笔实充');
      expect(tier.benefits.some((b) => b.name.includes('客服') || b.name.includes('管家'))).toBe(true);
    }
    expect(matchTierByRechargeCents(4999_00)).toBeNull();
    expect(matchTierByRechargeCents(5000_00)?.code).toBe('L1');
    expect(matchTierByRechargeCents(15000_00)?.code).toBe('L2');
    expect(matchTierByRechargeCents(150000_00)?.code).toBe('L5');
  });

  it('后端 7 档编号可平滑映射到 L0–L5 体系', () => {
    expect(normalizeToFiveTierGrade(0, '青溪')).toBe(0);
    expect(normalizeToFiveTierGrade(1, '云涧')).toBe(1);
    expect(normalizeToFiveTierGrade(3, '观澜')).toBe(2);
    expect(normalizeToFiveTierGrade(6, '归墟')).toBe(5);
  });

  it('《会员储值服务协议》包含完整法务条款框架与版本号', () => {
    expect(CURRENT_AGREEMENT.version).toBeTruthy();
    expect(CURRENT_AGREEMENT.clauses.length).toBeGreaterThanOrEqual(7);
  });
});

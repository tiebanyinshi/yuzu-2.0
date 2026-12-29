import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MEMBERSHIP_RULES, rechargeOutcome } from '../../src/shared/membership';
import type { MpMembershipRules } from '../../src/shared/mp';
import {
  DEFAULT_SERVER_MEMBERSHIP_RULES,
  MEMBERSHIP_TIERS,
  RECHARGE_TIERS,
  buildMembershipTiers,
  getTierConfig,
  matchTierByRechargeCents,
} from '../src/config/membership-catalog';
import { CURRENT_AGREEMENT } from '../src/utils/agreement';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('门店会员体系规则对齐后端（防硬编码虚标赠金）', () => {
  it('默认兜底规则与后端 DEFAULT_MEMBERSHIP_RULES（L0–L6）完全一致，L1 ¥5,000 赠金为 0%', () => {
    expect(MEMBERSHIP_TIERS).toHaveLength(DEFAULT_MEMBERSHIP_RULES.grades.length);
    for (let g = 0; g < DEFAULT_MEMBERSHIP_RULES.grades.length; g++) {
      const serverGrade = DEFAULT_MEMBERSHIP_RULES.grades[g]!;
      const catalogTier = MEMBERSHIP_TIERS[g]!;
      expect(catalogTier.grade).toBe(g);
      expect(catalogTier.code).toBe(`L${g}`);
      expect(catalogTier.name).toBe(serverGrade.name);
      expect(catalogTier.thresholdCents).toBe(serverGrade.thresholdCents);
      expect(catalogTier.bonusBp).toBe(serverGrade.bonusBp);
    }

    // 关键回归：与后端 rechargeOutcome(DEFAULT_MEMBERSHIP_RULES, 0, 0, 500000) 严格一致（L1 云涧 ¥5,000 赠金为 0）
    const backendL1 = rechargeOutcome(DEFAULT_MEMBERSHIP_RULES, 0, 0, 500000);
    expect(backendL1.bonusCents).toBe(0);
    const l1 = getTierConfig(1);
    expect(l1.name).toBe('云涧');
    expect(l1.bonusBp).toBe(0);
    expect(l1.bonusCents).toBe(0);
    expect(l1.bonusText).toBe('本档无充值赠金');
    expect(l1.bonusText).not.toContain('250');
    expect(l1.bonusText).not.toContain('5%');

    expect(RECHARGE_TIERS).toHaveLength(6);
    expect(matchTierByRechargeCents(499900)).toBeNull();
    expect(matchTierByRechargeCents(500000)?.code).toBe('L1');
    expect(matchTierByRechargeCents(1000000)?.code).toBe('L2');
    expect(matchTierByRechargeCents(30000000)?.code).toBe('L6');
  });

  it('对比页动态读取 /v1/membership-rules，门店改了门槛或赠金比例后展示立即同步', async () => {
    const customRules: MpMembershipRules = {
      ...DEFAULT_SERVER_MEMBERSHIP_RULES,
      cycleDays: 180,
      grades: DEFAULT_SERVER_MEMBERSHIP_RULES.grades.map((g) =>
        g.grade === 1 ? { ...g, name: '新云涧', thresholdCents: 600000, bonusBp: 300, enjoySpendCents: 180000, honorSpendCents: 360000 } : g,
      ),
    };
    const built = buildMembershipTiers(customRules);
    expect(built[1]?.name).toBe('新云涧');
    expect(built[1]?.bonusText).toContain('3%');
    expect(built[1]?.thresholdText).toContain('180 天');

    let opts: (Record<string, unknown> & { data: Record<string, unknown> }) | null = null;
    vi.stubGlobal('Page', (o: Record<string, unknown> & { data: Record<string, unknown> }) => (opts = o));
    vi.stubGlobal('wx', {
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: '0.6.2', appId: 'wx0' } }),
      getStorageSync: () => '',
      setStorageSync: () => undefined,
      request: (o: { url: string; success: (r: unknown) => void; fail: (e: unknown) => void }) => {
        if (o.url.endsWith('/v1/membership-rules')) {
          setTimeout(() => o.success({ statusCode: 200, data: customRules, header: { 'x-cache': 'miss' } }), 0);
        } else {
          setTimeout(() => o.fail({ errMsg: 'request:fail' }), 0);
        }
      },
    });
    vi.resetModules();
    await import('../src/pages/tier-compare/index');
    const o = opts!;
    const page: Record<string, unknown> & { data: Record<string, unknown> } = { ...o, data: JSON.parse(JSON.stringify(o.data)) };
    page.setData = (d: Record<string, unknown>, cb?: () => void) => {
      Object.assign(page.data, d);
      if (cb) cb();
    };
    for (const k of Object.keys(o)) if (typeof o[k] === 'function') page[k] = (o[k] as (...a: unknown[]) => unknown).bind(page);

    (page.onLoad as (q: Record<string, string>) => void)({});
    await new Promise((r) => setTimeout(r, 20));
    const tiers = page.data.tiers as { code: string; name: string; bonusBp: number; thresholdCents: number }[];
    expect(page.data.cycleDays).toBe(180);
    expect(tiers[0]).toMatchObject({ code: 'L1', name: '新云涧', thresholdCents: 600000, bonusBp: 300 });
  });

  it('《会员储值服务协议》包含完整条款框架且不再写死单笔实充口径冲突文案', () => {
    expect(CURRENT_AGREEMENT.version).toBeTruthy();
    expect(CURRENT_AGREEMENT.clauses.length).toBeGreaterThanOrEqual(7);
    expect(CURRENT_AGREEMENT.clauses[1]?.body).not.toContain('累计升档不补赠');
  });
});

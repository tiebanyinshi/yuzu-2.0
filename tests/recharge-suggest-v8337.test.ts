// 8.3.37 I13 结账页现场办卡与最低充值推荐、D3「当天充值按什么算」（docs/CASHIER_V8326.md 第 27 节）
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_MEMBERSHIP_RULES } from '@shared/membership';
import { currentUsable, minRechargeFor, recommendPlan, tryRecharge, type RechargeContext } from '@shared/spend-quota';
import { api, consumeBody, createMember, rechargeBody, setup, type TestContext } from './helpers';

const yuan = (n: number) => n * 100;
/** 新会员（L0、首充），充值当日用储值不超过 50%，按实收加赠金算（默认） */
const base = (over: Partial<RechargeContext> = {}): RechargeContext => ({
  rules: DEFAULT_MEMBERSHIP_RULES,
  grade: 0,
  rollingCents: 0,
  first: true,
  dueCents: yuan(6_000),
  rule: { pct: 50, base: 'paid_plus_bonus' },
  quota: null,
  balance: 0,
  ...over,
});

describe('最低充值推荐（纯函数，与服务端的额度同一个算法）', () => {
  it('试算：赠金按充值后所在档；今天能用的按基数 × 比例，实收加赠金的比只算实收的多', () => {
    // 充 1 万：升到潭影（5%）赠 500；能用 (10,000 + 500) × 50% = 5,250，付 6,000 还差 750
    expect(tryRecharge(base(), yuan(10_000))).toMatchObject({ bonus: yuan(500), bonusBp: 500, gradeAfter: 2, usable: yuan(5_250), shortfall: yuan(750) });
    expect(tryRecharge(base({ rule: { pct: 50, base: 'paid_only' } }), yuan(10_000))).toMatchObject({ usable: yuan(5_000), shortfall: yuan(1_000) });
    // 不限比例：充完的余额都能用
    expect(tryRecharge(base({ rule: { pct: null, base: 'paid_plus_bonus' } }), yuan(10_000)).usable).toBe(yuan(10_500));
  });

  it('至少充多少：充完刚好够付的最小金额（到分）；少一分就不够', () => {
    const c = base();
    const min = minRechargeFor(c, yuan(100_000))!;
    // (p + 5%) × 50% ≥ 6,000 → p ≥ 11,428.58
    expect(min).toBe(1_142_858);
    expect(tryRecharge(c, min).shortfall).toBe(0);
    expect(tryRecharge(c, min - 1).shortfall).toBeGreaterThan(0);
    // 只算实收：要 12,000
    expect(minRechargeFor(base({ rule: { pct: 50, base: 'paid_only' } }), yuan(100_000))).toBe(yuan(12_000));
    // 不限比例：充 6,000（云涧不送）就够
    expect(minRechargeFor(base({ rule: { pct: null, base: 'paid_plus_bonus' } }), yuan(100_000))).toBe(yuan(6_000));
  });

  it('一分边界（测试会话 8.3.37 验收的走查，8.3.40 补）：5% 只算实收，付 499 至少充 9,980；少充 1 分正好差 1 分', () => {
    const c = base({ dueCents: yuan(499), rule: { pct: 5, base: 'paid_only' } });
    const min = minRechargeFor(c, yuan(100_000))!;
    expect(min).toBe(yuan(9_980));
    expect(tryRecharge(c, min).shortfall).toBe(0);
    expect(tryRecharge(c, min - 1).shortfall).toBe(1);
  });

  it('不低于首充 / 续充最低；已经够付的为 0；充到上限也不够的为 null', () => {
    // 付 100：充 5,000（首充最低）就够
    expect(minRechargeFor(base({ dueCents: yuan(100) }), yuan(100_000))).toBe(yuan(5_000));
    // 卡里原来有 1,000、今天没充过：不充值就能付 500
    expect(minRechargeFor(base({ dueCents: yuan(500), balance: yuan(1_000), first: false }), yuan(100_000))).toBe(0);
    // 单笔上限 1 万：不够付 6,000
    expect(minRechargeFor(base(), yuan(10_000))).toBeNull();
  });

  it('今天已经充过值：按当天第一笔之前的余额、当天已充、已用算', () => {
    // 原来 1,000，今天充了 1 万（含赠金算 10,500）、用了 5,000：额度 1,000 + 5,250 − 5,000 = 1,250
    const quota = { priorBalance: yuan(1_000), recharged: yuan(10_500), spent: yuan(5_000) };
    const c = base({ quota, balance: yuan(6_500), first: false, grade: 2, rollingCents: yuan(10_000), dueCents: yuan(2_000) });
    expect(currentUsable(c)).toBe(yuan(1_250));
    // 再充 p（潭影 5%）：1,250 + 1.05p × 50% ≥ 2,000 → p ≥ 1,428.58；但续充最低 5,000
    expect(minRechargeFor(c, yuan(100_000))).toBe(yuan(5_000));
  });

  it('推荐套餐：不低于最低充值、充完够付的最便宜那个；都不够为 null', () => {
    const plans = [
      { id: 1, name: '百元', payAmount: yuan(100) },
      { id: 2, name: '五千', payAmount: yuan(5_000) },
      { id: 3, name: '一万', payAmount: yuan(10_000) },
      { id: 4, name: '两万', payAmount: yuan(20_000) },
      { id: 5, name: '三万', payAmount: yuan(30_000) },
    ];
    expect(recommendPlan(base(), plans)?.id).toBe(4);
    expect(recommendPlan(base({ dueCents: yuan(100) }), plans)?.id).toBe(2);
    expect(recommendPlan(base({ dueCents: yuan(50_000) }), plans)).toBeNull();
    // 套餐不按价钱排（后台排序随店主调）：乱序也挑够付的最便宜那个（测试会话 8.3.37 验收：12,000、9,900、10,000 选中 10,000）
    const shuffled = [
      { id: 12, name: '一万二', payAmount: yuan(12_000) },
      { id: 99, name: '九千九', payAmount: yuan(9_900) },
      { id: 10, name: '一万', payAmount: yuan(10_000) },
    ];
    expect(recommendPlan(base({ dueCents: yuan(499), rule: { pct: 5, base: 'paid_only' } }), shuffled)?.id).toBe(10);
    expect(recommendPlan(base({ dueCents: yuan(499), rule: { pct: 5, base: 'paid_only' } }), [...shuffled].reverse())?.id).toBe(10);
  });
});

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
}, 60_000);
afterAll(async () => ctx.close());

describe('当天充值按什么算（D3，服务端硬控）', () => {
  it('默认实收加赠金：充 1 万赠 500，按 50% 当天能用 5,250；改成只算实收是 5,000；只收两种', async () => {
    const settings = (await api(ctx.app, ctx.owner, 'GET', '/api/settings')).body as { rechargeSpendBase: string };
    expect(settings.rechargeSpendBase).toBe('paid_plus_bonus');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { rechargeSpendPct: 50 })).status).toBe(200);
    try {
      const m = await createMember(ctx, '基数会员', '13900183701');
      const r = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, yuan(10_000), yuan(500)));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const quota = async () => (await api(ctx.app, ctx.clerk, 'GET', `/api/members/${m.id}`)).body.spendQuota;
      expect(await quota()).toMatchObject({ base: 'paid_plus_bonus', recharged: yuan(10_500), priorBalance: 0, pct: 50, cap: yuan(5_250), remaining: yuan(5_250) });
      const over = await api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, yuan(5_250) + 1));
      expect(over.body.error.code).toBe('RECHARGE_SPEND_CAP');
      expect(over.body.error.message).toContain('今日充值（含赠金） ¥10,500.00');

      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { rechargeSpendBase: 'bonus_only' })).status).toBe(400);
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { rechargeSpendBase: 'paid_only' })).status).toBe(200);
      expect(await quota()).toMatchObject({ base: 'paid_only', recharged: yuan(10_000), cap: yuan(5_000) });
      expect((await api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, yuan(5_000) + 1))).body.error.code).toBe('RECHARGE_SPEND_CAP');
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/consumptions', consumeBody(m.id, yuan(5_000)))).status).toBe(200);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { rechargeSpendPct: null, rechargeSpendBase: 'paid_plus_bonus' });
    }
  });
});

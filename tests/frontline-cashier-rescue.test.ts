// 收银台抢救（店主 2026-12-05，docs/CASHIER_RESCUE.md 第 3.2 节）里的纯逻辑：
// 风险手牌的「挂账多」跟后台「客人规则」的高风险挂账金额走（原来写死 ¥2,000），0 = 不按金额。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { BoardTag } from '../src/shared/frontdesk';
import { DEFAULT_GUEST_RULES } from '../src/shared/frontdesk-v8223';
import { riskOf } from '../src/client/features/frontline/cashierDeskModel';
import { creditedOf, overPaidNotice, seedPresets } from '../src/client/features/frontline/cashierDeskPay';
import type { TagDeposit } from '../src/shared/tag-deposit';

const now = Date.parse('2026-12-05T12:00:00+08:00');
const tag = (amountCents: number) =>
  ({
    code: 'A8060',
    visit: { checkedInAt: '2026-12-05T10:00:00+08:00', amountCents, awayLocked: false, awayLockUntil: null, awaySince: null, openTodos: 0 },
  }) as unknown as BoardTag;

describe('riskOf：「挂账多」的门槛读后台客人规则', () => {
  it('没传门槛时按默认规则（¥2,000）', () => {
    expect(DEFAULT_GUEST_RULES.risk.amountCents).toBe(200_000);
    expect(riskOf(tag(199_999), now)).toEqual([]);
    expect(riskOf(tag(200_000), now)).toEqual(['挂账多']);
  });

  it('后台改成 ¥500：挂 ¥500 就算挂账多，¥499.99 不算', () => {
    expect(riskOf(tag(50_000), now, 50_000)).toEqual(['挂账多']);
    expect(riskOf(tag(49_999), now, 50_000)).toEqual([]);
  });

  it('后台设 0（不按金额）：挂多少都不算', () => {
    expect(riskOf(tag(10_000_000), now, 0)).toEqual([]);
  });
});

describe('seedPresets：押金自动抵扣不超过扣掉会员折扣、次卡以后的应收（排查 2026-12-05 P1）', () => {
  const dep = (amount: number, method: 'cash' | 'wallet' = 'cash') => ({ id: 1, depositNo: 'D1', method, amount }) as unknown as TagDeposit;

  it('会员折扣 ¥10、押着 ¥100 现金预付、折前应收 ¥100：押金只带 ¥90（原来带满 ¥100，加上折扣多收 ¥10、回车结不了）', () => {
    const rows = seedPresets({ deposits: [dep(10_000)] }, 10_000, null, null, [], creditedOf({ amount: 1_000 }, null));
    expect(rows.map(([m, a]) => [m, a])).toEqual([['cash', 9_000]]);
  });

  it('次卡抵 ¥30 时同样扣掉；没选次卡的用法（payments 为空）不扣', () => {
    expect(creditedOf(null, { amount: 3_000, payments: [{}] })).toBe(3_000);
    expect(creditedOf(null, { amount: 3_000, payments: [] })).toBe(0);
    expect(seedPresets({ deposits: [dep(10_000)] }, 10_000, null, null, [], 3_000).map(([, a]) => a)).toEqual([7_000]);
  });

  it('没有自动带上的优惠时照旧：押金按应收带，储值押金不自动抵', () => {
    expect(seedPresets({ deposits: [dep(4_000), dep(20_000)] }, 10_000, null, null, []).map(([, a]) => a)).toEqual([4_000, 6_000]);
    expect(seedPresets({ deposits: [dep(10_000, 'wallet')] }, 10_000, null, null, [])).toEqual([]);
  });
});

describe('overPaidNotice：非现金多收时回车写明原因', () => {
  it('还差为负数才提示，金额写多收了多少', () => {
    expect(overPaidNotice(-1_000)).toMatchObject({ tone: 'error', title: '多收了 ¥10.00' });
    expect(overPaidNotice(0)).toBeNull();
    expect(overPaidNotice(500)).toBeNull();
    expect(overPaidNotice(null)).toBeNull();
  });
});

// 收银台抢救（店主 2026-12-05，docs/CASHIER_RESCUE.md 第 3.2 节）里的纯逻辑：
// 风险手牌的「挂账多」跟后台「客人规则」的高风险挂账金额走（原来写死 ¥2,000），0 = 不按金额。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { BoardTag } from '../src/shared/frontdesk';
import { DEFAULT_GUEST_RULES } from '../src/shared/frontdesk-v8223';
import { riskOf } from '../src/client/features/frontline/cashierDeskModel';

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

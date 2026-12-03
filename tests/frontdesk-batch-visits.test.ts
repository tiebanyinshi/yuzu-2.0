// 8.3.26 收银台中栏连续账单（I22）与会员条（I14）：GET /api/frontdesk/visits/batch（docs/CASHIER_V8326.md 第 3 节）。
//   · 一次取同组几张手牌的详情，按传入的顺序、去重，最多 30 张；默认不带历史记录（includeHistory=1 才带）；
//   · 要「查看在店手牌」权限（与单张 GET /api/frontdesk/visits/:id 相同），没登录 401、没权限 403；
//   · 会员手牌带 memberAvailable：本金、赠金、总可用（与会员详情的余额一致）、当天储值额度与这次最多能扣的（cap）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VisitBatchItem } from '../src/shared/frontdesk';
import { createStaff } from '../src/server/modules/staff';
import { api, balanceOf, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;

const enter = async (guests: { memberId?: number }[]) => {
  const list = guests.map((g) => {
    tagNo += 1;
    return { tagCode: `Q${String(tagNo).padStart(3, '0')}`, zone: 'male' as const, ...(g.memberId ? { memberId: g.memberId } : {}) };
  });
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: list });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits as { id: number; tagCode: string }[];
};
const batch = (who: string | null, q: string) => api<VisitBatchItem[]>(ctx.app, who, 'GET', `/api/frontdesk/visits/batch?${q}`);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => {
  await ctx?.close();
});

describe('批量取手牌详情', () => {
  it('按传入顺序、去重；默认不带历史，includeHistory=1 才带', async () => {
    const [a, b, c] = await enter([{}, {}, {}]);
    const r = await batch(ctx.clerk, `ids=${c!.id},${a!.id},${c!.id},${b!.id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.map((x) => x.tag.code)).toEqual([c!.tagCode, a!.tagCode, b!.tagCode]);
    expect(r.body.every((x) => x.history.length === 0 && x.memberAvailable === null)).toBe(true);
    const one = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${a!.id}`)).body;
    const withHistory = await batch(ctx.clerk, `ids=${a!.id}&includeHistory=1`);
    expect(withHistory.body[0]!.history.length).toBe(one.history.length);
    const { memberAvailable: _m, serverTime: _t, ...rest } = withHistory.body[0]!;
    expect(rest).toEqual({ ...one, serverTime: undefined });
  });

  it('参数不对 400：空、非数字、超过 30 张', async () => {
    expect((await batch(ctx.clerk, 'ids=')).status).toBe(400);
    expect((await batch(ctx.clerk, 'ids=abc')).status).toBe(400);
    const many = Array.from({ length: 31 }, (_, i) => i + 1).join(',');
    expect((await batch(ctx.clerk, `ids=${many}`)).status).toBe(400);
  });

  it('没登录 401；没有「查看在店手牌」权限 403', async () => {
    const [a] = await enter([{}]);
    expect((await batch(null, `ids=${a!.id}`)).status).toBe(401);
    await createStaff(ctx.sql, { username: 'qdesigner', displayName: '设计甲', role: 'designer', password: PASSWORD, mustChangePassword: false });
    const designer = await login(ctx.app, 'qdesigner');
    expect((await batch(designer, `ids=${a!.id}`)).status).toBe(403);
  });

  it('会员手牌带可用储值：与会员详情的余额一致，cap 不超过总可用', async () => {
    const m = await createMember(ctx, '批量会员');
    const rc = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 30000));
    expect(rc.status, JSON.stringify(rc.body)).toBe(200);
    const [g, v] = await enter([{}, { memberId: m.id }]);
    const r = await batch(ctx.clerk, `ids=${g!.id},${v!.id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body[0]!.memberAvailable).toBeNull();
    const a = r.body[1]!.memberAvailable!;
    const bal = await balanceOf(ctx, m.id);
    expect({ principal: a.principal, bonus: a.bonus, total: a.total }).toEqual({ principal: bal.principal, bonus: bal.bonus, total: bal.principal + bal.bonus });
    expect(a.cap).toBeLessThanOrEqual(a.total);
    // 当天充过值：有储值额度时 cap 按额度封顶
    if (a.spendQuota) expect(a.cap).toBe(Math.min(a.total, a.spendQuota.remaining));
    else expect(a.cap).toBe(a.total);
  });
});

// 日结在有人记账时读取：所有汇总必须来自同一时刻的数据快照，不能出现假差异。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shiftDate } from '../src/shared/labels';
import { api, consumeBody, createMember, rechargeBody, setup, type TestContext, withOwnerInStore } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

describe('日结快照一致性', () => {
  it('相同空账也不能跨日、跨店确认，两个确认只接受一次，快照和审计都归本店', async () => {
    const today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const day = shiftDate(today, -7);
    const url = `/api/settlements/${day}`;
    const read = async () => (await api(ctx.app, ctx.owner, 'GET', url)).body;
    const close = (version: string) => api(ctx.app, ctx.owner, 'POST', url + '/close', { version, note: '已核对' });
    const first = (await read()).review;
    expect(first).toMatchObject({ storeId: 1, unshifted: { count: 0, total: 0 } });
    expect(first.version).toMatch(/^[a-f0-9]{64}$/);
    expect((await read()).review.version).toBe(first.version);
    expect((await close('')).status).toBe(400);
    const other = await api(ctx.app, ctx.owner, 'POST', `/api/settlements/${shiftDate(day, -1)}/close`, { version: first.version });
    expect(other.body.error.code).toBe('SETTLEMENT_CHANGED');
    const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'SC', name: '核对分店', entityId: 1 });
    await withOwnerInStore(ctx, store.body.id, async () => {
      expect((await close(first.version)).body.error.code).toBe('SETTLEMENT_CHANGED');
      const { review } = await read();
      expect(review.storeId).toBe(store.body.id);
      const results = await Promise.all([close(review.version), close(review.version)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const result = results.find((r) => r.status === 200)!.body;
      expect(result.closed).toMatchObject({ revision: 1, changedSinceClose: false });
      expect(result.review.version).not.toBe(review.version);
      expect(result.review).toEqual((await read()).review);
      expect((await close(review.version)).body.error.code).toBe('SETTLEMENT_CHANGED');
    });
    expect((await read()).closed).toBeNull();
    expect(await ctx.sql`SELECT store_id, revision FROM daily_settlements WHERE business_date = ${day}`).toEqual([{ storeId: store.body.id, revision: 1 }]);
    expect(await ctx.sql`SELECT store_id FROM audit_logs WHERE action = 'settlement_closed' AND business_date = ${day}`).toEqual([{ storeId: store.body.id }]);
  });

  it('汇总金额或余额核对变化时拒绝旧版本，不覆盖原日结或追加确认审计', async () => {
    const day = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const url = `/api/settlements/${day}`;
    const read = async () => (await api(ctx.app, ctx.owner, 'GET', url)).body;
    const close = (version: string) => api(ctx.app, ctx.owner, 'POST', url + '/close', { version, note: '不应覆盖' });
    const member = await createMember(ctx, '日结核对会员', '19900006006');
    const old = await api(ctx.app, ctx.owner, 'POST', url + '/close', { note: '原日结' });
    expect(old.status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(member.id, 1000))).status).toBe(200);
    expect((await close(old.body.review.version)).body.error.code).toBe('SETTLEMENT_CHANGED');
    const current = await read();
    // 只在合成库短暂制造核对差异，保持日结金额、次数不变。
    await ctx.sql`UPDATE members SET principal_balance = principal_balance + 1 WHERE id = ${member.id}`;
    try {
      const mismatch = await read();
      expect(mismatch.recharge).toEqual(current.recharge);
      expect(mismatch.checks).toContainEqual(expect.objectContaining({ key: 'members_vs_ledger', ok: false }));
      expect((await close(current.review.version)).body.error.code).toBe('SETTLEMENT_CHANGED');
    } finally {
      await ctx.sql`UPDATE members SET principal_balance = principal_balance - 1 WHERE id = ${member.id}`;
    }
    expect((await read()).closed).toMatchObject({ revision: 1, note: '原日结', changedSinceClose: true });
    expect(await ctx.sql`SELECT count(*) AS n FROM audit_logs WHERE action = 'settlement_closed' AND business_date = ${day}`).toEqual([{ n: 1 }]);
    expect((await close(current.review.version)).body.closed).toMatchObject({ revision: 2, changedSinceClose: false });
  });

  it('连续充值 / 消费的同时反复查询日结，每次核对都一致', async () => {
    const members = [];
    for (let i = 0; i < 4; i++) {
      const m = await createMember(ctx, `快照会员${i}`, `1990000600${i}`);
      await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 100000));
      members.push(m);
    }
    const me = await api(ctx.app, ctx.owner, 'GET', '/api/auth/me');
    const today = me.body.today as string;
    const methods = ['wechat', 'alipay', 'cash', 'bank_card'];

    let writing = true;
    const writer = (async () => {
      for (let i = 0; i < 60; i++) {
        const m = members[i % members.length]!;
        const res =
          i % 3 === 2
            ? await api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', consumeBody(m.id, 100 + i))
            : await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 100 + i, 0, { paymentMethod: methods[i % 4] }));
        expect(res.status).toBe(200);
      }
      writing = false;
    })();

    const problems: string[] = [];
    let reads = 0;
    const readLoop = async () => {
      while (writing) {
        const s = await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`);
        reads++;
        for (const c of s.body.checks as { ok: boolean; label: string; detail: string }[]) {
          if (!c.ok) problems.push(`${c.label}：${c.detail}`);
        }
        const byMethod = (s.body.recharge.byMethod as { amount: number; count: number }[]).reduce((acc, m) => ({ amount: acc.amount + m.amount, count: acc.count + m.count }), { amount: 0, count: 0 });
        if (byMethod.amount !== s.body.recharge.paid || byMethod.count !== s.body.recharge.count) {
          problems.push(`渠道分项 ${byMethod.amount}/${byMethod.count} ≠ 实收 ${s.body.recharge.paid}/${s.body.recharge.count}`);
        }
      }
    };

    // 营业中确认日结：保存的快照本身必须自洽（渠道分项 = 实收，单据推算 = 流水净变动）
    let closes = 0;
    const closeLoop = async () => {
      while (writing) {
        const res = await api(ctx.app, ctx.owner, 'POST', `/api/settlements/${today}/close`, { note: '营业中确认' });
        expect(res.status).toBe(200);
        closes++;
        const [row] = await ctx.sql<{ snapshot: any }[]>`SELECT snapshot FROM daily_settlements WHERE business_date = ${today}`;
        const t = row!.snapshot;
        const methodSum = t.recharge.byMethod.reduce((a: number, m: { amount: number }) => a + m.amount, 0);
        if (methodSum !== t.recharge.paid) problems.push(`日结快照渠道分项 ${methodSum} ≠ 实收 ${t.recharge.paid}`);
        const principal = t.recharge.paid - t.consume.principal + t.reversal.principal;
        if (principal !== t.net.principal) problems.push(`日结快照单据推算 ${principal} ≠ 流水 ${t.net.principal}`);
      }
    };

    await Promise.all([writer, readLoop(), readLoop(), closeLoop()]);
    expect(reads).toBeGreaterThan(5);
    expect(closes).toBeGreaterThan(2);
    expect(problems).toEqual([]);
  });
});

// 收银台改版第 3 批 ③b-1（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 6 节）：
//   · CX72 交班盲点默认开：没存这一项的库直接是开的；收银员没提交实点交不了班、看不到应有现金（迁移 930 见 tests/upgrade-shift-blind.test.ts）；
//   · CX75 收银台新建协议单位必须填挂账额度（服务端也拦），ERP 照旧可以不限；新建的协议单位进每天的敏感操作日报（不算金额，写额度与在哪建的）。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SensitiveOpsReport } from '../src/shared/sensitive-ops';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;

beforeAll(async () => {
  ctx = await setup();
  // setup 给旧用例关上了交班盲点（tests/helpers.ts）；这里看程序的默认，去掉这一项
  await ctx.sql`UPDATE settings SET value = value - 'shiftBlind' WHERE key = 'frontdesk_rules'`;
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
}, 60_000);
afterAll(async () => ctx?.close());

describe('交班盲点默认开（CX72）', () => {
  it('没存过前台规则：规则里是开的；收银员没提交实点不能交班、交班表里看不到应有现金；提交以后照常', async () => {
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.shiftBlind).toBe(true);
    const opened = await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 20000 });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const id = opened.body.id as number;
    // 当班的人看不到应有现金（备用金是自己填的，照常显示）
    const seen = (await api(ctx.app, ctx.clerk, 'GET', `/api/shifts/${id}`)).body;
    expect(seen).toMatchObject({ blind: true, expectedCash: null, summary: { cash: { opening: 20000, expected: 0 } } });
    const probe = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${id}/close`, { countedCash: 20000, expectedCash: 20000 });
    expect(probe.status).toBe(409);
    expect(probe.body.error.code).toBe('BLIND_COUNT_REQUIRED');
    // 当天的收款合计也不给
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/settlements/${today}`)).body.error?.code).toBe('SHIFT_BLIND');
    const counted = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${id}/blind-count`, { countedCash: 20000 });
    expect(counted.status, JSON.stringify(counted.body)).toBe(200);
    expect(counted.body.summary.cash.expected).toBe(20000);
    const closed = await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${id}/close`, { countedCash: 20000, expectedCash: 20000 });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.status).toBe('closed');
  });
});

describe('收银台新建协议单位（CX75）', () => {
  it('收银台新建的要填挂账额度，ERP 建的照旧可以不限；新建的都进日报，写额度与在哪建的、不算金额', async () => {
    const noLimit = await api(ctx.app, ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'CX75A', name: '收银台没填额度', from: 'checkout' });
    expect(noLimit.status).toBe(400);
    expect(JSON.stringify(noLimit.body)).toContain('挂账额度');
    const desk = await api(ctx.app, ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'CX75B', name: '收银台建的单位', creditLimitCents: 500_000, from: 'checkout' });
    expect(desk.status, JSON.stringify(desk.body)).toBe(201);
    const erp = await api(ctx.app, ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'CX75C', name: 'ERP 建的单位' });
    expect(erp.status, JSON.stringify(erp.body)).toBe(201);
    expect(erp.body.find((a: { code: string }) => a.code === 'CX75C').creditLimitCents).toBeNull();
    // 改的不算新建
    const c = erp.body.find((a: { code: string }) => a.code === 'CX75C');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/erp/receivables/accounts/${c.id}`, { ...c, creditLimitCents: 100_000, expectedVersion: c.version })).status).toBe(200);

    const report = (await api<SensitiveOpsReport>(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`)).body;
    const group = report.groups.find((g) => g.kind === 'ar_unit_new');
    expect(group).toMatchObject({ label: '新建协议单位', count: 2, amount: 0 });
    expect(group!.items.map((i) => i.docNo)).toEqual(['CX75B', 'CX75C']);
    expect(group!.items[0]!.description).toContain('挂账额度 ¥5,000.00');
    expect(group!.items[0]!.description).toContain('收银台结账时建');
    expect(group!.items[1]!.description).toContain('挂账额度 不限');
    expect(group!.items[1]!.description).toContain('ERP 建');
    expect(group!.items.every((i) => i.amount === null && i.staffName === '测试店主')).toBe(true);
  });

  // 重点观察：新建协议单位的档案与审计分两次写；到期 2027-03-09；来源 Issue #332 cx75-split-account-and-audit-write
  it('建档与审计在同一个事务里（基线 #332）：审计写不进去时档案也不留，日报不会漏一个没审计的单位', async () => {
    // 让这一个编码的审计写失败（测试库里临时加触发器，结束时删掉）
    await ctx.sql.unsafe(`
      CREATE OR REPLACE FUNCTION test_fail_ar_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action = 'ar_unit' AND NEW.detail->>'code' = 'CX75X' THEN RAISE EXCEPTION 'audit down'; END IF; RETURN NEW; END $$`);
    await ctx.sql.unsafe(`CREATE TRIGGER test_fail_ar_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_fail_ar_audit()`);
    try {
      const res = await api(ctx.app, ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'CX75X', name: '审计写不进去的单位', creditLimitCents: 100_000, from: 'checkout' });
      expect(res.status, JSON.stringify(res.body)).not.toBe(201);
      expect(await ctx.sql`SELECT id FROM ar_accounts WHERE code = 'CX75X'`).toHaveLength(0);
    } finally {
      await ctx.sql.unsafe(`DROP TRIGGER IF EXISTS test_fail_ar_audit ON audit_logs`);
      await ctx.sql.unsafe(`DROP FUNCTION IF EXISTS test_fail_ar_audit()`);
    }
    // 审计恢复后同一个编码能建（没有留下半截档案占着编码）
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/erp/receivables/accounts', { code: 'CX75X', name: '审计写不进去的单位', creditLimitCents: 100_000, from: 'checkout' });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });
});

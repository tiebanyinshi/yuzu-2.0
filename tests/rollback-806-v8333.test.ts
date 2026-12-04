// 8.3.33 回滚 806（8.3.30 整单调整）保留授权证据（测试会话在 PR #167 报的 P1）：
//   · 已结账的整单调整退回 8.3.29 后，旧版自检第 ⑧ 项（日结用的同一项）要对得上——同一个人记调整并结账、换人结账两种都要；
//   · 只改已结账那几条的授权（用在哪一笔、申请人），授权人、金额、用途、核销时间都不动；原貌抄进留存表；
//   · 没结账的、撤销了的也抄进留存表，授权不改；再升级回来新版自检照样全过；再回滚一次，留存表照样追加。

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, TEST_DB, type TestContext } from './helpers';
import { UPGRADE_TEST_TIMEOUT } from './upgrade-timeout';

const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
let ctx: TestContext;
let one: Sql;
let tagNo = 0;
let itemId = 0;
let clerk2: string;
let clerk2Id = 0;

const enter = async () => {
  tagNo += 1;
  const tagCode = `R${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.visits[0].id as number;
  const p = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 10000 });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return id;
};
const preview = async (ids: number[]) => (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
/** 记一条整单减免（who 申请授权并记），回调整编号 */
const adjust = async (ids: number[], amount: number, who: string) => {
  const base = (await preview(ids)).totalAmount;
  const g = await api(ctx.app, who, 'POST', '/api/auth/authorize', {
    purpose: 'checkout_discount',
    scope: { visitIds: ids, amount, reason: '服务补偿' },
    mode: 'password',
    username: 'duty',
    password: PASSWORD,
  });
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  const r = await api(ctx.app, who, 'POST', '/api/frontdesk/bill-adjustments', { clientKey: randomUUID(), visitIds: ids, kind: 'bill_waiver', base, amount, grantId: g.body.grantId });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (await preview(ids)).billAdjustments![0]!.id;
};
/** 收银员 clerk 带调整结账 */
const checkout = async (ids: number[], adjustmentId: number, amount: number) => {
  const total = (await preview(ids)).totalAmount;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: total,
    payments: [
      { method: 'discount', amount, adjustmentId },
      { method: 'cash', amount: total - amount },
    ],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 8.3.29 自检第 ⑧ 项（日结同一项）原样的 SQL：只认结账时核销的授权 */
const oldDiscountCheck = async () =>
  (
    await ctx.sql<{ checkoutNo: string }[]>`
    SELECT c.checkout_no FROM checkout_payments p JOIN checkouts c ON c.id = p.checkout_id
    LEFT JOIN auth_grants g ON g.id = p.grant_id
    WHERE p.method = 'discount'
      AND (g.id IS NULL OR g.purpose <> 'checkout_discount' OR g.used_ref IS DISTINCT FROM 'checkout:' || c.client_key
           OR g.approved_by <> p.approved_by OR g.requested_by <> c.operator_id OR (g.scope->>'amount')::bigint <> p.amount
           OR char_length(btrim(p.ref)) < 2)`
  ).map((r) => r.checkoutNo);
const grants = () => ctx.sql<{ id: string; approvedBy: number; scope: unknown; purpose: string; usedAt: string }[]>`
  SELECT id, approved_by, scope, purpose, used_at::text FROM auth_grants WHERE purpose = 'checkout_discount' ORDER BY id`;
const rollback = async () => {
  for (const m of ['807_bill_adjustments_validate', '806_bill_adjustments']) await one.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
};
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  // 回滚脚本自带 BEGIN … COMMIT：postgres.js 只在单连接时放行
  one = createSql(TEST_DB, { max: 1 });
  await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  clerk2Id = await createStaff(ctx.sql, { username: 'clerk2', displayName: '收银二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  clerk2 = await login(ctx.app, 'clerk2');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '回滚果盘', category: '饮品', price: 10000 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '回滚果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => {
  await one?.end({ timeout: 5 });
  await ctx?.close();
});
beforeEach(() => resetLoginThrottle());

describe('回滚 806 保留授权证据', () => {
  it(
    '同人、换人结过账的整单调整退回 8.3.29 后旧版自检对得上；授权人、金额不动，原貌在留存表；再升级、再回滚都照常',
    async () => {
      // 同一个人记、结（clerk）；换人：clerk2 记、clerk 结；再一条撤销的、一条没结账的
      const a = await enter();
      const adjA = await adjust([a], 500, ctx.clerk);
      await checkout([a], adjA, 500);
      const b = await enter();
      const adjB = await adjust([b], 800, clerk2);
      await checkout([b], adjB, 800);
      const c = await enter();
      const adjC = await adjust([c], 300, clerk2);
      expect((await api(ctx.app, clerk2, 'POST', `/api/frontdesk/bill-adjustments/${adjC}/revoke`, { clientKey: randomUUID(), reason: '客人反悔' })).status).toBe(200);
      const d = await enter();
      const adjD = await adjust([d], 200, ctx.clerk);
      await checks();
      // 修之前：旧版第 ⑧ 项两笔都报（测试会话复现的就是这个）
      expect(await oldDiscountCheck()).toHaveLength(2);
      const before = await grants();
      const original = await ctx.sql<{ id: number; requestedBy: number; usedRef: string }[]>`
        SELECT a.id, g.requested_by, g.used_ref FROM visit_bill_adjustments a JOIN auth_grants g ON g.id = a.grant_id ORDER BY a.id`;
      expect(original.find((r) => r.id === adjB)!.requestedBy).toBe(clerk2Id);

      await rollback();
      expect(await oldDiscountCheck()).toEqual([]);
      // 授权人、金额、用途、核销时间都不动；改的只有已结账两条的申请人与用在哪一笔
      expect(await grants()).toEqual(before);
      const [rw] = await ctx.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM auth_grants g JOIN checkout_payments p ON p.grant_id = g.id JOIN checkouts c ON c.id = p.checkout_id
        WHERE g.used_ref = 'checkout:' || c.client_key AND g.requested_by = ${ctx.clerkId}`;
      expect(rw!.n).toBe(2);
      // 留存表：4 条都在，原来的申请人、用在哪一笔照原样；只有已结账的两条标了改过
      const kept = await ctx.sql<{ id: number; status: string; grantRequestedBy: number; grantUsedRef: string; grantRewritten: boolean }[]>`
        SELECT id, status, grant_requested_by, grant_used_ref, grant_rewritten FROM rollback_806_bill_adjustments ORDER BY id`;
      expect(kept.map((k) => [k.id, k.status, k.grantRewritten])).toEqual([
        [adjA, 'applied', true],
        [adjB, 'applied', true],
        [adjC, 'revoked', false],
        [adjD, 'active', false],
      ]);
      expect(kept.map((k) => [k.id, k.grantRequestedBy, k.grantUsedRef])).toEqual(original.map((o) => [o.id, o.requestedBy, o.usedRef]));
      expect(kept.every((k) => k.grantUsedRef.startsWith('adjustment:'))).toBe(true);
      const [gone] = await ctx.sql<{ t: string | null; v: number }[]>`
        SELECT to_regclass('visit_bill_adjustments')::text AS t, (SELECT count(*)::int FROM schema_migrations WHERE version IN ('806_bill_adjustments.sql', '807_bill_adjustments_validate.sql')) AS v`;
      expect(gone).toEqual({ t: null, v: 0 });
      // 授权记录照旧改不了
      await expect(ctx.sql`UPDATE auth_grants SET requested_by = ${clerk2Id} WHERE id = ${before[0]!.id}`).rejects.toThrow(/只能登记一次使用/);

      // 再升级回来：新版自检照样全过；再记一条、结账、再回滚，留存表照样追加
      expect(await migrate(ctx.sql)).toEqual(['806_bill_adjustments.sql', '807_bill_adjustments_validate.sql']);
      await checks();
      const e = await enter();
      const adjE = await adjust([e], 100, clerk2);
      await checkout([e], adjE, 100);
      await rollback();
      expect(await oldDiscountCheck()).toEqual([]);
      const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM rollback_806_bill_adjustments`;
      expect(n!.n).toBe(5);
    },
    UPGRADE_TEST_TIMEOUT,
  );

  it('库里没有整单调整：不建留存表', async () => {
    // 上一条用例已经回滚过：先升级回来（空表），再回滚
    await ctx.sql`DROP TABLE IF EXISTS rollback_806_bill_adjustments`;
    expect(await migrate(ctx.sql)).toEqual(['806_bill_adjustments.sql', '807_bill_adjustments_validate.sql']);
    await rollback();
    const [t] = await ctx.sql<{ t: string | null }[]>`SELECT to_regclass('rollback_806_bill_adjustments')::text AS t`;
    expect(t!.t).toBeNull();
  });
});

// 手填金额拆成几笔扣储值（店主 2027-01-02，JD10；docs/CASHIER_REVAMP.md 第 5 节）。这份拦的是：
//   · 店员一笔手填超过 500 元要当场授权，拆成几笔 500 元以内就绕过去了，日结的「敏感操作汇总」里一点也看不出来。
// 对照（不列）：合计正好 500 元、撤销了的、按项目收的、带授权的、值班经理及以上扣的、两个人各扣一笔的、隔着营业日的、
// 结账与手牌预付用储值的；扣款本身照旧一步不多；原来的分类照旧；没有日结权限的照旧看不到。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { Actor } from '../src/server/lib/context';
import { consume } from '../src/server/modules/wallet';
import { businessDateOf, zonedTime } from '../src/shared/business-date';
import type { CheckoutPreview } from '../src/shared/checkout';
import { MANUAL_CONSUME_SELF_LIMIT_CENTS } from '../src/shared/deduction';
import { shiftDate } from '../src/shared/labels';
import type { SensitiveOpsReport } from '../src/shared/sensitive-ops';
import type { OperationResult, SettlementSummary } from '../src/shared/types';
import { createStaff } from '../src/server/modules/staff';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { addItem, checkinTag, seqTag } from './desk-kit';
import { api, consumeBody, createMember, login, ok, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';
import { test } from './steps';

const KIND = 'manual_consume_split';
let ctx: TestContext;
let today: string;
let duty: string;
let clerk2: string;
let back: string;
let itemId: number;

const member = async (name: string) => {
  const m = await createMember(ctx, name);
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 300_000, 0)));
  return m.id;
};
/** 会员工作台直接扣一笔手填的金额，返回消费单 */
const take = async (memberId: number, amount: number, cookie = ctx.clerk, extra: Record<string, unknown> = {}) =>
  (await ok<Extract<OperationResult, { type: 'consume' }>>(api(ctx.app, cookie, 'POST', '/api/consumptions', consumeBody(memberId, amount, extra)))).consumption;
const report = (date = today) => ok<SensitiveOpsReport>(api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${date}`));
const rowsOf = async (date = today) => (await report(date)).groups.find((g) => (g.kind as string) === KIND)?.items ?? [];
const hhmm = (at: string) => new Intl.DateTimeFormat('en-GB', { timeZone: ctx.config.timezone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(at));

beforeAll(async () => {
  ctx = await setup();
  today = businessDateOf(new Date(), ctx.config.timezone, await pinBusinessDayAwayFromNow(ctx));
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '另一位店员', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  clerk2 = await login(ctx.app, 'clerk2');
  await createStaff(ctx.sql, { username: 'back', displayName: '后勤', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  back = await login(ctx.app, 'back');
  const rules = await ok<{ grades: object[] }>(api(ctx.app, ctx.owner, 'GET', '/api/membership/rules'));
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...rules, firstRechargeMinCents: 100, topUpMinCents: 100, grades: rules.grades.map((g) => ({ ...g, bonusBp: 0 })) }));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'J', from: 1, to: 5, width: 3, zone: 'male' }));
  itemId = await addItem(ctx, { name: '手填对照果盘', category: '饮品', price: 40_000 });
  for (const cookie of [ctx.clerk, clerk2, duty]) await ok(api(ctx.app, cookie, 'POST', '/api/shifts', { openingCash: 0 }));
}, 60_000);
afterAll(async () => ctx?.close());

test('手填扣储值：不该列的一行都不多', async ({ step }) => {
  const before = await report();
  await step('合计正好 500 元、只扣了一笔的不列', async () => {
    const m = await member('正好五百');
    await take(m, 30_000);
    await take(m, 20_000);
    await take(await member('只扣一笔'), MANUAL_CONSUME_SELF_LIMIT_CENTS);
  });

  await step('撤销了的那一笔不算；从项目里选的不算，同一张单里只算手填的那几行', async () => {
    const undone = await member('撤销一笔');
    await take(undone, 30_000);
    const wrong = await take(undone, 25_000);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${wrong.id}/reverse`, { idempotencyKey: randomUUID(), reason: '扣错了会员' }));
    const items = await member('按项目收');
    const body = (amount: number) => ({
      ...consumeBody(items, 40_000 + amount),
      lines: [{ itemId, quantity: 1 }],
      customLines: amount ? [{ name: '小费', amount }] : [],
    });
    for (const amount of [20_000, 20_000, 0]) await ok(api(ctx.app, ctx.clerk, 'POST', '/api/consumptions', body(amount)));
  });

  await step('当场授权过的那一笔不算', async () => {
    const m = await member('授权过的');
    const scope = { kind: 'consume', memberId: m, amount: 80_000, manual: 80_000 };
    const g = await ok<{ grantId: string }>(api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'owner', password: PASSWORD, purpose: 'over_limit', scope }));
    await take(m, 80_000, ctx.clerk, { overLimitGrantId: g.grantId });
    await take(m, 30_000);
  });

  await step('值班经理及以上单笔本来就不用授权，照旧不列；两位店员各扣一笔、隔着营业日的都分开算', async () => {
    const m = await member('经理扣的');
    for (const cookie of [duty, duty, ctx.owner, ctx.owner]) await take(m, 40_000, cookie);
    const two = await member('两位店员');
    await take(two, 30_000, ctx.clerk);
    await take(two, 30_000, clerk2);
    const days = await member('隔着营业日');
    const clerk: Actor = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
    await consume({ sql: ctx.sql, config: ctx.config }, consumeBody(days, 30_000), { actor: clerk, at: zonedTime(shiftDate(today, -1), 12, 0, ctx.config.timezone) });
    await take(days, 30_000);
    expect(await rowsOf(shiftDate(today, -1))).toEqual([]);
  });

  await step('手牌预付、结账用储值付的不算', async () => {
    const m = await member('手牌结账');
    await take(m, 20_000);
    const { id } = await checkinTag(ctx, seqTag('J', 1), { memberId: m });
    await ok(
      api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/deposits`, {
        clientKey: randomUUID(),
        amount: 45_000,
        reason: '外出押着',
        method: 'wallet',
        expectedSplit: { principal: 45_000, bonus: 0 },
      }),
    );
    expect(await rowsOf(), '预付那 450 元不算手填').toEqual([]);
    await ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 2 }], expectedTotal: 80_000 }));
    const p = await ok<CheckoutPreview>(api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`));
    await ok(
      api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
        clientKey: randomUUID(),
        visitIds: [id],
        expectedTotal: p.totalAmount,
        expectedPayable: p.totalAmount,
        payments: [{ method: 'wallet', amount: p.totalAmount, memberId: m, expectedSplit: { principal: p.totalAmount, bonus: 0 } }],
      }),
    );
  });

  expect(await rowsOf()).toEqual([]);
  expect((await report()).groups.map((g) => g.kind).filter((k) => !before.groups.some((b) => b.kind === k) && k !== 'deposit_refund')).toEqual([]);
});

test('手填扣储值：同一位店员一天里给同一位会员拆着扣，合计超过 500 元', async ({ step }) => {
  await step('扣的时候照旧一步不多；日结多一行：谁、哪位会员、几笔、合计、时间段、单号，能点到会员', async () => {
    const m = await member('拆着扣的');
    const first = await take(m, 30_000);
    await take(m, 25_000);
    const last = await take(m, 10_000);
    const [memberNo] = (await ctx.sql<{ memberNo: string }[]>`SELECT member_no FROM members WHERE id = ${m}`).map((r) => r.memberNo);
    const rows = await rowsOf();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 65_000, staffId: ctx.clerkId, docNo: null, memberId: m, at: last.createdAt });
    const text = rows[0]!.description;
    for (const part of ['拆着扣的', memberNo!, rows[0]!.staffName!, '3 笔', '¥650.00', hhmm(first.createdAt), hhmm(last.createdAt), first.docNo, last.docNo, '没有当场授权'])
      expect(text).toContain(part);

    const s = await ok<SettlementSummary>(api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`));
    expect(s.anomalies.filter((a) => (a.kind as string) === KIND)).toMatchObject([{ memberName: '拆着扣的', amount: 65_000 }]);
    const g = (await report()).groups.find((x) => (x.kind as string) === KIND)!;
    expect(g).toMatchObject({ label: '手填金额扣储值，一天合计超过 ¥500', count: 1, amount: 65_000 });
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/settlements/${today}/export`, headers: { cookie: ctx.owner } });
    expect(csv.body).toContain('手填扣储值超限');
  });

  await step('撤掉一笔、合计不超了就不再列；没有日结权限的照旧看不到', async () => {
    const m = await member('撤到线下');
    await take(m, 30_000);
    const c = await take(m, 30_000);
    expect((await rowsOf()).map((r) => r.memberId)).toContain(m);
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/consumptions/${c.id}/reverse`, { idempotencyKey: randomUUID(), reason: '扣重了' }));
    expect((await rowsOf()).map((r) => r.memberId)).not.toContain(m);
    expect((await api(ctx.app, back, 'GET', `/api/reports/sensitive-ops?date=${today}`)).status).toBe(403);
  });
});

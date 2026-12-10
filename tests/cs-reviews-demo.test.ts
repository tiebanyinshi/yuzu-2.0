// 差评评查的演示数据（docs/CS_REVIEWS.md 第 6 节）：22 条样例按固定预期写进独立演示库、标 synthetic；
// 试用 / 正式环境拒绝（AGENTS.md 环境隔离），写过一次再执行跳过；转发超时与「待客服复核」各有一条。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CsReviewPage } from '../src/shared/cs-reviews';
import { seedCsReviewDemo } from '../src/server/seed-cs-reviews';
import expected from '../src/server/demo/cs-reviews-expected.json' with { type: 'json' };
import { api, login, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await ctx?.close();
});

describe('seed-cs-reviews-demo', () => {
  it('试用、正式环境拒绝', async () => {
    for (const env of ['trial', 'production'] as const) {
      await expect(seedCsReviewDemo(ctx.sql, { ...ctx.config, env })).rejects.toThrow('禁止写入差评演示数据');
    }
    expect((await ctx.sql`SELECT 1 FROM cs_reviews`).length).toBe(0);
  });

  it('按固定预期写入，再执行跳过', async () => {
    const r = await seedCsReviewDemo(ctx.sql, ctx.config);
    expect(r).toEqual({ skipped: false, reviews: expected.reviews, open: expected.open });
    expect(await seedCsReviewDemo(ctx.sql, ctx.config)).toEqual({ skipped: true });
    const status = await ctx.sql<{ status: string; n: number }[]>`SELECT status, count(*)::int AS n FROM cs_reviews WHERE synthetic GROUP BY status`;
    expect(Object.fromEntries(status.map((s) => [s.status, s.n]))).toEqual(expected.byStatus);
    const dept = await ctx.sql<{ deptKey: string; n: number }[]>`SELECT dept_key, count(*)::int AS n FROM cs_reviews GROUP BY dept_key`;
    expect(Object.fromEntries(dept.map((s) => [s.deptKey, s.n]))).toEqual(expected.byDept);
    const accounts = await ctx.sql<{ username: string; position: string }[]>`SELECT username, position FROM staff WHERE username IN ('kefu', 'qianting', 'chupin')`;
    expect(Object.fromEntries(accounts.map((a) => [a.username, a.position]))).toEqual(expected.accounts);

    // 前厅负责人看本部门：一条过了转发时限没回复（标红），一条已回复、等客服复核
    const head = await login(ctx.app, 'qianting', 'yuzu2026');
    const page = (await api<CsReviewPage>(ctx.app, head, 'GET', '/api/cs-reviews?dept=front&status=all')).body;
    expect(page.items).toHaveLength(expected.byDept.front);
    expect(page.items.filter((i) => i.replyOverdue)).toHaveLength(expected.front.forwardOverdue);
    expect(page.items.filter((i) => i.replyToCheck)).toHaveLength(expected.front.replyToCheck);
    // 已闭环的都抄送过负责人、看过
    expect(page.items.filter((i) => i.status === 'closed').every((i) => i.headCc?.readAt)).toBe(true);
  });
});

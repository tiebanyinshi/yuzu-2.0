// 8.2.41 停用旧账号（店主 2026-11-30「除了总裁级别的账号，还有微信审核员那个账号，其他账号请你全部停用」；docs/V8241_ACCOUNTS.md 第 6 节）：
// 命令行 staff-retire 的预览与执行（src/server/ops/staff-retire.ts）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { retireApply, retirePlan } from '../src/server/ops/staff-retire';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
const make = (username: string, extra: Partial<Parameters<typeof createStaff>[1]> = {}) =>
  createStaff(ctx.sql, { username, displayName: username, role: 'clerk', password: PASSWORD, mustChangePassword: false, ...extra });

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

describe('staff-retire', () => {
  it('留下总裁、技术支持部、--keep 的与 --before 以后建的；专用账号默认留着；其余停用、档案记离职、会话作废、主管清掉、饭卡解开', async () => {
    const tech = await make('tech1', { position: 'tech.staff' });
    const reviewer = await make('wxreview', { position: 'front.staff' });
    const tablet = await make('table01', { role: 'tablet' });
    const old = await make('xiaozhou', { position: 'front.staff' });
    await ctx.sql`INSERT INTO staff_profiles (staff_id, phone, hire_date) VALUES (${old}, '13900000001', '2026-01-05')`;
    await ctx.sql`UPDATE org_departments SET head_staff_id = ${old} WHERE key = 'front'`;
    // 饭卡对上了（汤崎 WCP）
    const [card] = await ctx.sql<{ id: number }[]>`INSERT INTO canteen_employees (emp_no, name, avatar) VALUES ('XZ01', '小周', '周') RETURNING id`;
    await ctx.sql`INSERT INTO staffmp_canteen_links (staff_id, employee_id, method, linked_by) VALUES (${old}, ${card!.id}, 'admin', ${ctx.ownerId})`;
    const oldCookie = await login(ctx.app, 'xiaozhou');
    const cut = new Date();
    const fresh = await make('13900000002', { position: 'front.staff' });

    const opts = { keep: ['wxreview'], includeSpecial: false, before: cut };
    const plan = await retirePlan(ctx.sql, opts);
    const keepOf = (id: number) => plan.find((r) => r.id === id)?.keep;
    expect(keepOf(ctx.ownerId)).toContain('店主');
    expect(keepOf(tech)).toContain('技术支持部');
    expect(keepOf(reviewer)).toContain('--keep');
    expect(keepOf(tablet)).toContain('专用账号');
    expect(keepOf(fresh)).toContain('--before');
    expect(keepOf(old)).toBeNull();
    expect(keepOf(ctx.clerkId)).toBeNull();

    const r = await retireApply(ctx.sql, opts, ctx.ownerId, '2026-11-30');
    expect(r.retired).toBe(plan.filter((x) => !x.keep).length);
    expect(r.unlinked).toBe(1);
    const rows = await ctx.sql<{ id: number; active: boolean }[]>`SELECT id, active FROM staff WHERE id = ANY(${[old, ctx.clerkId, ctx.ownerId, tech, reviewer, tablet, fresh]}::bigint[])`;
    const active = new Map(rows.map((x) => [Number(x.id), x.active]));
    expect([active.get(old), active.get(ctx.clerkId)]).toEqual([false, false]);
    expect([ctx.ownerId, tech, reviewer, tablet, fresh].map((id) => active.get(id))).toEqual([true, true, true, true, true]);
    const [profile] = await ctx.sql<{ status: string; leaveDate: string }[]>`SELECT status, leave_date::text AS leave_date FROM staff_profiles WHERE staff_id = ${old}`;
    expect(profile).toEqual({ status: 'left', leaveDate: '2026-11-30' });
    expect((await ctx.sql`SELECT head_staff_id FROM org_departments WHERE key = 'front'`)[0]!.headStaffId).toBeNull();
    expect(await ctx.sql`SELECT 1 FROM staffmp_canteen_links WHERE staff_id = ${old}`).toHaveLength(0);
    // 会话作废
    expect((await api(ctx.app, oldCookie, 'GET', '/api/auth/me')).status).toBe(401);
    // 手机号让出来：新账号能用这个手机号开
    const reuse = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { phone: '13900000001', displayName: '小周', position: 'front.staff' });
    expect(reuse.status, JSON.stringify(reuse.body)).toBe(201);
    // 再跑一次：没有要停用的
    expect(await retireApply(ctx.sql, opts, ctx.ownerId, '2026-11-30')).toEqual({ retired: 0, unlinked: 0 });
    // 专用账号加 --include-special 才停用
    expect(await retireApply(ctx.sql, { ...opts, includeSpecial: true, before: cut }, ctx.ownerId, '2026-11-30')).toEqual({ retired: 1, unlinked: 0 });
  });
});

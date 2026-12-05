// 员工小程序 1.11.0 敏感操作日报（店主 2026-12-04「小程序做一个吧……目前只有总经办及以上还有技术支持部能看」；docs/STAFF_MP.md 第 11.2 节）：
//   · 员工小程序端口放行主线的两条只读接口（GET /api/oa/daily-sensitive、/days），别的岗位照主线的口径 403；
//   · 「我是谁」只给总裁、总经办、技术支持部与店主账号 dailySensitive 入口（与主线 canSeeDailySensitive 一致）；
//   · 小程序照抄的回包类型（staff-miniprogram/src/utils/daily-sensitive.ts）与主线的 SensitiveOpsReport 对得上。

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canSeeDailySensitive, DAILY_SENSITIVE_FORBIDDEN } from '../src/shared/daily-sensitive';
import type { SensitiveOpsReport } from '../src/shared/sensitive-ops';
import { createStaff } from '../src/server/modules/staff';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import type { SensitiveOpsReport as MpReport } from '../staff-miniprogram/src/utils/daily-sensitive';
import { PASSWORD, setup, type TestContext } from './helpers';

// 编译期核对：主线的回包能当小程序照抄的类型用（字段改了这里编不过）
const asMp = (r: SensitiveOpsReport): MpReport => r;

let ctx: TestContext;
let staffApp: FastifyInstance;

async function s<T = any>(url: string, token: string) {
  const res = await staffApp.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
  return { status: res.statusCode, body: res.json() as T };
}

async function staffAs(username: string, position: string | null) {
  const id = await createStaff(ctx.sql, { username, displayName: username, role: 'clerk', password: PASSWORD, mustChangePassword: false });
  await ctx.sql`UPDATE staff SET position = ${position} WHERE id = ${id}`;
  const res = await staffApp.inject({ method: 'POST', url: '/api/staffmp/auth/login', payload: { username, password: PASSWORD } });
  expect(res.statusCode, res.body).toBe(200);
  return { id, token: res.json().token as string };
}

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { code2session: async (c) => `openid-${c}`, openCacheMs: 0 });
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('敏感操作日报', () => {
  it('总经办、技术支持部：有入口，能看上一个营业日与最近几天', async () => {
    for (const [name, position] of [
      ['ds-gmo', 'gmo'],
      ['ds-tech', 'tech.staff'],
      ['ds-techlead', 'tech.lead'],
    ] as const) {
      const a = await staffAs(name, position);
      expect((await s('/api/staffmp/me', a.token)).body.entries, name).toContain('dailySensitive');
      const r = await s<SensitiveOpsReport>('/api/staffmp/oa/daily-sensitive', a.token);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(Object.keys(asMp(r.body)).sort()).toEqual(['count', 'date', 'groups']);
      const d = await s<{ days: { date: string; count: number; amount: number }[] }>('/api/staffmp/oa/daily-sensitive/days?limit=3', a.token);
      expect(d.status).toBe(200);
      expect(d.body.days).toHaveLength(3);
      expect(d.body.days[0]!.date).toBe(r.body.date);
    }
  });

  it('部门负责人、店员、没选岗位的：没有入口，接口 403 写清楚谁能看', async () => {
    for (const [name, position] of [
      ['ds-finance', 'finance.lead'],
      ['ds-kitchen', 'kitchen.lead'],
      ['ds-hr', 'hr.lead'],
      ['ds-none', null],
    ] as const) {
      expect(canSeeDailySensitive('clerk', position), name).toBe(false);
      const a = await staffAs(name, position);
      expect((await s('/api/staffmp/me', a.token)).body.entries, name).not.toContain('dailySensitive');
      for (const url of ['/api/staffmp/oa/daily-sensitive', '/api/staffmp/oa/daily-sensitive/days']) {
        const r = await s(url, a.token);
        expect([r.status, r.body.error.message], `${name} ${url}`).toEqual([403, DAILY_SENSITIVE_FORBIDDEN]);
      }
    }
  });

  it('换了岗位：入口跟着收回，接口当场拒绝', async () => {
    const a = await staffAs('ds-moved', 'gmo');
    expect((await s('/api/staffmp/oa/daily-sensitive', a.token)).status).toBe(200);
    await ctx.sql`UPDATE staff SET position = 'kitchen.staff' WHERE id = ${a.id}`;
    expect((await s('/api/staffmp/me', a.token)).body.entries).not.toContain('dailySensitive');
    expect((await s('/api/staffmp/oa/daily-sensitive', a.token)).status).toBe(403);
  });
});

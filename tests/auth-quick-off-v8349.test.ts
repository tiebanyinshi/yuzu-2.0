// 8.3.49 快捷授权先去掉（店主 2026-12-04 CQ4「这个功能先去除，暂时不用」，docs/CASHIER_V8326.md 第 35 节）：
//   · 开关（QUICK_AUTH_ENABLED）默认关；刷权限卡、点选 + 授权密码两种方式一律拒（QUICK_AUTH_OFF），不记失败、不占输错次数；
//     升级前就有的授权密码、权限卡也不认；
//   · 不能再生成授权密码（店主给人生成、本人自己生成都不行）、不能再绑权限卡；已有的照旧能收回、解绑；
//   · 授权弹窗不再列授权人；手机号 + 登录密码照旧。
// 开着时的那一套在 tests/auth-quick-v8329.test.ts（那里把开关打开测）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QUICK_AUTH_ENABLED } from '../src/shared/grants';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { hashPassword } from '../src/server/auth/password';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let dutyId: number;
let visitId: number;

const ver = async (id: number) => (await ctx.sql<{ v: number }[]>`SELECT auth_quick_version AS v FROM staff WHERE id = ${id}`)[0]!.v;
const manage = async (cookie: string, id: number, path: string, body: Record<string, unknown> = {}) => api(ctx.app, cookie, 'POST', `/api/staff/${id}/${path}`, { ...body, version: await ver(id) });
const discount = (extra: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { purpose: 'checkout_discount', scope: { visitIds: [visitId], amount: 500, reason: '老客人抹零' }, ...extra });
const failures = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'auth_failed'`)[0]!.n;

beforeAll(async () => {
  ctx = await setup();
  dutyId = await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  // 升级前就有的授权密码与权限卡（8.3.29–8.3.46 生成、绑的）
  await ctx.sql`UPDATE staff SET auth_pin_hash = ${await hashPassword('246810')}, auth_pin_updated_at = now(), auth_card_uid = '04A1B2C3' WHERE id = ${dutyId}`;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 3, width: 3, zone: 'male' })).status).toBe(200);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'Q001', zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  visitId = r.body.visits[0].id;
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('快捷授权先去掉（CQ4）', () => {
  it('开关默认关', () => {
    expect(QUICK_AUTH_ENABLED).toBe(false);
  });

  it('刷卡、授权密码都拒（已有的也不认），不记失败、不占输错次数；手机号 + 登录密码照旧', async () => {
    const before = await failures();
    for (let i = 0; i < 6; i++) {
      const pin = await discount({ mode: 'pin', staffId: dutyId, pin: '246810' });
      expect(pin.status).toBe(422);
      expect(pin.body.error.code).toBe('QUICK_AUTH_OFF');
      expect(pin.body.error.message).toContain('手机号与登录密码');
    }
    const card = await discount({ mode: 'card', cardUid: '04a1b2c3' });
    expect(card.status).toBe(422);
    expect(card.body.error.code).toBe('QUICK_AUTH_OFF');
    expect(await failures()).toBe(before);
    // 试了 6 次授权密码，这位经理的登录没被锁；他的手机号 + 登录密码照样能授权
    expect(await login(ctx.app, 'duty')).toBeTruthy();
    const ok = await discount({ mode: 'password', username: 'duty', password: PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.approverName).toBe('张经理');
  });

  it('授权弹窗不再列授权人', async () => {
    const r = await api(ctx.app, ctx.clerk, 'GET', '/api/auth/approvers?purpose=checkout_discount');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
  });

  it('不能再生成授权密码、绑权限卡；已有的能收回、解绑', async () => {
    const make = await manage(ctx.owner, dutyId, 'auth-pin');
    expect(make.status).toBe(422);
    expect(make.body.error.code).toBe('QUICK_AUTH_OFF');
    const self = await api(ctx.app, duty, 'POST', '/api/auth/auth-pin', { version: await ver(dutyId) });
    expect(self.status).toBe(422);
    expect(self.body.error.code).toBe('QUICK_AUTH_OFF');
    const otherId = (await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'clerk'`)[0]!.id;
    const bind = await manage(ctx.owner, otherId, 'auth-card', { cardUid: 'FFEE0011' });
    expect(bind.status).toBe(422);
    expect(bind.body.error.code).toBe('QUICK_AUTH_OFF');
    expect((await ctx.sql`SELECT 1 FROM staff WHERE auth_card_uid = 'FFEE0011'`).length).toBe(0);

    const clear = await manage(ctx.owner, dutyId, 'auth-pin/clear');
    expect(clear.status, JSON.stringify(clear.body)).toBe(200);
    expect(clear.body.hasPin).toBe(false);
    const unbind = await manage(ctx.owner, dutyId, 'auth-card', { cardUid: null });
    expect(unbind.status, JSON.stringify(unbind.body)).toBe(200);
    expect(unbind.body.hasCard).toBe(false);
    const [row] = await ctx.sql<{ authPinHash: string | null; authCardUid: string | null }[]>`SELECT auth_pin_hash, auth_card_uid FROM staff WHERE id = ${dutyId}`;
    expect(row).toEqual({ authPinHash: null, authCardUid: null });
  });
});

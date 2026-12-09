// 重点观察：改密码核对当前密码不限次（拿到登录着的页面就能一直试密码）；到期 2027-02-28；来源 PR #346
// CodeQL #27 #35（2026-12-09 店主转来的清单，可选加固）：网页与员工小程序改密码时核对当前密码，与登录共用一份错误次数
// （src/server/auth/lockout.ts：同一账号在同一来源 15 分钟内错 5 次锁 5 分钟）。去掉修复，第 6 次照样核对密码、不回 429。
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server/app';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createStaff } from '../src/server/modules/staff';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let web: FastifyInstance;
let staffApp: FastifyInstance;
const NEW_PASSWORD = 'Brand-new-2026';

const codeOf = (res: { statusCode: number; json: () => unknown }) => [res.statusCode, (res.json() as { error?: { code?: string } }).error?.code ?? null];

async function webLogin(ip: string, username: string, password = PASSWORD) {
  return web.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-forwarded-for': ip }, payload: { username, password } });
}

beforeAll(async () => {
  ctx = await setup();
  // 按来源记次数：经反向代理来的地址才分得开（与 tests/login-throttle.test.ts 一样）
  web = await buildApp(ctx.sql, { ...ctx.config, trustProxy: ['127.0.0.1'] });
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { code2session: async () => 'openid-unused', openCacheMs: 0 });
});

afterAll(async () => {
  await staffApp?.close();
  await web?.close();
  await ctx?.close();
});

beforeEach(() => resetLoginThrottle());

describe('改密码时核对当前密码也限次（CodeQL #27 #35）', () => {
  it('网页：当前密码错 5 次，第 6 次连对的也拦下；这个地址的登录一起锁，别的地址照常', async () => {
    await createStaff(ctx.sql, { username: 'pwlock1', displayName: '改密码一', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const ip = '203.0.113.77';
    const res = await webLogin(ip, 'pwlock1');
    expect(res.statusCode).toBe(200);
    const cookie = `yuzu_sid=${res.cookies.find((c) => c.name === 'yuzu_sid')!.value}`;
    const change = (currentPassword: string) =>
      web.inject({ method: 'POST', url: '/api/auth/change-password', headers: { cookie, 'x-forwarded-for': ip }, payload: { currentPassword, newPassword: NEW_PASSWORD } });

    for (let i = 0; i < 5; i++) expect(codeOf(await change(`wrong-${i}`))[0]).toBe(400);
    expect(codeOf(await change(PASSWORD))).toEqual([429, 'LOGIN_LOCKED']);
    expect(codeOf(await webLogin(ip, 'pwlock1'))).toEqual([429, 'LOGIN_LOCKED']);
    expect((await webLogin('192.168.1.21', 'pwlock1')).statusCode).toBe(200);
    // 密码没被改掉：新密码登不上
    expect((await webLogin('192.168.1.22', 'pwlock1', NEW_PASSWORD)).statusCode).toBe(401);
  });

  it('网页：错几次以后改对了，计数清零，正常改成', async () => {
    await createStaff(ctx.sql, { username: 'pwlock2', displayName: '改密码二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const ip = '203.0.113.78';
    const res = await webLogin(ip, 'pwlock2');
    const cookie = `yuzu_sid=${res.cookies.find((c) => c.name === 'yuzu_sid')!.value}`;
    const change = (currentPassword: string) =>
      web.inject({ method: 'POST', url: '/api/auth/change-password', headers: { cookie, 'x-forwarded-for': ip }, payload: { currentPassword, newPassword: NEW_PASSWORD } });
    for (let i = 0; i < 4; i++) expect(codeOf(await change(`wrong-${i}`))[0]).toBe(400);
    expect((await change(PASSWORD)).statusCode).toBe(200);
    expect((await webLogin(ip, 'pwlock2', NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('员工小程序：当前密码错 5 次，第 6 次连对的也拦下，网页那边同一个地址的登录一起锁', async () => {
    await createStaff(ctx.sql, { username: 'pwlock3', displayName: '改密码三', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const login = await staffApp.inject({ method: 'POST', url: '/api/staffmp/auth/login', payload: { username: 'pwlock3', password: PASSWORD } });
    expect(login.statusCode).toBe(200);
    const token = (login.json() as { token: string }).token;
    const change = (currentPassword: string) =>
      staffApp.inject({ method: 'POST', url: '/api/staffmp/auth/password', headers: { authorization: `Bearer ${token}` }, payload: { currentPassword, newPassword: NEW_PASSWORD } });

    for (let i = 0; i < 5; i++) expect(codeOf(await change(`wrong-${i}`))[0]).toBe(400);
    expect(codeOf(await change(PASSWORD))).toEqual([429, 'LOGIN_LOCKED']);
    // 员工小程序端口没设反向代理，来源是 127.0.0.1；网页从同一个地址来也锁着
    const sameSource = await web.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'pwlock3', password: PASSWORD } });
    expect(codeOf(sameSource)).toEqual([429, 'LOGIN_LOCKED']);
  });
});

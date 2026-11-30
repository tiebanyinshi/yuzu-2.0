// 过渡期：柚子饭堂的账号也能登录员工小程序（店主 2026-11-29，docs/ACCOUNT_UNIFY.md 第 4 节，UA1、UA4、UA6）。
// 开关默认开、只有总裁能改；没对上的饭堂账号只给「饭堂身份」（只能进吃饭、巡场那几条接口，别的一律 403）；
// 对上了的：WCP 账号还是临时密码的，饭堂密码够规则就直接变成 WCP 密码，不够的改密码时认饭堂密码；已经有 WCP 密码的，饭堂密码够规则才登成 WCP 账号；
// WCP 账号离职的拒绝；开关关了、饭卡停用了、饭堂网页的会话拿到这里都不认。

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf } from '../src/shared/business-date';
import { hashPassword } from '../src/server/auth/password';
import { employeeCodeKey } from '../src/server/modules/canteen/code';
import { createCanteenSession } from '../src/server/modules/canteen';
import { createStaff } from '../src/server/modules/staff';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { STAFFMP_ALLOWLIST } from '../src/server/modules/staffmp/allowlist';
import { CANTEEN_ONLY_ROUTES } from '../src/server/modules/staffmp/canteen-login';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const SECRET = 'staffmp-canteen-login-secret-0123456789abcdef-0123';
const TZ = 'Asia/Shanghai';
const today = businessDateOf(new Date(), TZ, 0);
const lunch = Date.parse(`${today}T12:00:00+08:00`);
/** 够 WCP 规则的饭堂密码（至少 8 位、字母加数字）与不够的 */
const STRONG = 'Fantang2026';
const WEAK = 'fan2026';

let ctx: TestContext;
let staffApp: FastifyInstance;
let canteenDept: number;

async function s<T = any>(method: 'GET' | 'POST' | 'PUT', url: string, token?: string | null, payload?: unknown) {
  const res = await staffApp.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  return { status: res.statusCode, body: body as T };
}
const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(ctx.app, ctx.owner, method, url, payload);
const loginAs = (username: string, password: string, extra: Record<string, unknown> = {}) => s('POST', '/api/staffmp/auth/login', null, { username, password, ...extra });

/** 饭堂名单里加一位（后台），设好密码（像在柚子饭堂网页上开通过一样）；给了手机号的也给用户名 */
async function canteenEmployee(empNo: string, name: string, opts: { password: string; role?: 'staff' | 'cook' | 'manager'; phone?: string; username?: string }) {
  const made = await admin('POST', '/api/erp/canteen/employees', { empNo, name, role: opts.role ?? 'staff', departmentId: opts.role && opts.role !== 'staff' ? canteenDept : null });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const id = Number(made.body.employee.id);
  await ctx.sql`UPDATE canteen_employees SET password_hash = ${await hashPassword(opts.password)}, activation_code = NULL, activation_expires_at = NULL WHERE id = ${id}`;
  if (opts.phone || opts.username) await ctx.sql`UPDATE canteen_employees SET phone = ${opts.phone ?? null}, username = ${opts.username ?? null} WHERE id = ${id}`;
  return id;
}

/** 一位 WCP 账号，和饭卡对上（后台对上的） */
async function linkedStaff(username: string, displayName: string, employeeId: number, opts: { mustChangePassword?: boolean } = {}) {
  const id = await createStaff(ctx.sql, { username, displayName, role: 'clerk', password: PASSWORD, mustChangePassword: opts.mustChangePassword ?? false });
  await ctx.sql`INSERT INTO staffmp_canteen_links (staff_id, employee_id, method, linked_by) VALUES (${id}, ${employeeId}, 'admin', (SELECT id FROM staff WHERE username = 'owner'))`;
  return id;
}

const outside = (route: string) =>
  route
    .replace(/^\/api\/oa\//, '/api/staffmp/oa/')
    .replace(/^\/api\/training\//, '/api/staffmp/training/')
    .replace(/^\/api\/academy\//, '/api/staffmp/academy/')
    .replace(/^\/api\/auth\//, '/api/staffmp/account/')
    .replace(/^\/api\/gf\//, '/api/staffmp/gf/')
    .replace(/:[a-zA-Z]+/g, '1');

beforeAll(async () => {
  ctx = await setup();
  const config = { ...ctx.config, canteen: { ...ctx.config.canteen, codeSecret: SECRET } };
  staffApp = await buildStaffMpApp(ctx.sql, config, { code2session: async (c) => `openid-${c}`, openCacheMs: 0, clock: () => lunch });
  canteenDept = Number((await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('员工食堂') RETURNING id`)[0]!.id);
  expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: true } })).status).toBe(200);
  const s0 = (await admin('GET', '/api/erp/canteen/overview')).body.settings;
  expect((await admin('PUT', '/api/erp/canteen/settings', { ...s0, departmentId: canteenDept })).status).toBe(200);
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('开关', () => {
  it('默认开着；只有总裁能改；改一个不冲掉另一个', async () => {
    expect((await admin('GET', '/api/admin/staffmp')).body).toMatchObject({ enabled: true, canteenLogin: true });
    const clerk = await login(ctx.app, 'clerk');
    expect((await api(ctx.app, clerk, 'PUT', '/api/admin/staffmp/settings', { canteenLogin: false })).status).toBe(403);
    expect((await admin('PUT', '/api/admin/staffmp/settings', {})).status).toBe(400);
    expect((await admin('PUT', '/api/admin/staffmp/settings', { canteenLogin: false })).body).toEqual({ enabled: true, canteenLogin: false });
    expect((await admin('PUT', '/api/admin/staffmp/settings', { enabled: false })).body).toEqual({ enabled: false, canteenLogin: false });
    expect((await admin('PUT', '/api/admin/staffmp/settings', { enabled: true, canteenLogin: true })).body).toEqual({ enabled: true, canteenLogin: true });
  });
});

describe('没对上 WCP 账号的饭堂账号：只给饭堂身份', () => {
  let empId: number;
  let token: string;

  beforeAll(async () => {
    empId = await canteenEmployee('C101', '小林', { password: WEAK, phone: '13800000101', username: '林小雨' });
  });

  it('工号、手机号、用户名（可以是汉字）都能登录；「我是谁」只有吃饭', async () => {
    for (const account of ['C101', 'c101', '13800000101', '林小雨']) {
      const r = await loginAs(account, WEAK);
      expect(r.status, `${account} ${JSON.stringify(r.body)}`).toBe(200);
      expect(r.body).toMatchObject({ bound: false, bindError: null });
      expect(r.body.viaCanteen).toBeUndefined();
      token = r.body.token;
    }
    const me = await s('GET', '/api/staffmp/me', token);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      staff: { id: -empId, username: '', displayName: '小林', empNo: 'C101' },
      mustChangePassword: false,
      needsPosition: false,
      wechatBound: false,
      // 1.8.0：有饭卡的都能跟柚子说；巡场开着、不在巡场名单里的有 patrolLocked（点开写「巡场只有保安部能用」）
      entries: ['canteen', 'canteenFeedback', 'patrolLocked'],
      canteenOnly: { linked: false },
    });
    // 只记一笔「是员工小程序发的」，会话就是饭堂的会话
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM staffmp_canteen_sessions WHERE employee_id = ${empId}`;
    expect(n!.n).toBe(4);
  });

  it('要绑微信的不绑，说一声', async () => {
    const r = await loginAs('C101', WEAK, { code: 'wx-lin', bind: true });
    expect(r.body).toMatchObject({ bound: false, bindError: expect.stringContaining('不绑微信') });
  });

  it('吃饭的接口照饭堂原来的：码钥匙是这张饭卡的；状态是「对上了」', async () => {
    const st = await s('GET', '/api/staffmp/canteen/status', token);
    expect(st.body).toEqual({ open: true, linked: true, employee: { name: '小林', empNo: 'C101', role: 'staff' }, currentMeal: { meal: 'lunch', date: today, checkedIn: false } });
    const me = await s('GET', '/api/staffmp/canteen/me', token);
    expect(me.status).toBe(200);
    expect(me.body.codeKey).toBe(employeeCodeKey(SECRET, empId, me.body.codeEpoch).toString('base64url'));
    expect((await s('GET', `/api/staffmp/canteen/menus?from=${today}&to=${today}`, token)).status).toBe(200);
    // 不是负责人：扫码登记照旧拦下
    expect((await s('GET', '/api/staffmp/canteen/today', token)).status).toBe(403);
  });

  it('饭堂身份能进的每一条都是真的路由；WCP 的接口和员工小程序自己的其余接口一律 403 CANTEEN_ONLY', async () => {
    for (const entry of CANTEEN_ONLY_ROUTES) {
      const [method, url] = entry.split(' ') as ['GET' | 'POST', string];
      expect(staffApp.hasRoute({ method, url }), entry).toBe(true);
    }
    const blocked = [
      ...STAFFMP_ALLOWLIST.map((e) => {
        const [method, url] = e.split(' ') as ['GET' | 'POST' | 'PUT', string];
        return [method, outside(url)] as const;
      }),
      ['POST', '/api/staffmp/auth/password'] as const,
      ['POST', '/api/staffmp/media'] as const,
      ['POST', '/api/staffmp/canteen/link'] as const,
      ['POST', '/api/staffmp/canteen/create'] as const,
      ['POST', '/api/staffmp/ops/oa_punch/abandon'] as const,
    ];
    for (const [method, url] of blocked) {
      const r = await s(method, url, token, method === 'GET' ? undefined : {});
      expect([method, url, r.status, r.body.error?.code]).toEqual([method, url, 403, 'CANTEEN_ONLY']);
    }
  });

  it('密码不对：401，记在饭堂的失败计数上', async () => {
    const r = await loginAs('C101', 'wrong-pass1');
    expect([r.status, r.body.error.code]).toEqual([401, 'UNAUTHORIZED']);
    const [row] = await ctx.sql<{ failedLogins: number }[]>`SELECT failed_logins FROM canteen_employees WHERE id = ${empId}`;
    expect(row!.failedLogins).toBe(1);
    // 登录对了清零（饭堂原来的规矩）
    expect((await loginAs('C101', WEAK)).status).toBe(200);
  });

  it('退出：删掉这个饭堂会话，令牌不能再用', async () => {
    const r = await loginAs('C101', WEAK);
    const out = await s('POST', '/api/staffmp/auth/logout', r.body.token, { unbind: true });
    expect(out.body).toEqual({ ok: true, unbound: false });
    expect((await s('GET', '/api/staffmp/me', r.body.token)).status).toBe(401);
  });

  it('饭卡停用：饭堂身份的会话马上不认', async () => {
    const id = await canteenEmployee('C102', '小停', { password: WEAK });
    const r = await loginAs('C102', WEAK);
    expect(r.status).toBe(200);
    await ctx.sql`UPDATE canteen_employees SET active = false, activation_code = NULL WHERE id = ${id}`;
    expect((await s('GET', '/api/staffmp/me', r.body.token)).status).toBe(401);
    const again = await loginAs('C102', WEAK);
    expect([again.status, again.body.error.code]).toEqual([403, 'EMPLOYEE_INACTIVE']);
  });

  it('饭堂网页的会话拿到员工小程序端口不认', async () => {
    const webToken = await createCanteenSession(ctx.sql, empId, { ip: '127.0.0.1', userAgent: 'browser' });
    expect((await s('GET', '/api/staffmp/me', webToken)).status).toBe(401);
  });

  it('食堂负责人：入口里有扫码登记', async () => {
    await canteenEmployee('C103', '负责人', { password: WEAK, role: 'manager' });
    const r = await loginAs('C103', WEAK);
    // 饭堂身份照旧看饭堂角色：负责人能改菜单、核餐（1.8.0 起 WCP 账号改认岗位，饭堂身份第 4 批停用）
    expect(r.body.me.entries).toEqual(['canteen', 'canteenFeedback', 'canteenMenuEdit', 'canteenScan', 'patrolLocked']);
    expect((await s('GET', '/api/staffmp/canteen/today', r.body.token)).status).toBe(200);
  });

  it('饭堂账号锁着：没有同名的 WCP 账号时照饭堂原来的说', async () => {
    const id = await canteenEmployee('C104', '小锁', { password: WEAK });
    await ctx.sql`UPDATE canteen_employees SET locked_until = now() + interval '10 minutes' WHERE id = ${id}`;
    const r = await loginAs('C104', WEAK);
    expect([r.status, r.body.error.code]).toEqual([429, 'ACCOUNT_LOCKED']);
  });
});

describe('对上了 WCP 账号的饭堂账号', () => {
  it('WCP 账号已经有自己的密码、饭堂密码够规则：登成那个 WCP 账号，WCP 密码不动', async () => {
    const empId = await canteenEmployee('C201', '阿强', { password: STRONG });
    const staffId = await linkedStaff('aqiang', '阿强', empId);
    const r = await loginAs('C201', STRONG);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.viaCanteen).toEqual({ username: 'aqiang', adopted: false });
    expect(r.body.me.staff.id).toBe(staffId);
    expect(r.body.me.canteenOnly).toBeUndefined();
    expect(r.body.me.entries).toContain('punch');
    expect((await s('GET', '/api/staffmp/oa/attendance/today', r.body.token)).status).toBe(200);
    // WCP 密码照旧能用
    expect((await loginAs('aqiang', PASSWORD)).status).toBe(200);
    const [a] = await ctx.sql<{ detail: { method: string; employeeId: number } }[]>`
      SELECT detail FROM audit_logs WHERE staff_id = ${staffId} AND action = 'login' ORDER BY id LIMIT 1`;
    expect(a!.detail).toMatchObject({ method: 'canteen_password', employeeId: empId });
  });

  it('WCP 账号已经有自己的密码、饭堂密码太简单：只给饭堂身份（工资条、审批要用 WCP 账号）', async () => {
    const empId = await canteenEmployee('C202', '阿弱', { password: WEAK });
    await linkedStaff('aruo', '阿弱', empId);
    const r = await loginAs('C202', WEAK);
    expect(r.status).toBe(200);
    expect(r.body.me).toMatchObject({ staff: { id: -empId }, canteenOnly: { linked: true } });
    expect((await s('GET', '/api/staffmp/oa/my/payslips', r.body.token)).body.error.code).toBe('CANTEEN_ONLY');
  });

  it('WCP 账号还是临时密码、饭堂密码够规则：饭堂密码直接变成 WCP 密码，临时密码作废', async () => {
    const empId = await canteenEmployee('C203', '阿新', { password: STRONG });
    const staffId = await linkedStaff('axin', '阿新', empId, { mustChangePassword: true });
    const r = await loginAs('C203', STRONG);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.viaCanteen).toEqual({ username: 'axin', adopted: true });
    expect(r.body.me).toMatchObject({ staff: { id: staffId }, mustChangePassword: false });
    expect((await loginAs('axin', STRONG)).status).toBe(200);
    expect((await loginAs('axin', PASSWORD)).status).toBe(401);
    const [a] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE staff_id = ${staffId} AND action = 'password_changed' AND detail->>'via' = 'canteen_adopt'`;
    expect(a!.n).toBe(1);
  });

  it('WCP 账号还是临时密码、饭堂密码太简单：登成 WCP 账号但要先改密码，「现在的密码」填饭堂密码也认', async () => {
    const empId = await canteenEmployee('C204', '阿改', { password: WEAK });
    const staffId = await linkedStaff('agai', '阿改', empId, { mustChangePassword: true });
    const r = await loginAs('C204', WEAK);
    expect(r.status).toBe(200);
    expect(r.body.viaCanteen).toEqual({ username: 'agai', adopted: false });
    expect(r.body.me).toMatchObject({ staff: { id: staffId }, mustChangePassword: true });
    // 没改密码之前 WCP 的接口照旧拦下
    expect((await s('GET', '/api/staffmp/oa/attendance/today', r.body.token)).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const bad = await s('POST', '/api/staffmp/auth/password', r.body.token, { currentPassword: 'nope-nope1', newPassword: 'Agai-new-2026' });
    expect(bad.status).toBe(400);
    const ok = await s('POST', '/api/staffmp/auth/password', r.body.token, { currentPassword: WEAK, newPassword: 'Agai-new-2026' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.mustChangePassword).toBe(false);
    expect((await loginAs('agai', 'Agai-new-2026')).status).toBe(200);
  });

  it('WCP 账号离职：用饭堂账号也登不进，以人事为准', async () => {
    const empId = await canteenEmployee('C205', '阿走', { password: STRONG });
    const staffId = await linkedStaff('azou', '阿走', empId);
    await ctx.sql`INSERT INTO staff_profiles (staff_id, status, leave_date) VALUES (${staffId}, 'left', ${today})`;
    const r = await loginAs('C205', STRONG);
    expect([r.status, r.body.error.code]).toEqual([403, 'NOT_EMPLOYEE']);
    const weak = await canteenEmployee('C206', '阿走二', { password: WEAK });
    const staff2 = await linkedStaff('azou2', '阿走二', weak);
    await ctx.sql`INSERT INTO staff_profiles (staff_id, status, leave_date) VALUES (${staff2}, 'left', ${today})`;
    expect((await loginAs('C206', WEAK)).body.error.code).toBe('NOT_EMPLOYEE');
  });
});

describe('同一个登录名两边各是一个人', () => {
  it('WCP 密码登成 WCP 账号，饭堂密码登成饭堂身份；两个都不对 401', async () => {
    await createStaff(ctx.sql, { username: 'samename', displayName: 'WCP 的那位', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const empId = await canteenEmployee('C301', '饭堂的那位', { password: WEAK, username: 'samename' });
    const a = await loginAs('samename', PASSWORD);
    expect(a.body.me.staff.displayName).toBe('WCP 的那位');
    const b = await loginAs('samename', WEAK);
    expect(b.body.me).toMatchObject({ staff: { id: -empId, displayName: '饭堂的那位' }, canteenOnly: { linked: false } });
    expect((await loginAs('samename', 'wrong-pass1')).status).toBe(401);
  });
});

describe('开关关了、员工食堂关了', () => {
  it('关了以后：饭堂账号登不进，饭堂身份的会话不认；WCP 账号照常；打开就恢复', async () => {
    await canteenEmployee('C401', '小关', { password: WEAK });
    const r = await loginAs('C401', WEAK);
    expect(r.status).toBe(200);
    expect((await admin('PUT', '/api/admin/staffmp/settings', { canteenLogin: false })).status).toBe(200);
    expect((await loginAs('C401', WEAK)).status).toBe(401);
    expect((await s('GET', '/api/staffmp/me', r.body.token)).status).toBe(401);
    expect((await loginAs('clerk', PASSWORD)).status).toBe(200);
    expect((await admin('PUT', '/api/admin/staffmp/settings', { canteenLogin: true })).status).toBe(200);
    expect((await s('GET', '/api/staffmp/me', r.body.token)).status).toBe(200);
  });

  it('员工食堂关着：没对上的饭堂账号登录说明「饭堂还没开张」', async () => {
    await canteenEmployee('C402', '小开', { password: WEAK });
    expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: false } })).status).toBe(200);
    try {
      const r = await loginAs('C402', WEAK);
      expect([r.status, r.body.error.code]).toEqual([503, 'CANTEEN_CLOSED']);
    } finally {
      await admin('PUT', '/api/erp/modules', { modules: { canteen: true } });
    }
  });
});

// 员工小程序的吃饭与巡场（员工小程序线 E，docs/STAFF_MP.md 第 5.4 节，SP10）：员工账号与柚子饭堂账号对上
// （旧饭堂账号密码证明、开通新饭卡、后台按手机号预先对好、解开），对上以后照饭堂与巡场原来的规则：
// 饭卡码的钥匙、菜单、负责人扫码登记（一人一餐一次）、巡场打卡；开关关着、没对上、不是负责人的拦下。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf } from '../src/shared/business-date';
import { hashPassword } from '../src/server/auth/password';
import { createEmployee } from '../src/server/modules/canteen';
import { employeeCodeKey, makeCanteenCode } from '../src/server/modules/canteen/code';
import { createStaff } from '../src/server/modules/staff';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const SECRET = 'staffmp-canteen-secret-0123456789abcdef-0123456789';
const TZ = 'Asia/Shanghai';
const today = businessDateOf(new Date(), TZ, 0);
const lunch = Date.parse(`${today}T12:00:00+08:00`);

let ctx: TestContext;
let staffApp: FastifyInstance;

async function s<T = any>(method: 'GET' | 'POST' | 'PUT', url: string, token?: string | null, payload?: unknown) {
  const res = await staffApp.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  return { status: res.statusCode, body: body as T };
}
const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(ctx.app, ctx.owner, method, url, payload);
/** 人事在后台把员工对上饭卡（第 4 批起员工自己只能「开通饭卡」，不再认旧饭堂账号密码） */
const adminLink = (staffId: number, employeeId: number) => admin('POST', '/api/admin/staffmp/canteen-links', { pairs: [{ staffId, employeeId }] });

/** 一位员工（系统账号）登录员工小程序，返回令牌与系统账号编号 */
async function staffLogin(username: string, displayName: string, phone?: string) {
  const id = await createStaff(ctx.sql, { username, displayName, role: 'clerk', password: PASSWORD, mustChangePassword: false });
  if (phone) await ctx.sql`INSERT INTO staff_profiles (staff_id, phone) VALUES (${id}, ${phone})`;
  const r = await s('POST', '/api/staffmp/auth/login', null, { username, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { id, token: r.body.token as string };
}

/** 饭堂名单里加一位（后台），设好密码（像在柚子饭堂网页上开通过一样） */
async function canteenEmployee(empNo: string, name: string, opts: { role?: 'staff' | 'cook' | 'manager'; departmentId?: number | null; phone?: string; password?: string } = {}) {
  const made = await admin('POST', '/api/erp/canteen/employees', { empNo, name, role: opts.role ?? 'staff', departmentId: opts.departmentId ?? null });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const id = made.body.employee.id as number;
  if (opts.password) await ctx.sql`UPDATE canteen_employees SET password_hash = ${await hashPassword(opts.password)}, activation_code = NULL, activation_expires_at = NULL WHERE id = ${id}`;
  if (opts.phone) await ctx.sql`UPDATE canteen_employees SET phone = ${opts.phone}, username = ${`u${empNo.toLowerCase()}`}, source = 'admin' WHERE id = ${id}`;
  return id;
}

let canteenDept: number;
let security: number;

beforeAll(async () => {
  ctx = await setup();
  const config = { ...ctx.config, canteen: { ...ctx.config.canteen, codeSecret: SECRET } };
  staffApp = await buildStaffMpApp(ctx.sql, config, { code2session: async (c) => `openid-${c}`, openCacheMs: 0, clock: () => lunch });
  canteenDept = Number((await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('员工食堂') RETURNING id`)[0]!.id);
  security = Number((await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('安保部') RETURNING id`)[0]!.id);
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工食堂关着', () => {
  it('不显示吃饭；吃饭的接口回「饭堂还没开张」', async () => {
    const a = await staffLogin('closed1', '关着时的同事');
    expect((await s('GET', '/api/staffmp/canteen/status', a.token)).body).toEqual({ open: false, linked: false, employee: null, currentMeal: null });
    expect((await s('GET', '/api/staffmp/me', a.token)).body.entries).not.toContain('canteen');
    const me = await s('GET', '/api/staffmp/canteen/me', a.token);
    expect([me.status, me.body.error.code]).toEqual([503, 'CANTEEN_CLOSED']);
  });
});

describe('对上饭卡', () => {
  beforeAll(async () => {
    expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: true } })).status).toBe(200);
    const s0 = (await admin('GET', '/api/erp/canteen/overview')).body.settings;
    expect((await admin('PUT', '/api/erp/canteen/settings', { ...s0, departmentId: canteenDept })).status).toBe(200);
  });

  it('没对上时：入口里有吃饭，吃饭的接口回「还没对上饭卡」', async () => {
    const a = await staffLogin('nolink1', '还没对上');
    expect((await s('GET', '/api/staffmp/canteen/status', a.token)).body).toEqual({ open: true, linked: false, employee: null, currentMeal: null });
    expect((await s('GET', '/api/staffmp/me', a.token)).body.entries).toContain('canteen');
    const me = await s('GET', '/api/staffmp/canteen/me', a.token);
    expect([me.status, me.body.error.code]).toEqual([409, 'CANTEEN_NOT_LINKED']);
  });

  it('第 4 批：输旧饭堂账号密码对上回 410（饭堂账号停用）；人事在后台对上的照用，码钥匙对得上；一张饭卡只对给一个人', async () => {
    const empId = await canteenEmployee('E201', '阿丽', { password: 'Fan-tang-2026' });
    const a = await staffLogin('alice2', '阿丽');
    const retired = await s('POST', '/api/staffmp/canteen/link', a.token, { account: 'E201', password: 'Fan-tang-2026' });
    expect([retired.status, retired.body.error.code]).toEqual([410, 'CANTEEN_WEB_RETIRED']);
    // 饭堂账号也不能再登录员工小程序（过渡期那条路第 4 批去掉了）：照普通的账号密码不对
    const viaCanteen = await s('POST', '/api/staffmp/auth/login', null, { username: 'E201', password: 'Fan-tang-2026' });
    expect([viaCanteen.status, viaCanteen.body.error.message]).toEqual([401, '手机号或密码不正确']);
    // 令牌照样能用，饭卡还没对上
    expect((await s('GET', '/api/staffmp/canteen/status', a.token)).body.linked).toBe(false);
    expect((await adminLink(a.id, empId)).body).toEqual({ linked: 1, skipped: 0 });
    expect((await s('GET', '/api/staffmp/canteen/status', a.token)).body).toEqual({
      open: true,
      linked: true,
      employee: { name: '阿丽', empNo: 'E201', role: 'staff' },
      currentMeal: { meal: 'lunch', date: today, checkedIn: false },
    });
    const me = await s('GET', '/api/staffmp/canteen/me', a.token);
    expect(me.status).toBe(200);
    expect(me.body.codeKey).toBe(employeeCodeKey(SECRET, empId, me.body.codeEpoch).toString('base64url'));
    expect(me.body.employee).toMatchObject({ id: empId, name: '阿丽', role: 'staff' });
    const b = await staffLogin('bob2', '冒名的');
    expect((await adminLink(b.id, empId)).body).toEqual({ linked: 0, skipped: 1 });
    expect((await s('GET', '/api/staffmp/canteen/status', b.token)).body.linked).toBe(false);
  });

  it('没登记过：开通一个普通员工的饭卡（工号用人事档案的，没有就 S + 编号）；再开通拒绝', async () => {
    const c = await staffLogin('carol2', '小卡');
    await ctx.sql`UPDATE staff_profiles SET emp_no = 'hr-0099' WHERE staff_id = ${c.id}`;
    await ctx.sql`INSERT INTO staff_profiles (staff_id, emp_no) VALUES (${c.id}, 'hr-0099') ON CONFLICT (staff_id) DO UPDATE SET emp_no = 'hr-0099'`;
    const made = await s('POST', '/api/staffmp/canteen/create', c.token, {});
    expect(made.body).toMatchObject({ open: true, linked: true, employee: { name: '小卡', empNo: 'HR-0099', role: 'staff' } });
    expect((await s('POST', '/api/staffmp/canteen/create', c.token, {})).body.error.code).toBe('CANTEEN_ALREADY_LINKED');
    const d = await staffLogin('dave2', '大卫');
    expect((await s('POST', '/api/staffmp/canteen/create', d.token, {})).body.employee.empNo).toBe(`S${d.id}`);
  });

  it('开通重试与同时点两次：落在同一张饭卡上，不多开一张（Codex 对 b077fbd 的 P2）', async () => {
    const cards = async (staffId: number) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM canteen_employees WHERE created_by = ${staffId}`)[0]!.n;
    // 上一次：饭堂那边饭卡已经建好（饭堂的 createEmployee 自己的事务已提交），记对上时出错
    const e = await staffLogin('erin2', '小艾');
    await ctx.sql`INSERT INTO staff_profiles (staff_id, emp_no) VALUES (${e.id}, 'HR-0200') ON CONFLICT (staff_id) DO UPDATE SET emp_no = 'HR-0200'`;
    const actor = { id: e.id, displayName: '小艾' } as never;
    const { employee: orphan } = await createEmployee(ctx.sql, { empNo: 'HR-0200', name: '小艾', role: 'staff', departmentId: null }, { actor, ip: '127.0.0.1' });
    const again = await s('POST', '/api/staffmp/canteen/create', e.token, {});
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ linked: true, employee: { empNo: 'HR-0200', name: '小艾' } });
    expect(await cards(e.id)).toBe(1);
    expect((await ctx.sql`SELECT 1 FROM staffmp_canteen_links WHERE staff_id = ${e.id} AND employee_id = ${orphan.id}`).length).toBe(1);
    // 两次请求同时到：一次对上；另一次要么也落在同一张上（200），要么看到已经对上（409「你已经对上一张饭卡了」）——只有一张饭卡、一条对上
    const f = await staffLogin('fay2', '小菲');
    // 同时点五次也只开一张（Codex 对 96d9707 的 P2）：前一次已经对上了，后一次选工号时照用这张（是自己开的、对上的是自己），不换个工号再开一张
    const both = await Promise.all([1, 2, 3, 4, 5].map(() => s('POST', '/api/staffmp/canteen/create', f.token, {})));
    expect(
      both.some((r) => r.status === 200 && r.body.employee?.empNo === `S${f.id}`),
      JSON.stringify(both),
    ).toBe(true);
    for (const r of both) expect(r.status === 200 || r.body.error?.code === 'CANTEEN_ALREADY_LINKED', JSON.stringify(r.body)).toBe(true);
    expect(await cards(f.id)).toBe(1);
    expect((await ctx.sql`SELECT 1 FROM staffmp_canteen_links WHERE staff_id = ${f.id}`).length).toBe(1);
    // 工号上是别人的饭卡（不是这个人开的）：照旧换用 S + 编号，不会对到别人的卡上
    const g = await staffLogin('gus2', '阿古');
    await canteenEmployee('HR-0300', '别人');
    await ctx.sql`INSERT INTO staff_profiles (staff_id, emp_no) VALUES (${g.id}, 'HR-0300') ON CONFLICT (staff_id) DO UPDATE SET emp_no = 'HR-0300'`;
    expect((await s('POST', '/api/staffmp/canteen/create', g.token, {})).body.employee.empNo).toBe(`S${g.id}`);
  });

  it('S + 编号上已经有一张别人开的、同名的普通员工饭卡：不对给他，换用下一个工号；都被用了就不开（Codex 对 e6c9954 的 P2）', async () => {
    const i = await staffLogin('ivy2', '小艾薇');
    const theirs = await canteenEmployee(`S${i.id}`, '小艾薇');
    const made = await s('POST', '/api/staffmp/canteen/create', i.token, {});
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.employee.empNo).toBe(`S${i.id}-2`);
    expect((await ctx.sql`SELECT 1 FROM staffmp_canteen_links WHERE employee_id = ${theirs}`).length).toBe(0);
    const [link] = await ctx.sql<{ employeeId: number }[]>`SELECT employee_id FROM staffmp_canteen_links WHERE staff_id = ${i.id}`;
    expect(Number(link!.employeeId)).not.toBe(theirs);
    // 档案工号、S + 编号、-2…-5 都是别人的：409，一张也不开、不对上
    const j = await staffLogin('jay2', '阿杰');
    for (const no of [`S${j.id}`, ...[2, 3, 4, 5].map((n) => `S${j.id}-${n}`)]) await canteenEmployee(no, '阿杰');
    const none = await s('POST', '/api/staffmp/canteen/create', j.token, {});
    expect([none.status, none.body.error?.code]).toEqual([409, 'CANTEEN_EMP_NO_TAKEN']);
    expect((await ctx.sql`SELECT 1 FROM staffmp_canteen_links WHERE staff_id = ${j.id}`).length).toBe(0);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM canteen_employees WHERE created_by = ${j.id}`)[0]!.n).toBe(0);
  });

  it('首次登录没改密码、没选新岗位的：吃饭与巡场的接口一律不放行（直接调接口也拿不到码钥匙）（Codex 对 b077fbd 的 P1）', async () => {
    const h = await staffLogin('hank2', '阿汉');
    expect((await s('POST', '/api/staffmp/canteen/create', h.token, {})).status).toBe(200);
    await ctx.sql`UPDATE staff SET must_change_password = true WHERE id = ${h.id}`;
    for (const url of ['/api/staffmp/canteen/me', '/api/staffmp/canteen/status', '/api/staffmp/canteen/patrol/day']) {
      const r = await s('GET', url, h.token);
      expect([url, r.status, r.body.error?.code]).toEqual([url, 403, 'PASSWORD_CHANGE_REQUIRED']);
    }
    await ctx.sql`UPDATE staff SET must_change_password = false, needs_position = true WHERE id = ${h.id}`;
    const r = await s('GET', '/api/staffmp/canteen/me', h.token);
    expect([r.status, r.body.error?.code]).toEqual([403, 'POSITION_REQUIRED']);
    await ctx.sql`UPDATE staff SET needs_position = false WHERE id = ${h.id}`;
    expect((await s('GET', '/api/staffmp/canteen/me', h.token)).status).toBe(200);
  });

  it('后台：按手机号给出候选、一键对上、解开', async () => {
    const empId = await canteenEmployee('E301', '小林', { phone: '13900000301' });
    const l = await staffLogin('lin3', '小林', '13900000301');
    const rows = (await admin('GET', '/api/admin/staffmp/canteen-links')).body as any[];
    const row = rows.find((r) => r.staffId === l.id);
    expect(row).toMatchObject({ linked: null, suggestion: { employeeId: empId, name: '小林', empNo: 'E301' } });
    expect((await admin('POST', '/api/admin/staffmp/canteen-links', { pairs: [{ staffId: l.id, employeeId: empId }] })).body).toEqual({ linked: 1, skipped: 0 });
    expect((await s('GET', '/api/staffmp/canteen/status', l.token)).body.linked).toBe(true);
    // 已经对上的再对一次跳过
    expect((await admin('POST', '/api/admin/staffmp/canteen-links', { pairs: [{ staffId: l.id, employeeId: empId }] })).body).toEqual({ linked: 0, skipped: 1 });
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/staffmp/canteen-links')).status).toBe(403);
    const epoch = async () => (await ctx.sql<{ e: number }[]>`SELECT code_epoch AS e FROM canteen_employees WHERE id = ${empId}`)[0]!.e;
    const before = await epoch();
    expect((await admin('POST', `/api/admin/staffmp/canteen-links/${l.id}/unlink`)).body).toEqual({ ok: true, unlinked: true });
    expect((await s('GET', '/api/staffmp/canteen/status', l.token)).body.linked).toBe(false);
    // 解开以后这张饭卡的码钥匙作废：对错的手机上存着的离线也亮不出能用的码
    expect(await epoch()).toBe(before + 1);
  });

  it('后台：只有人事权限的只看、只动自己门店范围里的员工，不列总裁', async () => {
    const hrId = await createStaff(ctx.sql, { username: 'hr5', displayName: '人事小钱', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET position = 'hr.lead', needs_position = false, position_chosen_at = NULL WHERE id = ${hrId}`;
    const hr = await login(ctx.app, 'hr5');
    const [entity] = await ctx.sql<{ id: number }[]>`SELECT entity_id AS id FROM stores WHERE id = 1`;
    const [store2] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('LH', '罗湖店', ${entity!.id}) RETURNING id`;
    const far = await staffLogin('far5', '罗湖的同事', '13900000505');
    await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${far.id}, ${store2!.id})`;
    const farEmp = await canteenEmployee('E505', '罗湖的同事', { phone: '13900000505' });
    const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE role = 'owner' ORDER BY id LIMIT 1`;

    const hrRows = (await api(ctx.app, hr, 'GET', '/api/admin/staffmp/canteen-links')).body as any[];
    expect(hrRows.some((r) => r.staffId === far.id)).toBe(false);
    expect(hrRows.some((r) => r.staffId === owner!.id)).toBe(false);
    const allRows = (await admin('GET', '/api/admin/staffmp/canteen-links')).body as any[];
    expect(allRows.find((r) => r.staffId === far.id)).toMatchObject({ suggestion: { employeeId: farEmp } });

    const linkFar = await api(ctx.app, hr, 'POST', '/api/admin/staffmp/canteen-links', { pairs: [{ staffId: far.id, employeeId: farEmp }] });
    expect(linkFar.status).toBe(404);
    expect((await s('GET', '/api/staffmp/canteen/status', far.token)).body.linked).toBe(false);
    // 总裁对上以后，人事也解不开
    expect((await admin('POST', '/api/admin/staffmp/canteen-links', { pairs: [{ staffId: far.id, employeeId: farEmp }] })).body).toEqual({ linked: 1, skipped: 0 });
    expect((await api(ctx.app, hr, 'POST', `/api/admin/staffmp/canteen-links/${far.id}/unlink`)).status).toBe(404);
    expect((await s('GET', '/api/staffmp/canteen/status', far.token)).body.linked).toBe(true);
  });
});

describe('对上以后：菜单、负责人扫码、巡场', () => {
  let boss: { id: number; token: string };
  let eater: { id: number; token: string; empId: number };

  beforeAll(async () => {
    const bossEmp = await canteenEmployee('M001', '食堂负责人', { role: 'manager', departmentId: canteenDept, password: 'Fan-tang-2026' });
    boss = await staffLogin('boss4', '食堂负责人');
    // 8.2.44 起核餐认 WCP 岗位（出品部，canteen.checkin），不再看饭卡上的「食堂负责人」（员工小程序 1.8.1）
    await ctx.sql`UPDATE staff SET position = 'kitchen.lead' WHERE id = ${boss.id}`;
    await adminLink(boss.id, bossEmp);
    expect(bossEmp).toBeGreaterThan(0);
    const empId = await canteenEmployee('E401', '吃饭的人', { password: 'Fan-tang-2026' });
    const e = await staffLogin('eater4', '吃饭的人');
    await adminLink(e.id, empId);
    eater = { ...e, empId };
  });

  it('负责人有「扫码登记」；普通员工没有，也扫不了', async () => {
    expect((await s('GET', '/api/staffmp/me', boss.token)).body.entries).toEqual(expect.arrayContaining(['canteen', 'canteenScan']));
    expect((await s('GET', '/api/staffmp/me', eater.token)).body.entries).not.toContain('canteenScan');
    const no = await s('POST', '/api/staffmp/canteen/checkins', eater.token, { clientKey: randomUUID(), employeeId: eater.empId });
    expect(no.status).toBe(403);
  });

  it('负责人扫员工的饭卡码：记一笔；再扫是「已经打过卡啦」；今天的人数跟着变', async () => {
    const me = (await s('GET', '/api/staffmp/canteen/me', eater.token)).body;
    const code = makeCanteenCode(SECRET, eater.empId, me.codeEpoch, lunch);
    const first = await s('POST', '/api/staffmp/canteen/checkins', boss.token, { clientKey: randomUUID(), code, scannedAt: new Date(lunch).toISOString() });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.status).toBe('ok');
    const again = await s('POST', '/api/staffmp/canteen/checkins', boss.token, { clientKey: randomUUID(), code, scannedAt: new Date(lunch).toISOString() });
    expect(again.body.status).toBe('already');
    // 首页此刻卡：这一餐打过卡了
    expect((await s('GET', '/api/staffmp/canteen/status', eater.token)).body.currentMeal).toEqual({ meal: 'lunch', date: today, checkedIn: true });
    expect((await s('GET', '/api/staffmp/canteen/today', boss.token)).status).toBe(200);
    expect((await s('GET', '/api/staffmp/canteen/people?q=吃饭', boss.token)).body.length).toBeGreaterThan(0);
  });

  it('菜单与点赞照饭堂的', async () => {
    expect((await s('GET', `/api/staffmp/canteen/menus?from=${today}&to=${today}`, eater.token)).status).toBe(200);
  });

  it('巡场部门的人：入口里有巡场，看得到今天、扫得了场所码', async () => {
    const guardEmp = await canteenEmployee('A501', '保安老张', { departmentId: security, password: 'Fan-tang-2026' });
    const g = await staffLogin('guard5', '保安老张');
    // 8.2.44 起饭卡对上了 WCP 账号的巡场只认保安部（组织架构的岗位），不再看饭堂名单里的部门
    await ctx.sql`UPDATE staff SET position = 'security.staff' WHERE id = ${g.id}`;
    await adminLink(g.id, guardEmp);
    const set = (await admin('GET', '/api/erp/patrol/settings')).body;
    expect((await admin('PUT', '/api/erp/patrol/settings', { departmentIds: [security], viewerIds: [], rev: set.rev })).status).toBe(200);
    const point = (await admin('POST', '/api/erp/patrol/points', { clientKey: randomUUID(), name: '北门停车场', area: '' })).body.point;
    expect((await s('GET', '/api/staffmp/me', g.token)).body.entries).toContain('patrol');
    expect((await s('GET', '/api/staffmp/me', eater.token)).body.entries).not.toContain('patrol');
    const day = await s('GET', '/api/staffmp/canteen/patrol/day', g.token);
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    const scanned = await s('POST', '/api/staffmp/canteen/patrol/checkins', g.token, { clientKey: randomUUID(), code: point.token, employeeId: guardEmp, scannedAt: new Date(lunch).toISOString() });
    expect(scanned.status, JSON.stringify(scanned.body)).toBe(200);
    // 不是巡场部门的扫不了（巡场原来的规则）
    const no = await s('POST', '/api/staffmp/canteen/patrol/checkins', eater.token, { clientKey: randomUUID(), code: point.token, employeeId: eater.empId });
    expect(no.status).toBeGreaterThanOrEqual(400);
  });

  it('8.3.3 主线（店主 2026-12-01「超级管理员应该是没有受限制权限的」）：有 patrol.manage 的能扫码、有 patrol.read 的能看任何一天；普通员工照旧锁着', async () => {
    const point = (await admin('POST', '/api/erp/patrol/points', { clientKey: randomUUID(), name: '南门花园', area: '' })).body.point;
    const yesterday = new Date(Date.parse(`${today}T12:00:00+08:00`) - 86_400_000).toISOString().slice(0, 10);
    // 技术支持部（全部权限）：饭卡对上了、不在保安部
    const techEmp = await canteenEmployee('A601', '技术小林', { password: 'Fan-tang-2026' });
    const tech = await staffLogin('tech6', '技术小林');
    await ctx.sql`UPDATE staff SET position = 'tech.staff' WHERE id = ${tech.id}`;
    await adminLink(tech.id, techEmp);
    expect((await s('GET', '/api/staffmp/me', tech.token)).body.entries).toEqual(expect.arrayContaining(['patrol', 'patrolLog']));
    const old = await s('GET', `/api/staffmp/canteen/patrol/day?date=${yesterday}`, tech.token);
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    expect(old.body.canViewHistory).toBe(true);
    const scanned = await s('POST', '/api/staffmp/canteen/patrol/checkins', tech.token, { clientKey: randomUUID(), code: point.token, employeeId: techEmp, scannedAt: new Date(lunch).toISOString() });
    expect(scanned.status, JSON.stringify(scanned.body)).toBe(200);
    // 1.10.0（店主 2026-12-04）：安保巡场只给保安部与高级权限部门（总裁、技术支持部、总经办）。
    // 人力行政部负责人默认有 patrol.read（后台网页照旧能看），小程序里模块打不开：格子锁着，接口 403
    const hrEmp = await canteenEmployee('A602', '人事老陈', { password: 'Fan-tang-2026' });
    const hr = await staffLogin('hr6', '人事老陈');
    await ctx.sql`UPDATE staff SET position = 'hr.lead' WHERE id = ${hr.id}`;
    await adminLink(hr.id, hrEmp);
    const hrEntries = (await s('GET', '/api/staffmp/me', hr.token)).body.entries;
    expect(hrEntries).toContain('patrolHubLocked');
    expect(hrEntries).not.toContain('patrolLog');
    expect(hrEntries).not.toContain('patrol');
    const hrDay = await s('GET', `/api/staffmp/canteen/patrol/day?date=${yesterday}`, hr.token);
    expect([hrDay.status, hrDay.body.error?.message]).toEqual([403, expect.stringContaining('保安部')]);
    expect((await s('POST', '/api/staffmp/canteen/patrol/checkins', hr.token, { clientKey: randomUUID(), code: point.token, employeeId: hrEmp })).status).toBe(403);
    // 总经办（高级权限部门）：模块打得开；默认有 patrol.read、没有 patrol.manage —— 能看任何一天，不能扫
    const gmoEmp = await canteenEmployee('A603', '总经办小周', { password: 'Fan-tang-2026' });
    const gmo = await staffLogin('gmo6', '总经办小周');
    await ctx.sql`UPDATE staff SET position = 'gmo' WHERE id = ${gmo.id}`;
    await adminLink(gmo.id, gmoEmp);
    const gmoEntries = (await s('GET', '/api/staffmp/me', gmo.token)).body.entries;
    expect(gmoEntries).toEqual(expect.arrayContaining(['patrolHub', 'patrolLog']));
    expect(gmoEntries).not.toContain('patrol');
    expect((await s('GET', `/api/staffmp/canteen/patrol/day?date=${yesterday}`, gmo.token)).status).toBe(200);
    expect((await s('POST', '/api/staffmp/canteen/patrol/checkins', gmo.token, { clientKey: randomUUID(), code: point.token, employeeId: gmoEmp })).status).toBe(403);
    expect((await s('GET', '/api/staffmp/me', tech.token)).body.entries).toContain('patrolHub');
    // 普通员工：入口锁着，看、扫都不行
    expect((await s('GET', '/api/staffmp/me', eater.token)).body.entries).toContain('patrolLocked');
    expect((await s('GET', '/api/staffmp/canteen/patrol/day', eater.token)).status).toBe(403);
  });

  it('1.10.0 员工食堂（店主 2026-12-04）：只有出品部与高级权限部门打得开；里面看一星期的用餐人数，改菜单、核餐照旧要各自的权限', async () => {
    // 出品部员工：模块打得开，有扫码核餐，没有改菜单（仅出品部负责人可改菜单）
    const cookEmp = await canteenEmployee('A701', '出品小吴', { password: 'Fan-tang-2026' });
    const cook = await staffLogin('cook7', '出品小吴');
    await ctx.sql`UPDATE staff SET position = 'kitchen.staff' WHERE id = ${cook.id}`;
    await adminLink(cook.id, cookEmp);
    const cookEntries = (await s('GET', '/api/staffmp/me', cook.token)).body.entries as string[];
    expect(cookEntries).toEqual(expect.arrayContaining(['canteenHub', 'canteenScan', 'patrolHubLocked']));
    expect(cookEntries).not.toContain('canteenMenuEdit');
    const counts = await s('GET', '/api/staffmp/canteen/counts', cook.token);
    expect(counts.status, JSON.stringify(counts.body)).toBe(200);
    expect(counts.body.today).toBe(today);
    expect(counts.body.days).toHaveLength(7);
    expect(counts.body.days[0].date).toBe(today);
    const dates: string[] = counts.body.days.map((d: { date: string }) => d.date);
    expect(dates).toEqual(dates.slice().sort().reverse());
    const [lunchToday] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM canteen_checkins WHERE meal_date = ${today} AND meal = 'lunch' AND voided_at IS NULL`;
    expect(counts.body.days[0].counts.lunch).toBe(lunchToday!.n);
    expect(counts.body.meals.length).toBeGreaterThan(0);
    // 人力行政部负责人：柚子信箱有（在人事），员工食堂锁着、用餐人数 403
    const hrEmp = await canteenEmployee('A702', '人事小钱', { password: 'Fan-tang-2026' });
    const hr = await staffLogin('hr7', '人事小钱');
    await ctx.sql`UPDATE staff SET position = 'hr.lead' WHERE id = ${hr.id}`;
    await adminLink(hr.id, hrEmp);
    const hrEntries = (await s('GET', '/api/staffmp/me', hr.token)).body.entries;
    expect(hrEntries).toEqual(expect.arrayContaining(['canteenHubLocked', 'canteenMailbox']));
    expect(hrEntries).not.toContain('canteenHub');
    const hrCounts = await s('GET', '/api/staffmp/canteen/counts', hr.token);
    expect([hrCounts.status, hrCounts.body.error?.message]).toEqual([403, expect.stringContaining('出品部')]);
    // 别的部门在岗位权限里另外给了核餐：模块打不开，核餐的接口照样 403
    await ctx.sql`UPDATE staff SET permission_adjust = '{"add":["canteen.checkin","canteen.menu"],"remove":[]}'::jsonb WHERE id = ${hr.id}`;
    const hr2 = await s('POST', '/api/staffmp/auth/login', null, { username: 'hr7', password: PASSWORD });
    const tok = hr2.body.token ?? hr.token;
    expect((await s('GET', '/api/staffmp/me', tok)).body.entries).not.toContain('canteenScan');
    expect((await s('GET', '/api/staffmp/canteen/today', tok)).status).toBe(403);
    // 总经办（高级权限部门）：员工食堂也打得开
    const gmoEmp = await canteenEmployee('A703', '总经办小孙', { password: 'Fan-tang-2026' });
    const gmo = await staffLogin('gmo7', '总经办小孙');
    await ctx.sql`UPDATE staff SET position = 'gmo' WHERE id = ${gmo.id}`;
    await adminLink(gmo.id, gmoEmp);
    expect((await s('GET', '/api/staffmp/me', gmo.token)).body.entries).toContain('canteenHub');
    expect((await s('GET', '/api/staffmp/canteen/counts', gmo.token)).status).toBe(200);
  });
});

// 8.2.44 WCP 应用工作台第 2 批（店主 2026-11-30，docs/V8244_WCP_APP_PERMS.md）：柚子饭堂的职责改按 WCP 岗位给。
//   · 出品部负责人、员工有「改菜单」「核餐」，人力行政部负责人、员工有「柚子信箱」（迁移 781 的建议权限）；
//   · 人事只有柚子信箱权限的也能在后台看、回信箱，饭堂别的接口进不去；员工发一条留言，人事收到 WCP 通知（总裁不发）；
//   · 巡场：饭卡对上了 WCP 账号的只认保安部；8.2.47 起还没对上的一律不能（去掉了按巡场部门的过渡）；
//   · 8.2.47：饭卡上旧的饭堂角色（负责人、厨师）不再给职责，职责只看 WCP 岗位权限。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { canteenDutiesOf } from '../src/shared/canteen';
import { patrolAccess } from '../src/server/modules/patrol';
import { submitFeedback } from '../src/server/modules/canteen/feedback';
import type { CanteenSessionEmployee } from '../src/server/modules/canteen';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
/** 这几位都是普通岗位，没有 patrol.read / patrol.manage（有的见 tests/staffmp-canteen.test.ts，8.3.3） */
const NO_PERMS = { read: false, manage: false };
const owner = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(ctx.app, ctx.owner, method, url, payload);
const permissionsOf = async (phone: string) => ((await api(ctx.app, await login(ctx.app, phone), 'GET', '/api/auth/me')).body as { permissions: string[] }).permissions;

async function account(phone: string, displayName: string, position: string) {
  const r = await owner<{ id: number }>('POST', '/api/staff', { phone, displayName, position, empNo: null, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${r.body.id}`;
  return Number(r.body.id);
}

async function card(empNo: string, name: string, departmentId: number | null, staffId: number | null, role: 'staff' | 'manager' = 'staff') {
  const made = await owner('POST', '/api/erp/canteen/employees', { empNo, name, role, departmentId });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const id = Number(made.body.employee.id);
  if (staffId !== null) await ctx.sql`INSERT INTO staffmp_canteen_links (staff_id, employee_id, method, linked_by) VALUES (${staffId}, ${id}, 'admin', ${ctx.ownerId})`;
  return id;
}

beforeAll(async () => {
  ctx = await setup();
  expect((await owner('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: true } })).status).toBe(200);
});
afterAll(async () => {
  await ctx?.close();
});

test('柚子饭堂的职责按 WCP 岗位（8.2.44）', async ({ step }) => {
  await step('出品部有改菜单、核餐；人力行政部有柚子信箱；前厅都没有', async () => {
    await account('13800000101', '出品员工', 'kitchen.staff');
    await account('13800000102', '出品主管', 'kitchen.lead');
    await account('13800000103', '人事员工', 'hr.staff');
    await account('13800000104', '前厅员工', 'front.staff');
    expect(canteenDutiesOf(await permissionsOf('13800000101'))).toEqual({ menu: false, checkin: true, mailbox: false });
    expect(canteenDutiesOf(await permissionsOf('13800000102'))).toEqual({ menu: true, checkin: true, mailbox: false });
    expect(canteenDutiesOf(await permissionsOf('13800000103'))).toEqual({ menu: false, checkin: false, mailbox: true });
    expect(canteenDutiesOf(await permissionsOf('13800000104'))).toEqual({ menu: false, checkin: false, mailbox: false });
  });
  await step('出品部负责人可在后台看菜单、改开饭时间，但碰不了名单/记录/设置/终端/信箱；出品部普通员工都不行', async () => {
    const staffToken = await login(ctx.app, '13800000101');
    const leadToken = await login(ctx.app, '13800000102');

    // 出品部负责人：菜单与开饭时间放行
    expect((await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/menus?from=2026-12-14&to=2026-12-20')).status).toBe(200);
    const mealsRes = await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/meals');
    expect(mealsRes.status, JSON.stringify(mealsRes.body)).toBe(200);
    const savedMeals = await api(ctx.app, leadToken, 'PUT', '/api/erp/canteen/meals', { meals: mealsRes.body });
    expect(savedMeals.status, JSON.stringify(savedMeals.body)).toBe(200);

    // 出品部负责人：其他管理接口一律 403
    expect((await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/overview')).status).toBe(403);
    expect((await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/settings')).status).toBe(403);
    expect((await api(ctx.app, leadToken, 'PUT', '/api/erp/canteen/settings', {})).status).toBe(403);
    expect((await api(ctx.app, leadToken, 'POST', '/api/erp/canteen/department', { name: '测试部门' })).status).toBe(403);
    expect((await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/employees')).status).toBe(403);
    expect((await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/checkins')).status).toBe(403);
    expect((await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/terminals')).status).toBe(403);
    expect((await api(ctx.app, leadToken, 'GET', '/api/erp/canteen/feedback')).status).toBe(403);

    // 出品部普通员工：菜单与开饭时间一律 403
    expect((await api(ctx.app, staffToken, 'GET', '/api/erp/canteen/menus?from=2026-12-14&to=2026-12-20')).status).toBe(403);
    expect((await api(ctx.app, staffToken, 'POST', '/api/erp/canteen/menus/import/preview', {})).status).toBe(403);
    expect((await api(ctx.app, staffToken, 'POST', '/api/erp/canteen/menus/import', {})).status).toBe(403);
    expect((await api(ctx.app, staffToken, 'GET', '/api/erp/canteen/meals')).status).toBe(403);
    expect((await api(ctx.app, staffToken, 'PUT', '/api/erp/canteen/meals', { meals: mealsRes.body })).status).toBe(403);
  });
  await step('人事只有柚子信箱：后台信箱能看、能回，饭堂别的接口不行；员工发留言，人事收到 WCP 通知（总裁不发）', async () => {
    const hr = await login(ctx.app, '13800000103');
    const emp = await card('YZ01', '小留言', null, null);
    const me = { id: emp, empNo: 'YZ01', name: '小留言', role: 'staff', avatar: '', departmentId: null, codeEpoch: 1 } as CanteenSessionEmployee;
    const sent = await submitFeedback(ctx.sql, me, { clientKey: randomUUID(), kind: 'wish', content: '想要一台咖啡机' }, ctx.config.timezone);
    const notes = await ctx.sql<{ staffId: number; title: string; body: string }[]>`
      SELECT staff_id, title, body FROM oa_notifications WHERE ref_type = 'canteen_mailbox' ORDER BY staff_id`;
    const [hrStaff] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = '13800000103'`;
    expect(notes.map((n) => Number(n.staffId))).toEqual([Number(hrStaff!.id)]);
    expect(notes[0]).toMatchObject({ title: '柚子信箱有新留言', body: '小留言：想要一台咖啡机' });

    const list = await api(ctx.app, hr, 'GET', '/api/erp/canteen/feedback');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.rows.map((r: { id: number }) => r.id)).toContain(sent.id);
    const reply = await api(ctx.app, hr, 'POST', `/api/erp/canteen/feedback/${sent.id}/reply`, { clientKey: randomUUID(), reply: '收到，柚子去问问' });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect((await api(ctx.app, hr, 'GET', '/api/erp/canteen/overview')).status).toBe(403);
    expect((await api(ctx.app, hr, 'GET', '/api/erp/canteen/employees')).status).toBe(403);
    // 出品部没有信箱
    expect((await api(ctx.app, await login(ctx.app, '13800000101'), 'GET', '/api/erp/canteen/feedback')).status).toBe(403);
  });
});

describe('巡场只认保安部（8.2.44；8.2.47 去掉过渡）', () => {
  it('对上了 WCP 账号的按岗位；还没对上的不能巡场、不能看（巡场部门、指定能看记录的人不再认）', async () => {
    const [dept] = await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('旧安保部') RETURNING id`;
    const deptId = Number(dept!.id);
    const legacy = await card('AB01', '旧保安', deptId, null);
    const viewer = await card('AB02', '旧组长', null, null);
    // 在旧巡场部门里、但已经对上前厅的 WCP 账号：按岗位，不能巡
    const movedOn = await card('AB03', '调去前厅', deptId, await account('13800000201', '调去前厅', 'front.staff'));
    const guard = await card('AB04', '新保安', null, await account('13800000202', '新保安', 'security.staff'));
    const lead = await card('AB05', '保安组长', null, await account('13800000203', '保安组长', 'security.lead'));
    const settings = (await owner('GET', '/api/erp/patrol/settings')).body;
    // 旧页面还带着这两项：不认、不存
    const saved = await owner('PUT', '/api/erp/patrol/settings', { departmentIds: [deptId], viewerIds: [viewer], rev: settings.rev });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    expect(await patrolAccess(ctx.sql, legacy, NO_PERMS)).toEqual({ scan: false, view: false });
    expect(await patrolAccess(ctx.sql, viewer, NO_PERMS)).toEqual({ scan: false, view: false });
    expect(await patrolAccess(ctx.sql, movedOn, NO_PERMS)).toEqual({ scan: false, view: false });
    expect(await patrolAccess(ctx.sql, guard, NO_PERMS)).toEqual({ scan: true, view: false });
    expect(await patrolAccess(ctx.sql, lead, NO_PERMS)).toEqual({ scan: true, view: true });
    // 设置页的「能巡场的」：新保安 + 保安组长
    expect((await owner('GET', '/api/erp/patrol/settings')).body.patrolStaffCount).toBe(2);
  });
});

describe('旧的饭堂角色不再给职责（8.2.47）', () => {
  it('饭卡上是「食堂负责人」、WCP 岗位在前厅：没有改菜单、核餐、柚子信箱；后台也不再让选角色', async () => {
    const staffId = await account('13800000701', '原食堂负责人', 'front.staff');
    const emp = await card('MG01', '原食堂负责人', null, staffId, 'manager');
    expect((await ctx.sql<{ role: string }[]>`SELECT role FROM canteen_employees WHERE id = ${emp}`)[0]!.role).toBe('manager');
    expect(canteenDutiesOf(await permissionsOf('13800000701'))).toEqual({ menu: false, checkin: false, mailbox: false });
    // 概览不再数负责人、厨师
    const o = (await owner('GET', '/api/erp/canteen/overview')).body;
    expect(o.people).not.toHaveProperty('managers');
    expect(o.people).not.toHaveProperty('cooks');
  });
});

describe('人事管员工账号与岗位权限（8.2.44，店主「人事要给员工账号管理和岗位权限」）', () => {
  it('人力行政部负责人能开、改普通账号，能调岗位权限；碰不了总裁、技术支持部的账号，加不了「修改经营规则」', async () => {
    await account('13800000301', '人事主管', 'hr.lead');
    const hr = await login(ctx.app, '13800000301');
    const perms = await permissionsOf('13800000301');
    expect(perms).toEqual(expect.arrayContaining(['staff.manage', 'positions.manage']));
    expect(perms).not.toContain('settings.manage');

    // 开普通账号可以；开技术支持部、总裁的不行
    const ok = await api(ctx.app, hr, 'POST', '/api/staff', { phone: '13800000302', displayName: '新前厅', position: 'front.staff', empNo: null, password: PASSWORD });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect((await api(ctx.app, hr, 'POST', '/api/staff', { phone: '13800000303', displayName: '想当技术', position: 'tech.staff', empNo: null, password: PASSWORD })).status).toBe(403);
    expect((await api(ctx.app, hr, 'POST', '/api/staff', { phone: '13800000304', displayName: '想当总裁', position: 'president', empNo: null, password: PASSWORD })).status).toBe(403);
    // 把普通账号改成技术支持部不行；重置总裁的密码不行；给总裁办离职不行
    const newId = Number(ok.body.id);
    expect((await api(ctx.app, hr, 'PUT', `/api/staff/${newId}`, { displayName: '新前厅', active: true, position: 'tech.lead' })).status).toBe(403);
    expect((await api(ctx.app, hr, 'POST', `/api/staff/${ctx.ownerId}/reset-password`)).status).toBe(403);
    const [prof] = await ctx.sql<{ version: number }[]>`SELECT version FROM staff_profiles WHERE staff_id = ${ctx.ownerId}`;
    const leave = await api(ctx.app, hr, 'POST', `/api/oa/employees/${ctx.ownerId}/leave`, { leaveDate: '2026-11-30', version: prof?.version ?? 0 });
    expect(leave.status, JSON.stringify(leave.body)).toBe(403);
    // 员工小程序的开关照旧只有总裁能改
    expect((await api(ctx.app, hr, 'PUT', '/api/admin/staffmp/settings', { enabled: true })).status).toBe(403);
    // 改自己的姓名可以（不会被「不能取消自己的总裁」挡住）
    const [me] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = '13800000301'`;
    expect((await api(ctx.app, hr, 'PUT', `/api/staff/${me!.id}`, { displayName: '人事主管甲', active: true })).status).toBe(200);

    // 岗位权限：能给前厅员工加一项；加「修改经营规则」不行
    const view = (await api(ctx.app, hr, 'GET', '/api/admin/position-catalog')).body as {
      departments: { positions: { key: string; suggested: string[]; version: string }[] }[];
    };
    const front = view.departments.flatMap((d) => d.positions).find((p) => p.key === 'front.staff')!;
    const saved = await api(ctx.app, hr, 'PUT', '/api/admin/position-catalog/front.staff', { permissions: [...front.suggested, 'ledger.readHistory'], version: front.version });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const after = (await api(ctx.app, hr, 'GET', '/api/admin/position-catalog')).body as typeof view;
    const front2 = after.departments.flatMap((d) => d.positions).find((p) => p.key === 'front.staff')!;
    expect((await api(ctx.app, hr, 'PUT', '/api/admin/position-catalog/front.staff', { permissions: [...front2.suggested, 'settings.manage'], version: front2.version })).status).toBe(400);
  });
});

test('Codex 审查 #99 的修正（8.2.45）', async ({ step }) => {
  await step('人事调不了别的店的员工的门店（不然挂过来就能改账号、重置密码）', async () => {
    await account('13800000401', '甲店人事', 'hr.lead');
    const hr = await login(ctx.app, '13800000401');
    const [b] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('HB2', '乙店', 1) RETURNING id`;
    const other = await account('13800000402', '乙店前厅', 'front.staff');
    await ctx.sql`DELETE FROM staff_stores WHERE staff_id = ${other}`;
    await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${other}, ${b!.id})`;
    const r = await api(ctx.app, hr, 'PUT', `/api/staff/${other}/stores`, { storeIds: [1] });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect((await api(ctx.app, hr, 'POST', `/api/staff/${other}/reset-password`)).status).not.toBe(200);
    // 本店的员工照样能调
    const mine = await account('13800000403', '甲店前厅', 'front.staff');
    expect((await api(ctx.app, hr, 'PUT', `/api/staff/${mine}/stores`, { storeIds: [1] })).status).toBe(200);
  });
  await step('自己选成人力行政部负责人、后台还没核实的：没有管理员工账号与岗位权限，也不算管组织架构', async () => {
    const id = await account('13800000501', '自选人事', 'front.staff');
    await ctx.sql`UPDATE staff SET position = 'hr.lead', position_chosen_at = now() WHERE id = ${id}`;
    const perms = await permissionsOf('13800000501');
    expect(perms).toContain('hr.org');
    expect(perms).not.toContain('staff.manage');
    expect(perms).not.toContain('positions.manage');
    expect(perms).not.toContain('hr.importCrossDept');
    // 登录回复里的权限与之后每次请求一致（Codex 审查 #101）：页面不会显示能用、点了却 403
    const loginRes = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: '13800000501', password: PASSWORD } });
    expect(loginRes.json().permissions).not.toContain('staff.manage');
    expect(loginRes.json().permissions).not.toContain('hr.importCrossDept');
    expect(loginRes.json().permissions).toContain('hr.org');
    const hr = await login(ctx.app, '13800000501');
    // 能看（有「看审计」），不能改
    expect((await api(ctx.app, hr, 'PUT', '/api/admin/position-catalog/front.staff', { permissions: ['guide.view'], version: 'x' })).status).toBe(403);
    expect((await api(ctx.app, hr, 'POST', `/api/staff/${ctx.ownerId}/reset-password`)).status).toBe(403);
    // 总裁在后台把岗位给一次（换岗位清掉自选标记）以后才生效
    const s = (await owner<{ id: number; displayName: string }[]>('GET', '/api/staff')).body.find((x) => x.id === id)!;
    expect((await owner('PUT', `/api/staff/${id}`, { displayName: s.displayName, active: true, position: 'front.staff' })).status).toBe(200);
    expect((await owner('PUT', `/api/staff/${id}`, { displayName: s.displayName, active: true, position: 'hr.lead' })).status).toBe(200);
    expect(await permissionsOf('13800000501')).toEqual(expect.arrayContaining(['staff.manage', 'positions.manage', 'hr.importCrossDept']));
  });
  await step('还在用旧岗位的店总也收得到柚子信箱的新留言提醒', async () => {
    const { mailboxHolders } = await import('../src/server/modules/canteen/mailbox-notify');
    const { createStaff } = await import('../src/server/modules/staff');
    const mgr = await createStaff(ctx.sql, { username: 'legacy_mgr', displayName: '旧店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET needs_position = false WHERE id = ${mgr}`;
    expect(await mailboxHolders(ctx.sql)).toContain(Number(mgr));
  });
});

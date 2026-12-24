// 8.2.41 账号与组织（店主 2026-11-30，docs/V8241_ACCOUNTS.md）：
//   · 新建部门自带「负责人」「员工」两个岗位（原来没有岗位可选）；迁移 777 给已经建过的部门补上；改名、删除跟着部门；
//   · 保安部只有巡场（WCP 里按岗位能巡），技术支持部在平台上的权限等同超级管理员；
//   · 组织里的账号用手机号当登录账号（添加员工填手机号、姓名、工号），改手机号登录账号跟着改；登录写手机号，老账号名照旧认。
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { ALL_PERMISSIONS } from '../src/shared/permissions';
import { CUSTOM_DEFAULTS } from '../src/shared/positions';
import type { OrgOverview, StaffImportPreview } from '../src/shared/oa';
import type { PositionCatalogView } from '../src/shared/admin';
import type { StaffRecord } from '../src/shared/types';
import { patrolAccess } from '../src/server/modules/patrol';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let staffApp: FastifyInstance;
const code = (r: { body: unknown }) => (r.body as { error: { code: string } }).error.code;
const owner = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(ctx.app, ctx.owner, method, url, payload);
const org = async () => (await owner<OrgOverview>('GET', '/api/oa/org')).body;
const staffByUser = async (username: string) => (await owner<StaffRecord[]>('GET', '/api/staff')).body.find((s) => s.username === username)!;
const me = async (cookie: string) => (await api(ctx.app, cookie, 'GET', '/api/auth/me')).body as { permissions: string[]; staff: { position: string } };

async function newDept(name: string, parentKey: string | null = 'gmo') {
  const r = await owner<{ key: string }>('POST', '/api/oa/org/departments', { clientKey: randomUUID(), name, parentKey, headStaffId: null });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.key;
}

/** 按手机号开一个组织里的账号（密码用测试密码、不用改），返回编号 */
async function phoneAccount(phone: string, displayName: string, position: string, empNo: string | null = null) {
  const r = await owner<{ id: number }>('POST', '/api/staff', { phone, displayName, position, empNo, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${r.body.id}`;
  return Number(r.body.id);
}

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { code2session: async (c) => `openid-${c}`, openCacheMs: 0 });
});
afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

test('迁移 777', async ({ step }) => {
  await step('保安部、技术支持部挂在总经办下；技术支持部的两个岗位固定全部权限；保安部负责人只看巡场记录', async () => {
    const o = await org();
    expect(o.departments.find((d) => d.key === 'security')).toMatchObject({ name: '保安部', parentKey: 'gmo', builtin: true });
    expect(o.departments.find((d) => d.key === 'tech')).toMatchObject({ name: '技术支持部', parentKey: 'gmo', builtin: true });
    const cat = await ctx.sql<{ key: string; level: string; allPermissions: boolean }[]>`
      SELECT key, level, all_permissions FROM position_catalog WHERE department IN ('security', 'tech') ORDER BY sort`;
    expect(cat).toEqual([
      { key: 'security.lead', level: 'senior', allPermissions: false },
      { key: 'security.staff', level: 'admin', allPermissions: false },
      { key: 'tech.lead', level: 'super', allPermissions: true },
      { key: 'tech.staff', level: 'super', allPermissions: true },
    ]);
    const sug = await ctx.sql<
      { positionKey: string; permission: string }[]
    >`SELECT position_key, permission FROM position_suggestions WHERE position_key LIKE 'security.%' OR position_key LIKE 'tech.%'`;
    expect(sug).toEqual([{ positionKey: 'security.lead', permission: 'patrol.read' }]);
  });
  await step('补给已建部门的默认建议权限，加上迁移 699、1119 补的「本部门小仓」「提申购」，与代码里的 CUSTOM_DEFAULTS 逐项一致', () => {
    const file = readFileSync(new URL('../src/server/migrations/777_org_positions_v8241.sql', import.meta.url), 'utf8');
    const arrays = [...file.matchAll(/unnest\(ARRAY\[([^\]]+)\]\)/g)].map((m) => m[1]!.split(',').map((x) => x.trim().replace(/'/g, '')));
    expect(arrays).toHaveLength(2);
    // 店主 2026-12-16「每个部门都可以看到自己部门的本部门小仓」：迁移 699 给已建的自建部门两个岗位补上，代码里新建的部门直接带
    // 店主 2026-12-25 DA18：迁移 1119 再补「提部门采购需求单」
    const added699 = ['deptStock.operate', 'request.create'];
    expect([...arrays[0]!, ...added699].sort()).toEqual([...CUSTOM_DEFAULTS.lead].sort());
    expect([...arrays[1]!, ...added699].sort()).toEqual([...CUSTOM_DEFAULTS.staff].sort());
  });
});

test('新建的部门自带岗位（店主：「新建部门，实际上不会有专门的部门岗位权限出来让我选择」）', async ({ step }) => {
  let dept: string;

  await step('新建就有「负责人」「员工」两个岗位与默认的建议权限；分部门岗位职权配置里列得出', async () => {
    dept = await newDept('新生乐园');
    const cat = await ctx.sql<{ key: string; title: string; level: string }[]>`SELECT key, title, level FROM position_catalog WHERE department = ${dept} ORDER BY sort`;
    expect(cat).toEqual([
      { key: `${dept}.lead`, title: '新生乐园负责人', level: 'senior' },
      { key: `${dept}.staff`, title: '新生乐园员工', level: 'admin' },
    ]);
    const view = (await owner<PositionCatalogView>('GET', '/api/admin/position-catalog')).body;
    const d = view.departments.find((x) => x.key === dept)!;
    expect(d.name).toBe('新生乐园');
    expect(d.positions.map((p) => [p.key, [...p.suggested].sort()])).toEqual([
      [`${dept}.lead`, [...CUSTOM_DEFAULTS.lead].sort()],
      [`${dept}.staff`, [...CUSTOM_DEFAULTS.staff].sort()],
    ]);
  });
  await step('能在这个部门开账号；权限按库里的建议权限，改了建议下一次请求就生效；负责人管得到本部门员工', async () => {
    await phoneAccount('13700000001', '乐园员工', `${dept}.staff`);
    const lead = await phoneAccount('13700000002', '乐园负责人', `${dept}.lead`);
    const staffCookie = await login(ctx.app, '13700000001');
    expect((await me(staffCookie)).permissions.sort()).toEqual([...CUSTOM_DEFAULTS.staff].sort());
    const view = (await owner<PositionCatalogView>('GET', '/api/admin/position-catalog')).body;
    const version = view.departments.find((x) => x.key === dept)!.positions.find((p) => p.key === `${dept}.staff`)!.version;
    const saved = await owner('PUT', `/api/admin/position-catalog/${dept}.staff`, { permissions: ['guide.view', 'member.read'], version });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await me(staffCookie)).permissions.sort()).toEqual(['guide.view', 'member.read']);
    // 员工账号名单按部门筛得到；岗位名带部门名
    const listed = (await owner<StaffRecord[]>('GET', `/api/staff?dept=${dept}`)).body;
    expect(new Set(listed.map((s) => s.displayName))).toEqual(new Set(['乐园负责人', '乐园员工']));
    // 负责人（staff.dept）只管本部门「员工」岗位
    const leadCookie = await login(ctx.app, '13700000002');
    const mine = await api<StaffRecord[]>(ctx.app, leadCookie, 'GET', '/api/staff');
    expect(mine.status).toBe(200);
    expect(mine.body.map((s) => s.displayName)).toEqual(['乐园员工']);
    expect(lead).toBeGreaterThan(0);
    // 组织架构里的成员数按岗位算
    expect((await org()).departments.find((d) => d.key === dept)!.memberCount).toBe(2);
  });
  await step('部门改名：两个岗位的名字跟着改', async () => {
    const d = (await org()).departments.find((x) => x.key === dept)!;
    const r = await owner('PUT', `/api/oa/org/departments/${dept}`, { name: '新生乐园部', parentKey: d.parentKey, headStaffId: null, version: d.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const titles = await ctx.sql<{ title: string }[]>`SELECT title FROM position_catalog WHERE department = ${dept} ORDER BY sort`;
    expect(titles.map((t) => t.title)).toEqual(['新生乐园部负责人', '新生乐园部员工']);
  });
  await step('删除：有人用它的岗位（在职、停用的都算）不能删；都换走以后两个岗位一起删；岗位权限改过（有变更记录）的不能删', async () => {
    const del = async (key: string) => {
      const d = (await org()).departments.find((x) => x.key === key)!;
      return owner('POST', `/api/oa/org/departments/${key}/delete`, { version: d.version });
    };
    expect(code(await del(dept))).toBe('DEPT_HAS_MEMBERS');
    // 停用了也不能删（不然账号挂在没有的岗位上）
    for (const phone of ['13700000001', '13700000002']) {
      const s = await staffByUser(phone);
      expect((await owner('PUT', `/api/staff/${s.id}`, { displayName: s.displayName, active: false })).status).toBe(200);
    }
    const stillUsed = await del(dept);
    expect(code(stillUsed)).toBe('DEPT_HAS_MEMBERS');
    expect((stillUsed.body as { error: { message: string } }).error.message).toContain('停用或离职');
    for (const phone of ['13700000001', '13700000002']) {
      const s = await staffByUser(phone);
      expect((await owner('PUT', `/api/staff/${s.id}`, { displayName: s.displayName, active: false, position: 'front.staff' })).status).toBe(200);
    }
    // 上面改过员工岗位的建议权限（有变更记录）：不能删
    expect(code(await del(dept))).toBe('DEPT_IN_USE');
    // 没改过岗位权限、没人用的新部门能删，岗位一起删
    const empty = await newDept('设计部');
    expect((await del(empty)).status).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM position_catalog WHERE department = ${empty}`).toHaveLength(0);
    // 删掉的岗位不能再用来开账号
    const r = await owner('POST', '/api/staff', { phone: '13700000009', displayName: '晚到的', position: `${empty}.staff` });
    expect(code(r)).toBe('POSITION_INVALID');
  });
});

test('保安部与技术支持部', async ({ step }) => {
  await step('技术支持部的账号权限等同超级管理员（含管理员工账号、修改经营规则），但不是店主', async () => {
    const id = await phoneAccount('13700000011', '陆技术', 'tech.staff');
    const cookie = await login(ctx.app, '13700000011');
    const m = await me(cookie);
    expect(m.permissions.sort()).toEqual([...ALL_PERMISSIONS].sort());
    const [row] = await ctx.sql<{ role: string }[]>`SELECT role FROM staff WHERE id = ${id}`;
    expect(row!.role).not.toBe('owner');
    // 能管员工账号
    expect((await api(ctx.app, cookie, 'GET', '/api/staff')).status).toBe(200);
    // 「设立岗位」里没有它（固定全部权限）
    expect(code(await owner('PUT', '/api/admin/position-permissions', { positions: { 'tech.staff': ['guide.view'] } }))).toBe('BAD_REQUEST');
  });
  await step('保安部：后台没有权限；饭卡对上的 WCP 账号在保安部就能扫码巡场，负责人还能看记录；离开保安部就不能了', async () => {
    expect((await owner('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: true } })).status).toBe(200);
    const guard = await phoneAccount('13700000061', '保安甲', 'security.staff');
    const chief = await phoneAccount('13700000062', '保安乙', 'security.lead');
    expect((await me(await login(ctx.app, '13700000061'))).permissions).toEqual([]);
    expect((await me(await login(ctx.app, '13700000062'))).permissions).toEqual(['patrol.read']);
    const card = async (empNo: string, name: string, staffId: number) => {
      const made = await owner('POST', '/api/erp/canteen/employees', { empNo, name, role: 'staff', departmentId: null });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const employeeId = Number(made.body.employee.id);
      await ctx.sql`INSERT INTO staffmp_canteen_links (staff_id, employee_id, method, linked_by) VALUES (${staffId}, ${employeeId}, 'admin', ${ctx.ownerId})`;
      return employeeId;
    };
    const guardCard = await card('BA01', '保安甲', guard);
    const chiefCard = await card('BA02', '保安乙', chief);
    const other = await card('QT01', '前厅同事', await phoneAccount('13700000021', '前厅同事', 'front.staff'));
    expect(await patrolAccess(ctx.sql, guardCard, { read: false, manage: false })).toEqual({ scan: true, view: false });
    expect(await patrolAccess(ctx.sql, chiefCard, { read: false, manage: false })).toEqual({ scan: true, view: true });
    expect(await patrolAccess(ctx.sql, other, { read: false, manage: false })).toEqual({ scan: false, view: false });
    const s = await staffByUser('13700000061');
    expect((await owner('PUT', `/api/staff/${s.id}`, { displayName: s.displayName, active: true, position: 'front.staff' })).status).toBe(200);
    expect(await patrolAccess(ctx.sql, guardCard, { read: false, manage: false })).toEqual({ scan: false, view: false });
  });
});

test('账号就是手机号（店主：「账号信息不可以随便起，只能是手机号，然后姓名，工号」）', async ({ step }) => {
  await step('添加员工：手机号当登录账号，工号、手机号进员工档案；重复的手机号、工号拒绝；登录账号与手机号不一致拒绝', async () => {
    const id = await phoneAccount('13700000031', '张手机', 'front.staff', 'E031');
    const s = await staffByUser('13700000031');
    expect(s).toMatchObject({ id, phone: '13700000031', empNo: 'E031', profileVersion: 1 });
    const emp = (await org()).employees.find((e) => e.staffId === id)!;
    expect(emp).toMatchObject({ phone: '13700000031', empNo: 'E031', status: 'active' });
    expect(code(await owner('POST', '/api/staff', { phone: '13700000031', displayName: '重复', position: 'front.staff' }))).toBe('PHONE_EXISTS');
    expect(code(await owner('POST', '/api/staff', { phone: '13700000032', displayName: '工号重复', position: 'front.staff', empNo: 'E031' }))).toBe('EMP_NO_EXISTS');
    expect(code(await owner('POST', '/api/staff', { phone: '13700000033', username: 'zhangsan', displayName: '自己起名', position: 'front.staff' }))).toBe('BAD_REQUEST');
    expect(code(await owner('POST', '/api/staff', { displayName: '没手机号', position: 'front.staff' }))).toBe('BAD_REQUEST');
    expect(code(await owner('POST', '/api/staff', { phone: '1370000', displayName: '位数不对', position: 'front.staff' }))).toBe('BAD_REQUEST');
    // 别的账号的员工档案已经是这个手机号：拒绝
    await ctx.sql`INSERT INTO staff_profiles (staff_id, phone) VALUES (${ctx.clerkId}, '13700000034') ON CONFLICT (staff_id) DO UPDATE SET phone = EXCLUDED.phone`;
    expect(code(await owner('POST', '/api/staff', { phone: '13700000034', displayName: '撞档案', position: 'front.staff' }))).toBe('PHONE_EXISTS');
    await ctx.sql`UPDATE staff_profiles SET phone = NULL WHERE staff_id = ${ctx.clerkId}`;
  });
  await step('登录：手机号；老账号名照旧；老账号档案里有手机号的也能用手机号登录；审计里手机号打码', async () => {
    expect(await login(ctx.app, '13700000031')).toContain('yuzu_sid=');
    expect(await login(ctx.app, 'owner')).toContain('yuzu_sid=');
    await ctx.sql`INSERT INTO staff_profiles (staff_id, phone) VALUES (${ctx.ownerId}, '13700000040') ON CONFLICT (staff_id) DO UPDATE SET phone = EXCLUDED.phone`;
    expect(await login(ctx.app, '13700000040')).toContain('yuzu_sid=');
    const bad = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: '13700000031', password: 'wrong-pass-1' } });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.message).toBe('手机号或密码不正确');
    const [audit] = await ctx.sql<{ detail: { username: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'login_failed' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.username).not.toContain('13700000031');
    // 员工小程序（汤崎 WCP）同样认手机号
    const wcp = await staffApp.inject({ method: 'POST', url: '/api/staffmp/auth/login', payload: { username: '13700000031', password: PASSWORD } });
    expect(wcp.statusCode, wcp.body).toBe(200);
  });
  await step('改手机号（员工账号、组织架构两处）：登录账号跟着改；版本对不上拒绝；负责人改不了；老账号名的账号只改档案', async () => {
    const s = await staffByUser('13700000031');
    expect(code(await owner('PUT', `/api/staff/${s.id}`, { displayName: s.displayName, active: true, phone: '13700000035', profileVersion: 0 }))).toBe('VERSION_CONFLICT');
    const r = await owner('PUT', `/api/staff/${s.id}`, { displayName: s.displayName, active: true, phone: '13700000035', empNo: 'E035', profileVersion: s.profileVersion });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = (await owner<StaffRecord[]>('GET', '/api/staff')).body.find((x) => x.id === s.id)!;
    expect(after).toMatchObject({ username: '13700000035', phone: '13700000035', empNo: 'E035' });
    expect(await login(ctx.app, '13700000035')).toContain('yuzu_sid=');
    // 组织架构的员工档案里改
    const emp = (await org()).employees.find((e) => e.staffId === s.id)!;
    const p = await owner('PUT', `/api/oa/employees/${s.id}/profile`, { empNo: 'E035', phone: '13700000036', hireDate: null, version: emp.version });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect((await staffByUser('13700000036')).id).toBe(s.id);
    // 别的账号的登录账号已经是这个号：拒绝
    const other = await staffByUser('13700000001');
    const e2 = (await org()).employees.find((e) => e.staffId === s.id)!;
    expect(code(await owner('PUT', `/api/oa/employees/${s.id}/profile`, { empNo: 'E035', phone: other.username, hireDate: null, version: e2.version }))).toBe('PHONE_EXISTS');
    // 老账号名（clerk）的账号：只改档案，登录账号不变，手机号也能登录
    const clerk = await staffByUser('clerk');
    expect((await owner('PUT', `/api/staff/${clerk.id}`, { displayName: clerk.displayName, active: true, phone: '13700000037', profileVersion: clerk.profileVersion })).status).toBe(200);
    expect((await staffByUser('clerk')).phone).toBe('13700000037');
    expect(await login(ctx.app, '13700000037')).toContain('yuzu_sid=');
    // 负责人（staff.dept）不能改手机号、工号
    const lead = await phoneAccount('13700000038', '前厅负责人', 'front.lead');
    expect(lead).toBeGreaterThan(0);
    const leadCookie = await login(ctx.app, '13700000038');
    const target = await staffByUser('13700000021');
    expect(
      (await api(ctx.app, leadCookie, 'PUT', `/api/staff/${target.id}`, { displayName: target.displayName, active: true, phone: '13700000039', profileVersion: target.profileVersion })).status,
    ).toBe(403);
  });
  await step('批量开通：登录账号就是手机号；新建的部门、保安部能开；总经办总裁能开；技术支持部不在这里开；旧模板的「登录名」写了别的提示去掉', async () => {
    const dept = await newDept('池里商业');
    const csv = [
      '姓名,手机号,工号,部门,岗位,入职日期,登录名',
      '池里一号,13700000051,,池里商业,,,',
      '保安一号,13700000063,,保安部,员工,,',
      '总经办甲,13700000053,,总经办,,,',
      '技术甲,13700000054,,技术支持部,员工,,',
      '起了名的,13700000055,,前厅部,,,zhangsan',
    ].join('\n');
    const r = await owner<StaffImportPreview>('POST', '/api/oa/employees/import/preview', { fileName: 'a.csv', csv });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = r.body.rows;
    expect(rows[0]).toMatchObject({ username: '13700000051', department: dept, position: `${dept}.staff`, issues: [] });
    expect(rows[1]).toMatchObject({ username: '13700000063', department: 'security', position: 'security.staff', issues: [] });
    expect(rows[2]).toMatchObject({ username: '13700000053', department: 'gmo', position: 'gmo', issues: [] });
    expect(rows[3]!.issues.join()).toContain('技术支持部');
    expect(rows[4]!.issues.join()).toContain('登录名');
    const ok = await owner('POST', '/api/oa/employees/import', { clientKey: randomUUID(), fileName: 'b.csv', csv: csv.split('\n').slice(0, 4).join('\n') });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.accounts.map((a: { username: string }) => a.username).sort()).toEqual(['13700000051', '13700000053', '13700000063']);
    // 已经开过的手机号（含停用的账号）不再开
    const again = await owner<StaffImportPreview>('POST', '/api/oa/employees/import/preview', { fileName: 'c.csv', csv: '姓名,手机号,工号,部门,岗位,入职日期\n乐园员工,13700000001,,前厅部,,' });
    expect(again.body.rows[0]!.issues.join()).toContain('开过账号');
  });
});

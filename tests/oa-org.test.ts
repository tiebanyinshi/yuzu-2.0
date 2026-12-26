// OA-01 组织架构与员工档案（docs/OA.md 第 4 节，OA1–OA5）：部门上级与主管、员工档案、办理离职与复职。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { randomUUID } from 'node:crypto';
import { flattenOrgTree, type OrgOverview } from '../src/shared/oa';
import { api, setup, type TestContext, hireStaff } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const hire = (username: string, position: string) => hireStaff(ctx, username, position);
const org = async (cookie = ctx.owner) => {
  const r = await api(ctx.app, cookie, 'GET', '/api/oa/org');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as OrgOverview;
};
const emp = (o: OrgOverview, id: number) => o.employees.find((e) => e.staffId === id)!;
const deptVersion = async (key: string) => (await org()).departments.find((d) => d.key === key)!.version;
const putDept = async (key: string, body: { parentKey: string | null; headStaffId: number | null }, version?: number) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/oa/org/departments/${key}`, { ...body, version: version ?? (await deptVersion(key)) });

test('OA-01 组织架构与员工档案', async ({ step }) => {
  await step('权限：人力行政部负责人与总裁能看；前台员工、人力行政部员工不能', async () => {
    const hrLead = await hire('oa_hr_lead', 'hr.lead');
    const hrStaff = await hire('oa_hr_staff', 'hr.staff');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/oa/org')).status).toBe(403);
    expect((await api(ctx.app, hrStaff.cookie, 'GET', '/api/oa/org')).status).toBe(403);
    const o = await org(hrLead.cookie);
    // 15 个 + 保安部、技术支持部（8.2.41）+ 客服部（差评评查，迁移 990）
    expect(o.departments).toHaveLength(18);
    expect(o.departments.find((d) => d.key === 'company')!.parentKey).toBeNull();
    expect(o.departments.find((d) => d.key === 'gmo')!.parentKey).toBe('company');
    expect(o.departments.find((d) => d.key === 'front')!.parentKey).toBe('gmo');
  });
  await step('部门主管：没指定按负责人岗位自动取；指定在职员工后用指定的；上级部门不能绕成环', async () => {
    const lead = await hire('oa_front_lead', 'front.lead');
    const staff = await hire('oa_front_staff', 'front.staff');
    let front = (await org()).departments.find((d) => d.key === 'front')!;
    expect(front.head).toEqual({ id: lead.id, name: 'oa_front_lead', empNo: null, designated: false });
    expect(front.memberCount).toBeGreaterThanOrEqual(2);

    let r = await putDept('front', { parentKey: 'gmo', headStaffId: staff.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    front = (r.body as OrgOverview).departments.find((d) => d.key === 'front')!;
    expect(front.head).toEqual({ id: staff.id, name: 'oa_front_staff', empNo: null, designated: true });

    // 总经办挂到前厅部下面 → 前厅部在总经办下面，绕成环
    r = await putDept('gmo', { parentKey: 'front', headStaffId: null });
    expect(r.status).toBe(422);
    expect((r.body as { error: { code: string } }).error.code).toBe('PARENT_CYCLE');
    r = await putDept('company', { parentKey: 'gmo', headStaffId: null });
    expect((r.body as { error: { code: string } }).error.code).toBe('PARENT_INVALID');
    r = await putDept('eng', { parentKey: null, headStaffId: null });
    expect((r.body as { error: { code: string } }).error.code).toBe('PARENT_INVALID');
    // 拿着旧版本再改：被拒，不覆盖别人刚改的
    const stale = (await deptVersion('front')) - 1;
    r = await putDept('front', { parentKey: 'gmo', headStaffId: null }, stale);
    expect(r.status).toBe(409);
    expect((r.body as { error: { code: string } }).error.code).toBe('VERSION_CONFLICT');
    // 部门挪到前厅部下面：可以
    r = await putDept('ent', { parentKey: 'front', headStaffId: null });
    expect(r.status).toBe(200);
    const audit = await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'org_department_updated'`;
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });
  await step('员工档案：带版本改；别人先改过不能覆盖；工号全店唯一、手机号在职员工之间不重复', async () => {
    const a = await hire('oa_prof_a', 'male.staff');
    const b = await hire('oa_prof_b', 'male.staff');
    let r = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${a.id}/profile`, { empNo: 'E001', phone: '13800000001', hireDate: '2026-01-05', version: 0 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(emp(r.body as OrgOverview, a.id)).toMatchObject({ empNo: 'E001', phone: '13800000001', hireDate: '2026-01-05', status: 'active', version: 1, department: 'male' });
    // 审计里手机号只记打码的
    const [audit] = await ctx.sql<{ detail: { phone: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'employee_profile_updated' AND target_id = ${String(a.id)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.phone).toBe('138 **** 0001');
    // 还拿着版本 0 再提交：被拒
    r = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${a.id}/profile`, { empNo: 'E002', phone: null, hireDate: null, version: 0 });
    expect(r.status).toBe(409);
    expect((r.body as { error: { code: string } }).error.code).toBe('VERSION_CONFLICT');
    r = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${b.id}/profile`, { empNo: 'E001', phone: null, hireDate: null, version: 0 });
    expect((r.body as { error: { code: string } }).error.code).toBe('EMP_NO_EXISTS');
    r = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${b.id}/profile`, { empNo: 'E003', phone: '13800000001', hireDate: null, version: 0 });
    expect((r.body as { error: { code: string } }).error.code).toBe('PHONE_EXISTS');
    r = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${b.id}/profile`, { empNo: 'bad no', phone: null, hireDate: null, version: 0 });
    expect(r.status).toBe(400);
  });
  await step('办理离职：账号停用、登录失效、指定主管清掉、历史保留；不能给自己办；复职恢复账号', async () => {
    const leaver = await hire('oa_leaver', 'eng.staff');
    await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${leaver.id}/profile`, { empNo: 'E100', phone: '13900000100', hireDate: '2026-03-01', version: 0 });
    await putDept('eng', { parentKey: 'gmo', headStaffId: leaver.id });
    expect((await api(ctx.app, leaver.cookie, 'GET', '/api/auth/me')).status).toBe(200);

    let r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${leaver.id}/leave`, { leaveDate: '2026-02-01', version: 1 });
    expect((r.body as { error: { code: string } }).error.code).toBe('LEAVE_BEFORE_HIRE');
    r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${leaver.id}/leave`, { leaveDate: '2026-11-22', version: 1 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const o = r.body as OrgOverview;
    expect(emp(o, leaver.id)).toMatchObject({ status: 'left', leaveDate: '2026-11-22', active: false, empNo: 'E100' });
    expect(o.departments.find((d) => d.key === 'eng')!.headStaffId).toBeNull();
    expect((await api(ctx.app, leaver.cookie, 'GET', '/api/auth/me')).status).toBe(401);
    const [row] = await ctx.sql`SELECT active FROM staff WHERE id = ${leaver.id}`;
    expect(row!.active).toBe(false);
    // 离职的不能再指定成主管；也不能在「员工账号」里直接启用（要走复职）
    r = await putDept('eng', { parentKey: 'gmo', headStaffId: leaver.id });
    expect((r.body as { error: { code: string } }).error.code).toBe('HEAD_INVALID');
    r = await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${leaver.id}`, { displayName: 'oa_leaver', position: 'eng.staff', active: true });
    expect(r.status).toBe(422);
    expect((r.body as { error: { code: string } }).error.code).toBe('EMPLOYEE_LEFT');

    // 离职员工的手机号可以给新同事用
    const newbie = await hire('oa_newbie', 'eng.staff');
    r = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${newbie.id}/profile`, { empNo: null, phone: '13900000100', hireDate: null, version: 0 });
    expect(r.status).toBe(200);
    // 复职时手机号已被在职员工用了：拒绝，提示改号
    r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${leaver.id}/rehire`, { version: 2 });
    expect((r.body as { error: { code: string } }).error.code).toBe('PHONE_EXISTS');
    await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${newbie.id}/profile`, { empNo: null, phone: null, hireDate: null, version: 1 });
    r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${leaver.id}/rehire`, { version: 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(emp(r.body as OrgOverview, leaver.id)).toMatchObject({ status: 'active', leaveDate: null, active: true });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${leaver.id}/rehire`, { version: 3 })).status).toBe(409);

    const [ownerRow] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
    r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${ownerRow!.id}/leave`, { leaveDate: '2026-11-22', version: 0 });
    expect((r.body as { error: { code: string } }).error.code).toBe('SELF_LEAVE');
    const actions = await ctx.sql<{ action: string }[]>`SELECT action FROM audit_logs WHERE target_id = ${String(leaver.id)} AND action IN ('employee_left', 'employee_rehired') ORDER BY id`;
    expect(actions.map((a) => a.action)).toEqual(['employee_left', 'employee_rehired']);
  });
  await step(
    '不分门店（店主 2026-12-13 WO1「人事经理查不到池里商业的员工」）：人事在组织架构里查、改别的门店员工的档案、选他当主管、办离职复职；总裁、技术支持部的仍只有总裁能办；员工账号照旧按门店隔离',
    async () => {
      const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: 'OA 二店主体', taxNo: '91440300MA5OAORG01' });
      expect(entity.status, JSON.stringify(entity.body)).toBe(201);
      const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'oab', name: 'OA 二店', entityId: (entity.body as { id: number }).id });
      expect(store.status, JSON.stringify(store.body)).toBe(201);
      const storeB = (store.body as { id: number }).id;
      const hrLead = await hire('oa_scope_hr', 'hr.lead');
      const other = await hire('oa_scope_b', 'male.staff');
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${other.id}/stores`, { storeIds: [storeB] })).status).toBe(200);
      // 挂两家店的（一家人事进不去）也一样
      const both = await hire('oa_scope_ab', 'male.staff');
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${both.id}/stores`, { storeIds: [1, storeB] })).status).toBe(200);
      const tech = await hire('oa_scope_tech', 'tech.staff');
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${tech.id}/stores`, { storeIds: [storeB] })).status).toBe(200);

      // 只挂本店的人事：组织架构里看得到二店的员工，选主管也搜得到
      const seen = await org(hrLead.cookie);
      expect(seen.employees.some((e) => e.staffId === other.id)).toBe(true);
      expect(seen.employees.some((e) => e.staffId === both.id)).toBe(true);
      const hits = await api(ctx.app, hrLead.cookie, 'GET', '/api/oa/org/staff-search?q=oa_scope_b');
      expect((hits.body as { staffId: number }[]).map((h) => h.staffId)).toContain(other.id);
      // 改档案（工号、入职日期）
      let r = await api(ctx.app, hrLead.cookie, 'PUT', `/api/oa/employees/${other.id}/profile`, { empNo: 'B001', phone: null, hireDate: '2026-03-01', version: 0 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(emp(r.body as OrgOverview, other.id)).toMatchObject({ empNo: 'B001', hireDate: '2026-03-01' });
      // 指定成部门主管
      r = await api(ctx.app, hrLead.cookie, 'PUT', '/api/oa/org/departments/male', { parentKey: 'gmo', headStaffId: other.id, version: await deptVersion('male') });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      r = await api(ctx.app, hrLead.cookie, 'PUT', '/api/oa/org/departments/male', { parentKey: 'gmo', headStaffId: null, version: await deptVersion('male') });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      // 办离职、复职
      r = await api(ctx.app, hrLead.cookie, 'POST', `/api/oa/employees/${both.id}/leave`, { leaveDate: '2026-11-22', version: 0 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      r = await api(ctx.app, hrLead.cookie, 'POST', `/api/oa/employees/${both.id}/rehire`, { version: emp(r.body as OrgOverview, both.id).version });
      expect(r.status, JSON.stringify(r.body)).toBe(200);

      // 总裁、技术支持部（不管挂哪家店）：人事不能办离职、改档案
      const [ownerRow] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
      r = await api(ctx.app, hrLead.cookie, 'POST', `/api/oa/employees/${ownerRow!.id}/leave`, { leaveDate: '2026-11-22', version: 0 });
      expect(r.status).toBe(403);
      r = await api(ctx.app, hrLead.cookie, 'PUT', `/api/oa/employees/${tech.id}/profile`, { empNo: 'T001', phone: null, hireDate: null, version: 0 });
      expect(r.status).toBe(403);
      r = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${tech.id}/profile`, { empNo: 'T001', phone: null, hireDate: null, version: 0 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);

      // 账号本身照旧按门店隔离：员工账号里看不到二店员工，也不能重置他的密码
      const accounts = await api(ctx.app, hrLead.cookie, 'GET', '/api/staff');
      expect(accounts.status).toBe(200);
      expect((accounts.body as { id: number }[]).some((a) => a.id === other.id)).toBe(false);
      r = await api(ctx.app, hrLead.cookie, 'POST', `/api/staff/${other.id}/reset-password`, {});
      expect(r.status).toBe(404);
    },
  );
});

describe('调整层级（店主 2026-12-07：WCP 里手动分组、整组移动排布）', () => {
  const layout = (o: OrgOverview, items: { key: string; parentKey: string | null }[], cookie = ctx.owner, clientKey = randomUUID()) =>
    api(ctx.app, cookie, 'PUT', '/api/oa/org/layout', { clientKey, items, versions: Object.fromEntries(o.departments.map((d) => [d.key, d.version])) });
  /** 现在的整棵树（先序），可以改几个部门的上级、把某一项挪到某一项前面 */
  const current = (o: OrgOverview) => flattenOrgTree(o.departments).map(({ dept }) => ({ key: dept.key, parentKey: dept.parentKey }));

  it('建一个「汤泉生活」，把前厅部整组移进去、排在最前；顺序与上级一起保存；原样重提算成功；别人先改过拒绝；成环、公司不在最上面、缺部门都拒绝', async () => {
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/oa/org/departments', { clientKey: randomUUID(), name: '汤泉生活', parentKey: 'company' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    let o = await org();
    const life = o.departments.find((d) => d.name === '汤泉生活')!.key;
    // 前厅部移到汤泉生活下面；汤泉生活排到公司下面第一个
    const items = current(o).map((i) => (i.key === 'front' ? { ...i, parentKey: life } : i));
    const reordered = [items.find((i) => i.key === 'company')!, items.find((i) => i.key === life)!, ...items.filter((i) => i.key !== 'company' && i.key !== life)];
    const key = randomUUID();
    const before = o;
    const r = await layout(before, reordered, ctx.owner, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    o = r.body as OrgOverview;
    expect(o.departments.find((d) => d.key === 'front')!.parentKey).toBe(life);
    const tree = flattenOrgTree(o.departments).map(({ dept, depth }) => `${depth}:${dept.key}`);
    expect(tree.slice(0, 3)).toEqual(['0:company', `1:${life}`, '2:front']);
    // 同一编号原样重提（版本是旧的）：返回结果、不再改；同一编号换内容：拒绝
    const again = await layout(before, reordered, ctx.owner, key);
    expect(again.status).toBe(200);
    expect((await layout(before, current(o), ctx.owner, key)).status).toBe(409);
    // 页面上确认作废过的编号，原请求晚到不生效
    const fenced = randomUUID();
    const ab = await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${fenced}/abandon`, { type: 'oa_org_layout', summary: '调整组织架构层级' });
    expect(ab.status, JSON.stringify(ab.body)).toBe(200);
    const late = await layout(
      o,
      current(o).map((i) => (i.key === 'male' ? { ...i, parentKey: life } : i)),
      ctx.owner,
      fenced,
    );
    expect(late.status).toBe(409);
    expect((await org()).departments.find((d) => d.key === 'male')!.parentKey).not.toBe(life);
    // 别人先改过（拿旧版本去改别的）：拒绝
    const stale = await api(ctx.app, ctx.owner, 'PUT', '/api/oa/org/layout', {
      clientKey: randomUUID(),
      items: current(o).map((i) => (i.key === 'male' ? { ...i, parentKey: life } : i)),
      versions: Object.fromEntries(o.departments.map((d) => [d.key, d.key === 'male' ? d.version + 5 : d.version])),
    });
    expect(stale.status).toBe(409);
    // 成环、公司挂到别处、岗位体系的部门没有上级、缺了部门
    expect(
      (
        await layout(
          o,
          current(o).map((i) => (i.key === life ? { ...i, parentKey: 'front' } : i)),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await layout(
          o,
          current(o).map((i) => (i.key === 'company' ? { ...i, parentKey: life } : i)),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await layout(
          o,
          current(o).map((i) => (i.key === 'male' ? { ...i, parentKey: null } : i)),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await layout(
          o,
          current(o).filter((i) => i.key !== 'male'),
        )
      ).status,
    ).toBe(409);
    // 只有能管组织架构的人能调
    const front = await hire('oa_layout_front', 'front.staff');
    expect((await layout(o, current(o), front.cookie)).status).toBe(403);
  });
});

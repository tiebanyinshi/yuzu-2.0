// 每个部门一个小仓，部门档案跟着组织架构走（店主 2026-12-26，docs/DEPT_ORG.md，迁移 1145）。
// 拦的是：组织架构里新建、改名、删除以后部门档案和小仓没跟上；员工没设领料小仓、换了岗位还用着原来部门的；停用旧部门把货、把人落在里面。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { Department } from '../src/shared/inventory';
import { runMinuteJobs } from '../src/server/jobs';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { api, login, milli as q, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const depts = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/departments?all=1')).body as Department[];
const named = async (name: string) => (await depts()).find((d) => d.name === name);
/** 小仓的名称是「部门名 + 小仓」，跟着部门名显示 */
const wh = async (deptId: number) =>
  ((await api(ctx.app, ctx.owner, 'GET', '/api/inventory/warehouses')).body as { id: number; name: string; departmentId: number | null }[]).find((w) => w.departmentId === deptId);
const org = async () =>
  (await api(ctx.app, ctx.owner, 'GET', '/api/oa/org')).body.departments as { key: string; name: string; version: number; parentKey: string | null; headStaffId: number | null }[];
const createOrg = (name: string, headStaffId: number | null = null) => api(ctx.app, ctx.owner, 'POST', '/api/oa/org/departments', { clientKey: randomUUID(), name, parentKey: 'company', headStaffId });
const renameOrg = async (key: string, name: string) => {
  const d = (await org()).find((x) => x.key === key)!;
  return api(ctx.app, ctx.owner, 'PUT', `/api/oa/org/departments/${key}`, { name, parentKey: d.parentKey, headStaffId: d.headStaffId, version: d.version });
};
const removeOrg = async (key: string) => api(ctx.app, ctx.owner, 'POST', `/api/oa/org/departments/${key}/delete`, { version: (await org()).find((x) => x.key === key)!.version });
const homeOf = async (id: number) => (await ctx.sql<{ departmentId: number | null }[]>`SELECT department_id FROM staff WHERE id = ${id}`)[0]!.departmentId;
const hire = async (username: string, body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, password: PASSWORD, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as number;
};
/** 总仓录 5 个、领给这个部门 */
async function stockInto(departmentId: number, code: string) {
  const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `部门小仓物料${code}`, inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: q(1) });
  expect(m.status, JSON.stringify(m.body)).toBe(201);
  const today = todayIn(ctx.config.timezone);
  const line = [{ materialId: m.body.id as number, qtyMilli: q(5) }];
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'opening', docDate: today, approveNow: true, lines: line })).status).toBe(201);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'issue', docDate: today, departmentId, handler: '合成经办', lines: line });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return m.body.id as number;
}
/** 不在组织架构里的单独小仓（以前的旧部门就是这样的） */
async function single(name: string) {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body as Department[]).find((d) => d.name === name)!.id;
}
const emptyDept = (deptId: number) => ctx.sql`UPDATE warehouse_stock SET stock_milli = 0 WHERE warehouse_id = (SELECT id FROM warehouses WHERE department_id = ${deptId})`;

test('组织架构里有几个部门，就有几个部门小仓', async ({ step }) => {
  await step('公司以外每个部门一个，名称、顺序一样；系统自带的浴区、SPA 等 6 个没用过，删掉了', async () => {
    const all = await depts();
    const orgs = (await org()).filter((d) => d.key !== 'company');
    expect(orgs.length).toBeGreaterThanOrEqual(17);
    for (const o of orgs) {
      const d = all.find((x) => x.orgKey === o.key);
      expect(d, o.name).toMatchObject({ name: o.name, active: true });
      expect((await wh(d!.id))!.name).toBe(`${o.name}小仓`);
    }
    expect(all.filter((d) => !d.active)).toEqual([]);
    // 员工食堂是单独的小仓（docs/DEPT_ORG.md 第 6 节），别的都在组织架构里
    expect(all.filter((d) => d.active && d.orgKey === null)).toMatchObject([{ name: '员工食堂', canteen: true }]);
    expect(all.filter((d) => d.canteen)).toHaveLength(1);
    expect((await wh((await named('员工食堂'))!.id))!.name).toBe('员工食堂小仓');
  });
});

test('组织架构里新建、改名、删除，部门档案和小仓跟着', async ({ step }) => {
  let key = '';
  let id = 0;
  await step('新建：部门档案、小仓一起有，主管是建部门时选的', async () => {
    const boss = await hire('do_head', { position: 'eng.lead' });
    const r = await createOrg('汤池养护部', boss);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    key = r.body.key;
    const d = (await named('汤池养护部'))!;
    id = d.id;
    expect(d).toMatchObject({ active: true, orgKey: key, head: { id: boss }, orgHead: null });
    expect((await wh(id))!.name).toBe('汤池养护部小仓');
  });
  await step('改名：还是原来那个部门、那个小仓；名称可以超过 16 个字', async () => {
    const before = await wh(id);
    const long = '汤池养护与水质检测及设备保养联合工作部';
    expect((await renameOrg(key, long)).status).toBe(200);
    expect(await named(long)).toMatchObject({ id, orgKey: key });
    expect((await wh(id))!.id).toBe(before!.id);
    expect((await renameOrg(key, '汤池部')).status).toBe(200);
    expect(await named('汤池部')).toMatchObject({ id });
  });
  await step('改成的名字被不在组织架构里的旧部门占着：旧的让开，加「旧」和编号，单据还挂在它上面', async () => {
    await single('水吧');
    const old = (await named('水吧'))!;
    expect((await renameOrg(key, '水吧')).status).toBe(200);
    expect(await named('水吧')).toMatchObject({ id, active: true });
    expect((await depts()).find((d) => d.id === old.id)).toMatchObject({ name: `水吧（旧${old.id}）`, active: true });
    expect((await renameOrg(key, '汤池部')).status).toBe(200);
  });
  await step('部门档案里不能改对上的部门的名称，也改不了顺序；主管、停用照旧', async () => {
    const d = (await named('汤池部'))!;
    const put = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', `/api/inventory/departments/${id}`, { name: d.name, active: true, sortOrder: d.sortOrder, ...body });
    expect((await put({ name: '别的名字' })).body.error.code).toBe('DEPT_NAME_FROM_ORG');
    expect((await put({ sortOrder: 1, headId: null })).status).toBe(200);
    const now = (await named('汤池部'))!;
    expect(now.sortOrder).toBe(d.sortOrder);
    expect(now.head).toBeNull();
    // 组织架构里的主管和这里不一样：带出来，可以一键用它
    expect(now.orgHead).toMatchObject({ name: 'do_head' });
  });
  await step('删除：小仓里有货、别的部门的人还用着它的先拦下；清了以后停用，历史单据查得到', async () => {
    await stockInto(id, 'DO-1');
    expect((await removeOrg(key)).body.error).toMatchObject({ code: 'DEPT_STOCK_NOT_EMPTY' });
    await emptyDept(id);
    const guest = await hire('do_guest', { position: 'front.staff', departmentId: id });
    expect((await removeOrg(key)).body.error).toMatchObject({ code: 'DEPT_HAS_MEMBERS' });
    expect((await named('汤池部'))!.active).toBe(true);
    await ctx.sql`UPDATE staff SET department_id = NULL WHERE id = ${guest}`;
    const r = await removeOrg(key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await named('汤池部')).toMatchObject({ id, active: false, orgKey: null });
    expect((await ctx.sql`SELECT 1 FROM inv_docs WHERE department_id = ${id}`).length).toBe(1);
  });
  await step('再建同名的：接着用原来的小仓，不另建一个', async () => {
    const r = await createOrg('汤池部');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await named('汤池部')).toMatchObject({ id, active: true, orgKey: r.body.key });
  });
});

test('员工的领料小仓跟着岗位', async ({ step }) => {
  await step('建账号没说的，是岗位所在的部门；明确不设的不设；总裁没有', async () => {
    expect(await homeOf(await hire('do_a', { position: 'male.staff' }))).toBe((await named('男宾部'))!.id);
    expect(await homeOf(await hire('do_none', { position: 'male.staff', departmentId: null }))).toBeNull();
    expect(await homeOf(await hire('do_pres', { position: 'president' }))).toBeNull();
  });
  await step('换岗位：用着原部门的、没设的跟着换；另外指定过别的不动；一起说了的照说的', async () => {
    const [male, female, eng] = [(await named('男宾部'))!.id, (await named('女宾部'))!.id, (await named('工程部'))!.id];
    const move = (id: number, body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', `/api/staff/${id}`, { displayName: '换岗', active: true, ...body });
    const a = await hire('do_b', { position: 'male.staff' });
    expect((await move(a, { position: 'female.staff' })).status).toBe(200);
    expect(await homeOf(a)).toBe(female);
    const none = await hire('do_c', { position: 'male.staff', departmentId: null });
    // 只改姓名：不动
    expect((await move(none, {})).status).toBe(200);
    expect(await homeOf(none)).toBeNull();
    expect((await move(none, { position: 'female.staff' })).status).toBe(200);
    expect(await homeOf(none)).toBe(female);
    const other = await hire('do_d', { position: 'male.staff', departmentId: eng });
    expect((await move(other, { position: 'female.staff' })).status).toBe(200);
    expect(await homeOf(other)).toBe(eng);
    expect((await move(other, { position: 'male.staff', departmentId: male })).status).toBe(200);
    expect(await homeOf(other)).toBe(male);
  });
  await step('老账号第一次登录自己选岗位：没设的补上', async () => {
    const id = await createStaff(ctx.sql, { username: 'do_old', displayName: '老账号', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET needs_position = true WHERE id = ${id}`;
    const r = await api(ctx.app, await login(ctx.app, 'do_old'), 'POST', '/api/auth/position', { position: 'front.staff' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await homeOf(id)).toBe((await named('前厅部'))!.id);
  });
  await step('部门负责人管得到自动设好的员工，能给员工配本部门的小仓；配别的部门的照旧拒绝', async () => {
    // 负责人自己没设领料小仓也一样
    await hire('do_lead', { position: 'male.lead', departmentId: null });
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'do_lead'`;
    const lead = await login(ctx.app, 'do_lead');
    const a = await hire('do_e', { position: 'male.staff' });
    const list = (await api(ctx.app, lead, 'GET', '/api/staff')).body as { id: number }[];
    expect(list.map((s) => Number(s.id))).toContain(a);
    const add = (username: string, departmentId: number) => api(ctx.app, lead, 'POST', '/api/staff', { username, displayName: username, position: 'male.staff', departmentId });
    expect((await add('do_f', (await named('男宾部'))!.id)).status).toBe(201);
    expect((await add('do_g', (await named('女宾部'))!.id)).status).toBe(403);
  });
});

test('停用不在组织架构里的部门', async ({ step }) => {
  await step('小仓有货先拦下；清空以后停用，还用着它的人换到自己岗位的部门，没有岗位的不动', async () => {
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: '临时小仓' });
    const id = (made.body as Department[]).find((d) => d.name === '临时小仓')!.id;
    const a = await hire('do_h', { position: 'male.staff', departmentId: id });
    const b = await createStaff(ctx.sql, { username: 'do_i', displayName: '没岗位', role: 'backoffice', duties: ['request'], departmentId: id, password: PASSWORD, mustChangePassword: false });
    await stockInto(id, 'DO-2');
    const stop = () => api(ctx.app, ctx.owner, 'PUT', `/api/inventory/departments/${id}`, { name: '临时小仓', active: false, sortOrder: 0 });
    expect((await stop()).body.error.code).toBe('DEPT_STOCK_NOT_EMPTY');
    expect(await homeOf(a)).toBe(id);
    await emptyDept(id);
    expect((await stop()).status).toBe(200);
    expect(await homeOf(a)).toBe((await named('男宾部'))!.id);
    expect(await homeOf(b)).toBe(id);
  });
});

/** 系统自己的定时任务都跑一遍（周一上午，每周的也到点）：它们给每个部门记的东西不算这个部门用过 */
const runJobs = () => runMinuteJobs({ sql: ctx.sql, config: ctx.config }, { info: () => {}, error: () => {} }, { now: new Date('2027-01-04T02:00:00Z'), birthday: false });

test('旧部门：名字起错的归到真正的部门，从来没用过的删掉（docs/DEPT_ORG.md 第 7 节）', async ({ step }) => {
  const take = (id: number, intoId: number, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', `/api/inventory/departments/${id}/take`, { intoId });
  const drop = (id: number, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', `/api/inventory/departments/${id}/delete`, {});
  const facts = async (id: number) => ({
    stock: await ctx.sql`SELECT s.warehouse_id, s.material_id, s.stock_milli FROM warehouse_stock s JOIN warehouses w ON w.id = s.warehouse_id WHERE w.department_id = ${id} ORDER BY 1, 2`,
    docs: await ctx.sql`SELECT id, doc_no, status, warehouse_id FROM inv_docs WHERE department_id = ${id} ORDER BY id`,
  });
  await step('归过去：还是原来那一行，换上新名称；库存、单据一行不动，两边的人都在；新建的那一行没有了', async () => {
    const old = await single('理疗小仓');
    const fresh = (await named('外联部'))!;
    await stockInto(old, 'DO-3');
    const a = await hire('do_j', { position: 'male.staff', departmentId: old });
    const b = await hire('do_k', { position: 'outreach.staff' });
    expect(await homeOf(b)).toBe(fresh.id);
    await runJobs();
    const before = await facts(old);
    expect(before.stock).toHaveLength(1);
    const r = await take(old, fresh.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await named('外联部')).toMatchObject({ id: old, active: true, orgKey: 'outreach', sortOrder: fresh.sortOrder });
    expect(await named('理疗小仓')).toBeUndefined();
    expect((await depts()).some((d) => d.id === fresh.id)).toBe(false);
    expect((await wh(old))!.name).toBe('外联部小仓');
    expect(await facts(old)).toEqual(before);
    expect([await homeOf(a), await homeOf(b)]).toEqual([old, old]);
    // 回答丢了再点一次：说清楚已经归过了，不会动到别的
    expect((await take(old, fresh.id)).body.error.code).toBe('DEPT_IN_ORG');
    // 以后组织架构改名照样跟着
    expect((await renameOrg('outreach', '外联合作部')).status).toBe(200);
    expect(await named('外联合作部')).toMatchObject({ id: old });
    expect((await renameOrg('outreach', '外联部')).status).toBe(200);
  });
  await step('那个部门自己也用过：拦下，两边都不动', async () => {
    const old = await single('重名小仓');
    await stockInto(old, 'DO-4');
    const target = (await named('外联部'))!;
    const before = [await facts(old), await facts(target.id), await homeOf((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'do_k'`)[0]!.id)];
    const r = await take(old, target.id);
    expect(r.body.error).toMatchObject({ code: 'DEPT_TARGET_USED', message: expect.stringContaining('先把「重名小仓」剩下的货退库') });
    expect([await facts(old), await facts(target.id), await homeOf((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'do_k'`)[0]!.id)]).toEqual(before);
    // 用过的也删不掉
    expect((await drop(old)).body.error.code).toBe('DEPT_USED');
    expect(await named('重名小仓')).toMatchObject({ id: old, active: true });
  });
  await step('没用过的删掉，用着它的人先换到自己岗位的部门；没地方换的删不掉', async () => {
    const id = await single('多余小仓');
    const a = await hire('do_l', { position: 'male.staff', departmentId: id });
    await runJobs();
    expect(await ctx.sql`SELECT 1 FROM gf_quota_weeks WHERE department_id = ${id}`).toHaveLength(1);
    expect((await drop(id)).status).toBe(200);
    expect(await named('多余小仓')).toBeUndefined();
    expect(await homeOf(a)).toBe((await named('男宾部'))!.id);
    expect((await drop(id)).status).toBe(404);
    const kept = await single('还有人的');
    await createStaff(ctx.sql, { username: 'do_m', displayName: '没岗位二', role: 'backoffice', duties: ['request'], departmentId: kept, password: PASSWORD, mustChangePassword: false });
    expect((await drop(kept)).body.error.code).toBe('DEPT_USED');
  });
  await step('组织架构里的、员工食堂不能归、不能删；归到的要在组织架构里；没有维护档案权限的不行', async () => {
    const [male, canteen, eng] = [(await named('男宾部'))!.id, (await named('员工食堂'))!.id, (await named('工程部'))!.id];
    expect((await drop(male)).body.error.code).toBe('DEPT_IN_ORG');
    expect((await take(canteen, eng)).body.error.code).toBe('DEPT_CANTEEN');
    expect((await drop(canteen)).body.error.code).toBe('DEPT_CANTEEN');
    const id = await single('待归小仓');
    expect((await take(id, canteen)).body.error.code).toBe('DEPT_TARGET_INVALID');
    expect((await take(id, id)).body.error.code).toBe('DEPT_TARGET_INVALID');
    const clerk = await login(ctx.app, 'do_lead');
    expect([(await take(id, eng, clerk)).status, (await drop(id, clerk)).status]).toEqual([403, 403]);
  });
});

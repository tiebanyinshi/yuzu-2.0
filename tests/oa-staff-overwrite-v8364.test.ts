// 8.3.64 职位字典与员工信息导入覆盖（docs/OA_APPROVAL_V2.md 第 7 节；需求文档第七章）：
//   · 职位字典：新建、改上级不能绕成环、同名拒绝、有员工的不能删（只能停用）、普通员工不能改；
//   · 导入覆盖：按手机号匹配；只覆盖非空字段；部门、状态不同只提醒；没匹配到的列出来；有问题的行不改、其余照常；
//     同一操作编号重放不重复写；回滚只改回还等于「改后」的字段。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { JobTitle, OverwriteBatch, OverwritePreview } from '../src/shared/oa-jobs';
import { api, holdLock, waitForLockWaiters, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
const err = (r: { body: unknown }) => (r.body as { error: { code: string } }).error?.code;
const ids: Record<string, number> = {};
let staffCookie = '';

const hire = async (username: string, position: string, phone: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = (r.body as { id: number }).id;
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${id}`;
  await ctx.sql`INSERT INTO staff_profiles (staff_id, phone, emp_no) VALUES (${id}, ${phone}, ${`E${id}`})`;
  return id;
};
const csv = (rows: string[][]) => ({ fileName: 'x.csv', csv: ['手机号,姓名,职位,职级,工号,入职日期,部门,所属门店,状态', ...rows.map((r) => r.join(','))].join('\n') });

beforeAll(async () => {
  ctx = await setup();
  ids.a = await hire('ow_a', 'front.staff', '13900000001');
  ids.b = await hire('ow_b', 'front.staff', '13900000002');
  ids.c = await hire('ow_c', 'front.staff', '13900000003');
  staffCookie = await login(ctx.app, 'ow_a');
});
afterAll(async () => ctx?.close());

describe('职位字典', () => {
  it('新建、同名拒绝、上级不能绕成环、普通员工不能改', async () => {
    let r = await api<JobTitle[]>(ctx.app, ctx.owner, 'POST', '/api/oa/job-titles', { name: '店长', category: 'manage' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const boss = r.body.find((j) => j.name === '店长')!;
    r = await api<JobTitle[]>(ctx.app, ctx.owner, 'POST', '/api/oa/job-titles', { name: '服务顾问', category: 'service', parentId: boss.id });
    expect(r.status).toBe(201);
    const advisor = r.body.find((j) => j.name === '服务顾问')!;
    expect(advisor.parentId).toBe(boss.id);
    expect(err(await api(ctx.app, ctx.owner, 'POST', '/api/oa/job-titles', { name: '店长', category: 'manage' }))).toBe('JOB_NAME_TAKEN');
    const loop = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/job-titles/${boss.id}`, { name: '店长', category: 'manage', parentId: advisor.id, active: true, version: boss.version });
    expect(err(loop)).toBe('JOB_PARENT_LOOP');
    expect((await api(ctx.app, staffCookie, 'POST', '/api/oa/job-titles', { name: '保洁', category: 'service' })).status).toBe(403);
    // 登录就能看
    expect((await api<JobTitle[]>(ctx.app, staffCookie, 'GET', '/api/oa/job-titles')).body.length).toBe(2);
    ids.boss = boss.id;
    ids.advisor = advisor.id;
  });
});

test('员工信息导入覆盖', async ({ step }) => {
  let batch: OverwriteBatch;
  await step('预览：覆盖、没变、没匹配、有问题；部门、状态不同只提醒', async () => {
    const p = await api<OverwritePreview>(
      ctx.app,
      ctx.owner,
      'POST',
      '/api/oa/staff-overwrites/preview',
      csv([
        ['13900000001', '王小一', '服务顾问', 'P2', '', '2026-03-01', '财务部', '', '离职'],
        ['13900000002', '', '', '', '', '', '', '', ''],
        ['13900000009', '新人', '', '', '', '', '', '', ''],
        ['13900000003', '', '不存在的职位', '', '', '2026-13-01', '', '', ''],
      ]),
    );
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.counts).toEqual({ update: 1, same: 1, unmatched: 1, error: 1 });
    const a = p.body.rows[0]!;
    expect(a.diff).toMatchObject({ name: ['ow_a', '王小一'], jobTitle: [null, '服务顾问'], grade: [null, 'P2'], hireDate: [null, '2026-03-01'] });
    expect(a.diff.empNo).toBeUndefined();
    expect(a.notes.join()).toContain('部门');
    expect(a.notes.join()).toContain('离职');
    expect(p.body.rows[2]!.raw?.name).toBe('新人');
    expect(p.body.rows[3]!.errors.length).toBe(2);
  });
  await step('执行：只改有变化的行与字段；同一编号重放不重复写；普通员工不能导入', async () => {
    const body = {
      ...csv([
        ['13900000001', '王小一', '服务顾问', 'P2', '', '2026-03-01', '', '', ''],
        ['13900000003', '', '不存在的职位', '', '', '', '', '', ''],
      ]),
      clientKey: randomUUID(),
    };
    expect((await api(ctx.app, staffCookie, 'POST', '/api/oa/staff-overwrites', body)).status).toBe(403);
    const submit = () => api<{ batch: OverwriteBatch; replayed: boolean }>(ctx.app, ctx.owner, 'POST', '/api/oa/staff-overwrites', body);
    // 两次提交都到达操作编号锁再放行，后到的一次必须查到同一批。
    const release = await holdLock(ctx.sql, (tx) => tx`SELECT pg_advisory_xact_lock(hashtextextended(${body.clientKey}, 0))`);
    const requests = [submit(), submit()];
    try {
      await waitForLockWaiters(ctx.sql, 2);
    } finally {
      await release();
    }
    const results = await Promise.all(requests);
    expect(results.map((x) => x.status).sort()).toEqual([200, 201]);
    const r = results.find((x) => x.status === 201)!;
    expect(results.find((x) => x.status === 200)?.body).toMatchObject({ replayed: true, batch: { id: r.body.batch.id } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    batch = r.body.batch;
    expect(batch.counts).toMatchObject({ update: 1, error: 1 });
    expect(batch.problems.map((x) => x.row)).toEqual([3]);
    const [a] = await ctx.sql`SELECT s.display_name, p.job_title_id, p.grade, p.emp_no, p.hire_date::text FROM staff s JOIN staff_profiles p ON p.staff_id = s.id WHERE s.id = ${ids.a!}`;
    expect(a).toMatchObject({ displayName: '王小一', jobTitleId: ids.advisor, grade: 'P2', empNo: `E${ids.a}`, hireDate: '2026-03-01' });
    const again = await api<{ replayed: boolean }>(ctx.app, ctx.owner, 'POST', '/api/oa/staff-overwrites', body);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    for (const changed of [{ csv: body.csv.replace('王小一', '李小二') }, { fileName: '改名.csv' }]) {
      const mismatch = await api(ctx.app, ctx.owner, 'POST', '/api/oa/staff-overwrites', { ...body, ...changed });
      expect(mismatch.status).toBe(409);
      expect(err(mismatch)).toBe('IDEMPOTENCY_CONFLICT');
    }
    const [row] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_staff_overwrites`;
    expect(row?.n).toBe(1);
    // 有员工的职位不能删
    expect(err(await api(ctx.app, ctx.owner, 'POST', `/api/oa/job-titles/${ids.advisor}/delete`))).toBe('JOB_IN_USE');
  });
  await step('回滚：还等于「改后」的改回去，之后又被改过的不动；不能回滚两次', async () => {
    await ctx.sql`UPDATE staff_profiles SET grade = 'P3' WHERE staff_id = ${ids.a!}`;
    const r = await api<OverwriteBatch>(ctx.app, ctx.owner, 'POST', `/api/oa/staff-overwrites/${batch.id}/rollback`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rolledBackAt).not.toBeNull();
    const [a] = await ctx.sql`SELECT s.display_name, p.job_title_id, p.grade, p.hire_date FROM staff s JOIN staff_profiles p ON p.staff_id = s.id WHERE s.id = ${ids.a!}`;
    expect(a).toMatchObject({ displayName: 'ow_a', jobTitleId: null, grade: 'P3', hireDate: null });
    expect(err(await api(ctx.app, ctx.owner, 'POST', `/api/oa/staff-overwrites/${batch.id}/rollback`))).toBe('ROLLED_BACK');
    const list = await api<OverwriteBatch[]>(ctx.app, ctx.owner, 'GET', '/api/oa/staff-overwrites');
    expect(list.body[0]!.id).toBe(batch.id);
  });
  await step('只管本门店的人事：导入记录只看自己导入的；总裁导入改了技术支持部账号的批次回滚不了（Codex 审查 d7b33b9、713ae22）', async () => {
    const tech = await hire('ow_t', 'tech.staff', '13900000005');
    await hire('ow_h', 'hr.lead', '13900000006');
    const hrCookie = await login(ctx.app, 'ow_h');
    const r = await api<{ batch: OverwriteBatch }>(ctx.app, ctx.owner, 'POST', '/api/oa/staff-overwrites', {
      ...csv([['13900000005', '技术小李', '', 'T1', '', '', '', '', '']]),
      clientKey: randomUUID(),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const mine = await api<OverwriteBatch[]>(ctx.app, hrCookie, 'GET', '/api/oa/staff-overwrites');
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body).toEqual([]);
    // 别人（总裁）导入的批次：只管本门店的人看不到、也回滚不了（先按导入人拦，再按总裁、技术支持部账号拦）
    const rb = await api(ctx.app, hrCookie, 'POST', `/api/oa/staff-overwrites/${r.body.batch.id}/rollback`);
    expect(rb.status).toBe(404);
    const [t] = await ctx.sql`SELECT display_name FROM staff WHERE id = ${tech}`;
    expect(t).toMatchObject({ displayName: '技术小李' });
  });
  await step('人事不分门店（店主 2026-12-13 WO1）：别的门店的员工也匹配得上、照常覆盖；没写岗位的店主账号只有总裁能改', async () => {
    const hr = await login(ctx.app, 'ow_h');
    const [b] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('OWB', '覆盖乙店', 1) RETURNING id`;
    const far = await hire('ow_far', 'front.staff', '13900000008');
    await ctx.sql`DELETE FROM staff_stores WHERE staff_id = ${far}`;
    await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${far}, ${b!.id})`;
    const [owner] = await ctx.sql<{ id: number; position: string | null }[]>`SELECT id, position FROM staff WHERE username = 'owner'`;
    await ctx.sql`UPDATE staff SET position = NULL WHERE id = ${owner!.id}`;
    await ctx.sql`INSERT INTO staff_profiles (staff_id, phone) VALUES (${owner!.id}, '13900000009') ON CONFLICT (staff_id) DO UPDATE SET phone = EXCLUDED.phone`;
    const p = await api<OverwritePreview>(
      ctx.app,
      hr,
      'POST',
      '/api/oa/staff-overwrites/preview',
      csv([
        ['13900000008', '', '', '', '', '2026-04-01', '', '', ''],
        ['13900000009', '改店主', '', '', '', '', '', '', ''],
      ]),
    );
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const byPhone = new Map(p.body.rows.map((r) => [r.phone, r]));
    expect(byPhone.get('13900000008')).toMatchObject({ staffId: far, errors: [] });
    expect(byPhone.get('13900000009')!.errors).toContain('总裁、技术支持部的信息只有总裁能改');
    await ctx.sql`UPDATE staff SET position = ${owner!.position} WHERE id = ${owner!.id}`;
  });
  await step('只管本门店的人事不能回滚别人导入的批次（猜到编号也不行，Codex 安全审查 713ae22）', async () => {
    const h1 = await login(ctx.app, 'ow_h');
    await hire('ow_h2', 'hr.lead', '13900000007');
    const h2 = await login(ctx.app, 'ow_h2');
    const r = await api<{ batch: OverwriteBatch }>(ctx.app, h1, 'POST', '/api/oa/staff-overwrites', { ...csv([['13900000003', '', '', 'P5', '', '', '', '', '']]), clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await api(ctx.app, h2, 'POST', `/api/oa/staff-overwrites/${r.body.batch.id}/rollback`)).status).toBe(404);
    expect((await api(ctx.app, h1, 'POST', `/api/oa/staff-overwrites/${r.body.batch.id}/rollback`)).status).toBe(200);
  });
  await step('没收到结果：按编号查回（只认本人的）；查不到的确认作废后，晚到的原请求被拒（Codex 安全审查 713ae22）', async () => {
    const body = { ...csv([['13900000003', '', '', 'P6', '', '', '', '', '']]), clientKey: randomUUID() };
    const ops = `/api/oa/staff-overwrites/ops/${body.clientKey}`;
    expect((await api<{ state: string }>(ctx.app, ctx.owner, 'GET', ops)).body).toEqual({ state: 'unknown' });
    expect((await api<{ state: string }>(ctx.app, ctx.owner, 'POST', `${ops}/abandon`, {})).body).toEqual({ state: 'abandoned' });
    expect(err(await api(ctx.app, ctx.owner, 'POST', '/api/oa/staff-overwrites', body))).toBe('OP_ABANDONED');
    // 已生效的查回 done；别人的编号 403
    const done = { ...csv([['13900000003', '', '', 'P7', '', '', '', '', '']]), clientKey: randomUUID() };
    const r = await api<{ batch: OverwriteBatch }>(ctx.app, ctx.owner, 'POST', '/api/oa/staff-overwrites', done);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/oa/staff-overwrites/ops/${done.clientKey}/abandon`, {})).body).toEqual({ state: 'done', id: r.body.batch.id });
    expect((await api(ctx.app, await login(ctx.app, 'ow_h'), 'GET', `/api/oa/staff-overwrites/ops/${done.clientKey}`)).status).toBe(403);
  });
  await step('模板可以下载', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/oa/staff-overwrites/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
  });
});

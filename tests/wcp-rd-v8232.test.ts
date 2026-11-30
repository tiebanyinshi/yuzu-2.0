// WCP 需求文档（店主 2026-11-29，RD-01–RD-06，docs/V8232_WCP.md）里要服务端兜底的部分：
//   RD-05 打卡：页面置灰只是引导，提交时服务端按打卡点再算一次距离——伪造的范围外位置、没带位置一律拒绝且不落库；
//         边界按后台配置的半径（距离 = 半径算范围内，半径 + 1 米算范围外）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { distanceMeters, type AttendanceSetup } from '../src/shared/oa';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const HERE = { lat: 31.230416, lng: 121.473701 };

let ctx: TestContext;
type Emp = { id: number; cookie: string };

const hire = async (username: string, position = 'front.staff'): Promise<Emp> => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return { id: (r.body as { id: number }).id, cookie: await login(ctx.app, username) };
};
const create = async (path: string, body: object) => {
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/attendance/${path}`, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as AttendanceSetup;
};

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await ctx.close();
});

describe('RD-05 打卡：服务端二次校验距离', () => {
  let emp: Emp;
  const punch = (body: object, clientKey = randomUUID()) => api(ctx.app, emp.cookie, 'POST', '/api/oa/attendance/punch', { clientKey, storeId: DEFAULT_STORE_ID, ...body });
  const count = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_punches WHERE staff_id = ${emp.id}`)[0]!.n);
  /** 正北方向离 HERE 恰好 meters 米（按服务端同一个算法取整）的点 */
  const north = (meters: number) => {
    let lat = HERE.lat;
    while (distanceMeters(HERE, { lat, lng: HERE.lng }) < meters) lat += 0.000001;
    expect(distanceMeters(HERE, { lat, lng: HERE.lng })).toBe(meters);
    return { lat: Number(lat.toFixed(6)), lng: HERE.lng };
  };

  beforeAll(async () => {
    emp = await hire('wcp_punch', 'male.staff');
    const s = await create('locations', { name: '围栏点', lat: HERE.lat, lng: HERE.lng, radiusM: 100 });
    const loc = s.locations.find((x) => x.name === '围栏点')!.id;
    await create('groups', { name: '围栏组', gpsRequired: true, locationIds: [loc], memberIds: [emp.id] });
  });

  it('伪造范围外的位置提交：拒绝（LOCATION_OUT，写明最近的打卡点与距离），不落库', async () => {
    const before = await count();
    const far = north(850);
    const r = await punch({ ...far, accuracy: 5 });
    expect(r.status).toBe(422);
    expect(code(r)).toBe('LOCATION_OUT');
    expect((r.body as { error: { message: string } }).error.message).toContain('「围栏点」850 米（范围 100 米）');
    expect(await count()).toBe(before);
  });

  it('没带位置（定位失败时绕过页面直接提交）：拒绝（LOCATION_REQUIRED），不落库', async () => {
    const before = await count();
    expect(code(await punch({}))).toBe('LOCATION_REQUIRED');
    expect(code(await punch({ lat: HERE.lat }))).toBe('BAD_REQUEST'); // 只带纬度：输入校验就拦下
    expect(await count()).toBe(before);
  });

  it('边界与后台半径一致：101 米拒绝，100 米通过（记下距离与打卡点）', async () => {
    expect(code(await punch(north(101)))).toBe('LOCATION_OUT');
    const ok = await punch(north(100));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((ok.body as { punch: { locationOk: boolean; distanceM: number; locationName: string } }).punch).toMatchObject({ locationOk: true, distanceM: 100, locationName: '围栏点' });
  });

  it('被拒的操作编号换成范围内的位置重提：按新请求重新校验（拒绝不占用编号），范围内才落库', async () => {
    const key = randomUUID();
    expect(code(await punch(north(300), key))).toBe('LOCATION_OUT');
    const before = await count();
    const r = await punch(HERE, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await count()).toBe(before + 1);
  });
});

describe('RD-03 员工账号：部门（含子部门）+ 姓名 / 账号模糊搜索，服务端过滤', () => {
  type Row = { username: string; displayName: string };
  const list = async (query: Record<string, string>) => {
    const r = await api(ctx.app, ctx.owner, 'GET', `/api/staff?${new URLSearchParams(query).toString()}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body as Row[]).map((x) => x.username).sort();
  };
  const deptVersion = async (key: string) => Number((await ctx.sql<{ version: number }[]>`SELECT version FROM org_departments WHERE key = ${key}`)[0]!.version);

  beforeAll(async () => {
    for (const [username, displayName, position] of [
      ['wcp_zs', '张三丰', 'front.staff'],
      ['wcp_zxm', '张小明', 'eng.staff'],
      ['wcp_ls', '李四', 'front.staff'],
      ['wcp_ww', '王五（张家口）', 'kitchen.staff'],
    ] as const) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName, position, password: PASSWORD });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    // 工程部挂到前厅部下面：选前厅部要连工程部的人一起出来
    const r = await api(ctx.app, ctx.owner, 'PUT', '/api/oa/org/departments/eng', { parentKey: 'front', headStaffId: null, version: await deptVersion('eng') });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('部门树接口：名字与上下级（负责人也能看）', async () => {
    const r = await api(ctx.app, ctx.owner, 'GET', '/api/staff/departments');
    expect(r.status).toBe(200);
    expect(r.body).toContainEqual({ key: 'eng', name: expect.any(String), parentKey: 'front' });
  });

  it('选部门：只出该部门及其子部门的账号；姓名、账号片段模糊命中；两个条件叠加；清空恢复全量', async () => {
    const all = await list({});
    expect(all.length).toBeGreaterThan(4);
    expect(await list({ dept: 'front' })).toEqual(['wcp_ls', 'wcp_zs', 'wcp_zxm']);
    expect(await list({ dept: 'eng' })).toEqual(['wcp_zxm']);
    expect(await list({ q: '张' })).toEqual(['wcp_ww', 'wcp_zs', 'wcp_zxm']);
    expect(await list({ q: 'WCP_Z' })).toEqual(['wcp_zs', 'wcp_zxm']);
    expect(await list({ q: '张', dept: 'front' })).toEqual(['wcp_zs', 'wcp_zxm']);
    expect(await list({ q: '张', dept: 'kitchen' })).toEqual(['wcp_ww']);
    expect(await list({ q: '没有这个人' })).toEqual([]);
    // % _ 当普通字符：不会变成「全部」
    expect(await list({ q: '%' })).toEqual([]);
    expect(await list({ q: '_' })).toEqual(['wcp_ls', 'wcp_punch', 'wcp_ww', 'wcp_zs', 'wcp_zxm']);
    expect(await list({ q: '  ' })).toEqual(all);
    expect(await list({ dept: 'nosuch' })).toEqual([]);
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/staff?dept=Front-1')).status).toBe(400);
  });

  it('改部门名以后，部门筛选跟着显示新名字', async () => {
    await ctx.sql`UPDATE org_departments SET name = '前厅部（新）' WHERE key = 'front'`;
    const r = await api(ctx.app, ctx.owner, 'GET', '/api/staff/departments');
    expect((r.body as { key: string; name: string }[]).find((d) => d.key === 'front')!.name).toBe('前厅部（新）');
    await ctx.sql`UPDATE org_departments SET name = '前厅部' WHERE key = 'front'`;
  });

  it('账号多（600 个以上）时按全部数据搜，不只当前页', async () => {
    await ctx.sql`
      INSERT INTO staff (username, display_name, role, password_hash, position)
      SELECT 'bulk' || i, '批量员工' || i, 'clerk', 'x', CASE WHEN i % 2 = 0 THEN 'front.staff' ELSE 'kitchen.staff' END FROM generate_series(1, 600) i`;
    expect(await list({ q: '批量员工599' })).toEqual(['bulk599']);
    expect((await list({ q: '批量员工', dept: 'kitchen' })).length).toBe(300);
    expect((await list({ q: 'bulk' })).length).toBe(600);
  });
});

describe('RD-04 组织架构：新建 / 改名 / 换上级（防成环、不重名）、删除守卫、主管搜索', () => {
  type Dept = { key: string; name: string; parentKey: string | null; version: number; builtin: boolean; head: { id: number; name: string; empNo: string | null; designated: boolean } | null };
  type Org = { departments: Dept[] };
  const org = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/oa/org')).body as Org;
  const dept = async (key: string) => (await org()).departments.find((d) => d.key === key)!;
  const create = async (body: object) => api(ctx.app, ctx.owner, 'POST', '/api/oa/org/departments', { clientKey: randomUUID(), ...body });
  const put = async (key: string, body: object) => {
    const d = await dept(key);
    return api(ctx.app, ctx.owner, 'PUT', `/api/oa/org/departments/${key}`, { parentKey: d.parentKey, headStaffId: null, version: d.version, ...body });
  };
  const del = async (key: string) => api(ctx.app, ctx.owner, 'POST', `/api/oa/org/departments/${key}/delete`, { version: (await dept(key)).version });
  let a = '';
  let b = '';

  it('新建：名称必填、不重名（去空白、不分大小写）；出现在树里的正确层级；可以建成顶级', async () => {
    expect(code(await create({ name: '  ', parentKey: 'gmo' }))).toBe('BAD_REQUEST');
    let r = await create({ name: '新媒体中心', parentKey: 'gmo' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    a = (r.body as { key: string }).key;
    expect(a).toMatch(/^x[a-z]{9}$/);
    expect(await dept(a)).toMatchObject({ name: '新媒体中心', parentKey: 'gmo', builtin: false, head: null });
    expect(code(await create({ name: ' 新媒体中心 ', parentKey: null }))).toBe('DEPT_NAME_EXISTS');
    expect(code(await create({ name: '前厅部', parentKey: null }))).toBe('DEPT_NAME_EXISTS');
    expect(code(await create({ name: '外包组', parentKey: 'nosuch' }))).toBe('PARENT_INVALID');
    r = await create({ name: '短视频组', parentKey: a });
    b = (r.body as { key: string }).key;
    expect(await dept(b)).toMatchObject({ parentKey: a });
    r = await create({ name: 'Studio' });
    expect(r.status).toBe(201);
    expect(await dept((r.body as { key: string }).key)).toMatchObject({ parentKey: null });
    expect(code(await create({ name: 'studio' }))).toBe('DEPT_NAME_EXISTS');
    const audit = await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'org_department_created'`;
    expect(audit.length).toBe(3);
  });

  it('改名与换上级：改名全局同步（员工账号的部门筛选）；不重名；不能把自己或子部门设为上级', async () => {
    expect((await put(a, { name: '新媒体部' })).status).toBe(200);
    const brief = (await api(ctx.app, ctx.owner, 'GET', '/api/staff/departments')).body as { key: string; name: string }[];
    expect(brief.find((d) => d.key === a)!.name).toBe('新媒体部');
    expect(code(await put(a, { name: '短视频组' }))).toBe('DEPT_NAME_EXISTS');
    // 把 A 的上级改成它的子部门 B：拒绝；改成自己：拒绝
    expect(code(await put(a, { parentKey: b }))).toBe('PARENT_CYCLE');
    expect(code(await put(a, { parentKey: a }))).toBe('PARENT_CYCLE');
    // 岗位体系的部门同样：总经办不能挂到前厅部下面（前厅部在总经办下）
    expect(code(await put('gmo', { parentKey: 'front' }))).toBe('PARENT_CYCLE');
    // 岗位体系的部门照旧要有上级；新建的可以改成顶级
    expect(code(await put('front', { parentKey: null }))).toBe('PARENT_INVALID');
    expect((await put(b, { parentKey: null })).status).toBe(200);
    expect((await put(b, { parentKey: a })).status).toBe(200);
    // 不带 name 的老调用照旧（只改上级与主管）
    const d = await dept('male');
    const r = await api(ctx.app, ctx.owner, 'PUT', '/api/oa/org/departments/male', { parentKey: 'gmo', headStaffId: null, version: d.version });
    expect(r.status).toBe(200);
    expect((await dept('male')).name).toBe(d.name);
  });

  it('删除（Q1）：有子部门、有在职员工、岗位体系的部门都拒绝并写明原因；空的新部门能删', async () => {
    const hasKids = await del(a);
    expect(code(hasKids)).toBe('DEPT_HAS_CHILDREN');
    expect((hasKids.body as { error: { message: string } }).error.message).toContain('短视频组');
    // 岗位体系的部门（有没有人都）不能删；新建的部门有人用它的岗位时不能删见 tests/org-positions-v8241.test.ts（8.2.41）
    expect(code(await del('kitchen'))).toBe('DEPT_HAS_POSITIONS');
    expect(code(await del('vip'))).toBe('DEPT_HAS_POSITIONS');
    expect((await del(b)).status).toBe(200);
    expect((await del(a)).status).toBe(200);
    expect((await org()).departments.some((d) => d.key === a || d.key === b)).toBe(false);
    expect(code(await api(ctx.app, ctx.owner, 'POST', `/api/oa/org/departments/${a}/delete`, { version: 1 }))).toBe('NOT_FOUND');
  });

  it('选主管：全公司按姓名、工号、账号模糊搜，带工号与部门；离职的不出；保存后部门详情的主管写姓名 + 工号', async () => {
    const zs = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'wcp_zs'`)[0]!.id);
    const p = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/employees/${zs}/profile`, { empNo: 'QT0901', phone: null, hireDate: null, version: 0 });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    type Hit = { staffId: number; name: string; empNo: string | null; departmentName: string | null };
    const search = async (q: string) => (await api(ctx.app, ctx.owner, 'GET', `/api/oa/org/staff-search?q=${encodeURIComponent(q)}`)).body as Hit[];
    expect((await search('张三')).map((h) => h.staffId)).toEqual([zs]);
    expect(await search('0901')).toEqual([expect.objectContaining({ staffId: zs, name: '张三丰', empNo: 'QT0901', departmentName: '前厅部' })]);
    expect((await search('wcp_zx')).map((h) => h.name)).toEqual(['张小明']);
    // 跨部门：给厨房部指定前厅部的人
    expect((await put('kitchen', { headStaffId: zs })).status).toBe(200);
    expect((await dept('kitchen')).head).toEqual({ id: zs, name: '张三丰', empNo: 'QT0901', designated: true });
    // 离职的不出现在候选里
    const ls = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'wcp_ls'`)[0]!.id);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${ls}/leave`, { leaveDate: '2026-11-29', version: 0 })).status).toBe(200);
    expect(await search('李四')).toEqual([]);
  });

  it('新建带操作编号（Codex 审查 4acb976 的 P1）：同一编号原样重提只建一个（删了也不再建）；换内容拒绝；查回认得；确认作废后晚到的原请求拒绝', async () => {
    const count = async (name: string) => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM org_departments WHERE name = ${name}`)[0]!.n);
    // 没带编号：拒绝
    expect(code(await api(ctx.app, ctx.owner, 'POST', '/api/oa/org/departments', { name: '无编号部' }))).toBe('BAD_REQUEST');
    const key = randomUUID();
    const first = await create({ clientKey: key, name: '幂等部', parentKey: 'gmo' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const made = first.body as { id: number; key: string; replayed: boolean };
    expect(made.replayed).toBe(false);
    // 原样重提：返回原来那一个，不另建
    const again = await create({ clientKey: key, name: '幂等部', parentKey: 'gmo' });
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ id: made.id, key: made.key, replayed: true });
    expect(await count('幂等部')).toBe(1);
    // 同一编号换了内容：拒绝，不建
    expect(code(await create({ clientKey: key, name: '幂等部二', parentKey: 'gmo' }))).toBe('IDEMPOTENCY_CONFLICT');
    expect(await count('幂等部二')).toBe(0);
    // 查回：已登记，refId 是新部门的数字编号
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${key}?type=oa_org_dept_create`)).body).toMatchObject({ found: true, abandoned: false, refId: made.id });
    // 已经建了的编号不能作废（作废返回查回的结果）
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${key}/abandon`, { type: 'oa_org_dept_create', summary: '幂等部' })).body).toMatchObject({ found: true });
    // 部门删了以后同一编号再晚到：照样只认原来那次，不再建
    expect((await del(made.key)).status).toBe(200);
    const late = await create({ clientKey: key, name: '幂等部', parentKey: 'gmo' });
    expect(late.status).toBe(201);
    expect(late.body).toMatchObject({ id: made.id, key: null, replayed: true });
    expect(await count('幂等部')).toBe(0);

    // 确认作废：查不到 → 作废 → 原请求晚到被拒（OP_ABANDONED），不建
    const lost = randomUUID();
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${lost}?type=oa_org_dept_create`)).body).toMatchObject({ found: false, abandoned: false });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'oa_org_dept_create', summary: '作废部' })).body).toMatchObject({ found: false, abandoned: true });
    expect(code(await create({ clientKey: lost, name: '作废部', parentKey: 'gmo' }))).toBe('OP_ABANDONED');
    expect(await count('作废部')).toBe(0);
    // 作废登记只拦同类型：别的业务类型的作废拦不住新建
    const other = randomUUID();
    await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${other}/abandon`, { type: 'oa_staff_import', summary: 'x' });
    expect((await create({ clientKey: other, name: '别类作废部', parentKey: 'gmo' })).status).toBe(201);
  });

  it('没有组织架构管理权限的：新建、删除、搜主管都 403', async () => {
    const clerk = await hire('wcp_noorg', 'front.staff');
    expect((await api(ctx.app, clerk.cookie, 'POST', '/api/oa/org/departments', { name: '偷建' })).status).toBe(403);
    expect((await api(ctx.app, clerk.cookie, 'POST', '/api/oa/org/departments/front/delete', { version: 1 })).status).toBe(403);
    expect((await api(ctx.app, clerk.cookie, 'GET', '/api/oa/org/staff-search?q=张')).status).toBe(403);
  });
});

describe('RD-06 我的排班「班次信息」：门店启用的全部班次，只读、与后台配置一致', () => {
  it('列出启用的班次（名称、上下班、休息段、跨天）；停用的不列；后台改了跟着变；登录的员工都能看', async () => {
    const emp = await hire('wcp_shiftview', 'front.staff');
    let s = await create('shifts', { name: '早班W', startMinute: 480, endMinute: 960, restStartMinute: 720, restEndMinute: 780 });
    const early = s.shifts.find((x) => x.name === '早班W')!;
    s = await create('shifts', { name: '夜班W', startMinute: 1320, endMinute: 360 });
    const night = s.shifts.find((x) => x.name === '夜班W')!;
    s = await create('shifts', { name: '停用W', startMinute: 600, endMinute: 1080 });
    const off = s.shifts.find((x) => x.name === '停用W')!;
    const offRes = await api(ctx.app, ctx.owner, 'PUT', `/api/oa/attendance/shifts/${off.id}`, { ...off, active: false });
    expect(offRes.status, JSON.stringify(offRes.body)).toBe(200);
    type Info = { id: number; name: string; startMinute: number; endMinute: number; restStartMinute: number | null; restEndMinute: number | null };
    const list = async () => (await api(ctx.app, emp.cookie, 'GET', '/api/oa/me/shifts')).body as Info[];
    let rows = await list();
    expect(rows.find((r) => r.id === early.id)).toEqual({ id: early.id, name: '早班W', startMinute: 480, endMinute: 960, restStartMinute: 720, restEndMinute: 780 });
    expect(rows.find((r) => r.id === night.id)).toMatchObject({ startMinute: 1320, endMinute: 360, restStartMinute: null });
    expect(rows.some((r) => r.id === off.id)).toBe(false);
    // 与后台的班次清单（启用的）一致
    const setupShifts = ((await api(ctx.app, ctx.owner, 'GET', '/api/oa/attendance/setup')).body as { shifts: { id: number; active: boolean }[] }).shifts;
    expect(rows.map((r) => r.id).sort()).toEqual(
      setupShifts
        .filter((x) => x.active)
        .map((x) => Number(x.id))
        .sort(),
    );
    // 后台改名、改时间：这里跟着变
    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/oa/attendance/setup')).body as { shifts: (Info & { version: number })[] };
    const e = cur.shifts.find((x) => Number(x.id) === early.id)!;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/oa/attendance/shifts/${early.id}`, { ...e, name: '早班W2', startMinute: 450 })).status).toBe(200);
    rows = await list();
    expect(rows.find((r) => r.id === early.id)).toMatchObject({ name: '早班W2', startMinute: 450 });
    expect((await api(ctx.app, '', 'GET', '/api/oa/me/shifts')).status).toBe(401);
  });
});

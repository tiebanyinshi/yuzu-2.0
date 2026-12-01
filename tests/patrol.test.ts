// 8.0.9 安保巡场（docs/PATROL_V809.md）：场所与场所码、谁能巡场与谁能看、打卡的幂等与去重、
// 断网补交的时间范围、换码与停用、每天的清单、记录与导出、作废、模块开关。全部是合成数据。
// 8.0.11 巡场轮次（第 11 节）：同一个场所每轮只记一次（XC14）、巡场间隔可调（XC13，从今天起，以前的日子照旧，XC15）、按轮的清单。
// 前面几段把巡场间隔设成 24 小时（一天一轮），按轮的清单在最后一段用过去的某一天、拨好员工端的「此刻」来测，不受跑测试的时刻影响。
// 8.2.47 柚子饭堂网页停用：员工端在员工小程序里（staffmp/canteen.ts 照调 patrolDayPortal、recordPatrolCheckin），这里直接调这两个函数；
// 谁能巡场只看饭卡对上的 WCP 账号的岗位（保安部员工能打卡，负责人另外能看记录），没对上的一律不能（去掉了按巡场部门的过渡）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { patrolDateAt, patrolDayRounds, patrolLink, parsePatrolToken, patrolRoundMinutesOn, patrolRoundPreview, patrolRoundsOf } from '../src/shared/patrol';
import { minuteOfDay } from '../src/shared/business-date';
import type { AppConfig } from '../src/server/config';
import { AppError } from '../src/server/lib/errors';
import type { CanteenSessionEmployee } from '../src/server/modules/canteen';
import { enabledErpModules } from '../src/server/modules/erp';
import { patrolAccess, patrolDayPortal, recordPatrolCheckin } from '../src/server/modules/patrol';
import { createStaff } from '../src/server/modules/staff';
import { api, PASSWORD, setup, type TestContext } from './helpers';

const SECRET = 'patrol-test-secret-0123456789abcdef-0123456789';

let ctx: TestContext;
let config: AppConfig;
/** 员工端的「此刻」：测试里可以往后拨 */
let nowMs = Date.now();

interface Person {
  id: number;
  name: string;
  empNo: string;
  me: CanteenSessionEmployee;
  staffId: number | null;
}

/** 照接口的样子收结果：成功 200 + 结果，业务错误给状态码与错误码 */
async function call<T = any>(fn: () => Promise<unknown>): Promise<{ status: number; body: T }> {
  try {
    return { status: 200, body: JSON.parse(JSON.stringify(await fn())) as T };
  } catch (error) {
    if (error instanceof AppError) return { status: error.status, body: { error: { code: error.code, message: error.message } } as T };
    throw error;
  }
}
/** 这里的人都是普通岗位（保安部按岗位）：没有 patrol.read / patrol.manage；有这两项的另见 tests/wcp-app-perms.test.ts */
const NO_PERMS = { read: false, manage: false };
const patrolOpen = async () => {
  if (!(await enabledErpModules(ctx.sql)).has('patrol')) throw new AppError(503, 'PATROL_CLOSED', '巡场还没开');
};
/** 员工小程序端的三件事：工作台里巡场的入口、这一天、打卡（员工小程序端口另外先核对登录与员工食堂开着） */
const apps = async (who: Person) => {
  if (!(await enabledErpModules(ctx.sql)).has('patrol')) return [];
  const a = await patrolAccess(ctx.sql, who.id, NO_PERMS);
  return [...(a.scan ? ['patrol'] : []), ...(a.view ? ['patrolLog'] : [])];
};
const dayOf = (who: Person, query: Record<string, string> = {}) =>
  call(async () => {
    await patrolOpen();
    return patrolDayPortal(ctx.sql, config, who.me, NO_PERMS, query, nowMs);
  });
const checkin = (who: Person, body: Record<string, unknown>) =>
  call(async () => {
    await patrolOpen();
    return recordPatrolCheckin({ sql: ctx.sql, config }, who.me, NO_PERMS, body, nowMs);
  });
const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie = ctx.owner) => api<T>(ctx.app, cookie, method, url, payload);

/** 加一张饭卡；给了岗位的同时开一个 WCP 账号（这个岗位）并对上（人事在后台对上的样子），没给的不对上 */
async function hire(empNo: string, name: string, departmentId: number | null, position: string | null | undefined = undefined): Promise<Person> {
  const made = await admin('POST', '/api/erp/canteen/employees', { empNo, name, departmentId });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const id = Number(made.body.employee.id);
  let staffId: number | null = null;
  if (position !== undefined) {
    staffId = await createStaff(ctx.sql, { username: `p${empNo.toLowerCase()}`, displayName: name, role: 'clerk', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET position = ${position} WHERE id = ${staffId}`;
    await ctx.sql`INSERT INTO staffmp_canteen_links (staff_id, employee_id, method, linked_by) VALUES (${staffId}, ${id}, 'admin', ${ctx.ownerId})`;
  }
  const [e] = await ctx.sql<CanteenSessionEmployee[]>`SELECT id, emp_no, name, role, avatar, department_id, code_epoch FROM canteen_employees WHERE id = ${id}`;
  return { id, name, empNo, staffId, me: { ...e!, id, departmentId: e!.departmentId === null ? null : Number(e!.departmentId), codeEpoch: Number(e!.codeEpoch) } };
}

let security: number;
let guard: Person;
let guard2: Person;
let manager: Person;
let other: Person;
let unlinked: Person;
const points: Record<string, { id: number; token: string; version: number }> = {};

const addPoint = async (name: string, area = '', key = randomUUID()) => admin('POST', '/api/erp/patrol/points', { clientKey: key, name, area });
const scan = (who: Person, code: string, extra: Record<string, unknown> = {}, key = randomUUID()) => checkin(who, { clientKey: key, code, employeeId: who.id, ...extra });
const settings = async () => (await admin('GET', '/api/erp/patrol/settings')).body as { rev: number; roundMinutes: number; roundChanges: { from: string; minutes: number }[] };
const today = async () => (await admin('GET', '/api/erp/patrol/day')).body.today as string;

beforeAll(async () => {
  ctx = await setup();
  // 用例里有补报 10 分钟前、往后拨几分钟的打卡：刚过营业日切换（默认 06:00）时跑，补报的那一笔会落到前一个营业日
  // （CI 在 06:05 红过一次）。打卡的记录时刻用的是数据库的真实时间，员工端的「此刻」也只能是真实时间，
  // 所以把这个用例库的营业日切换点挪到离现在最远的整点（0–12 点里挑），跑完整个文件也碰不到切换。
  const minuteNow = minuteOfDay(new Date(), ctx.config.timezone);
  const distance = (h: number) => {
    const d = (((minuteNow - h * 60) % 1440) + 1440) % 1440;
    return Math.min(d, 1440 - d);
  };
  const startHour = Array.from({ length: 13 }, (_, h) => h).sort((a, b) => distance(b) - distance(a))[0]!;
  expect((await admin('PUT', '/api/settings', { businessDayStartHour: startHour })).status).toBe(200);
  nowMs = Date.now();
  config = { ...ctx.config, canteen: { port: null, host: '127.0.0.1', codeSecret: SECRET, trustProxy: [] } };
  expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: true } })).status).toBe(200);
  security = Number((await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('安保部') RETURNING id`)[0]!.id);
  const kitchen = Number((await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('合成后厨') RETURNING id`)[0]!.id);
  guard = await hire('A101', '保安老张', security, 'security.staff');
  guard2 = await hire('A102', '保安小李', security, 'security.staff');
  manager = await hire('G001', '保安部王姐', null, 'security.lead');
  other = await hire('K101', '后厨小陈', kitchen, null);
  // 部门写着安保部、但饭卡没对上 WCP 账号：8.2.47 起不能巡场（去掉了按巡场部门的过渡）
  unlinked = await hire('A199', '没对上的保安', security);
});

afterAll(async () => {
  await ctx?.close();
});

describe('模块与权限', () => {
  it('安保巡场依赖员工食堂；店员（没有巡场权限）看不到后台接口', async () => {
    const mods = (await admin('GET', '/api/erp/modules')).body.modules as { key: string; group: string; requires: string[]; enabled: boolean }[];
    const patrol = mods.find((m) => m.key === 'patrol')!;
    // 8.0.18：员工食堂、安保巡场的页面挪到了管理后台「人员与行政」，注册表里记成「后台」（开关与接口拦截照旧）
    expect(patrol).toMatchObject({ group: '后台', requires: ['canteen'], enabled: true });
    expect(mods.find((m) => m.key === 'canteen')!.group).toBe('后台');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/erp/patrol/day')).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/erp/patrol/points')).status).toBe(403);
  });
});

describe('场所与场所码（后台）', () => {
  it('新建带操作编号（原样重提只建一个、换内容拒绝）；启用的不重名；换码以后旧码认不出；改动带版本号', async () => {
    const key = randomUUID();
    const a = await addPoint('北门停车场', '负一层出口旁', key);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.point.token).toMatch(/^[A-Z2-7]{12}$/);
    const again = await addPoint('北门停车场', '负一层出口旁', key);
    expect(again.body).toMatchObject({ replayed: true, point: { id: a.body.point.id } });
    expect((await addPoint('北门停车场', '换了位置', key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await addPoint('北门停车场')).body.error.code).toBe('PATROL_NAME_TAKEN');
    // 确认作废的编号：原请求晚到也不建
    const lost = randomUUID();
    expect((await admin('POST', `/api/erp/ops/${lost}/abandon`, { type: 'patrol_point' })).body).toMatchObject({ found: false, abandoned: true });
    expect((await addPoint('作废了的场所', '', lost)).body.error.code).toBe('OP_ABANDONED');
    for (const [name, area] of [
      ['三楼消防通道', '东侧楼梯口'],
      ['屋顶水箱', ''],
    ] as const) {
      const r = await addPoint(name, area);
      expect(r.status).toBe(200);
      points[name] = { id: r.body.point.id, token: r.body.point.token, version: r.body.point.version };
    }
    points['北门停车场'] = { id: a.body.point.id, token: a.body.point.token, version: a.body.point.version };

    const list = (await admin('GET', '/api/erp/patrol/points')).body as { points: { name: string; token: string }[]; portalUrl: string };
    expect(list.points.map((p) => p.name)).toEqual(['北门停车场', '三楼消防通道', '屋顶水箱']);
    // 改名与版本号
    const water = points['屋顶水箱']!;
    const up = await admin('PUT', `/api/erp/patrol/points/${water.id}`, { name: '屋顶水箱间', area: '7 楼上去', sortOrder: 5, active: true, version: water.version });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect((await admin('PUT', `/api/erp/patrol/points/${water.id}`, { name: '旧的版本', area: '', sortOrder: 0, active: true, version: water.version })).body.error.code).toBe('PATROL_POINT_CHANGED');
    water.version = up.body.point.version;
    // 换码：旧码失效
    const rot = await admin('POST', `/api/erp/patrol/points/${water.id}/token`, { version: water.version });
    expect(rot.status).toBe(200);
    expect(rot.body.point.token).not.toBe(water.token);
    water.token = rot.body.point.token;
    water.version = rot.body.point.version;
  });
});

describe('谁能巡场、谁能看（XC1、XC2；8.2.44 起按 WCP 保安部，8.2.47 起只认这个）', () => {
  it('保安部员工有「巡场」、负责人另有「巡场记录」；别的岗位、没对上 WCP 账号的（部门写着安保部也不行）都没有、接口也拒绝', async () => {
    const s = await settings();
    // 没设过巡场间隔：默认 3 小时一轮（XC13）
    expect(s).toMatchObject({ roundMinutes: 180, roundChanges: [] });
    expect(s).not.toHaveProperty('departmentIds');
    // 这几段先设成 24 小时一轮（一天一轮）：结果不受跑测试的时刻影响。旧页面还带着巡场部门、能看记录的人：不认、不存
    const saved = await admin('PUT', '/api/erp/patrol/settings', { departmentIds: [security], viewerIds: [other.id], roundMinutes: 1440, rev: s.rev });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ patrolStaffCount: 3, roundMinutes: 1440, roundChanges: [{ minutes: 1440 }] });
    expect(saved.body).not.toHaveProperty('viewerIds');
    // 拿旧的版本号再存：拒绝，不盖掉
    expect((await admin('PUT', '/api/erp/patrol/settings', { rev: s.rev })).body.error.code).toBe('PATROL_SETTINGS_CHANGED');
    expect(await apps(guard)).toEqual(['patrol']);
    expect(await apps(manager)).toEqual(['patrol', 'patrolLog']);
    expect(await apps(other)).toEqual([]);
    expect(await apps(unlinked)).toEqual([]);
    for (const who of [other, unlinked]) {
      expect((await scan(who, points['北门停车场']!.token)).status).toBe(403);
      expect((await dayOf(who)).status).toBe(403);
    }
    expect((await scan(unlinked, points['北门停车场']!.token)).body.error.message).toContain('没对上 WCP 账号');
  });
});

describe('巡场打卡（员工端）', () => {
  it('扫整个地址或单独的码都认；同一个编号原样返回；同一个场所这一轮打过以后，谁再扫都只提示「这一轮已打过卡」（XC14）', async () => {
    const north = points['北门停车场']!;
    const link = patrolLink('https://staff.example.com', north.token);
    expect(parsePatrolToken(link)).toBe(north.token);
    const key = randomUUID();
    const first = await scan(guard, link, { via: 'link' }, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({
      status: 'ok',
      checkin: { pointName: '北门停车场', area: '负一层出口旁', late: false, employeeName: '保安老张', mine: true },
      round: { no: 1 },
      pointCount: 1,
    });
    // 回复丢了原样重提：同一条
    const replay = await scan(guard, link, { via: 'link' }, key);
    expect(replay.body).toMatchObject({ status: 'ok', checkin: { id: first.body.checkin.id } });
    // 别人拿这个编号：拒绝
    expect((await scan(guard2, link, {}, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 1 分钟后同一个人再扫：这一轮已打过卡，不重复记
    nowMs += 60_000;
    const dup = await scan(guard, north.token.toLowerCase());
    expect(dup.body).toMatchObject({ status: 'already', checkin: { id: first.body.checkin.id, mine: true }, pointCount: 1 });
    // 另一位保安扫同一个码：这一轮已经由老张打过，也不另记
    expect((await scan(guard2, north.token)).body).toMatchObject({ status: 'already', checkin: { id: first.body.checkin.id, employeeName: '保安老张', mine: false }, pointCount: 1 });
    // 隔了 3 分钟也一样（8.0.9 是隔 2 分钟以上再记一次）
    nowMs += 3 * 60_000;
    expect((await scan(guard, north.token)).body).toMatchObject({ status: 'already', pointCount: 1 });
    // 别的场所照样能打
    expect((await scan(guard2, points['屋顶水箱']!.token)).body).toMatchObject({ status: 'ok', checkin: { pointName: '屋顶水箱间' }, pointCount: 1 });
  });

  it('不是巡场码、换过码的旧码、停用的场所都拒绝；时间比门店快太多、24 小时以前的拒绝；断网补交的标「离线补登」', async () => {
    expect((await scan(guard, 'YZC1:12:345:ABCDEFGH')).body.error.code).toBe('PATROL_CODE_INVALID');
    expect((await scan(guard, 'https://example.com/whatever')).body.error.code).toBe('PATROL_CODE_INVALID');
    // 换码前的旧码：认不出
    const water = points['屋顶水箱']!;
    const before = (await ctx.sql<{ token: string }[]>`SELECT token FROM patrol_points WHERE id = ${water.id}`)[0]!.token;
    expect(before).toBe(water.token);
    const rot = await admin('POST', `/api/erp/patrol/points/${water.id}/token`, { version: water.version });
    expect((await scan(guard, water.token)).body.error.code).toBe('PATROL_CODE_UNKNOWN');
    water.token = rot.body.point.token;
    water.version = rot.body.point.version;
    // 停用的场所
    const fire = points['三楼消防通道']!;
    const off = await admin('PUT', `/api/erp/patrol/points/${fire.id}`, { name: '三楼消防通道', area: '东侧楼梯口', sortOrder: 0, active: false, version: fire.version });
    expect(off.status).toBe(200);
    expect((await scan(guard, fire.token)).body.error.code).toBe('PATROL_POINT_INACTIVE');
    const on = await admin('PUT', `/api/erp/patrol/points/${fire.id}`, { name: '三楼消防通道', area: '东侧楼梯口', sortOrder: 0, active: true, version: off.body.point.version });
    fire.version = on.body.point.version;
    // 时间
    expect((await scan(guard, fire.token, { scannedAt: new Date(nowMs + 5 * 60_000).toISOString() })).body.error.code).toBe('CLOCK_AHEAD');
    expect((await scan(guard, fire.token, { scannedAt: new Date(nowMs - 25 * 3_600_000).toISOString() })).body.error.code).toBe('SCAN_TOO_OLD');
    // 断网 10 分钟前扫的，现在补交：标离线补登
    const late = await scan(guard, fire.token, { scannedAt: new Date(nowMs - 10 * 60_000).toISOString(), via: 'scan' });
    expect(late.status, JSON.stringify(late.body)).toBe(200);
    expect(late.body.checkin.late).toBe(true);
  });

  it('这台手机换了人登录：上一位断网扫的不记到这一位名下（Codex 审查 ae12728）', async () => {
    const north = points['北门停车场']!;
    const before = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM patrol_checkins`)[0]!.n;
    // 登录的是老张，交的这一笔记在小李名下：不记，回 409（手机上留着等小李登录再交）
    const other = await scan(guard, north.token, { employeeId: guard2.id });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('PATROL_OTHER_EMPLOYEE');
    // 没带是谁扫的：格式不对
    const { status } = await checkin(guard, { clientKey: randomUUID(), code: north.token });
    expect(status).toBe(400);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM patrol_checkins`)[0]!.n).toBe(before);
  });

  it('WCP 账号调离保安部、饭卡停用以后马上没有巡场；饭卡的部门不算数', async () => {
    const extra = await hire('A103', '保安临时', null, 'security.staff');
    expect(await apps(extra)).toEqual(['patrol']);
    await ctx.sql`UPDATE staff SET position = NULL WHERE id = ${extra.staffId}`;
    expect((await scan(extra, points['北门停车场']!.token)).status).toBe(403);
    expect(await apps(extra)).toEqual([]);
    await ctx.sql`UPDATE staff SET position = 'security.staff' WHERE id = ${extra.staffId}`;
    await ctx.sql`UPDATE canteen_employees SET active = false WHERE id = ${extra.id}`;
    expect((await scan(extra, points['北门停车场']!.token)).status).toBe(403);
    expect(await apps(extra)).toEqual([]);
  });
});

describe('每天的清单、记录与导出、作废', () => {
  it('后台「今天」：每个场所每一轮谁几点巡过，这一轮还没巡的个数；手机上保安只看今天，指定的人看以前的', async () => {
    const day = (await admin('GET', '/api/erp/patrol/day')).body as {
      points: { name: string; count: number; byRound: unknown[][] }[];
      total: number;
      date: string;
      roundMinutes: number;
      rounds: { no: number; state: string; expected: number; done: number }[];
      currentRound: number | null;
      currentMissing: number | null;
      missed: number;
    };
    expect(day.date).toBe(await today());
    const byName = Object.fromEntries(day.points.map((p) => [p.name, p.count]));
    expect(byName).toMatchObject({ 北门停车场: 1, 三楼消防通道: 1, 屋顶水箱间: 1 });
    expect(day.total).toBe(3);
    // 一天一轮：正在巡第 1 轮，三个场所都巡了
    expect(day).toMatchObject({ roundMinutes: 1440, currentRound: 1, currentMissing: 0, missed: 0 });
    expect(day.rounds).toMatchObject([{ no: 1, state: 'current', expected: 3, done: 3 }]);
    expect(day.points.every((p) => p.byRound.length === 1 && p.byRound[0]!.length === 1)).toBe(true);
    // 手机上：保安看今天
    const mine = await dayOf(guard);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body).toMatchObject({ total: 3, mine: 2, canViewHistory: false, currentRound: 1 });
    const yesterday = new Date(Date.parse(`${day.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    expect((await dayOf(guard, { date: yesterday })).status).toBe(403);
    // 保安部负责人：看以前的
    const past = await dayOf(manager, { date: yesterday });
    expect(past.status, JSON.stringify(past.body)).toBe(200);
    expect(past.body).toMatchObject({ date: yesterday, total: 0, canViewHistory: true });
    // 码不给员工端
    expect(JSON.stringify(mine.body)).not.toContain(points['北门停车场']!.token);
  });

  it('记录按营业日、场所、人筛选，导出与页面一致；作废要写原因、作废的不算数、不能改不能删', async () => {
    const d = await today();
    const all = (await admin('GET', `/api/erp/patrol/records?from=${d}&to=${d}`)).body as {
      rows: { id: number; name: string; late: boolean; voidedAt: string | null; roundNo: number | null }[];
      total: number;
    };
    expect(all.total).toBe(3);
    expect(all.rows.every((r) => r.roundNo === 1)).toBe(true);
    const north = await admin('GET', `/api/erp/patrol/records?from=${d}&to=${d}&pointId=${points['北门停车场']!.id}`);
    expect(north.body.total).toBe(1);
    const zhang = await admin('GET', `/api/erp/patrol/records?from=${d}&to=${d}&employeeId=${guard.id}`);
    expect(zhang.body.total).toBe(2);
    expect(all.rows.filter((r) => r.late).length).toBe(1);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/erp/patrol/records/export?from=${d}&to=${d}`, headers: { cookie: ctx.owner } });
    expect(csv.statusCode).toBe(200);
    const lines = csv.body.trim().split(/\r\n/);
    expect(lines.length).toBe(1 + 3 + 1);
    expect(lines[0]).toContain('轮次');
    expect(lines[1]).toContain('第 1 轮');
    expect(lines.at(-1)).toContain('3 次');
    // 作废一条
    const target = all.rows.find((r) => r.name === '保安小李')!;
    expect((await admin('POST', `/api/erp/patrol/checkins/${target.id}/void`, { reason: '' })).status).toBe(400);
    expect((await admin('POST', `/api/erp/patrol/checkins/${target.id}/void`, { reason: '测试扫的' })).status).toBe(200);
    expect((await admin('POST', `/api/erp/patrol/checkins/${target.id}/void`, { reason: '再作废一次' })).status).toBe(200);
    const after = await admin('GET', `/api/erp/patrol/records?from=${d}&to=${d}`);
    expect(after.body).toMatchObject({ total: 2, voided: 1 });
    expect((await admin('GET', '/api/erp/patrol/day')).body).toMatchObject({ total: 2, currentMissing: 1 });
    // 店员没有「场所与设置」权限：不能作废
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/erp/patrol/checkins/${all.rows[0]!.id}/void`, { reason: '越权' })).status).toBe(403);
    // 打卡记录、场所不能删、打卡不能改
    await expect(ctx.sql`DELETE FROM patrol_checkins WHERE id = ${target.id}`).rejects.toThrow(/禁止删除/);
    await expect(ctx.sql`UPDATE patrol_checkins SET employee_name = '改名' WHERE id = ${all.rows.find((r) => r.id !== target.id)!.id}`).rejects.toThrow(/只能作废/);
    await expect(ctx.sql`DELETE FROM patrol_points WHERE id = ${points['北门停车场']!.id}`).rejects.toThrow(/禁止删除/);
    // 查询范围
    expect((await admin('GET', `/api/erp/patrol/records?from=2026-01-01&to=2026-12-31`)).status).toBe(400);
    // 记录筛选用的场所（Codex 审查 41a2fbb）：停用的也在（以前的记录照样能单独筛、单独导出），不带场所码；店员取不到
    const fire = points['三楼消防通道']!;
    const off = await admin('PUT', `/api/erp/patrol/points/${fire.id}`, { name: '三楼消防通道', area: '东侧楼梯口', sortOrder: 0, active: false, version: fire.version });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    fire.version = off.body.point.version;
    const opts = await admin('GET', '/api/erp/patrol/point-options');
    expect(opts.status).toBe(200);
    expect((opts.body.points as { name: string; active: boolean }[]).map((p) => [p.name, p.active])).toEqual([
      ['北门停车场', true],
      ['屋顶水箱间', true],
      ['三楼消防通道', false],
    ]);
    expect(JSON.stringify(opts.body)).not.toMatch(/token/i);
    expect((await admin('GET', `/api/erp/patrol/records?from=${d}&to=${d}&pointId=${fire.id}`)).body.total).toBe(1);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/erp/patrol/point-options')).status).toBe(403);
  });

  it('这一轮已打过卡的那一笔也记下操作编号：原来那条后来被作废，重提照样是「已打过卡」、不再记一条（Codex 审查 94f53d5）', async () => {
    // 小李那条刚被作废：这一轮这个场所又能打了
    const water = points['屋顶水箱']!;
    const first = await scan(guard, water.token);
    expect(first.body).toMatchObject({ status: 'ok' });
    nowMs += 60_000;
    const key = randomUUID();
    const dup = await scan(guard, water.token, {}, key);
    expect(dup.body).toMatchObject({ status: 'already', checkin: { id: first.body.checkin.id } });
    // 「刚打过卡」的回复丢了；重提之前后台把原来那条作废了
    expect((await admin('POST', `/api/erp/patrol/checkins/${first.body.checkin.id}/void`, { reason: '测试扫的' })).status).toBe(200);
    const again = await scan(guard, water.token, {}, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ status: 'already', checkin: { id: first.body.checkin.id } });
    const valid = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM patrol_checkins WHERE point_id = ${water.id} AND voided_at IS NULL`;
    expect(valid[0]!.n).toBe(0);
    // 别人拿这个编号：拒绝；这张表只追加
    expect((await scan(guard2, water.token, {}, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    await expect(ctx.sql`DELETE FROM patrol_checkin_repeats WHERE client_key = ${key}`).rejects.toThrow(/只追加/);
  });

  it('安保巡场模块关掉：员工端回「巡场还没开」、工作台里没有巡场，后台接口按模块拦截', async () => {
    expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: false } })).status).toBe(200);
    expect((await scan(guard, points['北门停车场']!.token)).body.error.code).toBe('PATROL_CLOSED');
    expect(await apps(guard)).toEqual([]);
    expect((await admin('GET', '/api/erp/patrol/day')).body.error.code).toBe('ERP_MODULE_DISABLED');
    expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: true } })).status).toBe(200);
  });
});

describe('巡场轮次（8.0.11，XC13–XC15）', () => {
  it('分轮：从营业日切换时间起每 N 分钟一轮，除不尽时最后一轮短一些；某一天用不晚于它的最后一次改动', () => {
    const three = patrolRoundsOf('2026-11-11', 'Asia/Shanghai', 6, 180);
    expect(three).toHaveLength(8);
    expect(three[0]).toEqual({ no: 1, start: '2026-11-10T22:00:00.000Z', end: '2026-11-11T01:00:00.000Z' });
    expect(three.at(-1)!.end).toBe('2026-11-11T22:00:00.000Z');
    const five = patrolRoundsOf('2026-11-11', 'Asia/Shanghai', 6, 300);
    expect(five).toHaveLength(5);
    // 第 5 轮从 02:00 到 06:00（4 小时）
    expect(five.at(-1)).toEqual({ no: 5, start: '2026-11-11T18:00:00.000Z', end: '2026-11-11T22:00:00.000Z' });
    expect(patrolRoundsOf('2026-11-11', 'Asia/Shanghai', 6, 1440)).toHaveLength(1);
    const changes = [
      { from: '2026-11-01', minutes: 240 },
      { from: '2026-11-10', minutes: 120 },
    ];
    expect(patrolRoundMinutesOn(changes, '2026-10-31')).toBe(180);
    expect(patrolRoundMinutesOn(changes, '2026-11-05')).toBe(240);
    expect(patrolRoundMinutesOn(changes, '2026-11-10')).toBe(120);
  });

  it('按轮的清单：每一轮哪些场所打了（谁几点）、哪些漏巡；同一轮谁再扫都不另记，作废以后这一轮又能打；数据库唯一索引兜底', async () => {
    const t = await today();
    const day = new Date(Date.parse(`${t}T00:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10);
    // 两个专门的场所，建档时间拨到那一天以前（今天建的场所那一天不用巡）
    const p1 = (await addPoint('轮次甲')).body.point as { id: number; token: string };
    const p2 = (await addPoint('轮次乙')).body.point as { id: number; token: string };
    const before = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000);
    await ctx.sql`UPDATE patrol_points SET created_at = ${before} WHERE id IN ${ctx.sql([p1.id, p2.id])}`;
    // 那一天没改过间隔：按默认 3 小时分 8 轮（今天改成 24 小时不影响以前的日子，XC15）
    const plan = (await admin('GET', `/api/erp/patrol/day?date=${day}`)).body as { roundMinutes: number; rounds: { no: number; start: string; end: string }[] };
    expect(plan.roundMinutes).toBe(180);
    expect(plan.rounds).toHaveLength(8);
    const at = (no: number, minutes: number) => new Date(Date.parse(plan.rounds[no - 1]!.start) + minutes * 60_000).toISOString();
    // 员工端的「此刻」拨到那一天第 3 轮里
    const saved = nowMs;
    nowMs = Date.parse(at(3, 30));
    try {
      const a = await scan(guard, p1.token, { scannedAt: at(1, 10) });
      expect(a.body, JSON.stringify(a.body)).toMatchObject({ status: 'ok', round: { no: 1 } });
      // 同一轮小李再扫：已由老张打过
      expect((await scan(guard2, p1.token, { scannedAt: at(1, 50) })).body).toMatchObject({
        status: 'already',
        checkin: { id: a.body.checkin.id, employeeName: '保安老张', mine: false },
        round: { no: 1 },
      });
      // 下一轮：又能打
      expect((await scan(guard, p1.token, { scannedAt: at(2, 5) })).body).toMatchObject({ status: 'ok', round: { no: 2 }, pointCount: 2 });
      expect((await scan(guard2, p2.token, { scannedAt: at(2, 20) })).body).toMatchObject({ status: 'ok', round: { no: 2 } });
      expect((await scan(guard, p2.token, { scannedAt: at(3, 25) })).body).toMatchObject({ status: 'ok', round: { no: 3 } });

      // 保安部负责人：那一天（员工端的「今天」）第 3 轮正在巡；第 1 轮乙漏巡，第 3 轮甲还没巡
      const view = await dayOf(manager);
      expect(view.status, JSON.stringify(view.body)).toBe(200);
      const v = view.body as {
        date: string;
        currentRound: number;
        currentMissing: number;
        missed: number;
        total: number;
        rounds: { no: number; state: string; expected: number; done: number }[];
        points: { name: string; byRound: ({ name: string }[] | null)[] }[];
      };
      expect(v).toMatchObject({ date: day, currentRound: 3, currentMissing: 1, missed: 1, total: 4 });
      expect(v.rounds.slice(0, 4)).toMatchObject([
        { no: 1, state: 'past', expected: 2, done: 1 },
        { no: 2, state: 'past', expected: 2, done: 2 },
        { no: 3, state: 'current', expected: 2, done: 1 },
        { no: 4, state: 'future', expected: 2, done: 0 },
      ]);
      const cells = Object.fromEntries(v.points.map((p) => [p.name, p.byRound.map((x) => (x === null ? null : x.map((s) => s.name)))]));
      expect(cells['轮次甲']!.slice(0, 3)).toEqual([['保安老张'], ['保安老张'], []]);
      expect(cells['轮次乙']!.slice(0, 3)).toEqual([[], ['保安小李'], ['保安老张']]);
      // 那一天以后才建的场所，那一天每一轮都不用巡（不算漏巡）
      expect(cells['北门停车场']!.every((x) => x === null)).toBe(true);

      // 数据库兜底：同一个场所同一轮只能有一条没作废的打卡
      const row = (await ctx.sql<{ roundStart: string; roundMinutes: number }[]>`SELECT round_start, round_minutes FROM patrol_checkins WHERE id = ${a.body.checkin.id}`)[0]!;
      expect(new Date(row.roundStart).toISOString()).toBe(plan.rounds[0]!.start);
      expect(row.roundMinutes).toBe(180);
      await expect(
        ctx.sql`
          INSERT INTO patrol_checkins (point_id, point_name, employee_id, emp_no, employee_name, business_date, scanned_at, via, client_key, round_start, round_minutes)
          VALUES (${p1.id}, '轮次甲', ${guard2.id}, 'A102', '保安小李', ${day}, ${at(1, 40)}, 'scan', ${randomUUID()}, ${new Date(row.roundStart)}, 180)`,
      ).rejects.toThrow(/patrol_checkins_round_uq/);
      // 轮次也不能改
      await expect(ctx.sql`UPDATE patrol_checkins SET round_minutes = 240 WHERE id = ${a.body.checkin.id}`).rejects.toThrow(/只能作废/);

      // 作废第 1 轮甲那条：这一轮又能打
      expect((await admin('POST', `/api/erp/patrol/checkins/${a.body.checkin.id}/void`, { reason: '测试扫的' })).status).toBe(200);
      expect((await scan(guard2, p1.token, { scannedAt: at(1, 55) })).body).toMatchObject({ status: 'ok', round: { no: 1 }, checkin: { employeeName: '保安小李' } });
    } finally {
      nowMs = saved;
    }

    // 后台看那一天（已经过去）：第 4–8 轮也都算漏巡；记录里每条带轮次
    const past = (await admin('GET', `/api/erp/patrol/day?date=${day}`)).body as { missed: number; currentRound: number | null; rounds: { state: string }[] };
    expect(past.currentRound).toBeNull();
    expect(past.rounds.every((r) => r.state === 'past')).toBe(true);
    expect(past.missed).toBe(1 + 1 + 5 * 2);
    const recs = (await admin('GET', `/api/erp/patrol/records?from=${day}&to=${day}&voided=exclude`)).body as { rows: { pointName: string; roundNo: number }[] };
    expect(recs.rows.map((r) => `${r.pointName}${r.roundNo}`).sort()).toEqual(['轮次乙2', '轮次乙3', '轮次甲1', '轮次甲2']);
  });

  it('巡场间隔可以调（半小时一档，30 分钟到 24 小时）：从今天起按新的分轮，以前的日子照旧；带版本号', async () => {
    let s = await settings();
    for (const bad of [45, 20, 1500, 90.5]) {
      const r = await admin('PUT', '/api/erp/patrol/settings', { roundMinutes: bad, rev: s.rev });
      expect(r.status, `${bad}`).toBe(400);
    }
    const t = await today();
    const r = await admin('PUT', '/api/erp/patrol/settings', { roundMinutes: 240, rev: s.rev });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 今天改了两次：只留今天最后的那一次
    expect(r.body).toMatchObject({ roundMinutes: 240, roundChanges: [{ from: t, minutes: 240 }] });
    expect((await admin('GET', '/api/erp/patrol/day')).body).toMatchObject({ roundMinutes: 240 });
    expect((await admin('GET', '/api/erp/patrol/day')).body.rounds).toHaveLength(6);
    // 不传巡场间隔：不改
    s = await settings();
    const keep = await admin('PUT', '/api/erp/patrol/settings', { rev: s.rev });
    expect(keep.body).toMatchObject({ roundMinutes: 240 });
    // 以前的日子照旧按当时的（默认 3 小时）
    const old = new Date(Date.parse(`${t}T00:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10);
    expect((await admin('GET', `/api/erp/patrol/day?date=${old}`)).body).toMatchObject({ roundMinutes: 180 });
  });
});

describe('巡查起始时间（店主 2026-11-24，XC17、XC18）', () => {
  const D = '2026-11-11';
  const tz = 'Asia/Shanghai';
  // 北京时间 = UTC + 8：营业日 06:00 切换 = 前一天 22:00Z
  const z = (hhmm: string, nextDay = false) => {
    const [h, m] = hhmm.split(':').map(Number) as [number, number];
    return new Date(Date.UTC(2026, 10, 11 + (nextDay ? 1 : 0), h - 8, m)).toISOString();
  };

  it('起始 9:00、间隔 2 小时：巡场的一天从 9:00 起 24 小时，12 轮每轮都是 2 小时，到第二天 9:00（XC19）', () => {
    const r = patrolRoundsOf(D, tz, 6, 120, 9);
    expect(r).toHaveLength(12);
    expect(r[0]).toEqual({ no: 1, start: z('09:00'), end: z('11:00') });
    for (const x of r) expect(Date.parse(x.end) - Date.parse(x.start)).toBe(120 * 60_000);
    expect(r.at(-1)!.end).toBe(z('09:00', true));
    // 与预览一致
    const p = patrolRoundPreview(6, 120, 9);
    expect(p.map((x) => `${x.start}-${x.end}`).slice(0, 4)).toEqual(['09:00-11:00', '11:00-13:00', '13:00-15:00', '15:00-17:00']);
    expect(p).toHaveLength(r.length);
  });

  it('店主 2026-11-24：00:00 起每 4 小时一轮 = 一天 6 轮、每轮 4 小时（00–04……20–24），不被营业日切换截短', () => {
    const p = patrolRoundPreview(6, 240, 0);
    expect(p.map((x) => `${x.no} ${x.start}-${x.end} ${x.minutes}`)).toEqual([
      '1 00:00-04:00 240',
      '2 04:00-08:00 240',
      '3 08:00-12:00 240',
      '4 12:00-16:00 240',
      '5 16:00-20:00 240',
      '6 20:00-00:00 240',
    ]);
    const changes = [{ from: '2026-11-01', minutes: 240, startHour: 0, at: '2026-11-01T02:00:00.000Z' }];
    const { rounds } = patrolDayRounds(changes, D, tz, 6);
    expect(rounds.map((x) => x.start)).toEqual(['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'].map((h) => z(h)));
    expect(rounds.at(-1)!.end).toBe(z('00:00', true));
    // 凌晨的打卡记在这一天（不再按营业日切换算前一天）；没设起始时间的照原来
    expect(patrolDateAt(changes, z('05:00'), tz, 6)).toBe(D);
    expect(patrolDateAt(changes, z('23:59'), tz, 6)).toBe(D);
    expect(patrolDateAt([], z('05:00'), tz, 6)).toBe('2026-11-10');
    expect(patrolDateAt([], z('06:00'), tz, 6)).toBe(D);
    // 除不尽 24 小时的：最后一轮短一些
    expect(patrolRoundPreview(6, 300, 0).map((x) => x.minutes)).toEqual([300, 300, 300, 300, 240]);
  });

  it('凌晨（营业日还没切换）改成 00:00 起：这一天到改的那一刻为止，下一天从那一刻开始，已经过去的不挪', () => {
    const changes = [{ from: D, minutes: 240, startHour: 0, at: z('03:00', true) }];
    const today = patrolDayRounds(changes, D, tz, 6).rounds;
    expect(today[0]!.start).toBe(z('06:00'));
    expect(today.at(-1)).toMatchObject({ start: z('00:00', true), end: z('03:00', true) });
    expect(patrolDateAt(changes, z('02:00', true), tz, 6)).toBe(D);
    expect(patrolDateAt(changes, z('03:30', true), tz, 6)).toBe('2026-11-12');
    const next = patrolDayRounds(changes, '2026-11-12', tz, 6).rounds;
    expect(next.slice(0, 2)).toEqual([
      { no: 1, start: z('03:00', true), end: z('04:00', true) },
      { no: 2, start: z('04:00', true), end: z('08:00', true) },
    ]);
    expect(next.at(-1)!.end).toBe(new Date(Date.UTC(2026, 10, 12, 16)).toISOString());
  });

  it('不设起始时间：与原来完全一致；起始整点恰好是切换时间也一样', () => {
    for (const m of [30, 120, 180, 300, 1440]) {
      expect(patrolRoundsOf(D, tz, 6, m, null)).toEqual(patrolRoundsOf(D, tz, 6, m));
      expect(patrolRoundsOf(D, tz, 6, m, 6)).toEqual(patrolRoundsOf(D, tz, 6, m));
      expect(patrolDayRounds([{ from: '2026-11-01', minutes: m }], D, tz, 6).rounds).toEqual(patrolRoundsOf(D, tz, 6, m));
    }
    expect(patrolDayRounds([], D, tz, 6).rounds).toEqual(patrolRoundsOf(D, tz, 6, 180));
  });

  it('当天改起始时间：之前开始的轮不动，正在巡的那一轮到新起点的下一个整点为止，之后按新的排；第二天整天按新的', () => {
    // 原来每 3 小时（06、09、12…）；10:30 改成 9:00 起每 2 小时
    const changes = [{ from: D, minutes: 120, startHour: 9, at: z('10:30') }];
    const { rounds, minutesOf } = patrolDayRounds(changes, D, tz, 6);
    expect(rounds.slice(0, 4)).toEqual([
      { no: 1, start: z('06:00'), end: z('09:00') },
      { no: 2, start: z('09:00'), end: z('11:00') },
      { no: 3, start: z('11:00'), end: z('13:00') },
      { no: 4, start: z('13:00'), end: z('15:00') },
    ]);
    // 已经开始的那两轮按原来的 3 小时记（打卡的唯一键不变），之后的按 2 小时
    expect(minutesOf(rounds[0]!)).toBe(180);
    expect(minutesOf(rounds[1]!)).toBe(180);
    expect(minutesOf(rounds[2]!)).toBe(120);
    // 刚好在分界上改（12:00）：09–12 那一轮一点不动，12:00 起到新起点的下一个整点 13:00
    const onEdge = patrolDayRounds([{ from: D, minutes: 120, startHour: 9, at: z('12:00') }], D, tz, 6).rounds;
    expect(onEdge.slice(1, 4)).toEqual([
      { no: 2, start: z('09:00'), end: z('12:00') },
      { no: 3, start: z('12:00'), end: z('13:00') },
      { no: 4, start: z('13:00'), end: z('15:00') },
    ]);
    // 这一天到第二天 9:00 为止（第二天从新起点开始），之后每轮都是整的 2 小时
    expect(rounds.at(-1)).toEqual({ no: rounds.length, start: z('07:00', true), end: z('09:00', true) });
    // 第二天：整天按 9:00 起每 2 小时
    expect(patrolDayRounds(changes, '2026-11-12', tz, 6).rounds).toEqual(patrolRoundsOf('2026-11-12', tz, 6, 120, 9));
    // 间隔除不尽 24 小时（5 小时）：新的分界从这一天的 9:00 往后排（14、19、00、05），与预览一致，最后一轮到第二天 9:00
    const five = patrolDayRounds([{ from: D, minutes: 300, startHour: 9, at: z('10:00') }], D, tz, 6).rounds;
    expect(five.slice(1).map((x) => `${x.start}~${x.end}`)).toEqual(
      [
        ['09:00', '14:00'],
        ['14:00', '19:00'],
        ['19:00', '00:00'],
        ['00:00', '05:00'],
        ['05:00', '09:00'],
      ].map(([a, b]) => `${z(a!, a! < '09:00')}~${z(b!, b! <= '09:00')}`),
    );
    // 前一天：照旧
    expect(patrolDayRounds(changes, '2026-11-10', tz, 6).rounds).toEqual(patrolRoundsOf('2026-11-10', tz, 6, 180));
  });

  it('接口：起始时间只收整点 0–23，null 是取消；保存记下改的时刻，只影响之后的轮；不传不改；带版本号', async () => {
    let s = await settings();
    for (const bad of [24, -1, 9.5, '9']) {
      const r = await admin('PUT', '/api/erp/patrol/settings', { startHour: bad, rev: s.rev });
      expect(r.status, `${bad}`).toBe(400);
    }
    const before = (await admin('GET', '/api/erp/patrol/day')).body as { rounds: { no: number; start: string; end: string }[] };
    const r = await admin('PUT', '/api/erp/patrol/settings', { startHour: 9, rev: s.rev });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ startHour: 9, businessDayStartHour: expect.any(Number) });
    const last = (r.body.roundChanges as { startHour?: number; at?: string; minutes: number }[]).at(-1)!;
    expect(last).toMatchObject({ startHour: 9, minutes: s.roundMinutes });
    expect(Date.parse(last.at!)).toBeLessThanOrEqual(Date.now());
    // 今天在这一刻以前开始的轮照旧
    const after = (await admin('GET', '/api/erp/patrol/day')).body as { rounds: { no: number; start: string; end: string }[] };
    const at = Date.parse(last.at!);
    const startedBefore = (list: { start: string }[]) => list.filter((x) => Date.parse(x.start) < at).map((x) => x.start);
    expect(startedBefore(after.rounds)).toEqual(startedBefore(before.rounds));
    // 之后只改间隔（Codex 审查 f1be53c）：今天从几点开始、之前开始的轮、今天是哪一天都不变
    s = await settings();
    const iv = await admin('PUT', '/api/erp/patrol/settings', { roundMinutes: s.roundMinutes === 120 ? 240 : 120, rev: s.rev });
    expect(iv.status, JSON.stringify(iv.body)).toBe(200);
    expect(iv.body).toMatchObject({ startHour: 9 });
    const afterIv = (await admin('GET', '/api/erp/patrol/day')).body as { date: string; rounds: { start: string }[] };
    expect(afterIv.date).toBe((before as unknown as { date: string }).date);
    expect(afterIv.rounds[0]!.start).toBe(before.rounds[0]!.start);
    // 不传起始时间：不改
    s = await settings();
    expect((await admin('PUT', '/api/erp/patrol/settings', { rev: s.rev })).body).toMatchObject({ startHour: 9 });
    // 取消（null）：回到从营业日切换时间起
    s = await settings();
    const off = await admin('PUT', '/api/erp/patrol/settings', { startHour: null, rev: s.rev });
    expect(off.body).toMatchObject({ startHour: null });
    // 旧版本号：拒绝
    expect((await admin('PUT', '/api/erp/patrol/settings', { startHour: 10, rev: s.rev })).body.error.code).toBe('PATROL_SETTINGS_CHANGED');
  });
  it('8.1.27 按旧分界记下日期的打卡：「今天」、记录筛选、记录里的日期与轮次都按新的分界（Codex 审查 86d338a、f1efa4a）', async () => {
    const [row] = await ctx.sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'patrol'`;
    const saved = row!.value;
    try {
      // 起始 00:00、每 4 小时（很早以前设的）；营业日 06:00 切换
      const t = await today();
      const day = new Date(Date.parse(`${t}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
      const prev = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      const value = { ...saved, roundChanges: [{ from: '2026-01-01', minutes: 240, startHour: 0, at: '2026-01-01T00:00:00.000Z' }] };
      await ctx.sql`UPDATE settings SET value = ${ctx.sql.json(value as never)} WHERE key = 'patrol'`;
      const p = (await addPoint(`旧分界${randomUUID().slice(0, 4)}`)).body.point as { id: number; name: string };
      const [e] = await ctx.sql<{ id: number }[]>`SELECT id FROM canteen_employees ORDER BY id LIMIT 1`;
      // 那一天凌晨 02:00（北京时间）扫的，按旧分界记在前一天
      const scannedAt = new Date(`${day}T02:00:00+08:00`);
      await ctx.sql`
        INSERT INTO patrol_checkins (point_id, point_name, employee_id, emp_no, employee_name, business_date, scanned_at, via, client_key, round_start, round_minutes)
        VALUES (${p.id}, ${p.name}, ${e!.id}, 'X1', '旧分界', ${prev}, ${scannedAt}, 'scan', ${randomUUID()}, ${scannedAt}, 240)`;
      const v = (await admin('GET', `/api/erp/patrol/day?date=${day}`)).body as { points: { name: string; byRound: ({ name: string }[] | null)[] }[] };
      expect(v.points.find((x) => x.name === p.name)!.byRound[0]!.map((x) => x.name)).toEqual(['旧分界']);
      const recs = (await admin('GET', `/api/erp/patrol/records?from=${day}&to=${day}`)).body as { rows: { pointName: string; businessDate: string; roundNo: number }[] };
      expect(recs.rows.filter((r) => r.pointName === p.name)).toEqual([expect.objectContaining({ businessDate: day, roundNo: 1 })]);
      const before = (await admin('GET', `/api/erp/patrol/records?from=${prev}&to=${prev}`)).body as { rows: { pointName: string }[] };
      expect(before.rows.some((r) => r.pointName === p.name)).toBe(false);
    } finally {
      await ctx.sql`UPDATE settings SET value = ${ctx.sql.json(saved as never)} WHERE key = 'patrol'`;
    }
  });
});

// 员工食堂 · 柚子饭堂（docs/CANTEEN.md）：模块开关、饭卡名单（8.2.47 起不发开通码、不安排厨师与负责人）、饭卡码与核餐（每餐一次、
// 同一编号重提与并发、断网补登、停用后作废）、撤销、菜单的版本与发布、点赞、管理后台的记录与导出。
// 8.2.47 柚子饭堂网页停用：员工在员工小程序里用（谁能核餐、改菜单由员工小程序端口按 WCP 岗位权限核对，见 tests/staffmp-*.test.ts），
// 这里直接调饭堂的规则函数（员工小程序、门口终端照调的就是这几个），staff 域名的提示页见 tests/canteen-retired.test.ts。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, vi } from 'vitest';
import { test } from './steps';
import { businessDateOf } from '../src/shared/business-date';
import { signCanteenCode } from '../src/shared/canteen';
import type { AppConfig } from '../src/server/config';
import { AppError } from '../src/server/lib/errors';
import { canteenToday, employeeCodeKey, likeDish, listMenus, mealsThisMonth, recordCheckin, saveMenu, searchPeople, voidCheckin, type CanteenSessionEmployee } from '../src/server/modules/canteen';
import { makeCanteenCode } from '../src/server/modules/canteen/code';
import { api, setup, type TestContext } from './helpers';

const SECRET = 'canteen-test-secret-0123456789abcdef-0123456789';
const TZ = 'Asia/Shanghai';
const today = businessDateOf(new Date(), TZ, 0);
const at = (hhmm: string, date = today) => Date.parse(`${date}T${hhmm}:00+08:00`);
const yesterday = (() => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
})();

let ctx: TestContext;
let config: AppConfig;
let clock = at('12:00');

/** 照接口的样子收结果：成功 200 + 结果（按 JSON 走一遍），业务错误给状态码与错误码 */
async function call<T = any>(fn: () => Promise<unknown>): Promise<{ status: number; body: T }> {
  try {
    return { status: 200, body: JSON.parse(JSON.stringify(await fn())) as T };
  } catch (error) {
    if (error instanceof AppError) return { status: error.status, body: { error: { code: error.code, message: error.message } } as T };
    throw error;
  }
}

const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(ctx.app, ctx.owner, method, url, payload);

/** 饭卡此刻的样子（员工小程序按对上的饭卡取的就是这些） */
async function card(id: number): Promise<CanteenSessionEmployee> {
  const [e] = await ctx.sql<CanteenSessionEmployee[]>`SELECT id, emp_no, name, role, avatar, department_id, code_epoch FROM canteen_employees WHERE id = ${id}`;
  return { ...e!, id: Number(e!.id), departmentId: e!.departmentId === null ? null : Number(e!.departmentId), codeEpoch: Number(e!.codeEpoch) };
}

/** 后台加一张饭卡 */
async function hire(empNo: string, name: string, departmentId: number | null = null) {
  const made = await admin('POST', '/api/erp/canteen/employees', { empNo, name, departmentId });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  return card(made.body.employee.id as number);
}

const scan = (recorder: CanteenSessionEmployee, body: Record<string, unknown>) => call(() => recordCheckin({ sql: ctx.sql, config }, recorder, { clientKey: randomUUID(), ...body }, clock));

let deptId: number;
let emp: CanteenSessionEmployee;
let cook: CanteenSessionEmployee;
let boss: CanteenSessionEmployee;

beforeAll(async () => {
  ctx = await setup();
  config = { ...ctx.config, canteen: { port: null, host: '127.0.0.1', codeSecret: SECRET, trustProxy: [] } };
  deptId = (await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('前厅') RETURNING id`)[0]!.id;
});

afterAll(async () => {
  await ctx?.close();
});

test('模块开关', async ({ step }) => {
  await step('默认关：后台接口按 ERP 规则拦截；打开后能用，店员没有管理权限', async () => {
    const r = await admin('GET', '/api/erp/canteen/overview');
    expect([r.status, r.body.error.code]).toEqual([403, 'ERP_MODULE_DISABLED']);
    expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true } })).status).toBe(200);
    expect((await admin('GET', '/api/erp/canteen/overview')).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/erp/canteen/employees')).status).toBe(403);
  });
  await step('主端口没有 /api/canteen/*；网页的开通、登记、提醒、开通卡片的后台接口都没有了（8.2.47）', async () => {
    expect((await admin('GET', '/api/canteen/ping')).status).toBe(404);
    for (const url of ['/api/erp/canteen/registration', '/api/erp/canteen/reminders', '/api/erp/canteen/activation-cards']) expect((await admin('GET', url)).status, url).toBe(404);
  });
});

test('设置与名单', async ({ step }) => {
  await step('开饭时间不能重叠；员工入口要 https（店里局域网的地址可以用 http，K18）', async () => {
    const s = (await admin('GET', '/api/erp/canteen/settings')).body;
    const overlap = { ...s, meals: s.meals.map((m: any) => (m.meal === 'dinner' ? { ...m, start: '14:00' } : m)) };
    expect((await admin('PUT', '/api/erp/canteen/settings', overlap)).status).toBe(400);
    expect((await admin('PUT', '/api/erp/canteen/settings', { ...s, portalUrl: 'http://staff.example.com' })).status).toBe(400);
    const lan = await admin('PUT', '/api/erp/canteen/settings', { ...s, portalUrl: 'http://192.168.1.20:8090/' });
    expect([lan.status, lan.body.portalUrl]).toEqual([200, 'http://192.168.1.20:8090']);
    const ok = await admin('PUT', '/api/erp/canteen/settings', { ...s, portalUrl: 'https://staff.example.com/' });
    expect([ok.status, ok.body.portalUrl]).toEqual([200, 'https://staff.example.com']);
  });
  await step('原来选的食堂部门后来停用了：页面照原样传回，开饭时间照样能保存；换成别的停用部门才拒绝（Codex 审查 #108）', async () => {
    const [d] = await ctx.sql<{ id: number }[]>`INSERT INTO departments (name, sort_order) VALUES ('旧食堂部门', 98) RETURNING id`;
    const [off] = await ctx.sql<{ id: number }[]>`INSERT INTO departments (name, sort_order, active) VALUES ('另一个停用的', 99, false) RETURNING id`;
    const s = (await admin('GET', '/api/erp/canteen/settings')).body;
    expect((await admin('PUT', '/api/erp/canteen/settings', { ...s, departmentId: d!.id })).status).toBe(200);
    await ctx.sql`UPDATE departments SET active = false WHERE id = ${d!.id}`;
    const now = (await admin('GET', '/api/erp/canteen/settings')).body;
    const lunch = { ...now, meals: now.meals.map((m: any) => (m.meal === 'lunch' ? { ...m, end: '13:30' } : m)) };
    expect((await admin('PUT', '/api/erp/canteen/settings', lunch)).status).toBe(200);
    const other = await admin('PUT', '/api/erp/canteen/settings', { ...now, departmentId: off!.id });
    expect([other.status, other.body.error?.code]).toEqual([422, 'DEPARTMENT_INACTIVE']);
    await ctx.sql`UPDATE departments SET active = true WHERE id = ${d!.id}`;
    expect((await admin('PUT', '/api/erp/canteen/settings', s)).status).toBe(200);
  });
  await step('加一张饭卡：工号转大写；同一工号原样重提不重复；不发开通码；不传角色就是普通员工', async () => {
    const body = { empNo: 'e001', name: '小林', departmentId: deptId };
    const first = await admin('POST', '/api/erp/canteen/employees', body);
    expect([first.status, first.body.created, first.body.employee.empNo, first.body.employee.role, first.body.employee.linkedStaff]).toEqual([200, true, 'E001', 'staff', null]);
    expect((await ctx.sql`SELECT activation_code FROM canteen_employees WHERE id = ${first.body.employee.id}`)[0]!.activationCode).toBeNull();
    const again = await admin('POST', '/api/erp/canteen/employees', body);
    expect([again.body.created, again.body.employee.id]).toEqual([false, first.body.employee.id]);
    const clash = await admin('POST', '/api/erp/canteen/employees', { ...body, name: '别人' });
    expect([clash.status, clash.body.error.code]).toEqual([409, 'EMP_NO_TAKEN']);
  });
  await step('粘贴一批：先预览，有问题的一行都不加；改好后整批加，已经有的跳过', async () => {
    const text = ['E001 小林 前厅', 'E002 小周 前厅', 'E003 小陈 不存在的部门', 'E002 重复 前厅', 'bad! 坏工号'].join('\n');
    const preview = await admin('POST', '/api/erp/canteen/employees/batch', { text });
    expect(preview.body.rows.map((r: any) => r.status)).toEqual(['same', 'new', 'error', 'error', 'error']);
    expect((await admin('POST', '/api/erp/canteen/employees/batch', { text, apply: true })).body.error.code).toBe('BATCH_HAS_ERRORS');
    const ok = await admin('POST', '/api/erp/canteen/employees/batch', { text: 'E001 小林 前厅\nE002 小周 前厅\ne003, 小陈', apply: true });
    expect([ok.status, ok.body.created]).toEqual([200, 2]);
    const list = (await admin('GET', '/api/erp/canteen/employees')).body.map((e: any) => `${e.empNo}:${e.name}:${e.department}`);
    expect(list).toEqual(expect.arrayContaining(['E001:小林:前厅', 'E002:小周:前厅', 'E003:小陈:']));
  });
  await step('修改不改饭堂角色：以前是负责人的照旧留着那一列，但后台改名、停用都不动它', async () => {
    const legacy = await admin('POST', '/api/erp/canteen/employees', { empNo: 'M900', name: '老负责人', departmentId: null, role: 'manager' });
    const row = legacy.body.employee;
    const r = await admin('PUT', `/api/erp/canteen/employees/${row.id}`, { empNo: row.empNo, name: '老负责人改名', departmentId: null, role: 'staff', active: true, version: row.version });
    expect([r.status, r.body.name, r.body.role]).toEqual([200, '老负责人改名', 'manager']);
  });
});

describe('饭卡码与核餐', () => {
  beforeAll(async () => {
    emp = await hire('E100', '阿美', deptId);
    cook = await hire('C001', '王师傅');
    boss = await hire('M001', '陈姐');
  });

  test('扫码、手工核餐与月度合计', async ({ step }) => {
    await step('扫码：午餐记一次；同一餐再扫提示已经打过卡；同一编号重提返回原来那条', async () => {
      clock = at('12:00');
      const code = makeCanteenCode(SECRET, emp.id, emp.codeEpoch, clock);
      const key = randomUUID();
      const first = await call(() => recordCheckin({ sql: ctx.sql, config }, boss, { clientKey: key, code }, clock));
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect([first.body.status, first.body.checkin.meal, first.body.checkin.date, first.body.checkin.name, first.body.mealCount]).toEqual(['ok', 'lunch', today, '阿美', 1]);
      const again = await scan(boss, { code });
      expect([again.body.status, again.body.checkin.id, again.body.mealCount]).toEqual(['already', first.body.checkin.id, 1]);
      const replay = await call(() => recordCheckin({ sql: ctx.sql, config }, boss, { clientKey: key, code }, clock));
      expect([replay.body.status, replay.body.checkin.id]).toEqual(['ok', first.body.checkin.id]);
      expect((await ctx.sql`SELECT count(*)::int AS n FROM canteen_checkins WHERE employee_id = ${emp.id}`)[0]!.n).toBe(1);
    });
    await step('同一个编号同时提交两次只记一条', async () => {
      clock = at('18:00');
      const body = { clientKey: randomUUID(), code: makeCanteenCode(SECRET, emp.id, emp.codeEpoch, clock) };
      const [a, b] = await Promise.all([call(() => recordCheckin({ sql: ctx.sql, config }, boss, body, clock)), call(() => recordCheckin({ sql: ctx.sql, config }, boss, body, clock))]);
      expect([a.status, b.status, a.body.checkin.id === b.body.checkin.id, a.body.checkin.meal]).toEqual([200, 200, true, 'dinner']);
      expect((await ctx.sql`SELECT count(*)::int AS n FROM canteen_checkins WHERE client_key = ${body.clientKey}`)[0]!.n).toBe(1);
    });
    await step('过期、被改过、不是饭卡码的都拒绝；不在开饭时间拒绝', async () => {
      clock = at('12:30');
      expect((await scan(boss, { code: makeCanteenCode(SECRET, emp.id, emp.codeEpoch, clock - 5 * 60_000) })).body.error.code).toBe('CODE_EXPIRED');
      const good = makeCanteenCode(SECRET, cook.id, cook.codeEpoch, clock);
      const forged = good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A');
      expect((await scan(boss, { code: forged })).body.error.code).toBe('CODE_INVALID');
      expect((await scan(boss, { code: 'https://example.com/hello' })).body.error.code).toBe('CODE_INVALID');
      const other = good.replace(/^YZC1:[0-9A-Z]+:/, `YZC1:${emp.id.toString(36).toUpperCase()}:`);
      expect((await scan(boss, { code: other })).body.error.code).toBe('CODE_INVALID');
      clock = at('15:00');
      const idle = await scan(boss, { code: makeCanteenCode(SECRET, cook.id, cook.codeEpoch, clock) });
      expect(idle.body.error.code).toBe('NOT_MEAL_TIME');
      expect(idle.body.error.message).toContain('午餐 10:30–14:30');
    });
    await step('断网补登：按扫到的时间核对码、定餐次；只收 24 小时内；手机时间太快的拒绝', async () => {
      clock = at('12:45');
      const scannedAt = at('08:30');
      const late = await scan(boss, { code: makeCanteenCode(SECRET, cook.id, cook.codeEpoch, scannedAt), scannedAt: new Date(scannedAt).toISOString() });
      expect([late.status, late.body.status, late.body.checkin.meal]).toEqual([200, 'ok', 'breakfast']);
      const tooOld = at('12:00', yesterday) - 60 * 60_000;
      expect((await scan(boss, { code: makeCanteenCode(SECRET, cook.id, cook.codeEpoch, tooOld), scannedAt: new Date(tooOld).toISOString() })).body.error.code).toBe('SCAN_TOO_OLD');
      const ahead = clock + 5 * 60_000;
      expect((await scan(boss, { code: makeCanteenCode(SECRET, cook.id, cook.codeEpoch, ahead), scannedAt: new Date(ahead).toISOString() })).body.error.code).toBe('CLOCK_AHEAD');
    });
    await step('手动登记、搜人；撤销后同一餐可以重新登记；不能撤销别人登记的', async () => {
      clock = at('12:50');
      const people = await call(() => searchPeople(ctx.sql, config, '王', clock));
      expect(people.body.map((p: any) => p.name)).toEqual(['王师傅']);
      const manual = await scan(boss, { employeeId: cook.id, note: '手机没电' });
      expect([manual.body.status, manual.body.checkin.method, manual.body.checkin.note]).toEqual(['ok', 'manual', '手机没电']);
      expect((await scan(boss, { employeeId: cook.id })).body.status).toBe('already');
      expect((await call(() => voidCheckin(ctx.sql, manual.body.checkin.id, { reason: '试试' }, { employee: emp }, TZ))).status).toBe(403);
      const voided = await call(() => voidCheckin(ctx.sql, manual.body.checkin.id, { reason: '登记错了人' }, { employee: boss }, TZ));
      expect([voided.status, voided.body.voidReason, voided.body.voidedByName]).toEqual([200, '登记错了人', '陈姐']);
      expect((await call(() => voidCheckin(ctx.sql, manual.body.checkin.id, { reason: '再撤一次' }, { employee: boss }, TZ))).body.voidReason).toBe('登记错了人');
      expect((await scan(boss, { employeeId: cook.id })).body.status).toBe('ok');
      const now = await call(() => canteenToday(ctx.sql, config, clock));
      expect([now.body.current.meal, now.body.counts.lunch]).toEqual(['lunch', 2]);
    });
    await step('打卡记录只能撤销，不能改、不能删', async () => {
      const [row] = await ctx.sql<{ id: number }[]>`SELECT id FROM canteen_checkins WHERE voided_at IS NULL LIMIT 1`;
      await expect(ctx.sql`UPDATE canteen_checkins SET employee_name = '改名' WHERE id = ${row!.id}`).rejects.toThrow(/只能撤销/);
      await expect(ctx.sql`DELETE FROM canteen_checkins WHERE id = ${row!.id}`).rejects.toThrow(/禁止删除/);
    });
    await step('停用：马上扫不进；重新启用后旧手机的码也作废', async () => {
      clock = at('13:00');
      const row = (await admin('GET', '/api/erp/canteen/employees')).body.find((e: any) => e.id === emp.id);
      const off = await admin('PUT', `/api/erp/canteen/employees/${emp.id}`, { empNo: row.empNo, name: row.name, departmentId: row.departmentId, active: false, version: row.version });
      expect([off.status, off.body.active]).toEqual([200, false]);
      expect((await scan(boss, { code: makeCanteenCode(SECRET, emp.id, emp.codeEpoch, clock) })).body.error.code).toBe('EMPLOYEE_INACTIVE');
      const on = await admin('PUT', `/api/erp/canteen/employees/${emp.id}`, { empNo: row.empNo, name: row.name, departmentId: row.departmentId, active: true, version: off.body.version });
      expect(on.status).toBe(200);
      clock = at('18:30');
      expect((await scan(boss, { code: makeCanteenCode(SECRET, emp.id, emp.codeEpoch, clock) })).body.error.code).toBe('CODE_INVALID');
      emp = await card(emp.id);
      expect((await scan(boss, { code: makeCanteenCode(SECRET, emp.id, emp.codeEpoch, clock) })).body.status).toBe('already');
    });
    await step('版本号对不上拒绝；内容一样的重提照样成功', async () => {
      const row = (await admin('GET', '/api/erp/canteen/employees')).body.find((e: any) => e.id === emp.id);
      const body = { empNo: row.empNo, name: '阿美美', departmentId: row.departmentId, active: true, version: row.version };
      expect((await admin('PUT', `/api/erp/canteen/employees/${emp.id}`, body)).status).toBe(200);
      expect((await admin('PUT', `/api/erp/canteen/employees/${emp.id}`, body)).status).toBe(200);
      expect((await admin('PUT', `/api/erp/canteen/employees/${emp.id}`, { ...body, name: '又改' })).body.error.code).toBe('VERSION_CHANGED');
      emp = await card(emp.id);
    });
    await step('这个月吃了几顿；手机上纯 JS 算的饭卡码（不靠 WebCrypto）扫得进', async () => {
      expect(await mealsThisMonth(ctx.sql, emp.id, today)).toBe(2);
      const lan = await hire('L001', '小局');
      clock = at('12:10');
      const codeKey = employeeCodeKey(SECRET, lan.id, lan.codeEpoch).toString('base64url');
      const code = signCanteenCode(codeKey, lan.id, clock).text;
      expect(code).toBe(makeCanteenCode(SECRET, lan.id, lan.codeEpoch, clock));
      const r = await scan(boss, { code });
      expect([r.status, r.body.status, r.body.checkin.empNo]).toEqual([200, 'ok', 'L001']);
    });
  });
});

test('菜单与点赞', async ({ step }) => {
  const dishes = [
    { id: 'd1', name: '红烧肉', emoji: '', tags: ['star'] },
    { id: 'd2', name: '清炒时蔬', emoji: '', tags: ['veg'] },
    { id: 'd3', name: '番茄蛋汤', emoji: '🍅', tags: [] },
  ];
  let menuId: number;
  const put = (who: CanteenSessionEmployee, date: string, meal: string, body: Record<string, unknown>) => call(() => saveMenu(ctx.sql, who, date, meal, body, TZ));
  const seen = (viewer: CanteenSessionEmployee, drafts = false) => call<any[]>(() => listMenus(ctx.sql, today, today, { drafts, viewerId: viewer.id }));

  await step('保存草稿，员工看不到', async () => {
    const draft = await put(cook, today, 'lunch', { clientKey: randomUUID(), version: 0, dishes, note: '今天有甜品', published: false });
    expect([draft.status, draft.body.version, draft.body.published]).toEqual([200, 1, false]);
    expect(draft.body.dishes.map((d: any) => d.emoji)).toEqual(['🍖', '🥬', '🍅']);
    menuId = draft.body.id;
    expect((await seen(emp)).body).toEqual([]);
    expect((await seen(cook, true)).body).toHaveLength(1);
  });
  await step('发布；版本号对不上拒绝，同一编号重提返回同一个结果；空菜单不能发布', async () => {
    const body = { clientKey: randomUUID(), version: 1, dishes, note: '今天有甜品', published: true };
    const pub = await put(cook, today, 'lunch', body);
    expect([pub.status, pub.body.version, pub.body.published]).toEqual([200, 2, true]);
    expect((await put(cook, today, 'lunch', body)).body.version).toBe(2);
    const stale = await put(boss, today, 'lunch', { ...body, clientKey: randomUUID(), dishes: dishes.slice(0, 1) });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'MENU_CHANGED']);
    expect((await put(cook, today, 'dinner', { clientKey: randomUUID(), version: 0, dishes: [], published: true })).body.error.code).toBe('MENU_EMPTY');
    expect((await put(cook, '2020-01-01', 'lunch', { clientKey: randomUUID(), version: 0, dishes, published: false })).body.error.code).toBe('MENU_OUT_OF_RANGE');
    expect((await seen(emp)).body.map((m: any) => [m.meal, m.dishes.length, m.note])).toEqual([['lunch', 3, '今天有甜品']]);
  });
  await step('点赞：重复点不多算，取消就减；没有的菜、草稿不能点', async () => {
    const like = (who: CanteenSessionEmployee, dishId: string, liked = true, id = menuId) => call(() => likeDish(ctx.sql, who, { menuId: id, dishId, liked }));
    expect((await like(emp, 'd1')).body).toEqual({ likes: 1, liked: true });
    expect((await like(emp, 'd1')).body.likes).toBe(1);
    expect((await like(boss, 'd1')).body.likes).toBe(2);
    expect((await like(emp, 'd1', false)).body.likes).toBe(1);
    expect((await like(emp, 'zz')).status).toBe(404);
    const draft = await put(cook, today, 'dinner', { clientKey: randomUUID(), version: 0, dishes, published: false });
    expect((await like(emp, 'd1', true, draft.body.id)).status).toBe(404);
    const mine = (await seen(boss)).body.find((m: any) => m.meal === 'lunch');
    expect([mine.likes.d1, mine.myLikes]).toEqual([1, ['d1']]);
  });
});

test('管理后台', async ({ step }) => {
  await step('概览：今天各餐人数、饭卡统计（对上 WCP 账号的）、赞最多的菜、饭卡码密钥配了没有', async () => {
    // 概览按门店系统此刻的钟取「今天」，用例的 today 是文件开头取的：整份跑过门店时间 0 点两边就差一天（#676，R40）。
    // 只在取概览时把 Date 定在 today 的中午（照 tests/canteen-terminal.test.ts），取完放回真实时间
    vi.useFakeTimers({ toFake: ['Date'], now: at('12:00') });
    let o: any;
    try {
      o = (await admin('GET', '/api/erp/canteen/overview')).body;
    } finally {
      vi.useRealTimers();
    }
    expect(o.enabled).toBe(true);
    expect(o.people).toMatchObject({ linked: 0 });
    expect(o.people.active).toBeGreaterThan(4);
    expect(o).not.toHaveProperty('registration');
    expect(o.codeReady).toBe(!!ctx.config.canteen.codeSecret);
    expect(o.days).toHaveLength(14);
    expect(o.days.at(-1).date).toBe(today);
    expect(o.topDishes[0]).toMatchObject({ name: '红烧肉', likes: 1 });
  });
  await step('用餐记录：筛选、导出、后台撤销', async () => {
    const all = (await admin('GET', `/api/erp/canteen/checkins?from=${today}&to=${today}`)).body;
    expect(all.rows.length).toBeGreaterThanOrEqual(4);
    expect([all.total, all.truncated]).toEqual([all.rows.length, false]);
    expect(all.valid).toBe(all.rows.filter((r: any) => !r.voidedAt).length);
    const lunch = (await admin('GET', `/api/erp/canteen/checkins?from=${today}&to=${today}&meal=lunch&voided=exclude`)).body.rows;
    expect(lunch.every((r: any) => r.meal === 'lunch' && !r.voidedAt)).toBe(true);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/erp/canteen/checkins.csv?from=${today}&to=${today}`, headers: { cookie: ctx.owner } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body.replace(/^﻿/, '').split(/\r?\n/)[0]).toBe('日期,餐次,工号,姓名,部门,方式,扫到的时间,登记人,备注,状态,撤销原因');
    const v = await admin('POST', `/api/erp/canteen/checkins/${lunch[0].id}/void`, { reason: '后台核对：重复' });
    expect([v.status, v.body.voidedByName]).toEqual([200, '测试店主']);
  });
  await step('用餐记录超过页面能列的条数：页面给出合计并标出列不下，导出表格不截断', async () => {
    await ctx.sql`
      INSERT INTO canteen_checkins (employee_id, emp_no, employee_name, department_name, meal_date, meal, method, scanned_at, recorder_id, recorder_name,
                                    client_key, voided_at, void_reason, voided_by_staff)
      SELECT ${emp.id}::bigint, 'E100', '阿美', '', ${yesterday}::date, 'lunch', 'manual', now(), ${emp.id}::bigint, '合成', gen_random_uuid(), now(),
             '合成：测列表上限', ${ctx.ownerId}::bigint
      FROM generate_series(1, 2001)`;
    const r = (await admin('GET', `/api/erp/canteen/checkins?from=${yesterday}&to=${today}`)).body;
    expect(r.rows).toHaveLength(2000);
    expect(r.truncated).toBe(true);
    expect(r.total).toBeGreaterThan(2001);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/erp/canteen/checkins.csv?from=${yesterday}&to=${today}`, headers: { cookie: ctx.owner } });
    expect(csv.body.replace(/^﻿/, '').trim().split(/\r?\n/)).toHaveLength(r.total + 1);
  });
  await step('关掉模块后后台接口按模块拦截', async () => {
    expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: false } })).status).toBe(200);
    expect((await admin('GET', '/api/erp/canteen/overview')).status).toBe(403);
  });
});

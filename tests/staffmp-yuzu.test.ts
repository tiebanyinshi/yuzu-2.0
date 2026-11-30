// 员工小程序 1.8.0（WCP 应用工作台第 3 批，docs/V8242_APP_WORKBENCH.md 第 3 节）：员工小程序端口上的跟柚子说、改菜单、柚子信箱与巡场入口。
// 规则都在饭堂原来的函数里（feedback.ts、menus.ts）；这里核对挂接与谁能用（staffmp/canteen.ts 的 dutiesOf）：
//   · 跟柚子说：有饭卡的都能发、看自己的回信；同一个操作编号重发回原来那条；
//   · 改菜单：管菜单的（WCP 岗位的 canteen.menu，岗位默认给出品部；1.8.1 起）能看草稿、保存、发布，带版本号，别人改过回 MENU_CHANGED；
//     饭卡上是「食堂负责人」「厨师」、岗位不在出品部的不再能改菜单、核餐（店主「职责全部去除，由出品部的成员获得」）；
//   · 柚子信箱：管柚子信箱的（canteen.mailbox，岗位默认给人力行政部）能看、标看过、回信（带操作编号），没看过的条数给首页提醒；
//     「结果待确认」以后小程序能作废回信的原编号（canteen_reply）；
//   · 巡场开着、不在巡场名单里的：入口里有 patrolLocked（点开写「巡场只有保安部能用」）。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf } from '../src/shared/business-date';
import { hashPassword } from '../src/server/auth/password';
import { createStaff } from '../src/server/modules/staff';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { api, PASSWORD, setup, type TestContext } from './helpers';

const SECRET = 'staffmp-yuzu-secret-0123456789abcdef-0123456789';
const TZ = 'Asia/Shanghai';
const today = businessDateOf(new Date(), TZ, 0);

let ctx: TestContext;
let staffApp: FastifyInstance;
let canteenDept = 0;

async function s<T = any>(method: 'GET' | 'POST' | 'PUT', url: string, token?: string | null, payload?: unknown) {
  const res = await staffApp.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, body: res.json() as T };
}
const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(ctx.app, ctx.owner, method, url, payload);

/** 一位员工：系统账号登录员工小程序、对上一张饭卡（role 是饭堂角色）；position 是 WCP 岗位（出品部 kitchen.*、人力行政部 hr.*） */
async function person(username: string, empNo: string, name: string, role: 'staff' | 'cook' | 'manager', position: string | null = null) {
  const made = await admin('POST', '/api/erp/canteen/employees', { empNo, name, role, departmentId: role === 'staff' ? null : canteenDept });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const empId = made.body.employee.id as number;
  await ctx.sql`UPDATE canteen_employees SET password_hash = ${await hashPassword('Fan-tang-2026')}, activation_code = NULL, activation_expires_at = NULL WHERE id = ${empId}`;
  const id = await createStaff(ctx.sql, { username, displayName: name, role: 'clerk', password: PASSWORD, mustChangePassword: false });
  if (position) await ctx.sql`UPDATE staff SET position = ${position} WHERE id = ${id}`;
  const r = await s<{ token: string }>('POST', '/api/staffmp/auth/login', null, { username, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const linked = await s('POST', '/api/staffmp/canteen/link', r.body.token, { account: empNo, password: 'Fan-tang-2026' });
  expect(linked.status, JSON.stringify(linked.body)).toBe(200);
  return { id, empId, token: r.body.token };
}

let eater: Awaited<ReturnType<typeof person>>;
let cook: Awaited<ReturnType<typeof person>>;
let hr: Awaited<ReturnType<typeof person>>;
let oldBoss: Awaited<ReturnType<typeof person>>;

beforeAll(async () => {
  ctx = await setup();
  const config = { ...ctx.config, canteen: { ...ctx.config.canteen, codeSecret: SECRET } };
  staffApp = await buildStaffMpApp(ctx.sql, config, { code2session: async (c) => `openid-${c}`, openCacheMs: 0 });
  expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true, patrol: true } })).status).toBe(200);
  // 厨师、负责人要在食堂部门里：先选好食堂部门
  canteenDept = Number((await ctx.sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('员工食堂') RETURNING id`)[0]!.id);
  const s0 = (await admin('GET', '/api/erp/canteen/overview')).body.settings;
  expect((await admin('PUT', '/api/erp/canteen/settings', { ...s0, departmentId: canteenDept })).status).toBe(200);
  eater = await person('yz_eater', 'Y001', '吃饭的人', 'staff');
  // 出品部员工：饭卡就是普通员工，改菜单、核餐看岗位
  cook = await person('yz_cook', 'Y002', '阿厨', 'staff', 'kitchen.staff');
  hr = await person('yz_hr', 'Y003', '管信箱的', 'staff', 'hr.staff');
  // 饭卡上还是「食堂负责人」、岗位不在出品部（职责已经去除）
  oldBoss = await person('yz_oldboss', 'Y004', '原负责人', 'manager', 'front.staff');
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工小程序 1.8.0：入口', () => {
  it('有饭卡的都有「跟柚子说」；管菜单的有「改菜单」；管信箱的有「柚子信箱」；不在巡场名单的有 patrolLocked', async () => {
    const entries = async (t: string) => (await s<{ entries: string[] }>('GET', '/api/staffmp/me', t)).body.entries;
    const e = await entries(eater.token);
    expect(e).toEqual(expect.arrayContaining(['canteen', 'canteenFeedback', 'patrolLocked']));
    expect(e).not.toEqual(expect.arrayContaining(['canteenMenuEdit']));
    expect(e).not.toContain('canteenMailbox');
    expect(e).not.toContain('patrol');
    expect(await entries(cook.token)).toEqual(expect.arrayContaining(['canteenMenuEdit', 'canteenScan']));
    expect(await entries(hr.token)).toEqual(expect.arrayContaining(['canteenMailbox']));
    expect(await entries(hr.token)).not.toContain('canteenMenuEdit');
    // 原来的食堂负责人：岗位不在出品部，改菜单、核餐都没有了
    const old = await entries(oldBoss.token);
    expect(old).not.toContain('canteenMenuEdit');
    expect(old).not.toContain('canteenScan');
    expect((await s('GET', '/api/staffmp/canteen/today', oldBoss.token)).status).toBe(403);
    expect((await s('PUT', `/api/staffmp/canteen/menus/${today}/lunch`, oldBoss.token, { clientKey: randomUUID(), version: 0, dishes: [], note: '', published: false })).status).toBe(403);
  });
});

describe('员工小程序 1.8.0：跟柚子说与柚子信箱', () => {
  it('员工发一条（原样重提回原来那条）；管信箱的看到、标看过、回信（原样重提回原来那一次）；员工看到回信', async () => {
    const body = { clientKey: randomUUID(), kind: 'wish', content: '想要夜宵有粥' };
    const sent = await s<{ id: number }>('POST', '/api/staffmp/canteen/feedback', eater.token, body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect((await s<{ id: number }>('POST', '/api/staffmp/canteen/feedback', eater.token, body)).body.id).toBe(sent.body.id);
    expect((await s<{ id: number }[]>('GET', '/api/staffmp/canteen/feedback', eater.token)).body.map((x) => x.id)).toEqual([sent.body.id]);

    // 员工看不了信箱
    expect((await s('GET', '/api/staffmp/canteen/mailbox', eater.token)).status).toBe(403);
    expect((await s('GET', '/api/staffmp/canteen/mailbox/unread', eater.token)).status).toBe(403);

    expect((await s<{ unread: number }>('GET', '/api/staffmp/canteen/mailbox/unread', hr.token)).body.unread).toBe(1);
    const box = await s<{ rows: { id: number; content: string }[]; unread: number }>('GET', '/api/staffmp/canteen/mailbox?status=unread', hr.token);
    expect(box.body.rows.map((r) => r.content)).toEqual(['想要夜宵有粥']);
    const read = await s<{ readAt: string | null; readByName: string }>('POST', `/api/staffmp/canteen/mailbox/${sent.body.id}/read`, hr.token, {});
    expect([read.status, !!read.body.readAt, read.body.readByName]).toEqual([200, true, '管信箱的']);
    expect((await s<{ unread: number }>('GET', '/api/staffmp/canteen/mailbox/unread', hr.token)).body.unread).toBe(0);

    const reply = { clientKey: randomUUID(), reply: '安排上了' };
    const r1 = await s<{ reply: string; repliedByName: string }>('POST', `/api/staffmp/canteen/mailbox/${sent.body.id}/reply`, hr.token, reply);
    expect([r1.status, r1.body.reply, r1.body.repliedByName]).toEqual([200, '安排上了', '管信箱的']);
    expect((await s('POST', `/api/staffmp/canteen/mailbox/${sent.body.id}/reply`, hr.token, reply)).status).toBe(200);
    expect((await s<{ reply: string }[]>('GET', '/api/staffmp/canteen/feedback', eater.token)).body[0]!.reply).toBe('安排上了');
  });

  it('回信「结果待确认」以后：小程序能作废回信的原编号（canteen_reply），之后才到的那次不改', async () => {
    const f = await s<{ id: number }>('POST', '/api/staffmp/canteen/feedback', eater.token, { clientKey: randomUUID(), kind: 'chat', content: '汤有点咸' });
    const key = randomUUID();
    const fenced = await s('POST', `/api/staffmp/ops/${key}/abandon`, hr.token, { type: 'canteen_reply' });
    expect(fenced.body).toMatchObject({ found: false, abandoned: true });
    const late = await s('POST', `/api/staffmp/canteen/mailbox/${f.body.id}/reply`, hr.token, { clientKey: key, reply: '收到' });
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect((await s<{ reply: string | null }[]>('GET', '/api/staffmp/canteen/feedback', eater.token)).body[0]!.reply).toBeNull();
  });
});

describe('员工小程序 1.8.0：改菜单', () => {
  it('管菜单的看得到草稿、存草稿、发布；员工看不到草稿、改不了；别人改过回 MENU_CHANGED；员工只看到发布了的', async () => {
    const url = `/api/staffmp/canteen/menus/${today}/dinner`;
    const draft = { clientKey: randomUUID(), version: 0, dishes: [{ id: 'a1', name: '番茄炒蛋', emoji: '', tags: ['veg'] }], note: '', published: false };
    expect((await s('PUT', url, eater.token, draft)).status).toBe(403);
    expect((await s('GET', `/api/staffmp/canteen/menus?from=${today}&to=${today}&drafts=1`, eater.token)).status).toBe(403);

    const saved = await s<{ version: number; published: boolean; dishes: { emoji: string }[] }>('PUT', url, cook.token, draft);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect([saved.body.published, saved.body.dishes[0]!.emoji.length > 0]).toEqual([false, true]);
    // 同一个操作编号原样重提：回原来那一份
    expect((await s<{ version: number }>('PUT', url, cook.token, draft)).body.version).toBe(saved.body.version);
    const drafts = await s<{ meal: string; published: boolean }[]>('GET', `/api/staffmp/canteen/menus?from=${today}&to=${today}&drafts=1`, cook.token);
    expect(drafts.body.some((m) => m.meal === 'dinner' && !m.published)).toBe(true);
    expect((await s<{ meal: string }[]>('GET', `/api/staffmp/canteen/menus?from=${today}&to=${today}`, eater.token)).body.some((m) => m.meal === 'dinner')).toBe(false);

    const pub = await s<{ published: boolean; version: number }>('PUT', url, cook.token, { ...draft, clientKey: randomUUID(), version: saved.body.version, published: true });
    expect([pub.status, pub.body.published]).toEqual([200, true]);
    // 拿着旧版本号再改：别人改过了
    const stale = await s<{ error: { code: string } }>('PUT', url, cook.token, {
      ...draft,
      clientKey: randomUUID(),
      version: saved.body.version,
      dishes: [{ id: 'a1', name: '番茄炒蛋', emoji: '', tags: [] }],
      published: true,
    });
    expect(stale.body.error.code).toBe('MENU_CHANGED');
    expect((await s<{ meal: string }[]>('GET', `/api/staffmp/canteen/menus?from=${today}&to=${today}`, eater.token)).body.some((m) => m.meal === 'dinner')).toBe(true);
  });
});

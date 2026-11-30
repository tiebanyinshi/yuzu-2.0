// 员工小程序 1.4.0：排班管理与授权（店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）。
// 员工小程序端口放行网页手机版排班管理、排班授权用的那几个接口，规则全在门店系统（resolveScheduleAccess）：
//   · 「我是谁」按排班权限给入口：人事、部门经理给「排班管理」「排班授权」，被授权的人只给「排班管理」，普通员工都没有；
//   · 看一周、保存草稿、发布照网页（带操作编号，原样重提回原来那一次）；没有权限的照旧被拒；
//   · 授权：列表、新建、撤销只有人事、部门经理能做；被授权的人看不到授权名单（不能转授）；
//   · 「结果待确认」以后原样重提被拒时，小程序能作废保存排班、发布排班、排班授权的原编号。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AttendanceSetup, ScheduleAccessSummary, ScheduleWeek } from '../src/shared/oa';
import { shiftDate } from '../src/shared/labels';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { api, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let staffApp: FastifyInstance;
let groupId: number;
let earlyId: number;
let today: string;
const ids: Record<string, number> = {};

async function s<T = any>(method: 'GET' | 'POST', url: string, token?: string | null, payload?: unknown) {
  const res = await staffApp.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, body: res.json() as T };
}
const login = async (username: string) => {
  const r = await s('POST', '/api/staffmp/auth/login', null, { username, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { token: string; me: { entries: string[] } };
};
const hire = async (username: string, position: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  ids[username] = (r.body as { id: number }).id;
};
const createSetup = async (path: string, body: object) => {
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/attendance/${path}`, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as AttendanceSetup;
};
const EMPTY = { shiftIds: [] as number[], consecutive: false };

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { code2session: async () => 'openid-x', openCacheMs: 0 });
  await hire('mp_front_lead', 'front.lead');
  await hire('mp_front_emp', 'front.staff');
  await hire('mp_front_emp2', 'front.staff');
  const shifts = await createSetup('shifts', { name: '早班', startMinute: 480, endMinute: 960 });
  earlyId = shifts.shifts.find((x) => x.name === '早班')!.id;
  const g = await createSetup('groups', { name: '前厅组', gpsRequired: false, memberIds: [ids.mp_front_emp, ids.mp_front_emp2] });
  groupId = g.groups.find((x) => x.name === '前厅组')!.id;
  today = ((await api(ctx.app, ctx.owner, 'GET', `/api/oa/attendance/schedule?groupId=${groupId}`)).body as ScheduleWeek).today;
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工小程序 1.4.0：排班管理与授权', () => {
  it('入口按排班权限给：人事两个都有，普通员工都没有', async () => {
    const owner = await login('owner');
    expect(owner.me.entries).toEqual(expect.arrayContaining(['scheduleManage', 'scheduleGrants']));
    const emp = await login('mp_front_emp');
    expect(emp.me.entries).not.toContain('scheduleManage');
    expect(emp.me.entries).not.toContain('scheduleGrants');
    const access = await s<ScheduleAccessSummary>('GET', '/api/staffmp/oa/attendance/schedule-access', emp.token);
    expect(access.body).toMatchObject({ canView: false, canEdit: false, canGrant: false });
  });

  it('看一周、保存草稿、发布：与网页同一套规则，原样重提回原来那一次；没权限的被拒', async () => {
    const { token } = await login('owner');
    const week = await s<ScheduleWeek>('GET', `/api/staffmp/oa/attendance/schedule?groupId=${groupId}&from=${today}&days=7`, token);
    expect(week.status, JSON.stringify(week.body)).toBe(200);
    expect(week.body.members.map((m) => m.staffId).sort()).toEqual([ids.mp_front_emp, ids.mp_front_emp2].sort());
    const d = shiftDate(today, 2);
    const save = { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, groupId, cells: [{ staffId: ids.mp_front_emp, date: d, shiftIds: [earlyId], consecutive: false, expected: EMPTY }] };
    const saved = await s('POST', '/api/staffmp/oa/attendance/schedule', token, save);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.changed).toBe(1);
    // 「结果待确认」以后原样重提：认出来，不再改一遍
    const again = await s('POST', '/api/staffmp/oa/attendance/schedule', token, save);
    expect([again.status, again.body.changed]).toEqual([200, 0]);
    const draft = await s<ScheduleWeek>('GET', `/api/staffmp/oa/attendance/schedule?groupId=${groupId}&from=${today}&days=7`, token);
    expect(draft.body.cells.find((c) => c.staffId === ids.mp_front_emp && c.date === d)).toMatchObject({ shiftIds: [earlyId], unpublished: true });

    const pub = { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, groupId, from: today, to: shiftDate(today, 6) };
    const published = await s('POST', '/api/staffmp/oa/attendance/schedule/publish', token, pub);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(published.body).toMatchObject({ staffCount: 1, cellCount: 1, replayed: false });
    expect((await s('POST', '/api/staffmp/oa/attendance/schedule/publish', token, pub)).body.replayed).toBe(true);

    // 普通员工：看不到、改不了、发不了（门店系统当场核对，不靠小程序藏入口）
    const emp = await login('mp_front_emp2');
    expect((await s('POST', '/api/staffmp/oa/attendance/schedule', emp.token, { ...save, clientKey: randomUUID() })).status).toBe(403);
    expect((await s('POST', '/api/staffmp/oa/attendance/schedule/publish', emp.token, { ...pub, clientKey: randomUUID() })).status).toBe(403);
  });

  it('授权：人事新建、撤销；被授权的人拿到排班管理入口、能排被授权的人，但看不到授权名单（不能转授）', async () => {
    const { token } = await login('owner');
    const page = await s('GET', '/api/staffmp/oa/attendance/schedule-grants', token);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    const create = {
      clientKey: randomUUID(),
      storeId: DEFAULT_STORE_ID,
      granteeStaffId: ids.mp_front_emp,
      permissions: ['view', 'edit'],
      scopeType: 'staff',
      scopeStaffIds: [ids.mp_front_emp2],
      note: '小程序上授的',
    };
    const created = await s('POST', '/api/staffmp/oa/attendance/schedule-grants', token, create);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.grant).toMatchObject({ granteeStaffId: ids.mp_front_emp, permissions: ['view', 'edit'], status: 'active' });
    expect((await s('POST', '/api/staffmp/oa/attendance/schedule-grants', token, create)).body.replayed).toBe(true);

    const grantee = await login('mp_front_emp');
    expect(grantee.me.entries).toContain('scheduleManage');
    expect(grantee.me.entries).not.toContain('scheduleGrants');
    expect((await s('GET', '/api/staffmp/oa/attendance/schedule-grants', grantee.token)).status).toBe(403);
    const d = shiftDate(today, 3);
    const save = { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, groupId, cells: [{ staffId: ids.mp_front_emp2, date: d, shiftIds: [earlyId], consecutive: false, expected: EMPTY }] };
    expect((await s('POST', '/api/staffmp/oa/attendance/schedule', grantee.token, save)).status).toBe(200);

    const revoked = await s('POST', `/api/staffmp/oa/attendance/schedule-grants/${created.body.grant.id}/revoke`, token, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, reason: '调班结束' });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect(revoked.body.grant.status).toBe('revoked');
    expect((await login('mp_front_emp')).me.entries).not.toContain('scheduleManage');
  });

  it('「结果待确认」：小程序能作废保存排班、发布排班、排班授权的原编号（只能作废自己的）', async () => {
    const { token } = await login('owner');
    for (const type of ['oa_schedule_save', 'oa_schedule_publish', 'oa_schedule_grant']) {
      const r = await s('POST', `/api/staffmp/ops/${randomUUID()}/abandon`, token, { type });
      expect(r.status, `${type} ${JSON.stringify(r.body)}`).toBe(200);
      expect(r.body).toMatchObject({ found: false, abandoned: true });
    }
    expect((await s('POST', `/api/staffmp/ops/${randomUUID()}/abandon`, token, { type: 'oa_payroll_publish' })).status).toBe(400);
  });
});

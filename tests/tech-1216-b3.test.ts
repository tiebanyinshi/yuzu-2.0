// 技师板块第 3 批（docs/TECH_1216.md 第 3.2、7 节，JF3–JF5、JF8）：钟房提醒设置、接单超时自动改派、起钟超时再提醒、叫来加班、超时统计两列。
// 合成数据：三位 SPA 技师 31（关联手机端）、32（关联手机端）、33（没开手机端），一个 60 分钟的 SPA 项目，六间合成 SPA 房。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import { DEFAULT_CLOCKROOM_ALERTS, normalizeClockroomAlerts, type CallInList, type CallInRow, type ClockroomAlerts } from '@shared/clockroom-alerts';
import type { ClockroomBoard } from '@shared/clockroom';
import type { TimeoutReport } from '@shared/technician-timeouts';
import { TECH_MOBILE_DEVICE_HEADER } from '@shared/tech-mobile';
import { sweepMobileDispatchTimeouts } from '../src/server/modules/clockroom-mobile-timeout';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';
import { allowAllRoomMatrix, importSpaces } from './room-kit';

let ctx: TestContext;
const spaceId: Record<string, number> = {};
let itemId = 0;
let techA = 0;
let techB = 0;
let techC = 0;
let cookieA = '';
let cookieB = '';
let tagSeq = 0;
const DEV_A = 'tm-b3-dev-0000001';
const DEV_B = 'tm-b3-dev-0000002';

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `L3,S,S40${n},SPA,2,合成SPA${n}号,,合成 S40${n},`)].join('\r\n');

async function mobileApi<T = any>(cookie: string, method: 'GET' | 'POST', url: string, deviceKey: string, payload?: unknown) {
  const res = await ctx.app.inject({
    method,
    url,
    headers: { cookie, [TECH_MOBILE_DEVICE_HEADER]: deviceKey, 'content-type': 'application/json' },
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
  return { status: res.statusCode, body: res.json() as T };
}

const checkin = async () => (await checkinTag(ctx, seqTag('B', ++tagSeq), { zone: 'female' })).id;

/** 排位：按给的先后把在岗的排好（越前越早） */
async function order(...ids: number[]) {
  const base = Date.now() - 3_600_000;
  for (const [i, id] of ids.entries()) await ctx.sql`UPDATE technician_status SET queue_key = ${new Date(base + i * 60_000)} WHERE technician_id = ${id}`;
}

async function dispatch(technicianId: number, room: string, callType: 'rotation' | 'designated' = 'rotation') {
  const visitId = await checkin();
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId,
    itemId,
    quantity: 1,
    technicianId,
    callType,
    startNow: false,
    spaceId: spaceId[room],
    expectedTotal: 20000,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [s] = await ctx.sql<{ id: number; mobileAcceptDeadline: Date | null; createdAt: Date }[]>`
    SELECT id, mobile_accept_deadline, created_at FROM technician_sessions WHERE visit_id = ${visitId} AND technician_id = ${technicianId} ORDER BY id DESC LIMIT 1`;
  return { visitId, sessionId: Number(s!.id), deadline: s!.mobileAcceptDeadline, createdAt: s!.createdAt };
}

async function sessionsOf(visitId: number) {
  return ctx.sql<{ id: number; technicianId: number; status: string; callType: string; mobileDispatchStatus: string | null; transferredFrom: number | null }[]>`
    SELECT id, technician_id, status, call_type, mobile_dispatch_status, transferred_from FROM technician_sessions WHERE visit_id = ${visitId} ORDER BY id`;
}

async function activeLines(visitId: number) {
  return ctx.sql<{ technicianId: number; amount: number }[]>`
    SELECT l.technician_id, l.amount FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId} AND l.status = 'active' AND l.source = 'therapist'`;
}

async function cleanup(visitId: number) {
  for (const s of await sessionsOf(visitId)) {
    if (s.status === 'waiting' || s.status === 'serving') {
      const r = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/void`, { reason: '测试清理' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  }
}

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard;
const sweep = (at: Date) => sweepMobileDispatchTimeouts({ sql: ctx.sql, config: ctx.config }, at);
const plus = (d: Date | string, ms: number) => new Date(new Date(d).getTime() + ms);

beforeAll(async () => {
  ctx = await setup();
  // 扫检模拟往后几十分钟：营业日切换点挪开，免得跨天以后技师都算没上牌
  await pinBusinessDayAwayFromNow(ctx);
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  itemId = await addItem(ctx, { name: '合成SPA六十', category: 'SPA身体', durationMinutes: 60, technicianRequired: true, price: 20000 });

  const staffA = await createStaff(ctx.sql, { username: 'b3techa', displayName: '合成技师甲', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  const staffB = await createStaff(ctx.sql, { username: 'b3techb', displayName: '合成技师乙', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  for (const [no, name] of [
    ['31', '合成甲'],
    ['32', '合成乙'],
    ['33', '合成丙'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name, gender: 'female', grade: 'professional', kind: 'SPA', allItems: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const techs = ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/technicians')).body.technicians as { id: number; techNo: string }[]).filter((t) => ['31', '32', '33'].includes(t.techNo));
  techA = techs.find((t) => t.techNo === '31')!.id;
  techB = techs.find((t) => t.techNo === '32')!.id;
  techC = techs.find((t) => t.techNo === '33')!.id;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${techA}`, { staffId: staffA })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${techB}`, { staffId: staffB })).status).toBe(200);
  cookieA = await login(ctx.app, 'b3techa');
  cookieB = await login(ctx.app, 'b3techb');
  expect((await mobileApi(cookieA, 'POST', '/api/tech-mobile/device/bind', DEV_A, {})).status).toBe(200);
  expect((await mobileApi(cookieB, 'POST', '/api/tech-mobile/device/bind', DEV_B, {})).status).toBe(200);
  for (const id of [techA, techB, techC]) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { dispatchAcceptEnabled: true })).status).toBe(200);
  await allowAllRoomMatrix(ctx);
}, 90_000);

afterAll(async () => {
  await ctx?.close();
});

describe('钟房提醒设置', () => {
  test('默认值同改之前；坏值按默认；只有能改设置的能存；提前提醒要比时限短；改了接单时限新派单按新的算', async ({ step }) => {
    await step('读：默认接单 5、起钟 10、轮钟自动改派', async () => {
      const r = await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/alert-settings');
      expect(r.status).toBe(200);
      expect(r.body).toEqual(DEFAULT_CLOCKROOM_ALERTS);
      expect(normalizeClockroomAlerts({ acceptMinutes: 99, acceptWarnMinutes: 'x', startMinutes: 4, startWarnMinutes: 9, announce: { shortage: false } })).toMatchObject({
        acceptMinutes: 5,
        acceptWarnMinutes: 1,
        startMinutes: 4,
        startWarnMinutes: 3,
        announce: { ...DEFAULT_CLOCKROOM_ALERTS.announce, shortage: false },
      });
    });
    await step('存：店员不能改；提醒不短于时限拒绝；店主改成 7 分钟', async () => {
      expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/technicians/clockroom-alerts', { acceptMinutes: 7 })).status).toBe(403);
      const bad = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-alerts', { acceptMinutes: 3, acceptWarnMinutes: 3 });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      const ok = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-alerts', { acceptMinutes: 7 });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((ok.body as ClockroomAlerts).acceptMinutes).toBe(7);
    });
    await step('新派单的接单截止按 7 分钟；改回 5', async () => {
      await order(techA, techB, techC);
      const d = await dispatch(techA, 'S401');
      expect(new Date(d.deadline!).getTime() - new Date(d.createdAt).getTime()).toBe(7 * 60_000);
      await cleanup(d.visitId);
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-alerts', { acceptMinutes: 5 })).status).toBe(200);
    });
  });
});

describe('接单超时（JF3）', () => {
  test('轮钟单改派给同工种排第一的空闲技师并叫号，原技师排到队尾；同一单不会改派两次', async ({ step }) => {
    await order(techA, techB, techC);
    const d = await dispatch(techA, 'S402');
    const at = plus(d.deadline!, 5_000);
    await step('扫检：改派给 32 号', async () => {
      const r = await sweep(at);
      expect(r).toMatchObject({ reassigned: 1, expired: 0 });
      const ss = await sessionsOf(d.visitId);
      expect(ss).toHaveLength(2);
      expect(ss[0]).toMatchObject({ technicianId: techA, status: 'cancelled', mobileDispatchStatus: 'expired' });
      expect(ss[1]).toMatchObject({ technicianId: techB, status: 'waiting', callType: 'rotation', transferredFrom: d.sessionId, mobileDispatchStatus: 'pending' });
      // 钱不变：原明细作废，新技师一条同金额
      expect(await activeLines(d.visitId)).toEqual([{ technicianId: techB, amount: 20000 }]);
      // 叫了新技师的号
      const [call] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM technician_calls WHERE session_id = ${ss[1]!.id} AND kind = 'dispatch'`;
      expect(call!.n).toBe(1);
      // 原技师排到队尾：33 号在 31 号前面
      const b = await board();
      expect(b.technicians.find((t) => t.id === techC)!.position!).toBeLessThan(b.technicians.find((t) => t.id === techA)!.position!);
      const [ev] = await ctx.sql<{ detail: Record<string, unknown> }[]>`
        SELECT detail FROM technician_events WHERE session_id = ${d.sessionId} AND kind = 'to_end' AND detail->>'auto' = 'mobile_accept_timeout'`;
      expect(ev!.detail).toMatchObject({ operator: '系统', reassignedTo: '32 号 合成乙' });
      expect(String(ev!.detail.reason)).toContain('改派给 32 号 合成乙');
    });
    await step('同一时刻再扫一次：不再处理', async () => {
      expect(await sweep(at)).toMatchObject({ reassigned: 0, expired: 0 });
      expect(await sessionsOf(d.visitId)).toHaveLength(2);
    });
    await cleanup(d.visitId);
  });

  test('第 4 批（JF1）：主工种是按摩、兼做 SPA 的人排在前面，改派给他；派走后各列都到队尾', async () => {
    const techD = await addTechnician(ctx, { techNo: '34', name: '合成丁', gender: 'female', grade: 'professional', kind: '按摩', extraKinds: ['SPA'] });
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techD}/state`, { action: 'sign_in' })).status).toBe(200);
    try {
      await order(techA, techD, techB, techC);
      const d = await dispatch(techA, 'S402');
      expect(await sweep(plus(d.deadline!, 5_000))).toMatchObject({ reassigned: 1 });
      const moved = (await sessionsOf(d.visitId)).find((s) => s.status === 'waiting')!;
      expect(moved.technicianId).toBe(techD);
      // 34 号派走以后按摩、SPA 两列都排在 32、33 号后面
      const me = (await board()).technicians.find((t) => t.id === techD)!;
      expect(me.kindPositions.SPA).toBeGreaterThan((await board()).technicians.find((t) => t.id === techC)!.kindPositions.SPA!);
      await cleanup(d.visitId);
    } finally {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techD}/state`, { action: 'sign_out' })).status).toBe(200);
    }
  });

  test('改派对象同时被钟房手动派走：一位技师只接一单', async () => {
    await order(techA, techB, techC);
    const d = await dispatch(techA, 'S403');
    const visit2 = await checkin();
    const [sw, manual] = await Promise.all([
      sweep(plus(d.deadline!, 5_000)),
      api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
        clientKey: randomUUID(),
        visitId: visit2,
        itemId,
        quantity: 1,
        technicianId: techB,
        callType: 'rotation',
        startNow: false,
        spaceId: spaceId.S404,
        expectedTotal: 20000,
        skipReason: '测试：并发手动派',
      }),
    ]);
    expect(sw.reassigned).toBe(1);
    const active = await ctx.sql<{ technicianId: number; n: number }[]>`
      SELECT s.technician_id, count(*)::int AS n FROM technician_sessions s WHERE s.visit_id IN (${d.visitId}, ${visit2}) AND s.status IN ('waiting', 'serving') GROUP BY s.technician_id`;
    // 每位技师至多一单；改派的那一单落在 32 或 33 号
    for (const a of active) expect(a.n).toBe(1);
    const moved = (await sessionsOf(d.visitId)).find((s) => s.status === 'waiting')!;
    expect([techB, techC]).toContain(moved.technicianId);
    if (manual.status === 200) expect(moved.technicianId).toBe(techC);
    else expect(manual.body.error.code).toBe('TECHNICIAN_BUSY');
    await cleanup(d.visitId);
    await cleanup(visit2);
  });

  test('改派中途出错整笔回滚，下一分钟再扫照常改派', async () => {
    await order(techA, techB, techC);
    const d = await dispatch(techA, 'S405');
    const [before] = await ctx.sql<{ queueKey: Date }[]>`SELECT queue_key FROM technician_status WHERE technician_id = ${techA}`;
    // 叫号写不进去（模拟改派到最后一步出错）
    await ctx.sql.unsafe(`
      CREATE OR REPLACE FUNCTION b3_fail_call() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'b3 合成故障'; END $$;
      CREATE TRIGGER b3_fail_call BEFORE INSERT ON technician_calls FOR EACH ROW EXECUTE FUNCTION b3_fail_call();`);
    try {
      await expect(sweep(plus(d.deadline!, 5_000))).rejects.toThrow(/b3 合成故障/);
    } finally {
      await ctx.sql.unsafe('DROP TRIGGER b3_fail_call ON technician_calls; DROP FUNCTION b3_fail_call();');
    }
    const ss = await sessionsOf(d.visitId);
    expect(ss).toHaveLength(1);
    expect(ss[0]).toMatchObject({ technicianId: techA, status: 'waiting', mobileDispatchStatus: 'pending' });
    expect(await activeLines(d.visitId)).toEqual([{ technicianId: techA, amount: 20000 }]);
    const [after] = await ctx.sql<{ queueKey: Date }[]>`SELECT queue_key FROM technician_status WHERE technician_id = ${techA}`;
    expect(new Date(after!.queueKey).getTime()).toBe(new Date(before!.queueKey).getTime());
    const [evs] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM technician_events WHERE session_id = ${d.sessionId} AND detail->>'auto' = 'mobile_accept_timeout'`;
    expect(evs!.n).toBe(0);
    expect(await sweep(plus(d.deadline!, 65_000))).toMatchObject({ reassigned: 1 });
    await cleanup(d.visitId);
  });

  test('没人可派：留在原技师名下、记缺技师；点钟不改派；后台选「只提醒」不改派', async ({ step }) => {
    await step('同工种都在忙：缺技师', async () => {
      await order(techA, techB, techC);
      const busyB = await dispatch(techB, 'S406', 'designated');
      const busyC = await dispatch(techC, 'S407', 'designated');
      const d = await dispatch(techA, 'S408', 'designated');
      // 点钟派给 31 号后把这单改成轮钟（合成：省得排位核对）
      await ctx.sql`UPDATE technician_sessions SET call_type = 'rotation' WHERE id = ${d.sessionId}`;
      const r = await sweep(plus(d.deadline!, 5_000));
      expect(r.reassigned).toBe(0);
      expect(r.expired).toBeGreaterThanOrEqual(1);
      expect((await sessionsOf(d.visitId))[0]).toMatchObject({ technicianId: techA, status: 'waiting', mobileDispatchStatus: 'expired' });
      const [ev] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM technician_events WHERE session_id = ${d.sessionId} AND detail->>'auto' = 'mobile_accept_timeout'`;
      expect(ev!.detail.shortage).toBe(true);
      for (const v of [d, busyB, busyC]) await cleanup(v.visitId);
    });
    await step('点钟：只提醒，不改派', async () => {
      await order(techA, techB, techC);
      const d = await dispatch(techA, 'S401', 'designated');
      const r = await sweep(plus(d.deadline!, 5_000));
      expect(r).toMatchObject({ reassigned: 0, expired: 1 });
      expect(await sessionsOf(d.visitId)).toHaveLength(1);
      const [ev] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM technician_events WHERE session_id = ${d.sessionId} AND detail->>'auto' = 'mobile_accept_timeout'`;
      expect(String(ev!.detail.reason)).toContain('客人指定的，不改派');
      await cleanup(d.visitId);
    });
    await step('只提醒：轮钟单也不改派', async () => {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-alerts', { rotationAcceptTimeout: 'remind' })).status).toBe(200);
      await order(techA, techB, techC);
      const d = await dispatch(techA, 'S402');
      expect(await sweep(plus(d.deadline!, 5_000))).toMatchObject({ reassigned: 0, expired: 1 });
      expect(await sessionsOf(d.visitId)).toHaveLength(1);
      await cleanup(d.visitId);
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-alerts', { rotationAcceptTimeout: 'reassign' })).status).toBe(200);
    });
  });

  test('开房派单占屏接钟关着：派单不挂倒计时，扫检什么都不做（照改之前）', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { dispatchAcceptEnabled: false })).status).toBe(200);
    try {
      await order(techA, techB, techC);
      const d = await dispatch(techA, 'S403');
      expect(d.deadline).toBeNull();
      const r = await sweep(plus(d.createdAt, 30 * 60_000));
      expect(r).toEqual({ expired: 0, reassigned: 0, startOverdue: 0, startRepeats: 0 });
      const [evs] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM technician_events WHERE session_id = ${d.sessionId} AND detail ? 'auto'`;
      expect(evs!.n).toBe(0);
      await cleanup(d.visitId);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { dispatchAcceptEnabled: true })).status).toBe(200);
    }
  });
});

describe('起钟超时（JF4、JF5）', () => {
  test('没开手机端的按叫号到房算：超时记一次，之后每 3 分钟再提醒，最多 3 次', async () => {
    await order(techC, techA, techB);
    const d = await dispatch(techC, 'S404');
    expect(d.deadline).toBeNull();
    const due = plus(d.createdAt, 10 * 60_000 + 5_000);
    expect(await sweep(plus(d.createdAt, 9 * 60_000))).toMatchObject({ startOverdue: 0 });
    expect(await sweep(due)).toMatchObject({ startOverdue: 1, startRepeats: 0 });
    expect(await sweep(plus(due, 60_000))).toMatchObject({ startOverdue: 0, startRepeats: 0 });
    for (let i = 1; i <= 3; i++) expect(await sweep(plus(due, i * 3 * 60_000))).toMatchObject({ startRepeats: 1 });
    expect(await sweep(plus(due, 12 * 60_000))).toMatchObject({ startOverdue: 0, startRepeats: 0 });
    const evs = await ctx.sql<{ auto: string }[]>`SELECT detail->>'auto' AS auto FROM technician_events WHERE session_id = ${d.sessionId} AND kind = 'call' ORDER BY id`;
    expect(evs.map((e) => e.auto)).toEqual(['start_overdue', 'start_overdue_repeat', 'start_overdue_repeat', 'start_overdue_repeat']);
    await cleanup(d.visitId);
  });

  test('超时统计多两列：接单超时、起钟超时（再提醒不重复算）', async () => {
    const day = (await board()).businessDate;
    const from = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
    const to = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    const r = await api(ctx.app, ctx.owner, 'GET', `/api/reports/technicians/timeouts?from=${from}&to=${to}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rep = r.body as TimeoutReport;
    expect(rep.rows.find((x) => x.technicianId === techA)!.acceptTimeout).toBeGreaterThanOrEqual(5);
    expect(rep.rows.find((x) => x.technicianId === techC)!.startTimeout).toBe(1);
    expect(rep.totals.acceptTimeout).toBe(rep.rows.reduce((n, x) => n + x.acceptTimeout, 0));
  });
});

describe('叫来加班（JF8）', () => {
  test('钟房叫、技师手机端回复（只认第一次），钟房看得到回复与点到', async ({ step }) => {
    let row: CallInRow;
    await step('钟房叫 32 号（下牌后叫来）、33 号（没开手机端，只记日志）', async () => {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techB}/state`, { action: 'sign_out' })).status).toBe(200);
      const key = randomUUID();
      const r = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techB}/call-in`, { clientKey: key, note: '足疗缺人' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.pushed).toBe(true);
      // 原样重提拿回同一条
      const again = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techB}/call-in`, { clientKey: key, note: '足疗缺人' });
      expect(again.body.id).toBe(r.body.id);
      // 「结果待确认」查回：操作编号记的是这位技师（与停牌、点到同一个口径），不是钟房日志编号
      const found = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=technician_state`);
      expect(found.body).toMatchObject({ found: true, type: 'technician_state', technicianId: techB });
      const c = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techC}/call-in`, { clientKey: randomUUID() });
      expect(c.body.pushed).toBe(false);
      const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_notifications WHERE ref_type = 'tech_call_in' AND ref_id = ${r.body.id}`;
      expect(n!.n).toBe(1);
    });
    await step('32 号手机端看到并回「马上到」；31 号不能替他回；再回被拒', async () => {
      const mine = await mobileApi<CallInList>(cookieB, 'GET', '/api/tech-mobile/call-ins', DEV_B);
      expect(mine.status, JSON.stringify(mine.body)).toBe(200);
      row = mine.body.rows[0]!;
      expect(row).toMatchObject({ technicianId: techB, note: '足疗缺人', answer: null });
      expect((await mobileApi(cookieA, 'POST', `/api/tech-mobile/call-ins/${row.id}/reply`, DEV_A, { clientKey: randomUUID(), answer: 'coming' })).status).toBe(403);
      const key = randomUUID();
      const ok = await mobileApi<CallInRow>(cookieB, 'POST', `/api/tech-mobile/call-ins/${row.id}/reply`, DEV_B, { clientKey: key, answer: 'coming' });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.answer).toBe('coming');
      const replay = await mobileApi<CallInRow>(cookieB, 'POST', `/api/tech-mobile/call-ins/${row.id}/reply`, DEV_B, { clientKey: key, answer: 'coming' });
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({ id: row.id, answer: 'coming' });
      const found = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=technician_state`);
      expect(found.body).toMatchObject({ found: true, technicianId: techB });
      const late = await mobileApi(cookieB, 'POST', `/api/tech-mobile/call-ins/${row.id}/reply`, DEV_B, { clientKey: randomUUID(), answer: 'cannot' });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('CALL_IN_ANSWERED');
    });
    await step('到店点到以后钟房列表看得到', async () => {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techB}/state`, { action: 'sign_in' })).status).toBe(200);
      const list = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/call-ins')).body as CallInList;
      const r = list.rows.find((x) => x.id === row.id)!;
      expect(r.answer).toBe('coming');
      expect(r.signedInAt).not.toBeNull();
      expect(list.rows.find((x) => x.technicianId === techC)!.answer).toBeNull();
    });
  });
});

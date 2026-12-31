// 员工小程序端口 · 技师模块挂载集成测试（docs/STAFF_MP.md、docs/TECH_MOBILE.md）：
//   · /api/staffmp/me 仅对保健部管理/员工及高级管理者给出 techMobileHub，其余部门员工与管理者隐藏图标（不返回 techMobileHub / techMobileHubLocked）；
//   · 白名单直通 /api/staffmp/tech-mobile/* 正常放行，直接打 /api/tech-mobile/* 或 /api/staffmp/admin/tech-mobile/* 一律 404；
//   · 通过员工小程序端口完成：一人一机首次绑定 → 接收钟房预约并本人确认接钟回传钟房 → 换机审批通过后自动踢掉旧手机小程序会话。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClockEvent, ClockroomBoard } from '../src/shared/clockroom';
import type { StaffMpMe } from '../src/shared/staffmp';
import {
  TECH_MOBILE_DEVICE_HEADER,
  TECH_MOBILE_MODEL_HEADER,
  TECH_MOBILE_OS_HEADER,
  type TechMobileDashboard,
  type TechMobilePendingDispatch,
  type TechMobileRebindRow,
  type TechMobileSessionFinishResult,
  type TechMobileSessionStartResult,
} from '../src/shared/tech-mobile';
import { createStaff } from '../src/server/modules/staff';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { sweepMobileDispatchTimeouts } from '../src/server/modules/clockroom-mobile-timeout';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { allowAllRoomMatrix } from './room-kit';

let ctx: TestContext;
let staffApp: FastifyInstance;

const DEV_OLD = 'tm-mp-device-old-0001';
const DEV_NEW = 'tm-mp-device-new-0002';

async function mpReq<T = any>(method: 'GET' | 'POST' | 'PUT', url: string, token?: string | null, payload?: unknown, device?: { key: string; model?: string; os?: string }) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (device) {
    headers[TECH_MOBILE_DEVICE_HEADER] = device.key;
    if (device.model) headers[TECH_MOBILE_MODEL_HEADER] = device.model;
    if (device.os) headers[TECH_MOBILE_OS_HEADER] = device.os;
  }
  const res = await staffApp.inject({
    method,
    url,
    headers,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
  return { status: res.statusCode, body: body as T };
}

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { openCacheMs: 0 });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
}, 90_000);

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工小程序端口 · 技师手机端入口与白名单隔离', () => {
  it('仅保健部管理/员工与高级管理者可见 techMobileHub，其余部门员工与管理者隐藏入口，后台关开关后全部隐藏', async () => {
    await createStaff(ctx.sql, { username: 'mp_tech1', displayName: '保健技师甲', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
    await createStaff(ctx.sql, { username: 'mp_wlead1', displayName: '保健主管甲', role: 'duty_manager', position: 'wellness.lead', password: PASSWORD, mustChangePassword: false });
    await createStaff(ctx.sql, { username: 'mp_gmo1', displayName: '总经办甲', role: 'store_manager', position: 'gmo', password: PASSWORD, mustChangePassword: false });
    await createStaff(ctx.sql, { username: 'mp_hrlead', displayName: '人事主管甲', role: 'duty_manager', position: 'hr.lead', password: PASSWORD, mustChangePassword: false });
    await createStaff(ctx.sql, { username: 'mp_flead1', displayName: '前厅主管甲', role: 'duty_manager', position: 'front.lead', password: PASSWORD, mustChangePassword: false });
    await createStaff(ctx.sql, { username: 'mp_front1', displayName: '前厅员工甲', role: 'clerk', position: 'front.staff', password: PASSWORD, mustChangePassword: false });

    const tLogin = await mpReq<{ token: string; me: StaffMpMe }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_tech1', password: PASSWORD });
    const wLogin = await mpReq<{ token: string; me: StaffMpMe }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_wlead1', password: PASSWORD });
    const gLogin = await mpReq<{ token: string; me: StaffMpMe }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_gmo1', password: PASSWORD });
    const hLogin = await mpReq<{ token: string; me: StaffMpMe }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_hrlead', password: PASSWORD });
    const flLogin = await mpReq<{ token: string; me: StaffMpMe }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_flead1', password: PASSWORD });
    const fLogin = await mpReq<{ token: string; me: StaffMpMe }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_front1', password: PASSWORD });

    // 保健部员工、保健部负责人、高级管理者（总经办）可见
    expect(tLogin.body.me.entries).toContain('techMobileHub');
    expect(wLogin.body.me.entries).toContain('techMobileHub');
    expect(gLogin.body.me.entries).toContain('techMobileHub');

    // 其他部门管理者与员工（含具备后台换机审批权限的人事主管、前厅主管、前厅员工）一律隐藏图标
    for (const other of [hLogin, flLogin, fLogin]) {
      expect(other.body.me.entries).not.toContain('techMobileHub');
      expect(other.body.me.entries).not.toContain('techMobileHubLocked');
    }

    // 直接打内部路径或后台路径一律 404
    expect((await mpReq('GET', '/api/tech-mobile/home', tLogin.body.token)).status).toBe(404);
    expect((await mpReq('GET', '/api/staffmp/admin/tech-mobile/overview', tLogin.body.token)).status).toBe(404);
    // 前厅员工直接调直通接口 403
    expect((await mpReq('GET', '/api/staffmp/tech-mobile/home', fLogin.body.token)).status).toBe(403);

    // WCP 后台关闭技师手机端开关后，/me 不再返回入口
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { enabled: false })).status).toBe(200);
    const closedMe = await mpReq<StaffMpMe>('GET', '/api/staffmp/me', tLogin.body.token);
    expect(closedMe.body.entries).not.toContain('techMobileHub');
    expect(closedMe.body.entries).not.toContain('techMobileHubLocked');
    // 恢复开启
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { enabled: true })).status).toBe(200);
  });

  it('经员工小程序端口完成绑定本机、确认预约接钟与换机审批踢下线旧会话', async () => {
    const techStaffId = await createStaff(ctx.sql, { username: 'mp_tech2', displayName: '保健技师乙', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
    await createStaff(ctx.sql, { username: 'mp_wlead', displayName: '保健主管乙', role: 'clerk', position: 'wellness.lead', password: PASSWORD, mustChangePassword: false });

    const itemRes = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, name: '芳香理疗', category: 'SPA身体', durationMinutes: 60, price: 29800 });
    const itemId = itemRes.body.items.find((i: { name: string }) => i.name === '芳香理疗').id as number;
    const tRes = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '88', name: '保健技师乙', gender: 'female', grade: 'professional', kind: 'SPA', allItems: true });
    const techId = tRes.body.technicians.find((t: { techNo: string }) => t.techNo === '88').id as number;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${techId}`, { staffId: techStaffId })).status).toBe(200);

    // 技师在员工小程序登录并首次绑定 DEV_OLD
    const oldLogin = await mpReq<{ token: string }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_tech2', password: PASSWORD });
    const leadLogin = await mpReq<{ token: string }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_wlead', password: PASSWORD });
    const wleadWebCookie = await login(ctx.app, 'mp_wlead');

    expect((await mpReq('POST', '/api/staffmp/tech-mobile/device/bind', oldLogin.body.token, {}, { key: DEV_OLD, model: 'iPhone 14', os: 'iOS 17' })).status).toBe(200);

    // 钟房录入预约自动推送至技师手机端（固定取次日北京时间 14:00，避开夜间关门时间窗）
    const tomorrowCst = new Date(Date.now() + 32 * 3600_000).toISOString().slice(0, 10);
    const startsAt = `${tomorrowCst}T14:00:00+08:00`;
    const booked = await api(ctx.app, wleadWebCookie, 'POST', '/api/tech-bookings', {
      clientKey: randomUUID(),
      bookingType: 'store',
      guestName: '林女士',
      guestPhone: '13900139000',
      itemId,
      technicianId: techId,
      startsAt,
    });
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);

    // 小程序首页可见待本人确认预约，点击本人确认接钟
    const home = await mpReq<TechMobileDashboard>('GET', '/api/staffmp/tech-mobile/home', oldLogin.body.token, undefined, { key: DEV_OLD });
    expect(home.status).toBe(200);
    expect(home.body.pendingBookingCount).toBe(1);
    const preview = home.body.pendingBookingPreview!;
    const conf = await mpReq('POST', `/api/staffmp/tech-mobile/bookings/${preview.id}/confirm`, oldLogin.body.token, { clientKey: randomUUID(), expectedVersion: preview.version }, { key: DEV_OLD });
    expect(conf.status, JSON.stringify(conf.body)).toBe(200);
    expect(conf.body.techConfirmStatus).toBe('confirmed');
    expect(conf.body.stage).toBe('ready');

    // 员工换新手机 DEV_NEW 提交换机审批 → 保健部主管在小程序端批准 → 旧会话立即失效（401）
    const reqRes = await mpReq<TechMobileRebindRow>(
      'POST',
      '/api/staffmp/tech-mobile/device/rebind-request',
      oldLogin.body.token,
      { clientKey: randomUUID(), reason: '更换新手机使用' },
      { key: DEV_NEW, model: 'iPhone 16', os: 'iOS 18' },
    );
    expect(reqRes.status, JSON.stringify(reqRes.body)).toBe(200);

    const approveRes = await mpReq<TechMobileRebindRow>('POST', `/api/staffmp/tech-mobile/rebind-approvals/${reqRes.body.id}/decide`, leadLogin.body.token, {
      decision: 'approve',
      note: '小程序批准换绑',
    });
    expect(approveRes.status, JSON.stringify(approveRes.body)).toBe(200);
    expect(approveRes.body.status).toBe('approved');

    // 旧手机令牌已被强制退出，再访问 401
    expect((await mpReq('GET', '/api/staffmp/tech-mobile/home', oldLogin.body.token, undefined, { key: DEV_OLD })).status).toBe(401);
  });

  it('经员工小程序端口完成开房派单 5 分钟占屏接钟与接单 10 分钟未起钟标红闭环', async () => {
    const techStaffId = await createStaff(ctx.sql, { username: 'mp_tech3', displayName: '保健技师丙', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
    const DEV_3 = 'tm-mp-device-dispatch-0003';
    // 新建空间、手牌与项目并关联技师丙
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 10, width: 3, zone: 'female' })).status).toBe(200);
    const spCsv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,S,S311,SPA,1,小程序SPA房,,合成 S311,'].join('\r\n');
    const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', {
      kind: 'spaces',
      fileName: 'mp-spaces.csv',
      csv: spCsv,
      encoding: 'UTF-8',
      clientKey: randomUUID(),
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const ledger = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as { spaces: { id: number; code: string }[] };
    const spaceId = ledger.spaces.find((s) => s.code === 'S311')!.id;
    const itemRes = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, name: '舒缓推拿', category: 'SPA身体', durationMinutes: 60, price: 26800 });
    const itemId = itemRes.body.items.find((i: { name: string }) => i.name === '舒缓推拿').id as number;
    const tRes = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '89', name: '保健技师丙', gender: 'female', grade: 'professional', kind: 'SPA', allItems: true });
    const techId = tRes.body.technicians.find((t: { techNo: string }) => t.techNo === '89').id as number;
    await allowAllRoomMatrix(ctx);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${techId}`, { staffId: techStaffId })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techId}/state`, { action: 'sign_in' })).status).toBe(200);
    // 开启开房派单 5 分钟占屏接钟开关
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { enabled: true, dispatchAcceptEnabled: true })).status).toBe(200);

    // 技师在员工小程序登录并绑定本机
    const tLogin = await mpReq<{ token: string }>('POST', '/api/staffmp/auth/login', null, { username: 'mp_tech3', password: PASSWORD });
    expect((await mpReq('POST', '/api/staffmp/tech-mobile/device/bind', tLogin.body.token, {}, { key: DEV_3, model: 'iPhone 15', os: 'iOS 18' })).status).toBe(200);

    // 康美部在 MP301 开房点钟派单给 89 号
    const ci = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'T001', zone: 'female' }] });
    expect(ci.status).toBe(201);
    const reg = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId}/register`, {
      clientKey: randomUUID(),
      itemId,
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'later',
      expectedTotal: 26800,
      tagCode: 'T001',
      technicianId: techId,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);

    // 员工小程序端口白名单放行：/api/staffmp/tech-mobile/dispatches/pending 可查到待接钟派单
    const pending = await mpReq<{ serverTime: string; dispatches: TechMobilePendingDispatch[] }>('GET', '/api/staffmp/tech-mobile/dispatches/pending', tLogin.body.token, undefined, { key: DEV_3 });
    expect(pending.status, JSON.stringify(pending.body)).toBe(200);
    expect(pending.body.dispatches).toHaveLength(1);
    const sid = pending.body.dispatches[0]!.sessionId;
    expect(pending.body.dispatches[0]!.tagCode).not.toBe('T001');

    // PR #937 安全 P1：待上钟阶段（含派单流水、OA 通知、历史明文残留与预计提成）均不得向技师透传完整手牌号 T001
    const [sessRow] = await ctx.sql<{ sessionNo: string }[]>`SELECT session_no FROM technician_sessions WHERE id = ${sid}`;
    // 故意插入一条旧版本风格的明文历史流水，验证 listMyReminders 读时同样对 waiting 钟单脱敏
    await ctx.sql`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (1, ${techId}, 'dispatch', 'clockroom', 'mobile', ${sessRow!.sessionNo}, '旧版历史流水：手牌 T001 待接钟', ${techStaffId})`;
    const remBefore = await mpReq<{ items: { summary: string }[] }>('GET', '/api/staffmp/tech-mobile/reminders', tLogin.body.token, undefined, { key: DEV_3 });
    expect(remBefore.status).toBe(200);
    expect(remBefore.body.items.length).toBeGreaterThan(0);
    for (const item of remBefore.body.items) {
      expect(item.summary).not.toContain('T001');
    }
    const dispatchNotices = await ctx.sql<{ title: string; body: string }[]>`
      SELECT title, body FROM oa_notifications WHERE staff_id = ${techStaffId} AND ref_type = 'tech_dispatch_pending' AND ref_id = ${sid}`;
    expect(dispatchNotices.length).toBeGreaterThanOrEqual(1);
    for (const n of dispatchNotices) {
      expect(n.title).not.toContain('T001');
      expect(n.body).not.toContain('T001');
    }
    const commBefore = await mpReq<{ lines: { tagCode: string }[] }>('GET', '/api/staffmp/tech-mobile/commission?period=today', tLogin.body.token, undefined, { key: DEV_3 });
    expect(commBefore.status).toBe(200);
    for (const line of commBefore.body.lines) {
      expect(line.tagCode).not.toBe('T001');
    }

    // 直接打内部路径仍 404
    expect((await mpReq('GET', '/api/tech-mobile/dispatches/pending', tLogin.body.token, undefined, { key: DEV_3 })).status).toBe(404);

    // 技师经员工小程序端口点击「立即接钟」（幂等重提同样成功）
    const acceptKey = randomUUID();
    const acc1 = await mpReq<{ sessionId: number; startDeadline: string }>('POST', `/api/staffmp/tech-mobile/dispatches/${sid}/accept`, tLogin.body.token, { clientKey: acceptKey }, { key: DEV_3 });
    expect(acc1.status, JSON.stringify(acc1.body)).toBe(200);
    const acc2 = await mpReq<{ sessionId: number; startDeadline: string }>('POST', `/api/staffmp/tech-mobile/dispatches/${sid}/accept`, tLogin.body.token, { clientKey: acceptKey }, { key: DEV_3 });
    expect(acc2.status).toBe(200);
    // 已经接过了，换一个编号再点一次：照样成功（下面核对它的操作编号记的是谁）
    const acceptAgainKey = randomUUID();
    expect((await mpReq('POST', `/api/staffmp/tech-mobile/dispatches/${sid}/accept`, tLogin.body.token, { clientKey: acceptAgainKey }, { key: DEV_3 })).status).toBe(200);

    // 接钟后待接单列表清空
    const afterAccept = await mpReq<{ dispatches: TechMobilePendingDispatch[] }>('GET', '/api/staffmp/tech-mobile/dispatches/pending', tLogin.body.token, undefined, { key: DEV_3 });
    expect(afterAccept.body.dispatches).toHaveLength(0);

    // 接单后 10 分钟未在对应终端起钟 → 扫检标红并出右上角提醒
    const after10m = new Date(Date.parse(acc1.body.startDeadline) + 5_000);
    const sw = await sweepMobileDispatchTimeouts({ sql: ctx.sql, config: ctx.config }, after10m);
    expect(sw.startOverdue).toBe(1);
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { startOverdueAlerts?: { sessionId: number }[] };
    expect(board.startOverdueAlerts?.some((a) => a.sessionId === sid)).toBe(true);
    // 起钟超时后，技师端流水仍不泄露待上钟完整手牌号 T001
    const remAfterOverdue = await mpReq<{ items: { summary: string }[] }>('GET', '/api/staffmp/tech-mobile/reminders', tLogin.body.token, undefined, { key: DEV_3 });
    expect(remAfterOverdue.status).toBe(200);
    for (const item of remAfterOverdue.body.items) {
      expect(item.summary).not.toContain('T001');
    }

    // 首页返回待上钟钟单，且待上钟时手牌号脱敏展示（防未到岗照抄起钟）
    const dashBeforeStart = await mpReq<TechMobileDashboard>('GET', '/api/staffmp/tech-mobile/home', tLogin.body.token, undefined, { key: DEV_3 });
    expect(dashBeforeStart.status).toBe(200);
    const waitingCard = dashBeforeStart.body.activeSessions?.find((s) => s.id === sid);
    expect(waitingCard).toBeTruthy();
    expect(waitingCard!.tagCode).not.toBe('T001');

    // 到岗核对手牌起钟：输错手牌拒起钟（409 TAG_MISMATCH）且不占用操作编号
    const startKey = randomUUID();
    const badStart = await mpReq('POST', `/api/staffmp/tech-mobile/sessions/${sid}/start`, tLogin.body.token, { clientKey: startKey, tagCode: 'T999' }, { key: DEV_3 });
    expect(badStart.status, JSON.stringify(badStart.body)).toBe(409);
    expect(badStart.body.error.code).toBe('TAG_MISMATCH');

    // 输对客人手牌 T001 起钟成功，同一 clientKey 重提幂等返回 200
    const okStart = await mpReq<TechMobileSessionStartResult>('POST', `/api/staffmp/tech-mobile/sessions/${sid}/start`, tLogin.body.token, { clientKey: startKey, tagCode: 'T001' }, { key: DEV_3 });
    expect(okStart.status, JSON.stringify(okStart.body)).toBe(200);
    expect(okStart.body).toMatchObject({ sessionId: sid, status: 'serving' });
    const replayStart = await mpReq<TechMobileSessionStartResult>(
      'POST',
      `/api/staffmp/tech-mobile/sessions/${sid}/start`,
      tLogin.body.token,
      { clientKey: startKey, tagCode: 'T001' },
      { key: DEV_3 },
    );
    expect(replayStart.status).toBe(200);

    // 剩余 > 5 分钟下钟：未填原因被 422 EARLY_FINISH_REASON_REQUIRED 拒绝
    const badFin = await mpReq('POST', `/api/staffmp/tech-mobile/sessions/${sid}/finish`, tLogin.body.token, { clientKey: randomUUID() }, { key: DEV_3 });
    expect(badFin.status, JSON.stringify(badFin.body)).toBe(422);
    expect(badFin.body.error.code).toBe('EARLY_FINISH_REASON_REQUIRED');

    // 填写提前原因后下钟成功（带幂等重提），推送钟房提醒并记入钟房日志
    const finKey = randomUUID();
    const okFin = await mpReq<TechMobileSessionFinishResult>(
      'POST',
      `/api/staffmp/tech-mobile/sessions/${sid}/finish`,
      tLogin.body.token,
      { clientKey: finKey, reason: '客人身体不适提前结束' },
      { key: DEV_3 },
    );
    expect(okFin.status, JSON.stringify(okFin.body)).toBe(200);
    expect(okFin.body).toMatchObject({
      sessionId: sid,
      status: 'done',
      earlyFinish: true,
      earlyReason: '客人身体不适提前结束',
      notifiedClockroom: true,
    });
    const replayFin = await mpReq<TechMobileSessionFinishResult>(
      'POST',
      `/api/staffmp/tech-mobile/sessions/${sid}/finish`,
      tLogin.body.token,
      { clientKey: finKey, reason: '客人身体不适提前结束' },
      { key: DEV_3 },
    );
    expect(replayFin.status).toBe(200);
    expect(replayFin.body.earlyFinish).toBe(true);
    const finAgainKey = randomUUID();
    expect((await mpReq('POST', `/api/staffmp/tech-mobile/sessions/${sid}/finish`, tLogin.body.token, { clientKey: finAgainKey }, { key: DEV_3 })).status).toBe(200);

    // 「结果待确认」按编号查回给的是技师号，不是钟单号（Issue #976）：手机端这五处原来记的是钟单号，查回时当技师号给了出去
    const techOf = async (key: string) => {
      const r = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=technician_state`);
      expect(r.body, JSON.stringify(r.body)).toMatchObject({ found: true, type: 'technician_state' });
      return r.body.technicianId as number | null;
    };
    expect(sid, '钟单号和技师号不一样，给错了才看得出来').not.toBe(techId);
    const mobileOps = { 接钟: acceptKey, 接过了再接: acceptAgainKey, 到岗起钟: startKey, 下钟: finKey, 下过了再下: finAgainKey };
    const given: Record<string, number | null> = {};
    for (const [what, key] of Object.entries(mobileOps)) given[what] = await techOf(key);
    expect(given).toEqual({ 接钟: techId, 接过了再接: techId, 到岗起钟: techId, 下钟: techId, 下过了再下: techId });

    // 库里已有的旧行：手机端记的是钟单号。偏有一位技师的编号和这个钟单号一样（没有就照这位补一行），不能把他当成办这件事的人给出去
    await ctx.sql`
      INSERT INTO technicians SELECT (jsonb_populate_record(t, jsonb_build_object('id', ${sid}::bigint, 'tech_no', '90', 'staff_id', NULL))).* FROM technicians t WHERE t.id = ${techId}
      ON CONFLICT DO NOTHING`;
    const other = (await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM technicians WHERE id = ${sid}`)[0]!.id;
    const oldKey = randomUUID();
    await ctx.sql`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${oldKey}, 'technician_state', '旧行', ${sid}, ${techStaffId})`;
    expect(await techOf(oldKey), '旧行记的是钟单号：分不清，不给').toBeNull();
    // 后来技师换绑了别的账号，也不当成技师号
    await ctx.sql`UPDATE technicians SET staff_id = NULL WHERE id = ${techId}`;
    expect(await techOf(oldKey), '换绑以后也分不清').toBeNull();
    expect(await techOf(finKey), '新写的一行换绑以后还核对得上（钟房日志里有这一下）').toBe(techId);
    await ctx.sql`UPDATE technicians SET staff_id = ${techStaffId} WHERE id = ${techId}`;
    // 钟房给这位技师办的（一直记的是技师号）：正好有一张同号的钟单，照样给得出技师
    const suspendKey = randomUUID();
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${other}/state`, { action: 'suspend', reason: '迟到', clientKey: suspendKey })).status).toBe(200);
    expect(await techOf(suspendKey)).toBe(other);

    // 钟房看板弹窗 + 钟房日志 + OA 通知均已落库
    const boardEarly = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard;
    expect(boardEarly.earlyFinishAlerts?.some((a) => a.sessionId === sid && a.reason === '客人身体不适提前结束' && a.source === 'mobile')).toBe(true);
    const evs = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/events')).body as ClockEvent[];
    expect(evs.some((e) => e.kind === 'finish' && e.text.includes('提前下钟') && e.text.includes('客人身体不适提前结束'))).toBe(true);
    const notices = await ctx.sql<{ body: string }[]>`
      SELECT body FROM oa_notifications WHERE ref_type = 'session_early_finish' AND ref_id = ${sid}`;
    expect(notices.length).toBeGreaterThanOrEqual(1);
    expect(notices[0]!.body).toContain('客人身体不适提前结束');

    // 再派一单验证：距离结束 <= 5 分钟时手机端无需原因直接下钟
    const ci2 = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'T002', zone: 'female' }] });
    expect(ci2.status).toBe(201);
    const v2 = (ci2.body.visits as { id: number }[])[0]!.id;
    const d2 = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: v2,
      itemId,
      quantity: 1,
      technicianId: techId,
      callType: 'designated',
      expectedTotal: 26800,
      startNow: false,
    });
    expect(d2.status, JSON.stringify(d2.body)).toBe(200);
    const s2 = (d2.body.sessions as { id: number; visitId: number }[]).find((x) => x.visitId === v2)!;
    expect((await mpReq('POST', `/api/staffmp/tech-mobile/sessions/${s2.id}/start`, tLogin.body.token, { clientKey: randomUUID(), tagCode: 'T002' }, { key: DEV_3 })).status).toBe(200);
    // 60 分钟项目已进行 56 分钟（剩余 4 分钟 <= 5 分钟）
    await ctx.sql`UPDATE technician_sessions SET started_at = now() - interval '56 minutes' WHERE id = ${s2.id}`;
    const directFin = await mpReq<TechMobileSessionFinishResult>('POST', `/api/staffmp/tech-mobile/sessions/${s2.id}/finish`, tLogin.body.token, { clientKey: randomUUID() }, { key: DEV_3 });
    expect(directFin.status, JSON.stringify(directFin.body)).toBe(200);
    expect(directFin.body).toMatchObject({ sessionId: s2.id, status: 'done', earlyFinish: false, notifiedClockroom: false });
  });
});

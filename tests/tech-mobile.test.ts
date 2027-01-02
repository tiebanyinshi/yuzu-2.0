// 技师手机端集成测试（docs/TECH_MOBILE.md，迁移 977–978）：
//   ① 部门岗位权限边界：保健部员工（wellness.staff）能使用与看提成、不能进后台管理；保健部负责人（wellness.lead）与人事负责人（hr.lead）可审批换机；前厅部员工（front.staff）403；
//   ② WCP 后台关联技师 ↔ 员工账号（technicians.staff_id）与设置读写；
//   ③ 一人一机绑定（一账号仅一台、一机仅一人）、未绑定/设备不匹配拦截（DEVICE_UNBOUND / DEVICE_MISMATCH）；
//   ④ 小程序换机审批全流程：提交（幂等）→ 撤回 → 重提 → 保健部/人事负责人审批通过 → 自动解绑旧机绑定新机、踢掉旧会话、发通知；驳回必填原因；
//   ⑤ 预约订单接钟确认闭环（发给技师的「预计」写门店时间的日子和钟点）：钟房新建预约自动推送至技师手机端 → 技师本人确认接钟推进至 ready 并推送回执回钟房等待客人到来；婉拒必填原因并允许钟房重推；他人不能代确认；
//   ⑥ 本人钟单、实时收派钟提醒（clockroom logEvent 钩子）、只读提成明细（与 commission.ts 同口径）及提成申诉提交与后台复核。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { businessDayStart } from '@shared/business-date';
import type { TechBookingRow } from '@shared/tech-bookings';
import type {
  TechMobileAdminOverview,
  TechMobileBookingItem,
  TechMobileCommissionView,
  TechMobileDashboard,
  TechMobileDevicesAdminView,
  TechMobileDisputeRow,
  TechMobileLinksView,
  TechMobileRebindRow,
} from '@shared/tech-mobile';
import { TECH_MOBILE_DEVICE_HEADER, TECH_MOBILE_MODEL_HEADER, TECH_MOBILE_OS_HEADER } from '@shared/tech-mobile';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, addTechnician } from './desk-kit';

let ctx: TestContext;
let wellnessLeadCookie = '';
let hrLeadCookie = '';
let tech1Cookie = '';
let tech2Cookie = '';
let frontStaffCookie = '';
let wellnessLeadId = 0;
let tech1StaffId = 0;
let tech2StaffId = 0;
let tech1Id = 0;
let tech2Id = 0;
let spaItemId = 0;
let today = '';

const DEV_1 = 'tm-dev-iphone15-alpha001';
const DEV_2 = 'tm-dev-xiaomi14-beta0002';
const DEV_NEW = 'tm-dev-iphone16-gamma003';

async function mobileApi<T = any>(
  cookie: string,
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  device?: { key: string; model?: string; os?: string },
  payload?: unknown,
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { cookie };
  if (device) {
    headers[TECH_MOBILE_DEVICE_HEADER] = device.key;
    if (device.model) headers[TECH_MOBILE_MODEL_HEADER] = device.model;
    if (device.os) headers[TECH_MOBILE_OS_HEADER] = device.os;
  }
  const res = await ctx.app.inject({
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
  // 打开技师模块、建手牌与技师项目、配置提成规则
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 10, width: 3, zone: 'female' })).status).toBe(200);
  spaItemId = await addItem(ctx, {
    technicianRequired: true,
    name: '泰式舒压',
    category: 'SPA身体',
    durationMinutes: 60,
    price: 39800,
  });
  const commRes = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', {
    rules: { base: { kind: 'percent', rateBp: 4000 }, designatedBonus: 2000, items: {} },
  });
  expect(commRes.status, JSON.stringify(commRes.body)).toBe(200);

  // 建保健部负责人、人事负责人、两名保健部技师账号、一名前厅员工账号
  wellnessLeadId = await createStaff(ctx.sql, {
    username: 'wlead',
    displayName: '保健部主管',
    role: 'clerk',
    position: 'wellness.lead',
    password: PASSWORD,
    mustChangePassword: false,
  });
  await createStaff(ctx.sql, {
    username: 'hrlead',
    displayName: '人事主管',
    role: 'clerk',
    position: 'hr.lead',
    password: PASSWORD,
    mustChangePassword: false,
  });
  tech1StaffId = await createStaff(ctx.sql, {
    username: 'tech01',
    displayName: '林晚晴',
    role: 'clerk',
    position: 'wellness.staff',
    password: PASSWORD,
    mustChangePassword: false,
  });
  tech2StaffId = await createStaff(ctx.sql, {
    username: 'tech02',
    displayName: '沈知夏',
    role: 'clerk',
    position: 'wellness.staff',
    password: PASSWORD,
    mustChangePassword: false,
  });
  await createStaff(ctx.sql, {
    username: 'fstaff',
    displayName: '前厅小周',
    role: 'clerk',
    position: 'front.staff',
    password: PASSWORD,
    mustChangePassword: false,
  });

  wellnessLeadCookie = await login(ctx.app, 'wlead');
  hrLeadCookie = await login(ctx.app, 'hrlead');
  tech1Cookie = await login(ctx.app, 'tech01');
  tech2Cookie = await login(ctx.app, 'tech02');
  frontStaffCookie = await login(ctx.app, 'fstaff');

  // 建两位在职技师
  tech1Id = await addTechnician(ctx, { techNo: '68', name: '林晚晴', gender: 'female', grade: 'professional', kind: 'SPA' });

  tech2Id = await addTechnician(ctx, { techNo: '69', name: '沈知夏', gender: 'female', grade: 'professional', kind: 'SPA' });

  today = (await api(ctx.app, ctx.owner, 'GET', '/api/clockroom')).body.businessDate;
}, 90_000);

afterAll(async () => ctx?.close());

test('权限边界与 WCP 后台管理', async ({ step }) => {
  await step('部门岗位权限生效：前厅无权访问，保健部员工不能进后台，保健部负责人与人事负责人各司其职', async () => {
    expect((await mobileApi(frontStaffCookie, 'GET', '/api/tech-mobile/home', { key: DEV_1 })).status).toBe(403);
    expect((await api(ctx.app, tech1Cookie, 'GET', '/api/admin/tech-mobile/overview')).status).toBe(403);
    expect((await api(ctx.app, hrLeadCookie, 'GET', '/api/admin/tech-mobile/overview')).status).toBe(200);
    expect((await api(ctx.app, hrLeadCookie, 'GET', '/api/admin/tech-mobile/links')).status).toBe(403);
    expect((await api(ctx.app, hrLeadCookie, 'GET', '/api/admin/tech-mobile/devices')).status).toBe(200);

    const ov = await api<TechMobileAdminOverview>(ctx.app, wellnessLeadCookie, 'GET', '/api/admin/tech-mobile/overview');
    expect(ov.status, JSON.stringify(ov.body)).toBe(200);
    expect(ov.body.settings.enabled).toBe(true);
    expect(ov.body.settings.strictDeviceBind).toBe(true);
  });
  await step('保健部负责人可在 WCP 后台将技师名册关联到保健部 WCP 员工账号，且给出姓名匹配建议', async () => {
    const linksBefore = await api<TechMobileLinksView>(ctx.app, wellnessLeadCookie, 'GET', '/api/admin/tech-mobile/links');
    expect(linksBefore.status, JSON.stringify(linksBefore.body)).toBe(200);
    const row68 = linksBefore.body.rows.find((r) => r.techNo === '68')!;
    expect(row68.linked).toBeNull();
    expect(row68.suggestion?.staffId).toBe(tech1StaffId);

    expect((await api(ctx.app, wellnessLeadCookie, 'PUT', `/api/admin/tech-mobile/links/${tech1Id}`, { staffId: tech1StaffId })).status).toBe(200);
    expect((await api(ctx.app, wellnessLeadCookie, 'PUT', `/api/admin/tech-mobile/links/${tech2Id}`, { staffId: tech2StaffId })).status).toBe(200);
    // 同一员工不能重复绑定给另一位技师
    const dup = await api(ctx.app, wellnessLeadCookie, 'PUT', `/api/admin/tech-mobile/links/${tech2Id}`, { staffId: tech1StaffId });
    expect(dup.status).toBe(409);

    const linksAfter = await api<TechMobileLinksView>(ctx.app, wellnessLeadCookie, 'GET', '/api/admin/tech-mobile/links');
    expect(linksAfter.body.rows.find((r) => r.techNo === '68')!.linked?.staffId).toBe(tech1StaffId);
  });
});

test('一人一机绑定与小程序换机审批', async ({ step }) => {
  await step('未绑定拦业务请求，首次绑定后强校验一人一机（一机不可两人绑、异机拦截 DEVICE_MISMATCH）', async () => {
    // 未绑定状态：home 可进但返回 unbound，业务接口报 DEVICE_UNBOUND
    const home0 = await mobileApi<TechMobileDashboard>(tech1Cookie, 'GET', '/api/tech-mobile/home', { key: DEV_1, model: 'iPhone 15', os: 'iOS 18' });
    expect(home0.status, JSON.stringify(home0.body)).toBe(200);
    expect(home0.body.device.state).toBe('unbound');
    const blocked0 = await mobileApi(tech1Cookie, 'GET', '/api/tech-mobile/bookings', { key: DEV_1 });
    expect(blocked0.status).toBe(403);
    expect(blocked0.body.error.code).toBe('DEVICE_UNBOUND');

    // 技师 1 绑定 DEV_1
    const bind1 = await mobileApi(tech1Cookie, 'POST', '/api/tech-mobile/device/bind', { key: DEV_1, model: 'iPhone 15', os: 'iOS 18' }, {});
    expect(bind1.status, JSON.stringify(bind1.body)).toBe(200);

    // 技师 2 不能重复绑定 DEV_1
    const taken = await mobileApi(tech2Cookie, 'POST', '/api/tech-mobile/device/bind', { key: DEV_1, model: 'iPhone 15', os: 'iOS 18' }, {});
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('DEVICE_TAKEN');

    // 技师 2 绑定 DEV_2 成功
    expect((await mobileApi(tech2Cookie, 'POST', '/api/tech-mobile/device/bind', { key: DEV_2, model: 'Xiaomi 14', os: 'Android 14' }, {})).status).toBe(200);

    // 技师 1 换用未授权新机访问业务接口被拦截 DEVICE_MISMATCH
    const mismatch = await mobileApi(tech1Cookie, 'GET', '/api/tech-mobile/bookings', { key: DEV_NEW, model: 'iPhone 16', os: 'iOS 19' });
    expect(mismatch.status).toBe(403);
    expect(mismatch.body.error.code).toBe('DEVICE_MISMATCH');
  });
  await step('员工在小程序提交换机审批（幂等 / 撤回 / 驳回 / 批准自动换绑并清理旧小程序会话）', async () => {
    const key1 = randomUUID();
    const sub1 = await mobileApi<TechMobileRebindRow>(
      tech1Cookie,
      'POST',
      '/api/tech-mobile/device/rebind-request',
      { key: DEV_NEW, model: 'iPhone 16 Pro', os: 'iOS 19' },
      { clientKey: key1, reason: '旧手机屏幕摔碎，更换新工作机' },
    );
    expect(sub1.status, JSON.stringify(sub1.body)).toBe(200);
    expect(sub1.body.status).toBe('pending');

    // 同一 clientKey 幂等重提返回同一条
    const sub1Dup = await mobileApi<TechMobileRebindRow>(
      tech1Cookie,
      'POST',
      '/api/tech-mobile/device/rebind-request',
      { key: DEV_NEW, model: 'iPhone 16 Pro', os: 'iOS 19' },
      { clientKey: key1, reason: '旧手机屏幕摔碎，更换新工作机' },
    );
    expect(sub1Dup.status).toBe(200);
    expect(sub1Dup.body.id).toBe(sub1.body.id);

    // 员工可自行撤回
    const wd = await mobileApi<TechMobileRebindRow>(tech1Cookie, 'POST', `/api/tech-mobile/device/rebind-requests/${sub1.body.id}/withdraw`, { key: DEV_NEW }, {});
    expect(wd.status).toBe(200);
    expect(wd.body.status).toBe('withdrawn');

    // 重新提交后先测人事主管驳回（不填原因报错，填原因成功）
    const sub2 = await mobileApi<TechMobileRebindRow>(
      tech1Cookie,
      'POST',
      '/api/tech-mobile/device/rebind-request',
      { key: DEV_NEW, model: 'iPhone 16 Pro', os: 'iOS 19' },
      { clientKey: randomUUID(), reason: '更换新手机' },
    );
    expect(sub2.status).toBe(200);
    const badReject = await api(ctx.app, hrLeadCookie, 'POST', `/api/admin/tech-mobile/rebind-requests/${sub2.body.id}/decide`, { decision: 'reject', note: '' });
    expect(badReject.status).toBe(400);
    const rejected = await api<TechMobileRebindRow>(ctx.app, hrLeadCookie, 'POST', `/api/admin/tech-mobile/rebind-requests/${sub2.body.id}/decide`, {
      decision: 'reject',
      note: '请先现场核验本人证件',
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('rejected');

    // 第三次提交并由保健部主管在手机端审批接口批准
    const sub3 = await mobileApi<TechMobileRebindRow>(
      tech1Cookie,
      'POST',
      '/api/tech-mobile/device/rebind-request',
      { key: DEV_NEW, model: 'iPhone 16 Pro', os: 'iOS 19' },
      { clientKey: randomUUID(), reason: '已现场核验，申请绑定新手机' },
    );
    expect(sub3.status).toBe(200);

    // 主管手机端审批列表看得到
    const listApprovals = await api<{ requests: TechMobileRebindRow[] }>(ctx.app, wellnessLeadCookie, 'GET', '/api/tech-mobile/rebind-approvals');
    expect(listApprovals.status).toBe(200);
    expect(listApprovals.body.requests.some((r) => r.id === sub3.body.id && r.status === 'pending')).toBe(true);

    const approved = await api<TechMobileRebindRow>(ctx.app, wellnessLeadCookie, 'POST', `/api/tech-mobile/rebind-approvals/${sub3.body.id}/decide`, {
      decision: 'approve',
      note: '同意换绑',
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.status).toBe('approved');

    // 批准后：旧设备失效，新设备直接生效放行
    const oldBlocked = await mobileApi(tech1Cookie, 'GET', '/api/tech-mobile/bookings', { key: DEV_1 });
    expect(oldBlocked.status).toBe(403);
    expect(oldBlocked.body.error.code).toBe('DEVICE_MISMATCH');

    const newOk = await mobileApi(tech1Cookie, 'GET', '/api/tech-mobile/bookings', { key: DEV_NEW, model: 'iPhone 16 Pro', os: 'iOS 19' });
    expect(newOk.status, JSON.stringify(newOk.body)).toBe(200);

    const adminDevs = await api<TechMobileDevicesAdminView>(ctx.app, wellnessLeadCookie, 'GET', '/api/admin/tech-mobile/devices');
    expect(adminDevs.status).toBe(200);
    expect(adminDevs.body.devices.some((d) => d.staffId === tech1StaffId && d.deviceModel === 'iPhone 16 Pro')).toBe(true);
  });
});

test('预约接钟确认闭环、钟单、收派钟提醒与提成申诉', async ({ step }) => {
  /** 发给这位技师的「待确认接钟」通知正文（同一张预约没读的只更新那一条） */
  const pushedTo = async (staffId: number) =>
    (await ctx.sql<{ body: string }[]>`SELECT body FROM oa_notifications WHERE staff_id = ${staffId} AND ref_type = 'tech_booking_push' ORDER BY id`).map((n) => n.body);
  await step('钟房建单推送技师 → 技师婉拒回传 → 钟房重推 → 技师本人确认回传钟房等待客人到来（他人不可代确认）', async () => {
    // 定在明天营业日的 14:00：「现在 + 2 小时」北京时间晚上 10 点以后跑会落到预约时段（11:00–02:00）外被拒（#581 列车 23:26 撞上）
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const startsAt = new Date(businessDayStart(tomorrow, ctx.config.timezone, 0).getTime() + 14 * 3600_000).toISOString();
    const created = await api<TechBookingRow>(ctx.app, wellnessLeadCookie, 'POST', '/api/tech-bookings', {
      clientKey: randomUUID(),
      bookingType: 'store',
      guestName: '陈先生',
      guestPhone: '13800138000',
      itemId: spaItemId,
      technicianId: tech1Id,
      startsAt,
      note: '重手一点',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.techConfirmStatus).toBe('pending');
    expect(created.body.stage).toBe('accepting');
    // 通知里的「预计」是门店时间的日子和钟点（UTC 的钟点差 8 小时，约在明天也要看得出来）
    const expected = `预计 ${Number(tomorrow.slice(5, 7))}月${Number(tomorrow.slice(8))}日 14:00`;
    expect(await pushedTo(tech1StaffId)).toEqual([expect.stringContaining(expected)]);

    // 技师 2 不能越权确认技师 1 的预约
    const otherTry = await mobileApi(tech2Cookie, 'POST', `/api/tech-mobile/bookings/${created.body.id}/confirm`, { key: DEV_2 }, { clientKey: randomUUID(), expectedVersion: created.body.version });
    expect(otherTry.status).toBe(403);

    // 技师 1 看到待确认预约，先测婉拒
    const bList = await mobileApi<{ bookings: TechMobileBookingItem[] }>(tech1Cookie, 'GET', '/api/tech-mobile/bookings?filter=pending', { key: DEV_NEW });
    expect(bList.status).toBe(200);
    const pendingRow = bList.body.bookings.find((b) => b.id === created.body.id)!;
    expect(pendingRow.techConfirmStatus).toBe('pending');

    const declined = await mobileApi<TechMobileBookingItem>(
      tech1Cookie,
      'POST',
      `/api/tech-mobile/bookings/${created.body.id}/decline`,
      { key: DEV_NEW },
      { clientKey: randomUUID(), expectedVersion: pendingRow.version, reason: '当前钟单预计延后', note: '请钟房协调延后 20 分钟' },
    );
    expect(declined.status, JSON.stringify(declined.body)).toBe(200);
    expect(declined.body.techConfirmStatus).toBe('declined');
    expect(declined.body.techDeclineReason).toContain('当前钟单预计延后');

    // 钟房再次推送确认（带操作编号幂等与版本核对）
    const pushKey = randomUUID();
    const repushed = await api<TechBookingRow>(ctx.app, wellnessLeadCookie, 'POST', `/api/tech-bookings/${created.body.id}/push-tech`, {
      clientKey: pushKey,
      expectedVersion: declined.body.version,
    });
    expect(repushed.status, JSON.stringify(repushed.body)).toBe(200);
    expect(repushed.body.techConfirmStatus).toBe('pending');
    // 同一操作编号重提幂等返回，不重复递增版本
    const repushedDup = await api<TechBookingRow>(ctx.app, wellnessLeadCookie, 'POST', `/api/tech-bookings/${created.body.id}/push-tech`, {
      clientKey: pushKey,
      expectedVersion: declined.body.version,
    });
    expect(repushedDup.status).toBe(200);
    expect(repushedDup.body.version).toBe(repushed.body.version);

    // 技师 1 本人确认接钟 → stage 推进至 ready（待使用，等待客人到来），并回传钟房通知
    const confirmed = await mobileApi<TechMobileBookingItem>(
      tech1Cookie,
      'POST',
      `/api/tech-mobile/bookings/${created.body.id}/confirm`,
      { key: DEV_NEW },
      { clientKey: randomUUID(), expectedVersion: repushed.body.version },
    );
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.techConfirmStatus).toBe('confirmed');
    expect(confirmed.body.stage).toBe('ready');

    // 已确认后重推被拒（不覆盖技师已确认回执）
    const pushAfterConfirm = await api(ctx.app, wellnessLeadCookie, 'POST', `/api/tech-bookings/${created.body.id}/push-tech`, {
      clientKey: randomUUID(),
      expectedVersion: confirmed.body.version,
    });
    expect(pushAfterConfirm.status).toBe(409);

    // 核对钟房（wellnessLead）收到确认回执通知
    const notices = await ctx.sql<{ title: string; link: string }[]>`
      SELECT title, link FROM oa_notifications
      WHERE staff_id = ${wellnessLeadId} AND ref_type = 'tech_booking_confirmed' AND ref_id = ${created.body.id}`;
    expect(notices.length).toBeGreaterThanOrEqual(1);
    expect(notices[0]!.link).toBe(`/crm/tech-bookings?b=${created.body.id}`);

    // 钟房改派技师（tech1 → tech2）：旧回执作废、stage 重置回 accepting，并推送待确认给新技师 tech2
    const reassigned = await api(ctx.app, wellnessLeadCookie, 'POST', `/api/bookings/${created.body.id}/change`, {
      clientKey: randomUUID(),
      action: 'reschedule',
      expectedVersion: confirmed.body.version,
      startsAt,
      technicianId: tech2Id,
    });
    expect(reassigned.status, JSON.stringify(reassigned.body)).toBe(200);
    expect(await pushedTo(tech2StaffId)).toEqual([expect.stringContaining(expected)]);
    const tech2List = await mobileApi<{ bookings: TechMobileBookingItem[] }>(tech2Cookie, 'GET', '/api/tech-mobile/bookings?filter=pending', { key: DEV_2 });
    expect(tech2List.status).toBe(200);
    const reassignedRow = tech2List.body.bookings.find((b) => b.id === created.body.id)!;
    expect(reassignedRow.techConfirmStatus).toBe('pending');
    expect(reassignedRow.stage).toBe('accepting');
  });
  await step('钟房派钟触发收派钟提醒，结账后技师可查真实钟单与提成明细并提交申诉、后台复核', async () => {
    // 上牌 → 发手牌 → 派钟 → 结账
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech1Id}/state`, { action: 'sign_in' })).status).toBe(200);
    const checkin = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'T001', zone: 'female' }],
    });
    expect(checkin.status, JSON.stringify(checkin.body)).toBe(201);
    const visitId = checkin.body.visits[0].id as number;

    const disp = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId,
      itemId: spaItemId,
      technicianId: tech1Id,
      callType: 'designated',
      quantity: 1,
      startNow: true,
      expectedTotal: 39800,
    });
    expect(disp.status, JSON.stringify(disp.body)).toBe(200);

    // 查本人钟单与收派钟提醒
    const sess = await mobileApi<{ sessions: { itemName: string; callType: string }[] }>(tech1Cookie, 'GET', `/api/tech-mobile/sessions?date=${today}`, { key: DEV_NEW });
    expect(sess.status, JSON.stringify(sess.body)).toBe(200);
    expect(sess.body.sessions.some((s) => s.itemName === '泰式舒压' && s.callType === 'designated')).toBe(true);

    const rem = await mobileApi<{ items: { kind: string; summary: string }[] }>(tech1Cookie, 'GET', '/api/tech-mobile/reminders', { key: DEV_NEW });
    expect(rem.status).toBe(200);
    expect(rem.body.items.some((r) => r.kind === 'dispatch' && r.summary.includes('泰式舒压'))).toBe(true);

    // 结账后查提成明细（40% of 39800 = 15920 + 点钟奖 2000 = 17920 分）
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
    const co = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: preview.totalAmount,
      payments: [{ method: 'cash', amount: preview.totalAmount }],
    });
    expect(co.status, JSON.stringify(co.body)).toBe(200);

    const comm = await mobileApi<TechMobileCommissionView>(tech1Cookie, 'GET', '/api/tech-mobile/commission?period=today', { key: DEV_NEW });
    expect(comm.status, JSON.stringify(comm.body)).toBe(200);
    expect(comm.body.settledCents).toBe(17920);
    expect(comm.body.lines.length).toBe(1);
    const lineId = comm.body.lines[0]!.lineId;

    // 提交提成申诉 + 后台复核
    const dispute = await mobileApi<TechMobileDisputeRow>(
      tech1Cookie,
      'POST',
      '/api/tech-mobile/disputes',
      { key: DEV_NEW },
      { clientKey: randomUUID(), billLineId: lineId, note: '请核实该单点钟奖励是否计入' },
    );
    expect(dispute.status, JSON.stringify(dispute.body)).toBe(200);
    expect(dispute.body.status).toBe('open');

    const resolved = await api<TechMobileDisputeRow>(ctx.app, wellnessLeadCookie, 'POST', `/api/admin/tech-mobile/disputes/${dispute.body.id}/resolve`, {
      status: 'resolved',
      resolveNote: '已核对账单，点钟奖 20 元已计入总提成',
    });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect(resolved.body.status).toBe('resolved');

    // 关闭「允许查看提成」开关后，技师端查询提成被拒 403，且预约列表与首页不泄露预计提成金额
    expect((await api(ctx.app, wellnessLeadCookie, 'PUT', '/api/admin/tech-mobile/settings', { showCommission: false })).status).toBe(200);
    expect((await mobileApi(tech1Cookie, 'GET', '/api/tech-mobile/commission?period=today', { key: DEV_NEW })).status).toBe(403);
    const hiddenBookings = await mobileApi<{ bookings: TechMobileBookingItem[] }>(tech2Cookie, 'GET', '/api/tech-mobile/bookings?filter=all', { key: DEV_2 });
    expect(hiddenBookings.status).toBe(200);
    expect(hiddenBookings.body.bookings.length).toBeGreaterThan(0);
    for (const item of hiddenBookings.body.bookings) expect(item.estimatedCommissionCents).toBeNull();
    const hiddenHome = await mobileApi<TechMobileDashboard>(tech2Cookie, 'GET', '/api/tech-mobile/home', { key: DEV_2 });
    expect(hiddenHome.status).toBe(200);
    if (hiddenHome.body.pendingBookingPreview) expect(hiddenHome.body.pendingBookingPreview.estimatedCommissionCents).toBeNull();
  });
});

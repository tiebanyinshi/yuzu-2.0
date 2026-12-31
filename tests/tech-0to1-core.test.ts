// 技师板块 0→1 核心断点治理第一批（店主 2026-12-22 拍板：断点 1 / 断点 2 / 断点 5，迁移 1072–1073）集成测试：
//   1. 断点 1（方案 A）：保健部负责人（wellness.lead）与总经办（gmo）默认具备 technician.manage（新建技师、班次、排班、批假），保健部员工（wellness.staff）仍 403；
//   2. 断点 2（排班镜像 OA + 休假与离职双向同步）：
//      · 技师班次/排班/调班及绑定员工账号（双入口）自动镜像到 oa_shifts 与 oa_schedules（published），已打卡班次不被删除；
//      · 技师端批假/销假双向同步写入/清除 oa_attendance_covers（tech_leave_id）并纳入 OA 考勤月报；
//      · 放宽 technician_leaves_range_check 至 366 天支撑 WCP 产假等长假（人工申请 >31 天仍拒绝）；
//      · OA 办理员工离职联动停用技师并清 staff_id / group_id / leader_id，在钟技师拒绝离职；
//   3. 断点 5（废除清空旧座位屏，只保留新双 APK + 缺口补齐 + P0-06 + P0-07）：
//      · 旧 seat_orders 表已删除、旧 /api/room-terminal/seat 与 /api/seat-screen/preview 返回 404；
//      · 双 APK 轮询刷新 room_terminals.last_seen_at；offAfter 技师从墙面隐藏并拒绝下单；模式分类校验 ITEM_MODE_MISMATCH；
//      · 休息按摩单手牌防重 SEAT_ORDER_PENDING；钟房 2 分钟撤销 /api/seat-orders/:id/cancel 直连 guest_massage_orders；
//      · P0-06：在钟技师排下一钟不触发手机端接单倒计时/误倒牌，且起钟超时扫检对在钟技师豁免；
//      · P0-07：designatedIdleOnly 开启下包房按摩待排房单带 guestMassageOrderId 经 arrange-batch 对在钟技师排下一钟成功并同事务标 arranged，已取消单拒排。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { shiftDate } from '../src/shared/labels';
import type { GuestMassageOrderView, GuestMassageUnlockView, GuestMassageView, SeatOrderList } from '../src/shared/guest-massage';
import type { AttendanceMonth } from '../src/shared/oa';
import type { TechLeave, TechnicianAdminView } from '../src/shared/technician-admin';
import { sweepMobileDispatchTimeouts } from '../src/server/modules/clockroom-mobile-timeout';
import { createStaff } from '../src/server/modules/staff';
import { syncTechnicianLeave } from '../src/server/modules/technician-staff-leave';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';
import { allowAllRoomMatrix, importSpaces } from './room-kit';
import { pairTv } from './guest-massage-pair';

let ctx: TestContext;
let today = '';
let wellnessLeadCookie = '';
let gmoCookie = '';
let wellnessStaffCookie = '';
let kangmeiCookie = '';
let waiterId = 0;
let techStaffA = 0;
let techStaffB = 0;
let techStaffC = 0;
let spaItemId = 0;
let footItemId = 0;
let termRoom = '';
let termLounge = '';
const spaceId: Record<string, number> = {};
let tagSeq = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L1,L,L101,客房,2,合成客房 L101,,合成客房 L101,',
  'L2,L,L105,休息大厅,1,合成床位 L105,,合成床位 L105,',
  'L3,S,S301,SPA,2,合成 SPA 房 S301,,合成 S301,',
  'L3,S,S302,SPA,2,合成 SPA 房 S302,,合成 S302,',
  'L3,S,S303,SPA,2,合成 SPA 房 S303,,合成 S303,',
].join('\r\n');

const enterGuest = async () => {
  const v = await checkinTag(ctx, seqTag('C', ++tagSeq), { zone: 'female' });
  const { tagCode } = v;
  const uid = `COREUID${String(tagSeq).padStart(4, '0')}`;
  await ctx.sql`UPDATE hand_tags SET card_uid = ${uid} WHERE code = ${tagCode}`;
  return { visitId: v.id, tagCode, uid };
};

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'C', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);

  // 项目：SPA（包房按摩）+ 足浴（休息按摩）
  spaItemId = await addItem(ctx, {
    name: '芳香静愈SPA',
    category: 'SPA',
    durationMinutes: 90,
    technicianRequired: true,
    price: 59800,
  });

  footItemId = await addItem(ctx, {
    name: '草本足浴',
    category: '足浴',
    durationMinutes: 60,
    technicianRequired: true,
    price: 26800,
  });

  // 账号：保健部负责人、总经办、保健部员工、康美安排岗、服务顾问（绑权限卡）与三名技师员工号
  await createStaff(ctx.sql, { username: 'wl_lead', displayName: '保健主管', role: 'duty_manager', position: 'wellness.lead', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'gmo_01', displayName: '总经办陈', role: 'store_manager', position: 'gmo', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'wl_staff', displayName: '保健员工', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'km_arr01', displayName: '康美主管', role: 'duty_manager', position: 'kangmei.lead', password: PASSWORD, mustChangePassword: false });
  waiterId = await createStaff(ctx.sql, { username: 'gm_waiter', displayName: '服务员李', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  techStaffA = await createStaff(ctx.sql, { username: 'tech_oa_a', displayName: '技师甲', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  techStaffB = await createStaff(ctx.sql, { username: 'tech_oa_b', displayName: '技师乙', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  techStaffC = await createStaff(ctx.sql, { username: 'tech_oa_c', displayName: '技师丙', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });

  wellnessLeadCookie = await login(ctx.app, 'wl_lead');
  gmoCookie = await login(ctx.app, 'gmo_01');
  wellnessStaffCookie = await login(ctx.app, 'wl_staff');
  kangmeiCookie = await login(ctx.app, 'km_arr01');

  // 终端账号（电视背后的经办人）+ 电视领号、后台绑客房 L101（包房按摩）与休息大厅 L105（休息按摩）（店主 2026-12-23 起电视不登录）
  await createStaff(ctx.sql, { username: 'rt_core01', displayName: '对客双APK终端', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
  termRoom = await pairTv(ctx.app, ctx.owner, 'room', spaceId.L101!);
  termLounge = await pairTv(ctx.app, ctx.owner, 'lounge', spaceId.L105!);

  today = ((await api(ctx.app, ctx.owner, 'GET', '/api/technician-admin')).body as TechnicianAdminView).businessDate;
  await allowAllRoomMatrix(ctx);
}, 90_000);

afterAll(async () => ctx?.close());

test('断点 1（方案 A）：保健部负责人与总经办默认拥有 technician.manage，保健部员工仍 403', async ({ step }) => {
  let techId = 0;
  let shiftId = 0;
  let leaveId = 0;

  await step('总经办与保健部负责人可读且 canManage = true；保健部员工新建技师与班次均被 403 拦截', async () => {
    const gmoView = await api<TechnicianAdminView>(ctx.app, gmoCookie, 'GET', '/api/technician-admin');
    expect(gmoView.status, JSON.stringify(gmoView.body)).toBe(200);
    expect(gmoView.body.canManage).toBe(true);

    const leadView = await api<TechnicianAdminView>(ctx.app, wellnessLeadCookie, 'GET', '/api/technician-admin');
    expect(leadView.status, JSON.stringify(leadView.body)).toBe(200);
    expect(leadView.body.canManage).toBe(true);

    expect((await api(ctx.app, wellnessStaffCookie, 'POST', '/api/admin/technicians', { techNo: '601', name: '越权技师', gender: 'female', grade: 'professional' })).status).toBe(403);
    expect((await api(ctx.app, wellnessStaffCookie, 'POST', '/api/technician-admin/shifts', { name: '越权班', startMinute: 600, endMinute: 1080 })).status).toBe(403);
  });

  await step('保健部负责人完整打通建技师 → 建班次 → 排班 → 批假，无须老板手工加权', async () => {
    const tRes = await api(ctx.app, wellnessLeadCookie, 'POST', '/api/admin/technicians', { techNo: '602', name: '保健首单', gender: 'female', grade: 'professional', kind: '足浴' });
    expect(tRes.status, JSON.stringify(tRes.body)).toBe(200);
    techId = tRes.body.technicians.find((t: { techNo: string }) => t.techNo === '602').id;

    const shRes = await api(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/shifts', { name: '保健早班', startMinute: 600, endMinute: 1080 });
    expect(shRes.status, JSON.stringify(shRes.body)).toBe(200);
    shiftId = shRes.body.shifts.find((s: { name: string }) => s.name === '保健早班').id;

    const tomorrow = shiftDate(today, 1);
    const planRes = await api(ctx.app, wellnessLeadCookie, 'PUT', `/api/technician-admin/schedule?from=${today}&days=7`, {
      cells: [{ technicianId: techId, date: tomorrow, shiftId, rest: false }],
    });
    expect(planRes.status, JSON.stringify(planRes.body)).toBe(200);

    const applyRes = await api<TechLeave>(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/leaves', {
      clientKey: randomUUID(),
      technicianId: techId,
      fromDate: shiftDate(today, 2),
      toDate: shiftDate(today, 2),
      leaveType: 'personal',
      reason: '保健主管代请假',
    });
    expect(applyRes.status, JSON.stringify(applyRes.body)).toBe(200);
    leaveId = applyRes.body.id;

    expect((await api(ctx.app, wellnessStaffCookie, 'POST', `/api/technician-admin/leaves/${leaveId}/decide`, { action: 'approve', note: '' })).status).toBe(403);
    const decRes = await api<TechLeave>(ctx.app, wellnessLeadCookie, 'POST', `/api/technician-admin/leaves/${leaveId}/decide`, { action: 'approve', note: '同意' });
    expect(decRes.status, JSON.stringify(decRes.body)).toBe(200);
    expect(decRes.body.status).toBe('approved');
  });
});

test('断点 2：技师排班自动镜像 OA、休假双向进考勤月报、长假放宽至 366 天与 OA 离职联动停用技师', async ({ step }) => {
  let techAId = 0;
  let techBId = 0;
  let shiftDayId = 0;
  let shiftNightId = 0;
  const d1 = shiftDate(today, 1);
  const d2 = shiftDate(today, 2);
  const d3 = shiftDate(today, 3);

  await step('建技师班次并先排班再绑定员工账号（双入口）：自动镜像生成 oa_shifts 与 published 态 oa_schedules', async () => {
    const tA = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '701', name: '技师甲', gender: 'female', grade: 'professional', kind: 'SPA', allItems: true });
    const tB = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '702', name: '技师乙', gender: 'female', grade: 'professional', kind: '足浴', allItems: true });
    techAId = tA.body.technicians.find((t: { techNo: string }) => t.techNo === '701').id;
    techBId = tB.body.technicians.find((t: { techNo: string }) => t.techNo === '702').id;

    const sDay = await api(ctx.app, ctx.owner, 'POST', '/api/technician-admin/shifts', { name: '镜像白班', startMinute: 660, endMinute: 1140 });
    expect(sDay.status, JSON.stringify(sDay.body)).toBe(200);
    shiftDayId = sDay.body.shifts.find((s: { name: string }) => s.name === '镜像白班').id;

    const sNight = await api(ctx.app, ctx.owner, 'POST', '/api/technician-admin/shifts', { name: '镜像晚班', startMinute: 1140, endMinute: 120 });
    expect(sNight.status, JSON.stringify(sNight.body)).toBe(200);
    shiftNightId = sNight.body.shifts.find((s: { name: string }) => s.name === '镜像晚班').id;

    // 先排班，再分别从名册入口与技师手机端入口绑定员工账号
    const plan0 = await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/schedule?from=${today}&days=7`, {
      cells: [
        { technicianId: techAId, date: d1, shiftId: shiftDayId, rest: false },
        { technicianId: techBId, date: d1, shiftId: shiftDayId, rest: false },
      ],
    });
    expect(plan0.status, JSON.stringify(plan0.body)).toBe(200);

    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/technicians/${techAId}/staff`, { staffId: techStaffA })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${techBId}`, { staffId: techStaffB })).status).toBe(200);

    const [shRow] = await ctx.sql<{ oaShiftId: number | null }[]>`SELECT oa_shift_id FROM technician_shifts WHERE id = ${shiftDayId}`;
    expect(shRow?.oaShiftId).toBeTruthy();
    const oaDayShiftId = Number(shRow!.oaShiftId);

    const [oaSh] = await ctx.sql<{ name: string; startMinute: number; endMinute: number }[]>`SELECT name, start_minute, end_minute FROM oa_shifts WHERE id = ${oaDayShiftId}`;
    expect(oaSh).toMatchObject({ name: '技师·镜像白班', startMinute: 660, endMinute: 1140 });

    const oaScheds = await ctx.sql<{ staffId: number; shiftId: number; status: string }[]>`
      SELECT staff_id::int AS staff_id, shift_id::int AS shift_id, status FROM oa_schedules
      WHERE staff_id IN (${techStaffA}, ${techStaffB}) AND work_date = ${d1} ORDER BY staff_id`;
    expect(oaScheds).toEqual([
      { staffId: techStaffA, shiftId: oaDayShiftId, status: 'published' },
      { staffId: techStaffB, shiftId: oaDayShiftId, status: 'published' },
    ]);

    // 改班次时间同步更新 oa_shifts；临时调班同步改 oa_schedules；改排休清空 OA 当日未打卡排班
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/shifts/${shiftDayId}`, { name: '镜像白班改', startMinute: 690, endMinute: 1170, active: true })).status).toBe(200);
    const [oaShUpdated] = await ctx.sql<{ name: string; startMinute: number }[]>`SELECT name, start_minute FROM oa_shifts WHERE id = ${oaDayShiftId}`;
    expect(oaShUpdated).toEqual({ name: '技师·镜像白班改', startMinute: 690 });

    const adj = await api(ctx.app, ctx.owner, 'POST', `/api/technician-admin/schedule/adjust?from=${today}&days=7`, {
      technicianId: techAId,
      date: d1,
      shiftId: shiftNightId,
      rest: false,
      reason: '临时改晚班',
    });
    expect(adj.status, JSON.stringify(adj.body)).toBe(200);
    const [nightMap] = await ctx.sql<{ oaShiftId: number }[]>`SELECT oa_shift_id::int AS oa_shift_id FROM technician_shifts WHERE id = ${shiftNightId}`;
    const [afterAdj] = await ctx.sql<{ shiftId: number }[]>`SELECT shift_id::int AS shift_id FROM oa_schedules WHERE staff_id = ${techStaffA} AND work_date = ${d1}`;
    expect(afterAdj?.shiftId).toBe(nightMap!.oaShiftId);

    const adjRest = await api(ctx.app, ctx.owner, 'POST', `/api/technician-admin/schedule/adjust?from=${today}&days=7`, {
      technicianId: techAId,
      date: d1,
      shiftId: null,
      rest: true,
      reason: '临时调休',
    });
    expect(adjRest.status, JSON.stringify(adjRest.body)).toBe(200);
    const afterRest = await ctx.sql`SELECT id FROM oa_schedules WHERE staff_id = ${techStaffA} AND work_date = ${d1}`;
    expect(afterRest).toHaveLength(0);
  });

  await step('技师管理批假双向写入 oa_attendance_covers 并计入 OA 考勤月报；销假同步移除覆盖', async () => {
    const leaveApp = await api<TechLeave>(ctx.app, ctx.owner, 'POST', '/api/technician-admin/leaves', {
      clientKey: randomUUID(),
      technicianId: techAId,
      fromDate: d2,
      toDate: d3,
      leaveType: 'personal',
      reason: '家事请假两天',
    });
    expect(leaveApp.status, JSON.stringify(leaveApp.body)).toBe(200);
    const leaveId = leaveApp.body.id;

    const approved = await api<TechLeave>(ctx.app, ctx.owner, 'POST', `/api/technician-admin/leaves/${leaveId}/decide`, { action: 'approve', note: '准假' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);

    const covers = await ctx.sql<{ workDate: string; approvalId: number | null; techLeaveId: number | null; halves: number }[]>`
      SELECT work_date::text AS work_date, approval_id, tech_leave_id::int AS tech_leave_id, halves
      FROM oa_attendance_covers WHERE tech_leave_id = ${leaveId} ORDER BY work_date`;
    expect(covers).toEqual([
      { workDate: d2, approvalId: null, techLeaveId: leaveId, halves: 2 },
      { workDate: d3, approvalId: null, techLeaveId: leaveId, halves: 2 },
    ]);

    const monthRes = await api<AttendanceMonth>(ctx.app, ctx.owner, 'GET', `/api/oa/attendance/monthly?month=${d2.slice(0, 7)}`);
    expect(monthRes.status, JSON.stringify(monthRes.body)).toBe(200);
    const rowA = monthRes.body.rows.find((r) => r.staffId === techStaffA);
    expect(rowA).toBeTruthy();
    expect(rowA!.leaveHalves).toBeGreaterThanOrEqual(2);

    const cancelled = await api<TechLeave>(ctx.app, ctx.owner, 'POST', `/api/technician-admin/leaves/${leaveId}/cancel`, { reason: '提前返岗' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const coversAfter = await ctx.sql`SELECT id FROM oa_attendance_covers WHERE tech_leave_id = ${leaveId}`;
    expect(coversAfter).toHaveLength(0);
  });

  await step('放宽 technician_leaves_range_check 至 366 天：WCP 120 天长假可同步落库，人工申请 >31 天仍拒', async () => {
    const manualLong = await api(ctx.app, ctx.owner, 'POST', '/api/technician-admin/leaves', {
      clientKey: randomUUID(),
      technicianId: techBId,
      fromDate: shiftDate(today, 10),
      toDate: shiftDate(today, 60),
      leaveType: 'personal',
      reason: '人工超期请假',
    });
    expect(manualLong.status).toBe(400);

    const [lt] = await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM oa_leave_types WHERE active ORDER BY id LIMIT 1`;
    expect(lt?.id).toBeTruthy();
    const start120 = shiftDate(today, 20);
    const end120 = shiftDate(today, 140);
    await ctx.sql.begin(async (tx) => {
      await syncTechnicianLeave(
        tx,
        {
          id: 990001,
          applicantId: techStaffB,
          title: '产假申请',
          form: { leaveTypeId: lt!.id, start: { date: start120, half: 'am' }, end: { date: end120, half: 'pm' }, days: 121 },
        },
        { timeZone: ctx.config.timezone, at: new Date(), actorId: 1 },
      );
    });
    const [synced] = await ctx.sql<{ fromDate: string; toDate: string }[]>`
      SELECT from_date::text AS from_date, to_date::text AS to_date FROM technician_leaves
      WHERE technician_id = ${techBId} AND from_date = ${start120} AND to_date = ${end120}`;
    expect(synced).toEqual({ fromDate: start120, toDate: end120 });
  });

  await step('OA 离职联动停用技师：在钟拒办离职；下钟后离职自动停用、下牌并清 staff_id / group_id / leader_id', async () => {
    // 把 701 设为组长并上牌派一单在钟
    const grpRes = await api<TechnicianAdminView>(ctx.app, ctx.owner, 'POST', '/api/technician-admin/groups', {
      name: '离职联动组',
      leaderId: techAId,
      memberIds: [techAId, techBId],
    });
    expect(grpRes.status, JSON.stringify(grpRes.body)).toBe(200);
    const groupId = grpRes.body.groups.find((g) => g.name === '离职联动组')!.id;

    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techAId}/state`, { action: 'sign_in' })).status).toBe(200);
    const guest = await enterGuest();
    const disp = await api(ctx.app, ctx.owner, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: guest.visitId,
      itemId: spaItemId,
      quantity: 1,
      technicianId: techAId,
      callType: 'designated',
      spaceId: spaceId.S301,
      expectedTotal: 59800,
      startNow: true,
    });
    expect(disp.status, JSON.stringify(disp.body)).toBe(200);
    const sessId = (disp.body.sessions as { id: number; visitId: number }[]).find((s) => s.visitId === guest.visitId)!.id;

    const [prof0] = await ctx.sql<{ version: number }[]>`SELECT coalesce(version, 0)::int AS version FROM staff_profiles WHERE staff_id = ${techStaffA}`;
    const ver0 = prof0?.version ?? 0;

    // 在钟期间办 OA 离职被拒
    const busyLeave = await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${techStaffA}/leave`, { leaveDate: today, version: ver0 });
    expect(busyLeave.status, JSON.stringify(busyLeave.body)).toBe(409);
    expect(busyLeave.body.error.code).toBe('TECHNICIAN_BUSY');

    // 下钟后办理 OA 离职成功，联动停用技师并清关联与组长
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/clockroom/sessions/${sessId}/finish`)).status).toBe(200);
    const okLeave = await api(ctx.app, ctx.owner, 'POST', `/api/oa/employees/${techStaffA}/leave`, { leaveDate: today, version: ver0 });
    expect(okLeave.status, JSON.stringify(okLeave.body)).toBe(200);

    const [tAfter] = await ctx.sql<{ active: boolean; staffId: number | null; groupId: number | null }[]>`
      SELECT active, staff_id, group_id::int AS group_id FROM technicians WHERE id = ${techAId}`;
    expect(tAfter).toEqual({ active: false, staffId: null, groupId });

    const [gAfter] = await ctx.sql<{ leaderId: number | null }[]>`SELECT leader_id FROM technician_groups WHERE id = ${groupId}`;
    expect(gAfter?.leaderId).toBeNull();

    const [stAfter] = await ctx.sql<{ state: string }[]>`
      SELECT state FROM technician_status WHERE technician_id = ${techAId} AND business_date = ${today}`;
    expect(stAfter?.state).toBe('off');
  });
});

test('断点 5：废除清空旧座位屏 + 双 APK 补齐 + 钟房 2 分钟撤销迁移 + P0-06 与 P0-07 联动修复', async ({ step }) => {
  const CARD_UID = 'COREAUTH001';
  let techCId = 0;

  await step('旧 seat_orders 表已删、旧座位屏路由 404，双 APK 轮询更新 last_seen_at', async () => {
    const [reg] = await ctx.sql<{ tbl: string | null }[]>`SELECT to_regclass('public.seat_orders')::text AS tbl`;
    expect(reg?.tbl).toBeNull();

    const cols = await ctx.sql<{ columnName: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'guest_massage_orders'`;
    const colNames = cols.map((c) => c.columnName);
    expect(colNames).toContain('queued');
    expect(colNames).not.toContain('seat_order_id');

    expect((await api(ctx.app, termLounge, 'GET', '/api/room-terminal/seat')).status).toBe(404);
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/seat-screen/preview')).status).toBe(404);

    // 清零 last_seen_at 后请求双 APK 目录，核验心跳回写
    await ctx.sql`UPDATE room_terminals SET last_seen_at = NULL WHERE space_id = ${spaceId.L105!}`;
    const viewRes = await api<GuestMassageView>(ctx.app, termLounge, 'GET', '/api/room-terminal/guest-massage?mode=lounge');
    expect(viewRes.status, JSON.stringify(viewRes.body)).toBe(200);
    const [termRow] = await ctx.sql<{ lastSeenAt: Date | null }[]>`SELECT last_seen_at FROM room_terminals WHERE space_id = ${spaceId.L105!} AND active`;
    expect(termRow?.lastSeenAt).toBeTruthy();
  });

  await step('模式分类越界 ITEM_MODE_MISMATCH + offAfter 技师隐藏并拒单 + 休息按摩单手牌防重与 2 分钟撤销', async () => {
    // 绑权限卡 + 建技师丙（关联 techStaffC、会 SPA 与足浴）并上牌
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/guest-massage/admin/cards', { staffId: waiterId, cardUid: CARD_UID, label: '核心测试解锁卡' })).status).toBe(200);
    techCId = await addTechnician(ctx, { techNo: '703', name: '技师丙', gender: 'female', grade: 'professional', kind: 'SPA', extraKinds: ['足浴'] });
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/technicians/${techCId}/staff`, { staffId: techStaffC })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${techCId}/state`, { action: 'sign_in' })).status).toBe(200);

    const g1 = await enterGuest();
    // 1) 在 mode = 'lounge' 提交 SPA 项目被 ITEM_MODE_MISMATCH 拦截
    const ulBad = (await api<GuestMassageUnlockView>(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/unlock', { cardUid: CARD_UID })).body;
    const badMode = await api(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/orders', {
      clientKey: randomUUID(),
      mode: 'lounge',
      unlockToken: ulBad.unlockToken,
      cardUid: g1.uid,
      technicianId: techCId,
      itemId: spaItemId,
      expectedTotal: 59800,
    });
    expect(badMode.status, JSON.stringify(badMode.body)).toBe(422);
    expect(badMode.body.error.code).toBe('ITEM_MODE_MISMATCH');

    // 2) 标 off_after_session = true：墙面隐藏该技师且直接下单返回 409 SEAT_TECH_OFF
    await ctx.sql`UPDATE technician_status SET off_after_session = true WHERE technician_id = ${techCId} AND business_date = ${today}`;
    const vOff = (await api<GuestMassageView>(ctx.app, termLounge, 'GET', '/api/room-terminal/guest-massage?mode=lounge')).body;
    expect(vOff.techs.some((t) => t.id === techCId)).toBe(false);
    const offOrder = await api(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/orders', {
      clientKey: randomUUID(),
      mode: 'lounge',
      unlockToken: ulBad.unlockToken,
      cardUid: g1.uid,
      technicianId: techCId,
      itemId: footItemId,
      expectedTotal: 26800,
    });
    expect(offOrder.status, JSON.stringify(offOrder.body)).toBe(409);
    expect(offOrder.body.error.code).toBe('SEAT_TECH_OFF');
    await ctx.sql`UPDATE technician_status SET off_after_session = false WHERE technician_id = ${techCId} AND business_date = ${today}`;

    // 3) 休息按摩直连下单成功 + 同手牌未上钟再下单被 SEAT_ORDER_PENDING 拦截
    const placed = await api<GuestMassageOrderView>(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/orders', {
      clientKey: randomUUID(),
      mode: 'lounge',
      unlockToken: ulBad.unlockToken,
      cardUid: g1.uid,
      technicianId: techCId,
      itemId: footItemId,
      expectedTotal: 26800,
    });
    expect(placed.status, JSON.stringify(placed.body)).toBe(200);
    expect(placed.body.status).toBe('dispatched');
    expect(placed.body.queued).toBe(false);

    const ulDup = (await api<GuestMassageUnlockView>(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/unlock', { cardUid: CARD_UID })).body;
    const dupOrder = await api(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/orders', {
      clientKey: randomUUID(),
      mode: 'lounge',
      unlockToken: ulDup.unlockToken,
      cardUid: g1.uid,
      technicianId: techCId,
      itemId: footItemId,
      expectedTotal: 26800,
    });
    expect(dupOrder.status, JSON.stringify(dupOrder.body)).toBe(409);
    expect(dupOrder.body.error.code).toBe('SEAT_ORDER_PENDING');

    // 4) 钟房 2 分钟快速撤销接口已完全切到 guest_massage_orders
    const listRes = await api<SeatOrderList>(ctx.app, ctx.clerk, 'GET', '/api/seat-orders');
    expect(listRes.status, JSON.stringify(listRes.body)).toBe(200);
    expect(listRes.body.orders.some((o) => o.id === placed.body.id && o.status === 'placed')).toBe(true);

    const cancelRes = await api(ctx.app, ctx.clerk, 'POST', `/api/seat-orders/${placed.body.id}/cancel`, { reason: '客人点错项目' });
    expect(cancelRes.status, JSON.stringify(cancelRes.body)).toBe(200);
    const [gmoAfter] = await ctx.sql<{ status: string; cancelReason: string; sessionId: number | null }[]>`
      SELECT status, cancel_reason, session_id::int AS session_id FROM guest_massage_orders WHERE id = ${placed.body.id}`;
    expect(gmoAfter).toMatchObject({ status: 'cancelled', cancelReason: '客人点错项目' });
    const [sessAfter] = await ctx.sql<{ status: string }[]>`SELECT status FROM technician_sessions WHERE id = ${gmoAfter!.sessionId!}`;
    expect(sessAfter?.status).toBe('cancelled');
  });

  await step('P0-06（排下一钟不倒牌且豁免起钟超时）+ P0-07（包房按摩带 guestMassageOrderId 原子排房并放行 designatedIdleOnly）', async () => {
    // 开启技师手机端接单倒计时 + 开启房态中心「点钟仅限空闲」
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { enabled: true, dispatchAcceptEnabled: true })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { designatedIdleOnly: true })).status).toBe(200);

    // 技师丙在 S301 上第一钟（serving）
    const gServing = await enterGuest();
    const d0 = await api(ctx.app, ctx.owner, 'POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId: gServing.visitId,
      itemId: spaItemId,
      quantity: 1,
      technicianId: techCId,
      callType: 'designated',
      spaceId: spaceId.S301,
      expectedTotal: 59800,
      startNow: true,
    });
    expect(d0.status, JSON.stringify(d0.body)).toBe(200);

    // P0-06：客人 2 在休息按摩给正在上钟的技师丙排下一钟 → queued = true，且不挂 mobile_dispatch_status='pending'
    const gQueue = await enterGuest();
    const ulQ = (await api<GuestMassageUnlockView>(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/unlock', { cardUid: CARD_UID })).body;
    const queuedOrder = await api<GuestMassageOrderView>(ctx.app, termLounge, 'POST', '/api/room-terminal/guest-massage/orders', {
      clientKey: randomUUID(),
      mode: 'lounge',
      unlockToken: ulQ.unlockToken,
      cardUid: gQueue.uid,
      technicianId: techCId,
      itemId: footItemId,
      expectedTotal: 26800,
    });
    expect(queuedOrder.status, JSON.stringify(queuedOrder.body)).toBe(200);
    expect(queuedOrder.body.queued).toBe(true);
    const [qOrderRow] = await ctx.sql<{ sessionId: number }[]>`SELECT session_id::int AS session_id FROM guest_massage_orders WHERE id = ${queuedOrder.body.id}`;
    const queuedSessionId = qOrderRow!.sessionId;

    const [qSess0] = await ctx.sql<{ mobileDispatchStatus: string | null }[]>`
      SELECT mobile_dispatch_status FROM technician_sessions WHERE id = ${queuedSessionId}`;
    expect(qSess0?.mobileDispatchStatus).toBeNull();

    // 把排队的钟创建时间回拨 20 分钟并跑超时扫检：在钟技师豁免，不报起钟超时也不倒牌
    await ctx.sql`UPDATE technician_sessions SET created_at = now() - interval '20 minutes' WHERE id = ${queuedSessionId}`;
    await sweepMobileDispatchTimeouts(ctx, new Date(Date.now() + 25 * 60_000));
    const [qSess1] = await ctx.sql<{ status: string; mobileStartOverdueAt: Date | null; mobileExpiredAt: Date | null }[]>`
      SELECT status, mobile_start_overdue_at, mobile_expired_at FROM technician_sessions WHERE id = ${queuedSessionId}`;
    expect(qSess1).toEqual({ status: 'waiting', mobileStartOverdueAt: null, mobileExpiredAt: null });

    // P0-07：客人 3 在包房按摩 APK 选正在上钟的技师丙下单 → 康美带 guestMassageOrderId 调 arrange-batch 突破 designatedIdleOnly 并同事务标 arranged
    const gRoom = await enterGuest();
    const ulR = (await api<GuestMassageUnlockView>(ctx.app, termRoom, 'POST', '/api/room-terminal/guest-massage/unlock', { cardUid: CARD_UID })).body;
    const roomOrder = await api<GuestMassageOrderView>(ctx.app, termRoom, 'POST', '/api/room-terminal/guest-massage/orders', {
      clientKey: randomUUID(),
      mode: 'room',
      unlockToken: ulR.unlockToken,
      cardUid: gRoom.uid,
      technicianId: techCId,
      itemId: spaItemId,
      expectedTotal: 59800,
    });
    expect(roomOrder.status, JSON.stringify(roomOrder.body)).toBe(200);
    expect(roomOrder.body.status).toBe('pending');

    const batchOk = await api(ctx.app, kangmeiCookie, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      start: 'later',
      rows: [
        {
          tagCode: gRoom.tagCode,
          spaceId: spaceId.S302,
          itemId: spaItemId,
          quantity: 1,
          technicianId: techCId,
          callType: 'designated',
          guestMassageOrderId: roomOrder.body.id,
          expectedTotal: 59800,
        },
      ],
    });
    expect(batchOk.status, JSON.stringify(batchOk.body)).toBe(200);

    const [roomOrderAfter] = await ctx.sql<{ status: string; arrangedSpaceId: number | null }[]>`
      SELECT status, arranged_space_id::int AS arranged_space_id FROM guest_massage_orders WHERE id = ${roomOrder.body.id}`;
    expect(roomOrderAfter).toEqual({ status: 'arranged', arrangedSpaceId: spaceId.S302 });

    // 已取消的包房按摩单再带 guestMassageOrderId 调 arrange-batch 须整批拒排并回滚
    const gCancelled = await enterGuest();
    const ulC = (await api<GuestMassageUnlockView>(ctx.app, termRoom, 'POST', '/api/room-terminal/guest-massage/unlock', { cardUid: CARD_UID })).body;
    const cancelledOrder = await api<GuestMassageOrderView>(ctx.app, termRoom, 'POST', '/api/room-terminal/guest-massage/orders', {
      clientKey: randomUUID(),
      mode: 'room',
      unlockToken: ulC.unlockToken,
      cardUid: gCancelled.uid,
      technicianId: techCId,
      itemId: spaItemId,
      expectedTotal: 59800,
    });
    expect(cancelledOrder.status, JSON.stringify(cancelledOrder.body)).toBe(200);
    expect((await api(ctx.app, kangmeiCookie, 'POST', `/api/guest-massage/orders/${cancelledOrder.body.id}/cancel`, { reason: '客人改主意' })).status).toBe(200);

    const batchClosed = await api(ctx.app, kangmeiCookie, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      start: 'later',
      rows: [
        {
          tagCode: gCancelled.tagCode,
          spaceId: spaceId.S303,
          itemId: spaItemId,
          quantity: 1,
          technicianId: techCId,
          callType: 'designated',
          guestMassageOrderId: cancelledOrder.body.id,
          expectedTotal: 59800,
        },
      ],
    });
    expect(batchClosed.status, JSON.stringify(batchClosed.body)).toBe(409);
    expect(batchClosed.body.error.code).toBe('ORDER_NOT_PENDING');
    const linesCancelled = await ctx.sql`SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${gCancelled.visitId} AND l.status = 'active'`;
    expect(linesCancelled).toHaveLength(0);
  });
});

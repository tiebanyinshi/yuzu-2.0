// 技师 12.02 对接（docs/TECH_V1202.md）：整班上下班（下钟后自动下牌、加班）、撤销调位、看技师电话、
// 叫号记录与超时统计（准备超时、下钟超时）、技师绑员工账号与 WCP 请假通过后同步成技师休假单。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ShiftRollView, RollRecord } from '../src/shared/clockroom-roll';
import type { CallLog, TimeoutReport } from '../src/shared/technician-timeouts';
import type { ApprovalDetail, ApprovalSaved, ApprovalTemplate } from '../src/shared/oa-approval';
import type { LeaveType as OaLeaveType } from '../src/shared/oa';
import type { TechnicianAdminView } from '../src/shared/technician-admin';
import { shiftDate } from '../src/shared/labels';
import { techLeaveTypeOf } from '../src/server/modules/technician-staff-leave';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let gua: number; // 刮痧 128、60 分钟
let tagNo = 0;
let today: string;
let early: number;
const tech: Record<string, number> = {};

type BoardTech = { id: number; techNo: string; state: string; position: number | null; offAfterSession: boolean; overtime: boolean; approvedLeave: unknown; busy: unknown };
const board = async () =>
  (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { businessDate: string; technicians: BoardTech[]; sessions: { id: number; technicianId: number; status: string }[] };
const techOf = async (no: string) => (await board()).technicians.find((t) => t.techNo === no)!;
const queue = async () =>
  (await board()).technicians
    .filter((t) => t.position !== null)
    .sort((a, b) => a.position! - b.position!)
    .map((t) => t.techNo);
const state = (no: string, action: string, reason?: string) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action, ...(reason ? { reason } : {}) });
const events = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom/events')).body as { id: number; kind: string; techNo: string | null; text: string; undoable?: boolean }[];
const enter = async () => {
  tagNo += 1;
  const code = `W${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const dispatch = async (no: string, startNow: boolean) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId: await enter(),
    itemId: gua,
    quantity: 1,
    technicianId: tech[no],
    callType: 'designated',
    startNow,
    expectedTotal: 12800,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (await board()).sessions.find((s) => s.technicianId === tech[no])!.id;
};
const roll = (mode: 'on' | 'off', marks: [string, string][], clientKey: string = randomUUID()) =>
  api<RollRecord>(ctx.app, ctx.clerk, 'POST', `/api/clockroom/shift-${mode}`, { clientKey, shiftId: early, marks: marks.map(([no, mark]) => ({ technicianId: tech[no], mark })) });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, name: '刮痧', category: '理疗', price: 12800, durationMinutes: 60 });
  expect(item.status).toBe(200);
  gua = item.body.items.find((i: { name: string }) => i.name === '刮痧').id;
  for (const no of ['01', '02', '03', '04', '05', '06']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional', phone: `1380000000${no.slice(1)}` });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  // 撤销调位按点钟「下钟后排到队尾」写的（12.08 以前的默认，TK9）：按保存过原设置的门店
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { afterDesignated: 'finish' })).status).toBe(200);
  today = (await board()).businessDate;
  const s = await api<TechnicianAdminView>(ctx.app, ctx.owner, 'POST', '/api/technician-admin/shifts', { name: '早班', startMinute: 600, endMinute: 1080 });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  early = s.body.shifts.find((x) => x.name === '早班')!.id;
  // 01–04 今天排早班；05、06 没排
  const plan = await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/schedule?from=${today}&days=1`, {
    cells: ['01', '02', '03', '04'].map((no) => ({ technicianId: tech[no], date: today, shiftId: early })),
  });
  expect(plan.status, JSON.stringify(plan.body)).toBe(200);
});
afterAll(async () => ctx.close());

describe('整班上下班', () => {
  it('整班上班：名单按今天的排班，默认上班；记休假、推迟的照记，上班的排到队尾；同一个编号重提不重复记', async () => {
    const view = (await api<ShiftRollView>(ctx.app, ctx.clerk, 'GET', '/api/clockroom/shift-roll?mode=on')).body;
    expect(view.shifts.map((x) => [x.shift.name, x.rows.map((r) => [r.techNo, r.mark, r.expect])])).toEqual([
      [
        '早班',
        [
          ['01', 'on', 'signed_in'],
          ['02', 'on', 'signed_in'],
          ['03', 'on', 'signed_in'],
          ['04', 'on', 'signed_in'],
        ],
      ],
    ]);
    // 06 不在这一班：整批拒绝
    const stray = await roll('on', [['06', 'on']]);
    expect(stray.status).toBe(409);
    expect((stray.body as unknown as { error: { code: string } }).error.code).toBe('ROLL_NOT_IN_SHIFT');
    const key = randomUUID();
    const marks: [string, string][] = [
      ['01', 'on'],
      ['02', 'on'],
      ['03', 'leave'],
      ['04', 'late'],
    ];
    const r = await roll('on', marks, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.lines.map((l) => [l.techNo, l.result])).toEqual([
      ['01', 'signed_in'],
      ['02', 'signed_in'],
      ['03', 'leave'],
      ['04', 'late'],
    ]);
    expect(await queue()).toEqual(['01', '02']);
    expect((await techOf('03')).state).toBe('leave');
    expect((await techOf('04')).state).toBe('off');
    const again = await roll('on', marks, key);
    expect(again.status).toBe(200);
    expect(again.body.lines).toHaveLength(4);
    const rolls = (await api<ShiftRollView>(ctx.app, ctx.clerk, 'GET', '/api/clockroom/shift-roll?mode=on')).body.rolls;
    expect(rolls).toHaveLength(1);
    expect(rolls[0]).toMatchObject({ mode: 'on', shiftName: '早班', staffName: '测试店员' });
    const texts = (await events()).map((e) => e.text);
    expect(texts).toContain('整班上班（早班）：已上牌');
    expect(texts).toContain('整班上班（早班）：推迟');
    expect(texts).toContain('整班上班（早班）：记休假');
    // 推迟的之后单独上牌，排到队尾
    expect((await state('04', 'sign_in')).status).toBe(200);
    expect(await queue()).toEqual(['01', '02', '04']);
  });

  it('整班下班：在钟上的记成下钟后下牌，下钟这一下自动下牌；记加班的留在牌上；空闲的直接下牌', async () => {
    const session = await dispatch('01', true);
    const view = (await api<ShiftRollView>(ctx.app, ctx.clerk, 'GET', '/api/clockroom/shift-roll?mode=off')).body;
    expect(view.shifts[0]!.rows.map((r) => [r.techNo, r.expect])).toEqual([
      ['01', 'after'],
      ['02', 'signed_out'],
      ['03', 'already'],
      ['04', 'signed_out'],
    ]);
    const r = await roll('off', [
      ['01', 'off'],
      ['02', 'off'],
      ['03', 'off'],
      ['04', 'overtime'],
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.lines.map((l) => [l.techNo, l.result])).toEqual([
      ['01', 'after'],
      ['02', 'signed_out'],
      ['03', 'already'],
      ['04', 'overtime'],
    ]);
    expect(await techOf('01')).toMatchObject({ state: 'on', offAfterSession: true, overtime: false });
    expect(await techOf('02')).toMatchObject({ state: 'off', offAfterSession: false });
    expect(await techOf('04')).toMatchObject({ state: 'on', overtime: true });
    const fin = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${session}/finish`);
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect(await techOf('01')).toMatchObject({ state: 'off', offAfterSession: false });
    expect((await events()).find((e) => e.techNo === '01' && e.kind === 'sign_out')!.text).toBe('整班下班时还在钟上：下钟后自动下牌');
    // 下牌清掉加班
    expect((await state('04', 'sign_out')).status).toBe(200);
    expect(await techOf('04')).toMatchObject({ state: 'off', overtime: false });
  });
});

describe('撤销调位', () => {
  it('调排位、排到队尾都能撤一次；之后排位又动过的不能撤', async () => {
    for (const no of ['01', '02', '04', '05']) expect((await state(no, 'sign_in')).status).toBe(200);
    expect(await queue()).toEqual(['01', '02', '04', '05']);
    const mv = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech['05']}/move-before`, { clientKey: randomUUID(), beforeId: tech['01'], reason: '误拖了一下' });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect(await queue()).toEqual(['05', '01', '02', '04']);
    const moved = (await events()).find((e) => e.kind === 'queue')!;
    expect(moved.undoable).toBe(true);
    const undo = (eventId: number, clientKey: string = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/queue-undo', { clientKey, eventId });
    const key = randomUUID();
    expect((await undo(moved.id, key)).status).toBe(200);
    expect(await queue()).toEqual(['01', '02', '04', '05']);
    expect((await undo(moved.id, key)).status).toBe(200); // 原样重提
    const twice = await undo(moved.id);
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('UNDO_DONE');
    expect((await events()).find((e) => e.id === moved.id)!.undoable).toBeUndefined();
    expect((await events())[0]!.text).toBe('撤销调位：05 号调到 01 号前面，回到原来的位置');
    // 排到队尾以后又派了钟：不能撤
    expect((await state('01', 'to_end', '叫了不在岗')).status).toBe(200);
    expect(await queue()).toEqual(['02', '04', '05', '01']);
    const toEnd = (await events()).find((e) => e.kind === 'to_end')!;
    expect(toEnd.undoable).toBe(true);
    await dispatch('02', true);
    expect((await undo(toEnd.id)).status).toBe(200); // 02 的变动不影响 01 的撤销
    expect(await queue()).toEqual(['01', '02', '04', '05']);
    expect((await state('04', 'to_end', '拒钟')).status).toBe(200);
    const toEnd2 = (await events()).find((e) => e.kind === 'to_end')!;
    expect((await state('04', 'to_end', '再排一次')).status).toBe(200);
    const changed = await undo(toEnd2.id);
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('UNDO_CHANGED');
    const notQueue = await undo((await events()).find((e) => e.kind === 'dispatch')!.id);
    expect(notQueue.body.error.code).toBe('UNDO_NOT_SUPPORTED');
  });
});

describe('看技师电话', () => {
  it('店员看不到；有「看技师电话」的看完整号码，每次记审计；名册给打码的号码', async () => {
    const path = `/api/technician-admin/technicians/${tech['06']}/phone`;
    expect((await api(ctx.app, ctx.clerk, 'GET', path)).status).toBe(403);
    const view = (await api<TechnicianAdminView>(ctx.app, ctx.clerk, 'GET', '/api/technician-admin')).body;
    expect(view.canPhone).toBe(false);
    expect(view.technicians.find((t) => t.techNo === '06')!.phoneMasked).toBe('');
    const ownerView = (await api<TechnicianAdminView>(ctx.app, ctx.owner, 'GET', '/api/technician-admin')).body;
    expect(ownerView.canPhone).toBe(true);
    expect(ownerView.technicians.find((t) => t.techNo === '06')!.phoneMasked).toBe('138 **** 0006');
    const r = await api<{ phone: string }>(ctx.app, ctx.owner, 'GET', path);
    expect(r.body).toEqual({ phone: '13800000006' });
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'technician_phone_viewed' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toBe('看 06 号 技师06的手机号');
  });
});

describe('叫号记录与超时统计', () => {
  it('派了没到：超过叫号超时分钟数标红；到房后记用了几分钟；重叫记进钟房日志；超时统计按技师合计', async () => {
    const waiting = await dispatch('05', false);
    // 合成数据：把派钟时刻往前挪 7 分钟（默认 5 分钟算超时）
    await ctx.sql`UPDATE technician_sessions SET created_at = now() - interval '7 minutes' WHERE id = ${waiting}`;
    const call = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/calls', { technicianId: tech['05'] });
    expect(call.status, JSON.stringify(call.body)).toBe(200);
    expect((await events()).find((e) => e.kind === 'call')!.techNo).toBe('05');
    let log = (await api<CallLog>(ctx.app, ctx.clerk, 'GET', '/api/clockroom/call-log')).body;
    const row = log.rows.find((r) => r.sessionId === waiting)!;
    expect(row).toMatchObject({ techNo: '05', late: true, arrivedAt: null, recalls: 1, status: 'waiting' });
    expect(row.minutes).toBeGreaterThanOrEqual(7);
    expect(log.byTech.find((t) => t.techNo === '05')).toMatchObject({ late: 1 });
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${waiting}/start`)).status).toBe(200);
    log = (await api<CallLog>(ctx.app, ctx.clerk, 'GET', '/api/clockroom/call-log')).body;
    expect(log.rows.find((r) => r.sessionId === waiting)).toMatchObject({ late: true, status: 'serving' });
    // 下钟超时：上钟往前挪 75 分钟（计划 60，超出 15 ≥ 默认 10）
    await ctx.sql`UPDATE technician_sessions SET created_at = now() - interval '82 minutes', started_at = now() - interval '75 minutes' WHERE id = ${waiting}`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${waiting}/finish`)).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/reports/technicians/timeouts?from=${today}&to=${today}`)).status).toBe(403);
    const report = (await api<TimeoutReport>(ctx.app, ctx.owner, 'GET', `/api/reports/technicians/timeouts?from=${today}&to=${today}`)).body;
    expect(report.rows[0]).toMatchObject({ techNo: '05', prepLate: 1, overrun: 1 });
    expect(report.sessions.map((s) => s.kind).sort()).toEqual(['overrun', 'prep']);
    expect(report.totals.prepLate).toBe(1);
    const tooLong = await api(ctx.app, ctx.owner, 'GET', `/api/reports/technicians/timeouts?from=${shiftDate(today, -100)}&to=${today}`);
    expect(tooLong.status).toBe(400);
  });
});

describe('员工端休假申请', () => {
  it('假种名对到技师休假的类型', () => {
    expect(['事假', '病假', '年假', '调休', '婚假'].map(techLeaveTypeOf)).toEqual(['personal', 'sick', 'annual', 'rest', 'personal']);
  });

  it('技师绑员工账号；WCP 请假通过后同步成技师已批准的休假单，今天起就在休假里', async () => {
    const hire = async (username: string, position: string) => {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
      return { id: (r.body as { id: number }).id, cookie: await login(ctx.app, username) };
    };
    const me = await hire('tech06', 'front.staff');
    const lead = await hire('lead06', 'front.lead');
    const link = (no: string, staffId: number | null, cookie = ctx.owner) => api(ctx.app, cookie, 'PUT', `/api/technician-admin/technicians/${tech[no]}/staff`, { staffId });
    expect((await link('06', me.id, ctx.clerk)).status).toBe(403);
    expect((await link('06', me.id)).status).toBe(200);
    const taken = await link('05', me.id);
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('STAFF_LINKED');
    expect((await api<TechnicianAdminView>(ctx.app, ctx.owner, 'GET', '/api/technician-admin')).body.technicians.find((t) => t.techNo === '06')!.staff).toEqual({ id: me.id, displayName: 'tech06' });
    // 06 今天先上牌，请假通过后变成休假
    expect((await state('06', 'sign_in')).status).toBe(200);
    const templates = (await api(ctx.app, me.cookie, 'GET', '/api/oa/approval/templates')).body as ApprovalTemplate[];
    const types = (await api(ctx.app, me.cookie, 'GET', '/api/oa/leave/types')).body as OaLeaveType[];
    const sick = types.find((t) => t.name === '事假')!;
    const submitted = await api<ApprovalSaved>(ctx.app, me.cookie, 'POST', '/api/oa/approvals', {
      clientKey: randomUUID(),
      templateId: templates.find((t) => t.code === 'leave')!.id,
      form: { leaveTypeId: sick.id, start: { date: today, half: 'am' }, end: { date: shiftDate(today, 1), half: 'pm' }, reason: '发烧' },
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    const a: ApprovalDetail = submitted.body.approval;
    const ok = await api<ApprovalSaved>(ctx.app, lead.cookie, 'POST', `/api/oa/approvals/${a.id}/act`, { clientKey: randomUUID(), action: 'approve', stepId: a.pendingStepId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.approval.status).toBe('approved');
    const leaves = await ctx.sql<{ fromDate: string; toDate: string; status: string; leaveType: string }[]>`
      SELECT from_date::text AS from_date, to_date::text AS to_date, status, leave_type FROM technician_leaves WHERE technician_id = ${tech['06']!}`;
    expect(leaves).toEqual([{ fromDate: today, toDate: shiftDate(today, 1), status: 'approved', leaveType: techLeaveTypeOf(sick.name) }]);
    expect(await techOf('06')).toMatchObject({ state: 'leave' });
    expect((await techOf('06')).approvedLeave).not.toBeNull();
    // 解绑
    expect((await link('06', null)).status).toBe(200);
  });
});

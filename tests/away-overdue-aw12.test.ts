// 外出改版第三版 AW12–AW16（店主 2026-12-13，docs/CASHIER_REVAMP.md 第 18 节）：外出满 24 小时没回来——
//   · 锁着牌外出、满一张浴票（从入场算 24、48……小时）：记超时提醒的同一个事务里站内通知值班经理，每张浴票一次（AW12 默认）；
//   · 人手三选一：锁单（结账锁单，有结账权限的人）就算处理了这一张——写取消记录「锁单：外出满 N 小时未归」、那条提醒写处理结果、进日报，
//     门票照常跳档（AW13「锁单先不改」），下一张浴票开始时照旧提醒；结单照常结账；取消提醒照 CX37（值班经理写原因）。
// 拦什么：外出的客人满 24 小时没人知道（不通知、或每分钟通知一次）；锁单以后还标红、待办还挂着；锁单把在店客人的超时提醒也消掉（CX37 不变）；
//   原样重提多记一行；锁单以后再「取消提醒」又记一行。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { AwayList } from '../src/shared/away-lock';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { lockBills } from '../src/server/modules/frontdesk/bill-lock';
import { sweepOvertimeReminders } from '../src/server/modules/frontdesk/overtime';
import { cashierSensitiveAnomalies } from '../src/server/modules/settlement-sensitive';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

const HOUR = 3_600_000;
let ctx: TestContext;
let duty: string;
let dutyId = 0;
let tagNo = 0;

const nextTag = () => {
  tagNo += 1;
  return `Y${String(tagNo).padStart(3, '0')}`;
};
/** 按纸质单补录一位 hours 小时前进店的客人（店主能补录）：在店已经满了这么久 */
const enterAgo = async (hours: number) => {
  const tagCode = nextTag();
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode, zone: 'male' }],
    backfill: { slipNo: `AW12-${tagNo}`, at: new Date(Date.now() - hours * HOUR).toISOString() },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string };
};
const awayLock = async (visitId: number) => {
  const r = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/away-lock`, { clientKey: randomUUID(), minutes: null, deposit: null, keepAt: '前台抽屉 5' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const billLock = (visitIds: number[], key = randomUUID(), who = ctx.clerk) =>
  api<VisitDetail>(ctx.app, who, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: key, visitIds, reason: '外出满 24 小时未归' });
const billUnlock = (visitIds: number[]) => api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds, reason: '客人回来了' });
const dismiss = (visitId: number, hours: number) =>
  api<VisitDetail>(ctx.app, duty, 'POST', `/api/frontdesk/visits/${visitId}/overtime-dismiss`, { clientKey: randomUUID(), hours, reason: '客人电话说明早回来' });
const deps = () => ({ sql: ctx.sql, config: ctx.config });
const boardVisit = async (tagCode: string) => {
  const b = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body as { tags: BoardTag[] };
  return b.tags.find((t) => t.code === tagCode)!.visit!;
};
const awayItem = async (visitId: number) => (await api<AwayList>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/away-locks')).body.items.find((x) => x.visitId === visitId);
const incidents = (visitId: number) => ctx.sql<{ id: number; hours: number }[]>`SELECT id, overtime_hours AS hours FROM visit_incidents WHERE visit_id = ${visitId} AND kind = 'overtime' ORDER BY id`;
const notesOf = (incidentId: number) =>
  ctx.sql<{ staffId: number; title: string; body: string; link: string }[]>`
    SELECT staff_id, title, body, link FROM oa_notifications WHERE ref_type = 'visit_incident' AND ref_id = ${incidentId} ORDER BY staff_id`;
const dismissals = (visitId: number) =>
  ctx.sql<{ hours: number; reason: string; createdBy: number; incidentId: number | null; date: string }[]>`
    SELECT hours, reason, created_by, incident_id, business_date::text AS date FROM visit_overtime_dismissals WHERE visit_id = ${visitId} ORDER BY id`;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Y', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  dutyId = await createStaff(ctx.sql, { username: 'yduty', displayName: '值班小叶', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'yduty');
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => {
  await ctx?.close();
});

test('AW12 外出满 24 小时没回来', async ({ step }) => {
  let away = { id: 0, tagCode: '' };

  await step('锁着牌外出、满一张浴票：记提醒的同时站内通知值班经理，一张浴票只通知一次；在店的客人照旧只记提醒、不通知', async () => {
    away = await enterAgo(25);
    await awayLock(away.id);
    const stay = await enterAgo(25);
    expect(await sweepOvertimeReminders(deps(), new Date())).toBeGreaterThanOrEqual(2);
    const [inc] = await incidents(away.id);
    expect(inc).toMatchObject({ hours: 24 });
    const notes = await notesOf(inc!.id);
    expect(notes.map((n) => n.staffId)).toContain(dutyId);
    expect(notes[0]).toMatchObject({ title: `外出满 24 小时：手牌 ${away.tagCode}`, link: `/crm/cashier?v=${away.id}` });
    expect(notes[0]!.body).toContain('第 2 张浴票');
    expect(notes[0]!.body).toContain('没收预付');
    expect(notes[0]!.body).toContain('手牌放在前台抽屉 5');
    expect(notes[0]!.body).toContain('锁单、结单或取消提醒');
    // 在店的那位：只记提醒，不通知
    const [stayInc] = await incidents(stay.id);
    expect(await notesOf(stayInc!.id)).toEqual([]);
    // 下一分钟再跑：不再记、不再通知
    await sweepOvertimeReminders(deps(), new Date(Date.now() + 60_000));
    expect(await incidents(away.id)).toHaveLength(1);
    expect(await notesOf(inc!.id)).toHaveLength(notes.length);
    // 左栏外出：还没锁单、这一张没处理
    expect(await awayItem(away.id)).toMatchObject({ overtimeDismissedHours: 0, billLockedAt: null });
  });
  await step('锁单（有结账权限的收银员）就算处理了这一张：写取消记录与处理结果、进日报，不再标红；原样重提只记一次；再「取消提醒」拒绝', async () => {
    const key = randomUUID();
    const r = await billLock([away.id], key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 原样重提拿回原结果，只记一行
    expect((await billLock([away.id], key)).status).toBe(200);
    const ds = await dismissals(away.id);
    const [inc] = await incidents(away.id);
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ hours: 24, reason: '锁单：外出满 24 小时未归', incidentId: inc!.id });
    expect(ds[0]!.createdBy).not.toBe(dutyId);
    // 那条超时提醒写了处理结果，不再算待办；手牌板、左栏外出都不再标红；锁单照旧（门票照常跳档）
    const [ev] = await ctx.sql<{ note: string }[]>`SELECT note FROM visit_incident_events WHERE incident_id = ${inc!.id} AND action = 'resolve'`;
    expect(ev!.note).toBe('锁单：外出满 24 小时未归');
    expect(await boardVisit(away.tagCode)).toMatchObject({ openTodos: 0, overtimeDismissedHours: 24 });
    const item = await awayItem(away.id);
    expect(item!.overtimeDismissedHours).toBe(24);
    expect(item!.billLockedAt).not.toBeNull();
    // 审计记着处理的是哪一张
    const [audit] = await ctx.sql<{ detail: { overtimeHandledHours?: number } }[]>`SELECT detail FROM audit_logs WHERE action = 'frontdesk_bill_locked' AND target_id = ${String(away.id)}`;
    expect(audit!.detail.overtimeHandledHours).toBe(24);
    // 进日报「取消超时提醒」，写的是锁单
    const report = await cashierSensitiveAnomalies(ctx.sql, ds[0]!.date);
    const row = report.find((x) => x.kind === 'overtime_dismiss' && x.description.includes(`手牌 ${away.tagCode}`))!;
    expect(row.description).toContain('锁单：外出满 24 小时未归');
    // 已经处理过了，值班经理再取消这一张拒绝
    expect(code(await dismiss(away.id, 24))).toBe('OVERTIME_DISMISSED');
    // 解锁再锁一次：这一张已经处理过，不再多记
    expect((await billUnlock([away.id])).status).toBe(200);
    expect((await billLock([away.id])).status).toBe(200);
    expect(await dismissals(away.id)).toHaveLength(1);
  });
  await step('账单在这一张浴票开始以前就锁了：满 24 小时以后再点「锁单」也算处理了这一张（账单不重锁，记成超时提醒处理了）；没有要处理的照旧「已经锁着」', async () => {
    const early = await enterAgo(23);
    await awayLock(early.id);
    expect((await billLock([early.id])).status).toBe(200);
    expect(await dismissals(early.id)).toEqual([]);
    const later = new Date(Date.now() + 2 * HOUR);
    await sweepOvertimeReminders(deps(), later);
    const [lockedAt] = await ctx.sql<{ at: Date }[]>`SELECT bill_locked_at AS at FROM visits WHERE id = ${early.id}`;
    const actor = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk' as const, duties: [], mustChangePassword: false };
    await lockBills(deps(), { clientKey: randomUUID(), visitIds: [early.id], reason: '外出满 24 小时未归' }, { actor, at: later });
    expect(await dismissals(early.id)).toMatchObject([{ hours: 24, reason: '锁单：外出满 24 小时未归', createdBy: ctx.clerkId }]);
    const [after] = await ctx.sql<{ at: Date }[]>`SELECT bill_locked_at AS at FROM visits WHERE id = ${early.id}`;
    expect(new Date(after!.at).getTime()).toBe(new Date(lockedAt!.at).getTime());
    const audits = await ctx.sql<{ action: string; detail: { byBillLock?: boolean; hours?: number } }[]>`
      SELECT action, detail FROM audit_logs WHERE target_id = ${String(early.id)} AND action IN ('frontdesk_bill_locked', 'overtime_reminder_dismissed') ORDER BY id`;
    expect(audits.map((a) => a.action)).toEqual(['frontdesk_bill_locked', 'overtime_reminder_dismissed']);
    expect(audits[1]!.detail).toMatchObject({ byBillLock: true, hours: 24 });
    // 再点一次：这一张处理过了、账单锁着，照旧拒绝
    await expect(lockBills(deps(), { clientKey: randomUUID(), visitIds: [early.id], reason: '' }, { actor, at: later })).rejects.toMatchObject({ code: 'BILL_ALREADY_LOCKED' });
  });
  await step('下一张浴票（满 48 小时）开始：照旧记提醒、照旧通知、照旧标红', async () => {
    expect(await sweepOvertimeReminders(deps(), new Date(Date.now() + 24 * HOUR))).toBeGreaterThanOrEqual(1);
    const list = await incidents(away.id);
    expect(list.map((x) => x.hours)).toEqual([24, 48]);
    const notes = await notesOf(list[1]!.id);
    expect(notes[0]!.title).toBe(`外出满 48 小时：手牌 ${away.tagCode}`);
    expect(notes[0]!.body).toContain('第 3 张浴票');
  });
  await step('不动别的：在店客人锁单不消超时提醒（CX37 照旧要值班经理取消）；外出不满 24 小时锁单不记；结单照常结账、自动解锁', async () => {
    const stay = await enterAgo(25);
    await sweepOvertimeReminders(deps(), new Date());
    expect((await billLock([stay.id])).status).toBe(200);
    expect(await dismissals(stay.id)).toEqual([]);
    expect(await boardVisit(stay.tagCode)).toMatchObject({ openTodos: 1, overtimeDismissedHours: 0 });

    const fresh = await enterAgo(2);
    await awayLock(fresh.id);
    expect((await billLock([fresh.id])).status).toBe(200);
    expect(await dismissals(fresh.id)).toEqual([]);

    // 结单：外出满 24 小时没回来的照常结账（锁单着也能结），结完锁牌自动解开
    const late = await enterAgo(26);
    await awayLock(late.id);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${late.id}`)).body as { totalAmount: number };
    const done = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [late.id],
      expectedTotal: p.totalAmount,
      payments: p.totalAmount > 0 ? [{ method: 'cash', amount: p.totalAmount }] : [],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await awayItem(late.id)).toBeUndefined();
    const [l] = await ctx.sql<{ releaseKind: string }[]>`SELECT release_kind FROM visit_tag_locks WHERE visit_id = ${late.id}`;
    expect(l!.releaseKind).toBe('checkout');
  });
});

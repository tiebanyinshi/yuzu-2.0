// 技师板块 0→1 核心断点治理第 2 批（店主 2026-12-22 拍板，TECH03 方案 B / TECH04，迁移 1074–1075）：
//   · 断点 3（方案 B）：收银台结账自动收尾未起钟（waiting）钟单仍保持 0 分钟不变；后台新增只追加审批补录表
//     technician_session_duration_adjustments，支持保健部负责人/管理层查出 0 分钟已结束钟单并补录服务分钟数，
//     幂等防重（同 clientKey 重提原样返回、改内容报 IDEMPOTENCY_CONFLICT）、触发器防改删，
//     全口径提成（绩效、业绩报表、CSV/Excel 导出、待结账预计）与反结账冲回统一按最新补录时长实时计算并严格正负相抵；
//   · 断点 4（推荐方案）：① 提成绩效与技师提成明细均新增带 OA 工号（emp_no）/ 员工编号（staff_id）的纯明细 .xlsx 导出；
//     ② OA 工资表草稿批次新增「一键拉取选定月份已结账技师提成」预览（标出未绑账号/不在发薪名单技师与待确认扩钟警示）与写入，
//     支持自动补行、覆盖控制、审计脱敏不记个人金额、发放后拒写。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { PayrollBatchDetail, PayrollBatchSummary, PayrollTechCommissionPreview, PayrollTechCommissionPullResult, PayslipTemplate } from '@shared/oa-payroll';
import type { DurationAdjustLookup, DurationAdjustRecord, ZeroMinuteSessionsView } from '@shared/technician-duration-adjust';
import type { TechPerformance } from '@shared/technician-performance';
import type { TechnicianReport } from '@shared/technicians';
import { readSheet } from '../src/server/lib/sheet-read';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, payInCash, addItem } from './desk-kit';

let ctx: TestContext;
let spa = 0;
let tagNo = 0;
let date = '';
let wellnessLeadCookie = '';
let hrLeadCookie = '';
let staffAId = 0;
const tech: Record<string, number> = {};

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body;

const hire = async (username: string, position: string, empNo?: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: `员工${username}`, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = (r.body as { id: number }).id;
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${id}`;
  if (empNo) {
    await ctx.sql`
      INSERT INTO staff_profiles (staff_id, emp_no, status)
      VALUES (${id}, ${empNo}, 'active')
      ON CONFLICT (staff_id) DO UPDATE SET emp_no = EXCLUDED.emp_no, status = 'active'`;
  }
  const cookie = await login(ctx.app, username);
  return { id, cookie };
};

const enter = async () => (await checkinTag(ctx, seqTag('D', ++tagNo), { zone: 'female' })).id;

const dispatch = (body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), quantity: 1, ...body });

const sessionOf = async (visitId: number) => ((await board()).sessions as { id: number; sessionNo: string; visitId: number; techNo: string; status: string }[]).find((s) => s.visitId === visitId)!;

const served = (sessionId: number, minutes: number) => ctx.sql`UPDATE technician_sessions SET started_at = now() - make_interval(mins => ${minutes}) WHERE id = ${sessionId}`;

const pay = (visitId: number, confirmUnstarted?: string[]) => payInCash(ctx, [visitId], confirmUnstarted ? { confirmUnstarted } : {});

const addTech = async (no: string, extra: Record<string, unknown> = {}) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional', allItems: true, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  return tech[no]!;
};

const signIn = async (no: string) => expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);

const BOARDS = {
  boards: [
    { key: 'spa', name: 'SPA·采耳·中医', professional: 190, premium: 210 },
    { key: 'care', name: '康养·足疗', professional: 140, premium: 160 },
  ],
  categories: { SPA身体: 'spa' },
  items: {},
};

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'D', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  spa = await addItem(ctx, {
    technicianRequired: true,
    name: '经络舒缓SPA',
    category: 'SPA身体',
    durationMinutes: 60,
    price: 39800,
  });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect(
    (
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', {
        rules: { base: { kind: 'percent', rateBp: 4000 }, designatedBonus: 0, items: {}, perMinute: BOARDS },
      })
    ).status,
  ).toBe(200);

  wellnessLeadCookie = (await hire('tech_wlead', 'wellness.lead', 'W001')).cookie;
  hrLeadCookie = (await hire('tech_hrlead', 'hr.lead', 'H001')).cookie;
  staffAId = (await hire('tech_emp_a', 'wellness.staff', 'E2001')).id;

  date = (await board()).businessDate;
}, 90_000);

afterAll(async () => ctx.close());

describe('技师板块 0→1 第 2 批：漏起钟补录时长 + 带工号 Excel + OA 工资表拉取提成', () => {
  test('断点 3（方案 B）：未起钟直接结账写 0 分钟，后台审批补录时长只追加留痕、全口径提成与反结账正负相抵', async ({ step }) => {
    await addTech('81', { kind: 'SPA' });
    await signIn('81');
    let zeroSessionId = 0;
    let zeroSessionNo = '';
    let zeroCheckoutId = 0;

    await step('派钟不点上钟（waiting）直接收银结账：自动收尾为 done 且实际耗时 0 分钟、按分钟提成为 0', async () => {
      const visit = await enter();
      const disp = await dispatch({ visitId: visit, itemId: spa, technicianId: tech['81'], callType: 'designated', startNow: false, expectedTotal: 39800 });
      expect(disp.status, JSON.stringify(disp.body)).toBe(200);
      const sess = await sessionOf(visit);
      expect(sess.status).toBe('waiting');
      zeroSessionId = sess.id;
      zeroSessionNo = sess.sessionNo;

      const paid = await pay(visit, [zeroSessionNo]);
      zeroCheckoutId = paid.id;

      const [dbSess] = await ctx.sql<{ status: string; startedAt: Date | null; endedAt: Date | null }[]>`
        SELECT status, started_at, ended_at FROM technician_sessions WHERE id = ${zeroSessionId}`;
      expect(dbSess!.status).toBe('done');
      expect(dbSess!.endedAt).not.toBeNull();
      // 结账自动收尾未上钟钟单时 started_at 与 ended_at 同为结账时刻（实际服务分钟为 0）
      const elapsedMs = dbSess!.startedAt ? new Date(dbSess!.endedAt!).getTime() - new Date(dbSess!.startedAt).getTime() : 0;
      expect(elapsedMs).toBe(0);

      // 未补录前，按分钟提成为 ¥0.00
      const perf = await api<TechPerformance>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/performance?from=${date}&to=${date}`);
      expect(perf.status, JSON.stringify(perf.body)).toBe(200);
      expect(perf.body.rows.find((r) => r.techNo === '81')).toMatchObject({ clocks: 1, commission: 0 });
    });

    await step('权限核对 + 查出 0 分钟钟单 + 真实计时非 0 分钟/未结束钟单拒绝补录', async () => {
      expect((await api(ctx.app, ctx.clerk, 'GET', `/api/technician-admin/duration-adjustments?from=${date}&to=${date}`)).status).toBe(403);
      expect(
        (
          await api(ctx.app, ctx.clerk, 'POST', '/api/technician-admin/duration-adjustments', {
            clientKey: randomUUID(),
            sessionId: zeroSessionId,
            adjustedMinutes: 60,
            reason: '越权测试',
          })
        ).status,
      ).toBe(403);

      const list = await api<ZeroMinuteSessionsView>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/duration-adjustments?from=${date}&to=${date}`);
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      const row = list.body.rows.find((r) => r.sessionId === zeroSessionId);
      expect(row).toBeDefined();
      expect(row).toMatchObject({
        sessionNo: zeroSessionNo,
        settled: true,
        techNo: '81',
        plannedMinutes: 60,
        originalMinutes: 0,
        latestAdjustment: null,
        adjustmentCount: 0,
      });

      // 新开一单正常计时：未结束拒绝 SESSION_NOT_DONE；下钟后真实 60 分钟拒绝 SESSION_NOT_ZERO_MINUTE
      const vNormal = await enter();
      expect((await dispatch({ visitId: vNormal, itemId: spa, technicianId: tech['81'], callType: 'designated', startNow: true, expectedTotal: 39800 })).status).toBe(200);
      const normalSess = await sessionOf(vNormal);
      const notDone = await api(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/duration-adjustments', {
        clientKey: randomUUID(),
        sessionId: normalSess.id,
        adjustedMinutes: 60,
        reason: '未结束不能补录',
      });
      expect(notDone.status).toBe(409);
      expect(code(notDone)).toBe('SESSION_NOT_DONE');

      await served(normalSess.id, 60);
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${normalSess.id}/finish`)).status).toBe(200);
      const nonZero = await api(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/duration-adjustments', {
        clientKey: randomUUID(),
        sessionId: normalSess.id,
        adjustedMinutes: 70,
        reason: '已有真实计时',
      });
      expect(nonZero.status).toBe(409);
      expect(code(nonZero)).toBe('SESSION_NOT_ZERO_MINUTE');

      // 作废该正常测试单的明细以免干扰后续金额断言
      const vd = (await api(ctx.app, ctx.owner, 'GET', `/api/frontdesk/visits/${vNormal}`)).body as { lines: { id: number; status: string }[] };
      for (const l of vd.lines.filter((x) => x.status === 'active')) {
        expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${l.id}/void`, { reason: '测试清理' })).status).toBe(200);
      }
    });

    await step('审批补录 60 分钟：幂等重放、冲突拒绝、触发器禁改删、全口径提成实时按 60 分钟计提（¥114.00）', async () => {
      const key1 = randomUUID();
      // 未提交前查询返回 found: false；无权限店员报 403
      expect((await api(ctx.app, ctx.clerk, 'GET', `/api/technician-admin/duration-adjustments/lookup?clientKey=${key1}`)).status).toBe(403);
      const beforeLookup = await api<DurationAdjustLookup>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/duration-adjustments/lookup?clientKey=${key1}`);
      expect(beforeLookup.status).toBe(200);
      expect(beforeLookup.body).toEqual({ found: false, record: null });

      const body1 = { clientKey: key1, sessionId: zeroSessionId, adjustedMinutes: 60, reason: '客人已完整做完60分钟，技师忘刷手牌起钟' };
      const first = await api<DurationAdjustRecord>(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/duration-adjustments', body1);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body).toMatchObject({ sessionId: zeroSessionId, originalMinutes: 0, adjustedMinutes: 60 });

      // 提交后按 clientKey 查回结果待确认记录
      const afterLookup = await api<DurationAdjustLookup>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/duration-adjustments/lookup?clientKey=${key1}`);
      expect(afterLookup.status).toBe(200);
      expect(afterLookup.body.found).toBe(true);
      expect(afterLookup.body.record!.id).toBe(first.body.id);

      // 同 clientKey 原样重提：幂等返回同记录
      const replay = await api<DurationAdjustRecord>(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/duration-adjustments', body1);
      expect(replay.status).toBe(200);
      expect(replay.body.id).toBe(first.body.id);

      // 同 clientKey 改参数：报 IDEMPOTENCY_CONFLICT
      const clash = await api(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/duration-adjustments', { ...body1, adjustedMinutes: 75 });
      expect(clash.status).toBe(409);
      expect(code(clash)).toBe('IDEMPOTENCY_CONFLICT');

      // 只追加表防改删触发器
      await expect(ctx.sql`UPDATE technician_session_duration_adjustments SET adjusted_minutes = 99 WHERE id = ${first.body.id}`).rejects.toThrow();
      await expect(ctx.sql`DELETE FROM technician_session_duration_adjustments WHERE id = ${first.body.id}`).rejects.toThrow();

      // 1) 提成绩效按 60 × 190 = 11400 分
      const perf = await api<TechPerformance>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/performance?from=${date}&to=${date}`);
      expect(perf.body.rows.find((r) => r.techNo === '81')).toMatchObject({ clocks: 1, commission: 11400, byBoard: { 'SPA·采耳·中医': 11400 } });

      // 2) 经营报表技师业绩按 11400 分
      const rep = await api<TechnicianReport>(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${date}&to=${date}`);
      expect(rep.status).toBe(200);
      expect(rep.body.rows.find((r) => r.techNo === '81')?.commission).toMatchObject({ total: 11400, base: 11400 });

      // 3) CSV 与 Excel 导出含补录时长计算式
      const csv = await ctx.app.inject({ method: 'GET', url: `/api/reports/technicians/commission.csv?from=${date}&to=${date}`, headers: { cookie: ctx.owner } });
      expect(csv.statusCode).toBe(200);
      expect(csv.body).toContain('补录时长 60 分钟');
      expect(csv.body).toContain('114.00');

      const xlsxRes = await ctx.app.inject({ method: 'GET', url: `/api/reports/technicians/commission.xlsx?from=${date}&to=${date}`, headers: { cookie: ctx.owner } });
      expect(xlsxRes.statusCode).toBe(200);
      const sheet = readSheet({ xlsxBase64: xlsxRes.rawPayload.toString('base64') });
      const idxAdj = sheet.header.indexOf('补录时长');
      const idxFormula = sheet.header.indexOf('计算式');
      const idxTotal = sheet.header.indexOf('提成合计（元）');
      const r81 = sheet.rows.find((r) => r.cells[sheet.header.indexOf('技师工号')] === '81');
      expect(r81).toBeDefined();
      expect(r81!.cells[idxAdj]).toBe('60');
      expect(r81!.cells[idxFormula]).toContain('补录时长 60 分钟');
      expect(Number(r81!.cells[idxTotal])).toBe(114);
    });

    await step('二次追加补录 90 分钟覆盖生效（¥171.00），随后反结账按同口径 90 分钟冲回净提成归 0 且回落待结账', async () => {
      const second = await api<DurationAdjustRecord>(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/duration-adjustments', {
        clientKey: randomUUID(),
        sessionId: zeroSessionId,
        adjustedMinutes: 90,
        reason: '复核监控确认加做半钟共90分钟',
      });
      expect(second.status, JSON.stringify(second.body)).toBe(200);
      expect(second.body.adjustedMinutes).toBe(90);

      const list = await api<ZeroMinuteSessionsView>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/duration-adjustments?from=${date}&to=${date}`);
      expect(list.body.rows.find((r) => r.sessionId === zeroSessionId)).toMatchObject({ adjustmentCount: 2 });

      const perf90 = await api<TechPerformance>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/performance?from=${date}&to=${date}`);
      expect(perf90.body.rows.find((r) => r.techNo === '81')).toMatchObject({ commission: 17100 });

      // 反结账冲回：已结账正负相抵归 0，已下钟待结账预计提成同步按补录 90 分钟计 17100 分
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${zeroCheckoutId}/void`, { reason: '测试补录反结账冲回' })).status).toBe(200);
      const perfVoided = await api<TechPerformance>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/performance?from=${date}&to=${date}`);
      const r81After = perfVoided.body.rows.find((r) => r.techNo === '81')!;
      expect(r81After).toMatchObject({ clocks: 0, commission: 0 });
      expect(r81After.unsettled).toMatchObject({ clocks: 1, commission: 17100 });
    });
  });

  test('断点 4：带 OA 工号纯明细 .xlsx 导出 + OA 工资表草稿一键拉取选定月份已结账技师提成', async ({ step }) => {
    const techAId = await addTech('91', { kind: 'SPA' });
    await addTech('92', { kind: '足浴' });
    // 技师 91 绑定 OA 在职员工 E2001；技师 92 不绑定 OA 账号
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/technicians/${techAId}/staff`, { staffId: staffAId })).status).toBe(200);
    await signIn('91');
    await signIn('92');

    let ck91a = 0;
    let ck91b = 0;
    let ck92 = 0;

    await step('技师 91 结一笔点钟（60m = ¥114）与一笔待确认扩钟（60m = ¥114），技师 92 结一笔点钟（60m = ¥114）', async () => {
      const v1 = await enter();
      expect((await dispatch({ visitId: v1, itemId: spa, technicianId: tech['91'], callType: 'designated', startNow: true, expectedTotal: 39800 })).status).toBe(200);
      await served((await sessionOf(v1)).id, 60);
      ck91a = (await pay(v1)).id;

      const v2 = await enter();
      expect((await dispatch({ visitId: v2, itemId: spa, technicianId: tech['91'], callType: 'call', startNow: true, expectedTotal: 39800 })).status).toBe(200);
      await served((await sessionOf(v2)).id, 60);
      ck91b = (await pay(v2)).id;

      const v3 = await enter();
      expect((await dispatch({ visitId: v3, itemId: spa, technicianId: tech['92'], callType: 'designated', startNow: true, expectedTotal: 39800 })).status).toBe(200);
      await served((await sessionOf(v3)).id, 60);
      ck92 = (await pay(v3)).id;
    });

    await step('两处 .xlsx 导出带 OA工号 / 员工编号且工作表 1 纯明细行不混杂中文小计行，并记审计', async () => {
      const perfXlsx = await ctx.app.inject({
        method: 'GET',
        url: `/api/technician-admin/performance.xlsx?from=${date}&to=${date}`,
        headers: { cookie: wellnessLeadCookie },
      });
      expect(perfXlsx.statusCode).toBe(200);
      expect(perfXlsx.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

      const wb = readXlsx(perfXlsx.rawPayload);
      expect(wb.sheets.map((s) => s.name)).toEqual(['提成绩效明细', '汇总']);
      const detail = readSheet({ xlsxBase64: perfXlsx.rawPayload.toString('base64') }, { sheetName: '提成绩效明细' });
      expect(detail.header.slice(0, 4)).toEqual(['OA工号', '员工编号', '技师工号', '姓名']);
      // 纯明细行不包含「小计」「合计」
      expect(detail.rows.some((r) => r.cells.some((c) => c.includes('小计') || c.includes('合计')))).toBe(false);
      const row91 = detail.rows.find((r) => r.cells[2] === '91')!;
      expect(row91.cells[0]).toBe('E2001');
      expect(Number(row91.cells[1])).toBe(staffAId);
      expect(Number(row91.cells[detail.header.indexOf('已结账提成合计（元）')])).toBe(228);

      const commXlsx = await ctx.app.inject({
        method: 'GET',
        url: `/api/reports/technicians/commission.xlsx?from=${date}&to=${date}`,
        headers: { cookie: ctx.owner },
      });
      expect(commXlsx.statusCode).toBe(200);
      const commSheet = readSheet({ xlsxBase64: commXlsx.rawPayload.toString('base64') });
      expect(commSheet.header.slice(0, 2)).toEqual(['OA工号', '员工编号']);
      const commRows91 = commSheet.rows.filter((r) => r.cells[commSheet.header.indexOf('技师工号')] === '91');
      expect(commRows91).toHaveLength(2);
      expect(commRows91.every((r) => r.cells[0] === 'E2001' && Number(r.cells[1]) === staffAId)).toBe(true);
      expect(commRows91.some((r) => r.cells[commSheet.header.indexOf('扩钟确认')] === '待确认')).toBe(true);

      const audits = await ctx.sql<{ targetType: string }[]>`
        SELECT target_type FROM audit_logs WHERE action = 'export' AND target_type IN ('technician_performance_xlsx', 'technician_commission_xlsx')`;
      expect(new Set(audits.map((a) => a.targetType))).toEqual(new Set(['technician_performance_xlsx', 'technician_commission_xlsx']));
    });

    await step('OA 工资表草稿一键拉取技师提成：预览推荐列、未绑账号与待确认扩钟警示、自动补行、覆写控制、脱敏审计、发放后拒写', async () => {
      // 建含「技师提成」列的工资条模板
      const tplRes = await api<PayslipTemplate>(ctx.app, hrLeadCookie, 'POST', '/api/oa/payroll/templates', {
        name: '保健部含提成工资条',
        fields: [
          { label: '基本工资', kind: 'money' },
          { label: '技师提成', kind: 'money' },
          { label: '实发合计', kind: 'money', net: true },
        ],
      });
      expect(tplRes.status, JSON.stringify(tplRes.body)).toBe(201);
      const commFieldKey = tplRes.body.fields.find((f) => f.label === '技师提成')!.key;
      const netFieldKey = tplRes.body.fields.find((f) => f.net)!.key;

      const month = date.slice(0, 7);
      const batchRes = await api<PayrollBatchSummary>(ctx.app, hrLeadCookie, 'POST', '/api/oa/payroll/batches', {
        month,
        title: '技师提成联调工资',
        templateId: tplRes.body.id,
      });
      expect(batchRes.status, JSON.stringify(batchRes.body)).toBe(201);
      const batchId = batchRes.body.id;

      // 先把员工 A 移出草稿表，验证拉取会自动补行
      expect((await api(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/slips/${staffAId}/remove`)).status).toBe(200);

      // 1) 预览
      const prevRes = await api<PayrollTechCommissionPreview>(ctx.app, hrLeadCookie, 'GET', `/api/oa/payroll/batches/${batchId}/tech-commission/preview`);
      expect(prevRes.status, JSON.stringify(prevRes.body)).toBe(200);
      expect(prevRes.body.recommendedFieldKey).toBe(commFieldKey);
      expect(prevRes.body.pendingCallCount).toBe(1);
      expect(prevRes.body.pendingCallTotalCents).toBe(11400);

      const mA = prevRes.body.matched.find((m) => m.staffId === staffAId);
      expect(mA).toBeDefined();
      expect(mA).toMatchObject({
        empNo: 'E2001',
        techNos: ['91'],
        clocks: 2,
        commissionCents: 22800,
        pendingCallCents: 11400,
        inBatch: false,
      });
      const u92 = prevRes.body.unlinked.find((u) => u.techNo === '92');
      expect(u92).toBeDefined();
      expect(u92).toMatchObject({ clocks: 1, commissionCents: 11400 });
      expect(u92!.reason).toContain('未绑定 OA 员工账号');

      // 2) 一键写入（自动补行）
      const pull1 = await api<PayrollTechCommissionPullResult>(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/tech-commission/pull`, {
        fieldKey: commFieldKey,
        overwriteNonEmpty: true,
      });
      expect(pull1.status, JSON.stringify(pull1.body)).toBe(200);
      expect(pull1.body).toMatchObject({
        fieldKey: commFieldKey,
        fieldLabel: '技师提成',
        updatedCount: 1,
        addedSlipCount: 1,
        skippedCount: 0,
        totalCents: 22800,
      });

      const detailAfter = await api<PayrollBatchDetail>(ctx.app, hrLeadCookie, 'GET', `/api/oa/payroll/batches/${batchId}`);
      const slipA = detailAfter.body.slips.find((s) => s.staffId === staffAId)!;
      expect(slipA.values[commFieldKey]).toBe(22800);

      // 审计不记个人金额
      const [pullAudit] = await ctx.sql<{ detail: Record<string, unknown> }[]>`
        SELECT detail FROM audit_logs WHERE action = 'oa_payroll_tech_commission_pulled' AND target_id = ${String(batchId)} ORDER BY id DESC LIMIT 1`;
      expect(pullAudit).toBeDefined();
      expect(pullAudit!.detail).toMatchObject({ fieldKey: commFieldKey, updatedCount: 1, addedSlipCount: 1, unlinkedCount: 1 });
      expect(JSON.stringify(pullAudit!.detail)).not.toContain('22800');

      // 3) overwriteNonEmpty: false 不覆盖已有值；true 重新覆盖
      expect((await api(ctx.app, hrLeadCookie, 'PUT', `/api/oa/payroll/batches/${batchId}/slips/${staffAId}`, { values: { [commFieldKey]: 99900, [netFieldKey]: 99900 } })).status).toBe(200);
      const pullSkip = await api<PayrollTechCommissionPullResult>(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/tech-commission/pull`, {
        fieldKey: commFieldKey,
        overwriteNonEmpty: false,
      });
      expect(pullSkip.status).toBe(200);
      expect(pullSkip.body).toMatchObject({ updatedCount: 0, skippedCount: 1 });

      const pullOverwrite = await api<PayrollTechCommissionPullResult>(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/tech-commission/pull`, {
        fieldKey: commFieldKey,
        overwriteNonEmpty: true,
      });
      expect(pullOverwrite.status).toBe(200);
      expect(pullOverwrite.body).toMatchObject({ updatedCount: 1, skippedCount: 0, totalCents: 22800 });

      // 3.5) 当月结账全部反结账冲回至净额归零后：预览保留已在草稿表里的员工 A（¥0.00），再次覆写拉取可把草稿表里的旧提成归零；未绑账号技师 92 冲回归零后不再警示
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${ck91a}/void`, { reason: '测试冲回归零1' })).status).toBe(200);
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${ck91b}/void`, { reason: '测试冲回归零2' })).status).toBe(200);
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${ck92}/void`, { reason: '测试冲回归零3' })).status).toBe(200);
      const prevZero = await api<PayrollTechCommissionPreview>(ctx.app, hrLeadCookie, 'GET', `/api/oa/payroll/batches/${batchId}/tech-commission/preview`);
      expect(prevZero.status).toBe(200);
      expect(prevZero.body.pendingCallCount).toBe(0);
      expect(prevZero.body.pendingCallTotalCents).toBe(0);
      expect(prevZero.body.unlinked.find((u) => u.techNo === '92')).toBeUndefined();
      expect(prevZero.body.matched.find((m) => m.staffId === staffAId)).toMatchObject({ clocks: 0, commissionCents: 0, inBatch: true });

      const pullZero = await api<PayrollTechCommissionPullResult>(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/tech-commission/pull`, {
        fieldKey: commFieldKey,
        overwriteNonEmpty: true,
      });
      expect(pullZero.status).toBe(200);
      expect(pullZero.body).toMatchObject({ updatedCount: 1, totalCents: 0 });
      const detailZero = await api<PayrollBatchDetail>(ctx.app, hrLeadCookie, 'GET', `/api/oa/payroll/batches/${batchId}`);
      expect(detailZero.body.slips.find((s) => s.staffId === staffAId)!.values[commFieldKey]).toBe(0);

      // 4) 仅留员工 A 发放工资表后，禁止再拉取（409 PAYROLL_PUBLISHED）
      const latest = (await api<PayrollBatchDetail>(ctx.app, hrLeadCookie, 'GET', `/api/oa/payroll/batches/${batchId}`)).body;
      for (const s of latest.slips.filter((x) => x.staffId !== staffAId)) {
        expect((await api(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/slips/${s.staffId}/remove`)).status).toBe(200);
      }
      expect((await api(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/publish`)).status).toBe(200);

      const afterPub = await api(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/tech-commission/pull`, {
        fieldKey: commFieldKey,
        overwriteNonEmpty: true,
      });
      expect(afterPub.status).toBe(409);
      expect(code(afterPub)).toBe('PAYROLL_PUBLISHED');
    });
  });
});

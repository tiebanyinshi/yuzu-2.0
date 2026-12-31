// 技师提成板块升级集成测试（TK21–TK22）：
//   · 按分钟（unit: 'minute'）与按钟固定（unit: 'clock'）混配板块校验与版本保存；
//   · 按钟固定板块全口径核算：withCommission（含 0 分钟未起钟 + 审批补录时长不误拼分钟/补录说明）、
//     技师业绩报表、CSV/Excel 导出、提成绩效 byBoard、扩钟提成叠加与确认、技师手机端（已结与未结 minutes === null）、
//     OA 工资表拉取提成、反结账正负相抵；
//   · 历史已结账旧版本完全不受新版本影响；
//   · 删除曾被提成规则 categoryIds 引用的空项目分类后，再次保存提成规则成功不卡死（并清洗已删分类与脏旧分类名），陌生伪造 ID 仍 400。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { ClockroomBoard, CommissionCallList, CommissionSettings } from '@shared/clockroom';
import type { ItemRoomGroupsAdmin } from '@shared/item-room-groups';
import type { PayrollBatchDetail, PayrollBatchSummary, PayrollTechCommissionPreview, PayrollTechCommissionPullResult, PayslipTemplate } from '@shared/oa-payroll';
import type { TechMobileCommissionView } from '@shared/tech-mobile';
import { TECH_MOBILE_DEVICE_HEADER, TECH_MOBILE_MODEL_HEADER, TECH_MOBILE_OS_HEADER } from '@shared/tech-mobile';
import type { DurationAdjustRecord } from '@shared/technician-duration-adjust';
import type { TechPerformance } from '@shared/technician-performance';
import type { TechnicianReport } from '@shared/technicians';
import { readSheet } from '../src/server/lib/sheet-read';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, addTechnician, checkinTag, payInCash, seqTag } from './desk-kit';

let ctx: TestContext;
let date = '';
let tagNo = 0;

let spaGroupId = 0;
let mixedGroupId = 0;
let emptyGroupId = 0;

let spaItemId = 0; // SPA 分类：按分钟板块
let earItemId = 0; // 混合分类下归按分钟板块
let scrubItemId = 0; // 混合分类下归按钟固定板块

let techAId = 0; // 专业技师（绑 OA 员工 + 手机端设备）
let techBId = 0; // 资深技师
let techAStaffId = 0;
let techACookie = '';
let wellnessLeadCookie = '';
let hrLeadCookie = '';

const DEV_A = 'tm-dev-boards-alpha001';

const board = async () => (await api<ClockroomBoard>(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body;
const enter = async () => (await checkinTag(ctx, seqTag('B', ++tagNo), { zone: 'female' })).id;
const dispatch = (body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), quantity: 1, ...body });
const sessionOf = async (visitId: number) => (await board()).sessions.find((s) => s.visitId === visitId)!;
const served = (sessionId: number, minutes: number) => ctx.sql`UPDATE technician_sessions SET started_at = now() - make_interval(mins => ${minutes}) WHERE id = ${sessionId}`;
const pay = (visitId: number, confirmUnstarted?: string[]) => payInCash(ctx, [visitId], confirmUnstarted ? { confirmUnstarted } : {});

async function mobileApi<T>(cookie: string, method: 'GET' | 'POST', url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await ctx.app.inject({
    method,
    url,
    headers: {
      cookie,
      [TECH_MOBILE_DEVICE_HEADER]: DEV_A,
      [TECH_MOBILE_MODEL_HEADER]: 'iPhone 16',
      [TECH_MOBILE_OS_HEADER]: 'iOS 19',
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  return { status: res.statusCode, body: (res.headers['content-type']?.toString().includes('json') ? res.json() : res.body) as T };
}

async function hire(username: string, position: string, empNo?: string) {
  const r = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: `员工${username}`, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.id;
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE id = ${id}`;
  if (empNo) {
    await ctx.sql`
      INSERT INTO staff_profiles (staff_id, emp_no, status)
      VALUES (${id}, ${empNo}, 'active')
      ON CONFLICT (staff_id) DO UPDATE SET emp_no = EXCLUDED.emp_no, status = 'active'`;
  }
  return { id, cookie: await login(ctx.app, username) };
}

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);

  // 建 3 个唯一项目分类：正式 SPA、同分类多工种（足疗采耳混合）、待删除空分类
  const addGroup = async (name: string, venueScope: 'room' | 'pool_bath' = 'room') => {
    const r = await api<ItemRoomGroupsAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/item-room-groups', { name, venueScope });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.groups.find((g) => g.name === name)!.id;
  };
  spaGroupId = await addGroup('测试SPA板块');
  mixedGroupId = await addGroup('测试混合工种');
  emptyGroupId = await addGroup('测试待删空类');

  spaItemId = await addItem(ctx, {
    technicianRequired: true,
    name: '瑞典精油SPA',
    category: '测试SPA板块',
    roomGroupId: spaGroupId,
    durationMinutes: 60,
    prices: { professional: 39800, premium: 49800 },
  });
  earItemId = await addItem(ctx, {
    technicianRequired: true,
    name: '精致采耳',
    category: '测试混合工种',
    roomGroupId: mixedGroupId,
    durationMinutes: 45,
    prices: { professional: 19800, premium: 25800 },
  });
  scrubItemId = await addItem(ctx, {
    technicianRequired: true,
    name: '古法搓背',
    category: '测试混合工种',
    roomGroupId: mixedGroupId,
    durationMinutes: 40,
    prices: { professional: 26800, premium: 32800 },
  });

  // 建一个已停用的历史旧项目，核对不会把其旧分类名带进新保存的版本
  const staleId = await addItem(ctx, {
    technicianRequired: true,
    name: '历史停用按摩',
    category: '测试SPA板块',
    roomGroupId: spaGroupId,
    durationMinutes: 60,
    price: 19800,
  });
  await ctx.sql`UPDATE service_items SET active = false, category = '脏旧停用分类', room_group_id = NULL WHERE id = ${staleId}`;

  wellnessLeadCookie = (await hire('boards_wlead', 'wellness.lead', 'BW01')).cookie;
  hrLeadCookie = (await hire('boards_hrlead', 'hr.lead', 'BH01')).cookie;
  const staffA = await hire('boards_tech_a', 'wellness.staff', 'BT01');
  techAStaffId = staffA.id;
  techACookie = staffA.cookie;

  techAId = await addTechnician(ctx, { techNo: '71', name: '技师七一', gender: 'female', grade: 'professional', kind: 'SPA', allItems: true });
  techBId = await addTechnician(ctx, { techNo: '72', name: '技师七二', gender: 'female', grade: 'premium', kind: 'SPA', allItems: true });

  // 绑定技师 71 到 OA 员工与手机端设备
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/technician-admin/technicians/${techAId}/staff`, { staffId: techAStaffId })).status).toBe(200);
  expect((await mobileApi(techACookie, 'POST', '/api/tech-mobile/device/bind', {})).status).toBe(200);

  for (const tid of [techAId, techBId]) {
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tid}/state`, { action: 'sign_in' })).status).toBe(200);
  }
  date = (await board()).businessDate;
}, 90_000);

afterAll(async () => ctx?.close());

test('提成板块按分钟与按钟固定混配 + 删空分类防卡死 + 历史版本隔离全链路', async ({ step }) => {
  let legacyCheckoutId = 0;

  await step('先按旧版本（纯按分钟 ¥1.90/分）结一笔账，作为历史版本隔离基线', async () => {
    const putOld = await api<CommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', {
      rules: {
        base: { kind: 'fixed', perClock: { professional: 5000, premium: 6000 } },
        designatedBonus: 0,
        callBonus: 0,
        items: {},
        perMinute: {
          boards: [{ key: 'spa', name: '旧SPA板块', professional: 190, premium: 210 }],
          categoryIds: { [String(spaGroupId)]: 'spa', [String(mixedGroupId)]: 'spa', [String(emptyGroupId)]: 'spa' },
          categories: { 测试SPA板块: 'spa', 脏旧停用分类: 'spa' },
          items: {},
        },
      },
      note: '旧版纯按分钟',
    });
    expect(putOld.status, JSON.stringify(putOld.body)).toBe(200);
    // 脏旧停用分类不应被写入新版本 categories 镜像
    expect(putOld.body.current.rules.perMinute?.categories).not.toHaveProperty('脏旧停用分类');

    // 技师 72（资深）做一笔 40 分钟古法搓背 → 结账时刻走旧版：40 × 210 = 8400 分
    const vOld = await enter();
    expect((await dispatch({ visitId: vOld, itemId: scrubItemId, tier: 'premium', technicianId: techBId, callType: 'rotation', startNow: true, expectedTotal: 32800 })).status).toBe(200);
    const sOld = await sessionOf(vOld);
    await served(sOld.id, 40);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sOld.id}/finish`)).status).toBe(200);
    legacyCheckoutId = (await pay(vOld)).id;
    // 确保下一版本的 effective_at 严格晚于旧结账单
    await new Promise((r) => setTimeout(r, 20));
  });

  await step('单价上限校验 + 删除曾被 categoryIds 引用的空分类后再次保存成功不报错（陌生伪造 ID 仍 400）', async () => {
    const tryPut = (perMinute: unknown, callBonus = 3000) =>
      api<CommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', {
        rules: {
          base: { kind: 'fixed', perClock: { professional: 5000, premium: 6000 } },
          designatedBonus: 0,
          callBonus,
          items: {},
          perMinute,
        },
      });

    // 按分钟超 10_000 分拒绝；按钟超 1_000_000 分拒绝；陌生分类 ID 拒绝
    expect((await tryPut({ boards: [{ key: 'm1', name: '分钟超限', unit: 'minute', professional: 10_001, premium: 200 }], categoryIds: {}, categories: {}, items: {} })).status).toBe(400);
    expect((await tryPut({ boards: [{ key: 'c1', name: '按钟超限', unit: 'clock', professional: 1_000_001, premium: 8000 }], categoryIds: {}, categories: {}, items: {} })).status).toBe(400);
    expect(
      (
        await tryPut({
          boards: [{ key: 'spa', name: 'SPA', professional: 190, premium: 210 }],
          categoryIds: { '999999': 'spa' },
          categories: {},
          items: {},
        })
      ).status,
    ).toBe(400);

    // 兼容 categoryIds 为空或不完整但 categories 带有有效正式分类名映射的旧规则：后端回填其 ID 不静默丢板块，同时清洗脏旧停用分类名
    const partialSaved = await tryPut({
      boards: [
        { key: 'spa', name: 'SPA·采耳', unit: 'minute', professional: 190, premium: 210 },
        { key: 'scrub_fixed', name: '搓澡固定', unit: 'clock', professional: 15_000, premium: 18_000 },
      ],
      categoryIds: {},
      categories: { 测试SPA板块: 'spa', 测试混合工种: 'scrub_fixed', 脏旧停用分类: 'spa' },
      items: {},
    });
    expect(partialSaved.status, JSON.stringify(partialSaved.body)).toBe(200);
    expect(partialSaved.body.current.rules.perMinute?.categoryIds).toEqual({ [String(spaGroupId)]: 'spa', [String(mixedGroupId)]: 'scrub_fixed' });
    expect(partialSaved.body.current.rules.perMinute?.categories).toEqual({ 测试SPA板块: 'spa', 测试混合工种: 'scrub_fixed' });

    // 删除曾被上一版 categoryIds 引用的空分类「测试待删空类」（先补写含 emptyGroupId 的版本，再删空分类并保存验证静默清洗）
    const withEmpty = await tryPut({
      boards: [
        { key: 'spa', name: 'SPA·采耳', unit: 'minute', professional: 190, premium: 210 },
        { key: 'scrub_fixed', name: '搓澡固定', unit: 'clock', professional: 15_000, premium: 18_000 },
      ],
      categoryIds: { [String(spaGroupId)]: 'spa', [String(emptyGroupId)]: 'spa' },
      categories: {},
      items: {},
    });
    expect(withEmpty.status, JSON.stringify(withEmpty.body)).toBe(200);
    const del = await api(ctx.app, ctx.owner, 'POST', `/api/admin/item-room-groups/${emptyGroupId}/delete`);
    expect(del.status, JSON.stringify(del.body)).toBe(200);

    // 即使客户端仍带着上一版遗留的 emptyGroupId 与脏旧分类名，保存也自动静默清洗并成功！
    const savedMixed = await tryPut({
      boards: [
        { key: 'spa', name: 'SPA·采耳', unit: 'minute', professional: 190, premium: 210 },
        { key: 'scrub_fixed', name: '搓澡固定', unit: 'clock', professional: 15_000, premium: 18_000 },
      ],
      // mixedGroupId 设为「按项目分别归」（不在 categoryIds 里），earItemId 归按分钟、scrubItemId 归按钟固定
      categoryIds: { [String(spaGroupId)]: 'spa', [String(emptyGroupId)]: 'spa' },
      categories: { 测试待删空类: 'spa', 脏旧停用分类: 'spa' },
      items: { [String(earItemId)]: 'spa', [String(scrubItemId)]: 'scrub_fixed' },
    });
    expect(savedMixed.status, JSON.stringify(savedMixed.body)).toBe(200);
    const pm = savedMixed.body.current.rules.perMinute!;
    expect(pm.boards).toEqual([
      { key: 'spa', name: 'SPA·采耳', professional: 190, premium: 210 },
      { key: 'scrub_fixed', name: '搓澡固定', unit: 'clock', professional: 15_000, premium: 18_000 },
    ]);
    expect(pm.categoryIds).toEqual({ [String(spaGroupId)]: 'spa' });
    expect(pm.categories).toEqual({ 测试SPA板块: 'spa' });

    // 新版本已清洗掉 emptyGroupId 后，若有人再伪造陌生 ID 仍报 400
    expect(
      (
        await tryPut({
          boards: [{ key: 'spa', name: 'SPA·采耳', professional: 190, premium: 210 }],
          categoryIds: { '888888': 'spa' },
          categories: {},
          items: {},
        })
      ).status,
    ).toBe(400);
  });

  let callLineId = 0;
  let callCheckoutId = 0;

  await step('按钟固定板块：未结账预计、正常结账、0 分钟未起钟 + 审批补录时长不误拼分钟、扩钟叠加与确认全链路', async () => {
    // 1) 技师 71（专业）：未结账按钟固定单（古法搓背）→ 手机端未结账预计应为 ¥150.00 且 minutes === null
    const vFixed = await enter();
    expect((await dispatch({ visitId: vFixed, itemId: scrubItemId, tier: 'professional', technicianId: techAId, callType: 'rotation', startNow: true, expectedTotal: 26800 })).status).toBe(200);
    const sFixed = await sessionOf(vFixed);
    await served(sFixed.id, 40);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sFixed.id}/finish`)).status).toBe(200);

    const mobileUnsettled = await mobileApi<TechMobileCommissionView>(techACookie, 'GET', '/api/tech-mobile/commission?period=today');
    expect(mobileUnsettled.status, JSON.stringify(mobileUnsettled.body)).toBe(200);
    expect(mobileUnsettled.body.pendingCents).toBe(15_000);
    expect(mobileUnsettled.body.lines[0]).toMatchObject({
      settled: false,
      minutes: null,
      baseCents: 15_000,
      callBonusCents: 0,
      commissionCents: 15_000,
    });
    expect(mobileUnsettled.body.lines[0]!.formula).toContain('1 钟 × ¥150.00（搓澡固定 · 专业）= ¥150.00');

    // 结账该按钟固定单
    await pay(vFixed);

    // 2) 技师 71（专业）：同分类下另一项目（精致采耳，归按分钟板块）做 45 分钟并结账 → 45 × 190 = 8550 分
    const vEar = await enter();
    expect((await dispatch({ visitId: vEar, itemId: earItemId, tier: 'professional', technicianId: techAId, callType: 'rotation', startNow: true, expectedTotal: 19800 })).status).toBe(200);
    const sEar = await sessionOf(vEar);
    await served(sEar.id, 45);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sEar.id}/finish`)).status).toBe(200);
    await pay(vEar);

    // 3) 技师 71（专业）：按钟固定单 0 分钟未起钟结账 + 后台审批补录 40 分钟 → 照算 ¥150.00、minutes === null、绝不拼「补录时长 40 分钟」
    const vZero = await enter();
    expect((await dispatch({ visitId: vZero, itemId: scrubItemId, tier: 'professional', technicianId: techAId, callType: 'rotation', startNow: false, expectedTotal: 26800 })).status).toBe(200);
    const sZero = await sessionOf(vZero);
    await pay(vZero, [sZero.sessionNo]);
    const adj = await api<DurationAdjustRecord>(ctx.app, wellnessLeadCookie, 'POST', '/api/technician-admin/duration-adjustments', {
      clientKey: randomUUID(),
      sessionId: sZero.id,
      adjustedMinutes: 40,
      reason: '核验按钟固定板块不误拼补录时长',
    });
    expect(adj.status, JSON.stringify(adj.body)).toBe(200);

    // 4) 技师 71（专业）：按钟固定扩钟单 → 建议金额 15000 + 3000 = 18000，进入扩钟待确认页，确认改为 20000
    const vCall = await enter();
    expect((await dispatch({ visitId: vCall, itemId: scrubItemId, tier: 'professional', technicianId: techAId, callType: 'call', startNow: true, expectedTotal: 26800 })).status).toBe(200);
    const sCall = await sessionOf(vCall);
    await served(sCall.id, 40);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sCall.id}/finish`)).status).toBe(200);
    callCheckoutId = (await pay(vCall)).id;

    const callList = await api<CommissionCallList>(ctx.app, ctx.owner, 'GET', `/api/admin/technicians/commission/calls?from=${date}&to=${date}`);
    expect(callList.status, JSON.stringify(callList.body)).toBe(200);
    expect(callList.body.rows).toHaveLength(1);
    const callRow = callList.body.rows[0]!;
    callLineId = callRow.lineId;
    expect(callRow).toMatchObject({ status: 'pending', suggested: 18_000, minutes: null });
    expect(callRow.formula).toContain('1 钟 × ¥150.00（搓澡固定 · 专业）= ¥150.00 + 扩钟提成 1 × ¥30.00 = ¥180.00');

    // 确认扩钟提成为 ¥200.00
    const conf = await api(ctx.app, ctx.owner, 'POST', `/api/admin/technicians/commission/calls/${callLineId}/confirm`, {
      clientKey: randomUUID(),
      amount: 20_000,
      reason: '按钟固定扩钟实发确认',
      previousId: null,
    });
    expect(conf.status, JSON.stringify(conf.body)).toBe(200);

    // 5) 技师 72（资深）：SPA 整类归按分钟板块（60 分钟 × ¥2.10 = ¥126.00），验证同一技师同日混算旧版与新版
    const vSpa = await enter();
    expect((await dispatch({ visitId: vSpa, itemId: spaItemId, tier: 'premium', technicianId: techBId, callType: 'rotation', startNow: true, expectedTotal: 49800 })).status).toBe(200);
    const sSpa = await sessionOf(vSpa);
    await served(sSpa.id, 60);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sSpa.id}/finish`)).status).toBe(200);
    await pay(vSpa);

    // 校验 71 号技师全口径汇总：15000 (正常按钟) + 8550 (采耳按分钟) + 15000 (0分补录按钟) + 20000 (确认扩钟) = 58550 分
    const perf = await api<TechPerformance>(ctx.app, wellnessLeadCookie, 'GET', `/api/technician-admin/performance?from=${date}&to=${date}`);
    expect(perf.status, JSON.stringify(perf.body)).toBe(200);
    expect(perf.body.boards).toContain('SPA·采耳');
    expect(perf.body.boards).toContain('搓澡固定');
    const row71 = perf.body.rows.find((r) => r.techNo === '71')!;
    expect(row71).toMatchObject({
      clocks: 4,
      commission: 58_550,
      pending: 0,
      byBoard: { 'SPA·采耳': 8550, 搓澡固定: 50_000 },
    });

    // 技师手机端已结账明细：按钟固定行 minutes === null，按分钟行 minutes === 45，且不含「补录时长」字样
    const mobileSettled = await mobileApi<TechMobileCommissionView>(techACookie, 'GET', '/api/tech-mobile/commission?period=today');
    expect(mobileSettled.status).toBe(200);
    expect(mobileSettled.body.settledCents).toBe(58_550);
    const scrubLines = mobileSettled.body.lines.filter((l) => l.itemName.startsWith('古法搓背'));
    expect(scrubLines).toHaveLength(3);
    expect(scrubLines.every((l) => l.minutes === null)).toBe(true);
    expect(scrubLines.every((l) => !l.formula.includes('补录时长'))).toBe(true);
    const earLine = mobileSettled.body.lines.find((l) => l.itemName.startsWith('精致采耳'))!;
    expect(earLine).toMatchObject({ minutes: 45, commissionCents: 8550 });

    // CSV 与 Excel 导出：按钟固定行实际分钟与补录时长均为空，公式不拼补录时长
    const csvRes = await ctx.app.inject({ method: 'GET', url: `/api/reports/technicians/commission.csv?from=${date}&to=${date}`, headers: { cookie: ctx.owner } });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).not.toContain('补录时长 40 分钟');

    const xlsxRes = await ctx.app.inject({ method: 'GET', url: `/api/reports/technicians/commission.xlsx?from=${date}&to=${date}`, headers: { cookie: ctx.owner } });
    expect(xlsxRes.statusCode).toBe(200);
    const sheet = readSheet({ xlsxBase64: xlsxRes.rawPayload.toString('base64') });
    const idxItem = sheet.header.indexOf('项目');
    const idxMin = sheet.header.indexOf('实际分钟');
    const idxAdj = sheet.header.indexOf('补录时长');
    const idxTech = sheet.header.indexOf('技师工号');
    const xlsxScrub71 = sheet.rows.filter((r) => r.cells[idxTech] === '71' && (r.cells[idxItem] ?? '').startsWith('古法搓背'));
    expect(xlsxScrub71).toHaveLength(3);
    expect(xlsxScrub71.every((r) => r.cells[idxMin] === '' && r.cells[idxAdj] === '')).toBe(true);
  });

  await step('OA 工资表一键拉取技师提成含混配板块金额，反结账与历史旧版本严格隔离且正负相抵', async () => {
    const tplRes = await api<PayslipTemplate>(ctx.app, hrLeadCookie, 'POST', '/api/oa/payroll/templates', {
      name: '混配板块工资条',
      fields: [
        { label: '技师提成', kind: 'money' },
        { label: '实发合计', kind: 'money', net: true },
      ],
    });
    expect(tplRes.status, JSON.stringify(tplRes.body)).toBe(201);
    const commFieldKey = tplRes.body.fields.find((f) => f.label === '技师提成')!.key;

    const batchRes = await api<PayrollBatchSummary>(ctx.app, hrLeadCookie, 'POST', '/api/oa/payroll/batches', {
      month: date.slice(0, 7),
      title: '混配板块提成测试工资',
      templateId: tplRes.body.id,
    });
    expect(batchRes.status, JSON.stringify(batchRes.body)).toBe(201);
    const batchId = batchRes.body.id;

    const prev = await api<PayrollTechCommissionPreview>(ctx.app, hrLeadCookie, 'GET', `/api/oa/payroll/batches/${batchId}/tech-commission/preview`);
    expect(prev.status, JSON.stringify(prev.body)).toBe(200);
    expect(prev.body.matched.find((m) => m.staffId === techAStaffId)).toMatchObject({ clocks: 4, commissionCents: 58_550, pendingCallCents: 0 });

    const pull = await api<PayrollTechCommissionPullResult>(ctx.app, hrLeadCookie, 'POST', `/api/oa/payroll/batches/${batchId}/tech-commission/pull`, {
      fieldKey: commFieldKey,
      overwriteNonEmpty: true,
    });
    expect(pull.status, JSON.stringify(pull.body)).toBe(200);
    const detail = await api<PayrollBatchDetail>(ctx.app, hrLeadCookie, 'GET', `/api/oa/payroll/batches/${batchId}`);
    expect(detail.body.slips.find((s) => s.staffId === techAStaffId)?.values[commFieldKey]).toBe(58_550);

    // 反结账按钟固定扩钟单 → 71 号精确扣回 20000 分，剩 38550 分
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${callCheckoutId}/void`, { reason: '按钟固定扩钟反结账' })).status).toBe(200);
    const repAfterCallVoid = await api<TechnicianReport>(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${date}&to=${date}`);
    expect(repAfterCallVoid.body.rows.find((r) => r.techNo === '71')?.commission?.total).toBe(38_550);

    // 历史旧版本结账单（技师 72，旧版 40 × 210 = 8400 分 + 新版 SPA 60 × 210 = 12600 分 = 21000 分）不受新按钟固定版本影响，反结账旧单后精准余 12600 分
    expect(repAfterCallVoid.body.rows.find((r) => r.techNo === '72')?.commission?.total).toBe(21_000);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${legacyCheckoutId}/void`, { reason: '旧版本反结账核对' })).status).toBe(200);
    const repAfterLegacyVoid = await api<TechnicianReport>(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${date}&to=${date}`);
    expect(repAfterLegacyVoid.body.rows.find((r) => r.techNo === '72')?.commission?.total).toBe(12_600);
  });
});

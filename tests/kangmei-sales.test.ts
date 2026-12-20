// 康美部员工出单项目数据统计与多场景提成计算（店主 2026-12-19 确认方案）端到端集成测试：
//   ① 权限强控：普通康美员工（kangmei.staff）调用汇总、明细、试算、导出、规则写入全部 403；
//      康美部负责人（kangmei.lead）可查汇总、明细、试算与导出，写规则 403；店主全权通过；
//   ② 业务口径：康美开房首单归属开单员；房内加项目留空继承首单、填工号独立归属（bill_line_sellers）；
//      房态写入技师「提成人 / 扩钟人」（room_credit_marks）绝不影响康美员工出单统计；
//      单项打折下默认挂账原价照常提成；反结账冲回正负相抵；在店未结账单独列在 unsettled；
//   ③ 规则版本与试算：保存新版本不影响历史已结账单；在线试算不写库；
//   ④ 三类导出 CSV（13 列汇总无钟数、逐笔明细、项目分析）与操作审计落盘；
//   ⑤ 迁移 1026 回滚与重跑验证。

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_KANGMEI_RULES, type KangmeiCommissionSettings, type KangmeiRuleOpLookup, type KangmeiSalesSummary, type KangmeiStaffDetailResult } from '@shared/kangmei-sales';
import { migrate, splitSimpleStatements } from '../src/server/migrate';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let kmLeadCookie = '';
let kmStaffCookie = '';
let space1 = 0;
let space2 = 0;
let space3 = 0;
let space4 = 0;
let itemHigh = 0;
let itemMid = 0;
let tech1 = 0;
let tech2 = 0;
let tagSeq = 0;
let businessDate = '';

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S801,SPA,2,合成SPA甲,,合成 S801,',
  'L3,S,S802,SPA,2,合成SPA乙,,合成 S802,',
  'L3,S,S803,SPA,2,合成SPA丙,,合成 S803,',
  'L3,S,S804,SPA,2,合成SPA丁,,合成 S804,',
].join('\r\n');

const nextTag = async () => {
  tagSeq += 1;
  const code = `K${String(tagSeq).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { tagCode: code, visitId: r.body.visits[0].id as number };
};

const roomBoard = async () =>
  (await api(ctx.app, ctx.owner, 'GET', '/api/room-center')).body as {
    rooms: { spaceId: number | null; version: number; guests: { visitId: number; sessions: { id: number; status: string }[] }[] }[];
  };
const roomVersion = async (id: number) => (await roomBoard()).rooms.find((r) => r.spaceId === id)?.version ?? 0;

const finishRoomSessions = async (id: number) => {
  const room = (await roomBoard()).rooms.find((r) => r.spaceId === id);
  if (!room) return;
  for (const g of room.guests) for (const s of g.sessions) if (s.status !== 'done') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
};

const checkoutVisit = async (visitId: number) => {
  const preview = (await api(ctx.app, ctx.owner, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as { totalAmount: number; lineDiscountAmount: number };
  const due = preview.totalAmount - (preview.lineDiscountAmount ?? 0);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: preview.totalAmount,
    ...(preview.lineDiscountAmount ? { expectedLineDiscount: preview.lineDiscountAmount } : {}),
    payments: [{ method: 'cash', amount: due }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { id: number; checkoutNo: string };
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 })).status).toBe(200);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  const spaces = ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as { spaces: { id: number; code: string }[] }).spaces;
  space1 = spaces.find((s) => s.code === 'S801')!.id;
  space2 = spaces.find((s) => s.code === 'S802')!.id;
  space3 = spaces.find((s) => s.code === 'S803')!.id;
  space4 = spaces.find((s) => s.code === 'S804')!.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const rcRules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as Record<string, unknown>;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rcRules, tagCheck: false })).status).toBe(200);

  // 建两个康美项目
  const r1 = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, name: '海蓝之谜抗衰面部护理', category: 'SPA面护', durationMinutes: 90, price: 200_000 });
  expect(r1.status, JSON.stringify(r1.body)).toBe(200);
  itemHigh = (r1.body.items as { id: number; name: string }[]).find((i) => i.name === '海蓝之谜抗衰面部护理')!.id;

  const r2 = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, name: '瑞典式深度舒压SPA', category: 'SPA身体', durationMinutes: 70, price: 60_000 });
  expect(r2.status, JSON.stringify(r2.body)).toBe(200);
  itemMid = (r2.body.items as { id: number; name: string }[]).find((i) => i.name === '瑞典式深度舒压SPA')!.id;

  // 建两位技师并签到
  for (const [no, name] of [
    ['81', '技师八一'],
    ['82', '技师八二'],
  ] as const) {
    const tr = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name, gender: 'female', grade: 'professional' });
    expect(tr.status, JSON.stringify(tr.body)).toBe(200);
    const tid = (tr.body.technicians as { id: number; techNo: string }[]).find((t) => t.techNo === no)!.id;
    if (no === '81') tech1 = tid;
    else tech2 = tid;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/clockroom/technicians/${tid}/state`, { action: 'sign_in' })).status).toBe(200);
  }

  // 建康美部负责人账号（kmlead）与康美部普通员工账号（kmstaff）
  const mkLead = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'kmlead', displayName: '康美主管', position: 'kangmei.lead', password: PASSWORD });
  expect(mkLead.status, JSON.stringify(mkLead.body)).toBe(201);
  const mkStaff = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'kmstaff', displayName: '康美专员', position: 'kangmei.staff', password: PASSWORD });
  expect(mkStaff.status, JSON.stringify(mkStaff.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username IN ('kmlead', 'kmstaff')`;

  kmLeadCookie = await login(ctx.app, 'kmlead');
  kmStaffCookie = await login(ctx.app, 'kmstaff');
  businessDate = (await api(ctx.app, ctx.owner, 'GET', '/api/clockroom')).body.businessDate as string;
}, 90_000);

afterAll(async () => ctx?.close());

describe('康美部员工出单统计与多场景提成（集成）', () => {
  it('权限硬隔离：普通康美员工全部 403，康美负责人可看可导但不能改规则，店主可改规则', async () => {
    // 康美部普通员工（kangmei.staff）全部被拦
    for (const [method, url, body] of [
      ['GET', `/api/kangmei/sales/summary?from=${businessDate}&to=${businessDate}`, undefined],
      ['GET', `/api/kangmei/sales/staff/kmlead/lines?from=${businessDate}&to=${businessDate}`, undefined],
      ['GET', `/api/kangmei/sales/export.csv?kind=summary&from=${businessDate}&to=${businessDate}`, undefined],
      ['POST', '/api/kangmei/sales/simulate', { from: businessDate, to: businessDate, rules: DEFAULT_KANGMEI_RULES }],
      ['GET', '/api/admin/kangmei/commission-rules', undefined],
      ['PUT', '/api/admin/kangmei/commission-rules', { clientKey: randomUUID(), rules: DEFAULT_KANGMEI_RULES, note: '越权测试' }],
    ] as const) {
      const res = await api(ctx.app, kmStaffCookie, method, url, body);
      expect(res.status, `${method} ${url} 应对普通员工返回 403`).toBe(403);
    }

    // 康美部负责人（kangmei.lead）可查看汇总、规则只读与导出，但不能改规则
    expect((await api(ctx.app, kmLeadCookie, 'GET', `/api/kangmei/sales/summary?from=${businessDate}&to=${businessDate}`)).status).toBe(200);
    expect((await api(ctx.app, kmLeadCookie, 'GET', '/api/admin/kangmei/commission-rules')).status).toBe(200);
    expect((await api(ctx.app, kmLeadCookie, 'PUT', '/api/admin/kangmei/commission-rules', { clientKey: randomUUID(), rules: DEFAULT_KANGMEI_RULES, note: '无权修改' })).status).toBe(403);

    // 店主发布 v1 规则（带 clientKey 幂等键 + expectedVersionId 乐观并发校验）：指定海蓝之谜 8%，其余按价格区间（¥500-999 为 4%），加项目默认继承首单支持独立指定，挂账原价，分段算
    const v1Key = randomUUID();
    const v1Rules = {
      ...DEFAULT_KANGMEI_RULES,
      mode: 'combined' as const,
      baseKind: 'list' as const,
      volumeCalc: 'progressive' as const,
      itemRules: [{ itemId: itemHigh, rateBp: 800, countForVolume: true }],
      volumeTiers: [
        { minCount: 1, maxCount: 1, rateBp: 0, label: 'L0 基础' },
        { minCount: 2, maxCount: null, rateBp: 100, label: 'L1 达标' },
      ],
    };
    const put = await api<KangmeiCommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/kangmei/commission-rules', {
      clientKey: v1Key,
      expectedVersionId: null,
      rules: v1Rules,
      note: '测试首版规则',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.current.id).toBeGreaterThan(0);
    expect(put.body.history).toHaveLength(1);

    // 同一 clientKey + 相同内容重提：幂等返回，不新增重复版本
    const replay = await api<KangmeiCommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/kangmei/commission-rules', {
      clientKey: v1Key,
      expectedVersionId: null,
      rules: v1Rules,
      note: '测试首版规则',
    });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.history).toHaveLength(1);
    expect(replay.body.current.id).toBe(put.body.current.id);

    // 同一 clientKey + 不同内容重提：拒绝 409 IDEMPOTENCY_CONFLICT
    const mismatch = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/kangmei/commission-rules', {
      clientKey: v1Key,
      expectedVersionId: null,
      rules: { ...v1Rules, defaultRateBp: 500 },
      note: '篡改内容',
    });
    expect(mismatch.status).toBe(409);

    // 过期的 expectedVersionId（并发已被更新）：拒绝 409 KANGMEI_RULES_CONFLICT
    const stale = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/kangmei/commission-rules', {
      clientKey: randomUUID(),
      expectedVersionId: null,
      rules: { ...v1Rules, defaultRateBp: 500 },
      note: '基于旧版本保存',
    });
    expect(stale.status).toBe(409);

    // 按操作编号查回结果待确认
    const lookupHit = await api<KangmeiRuleOpLookup>(ctx.app, ctx.owner, 'GET', `/api/admin/kangmei/commission-rules/ops/${v1Key}`);
    expect(lookupHit.status).toBe(200);
    expect(lookupHit.body.found).toBe(true);
    expect(lookupHit.body.version?.id).toBe(put.body.current.id);

    const lookupMiss = await api<KangmeiRuleOpLookup>(ctx.app, ctx.owner, 'GET', `/api/admin/kangmei/commission-rules/ops/${randomUUID()}`);
    expect(lookupMiss.status).toBe(200);
    expect(lookupMiss.body.found).toBe(false);
  });

  it('首单归属、加项目继承与独立指定、技师提成人不混入、原价抗折扣、反结账冲回、未结账单列与导出审计', async () => {
    // 客人 1：kmlead 在康美养生开房出单海蓝之谜（¥2,000），并由 kmlead 房内加项目瑞典SPA（不填 sellerNo → 继承 kmlead）
    const g1 = await nextTag();
    const reg1 = await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${space1}/register`, {
      clientKey: randomUUID(),
      expectedVersion: await roomVersion(space1),
      tagCode: g1.tagCode,
      itemId: itemHigh,
      quantity: 1,
      technicianId: tech1,
      callType: 'designated',
      sellerNo: 'kmlead',
      start: 'now',
      expectedTotal: 200_000,
    });
    expect(reg1.status, JSON.stringify(reg1.body)).toBe(200);

    // 历史表 room_credit_marks 里存在技师侧「提成人 = kmstaff」记录，证明绝不影响康美员工出单归属（仍归 kmlead）
    const [regRow] = await ctx.sql<{ id: number }[]>`SELECT id FROM room_registrations WHERE visit_id = ${g1.visitId} ORDER BY id DESC LIMIT 1`;
    await ctx.sql`
      INSERT INTO room_credit_marks (client_key, registration_id, session_id, kind, person_no, person_name, created_by)
      VALUES (${randomUUID()}, ${Number(regRow!.id)}, NULL, 'commission', 'kmstaff', '康美专员', ${ctx.ownerId})`;

    // 房内加项目 1：不传 sellerNo → 默认继承首单开单员 kmlead（成为 kmlead 的第 2 单，触发 L1 分段 +1%，4% + 1% = 5%）
    const addInherit = await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${space1}/add-item`, {
      clientKey: randomUUID(),
      visitId: g1.visitId,
      itemId: itemMid,
      quantity: 1,
      technicianId: tech2,
      callType: 'designated',
      start: 'now',
      expectedTotal: 60_000,
    });
    expect(addInherit.status, JSON.stringify(addInherit.body)).toBe(200);

    // 给首单挂一笔 75 折单项折扣（¥2,000 → ¥1,500），核验挂账原价口径下不扣员工提成
    const [highLine] = await ctx.sql<{ id: number }[]>`SELECT id FROM bill_lines WHERE item_id = ${itemHigh} ORDER BY id DESC LIMIT 1`;
    const disc = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${highLine!.id}/discount`, {
      clientKey: randomUUID(),
      rate: 75,
      reason: '老客礼遇优惠',
    });
    expect(disc.status, JSON.stringify(disc.body)).toBe(200);

    // 客人 1 项目下钟并结账
    await finishRoomSessions(space1);
    const ck1 = await checkoutVisit(g1.visitId);

    // 客人 2：在房间 KS02 由 kmlead 开房出单，但房内加项目时显式指定 sellerNo = 'kmstaff'（独立指定归 kmstaff），且客人 2 暂不结账（测试在店待结账预计口径）
    const g2 = await nextTag();
    const reg2 = await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${space2}/register`, {
      clientKey: randomUUID(),
      expectedVersion: await roomVersion(space2),
      tagCode: g2.tagCode,
      itemId: itemHigh,
      quantity: 1,
      technicianId: tech1,
      callType: 'designated',
      sellerNo: 'kmlead',
      start: 'now',
      expectedTotal: 200_000,
    });
    expect(reg2.status, JSON.stringify(reg2.body)).toBe(200);

    const addOverride = await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${space2}/add-item`, {
      clientKey: randomUUID(),
      visitId: g2.visitId,
      itemId: itemMid,
      quantity: 1,
      technicianId: tech2,
      callType: 'designated',
      sellerNo: 'kmstaff',
      start: 'now',
      expectedTotal: 60_000,
    });
    expect(addOverride.status, JSON.stringify(addOverride.body)).toBe(200);

    // 核对汇总（kmLeadCookie 康美部负责人查看）
    const sumRes = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'GET', `/api/kangmei/sales/summary?from=${businessDate}&to=${businessDate}`);
    expect(sumRes.status, JSON.stringify(sumRes.body)).toBe(200);
    const leadRow = sumRes.body.staffRows.find((r) => r.sellerKey === 'kmlead')!;
    const staffRow = sumRes.body.staffRows.find((r) => r.sellerKey === 'kmstaff')!;

    // kmlead 已结账 2 单：第 1 单海蓝之谜 200000 × 8% = 16000（折扣不影响挂账原价）；第 2 单加项继承首单 60000 × (4% + 1%分段) = 3000 → 合计 19000 分
    expect(leadRow.orderCount).toBe(2);
    expect(leadRow.amount).toBe(260_000);
    expect(leadRow.baseCommission).toBe(18_400);
    expect(leadRow.bonusCommission).toBe(600);
    expect(leadRow.totalCommission).toBe(19_000);
    // kmlead 在店待结 1 单（客人 2 首单 200000，第 3 单 L1 +1% → 9% = 18000）
    expect(leadRow.unsettled).toMatchObject({ orderCount: 1, amount: 200_000, totalCommission: 18_000 });

    // kmstaff 已结账 0 单（技师提成人 room_credit_marks 绝未混入！），在店待结 1 单（加项目独立指定 60000 × 4% = 2400）
    expect(staffRow.orderCount).toBe(0);
    expect(staffRow.totalCommission).toBe(0);
    expect(staffRow.unsettled).toMatchObject({ orderCount: 1, amount: 60_000, totalCommission: 2_400 });

    // 核对个人逐笔明细抽屉接口
    const detail = await api<KangmeiStaffDetailResult>(ctx.app, kmLeadCookie, 'GET', `/api/kangmei/sales/staff/kmstaff/lines?from=${businessDate}&to=${businessDate}`);
    expect(detail.status).toBe(200);
    expect(detail.body.lines).toHaveLength(1);
    expect(detail.body.lines[0]!.source).toBe('add_override');
    expect(detail.body.lines[0]!.settled).toBe(false);

    // 核对三类导出 CSV 与审计留痕
    const expSum = await ctx.app.inject({ method: 'GET', url: `/api/kangmei/sales/export.csv?kind=summary&from=${businessDate}&to=${businessDate}&sellers=kmlead`, headers: { cookie: kmLeadCookie } });
    expect(expSum.statusCode).toBe(200);
    expect(expSum.body).toContain('有效出单数');
    expect(expSum.body).not.toContain('钟数');
    expect(expSum.body).toContain('康美主管');

    const expLines = await ctx.app.inject({ method: 'GET', url: `/api/kangmei/sales/export.csv?kind=lines&from=${businessDate}&to=${businessDate}`, headers: { cookie: kmLeadCookie } });
    expect(expLines.statusCode).toBe(200);
    expect(expLines.body).toContain('加项独立指定');

    const expItems = await ctx.app.inject({ method: 'GET', url: `/api/kangmei/sales/export.csv?kind=items&from=${businessDate}&to=${businessDate}`, headers: { cookie: kmLeadCookie } });
    expect(expItems.statusCode).toBe(200);
    expect(expItems.body).toContain('海蓝之谜抗衰面部护理');

    const [auditRow] = await ctx.sql<{ c: number }[]>`SELECT count(*)::int AS c FROM audit_logs WHERE action = 'export' AND target_type = 'kangmei_sales'`;
    expect(auditRow!.c).toBe(3);

    // 核对在线试算（改折后实收口径，不落库）
    const sim = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'POST', '/api/kangmei/sales/simulate', {
      from: businessDate,
      to: businessDate,
      rules: {
        ...DEFAULT_KANGMEI_RULES,
        mode: 'combined',
        baseKind: 'net',
        volumeCalc: 'progressive',
        itemRules: [{ itemId: itemHigh, rateBp: 800, countForVolume: true }],
        volumeTiers: [
          { minCount: 1, maxCount: 1, rateBp: 0, label: 'L0 基础' },
          { minCount: 2, maxCount: null, rateBp: 100, label: 'L1 达标' },
        ],
      },
    });
    expect(sim.status).toBe(200);
    expect(sim.body.simulated).toBe(true);
    // 折后实收：150000 × 8% = 12000 + 60000 × 5% = 3000 = 15000
    expect(sim.body.staffRows.find((r) => r.sellerKey === 'kmlead')!.totalCommission).toBe(15_000);

    // 反结账客人 1 → kmlead 已结账净出单与净提成归零（正负完全相抵）
    const voidRes = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${ck1.id}/void`, { reason: '测试反结账冲回' });
    expect(voidRes.status, JSON.stringify(voidRes.body)).toBe(200);
    const afterVoid = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'GET', `/api/kangmei/sales/summary?from=${businessDate}&to=${businessDate}`);
    const leadAfter = afterVoid.body.staffRows.find((r) => r.sellerKey === 'kmlead')!;
    expect(leadAfter.orderCount).toBe(0);
    expect(leadAfter.amount).toBe(0);
    expect(leadAfter.totalCommission).toBe(0);
  });

  it('回归核验：先休息登记（session_id=NULL）不抢归属、整单优惠扣净额、跨日种子遵循 countForVolume、跨月反结账原额冲回', async () => {
    const day1 = '2026-11-01';
    const day2 = '2026-11-02';
    const nextMonthDay1 = '2026-12-01';

    // 先把上一个用例在店待结客人（space2）的钟单下钟，释放技师 81
    await finishRoomSessions(space2);

    try {
      // 1. 设为 2026-11-01：客人 3 同一次来访先有一条已结束的大厅休息登记（session_id IS NULL，操作人 clerk 非康美部），再由 kmlead 登记海蓝之谜
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-01T08:00:00Z') });
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/clockroom/technicians/${tech1}/state`, { action: 'sign_in' })).status).toBe(200);
      const g3 = await nextTag();
      await ctx.sql`
        INSERT INTO room_registrations (space_id, visit_id, session_id, kind, status, close_kind, seller_no, seller_name, opened_by, opened_at, closed_by, closed_at, open_key)
        VALUES (${space3}, ${g3.visitId}, NULL, 'rest', 'closed', 'checkout', 'clerk', '前台测试', ${ctx.ownerId}, now() - interval '10 minutes', ${ctx.ownerId}, now() - interval '5 minutes', ${randomUUID()})`;

      const reg3 = await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${space3}/register`, {
        clientKey: randomUUID(),
        expectedVersion: await roomVersion(space3),
        tagCode: g3.tagCode,
        itemId: itemHigh,
        quantity: 1,
        technicianId: tech1,
        callType: 'designated',
        sellerNo: 'kmlead',
        start: 'now',
        expectedTotal: 200_000,
      });
      expect(reg3.status, JSON.stringify(reg3.body)).toBe(200);
      await finishRoomSessions(space3);

      // 使用真实结账接口 + 整单优惠（¥1,000）结账客人 3
      const prev3 = (await api(ctx.app, ctx.owner, 'GET', `/api/frontdesk/checkout-preview?ids=${g3.visitId}`)).body as { totalAmount: number };
      const grant = await api(ctx.app, ctx.owner, 'POST', '/api/auth/authorize', {
        purpose: 'checkout_discount',
        scope: { visitIds: [g3.visitId], amount: 100_000, reason: '测试整单优惠' },
        mode: 'password',
        username: 'owner',
        password: PASSWORD,
      });
      expect(grant.status, JSON.stringify(grant.body)).toBe(200);
      const ck3Res = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkouts', {
        clientKey: randomUUID(),
        visitIds: [g3.visitId],
        expectedTotal: prev3.totalAmount,
        payments: [
          { method: 'discount', amount: 100_000, grantId: grant.body.grantId },
          { method: 'cash', amount: prev3.totalAmount - 100_000 },
        ],
      });
      expect(ck3Res.status, JSON.stringify(ck3Res.body)).toBe(200);

      // 核验归属严格命中 kmlead（绝不被 session_id IS NULL 的 rest 记录截胡），原价口径 ¥2,000 × 8% = 16,000 分
      const sum3 = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'GET', `/api/kangmei/sales/summary?from=${day1}&to=${day1}`);
      expect(sum3.status, JSON.stringify(sum3.body)).toBe(200);
      const lead3 = sum3.body.staffRows.find((r) => r.sellerKey === 'kmlead')!;
      expect(lead3.orderCount).toBe(1);
      expect(lead3.amount).toBe(200_000);

      // 核验折后实收口径下，整单优惠 ¥1,000 被准确分摊扣减
      const expectedNet = Math.round(200_000 * ((prev3.totalAmount - 100_000) / prev3.totalAmount));
      const simNet3 = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'POST', '/api/kangmei/sales/simulate', {
        from: day1,
        to: day1,
        rules: {
          ...DEFAULT_KANGMEI_RULES,
          mode: 'combined',
          baseKind: 'net',
          itemRules: [{ itemId: itemHigh, rateBp: 800, countForVolume: true }],
        },
      });
      expect(simNet3.status).toBe(200);
      const netLead3 = simNet3.body.staffRows.find((r) => r.sellerKey === 'kmlead')!;
      expect(netLead3.amount).toBeLessThan(200_000);
      expect(Math.abs(netLead3.amount - expectedNet)).toBeLessThanOrEqual(1);
      expect(netLead3.totalCommission).toBe(Math.round((netLead3.amount * 800) / 10_000));

      // 2. 推进到 2026-11-02：客人 4 在 S804 结账一笔 itemMid（¥600）
      vi.setSystemTime(new Date('2026-11-02T08:00:00Z'));
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/clockroom/technicians/${tech1}/state`, { action: 'sign_in' })).status).toBe(200);
      const g4 = await nextTag();
      const reg4 = await api(ctx.app, ctx.owner, 'POST', `/api/room-center/rooms/${space4}/register`, {
        clientKey: randomUUID(),
        expectedVersion: await roomVersion(space4),
        tagCode: g4.tagCode,
        itemId: itemMid,
        quantity: 1,
        technicianId: tech1,
        callType: 'designated',
        sellerNo: 'kmlead',
        start: 'now',
        expectedTotal: 60_000,
      });
      expect(reg4.status, JSON.stringify(reg4.body)).toBe(200);
      await finishRoomSessions(space4);
      const ck4 = await checkoutVisit(g4.visitId);

      // 配置 itemHigh 为 countForVolume: false、L1 从第 2 单起 +1%：查 11-02 单日，月初前序种子必须跳过 11-01 的 itemHigh，故 11-02 的 itemMid 仍为 L0（bonus = 0）
      const exclRule = {
        ...DEFAULT_KANGMEI_RULES,
        mode: 'combined' as const,
        baseKind: 'list' as const,
        volumePeriod: 'month' as const,
        volumeCalc: 'progressive' as const,
        itemRules: [{ itemId: itemHigh, rateBp: 800, countForVolume: false }],
        volumeTiers: [
          { minCount: 1, maxCount: 1, rateBp: 0, label: 'L0 基础' },
          { minCount: 2, maxCount: null, rateBp: 100, label: 'L1 达标' },
        ],
      };
      const simDay2Only = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'POST', '/api/kangmei/sales/simulate', { from: day2, to: day2, rules: exclRule });
      expect(simDay2Only.status).toBe(200);
      expect(simDay2Only.body.staffRows.find((r) => r.sellerKey === 'kmlead')!.bonusCommission).toBe(0);

      // 3. 推进到 2026-12-01（跨月）：反结账 ck4（在 itemHigh 计入阶梯的规则下，ck4 在 11 月是第 2 单命中 L1 +1%，原赚 60,000 × 5% = 3,000 分）
      vi.setSystemTime(new Date('2026-12-01T08:00:00Z'));
      const voidCk4 = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${ck4.id}/void`, { reason: '跨月反结账测试' });
      expect(voidCk4.status, JSON.stringify(voidCk4.body)).toBe(200);

      const incRule = {
        ...exclRule,
        itemRules: [{ itemId: itemHigh, rateBp: 800, countForVolume: true }],
      };
      const simDec = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'POST', '/api/kangmei/sales/simulate', { from: nextMonthDay1, to: nextMonthDay1, rules: incRule });
      expect(simDec.status, JSON.stringify(simDec.body)).toBe(200);
      const decLead = simDec.body.staffRows.find((r) => r.sellerKey === 'kmlead')!;
      // 必须原额冲回 11 月第 2 单的 -3,000 分（基础 -2,400 + 阶梯 -600），绝不因 12 月桶为空仅扣 -2,400 分
      expect(decLead.orderCount).toBe(-1);
      expect(decLead.baseCommission).toBe(-2_400);
      expect(decLead.bonusCommission).toBe(-600);
      expect(decLead.totalCommission).toBe(-3_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('手动关闭提成开关（纯统计模式）：汇总/明细/导出仅统计出单数与金额，不计提成；仍可试算并一键恢复开启', async () => {
    const beforeSettings = await api<KangmeiCommissionSettings>(ctx.app, ctx.owner, 'GET', '/api/admin/kangmei/commission-rules');
    expect(beforeSettings.status).toBe(200);
    const prevRules = beforeSettings.body.current.rules;

    // 店主关闭提成计算（保留原有规则配置）
    const offRes = await api<KangmeiCommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/kangmei/commission-rules', {
      clientKey: randomUUID(),
      expectedVersionId: beforeSettings.body.current.id,
      rules: { ...prevRules, commissionEnabled: false },
      note: '暂定方案前先关闭提成仅统计出单',
    });
    expect(offRes.status, JSON.stringify(offRes.body)).toBe(200);
    expect(offRes.body.current.rules.commissionEnabled).toBe(false);

    // 汇总接口：2026-11-01 已结账单出单数与总额照常统计，提成与阶梯全部归零；当日在店未结账也只计金额不计提成
    const sumOff = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'GET', `/api/kangmei/sales/summary?from=2026-11-01&to=2026-11-01`);
    expect(sumOff.status).toBe(200);
    expect(sumOff.body.activeRules.commissionEnabled).toBe(false);
    expect(sumOff.body.totals.orderCount).toBe(1);
    expect(sumOff.body.totals.amount).toBe(200_000);
    expect(sumOff.body.totals.totalCommission).toBe(0);
    expect(sumOff.body.totals.tieredStaffCount).toBe(0);
    for (const s of sumOff.body.staffRows) {
      expect(s.totalCommission).toBe(0);
      expect(s.tierLabel).toBeNull();
    }
    const sumTodayOff = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'GET', `/api/kangmei/sales/summary?from=${businessDate}&to=${businessDate}`);
    expect(sumTodayOff.status).toBe(200);
    expect(sumTodayOff.body.totals.unsettledOrderCount).toBe(4);
    expect(sumTodayOff.body.totals.unsettledAmount).toBe(520_000);
    expect(sumTodayOff.body.totals.unsettledCommission).toBe(0);

    // 三类 CSV 导出自动切换为纯统计列（不含提成列）
    for (const [kind, mustHave, mustNotHave] of [
      ['summary', '均单价（元）', '应发提成合计'],
      ['lines', '统计金额（元）', '提成金额'],
      ['items', '均单价（元）', '提成支出总额'],
    ] as const) {
      const csvRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/kangmei/sales/export.csv?from=2026-11-01&to=2026-11-01&kind=${kind}`,
        headers: { cookie: kmLeadCookie },
      });
      expect(csvRes.statusCode).toBe(200);
      const header = csvRes.body.split('\n')[0]!;
      expect(header).toContain(mustHave);
      expect(header).not.toContain(mustNotHave);
    }

    // 即使在关闭状态下，仍可在规则沙箱用 commissionEnabled=true 试算测成本
    const simOn = await api<KangmeiSalesSummary>(ctx.app, kmLeadCookie, 'POST', '/api/kangmei/sales/simulate', {
      from: '2026-11-01',
      to: '2026-11-01',
      rules: { ...prevRules, commissionEnabled: true },
    });
    expect(simOn.status).toBe(200);
    expect(simOn.body.activeRules.commissionEnabled).toBe(true);
    expect(simOn.body.totals.totalCommission).toBeGreaterThan(0);

    // 重新开启提成：原规则配置完整保留并恢复计算
    const onRes = await api<KangmeiCommissionSettings>(ctx.app, ctx.owner, 'PUT', '/api/admin/kangmei/commission-rules', {
      clientKey: randomUUID(),
      expectedVersionId: offRes.body.current.id,
      rules: { ...offRes.body.current.rules, commissionEnabled: true },
      note: '方案敲定，恢复开启提成计算',
    });
    expect(onRes.status).toBe(200);
    expect(onRes.body.current.rules.commissionEnabled).toBe(true);
    expect(onRes.body.current.rules.itemRules).toEqual(prevRules.itemRules);
  });

  it('迁移 1026 回滚脚本可干净回滚并可再次迁移', async () => {
    const downSql = readFileSync(resolve(process.cwd(), 'docs/rollback/1026_kangmei_sales.down.sql'), 'utf8');
    await ctx.sql.begin(async (tx) => {
      for (const st of splitSimpleStatements(downSql)) await tx.unsafe(st);
    });
    const [tablesAfterDown] = await ctx.sql<{ c: number }[]>`
      SELECT count(*)::int AS c FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('kangmei_commission_rule_versions', 'bill_line_sellers')`;
    expect(tablesAfterDown!.c).toBe(0);
    const [sugAfterDown] = await ctx.sql<{ c: number }[]>`
      SELECT count(*)::int AS c FROM position_suggestions WHERE permission = 'kangmeiSales.read'`;
    expect(sugAfterDown!.c).toBe(0);

    // 重新跑迁移恢复
    await migrate(ctx.sql);
    const [tablesAfterUp] = await ctx.sql<{ c: number }[]>`
      SELECT count(*)::int AS c FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('kangmei_commission_rule_versions', 'bill_line_sellers')`;
    expect(tablesAfterUp!.c).toBe(2);
    const [sugAfterUp] = await ctx.sql<{ c: number }[]>`
      SELECT count(*)::int AS c FROM position_suggestions WHERE permission = 'kangmeiSales.read' AND position_key IN ('kangmei.lead', 'gmo')`;
    expect(sugAfterUp!.c).toBe(2);
  });
});

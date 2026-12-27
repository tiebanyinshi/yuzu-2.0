// 收银台优惠权限重构集成测试（2026-12-27，docs/CASHIER_DISCOUNT_WCP.md，WCP-D1–WCP-D7）：
//   1. 每单总额统一池：单项打折 + 单项赠送 + 门票打折/赠送 + 整单减免/打折全合并，按 WCP 四层级比例 + 可选单笔金额双封顶校验；
//   2. 多牌合并结账：授权人层级须覆盖全组累计人工优惠；先打折后退项导致基数缩水、无整单减免也拦截（MANUAL_DISCOUNT_POOL_EXCEEDED）；
//   3. WCP 权限联动：未勾 auth.discount 的部门负责人不得授权；技术支持部（tech.lead / tech.staff）排除出前台授权人名单且禁止前台授权，保留后台规则配置权；
//   4. 排除项：系统自动折扣（tier='auto'）与公司承担不占人工额度；
//   5. 券模板 & 会员折扣 stackable 开关：默认 false 与人工优惠互斥（COUPON_NOT_STACKABLE / MEMBER_DISCOUNT_NOT_STACKABLE），
//      开启 true 允许同单使用且严格不折上折（手工折行不进券/会员折；被券/会员折命中的行从人工池基数与整单减免基数中刨除），
//      服务费严格折后（CX03），部门快照与自检全绿；
//   6. 餐饮桌台结账套用 WCP 四层级双封顶与可同享券基数剔除；
//   7. 存量旧 frontdesk_rules 平滑升级至新默认值，历史 tier 行兼容。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutDetail, CheckoutPreview } from '../src/shared/checkout';
import type { CouponTemplate } from '../src/shared/coupons';
import type { FrontdeskRules, VisitDetail } from '../src/shared/frontdesk';
import type { StayDetail } from '../src/shared/rooms';
import type { UsageDetail } from '../src/shared/usages';
import { DEFAULT_WCP_DISCOUNT_POLICY, type WcpDiscountPolicy } from '../src/shared/line-discount';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { listApprovers } from '../src/server/auth/auth-quick';
import { benefitChecks } from '../src/server/modules/benefits';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, login, mapItems, PASSWORD, rechargeBody, setup, type TestContext, errCode as code } from './helpers';
import { addCouponTemplate, addItem, chargeVisit, checkinTag, checkoutPreview, frontdeskChecksOk, postCheckout, seqTag } from './desk-kit';
import { benefitKit } from './benefit-kit';
import { roomKit } from './room-kit';
import { ageUsage, setupPartyRoom } from './usage-kit';

let ctx: TestContext;
let tagNo = 0;
let frontLeadId = 0;
let frontLead = '';
let gmoCookie = '';
let hrLead = '';
let techLead = '';
let techStaff = '';
let spaItem = 0; // 保健 ¥300 (30000)
let drinkItem = 0; // 饮品 ¥200 (20000)
let bigItem = 0; // 保健 ¥501 (50100)
let dishA = 0; // 桌台热菜 ¥60 (6000)
let dishB = 0; // 桌台饮品 ¥40 (4000)
let tableId = 0;

const enter = async (opts: { memberId?: number; lines?: { itemId: number; quantity: number; price: number }[] } = {}) => {
  const { id, tagCode } = await checkinTag(ctx, seqTag('W', ++tagNo), opts.memberId ? { memberId: opts.memberId } : {});
  if (opts.lines?.length) {
    await chargeVisit(
      ctx,
      id,
      opts.lines.map(({ itemId, quantity }) => ({ itemId, quantity })),
      opts.lines.reduce((s, l) => s + l.price * l.quantity, 0),
    );
  }
  const v = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
  return { id, tagCode, billId: v.bill.id, lines: v.lines.filter((l) => l.status === 'active') };
};

const authz = (purpose: string, scope: Record<string, unknown>, username: string, who = ctx.clerk) =>
  api<{ grantId: string }>(ctx.app, who, 'POST', '/api/auth/authorize', { purpose, scope, mode: 'password', username, password: PASSWORD });

const lineDisc = (lineId: number, body: Record<string, unknown>, who = ctx.clerk) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/lines/${lineId}/discount`, { clientKey: randomUUID(), reason: '老客优惠', ...body });

const ticketDisc = (visitId: number, body: Record<string, unknown>, who = ctx.clerk) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${visitId}/ticket-discount`, { clientKey: randomUUID(), reason: '老客门票折', ...body });

const setPolicy = async (discountPolicy: WcpDiscountPolicy) => {
  const r = await api<FrontdeskRules>(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { discountPolicy });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

const allChecksOk = async () => {
  await frontdeskChecksOk(ctx);
  for (const c of await benefitChecks(ctx.sql)) {
    if (c.label.includes('自动发放')) continue;
    expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  }
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 80, width: 3, zone: 'male' })).status).toBe(200);

  // WCP 各层级账号
  frontLeadId = await createStaff(ctx.sql, { username: 'wfrontlead', displayName: '前厅负责人', role: 'duty_manager', position: 'front.lead', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'wgmo', displayName: '总经办甲', role: 'store_manager', position: 'gmo', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'whrlead', displayName: '人事负责人', role: 'duty_manager', position: 'hr.lead', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'wtechlead', displayName: '技术支持负责人', role: 'owner', position: 'tech.lead', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'wtechstaff', displayName: '技术支持员工', role: 'owner', position: 'tech.staff', password: PASSWORD, mustChangePassword: false });
  // 显式确保人事负责人没有 auth.discount，用于测试 WCP 权限联动
  await ctx.sql`UPDATE staff SET permission_adjust = '{"revoke":["auth.discount"]}'::jsonb WHERE username = 'whrlead'`;

  frontLead = await login(ctx.app, 'wfrontlead');
  gmoCookie = await login(ctx.app, 'wgmo');
  hrLead = await login(ctx.app, 'whrlead');
  techLead = await login(ctx.app, 'wtechlead');
  techStaff = await login(ctx.app, 'wtechstaff');

  spaItem = await addItem(ctx, { name: 'WCP保健项目', category: '保健', price: 30000 });
  drinkItem = await addItem(ctx, { name: 'WCP特色饮品', category: '饮品', price: 20000 });
  bigItem = await addItem(ctx, { name: 'WCP高价项目', category: '保健', price: 50100 });

  // 餐饮桌台
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: 'WCP热菜' });
  expect(st.status).toBe(200);
  const stationId = st.body.stations.find((s: { name: string }) => s.name === 'WCP热菜').id as number;
  dishA = await addItem(ctx, { name: 'WCP招牌菜', category: '热菜', price: 6000 });
  dishB = await addItem(ctx, { name: 'WCP果茶', category: '饮品', price: 4000 });
  await mapItems(ctx, [
    { id: dishA, stationId },
    { id: dishB, stationId },
  ]);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
  const tbl = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'W1', area: '大厅', seats: 4 });
  expect(tbl.status, JSON.stringify(tbl.body)).toBe(200);
  tableId = (tbl.body.tables as { id: number; name: string }[]).find((t) => t.name === 'W1')!.id;

  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, frontLead, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});

afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('1. 每单总额统一池：单项打折 + 门票打折 + 整单减免全合并校验', () => {
  it('同一张牌累计人工优惠超过部门负责人 9 折即拦，总经办 8 折可批，再超 8 折须总裁', async () => {
    // 门票 ¥499 (49900) + 保健 ¥300 (30000) + 饮品 ¥200 (20000) = 可人工优惠原价总额 ¥999 (99900)
    // 部门负责人 9 折上限 = 9990 分；总经办 8 折上限 = 19980 分
    const v = await enter({
      lines: [
        { itemId: spaItem, quantity: 1, price: 30000 },
        { itemId: drinkItem, quantity: 1, price: 20000 },
      ],
    });
    const spaLine = v.lines.find((l) => l.name === 'WCP保健项目')!;
    const drinkLine = v.lines.find((l) => l.name === 'WCP特色饮品')!;

    // ① 部门负责人给保健行减 ¥50（累计 5000 ≤ 9990）→ 通过
    const r1 = await lineDisc(spaLine.id, { finalAmount: 25000 }, frontLead);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.manualDiscountPool).toMatchObject({ baseCents: 99900, usedCents: 5000, lineUsedCents: 5000, ticketUsedCents: 0 });

    // ② 部门负责人再给门票减 ¥40（累计 9000 ≤ 9990）→ 通过
    const r2 = await ticketDisc(v.id, { expectedAmount: 49900, finalAmount: 45900 }, frontLead);
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.manualDiscountPool).toMatchObject({ baseCents: 99900, usedCents: 9000, lineUsedCents: 5000, ticketUsedCents: 4000 });

    // ③ 部门负责人再给饮品行减 ¥10（饮品自身仅 9.5 折，但全单累计 10000 > 9990）→ 必须拦截！
    expect(code(await lineDisc(drinkLine.id, { finalAmount: 19000 }, frontLead))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    // 部门负责人授权也不行
    expect(code(await authz('line_discount', { lineId: drinkLine.id, finalAmount: 19000, reason: '合池超额' }, 'wfrontlead', frontLead))).toBe('AUTH_NOT_ALLOWED');
    // 总经办（8 折上限 19980）授权 → 通过
    const gGmo = await authz('line_discount', { lineId: drinkLine.id, finalAmount: 19000, reason: '合池超额' }, 'wgmo', frontLead);
    expect(gGmo.status, JSON.stringify(gGmo.body)).toBe(200);
    expect((await lineDisc(drinkLine.id, { finalAmount: 19000, grantId: gGmo.body.grantId }, frontLead)).status).toBe(200);

    // ④ 结账再加整单减免 ¥100（累计 20000 > 总经办 19980）→ 总经办被拒，总裁授权通过
    expect(code(await authz('checkout_discount', { visitIds: [v.id], amount: 10000, reason: '整单再减' }, 'wgmo'))).toBe('COMP_LIMIT_EXCEEDED');
    const gBoss = await authz('checkout_discount', { visitIds: [v.id], amount: 10000, reason: '整单再减' }, 'owner');
    expect(gBoss.status, JSON.stringify(gBoss.body)).toBe(200);

    const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
    expect(p.manualDiscountPool).toMatchObject({ baseCents: 99900, usedCents: 10000, lineUsedCents: 6000, ticketUsedCents: 4000 });
    const done = await postCheckout(ctx, [v.id], p.totalAmount, [
      { method: 'discount', amount: 10000, grantId: gBoss.body.grantId },
      { method: 'cash', amount: p.totalAmount - 10000 - (p.lineDiscountAmount ?? 0) },
    ]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await allChecksOk();
  });
});

describe('2. 多牌合结与退项缩水防套利', () => {
  it('合结时结账优惠授权须覆盖全组累计人工优惠（不只是当次那一笔）', async () => {
    // 牌 A：门票 ¥499 + 高价 ¥501 = ¥1000；总经办给高价行减 ¥150（15% off，在总经办 8 折内）
    const a = await enter({ lines: [{ itemId: bigItem, quantity: 1, price: 50100 }] });
    expect((await lineDisc(a.lines[0]!.id, { finalAmount: 35100 }, gmoCookie)).status).toBe(200);
    // 牌 B：门票 ¥499（未折）；全组原价总额 = 149900（总经办 8 折上限 = 29980）
    const b = await enter();
    // 若再加整单减免 ¥150（当次仅占 10%，但加上牌 A 已用 ¥150 合计 ¥300 = 30000 > 29980）→ 总经办授权必须被拦！
    expect(code(await authz('checkout_discount', { visitIds: [a.id, b.id], amount: 15000, reason: '合结再减' }, 'wgmo'))).toBe('COMP_LIMIT_EXCEEDED');
    // 减 ¥149.80（合计 29980）→ 总经办可通过
    const gOk = await authz('checkout_discount', { visitIds: [a.id, b.id], amount: 14980, reason: '合结压线' }, 'wgmo');
    expect(gOk.status, JSON.stringify(gOk.body)).toBe(200);
    const p = await checkoutPreview<CheckoutPreview>(ctx, [a.id, b.id]);
    const done = await postCheckout(ctx, [a.id, b.id], p.totalAmount, [
      { method: 'discount', amount: 14980, grantId: gOk.body.grantId },
      { method: 'cash', amount: p.totalAmount - 14980 - (p.lineDiscountAmount ?? 0) },
    ]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await allChecksOk();
  });

  it('先打折后退项导致基数缩水：即使结账不加整单减免，超标时强拦截（MANUAL_DISCOUNT_POOL_EXCEEDED）', async () => {
    // 门票 ¥499 + 饮品 ¥200 + 保健 ¥300 = ¥999（部门负责人 9 折上限 = 9990）
    const v = await enter({
      lines: [
        { itemId: drinkItem, quantity: 1, price: 20000 },
        { itemId: spaItem, quantity: 1, price: 30000 },
      ],
    });
    const drinkLine = v.lines.find((l) => l.name === 'WCP特色饮品')!;
    const spaLine = v.lines.find((l) => l.name === 'WCP保健项目')!;
    // 部门负责人给饮品减 ¥95（9500 ≤ 9990）→ 放行
    expect((await lineDisc(drinkLine.id, { finalAmount: 10500 }, frontLead)).status).toBe(200);
    // 退掉保健 ¥300：基数缩水到 49900 + 20000 = 69900，部门负责人 9 折上限降到 6990 < 已有人工优惠 9500！
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${spaLine.id}/void`, { reason: '客人不要了' })).status).toBe(200);

    const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
    const blocked = await postCheckout(ctx, [v.id], p.totalAmount, [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }]);
    expect([blocked.status, code(blocked)]).toEqual([409, 'MANUAL_DISCOUNT_POOL_EXCEEDED']);

    // 改由总经办重批该行（9500 ≤ 69900 * 20% = 13980）后可顺利结账
    expect((await lineDisc(drinkLine.id, { finalAmount: 10400 }, gmoCookie)).status).toBe(200);
    const p2 = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
    const ok = await postCheckout(ctx, [v.id], p2.totalAmount, [{ method: 'cash', amount: p2.totalAmount - (p2.lineDiscountAmount ?? 0) }]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await allChecksOk();
  });
});

describe('3. WCP 权限联动与技术支持部隔离（WCP-D7）', () => {
  it('无 auth.discount 的部门负责人不能当场授权；技术支持部排除出前台授权人名单且不得授权，保留后台配置权', async () => {
    const v = await enter({ lines: [{ itemId: spaItem, quantity: 1, price: 30000 }] });
    const lineId = v.lines[0]!.id;

    // 授权人名单：收银优惠排除技术支持部，但其他用途（如 line_void）仍可见
    const discApprovers = await listApprovers(ctx.sql, 'auth.discount', null, { excludeTechSupport: true });
    expect(discApprovers.some((a) => a.name === '技术支持负责人' || a.name === '技术支持员工')).toBe(false);
    expect(discApprovers.some((a) => a.name === '前厅负责人')).toBe(true);
    expect(discApprovers.some((a) => a.name === '总经办甲')).toBe(true);
    expect(discApprovers.some((a) => a.name === '人事负责人')).toBe(false);

    // 人事负责人（部门负责人但无 auth.discount）不能授权三种收银优惠
    expect(code(await authz('line_discount', { lineId, finalAmount: 27000, reason: '试权' }, 'whrlead'))).toBe('AUTH_NOT_ALLOWED');
    expect(code(await authz('ticket_line_discount', { visitId: v.id, finalAmount: 45000, reason: '试权' }, 'whrlead'))).toBe('AUTH_NOT_ALLOWED');
    expect(code(await authz('checkout_discount', { visitIds: [v.id], amount: 5000, reason: '试权' }, 'whrlead'))).toBe('AUTH_NOT_ALLOWED');
    // 人事负责人本人若没有被剥夺 frontdesk.checkout 仍受限，这里确保他不能当场授权给别人
    expect(hrLead).toBeTruthy();

    // 技术支持部（tech.lead / tech.staff）三种收银优惠一律禁止前台当场授权，且不可自批打折
    for (const u of ['wtechlead', 'wtechstaff']) {
      expect(code(await authz('line_discount', { lineId, finalAmount: 27000, reason: '技术支持尝试' }, u))).toBe('AUTH_NOT_ALLOWED');
      expect(code(await authz('ticket_line_discount', { visitId: v.id, finalAmount: 45000, reason: '技术支持尝试' }, u))).toBe('AUTH_NOT_ALLOWED');
      expect(code(await authz('checkout_discount', { visitIds: [v.id], amount: 5000, reason: '技术支持尝试' }, u))).toBe('AUTH_NOT_ALLOWED');
    }
    expect(code(await lineDisc(lineId, { finalAmount: 27000 }, techLead))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    expect(code(await lineDisc(lineId, { finalAmount: 27000 }, techStaff))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');

    // 技术支持部保留后台收银台规则配置权
    const save = await api<FrontdeskRules>(ctx.app, techLead, 'PUT', '/api/frontdesk/rules', { discountPolicy: DEFAULT_WCP_DISCOUNT_POLICY });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
  });
});

describe('4. 券模板 & 会员折扣「可与其他优惠同享」开关（不折上折 + CX03 服务费折后）', () => {
  let noStackTpl: CouponTemplate;
  let stackTpl: CouponTemplate;
  let mdBenefitId = 0;
  let vipMemberId = 0;

  beforeAll(async () => {
    // 降低 L1 门槛方便会员享折扣
    const mr = (await api(ctx.app, ctx.owner, 'GET', '/api/membership/rules')).body;
    const grades = (mr.grades as { thresholdCents: number; bonusBp: number }[]).map((g, i) => ({ ...g, thresholdCents: i === 0 ? 0 : i * 10000, bonusBp: 0 }));
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...mr, grades, firstRechargeMinCents: 10000, topUpMinCents: 10000 })).status).toBe(200);

    const m = await createMember(ctx, 'WCP同享会员', '19977770001');
    vipMemberId = m.id;
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(vipMemberId, 50000, 0))).status).toBe(200);

    // 建两张针对「饮品」的代金券模板：一张默认不同享，一张开启同享
    noStackTpl = await addCouponTemplate(ctx, { name: 'WCP不同享饮品券', kind: 'cash', faceValue: 5000, threshold: 0, scope: 'categories', scopeCategories: ['饮品'] });
    expect(noStackTpl.stackable).toBe(false);
    stackTpl = await addCouponTemplate(ctx, { name: 'WCP可同享饮品券', kind: 'cash', faceValue: 5000, threshold: 0, scope: 'categories', scopeCategories: ['饮品'], stackable: true });
    expect(stackTpl.stackable).toBe(true);

    // 发券后仍允许修改「可与其他优惠同享」并写审计
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/members/${vipMemberId}/coupons`, { clientKey: randomUUID(), templateId: stackTpl.id, quantity: 3, reason: '测试' })).status).toBe(201);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/members/${vipMemberId}/coupons`, { clientKey: randomUUID(), templateId: noStackTpl.id, quantity: 2, reason: '测试' })).status).toBe(201);
    const baseTplFields = {
      name: stackTpl.name,
      kind: stackTpl.kind,
      faceValue: stackTpl.faceValue,
      threshold: stackTpl.threshold,
      scope: stackTpl.scope,
      scopeCategories: stackTpl.scopeCategories,
      validity: stackTpl.validity,
      validDays: stackTpl.validDays,
    };
    const upd = await api<CouponTemplate>(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${stackTpl.id}`, { ...baseTplFields, expectedVersion: stackTpl.version, stackable: false });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect(upd.body.stackable).toBe(false);
    const upd2 = await api<CouponTemplate>(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${stackTpl.id}`, { ...baseTplFields, expectedVersion: upd.body.version, stackable: true });
    expect(upd2.status, JSON.stringify(upd2.body)).toBe(200);
    expect(upd2.body.stackable).toBe(true);

    // 导入内置权益目录，配置折扣类权益（QY-011）用于测试 stackable=false 与 stackable=true
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/benefits/import')).status).toBe(200);
    const qy11 = await benefitKit(() => ctx).byCode('QY-011');
    expect(qy11.stackable).toBe(false);
    mdBenefitId = qy11.id;
  });

  const updateMdBenefit = async (patch: { discountTarget: 'bill' | 'ticket'; quantity: number; stackable: boolean; status?: 'published' | 'paused' }) => {
    const kit = benefitKit(() => ctx);
    const updated = await kit.edit('QY-011', {
      startGrade: 1,
      startTier: 0,
      quantity: patch.quantity,
      tierQuantities: [],
      discountTarget: patch.discountTarget,
      stackable: patch.stackable,
      weekdays: [],
      monthDays: [],
    });
    expect(updated.stackable).toBe(patch.stackable);
    if (patch.status && updated.status !== patch.status) {
      const st = await kit.setStatus('QY-011', patch.status);
      expect(st.status, JSON.stringify(st.body)).toBe(200);
    }
  };

  const pauseMdBenefit = async () => {
    const kit = benefitKit(() => ctx);
    const cur = await kit.byCode('QY-011');
    if (cur.status !== 'paused') {
      const st = await kit.setStatus('QY-011', 'paused');
      expect(st.status, JSON.stringify(st.body)).toBe(200);
    }
  };

  it('未开同享的券与会员折扣：本单有任意人工优惠时整单不可用，服务端强拦截', async () => {
    await updateMdBenefit({ discountTarget: 'bill', quantity: 85, stackable: false, status: 'published' });
    try {
      const v = await enter({
        memberId: vipMemberId,
        lines: [
          { itemId: spaItem, quantity: 1, price: 30000 },
          { itemId: drinkItem, quantity: 1, price: 20000 },
        ],
      });
      const spaLine = v.lines.find((l) => l.name === 'WCP保健项目')!;
      // 部门负责人给保健行打 9 折（人工优惠 3000）
      expect((await lineDisc(spaLine.id, { finalAmount: 27000 }, frontLead)).status).toBe(200);

      const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
      const blockedCoupon = p.storeCoupons!.find((c) => c.templateName === 'WCP不同享饮品券')!;
      expect(blockedCoupon.usable).toBe(false);
      expect(blockedCoupon.reason).toContain('未开启「可与其他优惠同享」');
      expect(p.memberDiscounts ?? []).toHaveLength(0);
      expect(p.blockedMemberDiscounts?.some((b) => b.benefitId === mdBenefitId)).toBe(true);

      // 服务端强拦截：硬传不同享券 → COUPON_NOT_STACKABLE
      const tryCoupon = await postCheckout(ctx, [v.id], p.totalAmount, [
        { method: 'store_coupon', code: blockedCoupon.code, amount: 5000 },
        { method: 'cash', amount: p.totalAmount - 3000 - 5000 },
      ]);
      expect(code(tryCoupon)).toBe('COUPON_NOT_STACKABLE');

      // 服务端强拦截：硬传不同享会员折扣 → MEMBER_DISCOUNT_NOT_STACKABLE
      const tryMd = await postCheckout(ctx, [v.id], p.totalAmount, [
        { method: 'member_discount', memberId: vipMemberId, benefitId: mdBenefitId, amount: 1000 },
        { method: 'cash', amount: p.totalAmount - 3000 - 1000 },
      ]);
      expect(code(tryMd)).toBe('MEMBER_DISCOUNT_NOT_STACKABLE');

      // 正常现金结清释放该会员手牌
      const settled = await postCheckout(ctx, [v.id], p.totalAmount, [{ method: 'cash', amount: p.totalAmount - 3000 }]);
      expect(settled.status, JSON.stringify(settled.body)).toBe(200);
      await allChecksOk();
    } finally {
      await pauseMdBenefit();
    }
  });

  it('开启同享的券：与单项折 + 整单减免同单使用，严格不折上折、剔除券命中基数、CX03 服务费折后、自检全绿', async () => {
    // 打开 10% 服务费以验证 CX03（优惠均在算服务费之前）
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 1000 })).status).toBe(200);
    try {
      // 门票 ¥499 (49900) + 保健 ¥300 (30000) + 饮品 ¥200 (20000) = 原价 ¥999 (99900)
      const v = await enter({
        memberId: vipMemberId,
        lines: [
          { itemId: spaItem, quantity: 1, price: 30000 },
          { itemId: drinkItem, quantity: 1, price: 20000 },
        ],
      });
      const spaLine = v.lines.find((l) => l.name === 'WCP保健项目')!;
      // 保健行手工减 ¥30（3000）
      expect((await lineDisc(spaLine.id, { finalAmount: 27000 }, frontLead)).status).toBe(200);

      const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
      const okCoupon = p.storeCoupons!.find((c) => c.templateName === 'WCP可同享饮品券')!;
      expect(okCoupon.usable).toBe(true);
      expect(okCoupon.stackable).toBe(true);
      expect(okCoupon.amount).toBe(5000);
      expect(okCoupon.coveredBaseCents).toBe(20000); // 命中饮品 ¥200

      // 关键防套利校验：叠加该可同享券（命中饮品 ¥200）后，剩余可人工优惠原价总额 = 99900 - 20000 = 79900！
      // 部门负责人 9 折上限降为 7990（已有单项折 3000，所以整单减免最多再减 4990！）
      // 若不剔除饮品 ¥200，部门负责人会误以为上限 9990 而放行整单减免 6000（合计 9000）。
      // 签发 6000 授权时（不带券）部门负责人能签过（9000 ≤ 9990），但结账同时带可同享饮品券时必须按剔除后基数 79900 拦截！
      const gOver = await authz('checkout_discount', { visitIds: [v.id], amount: 6000, reason: '试图借券基数放大' }, 'wfrontlead');
      expect(gOver.status, JSON.stringify(gOver.body)).toBe(200);
      const netOver = 99900 - 3000 - 5000 - 6000; // 85900
      const feeOver = Math.round((netOver * 1000) / 10000); // 8590
      const blocked = await postCheckout(ctx, [v.id], p.totalAmount + feeOver, [
        { method: 'store_coupon', code: okCoupon.code, amount: 5000 },
        { method: 'discount', amount: 6000, grantId: gOver.body.grantId },
        { method: 'cash', amount: netOver + feeOver },
      ]);
      expect(code(blocked)).toBe('COMP_LIMIT_EXCEEDED');

      // 改由总经办授权整单减免 6000（累计 9000 ≤ 79900 * 20% = 15980）→ 通过！
      const gOk = await authz('checkout_discount', { visitIds: [v.id], amount: 6000, reason: '同享叠加减免' }, 'wgmo');
      expect(gOk.status, JSON.stringify(gOk.body)).toBe(200);
      const done = await postCheckout(ctx, [v.id], p.totalAmount + feeOver, [
        { method: 'store_coupon', code: okCoupon.code, amount: 5000 },
        { method: 'discount', amount: 6000, grantId: gOk.body.grantId },
        { method: 'cash', amount: netOver + feeOver },
      ]);
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      const detail = done.body as CheckoutDetail;
      // CX03：折后净消费 = 99900 - 3000 - 5000 - 6000 = 85900，服务费 10% = 8590
      expect(detail.totalAmount).toBe(99900 + feeOver);
      // 部门快照校验：饮品行只分摊券抵扣 5000（不参与整单减免 6000 分摊，严格不折上折！），整单减免 6000 仅分摊在非券行，总优惠完全守恒
      const snap = await ctx.sql<{ category: string; name: string; amount: number; discount: number }[]>`
        SELECT category, name, amount, discount FROM checkout_items WHERE checkout_id = ${detail.id}`;
      expect(snap.find((s) => s.name === 'WCP特色饮品')).toMatchObject({ amount: 20000, discount: 5000 });
      expect(snap.reduce((n, s) => n + Number(s.discount), 0)).toBe(3000 + 5000 + 6000);
      expect(snap.every((s) => Number(s.discount) <= Number(s.amount))).toBe(true);
      await allChecksOk();
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 0 })).status).toBe(200);
    }
  });

  it('开启同享的会员折扣（门票 9 折）：与单项折 + 整单减免同单使用，门票被会员折后不重复吃整单折，且自检全绿', async () => {
    await updateMdBenefit({ discountTarget: 'ticket', quantity: 90, stackable: true, status: 'published' });
    try {
      // 门票 ¥499 (49900，可同享会员 9 折省 4990) + 保健 ¥300 (30000) + 饮品 ¥200 (20000)
      const v = await enter({
        memberId: vipMemberId,
        lines: [
          { itemId: spaItem, quantity: 1, price: 30000 },
          { itemId: drinkItem, quantity: 1, price: 20000 },
        ],
      });
      const spaLine = v.lines.find((l) => l.name === 'WCP保健项目')!;
      // 保健行手工减 ¥30 (3000)
      expect((await lineDisc(spaLine.id, { finalAmount: 27000 }, frontLead)).status).toBe(200);

      const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
      const md = p.memberDiscounts!.find((d) => d.benefitId === mdBenefitId)!;
      expect(md).toMatchObject({ stackable: true, base: 49900, amount: 4990 });

      // 门票 ¥499 已被可同享会员折扣命中，剔除后剩余可人工优惠原价 = 30000 + 20000 = 50000
      // 总经办 8 折上限 = 10000（已有单项折 3000，再加整单减免 5000 合计 8000 ≤ 10000）
      const gOk = await authz('checkout_discount', { visitIds: [v.id], amount: 5000, reason: '同享会员折叠加' }, 'wgmo');
      expect(gOk.status, JSON.stringify(gOk.body)).toBe(200);
      const done = await postCheckout(ctx, [v.id], p.totalAmount, [
        { method: 'member_discount', memberId: vipMemberId, benefitId: mdBenefitId, amount: 4990 },
        { method: 'discount', amount: 5000, grantId: gOk.body.grantId },
        { method: 'cash', amount: p.totalAmount - 3000 - 4990 - 5000 },
      ]);
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      const snap = await ctx.sql<{ category: string; name: string; amount: number; discount: number }[]>`
        SELECT category, name, amount, discount FROM checkout_items WHERE checkout_id = ${done.body.id}`;
      // 门票 ¥499 只分摊会员折扣 4990（不参与整单减免 5000 分摊，严格不折上折！），整单减免 5000 仅分摊在饮品+保健行，总优惠完全守恒
      expect(snap.find((s) => s.category === '门票')).toMatchObject({ amount: 49900, discount: 4990 });
      expect(snap.reduce((n, s) => n + Number(s.discount), 0)).toBe(3000 + 4990 + 5000);
      expect(snap.every((s) => Number(s.discount) <= Number(s.amount))).toBe(true);
      await allChecksOk();
    } finally {
      await pauseMdBenefit();
    }
  });
});

describe('5. 餐饮桌台结账 WCP 四层级双封顶与可同享券剔除基数', () => {
  it('桌台消费 ¥100：部门负责人 9 折上限 ¥10；叠加命中 ¥40 饮品的可同享券后，剩余人工基数 ¥60，部门负责人上限降为 ¥6', async () => {
    const s = (await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 })).body as { id: number };
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s.id}/orders`, {
          clientKey: randomUUID(),
          lines: [
            { itemId: dishA, quantity: 1 },
            { itemId: dishB, quantity: 1 },
          ],
          expectedTotal: 10000,
        })
      ).status,
    ).toBe(200);

    // 不带券：¥100 减 ¥11 超过部门负责人 9 折；减 ¥10 通过
    expect(code(await authz('checkout_discount', { tableSessionIds: [s.id], amount: 1100, reason: '桌台折' }, 'wfrontlead'))).toBe('COMP_LIMIT_EXCEEDED');
    const g10 = await authz('checkout_discount', { tableSessionIds: [s.id], amount: 1000, reason: '桌台九折' }, 'wfrontlead');
    expect(g10.status, JSON.stringify(g10.body)).toBe(200);

    // 建一张无记名可同享饮品券（命中 ¥40 饮品，抵 ¥10）
    const bearerTpl = await addCouponTemplate(ctx, { name: '桌台可同享果茶券', kind: 'cash', faceValue: 1000, threshold: 0, scope: 'categories', scopeCategories: ['饮品'], stackable: true });
    const batch = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/batches', { clientKey: randomUUID(), templateId: bearerTpl.id, quantity: 1, channel: '活动', note: '桌台测试' });
    expect(batch.status, JSON.stringify(batch.body)).toBe(201);
    const [cRow] = await ctx.sql<{ code: string }[]>`SELECT code FROM coupons WHERE template_id = ${bearerTpl.id} ORDER BY id DESC LIMIT 1`;
    const couponCode = cRow!.code;

    // 结账同时用该可同享券（命中 ¥40）+ 部门负责人刚才签的 ¥10 减免：剔除 ¥40 后人工基数仅 ¥60，¥10 > 600 → 强拦截！
    const blocked = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', {
      clientKey: randomUUID(),
      sessionIds: [s.id],
      expectedTotal: 10000,
      payments: [
        { method: 'store_coupon', code: couponCode, amount: 1000 },
        { method: 'discount', amount: 1000, grantId: g10.body.grantId },
        { method: 'cash', amount: 8000 },
      ],
    });
    expect(code(blocked)).toBe('COMP_LIMIT_EXCEEDED');

    // 改签 ¥6（600 ≤ 6000 * 10%）→ 结账成功
    const g6 = await authz('checkout_discount', { tableSessionIds: [s.id], amount: 600, reason: '桌台折后九折' }, 'wfrontlead');
    expect(g6.status, JSON.stringify(g6.body)).toBe(200);
    const ok = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', {
      clientKey: randomUUID(),
      sessionIds: [s.id],
      expectedTotal: 10000,
      payments: [
        { method: 'store_coupon', code: couponCode, amount: 1000 },
        { method: 'discount', amount: 600, grantId: g6.body.grantId },
        { method: 'cash', amount: 8400 },
      ],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await allChecksOk();
  });
});

describe('6. 存量规则平滑升级与历史 tier 行兼容', () => {
  it('仅存旧 lineDiscountFloors / compLimits 的门店读取默认启用新四层级（100/90/80/0，金额留空）', async () => {
    const [before] = await ctx.sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'frontdesk_rules'`;
    const legacy = {
      selfVoidMinutes: 15,
      lineDiscountFloors: { cashier: 90, duty: 70, lead: 50, owner: 0 },
      compLimits: { duty: 20000, lead: 100000 },
    };
    await ctx.sql`
      INSERT INTO settings (key, value) VALUES ('frontdesk_rules', ${JSON.stringify(legacy)}::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    try {
      const r = (await api<FrontdeskRules>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body;
      expect(r.discountPolicy).toEqual(DEFAULT_WCP_DISCOUNT_POLICY);
      expect('lineDiscountFloors' in r).toBe(false);
      expect('compLimits' in r).toBe(false);
    } finally {
      if (before) {
        await ctx.sql`UPDATE settings SET value = ${JSON.stringify(before.value)}::jsonb WHERE key = 'frontdesk_rules'`;
      } else {
        await ctx.sql`DELETE FROM settings WHERE key = 'frontdesk_rules'`;
      }
    }
  });

  it('数据库保留对历史 tier 键（cashier/duty/lead/owner）与新键（staff/dept_lead/gmo/president）的双重兼容', async () => {
    const v = await enter({ lines: [{ itemId: spaItem, quantity: 1, price: 30000 }] });
    const lineId = v.lines[0]!.id;
    // 直接插一条历史键 tier='duty'（由升级前经理经办）的行验证 CHECK 约束向下兼容，且随后可正常结账
    await ctx.sql`
      INSERT INTO bill_line_discounts (line_id, bill_id, list_amount, final_amount, rate, reason, staff_id, tier, floor_pct, client_key, business_date)
      VALUES (${lineId}, ${v.billId}, 30000, 27000, 90, '历史迁移兼容行', ${frontLeadId}, 'duty', 70, ${randomUUID()}, '2026-12-27')`;
    const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
    expect(p.manualDiscountPool).toMatchObject({ usedCents: 3000, lineUsedCents: 3000 });
    const done = await postCheckout(ctx, [v.id], p.totalAmount, [{ method: 'cash', amount: p.totalAmount - 3000 }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await allChecksOk();
  });
});

describe('7. 自动折扣不占人工池额度', () => {
  it('tier=auto 行不计入 manualDiscountPool.usedCents，且自动折掉的金额从 baseCents 剔除', async () => {
    const v = await enter({
      lines: [
        { itemId: spaItem, quantity: 1, price: 30000 },
        { itemId: drinkItem, quantity: 1, price: 20000 },
      ],
    });
    const drinkLine = v.lines.find((l) => l.name === 'WCP特色饮品')!;
    // 模拟水吧赠饮等系统自动折扣（tier='auto'）全免 ¥200
    await ctx.sql`
      INSERT INTO bill_line_discounts (line_id, bill_id, list_amount, final_amount, rate, reason, staff_id, tier, floor_pct, rule, client_key, business_date)
      VALUES (${drinkLine.id}, ${v.billId}, 20000, 0, 0, '水吧赠饮', ${ctx.clerkId}, 'auto', 0, 'water_gift', ${randomUUID()}, '2026-12-27')`;

    const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
    // 可人工优惠原价 = 门票 49900 + 保健 30000 = 79900（已刨除自动免掉的饮品 20000）；人工已用 = 0
    expect(p.manualDiscountPool).toMatchObject({ baseCents: 79900, usedCents: 0, hasManualDiscount: false });
    await setPolicy(DEFAULT_WCP_DISCOUNT_POLICY);
  });
});

describe('8. 一步「退房并结账」与「结束并结账」待挂房费计入优惠授权与整单调整基数（Codex P1 回归）', () => {
  it('开启新房费计价后，一步退房并结账与结束并结账的待挂房费同步计入 checkout_discount 授权、F4 整单调整与最终结账池；有押金的入住单不计入一步基数', async () => {
    const { roomRules } = roomKit(() => ctx);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 })).status).toBe(200);
    const rt = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name: 'WCP大床房', kind: 'daily', price: 30000 });
    expect(rt.status, JSON.stringify(rt.body)).toBe(200);
    const typeId = rt.body.types.find((x: { name: string }) => x.name === 'WCP大床房').id as number;
    const roomIds: Record<string, number> = {};
    for (const roomNo of ['W801', 'W802', 'W803']) {
      const rm = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo, floor: '8', roomTypeId: typeId });
      expect(rm.status, JSON.stringify(rm.body)).toBe(200);
      roomIds[roomNo] = rm.body.rooms.find((x: { roomNo: string }) => x.roomNo === roomNo).id as number;
    }
    const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
    const [rg] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('WCP客房', 'leisure', ${owner!.id}, ${owner!.id}) RETURNING id`;
    const [rc] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, sort_order, group_id, hotel_room_type_id, created_by, updated_by)
      VALUES ('WCP大床房', 'hotel', 95, ${rg!.id}, ${typeId}, ${owner!.id}, ${owner!.id}) RETURNING id`;
    await ctx.sql`
      INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, start_price, start_hours, plan_hour_price, overnight_price, plan_grace_minutes)
      VALUES (${rc!.id}, ${owner!.id}, 'hotel', 49900, 3, 9900, 69900, 15)`;
    const party = await setupPartyRoom(ctx);

    const ageStay = (stayId: number, minutes: number) =>
      ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE room_stays DISABLE TRIGGER USER`;
        await tx`UPDATE room_stays SET checked_in_at = checked_in_at - make_interval(mins => ${minutes}) WHERE id = ${stayId}`;
        await tx`ALTER TABLE room_stays ENABLE TRIGGER USER`;
      });

    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
    try {
      // ① 退房并结账全单免单：门票 ¥499 + 已挂钟点房费 ¥499 + 超时待挂房费 ¥99 = ¥1097
      const v1 = await enter();
      const s1Res = await api<StayDetail>(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', {
        clientKey: randomUUID(),
        roomId: roomIds.W801,
        expectedRate: 49900,
        tagCode: v1.tagCode,
        guests: 1,
        stay: 'clock',
      });
      expect(s1Res.status, JSON.stringify(s1Res.body)).toBe(200);
      await ageStay(s1Res.body.id, 200);
      const p1 = await checkoutPreview<CheckoutPreview>(ctx, [v1.id]);
      expect(p1.visits[0]!.stayFees).toEqual([expect.objectContaining({ stayId: s1Res.body.id, amount: 9900 })]);
      expect(p1.totalAmount).toBe(109700);
      expect(p1.manualDiscountPool?.baseCents).toBe(109700);
      // 总裁全单免单 ¥1097：签发 checkout_discount 授权不再因漏算待挂房费报 DISCOUNT_EXCEEDS_BASE，结账同步成功
      const fullGrant = await authz('checkout_discount', { visitIds: [v1.id], amount: 109700, reason: '退房并结账全免' }, 'owner');
      expect(fullGrant.status, JSON.stringify(fullGrant.body)).toBe(200);
      const pay1 = await postCheckout(ctx, [v1.id], 109700, [{ method: 'discount', amount: 109700, grantId: fullGrant.body.grantId }], {
        roomCheckouts: [{ stayId: s1Res.body.id, expectedDue: 9900 }],
      });
      expect(pay1.status, JSON.stringify(pay1.body)).toBe(200);

      // ② 退房并结账 + F4 整单减免（¥1000，高于不含待挂房费的 ¥998，低于含待挂房费的 ¥1097）：记调整与结账双双通过
      const v2 = await enter();
      const s2Res = await api<StayDetail>(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', {
        clientKey: randomUUID(),
        roomId: roomIds.W802,
        expectedRate: 49900,
        tagCode: v2.tagCode,
        guests: 1,
        stay: 'clock',
      });
      expect(s2Res.status, JSON.stringify(s2Res.body)).toBe(200);
      await ageStay(s2Res.body.id, 200);
      const adjGrant = await authz('checkout_discount', { visitIds: [v2.id], amount: 100000, reason: '退房并结账减免' }, 'owner');
      expect(adjGrant.status, JSON.stringify(adjGrant.body)).toBe(200);
      const adj = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/bill-adjustments', {
        clientKey: randomUUID(),
        visitIds: [v2.id],
        kind: 'bill_waiver',
        base: 109700,
        amount: 100000,
        grantId: adjGrant.body.grantId,
      });
      expect(adj.status, JSON.stringify(adj.body)).toBe(200);
      const p2 = await checkoutPreview<CheckoutPreview>(ctx, [v2.id]);
      const adjId = p2.billAdjustments![0]!.id;
      const pay2 = await postCheckout(
        ctx,
        [v2.id],
        109700,
        [
          { method: 'discount', amount: 100000, adjustmentId: adjId },
          { method: 'cash', amount: 9700 },
        ],
        { roomCheckouts: [{ stayId: s2Res.body.id, expectedDue: 9900 }] },
      );
      expect(pay2.status, JSON.stringify(pay2.body)).toBe(200);

      // ③ 有押金的在住客房不能一步退房，其待挂超时房费不计入一步基数（申请覆盖它的金额仍报 DISCOUNT_EXCEEDS_BASE）
      const v3 = await enter();
      const s3Res = await api<StayDetail>(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', {
        clientKey: randomUUID(),
        roomId: roomIds.W803,
        expectedRate: 49900,
        tagCode: v3.tagCode,
        guests: 1,
        stay: 'clock',
        deposit: { method: 'cash', amount: 20000 },
      });
      expect(s3Res.status, JSON.stringify(s3Res.body)).toBe(200);
      await ageStay(s3Res.body.id, 200);
      const p3 = await checkoutPreview<CheckoutPreview>(ctx, [v3.id]);
      expect(p3.totalAmount).toBe(99800);
      expect(code(await authz('checkout_discount', { visitIds: [v3.id], amount: 109700, reason: '超有押金基数' }, 'owner'))).toBe('DISCOUNT_EXCEEDS_BASE');

      // ④ 结束并结账（价格表轰趴房）：门票 ¥499 + 待挂轰趴房费 ¥1599 = ¥2098，总裁全免授权与结账同步通过
      const v4 = await enter();
      const uRes = await api<UsageDetail>(ctx.app, ctx.clerk, 'POST', '/api/usages', {
        clientKey: randomUUID(),
        spaceId: party.spaceId,
        tagCode: v4.tagCode,
        guests: 8,
        tierHours: 4,
      });
      expect(uRes.status, JSON.stringify(uRes.body)).toBe(200);
      await ageUsage(ctx, uRes.body.id, 5 * 60);
      const p4 = await checkoutPreview<CheckoutPreview>(ctx, [v4.id]);
      expect(p4.visits[0]!.usageFees).toEqual([expect.objectContaining({ usageId: uRes.body.id, amount: 159900 })]);
      expect(p4.totalAmount).toBe(209800);
      expect(p4.manualDiscountPool?.baseCents).toBe(209800);
      const uGrant = await authz('checkout_discount', { visitIds: [v4.id], amount: 209800, reason: '结束并结账全免' }, 'owner');
      expect(uGrant.status, JSON.stringify(uGrant.body)).toBe(200);
      const pay4 = await postCheckout(ctx, [v4.id], 209800, [{ method: 'discount', amount: 209800, grantId: uGrant.body.grantId }], {
        usageCheckouts: [{ usageId: uRes.body.id, expectedFee: 159900 }],
      });
      expect(pay4.status, JSON.stringify(pay4.body)).toBe(200);
      await allChecksOk();
    } finally {
      await roomRules({ newRoomFee: { enabled: false } });
    }
  });
});

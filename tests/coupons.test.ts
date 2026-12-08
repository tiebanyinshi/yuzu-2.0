// 券与会员权益（v0.7.20，飞书 RQ-006 后半；docs/COUPONS.md）：
//   · 券模板：三种券、条件校验、发过券后面额等锁定（名称、备注、停用与使用条件能改，8.1.44）、版本号；
//   · 发券：手动（操作编号、限定等级、停用模板）、无记名批次（导出、按批作废）、开卡礼、升级礼、生日礼、充值赠券（去重）；
//   · 结账用券：会员的券在结账核对里列出能抵多少；抵扣按适用明细分摊进部门快照；不与优惠同用、每单 1 张；
//     金额对不上、别人的券、用过的券都拒绝；反结账退回；桌台结账输入无记名券码；
//   · 作废、统计、对账包、自检。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shiftDate } from '../src/shared/labels';
import { formatStoreCouponCode, type CouponRow, type CouponTemplate, type MemberCoupons } from '../src/shared/coupons';
import { issueBirthdayCoupons } from '../src/server/modules/coupons';
import { buildDailyRecon } from '../src/server/ops/recon';
import { createStaff } from '../src/server/modules/staff';
import { couponLedger } from '../src/server/modules/coupon-ledger';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let am: string;
let duty: string;
let today: string;
let tagNo = 0;
const item: Record<string, number> = {};
const tpl: Record<string, CouponTemplate> = {};

const checks = async () => {
  for (const c of (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[]) {
    expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  }
  const st = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body;
  for (const c of st.checks as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
const template = async (body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { clientKey: randomUUID(), validity: 'days', validDays: 30, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as CouponTemplate;
};
const issue = (memberId: number, templateId: number, quantity = 1, cookie = am, clientKey = randomUUID()) =>
  api(ctx.app, cookie, 'POST', `/api/members/${memberId}/coupons`, { clientKey, templateId, quantity, reason: '老客人回馈' });
const couponsOf = async (memberId: number) => (await api(ctx.app, ctx.owner, 'GET', `/api/members/${memberId}/coupons`)).body as MemberCoupons;
const rule = async (body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), quantity: 1, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 接待一位客人（可带会员）、挂项目，返回来访 id 与结账前核对 */
const enter = async (lines: { itemId: number; quantity: number; price: number }[] = [], memberId?: number) => {
  tagNo += 1;
  const code = `Q${String(tagNo).padStart(3, '0')}`;
  const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male', ...(memberId ? { memberId } : {}) }] });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  const id = v.body.visits[0].id as number;
  if (lines.length) {
    const p = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, {
      clientKey: randomUUID(),
      lines: lines.map(({ itemId, quantity }) => ({ itemId, quantity })),
      expectedTotal: lines.reduce((s, l) => s + l.price * l.quantity, 0),
    });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
  }
  return id;
};
const preview = async (visitId: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as {
    totalAmount: number;
    storeCoupons: { code: string; usable: boolean; amount: number; reason: string | null; templateName: string }[];
  };
const pay = (visitId: number, total: number, payments: Record<string, unknown>[]) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [visitId], expectedTotal: total, payments });

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'am', displayName: '客户经理', role: 'account_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  am = await login(ctx.app, 'am');
  duty = await login(ctx.app, 'duty');
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, category, price] of [
    ['券搓澡', '券洗浴', 6800],
    ['券果盘', '券水吧', 3800],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, price });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    item[name] = r.body.items.find((i: { name: string }) => i.name === name).id;
  }
  // 档级门槛调低（会员体系 v2）：L1 ¥1,000、L2 ¥3,000，更高的档往上；赠送比例都设 0（这里只看发券）
  const mr = (await api(ctx.app, ctx.owner, 'GET', '/api/membership/rules')).body;
  const thresholds = [0, 100000, 300000, 1_000_000, 2_000_000, 5_000_000, 10_000_000];
  const saved = await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...mr, grades: mr.grades.map((g: object, i: number) => ({ ...g, thresholdCents: thresholds[i], bonusBp: 0 })) });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
});
afterAll(async () => ctx.close());

describe('券模板', () => {
  it('三种券：代金券、折扣券、兑换券；条件不全时拒绝；没有维护权限的岗位不能建', async () => {
    tpl.cash = await template({ name: '洗浴代金券', kind: 'cash', faceValue: 3000, threshold: 5000, scope: 'categories', scopeCategories: ['券洗浴'] });
    expect(tpl.cash.summary).toBe('代金券 ¥30.00 · 满 ¥50.00 可用 · 限券洗浴');
    tpl.discount = await template({ name: '八八折', kind: 'discount', ratePercent: 88, maxOff: 1000 });
    expect(tpl.discount.summary).toBe('8.8 折 · 最多减 ¥10.00');
    const types = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string; isDefault: boolean }[];
    const ticket = types.find((t) => t.isDefault) ?? types[0]!;
    tpl.ticket = await template({ name: '门票兑换券', kind: 'exchange', exchangeTicketTypeId: ticket.id, maxOff: 39900 });
    expect(tpl.ticket.summary).toContain('兑换');
    tpl.anon = await template({ name: '无记名二十元', kind: 'cash', faceValue: 2000, validity: 'fixed', validFrom: today, validTo: '2099-12-31' });
    tpl.vip = await template({ name: '金卡专享', kind: 'cash', faceValue: 5000, levels: [2] });

    const bad = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { clientKey: randomUUID(), name: '缺面额', kind: 'cash', validity: 'days', validDays: 7 });
    expect(bad.status).toBe(400);
    const bad2 = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', {
      clientKey: randomUUID(),
      name: '日期反了',
      kind: 'cash',
      faceValue: 100,
      validity: 'fixed',
      validFrom: '2026-12-31',
      validTo: '2026-01-01',
    });
    expect(bad2.status).toBe(400);
    expect((await api(ctx.app, am, 'POST', '/api/coupons/templates', { clientKey: randomUUID(), name: 'x', kind: 'cash', faceValue: 100, validity: 'days', validDays: 1 })).status).toBe(403);
    // 发券的岗位能看到模板（选券），不能改
    expect((await api(ctx.app, am, 'GET', '/api/coupons/templates')).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/coupons/templates')).status).toBe(403);
  });

  it('发过券的模板：面额等条件不能改，名称、停用可以改；版本号对不上拒绝', async () => {
    const m = await createMember(ctx, '模板锁定', '19900008001');
    expect((await issue(m.id, tpl.discount!.id)).status).toBe(201);
    const t = (await api(ctx.app, ctx.owner, 'GET', '/api/coupons/templates')).body.find((x: CouponTemplate) => x.id === tpl.discount!.id) as CouponTemplate;
    expect(t.issued).toBe(1);
    const base = { ...t, expectedVersion: t.version };
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${t.id}`, { ...base, ratePercent: 80 })).body.error.code).toBe('TEMPLATE_LOCKED');
    const renamed = await api(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${t.id}`, { ...base, name: '八八折（老客）' });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${t.id}`, { ...base, name: '又改' })).body.error.code).toBe('TEMPLATE_STALE');
    tpl.discount = renamed.body;
  });

  it('新建模板与发券规则带操作编号：没收到结果再提交返回原来那个、不多建；同一编号换了内容拒绝', async () => {
    const before = ((await api(ctx.app, ctx.owner, 'GET', '/api/coupons/templates')).body as CouponTemplate[]).length;
    const key = randomUUID();
    const body = { clientKey: key, name: '重提测试', kind: 'cash', faceValue: 500, validity: 'days', validDays: 7 };
    const [a, b] = await Promise.all([api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', body), api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', body)]);
    expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual([200, 200]);
    expect(b.body.id).toBe(a.body.id);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', body)).body.id).toBe(a.body.id);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { ...body, kind: 'discount', faceValue: null, ratePercent: 90 })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(((await api(ctx.app, ctx.owner, 'GET', '/api/coupons/templates')).body as CouponTemplate[]).length).toBe(before + 1);
    // 没带操作编号：拒绝
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { ...body, clientKey: undefined })).status).toBe(400);

    const rules = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/coupons/rules')).body as { id: number }[]).length;
    const n = await rules();
    const ruleBody = { clientKey: randomUUID(), kind: 'open_card', templateId: a.body.id, quantity: 1 };
    const [r1, r2] = await Promise.all([api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', ruleBody), api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', ruleBody)]);
    expect([r1.status, r2.status], JSON.stringify([r1.body, r2.body])).toEqual([200, 200]);
    expect(await rules()).toBe(n + 1);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { ...ruleBody, quantity: 2 })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 收尾：停用这条开卡礼（后面的用例按自己的规则核对开卡礼）
    const added = ((await api(ctx.app, ctx.owner, 'GET', '/api/coupons/rules')).body as { id: number; templateId: number; active: boolean }[]).find((r) => r.templateId === a.body.id && r.active)!;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/coupons/rules/${added.id}/deactivate`, {})).status).toBe(200);
  });
});

describe('发券', () => {
  it('手动发：客户经理可以发；同一操作编号重提不重复发；限定等级的券只发给对应等级；店员不能发', async () => {
    const m = await createMember(ctx, '手动发券', '19900008002');
    const key = randomUUID();
    const a = await issue(m.id, tpl.cash!.id, 2, am, key);
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.coupons).toHaveLength(2);
    expect(a.body.coupons[0].code).toMatch(/^[2-9A-HJ-NP-Z]{12}$/);
    expect(a.body.coupons[0].validTo).toBe(new Date(Date.parse(`${today}T00:00:00Z`) + 29 * 86_400_000).toISOString().slice(0, 10));
    const b = await issue(m.id, tpl.cash!.id, 2, am, key);
    expect(b.status).toBe(200);
    expect(b.body.replayed).toBe(true);
    expect((await couponsOf(m.id)).counts.available).toBe(2);
    expect((await issue(m.id, tpl.cash!.id, 3, am, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await issue(m.id, tpl.vip!.id)).body.error.code).toBe('COUPON_LEVEL');
    expect((await issue(m.id, tpl.cash!.id, 1, ctx.clerk)).status).toBe(403);
  });

  it('合并会员时同时发券：发券等合并锁住的会员一行，合并提交后拒绝，券不会落到合并掉的会员名下（8.1.10）', async () => {
    const source = await createMember(ctx, '并发发券来源', '19900008030');
    const target = await createMember(ctx, '并发发券目标', '19900008031');
    const other = await ctx.sql.reserve();
    try {
      const [me] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      // 合并：先锁住两位会员一行，核对来源没有能用的券（这时还没有）……
      await other`BEGIN`;
      await other`SELECT id FROM members WHERE id IN ${other([source.id, target.id])} ORDER BY id FOR UPDATE`;
      const pending = issue(source.id, tpl.cash!.id);
      let waiting = false;
      for (let i = 0; i < 200 && !waiting; i++) {
        const [w] = await ctx.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> ${me!.pid}`;
        waiting = w!.n > 0;
        if (!waiting) await new Promise((r) => setTimeout(r, 25));
      }
      expect(waiting, '发券应等合并锁住的会员一行').toBe(true);
      // ……合并写完、提交（与 mergeMember 对来源会员写的一样）
      await other`UPDATE members SET status = 'frozen', merged_into_id = ${target.id}, updated_at = now() WHERE id = ${source.id}`;
      await other`COMMIT`;
      const r = await pending;
      expect(r.body.error?.code, JSON.stringify(r.body)).toBe('MEMBER_FROZEN');
      expect((await ctx.sql`SELECT 1 FROM coupons WHERE member_id = ${source.id}`).length).toBe(0);
    } finally {
      other.release();
      // 这位是用例里直接改成合并的（没有合并记录），改回来，不影响后面的自检
      await ctx.sql`UPDATE members SET status = 'active', merged_into_id = NULL WHERE id = ${source.id}`;
    }
  });

  it('开卡礼：建档时按规则发；期初导入、演示数据不走这条路', async () => {
    await rule({ kind: 'open_card', templateId: tpl.discount!.id });
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name: '新会员', phone: '19900008003' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const mine = await couponsOf(r.body.id);
    expect(mine.coupons.map((c) => [c.templateName, c.issueKind, c.state])).toEqual([['八八折（老客）', 'open_card', 'available']]);
  });

  it('充值赠券与升级礼：套餐挂的券随充值发；新升到的每一档发一次升级礼，不重复', async () => {
    const plan = await api(ctx.app, ctx.owner, 'POST', '/api/plans', { name: '充一千', payAmount: 100000, bonusAmount: 10000 });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    const [p] = await ctx.sql<{ id: number }[]>`SELECT id FROM recharge_plans WHERE name = '充一千'`;
    await rule({ kind: 'recharge', planId: p!.id, templateId: tpl.cash!.id, quantity: 2 });
    await rule({ kind: 'level_up', level: 1, templateId: tpl.discount!.id });
    await rule({ kind: 'level_up', level: 2, templateId: tpl.vip!.id });
    // 升级礼不能配给 L0
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), kind: 'level_up', level: 0, templateId: tpl.cash!.id, quantity: 1 })).status).toBe(400);
    const m = await createMember(ctx, '升级会员', '19900008004');
    const before = (await couponsOf(m.id)).coupons.length;
    // 套餐上写的赠金不再用（会员体系 v2 按档级比例，这里都是 0）
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 100000, 0, { planId: p!.id }))).status).toBe(200);
    let mine = (await couponsOf(m.id)).coupons;
    expect(mine.length - before).toBe(3);
    expect(mine.filter((c) => c.issueKind === 'recharge')).toHaveLength(2);
    expect(mine.filter((c) => c.issueKind === 'level_up').map((c) => c.templateId)).toEqual([tpl.discount!.id]);
    // 再充 ¥2,500：滚动累计 ¥3,500 升到 L2，发 L2 的升级礼；L1 不再发
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 250000, 0))).status).toBe(200);
    mine = (await couponsOf(m.id)).coupons;
    expect(
      mine
        .filter((c) => c.issueKind === 'level_up')
        .map((c) => c.templateId)
        .sort(),
    ).toEqual([tpl.discount!.id, tpl.vip!.id].sort());
    // 一笔连跳两档：两档的升级礼都发
    const m2 = await createMember(ctx, '跨两级', '19900008005');
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m2.id, 500000, 0))).status).toBe(200);
    expect((await couponsOf(m2.id)).coupons.filter((c) => c.issueKind === 'level_up')).toHaveLength(2);

    // 充值页的「另赠」：列出套餐挂的券与限定的等级；固定有效期已过的模板入账时不会发，也不列
    const expired = await template({ name: '过期赠券', kind: 'cash', faceValue: 300, validity: 'fixed', validFrom: '2026-01-01', validTo: '2026-01-31' });
    await ctx.sql`UPDATE coupon_templates SET valid_from = '2025-01-01', valid_to = '2025-01-31' WHERE id = ${expired.id}`;
    await rule({ kind: 'recharge', planId: p!.id, templateId: expired.id });
    await rule({ kind: 'recharge', planId: p!.id, templateId: tpl.vip!.id });
    const gifts = (await api(ctx.app, ctx.clerk, 'GET', '/api/coupons/plan-gifts')).body as { planId: number; templateId: number; quantity: number; levels: number[] }[];
    expect(gifts.filter((g) => g.planId === p!.id).map((g) => [g.templateId, g.quantity, g.levels])).toEqual([
      [tpl.cash!.id, 2, []],
      [tpl.vip!.id, 1, [2]],
    ]);
  });

  // 8.0.4 起生日前 3 天到账（会员规则「生日礼提前几天到账」，需求表 09）；原来是生日当月第一天
  it('生日礼：生日前 3 天到账，每年每条规则一次；没填生日、生日还远的不发', async () => {
    await rule({ kind: 'birthday', level: 0, templateId: tpl.cash!.id });
    const yes = await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name: '寿星', phone: '19900008006', birthday: `1990-${shiftDate(today, 2).slice(5)}` });
    const no = await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name: '生日还远', phone: '19900008007', birthday: `1990-${shiftDate(today, 10).slice(5)}` });
    expect(yes.status).toBe(201);
    expect(no.status).toBe(201);
    const deps = { sql: ctx.sql, config: ctx.config };
    expect(await issueBirthdayCoupons(deps)).toBeGreaterThanOrEqual(1);
    expect(await issueBirthdayCoupons(deps)).toBe(0);
    expect((await couponsOf(yes.body.id)).coupons.filter((c) => c.issueKind === 'birthday')).toHaveLength(1);
    expect((await couponsOf(no.body.id)).coupons.filter((c) => c.issueKind === 'birthday')).toHaveLength(0);
  });

  it('生日礼：发不出的候选会员不占名额，编号靠后的寿星照样发到（Codex 审查 8e4472a）', async () => {
    // 再加一条 L2 的生日规则（这两位寿星都是 L0）：上一条用例的「寿星」已拿到 L0 的礼，却一直缺这一条，永远算候选
    const added = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: randomUUID(), kind: 'birthday', level: 2, templateId: tpl.cash!.id, quantity: 1 });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const later = await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name: '后来的寿星', phone: '19900008008', birthday: `1991-${shiftDate(today, 1).slice(5)}` });
    expect(later.status).toBe(201);
    const deps = { sql: ctx.sql, config: ctx.config };
    // 每页 1 位：第一页是发不出的「寿星」，原来只看这一页，后来的寿星永远轮不到
    expect(await issueBirthdayCoupons(deps, new Date(), { pageSize: 1 })).toBe(1);
    expect((await couponsOf(later.body.id)).coupons.filter((c) => c.issueKind === 'birthday')).toHaveLength(1);
    // 再查一遍：谁都不再发，已发的不重复
    expect(await issueBirthdayCoupons(deps, new Date(), { pageSize: 1 })).toBe(0);
    expect(await issueBirthdayCoupons(deps)).toBe(0);
    expect((await couponsOf(later.body.id)).coupons.filter((c) => c.issueKind === 'birthday')).toHaveLength(1);
    const off = await api(ctx.app, ctx.owner, 'POST', `/api/coupons/rules/${added.body.ruleId}/deactivate`);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
  });

  it('无记名券：生成一批、导出券码、按批作废没用的；限定等级的模板不能做无记名券', async () => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/batches', { clientKey: randomUUID(), templateId: tpl.anon!.id, quantity: 3, note: '开业派发' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.counts.available).toBe(3);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/coupons/batches/${r.body.id}/codes.csv`, headers: { cookie: ctx.owner } });
    expect(csv.statusCode).toBe(200);
    const codes = [...csv.body.matchAll(/([2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4})/g)].map((m) => m[1]!.replaceAll('-', ''));
    expect(codes).toHaveLength(3);
    tpl.anonCodes = codes as never;
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/coupons/batches', { clientKey: randomUUID(), templateId: tpl.vip!.id, quantity: 1 })).body.error.code).toBe('COUPON_LEVEL');
    const b2 = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/batches', { clientKey: randomUUID(), templateId: tpl.anon!.id, quantity: 2 });
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/coupons/batches/${b2.body.id}/void`, { reason: '印错了' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    expect(voided.body.counts).toMatchObject({ available: 0, voided: 2 });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/coupons/batches/${b2.body.id}/void`, { reason: '再作废' })).body.error.code).toBe('NOTHING_TO_VOID');
  });
});

describe('结账用券', () => {
  let member: { id: number };
  let cash: CouponRow;
  let visitId: number;
  let checkoutId: number;

  it('结账核对列出会员能用的券与能抵多少；用券后抵扣只分摊到适用的部门，日结单列券抵扣，自检一致', async () => {
    member = await createMember(ctx, '用券会员', '19900008010');
    cash = (await issue(member.id, tpl.cash!.id)).body.coupons[0];
    await issue(member.id, tpl.discount!.id);
    visitId = await enter([{ itemId: item['券搓澡']!, quantity: 1, price: 6800 }], member.id);
    const pre = await preview(visitId);
    const opt = pre.storeCoupons.find((c) => c.code === cash.code)!;
    expect(opt).toMatchObject({ usable: true, amount: 3000 });
    const dis = pre.storeCoupons.find((c) => c.templateName === '八八折（老客）')!;
    expect(dis).toMatchObject({ usable: true, amount: 1000 });
    // 与优惠同用、两张券、金额对不上：拒绝
    const grant = randomUUID();
    expect(
      (
        await pay(visitId, pre.totalAmount, [
          { method: 'store_coupon', code: cash.code, amount: 3000 },
          { method: 'discount', amount: 100, grantId: grant },
          { method: 'cash', amount: pre.totalAmount - 3100 },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await pay(visitId, pre.totalAmount, [
          { method: 'store_coupon', code: cash.code, amount: 3000 },
          { method: 'store_coupon', code: pre.storeCoupons[1]!.code, amount: 1000 },
          { method: 'cash', amount: pre.totalAmount - 4000 },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await pay(visitId, pre.totalAmount, [
          { method: 'store_coupon', code: cash.code, amount: 2900 },
          { method: 'cash', amount: pre.totalAmount - 2900 },
        ])
      ).body.error.code,
    ).toBe('COUPON_AMOUNT_CHANGED');
    const done = await pay(visitId, pre.totalAmount, [
      { method: 'store_coupon', code: cash.code, amount: 3000 },
      { method: 'cash', amount: pre.totalAmount - 3000 },
    ]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    checkoutId = done.body.id;
    expect(done.body.payments.find((p: { method: string }) => p.method === 'store_coupon')).toMatchObject({ amount: 3000 });
    const items = await ctx.sql<{ category: string; discount: number }[]>`
      SELECT category, discount::int AS discount FROM checkout_items WHERE checkout_id = ${checkoutId} ORDER BY category COLLATE "C"`;
    expect(items).toEqual([
      { category: '券洗浴', discount: 3000 },
      { category: '门票', discount: 0 },
    ]);
    const mine = await couponsOf(member.id);
    expect(mine.coupons.find((c) => c.id === cash.id)).toMatchObject({ state: 'used', checkoutNo: done.body.checkoutNo, usedAmount: 3000 });
    const st = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body;
    expect(st.business.byMethod.find((m: { method: string }) => m.method === 'store_coupon').amount).toBe(3000);
    await checks();
  });

  it('用过的券不能再用、不能作废；部分退款最多退实收（扣掉券抵扣）；反结账退回券，可以再用', async () => {
    const v2 = await enter([{ itemId: item['券搓澡']!, quantity: 1, price: 6800 }]);
    const pre2 = await preview(v2);
    expect(
      (
        await pay(v2, pre2.totalAmount, [
          { method: 'store_coupon', code: cash.code, amount: 3000 },
          { method: 'cash', amount: pre2.totalAmount - 3000 },
        ])
      ).body.error.code,
    ).toMatch(/COUPON_USED|COUPON_NOT_USABLE/);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/coupons/${cash.id}/void`, { reason: '想作废' })).body.error.code).toBe('COUPON_USED');
    const opts = (await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${checkoutId}/refund-options`)).body;
    expect(opts.items.find((i: { category: string }) => i.category === '券洗浴')).toMatchObject({ discount: 3000, remainingAmount: 3800 });
    expect(opts.nonRefundable).toEqual([{ method: 'store_coupon', amount: 3000 }]);
    const back = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${checkoutId}/void`, { reason: '收错了' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await couponsOf(member.id)).coupons.find((c) => c.id === cash.id)!.state).toBe('available');
    await checks();
    // 别人的券：这位客人不是券的主人
    const pre3 = await preview(v2);
    const r = await pay(v2, pre3.totalAmount, [
      { method: 'store_coupon', code: cash.code, amount: 3000 },
      { method: 'cash', amount: pre3.totalAmount - 3000 },
    ]);
    expect(r.body.error.code).toBe('COUPON_NOT_USABLE');
    // 重新结账：券又能用
    const pre4 = await preview(visitId);
    const again = await pay(visitId, pre4.totalAmount, [
      { method: 'store_coupon', code: cash.code, amount: 3000 },
      { method: 'cash', amount: pre4.totalAmount - 3000 },
    ]);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    await checks();
  });

  it('门票兑换券：抵一位客人的门票，不超过「最多抵」；折扣券按适用合计打折、分以下舍去', async () => {
    const m = await createMember(ctx, '兑换会员', '19900008011');
    const t = (await issue(m.id, tpl.ticket!.id)).body.coupons[0] as CouponRow;
    const v = await enter([], m.id);
    const pre = await preview(v);
    expect(pre.storeCoupons.find((c) => c.code === t.code)).toMatchObject({ usable: true, amount: Math.min(39900, pre.totalAmount) });
    const done = await pay(v, pre.totalAmount, [
      { method: 'store_coupon', code: t.code, amount: 39900 },
      { method: 'cash', amount: pre.totalAmount - 39900 },
    ]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    // 折扣：8.8 折、最多减 ¥10 的模板这里用一个不封顶的
    const nine = await template({ name: '九折不封顶', kind: 'discount', ratePercent: 90 });
    const c = (await issue(m.id, nine.id)).body.coupons[0] as CouponRow;
    const v2 = await enter([{ itemId: item['券果盘']!, quantity: 1, price: 3800 }], m.id);
    const pre2 = await preview(v2);
    expect(pre2.storeCoupons.find((x) => x.code === c.code)!.amount).toBe(Math.floor((pre2.totalAmount * 10) / 100));
    await checks();
  });

  it('桌台结账输入无记名券码：核对能抵多少、结账用掉；对账包 10-券.csv 只显示券码后 4 位', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '券热菜' });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    const stationId = st.body.stations.find((s: { name: string }) => s.name === '券热菜').id;
    const dish = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '券炒饭', category: '券餐饮', price: 2800 });
    const dishId = dish.body.items.find((i: { name: string }) => i.name === '券炒饭').id;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/items', { items: [{ id: dishId, stationId }] })).status).toBe(200);
    const table = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: '券1' });
    const tableId = table.body.tables.find((t: { name: string }) => t.name === '券1').id;
    const open = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    const sessionId = open.body.id;
    const order = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines: [{ itemId: dishId, quantity: 2 }], expectedTotal: 5600 });
    expect(order.status, JSON.stringify(order.body)).toBe(200);
    const code = (tpl.anonCodes as unknown as string[])[0]!;
    const check = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-coupon', { tableSessionIds: [sessionId], code: code.replace(/(.{4})/g, '$1 ') });
    expect(check.body).toMatchObject({ found: true, option: { usable: true, amount: 2000 } });
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-coupon', { tableSessionIds: [sessionId], code: '23456789ABCD' })).body).toEqual({ found: false });
    const done = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', {
      clientKey: randomUUID(),
      sessionIds: [sessionId],
      expectedTotal: 5600,
      payments: [
        { method: 'store_coupon', code, amount: 2000 },
        { method: 'wechat', amount: 3600, ref: 'POS0001' },
      ],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const pack = await buildDailyRecon(ctx.sql, ctx.config, today);
    const file = pack.files.find((f) => f.name === '10-券.csv')!.content;
    expect(file).toContain(`••••-••••-${code.slice(-4)}`);
    expect(file).not.toContain(code);
    expect(file).toContain('无记名券');
    expect(pack.files.find((f) => f.name === '03-部门参考表.csv')!.content).toMatch(/核对,一致/);
    expect(pack.ok).toBe(true);
    await checks();
  });
});

describe('结果待确认：查回与确认作废（Codex 复审 6c3765c）', () => {
  const abandon = (key: string, type: string, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', `/api/erp/ops/${key}/abandon`, { type, summary: '测试' });
  const lookup = (key: string, type: string, cookie = ctx.owner) => api(ctx.app, cookie, 'GET', `/api/erp/ops/${key}?type=${type}`);
  const activeRules = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/coupons/rules')).body as { active: boolean }[]).filter((r) => r.active).length;

  it('加规则：先确认作废的编号，原请求晚到整笔拒绝、不多出规则；已加上的编号查回那条规则，作废不了，重提返回同一条', async () => {
    const t = await template({ name: '待确认规则券', kind: 'cash', faceValue: 800 });
    const before = await activeRules();
    const late = randomUUID();
    expect((await abandon(late, 'coupon_rule')).body).toEqual({ found: false, abandoned: true });
    const rejected = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', { clientKey: late, kind: 'open_card', templateId: t.id, quantity: 1 });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('OP_ABANDONED');
    expect(await activeRules()).toBe(before);

    const key = randomUUID();
    const body = { clientKey: key, kind: 'open_card', templateId: t.id, quantity: 1 };
    const added = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', body);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const ruleId = added.body.ruleId as number;
    expect(added.body.rules.some((r: { id: number }) => r.id === ruleId)).toBe(true);
    expect((await lookup(key, 'coupon_rule')).body).toEqual({ found: true, abandoned: false, refId: ruleId });
    // 已经加上的：作废返回查回的结果，不登记作废；按原内容重提返回同一条
    expect((await abandon(key, 'coupon_rule')).body).toEqual({ found: true, abandoned: false, refId: ruleId });
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/rules', body);
    expect(again.body.ruleId).toBe(ruleId);
    expect(await activeRules()).toBe(before + 1);
    // 新会员只拿到一张开卡礼
    const m = await createMember(ctx, '待确认开卡', '19900008101');
    expect((await couponsOf(m.id)).coupons.filter((c) => c.templateId === t.id)).toHaveLength(1);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/coupons/rules/${ruleId}/deactivate`, {})).status).toBe(200);
  });

  it('发券、新建模板、生成无记名券：作废后原请求晚到都拒绝；发券的编号查回发券记录；没有对应权限的不能查回、作废', async () => {
    const m = await createMember(ctx, '待确认发券', '19900008102');
    // 前面的用例加过开卡礼规则：建档时可能已经有券，按前后差核对
    const before = (await couponsOf(m.id)).coupons.length;
    const late = randomUUID();
    expect((await abandon(late, 'coupon_issue', am)).body).toMatchObject({ found: false, abandoned: true });
    const rejected = await issue(m.id, tpl.cash!.id, 1, am, late);
    expect(rejected.body.error.code).toBe('OP_ABANDONED');
    expect((await couponsOf(m.id)).coupons).toHaveLength(before);

    const key = randomUUID();
    const done = await issue(m.id, tpl.cash!.id, 2, am, key);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect((await lookup(key, 'coupon_issue', am)).body).toEqual({ found: true, abandoned: false, refId: done.body.issueId });
    expect((await issue(m.id, tpl.cash!.id, 2, am, key)).body.issueId).toBe(done.body.issueId);
    expect((await couponsOf(m.id)).coupons).toHaveLength(before + 2);

    const tKey = randomUUID();
    await abandon(tKey, 'coupon_template');
    const tRejected = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { clientKey: tKey, name: '作废后晚到', kind: 'cash', faceValue: 100, validity: 'days', validDays: 7 });
    expect(tRejected.body.error.code).toBe('OP_ABANDONED');
    const bKey = randomUUID();
    await abandon(bKey, 'coupon_batch');
    const bRejected = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/batches', { clientKey: bKey, templateId: tpl.anon!.id, quantity: 2, note: '' });
    expect(bRejected.body.error.code).toBe('OP_ABANDONED');

    // 权限：查回、作废按原业务的权限——前台什么都不行，客户经理只能处理发券
    expect((await lookup(key, 'coupon_issue', ctx.clerk)).status).toBe(403);
    expect((await lookup(randomUUID(), 'coupon_rule', am)).status).toBe(403);
    expect((await abandon(randomUUID(), 'coupon_rule', am)).status).toBe(403);
    await checks();
  });
});

describe('作废与统计', () => {
  it('店主、店总可以作废没用的券；客户经理不能；统计按模板列发券、用券、作废', async () => {
    const m = await createMember(ctx, '作废券', '19900008020');
    const c = (await issue(m.id, tpl.cash!.id)).body.coupons[0] as CouponRow;
    expect((await api(ctx.app, am, 'POST', `/api/coupons/${c.id}/void`, { reason: '发错了' })).status).toBe(403);
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/coupons/${c.id}/void`, { reason: '发错了' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.state).toBe('voided');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/coupons/${c.id}/void`, { reason: '再来' })).body.error.code).toBe('ALREADY_VOIDED');
    const stats = (await api(ctx.app, ctx.owner, 'GET', `/api/coupons/stats?from=${today}&to=${today}`)).body;
    const row = stats.rows.find((r: { templateId: number }) => r.templateId === tpl.cash!.id);
    expect(row.used).toBeGreaterThanOrEqual(1);
    expect(row.usedAmount).toBe(3000 * row.used);
    expect(row.voided).toBe(1);
    expect(stats.totals.issued).toBeGreaterThan(0);
    // 客户经理能看统计（会员总览的权限）
    expect((await api(ctx.app, am, 'GET', `/api/coupons/stats?from=${today}&to=${today}`)).status).toBe(200);
    await checks();
  });
});

describe('8.1.40 券的使用限制、发放台账、结账单印券号', () => {
  it('限星期、限门店的券此刻不能用写原因；限点钟的只抵点钟；台账查得到发放、核销与时长；结账单带券号', async () => {
    const m = await createMember(ctx, '限制券会员', '19911140001');
    const dow = ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const other = (dow % 7) + 1;
    const wrongDay = await template({ name: '限别的日子', kind: 'cash', faceValue: 1000, weekdays: [other] });
    const anyDay = await template({ name: '每天能用', kind: 'cash', faceValue: 1000, weekdays: [1, 2, 3, 4, 5, 6, 7] });
    expect(anyDay.weekdays).toEqual([]);
    const otherStore = await template({ name: '限别的店', kind: 'cash', faceValue: 1000, storeIds: [1] });
    // 时段：起止相同拒绝
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', {
          clientKey: randomUUID(),
          name: '坏时段',
          kind: 'cash',
          faceValue: 100,
          validity: 'days',
          validDays: 1,
          timeFrom: 600,
          timeTo: 600,
        })
      ).status,
    ).toBe(400);
    // 点钟券只能是代金券、折扣券
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', {
          clientKey: randomUUID(),
          name: '坏点钟',
          kind: 'exchange',
          exchangeItemId: item['券搓澡'],
          validity: 'days',
          validDays: 1,
          designatedOnly: true,
        })
      ).status,
    ).toBe(400);
    const designated = await template({ name: '点钟券', kind: 'cash', faceValue: 1000, designatedOnly: true });
    expect(designated.summary).toContain('限点钟');
    for (const t of [wrongDay, anyDay, otherStore, designated]) expect((await issue(m.id, t.id)).status).toBe(201);

    const v = await enter([{ itemId: item['券搓澡']!, quantity: 1, price: 6800 }], m.id);
    const pre = await preview(v);
    const of = (name: string) => pre.storeCoupons.find((c) => c.templateName === name)!;
    expect(of('限别的日子')).toMatchObject({ usable: false });
    expect(of('限别的日子').reason).toContain('只能在');
    expect(of('每天能用')).toMatchObject({ usable: true, amount: 1000 });
    expect(of('限别的店')).toMatchObject({ usable: true });
    // 搓澡不是点钟的技师项目：点钟券不抵
    expect(of('点钟券')).toMatchObject({ usable: false });
    expect(of('点钟券').reason).toContain('点钟');

    // 用「每天能用」结账：结账单的优惠带券号
    const code = of('每天能用').code;
    const paid = await pay(v, pre.totalAmount, [
      { method: 'store_coupon', code, amount: 1000 },
      { method: 'cash', amount: pre.totalAmount - 1000 },
    ]);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body.perks.find((p: { name: string }) => p.name === '每天能用').code).toBe(formatStoreCouponCode(code));

    // 发放台账：这位会员手动发的四张（前面用例的开卡礼规则另发了一张，按「手动」筛掉）；用掉的那张带结账单、抵扣与时长
    const ledger = (await api(ctx.app, ctx.owner, 'GET', `/api/coupons/ledger?from=${today}&to=${today}&kind=manual&q=${encodeURIComponent('限制券会员')}`)).body;
    expect(ledger.rows).toHaveLength(4);
    const used = ledger.rows.find((r: { templateName: string }) => r.templateName === '每天能用');
    expect(used).toMatchObject({ status: 'used', checkoutNo: paid.body.checkoutNo, usedAmount: 1000, kind: 'manual', memberName: '限制券会员' });
    expect(used.hoursToUse).toBeGreaterThanOrEqual(0);
    expect(ledger.summary).toMatchObject({ issued: 4, used: 1, usedAmount: 1000 });
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/coupons/ledger?from=${today}&to=${today}`)).status).toBe(403);
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/coupons/ledger.csv?from=${today}&to=${today}`, headers: { cookie: ctx.owner } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain(formatStoreCouponCode(code));
    // 券名以 = 开头：导出里当文本（合并前 Codex 审查 305508f）
    const evil = await template({ name: '=SUM(1,2)', kind: 'cash', faceValue: 100 });
    const member = (await ctx.sql<{ id: number }[]>`SELECT id FROM members ORDER BY id LIMIT 1`)[0]!;
    expect((await issue(Number(member.id), evil.id, 1, ctx.owner)).status).toBe(201);
    const csv2 = await ctx.app.inject({ method: 'GET', url: `/api/coupons/ledger.csv?from=${today}&to=${today}`, headers: { cookie: ctx.owner } });
    expect(csv2.body).toContain(`"'=SUM(1,2)"`);
    expect(csv2.body).not.toMatch(/,=SUM/);
    // 一共几张不受一次能看的张数限制；超过的标出截断（导出超过上限时服务端拒绝，不悄悄截掉；合并前 Codex 审查 bcd2901）
    const all = (await api(ctx.app, ctx.owner, 'GET', `/api/coupons/ledger?from=${today}&to=${today}`)).body;
    expect(all.total).toBe(all.rows.length);
    const one = await couponLedger(ctx.sql, { from: today, to: today }, 1);
    expect(one).toMatchObject({ truncated: true, total: all.total });
    expect(one.rows).toHaveLength(1);
  });
});

describe('8.1.40 发券试算的上限（合并前 Codex 审查 8a7023d 起几轮）', () => {
  const estimateOf = async (templateId: number) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/campaigns/preview', { templateId, audience: {} });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.estimate as { perCoupon: number | null; uncappedWhy?: string; referencePerCoupon?: number };
  };
  it('只写真的上限：兑换没设最多抵的不封顶，另给按价目最贵一份的参考（各档、门店价都算，券限门店的只看那几家）；门票、折扣券写明原因', async () => {
    // 券果盘：默认档 ¥38，另加一档 ¥58
    await ctx.sql`INSERT INTO service_item_prices (item_id, tier, price) VALUES (${item['券果盘']!}, 'premium', 5800) ON CONFLICT (item_id, tier) DO UPDATE SET price = 5800`;
    const exchange = await template({ name: '果盘兑换券（试算）', kind: 'exchange', exchangeItemId: item['券果盘'] });
    expect(await estimateOf(exchange.id)).toMatchObject({ perCoupon: null, referencePerCoupon: 5800 });
    expect((await estimateOf(exchange.id)).uncappedWhy).toContain('没设「最多抵」');
    const cappedEx = await template({ name: '果盘兑换券（最多抵）', kind: 'exchange', exchangeItemId: item['券果盘'], maxOff: 4000 });
    expect((await estimateOf(cappedEx.id)).perCoupon).toBe(4000);

    // 门票按在店时长累计：没设最多抵不封顶，设了按最多抵
    const [tt] = await ctx.sql<{ id: number }[]>`SELECT id FROM ticket_types WHERE active ORDER BY id LIMIT 1`;
    const ticket = await template({ name: '门票兑换券（试算）', kind: 'exchange', exchangeTicketTypeId: Number(tt!.id) });
    expect(await estimateOf(ticket.id)).toMatchObject({ perCoupon: null, uncappedWhy: '兑换门票按在店时长累计，没设「最多抵」' });
    const ticketCapped = await template({ name: '门票兑换券（最多抵）', kind: 'exchange', exchangeTicketTypeId: Number(tt!.id), maxOff: 9900 });
    expect((await estimateOf(ticketCapped.id)).perCoupon).toBe(9900);

    // 参考价算上门店改过的价；券限了门店的只看那几家
    const [st] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('CE2', '试算乙店', 1) RETURNING id`;
    const [staffRow] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff ORDER BY id LIMIT 1`;
    await ctx.sql`INSERT INTO service_item_store_prices (store_id, item_id, tier, price, updated_by) VALUES (${st!.id}, ${item['券果盘']!}, 'standard', 9800, ${staffRow!.id})`;
    expect((await estimateOf(exchange.id)).referencePerCoupon).toBe(9800);
    const hereOnly = await template({ name: '果盘兑换券（只限本店）', kind: 'exchange', exchangeItemId: item['券果盘'], storeIds: [1] });
    expect((await estimateOf(hereOnly.id)).referencePerCoupon).toBe(5800);

    const open = await template({ name: '八折不封顶（试算）', kind: 'discount', ratePercent: 80 });
    expect(await estimateOf(open.id)).toMatchObject({ perCoupon: null, uncappedWhy: '折扣券没设「最多减」' });
  });
});

describe('8.1.40 已发的券说明里带使用限制（合并前 Codex 审查 fca1ba4）', () => {
  it('无记名券、发出去的券：说明里照样写星期、时段、点钟', async () => {
    const t = await template({
      name: '周末点钟券',
      kind: 'cash',
      faceValue: 1500,
      weekdays: [6, 7],
      timeFrom: 660,
      timeTo: 840,
      designatedOnly: true,
      validity: 'fixed',
      validFrom: today,
      validTo: '2099-12-31',
    });
    expect(t.summary).toContain('限点钟');
    const b = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/batches', { clientKey: randomUUID(), templateId: t.id, quantity: 2, note: '限制说明' });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect(b.body.summary).toBe('代金券 ¥15.00 · 周六、周日 · 11:00–14:00 · 限点钟');
    const list = (await api(ctx.app, ctx.owner, 'GET', '/api/coupons/batches')).body as { id: number; summary: string }[];
    expect(list.find((x) => x.id === b.body.id)!.summary).toBe(b.body.summary);
  });
});

describe('已发券改使用条件（8.1.44，《前台系统开发》）', () => {
  it('发过券以后门槛、范围、星期能改，马上对没用掉的券生效、记审计；面额、有效期仍锁着；数据库同样只拦面额', async () => {
    const m = await createMember(ctx, '改条件会员', '19900008441');
    const v = await enter([{ itemId: item['券搓澡']!, quantity: 1, price: 6800 }], m.id);
    const total = (await preview(v)).totalAmount;
    const t = await template({ name: '满百减十', kind: 'cash', faceValue: 1000, threshold: total + 10000 });
    expect((await issue(m.id, t.id)).status).toBe(201);
    const of = async () => (await preview(v)).storeCoupons.find((c) => c.templateName === '满百减十')!;
    // 账单不到门槛：不能用
    expect(await of()).toMatchObject({ usable: false });

    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/coupons/templates')).body.find((x: CouponTemplate) => x.id === t.id) as CouponTemplate;
    expect(cur.issued).toBe(1);
    const base = { ...cur, expectedVersion: cur.version };
    // 面额、有效期照旧不能改
    const face = await api(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${t.id}`, { ...base, faceValue: 2000 });
    expect(face.body.error.code).toBe('TEMPLATE_LOCKED');
    expect(face.body.error.details.fields).toEqual(['faceValue']);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${t.id}`, { ...base, validDays: 60 })).body.error.code).toBe('TEMPLATE_LOCKED');
    // 没有维护券的权限不能改
    expect((await api(ctx.app, ctx.clerk, 'PUT', `/api/coupons/templates/${t.id}`, { ...base, threshold: 5000 })).status).toBe(403);
    // 门槛改成 ¥50（账单够了）：同一张券马上能用
    const lowered = await api(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${t.id}`, { ...base, threshold: 5000 });
    expect(lowered.status, JSON.stringify(lowered.body)).toBe(200);
    expect(lowered.body.summary).toContain('满 ¥50.00 可用');
    expect(await of()).toMatchObject({ usable: true, amount: 1000 });
    // 改成只能在别的星期用：马上不能用
    const weekday = ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const other = weekday === 7 ? 1 : weekday + 1;
    const limited = await api(ctx.app, ctx.owner, 'PUT', `/api/coupons/templates/${t.id}`, { ...lowered.body, expectedVersion: lowered.body.version, weekdays: [other] });
    expect(limited.status, JSON.stringify(limited.body)).toBe(200);
    expect(await of()).toMatchObject({ usable: false });

    // 审计：改前、改后、已发几张
    const audits = await ctx.sql<{ detail: { fields: string[]; before: Record<string, unknown>; after: Record<string, unknown>; issued: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'coupon_terms_changed' AND target_id = ${String(t.id)} ORDER BY id`;
    expect(audits).toHaveLength(2);
    expect(audits[0]!.detail).toMatchObject({ fields: ['threshold'], before: { threshold: total + 10000 }, after: { threshold: 5000 }, issued: 1 });
    expect(audits[1]!.detail).toMatchObject({ fields: ['weekdays'], before: { weekdays: [] }, after: { weekdays: [other] } });

    // 数据库兜底：门槛能改，面额不能改
    await ctx.sql`UPDATE coupon_templates SET threshold = 0 WHERE id = ${t.id}`;
    await expect(ctx.sql`UPDATE coupon_templates SET face_value = 5000 WHERE id = ${t.id}`).rejects.toThrow(/已经发过券/);
    await checks();
  });
});

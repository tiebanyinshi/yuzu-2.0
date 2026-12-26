// 店主 2026-12-11 团队套餐每人优惠价、预订每人成交价、保底人数与附加优惠（第一期，docs/GROUP_DEAL_PRICE.md；PENDING_DECISIONS TD1–TD6）。要数据库的一半：
//   · 套餐优惠价：不高于门市价（清单合计），旧版套餐不能设；旧页面（不带这一项）改套餐留着原来的；
//   · 建预订：照套餐优惠价抄成交价（没设照门市价）；管家能改、不用授权，发卡台没有「团队预订」权限的不能带；
//   · 改预订：改价记操作记录（原价）；换套餐回到新套餐的优惠价；发过牌也能改价；
//   · 保底人数不多于预计人数，发卡台调人数不能调到保底以下（TD4）；
//   · 导入多两列（成交价、保底人数），不对的报第几行；团队卡片带成交价与保底人数；
//   · 店主 2026-12-13「原价应该包含服务费，团队套餐是一口价」：门市价 = 清单合计 + 服务费（前台规则的比例），优惠价、成交价不高于它。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { GroupBookingDetail, GroupPackage, GroupPackageOptions, VisitTeamCard } from '@shared/group-reception';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let today: string;
let foot = 0;
let ticket = { id: 0, price: 0 };
/** 清单套餐的门市价：门票 + 足底 × 2 */
let list = 0;
let pkgId = 0;
let plainPkgId = 0;

const message = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
const savePkg = (body: object, id?: number) => api<GroupPackage[]>(ctx.app, ctx.owner, id ? 'PUT' : 'POST', id ? `/api/group-packages/${id}` : '/api/group-packages', body);
const pkgOf = async (id: number) => (await api<GroupPackage[]>(ctx.app, ctx.owner, 'GET', '/api/group-packages?all=1')).body.find((p) => p.id === id)!;
const LINES = () => [
  { kind: 'ticket', refId: ticket.id, qty: 1 },
  { kind: 'item', refId: foot, qty: 2 },
];
const post = (token: string, body: object) => api<GroupBookingDetail>(ctx.app, token, 'POST', '/api/group-bookings', { clientKey: randomUUID(), businessDate: today, leaderName: '负责人', ...body });
const book = async (body: object, token = ctx.owner) => {
  const b = await post(token, body);
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  return b.body;
};
/** 改预订：照这张预订现在的内容，改其中几项 */
const put = (b: GroupBookingDetail, patch: object) =>
  api<GroupBookingDetail>(ctx.app, ctx.owner, 'PUT', `/api/group-bookings/${b.id}`, {
    businessDate: b.businessDate,
    teamName: b.teamName,
    leaderName: b.leaderName,
    leaderPhone: b.leaderPhone,
    expectedCount: b.expectedCount,
    packageId: b.packageId,
    ticketTypeId: b.ticketTypeId,
    payMode: b.payMode,
    rules: b.rules,
    specialRequirements: b.specialRequirements,
    butlerId: null,
    ...patch,
  });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'D', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  foot = await addItem(ctx, { name: '足底', category: '足疗', price: 9800 });
  const opts = (await api<GroupPackageOptions>(ctx.app, ctx.owner, 'GET', '/api/group-packages/options')).body;
  ticket = { id: opts.ticketTypes[0]!.id, price: opts.ticketTypes[0]!.price12h! };
  list = ticket.price + 2 * 9800;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('套餐每人优惠价（TD1）', async ({ step }) => {
  await step('不高于门市价；旧页面改套餐留着原来的；带 null 去掉', async () => {
    expect(code(await savePkg({ code: 'D-HI', name: '太贵', lines: LINES(), dealPriceCents: list + 1 }))).toBe('DEAL_PRICE_ABOVE_LIST');
    const r = await savePkg({ code: 'D-1', name: '优惠套餐', defaultPayMode: 'all_master', lines: LINES(), dealPriceCents: list - 5000 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    pkgId = r.body.find((p) => p.code === 'D-1')!.id;
    expect(await pkgOf(pkgId)).toMatchObject({ perPersonPriceCents: list, dealPriceCents: list - 5000 });
    // 升级前的页面不带这一项：留着
    expect((await savePkg({ code: 'D-1', name: '优惠套餐', defaultPayMode: 'all_master', lines: LINES() }, pkgId)).status).toBe(200);
    expect((await pkgOf(pkgId)).dealPriceCents).toBe(list - 5000);
    // 改了清单，原来的优惠价比新的门市价高：拒绝
    expect(code(await savePkg({ code: 'D-1', name: '优惠套餐', lines: [{ kind: 'item', refId: foot, qty: 1 }] }, pkgId))).toBe('DEAL_PRICE_ABOVE_LIST');
    const p2 = await savePkg({ code: 'D-2', name: '没优惠', lines: LINES(), dealPriceCents: 3000 });
    plainPkgId = p2.body.find((p) => p.code === 'D-2')!.id;
    expect((await savePkg({ code: 'D-2', name: '没优惠', lines: LINES(), dealPriceCents: null }, plainPkgId)).status).toBe(200);
    expect((await pkgOf(plainPkgId)).dealPriceCents).toBeNull();
    // 等于门市价可以（不打折）
    expect((await savePkg({ code: 'D-3', name: '原价', lines: LINES(), dealPriceCents: list })).status).toBe(200);
  });
  await step('旧版套餐（没有清单）不能设优惠价', async () => {
    const r = await savePkg({ code: 'D-OLD', name: '旧版', defaultPayMode: 'partial_self', rules: { coverTicket: true }, dealPriceCents: 1000 });
    expect(code(r)).toBe('DEAL_PRICE_NEEDS_LINES');
  });
});

test('预订的每人成交价、保底人数、附加优惠（TD2、TD3、TD10）', async ({ step }) => {
  await step('不带的照套餐优惠价抄，套餐没设优惠价照门市价，没选套餐为空', async () => {
    expect((await book({ teamName: '照优惠价', expectedCount: 5, packageId: pkgId })).dealPriceCents).toBe(list - 5000);
    expect((await book({ teamName: '照门市价', expectedCount: 5, packageId: plainPkgId })).dealPriceCents).toBe(list);
    const none = await book({ teamName: '没套餐', expectedCount: 5 });
    expect(none).toMatchObject({ dealPriceCents: null, minCount: null, extras: [] });
  });
  await step('管家能改价、设保底与附加优惠；不能高于门市价、保底不能多于预计人数、没选套餐的不能设', async () => {
    const b = await book({ teamName: '议价团', expectedCount: 20, packageId: pkgId, dealPriceCents: 66000 > list ? list - 100 : 66000, minCount: 18, extras: [' 包房 1 间，赠送 ', '', 'PS5 2 小时'] });
    expect(b).toMatchObject({ minCount: 18, extras: ['包房 1 间，赠送', 'PS5 2 小时'] });
    expect(code(await post(ctx.owner, { teamName: '太贵', expectedCount: 5, packageId: pkgId, dealPriceCents: list + 1 }))).toBe('DEAL_PRICE_ABOVE_LIST');
    expect(code(await post(ctx.owner, { teamName: '保底多', expectedCount: 5, packageId: pkgId, minCount: 6 }))).toBe('MIN_COUNT_ABOVE_EXPECTED');
    expect(code(await post(ctx.owner, { teamName: '没套餐议价', expectedCount: 5, dealPriceCents: 1000 }))).toBe('DEAL_PRICE_NEEDS_PACKAGE');
    expect(code(await post(ctx.owner, { teamName: '没套餐保底', expectedCount: 5, minCount: 3 }))).toBe('MIN_COUNT_NEEDS_PACKAGE');
    expect((await post(ctx.owner, { teamName: '附加太多', expectedCount: 5, extras: Array.from({ length: 11 }, (_, i) => `第 ${i} 条`) })).status).toBe(400);
  });
  await step('发卡台没有「团队预订」权限：现场新建照套餐优惠价，带成交价、保底、附加优惠的拒绝', async () => {
    const walk = { source: 'walkin', teamName: '现场团', expectedCount: 3, packageId: pkgId };
    expect((await post(ctx.clerk, { ...walk, dealPriceCents: 1000 })).status).toBe(403);
    expect((await post(ctx.clerk, { ...walk, minCount: 2 })).status).toBe(403);
    expect((await post(ctx.clerk, { ...walk, extras: ['包房'] })).status).toBe(403);
    // 带空的（页面不显示这几项时也可能带）照样能建
    expect((await book({ ...walk, extras: [], dealPriceCents: null, minCount: null }, ctx.clerk)).dealPriceCents).toBe(list - 5000);
  });
});

test('改预订（TD2、TD5）', async ({ step }) => {
  await step('改价记操作记录（原价）；旧页面不带的留着；带 null 回到套餐优惠价；换套餐回到新套餐的价、保底去掉', async () => {
    const b = await book({ teamName: '改价团', expectedCount: 10, packageId: pkgId, minCount: 8 });
    const r = await put(b, { dealPriceCents: 50000 > list ? list - 200 : 50000 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const changed = r.body.dealPriceCents!;
    const [log] = await ctx.sql<{ detail: { dealPriceCents: number; dealPriceFrom: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'group_booking_updated' AND target_id = ${b.id} ORDER BY id DESC LIMIT 1`;
    expect(log!.detail).toMatchObject({ dealPriceCents: changed, dealPriceFrom: list - 5000 });
    // 旧页面：不带成交价、保底、附加优惠
    const kept = await put(r.body, { leaderName: '换人' });
    expect(kept.body).toMatchObject({ dealPriceCents: changed, minCount: 8, leaderName: '换人' });
    expect((await put(kept.body, { dealPriceCents: null })).body.dealPriceCents).toBe(list - 5000);
    const plain = await pkgOf(plainPkgId);
    const swapped = await put(kept.body, { packageId: plainPkgId, ticketTypeId: plain.ticketTypeId, rules: plain.rules });
    expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
    expect(swapped.body).toMatchObject({ dealPriceCents: list, minCount: null });
    // 保底多于人数：拒绝；人数改少到保底以下也拒绝
    expect(code(await put(swapped.body, { minCount: 11 }))).toBe('MIN_COUNT_ABOVE_EXPECTED');
    const withMin = (await put(swapped.body, { minCount: 6 })).body;
    expect(code(await put(withMin, { expectedCount: 5 }))).toBe('MIN_COUNT_ABOVE_EXPECTED');
  });
  await step('发过牌也能改价；发卡台调人数不能调到保底以下（TD4）', async () => {
    const b = await book({ teamName: '调人数团', expectedCount: 6, packageId: pkgId, minCount: 4 });
    const ci = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'D001', zone: 'male' }], groupBookingId: b.id });
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    const issued = (await api<GroupBookingDetail>(ctx.app, ctx.owner, 'GET', `/api/group-bookings/${b.id}`)).body;
    expect((await put(issued, { dealPriceCents: list - 100 })).body.dealPriceCents).toBe(list - 100);
    const count = (n: number) => api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/count`, { expectedCount: n, reason: '现场少来' });
    const low = await count(3);
    expect(code(low)).toBe('GROUP_COUNT_BELOW_MIN');
    expect(message(low)).toContain('保底 4 人');
    expect((await count(4)).status).toBe(200);
    // 团队卡片：成交价、保底人数照预订上的
    const visitId = (ci.body as { visits: { id: number }[] }).visits[0]!.id;
    const card = (await api<{ team: VisitTeamCard | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team`)).body.team!;
    expect(card).toMatchObject({ perPersonPriceCents: list, dealPriceCents: list - 100, minCount: 4 });
  });
});

describe('导入（TD6）', () => {
  it('第 8、9 列：成交价、保底人数；不对的报第几行，整批不写', async () => {
    const pkg = await pkgOf(pkgId);
    const rows = [
      { businessDate: today, teamName: '导入议价', leaderName: '郑', expectedCount: 10, packageCode: pkg.code, dealPriceCents: list - 300, minCount: 8 },
      { businessDate: today, teamName: '导入照套餐', leaderName: '冯', expectedCount: 6, packageCode: pkg.code },
    ];
    const bad = await api(ctx.app, ctx.owner, 'POST', '/api/group-bookings/import', { clientKey: randomUUID(), rows: [rows[1], { ...rows[0], minCount: 11 }] });
    expect(code(bad)).toBe('MIN_COUNT_ABOVE_EXPECTED');
    expect(message(bad)).toContain('第 2 行');
    const typo = await api(ctx.app, ctx.owner, 'POST', '/api/group-bookings/import', { clientKey: randomUUID(), rows: [{ ...rows[0], dealPriceCents: '六百' }] });
    expect(typo.status).toBe(400);
    expect(message(typo)).toContain('第 1 行');
    const [cnt] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM group_bookings WHERE team_name LIKE '导入%'`;
    expect(cnt!.n).toBe(0);
    const ok = await api<{ bookings: GroupBookingDetail[] }>(ctx.app, ctx.owner, 'POST', '/api/group-bookings/import', { clientKey: randomUUID(), rows });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.bookings.map((b) => [b.teamName, b.dealPriceCents, b.minCount])).toEqual([
      ['导入议价', list - 300, 8],
      ['导入照套餐', list - 5000, null],
    ]);
  });
});

describe('门市价含服务费（店主 2026-12-13：团队套餐是含服务费的一口价）', () => {
  const setFee = (bp: number) => api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: bp });

  it('服务费 10%：门市价 = 清单合计 + 服务费，优惠价、成交价能定到它、不能高于它；没设优惠价的照它抄；比例调低以后旧预订照样能改别的', async () => {
    expect((await setFee(1000)).status).toBe(200);
    try {
      const fee = Math.floor((list * 1000 + 5000) / 10_000);
      const gross = list + fee;
      // 页面算门市价用的比例：选项、套餐、预订、团队卡片都带着
      expect((await api<GroupPackageOptions>(ctx.app, ctx.owner, 'GET', '/api/group-packages/options')).body.serviceFeeBp).toBe(1000);
      // 套餐：优惠价能高过清单合计、定到含服务费的门市价；再高 1 分拒绝，报门市价怎么来的
      const hi = await savePkg({ code: 'F-HI', name: '太贵', lines: LINES(), dealPriceCents: gross + 1 });
      expect(code(hi)).toBe('DEAL_PRICE_ABOVE_LIST');
      expect(message(hi)).toContain(`门市价 ¥`);
      expect(message(hi)).toContain('服务费 10%');
      const r = await savePkg({ code: 'F-1', name: '一口价', defaultPayMode: 'all_master', lines: LINES(), dealPriceCents: gross });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const fixed = r.body.find((p) => p.code === 'F-1')!;
      expect(fixed).toMatchObject({ perPersonPriceCents: list, dealPriceCents: gross, serviceFeeBp: 1000 });
      const plain = (await savePkg({ code: 'F-2', name: '照门市价', lines: LINES() })).body.find((p) => p.code === 'F-2')!;

      // 预订：没设优惠价的套餐照含服务费的门市价抄；管家能定到门市价，再高拒绝
      const copied = await book({ teamName: '照含服务费', expectedCount: 4, packageId: plain.id });
      expect(copied).toMatchObject({ dealPriceCents: gross, serviceFeeBp: 1000 });
      expect(code(await post(ctx.owner, { teamName: '太贵', expectedCount: 4, packageId: fixed.id, dealPriceCents: gross + 1 }))).toBe('DEAL_PRICE_ABOVE_LIST');
      const between = await book({ teamName: '高过清单合计', expectedCount: 4, packageId: fixed.id, dealPriceCents: list + 1 });
      expect(between.dealPriceCents).toBe(list + 1);

      // 团队卡片带比例，收银台照它算门市价
      const ci = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'D010', zone: 'male' }], groupBookingId: copied.id });
      expect(ci.status, JSON.stringify(ci.body)).toBe(201);
      const visitId = (ci.body as { visits: { id: number }[] }).visits[0]!.id;
      const card = (await api<{ team: VisitTeamCard | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team`)).body.team!;
      expect(card).toMatchObject({ perPersonPriceCents: list, dealPriceCents: gross, serviceFeeBp: 1000 });

      // 比例调回 0：成交价比现在的门市价高的旧预订，只改负责人照样能存；要改成交价就得不高于现在的门市价
      expect((await setFee(0)).status).toBe(200);
      const kept = await put(between, { leaderName: '换人' });
      expect(kept.status, JSON.stringify(kept.body)).toBe(200);
      expect(kept.body).toMatchObject({ dealPriceCents: list + 1, leaderName: '换人', serviceFeeBp: 0 });
      expect(code(await put(kept.body, { dealPriceCents: list + 2 }))).toBe('DEAL_PRICE_ABOVE_LIST');
      expect((await put(kept.body, { dealPriceCents: list })).body.dealPriceCents).toBe(list);
    } finally {
      await setFee(0);
    }
  });
});

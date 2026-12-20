// 房间价格表 5e-3a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 4.3 节、第 8 节第 5 条，FJ10）：轰趴房的价只在价格表，接上数据库走一遍。
//   · 开关关着：照旧按价目表「轰趴房」那几档（结束时取盖得住的最便宜一档），开单不用选档；
//   · 开关打开、价格表那一行只卖套餐：开单要选一档（不选、选没有的拒绝）；看板、房态卡片列出能选的几档；
//   · 选 4 小时档用 3 小时收 4 小时档；用 5 小时自动升到 12 小时档；结账预览、使用单的估价与结束时挂的一样；
//   · 开单以后店里改了价格表，这一单照开单那一刻的快照收；结账前要先结束（USAGE_UNCHARGED）；重提不重复挂；
//   · 打开以前开的照旧按价目表收完；预约到店没问档照预约时长取盖得住的最短一档；自检照常通过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { UsageBoard, UsageDetail } from '../src/shared/usages';
import type { Deps, OpContext } from '../src/server/lib/context';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { endUsage } from '../src/server/modules/usages';
import { lineSkuCodeSql, lineSkuRefSql } from '../src/server/modules/product-sku-codes';
import { syncProductLibrary } from '../src/server/modules/product-library/sync';
import type { ExecutiveReport } from '../src/shared/reports';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;
let categoryId = 0;
const sid: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成派对区,Sample Party,合成样例'].join('\r\n');
const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L2,P,P301,轰趴房,20,合成轰趴房,,合成轰趴房 P301,'].join('\r\n');
/** 价目表「轰趴房」一行（开关关着时照它收）：6 小时 2999、12 小时 2599（合成价） */
const VARIANTS = [
  { label: '120平 6小时', minutes: 360, priceCents: 299900, unit: '', roomNumbers: ['P301'], seats: 20 },
  { label: '120平 12小时', minutes: 720, priceCents: 259900, unit: '', roomNumbers: ['P301'], seats: 20 },
];
/** 价格表那一行只卖套餐：4 小时 999、12 小时 1599（第 4.3 节的样子，合成价） */
const PACKAGE: RoomPricePlan = {
  mode: 'package',
  tiers: [
    { hours: 4, price: 99900 },
    { hours: 12, price: 159900 },
  ],
};

const enter = async () => {
  tagNo += 1;
  const code = `W${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const visitId = r.body.visits[0].id as number;
  const [v] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${visitId}`;
  return { visitId, tagCode: code, billId: Number(v!.billId) };
};
const open = (tagCode: string, extra: Record<string, unknown> = {}) => api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid.P301, tagCode, guests: 8, ...extra });
const actor = () => ({ id: ctx.clerkId, username: 'clerk', displayName: '店员', role: 'clerk' as const, duties: [], mustChangePassword: false });
const endAfter = (u: UsageDetail, minutes: number, clientKey = randomUUID()) =>
  endUsage(deps, u.id, { clientKey }, { actor: actor(), at: new Date(new Date(u.openedAt).getTime() + minutes * 60_000) } satisfies OpContext);
const feeLines = (billId: number) =>
  ctx.sql<{ name: string; amount: number }[]>`
    SELECT l.name, l.amount FROM bill_lines l WHERE l.bill_id = ${billId} AND l.status = 'active' AND l.ticket_type_id IS NULL ORDER BY l.id`;
const errCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const roomRules = async (patch: Partial<RoomCenterRules> | Record<string, unknown>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 把使用单的开单时刻往前挪（结账预览、看板按此刻算） */
const ageUsage = (id: number, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE space_usages DISABLE TRIGGER USER`;
    await tx`UPDATE space_usages SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE id = ${id}`;
    await tx`ALTER TABLE space_usages ENABLE TRIGGER USER`;
  });
const setPrice = (plan: RoomPricePlan) => ctx.sql`UPDATE room_category_fee_plans SET price_mode = ${plan.mode}, tiers = ${ctx.sql.json((plan.tiers ?? []) as never)} WHERE category_id = ${categoryId}`;
const selfCheck = async () => {
  for (const c of await frontdeskChecks(ctx.sql)) expect(c.ok, `${c.key}: ${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of (await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body.spaces as { id: number; code: string }[]) sid[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const u = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { businessTypes: ['轰趴房'], pricing: {} });
  expect(u.status, JSON.stringify(u.body)).toBe(200);
  // 价目表「轰趴房」一行（开关关着时照它收；房态中心规则「按导入的房间价格」默认开着，宽限 10 分钟）
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, room_numbers, variants, sort_order)
    VALUES (${set!.id}, 'room', 'party_room', '轰趴房', 'single', 299900, 360, ${ctx.sql.array(['P301'])}, ${ctx.sql.json(VARIANTS)}, 1)`;
  // 价格表：「轰趴房」一组、一行只卖套餐，P301 归这一行
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('轰趴房', 'leisure', ${owner!.id}, ${owner!.id}) RETURNING id`;
  const [c] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, sort_order, group_id, created_by, updated_by) VALUES ('合成 120㎡', 'party', 90, ${g!.id}, ${owner!.id}, ${owner!.id}) RETURNING id`;
  categoryId = Number(c!.id);
  await ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, tiers) VALUES (${categoryId}, ${owner!.id}, 'package', ${ctx.sql.json(PACKAGE.tiers as never)})`;
  await ctx.sql`UPDATE spaces SET room_category_id = ${categoryId} WHERE id = ${sid.P301!}`;
});
afterAll(async () => ctx?.close());

test('轰趴房按价格表（5e-3a）', async ({ step }) => {
  await step('开关关着：照旧按价目表那几档，开单不用选档；看板不列档', async () => {
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
    expect(board.spaces.find((s) => s.code === 'P301')!.partyTiers ?? null).toBeNull();
    const g = await enter();
    const r = await open(g.tagCode);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const done = await endAfter(r.body as UsageDetail, 7 * 60);
    expect(done.fee?.amount).toBe(259900);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([259900]);
  });

  let before: UsageDetail;
  await step('开关打开以前开的：照旧按价目表收完', async () => {
    const g = await enter();
    const r = await open(g.tagCode);
    expect(r.status).toBe(200);
    before = r.body as UsageDetail;
    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
    const done = await endAfter(before, 7 * 60);
    expect([done.fee?.amount, done.price ?? null]).toEqual([259900, null]);
  });

  await step('开关打开：开单要选一档；看板、房态卡片列出能选的档', async () => {
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
    expect(board.spaces.find((s) => s.code === 'P301')!.partyTiers).toEqual([
      { hours: 4, price: 99900 },
      { hours: 12, price: 159900 },
    ]);
    const rc = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
    expect(rc.rooms.find((r) => r.code === 'P301')?.partyTiers).toHaveLength(2);
    const g = await enter();
    const none = await open(g.tagCode);
    expect([none.status, errCode(none)]).toEqual([422, 'USAGE_TIER']);
    const bad = await open(g.tagCode, { tierHours: 6 });
    expect([bad.status, errCode(bad)]).toEqual([422, 'USAGE_TIER']);
  });

  await step('选 4 小时档用 3 小时：收 999；估价与结束时一样；重提不重复挂', async () => {
    const g = await enter();
    const r = await open(g.tagCode, { tierHours: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const u = r.body as UsageDetail;
    expect(u.price).toMatchObject({ tierHours: 4, amount: 99900 });
    expect([u.catalog ?? null, u.pricing ?? null, u.priced]).toEqual([null, null, true]);
    const key = randomUUID();
    const done = await endAfter(u, 180, key);
    expect(done.fee?.amount).toBe(99900);
    await endAfter(u, 180, key);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([99900]);
    expect((await feeLines(g.billId))[0]!.name).toContain('4 小时档');
    const paid = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g.visitId}`);
    expect(paid.body.totalAmount).toBeGreaterThanOrEqual(99900);
  });

  await step('用 5 小时：自动升到 12 小时档收 1599；结账前要先结束，预览估价与结束时一样', async () => {
    const g = await enter();
    const u = (await open(g.tagCode, { tierHours: 4 })).body as UsageDetail;
    await ageUsage(u.id, 5 * 60);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g.visitId}`)).body as {
      totalAmount: number;
      usages: { usageId: number; priced: boolean; estimate: number | null }[];
    };
    expect(p.usages.find((x) => x.usageId === u.id)).toMatchObject({ priced: true, estimate: 159900 });
    const pay = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [g.visitId],
      expectedTotal: p.totalAmount,
      payments: [{ method: 'cash', amount: p.totalAmount }],
    });
    expect([pay.status, errCode(pay)]).toEqual([409, 'USAGE_UNCHARGED']);
    const one = (await api(ctx.app, ctx.clerk, 'GET', `/api/usages/${u.id}`)).body as UsageDetail;
    expect(one.price?.amount).toBe(159900);
    const done = await endUsage(deps, u.id, { clientKey: randomUUID() }, { actor: actor() });
    expect(done.fee?.amount).toBe(159900);
  });

  await step('开单以后改了价格表：这一单照开单那一刻的快照收', async () => {
    const g = await enter();
    const u = (await open(g.tagCode, { tierHours: 4 })).body as UsageDetail;
    await setPrice({
      mode: 'package',
      tiers: [
        { hours: 4, price: 129900 },
        { hours: 12, price: 199900 },
      ],
    });
    const done = await endAfter(u, 120);
    expect(done.fee?.amount).toBe(99900);
    await setPrice(PACKAGE);
  });

  await step('结账（5e-4b，JG21、JG27）：按快照开的单，房费明细带房型编码、记价格表的营业额项，经营总览「按商品类目」归 FX；打开以前开的一分不变', async () => {
    await syncProductLibrary(ctx.sql);
    const [sku] = await ctx.sql<{ skuCode: string }[]>`SELECT sku_code FROM product_skus WHERE source_kind = 'room_category' AND source_key = ${String(categoryId)}`;
    expect(sku?.skuCode).toMatch(/^FX\d+/);
    // 价格表那一行填了营业额项（JG21）：开单那一刻记进快照
    await ctx.sql`UPDATE room_category_fee_plans SET revenue_item = '轰趴营业' WHERE category_id = ${categoryId}`;
    const g = await enter();
    const u = (await open(g.tagCode, { tierHours: 4 })).body as UsageDetail;
    // 往前挪开单时刻、此刻结束（房费明细挂在结账以前，报表按结账那一刻的明细对编码）
    await ageUsage(u.id, 180);
    await endUsage(deps, u.id, { clientKey: randomUUID() }, { actor: actor() });
    // 开单以后再改营业额项：这一单照开单那一刻的快照
    await ctx.sql`UPDATE room_category_fee_plans SET revenue_item = '后来改的' WHERE category_id = ${categoryId}`;
    const ref = lineSkuRefSql(ctx.sql, 'l');
    const lines = await ctx.sql<{ kind: string | null; key: string | null; code: string | null }[]>`
      SELECT ${ref.kind} AS kind, ${ref.key} AS key, ${lineSkuCodeSql(ctx.sql, 'l')} AS code
      FROM bill_lines l WHERE l.bill_id = ${g.billId} AND l.status = 'active' AND l.ticket_type_id IS NULL`;
    expect(lines).toEqual([{ kind: 'room_category', key: String(categoryId), code: sku!.skuCode }]);
    // 打开以前开的那一单（第二步，价目表那几档）一起结：部门照旧记业态、对不上编码（SK13）
    const [old] = await ctx.sql<{ visitId: number }[]>`SELECT visit_id FROM space_usages WHERE id = ${before.id}`;
    const ref0 = await ctx.sql<{ kind: string | null }[]>`
      SELECT ${ref.kind} AS kind FROM bill_lines l JOIN space_usage_charges uc ON uc.line_id = l.id WHERE uc.usage_id = ${before.id}`;
    expect(ref0).toEqual([{ kind: null }]);
    const checkout = async (visitId: number) => {
      const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as { totalAmount: number };
      const pay = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
        clientKey: randomUUID(),
        visitIds: [visitId],
        expectedTotal: p.totalAmount,
        payments: [{ method: 'cash', amount: p.totalAmount }],
      });
      expect(pay.status, JSON.stringify(pay.body)).toBe(200);
      return Number(pay.body.id);
    };
    const itemsOf = (checkoutId: number) =>
      ctx.sql<{ category: string; name: string; amount: number }[]>`
        SELECT category, name, amount::int AS amount FROM checkout_items WHERE checkout_id = ${checkoutId} AND category <> '门票' ORDER BY category`;
    const priced = await checkout(g.visitId);
    expect(await itemsOf(priced)).toEqual([{ category: '轰趴营业', name: '房费', amount: 99900 }]);
    const legacy = await checkout(Number(old!.visitId));
    expect(await itemsOf(legacy)).toEqual([{ category: '轰趴房', name: '房费', amount: 259900 }]);
    const [ck] = await ctx.sql<{ day: string }[]>`SELECT business_date::text AS day FROM checkouts WHERE id = ${priced}`;
    const r = (await api<ExecutiveReport>(ctx.app, ctx.owner, 'GET', `/api/reports/executive?from=${ck!.day}&to=${ck!.day}`)).body;
    expect(r.items.find((i) => i.category === '轰趴营业' && i.name === '房费')).toMatchObject({ skuCodes: [sku!.skuCode], skuRoot: 'FX', amount: 99900 });
    expect(r.items.find((i) => i.category === '轰趴房' && i.name === '房费')).toMatchObject({ skuCodes: [], skuRoot: null, amount: 259900 });
    await ctx.sql`UPDATE room_category_fee_plans SET revenue_item = '' WHERE category_id = ${categoryId}`;
  });

  await step('预约到店没问档：照预约时长取盖得住的最短一档', async () => {
    const g = await enter();
    const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const q = new URLSearchParams({ kind: 'space', date: tomorrow, spaceId: String(sid.P301), durationMinutes: '360' });
    const slots = (await api(ctx.app, ctx.clerk, 'GET', `/api/bookings/slots?${q}`)).body as { startsAt: string; free: number }[];
    const slot = slots.find((x) => x.free > 0)!;
    const b = await api(ctx.app, ctx.clerk, 'POST', '/api/bookings', {
      clientKey: randomUUID(),
      guestName: '电话客人',
      guestPhone: '13900000001',
      kind: 'space',
      spaceId: sid.P301,
      startsAt: slot.startsAt,
      durationMinutes: 360,
      guests: 8,
    });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const arrive = await api(ctx.app, ctx.clerk, 'POST', `/api/bookings/${b.body.id}/change`, { clientKey: randomUUID(), action: 'arrive', tagCode: g.tagCode });
    expect(arrive.status, JSON.stringify(arrive.body)).toBe(200);
    const [row] = await ctx.sql<{ tierHours: number }[]>`SELECT price_tier_hours AS tier_hours FROM space_usages WHERE space_id = ${sid.P301!} AND status = 'open'`;
    expect(Number(row!.tierHours)).toBe(12);
    const [open1] = await ctx.sql<{ id: number }[]>`SELECT id FROM space_usages WHERE space_id = ${sid.P301!} AND status = 'open'`;
    await endUsage(deps, Number(open1!.id), { clientKey: randomUUID() }, { actor: actor() });
  });

  await step('自检', selfCheck);
});

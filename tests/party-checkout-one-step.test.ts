// 房间价格表 5e-4a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 8 节「顺手一起改」）：轰趴房在收银台一步「结束并结账」，接上数据库走一遍。
//   · 开关关着（打开以前开的、照价目表收的）：照旧「请先结束使用」——核对不带一步结束的金额，带了也拒，使用单还开着、账上一分不变；
//   · 开关打开、按价格表开的（选 4 小时档用了 5 小时，升到 12 小时档 1599）：核对里应收多算 1599（与「结束使用」同一个算法），结账入账同一个数，
//     使用单结束、房费那一行挂在手牌账单上；与「先结束使用再结账」收的一样；
//   · 看到的房费过时了（又升一档前后）照新的；还开着没带上的照旧拒；原样重提不多记；自检全过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { UsageDetail } from '../src/shared/usages';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { Deps, OpContext } from '../src/server/lib/context';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { endUsage } from '../src/server/modules/usages';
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

const preview = async (visitId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as CheckoutPreview;
const pay = (visitId: number, total: number, extra: Record<string, unknown> = {}, clientKey: string = randomUUID()) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey,
    visitIds: [visitId],
    expectedTotal: total,
    payments: total > 0 ? [{ method: 'cash', amount: total }] : [],
    ...extra,
  });
const usageStatus = async (id: number) => {
  const [u] = await ctx.sql<{ status: string; closeKind: string | null }[]>`SELECT status, close_kind FROM space_usages WHERE id = ${id}`;
  return [u!.status, u!.closeKind];
};

test('轰趴房在收银台结束并结账（5e-4a）', async ({ step }) => {
  let old = { visitId: 0, tagCode: '', billId: 0 };
  let oldUsage = 0;
  await step('开关关着时开的（照价目表收）：照旧先结束使用，核对不带一步结束的金额，带了也拒，一分不变', async () => {
    old = await enter();
    const r = await open(old.tagCode);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    oldUsage = (r.body as UsageDetail).id;
    await ageUsage(oldUsage, 5 * 60);
    const p = await preview(old.visitId);
    expect(p.usages?.[0]).toMatchObject({ usageId: oldUsage, priced: true });
    expect(p.usages?.[0]?.due).toBeUndefined();
    expect(p.visits[0]!.usageFees).toBeUndefined();
    const plain = await pay(old.visitId, p.totalAmount);
    expect([plain.status, errCode(plain)]).toEqual([409, 'USAGE_UNCHARGED']);
    const asked = await pay(old.visitId, p.totalAmount + 299900, { usageCheckouts: [{ usageId: oldUsage, expectedFee: 299900 }] });
    expect([asked.status, errCode(asked)]).toEqual([422, 'USAGE_CHECKOUT_OFF']);
    expect(await usageStatus(oldUsage)).toEqual(['open', null]);
    expect(await feeLines(old.billId)).toEqual([]);
  });

  let one = 0;
  await step('开关打开、按价格表开的：选 4 小时档用了 5 小时，核对多算 1599（与结束使用同一个算法），结账入账同一个数、一起结束', async () => {
    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
    // 开关关着时开的那间先在前台结束（照价目表收），腾出房间
    const ended = await endAfter((await api(ctx.app, ctx.clerk, 'GET', `/api/usages/${oldUsage}`)).body as UsageDetail, 0);
    expect(ended.fee?.amount).toBe(259900); // 价目表盖得住的最便宜一档（12 小时 2599，合成价）
    const g = await enter();
    const r = await open(g.tagCode, { tierHours: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const u = r.body as UsageDetail;
    await ageUsage(u.id, 5 * 60);
    const p = await preview(g.visitId);
    expect(p.usages?.[0]).toMatchObject({ usageId: u.id, priced: true, due: 159900 });
    expect(p.visits[0]!.usageFees).toEqual([expect.objectContaining({ usageId: u.id, amount: 159900 })]);
    const oldClient = await pay(g.visitId, p.totalAmount);
    expect([oldClient.status, errCode(oldClient)]).toEqual([409, 'USAGE_UNCHARGED']);
    const stale = await pay(g.visitId, p.totalAmount - 60000, { usageCheckouts: [{ usageId: u.id, expectedFee: 99900 }] });
    expect([stale.status, errCode(stale)]).toEqual([409, 'USAGE_FEE_CHANGED']);
    const key = randomUUID();
    const ok = await pay(g.visitId, p.totalAmount, { usageCheckouts: [{ usageId: u.id, expectedFee: 159900 }] }, key);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    one = p.totalAmount;
    expect(await usageStatus(u.id)).toEqual(['closed', 'end']);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([159900]);
    const again = await pay(g.visitId, p.totalAmount, { usageCheckouts: [{ usageId: u.id, expectedFee: 159900 }] }, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([159900]);
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'usage_end' AND target_id = ${u.id} AND (detail->>'atCheckout')::boolean`;
    expect(audit!.n).toBe(1);
    await selfCheck();
  });

  await step('打单并锁单以后照样一步结束并结账（锁在这笔结账里一并解开；Codex #808 P1）', async () => {
    const g = await enter();
    const u = (await open(g.tagCode, { tierHours: 4 })).body as UsageDetail;
    await ageUsage(u.id, 5 * 60);
    const lock = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [g.visitId], reason: '打单' });
    expect(lock.status, JSON.stringify(lock.body)).toBe(200);
    const p = await preview(g.visitId);
    expect(p.usages?.[0]?.due).toBe(159900);
    const r = await pay(g.visitId, p.totalAmount, { usageCheckouts: [{ usageId: u.id, expectedFee: 159900 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await usageStatus(u.id)).toEqual(['closed', 'end']);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([159900]);
  });

  await step('通用团购券不抵一步结束的房费（JG52；Codex #808 P1）：能抵的上限不含它，房费照收', async () => {
    const g = await enter();
    const u = (await open(g.tagCode, { tierHours: 4 })).body as UsageDetail;
    await ageUsage(u.id, 5 * 60);
    const h = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${g.visitId}/group-buys`, {
      clientKey: randomUUID(),
      platform: 'meituan',
      dealName: '合成通用券',
      code: 'MT0000008081',
      faceCents: 500000,
    });
    expect(h.status, JSON.stringify(h.body)).toBe(200);
    const p = await preview(g.visitId);
    expect(p.usages?.[0]?.due).toBe(159900);
    // 能抵的只有一步结束以外的（门票等）：应收减去团购券以后还剩整笔房费
    expect(p.totalAmount - (p.groupBuyAmount ?? 0) - (p.lineDiscountAmount ?? 0)).toBe(159900);
    const held = (p.groupBuys ?? []).filter((x) => x.amount > 0).map((x) => ({ method: 'coupon', platform: x.platform, code: x.code, dealName: x.dealName, amount: x.amount, holdId: x.id }));
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [g.visitId],
      expectedTotal: p.totalAmount,
      payments: [...held, { method: 'cash', amount: 159900 }],
      usageCheckouts: [{ usageId: u.id, expectedFee: 159900 }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await selfCheck();
  });

  await step('对照：先结束使用、再到收银台结账，收的一样', async () => {
    const g = await enter();
    const u = (await open(g.tagCode, { tierHours: 4 })).body as UsageDetail;
    await ageUsage(u.id, 5 * 60);
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/end`, { clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = await preview(g.visitId);
    expect(p.usages).toEqual([]);
    expect(p.totalAmount).toBe(one);
    expect((await pay(g.visitId, p.totalAmount)).status).toBe(200);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([159900]);
    await selfCheck();
  });
});

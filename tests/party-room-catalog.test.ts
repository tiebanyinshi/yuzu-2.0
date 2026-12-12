// 轰趴房开单后按价目表计房费（店主 2026-12-11，主线交接「附 3」；docs/CRM_ROOM_FLOW.md 第 44 节，RF52–RF54 待确认）：
//   · 开单即占用的房间，房号写在当前价目表「轰趴房」那一行里的，结束使用时按这间房的几档算一条房费，挂到使用人的手牌账单上；
//   · 6 小时内、6 到 12 小时、超 12 小时、包天；在业态计费之前、不另收开台费；没写到的房间照旧按业态计费；
//   · 页面（使用单、看板、平面图、结账预览）带上估算；结账前要先结束（USAGE_UNCHARGED）；重提不重复挂；
//   · 房态中心规则里「按导入的房间价格」关掉时不按价目表算。全部是合成数据（演示价目表的价也是合成的）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FloorMapData } from '../src/shared/floormap';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { UsageBoard, UsageDetail } from '../src/shared/usages';
import type { Deps, OpContext } from '../src/server/lib/context';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { endUsage } from '../src/server/modules/usages';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;
const item: Record<string, number> = {};
const sid: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成派对区,Sample Party,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L2,P,P201,轰趴房,20,合成轰趴房,,合成轰趴房 P201,',
  'L2,P,P202,派对房,12,合成派对房,,合成派对房 P202,',
  'L2,P,P203,派对房,12,合成派对房三,,合成派对房 P203,',
].join('\r\n');

/** 价目表「轰趴房」一行：120 平（P201）6 / 12 小时与包天，12 小时比 6 小时还便宜（与演示价目表一样是合成价）；80 平（P202）只有 6 / 12 小时 */
const VARIANTS = [
  { label: '120平 6小时', minutes: 360, priceCents: 299900, unit: '', roomNumbers: ['P201'], seats: 20 },
  { label: '120平 12小时', minutes: 720, priceCents: 259900, unit: '', roomNumbers: ['P201'], seats: 20 },
  { label: '120平 包天', minutes: null, priceCents: 399900, unit: '天', roomNumbers: ['P201'], seats: 20 },
  { label: '80平 6小时', minutes: 360, priceCents: 99900, unit: '', roomNumbers: ['P202'], seats: 12 },
  { label: '80平 12小时', minutes: 720, priceCents: 169900, unit: '', roomNumbers: ['P202'], seats: 12 },
];

const enter = async () => {
  tagNo += 1;
  const code = `W${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const visitId = r.body.visits[0].id as number;
  const [v] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${visitId}`;
  return { visitId, tagCode: code, billId: Number(v!.billId) };
};
const open = async (space: string, tagCode: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid[space], tagCode, guests: 6 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as UsageDetail;
};
const actor = () => ({ id: ctx.clerkId, username: 'clerk', displayName: '店员', role: 'clerk' as const, duties: [], mustChangePassword: false });
/** 开单之后过了 minutes 分钟结束（用操作时刻合成「用了多久」） */
const endAfter = (u: UsageDetail, minutes: number, clientKey = randomUUID()) =>
  endUsage(deps, u.id, { clientKey }, { actor: actor(), at: new Date(new Date(u.openedAt).getTime() + minutes * 60_000) } satisfies OpContext);
const linesOf = (billId: number) =>
  ctx.sql<{ name: string; quantity: number; unitPrice: number; amount: number; source: string }[]>`
    SELECT l.name, l.quantity, l.unit_price, l.amount, l.source FROM bill_lines l WHERE l.bill_id = ${billId} AND l.status = 'active' AND l.ticket_type_id IS NULL ORDER BY l.id`;
const preview = async (visitId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
const pay = async (visitId: number) => {
  const p = await preview(visitId);
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: p.totalAmount,
    payments: p.totalAmount > 0 ? [{ method: 'cash', amount: p.totalAmount }] : [],
  });
};
const roomRules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 开单、过 minutes 分钟结束：返回结束后的使用单与手牌账单上的明细 */
const useFor = async (space: string, minutes: number) => {
  const g = await enter();
  const u = await open(space, g.tagCode);
  const done = await endAfter(u, minutes);
  return { g, u, done, lines: await linesOf(g.billId) };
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
  for (const [name, price] of [
    ['派对房房费', 30000],
    ['派对房开台费', 5000],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: '派对房', price });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    item[name] = r.body.items.find((i: { name: string }) => i.name === name).id;
  }
  // 店主 2026-12-11：轰趴房加进「开单即占用」；派对房另有按小时的业态计费（带开台费）
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', {
    businessTypes: ['派对房', '轰趴房'],
    pricing: { 派对房: { feeItemId: item['派对房房费'], minMinutes: 60, stepMinutes: 30, openFeeItemId: item['派对房开台费'] } },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, room_numbers, variants, sort_order)
    VALUES (${set!.id}, 'room', 'party_room', '轰趴房', 'single', 99900, 360, ${ctx.sql.array(['P201', 'P202'])}, ${ctx.sql.json(VARIANTS)}, 1)`;
});
afterAll(async () => ctx?.close());

describe('轰趴房按价目表那几档计房费', () => {
  it('6 小时内、6 到 12 小时、超 12 小时：一条房费，名称写收了哪几档；在业态计费之前、不另收开台费', async () => {
    const a = await useFor('P202', 5 * 60);
    expect(a.u).toMatchObject({ priced: true, catalog: { name: '轰趴房', graceMinutes: 10 } });
    expect(a.done).toMatchObject({ status: 'closed', priced: true, fee: { amount: 99900, chargedMinutes: 360, openFee: 0 } });
    expect(a.lines).toEqual([{ name: '派对房 P202 房费（80平 6小时）', quantity: 1, unitPrice: 99900, amount: 99900, source: 'other' }]);
    // 6 小时过了宽限（10 分钟）：落到 12 小时那一档
    const b = await useFor('P202', 6 * 60 + 11);
    expect(b.lines).toEqual([{ name: '派对房 P202 房费（80平 12小时）', quantity: 1, unitPrice: 169900, amount: 169900, source: 'other' }]);
    // 超 12 小时（这间没有包天）：12 小时一档 + 零头按 6 小时
    const c = await useFor('P202', 13 * 60);
    expect(c.lines).toEqual([{ name: '派对房 P202 房费（80平 12小时+80平 6小时）', quantity: 1, unitPrice: 269800, amount: 269800, source: 'other' }]);
    expect(c.done.fee).toMatchObject({ amount: 269800, chargedMinutes: 1080 });
    // 结账：部门按业态（与业态计费的房费同一个归法）
    expect((await pay(c.g.visitId)).status).toBe(200);
    const [dept] = await ctx.sql<{ category: string; amount: number }[]>`
      SELECT ci.category, sum(ci.amount)::int AS amount FROM checkout_items ci JOIN checkout_bills cb ON cb.checkout_id = ci.checkout_id
      WHERE cb.bill_id = ${c.g.billId} AND ci.category = '派对房' GROUP BY ci.category`;
    expect(dept).toEqual({ category: '派对房', amount: 269800 });
    expect((await frontdeskChecks(ctx.sql)).every((x) => x.ok)).toBe(true);
  });

  it('包天：超 12 小时、一天以内收包天；超过一天按包天一天一天收、零头另算；12 小时比 6 小时便宜的就低收（业态没设计费的轰趴房也收）', async () => {
    expect((await useFor('P201', 4 * 60)).lines).toEqual([{ name: '轰趴房 P201 房费（120平 12小时）', quantity: 1, unitPrice: 259900, amount: 259900, source: 'other' }]);
    expect((await useFor('P201', 20 * 60)).lines).toEqual([{ name: '轰趴房 P201 房费（120平 包天）', quantity: 1, unitPrice: 399900, amount: 399900, source: 'other' }]);
    const d = await useFor('P201', 30 * 60);
    expect(d.lines).toEqual([{ name: '轰趴房 P201 房费（120平 包天+120平 12小时）', quantity: 1, unitPrice: 659800, amount: 659800, source: 'other' }]);
    expect(d.done.fee).toMatchObject({ amount: 659800, chargedMinutes: 1440 + 720 });
  });

  it('没写到的房间照旧按业态计费；重提不重复挂；结账前要先结束，预览里有按价目表的估算；看板、平面图带上几档', async () => {
    // P203 不在价目表里：照旧按小时与开台费
    const plain = await useFor('P203', 90);
    expect(plain.lines.map((l) => l.name)).toEqual(['派对房 P203 房费（每 30 分钟）', '派对房 P203 开台费']);

    const g = await enter();
    const u = await open('P201', g.tagCode);
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
    expect(board.spaces.find((s) => s.code === 'P201')).toMatchObject({ priced: true, pricing: null, catalog: { name: '轰趴房' } });
    expect(board.spaces.find((s) => s.code === 'P201')!.catalog!.tiers.map((t) => t.minutes)).toEqual([360, 720, 1440]);
    expect(board.spaces.find((s) => s.code === 'P203')).toMatchObject({ priced: true, catalog: null });
    const map = (await api(ctx.app, ctx.clerk, 'GET', '/api/floormap')).body as FloorMapData;
    expect(map.usages.find((x) => x.id === u.id)).toMatchObject({ catalog: { name: '轰趴房' } });
    const p = await previewCheckout(deps, [g.visitId], new Date(new Date(u.openedAt).getTime() + 14 * 60 * 60_000));
    expect(p.usages).toEqual([expect.objectContaining({ usageId: u.id, spaceCode: 'P201', priced: true, minutes: 840, estimate: 399900 })]);
    const refused = await pay(g.visitId);
    expect(refused.body.error.code).toBe('USAGE_UNCHARGED');
    const key = randomUUID();
    expect((await endAfter(u, 14 * 60, key)).fee).toMatchObject({ amount: 399900 });
    expect((await endAfter(u, 14 * 60, key)).fee).toMatchObject({ amount: 399900 });
    expect(await linesOf(g.billId)).toHaveLength(1);
    expect((await pay(g.visitId)).status).toBe(200);
    expect((await frontdeskChecks(ctx.sql)).every((x) => x.ok)).toBe(true);
  });

  it('房态中心「按导入的房间价格」关掉：不按价目表算（轰趴房没设业态计费，结束不收、结账时自动结束）', async () => {
    await roomRules({ roomPrice: { enabled: false, graceMinutes: 10 } });
    try {
      const g = await enter();
      const u = await open('P201', g.tagCode);
      expect(u).toMatchObject({ priced: false, catalog: null });
      expect((await pay(g.visitId)).status).toBe(200);
      expect(await linesOf(g.billId)).toEqual([]);
      // 派对房照旧按业态计费（价目表关了，P202 回到按小时）
      const b = await useFor('P202', 90);
      expect(b.lines.map((l) => l.name)).toEqual(['派对房 P202 房费（每 30 分钟）', '派对房 P202 开台费']);
    } finally {
      await roomRules({ roomPrice: { enabled: true, graceMinutes: 10 } });
    }
  });
});

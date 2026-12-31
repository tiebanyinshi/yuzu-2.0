// 房间价格表 5e-3a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 4.3 节、第 8 节第 5 条，FJ10）：轰趴房的价只在价格表，接上数据库走一遍。
// 店主 2026-12-20（JG59）改成：开单即占用的房收费完全照价格表，不看「新房费计价」开关——原来「开关关着照价目表那几档」两步改成下面头两步。
//   · 开关关着也照价格表：价格表那一行只卖套餐，开单要选一档（不选、选没有的拒绝）；看板、房态卡片列出能选的几档；
//   · 改动以前开的（没记快照的）照旧按价目表收完，开着的单不中途变价；
//   · 选 4 小时档用 3 小时收 4 小时档；用 5 小时自动升到 12 小时档；结账预览、使用单的估价与结束时挂的一样；
//   · 开单以后店里改了价格表，这一单照开单那一刻的快照收；结账前要先结束（USAGE_UNCHARGED）；重提不重复挂；
//   · 预约到店没问档照预约时长取盖得住的最短一档；自检照常通过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { UsageBoard, UsageDetail } from '../src/shared/usages';
import type { Deps } from '../src/server/lib/context';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { endUsage } from '../src/server/modules/usages';
import { lineSkuCodeSql, lineSkuRefSql } from '../src/server/modules/product-sku-codes';
import { syncProductLibrary } from '../src/server/modules/product-library/sync';
import type { ExecutiveReport } from '../src/shared/reports';
import { api, setup, type TestContext, expectAllOk, errCode } from './helpers';
import { roomKit } from './room-kit';
import { PACKAGE_PLAN as PACKAGE, clerkActor, endUsageAfter, usageFeeLines, ageUsage as shiftUsage, setupPartyRoom } from './usage-kit';
import { enterWithBill, seqTag } from './desk-kit';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;
let categoryId = 0;
let partyRoom = 0;

const enter = () => enterWithBill(ctx, seqTag('W', ++tagNo));
const open = (tagCode: string, extra: Record<string, unknown> = {}) => api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: partyRoom, tagCode, guests: 8, ...extra });
const actor = () => clerkActor(ctx);
const endAfter = (u: UsageDetail, minutes: number, clientKey?: string) => endUsageAfter(ctx, u, minutes, clientKey);
const feeLines = (billId: number) => usageFeeLines(ctx, billId);
const { roomRules } = roomKit(() => ctx);
/** 把使用单的开单时刻往前挪（结账预览、看板按此刻算） */
const ageUsage = (id: number, minutes: number) => shiftUsage(ctx, id, minutes);
const setPrice = (plan: RoomPricePlan) => ctx.sql`UPDATE room_category_fee_plans SET price_mode = ${plan.mode}, tiers = ${ctx.sql.json((plan.tiers ?? []) as never)} WHERE category_id = ${categoryId}`;
const selfCheck = async () => expectAllOk(await frontdeskChecks(ctx.sql));

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  ({ spaceId: partyRoom, categoryId } = await setupPartyRoom(ctx));
});
afterAll(async () => ctx?.close());

test('轰趴房按价格表（5e-3a）', async ({ step }) => {
  await step('开关关着也照价格表（JG59）：开单要选一档；看板、房态卡片列出能选的档', async () => {
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(rules.newRoomFee.enabled).toBe(false);
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
    const p301 = board.spaces.find((s) => s.code === 'P301')!;
    expect(p301.partyTiers).toEqual([
      { hours: 4, price: 99900 },
      { hours: 12, price: 159900 },
    ]);
    expect([p301.pricePlan?.mode, p301.catalog ?? null, p301.pricing ?? null, p301.priced]).toEqual(['package', null, null, true]);
    const rc = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
    expect(rc.rooms.find((r) => r.code === 'P301')?.partyTiers).toHaveLength(2);
    const g = await enter();
    const none = await open(g.tagCode);
    expect([none.status, errCode(none)]).toEqual([422, 'USAGE_TIER']);
    const bad = await open(g.tagCode, { tierHours: 6 });
    expect([bad.status, errCode(bad)]).toEqual([422, 'USAGE_TIER']);
  });

  let before: UsageDetail;
  await step('改动以前开的（没记快照）：照旧按价目表那几档收完；打开开关也不中途变价', async () => {
    // 合成「改动以前开的」：这间房暂时不归价格表任何一行时开单（不记快照），开完再归回去
    await ctx.sql`UPDATE spaces SET room_category_id = NULL WHERE id = ${partyRoom}`;
    const g = await enter();
    const r = await open(g.tagCode);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    before = r.body as UsageDetail;
    expect(before.price ?? null).toBeNull();
    await ctx.sql`UPDATE spaces SET room_category_id = ${categoryId} WHERE id = ${partyRoom}`;
    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
    const done = await endAfter(before, 7 * 60);
    expect([done.fee?.amount, done.price ?? null]).toEqual([259900, null]);
    expect((await feeLines(g.billId)).map((l) => l.amount)).toEqual([259900]);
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

  await step('结账（5e-4b，JG21、JG27）：按快照开的单，房费明细带房型编码、记价格表的营业额项，经营总览「按商品类目」归 FX；改动以前开的一分不变', async () => {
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
    // 改动以前开的那一单（第二步，价目表那几档）一起结：部门照旧记业态、对不上编码（SK13）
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
    const q = new URLSearchParams({ kind: 'space', date: tomorrow, spaceId: String(partyRoom), durationMinutes: '360' });
    const slots = (await api(ctx.app, ctx.clerk, 'GET', `/api/bookings/slots?${q}`)).body as { startsAt: string; free: number }[];
    const slot = slots.find((x) => x.free > 0)!;
    const b = await api(ctx.app, ctx.clerk, 'POST', '/api/bookings', {
      clientKey: randomUUID(),
      guestName: '电话客人',
      guestPhone: '13900000001',
      kind: 'space',
      spaceId: partyRoom,
      startsAt: slot.startsAt,
      durationMinutes: 360,
      guests: 8,
    });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const arrive = await api(ctx.app, ctx.clerk, 'POST', `/api/bookings/${b.body.id}/change`, { clientKey: randomUUID(), action: 'arrive', tagCode: g.tagCode });
    expect(arrive.status, JSON.stringify(arrive.body)).toBe(200);
    const [row] = await ctx.sql<{ tierHours: number }[]>`SELECT price_tier_hours AS tier_hours FROM space_usages WHERE space_id = ${partyRoom} AND status = 'open'`;
    expect(Number(row!.tierHours)).toBe(12);
    const [open1] = await ctx.sql<{ id: number }[]>`SELECT id FROM space_usages WHERE space_id = ${partyRoom} AND status = 'open'`;
    await endUsage(deps, Number(open1!.id), { clientKey: randomUUID() }, { actor: actor() });
  });

  await step('选的那一档会撞上预订：先提示，确认占用才开；撞不上的那一档照开；开着的房占满这一档，不能再约（试营业前排查，2026-12-31）', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const slotsOf = async () => {
      const q = new URLSearchParams({ kind: 'space', date: tomorrow, spaceId: String(partyRoom), durationMinutes: '120' });
      return (await api(ctx.app, ctx.clerk, 'GET', `/api/bookings/slots?${q}`)).body as { startsAt: string; free: number }[];
    };
    const body = { guestName: '电话客人', guestPhone: '13900000002', kind: 'space', spaceId: partyRoom, durationMinutes: 120, guests: 8 };
    const free = (await slotsOf()).filter((x) => x.free > 0);
    const b = await api(ctx.app, ctx.clerk, 'POST', '/api/bookings', { ...body, clientKey: randomUUID(), startsAt: free[0]!.startsAt });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    // 5 个小时以后有人约了这一间（用例几点跑都一样：直接改库里的时刻）
    await ctx.sql`UPDATE bookings SET starts_at = now() + interval '5 hours', ends_at = now() + interval '7 hours' WHERE id = ${Number(b.body.id)}`;
    const g = await enter();
    const no = await open(g.tagCode, { tierHours: 12 });
    expect([no.status, errCode(no)]).toEqual([409, 'SPACE_BOOKED']);
    expect((no.body as { error: { message: string } }).error.message).toMatch(/P301 \d\d:\d\d 有预订，开 12 小时档会撞上/);
    const short = await open(g.tagCode, { tierHours: 4 });
    expect(short.status, JSON.stringify(short.body)).toBe(200);
    await endUsage(deps, (short.body as UsageDetail).id, { clientKey: randomUUID() }, { actor: actor() });
    const u = await open(g.tagCode, { tierHours: 12, useReserved: true });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    // 明天头一个能约的时段开始开的 12 小时档：往后 12 小时里的都占着
    const first = free[0]!.startsAt;
    const ahead = Math.round((Date.parse(first) - Date.now()) / 60_000);
    await ageUsage((u.body as UsageDetail).id, -ahead);
    const now = await slotsOf();
    expect(now.filter((x) => Date.parse(x.startsAt) >= Date.parse(first) && Date.parse(x.startsAt) < Date.parse(first) + 11 * 3_600_000).every((x) => x.free === 0)).toBe(true);
    expect(now.filter((x) => Date.parse(x.startsAt) >= Date.parse(first) + 3 * 3_600_000 && Date.parse(x.startsAt) < Date.parse(first) + 11 * 3_600_000).length).toBeGreaterThan(0);
    await ageUsage((u.body as UsageDetail).id, ahead);
    await endUsage(deps, (u.body as UsageDetail).id, { clientKey: randomUUID() }, { actor: actor() });
  });

  await step('自检', selfCheck);
});

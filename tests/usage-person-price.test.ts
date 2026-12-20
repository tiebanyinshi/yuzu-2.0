// 房间价格表 5e-3b（店主 2026-12-16 JG8，docs/ROOM_PRICE_TABLE.md 第 4.5 节、第 8 节第 6 条）：电竞房、拼豆房按人按小时，接上数据库走一遍。
//   · 开关关着：照旧一间一张手牌，不能加人（USAGE_NOT_PERSON）；
//   · 开关打开、价格表按人按小时（起开 19 / 1 小时，之后每小时 19.9）：开单的那位是第一段、付费人；加人各记一段；
//     3 位玩 2 小时收 116.7，一段一行（第 4.5 节算例）；5e-3b-2（JG44）起每位那份挂自己的手牌（这里接待时都带默认票种；没门票挂付费人、随票结见 usage-person-pass）；
//   · 后到的从登记起算、先走的从移出起停；付费人不能移出；同一张手牌同时只在一台；
//   · 换付费人以后：原来那位（带门票）结账要先移出、把自己那份挂上；新付费人结账要先结束；
//   · 撤单不收、几段都停掉；自检照常通过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { UsageDetail, UsageRules } from '../src/shared/usages';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { Deps } from '../src/server/lib/context';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { endUsage } from '../src/server/modules/usages';
import { lineSkuRefSql } from '../src/server/modules/product-sku-codes';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;
let categoryId = 0;
const sid: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成电竞区,Sample Esports,合成样例'].join('\r\n');
const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L2,E,E301,电竞房,5,合成电竞房一,,合成 E301,', 'L2,E,E302,电竞房,5,合成电竞房二,,合成 E302,'].join('\r\n');
/** 第 4.5 节的算例：每人起开 19 / 1 小时，之后每小时 19.9 */
const PERSON: RoomPricePlan = { mode: 'person', startPrice: 1900, startHours: 1, hourPrice: 1990 };

const enter = async () => {
  tagNo += 1;
  const code = `E${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const visitId = r.body.visits[0].id as number;
  const [v] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${visitId}`;
  return { visitId, tagCode: code, billId: Number(v!.billId) };
};
const errCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const open = (space: string, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid[space], tagCode, guests: 1 });
const join = (id: number, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', `/api/usages/${id}/guests`, { clientKey: randomUUID(), tagCode });
const leave = (id: number, visitId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/usages/${id}/guests/leave`, { clientKey: randomUUID(), visitId });
const payer = (id: number, visitId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/usages/${id}/payer`, { clientKey: randomUUID(), visitId });
const actor = () => ({ id: ctx.clerkId, username: 'clerk', displayName: '店员', role: 'clerk' as const, duties: [], mustChangePassword: false });
const end = (id: number) => endUsage(deps, id, { clientKey: randomUUID() }, { actor: actor() });
const feeLines = (billId: number) =>
  ctx.sql<{ name: string; amount: number }[]>`
    SELECT l.name, l.amount FROM bill_lines l WHERE l.bill_id = ${billId} AND l.status = 'active' AND l.ticket_type_id IS NULL ORDER BY l.id`;
/** 这张使用单开单、登记的时刻往前挪 minutes 分钟（只挪 who 那几位的一段；不给就整张挪） */
const age = (id: number, minutes: number, who?: number[]) =>
  ctx.sql.begin(async (tx) => {
    if (!who) {
      await tx`ALTER TABLE space_usages DISABLE TRIGGER USER`;
      await tx`UPDATE space_usages SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE id = ${id}`;
      await tx`ALTER TABLE space_usages ENABLE TRIGGER USER`;
    }
    await tx`UPDATE space_usage_guests SET joined_at = joined_at - make_interval(mins => ${minutes}),
                                          left_at = left_at - make_interval(mins => ${minutes})
             WHERE usage_id = ${id} AND ${who ? tx`visit_id IN ${tx(who)}` : tx`true`}`;
  });
const pay = async (visitId: number) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: p.totalAmount,
    payments: p.totalAmount > 0 ? [{ method: 'cash', amount: p.totalAmount }] : [],
  });
};
const roomRules = async (patch: Record<string, unknown>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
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
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'E', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
  const u = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { ...cur, businessTypes: ['电竞房'], pricing: {}, leisureTypes: ['电竞房'] });
  expect(u.status, JSON.stringify(u.body)).toBe(200);
  // 价格表：「电竞房」一组、一行按人按小时，两间都归这一行
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('电竞房', 'leisure', ${owner!.id}, ${owner!.id}) RETURNING id`;
  const [c] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, sort_order, group_id, created_by, updated_by) VALUES ('合成电竞房', 'party', 90, ${g!.id}, ${owner!.id}, ${owner!.id}) RETURNING id`;
  categoryId = Number(c!.id);
  await ctx.sql`
    INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, start_price, start_hours, plan_hour_price)
    VALUES (${categoryId}, ${owner!.id}, 'person', ${PERSON.startPrice!}, ${PERSON.startHours!}, ${PERSON.hourPrice!})`;
  await ctx.sql`UPDATE spaces SET room_category_id = ${categoryId} WHERE id IN ${ctx.sql([sid.E301!, sid.E302!])}`;
});
afterAll(async () => ctx?.close());

test('电竞、拼豆按人按小时（5e-3b）', async ({ step }) => {
  await step('开关关着：照旧一间一张手牌，不能加人', async () => {
    const a = await enter();
    const b = await enter();
    const u = (await open('E301', a.tagCode)).body as UsageDetail;
    expect(u.people ?? null).toBeNull();
    const r = await join(u.id, b.tagCode);
    expect([r.status, errCode(r)]).toEqual([422, 'USAGE_NOT_PERSON']);
    await end(u.id);
    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
  });

  await step('3 位玩 2 小时：每人 19 + 19.9，一段一行挂各自手牌，共 116.7', async () => {
    // 价格表那一行填了营业额项（JG21，5e-4b）：开单那一刻记进快照，结账按它记部门
    await ctx.sql`UPDATE room_category_fee_plans SET revenue_item = '电竞营业' WHERE category_id = ${categoryId}`;
    const [a, b, c] = [await enter(), await enter(), await enter()];
    const u = (await open('E301', a.tagCode)).body as UsageDetail;
    expect(u.people?.map((p) => [p.tagCode, p.payer])).toEqual([[a.tagCode, true]]);
    expect((await join(u.id, b.tagCode)).status).toBe(200);
    const r = await join(u.id, c.tagCode);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as UsageDetail).people).toHaveLength(3);
    // 同一张手牌不能再加；也不能再进别的一台
    expect(errCode(await join(u.id, b.tagCode))).toBe('GUEST_ALREADY_IN');
    expect(errCode(await open('E302', b.tagCode))).toBe('TAG_USAGE_OPEN');
    await age(u.id, 120);
    expect(((await api(ctx.app, ctx.clerk, 'GET', `/api/usages/${u.id}`)).body as UsageDetail).price?.amount).toBe(11670);
    const done = await end(u.id);
    expect(done.fee?.amount).toBe(11670);
    for (const g of [a, b, c]) expect((await feeLines(g.billId)).map((l) => [l.name, l.amount])).toEqual([[`电竞房 E301 房费（${g.tagCode} 按人）`, 3890]]);
    // 5e-4b（JG27）：一人一条，每条都对上价格表的房型，不重复、不翻倍
    const ref = lineSkuRefSql(ctx.sql, 'l');
    for (const g of [a, b, c]) {
      const refs = await ctx.sql<{ kind: string | null; key: string | null }[]>`
        SELECT ${ref.kind} AS kind, ${ref.key} AS key FROM bill_lines l WHERE l.bill_id = ${g.billId} AND l.status = 'active' AND l.ticket_type_id IS NULL`;
      expect(refs).toEqual([{ kind: 'room_category', key: String(categoryId) }]);
    }
    for (const g of [a, b, c]) {
      const paid = await pay(g.visitId);
      expect(paid.status).toBe(200);
      // 5e-4b（JG21）：每位自己那份按快照里的营业额项记部门，一行、金额不翻倍
      const items = await ctx.sql<{ category: string; name: string; amount: number }[]>`
        SELECT category, name, amount::int AS amount FROM checkout_items WHERE checkout_id = ${paid.body.id} AND category <> '门票'`;
      expect(items).toEqual([{ category: '电竞营业', name: '房费', amount: 3890 }]);
    }
    await ctx.sql`UPDATE room_category_fee_plans SET revenue_item = '' WHERE category_id = ${categoryId}`;
    await selfCheck();
  });

  await step('后到的从登记起算、先走的从移出起停；付费人不能移出', async () => {
    const [a, b, c] = [await enter(), await enter(), await enter()];
    const u = (await open('E301', a.tagCode)).body as UsageDetail;
    await join(u.id, b.tagCode);
    await join(u.id, c.tagCode);
    expect(errCode(await leave(u.id, a.visitId))).toBe('GUEST_IS_PAYER');
    // b 玩了 30 分钟就走（起开 1 小时 19）；a、c 都到 3 小时（c 后到 1 小时：玩 2 小时 38.9；a 3 小时 58.8）
    await age(u.id, 30, [b.visitId]);
    expect((await leave(u.id, b.visitId)).status).toBe(200);
    await age(u.id, 120);
    await age(u.id, 60, [a.visitId, b.visitId]);
    await ctx.sql.begin(async (tx) => {
      await tx`ALTER TABLE space_usages DISABLE TRIGGER USER`;
      await tx`UPDATE space_usages SET opened_at = opened_at - interval '60 minutes' WHERE id = ${u.id}`;
      await tx`ALTER TABLE space_usages ENABLE TRIGGER USER`;
    });
    const done = await end(u.id);
    expect((await feeLines(a.billId)).map((l) => l.amount)).toEqual([5880]);
    expect((await feeLines(b.billId)).map((l) => l.amount)).toEqual([1900]);
    expect((await feeLines(c.billId)).map((l) => l.amount)).toEqual([3890]);
    expect(done.fee?.amount).toBe(1900 + 3890 + 5880);
    for (const g of [a, b, c]) expect((await pay(g.visitId)).status).toBe(200);
  });

  await step('换付费人：原来那位结账要先移出挂上自己那份、这一单照开着；新付费人结账要先结束', async () => {
    const [a, b] = [await enter(), await enter()];
    const u = (await open('E301', a.tagCode)).body as UsageDetail;
    await join(u.id, b.tagCode);
    await age(u.id, 30);
    expect(errCode(await payer(u.id, a.visitId))).toBe('GUEST_IS_PAYER');
    expect((await payer(u.id, b.visitId)).status).toBe(200);
    const own = await pay(a.visitId);
    expect([own.status, errCode(own)]).toEqual([409, 'USAGE_GUEST_UNCHARGED']);
    expect((await leave(u.id, a.visitId)).status).toBe(200);
    expect((await feeLines(a.billId)).map((l) => l.amount)).toEqual([1900]);
    expect((await pay(a.visitId)).status).toBe(200);
    const now = (await api(ctx.app, ctx.clerk, 'GET', `/api/usages/${u.id}`)).body as UsageDetail;
    expect(now.status).toBe('open');
    expect(now.people?.find((p) => p.visitId === a.visitId)?.leftAt).not.toBeNull();
    const blocked = await pay(b.visitId);
    expect([blocked.status, errCode(blocked)]).toEqual([409, 'USAGE_UNCHARGED']);
    await end(u.id);
    expect((await feeLines(b.billId)).map((l) => l.amount)).toEqual([1900]);
    expect((await pay(b.visitId)).status).toBe(200);
  });

  await step('撤单不收、几段都停掉；自检', async () => {
    const [a, b] = [await enter(), await enter()];
    const u = (await open('E302', a.tagCode)).body as UsageDetail;
    await join(u.id, b.tagCode);
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/cancel`, { clientKey: randomUUID(), reason: '开错了房间' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as UsageDetail).people?.every((p) => p.leftAt !== null)).toBe(true);
    expect(await feeLines(a.billId)).toEqual([]);
    for (const g of [a, b]) expect((await pay(g.visitId)).status).toBe(200);
    await selfCheck();
  });
});

// 店主 2026-12-21（docs/CRM_ROOM_FLOW.md 第 76 节）：棋牌房、轰趴房开房时一并登记房里的几张手牌，选一张当主手牌，接上数据库走一遍。
//   · 开房带 otherTags：主手牌一段（付费人）、别的客人各一段（不挂房费），都从开房起，与开房同一个事务；
//   · 原样重提拿回原来那一张、不多登记；同一个编号换了登记的手牌明确拒绝；
//   · 登记两次、人数少于手牌数、不在店的手牌、已结账的来访、一台一张手牌的电竞房、按人按小时的房都拒绝，一张都不开；
//   · 从房态中心开（带档的轰趴房）一样；开了以后照旧能换主手牌、移出；
//   · 开房与一并登记的客人结账同时来：要么开上了、他结账自动移出，要么他先走了、整张不开；自检照过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { UsageDetail, UsageRules } from '../src/shared/usages';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { currentVisitIds } from '../src/server/modules/room-orders';
import { api, setup, type TestContext, expectAllOk, errCode } from './helpers';
import { checkoutPreview, enterWithBill, seqTag } from './desk-kit';
import { importSpaces } from './room-kit';

let ctx: TestContext;
let tagNo = 0;
const sid: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成娱乐区,Sample Fun,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,Q,Q501,棋牌房,4,合成棋牌五号,,合成棋牌房 Q501,',
  'L3,Q,Q502,棋牌房,4,合成棋牌六号,,合成棋牌房 Q502,',
  'L3,P,P501,轰趴房,20,合成轰趴房,,合成轰趴房 P501,',
  'L3,E,E501,电竞房,5,合成电竞房,,合成电竞房 E501,',
  'L3,B,B501,拼豆房,8,合成拼豆房,,合成拼豆房 B501,',
].join('\r\n');
const PACKAGE: RoomPricePlan = { mode: 'package', tiers: [{ hours: 4, price: 99900 }] };
const PERSON: RoomPricePlan = { mode: 'person', startPrice: 1900, startHours: 1, hourPrice: 1990 };

const enter = () => enterWithBill(ctx, seqTag('K', ++tagNo));
type Guest = Awaited<ReturnType<typeof enter>>;
const errText = (r: { body: unknown }) => (r.body as { error?: { message?: string } }).error?.message ?? '';
const openReq = (space: string, body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid[space], ...body });
const openSpace = async (space: string) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM space_usages WHERE space_id = ${sid[space]!} AND status = 'open'`)[0]!.n;
const rowsOf = (id: number) =>
  ctx.sql<{ visitId: number; payer: boolean; joinedAt: Date; leftKind: string | null }[]>`
    SELECT visit_id, payer, joined_at, left_kind FROM space_usage_guests WHERE usage_id = ${id} ORDER BY id`;
const feeLines = (billId: number) => ctx.sql<{ amount: number }[]>`SELECT amount FROM bill_lines WHERE bill_id = ${billId} AND status = 'active' AND ticket_type_id IS NULL`;
const preview = (visitId: number) => checkoutPreview(ctx, [visitId]);
const pay = async (g: Guest) => {
  const p = await preview(g.visitId);
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [g.visitId],
    expectedTotal: p.totalAmount,
    payments: p.totalAmount > 0 ? [{ method: 'cash', amount: p.totalAmount }] : [],
  });
};
const cancel = (id: number) => api(ctx.app, ctx.clerk, 'POST', `/api/usages/${id}/cancel`, { clientKey: randomUUID(), reason: '合成：开错了房' });
const selfCheck = async () => expectAllOk(await frontdeskChecks(ctx.sql));

beforeAll(async () => {
  ctx = await setup();
  Object.assign(sid, await importSpaces(ctx, { zones: ZONES_CSV, spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
  const u = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { ...cur, businessTypes: ['棋牌房', '轰趴房', '电竞房', '拼豆房'], pricing: {} });
  expect(u.status, JSON.stringify(u.body)).toBe(200);
  // 价格表：轰趴房一行只卖套餐（P501），拼豆房一行按人按小时（B501）
  const plan = async (name: string, space: string, insert: (categoryId: number) => Promise<unknown>) => {
    const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES (${name}, 'leisure', ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
    const [c] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, sort_order, group_id, created_by, updated_by) VALUES (${`合成${name}`}, 'party', 90, ${g!.id}, ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
    await insert(Number(c!.id));
    await ctx.sql`UPDATE spaces SET room_category_id = ${c!.id} WHERE id = ${sid[space]!}`;
  };
  await plan(
    '轰趴房',
    'P501',
    (id) => ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, tiers) VALUES (${id}, ${ctx.ownerId}, 'package', ${ctx.sql.json(PACKAGE.tiers as never)})`,
  );
  await plan(
    '拼豆房',
    'B501',
    (id) => ctx.sql`
      INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, start_price, start_hours, plan_hour_price)
      VALUES (${id}, ${ctx.ownerId}, 'person', ${PERSON.startPrice!}, ${PERSON.startHours!}, ${PERSON.hourPrice!})`,
  );
});
afterAll(async () => ctx?.close());

test('棋牌房开房一并登记几张手牌（店主 2026-12-21）', async ({ step }) => {
  const [a, b, c] = [await enter(), await enter(), await enter()];
  let u = {} as UsageDetail;
  const key = randomUUID();
  const body = { clientKey: key, spaceId: sid.Q501, tagCode: b.tagCode, otherTags: [a.tagCode, c.tagCode], guests: 3 };
  await step('主手牌选第二位登记的 B：B 一段是主手牌，A、C 各一段不挂房费，都从开房起；房间卡片、审计跟着', async () => {
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    u = r.body as UsageDetail;
    expect(u).toMatchObject({ perPerson: false, visitId: b.visitId, payerVisitId: b.visitId, payerTagCode: b.tagCode, guests: 3 });
    expect(u.people?.map((p) => [p.tagCode, p.payer, p.joinedAt])).toEqual([
      [b.tagCode, true, u.openedAt],
      [a.tagCode, false, u.openedAt],
      [c.tagCode, false, u.openedAt],
    ]);
    for (const g of [a, b, c]) expect(await feeLines(g.billId)).toEqual([]);
    expect((await currentVisitIds(ctx.sql, { spaceId: sid.Q501! })).sort((m, n) => m - n)).toEqual([a, b, c].map((g) => g.visitId).sort((m, n) => m - n));
    const card = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body.rooms.find((x: { code: string }) => x.code === 'Q501');
    expect(card).toMatchObject({ guestText: `主手牌 ${b.tagCode} · 另登记 2 位 · 3 人`, usagePerson: false });
    const [audit] = await ctx.sql<{ tags: string[] }[]>`SELECT detail->'otherTags' AS tags FROM audit_logs WHERE action = 'usage_open' AND target_id = ${u.id}`;
    expect(audit!.tags).toEqual([a.tagCode, c.tagCode]);
  });
  await step('原样重提拿回原来那一张、不多登记；同一个编号换了登记的手牌明确拒绝', async () => {
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((again.body as UsageDetail).id).toBe(u.id);
    expect(await rowsOf(u.id)).toHaveLength(3);
    const changed = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { ...body, otherTags: [a.tagCode] });
    expect([changed.status, errCode(changed)]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    // 从房态中心同一个编号重提也认得（摘要同一个算法）
    const viaRoom = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${sid.Q501}/usage`, body);
    expect([viaRoom.status, (viaRoom.body as UsageDetail).id]).toEqual([200, u.id]);
  });
  await step('开了以后照旧：主手牌换成 C、移出 A 不收钱；主手牌不能直接移出', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/payer`, { clientKey: randomUUID(), visitId: c.visitId })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/guests/leave`, { clientKey: randomUUID(), visitId: a.visitId })).status).toBe(200);
    const self = await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/guests/leave`, { clientKey: randomUUID(), visitId: c.visitId });
    expect(errCode(self)).toBe('GUEST_IS_PAYER');
    expect((await rowsOf(u.id)).map((g) => [g.visitId, g.payer, g.leftKind])).toEqual([
      [b.visitId, false, null],
      [a.visitId, false, 'leave'],
      [c.visitId, true, null],
    ]);
    expect((await cancel(u.id)).status).toBe(200);
    await selfCheck();
  });
});

test('开房一并登记：拒绝的情形一张都不开；轰趴房从房态中心开；与结账同时来', async ({ step }) => {
  await step('登记两次、人数少于手牌数、空的一并登记：400，没开', async () => {
    const [a, b] = [await enter(), await enter()];
    const dup = await openReq('Q502', { tagCode: a.tagCode, otherTags: [b.tagCode, a.tagCode], guests: 3 });
    expect([dup.status, errText(dup)]).toEqual([400, expect.stringContaining('登记了两次')]);
    const few = await openReq('Q502', { tagCode: a.tagCode, otherTags: [b.tagCode], guests: 1 });
    expect([few.status, errText(few)]).toEqual([400, expect.stringContaining('人数至少 2')]);
    const empty = await openReq('Q502', { tagCode: a.tagCode, otherTags: [], guests: 1 });
    expect(empty.status).toBe(400);
    expect(await openSpace('Q502')).toBe(0);
  });
  await step('一并登记的手牌不在店、来访已结账：409，整张不开、没留下半截', async () => {
    const [a, b, gone] = [await enter(), await enter(), await enter()];
    expect((await pay(gone)).status).toBe(200);
    const missing = await openReq('Q502', { tagCode: a.tagCode, otherTags: [b.tagCode, 'K099'], guests: 3 });
    expect([missing.status, errCode(missing)]).toEqual([409, 'TAG_NOT_IN_STORE']);
    expect(errText(missing)).toContain('K099');
    const settled = await openReq('Q502', { tagCode: a.tagCode, otherTags: [gone.tagCode], guests: 2 });
    expect([settled.status, errCode(settled)]).toEqual([409, 'TAG_NOT_IN_STORE']);
    expect(await openSpace('Q502')).toBe(0);
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM space_usage_guests g JOIN space_usages u ON u.id = g.usage_id WHERE u.space_id = ${sid.Q502!}`;
    expect(n!.n).toBe(0);
  });
  await step('电竞房一台一张手牌、拼豆房按人按小时：开单只登记一位（422）；不带时照旧能开', async () => {
    const [a, b] = [await enter(), await enter()];
    const esports = await openReq('E501', { tagCode: a.tagCode, otherTags: [b.tagCode], guests: 2 });
    expect([esports.status, errCode(esports)]).toEqual([422, 'USAGE_NOT_PERSON']);
    const person = await openReq('B501', { tagCode: a.tagCode, otherTags: [b.tagCode], guests: 2 });
    expect([person.status, errCode(person)]).toEqual([422, 'USAGE_OTHERS_PERSON']);
    expect(await openSpace('E501')).toBe(0);
    expect(await openSpace('B501')).toBe(0);
    const card = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body.rooms.find((x: { code: string }) => x.code === 'B501');
    expect(card.usagePerson).toBe(true);
    const ok = await openReq('B501', { tagCode: a.tagCode, guests: 1 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${(ok.body as UsageDetail).id}/cancel`, { clientKey: randomUUID(), reason: '合成：开错了房' })).status).toBe(200);
  });
  await step('轰趴房从房态中心开：选档、一并登记两位；主手牌结账照旧要先结束，登记的客人结账自动移出', async () => {
    const [h, i, j] = [await enter(), await enter(), await enter()];
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${sid.P501}/usage`, {
      clientKey: randomUUID(),
      tagCode: h.tagCode,
      otherTags: [i.tagCode, j.tagCode],
      guests: 6,
      tierHours: 4,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const u = r.body as UsageDetail;
    expect(u.people?.map((p) => [p.tagCode, p.payer])).toEqual([
      [h.tagCode, true],
      [i.tagCode, false],
      [j.tagCode, false],
    ]);
    expect((await pay(i)).status).toBe(200);
    expect((await rowsOf(u.id)).find((g) => g.visitId === i.visitId)?.leftKind).toBe('checkout');
    expect(errCode(await pay(h))).toBe('USAGE_UNCHARGED');
    expect((await cancel(u.id)).status).toBe(200);
    await selfCheck();
  });
  await step('开房与一并登记的客人结账同时来：要么开上了、他自动移出，要么他先走了、整张不开', async () => {
    for (let round = 0; round < 3; round += 1) {
      const [a, b] = [await enter(), await enter()];
      const [opened, paid] = await Promise.all([openReq('Q502', { tagCode: a.tagCode, otherTags: [b.tagCode], guests: 2 }), pay(b)]);
      expect(paid.status, JSON.stringify(paid.body)).toBe(200);
      if (opened.status === 200) {
        const u = opened.body as UsageDetail;
        const mine = (await rowsOf(u.id)).find((g) => g.visitId === b.visitId);
        expect(mine?.leftKind).toBe('checkout');
        expect((await cancel(u.id)).status).toBe(200);
      } else {
        expect([409]).toContain(opened.status);
        expect(['TAG_NOT_IN_STORE', 'VISIT_CLOSED']).toContain(errCode(opened));
        expect(await openSpace('Q502')).toBe(0);
      }
      expect((await pay(a)).status).toBe(200);
    }
    await selfCheck();
  });
});

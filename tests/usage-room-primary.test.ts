// 店主 2026-12-20（docs/CRM_ROOM_FLOW.md 第 75 节）：棋牌房、轰趴房这类开房计时房只挂一位主手牌，接上数据库走一遍。
//   · 开房登记一张手牌（主手牌），房里别的客人能「登记客人」进来、能「移出」：登记、移出都不收钱，房费不挂他们；
//   · 主手牌能换成房里登记着的另一位；不在房里的、已经移出的不行；主手牌不能直接移出，也没有「付费人先走」那一条；
//   · 开单那位不是主手牌以后先走：结账自动移出、不拦，使用单照开，自检照过；主手牌结账照旧要先结束（提示先把主手牌换成房里另一位）；
//   · 结束使用房费挂结束时的主手牌；收银台「结束并结账」也认主手牌（核对、一步结束）；点单「只填房号」、房间卡片的客人跟着主手牌；
//   · 不计费的房主手牌结账：一起结束、登记的客人一起离开；撤单照停；电竞房一台一张手牌照旧不能加人。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomHistory } from '../src/shared/room-center';
import type { RoomUsagePrintData } from '../src/shared/room-print';
import type { UsageDetail, UsageRules } from '../src/shared/usages';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { currentVisitIds } from '../src/server/modules/room-orders';
import { currentGuestOfSpace } from '../src/server/modules/room-state';
import { api, setup, type TestContext, expectAllOk, errCode } from './helpers';
import { checkoutPreview, addItem, enterWithBill, seqTag } from './desk-kit';
import { importSpaces, roomKit } from './room-kit';
import { PACKAGE_PLAN as PACKAGE, endUsageAfter, usageFeeLines } from './usage-kit';

let ctx: TestContext;
let tagNo = 0;
let feeItem = 0;
const sid: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成棋牌区,Sample Cards,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,Q,Q401,棋牌房,4,合成棋牌一号,,合成棋牌房 Q401,',
  'L3,X,X401,娱乐室,6,合成娱乐室,,合成娱乐室 X401,',
  'L3,P,P401,轰趴房,20,合成轰趴房,,合成轰趴房 P401,',
  'L3,E,E401,电竞房,5,合成电竞房,,合成电竞房 E401,',
].join('\r\n');

const enter = (guestLabel = '') => enterWithBill(ctx, seqTag('Q', ++tagNo), { guestLabel });
type Guest = Awaited<ReturnType<typeof enter>>;
const errText = (r: { body: unknown }) => (r.body as { error?: { message?: string } }).error?.message ?? '';
const open = async (space: string, tagCode: string, extra: Record<string, unknown> = {}) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid[space], tagCode, guests: 4, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as UsageDetail;
};
const join = (id: number, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', `/api/usages/${id}/guests`, { clientKey: randomUUID(), tagCode });
const leave = (id: number, visitId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/usages/${id}/guests/leave`, { clientKey: randomUUID(), visitId });
const primary = (id: number, visitId: number, clientKey = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', `/api/usages/${id}/payer`, { clientKey, visitId });
const usage = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/usages/${id}`)).body as UsageDetail;
const endAfter = (u: UsageDetail, minutes: number) => endUsageAfter(ctx, u, minutes);
const feeLines = (billId: number) => usageFeeLines(ctx, billId);
const rowsOf = (id: number) =>
  ctx.sql<{ visitId: number; payer: boolean; leftKind: string | null }[]>`
    SELECT visit_id, payer, left_kind FROM space_usage_guests WHERE usage_id = ${id} ORDER BY id`;
const usageStatus = async (id: number) => (await ctx.sql<{ status: string }[]>`SELECT status FROM space_usages WHERE id = ${id}`)[0]!.status;
const preview = (visitId: number) => checkoutPreview(ctx, [visitId]);
const pay = async (g: Guest, extra: Record<string, unknown> = {}, extraDue = 0) => {
  const p = await preview(g.visitId);
  const total = p.totalAmount + extraDue;
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [g.visitId],
    expectedTotal: total,
    payments: total > 0 ? [{ method: 'cash', amount: total }] : [],
    ...extra,
  });
};
const { roomRules } = roomKit(() => ctx);
const ageUsage = (id: number, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE space_usages DISABLE TRIGGER USER`;
    await tx`UPDATE space_usages SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE id = ${id}`;
    await tx`ALTER TABLE space_usages ENABLE TRIGGER USER`;
    await tx`UPDATE space_usage_guests SET joined_at = joined_at - make_interval(mins => ${minutes}) WHERE usage_id = ${id}`;
  });
const selfCheck = async () => expectAllOk(await frontdeskChecks(ctx.sql));

beforeAll(async () => {
  ctx = await setup();
  Object.assign(sid, await importSpaces(ctx, { zones: ZONES_CSV, spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  feeItem = await addItem(ctx, { name: '棋牌房房费', category: '派对房', price: 6000 });
  // 棋牌房按时长收（起步 60 分钟、每 30 分钟一档，每小时 60）；娱乐室不收；轰趴房按价格表；电竞房开单即占用、一台一张手牌
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
  const u = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', {
    ...cur,
    businessTypes: ['棋牌房', '娱乐室', '轰趴房', '电竞房'],
    pricing: { 棋牌房: { feeItemId: feeItem, minMinutes: 60, stepMinutes: 30, openFeeItemId: null } },
  });
  expect(u.status, JSON.stringify(u.body)).toBe(200);
  // 价格表：「轰趴房」一组、一行只卖套餐，P401 归这一行；门店打开新房费计价
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('轰趴房', 'leisure', ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
  const [c] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, sort_order, group_id, created_by, updated_by) VALUES ('合成 120㎡', 'party', 90, ${g!.id}, ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
  await ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, tiers) VALUES (${c!.id}, ${ctx.ownerId}, 'package', ${ctx.sql.json(PACKAGE.tiers as never)})`;
  await ctx.sql`UPDATE spaces SET room_category_id = ${c!.id} WHERE id = ${sid.P401!}`;
  await roomRules({ newRoomFee: { enabled: true } });
  await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
});
afterAll(async () => ctx?.close());

test('棋牌房：一位主手牌挂房费，别的客人登记不挂，主手牌能换（店主 2026-12-20）', async ({ step }) => {
  const [a, b, c, d, e] = [await enter('开单客人'), await enter('换入客人'), await enter(), await enter(), await enter()];
  let u = {} as UsageDetail;
  await step('开房登记 A：主手牌是 A；没加过人时照旧没有登记的客人', async () => {
    u = await open('Q401', a.tagCode);
    expect(u).toMatchObject({ perPerson: false, payerVisitId: a.visitId, payerTagCode: a.tagCode, people: null });
  });
  await step('登记 B、C、D：不按核定人数拦（核定 4 人），都不收钱；第一次登记时补上 A 的一段（主手牌、从开房起）', async () => {
    for (const g of [b, c, d]) expect((await join(u.id, g.tagCode)).status).toBe(200);
    const r = await join(u.id, e.tagCode);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const x = r.body as UsageDetail;
    expect(x.people?.map((p) => [p.tagCode, p.payer])).toEqual([
      [a.tagCode, true],
      [b.tagCode, false],
      [c.tagCode, false],
      [d.tagCode, false],
      [e.tagCode, false],
    ]);
    expect(x.people![0]!.joinedAt).toBe(u.openedAt);
    expect(x.payerTagCode).toBe(a.tagCode);
    for (const g of [a, b, c, d, e]) expect(await feeLines(g.billId)).toEqual([]);
    expect(errCode(await join(u.id, b.tagCode))).toBe('GUEST_ALREADY_IN');
    // 点单「只填房号」挂主手牌；这间房的客人是还登记着的几位
    expect(await currentGuestOfSpace(ctx.sql, sid.Q401!)).toMatchObject({ visitId: a.visitId });
    expect((await currentVisitIds(ctx.sql, { spaceId: sid.Q401! })).sort((m, n) => m - n)).toEqual([a, b, c, d, e].map((g) => g.visitId));
  });
  await step('移出 E 不收钱；主手牌不能直接移出，也没有「付费人先走」；不在房里、已经移出的不能当主手牌', async () => {
    expect((await leave(u.id, e.visitId)).status).toBe(200);
    expect(await feeLines(e.billId)).toEqual([]);
    const self = await leave(u.id, a.visitId);
    expect([self.status, errCode(self)]).toEqual([409, 'GUEST_IS_PAYER']);
    expect(errText(self)).toContain('主手牌');
    const early = await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/payer-leave`, { clientKey: randomUUID(), visitId: b.visitId });
    expect([early.status, errCode(early)]).toEqual([422, 'USAGE_NOT_PERSON']);
    const outsider = await enter();
    expect(errCode(await primary(u.id, outsider.visitId))).toBe('GUEST_NOT_IN');
    expect(errCode(await primary(u.id, e.visitId))).toBe('GUEST_NOT_IN');
    expect(errCode(await primary(u.id, a.visitId))).toBe('GUEST_IS_PAYER');
  });
  await step('主手牌换成 B（原样重提不重复记）：房费以后挂 B；点单、卡片跟着 B', async () => {
    const key = randomUUID();
    const r = await primary(u.id, b.visitId, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ payerVisitId: b.visitId, payerTagCode: b.tagCode, visitId: a.visitId, tagCode: a.tagCode });
    expect((await primary(u.id, b.visitId, key)).status).toBe(200);
    const [audit] = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_logs WHERE action = 'usage_guest' AND target_id = ${u.id} AND detail->>'action' = '换主手牌'`;
    expect(audit!.n).toBe(1);
    expect(await currentGuestOfSpace(ctx.sql, sid.Q401!)).toMatchObject({ visitId: b.visitId, tagNo: b.tagCode });
    const card = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body.rooms.find((x: { code: string }) => x.code === 'Q401');
    expect(card.guestText).toBe(`主手牌 ${b.tagCode} · 另登记 3 位 · 4 人`);
  });
  await step('开单的 A 不是主手牌了：结账自动移出、不收房费，使用单照开；自检照过', async () => {
    const r = await pay(a);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await usageStatus(u.id)).toBe('open');
    expect(await feeLines(a.billId)).toEqual([]);
    expect((await rowsOf(u.id)).find((x) => x.visitId === a.visitId)).toMatchObject({ payer: false, leftKind: 'checkout' });
    expect((await usage(u.id)).visitStatus).toBe('settled');
    await selfCheck();
  });
  await step('A 已离场，开房单主账和称呼同属 B，只列仍在房里的手牌；历史保留开单手牌', async () => {
    const slip = await api<RoomUsagePrintData>(ctx.app, ctx.clerk, 'GET', `/api/print/rooms/usage/${u.spaceId}`);
    expect(slip.status, JSON.stringify(slip.body)).toBe(200);
    expect(slip.body).toMatchObject({ tagCode: b.tagCode, guestName: '换入客人', coTags: [b.tagCode, c.tagCode, d.tagCode] });
    const h = await api<RoomHistory>(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${u.spaceId}/history`);
    expect(h.body.rows.find((r) => r.key === `uo${u.id}`)?.text).toContain(`开单手牌 ${a.tagCode} · 主手牌 ${b.tagCode}`);
  });
  // 试营业前排查（2026-12-31）：主手牌换了人、开单的 A 结账走了，预约的客人到店时仍写「正在使用（SY…，手牌 A）」，照着找不到人
  await step('这间房又来预约的客人、现场的客人：拒绝时写现在的主手牌 B，不写已经走了的 A；使用单照开', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const q = new URLSearchParams({ kind: 'space', date: tomorrow, spaceId: String(sid.Q401!), durationMinutes: '120' });
    const slots = (await api(ctx.app, ctx.clerk, 'GET', `/api/bookings/slots?${q}`)).body as { startsAt: string; free: number }[];
    const booked = await api(ctx.app, ctx.clerk, 'POST', '/api/bookings', {
      clientKey: randomUUID(),
      guestName: '电话客人',
      guestPhone: '13900000003',
      kind: 'space',
      spaceId: sid.Q401!,
      startsAt: slots.find((x) => x.free > 0)!.startsAt,
      durationMinutes: 120,
      guests: 2,
    });
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
    const next = await enter();
    const text = `Q401 正在使用（${u.usageNo}，手牌 ${b.tagCode}），先结束这张再开单`;
    const arrive = await api(ctx.app, ctx.clerk, 'POST', `/api/bookings/${booked.body.id}/change`, { clientKey: randomUUID(), action: 'arrive', tagCode: next.tagCode });
    expect([arrive.status, errCode(arrive), errText(arrive)]).toEqual([409, 'USAGE_TAKEN', text]);
    const walkIn = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid.Q401!, tagCode: next.tagCode, guests: 1 });
    expect([walkIn.status, errCode(walkIn), errText(walkIn)]).toEqual([409, 'USAGE_TAKEN', text]);
    expect(await usageStatus(u.id)).toBe('open');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/bookings/${booked.body.id}/change`, { clientKey: randomUUID(), action: 'cancel', reason: '合成：换别的房' })).status).toBe(200);
  });
  await step('登记的 C 结账：自动移出、不拦、不收房费', async () => {
    const r = await pay(c);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await feeLines(c.billId)).toEqual([]);
    expect((await rowsOf(u.id)).find((x) => x.visitId === c.visitId)?.leftKind).toBe('checkout');
  });
  await step('主手牌 B 结账：要先结束使用（按时长收的房），提示房里还有人接着用的先把主手牌换成他们中的一位', async () => {
    const r = await pay(b);
    expect([r.status, errCode(r)]).toEqual([409, 'USAGE_UNCHARGED']);
    expect(errText(r)).toContain('主手牌换成');
    expect(await usageStatus(u.id)).toBe('open');
  });
  await step('换成 D 以后 B 能走；结束使用房费只挂 D（用了 90 分钟收 90），别的几位都不挂；房里还登记着的一起停', async () => {
    expect((await primary(u.id, d.visitId)).status).toBe(200);
    expect((await pay(b)).status).toBe(200);
    expect(await feeLines(b.billId)).toEqual([]);
    const done = await endAfter(await usage(u.id), 90);
    expect(done.fee?.amount).toBe(9000);
    expect(done).toMatchObject({ status: 'closed', payerVisitId: d.visitId, payerTagCode: d.tagCode });
    expect((await feeLines(d.billId)).map((l) => l.amount)).toEqual([9000]);
    for (const g of [a, b, c, e]) expect(await feeLines(g.billId)).toEqual([]);
    expect((await rowsOf(u.id)).every((x) => x.leftKind !== null)).toBe(true);
    const [audit] = await ctx.sql<{ payer: string | null }[]>`SELECT detail->>'payerVisitId' AS payer FROM audit_logs WHERE action = 'usage_end' AND target_id = ${u.id}`;
    expect(Number(audit!.payer)).toBe(d.visitId);
    expect((await pay(d)).status).toBe(200);
    await selfCheck();
  });
  await step('转了两次，所有登记都已结束，结束记录仍指向 D', async () => {
    const h = await api<RoomHistory>(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${u.spaceId}/history`);
    expect(h.body.rows.find((r) => r.key === `uc${u.id}`)?.text).toContain(`开单手牌 ${a.tagCode} · 主手牌 ${d.tagCode}`);
  });
});

test('不计费的房、撤单、电竞房、轰趴房按价格表（店主 2026-12-20）', async ({ step }) => {
  await step('不计费的娱乐室：主手牌结账一起结束，登记的客人一起离开；同一张手牌在几间开房计时房里登记不拦', async () => {
    const [a, b, x] = [await enter(), await enter(), await enter()];
    const u = await open('X401', a.tagCode);
    expect((await join(u.id, b.tagCode)).status).toBe(200);
    const other = await open('Q401', x.tagCode);
    expect((await join(other.id, b.tagCode)).status).toBe(200);
    const r = await pay(a);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await usageStatus(u.id)).toBe('closed');
    expect((await rowsOf(u.id)).map((g) => g.leftKind)).toEqual(['checkout', 'checkout']);
    // B 还在 Q401 里登记着：结账自动移出
    expect((await pay(b)).status).toBe(200);
    expect((await rowsOf(other.id)).find((g) => g.visitId === b.visitId)?.leftKind).toBe('checkout');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${other.id}/cancel`, { clientKey: randomUUID(), reason: '合成：开错了房' })).status).toBe(200);
    expect((await rowsOf(other.id)).every((g) => g.leftKind !== null)).toBe(true);
    for (const g of [a, b, x]) expect(await feeLines(g.billId)).toEqual([]);
    await selfCheck();
  });
  await step('电竞房一台一张手牌：照旧不能加人', async () => {
    const [a, b] = [await enter(), await enter()];
    const u = await open('E401', a.tagCode);
    const r = await join(u.id, b.tagCode);
    expect([r.status, errCode(r)]).toEqual([422, 'USAGE_NOT_PERSON']);
    expect(errCode(await primary(u.id, b.visitId))).toBe('USAGE_NOT_PERSON');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${u.id}/end`, { clientKey: randomUUID() })).status).toBe(200);
  });
  await step('轰趴房按价格表：换了主手牌，收银台核对、一步结束并结账都认新主手牌；原来那位结账不带房费', async () => {
    const [h, i] = [await enter(), await enter()];
    const u = await open('P401', h.tagCode, { tierHours: 4 });
    expect((await join(u.id, i.tagCode)).status).toBe(200);
    expect((await primary(u.id, i.visitId)).status).toBe(200);
    const slip = await api<RoomUsagePrintData>(ctx.app, ctx.clerk, 'GET', `/api/print/rooms/usage/${u.spaceId}`);
    expect(slip.body).toMatchObject({ tagCode: i.tagCode, coTags: [i.tagCode, h.tagCode] });
    await ageUsage(u.id, 3 * 60);
    expect((await preview(h.visitId)).usages ?? []).toEqual([]);
    expect((await pay(h)).status).toBe(200);
    const p = await preview(i.visitId);
    expect(p.usages?.[0]).toMatchObject({ usageId: u.id, priced: true, due: 99900 });
    const r = await pay(i, { usageCheckouts: [{ usageId: u.id, expectedFee: 99900 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await usageStatus(u.id)).toBe('closed');
    expect((await feeLines(i.billId)).map((l) => l.amount)).toEqual([99900]);
    expect(await feeLines(h.billId)).toEqual([]);
    expect((await rowsOf(u.id)).every((g) => g.leftKind !== null)).toBe(true);
    await selfCheck();
  });
});

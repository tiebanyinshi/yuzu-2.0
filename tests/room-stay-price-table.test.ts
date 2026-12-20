// 房间价格表 5e-3c（店主 2026-12-16 JG7、FJ44，docs/ROOM_PRICE_TABLE.md 第 4.4 节、第 8 节第 7 条；会员价按 JG7 不用，JG40）：客房按价格表收，接上数据库走一遍。
//   · 开关关着：照旧按客房房型的价，会员按会员价入住（JX8）；报价不给钟点 / 过夜；
//   · 开关打开：报价给钟点（499 / 3 小时）与过夜（699），会员也不打会员价；入住不选拒绝；
//   · 钟点：入住挂 499；3 小时 10 分退房不补；3 小时 20 分补 99（共 598）；5 小时 20 分共 699（加到过夜价改按过夜）；不能续（超时自动加收）；
//   · 过夜：入住挂 699（会员也一样）；夜审照全天房按过夜价补下一晚；
//   · 打开以前入住的照会员价收完；收银台结账照挂的房费；自检照常通过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { rechargeOutcome, type MemberGradeInfo, type MembershipRules } from '../src/shared/membership';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomQuote, StayDetail } from '../src/shared/rooms';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { previewStayCheckout, runNightAudit } from '../src/server/modules/rooms';
import type { BenefitCatalog } from '../src/shared/benefits';
import type { CheckoutPreview } from '../src/shared/checkout';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let typeId = 0;
const room: Record<string, number> = {};
let tagNo = 0;
let phoneNo = 0;
const yuan = (n: number) => Math.round(n * 100);

const errCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const member = async (name: string, paidYuan: number) => {
  phoneNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name, phone: `1995555${String(phoneNo).padStart(4, '0')}` });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.id as number;
  const rules = (await api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
  const info = (await api(ctx.app, ctx.owner, 'GET', `/api/members/${id}/grade`)).body as MemberGradeInfo;
  const bonus = rechargeOutcome(rules, info.state.grade, info.rollingRechargeCents, yuan(paidYuan)).bonusCents;
  const c = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', {
    idempotencyKey: randomUUID(),
    memberId: id,
    planId: null,
    paidAmount: yuan(paidYuan),
    bonusAmount: bonus,
    paymentMethod: 'wechat',
    paymentConfirmed: true,
    bonusMode: 'auto',
  });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  return id;
};
const enter = async (memberId: number | null = null) => {
  tagNo += 1;
  const tagCode = `K${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', memberId }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const visitId = r.body.visits[0].id as number;
  const [v] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${visitId}`;
  return { visitId, billId: Number(v!.billId), tagCode };
};
const quote = async (roomNo: string, tag = '') => (await api(ctx.app, ctx.clerk, 'GET', `/api/rooms/quote?roomId=${room[roomNo]}&tag=${tag}`)).body as RoomQuote;
const checkin = (roomNo: string, tagCode: string, expectedRate: number, stay?: 'clock' | 'night') =>
  api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), roomId: room[roomNo], expectedRate, tagCode, guests: 1, ...(stay ? { stay } : {}) });
const preview = async (stayId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/rooms/stays/${stayId}/checkout-preview`)).body as { dueAmount: number; depositByMethod: unknown[] };
const closeStay = async (stayId: number) => {
  const pre = await preview(stayId);
  const c = await api(ctx.app, ctx.clerk, 'POST', `/api/rooms/stays/${stayId}/close`, { clientKey: randomUUID(), expectedDue: pre.dueAmount, expectedDeposits: pre.depositByMethod });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
};
const roomLines = (billId: number) => ctx.sql<{ amount: number }[]>`SELECT amount FROM bill_lines WHERE bill_id = ${billId} AND status = 'active' AND source = 'room' ORDER BY id`;
/** 入住时刻往前挪（入住单的入住时刻不能改，挪的时候临时关掉保护） */
const age = (stayId: number, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE room_stays DISABLE TRIGGER USER`;
    await tx`UPDATE room_stays SET checked_in_at = checked_in_at - make_interval(mins => ${minutes}) WHERE id = ${stayId}`;
    await tx`ALTER TABLE room_stays ENABLE TRIGGER USER`;
  });
const roomRules = async (patch: Record<string, unknown>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const pay = async (visitId: number) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: p.totalAmount,
    payments: p.totalAmount > 0 ? [{ method: 'cash', amount: p.totalAmount }] : [],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return p.totalAmount as number;
};

beforeAll(async () => {
  ctx = await setup();
  const r = (await api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...r, firstRechargeMinCents: yuan(1000), topUpMinCents: yuan(1000) })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/benefits/import')).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 })).status).toBe(200);
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name: '合成大床房', kind: 'daily', price: 30000 });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  typeId = t.body.types.find((x: { name: string }) => x.name === '合成大床房').id;
  const mp = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/rooms/types/${typeId}`, { name: '合成大床房', kind: 'daily', price: 30000, memberPrices: [{ grade: 3, price: 26000 }] });
  expect(mp.status, JSON.stringify(mp.body)).toBe(200);
  for (const roomNo of ['K601', 'K602', 'K603', 'K604', 'K605']) {
    const rm = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo, floor: '6', roomTypeId: typeId });
    expect(rm.status, JSON.stringify(rm.body)).toBe(200);
    room[roomNo] = rm.body.rooms.find((x: { roomNo: string }) => x.roomNo === roomNo).id;
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  // 价格表：「客房」一组、一行按客房收（钟点 499 / 3 小时，超时每小时 99，宽限 15 分钟，过夜 699），连着这个客房房型
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('客房', 'leisure', ${owner!.id}, ${owner!.id}) RETURNING id`;
  const [c] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, sort_order, group_id, hotel_room_type_id, created_by, updated_by)
    VALUES ('合成大床房', 'hotel', 90, ${g!.id}, ${typeId}, ${owner!.id}, ${owner!.id}) RETURNING id`;
  await ctx.sql`
    INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, start_price, start_hours, plan_hour_price, overnight_price, plan_grace_minutes)
    VALUES (${c!.id}, ${owner!.id}, 'hotel', 49900, 3, 9900, 69900, 15)`;
});
afterAll(async () => ctx?.close());

test('客房按价格表（5e-3c）', async ({ step }) => {
  let l3 = 0;
  let before = 0;
  await step('开关关着：照旧按客房房型，会员按会员价；报价不给钟点 / 过夜', async () => {
    l3 = await member('合成三级会员', 30000);
    const g = await enter(l3);
    const q = await quote('K601', g.tagCode);
    expect([q.rate, q.memberGrade, q.stays ?? null]).toEqual([26000, 3, null]);
    const r = await checkin('K601', g.tagCode, 26000);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    before = (r.body as StayDetail).id;
    expect((await roomLines(g.billId)).map((l) => l.amount)).toEqual([26000]);
  });

  await step('开关打开：报价给钟点、过夜，会员也不打会员价；不选拒绝；过夜入住挂 699', async () => {
    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
    const g = await enter(await member('合成三级会员二', 30000));
    const q = await quote('K602', g.tagCode);
    expect(q.stays).toEqual([
      { stay: 'clock', rate: 49900, hours: 3 },
      { stay: 'night', rate: 69900, hours: null },
    ]);
    expect(q.memberGrade).toBeNull();
    const none = await checkin('K602', g.tagCode, 69900);
    expect([none.status, errCode(none)]).toEqual([422, 'STAY_CHOICE']);
    const r = await checkin('K602', g.tagCode, 69900, 'night');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await roomLines(g.billId)).map((l) => l.amount)).toEqual([69900]);
    // 夜审：照全天房按过夜价补下一晚（入住营业日的次日 19:00）
    const [s] = await ctx.sql<{ businessDate: string }[]>`SELECT business_date::text AS business_date FROM room_stays WHERE id = ${(r.body as StayDetail).id}`;
    const next = new Date(`${s!.businessDate}T19:00:00+08:00`);
    next.setUTCDate(next.getUTCDate() + 1);
    await runNightAudit({ sql: ctx.sql, config: ctx.config }, { actor: { id: ctx.ownerId, username: 'owner', displayName: '店主', role: 'owner', duties: [], mustChangePassword: false }, at: next });
    expect((await roomLines(g.billId)).map((l) => l.amount)).toEqual([69900, 69900]);
  });

  await step('钟点：入住挂 499；3 小时 10 分不补；3 小时 20 分补 99；5 小时 20 分共 699；不能续', async () => {
    const g = await enter(await member('合成三级会员三', 30000));
    const r = await checkin('K603', g.tagCode, 49900, 'clock');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const id = (r.body as StayDetail).id;
    expect((await roomLines(g.billId)).map((l) => l.amount)).toEqual([49900]);
    const ext = await api(ctx.app, ctx.clerk, 'POST', `/api/rooms/stays/${id}/extend`, { clientKey: randomUUID(), addBlock: true });
    expect([ext.status, errCode(ext)]).toEqual([422, 'STAY_AUTO_OVERTIME']);
    await age(id, 190);
    expect((await preview(id)).dueAmount).toBe(0);
    await age(id, 10);
    expect((await preview(id)).dueAmount).toBe(9900);
    await age(id, 120);
    expect((await preview(id)).dueAmount).toBe(69900 - 49900);
    await closeStay(id);
    expect((await roomLines(g.billId)).reduce((n, l) => n + l.amount, 0)).toBe(69900);
    expect(await pay(g.visitId)).toBeGreaterThanOrEqual(69900);
  });

  await step('钟点转过夜以后过了次日 12:00：照全天房接着算（13:00 加半天、19:00 再一晚；Codex #788）', async () => {
    const g = await enter();
    const r = await checkin('K604', g.tagCode, 49900, 'clock');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const id = (r.body as StayDetail).id;
    const [s] = await ctx.sql<{ businessDate: string }[]>`SELECT business_date::text AS business_date FROM room_stays WHERE id = ${id}`;
    const day = (offset: number, hhmm: string) => {
      const d = new Date(`${s!.businessDate}T${hhmm}:00+08:00`);
      d.setUTCDate(d.getUTCDate() + offset);
      return d;
    };
    await ctx.sql.begin(async (tx) => {
      await tx`ALTER TABLE room_stays DISABLE TRIGGER USER`;
      await tx`UPDATE room_stays SET checked_in_at = ${day(0, '20:00')} WHERE id = ${id}`;
      await tx`ALTER TABLE room_stays ENABLE TRIGGER USER`;
    });
    const deps = { sql: ctx.sql, config: ctx.config };
    // 次日 08:00：过夜 699（已挂 499，补 200）；13:00：再加半天 349.50；19:00：再一晚 699
    expect((await previewStayCheckout(deps, id, day(1, '08:00'))).dueAmount).toBe(69900 - 49900);
    expect((await previewStayCheckout(deps, id, day(1, '13:00'))).dueAmount).toBe(69900 + 34950 - 49900);
    expect((await previewStayCheckout(deps, id, day(1, '19:00'))).dueAmount).toBe(69900 * 2 - 49900);
  });

  await step('发布了客房折扣权益：按价格表入住的会员结账也不打会员折扣（JG7；Codex #788）', async () => {
    const catalog = (await api(ctx.app, ctx.owner, 'GET', '/api/benefits')).body as BenefitCatalog;
    const qy = catalog.items.find((b) => b.code === 'QY-011')!;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/benefits/${qy.id}/status`, { expectedVersion: qy.version, status: 'published' })).status).toBe(200);
    const g = await enter(await member('合成三级会员四', 30000));
    const r = await checkin('K605', g.tagCode, 69900, 'night');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await closeStay((r.body as StayDetail).id);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g.visitId}`)).body as CheckoutPreview;
    expect((p.memberDiscounts ?? []).filter((d) => d.code === 'QY-011')).toEqual([]);
  });

  await step('打开以前入住的照会员价收完；自检', async () => {
    await closeStay(before);
    const [s] = await ctx.sql<{ rate: number; price: unknown }[]>`SELECT rate, price FROM room_stays WHERE id = ${before}`;
    expect([Number(s!.rate), s!.price]).toEqual([26000, null]);
    for (const c of await frontdeskChecks(ctx.sql)) expect(c.ok, `${c.key}: ${c.detail}`).toBe(true);
  });
});

// 房间价格表 5e-4a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 8 节「顺手一起改」；JG45）：客房在收银台一步「退房并结账」，接上数据库走一遍。
//   · 开关关着：照旧「请先退房」——核对不算退房要补的房费、带了退房也拒，入住单、账单一分不变；
//   · 开关打开：钟点 499 / 3 小时住了 3 小时 20 分，核对里这位客人的应收多了退房补的 99（与前台退房同一个算法），结账入账同一个数，
//     入住单退房、房间待打扫、补的那一行挂在手牌账单上；与「先在前台退房再到收银台结账」收的一样；
//   · 看到的要补房费过时了（又过了一档）拒绝；还有没带上的在住客房照旧拒；原样重提拿回原结果、不多记；有押金的照旧先到前台退房；
//   · 自检全过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { StayDetail } from '../src/shared/rooms';
import type { CheckoutPreview } from '../src/shared/checkout';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let typeId = 0;
const room: Record<string, number> = {};
let tagNo = 0;

const errCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const enter = async () => {
  tagNo += 1;
  const tagCode = `K${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const visitId = r.body.visits[0].id as number;
  const [v] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${visitId}`;
  return { visitId, billId: Number(v!.billId), tagCode };
};
const checkin = async (roomNo: string, tagCode: string, expectedRate: number, stay?: 'clock' | 'night') => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), roomId: room[roomNo], expectedRate, tagCode, guests: 1, ...(stay ? { stay } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body as StayDetail).id;
};
const stayPreview = async (stayId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/rooms/stays/${stayId}/checkout-preview`)).body as { dueAmount: number; depositByMethod: unknown[] };
const preview = async (visitId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as CheckoutPreview;
const roomLines = async (billId: number) =>
  (await ctx.sql<{ amount: number }[]>`SELECT amount FROM bill_lines WHERE bill_id = ${billId} AND status = 'active' AND source = 'room' ORDER BY id`).map((l) => l.amount);
const stayRow = async (stayId: number) => {
  const [s] = await ctx.sql<{ status: string; housekeeping: string }[]>`SELECT s.status, r.housekeeping FROM room_stays s JOIN rooms r ON r.id = s.room_id WHERE s.id = ${stayId}`;
  return [s!.status, s!.housekeeping];
};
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
const pay = (visitId: number, total: number, extra: Record<string, unknown> = {}, clientKey: string = randomUUID()) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey,
    visitIds: [visitId],
    expectedTotal: total,
    payments: total > 0 ? [{ method: 'cash', amount: total }] : [],
    ...extra,
  });
const selfCheck = async () => {
  for (const c of await frontdeskChecks(ctx.sql)) expect(c.ok, `${c.key}: ${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 })).status).toBe(200);
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name: '合成大床房', kind: 'daily', price: 30000 });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  typeId = t.body.types.find((x: { name: string }) => x.name === '合成大床房').id;
  for (const roomNo of ['K701', 'K702', 'K703', 'K704', 'K705', 'K706', 'K707']) {
    const rm = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo, floor: '7', roomTypeId: typeId });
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

test('客房在收银台退房并结账（5e-4a，JG45）', async ({ step }) => {
  let off = { visitId: 0, billId: 0, tagCode: '' };
  let offStay = 0;
  await step('开关关着：照旧「请先退房」，核对不算退房的房费，带了退房也拒，一分不变', async () => {
    off = await enter();
    offStay = await checkin('K701', off.tagCode, 30000);
    await age(offStay, 60 * 30);
    const p = await preview(off.visitId);
    // 开关关着：核对的客房提醒与原来一字不差（不带一步退房的金额），应收不算退房的房费
    expect(p.rooms).toEqual([{ stayId: offStay, tagCode: off.tagCode, roomNo: 'K701', stayNo: expect.any(String) }]);
    expect(p.visits[0]!.stayFees).toBeUndefined();
    const lines = await roomLines(off.billId);
    const plain = await pay(off.visitId, p.totalAmount);
    expect([plain.status, errCode(plain)]).toEqual([409, 'ROOM_OPEN']);
    const due = (await stayPreview(offStay)).dueAmount;
    const asked = await pay(off.visitId, p.totalAmount + due, { roomCheckouts: [{ stayId: offStay, expectedDue: due }] });
    expect([asked.status, errCode(asked)]).toEqual([422, 'ROOM_CHECKOUT_OFF']);
    expect(await roomLines(off.billId)).toEqual(lines);
    expect((await stayRow(offStay))[0]).toBe('open');
  });

  let one = 0;
  await step('开关打开：钟点 3 小时 20 分，核对里多算退房补的 99（与前台退房同一个算法），结账入账同一个数，一起退房、房间待打扫', async () => {
    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
    const g = await enter();
    const stay = await checkin('K702', g.tagCode, 49900, 'clock');
    await age(stay, 200);
    expect((await stayPreview(stay)).dueAmount).toBe(9900);
    const p = await preview(g.visitId);
    expect(p.rooms).toEqual([expect.objectContaining({ stayId: stay, roomNo: 'K702', due: 9900, blocked: null })]);
    expect(p.visits[0]!.stayFees).toEqual([expect.objectContaining({ stayId: stay, roomNo: 'K702', amount: 9900 })]);
    expect(p.visits[0]!.amount).toBe(p.visits[0]!.linesAmount + (p.visits[0]!.ticket?.amount ?? 0) + 9900);
    // 老页面（不带退房）照旧拒
    const old = await pay(g.visitId, p.totalAmount);
    expect([old.status, errCode(old)]).toEqual([409, 'ROOM_OPEN']);
    const key = randomUUID();
    const r = await pay(g.visitId, p.totalAmount, { roomCheckouts: [{ stayId: stay, expectedDue: 9900 }] }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    one = p.totalAmount;
    expect(await roomLines(g.billId)).toEqual([49900, 9900]);
    expect(await stayRow(stay)).toEqual(['checked_out', 'dirty']);
    const [paid] = await ctx.sql<{ total: number }[]>`SELECT total_amount AS total FROM checkouts c JOIN checkout_bills cb ON cb.checkout_id = c.id WHERE cb.bill_id = ${g.billId}`;
    expect(Number(paid!.total)).toBe(p.totalAmount);
    // 原样重提：拿回原结果，不多记
    const again = await pay(g.visitId, p.totalAmount, { roomCheckouts: [{ stayId: stay, expectedDue: 9900 }] }, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await roomLines(g.billId)).toEqual([49900, 9900]);
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'room_close' AND target_id = ${stay} AND (detail->>'atCheckout')::boolean`;
    expect(audit!.n).toBe(1);
    await selfCheck();
  });

  await step('限「客房」的 9 折券：照核对时的明细抵（入住挂的 499 抵 49.90），一步退房补的 99 不进券的抵扣，结账不报券额变了（Codex #803 P1）', async () => {
    const tpl = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', {
      clientKey: randomUUID(),
      name: '合成客房九折券',
      kind: 'discount',
      ratePercent: 90,
      scope: 'categories',
      scopeCategories: ['客房'],
      validity: 'days',
      validDays: 30,
    });
    expect(tpl.status, JSON.stringify(tpl.body)).toBe(200);
    const m = await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name: '合成客房券会员', phone: '19955550101' });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    const memberId = m.body.id as number;
    const got = await api(ctx.app, ctx.owner, 'POST', `/api/members/${memberId}/coupons`, { clientKey: randomUUID(), templateId: tpl.body.id, quantity: 1, reason: '合成回馈' });
    expect(got.status, JSON.stringify(got.body)).toBe(201);
    const coupon = (got.body.coupons as { code: string }[])[0];
    tagNo += 1;
    const tagCode = `K${String(tagNo).padStart(3, '0')}`;
    const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', memberId }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const visitId = v.body.visits[0].id as number;
    // 还没住客房：会员券不带提醒
    const none = (await preview(visitId)).storeCoupons?.find((c) => c.code === coupon!.code);
    expect([none?.code, none?.stayHint]).toEqual([coupon!.code, undefined]);
    const stay = await checkin('K706', tagCode, 49900, 'clock');
    await age(stay, 200);
    const p = await preview(visitId);
    expect(p.rooms?.[0]?.due).toBe(9900);
    const q = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-coupon', { visitIds: [visitId], code: coupon!.code });
    expect(q.body.option?.amount, JSON.stringify(q.body)).toBe(4990);
    // JG52（待确认）：一步退房补的那笔不进券的抵扣——会员券列表与输券码核对都提醒先到前台退房
    expect(p.storeCoupons?.find((c) => c.code === coupon!.code)?.stayHint).toBe('有客房券，要抵请先到前台退房再结账');
    expect(q.body.option?.stayHint).toBe('有客房券，要抵请先到前台退房再结账');
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: p.totalAmount,
      payments: [
        { method: 'store_coupon', code: coupon!.code, amount: 4990 },
        { method: 'cash', amount: p.totalAmount - 4990 },
      ],
      roomCheckouts: [{ stayId: stay, expectedDue: 9900 }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await stayRow(stay)).toEqual(['checked_out', 'dirty']);
    await selfCheck();
  });

  await step('通用团购券不抵一步退房补的房费（JG52；Codex #808 P1，与轰趴同一个口径）', async () => {
    const g = await enter();
    const stay = await checkin('K707', g.tagCode, 49900, 'clock');
    await age(stay, 200);
    const h = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${g.visitId}/group-buys`, {
      clientKey: randomUUID(),
      platform: 'meituan',
      dealName: '合成通用券',
      code: 'MT0000008082',
      faceCents: 500000,
    });
    expect(h.status, JSON.stringify(h.body)).toBe(200);
    const p = await preview(g.visitId);
    expect(p.rooms?.[0]?.due).toBe(9900);
    // 入住挂的 499 能抵，退房补的 99 照收
    expect(p.totalAmount - (p.groupBuyAmount ?? 0) - (p.lineDiscountAmount ?? 0)).toBe(9900);
    const held = (p.groupBuys ?? []).filter((x) => x.amount > 0).map((x) => ({ method: 'coupon', platform: x.platform, code: x.code, dealName: x.dealName, amount: x.amount, holdId: x.id }));
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [g.visitId],
      expectedTotal: p.totalAmount,
      payments: [...held, { method: 'cash', amount: 9900 }],
      roomCheckouts: [{ stayId: stay, expectedDue: 9900 }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await selfCheck();
  });

  await step('对照：先在前台退房、再到收银台结账，收的一样', async () => {
    const g = await enter();
    const stay = await checkin('K703', g.tagCode, 49900, 'clock');
    await age(stay, 200);
    const pre = await stayPreview(stay);
    const c = await api(ctx.app, ctx.clerk, 'POST', `/api/rooms/stays/${stay}/close`, { clientKey: randomUUID(), expectedDue: pre.dueAmount, expectedDeposits: pre.depositByMethod });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const p = await preview(g.visitId);
    expect(p.rooms).toEqual([]);
    expect(p.totalAmount).toBe(one);
    expect((await pay(g.visitId, p.totalAmount)).status).toBe(200);
    expect(await roomLines(g.billId)).toEqual([49900, 9900]);
  });

  await step('看到的要补房费过时了（又过了一档）拒绝，入住单还开着、账上没多记', async () => {
    const g = await enter();
    const stay = await checkin('K704', g.tagCode, 49900, 'clock');
    await age(stay, 200);
    const p = await preview(g.visitId);
    await age(stay, 60);
    const r = await pay(g.visitId, p.totalAmount, { roomCheckouts: [{ stayId: stay, expectedDue: 9900 }] });
    expect([r.status, errCode(r)]).toEqual([409, 'ROOM_DUE_CHANGED']);
    expect(await roomLines(g.billId)).toEqual([49900]);
    expect((await stayRow(stay))[0]).toBe('open');
    // 重新核对以后照新的收
    const q = await preview(g.visitId);
    expect(q.rooms?.[0]?.due).toBe(19800);
    expect((await pay(g.visitId, q.totalAmount, { roomCheckouts: [{ stayId: stay, expectedDue: 19800 }] })).status).toBe(200);
    expect(await roomLines(g.billId)).toEqual([49900, 19800]);
  });

  await step('有押金的照旧先到前台退房（押金原路退回）', async () => {
    const g = await enter();
    const stay = await checkin('K705', g.tagCode, 69900, 'night');
    await ctx.sql`
      INSERT INTO room_deposits (stay_id, kind, method, amount, business_date, operator_id) VALUES (${stay}, 'receive', 'wechat', 20000, current_date, ${ctx.ownerId})`;
    const p = await preview(g.visitId);
    expect(p.rooms).toEqual([expect.objectContaining({ stayId: stay, due: null, blocked: '有押金：请先到前台退房（押金原路退回）' })]);
    const r = await pay(g.visitId, p.totalAmount, { roomCheckouts: [{ stayId: stay, expectedDue: 0 }] });
    expect([r.status, errCode(r)]).toEqual([422, 'ROOM_DEPOSIT_HELD']);
    expect((await stayRow(stay))[0]).toBe('open');
  });

  await step('开关关着时入住的、开关打开以后在收银台一步退房：照原来的客房房型算（与前台退房同一个算法）；自检全过', async () => {
    const due = (await stayPreview(offStay)).dueAmount;
    const p = await preview(off.visitId);
    expect(p.rooms?.[0]?.due).toBe(due);
    expect((await pay(off.visitId, p.totalAmount, { roomCheckouts: [{ stayId: offStay, expectedDue: due }] })).status).toBe(200);
    expect(await stayRow(offStay)).toEqual(['checked_out', 'dirty']);
    await selfCheck();
  });
});

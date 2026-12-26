// 房间价格表 5e-4a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 8 节「顺手一起改」）：轰趴房在收银台一步「结束并结账」，接上数据库走一遍。
//   · 开关关着：照旧「请先结束使用」——核对不带一步结束的金额，带了也拒，使用单还开着、账上一分不变。
//     店主 2026-12-20（JG59）起开关关着开的也照价格表收（开单选档），这一步改成按价格表开的单；一步「结束并结账」照旧要开关打开；
//   · 开关打开、按价格表开的（选 4 小时档用了 5 小时，升到 12 小时档 1599）：核对里应收多算 1599（与「结束使用」同一个算法），结账入账同一个数，
//     使用单结束、房费那一行挂在手牌账单上；与「先结束使用再结账」收的一样；
//   · 看到的房费过时了（又升一档前后）照新的；还开着没带上的照旧拒；原样重提不多记；自检全过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { UsageDetail } from '../src/shared/usages';
import type { Deps } from '../src/server/lib/context';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { endUsage } from '../src/server/modules/usages';
import { api, setup, type TestContext, expectAllOk, errCode } from './helpers';
import { checkoutPreview, postCheckout, cash, enterWithBill, seqTag } from './desk-kit';
import { roomKit } from './room-kit';
import { clerkActor, usageFeeLines, ageUsage as shiftUsage, setupPartyRoom } from './usage-kit';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;
let partyRoom = 0;

const enter = () => enterWithBill(ctx, seqTag('W', ++tagNo));
const open = (tagCode: string, extra: Record<string, unknown> = {}) => api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: partyRoom, tagCode, guests: 8, ...extra });
const actor = () => clerkActor(ctx);
const feeLines = (billId: number) => usageFeeLines(ctx, billId);
const { roomRules } = roomKit(() => ctx);
/** 把使用单的开单时刻往前挪（结账预览、看板按此刻算） */
const ageUsage = (id: number, minutes: number) => shiftUsage(ctx, id, minutes);
const selfCheck = async () => expectAllOk(await frontdeskChecks(ctx.sql));

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  partyRoom = (await setupPartyRoom(ctx)).spaceId;
});
afterAll(async () => ctx?.close());

const preview = (visitId: number) => checkoutPreview(ctx, [visitId]);
const pay = (visitId: number, total: number, extra: Record<string, unknown> = {}, clientKey: string = randomUUID()) => postCheckout(ctx, [visitId], total, cash(total), { clientKey, ...extra });
const usageStatus = async (id: number) => {
  const [u] = await ctx.sql<{ status: string; closeKind: string | null }[]>`SELECT status, close_kind FROM space_usages WHERE id = ${id}`;
  return [u!.status, u!.closeKind];
};

test('轰趴房在收银台结束并结账（5e-4a）', async ({ step }) => {
  let old = { visitId: 0, tagCode: '', billId: 0 };
  let oldUsage = 0;
  await step('开关关着、照价格表开的（JG59）：收银台照旧先结束使用，核对不带一步结束的金额，带了也拒，一分不变', async () => {
    old = await enter();
    const r = await open(old.tagCode, { tierHours: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    oldUsage = (r.body as UsageDetail).id;
    await ageUsage(oldUsage, 5 * 60);
    const p = await preview(old.visitId);
    expect(p.usages?.[0]).toMatchObject({ usageId: oldUsage, priced: true, estimate: 159900 });
    expect(p.usages?.[0]?.due).toBeUndefined();
    expect(p.visits[0]!.usageFees).toBeUndefined();
    const plain = await pay(old.visitId, p.totalAmount);
    expect([plain.status, errCode(plain)]).toEqual([409, 'USAGE_UNCHARGED']);
    const asked = await pay(old.visitId, p.totalAmount + 159900, { usageCheckouts: [{ usageId: oldUsage, expectedFee: 159900 }] });
    expect([asked.status, errCode(asked)]).toEqual([422, 'USAGE_CHECKOUT_OFF']);
    expect(await usageStatus(oldUsage)).toEqual(['open', null]);
    expect(await feeLines(old.billId)).toEqual([]);
  });

  let one = 0;
  await step('开关打开、按价格表开的：选 4 小时档用了 5 小时，核对多算 1599（与结束使用同一个算法），结账入账同一个数、一起结束', async () => {
    await roomRules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
    // 开关关着时开的那间先在前台结束（照价格表收：用了 5 小时，4 小时档升到 12 小时档 1599），腾出房间
    const ended = await endUsage(deps, oldUsage, { clientKey: randomUUID() }, { actor: actor() });
    expect(ended.fee?.amount).toBe(159900);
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

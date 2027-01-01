// 免了房费（已达过夜标准，RF91 / RF92）以后按摩又不够了，结账这一刻再核一遍，拦住少收房费：
//   · 要拦的：免完把按摩作废、打折、转给不一起结的手牌，一份按摩转来转去免两间房，房态 F6 退房时免的同样；拒绝时整单不动，核对页先提示，恢复原价以后能结；
//   · 不能误拦的：按摩没少、同房有按摩的先结走或换了房、按摩转给代付的人一起结、后台调高或关掉标准、反结账重结、团员离场与代付离场、升级前免的认不出当时算了谁。
// 全部是合成数据，都走接口（只有「升级前免的」改审计、模拟旧数据）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { VisitDetail } from '../src/shared/frontdesk';
import { addItem, addTechnician, arriveTeam, cash, chargeVisit, checkinTag, checkoutPreview, frontdeskChecksOk, postCheckout, seqTag } from './desk-kit';
import { api, errCode, ok, setup, type TestContext } from './helpers';
import { allowAllRoomMatrix, importSpaces, roomKit } from './room-kit';
import { test } from './steps';

const FEE = 39900;
const FOOT = 9900;
const MASSAGE = 98000;
const ROOMS = Array.from({ length: 24 }, (_, i) => `F${601 + i}`);
const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...ROOMS.map((c) => `L3,F,${c},足浴,2,合成足浴${c},,合成 ${c},`)].join('\r\n');

let ctx: TestContext;
let foot = 0;
let massage = 0;
let tagNo = 0;
let roomNo = 0;
const techs: number[] = [];
const { spaceId, room, act, registerRoom, roomRules, preview: roomPreview, finishAll } = roomKit(() => ctx);

type Guest = { visitId: number; tagCode: string };
type Line = VisitDetail['lines'][number];
const nextRoom = () => ROOMS[roomNo++]!;
const visitOf = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const lineOf = async (g: Guest, name: string): Promise<Line> => (await visitOf(g.visitId)).lines.find((l) => l.status === 'active' && l.name.includes(name))!;
const enter = () => checkinTag(ctx, seqTag('N', ++tagNo));
/** 客人在这间房做一份 ¥99 足浴、做完（也算按摩，离过夜标准还远）；join 是同房加人 */
const openRoom = async (code: string, g?: Guest, join = false): Promise<Guest> => {
  const x = g ?? (await enter());
  const r = await registerRoom(code, { itemId: foot, expectedTotal: FOOT, tagCode: x.tagCode, technicianId: techs[tagNo % techs.length], ...(join ? { join: true } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await finishAll(code);
  return { visitId: x.visitId, tagCode: x.tagCode };
};
/** 挂一份 ¥980 的按摩（普通店员自己挂的，规定时间内自己能作废、能转） */
const addMassage = async (g: Guest): Promise<Line> => {
  await chargeVisit(ctx, g.visitId, [{ itemId: massage, quantity: 1 }], MASSAGE);
  return lineOf(g, '合成肩颈');
};
/** 收银台免房费：还没记上的那一笔先记上再免 */
const waive = async (g: Guest) => {
  const fee = (await checkoutPreview(ctx, [g.visitId])).visits[0]!.roomFees[0]!;
  expect(fee.amount).toBe(FEE);
  return api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/room-fees/waive', {
    clientKey: randomUUID(),
    visitIds: [g.visitId],
    registrationId: fee.registrationId,
    expectedAmount: fee.amount,
  });
};
const waived = async (g: Guest) => {
  const r = await waive(g);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const voidLine = (id: number) => ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${id}/void`, { reason: '合成：挂错了' }));
const cutTo = (id: number, finalAmount: number) => ok(api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${id}/discount`, { clientKey: randomUUID(), reason: '合成：老客照顾', finalAmount }));
const moveTo = (id: number, to: Guest) => ok(api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/lines/move', { clientKey: randomUUID(), lineIds: [id], toTagCode: to.tagCode, reason: '合成：记到这张' }));
const restoreFee = async (g: Guest) => ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${(await lineOf(g, '房费')).id}/discount/revoke`, { clientKey: randomUUID(), reason: '恢复原价' }));
/** 照核对页的应收收现金结账；extra 是门票以外收了多少（几张合计），stale 是核对页提示哪几张手牌的免房费失效了 */
const settle = async (...guests: Guest[]) => {
  const ids = guests.map((g) => g.visitId);
  const p = await checkoutPreview(ctx, ids);
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const tickets = p.visits.reduce((n, v) => n + (v.ticket ? v.ticket.amount - (v.ticket.gift?.amount ?? 0) : 0), 0);
  const r = await postCheckout(ctx, ids, p.totalAmount, cash(due));
  return { status: r.status, code: errCode(r), body: r.body, extra: due - tickets, stale: (p.overnightStale ?? []).map((s) => s.tagCode), preview: p };
};
const refused = { status: 409, code: 'OVERNIGHT_WAIVE_STALE' };
const settled = { status: 200, stale: [] };

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 60, width: 3, zone: 'male' }));
  foot = await addItem(ctx, { name: '合成足浴', category: '足浴', durationMinutes: 60, technicianRequired: true, price: FOOT });
  massage = await addItem(ctx, { name: '合成肩颈按摩', category: '康疗', price: MASSAGE });
  for (const no of ['01', '02', '03']) techs.push(await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' }));
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true }));
  for (const id of techs) await ok(api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' }));
  await roomRules({ tagCheck: false, overnightStandard: 90000 });
  await allowAllRoomMatrix(ctx);
  // 在用的价目表「房间价格」：足浴房起步 ¥399 含 2 小时
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
    VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', ${FEE}, 120, 19900, 60, 99900, ${[ROOMS[0]!]}, 1)`;
}, 60_000);
afterAll(async () => ctx?.close());

test('免了房费以后按摩又不够：结账拒绝、整单不动，核对页先提示', async ({ step }) => {
  await step('普通店员一个人：挂按摩 → 免房费 → 作废自己挂的按摩；恢复原价以后照收房费能结', async () => {
    const a = await openRoom(nextRoom());
    const m = await addMassage(a);
    await waived(a);
    expect((await checkoutPreview(ctx, [a.visitId])).overnightStale).toBeUndefined();
    await voidLine(m.id);
    const before = await visitOf(a.visitId);
    const r = await settle(a);
    expect(r).toMatchObject({ ...refused, stale: [a.tagCode] });
    const fee = await lineOf(a, '房费');
    expect(r.preview.overnightStale).toEqual([{ lineId: fee.id, tagCode: a.tagCode, name: fee.name, massage: FOOT, standard: 90000 }]);
    const message = (r.body as { error: { message: string } }).error.message;
    for (const part of [ROOMS[0]!, a.tagCode, '差 ¥801.00', '恢复原价']) expect(message).toContain(part);
    const after = await visitOf(a.visitId);
    expect({ status: after.status, bill: after.bill, lines: after.lines }).toEqual({ status: 'open', bill: before.bill, lines: before.lines });
    await restoreFee(a);
    expect(await settle(a)).toMatchObject({ ...settled, extra: FOOT + FEE });
  });
  await step('先免房费再把按摩打到 ¥500：与先打折再免（不让免）一样不能免', async () => {
    const a = await openRoom(nextRoom());
    const m = await addMassage(a);
    await waived(a);
    await cutTo(m.id, 50000);
    expect(await settle(a)).toMatchObject({ ...refused, stale: [a.tagCode] });
    const b = await openRoom(nextRoom());
    await cutTo((await addMassage(b)).id, 50000);
    expect(errCode(await waive(b))).toBe('OVERNIGHT_NOT_REACHED');
  });
  await step('房态 F6 退房时顺手免的，退房以后作废按摩，同样拦', async () => {
    const code = nextRoom();
    const a = await openRoom(code);
    const m = await addMassage(a);
    const p = await roomPreview(code);
    const out = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee!.amount, waiveRoomFee: true });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    await voidLine(m.id);
    expect(await settle(a)).toMatchObject({ ...refused, stale: [a.tagCode] });
  });
  await step('一份按摩先给甲免、转给乙再给乙免：分开结、一起结都只认一间', async () => {
    const a = await openRoom(nextRoom());
    const b = await openRoom(nextRoom());
    const m = await addMassage(a);
    await waived(a);
    await moveTo(m.id, b);
    await waived(b);
    expect(await settle(a)).toMatchObject({ ...refused, stale: [a.tagCode] });
    expect(await settle(a, b)).toMatchObject({ ...refused, stale: [a.tagCode] });
    await restoreFee(a);
    expect(await settle(a, b)).toMatchObject({ ...settled, extra: FOOT * 2 + MASSAGE + FEE });
  });
  await step('按摩转给不在一起结的手牌：不算这间房的', async () => {
    const a = await openRoom(nextRoom());
    const other = await enter();
    await waivedWithMassageMoved(a, other);
    expect(await settle(a)).toMatchObject({ ...refused, stale: [a.tagCode] });
    // 一起结、但转过去以后又作废了的，照样不够
    await voidLine((await lineOf(other, '合成肩颈')).id);
    expect(await settle(a, other)).toMatchObject({ ...refused, stale: [a.tagCode] });
  });
});

/** 甲挂按摩、免房费，再把按摩转到 to 那张 */
async function waivedWithMassageMoved(a: Guest, to: Guest) {
  const m = await addMassage(a);
  await waived(a);
  await moveTo(m.id, to);
}

test('按摩没少、或少了也有说得清的去处：照常结，不误拦', async ({ step }) => {
  await step('按摩没动；后台把标准调高、再关掉，都按免的那一刻算；反结账以后重结也一样', async () => {
    const a = await openRoom(nextRoom());
    await addMassage(a);
    await waived(a);
    await roomRules({ overnightStandard: 180000 });
    const first = await settle(a);
    expect(first).toMatchObject({ ...settled, extra: FOOT + MASSAGE });
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${(first.body as { id: number }).id}/void`, { clientKey: randomUUID(), reason: '合成反结账' }));
    await roomRules({ overnightStandard: 0 });
    expect(await settle(a)).toMatchObject({ ...settled, extra: FOOT + MASSAGE });
  });
  await step('标准调低了，按摩打折以后还够现在的标准：不拦', async () => {
    await roomRules({ overnightStandard: 90000 });
    const a = await openRoom(nextRoom());
    const m = await addMassage(a);
    await waived(a);
    await cutTo(m.id, 50000);
    await roomRules({ overnightStandard: 50000 });
    expect(await settle(a)).toMatchObject({ ...settled, extra: FOOT + 50000 });
    await roomRules({ overnightStandard: 90000 });
  });
  await step('同房有按摩的那位先结走（零头抹在按摩那一行上也算原来的数），付房费的后结', async () => {
    const code = nextRoom();
    const a = await openRoom(code);
    const b = await openRoom(code, undefined, true);
    const odd = await addItem(ctx, { name: '合成头疗', category: '头疗房', price: 80180 });
    await chargeVisit(ctx, b.visitId, [{ itemId: odd, quantity: 1 }], 80180);
    await roomRules({ overnightStandard: 80180 + FOOT * 2 });
    await waived(a);
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { roundOff: 'jiao' }));
    const p = await checkoutPreview(ctx, [b.visitId]);
    const due = Math.floor((p.totalAmount - (p.lineDiscountAmount ?? 0)) / 100) * 100;
    expect((await postCheckout(ctx, [b.visitId], p.totalAmount, cash(due))).status).toBe(200);
    const [cut] = await ctx.sql<{ rule: string }[]>`SELECT d.rule FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id WHERE l.item_id = ${odd} AND d.status = 'active'`;
    expect(cut?.rule).toBe('round_off');
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { roundOff: 'none' }));
    expect(await settle(a)).toMatchObject({ ...settled, extra: FOOT });
    await roomRules({ overnightStandard: 90000 });
  });
  await step('有按摩的同行换到别的房、付房费的自己换到别的房：免的那一刻算进去的还算', async () => {
    const from = nextRoom();
    const a = await openRoom(from);
    const b = await openRoom(from, undefined, true);
    await addMassage(b);
    await waived(a);
    const move = (code: string, g: Guest, to: string) =>
      ok(
        api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/move-guest`, { clientKey: randomUUID(), visitId: g.visitId, toSpaceId: spaceId[to], expectedVersion: versions[code] }),
      );
    const versions = { [from]: (await room(from)).version };
    await move(from, b, nextRoom());
    expect((await checkoutPreview(ctx, [a.visitId])).overnightStale).toBeUndefined();
    versions[from] = (await room(from)).version;
    await move(from, a, nextRoom());
    expect(await settle(a)).toMatchObject({ status: 200, stale: [] });
  });
  await step('按摩转给代付的人、一起结：照算；代付的人自己也免过一间、按摩各够各的也不拦', async () => {
    const a = await openRoom(nextRoom());
    const host = await enter();
    await waivedWithMassageMoved(a, host);
    expect(await settle(a, host)).toMatchObject({ ...settled, extra: FOOT + MASSAGE });
    const c = await openRoom(nextRoom());
    const payer = await openRoom(nextRoom());
    await addMassage(payer);
    await waived(payer);
    await waivedWithMassageMoved(c, payer);
    expect(await settle(c, payer)).toMatchObject({ ...settled, extra: FOOT * 2 + MASSAGE * 2 });
  });
  await step('升级前免的（审计里没记算了哪几张账单）：之后有人换过房的认不出来，放过；没人换过的照拦', async () => {
    const legacy = async (g: Guest) => {
      const [n] = await ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE audit_logs DISABLE TRIGGER USER`;
        const rows = await tx<{ id: number }[]>`
          UPDATE audit_logs SET detail = detail #- '{overnight,billIds}' WHERE action = 'frontdesk_line_discount' AND target_id = ${String(g.visitId)} AND detail ? 'overnight' RETURNING id`;
        await tx`ALTER TABLE audit_logs ENABLE TRIGGER USER`;
        return [rows.length];
      });
      expect(n).toBe(1);
    };
    const from = nextRoom();
    const a = await openRoom(from);
    const b = await openRoom(from, undefined, true);
    await addMassage(b);
    await waived(a);
    await legacy(a);
    await ok(act(from, 'move-guest', { visitId: b.visitId, toSpaceId: spaceId[nextRoom()] }));
    expect(await settle(a)).toMatchObject({ ...settled, extra: FOOT });
    const c = await openRoom(nextRoom());
    const m = await addMassage(c);
    await waived(c);
    await legacy(c);
    await voidLine(m.id);
    expect(await settle(c)).toMatchObject(refused);
  });
});

test('已经先离场锁了单的来访不拦：恢复不了原价，照离场时说好的结', async ({ step }) => {
  /** 免了房费、退了房、按摩又作废的一位（离场前要先从房间退出来） */
  const staleGuest = async (g?: Guest) => {
    const code = nextRoom();
    const x = await openRoom(code, g);
    const m = await addMassage(x);
    const p = await roomPreview(code);
    await ok(act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee!.amount, waiveRoomFee: true }));
    await voidLine(m.id);
    return x;
  };
  await step('代付离场：先走的办得了离场，付钱的那张一起结得了', async () => {
    const a = await staleGuest();
    const payer = await enter();
    await ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.visitId}/pay-by`, { clientKey: randomUUID(), payerVisitId: payer.visitId }));
    await ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.visitId}/pay-by-leave`, { clientKey: randomUUID() }));
    expect(await settle(a, payer)).toMatchObject({ ...settled, extra: FOOT });
  });
  await step('团员离场：全部挂主的团员先走，最后整团一起结得了', async () => {
    const codes = [seqTag('N', ++tagNo), seqTag('N', ++tagNo), seqTag('N', ++tagNo)];
    const today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
    const { visits } = await arriveTeam(ctx, { businessDate: today, teamName: '合成团', expectedCount: 3 }, codes);
    const team = codes.map((tagCode) => ({ tagCode, visitId: visits[tagCode]! }));
    await staleGuest(team[1]);
    await ok(api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${team[1]!.visitId}/team-leave`, { clientKey: randomUUID() }));
    expect(await settle(...team)).toMatchObject({ ...settled, extra: FOOT });
  });
  await step('结账、免房费、恢复原价以后前台自检全过', () => frontdeskChecksOk(ctx));
});

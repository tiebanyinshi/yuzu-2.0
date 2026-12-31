// 换项目转候排（awaitTech，PR #896）的三条 Codex P1 回归（本机合成库端到端复现过）：
//   · #4992261468：转候排分支直接返回，没写操作编号、没核对「确认作废」——同一编号原样重提报 409 SESSION_CLOSED；
//     同一编号换内容要明确拒绝；已登记作废的编号不能再生效；
//   · #4992261471：转候排把原登记单记成撤销（revoked，房间计费段不算它）、另建 opened_at=此刻 的登记单——原开房时段丢了；
//   · #4992261473：同一位客人房里两张钟单，只把其中一张转候排时，另一张还在上钟的从房态上消失，续钟报 409 SESSION_NOT_IN_ROOM。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCheckoutPreview } from '../src/shared/room-center';
import { api, setup, type TestContext, errCode } from './helpers';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';
import { allowAllRoomMatrix, roomKit, importSpaces } from './room-kit';

let ctx: TestContext;
let massage = 0;
let earItem = 0;
const tech: Record<string, number> = {};
const { spaceId, room, on, registerRoom, roomRules: rules } = roomKit(() => ctx);
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F811,足浴,2,合成足浴甲,,合成 F811,',
  'L3,F,F812,足浴,2,合成足浴乙,,合成 F812,',
  'L3,F,F813,足浴,2,合成足浴丙,,合成 F813,',
  'L3,F,F814,足浴,2,合成足浴丁,,合成 F814,',
].join('\r\n');

const guestOf = async (code: string, visitId: number) => (await room(code)).guests.find((g) => g.visitId === visitId);
const enter = () => checkinTag(ctx, seqTag('W', ++tagNo), { zone: 'female' });
const register = async (code: string, tagCode: string, technicianId: number) => {
  const r = await registerRoom(code, { itemId: massage, expectedTotal: 98000, tagCode, technicianId });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const change = (sessionId: number, body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/change`, body);
const awaitBody = (clientKey: string, quantity = 1) => ({ clientKey, itemId: earItem, tier: 'standard', quantity, expectedTotal: 12800, awaitTech: true });
/** 合成库里把这位客人开着的登记单、钟单往前拨（登记单护栏不许改登记时刻，这里只在合成数据上临时绕过） */
const backdate = async (visitId: number, openedMinutesAgo: number, startedMinutesAgo: number) => {
  await ctx.sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`UPDATE room_registrations SET opened_at = now() - make_interval(mins => ${openedMinutesAgo}) WHERE visit_id = ${visitId} AND status = 'open'`;
    await tx`UPDATE technician_sessions SET started_at = now() - make_interval(mins => ${startedMinutesAgo}) WHERE visit_id = ${visitId} AND status = 'serving'`;
  });
};
const openReg = async (visitId: number) =>
  (
    await ctx.sql<{ id: number; openedAt: Date; sessionId: number | null; pendingItemId: number | null; openKey: string }[]>`
      SELECT id, opened_at, session_id, pending_item_id, open_key FROM room_registrations WHERE visit_id = ${visitId} AND status = 'open'`
  )[0];

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  massage = await addItem(ctx, { name: '合成全身康疗', category: '康疗', durationMinutes: 90, technicianRequired: true, price: 98000 });
  earItem = await addItem(ctx, { name: '合成采耳', category: '采耳', durationMinutes: 30, technicianRequired: true, price: 12800 });
  for (const no of ['01', '02', '03', '04']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `合成技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  await rules({ tagCheck: false });
  // 在用的价目表「房间价格」：足浴房 399 元含 2 小时，超出每小时 199（F812 按它）
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
    VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${['F812']}, 1)`;
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx.close());

describe('换项目转候排（awaitTech）', () => {
  it('#4992261468 操作编号：原样重提拿回原结果、不多做一笔；同编号换内容拒绝；已确认作废的编号不生效', async () => {
    const a = await enter();
    await register('F811', a.tagCode, tech['01']!);
    const sess = (await guestOf('F811', a.visitId))!.sessions[0]!;
    const key = randomUUID();
    const first = await change(sess.id, awaitBody(key));
    expect(first.status, JSON.stringify(first.body.error)).toBe(200);
    const reg = (await openReg(a.visitId))!;
    expect(reg.pendingItemId).toBe(earItem);
    const [saved] = await ctx.sql<{ opType: string }[]>`SELECT op_type FROM idempotency_keys WHERE key = ${key}`;
    expect(saved?.opType).toBe('bill_post');

    // 原样重提（超时后重发）：200、拿回同一个看板，登记单、作废的明细、换项记录都不多一笔
    const counts = async () =>
      (
        await ctx.sql<{ regs: number; voided: number; changes: number }[]>`
          SELECT (SELECT count(*)::int FROM room_registrations WHERE visit_id = ${a.visitId}) AS regs,
                 (SELECT count(*)::int FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${a.visitId} AND l.status = 'voided') AS voided,
                 (SELECT count(*)::int FROM technician_session_changes WHERE session_id = ${sess.id}) AS changes`
      )[0]!;
    const before = await counts();
    const again = await change(sess.id, awaitBody(key));
    expect(again.status, JSON.stringify(again.body.error)).toBe(200);
    // 看板是此刻的状态：除了服务器时刻，与第一次拿到的一样
    expect({ ...again.body, serverTime: null }).toEqual({ ...first.body, serverTime: null });
    expect(await counts()).toEqual(before);
    expect((await openReg(a.visitId))!.id).toBe(reg.id);

    // 同一编号换内容：明确拒绝
    const other = await change(sess.id, awaitBody(key, 2));
    expect(other.status).toBe(409);
    expect(errCode(other)).toBe('IDEMPOTENCY_CONFLICT');

    // 结果待确认时已由员工确认作废的编号：再来不生效，原钟单、登记单不动
    const b = await enter();
    await register('F813', b.tagCode, tech['02']!);
    const sb = (await guestOf('F813', b.visitId))!.sessions[0]!;
    const fenced = randomUUID();
    await ctx.sql`INSERT INTO op_fences (key, op_type, staff_id) VALUES (${fenced}, 'bill_post', ${ctx.ownerId})`;
    const abandoned = await change(sb.id, awaitBody(fenced));
    expect(abandoned.status).toBe(409);
    expect(errCode(abandoned)).toBe('OP_ABANDONED');
    const gb = (await guestOf('F813', b.visitId))!;
    expect(gb.pending).toBeNull();
    expect(gb.sessions.find((s) => s.id === sb.id)?.status).toBe('serving');
  });

  it('#4992261471 原开房时段：转候排以后这间房的计费段仍从原来开房那一刻算', async () => {
    const a = await enter();
    await register('F812', a.tagCode, tech['03']!);
    // 开房 3 小时前、上钟 2 分钟前（还能换项目）
    await backdate(a.visitId, 180, 2);
    const orig = (await openReg(a.visitId))!;
    const pv0 = (await api(ctx.app, ctx.clerk, 'GET', on('F812', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect(pv0.roomFee?.startsAt).toBe(new Date(orig.openedAt).toISOString());
    const sess = (await guestOf('F812', a.visitId))!.sessions[0]!;
    const r = await change(sess.id, awaitBody(randomUUID()));
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);

    const g = (await guestOf('F812', a.visitId))!;
    expect(g.pending?.itemId).toBe(earItem);
    expect(new Date(g.since).toISOString()).toBe(new Date(orig.openedAt).toISOString());
    const pv1 = (await api(ctx.app, ctx.clerk, 'GET', on('F812', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect(pv1.roomFee?.startsAt).toBe(new Date(orig.openedAt).toISOString());
    expect(pv1.roomFee?.amount).toBe(pv0.roomFee?.amount);
  });

  it('#4992261473 同一位客人两张钟单：只把一张转候排，另一张仍在房里、能续钟；补排技师以后也照样在', async () => {
    const a = await enter();
    await register('F814', a.tagCode, tech['01']!);
    // 同一位客人在房里再加一个项目，另一位技师马上上钟
    const add = await api(ctx.app, ctx.clerk, 'POST', on('F814', 'add-item'), {
      clientKey: randomUUID(),
      expectedVersion: (await room('F814')).version,
      visitId: a.visitId,
      itemId: massage,
      tier: 'standard',
      quantity: 1,
      technicianId: tech['04'],
      callType: 'designated',
      start: 'now',
      expectedTotal: 98000,
    });
    expect(add.status, JSON.stringify(add.body.error)).toBe(200);
    const g0 = (await guestOf('F814', a.visitId))!;
    expect(g0.sessions.filter((s) => s.status === 'serving')).toHaveLength(2);
    const [first, second] = [...g0.sessions].sort((x, y) => x.id - y.id);
    // 把登记时建的那张（登记单记的钟单）转候排
    const r = await change(first!.id, awaitBody(randomUUID()));
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);

    const g1 = (await guestOf('F814', a.visitId))!;
    expect(g1.pending?.itemId).toBe(earItem);
    expect(g1.sessions.map((s) => [s.id, s.status])).toEqual([[second!.id, 'serving']]);
    const ext = await api(ctx.app, ctx.clerk, 'POST', on('F814', 'extend'), { clientKey: randomUUID(), sessionId: second!.id, quantity: 1, expectedTotal: 98000 });
    expect(ext.status, JSON.stringify(ext.body.error)).toBe(200);

    // 补排技师：新钟单补到候排登记单上，另一张仍在
    const assign = await api(ctx.app, ctx.clerk, 'POST', on('F814', 'assign'), {
      clientKey: randomUUID(),
      registrationId: g1.registrationId,
      technicianId: tech['03'],
      callType: 'designated',
      tier: 'standard',
      expectedTotal: 12800,
    });
    expect(assign.status, JSON.stringify(assign.body.error)).toBe(200);
    const g2 = (await guestOf('F814', a.visitId))!;
    expect(g2.pending).toBeNull();
    expect(g2.sessions.map((s) => s.id)).toContain(second!.id);
    expect(g2.sessions.some((s) => s.itemId === earItem)).toBe(true);
    const ext2 = await api(ctx.app, ctx.clerk, 'POST', on('F814', 'extend'), { clientKey: randomUUID(), sessionId: second!.id, quantity: 1, expectedTotal: 98000 });
    expect(ext2.status, JSON.stringify(ext2.body.error)).toBe(200);
  });
});

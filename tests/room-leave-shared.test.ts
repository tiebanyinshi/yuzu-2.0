// 同房先做完的客人去别的房接着做（试营业前排查，2026-12-31，room-center-leave.ts）：几位客人同一间房，先做完的那位要做这间做不了的项目。
// 原来「退房」要等同房的人都做完、「换房」只能换同一类房、再登记又说「先在那间房退房」，只好先到收银台结账。
//   · 他另登记到别的房间、床位就算离开原来那间：登记单收尾、写进房间历史；同房的人照常做完、照常退房；
//   · 他自己还没做完、还有排着的钟、是最后一位的不行；登记到原来那间也不行（用「安排项目」）；
//   · 有房费记在他头上还没收的不许就这么走；后来加进来的那位走了，房费一段只收一次。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomGuestLookup, RoomHistory } from '../src/shared/room-center';
import type { VisitDetail } from '../src/shared/frontdesk';
import { api, errCode, setup, type TestContext } from './helpers';
import { addItem, addTechnician, payInCash } from './desk-kit';
import { allowAllRoomMatrix, importSpaces, roomKit } from './room-kit';

let ctx: TestContext;
let foot = 0;
let tagNo = 0;
const tech: Record<string, number> = {};
const { spaceId, room, on, act, registerRoom, roomRules: rules, preview } = roomKit(() => ctx);

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S501,SPA,2,合成SPA 甲,,合成 S501,',
  'L3,F,F511,足浴,2,合成足浴甲,,合成 F511,',
  'L3,F,F512,足浴,2,合成足浴乙,,合成 F512,',
  'L2,H,H401,休息大厅,1,合成床位一,,合成 H401,',
].join('\r\n');

const enter = async (n: number) => {
  const guests = Array.from({ length: n }, () => ({ tagCode: `V${String(++tagNo).padStart(3, '0')}`, zone: 'female' as const }));
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.visits as { id: number }[]).map((v, i) => ({ visitId: v.id, tagCode: guests[i]!.tagCode }));
};
const register = (code: string, body: Record<string, unknown>) => registerRoom(code, { itemId: foot, expectedTotal: 19800, ...body });
const finishOf = async (code: string, tagCode?: string) => {
  for (const g of (await room(code)).guests)
    for (const s of g.sessions)
      if (s.status !== 'done' && (!tagCode || g.tagCode === tagCode)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
};
const lookup = async (tagCode: string) => (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/guest?tag=${tagCode}`)).body as RoomGuestLookup;
const tags = async (code: string) => (await room(code)).guests.map((g) => g.tagCode);
const regs = (visitId: number) =>
  ctx.sql<{ code: string; status: string; closeKind: string | null }[]>`
    SELECT sp.code, r.status, r.close_kind FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id WHERE r.visit_id = ${visitId} ORDER BY r.id`;
const roomFees = async (visitId: number) =>
  ((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body as VisitDetail).lines.filter((l) => l.status === 'active' && l.name.includes('房费')).map((l) => l.amount);
/** 两位同房：先登记的 a（01 号做）、同房加人的 b（02 号做），都在钟上 */
const shared = async (code: string) => {
  const [a, b] = await enter(2);
  expect((await register(code, { tagCode: a!.tagCode, technicianId: tech['01'] })).status).toBe(200);
  const joined = await register(code, { tagCode: b!.tagCode, technicianId: tech['02'], join: true });
  expect(joined.status, JSON.stringify(joined.body)).toBe(200);
  return { a: a!, b: b! };
};
/** 全做完、退房、清好，下一段从空房开始 */
const tidy = async (code: string) => {
  await finishOf(code);
  const p = await preview(code);
  if (p.guests.length) {
    const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee && p.roomFee.amount > 0 ? p.roomFee.amount : null });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  if ((await room(code)).status === 'dirty') expect((await act(code, 'cleaned')).status).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'V', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  foot = await addItem(ctx, { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  for (const no of ['01', '02', '03']) tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  await rules({ tagCheck: false });
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx.close());

test('同房先做完的客人去别的房接着做', async ({ step }) => {
  await step('先做完的那位直接登记到另一类房：原来那间他的登记收尾、写进历史；同房的人照常做完、照常退房；两笔都在他账上', async () => {
    const { a, b } = await shared('S501');
    // 自己还在钟上的不行，刷手牌也不说能走
    expect((await lookup(a.tagCode)).canLeave).toBeUndefined();
    expect(errCode(await register('F511', { tagCode: a.tagCode, technicianId: tech['03'] }))).toBe('GUEST_REGISTERED');
    await finishOf('S501', a.tagCode);
    expect(await lookup(a.tagCode)).toMatchObject({ registeredIn: expect.stringContaining('S501') as string, canLeave: true });
    expect((await lookup(b.tagCode)).canLeave).toBeUndefined();
    // 登记到原来那间照旧拒绝（在这间接着做用「安排项目」）
    expect(errCode(await register('S501', { tagCode: a.tagCode, technicianId: tech['03'], join: true }))).toBe('GUEST_REGISTERED');
    const r = await register('F511', { tagCode: a.tagCode, technicianId: tech['03'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await tags('S501')).toEqual([b.tagCode]);
    expect(await tags('F511')).toEqual([a.tagCode]);
    expect(await regs(a.visitId)).toEqual([
      { code: 'S501', status: 'closed', closeKind: 'checkout' },
      { code: 'F511', status: 'open', closeKind: null },
    ]);
    const h = (await api(ctx.app, ctx.clerk, 'GET', on('S501', 'history'))).body as RoomHistory;
    expect(h.rows.some((x) => x.text.includes(`手牌 ${a.tagCode} 先做完，去了`) && x.text.includes('F511'))).toBe(true);
    const bill = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${a.visitId}`)).body as VisitDetail;
    expect(bill.lines.filter((l) => l.status === 'active').map((l) => l.amount)).toEqual([19800, 19800]);
    // 剩下的那位是最后一位：做完了也要先退房
    await finishOf('S501', b.tagCode);
    expect((await lookup(b.tagCode)).canLeave).toBeUndefined();
    expect(errCode(await register('F512', { tagCode: b.tagCode, technicianId: tech['02'] }))).toBe('GUEST_REGISTERED');
    await tidy('S501');
    await tidy('F511');
    expect((await room('S501')).status).toBe('free');
  });
  await step('先做完的去休息大厅的床位躺着也行；还有排着的钟的先处理排着的钟', async () => {
    const { a } = await shared('S501');
    await finishOf('S501', a.tagCode);
    const [line] = await ctx.sql<{ id: number }[]>`SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${a.visitId} AND l.status = 'active' ORDER BY l.id LIMIT 1`;
    const [q] = await ctx.sql<{ id: number }[]>`
      INSERT INTO queued_clocks (visit_id, line_id, space_id, mode, call_type, created_by) VALUES (${a.visitId}, ${line!.id}, ${spaceId.S501!}, 'rotation', 'rotation', ${ctx.ownerId}) RETURNING id`;
    expect((await lookup(a.tagCode)).canLeave).toBeUndefined();
    const rest = () => api(ctx.app, ctx.clerk, 'POST', on('H401', 'rest'), { clientKey: randomUUID(), tagCode: a.tagCode, note: '' });
    expect(errCode(await rest())).toBe('QUEUE_PENDING');
    await ctx.sql`UPDATE queued_clocks SET status = 'cancelled', ended_at = now(), ended_by = ${ctx.ownerId} WHERE id = ${q!.id}`;
    const ok = await rest();
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await tags('H401')).toEqual([a.tagCode]);
    expect(await tags('S501')).not.toContain(a.tagCode);
    await tidy('S501');
  });
  await step('按导入的房间价格收房费的：先登记的那位有房费没收，不许就这么走；后来加进来的走得了，房费一段只收一次', async () => {
    const [set] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
      VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${['F512']}, 1)`;
    const { a, b } = await shared('F512');
    await finishOf('F512');
    const due = await register('S501', { tagCode: a.tagCode, technicianId: tech['03'] });
    expect(errCode(due)).toBe('ROOM_FEE_DUE');
    expect(due.body.error.message).toContain('¥399');
    expect(await tags('F512')).toEqual([a.tagCode, b.tagCode]);
    const left = await register('S501', { tagCode: b.tagCode, technicianId: tech['03'] });
    expect(left.status, JSON.stringify(left.body)).toBe(200);
    expect(await tags('F512')).toEqual([a.tagCode]);
    // 房间结束：整段一笔，记在 a 头上；b 后来到收银台不再收
    await tidy('F512');
    expect(await roomFees(a.visitId)).toEqual([39900]);
    await tidy('S501');
    const cp = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${b.visitId}`)).body as { visits: { roomFees: unknown[] }[] };
    expect(cp.visits[0]!.roomFees).toEqual([]);
    await payInCash(ctx, [a.visitId, b.visitId]);
    expect(await roomFees(b.visitId)).toEqual([]);
  });
});

// 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 70 节，docs/PENDING_DECISIONS.md RF129–RF133；迁移 1020）：
//   · 改房态加「占用」：空闲、已预订的房间才能占，必须写原因；占用的房间不参与自动派房、排队等房不留，不能登记（安排项目）、
//     换进来、钟房派钟、开单（派对房）、计费；要用先「取消占用」，回到占用以前的样子；再占一次是改原因；
//   · 维修的房间不参与自动派房（自动排房的那一行被拒），手动派照常（登记、钟房直接派钟、换进来）；派进来的客人照在用显示，
//     维修标记留着，客人走了先清洁、查房（还在维修），只有「恢复使用」结束维修；派对房的开单照旧拦维修（待确认 RF133）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCard, RoomCenterBoard, RoomCheckoutPreview, RoomHistory } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { settleRoomWaits } from '../src/server/modules/room-waits';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let manager: string; // 客户经理：看不了房态中心，也不能改房态
let logistics: string; // 后勤：客房打扫、维修（能改房态，不能登记）
let foot = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S801,SPA,1,合成SPA 一号,,合成 SPA S801,',
  'L3,S,S802,SPA,1,合成SPA 二号,,合成 SPA S802,',
  'L3,S,S803,SPA,1,合成SPA 三号,,合成 SPA S803,',
  'L3,S,S804,SPA,1,合成SPA 四号,,合成 SPA S804,',
  'L3,G,G801,客房,2,合成客房,,合成客房 G801,',
  'L2,P,P801,派对房,,合成派对房,,合成派对房 P801,',
].join('\r\n');

const board = async (cookie = ctx.clerk) => (await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)! as RoomCard;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const act = async (code: string, action: string, body: Record<string, unknown> = {}, cookie = ctx.clerk, clientKey = randomUUID()) =>
  api(ctx.app, cookie, 'POST', on(code, action), { clientKey, expectedVersion: (await room(code)).version, ...body });
const enter = async () => {
  tagNo += 1;
  const tagCode = `B${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode };
};
const register = (code: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId: foot,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 19800,
    ...body,
  });
const dispatch = (visitId: number, technicianId: number, code: string) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId,
    itemId: foot,
    tier: 'standard',
    quantity: 1,
    technicianId,
    callType: 'designated',
    startNow: true,
    spaceId: spaceId[code],
    expectedTotal: 19800,
  });
const history = async (code: string) => ((await api(ctx.app, ctx.clerk, 'GET', on(code, 'history'))).body as RoomHistory).rows.map((x) => x.label);
const errCode = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const errText = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
const counts = async () => {
  const [n] = await ctx.sql<{ lines: number; sessions: number; regs: number; usages: number }[]>`
    SELECT (SELECT count(*) FROM bill_lines)::int AS lines, (SELECT count(*) FROM technician_sessions)::int AS sessions,
           (SELECT count(*) FROM room_registrations)::int AS regs, (SELECT count(*) FROM space_usages)::int AS usages`;
  return n!;
};
/** 下钟、退房（客人带手牌在店），房间转待清 */
const checkout = async (code: string) => {
  for (const g of (await room(code)).guests)
    for (const s of g.sessions) if (s.status === 'serving') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
  const p = (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
  const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'am', displayName: '客户经理', role: 'account_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'hk', displayName: '后勤小周', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  manager = await login(ctx.app, 'am');
  logistics = await login(ctx.app, 'hk');
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  expect(item.status, JSON.stringify(item.body)).toBe(200);
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02', '03']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 技师到房核对手牌默认开；这里测的是开房即上钟的流程，先关掉（与 room-center.test.ts 一样）。清洁完成以后还要查房（待查）
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false, inspectStep: true })).status).toBe(200);
});
afterAll(async () => ctx?.close());

test('占用', async ({ step }) => {
  await step('必须写原因；空闲、已预订的才能占；有人的、待清的、客房不能占；没有改房态权限的不能占', async () => {
    expect((await act('S801', 'block', {})).status).toBe(400);
    expect((await act('S801', 'block', { reason: '留' })).status).toBe(400);
    expect((await act('S801', 'block', { reason: '合'.repeat(101) })).status).toBe(400);
    expect((await act('S801', 'block', { reason: '合成：留给老板的朋友' }, manager)).status).toBe(403);
    // 客房不在这张看板上（客房按自己的改房态），直接提交也拒绝
    expect(errCode(await api(ctx.app, ctx.clerk, 'POST', on('G801', 'block'), { clientKey: randomUUID(), expectedVersion: 0, reason: '合成：留给老板的朋友' }))).toBe('ROOM_IS_HOTEL');
    // 有人的
    const g = await enter();
    expect((await register('S804', { tagCode: g.tagCode, technicianId: tech['03'] })).status).toBe(200);
    expect(errCode(await act('S804', 'block', { reason: '合成：留给老板的朋友' }))).toBe('ROOM_IN_USE');
    // 待清的
    await checkout('S804');
    expect((await room('S804')).status).toBe('dirty');
    expect(errCode(await act('S804', 'block', { reason: '合成：留给老板的朋友' }))).toBe('ROOM_NOT_FREE');
    expect((await act('S804', 'cleaned')).status).toBe(200);
    expect((await act('S804', 'inspected')).status).toBe(200);
    expect((await room('S804')).status).toBe('free');
  });

  await step('后勤也能占；卡片上是「占用」、写原因与谁占的，房型里多一个占用的数；同一个操作编号重提只记一次', async () => {
    const key = randomUUID();
    const set = await act('S801', 'block', { reason: '合成：留给老板的朋友' }, logistics, key);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const card = await room('S801');
    expect(card.status).toBe('blocked');
    expect(card.blocked).toMatchObject({ reason: '合成：留给老板的朋友', byName: '后勤小周' });
    expect(card.maintenance).toBeNull();
    expect((await board()).total.blocked).toBe(1);
    const again = await api(ctx.app, logistics, 'POST', on('S801', 'block'), { clientKey: key, expectedVersion: card.version - 1, reason: '合成：留给老板的朋友' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await history('S801')).toEqual(['占用']);
  });

  await step('占用的房间：手动、自动登记都拒绝，钟房直接派钟、换进来、开单都拒绝，什么都没记', async () => {
    const g = await enter();
    const n = await counts();
    for (const extra of [{}, { autoRoom: true }]) {
      const r = await register('S801', { tagCode: g.tagCode, technicianId: tech['01'], ...extra });
      expect([r.status, errCode(r)]).toEqual([409, 'ROOM_BLOCKED']);
      expect(errText(r)).toContain('合成：留给老板的朋友');
      expect(errText(r)).toContain('取消占用');
    }
    const direct = await dispatch(g.visitId, tech['01']!, 'S801');
    expect([direct.status, errCode(direct)]).toEqual([409, 'ROOM_BLOCKED']);
    expect(await counts()).toEqual(n);
    // 换进来：S802 有客人，整间换去占用的 S801
    expect((await register('S802', { tagCode: g.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const move = await act('S802', 'move', { toSpaceId: spaceId.S801 });
    expect([move.status, errCode(move)]).toEqual([409, 'ROOM_BLOCKED']);
    expect((await room('S802')).guests.map((x) => x.tagCode)).toEqual([g.tagCode]);
    // 占用的房间不能设维修、标待清（两样不叠在一起），清洁完成也不对
    expect(errCode(await act('S801', 'maintenance', { reason: '合成：空调漏水', expectedAt: new Date(Date.now() + 3600_000).toISOString() }))).toBe('ROOM_BLOCKED');
    expect(errCode(await act('S801', 'dirty'))).toBe('ROOM_NOT_FREE');
    expect((await room('S801')).status).toBe('blocked');
    await checkout('S802');
    expect((await act('S802', 'cleaned')).status).toBe(200);
    expect((await act('S802', 'inspected')).status).toBe(200);
  });

  await step('派对房占用以后房态中心与平面图的开单都拒绝；取消占用以后照常开', async () => {
    expect((await act('P801', 'block', { reason: '合成：周末包场' })).status).toBe(200);
    const g = await enter();
    const n = await counts();
    const open = await api(ctx.app, ctx.clerk, 'POST', on('P801', 'usage'), { clientKey: randomUUID(), tagCode: g.tagCode, guests: 4, note: '' });
    expect([open.status, errCode(open)]).toEqual([409, 'ROOM_BLOCKED']);
    const old = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: spaceId.P801, tagCode: g.tagCode, guests: 4, note: '' });
    expect([old.status, errCode(old)]).toEqual([409, 'ROOM_BLOCKED']);
    expect(await counts()).toEqual(n);
    expect((await act('P801', 'unblock')).status).toBe(200);
    const ok = await api(ctx.app, ctx.clerk, 'POST', on('P801', 'usage'), { clientKey: randomUUID(), tagCode: g.tagCode, guests: 4, note: '' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${ok.body.id}/end`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await act('P801', 'cleaned')).status).toBe(200);
    expect((await act('P801', 'inspected')).status).toBe(200);
  });

  await step('再占一次是改原因（占用的时刻不变）；取消占用回到空闲，再取消说没有占用；历史里两样都有', async () => {
    const before = (await room('S801')).blocked!;
    expect((await act('S801', 'block', { reason: '合成：改成留给团购客人' })).status).toBe(200);
    const [clerk] = await ctx.sql<{ displayName: string }[]>`SELECT display_name FROM staff WHERE id = ${ctx.clerkId}`;
    expect(before.byName).toBe('后勤小周');
    expect((await room('S801')).blocked).toMatchObject({ reason: '合成：改成留给团购客人', at: before.at, byName: clerk!.displayName });
    expect((await act('S801', 'unblock', { note: '合成：客人不来了' }, manager)).status).toBe(403);
    expect((await act('S801', 'unblock', { note: '合成：客人不来了' })).status).toBe(200);
    expect(await room('S801')).toMatchObject({ status: 'free', blocked: null });
    expect(errCode(await act('S801', 'unblock'))).toBe('NOT_BLOCKED');
    expect(await history('S801')).toEqual(['取消占用', '占用', '占用']);
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'room_center_state' AND target_id = ${String(spaceId.S801)}`;
    expect(audit!.n).toBe(3);
    // 取消以后照常登记
    const g = await enter();
    expect((await register('S801', { tagCode: g.tagCode, technicianId: tech['01'] })).status).toBe(200);
    await checkout('S801');
    expect((await act('S801', 'cleaned')).status).toBe(200);
    expect((await act('S801', 'inspected')).status).toBe(200);
  });

  await step('已预订的房间能占，取消占用以后回到已预订', async () => {
    await ctx.sql`
      INSERT INTO bookings (booking_no, kind, source, status, guest_name, guests, space_id, starts_at, ends_at, business_date, created_by, client_key, request_hash, confirmed_by, confirmed_at)
      VALUES ('YY-BLK-1', 'space', 'phone', 'confirmed', '合成预约客', 1, ${spaceId.S803!}, now() + interval '2 hours', now() + interval '4 hours', ${(await board()).businessDate},
              ${ctx.clerkId}, ${randomUUID()}, ${'b'.repeat(64)}, ${ctx.clerkId}, now())`;
    expect((await room('S803')).status).toBe('booked');
    expect((await act('S803', 'block', { reason: '合成：预约客人要求留着' })).status).toBe(200);
    expect((await room('S803')).status).toBe('blocked');
    expect((await act('S803', 'unblock')).status).toBe(200);
    expect((await room('S803')).status).toBe('booked');
    await ctx.sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancel_reason = '合成：收掉' WHERE booking_no = 'YY-BLK-1'`;
  });

  await step('排队等房的客人不留占用、维修的房间；取消占用以后留给他', async () => {
    // 四间 SPA：S801、S802 有人，S803 占用，S804 维修——排队的客人一间都留不上
    const busy = [await enter(), await enter()];
    expect((await register('S801', { tagCode: busy[0]!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    expect((await register('S802', { tagCode: busy[1]!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await act('S803', 'block', { reason: '合成：留给老板的朋友' })).status).toBe(200);
    expect((await act('S804', 'maintenance', { reason: '合成：空调漏水', expectedAt: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(200);
    const w = await enter();
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/waits', { clientKey: randomUUID(), visitId: w.visitId, itemId: foot, tier: null });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await board()).waits).toMatchObject([{ tagCode: w.tagCode, status: 'waiting', heldSpaceId: null }]);
    expect((await act('S803', 'unblock')).status).toBe(200);
    // 取消占用以后，下一次排队结算（每分钟扫一次）留给他
    await settleRoomWaits({ sql: ctx.sql, config: ctx.config });
    expect((await board()).waits).toMatchObject([{ tagCode: w.tagCode, status: 'held', heldSpaceId: spaceId.S803 }]);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/waits/${(await board()).waits[0]!.id}/cancel`, {})).status).toBe(200);
    for (const code of ['S801', 'S802']) {
      await checkout(code);
      expect((await act(code, 'cleaned')).status).toBe(200);
      expect((await act(code, 'inspected')).status).toBe(200);
    }
    expect((await act('S804', 'restore')).status).toBe(200);
  });
});

test('维修的房间不参与自动派房，手动派照常', async ({ step }) => {
  const soon = () => new Date(Date.now() + 3 * 3600_000).toISOString();

  await step('自动排房排进维修的房间被拒；手动登记照常，客人进来以后照在用显示、维修标记留着', async () => {
    expect((await act('S802', 'maintenance', { reason: '合成：空调漏水', expectedAt: soon() })).status).toBe(200);
    const g = await enter();
    const n = await counts();
    const auto = await register('S802', { tagCode: g.tagCode, technicianId: tech['02'], autoRoom: true });
    expect([auto.status, errCode(auto)]).toEqual([409, 'ROOM_MAINTENANCE']);
    expect(errText(auto)).toContain('不参与自动派房');
    expect(await counts()).toEqual(n);
    const manual = await register('S802', { tagCode: g.tagCode, technicianId: tech['02'] });
    expect(manual.status, JSON.stringify(manual.body)).toBe(200);
    const card = await room('S802');
    expect(card.status).toBe('in_use');
    expect(card.maintenance).toMatchObject({ reason: '合成：空调漏水', pending: null });
    expect(card.guests.map((x) => x.tagCode)).toEqual([g.tagCode]);
  });

  await step('客人走了：照旧维修，写着还没清洁；清洁、查房完成以前手动也派不进；收拾好了手动照常派，钟房直接派钟也照常', async () => {
    await checkout('S802');
    expect(await room('S802')).toMatchObject({ status: 'maintenance', maintenance: { reason: '合成：空调漏水', pending: 'dirty' } });
    const g = await enter();
    expect(errCode(await register('S802', { tagCode: g.tagCode, technicianId: tech['02'] }))).toBe('ROOM_DIRTY');
    expect((await act('S802', 'cleaned')).status).toBe(200);
    expect(await room('S802')).toMatchObject({ status: 'maintenance', maintenance: { pending: 'inspect' } });
    expect(errCode(await register('S802', { tagCode: g.tagCode, technicianId: tech['02'] }))).toBe('ROOM_INSPECT');
    expect((await act('S802', 'inspected')).status).toBe(200);
    expect(await room('S802')).toMatchObject({ status: 'maintenance', maintenance: { pending: null } });
    const direct = await dispatch(g.visitId, tech['02']!, 'S802');
    expect(direct.status, JSON.stringify(direct.body)).toBe(200);
    expect(await room('S802')).toMatchObject({ status: 'in_use', maintenance: { reason: '合成：空调漏水' } });
  });

  await step('有客人的维修房能恢复使用（客人不动）；不能再设维修；换进维修的空房照常', async () => {
    expect(errCode(await act('S802', 'maintenance', { reason: '合成：空调又漏了', expectedAt: soon() }))).toBe('ROOM_IN_USE');
    expect((await act('S801', 'maintenance', { reason: '合成：灯坏了', expectedAt: soon() })).status).toBe(200);
    const moved = await act('S802', 'move', { toSpaceId: spaceId.S801 });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await room('S801')).toMatchObject({ status: 'in_use', maintenance: { reason: '合成：灯坏了' } });
    expect((await act('S801', 'restore', { note: '合成：修好了' })).status).toBe(200);
    const card = await room('S801');
    expect(card).toMatchObject({ status: 'in_use', maintenance: null });
    expect(card.guests).toHaveLength(1);
    expect((await history('S801')).slice(0, 3)).toEqual(['恢复', '换房（换入）', '维修']);
    // 钟房直接派的钟没有登记单（不走退房）：下钟以后房间转待清
    for (const s of card.guests[0]!.sessions) if (s.status === 'serving') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
    expect((await room('S801')).status).toBe('dirty');
  });

  await step('派对房的开单照旧拦维修（待确认 RF133）', async () => {
    expect((await act('P801', 'maintenance', { reason: '合成：音响坏了', expectedAt: soon() })).status).toBe(200);
    const g = await enter();
    const open = await api(ctx.app, ctx.clerk, 'POST', on('P801', 'usage'), { clientKey: randomUUID(), tagCode: g.tagCode, guests: 4, note: '' });
    expect([open.status, errCode(open)]).toEqual([409, 'ROOM_MAINTENANCE']);
    const old = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: spaceId.P801, tagCode: g.tagCode, guests: 4, note: '' });
    expect([old.status, errCode(old)]).toEqual([409, 'SPACE_MAINTENANCE']);
    expect((await act('P801', 'restore')).status).toBe(200);
  });
});

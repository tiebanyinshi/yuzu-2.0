// CRM 房态流程优化 P02–P04（店主 2026-12-08《CRM房态流程优化需求开发文档1》，docs/CRM_ROOM_FLOW.md）服务端：
// 需求 2 下钟后 N 分钟自动转待清（过夜除外、改分钟数只影响以后的）、需求 6 重房检查（在用的写冲突单号与时段、预约时段重叠拒绝）、
// 需求 9 点钟只派当班空闲的、需求 4 刷手牌的客人信息、需求 11 部门归属、需求 12「项目安排」一次出单（整批原子、失败写第几行）；
// 店主 2026-12-15 康美部用「项目安排」与平面图（第 55 节）：查手牌、钟房、平面图只给精简的，后台去掉那一项就拒绝。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { FloorMapData } from '../src/shared/floormap';
import type { RoomCenterBoard, RoomCheckoutPreview, RoomGuestLookup, RoomHistory } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { sweepAutoDirty } from '../src/server/modules/room-center-auto';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成SPA区,Sample SPA,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S401,SPA,2,合成SPA 双人间,,合成 S401,',
  'L3,S,S402,SPA,2,合成SPA 双人间二,,合成 S402,',
  'L3,S,S403,SPA,1,合成SPA 单人间,,合成 S403,',
  'L3,S,S404,SPA,,合成SPA 没填容量,,合成 S404,',
  'L3,A,A401,按摩,2,合成按摩双人间,,合成 A401,',
].join('\r\n');

const MIN = 60_000;
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const enter = async () => {
  tagNo += 1;
  const code = `F${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode: code };
};
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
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
const act = async (code: string, action: string, body: Record<string, unknown> = {}, clientKey = randomUUID()) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, action), { clientKey, expectedVersion: (await room(code)).version, ...body });
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
const release = async (code: string) => {
  for (const g of (await room(code)).guests) for (const s of g.sessions) if (s.status === 'serving') expect((await finish(s.id)).status).toBe(200);
  const p = (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
  expect((await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
  expect((await act(code, 'cleaned')).status).toBe(200);
};
const rules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomCenterRules;
};
const sweep = (at: Date) => sweepAutoDirty({ sql: ctx.sql, config: ctx.config }, at);
const lineCount = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines`)[0]!.n);
const regCount = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_registrations`)[0]!.n);

beforeAll(async () => {
  ctx = await setup();
  // 技师在这里上牌一次（按营业日记），后面的用例要空闲技师：切换点挪开，跑完整个文件也不跨营业日
  await pinBusinessDayAwayFromNow(ctx);
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  expect(item.status, JSON.stringify(item.body)).toBe(200);
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02', '03', '04', '05', '06']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 开房即上钟：到房核对先关掉（核对另见 room-center-v8237.test.ts）
  await rules({ tagCheck: false });
});
afterAll(async () => ctx.close());

test('需求 2 下钟后自动转待清', async ({ step }) => {
  await step('默认 20 分钟；看板写到点时刻；到点自动退房转待清，记房间事件与审计；改分钟数只影响以后的；过夜的不转；设 0 不自动', async () => {
    expect((await board()).autoDirtyMinutes).toBe(20);
    const [a, b] = [await enter(), await enter()];
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    expect((await register('S402', { tagCode: b.tagCode, technicianId: tech['02'], overnight: true })).status).toBe(200);
    expect((await room('S401')).autoDirtyAt).toBeNull();
    for (const code of ['S401', 'S402']) expect((await finish((await room(code)).guests[0]!.sessions[0]!.id)).status).toBe(200);
    const off = Date.now();
    const s401 = await room('S401');
    expect(s401.status).toBe('in_use');
    const due = new Date(s401.autoDirtyAt!).getTime();
    expect(Math.abs(due - (off + 20 * MIN))).toBeLessThan(MIN);
    // 过夜的客人不转待清
    expect((await room('S402')).autoDirtyAt).toBeNull();
    // 每分钟的任务记下到点时刻；没到点不动
    expect(await sweep(new Date())).toBe(0);
    const [st] = await ctx.sql<{ at: Date }[]>`SELECT auto_dirty_at AS at FROM space_room_states WHERE space_id = ${spaceId.S401!}`;
    expect(new Date(st!.at).getTime()).toBe(due);
    // 改成 5 分钟：已经在倒计时的这一间照原来的 20 分钟
    await rules({ autoDirtyMinutes: 5 });
    expect(new Date((await room('S401')).autoDirtyAt!).getTime()).toBe(due);
    expect(await sweep(new Date(off + 10 * MIN))).toBe(0);
    expect((await room('S401')).status).toBe('in_use');
    // 到点：把下钟与记下的倒计时一起往前挪 25 分钟（合成：等于 25 分钟前下的钟），这一刻跑任务就自动退房、转待清
    await ctx.sql`UPDATE technician_sessions SET started_at = started_at - interval '25 minutes', ended_at = ended_at - interval '25 minutes'
                  WHERE id = ${s401.guests[0]!.sessions[0]!.id}`;
    await ctx.sql`UPDATE space_room_states SET auto_dirty_from = auto_dirty_from - interval '25 minutes', auto_dirty_at = auto_dirty_at - interval '25 minutes'
                  WHERE space_id = ${spaceId.S401!}`;
    expect(await sweep(new Date())).toBe(1);
    expect((await room('S401')).status).toBe('dirty');
    // 过夜的那间一小时以后照旧在用
    expect(await sweep(new Date(Date.now() + 60 * MIN))).toBe(0);
    expect((await room('S402')).status).toBe('in_use');
    const h = (await api(ctx.app, ctx.clerk, 'GET', on('S401', 'history'))).body as RoomHistory;
    expect(h.rows[0]).toMatchObject({ kind: 'checkout' });
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'room_center_auto_checkout' AND target_id = ${spaceId.S401!}`;
    expect(Number(audit!.n)).toBe(1);
    // 之后下钟的房间按新的 5 分钟算
    const c = await enter();
    expect((await register('S403', { tagCode: c.tagCode, technicianId: tech['03'] })).status).toBe(200);
    expect((await finish((await room('S403')).guests[0]!.sessions[0]!.id)).status).toBe(200);
    expect(Math.abs(new Date((await room('S403')).autoDirtyAt!).getTime() - (Date.now() + 5 * MIN))).toBeLessThan(MIN);
    // 设 0：不自动，倒计时清掉
    await rules({ autoDirtyMinutes: 0 });
    expect((await room('S403')).autoDirtyAt).toBeNull();
    expect(await sweep(new Date(Date.now() + 60 * MIN))).toBe(0);
    expect((await room('S403')).status).toBe('in_use');
    await rules({ autoDirtyMinutes: 20 });
    expect((await act('S401', 'cleaned')).status).toBe(200);
    for (const code of ['S402', 'S403']) await release(code);
  });
  await step('倒计时期间又上了钟（同房加人、派了新钟）：取消，不自动退房', async () => {
    const [a, b] = [await enter(), await enter()];
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    expect((await finish((await room('S401')).guests[0]!.sessions[0]!.id)).status).toBe(200);
    expect((await room('S401')).autoDirtyAt).not.toBeNull();
    expect(await sweep(new Date())).toBe(0);
    expect((await register('S401', { tagCode: b.tagCode, technicianId: tech['02'], join: true })).status).toBe(200);
    expect((await room('S401')).autoDirtyAt).toBeNull();
    expect(await sweep(new Date(Date.now() + 60 * MIN))).toBe(0);
    expect((await room('S401')).guests).toHaveLength(2);
    await release('S401');
  });
});

test('需求 6 重房检查', async ({ step }) => {
  await step('有人在用：拒绝并写冲突的单号、客人、时段（details.conflicts）；同房加人照旧', async () => {
    const [a, b] = [await enter(), await enter()];
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const sessionNo = (await room('S401')).guests[0]!.sessions[0]!.sessionNo;
    const r = await register('S401', { tagCode: b.tagCode, technicianId: tech['02'] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ROOM_IN_USE');
    expect(r.body.error.message).toContain('这个时段已有有效订单');
    expect(r.body.error.message).toContain(sessionNo);
    expect(r.body.error.message).toContain(a.tagCode);
    expect(r.body.error.details.conflicts[0]).toMatchObject({ kind: 'guest', no: sessionNo, spaceId: spaceId.S401 });
    await release('S401');
  });
  await step('今天的预约：这一单的时段（现在起项目时长 × 钟数）和预约重叠的拒绝 ROOM_BOOKED，开单、换房、续钟都查；不重叠的照常', async () => {
    const today = (await board()).businessDate;
    const book = async (code: string, no: string, fromMin: number, toMin: number) => ctx.sql`
      INSERT INTO bookings (booking_no, kind, source, status, guest_name, guests, space_id, starts_at, ends_at, business_date, created_by, client_key, request_hash, confirmed_by, confirmed_at)
      VALUES (${no}, 'space', 'phone', 'confirmed', '电话客人', 2, ${spaceId[code]!}, now() + ${`${fromMin} minutes`}::interval, now() + ${`${toMin} minutes`}::interval, ${today},
              ${ctx.clerkId}, ${randomUUID()}, ${'a'.repeat(64)}, ${ctx.clerkId}, now())`;
    await book('S402', 'YY-SYN-1', 30, 180);
    await book('S404', 'YY-SYN-2', 120, 240);
    const [a, b] = [await enter(), await enter()];
    const lines = await lineCount();
    const r = await register('S402', { tagCode: a.tagCode, technicianId: tech['01'] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ROOM_BOOKED');
    expect(r.body.error.message).toContain('YY-SYN-1');
    expect(r.body.error.details.conflicts[0]).toMatchObject({ kind: 'booking', no: 'YY-SYN-1', guest: '电话客人' });
    expect(await lineCount()).toBe(lines);
    // 90 分钟的项目在 2 小时以后的预约之前做完：照常
    expect((await register('S404', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    // 续一钟（再 90 分钟）就和那张预约重叠
    const s = (await room('S404')).guests[0]!.sessions[0]!;
    const ext = await api(ctx.app, ctx.clerk, 'POST', on('S404', 'extend'), { clientKey: randomUUID(), sessionId: s.id, quantity: 1, expectedTotal: 19800 });
    expect(ext.status).toBe(409);
    expect(ext.body.error.code).toBe('ROOM_BOOKED');
    // 整间换到有预约的 S402：拒绝
    const mv = await act('S404', 'move', { toSpaceId: spaceId.S402 });
    expect(mv.status).toBe(409);
    expect(mv.body.error.code).toBe('ROOM_BOOKED');
    expect((await room('S404')).guests[0]!.tagCode).toBe(a.tagCode);
    expect((await register('S401', { tagCode: b.tagCode, technicianId: tech['02'] })).status).toBe(200);
    await ctx.sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancel_reason = '合成：收掉' WHERE booking_no IN ('YY-SYN-1', 'YY-SYN-2')`;
    for (const code of ['S401', 'S404']) await release(code);
  });
  await step('项目没写时长：按钟房规则的默认分钟数算这一单的时段（与派钟同一个），不按 60 分钟', async () => {
    const today = (await board()).businessDate;
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '推拿（不定时）', category: '推拿', technicianRequired: true, price: 9900 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const loose = made.body.items.find((i: { name: string }) => i.name === '推拿（不定时）').id as number;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { defaultMinutes: 90 })).status).toBe(200);
    await ctx.sql`
      INSERT INTO bookings (booking_no, kind, source, status, guest_name, guests, space_id, starts_at, ends_at, business_date, created_by, client_key, request_hash, confirmed_by, confirmed_at)
      VALUES ('YY-SYN-3', 'space', 'phone', 'confirmed', '电话客人', 1, ${spaceId.S402!}, now() + interval '75 minutes', now() + interval '180 minutes', ${today},
              ${ctx.clerkId}, ${randomUUID()}, ${'a'.repeat(64)}, ${ctx.clerkId}, now())`;
    try {
      const a = await enter();
      // 一个钟 90 分钟：75 分钟以后的预约在这一钟里面
      const r = await register('S402', { tagCode: a.tagCode, itemId: loose, technicianId: tech['01'], expectedTotal: 9900 });
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.error.code).toBe('ROOM_BOOKED');
      // 默认改回 60 分钟：做得完，照常
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { defaultMinutes: 60 })).status).toBe(200);
      expect((await register('S402', { tagCode: a.tagCode, itemId: loose, technicianId: tech['01'], expectedTotal: 9900 })).status).toBe(200);
    } finally {
      if ((await room('S402')).status === 'in_use') await release('S402');
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { defaultMinutes: 60 });
      await ctx.sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancel_reason = '合成：收掉' WHERE booking_no = 'YY-SYN-3'`;
    }
  });
});

describe('需求 9 点钟只派当班、空闲的技师', () => {
  it('在钟上的点钟拒绝 TECHNICIAN_NOT_IDLE，整笔不做；后台关了「只派空闲的」照旧可以等钟', async () => {
    const [a, b] = [await enter(), await enter()];
    expect((await board()).designatedIdleOnly).toBe(false);
    await rules({ designatedIdleOnly: true });
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const lines = await lineCount();
    const r = await register('S403', { tagCode: b.tagCode, technicianId: tech['01'] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('TECHNICIAN_NOT_IDLE');
    expect(r.body.error.message).toContain('在钟上');
    expect(await lineCount()).toBe(lines);
    expect((await room('S403')).status).toBe('free');
    await rules({ designatedIdleOnly: false });
    expect((await register('S403', { tagCode: b.tagCode, technicianId: tech['01'] })).status).toBe(200);
    // 等钟的那一钟取消派钟，两间都收掉
    const waiting = (await room('S403')).guests[0]!.sessions[0]!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${waiting.id}/void`, { reason: '合成：收掉' })).status).toBe(200);
    for (const code of ['S401', 'S403']) await release(code);
  });
});

describe('需求 4 刷手牌的客人信息', () => {
  it('性别、两类消费（没有写 0）、前台备注原样；挂了项目以后按摩项目有金额与件数', async () => {
    const a = await enter();
    const look = async () => ((await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/guest?tag=${a.tagCode}`)).body as RoomGuestLookup).profile;
    expect(await look()).toMatchObject({ gender: '女', phone: null, dining: { amount: 0, count: 0, lastAt: null }, massage: { amount: 0, count: 0 }, remark: '' });
    const note = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.visitId}/remarks`, { clientKey: randomUUID(), scope: 'single', tag: '偏好', note: '靠窗，怕冷' });
    expect(note.status, JSON.stringify(note.body)).toBe(200);
    expect((await look()).remark).toBe('【偏好】靠窗，怕冷');
    expect((await register('S404', { tagCode: a.tagCode, technicianId: tech['03'] })).status).toBe(200);
    const p = await look();
    expect(p.massage).toMatchObject({ amount: 19800, count: 1 });
    expect(p.massage.lastAt).not.toBeNull();
    expect(p.dining.amount).toBe(0);
    await release('S404');
  });
});

describe('需求 11 按部门划分', () => {
  it('默认都是康美部；后台把业态列进休闲娱乐以后那几间归休闲娱乐', async () => {
    expect((await board()).rooms.filter((r) => r.spaceId !== null).every((r) => r.department === 'kangmei')).toBe(true);
    const cur = await rules({ leisure: { categoryIds: [], businessTypes: ['电竞房', '按摩'], rev: 2 } });
    expect(cur.leisure.businessTypes).toEqual(['电竞房', '按摩']);
    expect((await room('A401')).department).toBe('leisure');
    expect((await room('S401')).department).toBe('kangmei');
    await rules({ leisure: { categoryIds: [], businessTypes: ['派对房', '宠物轰趴房', '电竞房'], rev: 2 } });
    expect((await room('A401')).department).toBe('kangmei');
  });
});

describe('需求 12「项目安排」一次出单', () => {
  const row = (tagCode: string, code: string, technicianId: number, callType = 'designated') => ({
    tagCode,
    spaceId: spaceId[code],
    itemId: foot,
    tier: 'standard',
    technicianId,
    callType,
    expectedTotal: 19800,
  });
  const batch = (rows: unknown[], clientKey = randomUUID(), cookie = ctx.clerk, sellerNo = 'clerk') =>
    api(ctx.app, cookie, 'POST', '/api/room-center/arrange-batch', { clientKey, sellerNo, start: 'now', rows });
  const idleQueue = async (except: number[]) =>
    ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard).technicians
      .filter((t) => t.state === 'on' && !t.busy && !t.suspendedAt && !except.includes(t.id))
      .sort((x, y) => x.position! - y.position!);

  test('同房加人、点钟优先与候排', async ({ step }) => {
    await step('两位进同一间双人间（第二位按同房加人）、一位进单人间按轮钟：一次出三单，房态、钟单、账单与单独登记一样；原样重提不重复', async () => {
      const [a, b, c] = [await enter(), await enter(), await enter()];
      const rotation = (await idleQueue([tech['01']!, tech['02']!]))[0]!;
      const key = randomUUID();
      const rows = [row(a.tagCode, 'S401', tech['01']!), row(b.tagCode, 'S401', tech['02']!), row(c.tagCode, 'S403', rotation.id, 'rotation')];
      const r = await batch(rows, key);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const s401 = await room('S401');
      expect(s401.guests.map((g) => g.tagCode).sort()).toEqual([a.tagCode, b.tagCode].sort());
      expect(s401.guests.flatMap((g) => g.sessions.map((s) => s.status))).toEqual(['serving', 'serving']);
      const s403 = await room('S403');
      expect(s403.guests[0]!.sessions[0]).toMatchObject({ techNo: rotation.techNo, status: 'serving' });
      for (const g of [a, b, c]) {
        const v = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${g.visitId}`)).body as { bill: { amountCents: number } };
        expect(v.bill.amountCents).toBe(19800);
      }
      const h = (await api(ctx.app, ctx.clerk, 'GET', on('S401', 'history'))).body as RoomHistory;
      expect(h.rows.filter((x) => x.kind === 'register' && (x.text.includes(a.tagCode) || x.text.includes(b.tagCode)))).toHaveLength(2);
      const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'room_center_batch_register'`;
      expect(Number(audit!.n)).toBe(1);
      // 原样重提（超时以后）：返回第一次的结果，不再出单
      const lines = await lineCount();
      const again = await batch(rows, key);
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect(await lineCount()).toBe(lines);
      // 同一个编号换了内容：拒绝
      const changed = await batch([row(a.tagCode, 'S402', tech['01']!)], key);
      expect(changed.status).toBe(409);
      for (const code of ['S401', 'S403']) await release(code);
    });
    await step('同一间房：轮钟的行写在点钟的前面——点钟的先派、先进房，轮钟的那位按同房加人，照样出单；开单员没填记登录账号', async () => {
      const [a, b] = [await enter(), await enter()];
      const rotation = (await idleQueue([tech['01']!]))[0]!;
      // 开单员选填（店主 2026-12-14）：这一批没填，每一单都记这次登录的系统账号（店主登录出的单）
      const r = await batch([row(a.tagCode, 'S401', rotation.id, 'rotation'), row(b.tagCode, 'S401', tech['01']!)], randomUUID(), ctx.owner, '');
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const s401 = await room('S401');
      expect(s401.guests.map((g) => g.tagCode).sort()).toEqual([a.tagCode, b.tagCode].sort());
      expect(s401.guests.find((g) => g.tagCode === a.tagCode)!.sessions[0]!.techNo).toBe(rotation.techNo);
      expect(s401.guests.find((g) => g.tagCode === b.tagCode)!.sessions[0]!.techNo).toBe('01');
      expect(s401.guests.map((g) => [g.sellerNo, g.sellerName])).toEqual([
        ['owner', '测试店主'],
        ['owner', '测试店主'],
      ]);
      await release('S401');
    });
    await step('店主 2026-12-14：每一位能填自己的开单员——填了的记它，没填的照这一批最下面的；审计每一行写自己的；填错的拦下写第几位，一单都不出', async () => {
      const [a, b, c] = [await enter(), await enter(), await enter()];
      const lines = await lineCount();
      // 第 2 位填了查不到的工号：整批不出，错误写第 2 位
      const bad = await batch([row(a.tagCode, 'S401', tech['01']!), { ...row(b.tagCode, 'S401', tech['02']!), sellerNo: 'nobody' }]);
      expect(bad.status).toBe(422);
      expect(bad.body.error).toMatchObject({ code: 'SELLER_NOT_FOUND', details: { row: 2 } });
      expect(bad.body.error.message).toMatch(/^第 2 位：/);
      expect(await lineCount()).toBe(lines);
      // 最下面填 clerk；第 2 位填自己的（大小写、空格照单间登记的口径），第 3 位空着的照最下面的
      const key = randomUUID();
      const rows = [row(a.tagCode, 'S401', tech['01']!), { ...row(b.tagCode, 'S401', tech['02']!), sellerNo: ' OWNER ' }, { ...row(c.tagCode, 'S403', tech['03']!), sellerNo: '' }];
      const r = await batch(rows, key);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const s401 = await room('S401');
      expect(s401.guests.find((g) => g.tagCode === a.tagCode)).toMatchObject({ sellerNo: 'clerk', sellerName: '测试店员' });
      expect(s401.guests.find((g) => g.tagCode === b.tagCode)).toMatchObject({ sellerNo: 'owner', sellerName: '测试店主' });
      expect((await room('S403')).guests[0]).toMatchObject({ tagCode: c.tagCode, sellerNo: 'clerk' });
      const [audit] = await ctx.sql<{ detail: { seller: string; rows: { seller: string }[] } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_center_batch_register' ORDER BY id DESC LIMIT 1`;
      expect(audit!.detail.rows.map((x) => x.seller)).toEqual(['clerk 测试店员', 'owner 测试店主', 'clerk 测试店员']);
      expect(audit!.detail.seller).toBe('clerk 测试店员、owner 测试店主');
      // 原样重提：同一个结果，不再出单；只改了某一位的开单员算换了内容，拒绝
      const after = await lineCount();
      expect((await batch(rows, key)).status).toBe(200);
      expect(await lineCount()).toBe(after);
      expect((await batch([rows[0]!, { ...rows[1]!, sellerNo: 'clerk' }, rows[2]!], key)).status).toBe(409);
      for (const code of ['S401', 'S403']) await release(code);
    });
    await step('店主 2026-12-10 先轮排：没人空的那一位先开房候排（待排钟、不挂账、不派钟），钟房补排以后挂账派钟；候排的不能带技师', async () => {
      const [a, b] = [await enter(), await enter()];
      const lines = await lineCount();
      const wait = { tagCode: b.tagCode, spaceId: spaceId.S403, itemId: foot, tier: 'standard', callType: 'rotation', awaitTech: true, expectedTotal: 19800 };
      expect((await batch([{ ...wait, technicianId: tech['02'] }])).status).toBe(400);
      expect((await batch([{ ...wait, callType: 'designated' }])).status).toBe(400);
      // 候排的行写在前面：点钟的照样先派
      const r = await batch([wait, row(a.tagCode, 'S401', tech['01']!)]);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const s403 = await room('S403');
      expect(s403).toMatchObject({ status: 'in_use', phase: 'await', techText: '待排钟' });
      expect(s403.guests[0]).toMatchObject({ tagCode: b.tagCode, sessions: [], pending: { itemId: foot, quantity: 1 } });
      expect((await room('S401')).guests[0]!.sessions[0]).toMatchObject({ techNo: '01', status: 'serving' });
      const bill = async (visitId: number) => ((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body as { bill: { amountCents: number } }).bill.amountCents;
      expect([await bill(a.visitId), await bill(b.visitId)]).toEqual([19800, 0]);
      expect(await lineCount()).toBe(lines + 1);
      const [audit] = await ctx.sql<{ detail: { rows: Record<string, unknown>[] } }[]>`SELECT detail FROM audit_logs WHERE action = 'room_center_batch_register' ORDER BY id DESC LIMIT 1`;
      expect(audit!.detail.rows.some((x) => x.awaitTech === true && x.tag === b.tagCode)).toBe(true);
      // 钟房补排技师：挂账、派钟，卡片上写技师
      const assign = await api<RoomCenterBoard>(ctx.app, ctx.clerk, 'POST', on('S403', 'assign'), {
        clientKey: randomUUID(),
        registrationId: s403.guests[0]!.registrationId,
        technicianId: tech['02'],
        callType: 'designated',
        expectedTotal: 19800,
      });
      expect(assign.status, JSON.stringify(assign.body)).toBe(200);
      expect((await room('S403')).guests[0]!.sessions[0]).toMatchObject({ techNo: '02' });
      expect(await bill(b.visitId)).toBe(19800);
      for (const code of ['S401', 'S403']) await release(code);
    });
  });

  test('整批校验、自动排房和重复手牌', async ({ step }) => {
    await step('任何一行不过整批不出：第 3 行超了核定人数 →「第 3 位：」、details.row = 3，前两行也没出', async () => {
      const [a, b, c] = [await enter(), await enter(), await enter()];
      const [lines, regs] = [await lineCount(), await regCount()];
      const r = await batch([row(a.tagCode, 'S403', tech['01']!), row(b.tagCode, 'S401', tech['02']!), row(c.tagCode, 'S403', tech['03']!)]);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('ROOM_FULL');
      expect(r.body.error.message.startsWith('第 3 位：')).toBe(true);
      expect(r.body.error.details.row).toBe(3);
      expect([await lineCount(), await regCount()]).toEqual([lines, regs]);
      expect((await room('S403')).status).toBe('free');
      expect((await room('S401')).status).toBe('free');
      // 技师没被派出去：01 号照样空闲
      expect((await idleQueue([])).some((t) => t.id === tech['01'])).toBe(true);
    });

    // 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）：有人在用、还没满的多人间能接着安排，页面上确认过的行带 join
    await step('有人在用的双人间：没确认同房加人的拒绝（ROOM_IN_USE）；带 join 的按同房加人出单；满了再带 join 也拒绝（ROOM_FULL）', async () => {
      const [a, b, c] = [await enter(), await enter(), await enter()];
      expect((await register('S402', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
      const plain = await batch([row(b.tagCode, 'S402', tech['02']!)]);
      expect(plain.status).toBe(409);
      expect(plain.body.error.code).toBe('ROOM_IN_USE');
      expect(plain.body.error.details.row).toBe(1);
      const joined = await batch([{ ...row(b.tagCode, 'S402', tech['02']!), join: true }]);
      expect(joined.status, JSON.stringify(joined.body)).toBe(200);
      const s402 = await room('S402');
      expect(s402.guests.map((g) => g.tagCode).sort()).toEqual([a.tagCode, b.tagCode].sort());
      const h = (await api(ctx.app, ctx.clerk, 'GET', on('S402', 'history'))).body as RoomHistory;
      expect(h.rows.some((x) => x.kind === 'register' && x.text.includes(`手牌 ${b.tagCode}（同房加人）`))).toBe(true);
      const full = await batch([{ ...row(c.tagCode, 'S402', tech['03']!), join: true }]);
      expect(full.status).toBe(409);
      expect(full.body.error.code).toBe('ROOM_FULL');
      await release('S402');
    });

    // 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 43 节）：「自动排房」排的那几位带 autoRoom，房间历史、排房记录里写「自动排房」；手选的不写
    await step('自动排房排的行带 autoRoom：房间历史写「自动排房」，同一批手选的不写', async () => {
      const [a, b] = [await enter(), await enter()];
      const r = await batch([{ ...row(a.tagCode, 'S401', tech['01']!), autoRoom: true }, row(b.tagCode, 'S401', tech['02']!)]);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const h = (await api(ctx.app, ctx.clerk, 'GET', on('S401', 'history'))).body as RoomHistory;
      const reg = (tag: string) => h.rows.find((x) => x.kind === 'register' && x.text.includes(`手牌 ${tag}`))!.text;
      expect(reg(a.tagCode)).toContain('自动排房');
      expect(reg(b.tagCode)).not.toContain('自动排房');
      await release('S401');
    });
    await step('同一张手牌两行、没在店的手牌、点钟的技师不空闲、一行都没有、超过上限：都拦下，写第几行', async () => {
      const [a, b] = [await enter(), await enter()];
      const dup = await batch([row(a.tagCode, 'S401', tech['01']!), row(a.tagCode, 'S403', tech['02']!)]);
      expect(dup.status).toBe(400);
      expect(dup.body.error.message).toContain('第 2 位：');
      expect(dup.body.error.message).toContain('和第 1 位重复');
      const gone = await batch([row('F059', 'S401', tech['01']!)]);
      expect(gone.status).toBe(409);
      expect(gone.body.error.code).toBe('TAG_NOT_IN_STORE');
      expect(gone.body.error.message.startsWith('第 1 位：')).toBe(true);
      await rules({ designatedIdleOnly: true });
      const busy = await batch([row(a.tagCode, 'S401', tech['01']!), row(b.tagCode, 'S403', tech['01']!)]);
      expect(busy.status).toBe(409);
      expect(busy.body.error.code).toBe('TECHNICIAN_NOT_IDLE');
      expect(busy.body.error.details.row).toBe(2);
      await rules({ designatedIdleOnly: false });
      expect((await room('S401')).status).toBe('free');
      expect((await batch([])).status).toBe(400);
      const many = Array.from({ length: 13 }, (_, i) => row(`F0${40 + i}`, 'S404', tech['01']!));
      expect((await batch(many)).status).toBe(400);
    });
  });
});

describe('康美部用「项目安排」与平面图（店主 2026-12-15，docs/CRM_ROOM_FLOW.md 第 55 节，RF85–RF89）', () => {
  it('康美部员工：查手牌、钟房、平面图只给精简的；能一次出单（挂账、派钟照常）；康美养生房内看明细；后台撤权以后拒绝', async () => {
    const username = 'km_arrange';
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: '合成康美部员工', position: 'kangmei.staff', password: PASSWORD });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
    const km = await login(ctx.app, username);
    const g = await enter();

    // 查手牌：姓名、性别、登记在哪间；账单金额、消费、电话、备注不给
    const gl = await api(ctx.app, km, 'GET', `/api/room-center/guest?tag=${g.tagCode}`);
    expect(gl.status, JSON.stringify(gl.body)).toBe(200);
    expect(gl.body).toMatchObject({ visitId: g.visitId, tagCode: g.tagCode, zone: 'female', registeredIn: null, billAmount: 0, memberGradeLabel: null });
    expect((gl.body as RoomGuestLookup).profile).toMatchObject({ gender: '女', phone: null, remark: '', dining: { amount: 0, count: 0 }, massage: { amount: 0, count: 0 } });
    // 钟房看得见技师与状态、排位，看不见钟单、待派与叫号
    const ck = await api(ctx.app, km, 'GET', '/api/clockroom');
    expect(ck.status, JSON.stringify(ck.body)).toBe(200);
    const kmClock = ck.body as ClockroomBoard;
    const full = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as ClockroomBoard;
    expect(kmClock.technicians.map((t) => [t.id, t.state, t.position])).toEqual(full.technicians.map((t) => [t.id, t.state, t.position]));
    expect([kmClock.sessions, kmClock.pending, kmClock.calls, kmClock.announcer]).toEqual([[], [], [], null]);
    expect(kmClock.technicians.every((t) => t.note === '')).toBe(true);

    // 一次出单：挂账、派钟与钟房出的一样；房内明细单独授权，历史和结账仍受限
    const idle = full.technicians.filter((t) => t.state === 'on' && !t.busy && !t.suspendedAt).sort((x, y) => x.position! - y.position!)[0]!;
    const before = await lineCount();
    const r = await api(ctx.app, km, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      sellerNo: '',
      start: 'now',
      rows: [{ tagCode: g.tagCode, spaceId: spaceId.S403, itemId: foot, tier: 'standard', technicianId: idle.id, callType: 'designated', expectedTotal: 19800 }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as RoomCenterBoard).statusOnly).toBe(true);
    expect(await lineCount()).toBe(before + 1);
    const s403 = await room('S403');
    expect(s403.guests[0]).toMatchObject({ tagCode: g.tagCode, sellerName: '合成康美部员工' });
    expect(s403.guests[0]!.sessions[0]).toMatchObject({ techNo: idle.techNo, status: 'serving' });
    // 康美养生照旧（FT-13）：房间历史照旧拒绝；退房预览 12-16 起给精简的（第 60 节，tests/kangmei-room-dispatch.test.ts），没有账与技师
    expect((await api(ctx.app, km, 'GET', on('S403', 'history'))).status).toBe(403);
    const kmPreview = (await api(ctx.app, km, 'GET', on('S403', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect(kmPreview).toMatchObject({ statusOnly: true, unpaidTotal: 0 });
    expect(kmPreview.guests[0]!.running).toEqual([expect.objectContaining({ techNo: '', techName: '', status: 'serving' })]);
    // 店主 2026-12-16（第 58 节）：康美养生里就地开这一单，页面照项目安排一位出（上面那一笔）。开单员按工号查名字也给；
    // 钟房那一条单间登记（能补记开始时间、轮钟改派、VIP 队列）照旧拒绝
    expect((await api(ctx.app, km, 'GET', `/api/room-center/seller?no=${username.toUpperCase()}`)).body).toEqual({ no: username, name: '合成康美部员工' });
    expect((await api(ctx.app, km, 'POST', on('S401', 'register'), { clientKey: randomUUID() })).status).toBe(403);

    // 店主 2026-12-18 照默认定（RF116，照换房的写法改）：康美部就地开房、同房加人被拦时照样拦，说法里没有房里客人的钟单号与技师、
    // 预约的单号与客人和时段、维修原因，也不带 details.conflicts（只剩第几位）；钟房的照旧全写
    const message = (r: { body: unknown }) => (r.body as { error: { message: string } }).error.message;
    const errDetails = (r: { body: unknown }) => (r.body as { error: { details?: Record<string, unknown> } }).error.details;
    const one = (cookie: string, tagCode: string, code: string, extra: Record<string, unknown> = {}) =>
      api(ctx.app, cookie, 'POST', '/api/room-center/arrange-batch', {
        clientKey: randomUUID(),
        sellerNo: '',
        start: 'now',
        rows: [{ tagCode, spaceId: spaceId[code], itemId: foot, tier: 'standard', technicianId: idle.id, callType: 'designated', expectedTotal: 19800, ...extra }],
      });
    const k = await enter();
    const sessionNo = (await room('S403')).guests[0]!.sessions[0]!.sessionNo;
    const inUse = await one(km, k.tagCode, 'S403');
    expect([inUse.status, inUse.body.error.code]).toEqual([409, 'ROOM_IN_USE']);
    expect(message(inUse)).toMatch(/^第 1 位：.*S403.*现在有客人/);
    for (const hidden of [sessionNo, idle.techNo, idle.name, g.tagCode]) expect(message(inUse)).not.toContain(hidden);
    expect(errDetails(inUse)).toEqual({ row: 1 });
    const clerkInUse = await one(ctx.clerk, k.tagCode, 'S403');
    expect([clerkInUse.status, clerkInUse.body.error.code]).toEqual([409, 'ROOM_IN_USE']);
    expect(message(clerkInUse)).toContain(sessionNo);
    expect(errDetails(clerkInUse)!.conflicts).toBeTruthy();

    const today = (await board()).businessDate;
    await ctx.sql`
      INSERT INTO bookings (booking_no, kind, source, status, guest_name, guests, space_id, starts_at, ends_at, business_date, created_by, client_key, request_hash, confirmed_by, confirmed_at)
      VALUES ('YY-SYN-KM', 'space', 'phone', 'confirmed', '电话合成客人', 2, ${spaceId.S401!}, now() + interval '30 minutes', now() + interval '180 minutes', ${today},
              ${ctx.clerkId}, ${randomUUID()}, ${'a'.repeat(64)}, ${ctx.clerkId}, now())`;
    try {
      const booked = await one(km, k.tagCode, 'S401');
      expect([booked.status, booked.body.error.code]).toEqual([409, 'ROOM_BOOKED']);
      expect(message(booked)).toMatch(/^第 1 位：.*S401.*这个时段已有预约/);
      for (const hidden of ['YY-SYN-KM', '电话合成客人']) expect(message(booked)).not.toContain(hidden);
      expect(errDetails(booked)).toEqual({ row: 1 });
      const clerkBooked = await one(ctx.clerk, k.tagCode, 'S401');
      expect(message(clerkBooked)).toContain('YY-SYN-KM');
    } finally {
      await ctx.sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancel_reason = '合成：收掉' WHERE booking_no = 'YY-SYN-KM'`;
    }

    const soon = new Date(Date.now() + 3 * 3600_000).toISOString();
    const broken = await api(ctx.app, ctx.owner, 'POST', on('S402', 'maintenance'), {
      clientKey: randomUUID(),
      expectedVersion: (await room('S402')).version,
      reason: '合成：空调漏水',
      expectedAt: soon,
    });
    expect(broken.status, JSON.stringify(broken.body)).toBe(200);
    try {
      // 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 70 节）：维修的房间只是不参与自动派房（手动指定照常派，见 tests/room-block.test.ts），被拦的是自动排的那一行
      const fixing = await one(km, k.tagCode, 'S402', { autoRoom: true });
      expect([fixing.status, fixing.body.error.code]).toEqual([409, 'ROOM_MAINTENANCE']);
      expect(message(fixing)).toMatch(/^第 1 位：.*S402.*在维修/);
      expect(message(fixing)).not.toContain('空调漏水');
      expect(message(await one(ctx.clerk, k.tagCode, 'S402', { autoRoom: true }))).toContain('空调漏水');
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', on('S402', 'restore'), { clientKey: randomUUID(), expectedVersion: (await room('S402')).version })).status).toBe(200);
    }
    // 占用（第 70 节）：手动、自动都拦，康美部的说法里没有占用原因
    const held = await api(ctx.app, ctx.owner, 'POST', on('S402', 'block'), { clientKey: randomUUID(), expectedVersion: (await room('S402')).version, reason: '合成：留给老板的朋友' });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    try {
      const blocked = await one(km, k.tagCode, 'S402');
      expect([blocked.status, blocked.body.error.code]).toEqual([409, 'ROOM_BLOCKED']);
      expect(message(blocked)).toMatch(/^第 1 位：.*S402.*占用中/);
      expect(message(blocked)).not.toContain('老板的朋友');
      expect(message(await one(ctx.clerk, k.tagCode, 'S402'))).toContain('老板的朋友');
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', on('S402', 'unblock'), { clientKey: randomUUID(), expectedVersion: (await room('S402')).version })).status).toBe(200);
    }
    expect(await lineCount()).toBe(before + 1);

    // 平面图：能看，钟单只剩手牌与状态；钟房的岗位照旧看全
    const fm = await api(ctx.app, km, 'GET', '/api/floormap');
    expect(fm.status, JSON.stringify(fm.body)).toBe(200);
    const map = fm.body as FloorMapData;
    expect(map.statusOnly).toBe(true);
    const mine = map.sessions.find((x) => x.spaceId === spaceId.S403)!;
    expect(mine).toMatchObject({ tagCode: g.tagCode, status: 'serving', techNo: '', techName: '', itemName: '', startedAt: null, plannedEnd: null });
    expect(JSON.stringify(map.sessions)).not.toContain('足疗');
    expect((await api(ctx.app, km, 'GET', '/api/floorplans/active')).status).toBe(200);
    const clerkMap = (await api(ctx.app, ctx.clerk, 'GET', '/api/floormap')).body as FloorMapData;
    expect(clerkMap.statusOnly).toBeUndefined();
    expect(clerkMap.sessions.find((x) => x.spaceId === spaceId.S403)).toMatchObject({ techNo: idle.techNo, itemName: '足疗' });

    // 后台给这位去掉「项目安排」「看平面图」（个人微调；下一次请求就生效）：查手牌、钟房、出单、平面图都拒绝
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.arrange', 'room.map'] })} WHERE username = ${username}`;
    const h = await enter();
    expect((await api(ctx.app, km, 'GET', `/api/room-center/guest?tag=${h.tagCode}`)).status).toBe(403);
    // 加项目、换技师仍需精简技师列表。再撤掉房内操作才不可读取。
    const minimal = await api(ctx.app, km, 'GET', '/api/clockroom');
    expect(minimal.status).toBe(200);
    expect(minimal.body.sessions).toEqual([]);
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.arrange', 'room.map', 'room.session'] })} WHERE username = ${username}`;
    expect((await api(ctx.app, km, 'GET', '/api/clockroom')).status).toBe(403);
    expect((await api(ctx.app, km, 'GET', `/api/room-center/seller?no=${username}`)).status).toBe(403);
    expect((await api(ctx.app, km, 'GET', '/api/floormap')).status).toBe(403);
    expect((await api(ctx.app, km, 'GET', '/api/floorplans/active')).status).toBe(403);
    const denied = await api(ctx.app, km, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      sellerNo: '',
      start: 'now',
      rows: [{ tagCode: h.tagCode, spaceId: spaceId.S401, itemId: foot, tier: 'standard', technicianId: idle.id, callType: 'rotation', expectedTotal: 19800 }],
    });
    expect(denied.status).toBe(403);
    expect(await lineCount()).toBe(before + 1);
    await release('S403');
  });
});

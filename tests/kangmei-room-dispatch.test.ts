// 店主 2026-12-16「康美部的员工也需要开启退房、换房等操作权限」（docs/CRM_ROOM_FLOW.md 第 60 节，PENDING_DECISIONS RF111 起）
// 与同日「关于房间的行为都要拥有这些操作权限」（第 61 节，RF117 起）的服务端用例。
// 康美部员工没有「钟房派钟」，靠新权限「房间调度」（room.dispatch）在康美养生退房、换房、撤房、并房、改房态；RF125 允许查看房内明细，退房预览仍按 FT-13 限制：
//   · 退房预览：只有房费与还有几个项目没做完；客人的账、技师、项目、按摩合计与过夜标准都不给；
//   · 退房：不核对账单合计，账没结的记成客人带手牌在店（登记单上记的没结金额是真的账）；房费照看过的金额记进手牌；免房费拒绝（前厅在收银台办）；
//     项目没做完拒绝，报错里不写技师；
//   · 换房：整间、只换一位照常；房内项目操作单独授权；
//   · 撤房：限时内整间撤掉、项目作废不收费；有钟下过的拒绝，说法里不写技师与钟单号；并房、拆并照常；
//   · 改房态：标待清、清洁完成、查房完成、维修、恢复，设清房员并指派；
//   · 结果待确认：调度、改房态两类都能查回自己那一笔；
//   · 后台给这位去掉「房间调度」以后退房、预览、换房、撤房、并房、改房态、派清房员、查回都拒绝；钟房岗位的预览照旧看全。
// 全部是合成数据。

import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let massage = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;
let km = '';
const USERNAME = 'km_dispatch';

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F711,足浴,2,合成足浴甲,,合成 F711,',
  'L3,F,F712,足浴,2,合成足浴乙,,合成 F712,',
  'L3,S,S711,SPA,2,合成SPA 甲,,合成 S711,',
  'L3,S,S712,SPA,2,合成SPA 乙,,合成 S712,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const enter = async () => {
  tagNo += 1;
  const tagCode = `K${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode };
};
const register = (code: string, tagCode: string, technicianId: number, join = false) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId: massage,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 98000,
    tagCode,
    technicianId,
    ...(join ? { join: true } : {}),
  });
/** 康美部员工自己看板上的这间房 */
const kmRoom = async (code: string) => ((await api(ctx.app, km, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.code === code)!;
/** 康美部员工做的房间动作：版本号取自己看板上的（页面就是这样带的；只看房态的卡片以前版本号是 0，页面退房、换房一律「状态刚刚变了」） */
const kmAct = async (code: string, action: string, body: Record<string, unknown> = {}, clientKey = randomUUID()) =>
  api(ctx.app, km, 'POST', on(code, action), { clientKey, expectedVersion: (await kmRoom(code)).version, ...body });
const finishAll = async (code: string) => {
  for (const g of (await room(code)).guests)
    for (const s of g.sessions) if (s.status !== 'done') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
};
const rules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 钟房的人清洁完成（默认还有查房一步：待查的再查房完成），房间回到空闲 */
const clean = async (code: string) => {
  for (const [from, action] of [
    ['dirty', 'cleaned'],
    ['inspect', 'inspected'],
  ] as const) {
    const r = await room(code);
    if (r.status === from) expect((await api(ctx.app, ctx.clerk, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: r.version })).status).toBe(200);
  }
  expect((await room(code)).status).toBe('free');
};
const feeLines = async (visitId: number) =>
  ctx.sql<{ amount: number }[]>`SELECT amount FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId} AND l.status = 'active' AND l.name LIKE '%房费%'`;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成全身康疗', category: '康疗', durationMinutes: 90, technicianRequired: true, price: 98000 });
  massage = item.body.items.find((i: { name: string }) => i.name === '合成全身康疗').id;
  for (const no of ['01', '02', '03']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `合成技师${no}`, gender: 'female', grade: 'professional' });
    tech[no] = r.body.technicians.find((x: { techNo: string }) => x.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  await rules({ tagCheck: false });
  // 在用的价目表「房间价格」：足浴房 399 元含 2 小时（F711、F712 按它）；SPA 房没有价，退房不记房费
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
    VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${ctx.sql.array(['F711'])}, 1)`;
  // 新建的康美部员工：岗位模板默认有「房间调度」（迁移 762 的建议权限）
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: USERNAME, displayName: '合成康美部员工', position: 'kangmei.staff', password: PASSWORD });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${USERNAME}`;
  km = await login(ctx.app, USERNAME);
});
afterAll(async () => ctx.close());

describe('康美部在康美养生退房、换房（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 60 节）', () => {
  it('康美员工开房后可操作六项，原价加钟、时限、错房、重复提交、退项目和补单分别核对', async () => {
    const a = await enter();
    await rules({ swapTechMinutes: 15, tagCheck: false });
    expect((await register('S711', a.tagCode, tech['01']!)).status).toBe(200);
    const details = async () => (await kmRoom('S711')).guests.find((g) => g.visitId === a.visitId)!;
    // 模拟升级前已在用的账号，迁移后同一个会话重取权限，不靠重建账号。
    await ctx.sql`DELETE FROM position_suggestions WHERE permission='room.session' AND position_key='kangmei.staff'`;
    expect((await details()).sessions).toEqual([]);
    await ctx.sql.unsafe(await readFile(new URL('../src/server/migrations/1019_kangmei_room_sessions.sql', import.meta.url), 'utf8'));
    const orig = (await details()).sessions[0]!;
    expect(orig).toMatchObject({ status: 'serving', techNo: '01', itemId: massage, unitPrice: 98000, amount: 98000 });
    const post = (id: number, action: string, body: Record<string, unknown> = {}, room = 'S711') => api(ctx.app, km, 'POST', on(room, `sessions/${id}/${action}`), body);
    expect(code(await post(orig.id, 'finish', {}, 'S712'))).toBe('SESSION_NOT_IN_ROOM');
    expect((await api(ctx.app, km, 'POST', `/api/clockroom/sessions/${orig.id}/void`, { reason: '权限测试' })).status).toBe(403);
    // 2026-12-19 迁移 1033：康美部凭 room.session 可在房态补单（空请求体应进入参数校验 400 而非 403）
    expect((await kmAct('S711', 'backfill')).status).toBe(400);
    const extend = { sessionId: orig.id, quantity: 1, expectedTotal: 98000 };
    const key = randomUUID();
    for (let i = 0; i < 2; i++) {
      const add = await kmAct('S711', 'extend', extend, key);
      expect(add.status, JSON.stringify(add.body.error)).toBe(200);
    }
    expect((await details()).sessions[0]).toMatchObject({ clocks: 2, amount: 196000 });
    const swap = { sessionId: orig.id, technicianId: tech['02'], callType: 'designated', reason: '顾客要求' };
    await rules({ swapTechMinutes: 0 });
    expect(code(await kmAct('S711', 'swap-tech', swap))).toBe('SWAP_OFF');
    await rules({ swapTechMinutes: 15 });
    await ctx.sql`UPDATE technician_sessions SET started_at=now()-interval '16 minutes' WHERE id=${orig.id}`;
    const late = await kmAct('S711', 'swap-tech', swap);
    expect(code(late)).toBe('SWAP_TOO_LATE');
    expect(late.body.error.message).toContain('15 分钟');
    expect((await details()).sessions[0]!.techNo).toBe('01');
    await ctx.sql`UPDATE technician_sessions SET started_at=now()-interval '2 minutes' WHERE id=${orig.id}`;
    const swapKey = randomUUID();
    const swapped = await kmAct('S711', 'swap-tech', swap, swapKey);
    expect(swapped.status, JSON.stringify(swapped.body.error)).toBe(200);
    expect(code(await kmAct('S712', 'swap-tech', swap, swapKey))).toBe('SESSION_NOT_IN_ROOM');
    const again = await kmAct('S711', 'swap-tech', swap, swapKey);
    expect(again.status, JSON.stringify(again.body.error)).toBe(200);
    expect((await details()).sessions.filter((s) => s.techNo === '02')).toHaveLength(1);
    const second = (await details()).sessions.find((s) => s.techNo === '02')!;
    expect(second).toMatchObject({ status: 'waiting', amount: 196000 });
    expect(code(await kmAct('S711', 'extend', { ...extend, sessionId: second.id }))).toBe('SESSION_NOT_SERVING');
    const started = await post(second.id, 'start');
    expect(started.status, JSON.stringify(started.body.error)).toBe(200);
    expect(started.body).not.toHaveProperty('technicians');
    expect((await post(second.id, 'finish')).status).toBe(200);
    const extra = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成局部加项', category: '大堂局部', durationMinutes: 30, technicianRequired: true, price: 10800 });
    const extraId = extra.body.items.find((i: { name: string }) => i.name === '合成局部加项').id;
    const add = await kmAct('S711', 'add-item', {
      visitId: a.visitId,
      itemId: massage,
      tier: 'standard',
      quantity: 1,
      technicianId: tech['03'],
      callType: 'designated',
      start: 'later',
      expectedTotal: 98000,
    });
    expect(add.status, JSON.stringify(add.body.error)).toBe(200);
    const third = (await details()).sessions.find((s) => s.techNo === '03')!;
    const change = { clientKey: randomUUID(), itemId: extraId, quantity: 1, tier: 'standard', expectedTotal: 10800 };
    const changed = await post(third.id, 'change', change);
    expect(changed.status, JSON.stringify(changed.body.error)).toBe(200);
    expect((await details()).sessions.find((s) => s.id === third.id)?.itemId).toBe(extraId);
    expect((await post(third.id, 'start')).status).toBe(200);
    expect((await post(third.id, 'finish')).status).toBe(200);
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.session'] })} WHERE username = ${USERNAME}`;
    expect((await details()).sessions).toEqual([]);
    for (const action of ['swap-tech', 'extend', 'add-item', 'queue-item', 'backfill', 'overnight']) expect((await kmAct('S711', action)).status).toBe(403);
    for (const action of ['start', 'finish', 'arrive', 'change', 'void']) expect((await post(third.id, action)).status).toBe(403);
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: [] })} WHERE username = ${USERNAME}`;
    expect((await kmAct('S711', 'checkout', { seenUnpaid: 0, inHouse: true, seenRoomFee: null })).status).toBe(200);
    await clean('S711');
  });

  it('换项目不支持当前房型时：不带目标房拦截 422；带支持新项目的跨房型目标房时原子换房并换项目；非法目标房拒绝且不改状态', async () => {
    const a = await enter();
    // F711 为足浴房，S711 为 SPA 房；创建仅限 SPA 房做的项目
    const spaItemRes = await api(ctx.app, ctx.owner, 'POST', '/api/items', {
      name: '合成仅SPA项目',
      category: 'SPA',
      durationMinutes: 60,
      technicianRequired: true,
      price: 128000,
    });
    expect(spaItemRes.status).toBe(200);
    const spaItemId = spaItemRes.body.items.find((i: { name: string }) => i.name === '合成仅SPA项目').id as number;
    const f711Cat = (await room('F711')).categoryKey;
    const s711Cat = (await room('S711')).categoryKey;
    const spaCatId = Number(s711Cat.slice(1));
    await ctx.sql`UPDATE service_items SET room_category_ids = ARRAY[${spaCatId}]::bigint[] WHERE id = ${spaItemId}`;
    expect(f711Cat).not.toBe(s711Cat);

    expect((await register('F711', a.tagCode, tech['01']!)).status).toBe(200);
    const r0 = await room('F711');
    const sess = r0.guests.find((g) => g.visitId === a.visitId)!.sessions[0]!;
    const changeUrl = (spaceCode: string, sid: number) => `/api/room-center/rooms/${spaceId[spaceCode]}/sessions/${sid}/change`;

    // 1. 不带 toSpaceId：F711 不支持「合成仅SPA项目」，拦截 422 ROOM_NOT_FOR_ITEM
    const blocked = await api(ctx.app, km, 'POST', changeUrl('F711', sess.id), {
      clientKey: randomUUID(),
      itemId: spaItemId,
      tier: 'standard',
      quantity: 1,
      expectedTotal: 128000,
    });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('ROOM_NOT_FOR_ITEM');

    // 2. 带上仍不支持的房间（F712 也是足浴房）：拦截 422 ROOM_NOT_FOR_ITEM 且原房原项目不动
    const badRoom = await api(ctx.app, km, 'POST', changeUrl('F711', sess.id), {
      clientKey: randomUUID(),
      itemId: spaItemId,
      tier: 'standard',
      quantity: 1,
      expectedTotal: 128000,
      toSpaceId: spaceId.F712,
    });
    expect(badRoom.status).toBe(422);
    expect(badRoom.body.error.code).toBe('ROOM_NOT_FOR_ITEM');
    expect((await room('F711')).guests.some((g) => g.visitId === a.visitId)).toBe(true);

    // 3. 带上支持新项目的跨房型目标房（S711 SPA 房）：同事务原子换房 + 换项目成功
    const ok = await api(ctx.app, km, 'POST', changeUrl('F711', sess.id), {
      clientKey: randomUUID(),
      itemId: spaItemId,
      tier: 'standard',
      quantity: 1,
      expectedTotal: 128000,
      toSpaceId: spaceId.S711,
      moveReason: '换项目为合成仅SPA项目，原房不支持',
    });
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    expect((await room('F711')).guests.some((g) => g.visitId === a.visitId)).toBe(false);
    const movedGuest = (await room('S711')).guests.find((g) => g.visitId === a.visitId);
    expect(movedGuest).toBeDefined();
    expect(movedGuest!.sessions[0]!.itemId).toBe(spaItemId);
    expect(movedGuest!.sessions[0]!.amount).toBe(128000);

    // 4. 暂无空闲合适技师时，带 awaitTech=true 可将已选项目转为房内候排（不终止操作）
    const waitRes = await api(ctx.app, km, 'POST', changeUrl('S711', sess.id), {
      clientKey: randomUUID(),
      itemId: spaItemId,
      tier: 'standard',
      quantity: 1,
      expectedTotal: 128000,
      awaitTech: true,
    });
    expect(waitRes.status, JSON.stringify(waitRes.body.error)).toBe(200);
    const waitingGuest = (await room('S711')).guests.find((g) => g.visitId === a.visitId);
    expect(waitingGuest).toBeDefined();
    expect(waitingGuest!.pending?.itemId).toBe(spaItemId);

    // 清理现场
    expect((await kmAct('S711', 'revoke', { reason: '合成清理候排' })).status).toBe(200);
    await clean('F711');
    await clean('S711');
  });

  it('退房：预览只有房费与没做完几个；没做完拒绝且不写技师；做完记房费退房，账没结的带手牌在店；免房费拒绝；能查回自己那一笔', async () => {
    // 今日过夜标准设得很低：钟房岗位的预览里「到了，可以免」，康美部的预览里一样不给
    await rules({ overnightStandard: 100 });
    const a = await enter();
    expect((await register('F711', a.tagCode, tech['01']!)).status).toBe(200);

    // 还在钟上：预览照给，只写几个没做完；技师、项目、账都没有
    const p0 = await api(ctx.app, km, 'GET', on('F711', 'checkout-preview'));
    expect(p0.status, JSON.stringify(p0.body)).toBe(200);
    const pv0 = p0.body as RoomCheckoutPreview;
    expect(pv0.statusOnly).toBe(true);
    expect(pv0.unpaidTotal).toBe(0);
    expect(pv0.guests).toEqual([
      expect.objectContaining({
        tagCode: a.tagCode,
        guest: `手牌 ${a.tagCode}`,
        billAmount: 0,
        roomAmount: 0,
        lines: [],
        running: [expect.objectContaining({ techNo: '', techName: '', sessionNo: '', status: 'serving' })],
      }),
    ]);
    expect(JSON.stringify(pv0)).not.toMatch(/合成技师|合成全身康疗|98000/);
    // 退房：拒绝，报错不写技师
    const busy = await kmAct('F711', 'checkout', { seenUnpaid: 0, inHouse: true, seenRoomFee: pv0.roomFee?.amount ?? null });
    expect(busy.status).toBe(409);
    expect(code(busy)).toBe('SESSION_RUNNING');
    expect(busy.body.error.message).toContain('还有 1 个项目没做完');
    expect(busy.body.error.message).not.toContain('合成技师');
    expect((await room('F711')).status).toBe('in_use');

    // 下了钟：钟房岗位看全（账、到了过夜标准），康美部的只有房费
    await finishAll('F711');
    const full = (await api(ctx.app, ctx.clerk, 'GET', on('F711', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect(full.statusOnly).toBeUndefined();
    expect(full.unpaidTotal).toBe(98000);
    expect(full.roomFee).toMatchObject({ amount: 39900, overnight: { reached: true } });
    const pv1 = (await api(ctx.app, km, 'GET', on('F711', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect(pv1.roomFee).toMatchObject({ amount: 39900, mode: 'catalog', tagCode: a.tagCode });
    expect(pv1.roomFee!.overnight).toBeUndefined();
    expect(pv1.guests[0]!.running).toEqual([]);

    // 免房费：拒绝（前厅在收银台办），什么都没记
    const waive = await kmAct('F711', 'checkout', { seenUnpaid: 0, inHouse: true, seenRoomFee: 39900, waiveRoomFee: true });
    expect(waive.status).toBe(403);
    expect(waive.body.error.message).toContain('前厅在收银台');
    expect(await feeLines(a.visitId)).toEqual([]);
    // 没看房费金额：照旧要看过才退
    expect(code(await kmAct('F711', 'checkout', { seenUnpaid: 0, inHouse: true }))).toBe('ROOM_FEE_CONFIRM');

    // 退房：账单合计不核对（看不到），房费照看过的金额记上；回来的看板照旧只看房态
    const key = randomUUID();
    const sent = { clientKey: key, expectedVersion: (await kmRoom('F711')).version, seenUnpaid: 0, inHouse: true, seenRoomFee: 39900 };
    const ok = await api(ctx.app, km, 'POST', on('F711', 'checkout'), sent);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((ok.body as RoomCenterBoard).statusOnly).toBe(true);
    expect((await room('F711')).status).toBe('dirty');
    expect((await feeLines(a.visitId)).map((l) => Number(l.amount))).toEqual([39900]);
    // 登记单记的没结金额是真的账（项目 + 房费），经办人是康美部员工
    const [reg] = await ctx.sql<{ unpaidCents: number; closeKind: string; closedBy: number }[]>`
      SELECT unpaid_cents, close_kind, closed_by FROM room_registrations WHERE visit_id = ${a.visitId}`;
    const [me] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = ${USERNAME}`;
    expect({ unpaid: Number(reg!.unpaidCents), kind: reg!.closeKind, by: Number(reg!.closedBy) }).toEqual({ unpaid: 98000 + 39900, kind: 'checkout', by: Number(me!.id) });
    const [audit] = await ctx.sql<{ detail: { inHouse: boolean; roomFee: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_center_checkout' AND target_id = ${String(spaceId.F711)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ inHouse: true, roomFee: 39900 });

    // 结果待确认：调度那一类查得回自己那一笔；原样重提拿回原结果、不再记一笔；按改房态那一类查是查不到（别的业务的编号不给内容）
    const found = await api(ctx.app, km, 'GET', `/api/room-center/ops/${key}?type=space_dispatch`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({ found: true });
    const asState = await api(ctx.app, km, 'GET', `/api/room-center/ops/${key}?type=space_state`);
    expect([asState.status, asState.body]).toEqual([200, { found: false, abandoned: false }]);
    const again = await api(ctx.app, km, 'POST', on('F711', 'checkout'), sent);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await feeLines(a.visitId)).map((l) => Number(l.amount))).toEqual([39900]);

    await clean('F711');
    await rules({ overnightStandard: 0 });
  });

  it('换房：整间、只换一位照常；后台去掉「房间调度」以后退房、预览、换房、查回都拒绝', async () => {
    const [a, b] = [await enter(), await enter()];
    expect((await register('S711', a.tagCode, tech['01']!)).status).toBe(200);
    expect((await register('S711', b.tagCode, tech['02']!, true)).status).toBe(200);

    // 只换一位：b 去 S712，钟和计时不变
    const one = await kmAct('S711', 'move-guest', { visitId: b.visitId, toSpaceId: spaceId.S712, note: '' });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect((one.body as RoomCenterBoard).statusOnly).toBe(true);
    expect((await room('S711')).guests.map((g) => g.tagCode)).toEqual([a.tagCode]);
    expect((await room('S712')).guests.map((g) => g.tagCode)).toEqual([b.tagCode]);
    expect((await room('S712')).guests[0]!.sessions[0]).toMatchObject({ techNo: '02', status: 'serving' });

    // 整间换：S712 → S711 不行（有人），换去同类的空房才行；F711 是足浴，不同类拒绝
    const other = await kmAct('S712', 'move', { toSpaceId: spaceId.F711, note: '' });
    expect(other.status).toBe(422);
    expect(code(other)).toBe('MOVE_OTHER_TYPE');

    // 两位都做完，康美部退房（SPA 房没有房费）
    await finishAll('S711');
    await finishAll('S712');
    for (const c of ['S711', 'S712']) {
      const p = (await api(ctx.app, km, 'GET', on(c, 'checkout-preview'))).body as RoomCheckoutPreview;
      expect(p.roomFee?.amount ?? 0).toBe(0);
      expect((await kmAct(c, 'checkout', { seenUnpaid: 0, inHouse: true, seenRoomFee: p.roomFee ? p.roomFee.amount : null })).status).toBe(200);
      await clean(c);
    }

    // 整间换：开一间，换到同类的空房
    const c = await enter();
    expect((await register('S711', c.tagCode, tech['03']!)).status).toBe(200);
    const whole = await kmAct('S711', 'move', { toSpaceId: spaceId.S712, note: '合成：客人要安静的' });
    expect(whole.status, JSON.stringify(whole.body)).toBe(200);
    expect((await room('S712')).guests.map((g) => g.tagCode)).toEqual([c.tagCode]);
    expect((await room('S711')).status).toBe('dirty');
    await clean('S711');

    // 换去的房间被拦（Codex 审查 P1）：康美部照样被拦，但说法里没有房里客人的钟单号、预约的单号与客人、维修原因，也不带 details（页面「查看冲突订单」那份）；钟房的照旧全写
    const message = (r: { body: unknown }) => (r.body as { error: { message: string } }).error.message;
    const details = (r: { body: unknown }) => (r.body as { error: { details?: unknown } }).error.details;
    const clerkMove = async (to: string) =>
      api(ctx.app, ctx.clerk, 'POST', on('S712', 'move'), { clientKey: randomUUID(), expectedVersion: (await room('S712')).version, toSpaceId: spaceId[to], note: '' });
    const d = await enter();
    expect((await register('S711', d.tagCode, tech['01']!)).status).toBe(200);
    const sessionNo = (await room('S711')).guests[0]!.sessions[0]!.sessionNo;
    const busy = await kmAct('S712', 'move', { toSpaceId: spaceId.S711, note: '' });
    expect([busy.status, code(busy)]).toEqual([409, 'ROOM_IN_USE']);
    expect(message(busy)).not.toContain(sessionNo);
    expect(details(busy)).toBeUndefined();
    expect(message(await clerkMove('S711'))).toContain(sessionNo);
    await finishAll('S711');
    const pd = (await api(ctx.app, ctx.clerk, 'GET', on('S711', 'checkout-preview'))).body as RoomCheckoutPreview;
    const outD = await api(ctx.app, ctx.clerk, 'POST', on('S711', 'checkout'), {
      clientKey: randomUUID(),
      expectedVersion: (await room('S711')).version,
      seenUnpaid: pd.unpaidTotal,
      inHouse: true,
      seenRoomFee: pd.roomFee ? pd.roomFee.amount : null,
    });
    expect(outD.status, JSON.stringify(outD.body)).toBe(200);
    await clean('S711');
    await ctx.sql`
      INSERT INTO bookings (booking_no, kind, source, status, guest_name, guests, space_id, starts_at, ends_at, business_date, created_by, client_key, request_hash, confirmed_by, confirmed_at)
      VALUES ('YY-KM-762', 'space', 'phone', 'confirmed', '合成预约客', 2, ${spaceId.S711!}, now() - interval '5 minutes', now() + interval '3 hours', ${(await board()).businessDate},
              ${ctx.clerkId}, ${randomUUID()}, ${'a'.repeat(64)}, ${ctx.clerkId}, now())`;
    const booked = await kmAct('S712', 'move', { toSpaceId: spaceId.S711, note: '' });
    expect([booked.status, code(booked)]).toEqual([409, 'ROOM_BOOKED']);
    expect(message(booked)).not.toMatch(/YY-KM-762|合成预约客/);
    expect(details(booked)).toBeUndefined();
    expect(message(await clerkMove('S711'))).toContain('YY-KM-762');
    // 占用（店主 2026-12-18，docs/CRM_ROOM_FLOW.md 第 70 节）：已预订的能占；换不进去，康美部的说法里没有占用原因
    const held = await api(ctx.app, ctx.owner, 'POST', on('S711', 'block'), { clientKey: randomUUID(), expectedVersion: (await room('S711')).version, reason: '合成：留给老板的朋友' });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    const blocked = await kmAct('S712', 'move', { toSpaceId: spaceId.S711, note: '' });
    expect([blocked.status, code(blocked)]).toEqual([409, 'ROOM_BLOCKED']);
    expect(message(blocked)).not.toContain('老板的朋友');
    expect(message(await clerkMove('S711'))).toContain('老板的朋友');
    expect((await api(ctx.app, ctx.owner, 'POST', on('S711', 'unblock'), { clientKey: randomUUID(), expectedVersion: (await room('S711')).version })).status).toBe(200);
    const fix = await api(ctx.app, ctx.owner, 'POST', on('S711', 'maintenance'), {
      clientKey: randomUUID(),
      expectedVersion: (await room('S711')).version,
      reason: '合成：空调漏水',
      expectedAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
    });
    expect(fix.status, JSON.stringify(fix.body)).toBe(200);
    // 第 70 节：维修只拦自动派房，换房是手动选的，维修不拦；这间还有预约，照旧被预约拦，说法里也没有维修原因
    const broken = await kmAct('S712', 'move', { toSpaceId: spaceId.S711, note: '' });
    expect([broken.status, code(broken)]).toEqual([409, 'ROOM_BOOKED']);
    expect(message(broken)).not.toContain('空调漏水');
    expect(message(await clerkMove('S711'))).toContain('YY-KM-762');
    expect((await room('S712')).guests.map((g) => g.tagCode)).toEqual([c.tagCode]);

    // 后台给这位去掉「房间调度」（个人微调，下一次请求就生效）：退房/换房/撤房/并房/改房态与 space_state 查回都拒绝，房间不动
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.dispatch'] })} WHERE username = ${USERNAME}`;
    try {
      expect((await api(ctx.app, km, 'GET', on('S712', 'checkout-preview'))).status).toBe(403);
      expect((await kmAct('S712', 'move', { toSpaceId: spaceId.S711, note: '' })).status).toBe(403);
      expect((await kmAct('S712', 'checkout', { seenUnpaid: 0, inHouse: true })).status).toBe(403);
      // 第 61 节加的几样一样拒绝：撤房、并房、拆并、改房态、派清房员、按改房态那一类查回
      expect((await kmAct('S712', 'revoke', { reason: '合成：开错了' })).status).toBe(403);
      expect((await kmAct('S712', 'merge', { withSpaceId: spaceId.F711 })).status).toBe(403);
      expect((await kmAct('S712', 'unmerge')).status).toBe(403);
      expect((await kmAct('S711', 'restore', { note: '' })).status).toBe(403);
      expect((await api(ctx.app, km, 'GET', '/api/room-center/inspectors?duty=clean')).status).toBe(403);
      expect((await api(ctx.app, km, 'GET', `/api/room-center/ops/${randomUUID()}?type=space_state`)).status).toBe(403);
      // 再同时去掉「房内项目操作」（迁移 1033 开放的切换过夜使用 space_dispatch）：space_dispatch 查回也拒绝
      await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.dispatch', 'room.session'] })} WHERE username = ${USERNAME}`;
      expect((await api(ctx.app, km, 'GET', `/api/room-center/ops/${randomUUID()}?type=space_dispatch`)).status).toBe(403);
      expect((await room('S712')).guests.map((g) => g.tagCode)).toEqual([c.tagCode]);
      expect((await room('S711')).status).toBe('maintenance');
    } finally {
      await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: [] })} WHERE username = ${USERNAME}`;
    }

    // 收尾：钟房退房
    await finishAll('S712');
    const p = (await api(ctx.app, ctx.clerk, 'GET', on('S712', 'checkout-preview'))).body as RoomCheckoutPreview;
    const r = await api(ctx.app, ctx.clerk, 'POST', on('S712', 'checkout'), { clientKey: randomUUID(), expectedVersion: (await room('S712')).version, seenUnpaid: p.unpaidTotal, inHouse: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('撤房、并房、拆并与改房态（第 61 节）：照钟房的规则做，撤房被拦的说法不写技师；清洁、查房、维修、恢复、派清房员都能做', async () => {
    const message = (r: { body: unknown }) => (r.body as { error: { message: string } }).error.message;
    const [me] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = ${USERNAME}`;

    // 维修中的 S711（上一个用例钟房设的，清洁过、有预约 YY-KM-762）：康美部恢复使用，回到维修以前的已预订
    const back = await kmAct('S711', 'restore', { note: '合成：空调修好了' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((back.body as RoomCenterBoard).statusOnly).toBe(true);
    expect((await room('S711')).status).toBe('booked');
    // S712 还待清（上一个用例钟房退的房）：康美部清洁完成 → 待查（清洁完成以后要查房）→ 查房完成 → 空闲；查回自己改房态的那一笔
    await rules({ inspectStep: true });
    expect((await room('S712')).status).toBe('dirty');
    const cleanedKey = randomUUID();
    expect((await kmAct('S712', 'cleaned', {}, cleanedKey)).status).toBe(200);
    expect((await room('S712')).status).toBe('inspect');
    const looked = await api(ctx.app, km, 'GET', `/api/room-center/ops/${cleanedKey}?type=space_state`);
    expect(looked.status, JSON.stringify(looked.body)).toBe(200);
    expect(looked.body).toMatchObject({ found: true });
    expect((await kmAct('S712', 'inspected')).status).toBe(200);
    expect((await room('S712')).status).toBe('free');

    // 标待清（客人弄脏了）→ 设今天的清房员（康美部员工自己）→ 指派 → 清洁完成、查房完成
    expect((await kmAct('S712', 'dirty', { note: '合成：茶水打翻' })).status).toBe(200);
    expect((await room('S712')).status).toBe('dirty');
    const roster = await api(ctx.app, km, 'GET', '/api/room-center/inspectors?duty=clean');
    expect(roster.status, JSON.stringify(roster.body)).toBe(200);
    const seen = (roster.body as { staff: { id: number; inspector: boolean }[] }).staff.filter((x) => x.inspector).map((x) => x.id);
    const set = await api(ctx.app, km, 'POST', '/api/room-center/inspectors', { clientKey: randomUUID(), duty: 'clean', staffIds: [...seen, Number(me!.id)], seen });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const assigned = await api(ctx.app, km, 'POST', on('S712', 'clean-assign'), { clientKey: randomUUID(), staffId: Number(me!.id) });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    expect((await room('S712')).cleanTask).toMatchObject({ assigneeId: Number(me!.id) });
    await clean('S712');

    // 维修：空房设维修、改维修信息、恢复
    const until = () => new Date(Date.now() + 2 * 3600_000).toISOString();
    expect((await kmAct('S712', 'maintenance', { reason: '合成：灯坏了', expectedAt: until() })).status).toBe(200);
    expect((await room('S712')).status).toBe('maintenance');
    expect((await kmAct('S712', 'maintenance', { reason: '合成：灯和插座都坏了', expectedAt: until() })).status).toBe(200);
    expect((await room('S712')).maintenance).toMatchObject({ reason: '合成：灯和插座都坏了' });
    expect((await kmAct('S712', 'restore', { note: '' })).status).toBe(200);
    expect((await room('S712')).status).toBe('free');

    // 并房、拆并：两间都在用的足浴房
    const [x, y] = [await enter(), await enter()];
    expect((await register('F711', x.tagCode, tech['01']!)).status).toBe(200);
    expect((await register('F712', y.tagCode, tech['02']!)).status).toBe(200);
    const merged = await kmAct('F712', 'merge', { withSpaceId: spaceId.F711 });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    expect((await room('F712')).merged.map((m) => m.code).sort()).toEqual(['F711', 'F712']);
    expect((await kmAct('F712', 'unmerge')).status).toBe(200);
    expect((await room('F712')).merged.length).toBeLessThanOrEqual(1);

    // 撤房：开房限时内、没有钟下过，整间撤掉：项目作废不收费、登记单记撤房（经办人是康美部员工）、房间直接回空闲
    const revoked = await kmAct('F712', 'revoke', { reason: '合成：开错了房' });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect((await room('F712')).status).toBe('free');
    const [regY] = await ctx.sql<{ closeKind: string; closedBy: number }[]>`SELECT close_kind, closed_by FROM room_registrations WHERE visit_id = ${y.visitId}`;
    expect({ kind: regY!.closeKind, by: Number(regY!.closedBy) }).toEqual({ kind: 'revoked', by: Number(me!.id) });
    const left = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${y.visitId} AND l.status = 'active'`;
    expect(left[0]!.n).toBe(0);

    // 有钟下过的不能撤：康美部的说法只写手牌，不写技师与钟单号；钟房的照旧写
    await finishAll('F711');
    const sessionNo = (await room('F711')).guests[0]!.sessions[0]!.sessionNo;
    const done = await kmAct('F711', 'revoke', { reason: '合成：开错了房' });
    expect([done.status, code(done)]).toEqual([409, 'REVOKE_DONE']);
    expect(message(done)).toContain(x.tagCode);
    expect(message(done)).not.toMatch(new RegExp(`合成技师|${sessionNo}`));
    const clerkDone = await api(ctx.app, ctx.clerk, 'POST', on('F711', 'revoke'), { clientKey: randomUUID(), expectedVersion: (await room('F711')).version, reason: '合成：开错了房' });
    expect(message(clerkDone)).toContain(sessionNo);
    expect((await room('F711')).status).toBe('in_use');

    // 收尾：康美部退房（F711 有房费），再清洁
    const p = (await api(ctx.app, km, 'GET', on('F711', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect((await kmAct('F711', 'checkout', { seenUnpaid: 0, inHouse: true, seenRoomFee: p.roomFee ? p.roomFee.amount : null })).status).toBe(200);
    await clean('F711');
  });
});

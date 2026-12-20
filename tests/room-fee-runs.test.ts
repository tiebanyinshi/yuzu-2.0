// 店主 2026-12-15 第 3 批 3b（docs/ROOM_BILLING_1215.md 第 4.2 节，迁移 694）：技师服务房「开始计费 / 撤销计费」接上数据库走一遍。
//   · 门店开关「新房费计价」默认关：关着的、打开以前开的房照原来的规矩，不能开始计费（FJ47）；
//   · 开始计费：先把起开费（双人足浴房 2 小时 ¥176）挂进先登记那位的手牌（FJ7、FJ40），重提同一个编号不重复挂；在计费的不能撤房；
//   · 撤销计费：15 分钟内店员能撤，超过要值班经理及以上（FJ13）；写原因，起开费作废、账单合计跟着减，审计记下是不是超时；
//   · 房间结束：房态退房、换房以后在新房退房、收银台最后一位结账，按用的时间挂余下的或差额（只收一次）；
//   · 计费中的房下钟以后不自动转待清（FJ5）；没开始计费的照常自动转待清、不收房费；
//   · 康美部的看板（只看房态）上照给房费；去掉「房间调度」的开始不了、撤销不了、看板上没有房费；
//   · 康美部靠「房间调度」（店主 2026-12-16，迁移 762）换在计费的房、退房，计费单照样跟着走、退房收尾，预览只给房费；
//     同日「计费也给康美部」（docs/CRM_ROOM_FLOW.md 第 64 节）：康美部开始计费、撤销计费，超过 15 分钟照旧要值班经理；
//   · 换付费人（3d-1，FJ31、FJ32）：已挂没结的房费原条作废、新牌补一条同样的，补差也挂新牌；原牌已结账的照旧；
//     撤销计费、换付费人进日结敏感操作（FJ41）；
//   · 超过 15 分钟店员请值班经理当场授权撤销计费（3d-2，FJ13）：授权绑定这间房、这张计费单与原因，撤销时核销，授权人进房间记录与日结；
//   · 房费与账单的自检（room_charges）照常通过。
// 时间用改库里的时刻模拟（登记、计费单、钟单往前挪）。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCategoriesAdmin, RoomCenterBoard, RoomCheckoutPreview, RoomHistory } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SensitiveOpsReport } from '../src/shared/sensitive-ops';
import type { RoomFeePlan } from '../src/shared/room-fees';
import type { SpaceLedger } from '../src/shared/spaces';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { sweepAutoDirty } from '../src/server/modules/room-center-auto';
import { createStaff } from '../src/server/modules/staff';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, createMember, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;
/** 第一次打开「新房费计价」的时刻（关掉以后留着） */
let onSince = '';

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F311,足浴,2,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,2,合成足浴二号,,合成 F312,',
  'L3,F,F313,足浴,2,合成足浴三号,,合成 F313,',
].join('\r\n');

/** 双人足浴房：按小时 ¥88，起开 2 小时，整点后 10 分钟内不加收 */
const HOURLY: RoomFeePlan = {
  mode: 'hourly',
  hourPrice: 8800,
  minHours: 2,
  graceMinutes: 10,
  autoPackage: false,
  nightPrice: null,
  packages: [],
  openAsk: 'ask',
  freeForService: true,
  corkage: false,
  capacityBlock: false,
};

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const errCode = (r: { body: unknown }) => (r.body as { error?: { code?: string } }).error?.code;
const enter = async (n = 1) => {
  const guests = Array.from({ length: n }, () => {
    tagNo += 1;
    return { tagCode: `F${String(tagNo).padStart(3, '0')}`, zone: 'female' as const };
  });
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.visits as { id: number }[]).map((v, i) => ({ visitId: v.id, tagCode: guests[i]!.tagCode }));
};
const register = async (code: string, tagCode: string, techNo: string, join = false) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId: foot,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 19800,
    tagCode,
    technicianId: tech[techNo],
    ...(join ? { join: true } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const act = async (code: string, action: string, body: Record<string, unknown> = {}, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
const bill = async (visitId: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body as {
    bill: { amountCents: number };
    lines: { id: number; name: string; status: string; amount: number; voidReason?: string | null }[];
  };
/** 这位客人账上的房费明细（有效的、作废的） */
const feeLines = async (visitId: number) => (await bill(visitId)).lines.filter((l) => l.name.includes('房费'));
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
const finishAll = async (code: string) => {
  for (const g of (await room(code)).guests) for (const s of g.sessions) if (s.status === 'serving') expect((await finish(s.id)).status).toBe(200);
};
const preview = async (code: string) => (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
const history = async (code: string) => (await api(ctx.app, ctx.clerk, 'GET', on(code, 'history'))).body as RoomHistory;
const rules = async (patch: Record<string, unknown>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomCenterRules;
};
const runs = (code: string) =>
  ctx.sql<{ id: number; spaceId: number; status: string; segments: unknown[]; revokeReason: string | null; visitId: number }[]>`
    SELECT id, space_id, status, segments, revoke_reason, visit_id FROM room_fee_runs WHERE space_id = ${spaceId[code]!} ORDER BY id`;
/** 这间房开房、开始计费已经过了 minutes 分钟：登记（有触发器拦着，临时关掉）、计费单开始与每段的时刻一起往前挪 */
const age = (code: string, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
    await tx`UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE space_id = ${spaceId[code]!} AND status = 'open'`;
    await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
    await tx`
      UPDATE room_fee_runs SET started_at = started_at - make_interval(mins => ${minutes}),
        segments = (SELECT jsonb_agg(jsonb_set(s, '{at}', to_jsonb(to_char(((s->>'at')::timestamptz - make_interval(mins => ${minutes})) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) ORDER BY n)
                    FROM jsonb_array_elements(segments) WITH ORDINALITY AS t(s, n))
      WHERE space_id = ${spaceId[code]!} AND status = 'running'`;
  });
/** 已下钟的钟单往前挪（模拟下钟后过了多久） */
const ageEnd = (code: string, minutes: number) =>
  ctx.sql`UPDATE technician_sessions SET ended_at = ended_at - make_interval(mins => ${minutes}), started_at = started_at - make_interval(mins => ${minutes})
          WHERE space_id = ${spaceId[code]!} AND status = 'done'`;
const checkout = async (code: string) => {
  const p = await preview(code);
  const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee ? p.roomFee.amount : null });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return p;
};
const clean = async (code: string) => {
  if ((await room(code)).status === 'dirty') expect((await act(code, 'cleaned')).status).toBe(200);
};
const pay = async (visitId: number) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const selfCheck = async () => {
  const c = (await frontdeskChecks(ctx.sql)).find((x) => x.key === 'room_charges')!;
  expect(c.ok, c.detail).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02', '03', '04']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 开房即上钟（技师到房核对另见 room-center-v8237.test.ts）
  await rules({ tagCheck: false });
  // 足浴这个业态归的房型设成按小时收
  const cats = ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin).categories;
  const cat = cats.find((c) => c.active && c.businessTypes.includes('足浴'));
  expect(cat, JSON.stringify(cats.map((c) => [c.name, c.businessTypes]))).toBeTruthy();
  const fp = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${cat!.id}/fee-plan`, HOURLY);
  expect(fp.status, JSON.stringify(fp.body)).toBe(200);
});
afterAll(async () => ctx?.close());

test('新房费计价：开始计费、撤销计费、房间结束补差', async ({ step }) => {
  await step('开关默认关：开了房也不能开始计费、卡片上没有房费；打开以前开的房照旧（FJ47）', async () => {
    const r0 = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(r0.newRoomFee).toEqual({ enabled: false, since: null, periods: [] });
    const [g] = await enter();
    await register('F311', g!.tagCode, '01');
    expect((await room('F311')).fee ?? null).toBeNull();
    const off = await act('F311', 'fee-start');
    expect([off.status, errCode(off)]).toEqual([422, 'NEW_ROOM_FEE_OFF']);
    // 店员不能改开关
    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/room-center-rules', { ...cur, newRoomFee: { enabled: true } })).status).toBe(403);
    await age('F311', 5);
    const r1 = await rules({ newRoomFee: { enabled: true } });
    onSince = r1.newRoomFee.since!;
    expect(r1.newRoomFee.enabled).toBe(true);
    expect(Date.parse(r1.newRoomFee.since!)).toBeGreaterThan(Date.now() - 60_000);
    // 再存一遍不改打开的时刻
    expect((await rules({ tagCheck: false })).newRoomFee).toEqual(r1.newRoomFee);
    expect((await room('F311')).fee ?? null).toBeNull();
    const later = await act('F311', 'fee-start');
    expect([later.status, errCode(later)]).toEqual([422, 'NEW_ROOM_FEE_LATER']);
    await finishAll('F311');
    expect((await checkout('F311')).roomFee).toBeNull();
    await clean('F311');
  });

  await step('开始计费：起开 2 小时 ¥176 挂进先登记的那位；重提同一个编号不重复挂；在计费不能再开始、不能撤房', async () => {
    const [g, h] = await enter(2);
    await register('F311', g!.tagCode, '01');
    await register('F311', h!.tagCode, '02', true);
    const card = (await room('F311')).fee;
    expect(card).toMatchObject({ status: 'off', runId: null, choices: [], round: null });
    expect(card!.startText).toContain('¥176');
    const key = randomUUID();
    const version = (await room('F311')).version;
    const body = { clientKey: key, expectedVersion: version, choice: '' };
    const first = await api(ctx.app, ctx.clerk, 'POST', on('F311', 'fee-start'), body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await api(ctx.app, ctx.clerk, 'POST', on('F311', 'fee-start'), body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => [l.status, l.amount])).toEqual([['active', 17600]]);
    expect(await feeLines(h!.visitId)).toEqual([]);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(19800 + 17600);
    const [run] = await runs('F311');
    expect(run).toMatchObject({ status: 'running', visitId: g!.visitId });
    expect(run!.segments).toHaveLength(1);
    expect((await room('F311')).fee).toMatchObject({ status: 'running', runId: run!.id, amount: 17600, round: null, until: null });
    const dup = await act('F311', 'fee-start');
    expect([dup.status, errCode(dup)]).toEqual([409, 'FEE_RUNNING']);
    const revokeRoom = await act('F311', 'revoke', { reason: '开错了' });
    expect([revokeRoom.status, errCode(revokeRoom)]).toEqual([409, 'FEE_RUNNING']);
    // 开始计费、挂起开费都记成「房费」房间事件
    const texts = (await history('F311')).rows.filter((x) => x.kind === 'room_fee').map((x) => x.text);
    expect(
      texts.some((t) => t.startsWith('开始计费 · 房费挂手牌') && t.includes('先挂 ¥176')),
      JSON.stringify(texts),
    ).toBe(true);
    expect(
      texts.some((t) => t.includes('房费 ¥176')),
      JSON.stringify(texts),
    ).toBe(true);
    await selfCheck();
  });

  await step('康美部的看板（只看房态）上有计费（店主 2026-12-16「计费也给康美部」）；去掉「房间调度」的开始不了、撤销不了，看板上没有房费', async () => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'km_fee', displayName: 'km_fee', position: 'kangmei.staff', password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'km_fee'`;
    const km = await login(ctx.app, 'km_fee');
    const card = await room('F311');
    const kmRoom = async () => ((await api(ctx.app, km, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((x) => x.code === 'F311')!;
    // 康美部的卡片照 FT-13 只有手牌号，房费照给（在计费、开始多久、到这一刻多少）
    const seen = await kmRoom();
    expect(seen.guests.map((g) => g.guest)).toEqual(card.guests.map((g) => `手牌 ${g.tagCode}`));
    expect(seen.fee).toMatchObject({ status: 'running', runId: card.fee!.runId, startedAt: card.fee!.startedAt, amount: 17600 });
    // 个人微调去掉「房间调度」：开始、撤销都 403，看板上没有房费
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.dispatch'] })} WHERE username = 'km_fee'`;
    expect((await act('F311', 'fee-revoke', { runId: card.fee!.runId, reason: '客人不续房' }, km)).status).toBe(403);
    expect((await act('F311', 'fee-start', {}, km)).status).toBe(403);
    expect((await kmRoom()).fee ?? null).toBeNull();
    expect((await runs('F311')).map((x) => x.status)).toEqual(['running']);
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({})} WHERE username = 'km_fee'`;
  });

  await step('15 分钟内店员能撤销计费：要写原因；起开费作废、账单减回去，卡片回到未计费；审计记下', async () => {
    const r = await room('F311');
    const g = r.guests[0]!;
    const short = await act('F311', 'fee-revoke', { runId: r.fee!.runId, reason: '错' });
    expect(short.status).toBe(400);
    const wrongRun = await act('F311', 'fee-revoke', { runId: r.fee!.runId! + 999, reason: '客人不续房' });
    expect([wrongRun.status, errCode(wrongRun)]).toEqual([409, 'FEE_NOT_RUNNING']);
    const ok = await act('F311', 'fee-revoke', { runId: r.fee!.runId, reason: '客人不续房' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await feeLines(g.visitId)).map((l) => [l.status, l.amount])).toEqual([['voided', 17600]]);
    expect((await bill(g.visitId)).bill.amountCents).toBe(19800);
    expect((await runs('F311')).map((x) => [x.status, x.revokeReason])).toEqual([['revoked', '客人不续房']]);
    expect((await room('F311')).fee).toMatchObject({ status: 'off' });
    const [audit] = await ctx.sql<{ detail: { late: boolean; amount: number; reason: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_fee_revoke' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ late: false, amount: 17600, reason: '客人不续房' });
    expect((await history('F311')).rows.some((x) => x.kind === 'room_fee' && x.text.startsWith('撤销计费') && x.text.includes('原因：客人不续房'))).toBe(true);
    await selfCheck();
  });

  await step('超过 15 分钟店员撤不了，要值班经理及以上；房态退房按用的时间补差（用了 2 小时 30 分 = 3 小时 ¥264，补 ¥88）', async () => {
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await age('F311', 20);
    const r = await room('F311');
    const late = await act('F311', 'fee-revoke', { runId: r.fee!.runId, reason: '客人不续房' });
    expect(late.status).toBe(403);
    await age('F311', 130);
    await finishAll('F311');
    const p = await preview('F311');
    expect(p.roomFee).toMatchObject({ mode: 'plan', amount: 8800, alreadyCharged: 17600, tagCode: r.guests[0]!.tagCode });
    // 没带看过的房费不许退
    const blind = await act('F311', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
    expect(errCode(blind)).toBe('ROOM_FEE_CONFIRM');
    await checkout('F311');
    const g = r.guests[0]!;
    expect((await feeLines(g.visitId)).filter((l) => l.status === 'active').map((l) => l.amount)).toEqual([17600, 8800]);
    expect((await bill(g.visitId)).bill.amountCents).toBe(19800 + 17600 + 8800);
    expect((await runs('F311')).map((x) => x.status)).toEqual(['revoked', 'ended']);
    await selfCheck();
    await clean('F311');
  });

  await step('值班经理及以上超时也能撤，审计记「超时」', async () => {
    const [g] = await enter();
    await register('F311', g!.tagCode, '03');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await age('F311', 30);
    const r = await room('F311');
    const ok = await act('F311', 'fee-revoke', { runId: r.fee!.runId, reason: '店长同意免房费' }, ctx.owner);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [audit] = await ctx.sql<{ detail: { late: boolean } }[]>`SELECT detail FROM audit_logs WHERE action = 'room_fee_revoke' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.late).toBe(true);
    expect(await feeLines(g!.visitId)).toEqual([expect.objectContaining({ status: 'voided', amount: 17600 })]);
    // 没在计费的房退房不收房费
    await finishAll('F311');
    expect((await checkout('F311')).roomFee).toBeNull();
    expect((await feeLines(g!.visitId)).filter((l) => l.status === 'active')).toEqual([]);
    await clean('F311');
  });

  await step('换房：计费单跟着客人走（分段），在新房退房补差，旧房转待清', async () => {
    const [g] = await enter();
    await register('F312', g!.tagCode, '01');
    expect((await act('F312', 'fee-start')).status).toBe(200);
    await age('F312', 60);
    const mv = await act('F312', 'move', { toSpaceId: spaceId.F313, note: '' });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect((await room('F312')).fee ?? null).toBeNull();
    const after = await runs('F313');
    expect(after.map((x) => [x.status, x.segments.length])).toEqual([['running', 2]]);
    expect((await room('F313')).fee).toMatchObject({ status: 'running', runId: after[0]!.id });
    await age('F313', 90);
    await finishAll('F313');
    const p = await checkout('F313');
    expect(p.roomFee).toMatchObject({ mode: 'plan', amount: 8800, alreadyCharged: 17600 });
    expect((await feeLines(g!.visitId)).filter((l) => l.status === 'active').map((l) => l.amount)).toEqual([17600, 8800]);
    expect((await runs('F313')).map((x) => x.status)).toEqual(['ended']);
    await clean('F312');
    await clean('F313');
    await selfCheck();
  });

  await step('康美部靠「房间调度」（店主 2026-12-16，迁移 762）换在计费的房、退房：计费单照样跟着走、退房补差收尾；预览只给房费', async () => {
    const km = await login(ctx.app, 'km_fee');
    const [g] = await enter();
    await register('F312', g!.tagCode, '02');
    expect((await act('F312', 'fee-start')).status).toBe(200);
    await age('F312', 60);
    const mv = await act('F312', 'move', { toSpaceId: spaceId.F313, note: '' }, km);
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect((await runs('F313')).filter((x) => x.status === 'running').map((x) => x.segments.length)).toEqual([2]);
    await age('F313', 90);
    await finishAll('F313');
    const p = (await api(ctx.app, km, 'GET', on('F313', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect(p.statusOnly).toBe(true);
    expect(p.roomFee).toMatchObject({ mode: 'plan', amount: 8800, alreadyCharged: 17600 });
    expect(p.roomFee!.overnight).toBeUndefined();
    expect([p.unpaidTotal, p.guests[0]!.billAmount]).toEqual([0, 0]);
    const out = await act('F313', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee!.amount }, km);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect((await feeLines(g!.visitId)).filter((l) => l.status === 'active').map((l) => l.amount)).toEqual([17600, 8800]);
    expect((await runs('F313')).map((x) => x.status)).toEqual(['ended', 'ended']);
    await clean('F312');
    await clean('F313');
    await selfCheck();
  });

  await step('康美部靠「房间调度」开始计费、撤销计费（店主 2026-12-16，第 64 节）：照样挂起开费、作废；超过 15 分钟要值班经理；在计费的先撤销再撤房', async () => {
    const km = await login(ctx.app, 'km_fee');
    const kmRoom = async () => ((await api(ctx.app, km, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((x) => x.code === 'F312')!;
    const [kmId] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'km_fee'`;
    const [g] = await enter();
    await register('F312', g!.tagCode, '02');
    const off = (await kmRoom()).fee;
    expect(off).toMatchObject({ status: 'off', runId: null, choices: [] });
    expect(off!.startText).toContain('¥176');
    const start = await act('F312', 'fee-start', {}, km);
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => [l.status, l.amount])).toEqual([['active', 17600]]);
    const [run] = await ctx.sql<{ id: number; startedBy: number }[]>`SELECT id, started_by FROM room_fee_runs WHERE space_id = ${spaceId.F312!} AND status = 'running'`;
    expect(Number(run!.startedBy)).toBe(Number(kmId!.id));
    expect((await kmRoom()).fee).toMatchObject({ status: 'running', runId: run!.id, amount: 17600 });
    // 换付费人（3d-1）照旧只给钟房派钟（RF123）：康美部 403，计费单不动
    expect((await act('F312', 'fee-payer', { runId: run!.id, visitId: g!.visitId, reason: '合成：换人付' }, km)).status).toBe(403);
    // 在计费的撤房：康美部与钟房同一个说法（先撤销计费），康美部自己就能撤销
    const revokeRoom = await act('F312', 'revoke', { reason: '合成：开错了' }, km);
    expect([revokeRoom.status, errCode(revokeRoom)]).toEqual([409, 'FEE_RUNNING']);
    expect((revokeRoom.body as { error: { message: string } }).error.message).toBe('F312 · 合成足浴二号 在计费：先撤销计费（起开费作废），再撤房');
    const undo = await act('F312', 'fee-revoke', { runId: run!.id, reason: '合成：客人不续房' }, km);
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => [l.status, l.amount])).toEqual([['voided', 17600]]);
    expect((await runs('F312')).filter((x) => x.id === run!.id).map((x) => [x.status, x.revokeReason])).toEqual([['revoked', '合成：客人不续房']]);
    const [audit] = await ctx.sql<{ staffId: number }[]>`SELECT staff_id FROM audit_logs WHERE action = 'room_fee_revoke' ORDER BY id DESC LIMIT 1`;
    expect(Number(audit!.staffId)).toBe(Number(kmId!.id));
    expect((await kmRoom()).fee).toMatchObject({ status: 'off' });
    // 再开始计费，过了 15 分钟：康美部撤销不了（要值班经理及以上），计费单不动
    expect((await act('F312', 'fee-start', {}, km)).status).toBe(200);
    await age('F312', 20);
    const late = (await kmRoom()).fee!;
    const lateUndo = await act('F312', 'fee-revoke', { runId: late.runId, reason: '合成：客人不续房' }, km);
    expect(lateUndo.status).toBe(403);
    expect((await runs('F312')).at(-1)!.status).toBe('running');
    await finishAll('F312');
    await checkout('F312');
    expect((await runs('F312')).at(-1)!.status).toBe('ended');
    await clean('F312');
    await selfCheck();
  });

  await step('计费中的房下钟以后不自动转待清（FJ5）；没开始计费的照常自动转待清、不收房费', async () => {
    await rules({ autoDirtyMinutes: 20 });
    const [g] = await enter();
    const [h] = await enter();
    await register('F311', g!.tagCode, '01');
    await register('F312', h!.tagCode, '02');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await finishAll('F311');
    await finishAll('F312');
    await ageEnd('F311', 60);
    await ageEnd('F312', 60);
    const sweep = () => sweepAutoDirty({ sql: ctx.sql, config: ctx.config }, new Date());
    await sweep();
    await sweep();
    expect((await room('F311')).status).toBe('in_use');
    expect((await room('F311')).autoDirtyAt ?? null).toBeNull();
    expect((await room('F312')).status).toBe('dirty');
    expect(await feeLines(h!.visitId)).toEqual([]);
    await clean('F312');
    // 收银台：最后一位结账时按用的时间补差，房间转待清
    await age('F311', 150);
    const cp = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g!.visitId}`)).body as {
      visits: { visitId: number; roomFees: { amount: number }[] }[];
    };
    expect(cp.visits[0]!.roomFees.map((f) => f.amount)).toEqual([8800]);
    await pay(g!.visitId);
    expect((await feeLines(g!.visitId)).filter((l) => l.status === 'active').map((l) => l.amount)).toEqual([17600, 8800]);
    expect((await runs('F311')).at(-1)!.status).toBe('ended');
    expect((await room('F311')).status).toBe('dirty');
    await clean('F311');
    await selfCheck();
  });

  await step('关掉开关：新开的房回到原来的规矩，卡片上没有房费', async () => {
    const r = await rules({ newRoomFee: { enabled: false } });
    // 关掉留着打开的时刻（打开过的店结账还要照计费单收完在计费的房），打开着的这一段记下；再打开记新的时刻
    expect(r.newRoomFee).toEqual({ enabled: false, since: onSince, periods: [{ from: onSince, to: expect.any(String) }] });
    const again = await rules({ newRoomFee: { enabled: true } });
    expect(Date.parse(again.newRoomFee.since!)).toBeGreaterThan(Date.parse(onSince));
    const off2 = (await rules({ newRoomFee: { enabled: false } })).newRoomFee;
    expect(off2).toMatchObject({ enabled: false, since: again.newRoomFee.since });
    expect(off2.periods.map((x) => x.from)).toEqual([onSince, again.newRoomFee.since]);
    const [g] = await enter();
    await register('F311', g!.tagCode, '01');
    expect((await room('F311')).fee ?? null).toBeNull();
    const off = await act('F311', 'fee-start');
    expect([off.status, errCode(off)]).toEqual([422, 'NEW_ROOM_FEE_OFF']);
    await finishAll('F311');
    expect((await checkout('F311')).roomFee).toBeNull();
    await clean('F311');
  });
});

test('计费单补漏（Codex 审查 #686 合并后报的四条）', async ({ step }) => {
  const active = async (visitId: number) => (await feeLines(visitId)).filter((l) => l.status === 'active').map((l) => l.amount);

  await step('打开开关', async () => {
    expect((await rules({ newRoomFee: { enabled: true } })).newRoomFee.enabled).toBe(true);
  });

  // 拦的缺陷：留下的客人登记得晚于开始计费，按登记单推把在计费的单当成旧单——退房、结账不收余下的房费，还能重新开始计费把它冲掉
  await step('开始计费的那位单独换走：计费单留在原房接着算，留下的人退房照计费单补差、挂在他手牌上', async () => {
    const [g, h] = await enter(2);
    await register('F311', g!.tagCode, '01');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await register('F311', h!.tagCode, '02', true);
    const mv = await act('F311', 'move-guest', { visitId: g!.visitId, toSpaceId: spaceId.F312, note: '' });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect((await runs('F311')).at(-1)).toMatchObject({ status: 'running', visitId: g!.visitId });
    expect((await room('F311')).fee).toMatchObject({ status: 'running', amount: 17600 });
    expect(errCode(await act('F311', 'fee-start'))).toBe('FEE_RUNNING');
    expect(errCode(await act('F311', 'revoke', { reason: '开错了' }))).toBe('FEE_RUNNING');
    await age('F311', 150);
    await finishAll('F311');
    const p = await checkout('F311');
    expect(p.roomFee).toMatchObject({ mode: 'plan', amount: 8800, alreadyCharged: 17600, tagCode: h!.tagCode });
    expect(await active(h!.visitId)).toEqual([8800]);
    expect(await active(g!.visitId)).toEqual([17600]);
    expect((await runs('F311')).at(-1)!.status).toBe('ended');
    // 换去的那间没开始计费：照新规矩不收
    await finishAll('F312');
    expect((await checkout('F312')).roomFee).toBeNull();
    await clean('F311');
    await clean('F312');
    await selfCheck();
  });

  // 拦的缺陷：去掉按登记单推的核对以后，房间从别的路径空出来没收尾的计费单会被新开的房接着算
  await step('房间空了计费单却没收尾（模拟从别的路径空出来）：再开房时先收尾，新开的房不接着它算', async () => {
    const [g] = await enter();
    await register('F313', g!.tagCode, '03');
    expect((await act('F313', 'fee-start')).status).toBe(200);
    await finishAll('F313');
    const stale = (await runs('F313')).at(-1)!;
    await ctx.sql.begin(async (tx) => {
      await tx`UPDATE technician_sessions SET room_neutral = true WHERE space_id = ${spaceId.F313!}`;
      await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
      await tx`UPDATE room_registrations SET status = 'closed', closed_at = now(), closed_by = opened_by, close_kind = 'checkout', unpaid_cents = 0
               WHERE space_id = ${spaceId.F313!} AND status = 'open'`;
      await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
    });
    expect((await runs('F313')).at(-1)).toMatchObject({ id: stale.id, status: 'running' });
    await clean('F313');
    const [k] = await enter();
    await register('F313', k!.tagCode, '04');
    expect((await runs('F313')).find((x) => x.id === stale.id)!.status).toBe('ended');
    expect((await room('F313')).fee).toMatchObject({ status: 'off' });
    await age('F313', 150);
    await finishAll('F313');
    expect((await checkout('F313')).roomFee).toBeNull();
    expect(await active(k!.visitId)).toEqual([]);
    await clean('F313');
  });

  // 拦的缺陷：同房两位分开、同时结账时两边都以为对方还在、都不收房费，房间却空了、计费单收尾
  await step('同房的一位在结账（锁着他的登记单）：另一位的结账排队等，不各算各的', async () => {
    const [g, h] = await enter(2);
    await register('F311', g!.tagCode, '01');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await register('F311', h!.tagCode, '02', true);
    await age('F311', 150);
    await finishAll('F311');
    const ph = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${h!.visitId}`)).body as { totalAmount: number };
    let release!: () => void;
    let ready!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const locked = new Promise<void>((r) => (ready = r));
    // 另一个连接锁住 g 的登记单，就像 g 的结账正算到一半
    const holder = ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM room_registrations WHERE visit_id = ${g!.visitId} AND status = 'open' FOR UPDATE`;
      ready();
      await held;
    });
    await locked;
    const hReq = api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [h!.visitId],
      expectedTotal: ph.totalAmount,
      payments: [{ method: 'cash', amount: ph.totalAmount }],
    });
    const state = await Promise.race([hReq.then(() => 'done'), new Promise((r) => setTimeout(() => r('waiting'), 600))]);
    release();
    await holder;
    expect(state).toBe('waiting');
    const hr = await hReq;
    expect(hr.status, JSON.stringify(hr.body)).toBe(200);
    // g 是最后一位：结账时照计费单补差
    await pay(g!.visitId);
    expect(await active(g!.visitId)).toEqual([17600, 8800]);
    expect(await active(h!.visitId)).toEqual([]);
    expect((await runs('F311')).at(-1)!.status).toBe('ended');
    await clean('F311');
    await selfCheck();
  });

  // 拦的缺陷：退房挂的补差（或起开费）被本人 15 分钟内单条作废以后，计费单已经收尾，收银台不再补回来
  await step('计费单挂的房费不能单条作废（店员、店长都一样）：起开费、退房补差都拦', async () => {
    const [g] = await enter();
    await register('F312', g!.tagCode, '01');
    expect((await act('F312', 'fee-start')).status).toBe(200);
    const voidOf = (lineId: number, cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', `/api/frontdesk/lines/${lineId}/void`, { reason: '客人不续房' });
    const start = (await feeLines(g!.visitId)).find((l) => l.status === 'active')!;
    const v1 = await voidOf(start.id);
    expect([v1.status, errCode(v1)]).toEqual([422, 'ROOM_FEE_RUN_LINE']);
    await age('F312', 150);
    await finishAll('F312');
    await checkout('F312');
    const lines = (await feeLines(g!.visitId)).filter((l) => l.status === 'active');
    expect(lines.map((l) => l.amount)).toEqual([17600, 8800]);
    for (const cookie of [ctx.clerk, ctx.owner]) {
      const v = await voidOf(lines[1]!.id, cookie);
      expect([v.status, errCode(v)]).toEqual([422, 'ROOM_FEE_RUN_LINE']);
    }
    await pay(g!.visitId);
    expect(await active(g!.visitId)).toEqual([17600, 8800]);
    await clean('F312');
    await selfCheck();
  });

  // 拦的缺陷：关掉开关以后，打开着的时候开的、没开始计费的房退回旧规矩把整段补收
  await step('关掉开关以前开的房照新规矩收完（没开始计费的不收、关掉以后也能开始计费）；关掉以后开的房照旧规矩', async () => {
    const fee = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足浴房费', category: '房费', price: 6000 });
    const feeItem = fee.body.items.find((i: { name: string }) => i.name === '足浴房费').id as number;
    // 旧规矩：足浴下钟过了免费时长按小时 60 元（起步 60 分钟）
    await rules({ roomFees: [{ businessType: '足浴', enabled: true, feeItemId: feeItem, minMinutes: 60, stepMinutes: 30, capCents: 0 }] });
    const [g, k] = await enter(2);
    await register('F311', g!.tagCode, '01');
    await register('F313', k!.tagCode, '03');
    const off = (await rules({ newRoomFee: { enabled: false } })).newRoomFee;
    expect(off.enabled).toBe(false);
    expect(off.periods.at(-1)!.to).toBeTruthy();
    expect((await room('F311')).fee).toMatchObject({ status: 'off' });
    await finishAll('F311');
    await ageEnd('F311', 60);
    expect((await preview('F311')).roomFee).toBeNull();
    const cp = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g!.visitId}`)).body as { visits: { roomFees: unknown[] }[] };
    expect(cp.visits[0]!.roomFees).toEqual([]);
    await checkout('F311');
    expect(await active(g!.visitId)).toEqual([]);
    // 关掉以前开的还能开始计费、撤销计费
    expect((await act('F313', 'fee-start')).status).toBe(200);
    expect((await room('F313')).fee).toMatchObject({ status: 'running', amount: 17600 });
    expect((await act('F313', 'fee-revoke', { runId: (await room('F313')).fee!.runId, reason: '开关关了' })).status).toBe(200);
    await finishAll('F313');
    await ageEnd('F313', 60);
    expect((await checkout('F313')).roomFee).toBeNull();
    // 关掉以后开的房：照旧规矩收，不能开始计费
    const [h] = await enter();
    await register('F312', h!.tagCode, '02');
    expect((await room('F312')).fee ?? null).toBeNull();
    expect(errCode(await act('F312', 'fee-start'))).toBe('NEW_ROOM_FEE_OFF');
    await finishAll('F312');
    await ageEnd('F312', 60);
    expect((await preview('F312')).roomFee).toMatchObject({ mode: 'rule', amount: 6000 });
    await checkout('F312');
    for (const c of ['F311', 'F312', 'F313']) await clean(c);
    await rules({ roomFees: [] });
    await selfCheck();
  });
});

test('换付费人与日结敏感操作（3d-1，FJ31、FJ32、FJ41）', async ({ step }) => {
  const active = async (visitId: number) => (await feeLines(visitId)).filter((l) => l.status === 'active').map((l) => l.amount);
  const lock = (visitId: number) => api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [visitId] });
  const unlock = (visitId: number) => api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [visitId], reason: '客人加点' });
  const lastFeeEvent = async (code: string) =>
    (await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM space_room_events WHERE space_id = ${spaceId[code]!} AND kind = 'room_fee' ORDER BY id DESC LIMIT 1`)[0]!.detail;

  await step('打开开关', async () => {
    expect((await rules({ newRoomFee: { enabled: true } })).newRoomFee.enabled).toBe(true);
  });

  // 拦的缺陷：换了付费人，已挂的起开费留在原牌（原牌先走就把房费带走了），或两边都有（转一次多收一份），房间结束补差又挂回原牌
  await step('房费改挂房里另一位：已挂的起开费原条作废、新牌补一条同样的，房间结束的补差也挂新牌；重提同一个编号不重复转', async () => {
    const [g, h, k] = await enter(3);
    await register('F311', g!.tagCode, '01');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await register('F311', h!.tagCode, '02', true);
    const card = (await room('F311')).fee!;
    expect(card).toMatchObject({ status: 'running', payerVisitId: g!.visitId });
    // 没写原因、挂给原来那位、挂给不在这间房的都拒绝
    const noReason = await act('F311', 'fee-payer', { runId: card.runId, visitId: h!.visitId, reason: '' });
    expect(noReason.status).toBe(400);
    expect(errCode(await act('F311', 'fee-payer', { runId: card.runId, visitId: g!.visitId, reason: '朋友请客' }))).toBe('FEE_PAYER_SAME');
    expect(errCode(await act('F311', 'fee-payer', { runId: card.runId, visitId: k!.visitId, reason: '朋友请客' }))).toBe('FEE_PAYER_NOT_IN_ROOM');
    // 新牌锁了单（客人核对过预打单）不能往上挂
    expect((await lock(h!.visitId)).status).toBe(200);
    expect(errCode(await act('F311', 'fee-payer', { runId: card.runId, visitId: h!.visitId, reason: '朋友请客' }))).toBe('BILL_LOCKED');
    expect((await unlock(h!.visitId)).status).toBe(200);
    // 拦的缺陷：新付费人外出锁着牌，别人的房费照样转进他的账（锁牌外出期间不能挂账，Codex 审查 #699）
    const away = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${h!.visitId}/away-lock`, { clientKey: randomUUID(), minutes: null, deposit: null });
    expect(away.status, JSON.stringify(away.body)).toBe(200);
    expect(errCode(await act('F311', 'fee-payer', { runId: card.runId, visitId: h!.visitId, reason: '朋友请客' }))).toBe('TAG_AWAY_LOCKED');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${h!.visitId}/away-unlock`, { clientKey: randomUUID() })).status).toBe(200);
    // 拦的缺陷：免过房费的起开费原条作废、新牌补的那条没有折扣，客人反倒要付（转单也是先恢复原价再转）
    const startLine = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${g!.visitId}`)).body.lines.find(
      (l: { name: string; status: string }) => l.status === 'active' && l.name.includes('房费'),
    ) as { id: number; roomFee: { registrationId: number } };
    // 按摩合计到了今日过夜标准才能免：挂一项 ¥1 的康疗（按摩礼遇口径的板块），标准设 ¥1
    const spa = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成康疗', category: '康疗', price: 100 });
    const spaId = spa.body.items.find((i: { name: string }) => i.name === '合成康疗').id as number;
    const posted = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${g!.visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: spaId, quantity: 1 }], expectedTotal: 100 });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    await rules({ overnightStandard: 100 });
    const waived = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/room-fees/waive', {
      clientKey: randomUUID(),
      visitIds: [g!.visitId],
      registrationId: startLine.roomFee.registrationId,
      expectedAmount: 17600,
    });
    expect(waived.status, JSON.stringify(waived.body)).toBe(200);
    const blocked = await act('F311', 'fee-payer', { runId: card.runId, visitId: h!.visitId, reason: '朋友请客' });
    expect([blocked.status, errCode(blocked)]).toEqual([422, 'FEE_LINE_DISCOUNTED']);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${startLine.id}/discount/revoke`, { clientKey: randomUUID(), reason: '合成恢复' })).status).toBe(200);
    await rules({ overnightStandard: 0 });
    const gBefore = (await bill(g!.visitId)).bill.amountCents;
    const hBefore = (await bill(h!.visitId)).bill.amountCents;
    const body = { clientKey: randomUUID(), expectedVersion: (await room('F311')).version, runId: card.runId, visitId: h!.visitId, reason: '朋友请客' };
    const r1 = await api(ctx.app, ctx.clerk, 'POST', on('F311', 'fee-payer'), body);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    // 结果待确认：原样重提同一个编号，不再转一次
    expect((await api(ctx.app, ctx.clerk, 'POST', on('F311', 'fee-payer'), body)).status).toBe(200);
    expect(await active(g!.visitId)).toEqual([]);
    expect(await active(h!.visitId)).toEqual([17600]);
    expect((await feeLines(g!.visitId)).find((l) => l.status === 'voided')!.voidReason).toBe(`换付费人：改挂手牌 ${h!.tagCode}，朋友请客`);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(gBefore - 17600);
    expect((await bill(h!.visitId)).bill.amountCents).toBe(hBefore + 17600);
    expect((await runs('F311')).at(-1)).toMatchObject({ status: 'running', visitId: h!.visitId });
    expect((await room('F311')).fee).toMatchObject({ status: 'running', payerVisitId: h!.visitId, amount: 17600 });
    expect(await lastFeeEvent('F311')).toMatchObject({ feeAction: 'payer', from: g!.tagCode, tag: h!.tagCode, amount: 17600, kept: 0 });
    expect((await history('F311')).rows.some((x) => x.text.includes(`换付费人 · 房费从手牌 ${g!.tagCode} 改挂 ${h!.tagCode}`))).toBe(true);
    // 转过去的房费照样不能单条作废（与计费单挂的一样）
    const moved = (await feeLines(h!.visitId)).find((l) => l.status === 'active')!;
    expect(errCode(await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${moved.id}/void`, { reason: '客人不续房' }))).toBe('ROOM_FEE_RUN_LINE');
    await age('F311', 150);
    await finishAll('F311');
    const p = await checkout('F311');
    expect(p.roomFee).toMatchObject({ mode: 'plan', amount: 8800, alreadyCharged: 17600, tagCode: h!.tagCode });
    expect(await active(h!.visitId)).toEqual([17600, 8800]);
    expect(await active(g!.visitId)).toEqual([]);
    await clean('F311');
    await selfCheck();
  });

  // 拦的缺陷：原牌已经结账离店，换付费人还去作废它账上已经收了钱的那条（或整个拒绝，留下的客人换不了）
  await step('原牌已经结账离店：已收的照旧不转，只改以后的；补差挂新牌', async () => {
    const [g, h] = await enter(2);
    await register('F312', g!.tagCode, '01');
    expect((await act('F312', 'fee-start')).status).toBe(200);
    await register('F312', h!.tagCode, '02', true);
    await finishAll('F312');
    await pay(g!.visitId);
    const card = (await room('F312')).fee!;
    expect(card).toMatchObject({ status: 'running', payerVisitId: g!.visitId });
    const r = await act('F312', 'fee-payer', { runId: card.runId, visitId: h!.visitId, reason: '先走的那位买过单' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await active(g!.visitId)).toEqual([17600]);
    expect(await active(h!.visitId)).toEqual([]);
    expect(await lastFeeEvent('F312')).toMatchObject({ feeAction: 'payer', amount: 0, kept: 17600 });
    await age('F312', 150);
    const p = await checkout('F312');
    expect(p.roomFee).toMatchObject({ amount: 8800, alreadyCharged: 17600, tagCode: h!.tagCode });
    expect(await active(h!.visitId)).toEqual([8800]);
    await clean('F312');
    await selfCheck();
  });

  // 拦的缺陷：撤销计费、换付费人不进日结的敏感操作，店主看不到谁把房费作废了、挪到了谁的牌上
  await step('撤销计费（换过付费人的作废新牌上的那条）、换付费人进日结敏感操作，按经办人分', async () => {
    const [g, h] = await enter(2);
    await register('F313', g!.tagCode, '03');
    expect((await act('F313', 'fee-start')).status).toBe(200);
    await register('F313', h!.tagCode, '04', true);
    const runId = (await room('F313')).fee!.runId;
    expect((await act('F313', 'fee-payer', { runId, visitId: h!.visitId, reason: '换人买单' })).status).toBe(200);
    expect((await act('F313', 'fee-revoke', { runId, reason: '客人不用房' })).status).toBe(200);
    expect(await active(h!.visitId)).toEqual([]);
    expect(await active(g!.visitId)).toEqual([]);
    expect((await room('F313')).fee).toMatchObject({ status: 'off', payerVisitId: null });
    const date = (await board()).businessDate;
    const rep = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${date}`)).body as SensitiveOpsReport;
    const revokes = rep.groups.find((x) => x.kind === 'room_fee_revoke')!;
    const payers = rep.groups.find((x) => x.kind === 'room_fee_payer')!;
    // 同一个营业日前面几组也撤销过计费，按原因挑这一次；换付费人只有这一组的三次（转 17600、原牌已结账没转、转 17600）
    const mine = revokes.items.filter((i) => i.description.includes('客人不用房'));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ amount: 17600, staffName: expect.any(String), staffId: expect.any(Number) });
    expect(mine[0]!.description).toContain(`房费挂手牌 ${h!.tagCode}`);
    expect(mine[0]!.docNo).toBeTruthy();
    expect(payers.items.map((i) => i.amount)).toEqual([17600, 0, 17600]);
    expect(payers.amount).toBe(35200);
    expect(payers.items[1]!.description).toContain('原牌已结账的 ¥176.00 没转');
    expect(payers.items[2]!.description).toContain(`房费从手牌 ${g!.tagCode} 改挂 ${h!.tagCode}`);
    expect(rep.byStaff.some((s) => s.kinds.some((k) => k.kind === 'room_fee_payer' && k.count === 3))).toBe(true);
    await finishAll('F313');
    await checkout('F313');
    await clean('F313');
    await selfCheck();
  });
});

test('超过 15 分钟撤销计费的当场授权（3d-2，FJ13）', async ({ step }) => {
  const authorize = (scope: Record<string, unknown>, username = 'fduty', cookie = ctx.clerk) =>
    api(ctx.app, cookie, 'POST', '/api/auth/authorize', { username, password: PASSWORD, purpose: 'room_fee_revoke', scope });
  const grantRow = async (id: string) => (await ctx.sql<{ usedAt: string | null; usedRef: string | null }[]>`SELECT used_at, used_ref FROM auth_grants WHERE id = ${id}`)[0]!;
  let clerk2 = '';
  let km = '';

  await step('打开开关，备一位值班经理、一位店员、一位没有「钟房派钟」、靠「房间调度」撤销计费的康美部员工', async () => {
    expect((await rules({ newRoomFee: { enabled: true } })).newRoomFee.enabled).toBe(true);
    await createStaff(ctx.sql, { username: 'fduty', displayName: '值班小梅', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
    await createStaff(ctx.sql, { username: 'fclerk2', displayName: '收银小二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    clerk2 = await login(ctx.app, 'fclerk2');
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'km_grant', displayName: 'km_grant', position: 'kangmei.staff', password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'km_grant'`;
    km = await login(ctx.app, 'km_grant');
  });

  // 拦的缺陷：授权不绑这张计费单与原因（拿一张授权撤别的房、改了原因照撤），授权给了别人也能用、用过还能再用，
  // 撤销没成授权却用掉了；超时撤销只看见经办人、看不见是谁授权的
  await step('15 分钟内不用授权；超过了店员不带授权拒，值班经理授权以后撤成，授权只能这一张、这个原因、本人用一次', async () => {
    const [g] = await enter();
    await register('F312', g!.tagCode, '01');
    expect((await act('F312', 'fee-start')).status).toBe(200);
    const runId = (await room('F312')).fee!.runId!;
    const scope = { spaceId: spaceId.F312, runId, reason: '客人临时不用房' };
    expect(errCode(await authorize(scope))).toBe('GRANT_NOT_NEEDED');
    await age('F312', 20);
    // 值班经理以上自己能撤的不用授权
    expect(errCode(await authorize(scope, 'fduty', ctx.owner))).toBe('GRANT_NOT_NEEDED');
    const bare = await act('F312', 'fee-revoke', { runId, reason: '客人临时不用房' });
    expect([bare.status, errCode(bare)]).toEqual([403, 'FEE_REVOKE_NEEDS_GRANT']);
    // 申请人撤销不了计费的申请不了（康美部去掉「房间调度」：钟房派钟、房间调度都没有）；授权人是店员（岗位不够）、计费单不对
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.dispatch'] })} WHERE username = 'km_grant'`;
    expect((await authorize(scope, 'fduty', km)).status).toBe(403);
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({})} WHERE username = 'km_grant'`;
    expect(errCode(await authorize(scope, 'fclerk2'))).toBe('AUTH_NOT_ALLOWED');
    expect(errCode(await authorize({ ...scope, runId: runId + 999 }))).toBe('FEE_NOT_RUNNING');
    const granted = await authorize(scope);
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    expect(granted.body.scope).toMatchObject({ spaceId: spaceId.F312, runId, reason: '客人临时不用房' });
    expect(granted.body.scope.minutes).toBeGreaterThanOrEqual(20);
    expect(granted.body.scope.room).toContain('F312');
    const grantId = granted.body.grantId as string;
    // 改了原因、换一位店员拿去用：都拒，计费照旧、授权没用掉
    const otherReason = await act('F312', 'fee-revoke', { runId, reason: '别的原因', grantId });
    expect([otherReason.status, errCode(otherReason)]).toEqual([422, 'GRANT_SCOPE']);
    const otherClerk = await act('F312', 'fee-revoke', { runId, reason: '客人临时不用房', grantId }, clerk2);
    expect([otherClerk.status, errCode(otherClerk)]).toEqual([422, 'GRANT_INVALID']);
    expect((await room('F312')).fee).toMatchObject({ status: 'running', runId });
    expect((await grantRow(grantId)).usedAt).toBeNull();
    // 带授权撤成；重提同一个编号不重复作废
    const body = { clientKey: randomUUID(), expectedVersion: (await room('F312')).version, runId, reason: '客人临时不用房', grantId };
    const ok = await api(ctx.app, ctx.clerk, 'POST', on('F312', 'fee-revoke'), body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', on('F312', 'fee-revoke'), body)).status).toBe(200);
    expect(await feeLines(g!.visitId)).toEqual([expect.objectContaining({ status: 'voided', amount: 17600, voidReason: '撤销计费：客人临时不用房（值班小梅授权）' })]);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(19800);
    expect((await runs('F312')).at(-1)).toMatchObject({ status: 'revoked', revokeReason: '客人临时不用房' });
    expect(await grantRow(grantId)).toMatchObject({ usedAt: expect.anything(), usedRef: `room_fee_revoke:${body.clientKey}` });
    const [audit] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'room_fee_revoke' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ late: true, amount: 17600, approverName: '值班小梅', approverId: expect.any(Number) });
    expect((await history('F312')).rows.some((x) => x.kind === 'room_fee' && x.text.startsWith('撤销计费') && x.text.includes('值班小梅当场授权'))).toBe(true);
    // 用过的授权不能再用（另一间开始计费、过了 15 分钟）
    const [h] = await enter();
    await register('F313', h!.tagCode, '02');
    expect((await act('F313', 'fee-start')).status).toBe(200);
    await age('F313', 20);
    const reused = await act('F313', 'fee-revoke', { runId: (await room('F313')).fee!.runId, reason: '客人临时不用房', grantId });
    expect([reused.status, errCode(reused)]).toEqual([422, 'GRANT_USED']);
    expect((await room('F313')).fee).toMatchObject({ status: 'running' });
    // 康美部靠「房间调度」撤销计费（店主 2026-12-16「计费也给康美部」，docs/CRM_ROOM_FLOW.md 第 64 节）：超过 15 分钟同样不带授权拒，
    // 请值班经理当场授权以后撤成；授权里只有房间、计费单、分钟数与原因（看不到客人），只给申请的本人用；经办人记康美部、授权人照写
    const run313 = (await room('F313')).fee!.runId!;
    const kmBare = await act('F313', 'fee-revoke', { runId: run313, reason: '康美部客人改约' }, km);
    expect([kmBare.status, errCode(kmBare)]).toEqual([403, 'FEE_REVOKE_NEEDS_GRANT']);
    const kmGrant = await authorize({ spaceId: spaceId.F313, runId: run313, reason: '康美部客人改约' }, 'fduty', km);
    expect(kmGrant.status, JSON.stringify(kmGrant.body)).toBe(200);
    expect(Object.keys(kmGrant.body.scope as object).sort()).toEqual(['minutes', 'reason', 'room', 'runId', 'spaceId']);
    const kmGrantId = kmGrant.body.grantId as string;
    const kmByClerk = await act('F313', 'fee-revoke', { runId: run313, reason: '康美部客人改约', grantId: kmGrantId });
    expect([kmByClerk.status, errCode(kmByClerk)]).toEqual([422, 'GRANT_INVALID']);
    const kmOk = await act('F313', 'fee-revoke', { runId: run313, reason: '康美部客人改约', grantId: kmGrantId }, km);
    expect(kmOk.status, JSON.stringify(kmOk.body)).toBe(200);
    expect(await feeLines(h!.visitId)).toEqual([expect.objectContaining({ status: 'voided', amount: 17600, voidReason: '撤销计费：康美部客人改约（值班小梅授权）' })]);
    expect((await runs('F313')).at(-1)).toMatchObject({ status: 'revoked', revokeReason: '康美部客人改约' });
    const [kmAudit] = await ctx.sql<{ staffId: number; detail: Record<string, unknown> }[]>`
      SELECT staff_id, detail FROM audit_logs WHERE action = 'room_fee_revoke' ORDER BY id DESC LIMIT 1`;
    const [kmRow] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'km_grant'`;
    expect(Number(kmAudit!.staffId)).toBe(Number(kmRow!.id));
    expect(kmAudit!.detail).toMatchObject({ late: true, amount: 17600, reason: '康美部客人改约', approverName: '值班小梅' });
    expect((await grantRow(kmGrantId)).usedAt).not.toBeNull();
    await selfCheck();
  });

  // 拦的缺陷：日结的敏感操作里超时撤销只写经办人，店主看不到是哪位经理放行的
  await step('日结敏感操作写明授权人', async () => {
    const date = (await board()).businessDate;
    const rep = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${date}`)).body as SensitiveOpsReport;
    const mine = rep.groups.find((x) => x.kind === 'room_fee_revoke')!.items.filter((i) => i.description.includes('客人临时不用房'));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.amount).toBe(17600);
    expect(mine[0]!.description).toContain('超过 15 分钟');
    expect(mine[0]!.description).toContain('值班小梅当场授权');
    for (const code of ['F312', 'F313']) {
      await finishAll(code);
      await checkout(code);
      await clean(code);
    }
    await selfCheck();
  });
});

// JG50（店主 2026-12-17）：按摩类一间一份房费——计费中最后一位换到有人的房。
// 拦的缺陷：换到正在计费的房时原来那间的房费漏收、或两边都收；换到没在计费的房时计费单丢了、或那间又另开一张
test('计费中最后一位换到有人的房（JG50）', async ({ step }) => {
  const active = async (visitId: number) => (await feeLines(visitId)).filter((l) => l.status === 'active').map((l) => l.amount);

  await step('换去的房正在计费：原来那间先给前台看房费、结到现在挂他，计费单收尾；过去以后算在那一份里，不另收', async () => {
    const [g, h] = await enter(2);
    await register('F311', g!.tagCode, '01');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await finishAll('F311');
    await register('F312', h!.tagCode, '02');
    expect((await act('F312', 'fee-start')).status).toBe(200);
    await age('F311', 150);
    const body = { visitId: g!.visitId, toSpaceId: spaceId.F312, note: '' };
    const ask = await act('F311', 'move-guest', body);
    expect([ask.status, errCode(ask)]).toEqual([422, 'ROOM_FEE_CONFIRM']);
    const fee = (ask.body as { error: { details: { roomFee: number } } }).error.details.roomFee;
    expect(fee).toBe(8800);
    expect(errCode(await act('F311', 'move-guest', { ...body, seenRoomFee: fee + 1 }))).toBe('ROOM_FEE_CHANGED');
    const mv = await act('F311', 'move-guest', { ...body, seenRoomFee: fee });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect(await active(g!.visitId)).toEqual([17600, 8800]);
    expect((await runs('F311')).at(-1)!.status).toBe('ended');
    expect((await runs('F312')).filter((r) => r.status === 'running')).toEqual([expect.objectContaining({ visitId: h!.visitId })]);
    // 那一间退房：照它那一张收（挂开始计费的 h），g 不再另收
    await finishAll('F312');
    const p = await checkout('F312');
    expect(p.roomFee?.tagCode ?? h!.tagCode).toBe(h!.tagCode);
    expect(await active(g!.visitId)).toEqual([17600, 8800]);
    await clean('F311');
    await clean('F312');
    await selfCheck();
  });

  await step('换去的房有人、没在计费：计费单整张跟过去接着算，那间不再另开', async () => {
    const [g, h] = await enter(2);
    await register('F311', g!.tagCode, '03');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await finishAll('F311');
    await register('F313', h!.tagCode, '04');
    const run = (await runs('F311')).at(-1)!;
    // 没在计费的不用看房费
    const mv = await act('F311', 'move-guest', { visitId: g!.visitId, toSpaceId: spaceId.F313, note: '' });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect((await runs('F313')).at(-1)).toMatchObject({ id: run.id, status: 'running', visitId: g!.visitId });
    expect(errCode(await act('F313', 'fee-start'))).toBe('FEE_RUNNING');
    expect(await active(g!.visitId)).toEqual([17600]);
    await finishAll('F313');
    await checkout('F313');
    expect((await runs('F313')).at(-1)!.status).toBe('ended');
    await clean('F311');
    await clean('F313');
    await selfCheck();
  });
});

// 收银台算的房态房费与限部门的折扣券（主线 2026-12-17，与 #803 客房同一个缺陷）：结账时房态房费那一行要在记收款之后才挂。
// 拦的缺陷：先挂房费再记收款，券按挂上以后的明细重算，比核对时多出房费那一行的折扣，整笔报「券额变了」（COUPON_AMOUNT_CHANGED），刷新也过不去
test('收银台房态房费与限「客房」的折扣券', async ({ step }) => {
  await step('打开开关，会员带一张限「客房」的八折券，开房开始计费、超时；收银台结账用券照核对时的金额收，房费照收', async () => {
    expect((await rules({ newRoomFee: { enabled: true } })).newRoomFee.enabled).toBe(true);
    const member = await createMember(ctx, '房费券会员', '19900008811');
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', {
      clientKey: randomUUID(),
      validity: 'days',
      validDays: 30,
      name: '客房八折（合成）',
      kind: 'discount',
      ratePercent: 80,
      scope: 'categories',
      scopeCategories: ['客房'],
    });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const issued = await api(ctx.app, ctx.owner, 'POST', `/api/members/${member.id}/coupons`, { clientKey: randomUUID(), templateId: t.body.id, quantity: 1, reason: '合成用例' });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    tagNo += 1;
    const tagCode = `F${String(tagNo).padStart(3, '0')}`;
    const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female', memberId: member.id }] });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const visitId = v.body.visits[0].id as number;
    await register('F311', tagCode, '01');
    expect((await act('F311', 'fee-start')).status).toBe(200);
    await age('F311', 150);
    await finishAll('F311');
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as {
      totalAmount: number;
      storeCoupons: { code: string; usable: boolean; amount: number; templateName: string }[];
    };
    const coupon = p.storeCoupons.find((c) => c.templateName === '客房八折（合成）')!;
    // 开始计费时挂的起开 176 打八折抵 35.2；结账时才挂的超时 88 不进券的抵扣（与预览一致）
    expect(coupon).toMatchObject({ usable: true, amount: 3520 });
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: p.totalAmount,
      payments: [
        { method: 'store_coupon', code: coupon.code, amount: coupon.amount },
        { method: 'cash', amount: p.totalAmount - coupon.amount },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await feeLines(visitId)).filter((l) => l.status === 'active').map((l) => l.amount)).toEqual([17600, 8800]);
    await clean('F311');
    await selfCheck();
  });
});

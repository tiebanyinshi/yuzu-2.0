// 房态功能优化（店主 2026-12-11《房态功能优化需求开发文档》+ 追加三条，docs/CRM_ROOM_FLOW.md 第 32–37 节）的服务端用例：
//   追加第 1 条：技师刚下钟也能马上转待清（走退房，不等自动转待清）；
//   追加第 2、3 条：退房按导入的房间价格（足浴房）结房费，超时提示，不看过金额不许退，记进客人消费、收银台不再另收；
//     同房加人先登记的那位先在收银台结了房费的，退房按整段算、只补差；
//   需求 2 客人提醒（到点推送、完成、未处理的「待处理」）；需求 3 提成人 / 扩钟人已于 2026-12-19 按店主决定下线；
//   需求 5 拆项；需求 6 VIP 队列；需求 7 待清房指派与一键均分（店主 2026-12-14 起派给当天的查房员；同一天第二次改成待清派清房员、待查派查房员，细的在 room-inspectors.test.ts、room-inspect.test.ts）；需求 9 记录查询与导出；需求 10 不加入自动排房的房间（规则）。
// 全部是合成数据；时间用改库里的时刻模拟。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { test } from './steps';
import type { VisitDetail } from '../src/shared/frontdesk';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { InspectorBoard, RoomRecordsResult } from '../src/shared/room-center-1211';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { sweepRoomReminders } from '../src/server/modules/room-reminders';
import { createStaff } from '../src/server/modules/staff';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let towel = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S501,SPA,2,合成SPA 甲,,合成 S501,',
  'L3,S,S502,SPA,2,合成SPA 乙,,合成 S502,',
  'L3,S,S503,SPA,2,合成SPA 丙,,合成 S503,',
  'L3,F,F511,足浴,2,合成足浴甲,,合成 F511,',
  'L3,F,F512,足浴,2,合成足浴乙,,合成 F512,',
].join('\r\n');

const board = async (cookie = ctx.clerk) => (await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const enter = async (n = 1) => {
  const guests = Array.from({ length: n }, () => {
    tagNo += 1;
    return { tagCode: `V${String(tagNo).padStart(3, '0')}`, zone: 'female' as const };
  });
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.visits as { id: number }[]).map((v, i) => ({ visitId: v.id, tagCode: guests[i]!.tagCode }));
};
const register = (code: string, body: Record<string, unknown>, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', on(code, 'register'), {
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
const act = async (code: string, action: string, body: Record<string, unknown> = {}, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
const post = (code: string, action: string, body: Record<string, unknown>, cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', on(code, action), { clientKey: randomUUID(), ...body });
const visit = async (visitId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body as VisitDetail;
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
const finishAll = async (code: string) => {
  for (const g of (await room(code)).guests) for (const s of g.sessions) if (s.status !== 'done') expect((await finish(s.id)).status).toBe(200);
};
const preview = async (code: string) => (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
const checkout = async (code: string) => {
  const p = await preview(code);
  return act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee && p.roomFee.amount > 0 ? p.roomFee.amount : null });
};
const rules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomCenterRules;
};
/** 记录按门店时区的自然日查。用例里的时刻在「现在」前后一小时内：深夜 23 点以后会跨过零点，零点到营业日切换（6 点）之间营业日还是昨天，
 *  只查营业日当天的话这两段时间跑会少几条（合并列车 2026-12-11 23:07 撞上），所以按门店的自然日前后各查一天（每个用例文件是新库，查宽了不会多出别的） */
const records = async (kind: string, extra: Record<string, string> = {}) => {
  const day = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.calendarToday as string;
  const near = (n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const q = new URLSearchParams({ kind, from: near(-1), to: near(1), ...extra });
  const r = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/list?${q}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomRecordsResult;
};
/** 把这间房里的登记往前挪（登记时刻有触发器拦着，测试里临时关掉用户触发器） */
const ageRegistration = (code: string, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
    await tx`UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE space_id = ${spaceId[code]!} AND status = 'open'`;
    await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
  });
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
const tidy = async (code: string) => {
  await finishAll(code);
  if ((await preview(code)).guests.length) expect((await checkout(code)).status).toBe(200);
  if ((await room(code)).status === 'dirty') expect((await act(code, 'cleaned')).status).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'V', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '毛巾', category: '杂项', price: 500 });
  towel = t.body.items.find((i: { name: string }) => i.name === '毛巾').id;
  for (const no of ['01', '02', '03']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    tech[no] = r.body.technicians.find((x: { techNo: string }) => x.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 到房核对（8.2.37）关掉：这里测的是开房即上钟的流程
  await rules({ tagCheck: false });
});
afterAll(async () => ctx.close());

describe('追加第 1 条：技师刚下钟也能马上转待清', () => {
  it('钟都做完了：标待清提示走退房；退房马上转待清，不等自动转待清的分钟数', async () => {
    const [g] = await enter();
    expect((await register('S501', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    // 还在钟上：退房拦下
    expect((await checkout('S501')).body.error.code).toBe('SESSION_RUNNING');
    await finishAll('S501');
    // 刚下钟：房间还是在用（自动转待清要等后台设的分钟数）；直接标待清说明怎么做
    expect((await room('S501')).status).toBe('in_use');
    const dirty = await act('S501', 'dirty');
    expect(dirty.body.error.code).toBe('ROOM_NOT_FREE');
    expect(dirty.body.error.message).toContain('退房');
    // 退房：马上待清
    expect((await checkout('S501')).status).toBe(200);
    expect((await room('S501')).status).toBe('dirty');
    expect((await act('S501', 'cleaned')).status).toBe(200);
  });
});

test('追加第 2、3 条：按导入的房间价格结房费（足浴房）', async ({ step }) => {
  await step('超过规定时间提示；不看过金额不许退；记进客人消费；收银台不再另收；关掉以后不按价目表', async () => {
    // 在用的价目表里「房间价格」：足浴房 399 元含 2 小时，超时 199 元 / 小时，封顶 999，写了房号 F511
    const [set] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
      VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${ctx.sql.array(['F511'])}, 1)`;
    const [g] = await enter();
    expect((await register('F511', { tagCode: g!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    await finishAll('F511');
    // 刚开房：起步价
    expect((await preview('F511')).roomFee).toMatchObject({ mode: 'catalog', amount: 39900, overMinutes: 0, tagCode: g!.tagCode });
    // 开房 3 小时 5 分：超过规定时间（2 小时 + 宽限 10 分钟）55 分钟，加一段超时价
    await ageRegistration('F511', 185);
    const p = await preview('F511');
    expect(p.roomFee).toMatchObject({ mode: 'catalog', amount: 59800, includedMinutes: 120, priceText: '¥399 / 2 小时起，超时 ¥199 / 1 小时，封顶 ¥999' });
    expect(p.roomFee!.overMinutes).toBeGreaterThanOrEqual(55);
    // 不带看过的房费：不许直接退，提示超时
    const blocked = await act('F511', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('ROOM_FEE_CONFIRM');
    expect(blocked.body.error.message).toContain('已超过规定时间');
    expect((await room('F511')).status).toBe('in_use');
    // 看过金额：退房、房费记进这位客人的消费
    expect((await act('F511', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: 59800 })).status).toBe(200);
    expect((await room('F511')).status).toBe('dirty');
    const v = await visit(g!.visitId);
    expect(v.lines.filter((l) => l.status === 'active' && l.name.includes('房费')).map((l) => l.amount)).toEqual([59800]);
    // 收银台：已经在账上，不另算
    const cp = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g!.visitId}`)).body as { visits: { roomFees: unknown[] }[] };
    expect(cp.visits[0]!.roomFees).toEqual([]);
    expect((await act('F511', 'cleaned')).status).toBe(200);

    // 关掉「按导入的房间价格」：没设房费规则的不收
    await rules({ roomPrice: { enabled: false, graceMinutes: 10 } });
    const [h] = await enter();
    expect((await register('F511', { tagCode: h!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    await finishAll('F511');
    await ageRegistration('F511', 200);
    expect((await preview('F511')).roomFee?.amount ?? 0).toBe(0);
    await tidy('F511');
    await rules({ roomPrice: { enabled: true, graceMinutes: 10 } });
    await ctx.sql`UPDATE price_catalog_sets SET status = 'retired', retired_at = now() WHERE id = ${set!.id}`;
  });
  await step('同房加人：先登记的那位先在收银台结了房费，退房按整段算、只补还没收的（不重复收起步价）', async () => {
    const [set] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表二', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
      VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${ctx.sql.array(['F512'])}, 1)`;
    const [a, b] = await enter(2);
    expect((await register('F512', { tagCode: a!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    const joined = await register('F512', { tagCode: b!.tagCode, technicianId: tech['03'], join: true });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    await finishAll('F512');
    // 两位的登记（含先结账走了的那张）一起往前挪
    const shift = (minutes: number) =>
      ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
        await tx`
          UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}), closed_at = closed_at - make_interval(mins => ${minutes})
          WHERE space_id = ${spaceId.F512!} AND visit_id IN ${tx([a!.visitId, b!.visitId])}`;
        await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
      });
    await shift(185);
    // A 先到收银台结账：这一段的房费（起步 + 一段超时）记在 A 身上
    await pay(a!.visitId);
    const roomLines = async (visitId: number) => (await visit(visitId)).lines.filter((l) => l.status === 'active' && l.name.includes('房费')).map((l) => l.amount);
    expect(await roomLines(a!.visitId)).toEqual([59800]);
    // B 还在房里：这一段已经收过，退房不再收
    const p0 = await preview('F512');
    expect(p0.guests.map((g) => g.tagCode)).toEqual([b!.tagCode]);
    expect(p0.roomFee).toMatchObject({ amount: 0, alreadyCharged: 59800 });
    // 又过了 1 小时：整段 ¥797（起步 + 两段超时），扣掉已收的 ¥598，只补 ¥199，记到 B
    await shift(60);
    const p1 = await preview('F512');
    expect(p1.roomFee).toMatchObject({ mode: 'catalog', amount: 19900, alreadyCharged: 59800, tagCode: b!.tagCode });
    expect((await checkout('F512')).status).toBe(200);
    expect(await roomLines(b!.visitId)).toEqual([19900]);
    expect((await visit(b!.visitId)).lines.find((l) => l.name.includes('房费'))!.name).toContain('补差');
    // B 到收银台：不再另算
    const cp = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${b!.visitId}`)).body as { visits: { roomFees: unknown[] }[] };
    expect(cp.visits[0]!.roomFees).toEqual([]);
    expect((await act('F512', 'cleaned')).status).toBe(200);
    await ctx.sql`UPDATE price_catalog_sets SET status = 'retired', retired_at = now() WHERE id = ${set!.id}`;
  });

  // 验收 2026-12-11 P1 catalog-room-fee-join-cashier-undercharge（v8.4.104 #428 起）：后来的那位不在房态点退房、直接到收银台结账，
  // 原来整张跳过，整段只收先结账那位的 598；与先点退房（补 199、合计 797）不一样。收银台结完房间就空了的，按整段算、只补差
  await step('同房加人：先登记的那位先结了账，后来的那位不点退房、直接到收银台结账：同样补 ¥199、合计 ¥797；两位一起结账只收一段', async () => {
    const [set] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表三', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
      VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${ctx.sql.array(['F512'])}, 1)`;
    const roomLines = async (visitId: number) => (await visit(visitId)).lines.filter((l) => l.status === 'active' && l.name.includes('房费'));
    const shift = (ids: number[], minutes: number) =>
      ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
        await tx`
          UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}), closed_at = closed_at - make_interval(mins => ${minutes})
          WHERE space_id = ${spaceId.F512!} AND visit_id IN ${tx(ids)}`;
        await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
      });
    const cashierFees = async (visitId: number) =>
      ((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as { visits: { roomFees: { amount: number }[] }[] }).visits[0]!.roomFees.map((f) => f.amount);
    // 这间房前面几轮已经结束的登记挪到三天前：这里把新登记往前挪了几个小时，不挪会与刚结束的那几张在时间上连成一段（真实的时序里不会）
    const retireEarlier = () =>
      ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
        await tx`
          UPDATE room_registrations SET opened_at = opened_at - interval '3 days', closed_at = closed_at - interval '3 days'
          WHERE space_id = ${spaceId.F512!} AND status = 'closed'`;
        await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
      });

    await retireEarlier();
    const [a, b] = await enter(2);
    expect((await register('F512', { tagCode: a!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await register('F512', { tagCode: b!.tagCode, technicianId: tech['03'], join: true })).status).toBe(200);
    await finishAll('F512');
    await shift([a!.visitId, b!.visitId], 185);
    // 3 小时 5 分：A 先到收银台结账，收 598
    await pay(a!.visitId);
    expect((await roomLines(a!.visitId)).map((l) => l.amount)).toEqual([59800]);
    // B 在房里再待 1 小时，不点退房、直接到收银台：B 是房里最后一位，这次结完房间就空了——按整段算（¥797），扣掉 A 已收的 ¥598
    await shift([a!.visitId, b!.visitId], 60);
    expect(await cashierFees(b!.visitId)).toEqual([19900]);
    await pay(b!.visitId);
    const bLines = await roomLines(b!.visitId);
    expect(bLines.map((l) => l.amount)).toEqual([19900]);
    expect(bLines[0]!.name).toContain('补差');
    expect([...(await roomLines(a!.visitId)), ...bLines].reduce((n, l) => n + l.amount, 0)).toBe(79700);
    expect((await room('F512')).status).toBe('dirty');
    expect((await act('F512', 'cleaned')).status).toBe(200);

    // 两位一起到收银台结账（房间结束）：只收一段 598，记在先登记的那位，不各收一份
    await retireEarlier();
    const [c, d] = await enter(2);
    expect((await register('F512', { tagCode: c!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await register('F512', { tagCode: d!.tagCode, technicianId: tech['03'], join: true })).status).toBe(200);
    await finishAll('F512');
    await shift([c!.visitId, d!.visitId], 185);
    const both = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${c!.visitId},${d!.visitId}`)).body;
    const fees = (both.visits as { visitId: number; roomFees: { amount: number }[] }[]).flatMap((v) => v.roomFees.map((f) => [Number(v.visitId), f.amount]));
    expect(fees).toEqual([[c!.visitId, 59800]]);
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [c!.visitId, d!.visitId],
      expectedTotal: both.totalAmount,
      payments: [{ method: 'cash', amount: both.totalAmount }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await roomLines(c!.visitId)).map((l) => l.amount)).toEqual([59800]);
    expect(await roomLines(d!.visitId)).toEqual([]);
    expect((await act('F512', 'cleaned')).status).toBe(200);

    // 后来的那位先走（先登记的还在房里）：照旧不收，留给房间结束；先登记的那位最后到收银台结账收整段（不少收、不多收）
    await retireEarlier();
    const [e, f] = await enter(2);
    expect((await register('F512', { tagCode: e!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await register('F512', { tagCode: f!.tagCode, technicianId: tech['03'], join: true })).status).toBe(200);
    await finishAll('F512');
    await shift([e!.visitId, f!.visitId], 185);
    expect(await cashierFees(f!.visitId)).toEqual([]);
    await pay(f!.visitId);
    await shift([e!.visitId, f!.visitId], 60);
    expect(await cashierFees(e!.visitId)).toEqual([79700]);
    await pay(e!.visitId);
    expect((await roomLines(e!.visitId)).map((l) => l.amount)).toEqual([79700]);
    expect(await roomLines(f!.visitId)).toEqual([]);
    expect((await act('F512', 'cleaned')).status).toBe(200);
    await ctx.sql`UPDATE price_catalog_sets SET status = 'retired', retired_at = now() WHERE id = ${set!.id}`;
  });

  // #435：收银台结账不锁房态行。先登记的那位在收银台结账（拿着他的来访、还没提交），前台同时给这间房退房：退房锁了房态行、读到的房间里他还在，
  // 等他的来访；收银台提交以后退房再往下走。原来按锁之前读的房间定付款人（已经走了的那位），房费记成 0，留下的那位这一段的补差没记。
  // 现实里两边只差几百毫秒，只有恰好跨过计费的整点才差一段；这里把退房的钟拨快 1 小时（只拨 Date），让「退房那一刻」比收银台结账晚一段超时价
  await step('同房加人：先登记的那位正在收银台结账、前台同时退房：锁住以后按还开着的登记单算，补差记给留下的那位（#435）', async () => {
    const [set] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表四', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
      VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${ctx.sql.array(['F512'])}, 1)`;
    const roomLines = async (visitId: number) => (await visit(visitId)).lines.filter((l) => l.status === 'active' && l.name.includes('房费'));
    await ctx.sql.begin(async (tx) => {
      await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
      await tx`
        UPDATE room_registrations SET opened_at = opened_at - interval '3 days', closed_at = closed_at - interval '3 days'
        WHERE space_id = ${spaceId.F512!} AND status = 'closed'`;
      await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
    });
    const [a, b] = await enter(2);
    expect((await register('F512', { tagCode: a!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await register('F512', { tagCode: b!.tagCode, technicianId: tech['03'], join: true })).status).toBe(200);
    await finishAll('F512');
    await ctx.sql.begin(async (tx) => {
      await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
      await tx`UPDATE room_registrations SET opened_at = opened_at - interval '185 minutes' WHERE space_id = ${spaceId.F512!} AND status = 'open'`;
      await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
    });
    const p = await preview('F512');
    expect(p.roomFee).toMatchObject({ mode: 'catalog', amount: 59800, tagCode: a!.tagCode });
    const version = (await room('F512')).version;
    const bBill = p.guests.find((g) => g.visitId === b!.visitId)!.billAmount;
    // ① A 在收银台结账：卡在锁 A 的账单那一步（已经锁着 A 的来访）
    const cp = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${a!.visitId}`)).body;
    const [aVisit] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${a!.visitId}`;
    const conn = await ctx.sql.reserve();
    await conn.unsafe('BEGIN');
    await conn.unsafe('SELECT id FROM bills WHERE id = $1 FOR UPDATE', [aVisit!.billId]);
    let paying: ReturnType<typeof api> | undefined;
    let leaving: ReturnType<typeof api> | undefined;
    try {
      paying = api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
        clientKey: randomUUID(),
        visitIds: [a!.visitId],
        expectedTotal: cp.totalAmount,
        payments: [{ method: 'cash', amount: cp.totalAmount }],
      });
      await waitForLockWaiters(1);
      // ② 前台退房（钟拨快 1 小时）：锁了房态行、读到 A 还在，等 A 的来访。B 那一段要补 ¥797 − ¥598 = ¥199，经办人看到的就是它
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60 * 60_000 });
      leaving = api(ctx.app, ctx.clerk, 'POST', on('F512', 'checkout'), { clientKey: randomUUID(), expectedVersion: version, seenUnpaid: bBill, inHouse: true, seenRoomFee: 19900 });
      await waitForLockWaiters(2);
    } finally {
      vi.useRealTimers();
      // ③ 放开：收银台先提交（A 收 ¥598、登记单结束），退房接着锁来访、账单、登记单
      await conn.unsafe('ROLLBACK');
      conn.release();
    }
    const [paid, left] = await Promise.all([paying!, leaving!]);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(left.status, JSON.stringify(left.body)).toBe(200);
    expect((await roomLines(a!.visitId)).map((l) => l.amount)).toEqual([59800]);
    const bLines = await roomLines(b!.visitId);
    expect(bLines.map((l) => l.amount)).toEqual([19900]);
    expect(bLines[0]!.name).toContain('补差');
    expect((await room('F512')).status).toBe('dirty');
    expect((await act('F512', 'cleaned')).status).toBe(200);
    await ctx.sql`UPDATE price_catalog_sets SET status = 'retired', retired_at = now() WHERE id = ${set!.id}`;
  });
});

/** 等到有 n 个会话在等锁（同 tests/cashier-leave-by-ticks.test.ts） */
async function waitForLockWaiters(n: number) {
  for (let i = 0; i < 100; i++) {
    const [row] = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n >= n) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待 ${n} 个锁等待者超时`);
}

describe('需求 2 客人提醒', () => {
  it('设提醒（时间、内容、房间、手牌）；过去的拒绝；到点推送给钟房与服务员、记待处理；完成以后不能再处理；记录里查得到', async () => {
    const [g] = await enter();
    expect((await register('S502', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const at = new Date(Date.now() + 30 * 60_000).toISOString();
    expect((await post('S502', 'reminders', { visitId: g!.visitId, remindAt: new Date(Date.now() - 60_000).toISOString(), content: '叫醒' })).body.error.code).toBe('REMIND_PAST');
    const r = await post('S502', 'reminders', { visitId: g!.visitId, remindAt: at, content: '叫醒服务' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const b = await board();
    const rem = b.reminders!.find((x) => x.visitId === g!.visitId)!;
    expect(rem).toMatchObject({ tagCode: g!.tagCode, content: '叫醒服务', status: 'scheduled' });
    expect(rem.room).toContain('S502');
    // 同一位客人可以设几条
    expect((await post('S502', 'reminders', { visitId: g!.visitId, remindAt: new Date(Date.now() + 60 * 60_000).toISOString(), content: '送醒酒茶' })).status).toBe(200);
    // 不在这间房的客人拒绝
    const [other] = await enter();
    expect((await post('S502', 'reminders', { visitId: other!.visitId, remindAt: at, content: '叫醒' })).status).toBe(409);

    // 到点：推送、改成待处理
    await ctx.sql`UPDATE room_reminders SET remind_at = now() - interval '1 minute' WHERE id = ${rem.id}`;
    expect(await sweepRoomReminders({ sql: ctx.sql, config: ctx.config })).toBe(1);
    expect(await sweepRoomReminders({ sql: ctx.sql, config: ctx.config })).toBe(0);
    expect((await board()).reminders!.find((x) => x.id === rem.id)!.status).toBe('notified');
    const sent = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_notifications WHERE link = '/crm/room-center' AND title LIKE '%叫醒服务%'`;
    expect(sent[0]!.n).toBeGreaterThan(0);
    // 完成；再点一次说已经处理过
    expect((await post('S502', `reminders/${rem.id}/done`, { note: '' })).status).toBe(200);
    expect((await post('S502', `reminders/${rem.id}/done`, { note: '' })).body.error.code).toBe('REMIND_CLOSED');
    expect((await board()).reminders!.some((x) => x.id === rem.id)).toBe(false);
    // 记录：提醒记录里有两条，完成的写「已完成」
    const list = await records('remind', { tag: g!.tagCode });
    expect(list.rows.map((x) => x.result).sort()).toEqual(['已完成', '未到点'].sort());
    // 退了房、客人还在店：提醒照旧（可能在大厅休息）；客人结账离店：没到点的由系统取消
    await tidy('S502');
    await sweepRoomReminders({ sql: ctx.sql, config: ctx.config });
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM room_reminders WHERE visit_id = ${g!.visitId} AND id <> ${rem.id}`).map((x) => x.status)).toEqual(['scheduled']);
    await pay(g!.visitId);
    await sweepRoomReminders({ sql: ctx.sql, config: ctx.config });
    const left = await ctx.sql<{ status: string }[]>`SELECT status FROM room_reminders WHERE visit_id = ${g!.visitId} AND id <> ${rem.id}`;
    expect(left.map((x) => x.status)).toEqual(['cancelled']);
  });
});

test('需求 3 下线校验与需求 5 拆项', async ({ step }) => {
  await step('提成人 / 扩钟人接口已下线；拆项把数量拆成两行、原行作废留痕', async () => {
    const [g] = await enter();
    expect((await register('S503', { tagCode: g!.tagCode, technicianId: tech['03'] })).status).toBe(200);
    const guest = (await room('S503')).guests[0]!;
    expect((await post('S503', 'credits', { registrationId: guest.registrationId, kind: 'commission', sessionId: null, personNo: 'clerk', note: '' })).status).toBe(404);
    expect((await api(ctx.app, ctx.clerk, 'GET', on('S503', `registrations/${guest.registrationId}/credits`))).status).toBe(404);

    // 拆项：3 条毛巾拆出 1 条
    const added = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${g!.visitId}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: towel, quantity: 3 }],
      expectedTotal: 1500,
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const line = added.body.lines.find((l) => l.name === '毛巾' && l.status === 'active')!;
    const split = (body: Record<string, unknown>, id = line.id) =>
      api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${id}/split`, { clientKey: randomUUID(), reason: '一条要退', ...body });
    expect((await split({ quantity: 3 })).status).toBe(422);
    expect((await split({ quantity: 1, reason: '' })).status).toBe(400);
    const s = await split({ quantity: 1 });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const towels = s.body.lines.filter((l) => l.name === '毛巾');
    expect(
      towels
        .filter((l) => l.status === 'active')
        .map((l) => [l.quantity, l.amount])
        .sort(),
    ).toEqual([
      [1, 500],
      [2, 1000],
    ]);
    expect(towels.find((l) => l.id === line.id)).toMatchObject({ status: 'voided', voidReason: expect.stringContaining('拆项') });
    // 合计不变；拆过的那一行不能再拆
    expect(s.body.lines.filter((l) => l.status === 'active' && l.name === '毛巾').reduce((n, l) => n + l.amount, 0)).toBe(1500);
    expect((await split({ quantity: 1 })).status).toBe(409);
    // 退掉拆出来的那 1 条：下单记录里拆项、退项都列在这间房、这张手牌下（需求 9「拆退转项」）
    const one = towels.find((l) => l.status === 'active' && l.quantity === 1)!;
    const voided = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${one.id}/void`, { clientKey: randomUUID(), reason: '客人不要了' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    const ops = (await records('order', { tag: g!.tagCode })).rows.filter((x) => x.action === '拆项' || x.action === '退项');
    expect(ops.map((x) => [x.action, x.room])).toEqual([
      ['退项', 'S503'],
      ['拆项', 'S503'],
    ]);
    expect(ops[1]!.text).toContain('3 份拆成 2 + 1');
    await tidy('S503');
  });
  await step('补单不再接收提成人 / 扩钟人，正常补单不写 room_credit_marks', async () => {
    const [g] = await enter();
    const base = {
      tagCode: g!.tagCode,
      itemId: foot,
      tier: 'standard',
      quantity: 1,
      technicianId: tech['01'],
      callType: 'rotation',
      sellerNo: 'clerk',
      slipNo: '',
      startedAt: new Date().toISOString(),
      note: '',
      expectedTotal: 19800,
    };
    const rejected = await api(ctx.app, ctx.owner, 'POST', on('S501', 'backfill'), {
      clientKey: randomUUID(),
      ...base,
      commissionNo: 'clerk',
      extendNo: '02',
    });
    expect(rejected.status).toBe(400);
    const r = await api(ctx.app, ctx.owner, 'POST', on('S501', 'backfill'), {
      clientKey: randomUUID(),
      ...base,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const marks = await ctx.sql<{ id: number }[]>`
      SELECT m.id FROM room_credit_marks m JOIN room_registrations g ON g.id = m.registration_id WHERE g.visit_id = ${g!.visitId}`;
    expect(marks).toEqual([]);
  });
});

describe('需求 6 VIP 队列、需求 10 不加入自动排房', () => {
  it('开单勾 VIP：登记单记 VIP、看板标出；后台关了的拒绝；不加入自动排房的房间存在规则里', async () => {
    const [g] = await enter();
    expect((await register('S501', { tagCode: g!.tagCode, technicianId: tech['01'], vip: true, autoRoom: true })).status).toBe(200);
    expect((await room('S501')).guests[0]).toMatchObject({ vip: true, vipLevel: 0 });
    expect((await records('arrange', { tag: g!.tagCode })).rows[0]!.text).toContain('VIP');
    await tidy('S501');
    await rules({ vipQueue: { enabled: false, byGrade: true, alertMinutes: 10 } });
    const [h] = await enter();
    expect((await register('S501', { tagCode: h!.tagCode, technicianId: tech['01'], vip: true })).body.error.code).toBe('VIP_QUEUE_OFF');
    await rules({ vipQueue: { enabled: true, byGrade: true, alertMinutes: 10 } });
    const saved = await rules({ autoExcluded: [spaceId.S503!, spaceId.S503!] });
    expect(saved.autoExcluded).toEqual([spaceId.S503]);
    expect((await board()).autoExcluded).toEqual([spaceId.S503]);
    await rules({ autoExcluded: [] });
  });

  it('店主 2026-12-15（FJ22）：房型树上逐间开关「不加入自动排房」；只改这一间，别的规则不动；没有权限、停用或没有的房拒绝', async () => {
    const before = await rules({ revokeMinutes: 17 });
    const toggle = (code: string, excluded: boolean, who = ctx.owner) => api<RoomCenterRules>(ctx.app, who, 'PUT', `/api/admin/room-center-rules/auto-excluded/${spaceId[code]}`, { excluded });
    expect((await toggle('S503', true)).body.autoExcluded).toEqual([spaceId.S503]);
    const both = await toggle('S501', true);
    expect(both.status, JSON.stringify(both.body)).toBe(200);
    expect(both.body.autoExcluded).toEqual([spaceId.S501, spaceId.S503].sort((a, b) => a! - b!));
    // 重复开一次不重复记；关掉只去这一间
    expect((await toggle('S501', true)).body.autoExcluded).toHaveLength(2);
    expect((await toggle('S501', false)).body.autoExcluded).toEqual([spaceId.S503]);
    // 别的规则原样
    const now = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect({ ...now, autoExcluded: before.autoExcluded }).toEqual(before);
    expect((await board()).autoExcluded).toEqual([spaceId.S503]);
    expect((await toggle('S501', true, ctx.clerk)).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules/auto-excluded/999999', { excluded: true })).status).toBe(404);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-center-rules/auto-excluded/${spaceId.S501}`, {})).status).toBe(400);
    expect((await toggle('S503', false)).body.autoExcluded).toEqual([]);
    await rules({ revokeMinutes: 15 });
  });

  it('店主 2026-12-15（FJ1）：规则分「开房与计费」「排房与清扫」两张卡各存各的——只送一部分，没送的照旧', async () => {
    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    // 只送撤单时限：换技师时限、房费、虫洞、排房的开关都不动
    const a = await api<RoomCenterRules>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { revokeMinutes: 21 });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toEqual({ ...cur, revokeMinutes: 21 });
    // 只送排房那几样
    const b = await api<RoomCenterRules>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { swapTechMinutes: cur.swapTechMinutes + 1, tagCheck: !cur.tagCheck });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body).toEqual({ ...cur, revokeMinutes: 21, swapTechMinutes: cur.swapTechMinutes + 1, tagCheck: !cur.tagCheck });
    // 送了的照样核对
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { revokeMinutes: -1 })).status).toBe(400);
    await rules(cur);
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body).toEqual(cur);
  });
});

test('需求 7 待清房指派、需求 9 记录查询', async ({ step }) => {
  await step('手动指派、改派；一键均分没人打扫的；清洁完成结束任务；清扫记录、排房记录、导出', async () => {
    for (const code of ['S501', 'S502']) {
      const [g] = await enter();
      expect((await register(code, { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
      await tidy(code).catch(() => {});
    }
    // 两间待清：先标待清
    for (const code of ['S501', 'S502']) if ((await room(code)).status === 'free') expect((await act(code, 'dirty')).status).toBe(200);
    // 店主 2026-12-14：待清的只派给今天的清房员（康美部的员工）——先设一位
    await createStaff(ctx.sql, { username: 'rd-km', displayName: '康美小周', role: 'clerk', position: 'kangmei.staff', password: 'unused-Pass-1211', mustChangePassword: false });
    const who = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center/inspectors?duty=clean')).body as InspectorBoard).staff.find((x) => x.username === 'rd-km')!;
    expect(who).toMatchObject({ inspector: false });
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/inspectors', { clientKey: randomUUID(), duty: 'clean', staffIds: [who.id], seen: [] })).status).toBe(200);
    // 空闲的房间不能派
    expect((await post('S503', 'clean-assign', { staffId: who.id })).body.error.code).toBe('ROOM_NOT_DIRTY');
    expect((await post('S501', 'clean-assign', { staffId: who.id })).status).toBe(200);
    expect((await room('S501')).cleanTask).toMatchObject({ assigneeId: who.id, mode: 'manual' });
    expect((await post('S501', 'clean-assign', { staffId: who.id })).body.error.code).toBe('CLEAN_SAME');
    // 一键分配：只分没人打扫的那一间
    const auto = await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/clean-assign/auto', { clientKey: randomUUID(), duty: 'clean' });
    expect(auto.status, JSON.stringify(auto.body)).toBe(200);
    expect(auto.body.assigned).toBe(1);
    expect((await room('S502')).cleanTask).toMatchObject({ mode: 'auto' });
    // 再点一次：没有要分的
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/clean-assign/auto', { clientKey: randomUUID(), duty: 'clean' })).body.assigned).toBe(0);
    // 清洁完成：任务结束、房间空闲
    for (const code of ['S501', 'S502']) expect((await act(code, 'cleaned')).status).toBe(200);
    const tasks = await ctx.sql<{ status: string }[]>`SELECT status FROM room_clean_tasks WHERE space_id IN (${spaceId.S501!}, ${spaceId.S502!}) AND status = 'assigned'`;
    expect(tasks).toEqual([]);
    const clean = await records('clean');
    expect(clean.rows.filter((x) => x.result === '已完成').length).toBeGreaterThanOrEqual(2);
    // 排房记录：按房号筛；一次最多 31 天
    const arrange = await records('arrange', { room: 'S501' });
    expect(arrange.rows.length).toBeGreaterThan(0);
    expect(arrange.rows.every((x) => x.room.includes('S501'))).toBe(true);
    const today = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.today as string;
    const far = new Date(Date.parse(`${today}T00:00:00Z`) - 40 * 86_400_000).toISOString().slice(0, 10);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/list?kind=arrange&from=${far}&to=${today}`)).status).toBe(422);
    // 导出 CSV：有表头、记审计
    const csv = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/export.csv?kind=arrange&from=${today}&to=${today}&room=S501`);
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain('房间');
  });
  await step('只看一间房（店主 2026-12-13）：四类合在一起按时间倒排、每行带类别；别的房间的不混进来；不带房间不能四类一起查；导出多一列类别', async () => {
    // S503 排一位、设一条提醒；S501 上一条用例里排过、清扫过
    const [g] = await enter();
    expect((await register('S503', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const remind = await post('S503', 'reminders', { visitId: g!.visitId, remindAt: new Date(Date.now() + 30 * 60_000).toISOString(), content: '只看这间房的提醒' });
    expect(remind.status, JSON.stringify(remind.body)).toBe(200);
    const one = await records('all', { space: String(spaceId.S503) });
    expect(one.kind).toBe('all');
    expect(one.space).toBe(spaceId.S503);
    expect(one.rows.length).toBeGreaterThan(0);
    expect(one.rows.every((x) => x.room.includes('S503'))).toBe(true);
    // 登记项目记一条排房、一条下单；这间房没派过清扫
    expect(new Set(one.rows.map((x) => x.kind))).toEqual(new Set(['arrange', 'order', 'remind']));
    expect(one.rows.map((x) => x.at)).toEqual(
      one.rows
        .map((x) => x.at)
        .sort()
        .reverse(),
    );
    expect(new Set(one.rows.map((x) => x.key)).size).toBe(one.rows.length);
    // 单看一类也能只看这一间：与合在一起时那一类的行一样
    const arrangeOnly = await records('arrange', { space: String(spaceId.S503) });
    expect(arrangeOnly.rows.map((x) => x.key)).toEqual(one.rows.filter((x) => x.kind === 'arrange').map((x) => x.key));
    // 另一间房的四类里有清扫，没有 S503 的
    const other = await records('all', { space: String(spaceId.S501) });
    expect(other.rows.some((x) => x.kind === 'clean')).toBe(true);
    expect(other.rows.every((x) => x.room.includes('S501'))).toBe(true);
    // 四类合在一起只能看一间房
    const today = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.today as string;
    const whole = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/list?kind=all&from=${today}&to=${today}`);
    expect(whole.status).toBe(400);
    expect(JSON.stringify(whole.body)).toContain('只能看一间房');
    // 导出：多一列类别
    const csv = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records/export.csv?kind=all&space=${spaceId.S503}&from=${one.from}&to=${one.to}`);
    expect(csv.status).toBe(200);
    expect(String(csv.body).split('\n')[0]).toContain('类别');
    expect(String(csv.body)).toContain('提醒');
    await tidy('S503');
  });
});

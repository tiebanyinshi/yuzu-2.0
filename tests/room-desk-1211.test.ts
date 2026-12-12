// 房态功能优化（店主 2026-12-11《房态功能优化需求开发文档》+ 追加三条，docs/CRM_ROOM_FLOW.md 第 32–37 节）的服务端用例：
//   追加第 1 条：技师刚下钟也能马上转待清（走退房，不等自动转待清）；
//   追加第 2、3 条：退房按导入的房间价格（足浴房）结房费，超时提示，不看过金额不许退，记进客人消费、收银台不再另收；
//     同房加人先登记的那位先在收银台结了房费的，退房按整段算、只补差；
//   需求 2 客人提醒（到点推送、完成、未处理的「待处理」）；需求 3 提成人 / 扩钟人（填、改要原因、留痕、补单带上）；
//   需求 5 拆项；需求 6 VIP 队列；需求 7 待清房指派与一键均分；需求 9 记录查询与导出；需求 10 不加入自动排房的房间（规则）。
// 全部是合成数据；时间用改库里的时刻模拟。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VisitDetail } from '../src/shared/frontdesk';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { CleanStaffList, RoomRecordsResult } from '../src/shared/room-center-1211';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { sweepRoomReminders } from '../src/server/modules/room-reminders';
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

describe('追加第 2、3 条：按导入的房间价格结房费（足浴房）', () => {
  it('超过规定时间提示；不看过金额不许退；记进客人消费；收银台不再另收；关掉以后不按价目表', async () => {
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

  it('同房加人：先登记的那位先在收银台结了房费，退房按整段算、只补还没收的（不重复收起步价）', async () => {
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
  it('同房加人：先登记的那位先结了账，后来的那位不点退房、直接到收银台结账：同样补 ¥199、合计 ¥797；两位一起结账只收一段', async () => {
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
});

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

describe('需求 3 提成人 / 扩钟人、需求 5 拆项', () => {
  it('填提成人；改要写原因、旧的留痕；清掉；补单时带上；拆项把数量拆成两行、原行作废留痕', async () => {
    const [g] = await enter();
    expect((await register('S503', { tagCode: g!.tagCode, technicianId: tech['03'] })).status).toBe(200);
    const guest = (await room('S503')).guests[0]!;
    const sessionId = guest.sessions[0]!.id;
    expect((await post('S503', 'credits', { registrationId: guest.registrationId, kind: 'commission', sessionId: null, personNo: 'clerk', note: '' })).status).toBe(200);
    expect((await room('S503')).guests[0]!.credits).toEqual([expect.objectContaining({ kind: 'commission', personNo: 'clerk', changes: 0 })]);
    // 改：不写原因拒绝
    expect((await post('S503', 'credits', { registrationId: guest.registrationId, kind: 'commission', sessionId: null, personNo: '01', note: '' })).body.error.code).toBe('CREDIT_NOTE_REQUIRED');
    expect((await post('S503', 'credits', { registrationId: guest.registrationId, kind: 'commission', sessionId: null, personNo: '01', note: '填错了人' })).status).toBe(200);
    // 扩钟人记在钟上
    expect((await post('S503', 'credits', { registrationId: guest.registrationId, kind: 'extend', sessionId, personNo: '02', note: '' })).status).toBe(200);
    const credits = (await room('S503')).guests[0]!.credits!;
    expect(credits.find((c) => c.kind === 'commission')).toMatchObject({ personNo: '01', changes: 1 });
    expect(credits.find((c) => c.kind === 'extend')).toMatchObject({ personNo: '02', sessionId });
    const hist = (await api(ctx.app, ctx.clerk, 'GET', on('S503', `registrations/${guest.registrationId}/credits`))).body as { personNo: string; note: string }[];
    expect(hist.map((x) => x.personNo)).toEqual(expect.arrayContaining(['clerk', '01', '02']));
    // 一样的不重复记
    expect((await post('S503', 'credits', { registrationId: guest.registrationId, kind: 'extend', sessionId, personNo: '02', note: '' })).body.error.code).toBe('CREDIT_SAME');
    // 下单记录里查得到
    expect((await records('order', { tag: g!.tagCode })).rows.some((x) => x.action.includes('提成人'))).toBe(true);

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

  it('补单时填的提成人、扩钟人跟着单子存', async () => {
    const [g] = await enter();
    const r = await api(ctx.app, ctx.owner, 'POST', on('S501', 'backfill'), {
      clientKey: randomUUID(),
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
      commissionNo: 'clerk',
      extendNo: '02',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const marks = await ctx.sql<{ kind: string; personNo: string; sessionId: number | null }[]>`
      SELECT m.kind, m.person_no, m.session_id FROM room_credit_marks m JOIN room_registrations g ON g.id = m.registration_id WHERE g.visit_id = ${g!.visitId} ORDER BY m.kind`;
    expect(marks.map((m) => [m.kind, m.personNo, m.sessionId !== null])).toEqual([
      ['commission', 'clerk', false],
      ['extend', '02', true],
    ]);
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
});

describe('需求 7 待清房指派、需求 9 记录查询', () => {
  it('手动指派、改派；一键均分没人打扫的；清洁完成结束任务；清扫记录、排房记录、导出', async () => {
    for (const code of ['S501', 'S502']) {
      const [g] = await enter();
      expect((await register(code, { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
      await tidy(code).catch(() => {});
    }
    // 两间待清：先标待清
    for (const code of ['S501', 'S502']) if ((await room(code)).status === 'free') expect((await act(code, 'dirty')).status).toBe(200);
    const staff = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center/clean-staff')).body as CleanStaffList).staff;
    expect(staff.length).toBeGreaterThan(0);
    const who = staff[0]!;
    // 空闲的房间不能派
    expect((await post('S503', 'clean-assign', { staffId: who.id })).body.error.code).toBe('ROOM_NOT_DIRTY');
    expect((await post('S501', 'clean-assign', { staffId: who.id })).status).toBe(200);
    expect((await room('S501')).cleanTask).toMatchObject({ assigneeId: who.id, mode: 'manual' });
    expect((await post('S501', 'clean-assign', { staffId: who.id })).body.error.code).toBe('CLEAN_SAME');
    // 一键分配：只分没人打扫的那一间
    const auto = await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/clean-assign/auto', { clientKey: randomUUID() });
    expect(auto.status, JSON.stringify(auto.body)).toBe(200);
    expect(auto.body.assigned).toBe(1);
    expect((await room('S502')).cleanTask).toMatchObject({ mode: 'auto' });
    // 再点一次：没有要分的
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/clean-assign/auto', { clientKey: randomUUID() })).body.assigned).toBe(0);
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
});

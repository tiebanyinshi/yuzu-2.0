// 房间价格表 5e-2a（店主 2026-12-16 JG3、JG18，docs/ROOM_PRICE_TABLE.md 第 4.1 节、第 8 节第 1 条）：按摩类房下钟后「待确认」，接上数据库走一遍。
//   · 开关关着：价格表设成按摩后计时也照旧——下钟过了自动转待清的时长就自动退房、不收房费；
//   · 开关打开：按摩后计时的房到点不自动转待清，卡片「待确认」、免费到几点；前台点「已走」退房、不收；点「还在」开始计费，
//     从免费结束那一刻起按小时；
//   · 计费中又上钟（JG18）：上钟期间不计，下钟后再免费、到点又「待确认」，不自己接着算；点「还在」（fee-still-here）接着算；
//     不在待确认时点「还在」拒绝；
//   · 房费与账单的自检照常通过。
// 时间用改库里的时刻模拟。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCategoriesAdmin, RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomFeePlan } from '../src/shared/room-fees';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { SpaceLedger } from '../src/shared/spaces';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { sweepAutoDirty } from '../src/server/modules/room-center-auto';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let categoryId = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,F,F331,足浴,2,合成按摩一号,,合成 F331,', 'L3,F,F332,足浴,2,合成按摩二号,,合成 F332,'].join('\r\n');

/** 旧收费方案（第 3 批）：按小时 ¥88，起开 2 小时 */
const LEGACY: RoomFeePlan = {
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
const act = async (code: string, action: string, body: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
const feeLines = async (visitId: number) =>
  ctx.sql<{ id: number; status: string; amount: number; roomCategoryId: number | null; roomDepartment: string | null; name: string }[]>`
    SELECT l.id, l.status, l.amount, l.room_category_id, l.room_department, l.name FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
    WHERE v.id = ${visitId} AND l.source = 'room' ORDER BY l.id`;
const finishAll = async (code: string) => {
  for (const g of (await room(code)).guests)
    for (const s of g.sessions) if (s.status === 'serving') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
};
const preview = async (code: string) => (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
const checkout = async (code: string) => {
  const p = await preview(code);
  const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: p.roomFee ? p.roomFee.amount : null });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return p;
};
const clean = async (code: string) => {
  if ((await room(code)).status === 'dirty') expect((await act(code, 'cleaned')).status).toBe(200);
};
const rules = async (patch: Record<string, unknown>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomCenterRules;
};
/** 价格表那一行设成这种收法（合成库里直接改格子；price 为 null 时清掉，只剩旧收费方案） */
const setPrice = async (plan: RoomPricePlan | null, revenueItem = '') => {
  await ctx.sql`
    UPDATE room_category_fee_plans SET price_mode = ${plan?.mode ?? null}, free_minutes = ${plan?.freeMinutes ?? null}, plan_hour_price = ${plan?.hourPrice ?? null},
      start_price = ${plan?.startPrice ?? null}, start_hours = ${plan?.startHours ?? null}, cap_price = ${plan?.capPrice ?? null}, cap_hours = ${plan?.capHours ?? null},
      overnight_price = ${plan?.overnightPrice ?? null}, tiers = ${ctx.sql.json((plan?.tiers ?? []) as never)}, plan_grace_minutes = ${plan?.graceMinutes ?? null},
      revenue_item = ${revenueItem}
    WHERE category_id = ${categoryId}`;
};
/** 开房、开始计费已经过了 minutes 分钟：登记、计费单开始与每段的时刻（按摩后计时快照里的上下钟、「还在」）、钟单一起往前挪 */
const age = (code: string, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    const ms = minutes * 60_000;
    await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
    await tx`UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE space_id = ${spaceId[code]!} AND status = 'open'`;
    await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
    await tx`UPDATE technician_sessions SET started_at = started_at - make_interval(mins => ${minutes}), ended_at = ended_at - make_interval(mins => ${minutes})
             WHERE space_id = ${spaceId[code]!} AND status = 'done'`;
    const rows = await tx<{ id: number; segments: Record<string, unknown>[] }[]>`SELECT id, segments FROM room_fee_runs WHERE space_id = ${spaceId[code]!} AND status = 'running'`;
    for (const r of rows) {
      const segments = r.segments.map((s) => {
        const price = s.price as { services?: { startMs: number; endMs: number | null }[]; stillHereAt?: number[] } | undefined;
        return {
          ...s,
          at: new Date(Date.parse(s.at as string) - ms).toISOString(),
          ...(price
            ? {
                price: {
                  ...price,
                  ...(price.services ? { services: price.services.map((x) => ({ startMs: x.startMs - ms, endMs: x.endMs === null ? null : x.endMs - ms })) } : {}),
                  ...(price.stillHereAt ? { stillHereAt: price.stillHereAt.map((x) => x - ms) } : {}),
                },
              }
            : {}),
        };
      });
      await tx`UPDATE room_fee_runs SET started_at = started_at - make_interval(mins => ${minutes}), segments = ${tx.json(segments as never)} WHERE id = ${r.id}`;
    }
  });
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
  await rules({ tagCheck: false });
  const cats = ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin).categories;
  const cat = cats.find((c) => c.active && c.businessTypes.includes('足浴'))!;
  categoryId = cat.id;
  const fp = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${cat.id}/fee-plan`, LEGACY);
  expect(fp.status, JSON.stringify(fp.body)).toBe(200);
  // 这个房型归到「足浴包房」这一组（价格表的组头）
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('足浴包房', 'kangmei', ${owner!.id}, ${owner!.id}) RETURNING id`;
  await ctx.sql`UPDATE room_categories SET group_id = ${g!.id} WHERE id = ${categoryId}`;
});
afterAll(async () => ctx?.close());

const MASSAGE: RoomPricePlan = { mode: 'massage', hourPrice: 8800, freeMinutes: 30 };
const sweep = () => sweepAutoDirty({ sql: ctx.sql, config: ctx.config }, new Date());
/** 只把已下钟的钟往前挪（模拟下钟后过了多久；还没开始计费时用） */
const ageEnd = (code: string, minutes: number) =>
  ctx.sql`UPDATE technician_sessions SET ended_at = ended_at - make_interval(mins => ${minutes}), started_at = started_at - make_interval(mins => ${minutes})
          WHERE space_id = ${spaceId[code]!} AND status = 'done'`;

test('按摩类房下钟后「待确认」（5e-2a）', async ({ step }) => {
  await step('开关关着：按摩后计时的房照旧，下钟过了自动转待清的时长就自动退房、不收房费', async () => {
    await setPrice(MASSAGE, '按摩房');
    const [g] = await enter();
    await register('F331', g!.tagCode, '01');
    await finishAll('F331');
    await ageEnd('F331', 40);
    expect((await room('F331')).fee ?? null).toBeNull();
    await sweep();
    await sweep();
    expect((await room('F331')).status).toBe('dirty');
    expect(await feeLines(g!.visitId)).toEqual([]);
    await clean('F331');
  });

  await step('开关打开：免费里写「下钟后免费 · 到几点」；到点不自动转待清，「待确认」；点「已走」退房、不收房费', async () => {
    await rules({ newRoomFee: { enabled: true } });
    const [g] = await enter();
    await register('F331', g!.tagCode, '01');
    await finishAll('F331');
    await ageEnd('F331', 10);
    const free = (await room('F331')).fee!;
    expect(free).toMatchObject({ status: 'off', pending: false });
    expect(Date.parse(free.freeUntil!)).toBeGreaterThan(Date.now());
    expect((await room('F331')).autoDirtyAt ?? null).toBeNull();
    await ageEnd('F331', 30);
    await sweep();
    await sweep();
    const r = await room('F331');
    expect(r.status).toBe('in_use');
    expect(r.fee).toMatchObject({ status: 'off', pending: true });
    // 「已走」就是退房：不收房费
    expect((await checkout('F331')).roomFee).toBeNull();
    expect(await feeLines(g!.visitId)).toEqual([]);
    await clean('F331');
    await selfCheck();
  });

  await step('免费里（还没到点）点「已走」：退房不收房费（@parent 提醒的边界）', async () => {
    const [g] = await enter();
    await register('F331', g!.tagCode, '01');
    await finishAll('F331');
    await ageEnd('F331', 10);
    expect((await room('F331')).fee).toMatchObject({ status: 'off', pending: false });
    expect((await checkout('F331')).roomFee).toBeNull();
    expect(await feeLines(g!.visitId)).toEqual([]);
    await clean('F331');
    await selfCheck();
  });

  await step('点「还在」：开始计费、不先挂；从免费结束那一刻起按小时（下钟 40 分钟时点，再过 61 分钟：免费结束到现在 71 分钟收 2 小时；正好 70 分钟在整点后 10 分钟内，只收 1 小时）', async () => {
    const [g] = await enter();
    await register('F332', g!.tagCode, '02');
    await finishAll('F332');
    await ageEnd('F332', 40);
    const notYet = await act('F332', 'fee-still-here', { runId: 1 });
    expect([notYet.status, errCode(notYet)]).toEqual([409, 'FEE_NOT_RUNNING']);
    const started = await act('F332', 'fee-start');
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(await feeLines(g!.visitId)).toEqual([]);
    await age('F332', 60);
    expect((await room('F332')).fee).toMatchObject({ status: 'running', pending: false, amount: 8800 });
    await age('F332', 1);
    expect((await room('F332')).fee).toMatchObject({ status: 'running', pending: false, amount: 17600 });
    const early = await act('F332', 'fee-still-here', { runId: (await room('F332')).fee!.runId });
    expect([early.status, errCode(early)]).toEqual([409, 'FEE_NOT_PENDING']);
  });

  await step('计费中又上钟（JG18）：上钟期间不计；下钟后再免费、到点又「待确认」不自己接着算；点「还在」接着算', async () => {
    const [h] = await enter();
    await register('F332', h!.tagCode, '03', true);
    expect((await room('F332')).fee).toMatchObject({ status: 'running', pending: false, amount: 17600 });
    await finishAll('F332');
    await age('F332', 60);
    // 第二次下钟 60 分钟：免费 30 分钟早到了，没确认——还是 2 小时、待确认，不自动转待清
    await sweep();
    const r = await room('F332');
    expect(r.status).toBe('in_use');
    expect(r.fee).toMatchObject({ status: 'running', pending: true, amount: 17600 });
    // 带操作编号：同一个编号原样重提拿回原来的结果，「还在」只记一次（R01）
    const body = { clientKey: randomUUID(), expectedVersion: r.version, runId: r.fee!.runId };
    const ok = await api(ctx.app, ctx.clerk, 'POST', on('F332', 'fee-still-here'), body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const again = await api(ctx.app, ctx.clerk, 'POST', on('F332', 'fee-still-here'), body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const [seg] = await ctx.sql<{ n: number }[]>`
      SELECT jsonb_array_length(segments -> 0 -> 'price' -> 'stillHereAt')::int AS n FROM room_fee_runs WHERE id = ${r.fee!.runId!}`;
    expect(seg!.n).toBe(2);
    expect((await room('F332')).fee).toMatchObject({ pending: false });
    // 「还在」从这一次免费结束那一刻起：第一段 71 分钟 + 第二段 30 分钟 = 101 分钟，还是 2 小时
    expect((await room('F332')).fee!.amount).toBe(17600);
    // 再过 40 分钟：71 + 70 = 141 分钟，2 小时 21 分进一小时，收 3 小时
    await age('F332', 40);
    expect((await room('F332')).fee!.amount).toBe(26400);
    const texts = (await api(ctx.app, ctx.clerk, 'GET', on('F332', 'history'))).body.rows.filter((x: { kind: string }) => x.kind === 'room_fee').map((x: { text: string }) => x.text);
    expect(
      texts.some((t: string) => t.startsWith('还在')),
      JSON.stringify(texts),
    ).toBe(true);
    expect((await checkout('F332')).roomFee?.amount).toBe(26400);
    await clean('F332');
    await selfCheck();
  });

  await step('计费中又上钟、下钟后再到点待确认时点「已走」：只收到上一段为止，不多挂、已收的也不退（@parent 提醒）', async () => {
    const [g] = await enter();
    await register('F331', g!.tagCode, '01');
    await finishAll('F331');
    await ageEnd('F331', 40);
    expect((await act('F331', 'fee-start')).status).toBe(200);
    await age('F331', 61);
    expect((await room('F331')).fee).toMatchObject({ amount: 17600, pending: false });
    const [h] = await enter();
    await register('F331', h!.tagCode, '02', true);
    await finishAll('F331');
    await age('F331', 90);
    // 第二次下钟 90 分钟，没确认：只算第一段 71 分钟（2 小时 176），待确认
    expect((await room('F331')).fee).toMatchObject({ status: 'running', pending: true, amount: 17600 });
    // 「已走」：退房只挂第一段的 176，挂在开始计费那位的手牌上；开始计费时没先挂，不用退
    expect((await checkout('F331')).roomFee?.amount).toBe(17600);
    expect((await feeLines(g!.visitId)).map((l) => [l.status, l.amount])).toEqual([['active', 17600]]);
    expect(await feeLines(h!.visitId)).toEqual([]);
    await clean('F331');
    await selfCheck();
  });
});

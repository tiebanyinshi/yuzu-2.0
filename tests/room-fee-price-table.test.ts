// 房间价格表 5e-1（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 4 节、第 6.3 节、第 8 节第 2、4、10 条）：「新房费计价」按价格表收，接上数据库走一遍。
//   · 开关关着：价格表设了收法也一分不变（不能开始计费、退房不收房费，照原来的规矩）；
//   · 开关打开、价格表没设收法的房型：照第 3 批的旧收费方案收（待确认，默认做法）；开始计费以后价格表再改，这间房照开始那一刻的收完（FJ47）；
//   · 按小时：起开价单独一格（188 / 2 小时，不再是每小时 × 小时数），3 小时 15 分收 364；只卖套餐：选 6 小时档、用了 13 小时收 1599 + 999；
//   · 按摩后计时：上着钟、免费里不能开始计费；免费到点以后开始计费，从免费结束那一刻起按小时（JG3）；
//   · 挂上的房费明细记下房型（商品库对房型的编码，JG27）与营业额项（JG21，没填的记房间类型名），结账快照的部门跟着它，旧明细照旧算「客房」；
//   · 房费与账单的自检照常通过。
// 时间用改库里的时刻模拟。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import { couponLines } from '../src/server/modules/coupon-checkout';
import { feeRunFacts, runningFeeRun } from '../src/server/modules/room-fee-runs-core';
import { lineSkuRefSql } from '../src/server/modules/product-sku-codes';
import { DEFAULT_ROOM_DISCOUNT_GROUPS, discountLines } from '../src/shared/benefits';
import { api, setup, type TestContext, errCode } from './helpers';
import { roomFeeKit } from './room-fee-kit';

let ctx: TestContext;
let categoryId = 0;
const kit = roomFeeKit(() => ctx);
const { spaceId, room, act, roomRules: rules, finishAll, checkout, clean, feeLines, enter, register, setPrice, age, roomChargesOk: selfCheck } = kit;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F321,足浴,2,合成足浴一号,,合成 F321,',
  'L3,F,F322,足浴,2,合成足浴二号,,合成 F322,',
  'L3,F,F323,足浴,2,合成足浴三号,,合成 F323,',
].join('\r\n');

const pay = async (visitIds: number[]) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitIds.join(',')}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds,
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return Number(r.body.checkout?.id ?? r.body.id);
};

beforeAll(async () => {
  ctx = await setup();
  ({ categoryId } = await kit.start(SPACES_CSV));
  await kit.useLegacyPlan();
  await kit.joinFootGroup();
});
afterAll(async () => ctx?.close());

const HOURLY: RoomPricePlan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, capPrice: 79900, capHours: 12 };

test('新房费计价按价格表收（5e-1）', async ({ step }) => {
  await step('开关关着：价格表设了收法也一分不变——不能开始计费、卡片上没有房费、退房不收房费', async () => {
    await setPrice(HOURLY, '足浴包房');
    const [g] = await enter();
    await register('F321', g!.tagCode, '01');
    expect((await room('F321')).fee ?? null).toBeNull();
    const off = await act('F321', 'fee-start');
    expect([off.status, errCode(off)]).toEqual([422, 'NEW_ROOM_FEE_OFF']);
    await finishAll('F321');
    await age('F321', 200);
    expect((await checkout('F321')).roomFee).toBeNull();
    expect(await feeLines(g!.visitId)).toEqual([]);
    await clean('F321');
  });

  await step('开关打开、价格表没设收法：照旧收费方案（起开 2 小时 ¥176）；开始以后价格表再改，这间房照开始那一刻收完（FJ47）', async () => {
    await setPrice(null);
    await rules({ newRoomFee: { enabled: true } });
    const [g] = await enter();
    await register('F322', g!.tagCode, '02');
    expect((await room('F322')).fee?.startText).toContain('¥176');
    const r = await act('F322', 'fee-start');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await setPrice(HOURLY, '足浴包房');
    await age('F322', 195);
    // 旧算法：3 小时 15 分按 4 小时 × 88 = 352，已挂 176，补 176
    expect((await room('F322')).fee).toMatchObject({ status: 'running', amount: 35200 });
    await finishAll('F322');
    expect((await checkout('F322')).roomFee?.amount).toBe(17600);
    const lines = await feeLines(g!.visitId);
    expect(lines.map((l) => [l.amount, l.roomCategoryId, l.roomDepartment])).toEqual([
      [17600, null, null],
      [17600, null, null],
    ]);
    await clean('F322');
    await selfCheck();
  });

  let hourlyVisits: number[] = [];
  await step('按小时：起开价单独一格（188 / 2 小时），先挂起开；3 小时 15 分收 364，补 176；明细记房型与营业额项', async () => {
    const [g, h] = await enter(2);
    hourlyVisits = [g!.visitId, h!.visitId];
    await register('F321', g!.tagCode, '01');
    await register('F321', h!.tagCode, '02', true);
    const card = (await room('F321')).fee!;
    expect(card).toMatchObject({ status: 'off', choices: [] });
    expect(card.startText).toBe('起开 2 小时 ¥188');
    expect((await act('F321', 'fee-start')).status).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => [l.status, l.amount, l.roomCategoryId, l.roomDepartment])).toEqual([['active', 18800, categoryId, '足浴包房']]);
    await age('F321', 195);
    const running = (await room('F321')).fee!;
    expect(running).toMatchObject({ status: 'running', amount: 36400 });
    expect(running.text).toBe('起开 2 小时 ¥188 + 之后 2 小时 ¥176 = ¥364');
    await finishAll('F321');
    expect((await checkout('F321')).roomFee?.amount).toBe(17600);
    expect((await feeLines(g!.visitId)).map((l) => [l.amount, l.roomCategoryId, l.roomDepartment])).toEqual([
      [18800, categoryId, '足浴包房'],
      [17600, categoryId, '足浴包房'],
    ]);
    await clean('F321');
    await selfCheck();
  });

  await step('结账快照：房费部门记营业额项（足浴包房），不再算「客房」；商品库按房型对编码（JG27）', async () => {
    const checkoutId = await pay(hourlyVisits);
    const items = await ctx.sql<{ category: string; amount: number }[]>`
      SELECT category, sum(amount)::int AS amount FROM checkout_items WHERE checkout_id = ${checkoutId} GROUP BY 1 ORDER BY 1`;
    expect(items.find((i) => i.category === '足浴包房')?.amount).toBe(36400);
    expect(items.some((i) => i.category === '客房')).toBe(false);
    const ref = lineSkuRefSql(ctx.sql, 'l');
    const refs = await ctx.sql<{ kind: string; key: string }[]>`
      SELECT ${ref.kind} AS kind, ${ref.key} AS key FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${hourlyVisits[0]!} AND l.source = 'room'`;
    expect(refs).toEqual([
      { kind: 'room_category', key: String(categoryId) },
      { kind: 'room_category', key: String(categoryId) },
    ]);
    // 会员包房房费折扣认的是房间类型（JG20）：这两行是「足浴包房」，默认勾的两类里有它
    const [v] = await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${hourlyVisits[0]!}`;
    const rooms = (await couponLines(ctx.sql, [Number(v!.billId)])).filter((l) => l.roomGroup);
    expect(rooms.map((l) => [l.category, l.roomGroup, l.amount])).toEqual([
      ['足浴包房', '足浴包房', 18800],
      ['足浴包房', '足浴包房', 17600],
    ]);
    expect(discountLines('room', rooms, DEFAULT_ROOM_DISCOUNT_GROUPS)).toHaveLength(2);
    expect(discountLines('room', rooms, ['棋牌房'])).toHaveLength(0);
  });

  await step('收银台直接结账（没在房态退房）：照计费单算到结账这一刻、补余下的，明细同样记房型与营业额项；预览与入账同一个数', async () => {
    const [g] = await enter();
    await register('F323', g!.tagCode, '02');
    expect((await act('F323', 'fee-start')).status).toBe(200);
    await age('F323', 4 * 60 + 5);
    await finishAll('F323');
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g!.visitId}`)).body as { visits: { roomFees: { amount: number }[] }[] };
    // 预览里要补的房费：起开 188 已挂，之后 2 小时 176（结账照这个预览的合计收，入账不一样会被拒）
    expect(p.visits[0]!.roomFees.map((f) => f.amount)).toEqual([17600]);
    const checkoutId = await pay([g!.visitId]);
    expect((await feeLines(g!.visitId)).map((l) => [l.amount, l.roomCategoryId, l.roomDepartment])).toEqual([
      [18800, categoryId, '足浴包房'],
      [17600, categoryId, '足浴包房'],
    ]);
    const [paid] = await ctx.sql<{ amount: number }[]>`SELECT sum(amount)::int AS amount FROM checkout_items WHERE checkout_id = ${checkoutId} AND category = '足浴包房'`;
    expect(paid!.amount).toBe(36400);
    await clean('F323');
    await selfCheck();
  });

  await step('只卖套餐：先选档才能开始；选 6 小时档先挂 999，用了 13 小时收 1599 + 999（只升不降），营业额项没填记房间类型名', async () => {
    await setPrice({
      mode: 'package',
      tiers: [
        { hours: 6, price: 99900 },
        { hours: 12, price: 159900 },
      ],
    });
    const [g] = await enter();
    await register('F323', g!.tagCode, '03');
    const card = (await room('F323')).fee!;
    expect(card.choices.map((c) => c.value)).toEqual(['package:6', 'package:12']);
    const none = await act('F323', 'fee-start');
    expect([none.status, errCode(none)]).toEqual([422, 'FEE_CHOICE']);
    expect((await act('F323', 'fee-start', { choice: 'package:6' })).status).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => l.amount)).toEqual([99900]);
    await age('F323', 13 * 60);
    expect((await room('F323')).fee).toMatchObject({ amount: 259800 });
    await finishAll('F323');
    expect((await checkout('F323')).roomFee?.amount).toBe(259800 - 99900);
    expect((await feeLines(g!.visitId)).map((l) => l.roomDepartment)).toEqual(['足浴包房', '足浴包房']);
    await clean('F323');
    await selfCheck();
  });

  await step('按摩后计时：上着钟、下钟后免费里不能开始计费；免费到点以后开始计费，从免费结束那一刻起按小时', async () => {
    await setPrice({ mode: 'massage', hourPrice: 8800, overnightPrice: 49900, freeMinutes: 30 }, '按摩房');
    const [g] = await enter();
    await register('F322', g!.tagCode, '04');
    const serving = await act('F322', 'fee-start');
    expect([serving.status, errCode(serving)]).toEqual([409, 'FEE_MASSAGE_SERVING']);
    await finishAll('F322');
    const free = await act('F322', 'fee-start');
    expect([free.status, errCode(free)]).toEqual([409, 'FEE_MASSAGE_FREE']);
    // 下钟 40 分钟：免费 30 分钟到点已经 10 分钟，开始计费那一刻不收（整点后 10 分钟内）
    await ctx.sql`UPDATE technician_sessions SET ended_at = ended_at - interval '40 minutes', started_at = started_at - interval '40 minutes'
                  WHERE space_id = ${spaceId.F322!} AND status = 'done'`;
    const started = await act('F322', 'fee-start');
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(await feeLines(g!.visitId)).toEqual([]);
    // 再过 70 分钟：免费结束到现在 80 分钟，按 2 小时收 176
    await age('F322', 70);
    expect((await room('F322')).fee).toMatchObject({ status: 'running', amount: 17600 });
    expect((await checkout('F322')).roomFee?.amount).toBe(17600);
    expect((await feeLines(g!.visitId)).map((l) => [l.amount, l.roomDepartment])).toEqual([[17600, '按摩房']]);
    await clean('F322');
    await selfCheck();
  });

  await step('按摩后计时换房以后：原来那间房又来了别的客人上钟，不算这张计费单的「又上钟」（Codex 审查 #758 的 P1）', async () => {
    const [g] = await enter();
    await register('F321', g!.tagCode, '01');
    await finishAll('F321');
    await ctx.sql`UPDATE technician_sessions SET ended_at = ended_at - interval '40 minutes', started_at = started_at - interval '40 minutes'
                  WHERE space_id = ${spaceId.F321!} AND status = 'done'`;
    expect((await act('F321', 'fee-start')).status).toBe(200);
    await age('F321', 60);
    const before = (await room('F321')).fee!.amount;
    expect(before).toBe(8800);
    const mv = await act('F321', 'move', { toSpaceId: spaceId.F323, note: '' });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    // 原来那间房来了别的客人、上着钟
    await clean('F321');
    const [other] = await enter();
    await register('F321', other!.tagCode, '02');
    const run = (await runningFeeRun(ctx.sql, spaceId.F323!))!;
    expect((await feeRunFacts(ctx.sql, [run])).later.get(run.id)).toEqual([]);
    expect((await room('F323')).fee).toMatchObject({ status: 'running', amount: before });
    await finishAll('F321');
    await finishAll('F323');
    expect((await checkout('F323')).roomFee?.amount).toBe(8800);
    await checkout('F321');
    await clean('F321');
    await clean('F323');
    await selfCheck();
  });
});

// 房间价格表 5e-2c（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 8 节第 8 条）：同一个房间类型里换房型，房费从换的那刻按新房型，接上数据库走一遍。
//   · 开关关着：照旧只能换同一个房型（FT-11）；
//   · 开关打开：同一组（房间类型）里的别的房型能换，计费单新的一段记新房型的价；起开照第一间，2 小时 30 分换到贵的房、3 小时 15 分走收 384，
//     明细记新房型与它的营业额项；不在同一组的照旧拒绝；
//   · 在计费的房换到收法不一样的房型（按摩后计时）拒绝，什么都不动；
//   · 只换一位（最后一位）同一个口径；房费与账单的自检照常通过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import { DEFAULT_STORE_TIMEZONE } from '../src/shared/business-date';
import { sweepRoomWaits } from '../src/server/modules/room-waits';
import { api, setup, type TestContext, errCode } from './helpers';
import { roomFeeKit } from './room-fee-kit';
import { allowAllRoomMatrix } from './room-kit';

let ctx: TestContext;
let foot = 0;
let categoryId = 0;
const cat: Record<string, number> = {};
const kit = roomFeeKit(() => ctx);
const { spaceId, board, room, on, act, roomRules: rules, preview, finishAll, checkout, clean, feeLines, tech, enter, setPrice, age, roomChargesOk: selfCheck } = kit;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  ...['F351', 'F352', 'F353', 'F354', 'F355', 'F356', 'F357', 'F358', 'F359'].map((c) => `L3,F,${c},足浴,2,合成包房 ${c},,合成 ${c},`),
].join('\r\n');

beforeAll(async () => {
  ctx = await setup();
  ({ foot, categoryId } = await kit.start(SPACES_CSV, ['01', '02']));
  cat.small = categoryId;
  // 价格表：「足浴包房」一组里小包（F351、F352）、大包（F353）、按摩后计时的一行（F355）；「棋牌房」一组（F354）
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const by = owner!.id;
  const [foot1] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('足浴包房', 'kangmei', ${by}, ${by}) RETURNING id`;
  const [chess] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('棋牌房', 'leisure', ${by}, ${by}) RETURNING id`;
  await ctx.sql`UPDATE room_categories SET group_id = ${foot1!.id} WHERE id = ${categoryId}`;
  for (const [key, name, group, code] of [
    ['big', '合成大包', foot1!.id, 'F353'],
    ['massage', '合成按摩间', foot1!.id, 'F355'],
    ['chess', '合成棋牌', chess!.id, 'F354'],
    ['p70', '合成 70㎡', foot1!.id, 'F356'],
    ['p100', '合成 100㎡', foot1!.id, 'F357'],
    ['p50', '合成 50㎡', foot1!.id, 'F358'],
    ['p6', '合成只有 6 小时档', foot1!.id, 'F359'],
  ] as const) {
    const [c] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_categories (name, source, sort_order, group_id, created_by, updated_by) VALUES (${name}, 'service', 90, ${group}, ${by}, ${by}) RETURNING id`;
    cat[key] = c!.id;
    await ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode) VALUES (${c!.id}, ${by}, 'free')`;
    await ctx.sql`UPDATE spaces SET room_category_id = ${c!.id} WHERE id = ${spaceId[code]!}`;
  }
  await ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode) VALUES (${categoryId}, ${by}, 'free') ON CONFLICT DO NOTHING`;
  await setPrice(SMALL, '足浴包房', cat.small);
  await setPrice(BIG, '大包房费', cat.big);
  await setPrice({ mode: 'massage', hourPrice: 8800, overnightPrice: 49900 }, '', cat.massage);
  await setPrice(SMALL, '棋牌房', cat.chess);
  await setPrice(
    {
      mode: 'package',
      tiers: [
        { hours: 4, price: 99900 },
        { hours: 12, price: 159900 },
      ],
    },
    '',
    cat.p70,
  );
  await setPrice(
    {
      mode: 'package',
      tiers: [
        { hours: 4, price: 129900 },
        { hours: 12, price: 199900 },
      ],
    },
    '',
    cat.p100,
  );
  await setPrice(
    {
      mode: 'package',
      tiers: [
        { hours: 4, price: 69900 },
        { hours: 12, price: 119900 },
      ],
    },
    '',
    cat.p50,
  );
  await setPrice(
    {
      mode: 'package',
      tiers: [
        { hours: 6, price: 149900 },
        { hours: 12, price: 189900 },
      ],
    },
    '',
    cat.p6,
  );
});
afterAll(async () => ctx?.close());

const SMALL: RoomPricePlan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 };
const BIG: RoomPricePlan = { mode: 'hourly', startPrice: 22800, startHours: 2, hourPrice: 10800 };
const openOnly = (code: string, tagCode: string) => act(code, 'open-room', { tagCode });
const register = async (code: string, tagCode: string) => {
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
    technicianId: tech['01'],
    expectedVersion: (await room(code)).version,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const runOf = async (code: string) =>
  (
    await ctx.sql<{ id: number; segments: { categoryId: number; room: string; price?: { department: string } }[] }[]>`
    SELECT id, segments FROM room_fee_runs WHERE space_id = ${spaceId[code]!} AND status = 'running'`
  )[0];

test('同一个房间类型里换房型（5e-2c）', async ({ step }) => {
  await step('开关关着：照旧只能换同一个房型', async () => {
    const [g] = await enter();
    await register('F351', g!.tagCode);
    const r = await act('F351', 'move', { toSpaceId: spaceId.F353, note: '' });
    expect([r.status, errCode(r)]).toEqual([422, 'MOVE_OTHER_TYPE']);
    expect((r.body as { error: { message: string } }).error.message).toContain('换房只能换同类型的房间');
    expect((await room('F351')).moveKey).not.toBe((await room('F353')).moveKey);
    expect((await act('F351', 'move', { toSpaceId: spaceId.F352, note: '' })).status).toBe(200);
    await finishAll('F352');
    await checkout('F352');
    await clean('F352');
    await clean('F351');
  });

  await step('开关打开：小包计费 2 小时 30 分换到大包，3 小时 15 分走收 384；明细记大包与它的营业额项', async () => {
    await rules({ newRoomFee: { enabled: true } });
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 day')::text)) WHERE key = 'room_center_rules'`;
    const [g] = await enter();
    expect((await openOnly('F351', g!.tagCode)).status).toBe(200);
    expect((await act('F351', 'fee-start')).status).toBe(200);
    await age('F351', 150);
    // 卡片：同一组的 moveKey 一样（换房框照它列能去的房），别的组不一样
    const keys = (await board()).rooms.filter((r) => r.code.startsWith('F35'));
    const key = (code: string) => keys.find((r) => r.code === code)!.moveKey;
    expect([key('F351'), key('F353'), key('F355')]).toEqual([key('F351'), key('F351'), key('F351')]);
    expect(key('F354')).not.toBe(key('F351'));
    const mv = await act('F351', 'move', { toSpaceId: spaceId.F353, note: '' });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    const run = await runOf('F353');
    expect(run!.segments.map((s) => [s.room, s.categoryId, s.price?.department])).toEqual([
      ['F351', cat.small, '足浴包房'],
      ['F353', cat.big, '大包房费'],
    ]);
    await age('F353', 45);
    expect((await room('F353')).fee).toMatchObject({ status: 'running', amount: 38400 });
    expect((await checkout('F353')).roomFee?.amount).toBe(38400 - 18800);
    expect((await feeLines(g!.visitId)).map((l) => [l.amount, l.roomCategoryId, l.roomDepartment])).toEqual([
      [18800, cat.small, '足浴包房'],
      [19600, cat.big, '大包房费'],
    ]);
    await clean('F353');
    await clean('F351');
    await selfCheck();
  });

  await step('不在同一个房间类型的照旧拒绝；在计费的换到收法不一样的房型拒绝，什么都不动', async () => {
    const [g] = await enter();
    expect((await openOnly('F351', g!.tagCode)).status).toBe(200);
    const other = await act('F351', 'move', { toSpaceId: spaceId.F354, note: '' });
    expect([other.status, errCode(other)]).toEqual([422, 'MOVE_OTHER_TYPE']);
    expect((other.body as { error: { message: string } }).error.message).toContain('不在同一个房间类型');
    expect((await act('F351', 'fee-start')).status).toBe(200);
    const mode = await act('F351', 'move', { toSpaceId: spaceId.F355, note: '' });
    expect([mode.status, errCode(mode)]).toEqual([409, 'FEE_RUN_MOVE_MODE']);
    expect((await room('F351')).guests.map((x) => x.visitId)).toEqual([g!.visitId]);
    expect((await runOf('F351'))!.segments).toHaveLength(1);
    expect((await room('F355')).status).toBe('free');
  });

  await step('只换一位（房里最后一位）同一个口径：计费单接到大包、记大包的价', async () => {
    const [g] = (await room('F351')).guests;
    const r = await api(ctx.app, ctx.clerk, 'POST', on('F351', 'move-guest'), {
      clientKey: randomUUID(),
      visitId: g!.visitId,
      toSpaceId: spaceId.F353,
      expectedVersion: (await room('F351')).version,
      note: '',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await runOf('F353'))!.segments.map((s) => s.categoryId)).toEqual([cat.small, cat.big]);
    await checkout('F353');
    await clean('F353');
    await clean('F351');
    await selfCheck();
  });
  await step('换房跨 0 点、两间房过夜价不一样：只增不减；卡片、退房预览、收银台三处一样', async () => {
    await setPrice({ ...SMALL, overnightPrice: 49900 }, '足浴包房', cat.small);
    await setPrice({ ...BIG, overnightPrice: 69900 }, '大包房费', cat.big);
    const [g] = await enter();
    expect((await openOnly('F351', g!.tagCode)).status).toBe(200);
    expect((await act('F351', 'fee-start')).status).toBe(200);
    // 开始计费挪到门店时区的昨晚 22:00 前后（0 点前 2 小时），换房在现在（0 点以后）
    const [row] = await ctx.sql<{ m: number }[]>`
      SELECT floor(extract(epoch FROM (now() AT TIME ZONE ${DEFAULT_STORE_TIMEZONE}) - date_trunc('day', now() AT TIME ZONE ${DEFAULT_STORE_TIMEZONE})) / 60)::int AS m`;
    await age('F351', Number(row!.m) + 120);
    const before = (await room('F351')).fee!.amount!;
    expect((await act('F351', 'move', { toSpaceId: spaceId.F353, note: '' })).status).toBe(200);
    const same = async (code: string) => {
      const card = (await room(code)).fee!.amount!;
      const p = await preview(code);
      const cp = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g!.visitId}`)).body as { visits: { roomFees: { amount: number }[] }[] };
      const charged = (await feeLines(g!.visitId)).filter((l) => l.status === 'active').reduce((n, l) => n + l.amount, 0);
      expect(p.roomFee!.amount + charged).toBe(card);
      expect(cp.visits[0]!.roomFees.reduce((n, f) => n + f.amount, 0)).toBe(p.roomFee!.amount);
      return card;
    };
    const after = await same('F353');
    expect(after).toBeGreaterThanOrEqual(before);
    await age('F353', 90);
    expect(await same('F353')).toBeGreaterThanOrEqual(after);
    await checkout('F353');
    await clean('F353');
    await clean('F351');
    await setPrice(SMALL, '足浴包房', cat.small);
    await setPrice(BIG, '大包房费', cat.big);
    await selfCheck();
  });

  await step('只卖套餐：换到同档更贵的房补差价；再换到更便宜的不退', async () => {
    const [g] = await enter();
    expect((await openOnly('F356', g!.tagCode)).status).toBe(200);
    expect((await act('F356', 'fee-start', { choice: 'package:4' })).status).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => l.amount)).toEqual([99900]);
    await age('F356', 60);
    expect((await act('F356', 'move', { toSpaceId: spaceId.F357, note: '' })).status).toBe(200);
    expect((await room('F357')).fee).toMatchObject({ status: 'running', amount: 129900 });
    await age('F357', 30);
    // 换去的房型没有选的那一档（只有 6、12 小时档）：接不上，拒绝、什么都不动（Codex #775）
    const tier = await act('F357', 'move', { toSpaceId: spaceId.F359, note: '' });
    expect([tier.status, errCode(tier)]).toEqual([409, 'FEE_RUN_MOVE_TIER']);
    expect((await room('F359')).status).toBe('free');
    expect((await room('F357')).fee).toMatchObject({ status: 'running', amount: 129900 });
    expect((await act('F357', 'move', { toSpaceId: spaceId.F358, note: '' })).status).toBe(200);
    expect((await room('F358')).fee).toMatchObject({ status: 'running', amount: 129900 });
    expect((await checkout('F358')).roomFee?.amount).toBe(30000);
    for (const c of ['F356', 'F357', 'F358']) await clean(c);
    await selfCheck();
  });
  await step('项目与房间按房间类型读（第 8 节第 9 条）：组里第一行设的就是这一组的；组里别的行原来设得不一样的也照它', async () => {
    const items = (v: Record<number, string[]>) =>
      ctx.sql`UPDATE settings SET value = jsonb_set(value - 'itemCategoryIds', '{itemCategories}', ${ctx.sql.json(v as never)}) WHERE key = 'room_center_rules'`;
    // 小包（组里第一行）能做足疗；大包原来单独设成只做 SPA（升级前留下的不一样）
    await items({ [cat.small!]: ['足疗'], [cat.big!]: ['SPA'] });
    const [g] = await enter();
    await register('F353', g!.tagCode);
    expect((await room('F353')).itemCategories).toEqual(['足疗']);
    await finishAll('F353');
    await checkout('F353');
    await clean('F353');
    // 组里第一行不做足疗：这一组都不做
    await items({ [cat.small!]: ['SPA'], [cat.big!]: ['足疗'] });
    const [h] = await enter();
    const r = await api(ctx.app, ctx.clerk, 'POST', on('F353', 'register'), {
      clientKey: randomUUID(),
      itemId: foot,
      tier: 'standard',
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 19800,
      tagCode: h!.tagCode,
      technicianId: tech['01'],
      expectedVersion: (await room('F353')).version,
    });
    expect([r.status, errCode(r)]).toEqual([422, 'ROOM_NOT_FOR_ITEM']);
    await allowAllRoomMatrix(ctx);
  });

  await step('自动排房默认全参与（店主 2026-12-19）：按小时、只卖套餐的房默认照样留给排队的客人；后台批量设为不参加自动排房后跳过它们、留给按摩后计时的房', async () => {
    const [g1] = await enter();
    const w1 = await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/waits', { clientKey: randomUUID(), visitId: g1!.visitId, itemId: foot, tier: null });
    expect(w1.status, JSON.stringify(w1.body)).toBe(200);
    await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    const [held1] = await ctx.sql<{ id: number; heldSpaceId: number | null }[]>`SELECT id, held_space_id FROM room_waits WHERE visit_id = ${g1!.visitId} AND status = 'held'`;
    expect(held1?.heldSpaceId === undefined ? null : Number(held1.heldSpaceId)).toBe(spaceId.F351);
    await ctx.sql`UPDATE room_waits SET status = 'cancelled', held_space_id = NULL, ended_at = now() WHERE id = ${held1!.id}`;

    // 后台批量把按小时、只卖套餐的房加入「不参加自动排房」后，排队自动留房只留给未排除的 F355
    await rules({
      autoExcluded: ['F351', 'F352', 'F353', 'F354', 'F356', 'F357', 'F358', 'F359'].map((c) => spaceId[c]!),
    });
    const [g2] = await enter();
    const w2 = await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/waits', { clientKey: randomUUID(), visitId: g2!.visitId, itemId: foot, tier: null });
    expect(w2.status, JSON.stringify(w2.body)).toBe(200);
    await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
    const [held2] = await ctx.sql<{ heldSpaceId: number | null }[]>`SELECT held_space_id FROM room_waits WHERE visit_id = ${g2!.visitId} AND status = 'held'`;
    expect(held2?.heldSpaceId === undefined ? null : Number(held2.heldSpaceId)).toBe(spaceId.F355);
    await rules({ autoExcluded: [] });
  });
});

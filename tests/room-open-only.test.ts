// 房间价格表 5e-2b（店主 2026-12-16 JG6、FJ6、FJ52，docs/ROOM_PRICE_TABLE.md 第 4.2 节、第 8 节第 3 条）：足浴包房、棋牌房「只开房」，接上数据库走一遍。
//   · 开关关着：只开房拒绝，照旧开房要先选项目；
//   · 开关打开、价格表按小时：只开房（登记单 kind = room，不挂账、不派钟）→ 开始计费，起开 188 / 2 小时，3 小时 15 分退房收 364；
//   · 暂不计费：以后再点开始计费，从点的那一刻起算，不是从开房那刻（@parent 提醒）；
//   · 按摩后计时的房不能只开房；同房加人只开房、房里有人才能加；
//   · 只开房的客人：能就地加项目；能换房（计费单跟着走）；能撤房；收银台直接结账照计费单收、同房还有人时不收、最后一位结清；
//   · 房费与账单的自检照常通过。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import { api, setup, type TestContext, errCode } from './helpers';
import { payInCash } from './desk-kit';
import { roomFeeKit } from './room-fee-kit';

let ctx: TestContext;
let foot = 0;
const kit = roomFeeKit(() => ctx);
const { spaceId, room, on, act, roomRules: rules, finishAll, checkout, clean, feeLines, tech, enter, setPrice, age, roomChargesOk: selfCheck } = kit;

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,F,F341,足浴,2,合成包房一号,,合成 F341,', 'L3,F,F342,足浴,2,合成包房二号,,合成 F342,'].join('\r\n');

beforeAll(async () => {
  ctx = await setup();
  ({ foot } = await kit.start(SPACES_CSV));
  await kit.useLegacyPlan();
  await kit.joinFootGroup();
});
afterAll(async () => ctx?.close());

const HOURLY: RoomPricePlan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 };
const openOnly = (code: string, tagCode: string, extra: Record<string, unknown> = {}) => act(code, 'open-room', { tagCode, ...extra });
const kindOf = async (visitId: number) => (await ctx.sql<{ kind: string }[]>`SELECT kind FROM room_registrations WHERE visit_id = ${visitId} ORDER BY id DESC LIMIT 1`)[0]?.kind;
const pay = (visitIds: number[]) => payInCash(ctx, visitIds);

test('只开房（5e-2b）', async ({ step }) => {
  await step('开关关着：只开房拒绝，照旧开房要先选项目', async () => {
    await setPrice(HOURLY, '足浴包房');
    const [g] = await enter();
    const r = await openOnly('F341', g!.tagCode);
    expect([r.status, errCode(r)]).toEqual([422, 'NEW_ROOM_FEE_OFF']);
    expect((await room('F341')).status).toBe('free');
    // 卡片上不标「能只开房」（F8 照旧直接选项目）
    expect((await room('F341')).openOnly ?? false).toBe(false);
  });

  await step('开关打开：只开房（不挂账、不派钟）→ 开始计费先挂起开 188；3 小时 15 分退房收 364', async () => {
    await rules({ newRoomFee: { enabled: true } });
    // 打开的时刻往前挪一天：下面把开房的时刻往前挪的用例，仍算「新房费计价」打开以后开的房
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 day')::text)) WHERE key = 'room_center_rules'`;
    expect((await room('F341')).openOnly).toBe(true);
    const [g] = await enter();
    const r = await openOnly('F341', g!.tagCode);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await kindOf(g!.visitId)).toBe('room');
    const card = await room('F341');
    expect(card.status).toBe('in_use');
    expect(card.fee).toMatchObject({ status: 'off', startText: '起开 2 小时 ¥188' });
    expect(await feeLines(g!.visitId)).toEqual([]);
    expect((await act('F341', 'fee-start')).status).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => l.amount)).toEqual([18800]);
    await age('F341', 195);
    expect((await room('F341')).fee).toMatchObject({ status: 'running', amount: 36400 });
    expect((await checkout('F341')).roomFee?.amount).toBe(17600);
    expect((await feeLines(g!.visitId)).map((l) => [l.amount, l.roomDepartment])).toEqual([
      [18800, '足浴包房'],
      [17600, '足浴包房'],
    ]);
    const history = (await api(ctx.app, ctx.clerk, 'GET', on('F341', 'history'))).body.rows.map((x: { text: string }) => x.text);
    expect(
      history.some((t: string) => t.includes('只开房（不做项目）')),
      JSON.stringify(history),
    ).toBe(true);
    await clean('F341');
    await selfCheck();
  });

  await step('暂不计费：开房 60 分钟后才点开始计费，从点的那一刻起算（不是开房那刻）', async () => {
    const [g] = await enter();
    expect((await openOnly('F342', g!.tagCode)).status).toBe(200);
    // 只把登记往前挪 60 分钟（开房在 60 分钟前，还没计费）
    await ctx.sql.begin(async (tx) => {
      await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
      await tx`UPDATE room_registrations SET opened_at = opened_at - interval '60 minutes' WHERE space_id = ${spaceId.F342!} AND status = 'open'`;
      await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
    });
    expect((await room('F342')).fee).toMatchObject({ status: 'off' });
    expect((await act('F342', 'fee-start')).status).toBe(200);
    const [run] = await ctx.sql<{ startedAt: Date }[]>`SELECT started_at FROM room_fee_runs WHERE space_id = ${spaceId.F342!} AND status = 'running'`;
    expect(Math.abs(new Date(run!.startedAt).getTime() - Date.now())).toBeLessThan(60_000);
    // 点了以后 2 小时 5 分：还在起开的 2 小时里（整点后 10 分钟内不加收），只收 188；开房以来的 60 分钟不算
    await age('F342', 125);
    expect((await room('F342')).fee).toMatchObject({ status: 'running', amount: 18800 });
    // 退房这一刻应收 188、已挂 188：不再补
    expect((await checkout('F342')).roomFee?.amount ?? 0).toBe(0);
    expect((await feeLines(g!.visitId)).map((l) => l.amount)).toEqual([18800]);
    await clean('F342');
    await selfCheck();
  });

  await step('按摩后计时的房不能只开房；同房加人要房里有人', async () => {
    await setPrice({ mode: 'massage', hourPrice: 8800 }, '按摩房');
    expect((await room('F341')).openOnly).toBe(false);
    const [g] = await enter();
    const r = await openOnly('F341', g!.tagCode);
    expect([r.status, errCode(r)]).toEqual([422, 'OPEN_ONLY_PLAN']);
    await setPrice(HOURLY, '足浴包房');
    const j = await openOnly('F341', g!.tagCode, { join: true });
    expect([j.status, errCode(j)]).toEqual([409, 'ROOM_EMPTY']);
  });

  await step('只开房的客人就地加项目；同房再加一位只开房；换房计费单跟着走；收银台：房里还有人不收、最后一位结清', async () => {
    const [g, h] = await enter(2);
    expect((await openOnly('F341', g!.tagCode)).status).toBe(200);
    expect((await act('F341', 'fee-start')).status).toBe(200);
    const add = await api(ctx.app, ctx.clerk, 'POST', on('F341', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g!.visitId,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['01'],
      callType: 'designated',
      start: 'now',
      expectedTotal: 19800,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    expect((await openOnly('F341', h!.tagCode, { join: true })).status).toBe(200);
    expect(await kindOf(h!.visitId)).toBe('room');
    await finishAll('F341');
    const mv = await act('F341', 'move', { toSpaceId: spaceId.F342, note: '' });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect((await room('F342')).fee).toMatchObject({ status: 'running' });
    await age('F342', 195);
    // 先结第一位：房里还有第二位，这次不收房费（留给房间结束）
    await pay([g!.visitId]);
    expect((await feeLines(g!.visitId)).map((l) => l.amount)).toEqual([18800]);
    // 第二位结账，房间结束：照计费单补 176，挂在开始计费那位（已经结账离店的不再挂，挂这次结账的这位）
    await pay([h!.visitId]);
    const all = [...(await feeLines(g!.visitId)), ...(await feeLines(h!.visitId))].filter((l) => l.status === 'active').map((l) => l.amount);
    expect(all.reduce((a, b) => a + b, 0)).toBe(36400);
    await clean('F342');
    await selfCheck();
  });

  await step('只开房以后撤房：房间回空闲、不收房费（还没开始计费）', async () => {
    // 上一步换房换走了，原来那间待清
    await clean('F341');
    const [g] = await enter();
    expect((await openOnly('F341', g!.tagCode)).status).toBe(200);
    const r = await act('F341', 'revoke', { reason: '开错房了' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await room('F341')).status).toBe('free');
    expect(await feeLines(g!.visitId)).toEqual([]);
    await selfCheck();
  });

  await step('只开房的计费能撤销（15 分钟内，起开费作废）；两位只开房的客人一起结账只收一次', async () => {
    const [g, h] = await enter(2);
    expect((await openOnly('F341', g!.tagCode)).status).toBe(200);
    expect((await act('F341', 'fee-start')).status).toBe(200);
    const runId = (await room('F341')).fee!.runId;
    const rv = await act('F341', 'fee-revoke', { runId, reason: '客人说不用房了' });
    expect(rv.status, JSON.stringify(rv.body)).toBe(200);
    expect((await feeLines(g!.visitId)).map((l) => [l.status, l.amount])).toEqual([['voided', 18800]]);
    // 重新开始计费，再加一位只开房，两位合在一起结账：房费整段只收一次
    expect((await act('F341', 'fee-start')).status).toBe(200);
    expect((await openOnly('F341', h!.tagCode, { join: true })).status).toBe(200);
    await age('F341', 195);
    await pay([g!.visitId, h!.visitId]);
    const active = [...(await feeLines(g!.visitId)), ...(await feeLines(h!.visitId))].filter((l) => l.status === 'active').map((l) => l.amount);
    expect(active.reduce((a, b) => a + b, 0)).toBe(36400);
    expect((await room('F341')).status).not.toBe('in_use');
    await clean('F341');
    await selfCheck();
  });
});

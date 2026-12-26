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
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import { sweepAutoDirty } from '../src/server/modules/room-center-auto';
import { api, setup, type TestContext, errCode } from './helpers';
import { roomFeeKit } from './room-fee-kit';

let ctx: TestContext;
const kit = roomFeeKit(() => ctx);
const { room, on, act, roomRules: rules, finishAll, checkout, clean, feeLines, enter, register, setPrice, age, ageEnd, roomChargesOk: selfCheck } = kit;

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,F,F331,足浴,2,合成按摩一号,,合成 F331,', 'L3,F,F332,足浴,2,合成按摩二号,,合成 F332,'].join('\r\n');

beforeAll(async () => {
  ctx = await setup();
  await kit.start(SPACES_CSV);
  await kit.useLegacyPlan();
  await kit.joinFootGroup();
});
afterAll(async () => ctx?.close());

const MASSAGE: RoomPricePlan = { mode: 'massage', hourPrice: 8800, freeMinutes: 30 };
const sweep = () => sweepAutoDirty({ sql: ctx.sql, config: ctx.config }, new Date());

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

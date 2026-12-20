// 房间价格表 5e-1：计费单怎么算（@shared/room-fee-run-quote）。旧快照照第 3 批的算法一分不变；价格表快照照 5a。纯函数，不连库。
import { describe, expect, it } from 'vitest';
import { DEFAULT_STORE_TIMEZONE } from '../src/shared/business-date';
import { feeQuoteText, roomFeeQuote } from '../src/shared/room-fee-calc';
import { feeRunQuoteOf, feeStartPreview, priceChoicesOf, priceStartProblem, type FeeRunQuote } from '../src/shared/room-fee-run-quote';
import type { RoomFeePlan } from '../src/shared/room-fees';
import { fullPricePlan, type PlanClock } from '../src/shared/room-price-plan';

const CLOCK: PlanClock = { timeZone: DEFAULT_STORE_TIMEZONE, businessStartHour: 6 };
const at = (s: string) => new Date(`${s}+08:00`).getTime();
const iso = (s: string) => new Date(at(s)).toISOString();
const M = 60_000;
const ok = (q: FeeRunQuote | string): FeeRunQuote => {
  if (typeof q === 'string') throw new Error(q);
  return q;
};

const LEGACY: RoomFeePlan = {
  mode: 'hourly',
  hourPrice: 8800,
  minHours: 2,
  graceMinutes: 10,
  autoPackage: true,
  nightPrice: null,
  packages: [{ hours: 12, price: 69900 }],
  openAsk: 'ask',
  freeForService: true,
  corkage: false,
  capacityBlock: false,
};

describe('旧快照（5e 以前开始计费的单）：照第 3 批的算法，一分不变', () => {
  it('跟 roomFeeQuote 逐分钟一样（起开、按小时、满额转套餐）', () => {
    const start = at('2026-12-16T20:00');
    for (const minutes of [0, 30, 130, 131, 195, 600, 13 * 60 + 5, 30 * 60]) {
      const end = start + minutes * M;
      const old = roomFeeQuote([{ startMs: start, plan: LEGACY, room: 'F301' }], end);
      if (typeof old === 'string') throw new Error(old);
      const q = ok(feeRunQuoteOf([{ at: new Date(start).toISOString(), room: 'F301', plan: LEGACY }], null, end, CLOCK));
      expect([q.amount, q.text, q.priced]).toEqual([old.amount, feeQuoteText(old), false]);
    }
  });
  it('换过房的旧单照旧分段', () => {
    const segs = [
      { at: iso('2026-12-16T20:00'), room: 'F301', plan: LEGACY },
      { at: iso('2026-12-16T21:30'), room: 'F302', plan: { ...LEGACY, hourPrice: 9900 } },
    ];
    const end = at('2026-12-16T23:40');
    const old = roomFeeQuote(
      segs.map((s) => ({ startMs: Date.parse(s.at), plan: s.plan, room: s.room })),
      end,
    );
    expect(ok(feeRunQuoteOf(segs, null, end, CLOCK)).amount).toBe(typeof old === 'string' ? NaN : old.amount);
  });
});

describe('价格表快照：照 5a', () => {
  const hourly = fullPricePlan({ mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, capPrice: 79900, capHours: 12 });
  const seg = (plan = hourly, extra = {}) => [{ at: iso('2026-12-16T14:00'), room: 'F301', price: { plan, department: '足浴包房', ...extra } }];

  it('按小时：起开价单独一格，3 小时 15 分收 364；开始那一刻先挂 188（起开 2 小时）', () => {
    expect(ok(feeRunQuoteOf(seg(), null, at('2026-12-16T17:15'), CLOCK))).toMatchObject({ amount: 36400, priced: true, text: '起开 2 小时 ¥188 + 之后 2 小时 ¥176 = ¥364' });
    expect(ok(feeRunQuoteOf(seg(), null, at('2026-12-16T14:00'), CLOCK))).toMatchObject({ amount: 18800, startHours: 2 });
    expect(feeStartPreview({ price: hourly }, at('2026-12-16T14:00'), CLOCK)).toEqual({ choices: [], startText: '起开 2 小时 ¥188' });
  });
  it('按小时带纯数字过夜价：过 0 点这一晚最多收过夜价，卡片写「过夜」到次日 12:00', () => {
    const plan = fullPricePlan({ mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, overnightPrice: 49900 });
    const q = ok(feeRunQuoteOf([{ at: iso('2026-12-16T22:00'), room: 'F301', price: { plan, department: '棋牌房' } }], null, at('2026-12-17T08:00'), CLOCK));
    expect([q.amount, q.round, q.untilMs]).toEqual([49900, '过夜', at('2026-12-17T12:00')]);
  });
  it('只卖套餐：要先选档；卡片写这一档到几点', () => {
    const plan = fullPricePlan({
      mode: 'package',
      tiers: [
        { hours: 6, price: 99900 },
        { hours: 12, price: 159900 },
      ],
    });
    expect(priceChoicesOf(plan).map((c) => c.value)).toEqual(['package:6', 'package:12']);
    expect(feeRunQuoteOf(seg(plan), null, at('2026-12-16T15:00'), CLOCK)).toMatch(/先选一档/);
    const q = ok(feeRunQuoteOf(seg(plan), { kind: 'package', hours: 6 }, at('2026-12-16T15:00'), CLOCK));
    expect([q.amount, q.round, q.untilMs]).toEqual([99900, '6 小时档', at('2026-12-16T20:00')]);
    expect(ok(feeRunQuoteOf(seg(plan), { kind: 'package', hours: 6 }, at('2026-12-17T03:00'), CLOCK)).amount).toBe(159900 + 99900);
  });
  it('按摩后计时：开始计费当一次「还在」，从免费结束起算；又上钟上钟期间不计、下钟后再免费再确认（JG18）', () => {
    const plan = fullPricePlan({ mode: 'massage', hourPrice: 8800, overnightPrice: 49900 });
    const services = [{ startMs: at('2026-12-16T21:00'), endMs: at('2026-12-16T22:30') }];
    const run = [{ at: iso('2026-12-16T23:20'), room: 'F301', price: { plan, department: '按摩房', services, stillHereAt: [at('2026-12-16T23:20')] } }];
    expect(ok(feeRunQuoteOf(run, null, at('2026-12-16T23:40'), CLOCK)).amount).toBe(8800);
    expect(ok(feeRunQuoteOf(run, null, at('2026-12-17T08:00'), CLOCK)).amount).toBe(49900);
    // 23:30 又上钟、00:30 下钟：23:00–23:30 收一小时，再免费到 01:00，没再确认的不收、标待确认
    const later = [{ startMs: at('2026-12-16T23:30'), endMs: at('2026-12-17T00:30') }];
    const q = ok(feeRunQuoteOf(run, null, at('2026-12-17T02:00'), CLOCK, later));
    expect([q.amount, q.pending, q.round]).toEqual([8800, true, null]);
  });
  it('客房、按人按小时这一批不在这里开始计费；不收的不收', () => {
    expect(priceStartProblem(fullPricePlan({ mode: 'hotel', startPrice: 49900, startHours: 3, overnightPrice: 69900 }))).toMatch(/入住单或使用单/);
    expect(ok(feeRunQuoteOf(seg(fullPricePlan({ mode: 'free' })), null, at('2026-12-16T18:00'), CLOCK)).amount).toBe(0);
  });
  it('换个门店时区照门店的 0 点算，不按进程时区', () => {
    const plan = fullPricePlan({ mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, overnightPrice: 49900 });
    const tz9: PlanClock = { timeZone: 'Asia/Tokyo', businessStartHour: 6 };
    const at9 = (s: string) => new Date(`${s}+09:00`).getTime();
    const q = ok(feeRunQuoteOf([{ at: new Date(at9('2026-12-16T22:00')).toISOString(), room: 'F301', price: { plan, department: '棋牌房' } }], null, at9('2026-12-17T08:00'), tz9));
    expect(q.amount).toBe(49900);
  });
});

describe('5e-2c 同一个房间类型里换房型：分段算，不重新起开（docs/ROOM_PRICE_TABLE.md 第 8 节第 8 条）', () => {
  const small = fullPricePlan({ mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, capPrice: 79900, capHours: 12 });
  const big = fullPricePlan({ mode: 'hourly', startPrice: 22800, startHours: 2, hourPrice: 10800, capPrice: 99900, capHours: 12 });
  const segAt = (s: string, room: string, plan: typeof small) => ({ at: iso(s), room, price: { plan, department: '足浴包房' } });

  it('换到同价的房和不分段一分不差', () => {
    const one = [segAt('2026-12-16T14:00', 'F301', small)];
    const two = [...one, segAt('2026-12-16T16:30', 'F302', small)];
    for (const end of ['2026-12-16T14:00', '2026-12-16T16:31', '2026-12-16T17:15', '2026-12-17T02:00', '2026-12-17T15:00']) {
      expect(ok(feeRunQuoteOf(two, null, at(end), CLOCK))).toEqual(ok(feeRunQuoteOf(one, null, at(end), CLOCK)));
    }
  });
  it('2 小时 30 分换到贵的房、3 小时 15 分走：起开照第一间 188 + 第 3 小时 88（换房前过了宽限）+ 第 4 小时按新房 108 = 384', () => {
    const segs = [segAt('2026-12-16T14:00', 'F301', small), segAt('2026-12-16T16:30', 'F501', big)];
    const q = ok(feeRunQuoteOf(segs, null, at('2026-12-16T17:15'), CLOCK));
    expect([q.amount, q.text, q.startHours]).toEqual([38400, '换房分段：F301 ¥276 + F501 ¥108 = ¥384', 2]);
    // 换房那一刻不多收
    expect(ok(feeRunQuoteOf(segs, null, at('2026-12-16T16:30'), CLOCK)).amount).toBe(27600);
  });
  it('换到便宜的房：之后按便宜的收，已经过去的不退', () => {
    const segs = [segAt('2026-12-16T14:00', 'F501', big), segAt('2026-12-16T16:30', 'F301', small)];
    expect(ok(feeRunQuoteOf(segs, null, at('2026-12-16T17:15'), CLOCK)).amount).toBe(22800 + 10800 + 8800);
  });
  it('只卖套餐：同一档按新房型补差价，换回小房不退；超时升档按现在这间', () => {
    const p70 = fullPricePlan({
      mode: 'package',
      tiers: [
        { hours: 4, price: 99900 },
        { hours: 12, price: 159900 },
      ],
    });
    const p100 = fullPricePlan({
      mode: 'package',
      tiers: [
        { hours: 4, price: 129900 },
        { hours: 12, price: 199900 },
      ],
    });
    const choice = { kind: 'package' as const, hours: 4 };
    const up = [segAt('2026-12-16T14:00', 'P1', p70), segAt('2026-12-16T15:00', 'P2', p100)];
    expect(ok(feeRunQuoteOf(up, choice, at('2026-12-16T17:00'), CLOCK)).amount).toBe(129900);
    const back = [...up, segAt('2026-12-16T16:00', 'P1', p70)];
    expect(ok(feeRunQuoteOf(back, choice, at('2026-12-16T17:00'), CLOCK)).amount).toBe(129900);
    // 在大房超时：升到大房的 12 小时档
    const stay = ok(feeRunQuoteOf(up, choice, at('2026-12-16T19:00'), CLOCK));
    expect(stay.amount).toBe(ok(feeRunQuoteOf([segAt('2026-12-16T14:00', 'P2', p100)], choice, at('2026-12-16T19:00'), CLOCK)).amount);
  });
  it('刚过整点、还在宽限里换房：旧房不多收这一小时，这一小时按新房收', () => {
    const segs = [segAt('2026-12-16T14:00', 'F301', small), segAt('2026-12-16T16:05', 'F501', big)];
    // 换房那一刻：2 小时 5 分还在宽限里，旧房只收起开
    expect(ok(feeRunQuoteOf(segs, null, at('2026-12-16T16:05'), CLOCK)).amount).toBe(18800);
    // 2 小时 30 分走：第 3 小时按大包 108，不是小包 88 再加大包
    expect(ok(feeRunQuoteOf(segs, null, at('2026-12-16T16:30'), CLOCK))).toMatchObject({ amount: 18800 + 10800, text: '换房分段：F301 ¥188 + F501 ¥108 = ¥296' });
  });
  it('整点后不加收的分钟按当时所在的房（组里两行设得不一样，JG39 改 FJ50 的半句）', () => {
    const lenient = fullPricePlan({ ...big, graceMinutes: 30 });
    const segs = [segAt('2026-12-16T14:00', 'F301', small), segAt('2026-12-16T16:05', 'F501', lenient)];
    // 2 小时 20 分：在大包的 30 分钟里，不加收；照第一间（10 分钟）会多收一小时
    expect(ok(feeRunQuoteOf(segs, null, at('2026-12-16T16:20'), CLOCK)).amount).toBe(18800);
    expect(ok(feeRunQuoteOf(segs, null, at('2026-12-16T16:31'), CLOCK)).amount).toBe(18800 + 10800);
    // 反过来：从宽限 30 分钟的房换到 10 分钟的房，2 小时 20 分就加收（按小包每小时）
    const back = [segAt('2026-12-16T14:00', 'F501', lenient), segAt('2026-12-16T16:05', 'F301', small)];
    expect(ok(feeRunQuoteOf(back, null, at('2026-12-16T16:20'), CLOCK)).amount).toBe(22800 + 8800);
  });
  it('换房跨 0 点、两间房过夜价不一样：逐 5 分钟只增不减', () => {
    const n1 = fullPricePlan({ mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, overnightPrice: 49900 });
    const n2 = fullPricePlan({ mode: 'hourly', startPrice: 22800, startHours: 2, hourPrice: 10800, overnightPrice: 69900 });
    for (const [a, b] of [
      [n1, n2],
      [n2, n1],
    ] as const) {
      const segs = [segAt('2026-12-16T22:00', 'F301', a), segAt('2026-12-17T00:30', 'F501', b)];
      let prev = 0;
      for (let t = at('2026-12-16T22:00'); t <= at('2026-12-17T16:00'); t += 5 * M) {
        const q = ok(feeRunQuoteOf(segs, null, t, CLOCK));
        expect(q.amount, new Date(t).toISOString()).toBeGreaterThanOrEqual(prev);
        prev = q.amount;
      }
    }
  });
  it('起开照第一间房（Codex #775）：换到起开更长的房不白给时长，换到起开更短的房不在原起开里加收', () => {
    const long = fullPricePlan({ mode: 'hourly', startPrice: 42800, startHours: 4, hourPrice: 10800 });
    // 188 / 2 小时开始，2 小时 5 分换到 428 / 4 小时 + 108 的房，3 小时 15 分走：第 3、4 小时按新房每小时 = 188 + 216
    const up = [segAt('2026-12-16T14:00', 'F301', small), segAt('2026-12-16T16:05', 'F701', long)];
    expect(ok(feeRunQuoteOf(up, null, at('2026-12-16T17:15'), CLOCK)).amount).toBe(18800 + 2 * 10800);
    // 428 / 4 小时开始，2 小时 5 分换到 188 / 2 小时的房，3 小时 15 分走：还在第一间的起开 4 小时里，只收 428
    const down = [segAt('2026-12-16T14:00', 'F701', long), segAt('2026-12-16T16:05', 'F301', small)];
    expect(ok(feeRunQuoteOf(down, null, at('2026-12-16T17:15'), CLOCK)).amount).toBe(42800);
    // 过了第一间的起开 4 小时，按现在这间的每小时 88
    expect(ok(feeRunQuoteOf(down, null, at('2026-12-16T18:30'), CLOCK)).amount).toBe(42800 + 8800);
  });
  it('收法不一样的段算不了（换房那一步先拦）', () => {
    const massage = fullPricePlan({ mode: 'massage', hourPrice: 8800, overnightPrice: 49900 });
    const segs = [segAt('2026-12-16T14:00', 'F301', small), segAt('2026-12-16T15:00', 'A1', massage)];
    expect(feeRunQuoteOf(segs, null, at('2026-12-16T16:00'), CLOCK)).toMatch(/收法不一样/);
  });
});

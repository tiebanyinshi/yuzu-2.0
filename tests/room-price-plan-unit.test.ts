// 房间价格表 5a：6 种收法的校验与算价（房间价格表设计稿（PR #719）第 4 节算例，一分不差）。纯函数，不连库。
import { describe, expect, it } from 'vitest';
import { DEFAULT_STORE_TIMEZONE } from '../src/shared/business-date';
import { planQuoteText, roomPricePlanProblem, roomPriceQuote, type PlanClock, type PlanQuote, type PlanQuoteOptions, type RoomPricePlan, type RoomPriceTimeline } from '../src/shared/room-price-plan';

const CLOCK: PlanClock = { timeZone: DEFAULT_STORE_TIMEZONE, businessStartHour: 6 };
/** 门店时区（北京时间）的某一刻；进程时区固定 UTC，0–8 点在 UTC 是前一天 */
const at = (s: string) => new Date(`${s}+08:00`).getTime();
const H = 3_600_000;
const M = 60_000;

function quote(plan: RoomPricePlan, t: RoomPriceTimeline, endMs: number, clock = CLOCK, opts: PlanQuoteOptions = {}): PlanQuote {
  const q = roomPriceQuote(plan, t, endMs, clock, opts);
  if (typeof q === 'string') throw new Error(q);
  return q;
}

// ───────────────────────── 4.1 按摩后计时 ─────────────────────────

describe('按摩后计时（每小时 88，过夜 499，下钟后免费 30 分钟）', () => {
  const plan: RoomPricePlan = { mode: 'massage', hourPrice: 8800, overnightPrice: 49900 };
  const massage = (services: [string, string | null][], stillHere: string[] = []): RoomPriceTimeline => ({
    mode: 'massage',
    services: services.map(([a, b]) => ({ startMs: at(a), endMs: b === null ? null : at(b) })),
    stillHereAt: stillHere.map(at),
  });
  const down2230 = (stillHere: string[] = ['2026-12-16T23:00']) => massage([['2026-12-16T21:00', '2026-12-16T22:30']], stillHere);

  it('算例：22:30 下钟、23:05 走收 0（免费结束后 10 分钟内走不收）', () => {
    expect(quote(plan, down2230([]), at('2026-12-16T23:05')).amount).toBe(0);
    expect(quote(plan, down2230(), at('2026-12-16T23:05')).amount).toBe(0);
  });

  it('算例：23:40 走收 88（从免费结束 23:00 起算）', () => {
    const q = quote(plan, down2230(), at('2026-12-16T23:40'));
    expect(q.amount).toBe(8800);
    expect(planQuoteText(q)).toBe('23:00–23:40 1 小时 ¥88');
  });

  it('算例：次日 01:20 走收 264（过了 0 点，没到过夜价按小时）', () => {
    expect(quote(plan, down2230(), at('2026-12-17T01:20')).amount).toBe(26400);
  });

  it('算例：睡到次日 08:00 收 499', () => {
    const q = quote(plan, down2230(), at('2026-12-17T08:00'));
    expect(q.amount).toBe(49900);
    expect(q.lines.at(-1)!.kind).toBe('night');
    expect(q.lines.at(-1)!.text).toBe('23:00–次日 08:00 过夜 ¥499（按小时 ¥792）');
  });

  it('算例：01:00 下钟、睡到 13:00 收 587（过夜管到 12:00，之后接着按小时）', () => {
    const q = quote(plan, massage([['2026-12-16T23:30', '2026-12-17T01:00']], ['2026-12-17T01:30']), at('2026-12-17T13:00'));
    expect(q.amount).toBe(58700);
    expect(q.lines.filter((l) => l.amount > 0).map((l) => [l.kind, l.amount])).toEqual([
      ['night', 49900],
      ['hourly', 8800],
    ]);
  });

  it('免费到点还没点「还在」：不收、标待确认；点了「还在」才从免费结束那一刻算', () => {
    const q = quote(plan, down2230([]), at('2026-12-16T23:40'));
    expect(q.amount).toBe(0);
    expect(q.pending).toBe(true);
    expect(planQuoteText(q)).toBe('不收房费');
    // 「还在」点得晚，照样从 23:00 算
    expect(quote(plan, down2230(['2026-12-16T23:35']), at('2026-12-16T23:40')).amount).toBe(8800);
    // 免费里还没到点：不待确认，卡片显示免费到几点
    const free = quote(plan, down2230([]), at('2026-12-16T22:50'));
    expect(free.pending).toBe(false);
    expect(free.untilMs).toBe(at('2026-12-16T23:00'));
  });

  it('上着钟：不收', () => {
    const q = quote(plan, massage([['2026-12-16T21:00', null]]), at('2026-12-16T23:40'));
    expect(q.amount).toBe(0);
    expect(q.lines[0]!.text).toBe('21:00 起上钟中，不收');
  });

  it('几位技师：从最后一位下钟算免费', () => {
    const t = massage(
      [
        ['2026-12-16T21:00', '2026-12-16T22:00'],
        ['2026-12-16T21:30', '2026-12-16T22:30'],
      ],
      ['2026-12-16T23:00'],
    );
    expect(quote(plan, t, at('2026-12-16T23:10')).amount).toBe(0);
    expect(quote(plan, t, at('2026-12-16T23:11')).amount).toBe(8800);
  });

  it('免费 0 分钟：下钟就从下钟那一刻算', () => {
    const zero = { ...plan, freeMinutes: 0 };
    const t = massage([['2026-12-16T21:00', '2026-12-16T22:30']], ['2026-12-16T22:30']);
    expect(quote(zero, t, at('2026-12-16T22:40')).amount).toBe(0);
    expect(quote(zero, t, at('2026-12-16T23:41')).amount).toBe(17600);
  });

  it('整点后正好 10 分钟不加收，第 11 分钟加一小时', () => {
    expect(quote(plan, down2230(), at('2026-12-17T00:10')).amount).toBe(8800);
    expect(quote(plan, down2230(), at('2026-12-17T00:11')).amount).toBe(17600);
  });

  it('正好 0 点：0 点走不算过夜，过了 0 点才封顶', () => {
    const cheapNight = { ...plan, overnightPrice: 10000 };
    const t = massage([['2026-12-16T20:00', '2026-12-16T22:00']], ['2026-12-16T22:30']);
    expect(quote(cheapNight, t, at('2026-12-17T00:00')).amount).toBe(17600);
    expect(quote(cheapNight, t, at('2026-12-17T00:01')).amount).toBe(10000);
    // 免费正好 0 点结束：从 0 点起算，这一晚封顶
    const t0 = massage([['2026-12-16T22:00', '2026-12-16T23:30']], ['2026-12-17T00:00']);
    expect(quote(plan, t0, at('2026-12-17T09:00')).amount).toBe(49900);
  });

  it('次日 12:00 整：过夜正好收完；12:10 还在不加收；12:11 加一小时', () => {
    const t = massage([['2026-12-16T23:30', '2026-12-17T01:00']], ['2026-12-17T01:30']);
    expect(quote(plan, t, at('2026-12-17T12:00')).amount).toBe(49900);
    expect(quote(plan, t, at('2026-12-17T12:10')).amount).toBe(49900);
    expect(quote(plan, t, at('2026-12-17T12:11')).amount).toBe(58700);
  });

  it('跨两个夜：每晚封顶一次，最后 12:00 以后按小时', () => {
    const q = quote(plan, down2230(), at('2026-12-18T13:00'));
    expect(q.lines.filter((l) => l.amount > 0).map((l) => [l.kind, l.amount])).toEqual([
      ['night', 49900],
      ['night', 49900],
      ['hourly', 8800],
    ]);
    expect(q.amount).toBe(108600);
  });

  describe('没用上过夜价的 12:00 不切开（JG53，店主 2026-12-18「Charge continuously」，#812）', () => {
    it('上午开始计费跨过 12:00、没到过夜价：连着算，11:35–12:45 收 88（原来切开收 176）', () => {
      const t = massage([['2026-12-17T09:30', '2026-12-17T11:05']], ['2026-12-17T11:35']);
      const q = quote(plan, t, at('2026-12-17T12:45'));
      expect(q.amount).toBe(8800);
      expect(planQuoteText(q)).toBe('11:35–12:45 1 小时 ¥88');
      // 整点后第 11 分钟才加一小时
      expect(quote(plan, t, at('2026-12-17T12:46')).amount).toBe(17600);
      // 12:00 前后一路不降
      expect(quote(plan, t, at('2026-12-17T11:59')).amount).toBe(8800);
      expect(quote(plan, t, at('2026-12-17T12:00')).amount).toBe(8800);
    });

    it('上午这一晚按小时已经超过过夜价：照旧在 12:00 切开（06:30–12:20 收 499 + 88）', () => {
      const t = massage([['2026-12-17T04:30', '2026-12-17T06:00']], ['2026-12-17T06:30']);
      const q = quote(plan, t, at('2026-12-17T12:20'));
      expect(q.lines.filter((l) => l.amount > 0).map((l) => [l.kind, l.amount])).toEqual([
        ['night', 49900],
        ['hourly', 8800],
      ]);
      expect(q.amount).toBe(58700);
    });

    it('当天 0 点以后开始、当天走：一路连着按小时（11:35–22:45 是 11 小时 10 分，收 11 小时）', () => {
      const t = massage([['2026-12-17T09:30', '2026-12-17T11:05']], ['2026-12-17T11:35']);
      expect(quote(plan, t, at('2026-12-17T22:45')).amount).toBe(11 * 8800);
    });

    it('凌晨 0 点到营业日切换（6 点）之间开始计费也算当天（门店自然日，进程在 UTC 是前一天）：04:25–12:15 连着算', () => {
      // 每小时 30、过夜 499：04:25–12:15 连着是 7 小时 50 分、收 8 小时 240；切开是 7 小时 35 分收 8 小时 + 15 分钟收 1 小时 = 270
      const cheap = { ...plan, hourPrice: 3000 };
      const t = massage([['2026-12-17T02:30', '2026-12-17T03:55']], ['2026-12-17T04:25']);
      expect(quote(cheap, t, at('2026-12-17T12:15')).amount).toBe(8 * 3000);
    });

    it('上午开始、过了次日 0 点：不是这一种，照旧在当天 12:00 切开（11:35 起、次日 00:30 走收 88 + 499）', () => {
      const t = massage([['2026-12-17T09:30', '2026-12-17T11:05']], ['2026-12-17T11:35']);
      const q = quote(plan, t, at('2026-12-18T00:30'));
      expect(q.lines.filter((l) => l.amount > 0).map((l) => [l.kind, l.amount, l.text])).toEqual([
        ['hourly', 8800, '11:35–12:00 1 小时 ¥88'],
        ['night', 49900, '12:00–次日 00:30 过夜 ¥499（按小时 ¥1,144）'],
      ]);
    });

    it('跨两晚的照旧（JG4）：头一天上午 2 小时单收，10:00 开始计费、次日 13:00 走收 176 + 499 + 88', () => {
      const t = massage([['2026-12-16T08:00', '2026-12-16T09:30']], ['2026-12-16T10:00']);
      const q = quote(plan, t, at('2026-12-17T13:00'));
      expect(q.lines.filter((l) => l.amount > 0).map((l) => [l.kind, l.amount])).toEqual([
        ['hourly', 17600],
        ['night', 49900],
        ['hourly', 8800],
      ]);
      expect(q.amount).toBe(76300);
    });

    it('前一天就在计费、过了 0 点的照旧切开（JG4）：便宜的每小时到 12:00 没到过夜价，12:00 以后也重新算', () => {
      // 每小时 30、过夜 499：22:25–12:00 是 13 小时 35 分、收 14 小时 420，没到过夜价；12:00–12:15 是 15 分钟，单算 1 小时（连着算是 13 小时 50 分、14 小时）
      const cheap = { ...plan, hourPrice: 3000 };
      const t = massage([['2026-12-16T20:25', '2026-12-16T21:55']], ['2026-12-16T22:25']);
      expect(quote(cheap, t, at('2026-12-17T12:15')).amount).toBe(14 * 3000 + 3000);
    });

    it('计费中又上钟停过（JG18）：没到过夜价的照样连着算，两段分钟合起来取整', () => {
      // 11:00 下钟、11:30 还在；11:50–12:20 又上钟；12:20 下钟免费到 12:50、12:50 还在；13:10 走：计费 11:30–11:50 + 12:50–13:10 = 40 分钟
      const t = massage(
        [
          ['2026-12-17T10:00', '2026-12-17T11:00'],
          ['2026-12-17T11:50', '2026-12-17T12:20'],
        ],
        ['2026-12-17T11:30', '2026-12-17T12:50'],
      );
      expect(quote(plan, t, at('2026-12-17T13:10')).amount).toBe(8800);
    });
  });

  it('没填过夜价：过 0 点也一直按小时', () => {
    const noNight = { mode: 'massage', hourPrice: 8800 } as RoomPricePlan;
    expect(quote(noNight, down2230(), at('2026-12-17T08:00')).amount).toBe(9 * 8800);
  });

  describe('计费中又上钟（JG18，待确认）', () => {
    // 22:30 下钟、23:00 还在；23:40–00:40 又上钟；00:40 下钟免费到 01:10
    const again = (stillHere: string[]) =>
      massage(
        [
          ['2026-12-16T21:00', '2026-12-16T22:30'],
          ['2026-12-16T23:40', '2026-12-17T00:40'],
        ],
        stillHere,
      );

    it('默认：上钟期间不计，下钟后再免费、再确认后接着算（两段分钟合起来按整点）', () => {
      const q = quote(plan, again(['2026-12-16T23:00', '2026-12-17T01:15']), at('2026-12-17T01:30'));
      expect(q.amount).toBe(8800);
      expect(q.pending).toBe(false);
    });

    it('默认：第二次免费到点没再点「还在」，只收第一段，标待确认', () => {
      const q = quote(plan, again(['2026-12-16T23:00']), at('2026-12-17T01:30'));
      expect(q.amount).toBe(8800);
      expect(q.pending).toBe(true);
    });

    it('第二次下钟后免费里走：只收第一段', () => {
      expect(quote(plan, again(['2026-12-16T23:00']), at('2026-12-17T01:00')).amount).toBe(8800);
    });

    it("照 FJ33（reservice: 'continue'）：开始计费后上钟也照算，一直到走", () => {
      const q = quote(plan, again(['2026-12-16T23:00']), at('2026-12-17T01:30'), CLOCK, { reservice: 'continue' });
      expect(q.amount).toBe(26400);
    });
  });

  it('换个门店时区（UTC+10）照门店的 0 点与 12:00 算，不按进程时区', () => {
    const tz10: PlanClock = { timeZone: 'Etc/GMT-10', businessStartHour: 6 };
    const at10 = (s: string) => new Date(`${s}+10:00`).getTime();
    const t: RoomPriceTimeline = {
      mode: 'massage',
      services: [{ startMs: at10('2026-12-16T23:30'), endMs: at10('2026-12-17T01:00') }],
      stillHereAt: [at10('2026-12-17T01:30')],
    };
    expect(quote(plan, t, at10('2026-12-17T13:00'), tz10).amount).toBe(58700);
  });
});

// ───────────────────────── 4.2 按小时 ─────────────────────────

describe('按小时（起开 188 / 2 小时，每小时 88，封顶 799 / 12 小时）', () => {
  const plan: RoomPricePlan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, capPrice: 79900, capHours: 12 };
  const start = at('2026-12-16T14:00');
  const used = (ms: number) => quote(plan, { mode: 'hourly', startMs: start }, start + ms);

  it('算例：2 小时 8 分收 188', () => expect(used(2 * H + 8 * M).amount).toBe(18800));
  it('算例：3 小时 15 分收 364', () => {
    const q = used(3 * H + 15 * M);
    expect(q.amount).toBe(36400);
    expect(planQuoteText(q)).toBe('起开 2 小时 ¥188 + 之后 2 小时 ¥176 = ¥364');
  });
  it('算例：8 小时 20 分收 799（累计到封顶）', () => expect(used(8 * H + 20 * M).amount).toBe(79900));
  it('算例：12 小时 30 分收 887（封顶用完接着按小时）', () => expect(used(12 * H + 30 * M).amount).toBe(88700));
  it('算例：24 小时收 1598（再满再封）', () => expect(used(24 * H).amount).toBe(159800));

  it('不满起开按起开；起开后正好 10 分钟不加收，第 11 分钟加', () => {
    expect(used(5 * M).amount).toBe(18800);
    expect(used(2 * H + 10 * M).amount).toBe(18800);
    expect(used(2 * H + 11 * M).amount).toBe(27600);
  });

  it('封顶正好用满 12 小时、12 小时 10 分不加、12 小时 11 分加一小时', () => {
    expect(used(12 * H).amount).toBe(79900);
    expect(used(12 * H + 10 * M).amount).toBe(79900);
    expect(used(12 * H + 11 * M).amount).toBe(88700);
  });

  it('封顶以后不再起开：第二个 12 小时里不满封顶按每小时', () => {
    expect(used(14 * H).amount).toBe(79900 + 2 * 8800);
  });

  it('没设起开：至少收一小时；没设封顶：一直按小时', () => {
    const bare: RoomPricePlan = { mode: 'hourly', hourPrice: 8800 };
    expect(quote(bare, { mode: 'hourly', startMs: start }, start).amount).toBe(8800);
    expect(quote(bare, { mode: 'hourly', startMs: start }, start + 3 * H + 11 * M).amount).toBe(4 * 8800);
    const noCap: RoomPricePlan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 };
    expect(quote(noCap, { mode: 'hourly', startMs: start }, start + 24 * H).amount).toBe(18800 + 22 * 8800);
  });
});

// ───────────────────────── 4.3 只卖套餐 ─────────────────────────

describe('按小时写纯数字过夜价（JG28 第 1 条，待确认：起开 188 / 2 小时，每小时 88，过夜 499）', () => {
  const plan: RoomPricePlan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, overnightPrice: 49900 };
  const from = (a: string, b: string, clock = CLOCK) => quote(plan, { mode: 'hourly', startMs: at(a) }, at(b), clock);

  it('不过 0 点：跟没写过夜价一样（起开 + 之后每小时）', () => {
    expect(from('2026-12-16T14:00', '2026-12-16T17:15').amount).toBe(18800 + 2 * 8800);
    expect(from('2026-12-16T14:00', '2026-12-16T17:15').untilMs).toBeNull();
  });
  it('过了 0 点没到过夜价：照按小时收（22:00–次日 01:05 收 188 + 88）', () => {
    expect(from('2026-12-16T22:00', '2026-12-17T01:05').amount).toBe(18800 + 8800);
  });
  it('过了 0 点、按小时超过过夜价：这一晚最多收 499（0 点前的、起开都算在里面），卡片写管到次日 12:00', () => {
    const q = from('2026-12-16T22:00', '2026-12-17T08:00');
    expect(q.amount).toBe(49900);
    expect(q.lines.map((l) => l.kind)).toEqual(['night']);
    expect(q.untilMs).toBe(at('2026-12-17T12:00'));
  });
  it('过夜管到次日 12:00，之后接着按小时、不再起开（12:10 不加、12:11 加一小时）', () => {
    expect(from('2026-12-16T22:00', '2026-12-17T12:10').amount).toBe(49900);
    expect(from('2026-12-16T22:00', '2026-12-17T12:11').amount).toBe(49900 + 8800);
    expect(from('2026-12-16T22:00', '2026-12-17T14:30').amount).toBe(49900 + 3 * 8800);
  });
  it('上午开房跨过 12:00、没到过夜价：不切开，跟没写过夜价一样（11:35–12:45 只收起开 188，JG53，#812）', () => {
    const q = from('2026-12-16T11:35', '2026-12-16T12:45');
    expect(q.amount).toBe(18800);
    expect(q.lines.map((l) => l.kind)).toEqual(['start']);
    expect(q.untilMs).toBeNull();
    expect(from('2026-12-16T10:00', '2026-12-16T13:15').amount).toBe(18800 + 2 * 8800);
  });
  it('上午这一晚按小时（含起开）超过过夜价：照旧在 12:00 切开（06:00–12:30 收 499 + 88）', () => {
    expect(from('2026-12-16T06:00', '2026-12-16T12:30').amount).toBe(49900 + 8800);
  });
  it('凌晨 0 点到 6 点之间开的房也算当天（门店自然日）：便宜的每小时 04:25–12:15 连着算', () => {
    // 起开 60 / 2 小时、每小时 30、过夜 499：连着 7 小时 50 分收 8 小时 = 60 + 6 × 30；切开会多收 12:00 以后的 1 小时
    const cheap: RoomPricePlan = { mode: 'hourly', startPrice: 6000, startHours: 2, hourPrice: 3000, overnightPrice: 49900 };
    expect(quote(cheap, { mode: 'hourly', startMs: at('2026-12-17T04:25') }, at('2026-12-17T12:15')).amount).toBe(6000 + 6 * 3000);
  });
  it('上午开房、过了次日 0 点的照旧在当天 12:00 切开（11:35–次日 01:05：起开 188，12:00 起 13 小时封顶 499）', () => {
    expect(from('2026-12-16T11:35', '2026-12-17T01:05').amount).toBe(18800 + 49900);
  });
  it('凌晨才开的房（03:00 开、10:00 走）：这一晚照样封顶', () => {
    expect(from('2026-12-17T03:00', '2026-12-17T10:00').amount).toBe(49900);
  });
  it('跨两晚：每晚封顶一次', () => {
    expect(from('2026-12-16T22:00', '2026-12-18T12:00').amount).toBe(2 * 49900);
  });
  it('换个门店时区（UTC+10）照门店的 0 点与 12:00 算', () => {
    const tz10: PlanClock = { timeZone: 'Australia/Brisbane', businessStartHour: 6 };
    const at10 = (s: string) => new Date(`${s}+10:00`).getTime();
    const q = quote(plan, { mode: 'hourly', startMs: at10('2026-12-16T22:00') }, at10('2026-12-17T08:00'), tz10);
    expect(q.amount).toBe(49900);
    // 同样的两个时刻按北京时间是 20:00–次日 06:00，也过了 0 点
    expect(quote(plan, { mode: 'hourly', startMs: at10('2026-12-16T12:00') }, at10('2026-12-16T15:00'), tz10).amount).toBe(18800 + 8800);
  });
  it('过夜价要比起开价、每小时都贵：不然开始计费先挂的起开比过夜封顶以后的应收多（Codex 审查 #758）', () => {
    expect(roomPricePlanProblem({ ...plan, overnightPrice: 18800 })).toBe('过夜价要比起开价贵');
    expect(roomPricePlanProblem({ ...plan, overnightPrice: 10000 })).toBe('过夜价要比起开价贵');
    expect(roomPricePlanProblem({ mode: 'hourly', hourPrice: 8800, overnightPrice: 8800 })).toBe('过夜价要比每小时贵');
    expect(roomPricePlanProblem(plan)).toBeNull();
  });
  it('封顶和过夜价只能填一样（校验照旧）', () => {
    expect(roomPricePlanProblem({ ...plan, capPrice: 79900, capHours: 12 })).toMatch(/只填一样/);
  });
});

describe('只卖套餐（70㎡：6 小时 999，12 小时 1599）', () => {
  const plan: RoomPricePlan = {
    mode: 'package',
    tiers: [
      { hours: 6, price: 99900 },
      { hours: 12, price: 159900 },
    ],
  };
  const start = at('2026-12-16T14:00');
  const used = (tierHours: number, ms: number) => quote(plan, { mode: 'package', startMs: start, tierHours }, start + ms);

  it('算例：13 小时 = 1599 + 999', () => {
    const q = used(6, 13 * H);
    expect(q.amount).toBe(259800);
    expect(planQuoteText(q)).toBe('12 小时档 ¥1,599 + 6 小时档 ¥999 = ¥2,598');
  });
  it('算例：选了 12 小时档只用 5 小时，按 12 小时档收（只升不降）', () => expect(used(12, 5 * H).amount).toBe(159900));

  it('选 6 小时档：正好用满、宽限正好 10 分钟不升，第 11 分钟升到 12 小时档', () => {
    expect(used(6, 5 * H).amount).toBe(99900);
    expect(used(6, 6 * H).amount).toBe(99900);
    expect(used(6, 6 * H + 10 * M).amount).toBe(99900);
    const up = used(6, 6 * H + 11 * M);
    expect(up.amount).toBe(159900);
    expect(up.lines[0]!.text).toBe('12 小时档 ¥1,599（选的 6 小时档超时升档）');
  });

  it('12 小时档正好用满、24 小时两档、24 小时 11 分再加最便宜一档', () => {
    expect(used(12, 12 * H).amount).toBe(159900);
    expect(used(12, 24 * H).amount).toBe(2 * 159900);
    expect(used(12, 24 * H + 11 * M).amount).toBe(2 * 159900 + 99900);
  });

  it('卡片：这一档到几点', () => {
    expect(used(6, 2 * H).untilMs).toBe(start + 6 * H);
    expect(used(6, 6 * H).untilMs).toBeNull();
  });

  it('选了没有的档报错', () => {
    expect(roomPriceQuote(plan, { mode: 'package', startMs: start, tierHours: 3 }, start + H, CLOCK)).toBe('没有 3 小时的档');
  });
});

// ───────────────────────── 4.4 客房 ─────────────────────────

describe('客房（钟点 499 / 3 小时，超时每小时 99，过夜 699）', () => {
  const plan: RoomPricePlan = { mode: 'hotel', startPrice: 49900, startHours: 3, hourPrice: 9900, overnightPrice: 69900 };
  const checkIn = at('2026-12-16T14:00');
  const clock = (ms: number) => quote(plan, { mode: 'hotel', stay: 'clock', checkInMs: checkIn }, checkIn + ms);

  it('算例：3 小时 10 分收 499', () => expect(clock(3 * H + 10 * M).amount).toBe(49900));
  it('算例：3 小时 20 分收 598', () => expect(clock(3 * H + 20 * M).amount).toBe(59800));
  it('算例：5 小时 20 分收 699（加到过夜价改按过夜）', () => {
    const q = clock(5 * H + 20 * M);
    expect(q.amount).toBe(69900);
    expect(q.overnight).toBe(true);
    expect(q.untilMs).toBe(at('2026-12-17T12:00'));
  });

  it('宽限正好 15 分钟不加，第 16 分钟加一小时；没到过夜价照加', () => {
    expect(clock(3 * H + 15 * M).amount).toBe(49900);
    expect(clock(3 * H + 16 * M).amount).toBe(59800);
    const q = clock(4 * H + 20 * M);
    expect(q.amount).toBe(69700);
    expect(q.overnight).toBe(false);
  });

  it('过夜：管到次日 12:00；12:00 整还没过；过了 12:00 的留给客房规则（FJ44）', () => {
    const night = (end: string) => quote(plan, { mode: 'hotel', stay: 'night', checkInMs: at('2026-12-16T20:00') }, at(end));
    expect(night('2026-12-17T11:00').amount).toBe(69900);
    expect(night('2026-12-17T12:00').restFromMs).toBeNull();
    const late = night('2026-12-17T12:01');
    expect(late.amount).toBe(69900);
    expect(late.restFromMs).toBe(at('2026-12-17T12:00'));
  });

  it('凌晨入住算前一晚（营业日 6 点切换）：当天 12:00 退房', () => {
    const q = quote(plan, { mode: 'hotel', stay: 'night', checkInMs: at('2026-12-17T02:00') }, at('2026-12-17T10:00'));
    expect(q.untilMs).toBe(at('2026-12-17T12:00'));
  });

  it('没填超时每小时：过了宽限直接转过夜', () => {
    const noHour: RoomPricePlan = { mode: 'hotel', startPrice: 49900, startHours: 3, overnightPrice: 69900 };
    const q = quote(noHour, { mode: 'hotel', stay: 'clock', checkInMs: checkIn }, checkIn + 3 * H + 16 * M);
    expect(q.amount).toBe(69900);
    expect(q.overnight).toBe(true);
  });
});

// ───────────────────────── 4.5 按人按小时 ─────────────────────────

describe('按人按小时（每人起开 19 / 1 小时，之后每人每小时 19.9）', () => {
  const plan: RoomPricePlan = { mode: 'person', startPrice: 1900, startHours: 1, hourPrice: 1990 };
  const bands = (list: [string, string, string | null][]): RoomPriceTimeline => ({
    mode: 'person',
    bands: list.map(([band, a, b]) => ({ band, startMs: at(a), endMs: b === null ? null : at(b) })),
  });

  it('算例：3 位玩 2 小时收 116.7', () => {
    const q = quote(
      plan,
      bands([
        ['A01', '2026-12-16T14:00', null],
        ['A02', '2026-12-16T14:00', null],
        ['A03', '2026-12-16T14:00', null],
      ]),
      at('2026-12-16T16:00'),
    );
    expect(q.amount).toBe(11670);
    expect(q.lines.map((l) => l.band)).toEqual(['A01', 'A02', 'A03']);
  });

  it('中途加人走人：后到的从登记起算，先走的从移出起停', () => {
    const q = quote(
      plan,
      bands([
        ['A01', '2026-12-16T14:00', null],
        ['A02', '2026-12-16T14:30', '2026-12-16T15:00'],
        ['A03', '2026-12-16T15:00', null],
        ['A04', '2026-12-16T15:10', '2026-12-16T15:10'],
        ['A05', '2026-12-16T16:30', null],
      ]),
      at('2026-12-16T16:00'),
    );
    // A01 2 小时 38.9；A02 30 分 19；A03 1 小时 19；A04 不到一分钟不收；A05 还没登记
    expect(q.lines.map((l) => [l.band, l.amount])).toEqual([
      ['A01', 3890],
      ['A02', 1900],
      ['A03', 1900],
      ['A04', 0],
    ]);
    expect(q.amount).toBe(7690);
  });

  it('每人整点后正好 10 分钟不加收', () => {
    const t = bands([['A01', '2026-12-16T14:00', null]]);
    expect(quote(plan, t, at('2026-12-16T15:10')).amount).toBe(1900);
    expect(quote(plan, t, at('2026-12-16T15:11')).amount).toBe(3890);
  });
});

describe('不收', () => {
  it('休息大厅不收房费', () => {
    const q = quote({ mode: 'free' }, { mode: 'free' }, at('2026-12-16T14:00'));
    expect(q.amount).toBe(0);
    expect(planQuoteText(q)).toBe('不收房费');
  });
});

// ───────────────────────── 校验 ─────────────────────────

describe('校验', () => {
  it('第 4 节的几种都填对了', () => {
    const ok: RoomPricePlan[] = [
      { mode: 'massage', freeMinutes: 30, hourPrice: 8800, overnightPrice: 49900 },
      { mode: 'massage', freeMinutes: 0, hourPrice: 8800 },
      { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800, capPrice: 79900, capHours: 12, graceMinutes: 10 },
      {
        mode: 'package',
        tiers: [
          { hours: 6, price: 99900 },
          { hours: 12, price: 159900 },
        ],
      },
      { mode: 'hotel', startPrice: 49900, startHours: 3, hourPrice: 9900, overnightPrice: 69900, graceMinutes: 15 },
      { mode: 'person', startPrice: 1900, startHours: 1, hourPrice: 1990 },
      { mode: 'free' },
    ];
    for (const p of ok) expect(roomPricePlanProblem(p)).toBeNull();
  });

  it.each<[RoomPricePlan, string]>([
    [{ mode: 'nope' as never }, '「怎么收」只能是按摩后计时、按小时、只卖套餐、客房、按人按小时、不收'],
    [{ mode: 'massage' }, '按摩后计时的房要填「之后每小时」'],
    [{ mode: 'massage', hourPrice: 8800, overnightPrice: 8800 }, '过夜价要比每小时贵'],
    [{ mode: 'massage', hourPrice: 8800, tiers: [{ hours: 1, price: 100 }] }, '按摩后计时的房不填「套餐档」'],
    [{ mode: 'massage', hourPrice: 8800, freeMinutes: -1 }, '「下钟后免费几分钟」是 0–180 的整分钟'],
    [{ mode: 'massage', hourPrice: 88.5 }, '「之后每小时」要在 ¥0.01 到 ¥100,000 之间'],
    [{ mode: 'hourly', hourPrice: 0 }, '「之后每小时」要在 ¥0.01 到 ¥100,000 之间'],
    [{ mode: 'hourly', hourPrice: 8800, startPrice: 18800 }, '「起开价」和「起开几小时」要一起填'],
    [{ mode: 'hourly', hourPrice: 8800, startPrice: 18800, startHours: 1.5 }, '「起开几小时」是 1–72 的整小时'],
    [{ mode: 'hourly', hourPrice: 8800, capHours: 12 }, '「封顶价」和「封顶几小时」要一起填'],
    [{ mode: 'hourly', hourPrice: 8800, startPrice: 18800, startHours: 12, capPrice: 79900, capHours: 12 }, '封顶的小时数要比起开的多'],
    [{ mode: 'hourly', hourPrice: 8800, startPrice: 79900, startHours: 2, capPrice: 79900, capHours: 12 }, '封顶价要比起开价贵'],
    [{ mode: 'hourly', hourPrice: 8800, capPrice: 8800, capHours: 12 }, '封顶价要比每小时贵'],
    [{ mode: 'hourly', hourPrice: 8800, graceMinutes: 60 }, '「整点后几分钟不加收」是 0–59 的整分钟'],
    // 5d 合类型：按小时写纯数字的过夜价存得下（JG26），跟封顶只填一样
    [{ mode: 'hourly', hourPrice: 8800, overnightPrice: 49900, capPrice: 79900, capHours: 12 }, '按小时的房封顶和过夜价只填一样'],
    [{ mode: 'package' }, '只卖套餐的房至少填一档套餐'],
    [
      {
        mode: 'package',
        tiers: [
          { hours: 6, price: 159900 },
          { hours: 12, price: 99900 },
        ],
      },
      '12 小时的套餐要比 6 小时的贵',
    ],
    [
      {
        mode: 'package',
        tiers: [
          { hours: 12, price: 159900 },
          { hours: 6, price: 99900 },
        ],
      },
      '套餐按小时数从少到多填，同样的小时数只填一档',
    ],
    [{ mode: 'hotel', startPrice: 49900, startHours: 3 }, '客房的房要填「过夜价」'],
    [{ mode: 'hotel', startPrice: 69900, startHours: 3, overnightPrice: 49900 }, '过夜价要比钟点价贵'],
    [{ mode: 'person', startPrice: 1900, startHours: 1 }, '按人按小时的房要填「之后每小时」'],
    [{ mode: 'free', hourPrice: 100 }, '不收的房不填「之后每小时」'],
  ])('%j → %s', (plan, msg) => {
    expect(roomPricePlanProblem(plan)).toBe(msg);
  });

  it('5d 合类型：没填的格子写成 null、空套餐都算没填', () => {
    expect(roomPricePlanProblem({ mode: 'free', tiers: [], hourPrice: null })).toBeNull();
  });

  it('算价前也校验；时间线跟收法对不上、结束早于开始的报错', () => {
    const start = at('2026-12-16T14:00');
    expect(roomPriceQuote({ mode: 'hourly' }, { mode: 'hourly', startMs: start }, start + H, CLOCK)).toBe('按小时的房要填「之后每小时」');
    expect(roomPriceQuote({ mode: 'hourly', hourPrice: 8800 }, { mode: 'free' }, start, CLOCK)).toBe('这间房是按小时，时间线却是不收');
    expect(roomPriceQuote({ mode: 'hourly', hourPrice: 8800 }, { mode: 'hourly', startMs: start }, start - M, CLOCK)).toBe('结束的时刻不能早于开始');
    expect(roomPriceQuote({ mode: 'hourly', hourPrice: 8800 }, { mode: 'hourly', startMs: start }, start + 91 * 24 * H, CLOCK)).toBe('计费超过 90 天，核对开始的时刻');
    expect(roomPriceQuote({ mode: 'massage', hourPrice: 8800 }, { mode: 'massage', services: [], stillHereAt: [] }, start, CLOCK)).toBe('还没上过钟');
  });
});

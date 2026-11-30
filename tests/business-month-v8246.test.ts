// 8.2.46「当月按营业日算」（店主 2026-12-01）：冲销、作废「只限当月」的「当月」是营业日所在的月份；
// 凌晨营业日还没切换（营业日 06:00 切换，1 号 0–6 点营业日还是上个月最后一天）时，日历上的新月份也算。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentMonths } from '../src/server/modules/settings';
import { setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('business_day_start_hour', '6') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
});
afterAll(async () => {
  await ctx?.close();
});

describe('「当月」按营业日（8.2.46）', () => {
  const tz = 'Asia/Shanghai';
  it('1 号凌晨（营业日还没切换）：上个月与这个月都算', async () => {
    expect([...(await currentMonths(ctx.sql, tz, new Date('2026-12-01T02:30:00+08:00')))].sort()).toEqual(['2026-11', '2026-12']);
  });
  it('营业日切换以后只算这个月；月中只算这个月', async () => {
    expect([...(await currentMonths(ctx.sql, tz, new Date('2026-12-01T06:30:00+08:00')))]).toEqual(['2026-12']);
    expect([...(await currentMonths(ctx.sql, tz, new Date('2026-12-15T03:00:00+08:00')))]).toEqual(['2026-12']);
  });
  it('月底最后一晚（日历还没跨月）：只算这个月', async () => {
    expect([...(await currentMonths(ctx.sql, tz, new Date('2026-11-30T23:30:00+08:00')))]).toEqual(['2026-11']);
  });
});

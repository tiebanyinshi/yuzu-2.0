import type { BoardDay } from './board-preview';
import { ISO_DATE } from './business-date';
import { shiftDate } from './labels';

export type BoardRange = 'last' | 'seven' | 'month' | 'previous' | 'year' | 'custom';
export type Comparison = 'weekday' | 'sameDate' | 'fourWeeks';
export function rangeFor(last: string, range: BoardRange, custom: [string, string]): [string, string] {
  const start = last.slice(0, 7) + '-01';
  if (range === 'custom') return custom;
  if (range === 'previous') {
    const end = shiftDate(start, -1);
    return [end.slice(0, 7) + '-01', end];
  }
  return [range === 'last' ? last : range === 'seven' ? shiftDate(last, -6) : range === 'year' ? last.slice(0, 4) + '-01-01' : start, last];
}
// 人次影响按未舍入的基期人均拆分，最后才取整到分。用整数余数精确判断半分，正负都沿用 Math.round（恰好一半向正方向）。
function volumeChange(delta: number, revenue: number, visits: number): number | null {
  if (visits <= 0 || ![delta, revenue, visits].every(Number.isSafeInteger)) return null;
  const n = BigInt(delta) * BigInt(revenue);
  const d = BigInt(visits);
  const q = n / d;
  const twice = (n % d) * 2n;
  const result = Number(twice >= d ? q + 1n : twice < -d ? q - 1n : q);
  return Number.isSafeInteger(result) ? result : null;
}

export function boardPeriod(days: BoardDay[], from: string, to: string, mode: Comparison) {
  // Date.parse 会把平年的 2 月 29 日滚到 3 月 1 日，不能拿滚动后的日期去找营业数据。
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) return null;
  const count = 1 + (Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000;
  if (!Number.isInteger(count) || count < 1 || count > 366 || shiftDate(from, 0) !== from || shiftDate(to, 0) !== to) return null;
  const byDay = new Map(days.map((day) => [day.businessDate, day]));
  const dates = Array.from({ length: count }, (_, i) => shiftDate(from, i));
  const base = dates.map((d) => (mode === 'sameDate' ? Number(d.slice(0, 4)) - 1 + d.slice(4) : shiftDate(d, mode === 'weekday' ? -364 : -28)));
  function totals(keys: string[]) {
    const rows = keys.flatMap((k) => byDay.get(k) ?? []);
    const total = rows.reduce((t, r) => ({ visits: t.visits + r.visits, orders: t.orders + r.orders, revenue: t.revenue + r.revenue, sales: t.sales + r.sales, discount: t.discount + r.discount }), {
      visits: 0,
      orders: 0,
      revenue: 0,
      sales: 0,
      discount: 0,
    });
    return { ...total, rows, perVisit: total.visits ? Math.round(total.revenue / total.visits) : 0 };
  }
  const period = totals(dates),
    prev = totals(base);
  const missing = dates.filter((k) => !byDay.has(k));
  const compare = !missing.length && prev.rows.length === count ? prev : null;
  // 按基期未舍入人均算人次影响，余数归人均影响，拆解后仍能对齐到分。
  const volume = compare ? volumeChange(period.visits - compare.visits, compare.revenue, compare.visits) : null;
  const drivers = volume === null ? null : { volume, spend: period.revenue - prev.revenue - volume };
  return { period, missing, dates, base, compare, drivers };
}

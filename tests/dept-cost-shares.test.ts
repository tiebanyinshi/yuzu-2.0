// 每月使用成本的分摊算法（src/shared/dept-cost.ts，docs/DEPT_ASSETS.md 第 3.2 节），不要数据库。
// 拦的是：几个月加起来不等于费用、续费重叠或断档、停用以后剩下的丢了或算两次、闰年月底算错一天。
import { describe, expect, it } from 'vitest';
import { addMonths, assetMonthCents, lastDayAfterMonths, monthEnd, virtualMonthCents, virtualSpends, type VirtualHistory } from '../src/shared/dept-cost';

const FAR = '2099-12-31';
const bought = (boughtOn: string, expiresOn: string | null, cents: number, over: Partial<VirtualHistory> = {}): VirtualHistory => ({
  boughtOn,
  plannedMonths: null,
  ...over,
  events: [{ kind: 'create', day: boughtOn, costCents: cents, detail: { expiresOn } }, ...(over.events ?? [])],
});
const renew = (day: string, from: string | null, to: string | null, costCents: number) => ({ kind: 'renew', day, costCents, detail: { expiresOn: { from, to } } });
const months = (h: VirtualHistory, from: string, n: number, through = FAR) => Array.from({ length: n }, (_, i) => virtualMonthCents(h, addMonths(from, i), through));
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

describe('虚拟资产按天分摊', () => {
  it('跨月按天算，两头都算一天；尾差进最后一天，加起来正好是费用', () => {
    // 12-20 到 01-08 共 20 天，每天 500 分：12 月 12 天、1 月 8 天，尾差 7 分在 1 月
    expect(months(bought('2026-12-20', '2027-01-08', 10_007), '2026-11', 4)).toEqual([0, 6_000, 4_007, 0]);
    const year = months(bought('2026-03-15', '2027-03-14', 99_999), '2026-03', 13);
    expect(sum(year)).toBe(99_999);
    expect(year[0]).toBe(273 * 17);
    // 一天只摊得到零头的：全在最后一天，不丢
    expect(sum(months(bought('2026-01-01', '2026-12-31', 100), '2026-01', 12))).toBe(100);
  });
  it('本月只算到今天，明天再看多一天', () => {
    const h = bought('2026-12-01', '2026-12-31', 31_00);
    expect(virtualMonthCents(h, '2026-12', '2026-12-10')).toBe(1_000);
    expect(virtualMonthCents(h, '2026-12', '2026-12-11')).toBe(1_100);
  });
  it('提前续费接着原到期日往后算，不重叠；过期后才续的从续费那天算，中间空着', () => {
    const early = bought('2026-11-01', '2026-11-30', 3_000, { events: [renew('2026-11-20', '2026-11-30', '2026-12-31', 6_200)] });
    expect(months(early, '2026-11', 3)).toEqual([3_000, 6_200, 0]);
    const late = bought('2026-10-01', '2026-10-31', 3_100, { events: [renew('2026-12-11', '2026-10-31', '2026-12-31', 2_100)] });
    expect(months(late, '2026-10', 4)).toEqual([3_100, 0, 2_100, 0]);
    expect(virtualSpends(late).spends[1]).toEqual({ from: '2026-12-11', to: '2026-12-31', cents: 2_100 });
  });
  it('提前停用：停用那天起剩下的一次算进当月，以后没有；续好还没开始的那一笔也一起', () => {
    const h = bought('2026-11-01', '2027-01-31', 9_200, { events: [renew('2026-12-01', '2027-01-31', '2027-02-28', 2_800), { kind: 'stop', day: '2026-12-10', costCents: null, detail: {} }] });
    const got = months(h, '2026-11', 5);
    expect(got).toEqual([3_000, 6_200 + 2_800, 0, 0, 0]);
    // 过期以后才停用的不再算
    expect(months(bought('2026-10-01', '2026-10-31', 3_100, { events: [{ kind: 'stop', day: '2026-12-10', costCents: null, detail: {} }] }), '2026-10', 3)).toEqual([3_100, 0, 0]);
  });
  it('长期有效：填了打算用几个月的按那么久摊，没填全算在买的那个月', () => {
    expect(months(bought('2026-10-15', null, 5_000), '2026-10', 2)).toEqual([5_000, 0]);
    const planned = months(bought('2026-10-15', null, 9_200, { plannedMonths: 3 }), '2026-10', 5);
    expect(planned).toEqual([1_700, 3_000, 3_100, 1_400, 0]);
  });
  it('改费用、改到期日改的是最近那一笔；改购买日期从新的日子算', () => {
    const h = bought('2026-11-01', '2026-11-30', 3_000, {
      events: [
        renew('2026-11-30', '2026-11-30', '2026-12-31', 3_100),
        { kind: 'edit', day: '2026-12-02', costCents: null, detail: { costCents: { from: 3_100, to: 6_200 }, name: { from: 'a', to: 'b' } } },
      ],
    });
    expect(months(h, '2026-11', 2)).toEqual([3_000, 6_200]);
  });
});

describe('月份与设备分摊', () => {
  it('闰年二月、月底加一个月', () => {
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthEnd('2026-12')).toBe('2026-12-31');
    expect(lastDayAfterMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(lastDayAfterMonths('2026-12-01', 1)).toBe('2026-12-31');
  });
  it('设备默认摊 36 个月，尾差进最后一个月；报废那个月还算、之后不算', () => {
    const a = { originalCents: 100_000, acquiredOn: '2026-12-20', usefulMonths: null, scrappedOn: null };
    const all = Array.from({ length: 40 }, (_, i) => assetMonthCents(a, addMonths('2026-11', i)));
    expect(all[0]).toBe(0);
    expect(all[1]).toBe(2_777);
    expect(sum(all)).toBe(100_000);
    expect(all.filter((c) => c > 0)).toHaveLength(36);
    expect(assetMonthCents({ ...a, usefulMonths: 1 }, '2026-12')).toBe(100_000);
    expect(assetMonthCents({ ...a, scrappedOn: '2027-01-05' }, '2027-01')).toBe(2_777);
    expect(assetMonthCents({ ...a, scrappedOn: '2027-01-05' }, '2027-02')).toBe(0);
  });
});

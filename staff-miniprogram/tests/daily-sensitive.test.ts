// 敏感操作日报（员工小程序 1.11.0，店主 2026-12-04；src/utils/daily-sensitive.ts）：
//   · 主线回的汇总排成页面上的字符串（笔数、净额、各类、每一笔；撤销那行负数；不记金额的类别不写金额）；
//   · 上面一排日期；通知点开（/settlement/YYYY-MM-DD）进日报页那一天；
//   · 工作台「经营」一组只有能看的人有这一格（服务端按主线的口径给 dailySensitive）。

import { describe, expect, it } from 'vitest';
import { entryGroups } from '../src/utils/entries';
import { dateOfParam, dayChips, moneyText, reportView, type SensitiveOpsReport } from '../src/utils/daily-sensitive';
import { pageOfLink } from '../src/utils/links';

const report: SensitiveOpsReport = {
  date: '2026-12-03',
  count: 3,
  groups: [
    {
      kind: 'checkout_void',
      label: '反结账',
      count: 2,
      amount: 12800 - 3000,
      items: [
        { at: '2026-12-03T06:05:00Z', docNo: 'JZ1203001', amount: 12800, description: '反结账：客人要求改单' },
        { at: '2026-12-03T07:10:00Z', docNo: null, amount: -3000, description: '撤销' },
      ],
    },
    { kind: 'bill_unlock', label: '解开结账锁单', count: 1, amount: 0, items: [{ at: null, docNo: 'JZ1203009', amount: null, description: '解开锁单' }] },
  ],
};

describe('日报页', () => {
  it('笔数、净额、各类与每一笔', () => {
    const v = reportView(report);
    expect(v.title).toBe('12 月 3 日 · 星期四');
    expect(v.countText).toBe('3');
    expect(v.amountText).toBe('¥98.00');
    expect(v.empty).toBe(false);
    expect(v.groups.map((g) => [g.label, g.countText, g.amountText])).toEqual([
      ['反结账', '2 笔', '¥98.00'],
      ['解开结账锁单', '1 笔', ''],
    ]);
    const [a, b] = v.groups[0]!.items;
    expect(a).toMatchObject({ time: '14:05', docNo: 'JZ1203001', amount: '¥128.00', negative: false });
    expect(b).toMatchObject({ time: '15:10', docNo: '', amount: '-¥30.00', negative: true });
    expect(v.groups[1]!.items[0]).toMatchObject({ time: '', amount: '' });
  });

  it('这一天没有：写清楚，金额写横线', () => {
    const v = reportView({ date: '2026-12-02', count: 0, groups: [] });
    expect(v).toMatchObject({ empty: true, countText: '0', amountText: '—', groups: [] });
  });

  it('金额写法', () => {
    expect(moneyText(128000)).toBe('¥1,280.00');
    expect(moneyText(-5)).toBe('-¥0.05');
  });

  it('上面一排日期：选中的高亮，没有的写「没有」', () => {
    const chips = dayChips(
      [
        { date: '2026-12-03', count: 3, amount: 9800 },
        { date: '2026-12-02', count: 0, amount: 0 },
      ],
      '2026-12-02',
    );
    expect(chips).toEqual([
      { date: '2026-12-03', label: '12/3', countText: '3 笔', on: false, quiet: false },
      { date: '2026-12-02', label: '12/2', countText: '没有', on: true, quiet: true },
    ]);
  });

  it('通知点开进那一天；不像日期的参数不认', () => {
    expect(pageOfLink('/settlement/2026-12-03')).toBe('/pages/daily-sensitive/index?date=2026-12-03');
    expect(pageOfLink('/settlement')).toBeNull();
    expect(dateOfParam('2026-12-03')).toBe('2026-12-03');
    expect(dateOfParam('12-03')).toBe('');
    expect(dateOfParam(undefined)).toBe('');
  });

  it('工作台：只有给了 dailySensitive 的才有「经营 · 敏感操作日报」', () => {
    expect(entryGroups(['dailySensitive', 'payslips']).map((g) => [g.label, g.entries.map((e) => e.label)])).toEqual([
      ['经营', ['敏感操作日报']],
      ['人事', ['工资条']],
    ]);
    expect(entryGroups(['payslips']).some((g) => g.label === '经营')).toBe(false);
    expect(entryGroups(['dailySensitive'], '反结账').flatMap((g) => g.entries.map((e) => e.page))).toEqual(['/pages/daily-sensitive/index']);
  });
});

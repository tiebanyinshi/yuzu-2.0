import { it, expect } from 'vitest';
import { projectBoard } from '../src/server/modules/board-feed';
import { previewBoard } from '../src/server/modules/board-preview';
import { buildXlsx } from '../src/server/lib/xlsx';
import { rangeFor, boardPeriod } from '../src/shared/board-period';
import { BOARD_CATEGORIES, type BoardBreakdown } from '../src/shared/board-preview';

function monthRows() {
  return Array.from({ length: 28 }, (_, i) => {
    const businessDate = '2026-02-' + String(i + 1).padStart(2, '0');
    return {
      businessDate,
      id: i + 1,
      createdAt: '2026-03-01T01:10:00.000Z',
      revised: false,
      summary: {
        businessDate,
        storeId: 1,
        storeMatched: true,
        lines: 20,
        orders: 11,
        visits: 20,
        perVisit: 90000,
        revenue: 1800000,
        sales: 1802000,
        discount: 2000,
        differenceLines: 0,
        repeatedLines: 0,
        negativeLines: 0,
        team: { orders: 1, visits: 10, revenue: 900000 },
        tiers: [
          { visits: 5, revenue: 100000 },
          { visits: 5, revenue: 350000 },
          { visits: 10, revenue: 1350000 },
        ],
        categories: BOARD_CATEGORIES.map((name) => ({ name, revenue: 450000, visits: 5 })),
      },
    };
  });
}
it('已结束的完整月份才能展示分组，修订、缺日和稀疏样本不下发', () => {
  const rows = monthRows();
  const project = () => projectBoard(rows, 1, '2026-03-01');
  expect(project().months[0]?.team).toEqual({ orders: 28, visits: 280, revenue: 25200000 });
  expect(project().days[0]).not.toHaveProperty('tiers');
  expect(project().days[0]).not.toHaveProperty('team');
  expect(projectBoard(rows, 1, '2026-02-28').months).toEqual([]);
  expect(projectBoard(rows.slice(1), 1, '2026-03-01').months).toEqual([]);
  rows[0]!.revised = true;
  expect(project().months).toEqual([]);
  rows[0]!.revised = false;
  rows[0]!.summary.categories[0]!.visits = 4;
  expect(project().days[0]!.categories).toBeNull();
  for (const row of rows) row.summary.team.orders = 0;
  expect(project().months).toEqual([]);
});
it('缺日不当零，缺同口径对比不算增幅，按总人次加权；支持跨月和闰日', () => {
  const days = projectBoard(monthRows(), 1, '2026-03-01').days;
  const result = boardPeriod(
    [...days, { ...days[0]!, businessDate: '2026-03-01', revenue: 0, visits: 1 }, { ...days[1]!, businessDate: '2026-03-02', visits: 2 }],
    '2026-03-01',
    '2026-03-02',
    'fourWeeks',
  );
  expect(result?.period.perVisit).toBe(600000);
  expect(result?.drivers).toEqual({ volume: -3330000, spend: 1530000 });
  expect(result?.compare?.visits).toBe(40);
  const gaps = boardPeriod(days, '2026-02-28', '2026-03-01', 'weekday');
  expect(gaps?.missing).toEqual(['2026-03-01']);
  expect(gaps?.compare).toBeNull();
  expect(boardPeriod(days, '2024-02-29', '2024-02-29', 'sameDate')?.compare).toBeNull();
  expect(boardPeriod(days, '2026-02-01', '2026-01-31', 'weekday')).toBeNull();
  expect(boardPeriod(days, '2026-01-01', '2027-01-02', 'weekday')).toBeNull();
  expect(rangeFor('2024-03-01', 'previous', ['', ''])).toEqual(['2024-02-01', '2024-02-29']);
  expect(rangeFor('2026-01-02', 'seven', ['', ''])).toEqual(['2025-12-27', '2026-01-02']);
});
it('团队按同单不同手牌，分层合并同人次净额，品类按各自消费人次去重', () => {
  const day = '2026-02-01';
  const rows = Array.from({ length: 10 }, (_, i) => [day, 'A', String(i), '项目甲', 500, 0, 500, '康体']);
  rows.push([day, 'A', '1', '项目乙', 500, 0, 500, '康体'], [day, 'B', '1', '项目乙', 0, 0, 0, '其他']);
  const parts: BoardBreakdown[] = [];
  previewBoard(
    buildXlsx({ name: '合成', columns: ['营业日期', '订单号', '手牌号', '项目名称', '销售金额', '优惠金额', '销售收入', '项目类别'].map((header) => ({ header })), rows }),
    day,
    { id: 1, code: 'DEMO', name: '测试' },
    (p) => parts.push(p),
  );
  expect(parts[0]?.team).toEqual({ orders: 1, visits: 10, revenue: 550000 });
  expect(parts[0]?.tiers.map((t) => t.visits)).toEqual([1, 9, 1]);
  expect(parts[0]?.categories?.[0]).toEqual({ name: '康体', revenue: 550000, visits: 10 });
});

it('日期必须实际存在，平年二月末不会滚入三月或把三月数据算两遍', () => {
  const days = projectBoard(monthRows(), 1, '2026-03-01').days;
  expect(boardPeriod(days, '2026', '2026-01-02', 'sameDate')).toBeNull();
  expect(boardPeriod(days, '2026-02-29', '2026-03-01', 'sameDate')).toBeNull();
  expect(boardPeriod(days, '2026-02-28', '2026-02-30', 'weekday')).toBeNull();
  expect(boardPeriod(days, '2024-02-29', '2024-02-29', 'weekday')?.dates).toEqual(['2024-02-29']);
});

it('人次变动乘基期实收再除以基期人数，正负半分沿用原来的取整方向，拆解与总差额对到分', () => {
  const row = projectBoard(monthRows(), 1, '2026-03-01').days[0]!;
  const compare = (visits: number, prevVisits: number, prevRevenue: number) =>
    boardPeriod(
      [
        { ...row, businessDate: '2026-03-01', visits, revenue: 80000 },
        { ...row, businessDate: '2026-02-01', visits: prevVisits, revenue: prevRevenue },
      ],
      '2026-03-01',
      '2026-03-01',
      'fourWeeks',
    );
  // 51 × 7409 ÷ 6 = 62976.5 分。先除再乘会变成 62976.49999999999。
  expect(compare(57, 6, 7409)?.drivers).toEqual({ volume: 62977, spend: 9614 });
  expect(compare(3, 6, 7409)?.drivers).toEqual({ volume: -3704, spend: 76295 });
  expect(compare(57, 0, 0)?.drivers).toBeNull();
});

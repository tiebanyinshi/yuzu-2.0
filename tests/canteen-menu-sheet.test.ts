// 读厨房每周发的员工餐菜单表（src/server/spreadsheets/canteen/menu-sheet.ts，店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）。不要数据库。
//
// tests/fixtures/xls/canteen-week.xls 是照厨房那份表的样子用 LibreOffice 存的「Excel 97」文件（菜名是编的）：标题「12月14号-12月20号」
// 横着合并两格、一行星期、午餐晚餐的餐次竖着合并、一格里换行写了两道菜、一格写「/」、最后一行合并的「备注：……」。

import { readFileSync } from 'node:fs';
import { describe, expect } from 'vitest';
import { test } from './steps';
import { AppError } from '../src/server/lib/errors';
import { parseMenuFile, parseMenuGrid, type Grid } from '../src/server/spreadsheets/canteen/menu-sheet';

const TZ = 'Asia/Shanghai';
const NOW = new Date('2026-12-12T10:00:00+08:00');
const TODAY = '2026-12-12';
const fixture = () => readFileSync(new URL('./fixtures/xls/canteen-week.xls', import.meta.url)).toString('base64');

/** 一行一个数组，空串是空格子 */
const grid = (rows: string[][], name = 'Sheet1'): Grid => ({ name, rows: rows.map((cells, i) => ({ row: i + 1, cells })) });
const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const week7 = (dish: (d: number) => string) => Array.from({ length: 7 }, (_, d) => dish(d));

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return `${e.code}:${e.message}`;
    throw e;
  }
  return 'no error';
}

test('厨房的一周菜单表（.xls）', async ({ step }) => {
  await step('标题认出哪一周；合并格的餐次、换行的两道菜、「/」不算、备注', () => {
    const w = parseMenuFile({ fileName: '员工餐菜单.xls', xlsxBase64: fixture() }, { timeZone: TZ, now: NOW });
    expect([w.firstDate, w.dateSource, w.sheet]).toEqual(['2026-12-14', 'title', 'Sheet1']);
    expect(w.days).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
    expect(w.meals).toEqual(['lunch', 'dinner']);
    expect(w.menus).toHaveLength(14);
    expect(w.menus[0]).toEqual({
      date: '2026-12-14',
      meal: 'lunch',
      dishes: [
        { name: '红烧排骨', category: '大荤' },
        { name: '肉末茄子', category: '半荤' },
        { name: '时蔬', category: '青菜' },
        { name: '冬瓜排骨汤', category: '汤' },
      ],
    });
    const friLunch = w.menus.find((m) => m.date === '2026-12-18' && m.meal === 'lunch')!;
    expect(friLunch.dishes.map((d) => d.name)).toEqual(['香煎鸡扒', '土豆焖鸡', '蒜蓉菜心', '时蔬']);
    expect(w.menus.find((m) => m.date === '2026-12-20' && m.meal === 'dinner')!.dishes.map((d) => d.name)).toEqual(['粉蒸肉', '香菇滑鸡', '时蔬', '白米饭/馒头']);
    expect(w.note).toBe('如当天食材到货有变化，则菜单会做灵活调整');
    expect(w.issues).toEqual([]);
  });
  await step('页面上选了第一天就按选的；选的不是表里第一天的星期，报错', () => {
    const w = parseMenuFile({ fileName: 'x.xls', xlsxBase64: fixture() }, { timeZone: TZ, now: NOW, firstDate: '2026-12-21' });
    expect([w.firstDate, w.dateSource, w.days[6]]).toEqual(['2026-12-21', 'input', '2026-12-27']);
    expect(code(() => parseMenuFile({ fileName: 'x.xls', xlsxBase64: fixture() }, { timeZone: TZ, now: NOW, firstDate: '2026-12-22' }))).toBe(
      'CANTEEN_MENU_WEEKDAY:选的是12月22日（周二），表里第一天是周一，对不上：请在上面选第一天（周一）的日子',
    );
  });
  await step('不是表格的文件、没有星期那一行的表：说清楚', () => {
    expect(code(() => parseMenuFile({ fileName: 'x.xls', xlsxBase64: Buffer.from('hello').toString('base64') }, { timeZone: TZ, now: NOW }))).toMatch(/^IMPORT_FILE_INVALID:/);
    expect(code(() => parseMenuFile({ fileName: 'x.csv', csv: '菜名,价格\n红烧肉,20\n' }, { timeZone: TZ, now: NOW }))).toMatch(/^CANTEEN_MENU_NO_HEADER:认不出菜单/);
    expect(code(() => parseMenuFile({ fileName: 'x.csv', csv: ',周一,周二\n午餐,,\n' }, { timeZone: TZ, now: NOW, firstDate: '2026-12-14' }))).toMatch(/^CANTEEN_MENU_EMPTY:/);
  });
});

describe('哪一周', () => {
  const body = [
    ['', '', ...DAYS],
    ['午餐', '大荤', ...week7((d) => `菜${d}`)],
  ];

  test('从年份和跨周表头确定日期', async ({ step }) => {
    await step('没写年份取离今天最近的一年：12 月底导下一周（1 月）', () => {
      const w = parseMenuGrid(grid([['1月4号-1月10号'], ...body]), { fileName: 'x.xls', today: '2026-12-30' })!;
      expect([w.firstDate, w.days[6]]).toEqual(['2027-01-04', '2027-01-10']);
    });
    await step('带年份的标题；标题里没有就看文件名', () => {
      expect(parseMenuGrid(grid([['2026年12月14日至12月20日员工餐'], ...body]), { fileName: 'x.xls', today: TODAY })!.firstDate).toBe('2026-12-14');
      const w = parseMenuGrid(grid([['员工餐菜单'], ...body]), { fileName: '汤崎员工餐菜单-12.14-12.20_-.xls', today: TODAY })!;
      expect([w.firstDate, w.dateSource]).toEqual(['2026-12-14', 'file']);
    });
    await step('表头每一列写着日子（文字或 Excel 日期）：照写的', () => {
      const w = parseMenuGrid(
        grid([
          ['', '', '12/14 周一', '12/15 周二', '12/16 周三'],
          ['午餐', '', 'a', 'b', 'c'],
        ]),
        { fileName: 'x', today: TODAY },
      )!;
      expect([w.dateSource, ...w.days]).toEqual(['header', '2026-12-14', '2026-12-15', '2026-12-16']);
      // Excel 日期序号 46005 = 2025-12-14、46370 = 2026-12-14
      const serial = parseMenuGrid(
        grid([
          ['', '46370', '46371'],
          ['晚餐', 'a', 'b'],
        ]),
        { fileName: 'x', today: TODAY },
      )!;
      expect(serial.days).toEqual(['2026-12-14', '2026-12-15']);
      expect(
        code(() =>
          parseMenuGrid(
            grid([
              ['', '12/14 周二', '12/15 周三'],
              ['午餐', 'a', 'b'],
            ]),
            { fileName: 'x', today: TODAY },
          ),
        ),
      ).toMatch(/^CANTEEN_MENU_WEEKDAY:第 1 行写的12月14日（周一），格子里写的却是周二/);
    });
    await step('认不出哪一周、标题的日子与星期对不上、星期重复：报错请选日子', () => {
      expect(code(() => parseMenuGrid(grid([['员工餐'], ...body]), { fileName: 'menu.xls', today: TODAY }))).toMatch(/^CANTEEN_MENU_NO_DATE:/);
      expect(code(() => parseMenuGrid(grid([['12月15号-12月21号'], ...body]), { fileName: 'x', today: TODAY }))).toBe(
        'CANTEEN_MENU_WEEKDAY:表上写的第一天是12月15日（周二），表里第一天是周一，对不上：请在上面选第一天（周一）的日子',
      );
      expect(
        code(() =>
          parseMenuGrid(
            grid([
              ['', '周一', '周三', '周二'],
              ['午餐', 'a', 'b', 'c'],
            ]),
            { fileName: 'x', today: TODAY, firstDate: '2026-12-14' },
          ),
        ),
      ).toMatch(/^CANTEEN_MENU_HEADER:/);
    });
    await step('从周四排到下周三也行：按星期往后数', () => {
      const w = parseMenuGrid(
        grid([
          ['', '周四', '周五', '周六', '周日', '周一', '周二', '周三'],
          ['午餐', ...week7((d) => `菜${d}`)],
        ]),
        { fileName: 'x', today: TODAY, firstDate: '2026-12-17' },
      )!;
      expect(w.days).toEqual(['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);
    });
  });
});

test('餐次、菜、备注', async ({ step }) => {
  const opts = { fileName: 'x.csv', today: TODAY, firstDate: '2026-12-14' };

  await step('没有合并格（CSV）：餐次写在第一行，往下接着算到下一个餐次；餐次之前的行跳过并写明', () => {
    const w = parseMenuGrid(
      grid([
        ['', '', '周一', '周二'],
        ['', '凉菜', '拍黄瓜', '凉拌木耳'],
        ['中餐', '大荤', '红烧肉', '卤鸡腿'],
        ['', '素菜', '炒白菜', '—'],
        ['', '', '', ''],
        ['', '汤', '紫菜汤', ''],
        ['晚饭', '大荤', '鱼香肉丝', '无'],
        ['夜宵', '', '馄饨', '炒粉'],
      ]),
      opts,
    )!;
    expect(w.meals).toEqual(['lunch', 'dinner', 'supper']);
    expect(w.menus.map((m) => `${m.date} ${m.meal}: ${m.dishes.map((d) => d.name).join('、')}`)).toEqual([
      '2026-12-14 lunch: 红烧肉、炒白菜、紫菜汤',
      '2026-12-14 dinner: 鱼香肉丝',
      '2026-12-14 supper: 馄饨',
      '2026-12-15 lunch: 卤鸡腿',
      '2026-12-15 supper: 炒粉',
    ]);
    expect(w.issues).toEqual([{ row: 2, message: '不知道是哪一餐（左边写上「午餐」「晚餐」），这一行没有导入' }]);
  });
  await step('菜名超过 20 个字、一餐超过 30 道：跳过并写明；一道都没收下的那一餐不算（不会把原来的换成空的）', () => {
    const long = '超长的菜名一二三四五六七八九十一二三四五六七八';
    const rows = [
      ['', '周一', '周二'],
      ['午餐', long, 'a'],
    ];
    for (let i = 0; i < 31; i++) rows.push(['', '', `第${i}道`]);
    const w = parseMenuGrid(grid(rows), opts)!;
    // 周一午餐只有一道、太长：这一餐不进计划（PR #479 审查 P1：原来留下一份空的，导入时会把已有的菜单换成空的）
    expect(w.menus.find((m) => m.date === '2026-12-14')).toBeUndefined();
    expect(w.menus.find((m) => m.date === '2026-12-15')!.dishes).toHaveLength(30);
    // 周二一列：b 加上第 0–30 道共 32 道，留前 30 道
    expect(w.issues.map((i) => i.message)).toEqual([
      `12月14日（周一）午餐「${long}」超过 20 个字，没有导入这道`,
      '12月15日（周二）午餐超过 30 道菜，「第29道」没有导入',
      '12月15日（周二）午餐超过 30 道菜，「第30道」没有导入',
    ]);
  });
  await step('几行备注连起来、超过 100 字截断；往下又是一行星期的不导', () => {
    const w = parseMenuGrid(grid([['', '周一', '周二'], ['午餐', 'a', 'b'], ['备注：食材到货有变化会调整；'], ['注：周五加餐。'], ['', '周一', '周二'], ['午餐', 'x', 'y']]), opts)!;
    expect(w.note).toBe('食材到货有变化会调整；周五加餐');
    expect(w.menus.map((m) => m.dishes.map((d) => d.name).join())).toEqual(['a', 'b']);
    expect(w.issues).toEqual([{ row: 5, message: '又是一行星期：一个文件只导一周，这一行往下的没有导入' }]);
    const long = parseMenuGrid(grid([['', '周一', '周二'], ['午餐', 'a', 'b'], [`备注：${'很'.repeat(120)}`]]), opts)!;
    expect([...long.note]).toHaveLength(100);
    expect(long.issues.map((i) => i.message)).toEqual(['备注超过 100 个字，只导前 100 个字']);
  });
  await step('标题写着「周一至周日」、合并格铺开的标题不当星期那一行', () => {
    const w = parseMenuGrid(
      grid([
        ['一周菜单（周一至周日）', '一周菜单（周一至周日）'],
        ['12月14号-12月20号', '12月14号-12月20号', '12月14号-12月20号'],
        ['', '周一', '周二'],
        ['午餐', 'a', 'b'],
      ]),
      { fileName: 'x', today: TODAY },
    )!;
    expect([w.firstDate, w.dateSource, w.menus.length]).toEqual(['2026-12-14', 'title', 2]);
  });
});

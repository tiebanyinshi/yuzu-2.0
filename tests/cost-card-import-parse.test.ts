// 成本卡导入的读表与计算（店主 2026-12-12，docs/COST_CARDS.md 第 12 节）：不连数据库。
// 两种写法（规格齐全的西厨房、只写了成本的中厨房 / 点心）、半成品引用本表的总成本、同名不同价起名、每道菜各自的酱汁、
// 损耗及调味料（总成本加了的才加）、同一样原料两行合一行、菜名重复、ERP 里已有的同名原料沿用或另建。
import { describe, expect } from 'vitest';
import { test } from './steps';
import { itemLineCents } from '../src/shared/cost-cards';
import { buildWorkbook } from '../src/server/lib/xlsx';
import type { XlsxCell, XlsxSheet } from '../src/server/lib/xlsx-read';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { cardsOfSheets, CostImportParseError, planCostCardImport, readCostCardBook, type CostImportPlan } from '../src/server/spreadsheets/cost-card-import/parse';
import { costCardTemplate } from '../src/server/modules/cost-card-import/template';
import { COST_TEMPLATE_COLUMNS, COST_TEMPLATE_SHEET } from '../src/shared/cost-card-import';

type V = string | number | null | { v: string | number | null; f: string };
const HEADER: V[] = ['材料名称', '规格', '单位', '购入价钱', '使用量', '单位', '成本价钱'];

/** 一张工作表：从第 1 行起往下排；card 写一张卡（菜名、表头、原料、汇总四行、图片） */
function sheetOf(name: string, cards: { title: string; lines: V[][]; raw?: V; pct5?: V; pct2?: V; total?: V }[]): { sheet: XlsxSheet; totalRow: Map<string, number> } {
  const rows: V[][] = [];
  const totalRow = new Map<string, number>();
  for (const c of cards) {
    rows.push([c.title], HEADER, ...c.lines);
    rows.push([null, null, null, null, '原料成本', null, c.raw ?? null]);
    rows.push([null, null, null, null, '原料损耗成本5%', null, c.pct5 ?? null]);
    rows.push([null, null, null, null, '调味料成本2%', null, c.pct2 ?? null]);
    rows.push([null, null, null, null, '总成本', null, c.total ?? null]);
    totalRow.set(c.title, rows.length);
    rows.push(['图片', null, '步骤描述'], []);
  }
  const map = new Map<number, Map<number, XlsxCell>>();
  rows.forEach((cells, i) => {
    const row = i + 1;
    const line = new Map<number, XlsxCell>();
    cells.forEach((c, col) => {
      if (c === null || c === undefined) return;
      const o = typeof c === 'object' ? c : { v: c, f: null };
      line.set(col, { row, col, type: typeof o.v === 'number' ? 'number' : 'string', value: o.v === null ? null : String(o.v), formula: o.f });
    });
    if (line.size) map.set(row, line);
  });
  return { sheet: { name, rows: map, rowElements: rows.length, merges: [], hyperlinks: new Map() }, totalRow };
}

const yuan = (plan: CostImportPlan, name: string) => plan.cards.find((c) => c.name === name)!.totalCents;
const item = (plan: CostImportPlan, name: string) => plan.items.find((i) => i.name === name)!;
const linesOf = (plan: CostImportPlan, card: string) => plan.cards.find((c) => c.name === card)!.lines.map((l) => ({ name: plan.items[l.item]!.name, qty: l.qtyMilli / 1000, cents: l.cents }));

// 西厨房：规格齐全，总成本 = 原料成本 × 1.07；白汁是半成品，布里欧修龙虾的购入价钱引用它的总成本
const western = (() => {
  const base = [
    {
      title: '炒蛋\nScrambled Eggs',
      lines: [
        ['黄油', 25000, 'g', 1250, 50, 'g', 2.5],
        ['无菌鸡蛋', 10, '枚', 26, 2, '枚', 5.2],
        ['奶粉', 500, '包', 34, 15, 'g', 1.02],
        ['糖', 30000, 'g', 300, 30, 'g', 0.3],
        ['糖', 30000, 'g', 300, 15, 'g', 0.15],
        ['洋葱', 1000, 'g', 5, 10, 'g', 0.05],
      ] as V[][],
      raw: 9.22,
      pct5: 0.461,
      pct2: 0.1844,
      total: 9.8654,
    },
    {
      title: '白汁\nWhite Sauce',
      lines: [
        ['黄油', 1000, 'g', 50, 500, 'g', 25],
        ['奶油', 1000, 'ml', 48, 500, 'g', 24],
        ['洋葱', 1000, 'g', 18.14, 100, 'g', 1.814],
        ['水', null, null, null, 200, 'g', 0],
      ] as V[][],
      raw: 50.814,
      pct5: 2.5407,
      pct2: 1.01628,
      total: 54.37098,
    },
  ];
  // 白汁的「总成本」在第几行：后面那张卡的购入价钱引用它（与门店的表一样写成公式）
  const sauceTotal = sheetOf('西厨房', base).totalRow.get('白汁\nWhite Sauce')!;
  return sheetOf('西厨房', [
    ...base,
    {
      title: '奶油意粉',
      lines: [
        ['白汁', 650, 'g', { v: 54.37098, f: `G${sauceTotal}` }, 20, 'g', 1.67],
        ['奶油', 1000, 'ml', 48, 30, 'ml', 1.44],
        ['洋葱', 1000, 'g', 18.14, 10, 'g', 0.1814],
      ],
      raw: 3.2914,
      pct5: 0.16457,
      pct2: 0.065828,
      total: 3.521798,
    },
    {
      title: '炒蛋\nScrambled Eggs',
      lines: [['无菌鸡蛋', 10, '枚', 26, 3, '枚', 7.8]],
      raw: 7.8,
      pct5: 0.39,
      pct2: 0.156,
      total: 8.346,
    },
  ]).sheet;
})();

// 中厨房 / 点心：只写了成本；有的写了每斤的购入价钱
const chinese = sheetOf('中厨房', [
  {
    title: '宫保虾球\nKung Pao Shrimp',
    lines: [
      ['虾仁2粒', 3140, '斤', 35, '2个', null, '2元'],
      ['酱汁', null, null, null, null, null, '1元'],
      ['配料', null, null, null, null, null, '1元'],
    ],
    total: '4元',
  },
  {
    title: '沙姜鸡',
    lines: [
      ['清远鸡', null, '斤', '22元', '150克', null, 7],
      ['蒜米', null, '斤', 8, '50克', null, 1],
    ],
    total: 8,
  },
  {
    title: '虾仁麻婆豆腐',
    lines: [
      ['山水豆腐', null, null, 4, '半盒', null, '2元'],
      ['虾仁1粒', 3140, null, 35, '1个', null, 1],
      ['酱汁', null, null, null, null, null, '1元'],
    ],
    total: '4元',
  },
  {
    title: '羊肚菌炖辽叁',
    lines: [
      ['辽叁1条', '10头', '包', 120, '1条', null, '12元'],
      ['瘦肉', null, null, null, '1两', null, null],
    ],
    total: '12元',
  },
]).sheet;

const dimsum = sheetOf('点心', [
  {
    title: '杨枝甘露',
    lines: [
      ['芒果浆', null, null, null, '50克', null, '2.5元'],
      ['果肉', null, null, null, '25克', null, '5毛'],
    ],
    raw: 3,
    pct2: 0.06,
    total: '3元',
  },
  {
    title: '黑松露烧麦',
    lines: [['瘦肉', null, '斤', 20, '25克', null, '1元']],
    total: '1元',
  },
]).sheet;

describe('成本卡导入：读表与计算', () => {
  const plan = planCostCardImport(cardsOfSheets([western, chinese, dimsum]), []);

  test('菜名识别、成本换算与文件解析', async ({ step }) => {
    await step('认出每张卡（菜名取第一行；重复的菜名加编号），没有错误', () => {
      expect(plan.errors).toEqual([]);
      expect(plan.sheets).toEqual([
        { name: '西厨房', cards: 4 },
        { name: '中厨房', cards: 4 },
        { name: '点心', cards: 2 },
      ]);
      expect(plan.cards.map((c) => c.name)).toEqual(['炒蛋', '白汁', '奶油意粉', '炒蛋（2）', '宫保虾球', '沙姜鸡', '虾仁麻婆豆腐', '羊肚菌炖辽叁', '杨枝甘露', '黑松露烧麦']);
      expect(plan.cards[3]!.title).toBe('炒蛋');
    });
    await step('规格齐全的照表里的采购价：成本 = 购入价钱 ÷ 规格 × 使用量；一包 500 克按克算；按件的称呼照写；同一样两行合一行', () => {
      expect(item(plan, '黄油')).toMatchObject({ unit: 'g', sizeMilli: 25_000_000, priceCents: 125_000, pack: '件', priceFrom: 'sheet' });
      expect(item(plan, '无菌鸡蛋')).toMatchObject({ unit: 'pc', pcLabel: '枚', sizeMilli: 10_000, priceCents: 2600, pack: '件' });
      expect(item(plan, '奶粉')).toMatchObject({ unit: 'g', pack: '包', sizeMilli: 500_000, priceCents: 3400 });
      expect(linesOf(plan, '炒蛋')).toEqual([
        { name: '黄油', qty: 50, cents: 250 },
        { name: '无菌鸡蛋', qty: 2, cents: 520 },
        { name: '奶粉', qty: 15, cents: 102 },
        { name: '糖', qty: 45, cents: 45 },
        { name: '洋葱（5元/kg）', qty: 10, cents: 5 },
        // 损耗及调味料：原料成本 9.22 元的 7%
        { name: '损耗及调味料', qty: 0.645, cents: 65 },
      ]);
      expect(plan.cards[0]!.merged).toEqual(['糖']);
      expect(plan.cards[0]!.surchargeBp).toBe(700);
      expect(yuan(plan, '炒蛋')).toBe(987);
      expect(plan.cards[0]!.sheetTotalCents).toBe(987);
    });
    await step('折算单价一样的合成一样原料（25 公斤 1250 元与 1 公斤 50 元的黄油；克与毫升的奶油一比一）；同名不同价的，有价格、用得多的用原名', () => {
      expect(plan.items.filter((i) => i.sourceName === '黄油')).toHaveLength(1);
      expect(item(plan, '黄油').cards).toBe(2);
      expect(plan.items.filter((i) => i.sourceName === '奶油')).toHaveLength(1);
      expect(item(plan, '奶油')).toMatchObject({ unit: 'ml', sizeMilli: 1_000_000, priceCents: 4800, pack: '升' });
      // 洋葱 18.14 元 / 公斤用在两张卡，5 元 / 公斤用在一张
      expect(item(plan, '洋葱')).toMatchObject({ priceCents: 1814 });
      expect(item(plan, '洋葱（5元/kg）')).toMatchObject({ priceCents: 500, renamed: expect.stringContaining('几种价格') });
      // 瘦肉：没写价格的（按 0）与每斤 20 元的，原名给有价格的
      expect(item(plan, '瘦肉')).toMatchObject({ unit: 'g', sizeMilli: 500_000, priceCents: 2000, pack: '斤' });
      expect(item(plan, '瘦肉（未定价）')).toMatchObject({ priceCents: 0, priceFrom: 'none' });
      expect(linesOf(plan, '羊肚菌炖辽叁')).toContainEqual({ name: '瘦肉（未定价）', qty: 50, cents: 0 });
    });
    await step('半成品的购入价钱引用本表那张卡的总成本：标出是哪张卡，按批建（650 克一批）', () => {
      expect(item(plan, '白汁')).toMatchObject({ unit: 'g', pack: '批', sizeMilli: 650_000, priceCents: 5437, priceFrom: 'card', fromCard: '白汁' });
      expect(linesOf(plan, '奶油意粉')[0]).toEqual({ name: '白汁', qty: 20, cents: itemLineCents(20_000, 5437, 650_000) });
      // 没写规格、价格的水按 0
      expect(item(plan, '水')).toMatchObject({ priceCents: 0, priceFrom: 'none' });
    });
    await step('只写了成本的：写了每斤价的按每斤价（与师傅估的整数可能差几毛），按件的按成本反推每件，没写用量的按一份', () => {
      expect(item(plan, '清远鸡')).toMatchObject({ unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 2200, priceFrom: 'sheet' });
      expect(linesOf(plan, '沙姜鸡')).toEqual([
        { name: '清远鸡', qty: 150, cents: 660 },
        { name: '蒜米', qty: 50, cents: 80 },
      ]);
      // 没加损耗与调味料（表里这几行是空的）
      expect(plan.cards.find((c) => c.name === '沙姜鸡')!.surchargeBp).toBe(0);
      // 名字末尾的个数去掉（虾仁2粒、虾仁1粒是同一样，每个 1 元）
      expect(item(plan, '虾仁')).toMatchObject({ unit: 'pc', pcLabel: '个', sizeMilli: 1000, priceCents: 100, pack: '个', priceFrom: 'derived', cards: 2 });
      expect(item(plan, '山水豆腐')).toMatchObject({ unit: 'pc', pcLabel: '盒', priceCents: 400 });
      expect(item(plan, '辽叁')).toMatchObject({ unit: 'pc', pcLabel: '条', priceCents: 1200 });
      expect(linesOf(plan, '宫保虾球')).toEqual([
        { name: '虾仁', qty: 2, cents: 200 },
        { name: '宫保虾球·酱汁', qty: 1, cents: 100 },
        { name: '宫保虾球·配料', qty: 1, cents: 100 },
      ]);
      expect(yuan(plan, '宫保虾球')).toBe(400);
      // 「酱汁」每道菜各是各的
      expect(item(plan, '虾仁麻婆豆腐·酱汁')).toMatchObject({ unit: 'pc', pcLabel: '份', priceCents: 100 });
      // 没写购入价钱的按成本反推成每斤：芒果浆 50 克 2.5 元 → 每斤 25 元；「5毛」认作 0.5 元
      expect(item(plan, '芒果浆')).toMatchObject({ unit: 'g', pack: '斤', sizeMilli: 500_000, priceCents: 2500, priceFrom: 'derived' });
      expect(linesOf(plan, '杨枝甘露')).toEqual([
        { name: '芒果浆', qty: 50, cents: 250 },
        { name: '果肉', qty: 25, cents: 50 },
      ]);
    });
    await step('总成本没加调味料的不加：点心那张「调味料成本2%」有数，总成本却是手写的原料合计', () => {
      expect(plan.cards.find((c) => c.name === '杨枝甘露')!.surchargeBp).toBe(0);
      expect(yuan(plan, '杨枝甘露')).toBe(300);
    });
    await step('ERP 里已有同名的：计量单位一样就沿用（按 ERP 的现价算），不一样的加价格后缀另建', () => {
      const p = planCostCardImport(cardsOfSheets([western, chinese, dimsum]), [
        { id: 7, name: '黄油', unit: 'g', pcLabel: '', sizeMilli: 500_000, priceCents: 3000 },
        { id: 8, name: '奶油', unit: 'pc', pcLabel: '盒', sizeMilli: 1000, priceCents: 4000 },
      ]);
      expect(item(p, '黄油')).toMatchObject({ existing: { id: 7 }, priceCents: 3000, sizeMilli: 500_000, sheet: { priceCents: 125_000 } });
      expect(linesOf(p, '炒蛋')[0]).toEqual({ name: '黄油', qty: 50, cents: 300 });
      expect(p.items.find((i) => i.sourceName === '奶油')).toMatchObject({ name: '奶油（48元/L）', renamed: expect.stringContaining('计量单位不一样') });
      expect(p.items.some((i) => i.existing?.id === 8)).toBe(false);
    });
    await step('从 .xlsx 文件读：没有表头的表拒绝', () => {
      const rows = (cells: (string | number | null)[][]) => cells.map((c) => ({ cells: c }));
      const buf = buildWorkbook([
        {
          name: '烧腊成本卡',
          widths: [10, 10, 10, 10, 10, 10, 10],
          rows: rows([
            ['脆皮乳鸽   \nRoast Squab'],
            HEADER as string[],
            ['乳鸽半只', '300g', null, 22, '半只', null, '11元'],
            ['酱料', null, null, null, null, null, '2元'],
            [null, null, null, null, '原料成本', null, null],
            [null, null, null, null, '总成本', null, '13元'],
          ]),
        },
      ]);
      const p = planCostCardImport(readCostCardBook(buf), []);
      expect(p.cards.map((c) => [c.name, c.totalCents, c.sheetTotalCents])).toEqual([['脆皮乳鸽', 1300, 1300]]);
      expect(item(p, '乳鸽')).toMatchObject({ unit: 'pc', pcLabel: '只', priceCents: 2200 });
      expect(item(p, '脆皮乳鸽·酱料')).toMatchObject({ priceCents: 200 });
      const empty = buildWorkbook([{ name: 'x', widths: [10], rows: rows([['菜名'], ['原料']]) }]);
      expect(() => readCostCardBook(empty)).toThrow(CostImportParseError);
    });
  });
});

// 标准模板（店主 2026-12-14「成本卡第四次优化」第三条，docs/COST_CARDS.md 第 13 节）：一行一样原料
describe('成本卡导入：标准模板', () => {
  const TPL_HEADER = COST_TEMPLATE_COLUMNS.map((c) => (c.required ? `*${c.header}` : c.header));
  const book = (body: (string | number | null)[][], header: (string | number | null)[] = TPL_HEADER) =>
    buildWorkbook([
      {
        name: COST_TEMPLATE_SHEET,
        widths: COST_TEMPLATE_COLUMNS.map((c) => c.width),
        rows: [{ cells: ['成本卡导入模板'] }, { cells: ['填写说明见第二张表'] }, { cells: header }, ...body.map((cells) => ({ cells }))],
      },
    ]);

  test('模板往返、行号和表头校验', async ({ step }) => {
    await step('下载的模板：两张表，第三行是表头（与导入认的同一份列定义），只有示例——原样导入时说没认出成本卡', async () => {
      const file = await costCardTemplate();
      const wb = readXlsx(file);
      expect(wb.sheets.map((x) => x.name)).toEqual([COST_TEMPLATE_SHEET, '填写说明']);
      const header = [...wb.sheets[0]!.rows.get(3)!.values()].map((c) => c.value);
      expect(header).toEqual(COST_TEMPLATE_COLUMNS.map((c) => c.header));
      expect(() => readCostCardBook(file)).toThrow(CostImportParseError);
    });
    await step('填好的模板：菜品名称空着跟上一行，示例不导；按单价 ÷ 规格 × 用量算，斤折克、升折毫升；单价空着的按 0 建、算没写价钱', () => {
      const p = planCostCardImport(
        readCostCardBook(
          book([
            ['示例·番茄炒蛋', '鸡蛋', 30, '个', 26, 3, '个', '示例行不导入'],
            ['番茄炒蛋', '鸡蛋', 30, '个', 26, 3, '个', null],
            [null, '番茄', 1, '斤', 4, 250, '克', null],
            [null, '食用油', 5, '升', '75', '20', '毫升', '字写的数也认'],
            [],
            ['蜂蜜柠檬茶', '柠檬', 1, '斤', null, 50, '克', '单价空着'],
            [null, '鸡蛋', 30, '个', 26, 1, '个', null],
            [null, '白糖', 500, '克', 4.5, 10, null, '用量单位空着跟单位'],
            [null, '蜂蜜', 500, '瓶', 38, 15, '毫升', '按瓶买、按毫升用'],
          ]),
        ),
        [],
      );
      expect(p.errors).toEqual([]);
      expect(p.cards.map((c) => [c.name, c.surchargeBp, c.sheetTotalCents])).toEqual([
        ['番茄炒蛋', 0, null],
        ['蜂蜜柠檬茶', 0, null],
      ]);
      // 鸡蛋 ¥26/30 个 × 3 = 260；番茄 ¥4/500 克 × 250 = 200；食用油 ¥75/5000 毫升 × 20 = 30
      expect(linesOf(p, '番茄炒蛋')).toEqual([
        { name: '鸡蛋', qty: 3, cents: 260 },
        { name: '番茄', qty: 250, cents: 200 },
        { name: '食用油', qty: 20, cents: 30 },
      ]);
      expect(yuan(p, '番茄炒蛋')).toBe(490);
      expect(item(p, '番茄')).toMatchObject({ unit: 'g', sizeMilli: 500_000, priceCents: 400, priceFrom: 'sheet' });
      expect(item(p, '食用油')).toMatchObject({ unit: 'ml', sizeMilli: 5_000_000, priceCents: 7500 });
      expect(item(p, '柠檬')).toMatchObject({ priceCents: 0, priceFrom: 'none' });
      // 同一样原料两道菜都用：一样原料
      expect(item(p, '鸡蛋').cards).toBe(2);
      // 鸡蛋 ¥26/30 个 × 1 = 87；白糖 ¥4.5/500 克 × 10 = 9；蜂蜜 ¥38/500 毫升（一瓶）× 15 = 114
      expect(linesOf(p, '蜂蜜柠檬茶').slice(1)).toEqual([
        { name: '鸡蛋', qty: 1, cents: 87 },
        { name: '白糖', qty: 10, cents: 9 },
        { name: '蜂蜜', qty: 15, cents: 114 },
      ]);
      expect(item(p, '蜂蜜')).toMatchObject({ unit: 'ml', sizeMilli: 500_000, priceCents: 3800 });
      expect(yuan(p, '蜂蜜柠檬茶')).toBe(210);
    });
    await step('填错的逐行列出（带行号与原料名），整份不导：规格不是数、没写单位、单位对不上、没写原料、第一行就没写菜品名称', () => {
      const p = planCostCardImport(
        readCostCardBook(
          book([
            [null, '无主的原料', 1, '斤', 4, 100, '克', null],
            ['麻婆豆腐', '豆腐', '一块', '块', 3, 1, '块', null],
            [null, '花椒', 100, null, 5, 2, '克', null],
            [null, '牛肉末', 1, '斤', 30, 2, '个', null],
            [null, null, 1, '斤', 4, 100, '克', null],
            [null, '豆瓣酱', 500, '克', 12, 15, '克', null],
          ]),
        ),
        [],
      );
      expect(p.errors).toEqual([
        expect.stringMatching(/第 5 行「豆腐」：规格要填大于 0 的数字/),
        expect.stringMatching(/第 6 行「花椒」：没写单位/),
        expect.stringMatching(/第 7 行「牛肉末」：单位「斤」和用量单位「个」对不上/),
        expect.stringMatching(/第 8 行：没写原料名称/),
        expect.stringMatching(/第 4 行：没写菜品名称/),
      ]);
    });
    await step('表头少了必填的一列拒绝；没有菜品名称一列的照厨房成本卡读', () => {
      const noSize = TPL_HEADER.filter((h) => h !== '*规格');
      expect(() => readCostCardBook(book([['番茄炒蛋', '鸡蛋', '个', 26, 3, '个']], noSize))).toThrow(/少了 「规格」/);
      expect(() => readCostCardBook(book([['番茄炒蛋', '鸡蛋', 30, '个', 26, 3, '个']], ['菜名X', '原料名称']))).toThrow(CostImportParseError);
    });
  });
});

// 旧货入库、旧货出库：表格的列和日期怎么认、名称怎么对上系统里的物品、页面上每一行说什么（docs/OLD_STOCK.md 第 2、3 节）。不连数据库。
// 拦的是：把「小类编码」当成小类、「应发数量」当成实发；同名不同规格的当成同一样；写箱的当成瓶加进去；一份表录两遍；出得比总仓有的还多。
import { describe, expect, it } from 'vitest';
import type { Department, Material } from '../src/shared/inventory';
import type { MaterialCategory } from '../src/shared/material-categories';
import {
  buildMatchIndex,
  guessColumns,
  isTotalRow,
  looksLikeHeader,
  matchCategory,
  matchOldStock,
  oldDateProblem,
  parseOldDate,
  parseOldPrice,
  recordedBefore,
  sameUnit,
  usedOnTake,
  type OldStockContext,
} from '../src/shared/old-stock';
import { blankRow, judgeAll, makeJudge, makeMatcher, matchDepartment, rowsFromSheet, toInput, toOutInput, type JudgeOptions, type OldRow } from '../src/client/features/inventory/old-stock/rows';
import { sumBroken } from '../src/client/features/inventory/old-stock/formulas';

const cats = [
  { id: 1, code: '0201', majorName: '酒水饮料', name: '饮用水', active: true },
  { id: 2, code: '0202', majorName: '酒水饮料', name: '茶叶及茶包', active: true },
  { id: 3, code: '1101', majorName: '办公营销物资', name: '其他', active: true },
  { id: 4, code: '1201', majorName: '工程', name: '其他', active: true },
  { id: 5, code: '0203', majorName: '酒水饮料', name: '停用的', active: false },
] as MaterialCategory[];
const mat = (id: number, name: string, over: Partial<Material> = {}) =>
  ({
    id,
    code: `0201${String(id).padStart(4, '0')}`,
    name,
    specification: '',
    category: '',
    inventoryUnit: '瓶',
    purchaseUnit: '箱',
    purchaseFactorMilli: 24_000,
    decimals: 0,
    stockMilli: 0,
    active: true,
    tracked: true,
    ...over,
  }) as Material;
const mats = [
  mat(1, '甲牌矿泉水', { specification: '550ml' }),
  mat(2, '甲牌矿泉水', { specification: '1.5L' }),
  mat(3, '绿茶（盒装）', { formerCodes: ['0801000033'], barcode: '6900000000001' }),
  mat(4, '停用的茶', { active: false }),
  mat(5, '候选的水', { tracked: false }),
  mat(6, '并走的水', { active: false, fromOldStock: true, mergedIntoId: 3 }),
  mat(7, '冲销过的水', { active: false, fromOldStock: true }),
];
const context: OldStockContext = {
  on: true,
  recorded: [{ materialId: 3, date: '2026-12-20', qtyMilli: 5000 }],
  issued: [{ materialId: 3, departmentId: 1, date: '2026-12-21', qtyMilli: 2000 }],
  aliases: [{ key: '老名称茶', materialId: 3 }],
};
const TODAY = '2026-12-26';
const depts = [
  { id: 1, name: '男宾部' },
  { id: 2, name: '出品部' },
] as Department[];
const options = (over: Partial<JudgeOptions> = {}): JudgeOptions => ({ way: 'in', context, today: TODAY, departments: depts, departmentId: null, ...over });

describe('认列', () => {
  it('《SKU 录入》表的三十几列里只认该认的那几列', () => {
    const header = [
      'SKU编码',
      '商品名称',
      '规格型号',
      '建档大类',
      '建档小类',
      '流水号',
      '库存单位',
      '采购单位',
      '采购换算',
      '领用单位',
      '默认仓库',
      '库存上限',
      '调整小类',
      '小类编码',
      '小类名称',
      '现有数量',
      '备注',
    ];
    expect(guessColumns(header)).toEqual({ code: 0, name: 1, spec: 2, category: 4, unit: 6, qty: 15, location: null, price: null, date: null, dept: null, note: null });
  });
  it('没有「现有数量」就空着：不拿库存单位、安全库存、库存单位成本顶；一列不当两样用', () => {
    const sku = ['SKU编码', '商品名称', '规格型号', '建档小类', '流水号', '库存单位', '采购单位', '采购换算', '库存单位成本', '安全库存', '库存上限', '最小采购量'];
    expect(guessColumns(sku)).toMatchObject({ name: 1, unit: 5, qty: null });
    expect(guessColumns(['商品名称', '采购单位', '领用单位', '采购数量', '安全库存数量', '大类名称'])).toMatchObject({ name: 0, unit: null, qty: null });
    expect(guessColumns(['小类名称', '供应商名称', '单位'])).toMatchObject({ name: null, unit: 2 });
    expect(guessColumns(['物品名称', '计量单位（最小）', '现有数量（总仓）'])).toMatchObject({ name: 0, unit: 1, qty: 2 });
  });
  it('库管自己的登记表：叫法不一样也认；没有数量那列就空着，不拿别的列顶', () => {
    expect(guessColumns(['序号', '物品名称', '规 格', '单位', '现存数量', '库位'])).toMatchObject({ name: 1, spec: 2, unit: 3, qty: 4, location: 5 });
    expect(guessColumns(['品名', '单位', '供应商编码'])).toMatchObject({ name: 0, unit: 1, qty: null, code: null });
    // 「规格及单位」一列里写的是单位（件、盒、斤）；另有「单位」的照旧
    expect(guessColumns(['序号', '日期', '名称', '规格及单位', '数量', '单价'])).toMatchObject({ name: 2, unit: 3, qty: 4, spec: null });
    expect(guessColumns(['名称', '规格', '单位', '数量'])).toMatchObject({ spec: 1, unit: 2 });
    // 门店的入库明细表：「供应商/部门」不是领用部门，「总价」「小计」不是单价
    expect(guessColumns(['序号', '日期', '供应商/部门', '名称', '规格及单位', '数量', '单价', '总价', '备注', '小计'])).toMatchObject({ date: 1, name: 3, unit: 4, qty: 5, price: 6, dept: null });
    // 进货表里又有入库数量、又有结存的，取入库的
    expect(guessColumns(['名称', '单位', '结存数量', '入库数量'])).toMatchObject({ qty: 3 });
    expect(looksLikeHeader(['说明：蓝色的填', ''])).toBe(false);
    expect(looksLikeHeader(['品名', '单位'])).toBe(true);
    expect([isTotalRow('合 计：'), isTotalRow('合计器')]).toEqual([true, false]);
  });
  it('门店的出库单：以实发数量为准，不拿应发数量顶；部门、日期自己加的两列也认', () => {
    const bill = ['序号', '商品编码', '商品名称', '规格型号', '单位', '应发数量', '实发数量', '单价', '金额', '备注'];
    expect(guessColumns(bill, 'out')).toEqual({ code: 1, name: 2, spec: 3, unit: 4, qty: 6, note: 9, dept: null, date: null, price: null, category: null, location: null });
    expect(guessColumns(['日期', '领用部门', '商品名称', '单位', '实发数量'], 'out')).toMatchObject({ date: 0, dept: 1, name: 2, unit: 3, qty: 4 });
    expect(guessColumns(['商品名称', '单位', '应发数量'], 'out').qty).toBeNull();
  });
  it('日期的几种写法；晚于今天、年份写错的说出来；单价去掉货币符号', () => {
    const on = (t: string) => parseOldDate(t, TODAY);
    expect(['2026-12-20', '2026/12/20', '2026年12月20日', '26.12.20', '46376', '12月20日', '12/20', '2026-12-20 00:00:00'].map(on)).toEqual(Array(8).fill('2026-12-20'));
    // 没写年份、今年还没到的算去年；「12.1」说不清是 1 日还是 10 日
    expect(parseOldDate('12月28日', TODAY)).toBe('2025-12-28');
    expect(['12.1', '上周', '2026-13-01', '2026-02-30', ''].map(on)).toEqual([null, null, null, null, null]);
    expect([oldDateProblem('2026-12-27', TODAY), oldDateProblem('2016-12-20', TODAY), oldDateProblem(TODAY, TODAY)]).toEqual([
      expect.stringContaining('晚于今天'),
      expect.stringContaining('太早'),
      null,
    ]);
    expect(['¥1,200.5', '3.25元', '0', '面议', ''].map(parseOldPrice)).toEqual([12_005_000, 32_500, null, null, null]);
  });
  it('小类：编码、名称、大类/名称都认；同名的要写清楚', () => {
    expect(matchCategory('0201 饮用水', cats)?.id).toBe(1);
    expect(matchCategory('茶叶及茶包', cats)?.id).toBe(2);
    expect(matchCategory('其他', cats)).toBeNull();
    expect(matchCategory('工程/其他', cats)?.id).toBe(4);
    expect(matchCategory('9999', cats)).toBeNull();
  });
});

describe('对上系统里的哪一样', () => {
  const index = buildMatchIndex(mats.slice(0, 3), context.aliases);
  it('名称加规格一样的直接对上，全角半角空格不管；同名几种规格的要人认', () => {
    expect(matchOldStock('甲牌矿泉水', '550ML', index).exact?.id).toBe(1);
    expect(matchOldStock('甲牌矿泉水 1.5L', '', index).exact?.id).toBe(2);
    expect(matchOldStock('绿茶(盒装)', '', index).exact?.id).toBe(3);
    expect(matchOldStock('甲牌矿泉水', '', index)).toMatchObject({ exact: null, near: [{ id: 1 }, { id: 2 }] });
    expect(matchOldStock('绿茶（盒装）', '大盒', index)).toMatchObject({ exact: null, near: [{ id: 3 }] });
  });
  it('写的是旧编码、条码、以前录过的名称也认；表里的编码只当线索', () => {
    expect(matchOldStock('0801000033', '', index).exact?.id).toBe(3);
    expect(matchOldStock('6900000000001', '', index).exact?.id).toBe(3);
    expect(matchOldStock('老名称', '茶', index).exact?.id).toBe(3);
    // 表里公式排的 8 位号和系统的撞上了：名称有点像的才问，一点不像的就是新的；旧编码对上了不管像不像都问
    expect(matchOldStock('甲牌水', '', index, '02010001')).toMatchObject({ exact: null, near: [{ id: 1 }] });
    expect(matchOldStock('洗手液', '', index, '02010001')).toEqual({ exact: null, near: [] });
    expect(matchOldStock('茶叶', '', index, '0801000033')).toMatchObject({ exact: null, near: [{ id: 3 }] });
    expect(matchOldStock('甲牌矿泉水', '大瓶', index, '02010001').exact?.id).toBe(1);
    expect(matchOldStock('洗手液', '', index)).toEqual({ exact: null, near: [] });
  });
  it('单位的不同写法算一样', () => {
    expect([sameUnit('kg', '公斤'), sameUnit('千克', 'KG'), sameUnit('瓶', '箱')]).toEqual([true, true, false]);
  });
});

describe('页面上每一行', () => {
  const matcher = makeMatcher(mats, cats, context);
  const judge = makeJudge(matcher, options());
  const row = (over: Partial<OldRow>) => blankRow(1, { name: '新来的', unit: '个', qty: '3', ...over });
  const issue = (over: Partial<OldRow>) => judge(row(over)).issue;
  it('差什么说什么', () => {
    expect(issue({})).toBeNull();
    expect(issue({ name: ' ' })?.kind).toBe('name');
    expect(issue({ unit: '' })?.kind).toBe('unit');
    expect(issue({ qty: '' })?.text).toBe('数量没填');
    expect(issue({ qty: '约3' })?.kind).toBe('qty');
    expect(issue({ qty: '0' })?.text).toContain('不用录');
    expect(issue({ name: '甲牌矿泉水' })?.kind).toBe('near');
    expect(issue({ name: '甲牌矿泉水', pick: 'new' })).toBeNull();
    expect(issue({ name: '停用的茶' })?.text).toContain('已经停用');
    expect(issue({ name: '候选的水' })?.text).toContain('候选');
    // 并走的、录了又冲销的：再录就是新的一样
    expect(issue({ name: '冲销过的水' })).toBeNull();
    expect(issue({ rejected: '刚被别人停用' })?.kind).toBe('server');
  });
  it('写箱的要换算成瓶，能换算的给出换好的数；整数记的不能填小数', () => {
    const j = judge(row({ name: '甲牌矿泉水', spec: '550ml', unit: '箱', qty: '2' }));
    expect(j).toMatchObject({ issue: { kind: 'unit' }, convert: { unit: '瓶', qty: '48' } });
    // 单价也跟着换成每瓶的
    expect(judge(row({ name: '甲牌矿泉水', spec: '550ml', unit: '箱', qty: '2', price: '48' })).convert).toEqual({ unit: '瓶', qty: '48', price: '2' });
    expect(judge(row({ name: '甲牌矿泉水', spec: '550ml', unit: '桶' })).convert).toBeNull();
    expect(issue({ name: '甲牌矿泉水', spec: '550ml', unit: '瓶', qty: '1.5' })?.kind).toBe('qty');
  });
  it('以前录过的先问；说是另一批就能入；写了日期的只比同一天', () => {
    expect(issue({ name: '绿茶（盒装）', unit: '瓶' })?.text).toContain('录过 5 瓶');
    expect(issue({ name: '绿茶（盒装）', unit: '瓶', again: true })).toBeNull();
    expect(issue({ name: '绿茶（盒装）', unit: '瓶', date: '2026-12-20' })?.kind).toBe('again');
    expect(issue({ name: '绿茶（盒装）', unit: '瓶', date: '2026-12-22' })).toBeNull();
    expect(recordedBefore(undefined, null)).toBeNull();
    expect(issue({ date: '上周三' })?.text).toContain('没认出来');
    expect(issue({ date: '2026-12-30' })?.text).toContain('晚于今天');
  });
  it('新物品：表里写了小类照表里的，没写按名称猜；库管说分不清就空着', () => {
    expect(judge(row({ categoryText: '0202 茶叶及茶包' }))).toMatchObject({ category: { id: 2 }, guessed: false });
    expect(judge(row({ name: '桶装饮用水', categoryText: '' }))).toMatchObject({ category: { id: 1 }, guessed: true });
    expect(judge(row({ name: '桶装饮用水', categoryId: null })).category).toBeNull();
    expect(judge(row({ categoryText: '0203' })).category).toBeNull();
  });
  it('同一样写了几行的都录，标出和第几行是同一样；新物品单位不一样的要改', () => {
    const rows = [
      row({ name: '甲牌矿泉水', spec: '550ml', unit: '瓶', qty: '1,000' }),
      { ...row({ name: '甲牌矿泉水550ML', unit: '瓶', qty: '24' }), no: 2 },
      blankRow(3),
      { ...row({ name: '新来的' }), no: 4 },
      { ...row({ name: '新 来 的', unit: '箱' }), no: 5 },
    ];
    const all = judgeAll(rows, judge, 'in');
    expect(all.map((j) => [j.row.no, j.ready, j.sameAs?.no ?? null])).toEqual([
      [1, true, null],
      [2, true, 1],
      [4, true, null],
      [5, false, 4],
    ]);
    expect(all[3]!.judged.issue?.text).toContain('单位要一样');
    expect(toInput(all[0]!)).toMatchObject({ row: 1, materialId: 1, qtyMilli: 1_000_000, categoryId: null, date: null, priceE4: null });
  });
  it('表格按选的列变成一行行，空行不要', () => {
    const sheet = {
      name: '',
      header: ['品名', '数', '单位'],
      guess: guessColumns(['品名', '数', '单位']),
      rows: [
        { row: 2, cells: ['甲', '3', '个'] },
        { row: 3, cells: ['', '', ''] },
      ],
    };
    expect(sheet.guess.qty).toBeNull();
    expect(rowsFromSheet(sheet, { ...sheet.guess, qty: 1 }, options())).toMatchObject([{ no: 2, name: '甲', qty: '3', unit: '个', code: '' }]);
  });
  it('日期、部门只写在每组第一行的，下面的跟着；只写了编码的出库行按编码对', () => {
    const header = ['日期', '部门', '商品编码', '商品名称', '单位', '实发数量'];
    const sheet = {
      name: '',
      header,
      guess: guessColumns(header, 'out'),
      rows: [
        { row: 2, cells: ['46376', '男宾', '', '甲', '瓶', '1'] },
        { row: 3, cells: ['', '同上', '02010003', '', '瓶', '2'] },
        { row: 4, cells: ['12月21日', '后厨', '', '乙', '瓶', '3'] },
      ],
    };
    expect(rowsFromSheet(sheet, sheet.guess, options({ way: 'out' })).map((r) => [r.date, r.dept, r.deptText, r.name])).toEqual([
      ['2026-12-20', 1, '男宾', '甲'],
      ['2026-12-20', 1, '男宾', '02010003'],
      ['2026-12-21', null, '后厨', '乙'],
    ]);
    expect([matchDepartment('男宾部小仓', depts)?.id, matchDepartment('宾', depts)]).toEqual([1, null]);
    const withCanteen = [...depts, { id: 9, name: '员工食堂', canteen: true }];
    expect(['员工餐', '食堂', '饭堂', '员工食堂小仓', '职工餐'].map((t) => matchDepartment(t, withCanteen)?.id)).toEqual([9, 9, 9, 9, 9]);
    // 只写「厨房」「餐厅」的分不清，不猜；没有食堂的也不乱认
    expect([matchDepartment('厨房', withCanteen), matchDepartment('餐厅', withCanteen), matchDepartment('员工餐', depts)]).toEqual([null, null, null]);
  });
});

describe('出库的每一行', () => {
  const stocked = mats.map((m) => (m.id === 3 ? { ...m, stockMilli: 10_000 } : m.id === 1 ? { ...m, stockMilli: 5000, counterUse: true } : m));
  const matcher = makeMatcher([...stocked, mat(8, '青菜', { inventoryUnit: '斤', stockMilli: 9000 })], cats, context);
  const judge = makeJudge(matcher, options({ way: 'out', departmentId: 2 }));
  const row = (over: Partial<OldRow>, no = 1) => blankRow(no, { name: '绿茶（盒装）', unit: '瓶', qty: '3', ...over });
  it('没写部门的按整张选的；认不出的部门要选；系统里没有的不能新建', () => {
    expect(judge(row({}))).toMatchObject({ issue: null, dept: { id: 2 }, used: false });
    expect(judge(row({ deptText: '后厨' })).issue).toMatchObject({ kind: 'dept', text: expect.stringContaining('后厨') });
    expect(makeJudge(matcher, options({ way: 'out' }))(row({})).issue?.kind).toBe('dept');
    expect(judge(row({ name: '没见过的' })).issue?.kind).toBe('missing');
    expect(judge(row({ name: '没见过的', pick: 3 })).issue).toBeNull();
  });
  it('同一个部门录过的先问，别的部门的不问', () => {
    expect(judge(row({ dept: 1 })).issue?.text).toContain('给男宾部录过 2 瓶');
    expect(judge(row({ dept: 1, date: '2026-12-22' })).issue).toBeNull();
  });
  it('台面日耗品和食材领走就算用掉，能改；台面日耗品改不了', () => {
    expect(judge(row({ name: '青菜', unit: '斤' })).used).toBe(true);
    expect(judge(row({ name: '青菜', unit: '斤', used: false })).used).toBe(false);
    expect(judge(row({ name: '甲牌矿泉水', spec: '550ml', used: false })).used).toBe(true);
    expect(usedOnTake({ name: '毛巾', category: '', counterUse: false }, '0501')).toBe(false);
  });
  it('几行出同一样：总仓按顺序往下减，不够的那行留着，不占后面的数', () => {
    const all = judgeAll([row({ qty: '6' }), row({ qty: '5' }, 2), row({ qty: '4', dept: 1, again: true, note: '急用' }, 3)], judge, 'out');
    expect(all.map((j) => [j.ready, j.judged.issue?.kind ?? null])).toEqual([
      [true, null],
      [false, 'short'],
      [true, null],
    ]);
    expect(all[1]!.judged.issue!.text).toContain('只剩 4 瓶');
    expect(toOutInput(all[2]!)).toEqual({ row: 3, name: '绿茶（盒装）', spec: '', unit: '瓶', qtyMilli: 4000, date: null, again: true, materialId: 3, departmentId: 1, used: false, note: '急用' });
  });
});

describe('表里的公式坏了（店主 2026-12-26「旧货入库、旧货出库的导入也加上这个提示」）', () => {
  const matcher = makeMatcher(mats, cats, context);
  const HEAD = ['日期', '商品名称', '规格型号', '库存单位', '入库数量', '单价', '存放位置'];
  const load = (header: string[], lines: string[][], over: Partial<JudgeOptions> = {}) => {
    const o = options(over);
    const map = guessColumns(header, o.way);
    const rows = rowsFromSheet({ name: '表', header, rows: lines.map((cells, i) => ({ row: i + 2, cells })), guess: map }, map, o);
    const judged = judgeAll(rows, makeJudge(matcher, o), o.way);
    return { judged, sums: sumBroken(judged, header, map) };
  };

  it('名称、规格、单位、数量、日期坏了的要改，写明是哪一列；同样写着 #REF! 的几行不当成同一样', () => {
    const { judged, sums } = load(HEAD, [
      ['', '#REF!', '', '个', '3', '', ''],
      ['', '#REF!', '', '盒', '3', '', ''],
      ['', '甲牌矿泉水', '#N/A', '瓶', '3', '', ''],
      ['', '新来的', '', ' #ref！', '#VALUE!', '', ''],
      ['', '新来的', '', '个', '2', '', ''],
      ['#REF!', '另一样', '', '个', '2', '', ''],
      ['', '又一样', '', '个', '2', '', ''],
    ]);
    expect(judged.map((j) => j.judged.issue?.kind)).toEqual(['formula', 'formula', 'formula', 'formula', undefined, 'formula', 'formula']);
    expect(judged[0]!.judged.issue!.text).toBe('名称的公式坏了，表里是 #REF!：改成对的内容');
    expect(judged[2]!.judged).toMatchObject({ near: [], material: null, issue: { text: '规格的公式坏了，表里是 #N/A：改成对的内容' } });
    expect(judged[3]!.judged.issue!.text).toBe('单位、数量的公式坏了，表里是 #REF!、#VALUE!：改成对的内容');
    expect(judged.map((j) => j.sameAs?.no ?? 0)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    // 日期空着的跟上面那行：上面那行坏了，跟着的也不知道是哪天
    expect(sums).toEqual([
      { col: 'name', column: '商品名称', error: '#REF!', blocks: true, rows: 2 },
      { col: 'spec', column: '规格型号', error: '#N/A', blocks: true, rows: 1 },
      { col: 'unit', column: '库存单位', error: '#REF!', blocks: true, rows: 1 },
      { col: 'qty', column: '入库数量', error: '#VALUE!', blocks: true, rows: 1 },
      { col: 'date', column: '日期', error: '#REF!', blocks: true, rows: 2 },
    ]);
  });

  it('单价、存放位置、备注坏了当没填，不挡这一行，也不把 #REF! 带进去；只有公式没填东西的行不要', () => {
    const { judged, sums } = load(HEAD, [
      ['', '新来的', '', '个', '3', '#REF!', '#N/A'],
      ['', '', '#N/A', '#N/A', '#N/A', '#REF!', ''],
    ]);
    expect(judged).toHaveLength(1);
    expect(judged[0]).toMatchObject({ ready: true, judged: { issue: null, priceE4: null } });
    expect(toInput(judged[0]!)).toMatchObject({ name: '新来的', location: '', priceE4: null });
    expect(sums.map((x) => [x.column, x.blocks])).toEqual([
      ['单价', false],
      ['存放位置', false],
    ]);
    const water = makeMatcher([mat(9, '出库的水', { stockMilli: 9000 })], cats, context);
    const o = options({ way: 'out', departmentId: 1 });
    const row = blankRow(1, { name: '出库的水', unit: '瓶', qty: '2', note: '#REF!' });
    expect(toOutInput(judgeAll([row], makeJudge(water, o), 'out')[0]!)).toMatchObject({ materialId: 9, departmentId: 1, note: '' });
  });

  it('出库：部门坏了要选，选了就好；编码坏了又没写名称的，说名称没填', () => {
    const head = ['商品编码', '商品名称', '单位', '实发数量', '领用部门'];
    const { judged, sums } = load(
      head,
      [
        ['', '绿茶（盒装）', '瓶', '1', '#REF!'],
        ['#REF!', '', '瓶', '1', '男宾'],
      ],
      { way: 'out', departmentId: 2 },
    );
    expect(judged[0]!.judged).toMatchObject({ dept: null, issue: { kind: 'formula', text: '部门的公式坏了，表里是 #REF!：改成对的内容' } });
    expect(judged[1]!.judged.issue).toEqual({ kind: 'name', text: '名称没填' });
    expect(sums.map((x) => x.column)).toEqual(['领用部门', '商品编码']);
    const picked = judgeAll([{ ...judged[0]!.row, dept: 1 }], makeJudge(matcher, options({ way: 'out' })), 'out')[0]!;
    expect(picked.judged).toMatchObject({ dept: { id: 1 }, broken: [] });
  });
});

// 旧货入库：表格的列怎么认、名称怎么对上系统里的物品、页面上每一行说什么（docs/OLD_STOCK.md 第 2 节）。不连数据库。
// 拦的是：把「小类编码」当成小类、「默认仓库」当成库存；同名不同规格的当成同一样；写箱的当成瓶加进去；同一样写两行录两次。
import { describe, expect, it } from 'vitest';
import type { Material } from '../src/shared/inventory';
import type { MaterialCategory } from '../src/shared/material-categories';
import { buildMatchIndex, guessColumns, isTotalRow, looksLikeHeader, matchCategory, matchOldStock, sameUnit, type OldStockContext } from '../src/shared/old-stock';
import { blankRow, judgeAll, makeJudge, mergedQty, rowsFromSheet, toInput, type OldRow } from '../src/client/features/inventory/old-stock/rows';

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
const context: OldStockContext = { on: true, recorded: [{ materialId: 3, qtyMilli: 5000, lastOn: '2026-12-26' }], aliases: [{ key: '老名称茶', materialId: 3 }] };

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
    expect(guessColumns(header)).toEqual({ code: 0, name: 1, spec: 2, category: 4, unit: 6, qty: 15, location: null });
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
    expect(looksLikeHeader(['说明：蓝色的填', ''])).toBe(false);
    expect(looksLikeHeader(['品名', '单位'])).toBe(true);
    expect([isTotalRow('合 计：'), isTotalRow('合计器')]).toEqual([true, false]);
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
  const judge = makeJudge(mats, cats, context);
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
    expect(judge(row({ name: '甲牌矿泉水', spec: '550ml', unit: '桶' })).convert).toBeNull();
    expect(issue({ name: '甲牌矿泉水', spec: '550ml', unit: '瓶', qty: '1.5' })?.kind).toBe('qty');
  });
  it('以前录过的先问；说是另一批就能入', () => {
    expect(issue({ name: '绿茶（盒装）', unit: '瓶' })?.text).toContain('之前录过 5 瓶');
    expect(issue({ name: '绿茶（盒装）', unit: '瓶', again: true })).toBeNull();
  });
  it('新物品：表里写了小类照表里的，没写按名称猜；库管说分不清就空着', () => {
    expect(judge(row({ categoryText: '0202 茶叶及茶包' }))).toMatchObject({ category: { id: 2 }, guessed: false });
    expect(judge(row({ name: '桶装饮用水', categoryText: '' }))).toMatchObject({ category: { id: 1 }, guessed: true });
    expect(judge(row({ name: '桶装饮用水', categoryId: null })).category).toBeNull();
    expect(judge(row({ categoryText: '0203' })).category).toBeNull();
  });
  it('同一样写了两行：第二行不给入，数量能加到上面', () => {
    const rows = [
      row({ name: '甲牌矿泉水', spec: '550ml', unit: '瓶', qty: '1,000' }),
      { ...row({ name: '甲牌矿泉水550ML', unit: '瓶', qty: '24' }), no: 2 },
      blankRow(3),
      { ...row({ name: '新来的' }), no: 4 },
      { ...row({ name: '新 来 的', unit: '箱' }), no: 5 },
    ];
    const all = judgeAll(rows, judge);
    expect(all.map((j) => [j.row.no, j.ready, j.dupOf?.no ?? null])).toEqual([
      [1, true, null],
      [2, false, 1],
      [4, true, null],
      [5, false, 4],
    ]);
    expect(mergedQty(rows[0]!, rows[1]!)).toBe('1,024');
    expect(mergedQty(rows[3]!, rows[4]!)).toBeNull();
    expect(toInput(all[0]!)).toMatchObject({ row: 1, materialId: 1, qtyMilli: 1_000_000, categoryId: null });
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
    expect(rowsFromSheet(sheet, { ...sheet.guess, qty: 1 })).toMatchObject([{ no: 2, name: '甲', qty: '3', unit: '个', code: '' }]);
  });
});

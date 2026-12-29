// 新建一样 SKU 要填齐什么（src/shared/material-rules.ts，店主 2026-12-26，docs/ERP_V11.md 第 4.4 节），不要数据库。
// 拦的是：缺了必填的不报；一次只报一样，改完又报下一样；单位一样的换算写错了看不出来。
import { describe, expect, it } from 'vitest';
import { formulaError, formulaErrorWhy } from '../src/shared/formula-errors';
import { skuProblems, unitProblems } from '../src/shared/material-rules';
import { materialReview } from '../src/client/features/inventory/materialReview';
import { SameItemIndex } from '../src/shared/material-similar';
import { resolveDuplicateRows } from '../src/server/modules/inventory/material-import-sku';
import type { ImportLine } from '../src/server/spreadsheets/inventory/material-import-format';

describe('规则（纯函数）', () => {
  const ok = {
    name: '拖把',
    specification: '通用',
    inventoryUnit: '把',
    purchaseUnit: '箱',
    purchaseFactorMilli: 12_000,
    issueUnit: '把',
    issueFactorMilli: 1000,
    expiryTracked: false,
    shelfLifeDays: null,
  };
  it('主档复核逐项列出缺漏、同名异倍率、效期和精度，选填项不影响结果', () => {
    const base = { ...ok, code: '11000101', categoryId: 1, decimals: 0 };
    expect(materialReview(base)).toEqual([]);
    expect(materialReview({ ...base, categoryId: null, issueUnit: '', specification: '', issueFactorMilli: undefined }).join('、')).toMatch(/建档小类.*规格型号.*领用单位/);
    expect(materialReview({ ...base, issueUnit: '箱', issueFactorMilli: 11000, expiryTracked: true }).join('、')).toMatch(/换算要相等.*保质期/);
    expect(materialReview({ ...base, issueUnit: '包', issueFactorMilli: 1500, purchaseFactorMilli: 12500 }).join('、')).toMatch(/采购换算.*领用换算/);
    expect(materialReview({ ...base, issueUnit: '包', issueFactorMilli: 1500, purchaseFactorMilli: 12500, decimals: 1 })).toEqual([]);
  });
  it('填齐了没有问题；缺的一次说全', () => {
    expect(skuProblems(ok)).toEqual([]);
    const all = skuProblems({ ...ok, name: ' ', specification: '', inventoryUnit: '', purchaseUnit: '', issueUnit: '', purchaseFactorMilli: null, issueFactorMilli: 0 }).join('；');
    for (const w of ['商品名称', '规格型号', '库存单位、采购单位、领用单位', '采购换算', '领用换算']) expect(all).toContain(w);
  });
  it('单位一样的换算要对得上；效期「是」要天数、「否」不能有天数', () => {
    expect(unitProblems({ ...ok, purchaseUnit: '把' })).toEqual(['采购单位和库存单位一样，采购换算要填 1']);
    expect(unitProblems({ ...ok, issueFactorMilli: 2000 })).toEqual(['领用单位和库存单位一样，领用换算要填 1']);
    expect(unitProblems({ ...ok, issueUnit: '箱', issueFactorMilli: 10_000 })).toEqual(['领用单位和采购单位一样，两个换算要相等']);
    expect(unitProblems({ ...ok, issueUnit: '箱', issueFactorMilli: 12_000 })).toEqual([]);
    expect(skuProblems({ ...ok, expiryTracked: true })).toEqual(['管效期的要填保质期天数']);
    expect(skuProblems({ ...ok, shelfLifeDays: 30 })).toEqual(['不管效期的不用填保质期天数']);
  });
  it('「通用」和没写规格一样看', () => {
    const index = new SameItemIndex<string>();
    index.add('拖把', '', 'A');
    index.add('拖把', '大号', 'B');
    expect(index.find('拖把', '通用')).toEqual(['A', 'B']);
  });
});

describe('公式坏了的格子', () => {
  it('整格是 #REF! 这类字样才算；全角、小写、两头有空格的也认', () => {
    expect(['#REF!', ' #n/a ', '＃ＤＩＶ／０！', '#NAME?'].map(formulaError)).toEqual(['#REF!', '#N/A', '#DIV/0!', '#NAME?']);
    expect(['', null, undefined, '#1 拖把', '见 #REF!', '#', 'constructor'].map(formulaError)).toEqual([null, null, null, null, null, null, null]);
    expect(formulaErrorWhy('#REF!')).toContain('被删掉');
  });
});

describe('表内重复项分组与保留行（纯函数）', () => {
  const makeLine = (row: number, name: string, over: { spec?: string; brand?: string; price?: number | null; problems?: string[] } = {}): ImportLine => ({
    row,
    code: '',
    oldCode: '',
    name,
    problems: over.problems ?? [],
    warnings: [],
    quoteCell: null,
    pendingCode: false,
    numberIn: { id: 1, code: '0101', name: '蔬菜' },
    patch: {
      category: null,
      specification: over.spec ?? '通用',
      inventoryUnit: '斤',
      decimals: 2,
      purchaseUnit: '斤',
      purchaseFactorMilli: 1000,
      refPriceCents: over.price ?? null,
      defaultSupplierId: null,
      lowStockMilli: null,
      expiryTracked: null,
      shelfLifeDays: null,
      location: null,
      barcode: null,
      note: null,
      brand: over.brand ?? null,
      issueUnit: '斤',
      issueFactorMilli: 1000,
      categoryId: 1,
      manageMode: undefined,
      active: true,
    },
  });

  it('按名称、规格、品牌归组：默认留首行、可切换保留行、隐藏无权单价，前一行出错不误拦后续行', () => {
    const a1 = makeLine(80, '鲜虫草花', { price: 1000 });
    const a2 = makeLine(294, '鲜虫草花 ', { price: 1200 });
    const diffBrand = makeLine(295, '鲜虫草花', { brand: '有机牌', price: 2000 });
    const badFirst = makeLine(90, '白萝卜', { problems: ['没填库存单位'] });
    const okSecond = makeLine(408, '白萝卜', { price: 300 });
    const meta = { category: () => '0101 蔬菜', hasPictures: (r: number) => r === 294, showPrices: true };

    const d1 = resolveDuplicateRows([a1, a2, diffBrand, badFirst, okSecond], [], meta);
    expect(d1.groups).toHaveLength(1);
    expect(d1.groups[0]).toMatchObject({
      firstRow: 80,
      keepRow: 80,
      rows: [
        { row: 80, refPriceCents: 1000, hasPictures: false },
        { row: 294, refPriceCents: 1200, hasPictures: true },
      ],
    });
    expect([...d1.dropped.entries()]).toEqual([[a2, 80]]);
    expect(d1.stale).toEqual([]);

    const d2 = resolveDuplicateRows([a1, a2, diffBrand, badFirst, okSecond], [{ firstRow: 80, keepRow: 294 }], { ...meta, showPrices: false });
    expect(d2.groups[0]).toMatchObject({
      keepRow: 294,
      rows: [
        { row: 80, refPriceCents: null },
        { row: 294, refPriceCents: null },
      ],
    });
    expect([...d2.dropped.entries()]).toEqual([[a1, 294]]);

    const d3 = resolveDuplicateRows(
      [a1, a2],
      [
        { firstRow: 80, keepRow: 999 },
        { firstRow: 77, keepRow: 77 },
      ],
      meta,
    );
    expect(d3.stale).toEqual([80, 77]);
  });
});

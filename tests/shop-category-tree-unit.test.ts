// 采购商城（/erp/shop）大类 / 小类分类树与检索纯逻辑用例（店主 2026-12-29：按大类小类逐级查找，左侧分类树可收起）。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { splitCategory, toPickBrief, type PickGroup } from '../src/shared/pick-groups';
import type { ShopItem } from '../src/shared/shop';
import { buildShopIndex, filterCategoryTree, filterShopCatalog, parseLegacyCategory } from '../src/client/features/shop/shopCatalogFilter';

const TABLE: PickGroup[] = [
  { major: '客用消耗品', minor: '一次性浴用及穿戴品' },
  { major: '客用消耗品', minor: '卫生纸品' },
  { major: '办公营销物资', minor: '办公文具' },
  { major: '办公营销物资', minor: '业务单据及印刷品' },
];

function makeItem(id: number, name: string, category: string, opts: { code?: string; spec?: string; purchasable?: number; formerCodes?: string[] } = {}): ShopItem {
  return {
    material: {
      id,
      code: opts.code ?? `M${String(id).padStart(4, '0')}`,
      formerCodes: opts.formerCodes,
      name,
      category,
      specification: opts.spec ?? '通用',
      unit: '件',
      note: '',
      imageIds: [],
    },
    offers: [],
    fromGrossCents: opts.purchasable ? 1200 : null,
    purchasable: opts.purchasable ?? 0,
  };
}

const ITEMS: ShopItem[] = [
  makeItem(1, '深汕9209付款申请书', '办公营销物资/业务单据及印刷品', { code: '11030001', spec: '240*120mm' }),
  makeItem(2, '得力0.5mm中性笔', '办公营销物资/办公文具', { code: '11010002', purchasable: 2 }),
  makeItem(3, '一次性加厚防滑拖鞋', '客用消耗品/一次性浴用及穿戴品', { code: '04060001', purchasable: 3, formerCodes: ['OLD-TX'] }),
  makeItem(4, '三层抽取式面巾纸', '客用消耗品/卫生纸品', { code: '04070001', purchasable: 1 }),
  makeItem(5, '旧无斜杠杂项', '零星杂项', { code: 'M9001' }),
  makeItem(6, '未归类备品', '', { code: 'M9002' }),
];

const BRIEF = toPickBrief(
  TABLE,
  ITEMS.map((i) => ({
    id: i.material.id,
    groups: [splitCategory(i.material.category)],
    keys: i.material.id === 3 ? '6900001234567 OLD-TX' : '',
  })),
);

test('采购商城分类树：按大类小类分级排序与逐级筛选', async ({ step }) => {
  const index = buildShopIndex(ITEMS, BRIEF);

  await step('大类顺序跟随分类表，没细分小类的不生成冗余小类层，未分类排在最后', () => {
    const res = filterShopCatalog(index, { scope: null, kw: '', onlyQuoted: false });
    expect(res.allCount).toBe(6);
    expect(res.majors.map((m) => [m.label, m.count, m.minors.map((x) => `${x.label}:${x.count}`)])).toEqual([
      ['客用消耗品', 2, ['一次性浴用及穿戴品:1', '卫生纸品:1']],
      ['办公营销物资', 2, ['办公文具:1', '业务单据及印刷品:1']],
      ['零星杂项', 1, []],
      ['未分类', 1, []],
    ]);
  });

  await step('按大类筛选返回整个大类，按小类筛选精确收窄，切换门店若原分类消失自动回退', () => {
    const majorOnly = filterShopCatalog(index, { scope: { major: '办公营销物资' }, kw: '', onlyQuoted: false });
    expect(majorOnly.entries.map((e) => e.item.material.id)).toEqual([1, 2]);
    expect(majorOnly.elsewhereCount).toBe(4);

    const minorOnly = filterShopCatalog(index, { scope: { major: '办公营销物资', minor: '办公文具' }, kw: '', onlyQuoted: false });
    expect(minorOnly.entries.map((e) => e.item.material.id)).toEqual([2]);

    const gone = filterShopCatalog(index, { scope: { major: '不存在的大类' }, kw: '', onlyQuoted: false });
    expect(gone.effectiveScope).toBeNull();
    expect(gone.entries).toHaveLength(6);
  });

  await step('未取到统一分类缓存时，按物料自身文字分类兜底分组', () => {
    const fallback = buildShopIndex(ITEMS);
    const res = filterShopCatalog(fallback, { scope: { major: '客用消耗品' }, kw: '', onlyQuoted: false });
    expect(res.entries.map((e) => e.item.material.id)).toEqual([3, 4]);
  });
});

test('采购商城分类树：拼音首字母、条码、仅看可下单与跨分类提示', async ({ step }) => {
  const index = buildShopIndex(ITEMS, BRIEF);

  await step('支持名称、编码、旧编码、条码与拼音首字母组合搜索', () => {
    expect(filterShopCatalog(index, { scope: null, kw: 'tx', onlyQuoted: false }).entries.map((e) => e.item.material.id)).toEqual([3]);
    expect(filterShopCatalog(index, { scope: null, kw: '6900001234567', onlyQuoted: false }).entries.map((e) => e.item.material.id)).toEqual([3]);
    expect(filterShopCatalog(index, { scope: null, kw: 'old-tx', onlyQuoted: false }).entries.map((e) => e.item.material.id)).toEqual([3]);
    expect(filterShopCatalog(index, { scope: null, kw: '付款 240', onlyQuoted: false }).entries.map((e) => e.item.material.id)).toEqual([1]);
  });

  await step('仅看可下单同步重算各大类与小类计数', () => {
    const res = filterShopCatalog(index, { scope: null, kw: '', onlyQuoted: true });
    expect(res.allCount).toBe(3);
    expect(res.entries.map((e) => e.item.material.id)).toEqual([2, 3, 4]);
    const office = res.majors.find((m) => m.major === '办公营销物资');
    expect(office?.count).toBe(1);
    expect(office?.minors.find((x) => x.minor === '业务单据及印刷品')?.count).toBe(0);
    expect(office?.minors.find((x) => x.minor === '办公文具')?.count).toBe(1);
  });

  await step('限定在办公营销物资里搜拖鞋时，能提示其他分类还有匹配项', () => {
    const res = filterShopCatalog(index, { scope: { major: '办公营销物资' }, kw: '拖鞋', onlyQuoted: false });
    expect(res.entries).toHaveLength(0);
    expect(res.elsewhereCount).toBe(1);
  });

  await step('分类树快速过滤支持中文与拼音首字母，并兼容旧版扁平分类缓存恢复', () => {
    const { majors } = filterShopCatalog(index, { scope: null, kw: '', onlyQuoted: false });
    const byPy = filterCategoryTree(majors, 'bgwj');
    expect(byPy).toHaveLength(1);
    expect(byPy[0]!.node.major).toBe('办公营销物资');
    expect(byPy[0]!.minors.map((x) => x.minor)).toEqual(['办公文具']);

    const byMajor = filterCategoryTree(majors, '客用');
    expect(byMajor).toHaveLength(1);
    expect(byMajor[0]!.minors).toHaveLength(2);

    expect(parseLegacyCategory('办公营销物资/办公文具')).toEqual({ major: '办公营销物资', minor: '办公文具' });
    expect(parseLegacyCategory('未分类')).toEqual({ major: '' });
    expect(parseLegacyCategory(null)).toBeNull();
  });
});

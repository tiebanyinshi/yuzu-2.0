// 新建一样 SKU 要填齐什么（src/shared/material-rules.ts，店主 2026-12-26，docs/ERP_V11.md 第 4.4 节），不要数据库。
// 拦的是：缺了必填的不报；一次只报一样，改完又报下一样；单位一样的换算写错了看不出来。
import { describe, expect, it } from 'vitest';
import { skuProblems, unitProblems } from '../src/shared/material-rules';
import { SameItemIndex } from '../src/shared/material-similar';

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

// 2026-12-04 收银需求 04：团队套餐里的按摩项目按价格档位区分并固定（套餐编辑按分类、价位分档；整个分类挂主而分类里有几个价位的提醒）
import { describe, expect, it } from 'vitest';
import { mixedPriceCategories, priceTiers } from '../src/shared/group-reception';

const items = [
  { id: 1, name: '专业推拿', category: '按摩', price: 29800 },
  { id: 2, name: '普通推拿', category: '按摩', price: 19800 },
  { id: 3, name: '肩颈放松', category: '按摩', price: 19800 },
  { id: 4, name: '搓澡', category: '洗浴', price: 3800 },
];

describe('按价位分档', () => {
  it('同一分类同一单价是一档，分类内按价格从低到高', () => {
    const t = priceTiers(items);
    expect(t.map((x) => [x.category, x.price, x.items.map((i) => i.id)])).toEqual([
      ['按摩', 19800, [2, 3]],
      ['按摩', 29800, [1]],
      ['洗浴', 3800, [4]],
    ]);
  });
  it('选了整个分类挂主、分类里有几个价位的才提醒', () => {
    expect(mixedPriceCategories(items, ['按摩', '洗浴'])).toEqual([{ category: '按摩', prices: [19800, 29800] }]);
    expect(mixedPriceCategories(items, ['洗浴'])).toEqual([]);
  });
});

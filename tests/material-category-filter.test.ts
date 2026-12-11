// SKU 维护「物品资料」的分类下拉（店主 2026-12-11，ES30）：选项怎么分组、怎么筛、选的分类没了怎么办
import { describe, expect, it } from 'vitest';
import { categoryGroups, inCategory, validPick } from '../src/client/features/inventory/materialCategories';

const rows = (...cats: string[]) => cats.map((category) => ({ category }));

describe('物品资料的分类下拉', () => {
  it('同一个大类下有几种子类的收成一组，组里先是「全部」；只有一种的直接列；未分类排最后', () => {
    const groups = categoryGroups(rows('食品类/蔬菜', '食品类/蔬菜', '食品类/肉类', '客用品', '', '酒水类/啤酒', '  '));
    expect(groups).toEqual([
      { major: null, options: [{ value: 'cat:酒水类/啤酒', label: '酒水类/啤酒', count: 1 }] },
      { major: null, options: [{ value: 'cat:客用品', label: '客用品', count: 1 }] },
      {
        major: '食品类',
        options: [
          { value: 'major:食品类', label: '全部食品类', count: 3 },
          { value: 'cat:食品类/肉类', label: '肉类', count: 1 },
          { value: 'cat:食品类/蔬菜', label: '蔬菜', count: 2 },
        ],
      },
      { major: null, options: [{ value: 'cat:', label: '未分类', count: 2 }] },
    ]);
  });

  it('大类本身也写成了分类的，归进这一组、写「没分子类」', () => {
    const [g] = categoryGroups(rows('食品类', '食品类/蔬菜'));
    expect(g!.major).toBe('食品类');
    expect(g!.options.map((o) => o.label)).toEqual(['全部食品类', '食品类（没分子类）', '蔬菜']);
  });

  it('选一个分类只看这一种；选大类看这个大类下的全部；不选看全部', () => {
    expect(inCategory('食品类/蔬菜', 'cat:食品类/蔬菜')).toBe(true);
    expect(inCategory('食品类/肉类', 'cat:食品类/蔬菜')).toBe(false);
    expect(inCategory('食品类/肉类', 'major:食品类')).toBe(true);
    expect(inCategory('食品类', 'major:食品类')).toBe(true);
    // 前缀相同、不是这个大类的不算
    expect(inCategory('食品类别/其他', 'major:食品类')).toBe(false);
    expect(inCategory('', 'cat:')).toBe(true);
    expect(inCategory(' ', 'cat:')).toBe(true);
    expect(inCategory('客用品', 'cat:')).toBe(false);
    expect(inCategory('客用品', '')).toBe(true);
  });

  it('选的分类已经不在选项里（改了分类）回到全部，免得下拉写着全部、表里还筛着', () => {
    const groups = categoryGroups(rows('食品类/蔬菜', '客用品'));
    expect(validPick(groups, 'cat:客用品')).toBe('cat:客用品');
    expect(validPick(groups, 'cat:食品类/肉类')).toBe('');
    // 只剩一种子类时大类不分组，原来选的「全部食品类」也回到全部
    expect(validPick(groups, 'major:食品类')).toBe('');
    expect(validPick(groups, '')).toBe('');
  });
});

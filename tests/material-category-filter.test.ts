// 物料分类的下拉（店主 2026-12-11，ES31「物品资料」下拉选分类；ES34「库存」改成一级一级选）：树怎么搭、怎么筛、选的分类没了怎么办
import { describe, expect, it } from 'vitest';
import { categoryTree, inCategory, pickLabel, trailOf, validPick } from '../src/client/features/inventory/materialCategories';

const rows = (...cats: string[]) => cats.map((category) => ({ category }));
const shape = (nodes: ReturnType<typeof categoryTree>): unknown[] => nodes.map((n) => (n.children.length ? [n.value, n.count, shape(n.children)] : [n.value, n.count]));

describe('物料分类的树', () => {
  it('按「/」一级一级拆：大类下面是子类，每一级按名称排；没有子类的直接是一项；未分类排最后', () => {
    const tree = categoryTree(rows('食品类/蔬菜', '食品类/蔬菜', '食品类/肉类', '客用品', '', '酒水类/啤酒', '  '));
    expect(shape(tree)).toEqual([
      ['major:酒水类', 1, [['cat:酒水类/啤酒', 1]]],
      ['cat:客用品', 1],
      [
        'major:食品类',
        3,
        [
          ['cat:食品类/肉类', 1],
          ['cat:食品类/蔬菜', 2],
        ],
      ],
      ['cat:', 2],
    ]);
    expect(tree.at(-1)!.label).toBe('未分类');
    expect(tree[2]!.children.map((c) => c.label)).toEqual(['肉类', '蔬菜']);
  });

  it('大类本身也写成了分类的，在这一级下面另列「没分子类」；三级的照样一级一级', () => {
    const [food] = categoryTree(rows('食品类', '食品类/蔬菜'));
    expect(food!.value).toBe('major:食品类');
    expect(food!.children.map((c) => [c.value, c.label])).toEqual([
      ['cat:食品类', '食品类（没分子类）'],
      ['cat:食品类/蔬菜', '蔬菜'],
    ]);
    const [a] = categoryTree(rows('物料类/清洁/拖把', '物料类/清洁/抹布', '物料类/办公'));
    expect(shape([a!])).toEqual([
      [
        'major:物料类',
        3,
        [
          ['cat:物料类/办公', 1],
          [
            'major:物料类/清洁',
            2,
            [
              ['cat:物料类/清洁/抹布', 1],
              ['cat:物料类/清洁/拖把', 1],
            ],
          ],
        ],
      ],
    ]);
  });

  it('拆不成一级一级的（前后有空的一截）整段当一项', () => {
    expect(shape(categoryTree(rows('食品类/', '/蔬菜')))).toEqual([
      ['cat:/蔬菜', 1],
      ['cat:食品类/', 1],
    ]);
  });

  it('选一个分类只看这一种；选大类看这一支下的全部；不选看全部', () => {
    expect(inCategory('食品类/蔬菜', 'cat:食品类/蔬菜')).toBe(true);
    expect(inCategory('食品类/肉类', 'cat:食品类/蔬菜')).toBe(false);
    expect(inCategory('食品类/肉类', 'major:食品类')).toBe(true);
    expect(inCategory('食品类', 'major:食品类')).toBe(true);
    expect(inCategory('物料类/清洁/拖把', 'major:物料类/清洁')).toBe(true);
    // 前缀相同、不是这个大类的不算
    expect(inCategory('食品类别/其他', 'major:食品类')).toBe(false);
    expect(inCategory('', 'cat:')).toBe(true);
    expect(inCategory(' ', 'cat:')).toBe(true);
    expect(inCategory('客用品', 'cat:')).toBe(false);
    expect(inCategory('客用品', '')).toBe(true);
  });

  it('选的分类已经不在树里（改了分类）回到全部；按钮上写全部分类 / 全部大类 / 完整的分类', () => {
    const tree = categoryTree(rows('食品类/蔬菜', '食品类/肉类', '客用品'));
    expect(validPick(tree, 'cat:客用品')).toBe('cat:客用品');
    expect(validPick(tree, 'major:食品类')).toBe('major:食品类');
    expect(validPick(tree, 'cat:食品类/水产')).toBe('');
    expect(validPick(tree, 'major:酒水类')).toBe('');
    expect(validPick(tree, '')).toBe('');
    expect(pickLabel(tree, '')).toBe('全部分类');
    expect(pickLabel(tree, 'major:食品类')).toBe('全部食品类');
    expect(pickLabel(tree, 'cat:食品类/蔬菜')).toBe('食品类/蔬菜');
    expect(trailOf(tree, 'cat:食品类/蔬菜').map((n) => n.label)).toEqual(['食品类', '蔬菜']);
  });
});

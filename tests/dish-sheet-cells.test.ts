// 菜品 SKU 表的纯计算（店主 2026-12-14 SM1–SM27，docs/DISH_SKU_MATRIX.md 第 2、3 节）：勾选格、售价格怎么认，点单分类名单怎么跟表走。
// 拦的缺陷：表里写「✓」「是」认不成勾、售价写成「-1」「1.234」被当成别的数记进去；原样传回去时没菜的分类被挤到后面、名单先后被改乱；
// 编辑框分类的提示列出没有在售的菜用的分类；停售的菜分类去掉以后被归到第一个分类（2026-12-19，第 4.2 节）。
import { describe, expect, it } from 'vitest';
import { dishSlotOf, groupsInUse, type DiningOutletDef } from '../src/shared/dining';
import { isBlankCell, isCheckedCell, mergeGroups, parseSheetPriceCell, priceCellText } from '../src/shared/dish-sheet';

describe('勾选格', () => {
  it('√ ✓ 1 是 x 都算勾；空格、0、否不算', () => {
    for (const v of ['√', '✓', '✔', '1', '是', 'x', 'X', '×', ' √ ']) expect(isCheckedCell(v), v).toBe(true);
    for (const v of ['', ' ', '0', '否']) expect(isCheckedCell(v), v).toBe(false);
    expect(isBlankCell('  ')).toBe(true);
  });
});

describe('售价格（元 → 分）', () => {
  it('整数分，不走浮点；空着是 null，写错是 NaN', () => {
    expect(parseSheetPriceCell('48')).toBe(4800);
    expect(parseSheetPriceCell('12.5')).toBe(1250);
    expect(parseSheetPriceCell('0.01')).toBe(1);
    expect(parseSheetPriceCell('19.99')).toBe(1999);
    expect(parseSheetPriceCell('12.5元')).toBe(1250); // 带「元」「¥」照认
    expect(parseSheetPriceCell('¥1,200')).toBe(120000);
    expect(parseSheetPriceCell('')).toBeNull();
    for (const v of ['-1', '1.234', 'abc', '12.5.0']) expect(Number.isNaN(parseSheetPriceCell(v)), v).toBe(true);
    expect(priceCellText(4800)).toBe('48');
    expect(priceCellText(1250)).toBe('12.5');
    expect(priceCellText(1000)).toBe('10');
    expect(priceCellText(null)).toBe('');
  });
});

describe('点单分类名单跟表走', () => {
  it('先后一致只插新分类、不删没菜的；先后不一致表里的在前', () => {
    expect(mergeGroups(['餐饮', '凉菜', '汤'], ['餐饮', '汤'])).toEqual(['餐饮', '凉菜', '汤']);
    expect(mergeGroups(['餐饮', '凉菜', '汤'], ['餐饮', '面食', '汤'])).toEqual(['餐饮', '面食', '凉菜', '汤']);
    expect(mergeGroups(['餐饮', '汤'], ['面食', '餐饮'])).toEqual(['面食', '餐饮', '汤']);
    expect(mergeGroups(['餐饮', '凉菜', '汤'], ['汤', '餐饮'])).toEqual(['汤', '餐饮', '凉菜']);
    expect(mergeGroups(['餐饮'], [])).toEqual(['餐饮']);
  });
});

describe('没有在售的菜用的分类自动消失（第 4.2 节）', () => {
  const outlets: DiningOutletDef[] = [
    { key: 'restaurant', label: '餐厅', groups: ['面食', '早餐蛋'] },
    { key: 'water', label: '水吧', groups: ['手作饮料'] },
    { key: 'fruit', label: '果吧', groups: [] },
  ];
  it('编辑框的提示只列在售的菜用的，加上这道菜原来的', () => {
    const dishes = [
      { outlet: 'restaurant' as const, group: '面食', active: true },
      { outlet: 'restaurant' as const, group: '早餐蛋', active: false },
      { outlet: 'restaurant' as const, group: '包房套餐', active: true, deleted: true },
      { outlet: 'water' as const, group: '早餐蛋', active: true },
    ];
    expect(groupsInUse(['面食', '早餐蛋', '包房套餐'], dishes, 'restaurant')).toEqual(['面食']);
    expect(groupsInUse(['面食', '早餐蛋', '包房套餐'], dishes, 'restaurant', ['早餐蛋'])).toEqual(['面食', '早餐蛋']);
  });
  it('停售的菜存的分类不在名单里：照存的；在售的照旧归到第一个（点单不变）', () => {
    const base = { outlet: 'restaurant', group: '早餐肠粉', category: '餐饮', stationName: '中厨' };
    expect(dishSlotOf({ ...base, active: false }, outlets)).toEqual({ outlet: 'restaurant', group: '早餐肠粉', assigned: true });
    expect(dishSlotOf({ ...base, active: true }, outlets)).toEqual({ outlet: 'restaurant', group: '面食', assigned: true });
    // 名单里有的、没设过的（按默认归）、果吧：和 diningSlotOf 一样
    expect(dishSlotOf({ ...base, group: '早餐蛋', active: false }, outlets).group).toBe('早餐蛋');
    expect(dishSlotOf({ outlet: null, group: '', category: '餐饮', stationName: '中厨', active: false }, outlets)).toEqual({ outlet: 'restaurant', group: '面食', assigned: false });
    expect(dishSlotOf({ outlet: 'fruit', group: '', category: '果吧', active: false }, outlets)).toEqual({ outlet: 'fruit', group: '', assigned: true });
  });
});

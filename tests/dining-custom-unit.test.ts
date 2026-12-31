// 点单页 F6 临时项目：敲的「名称 价格」怎么认（src/shared/dining-custom.ts），临时项目算哪一处（customItemOutlet）。不用数据库。
import { describe, expect, it } from 'vitest';
import { customItemOutlet } from '../src/shared/dining';
import { MAX_CUSTOM_DISH_NAME, parseCustomDish } from '../src/shared/dining-custom';

describe('敲「名称 价格」', () => {
  it.each([
    ['加一份米饭 3', '加一份米饭', 300, 1],
    ['  加一份米饭   3.5  ', '加一份米饭', 350, 1],
    ['清蒸 石斑鱼 188', '清蒸 石斑鱼', 18800, 1],
    ['打包盒 ¥2', '打包盒', 200, 1],
    ['打包盒 2元', '打包盒', 200, 1],
    // 全角的数字、空格、小数点（中文输入法）
    ['打包盒　２．５', '打包盒', 250, 1],
    ['打包盒 2 x3', '打包盒', 200, 3],
    ['打包盒 2x3', '打包盒', 200, 3],
    ['打包盒 2 ×3份', '打包盒', 200, 3],
    ['打包盒 2 *12', '打包盒', 200, 12],
    // 名称里带数字的照样认
    ['7寸蛋糕 128', '7寸蛋糕', 12800, 1],
    ['大份 A5 牛肉 999', '大份 A5 牛肉', 99900, 1],
  ])('「%s」', (text, name, price, quantity) => {
    expect(parseCustomDish(text)).toEqual({ name, price, quantity });
  });

  it.each([
    ['', '先写名称'],
    ['加一份米饭', '先写名称'],
    ['米饭3', '先写名称'],
    ['3', '先写名称'],
    ['打包盒 -2', '先写名称'],
    ['打包盒 0', '大于 0'],
    ['打包盒 2.555', '两位小数'],
    ['鲍鱼 999.01', '最多 ¥999'],
    ['打包盒 2 x0', '份数是 1 到 99'],
    ['打包盒 2 x100', '份数是 1 到 99'],
    // 分不清哪个是价钱、哪个是份数：不猜
    ['打包盒 2 3', '有两个数字'],
    [`${'长'.repeat(MAX_CUSTOM_DISH_NAME + 1)} 3`, `最多 ${MAX_CUSTOM_DISH_NAME} 个字`],
  ])('认不出「%s」，说清怎么改', (text, why) => {
    const r = parseCustomDish(text);
    expect('error' in r ? r.error : '（认成了菜）').toContain(why);
  });
});

it('临时项目算哪一处看档口：后台设的先算，没设的照名字；餐厅的档口为空（在厨房屏上做）', () => {
  expect(customItemOutlet({ stationOutlet: null, stationName: '水吧' })).toBe('water');
  expect(customItemOutlet({ stationOutlet: 'fruit', stationName: '前场' })).toBe('fruit');
  expect(customItemOutlet({ stationOutlet: 'restaurant', stationName: '水吧后厨' })).toBeNull();
  expect(customItemOutlet({ stationOutlet: null, stationName: '热菜' })).toBeNull();
});

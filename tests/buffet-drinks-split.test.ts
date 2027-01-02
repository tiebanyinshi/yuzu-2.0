// 自助桌的一单拆成两份（店主 2027-01-02「方案一」，docs/EMENU_BUFFET_DRINKS.md 第 3 节）：平板、点单页的两行数与门店系统入账共用的拆法。
import { describe, expect, it } from 'vitest';
import { buffetTotals, splitBuffetLines } from '../src/shared/buffet-drinks';
import { isBuffetExtraChargeSlot, type DiningSlot } from '../src/shared/dining';

const PORK = 1;
const EGG = 2;
const BEER = 11;
const LEMON = 12;
const drinks = new Set([BEER, LEMON]);
const isExtra = (id: number) => drinks.has(id);

describe('splitBuffetLines', () => {
  it('按主菜拆：酒水另收费，别的是自助菜品；次序照原单，记得原来的下标', () => {
    const lines = [
      { itemId: PORK, quantity: 2 },
      { itemId: BEER, quantity: 3 },
      { itemId: EGG, quantity: 1 },
    ];
    const r = splitBuffetLines(lines, isExtra);
    expect(r.free).toEqual({ lines: [lines[0], lines[2]], from: [0, 2] });
    expect(r.paid).toEqual({ lines: [lines[1]], from: [1] });
    expect(r.drinkAddons).toEqual([]);
  });

  it('加料跟着主菜走，addonOf 换成主菜在这一份里的下标', () => {
    const r = splitBuffetLines(
      [
        { itemId: BEER, quantity: 1 },
        { itemId: PORK, quantity: 1 },
        { itemId: EGG, quantity: 1, addonOf: 1 },
        { itemId: LEMON, quantity: 1, addonOf: 0 },
      ],
      isExtra,
    );
    expect(r.free.lines).toEqual([
      { itemId: PORK, quantity: 1 },
      { itemId: EGG, quantity: 1, addonOf: 0 },
    ]);
    expect(r.paid.lines).toEqual([
      { itemId: BEER, quantity: 1 },
      { itemId: LEMON, quantity: 1, addonOf: 0 },
    ]);
    expect(r.drinkAddons).toEqual([]);
  });

  it('自助菜上配了酒水当加料：认出来（会跟着主菜变成 0）；酒水上配菜不算', () => {
    const r = splitBuffetLines(
      [
        { itemId: PORK, quantity: 1 },
        { itemId: LEMON, quantity: 1, addonOf: 0 },
        { itemId: BEER, quantity: 1 },
        { itemId: EGG, quantity: 1, addonOf: 2 },
      ],
      isExtra,
    );
    expect(r.drinkAddons).toEqual([1]);
    expect(r.paid.lines).toHaveLength(2);
  });
});

describe('buffetTotals（设计文档 3.3 那组数）', () => {
  it('小炒肉 ¥48 × 2 + 青岛啤酒 ¥18 × 3：自助 2 份、酒水 3 份 ¥54、照价合计 ¥150', () => {
    expect(
      buffetTotals(
        [
          { itemId: PORK, quantity: 2, amount: 9600 },
          { itemId: BEER, quantity: 3, amount: 5400 },
        ],
        isExtra,
      ),
    ).toEqual({ freeQuantity: 2, paidQuantity: 3, paidTotal: 5400, listTotal: 15000 });
  });

  it('加料的钱算进主菜那一份，份数不另算', () => {
    expect(
      buffetTotals(
        [
          { itemId: BEER, quantity: 2, amount: 3600 },
          { itemId: LEMON, quantity: 2, amount: 400, addonOf: 0 },
        ],
        isExtra,
      ),
    ).toEqual({ freeQuantity: 0, paidQuantity: 2, paidTotal: 4000, listTotal: 4000 });
  });
});

describe('isBuffetExtraChargeSlot', () => {
  const slot = (outlet: DiningSlot['outlet'], group: string): DiningSlot => ({ outlet, group });
  it('餐厅的酒水小分类才算；名字里写着套餐、小吃的不算；水吧、果吧的饮品照旧免费', () => {
    expect(isBuffetExtraChargeSlot(slot('restaurant', '酒水'))).toBe(true);
    expect(isBuffetExtraChargeSlot(slot('restaurant', '饮品'))).toBe(true);
    expect(isBuffetExtraChargeSlot(slot('restaurant', '热菜'))).toBe(false);
    expect(isBuffetExtraChargeSlot(slot('restaurant', '酒水套餐'))).toBe(false);
    expect(isBuffetExtraChargeSlot(slot('water', '饮品'))).toBe(false);
    expect(isBuffetExtraChargeSlot(slot('fruit', ''))).toBe(false);
  });
});

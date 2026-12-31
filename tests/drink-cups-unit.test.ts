// 水吧的饮品一杯一行（src/shared/drink-cups.ts）：收银台加项、房态点单、平板点餐三处用。拦的是「两杯并成一行，
// 水吧赠饮抵了一杯、团队套餐含的那一杯就抵不上，多收一杯的钱」（试营业前排查，2026-12-31）。点单页、吧台自己拆（splitDrinks）。

import { expect, test } from 'vitest';
import { orderLinesOf } from '../src/client/features/frontline/roomDeskMerge';
import { cupLines } from '../src/shared/drink-cups';

const TEA = 1;
const DISH = 2;
const PEARL = 3;
const isCup = (l: { itemId: number }) => l.itemId === TEA || l.itemId === PEARL;

test('饮品几杯拆成几行，备注、做法每杯都带着；菜照旧一行几份', () => {
  expect(
    cupLines(
      [
        { itemId: TEA, quantity: 3, note: '少冰' },
        { itemId: DISH, quantity: 2 },
        { itemId: TEA, quantity: 1 },
      ],
      isCup,
    ),
  ).toEqual([
    { itemId: TEA, quantity: 1, note: '少冰' },
    { itemId: TEA, quantity: 1, note: '少冰' },
    { itemId: TEA, quantity: 1, note: '少冰' },
    { itemId: DISH, quantity: 2 },
    { itemId: TEA, quantity: 1 },
  ]);
});

test('带加料的那一杯、加料自己、称重的不拆；前面拆开以后，加料照样挂在原来那一杯上', () => {
  const lines = [
    { itemId: TEA, quantity: 2 },
    { itemId: TEA, quantity: 2, note: '加珍珠的' },
    { itemId: PEARL, quantity: 2, addonOf: 1 },
    { itemId: TEA, quantity: 2, weight: 100 },
  ];
  expect(cupLines(lines, isCup)).toEqual([
    { itemId: TEA, quantity: 1 },
    { itemId: TEA, quantity: 1 },
    { itemId: TEA, quantity: 2, note: '加珍珠的' },
    { itemId: PEARL, quantity: 2, addonOf: 2 },
    { itemId: TEA, quantity: 2, weight: 100 },
  ]);
});

test('拆完超过一单的行数上限：整单照原样，不让客人下不了单', () => {
  const lines = [
    { itemId: TEA, quantity: 29 },
    { itemId: DISH, quantity: 1 },
  ];
  expect(cupLines(lines, isCup)).toHaveLength(30);
  const many = [
    { itemId: TEA, quantity: 30 },
    { itemId: DISH, quantity: 1 },
  ];
  expect(cupLines(many, isCup)).toEqual(many);
});

test('房态点单：水吧一杯一行，果吧照旧一行几份', () => {
  const cart = [{ id: TEA, name: '柠檬茶', price: 1800, qty: 2, note: '去冰' }];
  expect(orderLinesOf(cart, 'water')).toEqual([
    { itemId: TEA, quantity: 1, note: '去冰' },
    { itemId: TEA, quantity: 1, note: '去冰' },
  ]);
  expect(orderLinesOf(cart, 'fruit')).toEqual([{ itemId: TEA, quantity: 2, note: '去冰' }]);
});

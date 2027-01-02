import { expect, it, vi } from 'vitest';
import type { EmenuCategoryView, EmenuDishView, EmenuPageView } from '../src/shared/emenu';
import type { TabletSeatCheck } from '../src/shared/emenu-menus';
import { api, ApiError } from '../src/client/lib/api';
import { dishDetail, indexMenu } from '../src/client/features/emenu/catalog';
import { cartRows, cartTotals, orderLines, withOptionLines } from '../src/client/features/emenu/cart';
import { errorEn, messages } from '../src/client/features/emenu/i18n';
import { landingOf, refusedItems, type Landing } from '../src/client/features/emenu/landing';
import type { CartLine } from '../src/client/features/emenu/store';
import { checkTableInput, sessionOf, verifySeat } from '../src/client/features/emenu/tableInfo';

const dish = (id: number, name: string, nameEn: string): EmenuDishView => ({
  id,
  name,
  nameEn,
  tagline: '现煮',
  taglineEn: 'Fresh',
  description: '',
  descriptionEn: '',
  attrs: [],
  attrsEn: [],
  unit: '份',
  unitEn: '',
  imageUrl: null,
  detailUrl: null,
  specs: [{ itemId: id + 100, label: '', labelEn: '', price: 1200, state: 'ok', remaining: null }],
});
const page = (...dishes: EmenuPageView['dishes']): EmenuPageView => ({ layout: 'duo_row', title: '', titleEn: '', dishes });
const tea = dish(1, '红茶', 'Black tea');
const milk = dish(2, '牛奶', 'Milk');
const soup = dish(3, '汤', 'Soup');
const hot: EmenuCategoryView = { id: 10, name: '热饮', nameEn: '', open: true, pages: [page(null, tea), page(milk, tea)] };
const set: EmenuCategoryView = { id: 20, name: '套餐', nameEn: '', open: false, pages: [page(tea, soup)] };

it('跨分类排页保留空位，重复规格任一分类可选即可点，菜单换新时不沿用旧索引', () => {
  const { flat, hitOf, searchHits } = indexMenu([hot, set]);
  expect(flat.map(({ category, pageNo }) => [category.id, pageNo])).toEqual([
    [10, 0],
    [10, 1],
    [20, 0],
  ]);
  expect(hitOf(101)).toEqual({ dish: tea, spec: tea.specs[0], open: true });
  expect(hitOf(103)?.open).toBe(false);
  expect(searchHits('TEA fr')).toEqual([{ dish: tea, pageIndex: 0 }]);
  expect(searchHits('现煮')).toEqual([
    { dish: tea, pageIndex: 0 },
    { dish: milk, pageIndex: 1 },
    { dish: soup, pageIndex: 2 },
  ]);
  const next = indexMenu([set]);
  expect(next.hitOf(101)?.open).toBe(false);
  expect(next.hitOf(102)).toBeUndefined();
  expect(next.searchHits('汤现煮')).toEqual([{ dish: soup, pageIndex: 0 }]);
});

it('大图翻菜只看当前分类，忽略空位和重复排版，菜被撤下时不再显示大图', () => {
  expect(dishDetail(hot, tea.id)).toEqual({ dish: tea, prev: undefined, next: milk });
  expect(dishDetail(hot, milk.id)).toEqual({ dish: milk, prev: tea, next: undefined });
  expect(dishDetail(set, milk.id)).toBeNull();
});

it('自助桌的另收费从菜单认：酒水规格、酒水加料都认，菜不认', () => {
  const beer = { ...dish(4, '青岛啤酒', 'Beer'), specs: [{ itemId: 104, label: '', labelEn: '', price: 1800, state: 'ok' as const, remaining: null, extraCharge: true as const }] };
  const combo = {
    ...dish(5, '小炒肉', 'Pork'),
    specs: [
      {
        itemId: 105,
        label: '',
        labelEn: '',
        price: 4800,
        state: 'ok' as const,
        remaining: null,
        options: { methods: [], groups: [], addons: [{ itemId: 900, name: '小瓶白酒', price: 2000, state: 'ok' as const, remaining: null, extraCharge: true as const }] },
      },
    ],
  };
  const { hitOf, isExtra } = indexMenu([{ ...hot, pages: [page(beer, combo)] }]);
  expect([104, 105, 900].map(isExtra)).toEqual([true, false, true]);

  const m = messages('zh');
  // 文档 3.3 的那组数：小炒肉 ¥48 × 2 是自助，青岛啤酒 ¥18 × 3 另收费
  const cart: CartLine[] = [
    { itemId: 105, dishId: 5, quantity: 2 },
    { itemId: 104, dishId: 4, quantity: 3 },
  ];
  const rows = cartRows(cart, hitOf, 'zh', m, { buffet: true, drinksOff: false });
  expect(rows.map((r) => [r.paid ?? false, r.problem])).toEqual([
    [false, null],
    [true, null],
  ]);
  expect(cartTotals(rows, isExtra)).toEqual({ freeQuantity: 2, paidQuantity: 3, paidTotal: 5400, listTotal: 15000 });
  // 收费区的桌不标；断网点餐的酒水点不了；刚被门店系统拒绝的那一样标出来、不拦着再下
  expect(cartRows(cart, hitOf, 'zh', m).some((r) => r.paid)).toBe(false);
  expect(cartRows(cart, hitOf, 'zh', m, { buffet: true, drinksOff: true }).map((r) => r.problem)).toEqual([null, '断网时点不了酒水，请减掉']);
  expect(cartRows(cart, hitOf, 'zh', m, { buffet: true, drinksOff: false, refused: [105] }).map((r) => [r.problem, r.refused])).toEqual([
    [null, m.refusedRow],
    [null, undefined],
  ]);
  // 自助菜品配着酒水加料（MX10）：拦在未下单里，不让它跟着主菜变成 ¥0
  const paired = withOptionLines([], 5, 105, { methods: [], addons: [{ itemId: 900, quantity: 1 }], swaps: [] });
  expect(cartRows(paired, hitOf, 'zh', m, { buffet: true, drinksOff: false }).map((r) => r.problem)).toEqual([null, '酒水请单独点，请减掉']);
  expect(orderLines(paired)).toEqual([
    { itemId: 105, quantity: 1 },
    { itemId: 900, quantity: 1, addonOf: 0 },
  ]);
});

it('没下成时人留在哪（docs/EMENU_BUFFET_DRINKS.md 第 2.4 节）：能改的留在原地，桌变了的回选桌页', () => {
  const table: Record<Landing, string[]> = {
    pin: ['PIN_INVALID', 'PIN_LOCKED', 'PIN_NO_PERMISSION'],
    tag: ['TAG_CHANGED', 'VISIT_CLOSED', 'TAG_AWAY_LOCKED', 'TAG_NOT_IN_STORE', 'TAG_AMBIGUOUS', 'BILL_LOCKED'],
    cart: ['PRICE_CHANGED', 'DISH_SOLD_OUT', 'DISH_NOT_ON_SALE', 'DISH_NOT_IN_ZONE', 'DISH_NOT_ON_MENU', 'DRINK_TAG_REQUIRED', 'DRINK_ADDON_SEPARATE', 'DISH_SOMETHING_NEW'],
    desk: [
      'TABLE_TURNED_OVER',
      'TABLE_TAG_CHANGED',
      'TAG_SEATED',
      'TABLE_CASHIER_OPENED',
      'TABLE_DIRTY',
      'TABLE_MAINTENANCE',
      'TABLE_INACTIVE',
      'TABLE_IS_ROOM',
      'TABLE_NOT_IN_MENU',
      'MENU_ENDED',
      'MENU_STOPPED',
      'EMENU_DISABLED',
      'ZONE_INACTIVE',
      'TABLES_DISABLED',
      'DINING_DISABLED',
    ],
    // 系统忙、没发出去、不认识的：留在确认框，原样再点
    stay: ['BUSY', 'OFFLINE', 'RATE_LIMITED', 'BAD_REQUEST', 'REPEAT_ORDER', 'SOMETHING_NEW'],
  };
  for (const [where, codes] of Object.entries(table)) for (const code of codes) expect(landingOf(code), code).toBe(where);
  // 门店系统说了是哪几道菜的标出来；没说的（价格变了）一行都不标
  expect(refusedItems({ details: { itemId: 105 } })).toEqual([105]);
  expect(refusedItems({ details: { itemIds: [104, 105] } })).toEqual([104, 105]);
  expect(refusedItems({ details: { total: 15000, paid: 5400 } })).toEqual([]);
  expect(refusedItems({ details: undefined })).toEqual([]);
});

it('下单会遇到的拒绝码，切到英文时都有英文', () => {
  const codes =
    'TAG_NOT_IN_STORE TAG_AMBIGUOUS TAG_AWAY_LOCKED TAG_SEATED TAG_CHANGED VISIT_CLOSED BILL_LOCKED TABLE_TAG_CHANGED TABLE_CASHIER_OPENED TABLE_DIRTY TABLE_MAINTENANCE TABLE_INACTIVE TABLE_IS_ROOM TABLE_NOT_IN_MENU TABLE_TURNED_OVER PRICE_CHANGED DRINK_TAG_REQUIRED DRINK_ADDON_SEPARATE MENU_ENDED MENU_STOPPED DISH_SOLD_OUT DISH_NOT_ON_SALE DISH_NOT_IN_ZONE DISH_NOT_ON_MENU REPEAT_ORDER PIN_INVALID PIN_LOCKED PIN_NO_PERMISSION';
  for (const code of codes.split(' ')) expect(errorEn(code), code).toMatch(/^[^\u3400-\u9fff]+$/);
});

it('断网只允许唯一匹配的自助桌，沿用规范桌号，忽略旧手牌和密码', () => {
  const offlineTables = ['A01', 'B01', 'A02'].map((name) => ({ name, area: '自助' }));
  const rules = { offlineTables, requirePin: true };
  const seated = { visitId: 0, tagCode: '', zone: '自助', buffet: true };
  for (const [table, guests, expected] of [
    ['', '', { field: 'table', reason: 'needTable' }],
    ['01', '', { field: 'table', reason: 'offlineNeedBuffet' }],
    ['A03', '2', { field: 'table', reason: 'offlineNeedBuffet' }],
    ['A01', '0', { field: 'guests', reason: 'needGuests' }],
    ['A01', '1e1', { field: 'guests', reason: 'needGuests' }],
    ['a01', '02', { session: { ...seated, tableName: 'A01', guests: 2 } }],
    ['2', '99', { session: { ...seated, tableName: 'A02', guests: 99 } }],
  ] as const) {
    expect(checkTableInput({ tag: 'T1', table, guests, pin: '1' }, rules), JSON.stringify({ table, guests })).toEqual(expected);
  }
});

it('联网时按顺序核对手牌、桌号、人数、点单密码；自助桌也要手牌（MX2）', () => {
  const rules = { offlineTables: null, requirePin: true };
  const values = { tag: 'T1', table: 'A01', guests: '2', pin: '123456' };
  for (const [changes, expected] of [
    [
      { tag: '', table: '' },
      { field: 'tag', reason: 'needTag' },
    ],
    [{ tag: '' }, { field: 'tag', reason: 'needTag' }],
    [
      { table: '', guests: '' },
      { field: 'table', reason: 'needTable' },
    ],
    [
      { guests: '100', pin: '' },
      { field: 'guests', reason: 'needGuests' },
    ],
    [{ pin: '12' }, { field: 'pin', reason: 'needPin' }],
    [{}, { guests: 2 }],
  ] as const) {
    expect(checkTableInput({ ...values, ...changes }, rules), JSON.stringify(changes)).toEqual(expected);
  }
  expect(checkTableInput({ ...values, pin: '' }, { ...rules, requirePin: false })).toEqual({ guests: 2 });
});

it('核对手牌与桌：数字重了给候选点选，别的拒绝照抛；通过的带上门店的核对时间与桌台版本，开着的桌人数照桌上记的', async () => {
  const checkedAt = '2027-01-02T05:00:00.000Z';
  const seat: TabletSeatCheck = { visitId: 31, tagCode: 'A8060', tableId: 7, tableName: 'Z1', buffet: true, open: false, guests: null, checkedAt, tableRevision: 'rev-1' };
  const get = vi
    .spyOn(api, 'get')
    .mockRejectedValueOnce(new ApiError(409, 'TAG_AMBIGUOUS', '请选择手牌', { candidates: ['A8060', 'B8060'] }))
    .mockRejectedValueOnce(new ApiError(409, 'TAG_AWAY_LOCKED', '锁牌外出'))
    .mockResolvedValueOnce(seat);
  try {
    expect(await verifySeat('8060', 7)).toEqual({ candidates: ['A8060', 'B8060'] });
    await expect(verifySeat('8061', 7)).rejects.toMatchObject({ code: 'TAG_AWAY_LOCKED' });
    expect(await verifySeat('A8060', 7)).toEqual({ seat });
    expect(get.mock.calls.map(([url]) => url)).toEqual(['8060', '8061', 'A8060'].map((tag) => `/api/emenu/guest/verify?tag=${tag}&tableId=7`));
  } finally {
    get.mockRestore();
  }
  const free = { visitId: 31, tagCode: 'A8060', tableId: 7, tableName: 'Z1', buffet: true, zone: '三楼自助餐厅', guests: 3, tableOpen: false, seenAt: checkedAt, tableRevision: 'rev-1' };
  expect(sessionOf(seat, 3, '三楼自助餐厅')).toEqual(free);
  expect(sessionOf({ ...seat, open: true, guests: 5 }, 3, '三楼自助餐厅')).toEqual({ ...free, tableOpen: true, guests: 5 });
});

import { expect, it, vi } from 'vitest';
import type { EmenuCategoryView, EmenuDishView, EmenuPageView, EmenuTableCheck } from '../src/shared/emenu';
import { api, ApiError } from '../src/client/lib/api';
import { dishDetail, indexMenu } from '../src/client/features/emenu/catalog';
import { messages } from '../src/client/features/emenu/i18n';
import { checkTableInput, resolveInfo } from '../src/client/features/emenu/tableInfo';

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

it('断网只允许唯一匹配的自助桌，沿用规范桌号，忽略旧手牌和密码', () => {
  const offlineTables = ['A01', 'B01', 'A02'].map((name) => ({ name, area: '自助' }));
  const rules = { tagOptional: false, offlineTables, requirePin: true };
  for (const [table, guests, expected] of [
    ['', '', { field: 'table', reason: 'needTable' }],
    ['01', '', { field: 'table', reason: 'offlineNeedBuffet' }],
    ['A03', '2', { field: 'table', reason: 'offlineNeedBuffet' }],
    ['A01', '0', { field: 'guests', reason: 'needGuests' }],
    ['A01', '1e1', { field: 'guests', reason: 'needGuests' }],
    ['a01', '02', { session: { visitId: 0, tagCode: '', tableName: 'A01', guests: 2 } }],
    ['2', '99', { session: { visitId: 0, tagCode: '', tableName: 'A02', guests: 99 } }],
  ] as const) {
    expect(checkTableInput({ tag: 'T1', table, guests, pin: '1' }, rules), JSON.stringify({ table, guests })).toEqual(expected);
  }
});

it('联网时按顺序核对手牌、桌号、人数、点单密码，允许拿自助桌号去门店系统复核', () => {
  const rules = { offlineTables: null, tagOptional: false, requirePin: true };
  const values = { tag: 'T1', table: 'A01', guests: '2', pin: '123456' };
  for (const [changes, expected] of [
    [
      { tag: '', table: '' },
      { field: 'tag', reason: 'needTag' },
    ],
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
  expect(checkTableInput({ ...values, tag: '', pin: '' }, { ...rules, tagOptional: true, requirePin: false })).toEqual({ guests: 2 });
});

it('只填桌号时，歧义要选桌，收费桌要手牌，自助桌保留门店的核对时间与开台修订号', async () => {
  const checkedAt = '2026-12-26T05:00:00.000Z';
  const table: EmenuTableCheck = { tableName: 'A01', buffet: true, checkedAt, tableRevision: 'rev-1', guest: { visitId: 0, tagCode: '', checkedInAt: checkedAt, ordered: [], orderedTotal: 0 } };
  const get = vi
    .spyOn(api, 'get')
    .mockRejectedValueOnce(new ApiError(409, 'TABLE_AMBIGUOUS', '请选择桌号', { candidates: ['A01', 'B01'] }))
    .mockResolvedValueOnce({ tableName: 'B01' })
    .mockResolvedValueOnce(table);
  try {
    const m = messages('en');
    expect(await resolveInfo('', '1', m)).toEqual({ pick: 'table', candidates: ['A01', 'B01'], text: m.pickTable });
    expect(await resolveInfo('', 'B01', m)).toEqual({ needTag: true });
    expect(await resolveInfo('', 'A01', m)).toEqual({ tableName: 'A01', guest: table.guest, checkedAt, tableRevision: 'rev-1' });
    expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/emenu/table?table=1', '/api/emenu/table?table=B01', '/api/emenu/table?table=A01']);
  } finally {
    get.mockRestore();
  }
});

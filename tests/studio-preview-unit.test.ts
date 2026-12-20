// 工作台「预览」的条件（设计师 2026-12-17，docs/EMENU_STUDIO_1217.md）：链接上的条件来回、按时间自动用哪份菜单、「全部能点」（纯规则，不要数据库）。

import { expect } from 'vitest';
import { test } from './steps';
import { DEFAULT_MEAL_PERIODS } from '../src/shared/dining-meals';
import type { EmenuDishView, EmenuMenu } from '../src/shared/emenu';
import { previewMenuOf, tabletMenuOf } from '../src/shared/emenu-menus';
import {
  allOrderableMenu,
  parseStudioClock,
  readStudioPreviewView,
  studioClockText,
  studioPreviewAutoMenu,
  studioPreviewMenuPath,
  studioPreviewPath,
  studioPreviewTimeOf,
  type StudioMenuList,
  type StudioPreviewView,
} from '../src/shared/studio';

const P = DEFAULT_MEAL_PERIODS; // 早 6:00–10:30、午 11:00–14:30、晚 17:00–21:00、夜宵 22:00–2:00

test('预览链接上的条件', async ({ step }) => {
  await step('钟点：07:05 ⇄ 425；不是钟点的为 null', () => {
    expect(parseStudioClock('07:05')).toBe(425);
    expect(parseStudioClock('7:05')).toBe(425);
    expect(parseStudioClock(' 23:59 ')).toBe(1439);
    for (const bad of ['24:00', '12:60', '1200', '', null, undefined, '12:5']) expect(parseStudioClock(bad)).toBeNull();
    expect(studioClockText(425)).toBe('07:05');
    expect(studioClockText(0)).toBe('00:00');
  });
  await step('写进链接、读回来一样；默认的几项不写；认不出的一项按默认', () => {
    const view: StudioPreviewView = { menu: 12, at: 17 * 60 + 30, dishes: 'live', lang: 'en', size: 'big' };
    const path = studioPreviewPath('ABCD2345', view);
    expect(path).toBe('/emenu?studio=ABCD2345&menu=12&at=17:30&dishes=live&lang=en&size=big');
    expect(readStudioPreviewView(new URL(path, 'http://x').searchParams)).toEqual(view);
    const plain: StudioPreviewView = { menu: null, at: null, dishes: 'all', lang: null, size: null };
    expect(studioPreviewPath('ABCD2345', plain)).toBe('/emenu?studio=ABCD2345');
    expect(readStudioPreviewView(new URLSearchParams('studio=ABCD2345'))).toEqual(plain);
    expect(readStudioPreviewView(new URLSearchParams('menu=-1&at=25:00&dishes=x&lang=fr&size=huge'))).toEqual(plain);
  });
  await step('取菜单的地址：菜单、时间、菜品三项（菜品总写上）；语言、字号不带', () => {
    expect(studioPreviewMenuPath('ABCD2345', { menu: null, at: null, dishes: 'all', lang: 'en', size: 'big' })).toBe('/api/studio/preview/ABCD2345/menu?dishes=all');
    expect(studioPreviewMenuPath('ABCD2345', { menu: 3, at: 480, dishes: 'live', lang: null, size: null })).toBe('/api/studio/preview/ABCD2345/menu?menu=3&at=08:00&dishes=live');
  });
});

test('按时间自动用哪份菜单（与选桌页同一个口径）', async ({ step }) => {
  const menus = [
    { id: 1, sortOrder: 0, active: true, periods: ['lunch' as const] },
    { id: 2, sortOrder: 1, active: true, periods: ['breakfast' as const, 'dinner' as const] },
    { id: 3, sortOrder: 2, active: false, periods: ['supper' as const] },
  ];
  await step('在某一餐里：管这一餐、排在最前的那份', () => {
    expect(previewMenuOf(menus, P, 12 * 60)?.id).toBe(1);
    expect(previewMenuOf(menus, P, 8 * 60)?.id).toBe(2);
  });
  await step('两餐之间算下一餐（tabletMenuOf 退到排在最前的那份，预览不用它）', () => {
    expect(previewMenuOf(menus, P, 15 * 60)?.id).toBe(2);
    expect(tabletMenuOf(menus, null)?.id).toBe(1);
  });
  await step('这一餐没有启用的菜单管、餐饮设置一段都没有：用排在最前的启用的；一份启用的都没有为 null', () => {
    expect(previewMenuOf(menus, P, 23 * 60)?.id).toBe(1);
    expect(previewMenuOf(menus, [], 600)?.id).toBe(1);
    expect(previewMenuOf([{ ...menus[2]! }], P, 23 * 60)).toBeNull();
  });
});

test('弹窗与预览页里的「按时间自动用哪份」「时间是哪一项」（第二步两处共用）', async ({ step }) => {
  const meals = P.map((p) => ({ key: p.key, name: p.key, start: p.start, end: p.end }));
  const list: StudioMenuList = {
    menus: [
      { id: 7, name: '午市菜单', active: true, periods: ['lunch'] },
      { id: 8, name: '晚市菜单', active: true, periods: ['dinner'] },
      { id: 9, name: '旧菜单', active: false, periods: ['lunch', 'dinner'] },
    ],
    tabletMenuId: 7,
    meals,
  };
  await step('列表的先后就是排序：12:00 午市、15:30 两餐之间算晚市、停用的不挑', () => {
    expect(studioPreviewAutoMenu(list, 12 * 60)).toEqual({ id: 7, name: '午市菜单' });
    expect(studioPreviewAutoMenu(list, 15 * 60 + 30)).toEqual({ id: 8, name: '晚市菜单' });
  });
  await step('旧服务端没带每份菜单管哪几餐、还没取到列表：不写会用哪份', () => {
    expect(studioPreviewAutoMenu({ menus: [{ id: 7, name: '午市菜单', active: true }], tabletMenuId: 7 }, 600)).toBeNull();
    expect(studioPreviewAutoMenu(null, 600)).toBeNull();
  });
  await step('时间：没写是现在；正好是某一餐开始的时刻算那一餐；别的算自定义', () => {
    expect(studioPreviewTimeOf(null, meals)).toBe('now');
    expect(studioPreviewTimeOf(17 * 60, meals)).toBe('meal:dinner');
    expect(studioPreviewTimeOf(17 * 60 + 5, meals)).toBe('custom');
    expect(studioPreviewTimeOf(17 * 60, undefined)).toBe('custom');
  });
});

test('「全部能点」：每个规格、加料、套餐可换的都按能点、不限量', () => {
  const dish = (id: number, spec: Partial<EmenuDishView['specs'][number]>): EmenuDishView => ({
    id,
    name: `菜${id}`,
    nameEn: '',
    tagline: '',
    description: '',
    attrs: [],
    unit: '',
    taglineEn: '',
    descriptionEn: '',
    attrsEn: [],
    unitEn: '',
    imageUrl: null,
    detailUrl: null,
    specs: [{ itemId: id * 10, label: '', labelEn: '', price: 1200, state: 'ok', remaining: null, ...spec }],
  });
  const menu = {
    categories: [
      {
        id: 1,
        name: '热菜',
        nameEn: '',
        open: true,
        pages: [
          {
            layout: 'trio_row',
            title: '',
            titleEn: '',
            dishes: [
              dish(1, { state: 'closed', opensAt: 660 }),
              null,
              dish(2, {
                state: 'sold_out',
                remaining: 0,
                options: {
                  methods: [],
                  groups: [],
                  addons: [{ itemId: 99, name: '加蛋', price: 200, state: 'sold_out', remaining: 0 }],
                  swaps: [{ itemId: 5, name: '米饭', quantity: 1, state: 'sold_out', choices: [{ itemId: 6, name: '面', priceDiff: 0, state: 'off' }] }],
                },
              }),
              dish(3, { state: 'off', remaining: 3 }),
            ],
          },
        ],
      },
    ],
  } as unknown as EmenuMenu;
  const out = allOrderableMenu(menu);
  const dishes = out.categories[0]!.pages[0]!.dishes;
  expect(dishes[1]).toBeNull();
  for (const d of dishes.filter((x) => x !== null)) {
    for (const s of d.specs) {
      expect([s.state, s.remaining, 'opensAt' in s]).toEqual(['ok', null, false]);
    }
  }
  const options = dishes[2]!.specs[0]!.options!;
  expect(options.addons.map((a) => [a.state, a.remaining])).toEqual([['ok', null]]);
  expect(options.swaps!.map((p) => [p.state, p.choices.map((c) => c.state)])).toEqual([['ok', ['ok']]]);
  // 原来的那份不动（平板上取到的菜单照旧）
  expect(menu.categories[0]!.pages[0]!.dishes[0]!.specs[0]!.state).toBe('closed');
});

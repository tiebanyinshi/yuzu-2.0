// 改菜单（src/utils/menu-edit.ts，员工小程序 1.8.0）：标签、上限、菜的编号、能改的日子与门店系统一样；
// 新菜的编号、存之前的核对、交给门店的内容、改过没有。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CanteenMenu } from '../../src/shared/canteen';
import { DISH_ID as STORE_DISH_ID, DISH_TAG_LABELS as STORE_TAG_LABELS, DISH_TAGS as STORE_TAGS, MEALS, MENU_LIMITS as STORE_LIMITS } from '../../src/shared/canteen';
import {
  DISH_ID,
  DISH_TAG_LABELS,
  DISH_TAGS,
  draftChanged,
  draftError,
  draftOf,
  EDIT_AHEAD_DAYS,
  EDIT_BACK_DAYS,
  EDIT_MEALS,
  editableDates,
  MENU_LIMITS,
  menuBody,
  menuStatus,
  newDishId,
  relativeDay,
} from '../src/utils/menu-edit';

const menu = (over: Partial<CanteenMenu> = {}): CanteenMenu => ({
  id: 1,
  date: '2026-12-01',
  meal: 'lunch',
  dishes: [{ id: 'a1', name: '红烧肉', emoji: '🍖', tags: ['star'] }],
  note: '',
  published: true,
  version: 3,
  updatedAt: '2026-12-01T03:00:00Z',
  updatedByName: '阿厨',
  likes: {},
  myLikes: [],
  ...over,
});

describe('改菜单（1.8.0）', () => {
  it('餐次、标签、上限、菜的编号与门店系统一样；能改往前 7 天到往后 30 天（对着 menus.ts）', () => {
    expect(EDIT_MEALS).toEqual([...MEALS]);
    expect(DISH_TAGS).toEqual([...STORE_TAGS]);
    expect(DISH_TAG_LABELS).toEqual(STORE_TAG_LABELS);
    expect(MENU_LIMITS).toEqual(STORE_LIMITS);
    expect(DISH_ID.source).toBe(STORE_DISH_ID.source);
    const src = readFileSync(resolve(__dirname, '../../src/server/modules/canteen/menus.ts'), 'utf8');
    expect(src).toContain(`const EDIT_BACK_DAYS = ${EDIT_BACK_DAYS};`);
    expect(src).toContain(`const EDIT_AHEAD_DAYS = ${EDIT_AHEAD_DAYS};`);
    const dates = editableDates('2026-12-01');
    expect([dates.length, dates[0], dates[7], dates[dates.length - 1]]).toEqual([38, '2026-11-24', '2026-12-01', '2026-12-31']);
    expect([relativeDay('2026-12-01', '2026-12-01'), relativeDay('2026-12-02', '2026-12-01'), relativeDay('2026-11-30', '2026-12-01'), relativeDay('2026-12-09', '2026-12-01')]).toEqual([
      '今天',
      '明天',
      '昨天',
      '',
    ]);
  });

  it('新菜的编号：门店认得、同一份里不重复', () => {
    let n = 0;
    const seq = [0, 0, 0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const rand = () => seq[n++ % seq.length]!;
    const id = newDishId(['aaaaaaaa'], rand);
    expect(id).not.toBe('aaaaaaaa');
    expect(DISH_ID.test(id)).toBe(true);
    for (let i = 0; i < 50; i += 1) expect(DISH_ID.test(newDishId([]))).toBe(true);
  });

  it('从门店的那一份开始改；改过没有；状态', () => {
    expect(draftOf(null)).toEqual({ version: 0, dishes: [], note: '', published: false });
    const m = menu();
    const d = draftOf(m);
    expect(d.version).toBe(3);
    expect(draftChanged(d, draftOf(m))).toBe(false);
    d.dishes[0]!.tags.push('spicy');
    expect(m.dishes[0]!.tags).toEqual(['star']);
    expect(draftChanged(d, draftOf(m))).toBe(true);
    expect([menuStatus(null), menuStatus(m), menuStatus(menu({ published: false }))]).toEqual(['还没有', '已发布', '草稿']);
  });

  it('存之前核对：没名字的菜、太长的菜名与备注、没菜不能发布', () => {
    const d = draftOf(null);
    expect(draftError(d, false)).toBe('');
    expect(draftError(d, true)).toContain('还没有菜');
    d.dishes.push({ id: 'b2', name: '  ', emoji: '', tags: [] });
    expect(draftError(d, false)).toBe('有一道菜没写名字');
    d.dishes[0]!.name = '菜'.repeat(21);
    expect(draftError(d, false)).toContain('20 个字');
    d.dishes[0]!.name = '青菜';
    d.note = '注'.repeat(101);
    expect(draftError(d, true)).toContain('100 个字');
  });

  it('交给门店的内容：带操作编号与打开时的版本号，菜名、备注去掉前后空格', () => {
    const d = draftOf(menu());
    d.dishes[0]!.name = ' 红烧肉 ';
    d.note = ' 加了水果 ';
    expect(menuBody(d, 'k-1', true)).toEqual({ clientKey: 'k-1', version: 3, dishes: [{ id: 'a1', name: '红烧肉', emoji: '🍖', tags: ['star'] }], note: '加了水果', published: true });
  });
});

// 按摩项目分类（店主 2026-12-18，docs/ITEM_ROOM_GROUPS.md）不要数据库的那部分：
//   · 排房按的名字：归了项目分类的照项目分类，没归的照原来的分类（升级前一样）；房型能做、首选都按它；
//   · 改名、删除时规则里那两份名单怎么改：改名去重、顺序照旧，删除去掉。

import { describe, expect, it } from 'vitest';
import { listsMention, renameInCategoryLists } from '../src/shared/item-room-groups';
import { itemFitsRoom, itemNotFitText, roomFitLevel, roomGroupOf, roomTypeAllows, type ItemFit, type RoomSlot } from '../src/shared/room-waits';

const item = (category: string, roomGroup?: string | null): ItemFit => ({ category, roomGroup, technicianRequired: true, roomCategoryIds: [], roomSpaceIds: [] });
const room = (itemCategories: string[] | null, preferredCategories: string[] = []): RoomSlot => ({ spaceId: 1, categoryId: 7, itemCategories, preferredCategories });

describe('排房按的项目分类', () => {
  it('归了项目分类的照项目分类；没归（null、不带）的照原来的分类，去掉首尾空格', () => {
    expect(roomGroupOf(item('足部疗愈', '足疗'))).toBe('足疗');
    expect(roomGroupOf(item(' 足部疗愈 ', null))).toBe('足部疗愈');
    expect(roomGroupOf(item('足部疗愈'))).toBe('足部疗愈');
  });

  it('房型能做、首选都按项目分类；原来的分类对上了也不算', () => {
    const moved = item('足部疗愈', '足疗');
    expect(roomTypeAllows(['足疗'], moved)).toBe(true);
    expect(roomTypeAllows(['足部疗愈'], moved)).toBe(false);
    expect(itemFitsRoom(moved, room(['足疗']))).toBe(true);
    expect(itemFitsRoom(moved, room(['足部疗愈']))).toBe(false);
    expect(roomFitLevel(moved, room(['足疗'], ['足疗']))).toBe('preferred');
    // MC4 取消隐式不限：itemCategories 为 null 默认不能做
    expect(roomFitLevel(moved, room(null, ['足部疗愈']))).toBe('no');
    expect(roomFitLevel(moved, room(['足疗'], []))).toBe('ok');
    // 没归的与升级前一样
    expect(roomFitLevel(item('足部疗愈'), room(['足部疗愈'], ['足部疗愈']))).toBe('preferred');
    // 不要技师的项目不管
    expect(roomTypeAllows([], { ...moved, technicianRequired: false })).toBe(true);
  });

  it('做不了时说的是项目分类', () => {
    expect(itemNotFitText({ ...item('足部疗愈', '足疗'), name: '合成足疗' }, 'S301')).toContain('「足疗」的项目');
  });
});

describe('改名、删除时规则里的名单', () => {
  const lists = { '1': ['足部疗愈', 'SPA身体'], '2': ['SPA身体', '足疗'], '3': [] as string[] };

  it('改名：换成新名字、去重、顺序照旧；没提到的不动；删除：去掉', () => {
    expect(renameInCategoryLists(lists, 'SPA身体', '足疗')).toEqual({ '1': ['足部疗愈', '足疗'], '2': ['足疗'], '3': [] });
    expect(renameInCategoryLists(lists, '头疗', '头部')).toEqual(lists);
    expect(renameInCategoryLists(lists, 'SPA身体', null)).toEqual({ '1': ['足部疗愈'], '2': ['足疗'], '3': [] });
    expect(listsMention(lists, '足疗')).toBe(true);
    expect(listsMention(lists, '头疗')).toBe(false);
  });
});

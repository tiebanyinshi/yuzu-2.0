// 技师项目与提成 12.08 第 2、3 批的共享算法（不要数据库）：准备分钟取哪一个、准备中的倒计时文字、项目时长与钟型的写法、
// 分类的数字快捷键（设过的按设的、没设过的按先后）、「/数字」筛项目、正式表的整理（名称对照、分类、缺的待补）。

import { describe, expect, it } from 'vitest';
import { DEFAULT_CLOCKROOM_RULES, prepMinutesFor, prepText } from '../src/shared/clockroom';
import { categoryHotkeyMap, itemCategoryTabs, itemDurationText, itemsByHotkey } from '../src/shared/catalog';
import { officialNameKey, TANGQI_CATEGORIES, TANGQI_ITEMS } from '../src/shared/tangqi-items';
import { waitingLook } from '../src/client/features/frontline/clockDeskModel';

describe('准备分钟（TK17）', () => {
  it('项目设的 → 区域 → 门店默认', () => {
    const r = { ...DEFAULT_CLOCKROOM_RULES, prepMinutes: 10, prepMaleMinutes: 8, prepFemaleMinutes: null };
    expect(prepMinutesFor(r, 5, 'male')).toBe(5);
    expect(prepMinutesFor(r, null, 'male')).toBe(8);
    expect(prepMinutesFor(r, undefined, 'female')).toBe(10);
    expect(prepMinutesFor(DEFAULT_CLOCKROOM_RULES, null, 'female')).toBe(10);
  });
});

describe('准备中的倒计时', () => {
  const now = Date.parse('2026-12-08T10:00:00Z');
  it('只有待上钟、带准备截止的才有；不到一分钟也写还剩 1 分钟，过了写超时', () => {
    expect(prepText({ status: 'serving', prepUntil: '2026-12-08T10:05:00Z' }, now)).toBeNull();
    expect(prepText({ status: 'waiting', prepUntil: null }, now)).toBeNull();
    expect(prepText({ status: 'waiting' }, now)).toBeNull();
    expect(prepText({ status: 'waiting', prepUntil: '2026-12-08T10:10:00Z' }, now)).toBe('准备中 · 还剩 10 分钟');
    expect(prepText({ status: 'waiting', prepUntil: '2026-12-08T10:00:20Z' }, now)).toBe('准备中 · 还剩 1 分钟');
    expect(prepText({ status: 'waiting', prepUntil: '2026-12-08T10:00:00Z' }, now)).toBe('准备超时 1 分钟');
    expect(prepText({ status: 'waiting', prepUntil: '2026-12-08T09:57:00Z' }, now)).toBe('准备超时 3 分钟');
  });
});

describe('钟房「待上钟」页签的准备期', () => {
  const now = Date.parse('2026-12-08T10:00:00Z');
  const techs = [{ id: 1, busy: null }];
  it('准备期派的按准备截止算晚不晚、写倒计时；不是准备期派的照旧按派了几分钟', () => {
    expect(waitingLook({ technicianId: 1, createdAt: '2026-12-08T09:52:00Z', prepUntil: '2026-12-08T10:02:00Z' }, techs, now)).toEqual({
      queued: false,
      waited: 8,
      late: false,
      prep: '准备中 · 还剩 2 分钟',
    });
    expect(waitingLook({ technicianId: 1, createdAt: '2026-12-08T09:48:00Z', prepUntil: '2026-12-08T09:58:00Z' }, techs, now)).toMatchObject({ late: true, prep: '准备超时 2 分钟' });
    expect(waitingLook({ technicianId: 1, createdAt: '2026-12-08T09:52:00Z', prepUntil: null }, techs, now)).toEqual({ queued: false, waited: 8, late: true });
  });
});

describe('项目时长与钟型', () => {
  it('「70 分钟 · 单钟」；没标钟型只写分钟；没填时长写待补', () => {
    expect(itemDurationText({ durationMinutes: 70, clockKind: 'single' })).toBe('70 分钟 · 单钟');
    expect(itemDurationText({ durationMinutes: 90, clockKind: 'double' })).toBe('90 分钟 · 双钟');
    expect(itemDurationText({ durationMinutes: 60 })).toBe('60 分钟');
    expect(itemDurationText({ durationMinutes: null, clockKind: 'single' })).toBe('时长待补');
  });
});

describe('分类的数字快捷键（TK14、TK19）', () => {
  const items = [
    { name: '瑞典', category: 'SPA身体' },
    { name: '修脚', category: '足疗采耳' },
    { name: '搓背', category: '助浴' },
    { name: '泰式', category: 'SPA身体' },
  ];
  const tabs = itemCategoryTabs(items);

  it('没设过的按分类先后 1–9；设过的按设的，没列的分类没有键', () => {
    const auto = categoryHotkeyMap(tabs, {});
    expect(tabs.map((t) => auto.get(t.key))).toEqual(['1', '2', '3']);
    expect(categoryHotkeyMap(tabs, null).size).toBe(3);
    const set = categoryHotkeyMap(tabs, { 助浴: '1', SPA身体: '5' });
    expect(set.get('item:助浴')).toBe('1');
    expect(set.get('item:SPA身体')).toBe('5');
    expect(set.has('item:足疗采耳')).toBe(false);
  });

  it('「/数字」（全角也行）只列那一类；没有这个键的列空；别的输入不当快捷键', () => {
    expect(itemsByHotkey('/1', items, {})!.items.map((i) => i.name)).toEqual(['瑞典', '泰式']);
    expect(itemsByHotkey('／ 3', items, {})).toEqual({ name: '助浴', items: [items[2]] });
    expect(itemsByHotkey('/5', items, { SPA身体: '5' })!.name).toBe('SPA身体');
    expect(itemsByHotkey('/9', items, {})).toEqual({ name: null, items: [] });
    expect(itemsByHotkey('1', items, {})).toBeNull();
    expect(itemsByHotkey('/0', items, {})).toBeNull();
    expect(itemsByHotkey('/12', items, {})).toBeNull();
  });
});

describe('正式表（TK15、TK16）', () => {
  it('名称不重复（不管空格与全角半角括号）；分类都在九类里；时长与钟型对得上（≤ 70 单钟，80、90 双钟）', () => {
    const keys = TANGQI_ITEMS.map((o) => officialNameKey(o.name));
    expect(new Set(keys).size).toBe(keys.length);
    for (const o of TANGQI_ITEMS) {
      expect(TANGQI_CATEGORIES).toContain(o.category);
      if (o.minutes !== null) expect(o.clockKind).toBe(o.minutes <= 70 ? 'single' : 'double');
      if (o.premium !== null) expect(o.premium).toBeGreaterThanOrEqual(o.professional!);
    }
    expect(officialNameKey('瑞典式 深度舒压SPA（单）')).toBe(officialNameKey('瑞典式深度舒压SPA(单)'));
  });

  it('缺时长与价格的标待补；「古法艾灸」按中医', () => {
    const yisuo = TANGQI_ITEMS.find((o) => o.name.includes('伊索清颜修面护理'))!;
    expect(yisuo).toMatchObject({ minutes: null, professional: null });
    expect(yisuo.note).not.toBe('');
    expect(TANGQI_ITEMS.find((o) => o.name.includes('古法艾灸'))!.category).toBe('中医');
  });
});

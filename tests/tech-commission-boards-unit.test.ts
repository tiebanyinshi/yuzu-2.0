// 技师提成板块升级纯单元测试（TK21–TK22，不要数据库）：
//   · 按钟固定板块（unit: 'clock'）计提、两档/不分等级、多钟、扩钟叠加 callBonus、minutes === null；
//   · describePerMinute 区分纯按分钟（按分钟：）与混配（按板块：），按板块显示 /分钟 或 /钟；
//   · tangqiMinutePreset 过滤已停用/已删除项目，不把旧分类名塞进预设；
//   · unboardedItems 在「按项目分别归」模式下的表现；
//   · PerMinuteEditor 草稿转换（toMinuteDraft / fromMinuteDraft）的已删分类清洗与单价上限校验。

import { describe, expect } from 'vitest';
import { test } from './steps';
import {
  boardUnitOf,
  DEFAULT_COMMISSION_RULES,
  describePerMinute,
  lineCommission,
  MAX_CLOCK_BOARD_RATE,
  MAX_MINUTE_RATE,
  tangqiMinutePreset,
  unboardedItems,
  type CommissionRules,
  type PerMinuteRules,
} from '../src/shared/clockroom';
import type { ItemRoomGroupOption } from '../src/shared/item-room-groups';
import type { ServiceItem } from '../src/shared/types';
import { fromMinuteDraft, toMinuteDraft } from '../src/client/features/admin/PerMinuteEditor';

const GROUPS: ItemRoomGroupOption[] = [
  { id: 10, name: 'SPA', sortOrder: 1, venueScope: 'room', guestDisplayName: null, giftEligible: true, hotkey: '1', productCategoryCode: 'AM-01' },
  { id: 11, name: '足疗采耳', sortOrder: 2, venueScope: 'room', guestDisplayName: null, giftEligible: true, hotkey: '2', productCategoryCode: 'AM-02' },
  { id: 12, name: '泡池助浴', sortOrder: 3, venueScope: 'pool_bath', guestDisplayName: null, giftEligible: false, hotkey: null, productCategoryCode: 'AM-03' },
];

const mkItem = (overrides: Partial<ServiceItem> & Pick<ServiceItem, 'id' | 'name' | 'category'>): ServiceItem => ({
  price: 29800,
  prices: [{ tier: 'professional', price: 29800 }],
  durationMinutes: 60,
  gender: null,
  strength: null,
  essentialOil: false,
  heatTherapy: false,
  popular: false,
  technicianRequired: true,
  roomCategoryIds: [],
  roomSpaceIds: [],
  note: '',
  active: true,
  sortOrder: 1,
  catalogCategory: null,
  catalogCode: null,
  ...overrides,
});

describe('TK22：提成板块支持按分钟与按钟固定混配', () => {
  const mixedPerMinute: PerMinuteRules = {
    boards: [
      { key: 'spa', name: 'SPA·采耳·中医', professional: 190, premium: 210 },
      { key: 'foot_clock', name: '足疗固定', unit: 'clock', professional: 8000, premium: 10000 },
      { key: 'bath_clock', name: '搓澡固定', unit: 'clock', professional: 6000, premium: 6000 },
    ],
    categoryIds: { '10': 'spa', '12': 'bath_clock' },
    categories: { SPA: 'spa', 泡池助浴: 'bath_clock' },
    items: { '201': 'foot_clock', '202': 'spa' },
  };

  const v2Rules: CommissionRules = {
    ...DEFAULT_COMMISSION_RULES,
    calcVersion: 2,
    base: { kind: 'fixed', perClock: { professional: 5000, premium: 6000 } },
    designatedBonus: 1500,
    callBonus: 3000,
    items: {},
    perMinute: mixedPerMinute,
  };

  test('按钟固定板块计提、扩钟叠加与不依赖实际分钟', async ({ step }) => {
    await step('boardUnitOf 缺省为 minute，显式 clock 为 clock', () => {
      expect(boardUnitOf({ unit: undefined })).toBe('minute');
      expect(boardUnitOf({ unit: 'minute' })).toBe('minute');
      expect(boardUnitOf({ unit: 'clock' })).toBe('clock');
    });

    await step('按钟固定板块按 钟数 × 单价 算，minutes 恒为 null，即便传入 null / 0 / 90 分钟也照算', () => {
      // 专业档 1 钟，minutes 为 null
      const pro = lineCommission(v2Rules, {
        itemId: 201,
        roomGroupId: 11,
        tier: 'professional',
        quantity: 1,
        amount: 29800,
        callType: 'rotation',
        category: '足疗采耳',
        minutes: null,
      });
      expect(pro).toEqual({
        base: 8000,
        bonus: 0,
        formula: '1 钟 × ¥80.00（足疗固定 · 专业）= ¥80.00',
        minutes: null,
        board: '足疗固定',
      });

      // 资深档 2 钟，minutes 为 0（漏起钟也按钟数算），点钟不加 designatedBonus
      const pre = lineCommission(v2Rules, {
        itemId: 201,
        roomGroupId: 11,
        tier: 'premium',
        quantity: 2,
        amount: 79600,
        callType: 'designated',
        category: '足疗采耳',
        minutes: 0,
      });
      expect(pre).toEqual({
        base: 20000,
        bonus: 0,
        formula: '2 钟 × ¥100.00（足疗固定 · 资深）= ¥200.00',
        minutes: null,
        board: '足疗固定',
      });

      // 专业与资深同价：公式显示「不分等级」，且不把 45 分钟写入 minutes
      const flat = lineCommission(v2Rules, {
        itemId: 301,
        roomGroupId: 12,
        tier: 'premium',
        quantity: 1,
        amount: 19800,
        callType: 'rotation',
        category: '泡池助浴',
        minutes: 45,
      });
      expect(flat).toEqual({
        base: 6000,
        bonus: 0,
        formula: '1 钟 × ¥60.00（搓澡固定 · 不分等级）= ¥60.00',
        minutes: null,
        board: '搓澡固定',
      });
    });

    await step('按钟固定板块在 v2 下同样叠加扩钟提成（callBonus × quantity），历史 v1 不叠加', () => {
      const callV2 = lineCommission(v2Rules, {
        itemId: 201,
        roomGroupId: 11,
        tier: 'professional',
        quantity: 2,
        amount: 59600,
        callType: 'call',
        category: '足疗采耳',
        minutes: 0,
      });
      expect(callV2).toEqual({
        base: 16000,
        bonus: 6000,
        formula: '2 钟 × ¥80.00（足疗固定 · 专业）= ¥160.00 + 扩钟提成 2 × ¥30.00 = ¥220.00',
        minutes: null,
        board: '足疗固定',
      });

      const callV1 = lineCommission(
        { ...v2Rules, calcVersion: undefined },
        {
          itemId: 201,
          roomGroupId: 11,
          tier: 'professional',
          quantity: 1,
          amount: 29800,
          callType: 'call',
          category: '足疗采耳',
          minutes: 0,
        },
      );
      expect(callV1).toMatchObject({ base: 8000, bonus: 0, minutes: null });
    });

    await step('同分类下另一项目归按分钟板块仍按实际分钟计提', () => {
      const minLine = lineCommission(v2Rules, {
        itemId: 202,
        roomGroupId: 11,
        tier: 'professional',
        quantity: 1,
        amount: 29800,
        callType: 'rotation',
        category: '足疗采耳',
        minutes: 70,
      });
      expect(minLine).toEqual({
        base: 13300,
        bonus: 0,
        formula: '70 分钟 × ¥1.90（SPA·采耳·中医 · 专业）= ¥133.00',
        minutes: 70,
        board: 'SPA·采耳·中医',
      });
    });

    await step('describePerMinute：纯按分钟保持「按分钟：」，含按钟板块切为「按板块：」并标出 /分钟 与 /钟', () => {
      const onlyMin: PerMinuteRules = {
        boards: [
          { key: 'spa', name: 'SPA', professional: 190, premium: 210 },
          { key: 'bath', name: '助浴', professional: 150, premium: 150 },
        ],
        categories: {},
        items: {},
      };
      expect(describePerMinute(onlyMin, 0)).toBe('按分钟：SPA 专业 ¥1.90 · 资深 ¥2.10/分钟；助浴 ¥1.50/分钟');
      expect(describePerMinute(mixedPerMinute, 3000)).toBe('按板块：SPA·采耳·中医 专业 ¥1.90 · 资深 ¥2.10/分钟；足疗固定 专业 ¥80.00 · 资深 ¥100.00/钟；搓澡固定 ¥60.00/钟；扩钟提成另加 ¥30.00/钟');
    });
  });
});

describe('TK21：停用旧分类隔离、按项目分别归待配提醒与草稿清洗', () => {
  test('tangqiMinutePreset 过滤停用/已删项目，unboardedItems 准确识别「按项目分别归」里待配项', async ({ step }) => {
    const items = [
      mkItem({ id: 1, name: '瑞典按摩', category: 'SPA', roomGroupId: 10, active: true }),
      mkItem({ id: 2, name: '精致采耳', category: '足疗采耳', roomGroupId: 11, active: true }),
      mkItem({ id: 3, name: '腿部经络疏通', category: '足疗采耳', roomGroupId: 11, active: true }),
      mkItem({ id: 4, name: '经典搓背', category: '泡池助浴', roomGroupId: 12, active: true }),
      // 历史已停用与已删除项目的旧分类名，绝不应污染预设
      mkItem({ id: 5, name: '老式SPA', category: 'SPA身体', roomGroupId: null, active: false }),
      mkItem({ id: 6, name: '旧头疗坐洗', category: '头疗房', roomGroupId: null, active: true, deleted: true }),
    ];

    await step('tangqiMinutePreset 只按正式分类和在用项目生成，不带出已停用老分类与已删单品例外', () => {
      const preset = tangqiMinutePreset(items, GROUPS);
      expect(preset.categoryIds).toEqual({ '10': 'spa', '11': 'spa', '12': 'bath' });
      expect(preset.categories).toEqual({ SPA: 'spa', 足疗采耳: 'spa', 泡池助浴: 'bath' });
      expect(preset.categories).not.toHaveProperty('SPA身体');
      expect(preset.categories).not.toHaveProperty('头疗房');
      expect(preset.items).toEqual({ '3': 'care' });
      expect(preset.items).not.toHaveProperty('6');
    });

    await step('分类设为「按项目分别归（不设整类默认）」时，未配项与新加项自动进入 unboardedItems 提醒', () => {
      const perItemRule: PerMinuteRules = {
        boards: [
          { key: 'spa', name: 'SPA', professional: 190, premium: 210 },
          { key: 'care', name: '足疗', unit: 'clock', professional: 6000, premium: 7000 },
        ],
        categoryIds: { '10': 'spa' },
        categories: { SPA: 'spa' },
        items: { '2': 'spa' }, // 足疗采耳（id=11）不设整类默认，只配了 id=2；id=3 未配，id=4（泡池助浴）未配
      };
      expect(unboardedItems(perItemRule, items).map((i) => i.id)).toEqual([3, 4]);
    });
  });

  test('PerMinuteEditor 草稿转换自动清洗已删分类与脏旧分类名，并校验按分钟/按钟上限', async ({ step }) => {
    const activeItems = [
      mkItem({ id: 1, name: '瑞典按摩', category: 'SPA', roomGroupId: 10, active: true }),
      mkItem({ id: 9, name: '孤儿在用项目', category: '临设类', roomGroupId: null, active: true }),
    ];

    await step('toMinuteDraft 自动剔除已删除分类 ID 并保留 unit', () => {
      const raw: PerMinuteRules = {
        boards: [
          { key: 'spa', name: 'SPA', professional: 190, premium: 210 },
          { key: 'bath', name: '助浴固定', unit: 'clock', professional: 6000, premium: 6000 },
        ],
        categoryIds: { '10': 'spa', '999': 'bath' }, // 999 已删
        categories: { SPA: 'spa', 已删空分类: 'bath', 旧停用分类: 'spa', 临设类: 'spa' },
        items: { '1': 'bath' },
      };
      const draft = toMinuteDraft(raw, GROUPS);
      expect(draft.boards.map((b) => [b.key, b.unit])).toEqual([
        ['spa', 'minute'],
        ['bath', 'clock'],
      ]);
      expect(draft.categoryIds).toEqual({ '10': 'spa' });

      const built = fromMinuteDraft(draft, GROUPS, activeItems);
      expect(typeof built).not.toBe('string');
      if (typeof built !== 'string') {
        expect(built.categoryIds).toEqual({ '10': 'spa' });
        // 只保留正式分类映射 + 真正在用未归类项目分类，已删与停用旧分类名全部清掉
        expect(built.categories).toEqual({ SPA: 'spa', 临设类: 'spa' });
        expect(built.boards[0]).not.toHaveProperty('unit');
        expect(built.boards[1]).toMatchObject({ key: 'bath', unit: 'clock', professional: 6000 });
      }
    });

    await step('categoryIds 为空或不完整但 categories 带有效正式分类名映射时，toMinuteDraft / fromMinuteDraft 均回填不静默丢失', () => {
      const partialRaw: PerMinuteRules = {
        boards: [
          { key: 'spa', name: 'SPA', professional: 190, premium: 210 },
          { key: 'bath', name: '助浴固定', unit: 'clock', professional: 6000, premium: 6000 },
        ],
        categoryIds: { '10': 'spa' },
        categories: { SPA: 'spa', 足疗采耳: 'spa', 泡池助浴: 'bath', 脏旧分类: 'spa' },
        items: {},
      };
      const draft = toMinuteDraft(partialRaw, GROUPS);
      expect(draft.categoryIds).toEqual({ '10': 'spa', '11': 'spa', '12': 'bath' });
      const built = fromMinuteDraft(draft, GROUPS, activeItems);
      expect(typeof built).not.toBe('string');
      if (typeof built !== 'string') {
        expect(built.categoryIds).toEqual({ '10': 'spa', '11': 'spa', '12': 'bath' });
        expect(built.categories).toEqual({ SPA: 'spa', 足疗采耳: 'spa', 泡池助浴: 'bath' });
      }

      // 空 categoryIds 直接经 fromMinuteDraft 也能回填正式分类 ID
      const emptyIdsDraft = {
        boards: [{ key: 'spa', name: 'SPA', unit: 'minute' as const, professional: '1.90', premium: '2.10' }],
        categoryIds: {},
        categories: { SPA: 'spa', 脏旧分类: 'spa' },
        items: [],
      };
      const builtFromEmpty = fromMinuteDraft(emptyIdsDraft, GROUPS, activeItems);
      expect(typeof builtFromEmpty).not.toBe('string');
      if (typeof builtFromEmpty !== 'string') {
        expect(builtFromEmpty.categoryIds).toEqual({ '10': 'spa' });
        expect(builtFromEmpty.categories).toEqual({ SPA: 'spa' });
      }
    });

    await step('fromMinuteDraft 按计费方式分别校验上限（按分钟 ≤ MAX_MINUTE_RATE，按钟 ≤ MAX_CLOCK_BOARD_RATE）', () => {
      const overMin = fromMinuteDraft(
        {
          boards: [{ key: 'b1', name: 'SPA', unit: 'minute', professional: String((MAX_MINUTE_RATE + 1) / 100), premium: '2.00' }],
          categoryIds: {},
          categories: {},
          items: [],
        },
        GROUPS,
        activeItems,
      );
      expect(typeof overMin).toBe('string');
      expect(overMin).toContain('专业每分钟金额过大');

      const validClock = fromMinuteDraft(
        {
          boards: [{ key: 'b1', name: '足疗固定', unit: 'clock', professional: '150.00', premium: '180.00' }],
          categoryIds: {},
          categories: {},
          items: [],
        },
        GROUPS,
        activeItems,
      );
      expect(typeof validClock).not.toBe('string');

      const overClock = fromMinuteDraft(
        {
          boards: [{ key: 'b1', name: '足疗固定', unit: 'clock', professional: String((MAX_CLOCK_BOARD_RATE + 1) / 100), premium: '180.00' }],
          categoryIds: {},
          categories: {},
          items: [],
        },
        GROUPS,
        activeItems,
      );
      expect(typeof overClock).toBe('string');
      expect(overClock).toContain('专业每钟金额过大');
    });
  });
});

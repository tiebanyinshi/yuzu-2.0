// 技师项目与提成 12.08 第 1 批的共享算法（不要数据库）：分钟分配、按分钟的计算式、正式表预设、点钟排位的时机、等级叫法。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import {
  commissionMinutes,
  DEFAULT_COMMISSION_RULES,
  DEFAULT_CLOCKROOM_RULES,
  designatedToEndAt,
  isHalfClock,
  lineCommission,
  splitMinutes,
  tangqiMinutePreset,
  unboardedItems,
} from '../src/shared/clockroom';
import { gradeLabel, gradeName, isTechGrade, tierLabelsOf } from '../src/shared/technicians';
import { lineMinutes, sessionMinutes, type CommissionLine } from '../src/server/modules/commission';

const rules = { ...DEFAULT_COMMISSION_RULES, perMinute: tangqiMinutePreset([]) };
rules.perMinute.categories = { SPA身体: 'spa', 足部疗愈: 'care', 助浴: 'bath' };

test('分钟分配（TK6）', async ({ step }) => {
  await step('合计等于实际分钟；按计划分钟的比例，余数按小数部分从大到小补', () => {
    expect(splitMinutes(181, [90, 90])).toEqual([91, 90]);
    expect(splitMinutes(100, [60, 30])).toEqual([67, 33]);
    expect(splitMinutes(0, [60, 30])).toEqual([0, 0]);
    expect(splitMinutes(7, [0, 0, 0])).toEqual([3, 2, 2]);
    expect(splitMinutes(10, [])).toEqual([]);
    for (const [a, p] of [
      [125, [45, 45, 30]],
      [1, [60, 60]],
      [59, [90]],
    ] as const)
      expect(splitMinutes(a, p).reduce((x, y) => x + y, 0)).toBe(a);
  });
  await step('钟单的实际分钟四舍五入；没上钟的 0；没下钟的算到结账那一刻', () => {
    expect(sessionMinutes('2026-12-08T10:00:00Z', '2026-12-08T11:10:29Z', '2026-12-08T12:00:00Z')).toBe(70);
    expect(sessionMinutes('2026-12-08T10:00:00Z', '2026-12-08T11:10:30Z', '2026-12-08T12:00:00Z')).toBe(71);
    expect(sessionMinutes(null, null, '2026-12-08T12:00:00Z')).toBe(0);
    expect(sessionMinutes('2026-12-08T11:00:00Z', null, '2026-12-08T11:45:00Z')).toBe(45);
  });
  await step('算提成用几分钟（JD2）：封顶、改小、补录各算各的；取不到计划分钟的不封顶', () => {
    const at = (actual: number, extra: { sessionPlanned?: number | null; adjustedMinutes?: number | null } = {}) => ({
      startedAt: '2026-12-08T00:00:00Z',
      endedAt: new Date(Date.parse('2026-12-08T00:00:00Z') + actual * 60_000).toISOString(),
      sessionPlanned: 60,
      ...extra,
    });
    const used = (c: ReturnType<typeof at>, cap: boolean) => commissionMinutes(c, '2026-12-09T00:00:00Z', cap).minutes;
    expect([45, 60, 70, 71, 600].map((m) => used(at(m), true))).toEqual([45, 60, 70, 70, 70]);
    expect([45, 60, 70, 71, 600].map((m) => used(at(m), false))).toEqual([45, 60, 70, 71, 600]);
    expect([null, undefined, 0].map((p) => used(at(600, { sessionPlanned: p }), true))).toEqual([600, 600, 600]);
    // 改小：新旧规则都按改过的；改成比封顶还多的仍封顶；比实际还多的不认
    expect([true, false].map((cap) => used(at(600, { adjustedMinutes: 65 }), cap))).toEqual([65, 65]);
    expect([true, false].map((cap) => used(at(600, { adjustedMinutes: 100 }), cap))).toEqual([70, 100]);
    expect(used(at(50, { adjustedMinutes: 90 }), true)).toBe(50);
    // 漏起钟补录的是负责人核过的数，不封顶；没补录的 0
    expect(used(at(0, { adjustedMinutes: 90 }), true)).toBe(90);
    expect(used(at(0), true)).toBe(0);
  });
  await step('同一次结账、同一张钟单的几条按计划分钟分；没有钟单的按计划分钟；冲回与结账一样', () => {
    const base: CommissionLine = {
      sign: 1,
      checkoutId: 1,
      checkoutNo: 'K1',
      checkoutAt: '2026-12-08T12:00:00Z',
      businessDate: '2026-12-08',
      tagCode: 'A1',
      technicianId: 1,
      itemId: 1,
      name: '足疗',
      tier: 'standard',
      quantity: 1,
      amount: 12800,
      callType: 'rotation',
      extension: false,
      star: null,
      storeId: 1,
      lineId: 1,
      sessionId: 9,
      category: '足部疗愈',
      duration: 90,
      startedAt: '2026-12-08T09:00:00Z',
      endedAt: '2026-12-08T12:01:00Z',
    };
    const lines = [base, { ...base, lineId: 2, extension: true }, { ...base, lineId: 3, sessionId: null, quantity: 2, duration: 60 }, { ...base, sign: -1 as const, lineId: 1 }];
    expect(lineMinutes(lines)).toEqual([91, 90, 120, 181]);
  });
});

test('按分钟的计算式', async ({ step }) => {
  await step('资深档用资深价；专业档与单价项目用专业价；助浴不分等级；点钟、扩钟不另加', () => {
    const line = { itemId: 1, quantity: 1, amount: 39800, star: null, category: 'SPA身体', minutes: 70 };
    expect(lineCommission(rules, { ...line, tier: 'professional', callType: 'designated' })).toEqual({
      base: 13300,
      bonus: 0,
      formula: '70 分钟 × ¥1.90（SPA·采耳·中医 · 专业）= ¥133.00',
      minutes: 70,
      board: 'SPA·采耳·中医',
    });
    expect(lineCommission(rules, { ...line, tier: 'premium', callType: 'call' }).base).toBe(14700);
    expect(lineCommission(rules, { ...line, tier: 'standard', callType: 'rotation', category: '足部疗愈' }).base).toBe(9800);
    expect(lineCommission(rules, { ...line, tier: 'premium', callType: 'rotation', category: '助浴', minutes: 40 }).formula).toBe('40 分钟 × ¥1.50（助浴 · 不分等级）= ¥60.00');
  });
  await step('没归板块的项目照原规则算、不加奖励（TK5）；不按分钟的版本照旧加点钟奖励', () => {
    const line = { itemId: 1, tier: null, quantity: 1, amount: 10000, callType: 'designated' as const, category: '小商品', minutes: 30 };
    expect(lineCommission(rules, line)).toMatchObject({ base: 4000, bonus: 0, formula: '¥100.00 × 40% = ¥40.00（没归板块，按原规则）' });
    expect(lineCommission(DEFAULT_COMMISSION_RULES, line)).toMatchObject({ base: 4000, bonus: 1000, formula: '¥100.00 × 40% = ¥40.00 + 点钟 1 × ¥10.00' });
    expect(lineCommission(rules, { ...line, category: 'SPA身体', minutes: null })).toMatchObject({ bonus: 0, minutes: null });
  });
});

describe('按正式表填好', () => {
  it('分类整类归；足疗采耳里两个足疗师项目、头疗里坐洗单独归；只带出店里有的分类', () => {
    const items = [
      { id: 1, name: '精致采耳', category: '足疗采耳', technicianRequired: true, active: true },
      { id: 2, name: '腿部经络疏通', category: '足疗采耳', technicianRequired: true, active: true },
      { id: 3, name: '精致修脚', category: '足疗采耳', technicianRequired: true, active: true },
      { id: 4, name: '坐洗（女）', category: '头疗', technicianRequired: true, active: true },
      { id: 5, name: '头部疗愈', category: '头疗', technicianRequired: true, active: true },
      { id: 6, name: '全身搓澡', category: '助浴', technicianRequired: true, active: true },
      { id: 7, name: '没分类的', category: '其他', technicianRequired: true, active: true },
      { id: 8, name: '可乐', category: '饮品', technicianRequired: false, active: true },
    ];
    const p = tangqiMinutePreset(items);
    expect(p.boards.map((b) => [b.key, b.professional, b.premium])).toEqual([
      ['spa', 190, 210],
      ['care', 140, 160],
      ['bath', 150, 150],
    ]);
    expect(p.categories).toEqual({ 足疗采耳: 'spa', 头疗: 'spa', 助浴: 'bath' });
    expect(p.items).toEqual({ '2': 'care', '3': 'care', '4': 'bath' });
    expect(unboardedItems(p, items).map((i) => i.id)).toEqual([7]);
  });
});

test('双钟项目加单钟算半钟（JD3）', async ({ step }) => {
  await step('要加的分钟比项目时长短才是半钟：单钟项目整个再加、加双钟、没记的老明细都按整钟', () => {
    expect(isHalfClock({ clockExtendMode: 'single', plannedMinutes: 45, duration: 90, quantity: 1 })).toBe(true);
    expect(isHalfClock({ clockExtendMode: 'single', plannedMinutes: 90, duration: 90, quantity: 2 })).toBe(true);
    for (const l of [
      { clockExtendMode: 'single', plannedMinutes: 60, duration: 60, quantity: 1 },
      { clockExtendMode: 'double', plannedMinutes: 90, duration: 90, quantity: 1 },
      { clockExtendMode: null, plannedMinutes: null, duration: 90, quantity: 1 },
      { clockExtendMode: 'single', plannedMinutes: 45, duration: null, quantity: 1 },
    ])
      expect(isHalfClock(l)).toBe(false);
  });
  await step('全店每钟固定、点钟奖励折半，按比例的不再折；以前保存的版本（1、2）照旧一整钟', () => {
    const line = { itemId: 9, tier: 'professional' as const, quantity: 1, amount: 20_000, callType: 'designated' as const, halfClock: true };
    const fixed = (calcVersion?: 1 | 2 | 3) => {
      const c = lineCommission({ base: { kind: 'fixed', perClock: { professional: 5001 } }, designatedBonus: 1000, items: {}, calcVersion }, line);
      return [c.base, c.bonus, c.formula];
    };
    expect(fixed(3)).toEqual([2501, 500, '0.5 钟 × ¥50.01 = ¥25.01 + 点钟 0.5 × ¥10.00（加单钟算半钟）']);
    for (const v of [undefined, 1, 2] as const) expect(fixed(v)).toEqual([5001, 1000, '1 钟 × ¥50.01 = ¥50.01 + 点钟 1 × ¥10.00']);
    expect(lineCommission({ base: { kind: 'percent', rateBp: 2000 }, designatedBonus: 0, items: {}, calcVersion: 3 }, line)).toMatchObject({ base: 4000, bonus: 0, formula: '¥200.00 × 20% = ¥40.00' });
  });
});

test('点钟排位与等级叫法', async ({ step }) => {
  await step('「与轮钟相同」跟着轮钟的时机（新默认）；原来的几项照旧', () => {
    expect(DEFAULT_CLOCKROOM_RULES).toMatchObject({ afterDesignated: 'rotation', extensionAsDesignated: false });
    expect(designatedToEndAt(DEFAULT_CLOCKROOM_RULES)).toBe('dispatch');
    expect(designatedToEndAt({ afterRotation: 'finish', afterDesignated: 'rotation' })).toBe('finish');
    expect(designatedToEndAt({ afterRotation: 'dispatch', afterDesignated: 'finish' })).toBe('finish');
    expect(designatedToEndAt({ afterRotation: 'dispatch', afterDesignated: 'end' })).toBe('dispatch');
    expect(designatedToEndAt({ afterRotation: 'dispatch', afterDesignated: 'keep' })).toBeNull();
  });
  await step('等级只有专业、资深；旧「标准」写待改；技师项目的价格档叫资深，菜品照旧叫优选', () => {
    expect(isTechGrade('standard')).toBe(false);
    expect(gradeName('premium')).toBe('资深');
    expect(gradeName('standard')).toBe('标准（待改）');
    expect(gradeLabel('professional')).toBe('专业技师');
    expect(tierLabelsOf({ technicianRequired: true }).premium).toBe('资深');
    expect(tierLabelsOf({ technicianRequired: false }).premium).toBe('优选');
  });
});

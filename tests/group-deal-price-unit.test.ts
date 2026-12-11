// 店主 2026-12-11 团队预订的每人成交价、保底人数与总价确认单（docs/GROUP_DEAL_PRICE.md；PENDING_DECISIONS TD1–TD11）：不要数据库的一半——
// 折扣写法、预计总价 = 成交价 × max(预计人数, 保底人数)、确认单写什么。

import { describe, expect, it } from 'vitest';
import { bookingQuote, confirmationSheet, dealPriceText, discountRateText, EMPTY_COVER_RULES, type GroupQuotaLine } from '../src/shared/group-reception';

const LINES: GroupQuotaLine[] = [
  { kind: 'ticket', refId: 1, tier: null, name: '门票 · 不含餐', qty: 1, unitCents: 49900 },
  { kind: 'item', refId: 11, tier: 'professional', name: '瑞典舒压（专业）', qty: 1, unitCents: 38900 },
  { kind: 'item', refId: 21, tier: 'standard', name: '搓背', qty: 1, unitCents: 5800 },
];
/** 门市价每人 ¥946（方案里的例子） */
const LIST = 94600;
const rules = { ...EMPTY_COVER_RULES, lines: LINES };

describe('折扣写法', () => {
  it('成交价 / 门市价，一位小数，整数折不写小数；没打折为空', () => {
    expect(discountRateText(66000, LIST)).toBe('7 折');
    expect(discountRateText(68800, LIST)).toBe('7.3 折');
    expect(discountRateText(LIST, LIST)).toBeNull();
    expect(discountRateText(LIST + 1, LIST)).toBeNull();
    expect(discountRateText(0, 0)).toBeNull();
    expect(dealPriceText(66000, LIST)).toBe('每人 ¥660.00（门市价 ¥946.00，7 折）');
    expect(dealPriceText(LIST, LIST)).toBe('每人 ¥946.00');
  });
});

describe('预计总价（bookingQuote）', () => {
  it('成交价 × max(预计人数, 保底人数)；最低 = 成交价 × 保底人数', () => {
    expect(bookingQuote({ dealPriceCents: 66000, minCount: 18, expectedCount: 20, rules })).toEqual({
      listCents: LIST,
      dealCents: 66000,
      saveCents: LIST - 66000,
      rateText: '7 折',
      expectedCount: 20,
      minCount: 18,
      billedCount: 20,
      estimateCents: 66000 * 20,
      minimumCents: 66000 * 18,
    });
    expect(bookingQuote({ dealPriceCents: 66000, minCount: 18, expectedCount: 18, rules })!.estimateCents).toBe(66000 * 18);
    const noMin = bookingQuote({ dealPriceCents: 66000, minCount: null, expectedCount: 15, rules })!;
    expect([noMin.billedCount, noMin.estimateCents, noMin.minimumCents]).toEqual([15, 66000 * 15, null]);
  });

  it('没选清单套餐、没有成交价的没有报价', () => {
    expect(bookingQuote({ dealPriceCents: null, minCount: null, expectedCount: 5, rules })).toBeNull();
    expect(bookingQuote({ dealPriceCents: 1000, minCount: null, expectedCount: 5, rules: EMPTY_COVER_RULES })).toBeNull();
  });
});

describe('确认单写什么（confirmationSheet）', () => {
  const booking = {
    bookingNo: 'GB20261211001',
    businessDate: '2026-12-20',
    teamName: '柚子科技年会',
    leaderName: '王总',
    leaderPhone: '13800000000',
    expectedCount: 20,
    packageName: '温泉畅享',
    payMode: 'all_master' as const,
    rules,
    dealPriceCents: 66000,
    minCount: 18,
    extras: ['包房 1 间，赠送', 'PS5 2 小时'],
    specialRequirements: '要两间包房',
  };
  const o = { storeName: '柚子温泉', operatorName: '管家小李', generatedAt: '2026/12/11 19:30' };

  it('套餐、每人门市价与成交价、人数与保底、预计与最低总价、附加优惠、结算说明（含服务费、没用完不退）', () => {
    const s = confirmationSheet(booking, o);
    const row = (label: string) => s.rows.find((r) => r.label === label)?.value;
    expect(s).toMatchObject({ storeName: '柚子温泉', title: '团队预订确认单', extras: ['包房 1 间，赠送', 'PS5 2 小时'], footer: '生成于 2026/12/11 19:30 · 经办 管家小李' });
    expect(row('负责人')).toBe('王总 · 13800000000');
    expect(row('每人含')).toBe('门票 · 不含餐 ×1、瑞典舒压（专业） ×1、搓背 ×1');
    expect(row('每人门市价')).toBe('¥946.00');
    expect(row('每人成交价')).toBe('¥660.00（每人省 ¥286.00，7 折）');
    expect(row('人数')).toBe('预计 20 人 · 保底 18 人');
    expect(row('预计总价')).toBe('¥13,200.00（¥660.00 × 20 人）');
    expect(row('最低总价')).toBe('¥11,880.00（按保底 18 人）');
    expect(row('买单方式')).toBe('全部挂主手牌');
    expect(row('特殊要求')).toBe('要两间包房');
    expect(s.notes).toEqual(['按实到人数结算，不少于保底 18 人。', '套餐每人一份，价格已含服务费；没用完的部分不退。', '套餐外的消费按门市价另计。']);
    expect(s.rows.filter((r) => r.strong).map((r) => r.label)).toEqual(['每人成交价', '预计总价']);
  });

  it('没设保底不写最低总价；没选套餐的只写按实际消费结算', () => {
    const noMin = confirmationSheet({ ...booking, minCount: null }, o);
    expect(noMin.rows.find((r) => r.label === '最低总价')).toBeUndefined();
    expect(noMin.notes[0]).toBe('按实到人数结算。');
    const none = confirmationSheet({ ...booking, packageName: null, rules: EMPTY_COVER_RULES, dealPriceCents: null, minCount: null, extras: [] }, o);
    expect(none.rows.map((r) => r.label)).toEqual(['预订号', '日期', '团队', '负责人', '套餐', '人数', '买单方式', '特殊要求']);
    expect(none.notes).toEqual(['按实际消费结算。']);
  });
});

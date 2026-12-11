// 团队套餐按成交价收（店主 2026-12-11，docs/GROUP_DEAL_PRICE.md 第 5 节）：纯函数的例子。属性用例在 tests/money-properties.test.ts。
import { describe, expect, it } from 'vitest';
import { dealCover, dealLineName, dealMinLineName, dealSettleNote, dealShortfall, dealVisitPlan, type DealCharge } from '../src/shared/group-deal';
import type { GroupQuotaLine } from '../src/shared/group-reception';

// 门市价每人 ¥946：门票（12 小时）¥499 + 瑞典舒压（专业）¥389 + 搓背 ¥58
const quota: GroupQuotaLine[] = [
  { kind: 'ticket', refId: 1, tier: null, name: '门票', qty: 1, unitCents: 49_900 },
  { kind: 'item', refId: 10, tier: 'professional', name: '瑞典舒压（专业）', qty: 1, unitCents: 38_900 },
  { kind: 'item', refId: 11, tier: 'standard', name: '搓背', qty: 1, unitCents: 5_800 },
];
const line = (id: number, refId: number | null, amount: number, extra: Partial<DealCharge> = {}): DealCharge => ({
  ref: `line:${id}`,
  name: `明细 ${id}`,
  quota: { kind: 'item', refId, tier: refId === 10 ? 'professional' : 'standard', quantity: 1, amount },
  ...extra,
});
const ticket = (amount: number, typeId = 1, extra: Partial<DealCharge> = {}): DealCharge => ({
  ref: 'ticket',
  name: '门票',
  quota: { kind: 'ticket', refId: typeId, tier: null, quantity: 1, amount },
  ...extra,
});

describe('团队套餐按成交价收', () => {
  it('套餐内的全部抵掉、套餐外的照收，再收 1 份成交价', () => {
    const p = dealVisitPlan('A01', 66_000, quota, [line(1, 10, 38_900), line(2, 20, 19_800), ticket(49_900)]);
    expect(p.covered.map((c) => [c.ref, c.amount])).toEqual([
      ['line:1', 38_900],
      ['ticket', 49_900],
    ]);
    expect(p.coveredTotal).toBe(88_800);
    expect(p.deal).toBe(66_000);
    // 应收 = 门市价 108,600 − 抵掉 88,800 + 成交价 66,000 = 85,800（套餐 ¥660 + 足疗 ¥198）
    expect(38_900 + 19_800 + 49_900 - p.coveredTotal + p.deal).toBe(85_800);
    expect(p.blockers).toEqual([]);
  });

  it('门票只抵清单上那张票的单价：超时跳档、换了贵的票种，超出的照收', () => {
    expect(dealCover(quota, [ticket(99_800)])).toEqual([49_900]);
    expect(dealCover(quota, [ticket(59_900, 2)])).toEqual([49_900]);
    expect(dealCover(quota, [ticket(39_900, 3)])).toEqual([39_900]);
  });

  it('份数用完了的、换了档的超出部分照收；没用的不退（成交价照收）', () => {
    expect(dealCover(quota, [line(1, 10, 38_900), line(2, 10, 38_900)])).toEqual([38_900, 0]);
    const upgraded: DealCharge = { ref: 'line:3', name: '瑞典舒压（优选）', quota: { kind: 'item', refId: 10, tier: 'premium', quantity: 1, amount: 45_900 } };
    expect(dealCover(quota, [upgraded])).toEqual([38_900]);
    const unused = dealVisitPlan('A02', 66_000, quota, []);
    expect(unused).toEqual({ deal: 66_000, covered: [], coveredTotal: 0, blockers: [] });
  });

  it('抵到的明细打过折、登了团购券的拦下（TD10）；没抵到的打折照常', () => {
    const p = dealVisitPlan('A03', 66_000, quota, [line(1, 10, 38_900, { manual: true }), ticket(49_900, 1, { groupBuy: true }), line(2, 20, 19_800, { manual: true })]);
    expect(p.blockers).toEqual([
      '手牌 A03 的「明细 1」在团队套餐内，不能再打折：先撤销打折再结账',
      '手牌 A03 的「门票」在团队套餐内，不能用团购券：先撤下这张团购券再结账',
    ]);
  });

  it('保底差额：实到不足保底的按差的人数收；没设保底、到够了的为 0', () => {
    expect(dealShortfall(66_000, 15, 18)).toEqual({ count: 3, amount: 198_000 });
    expect(dealShortfall(66_000, 20, 18)).toEqual({ count: 0, amount: 0 });
    expect(dealShortfall(66_000, 3, null)).toEqual({ count: 0, amount: 0 });
  });

  it('行名与结账前的提醒', () => {
    expect(dealLineName('温泉畅享')).toBe('团队套餐 · 温泉畅享（1 份）');
    expect(dealLineName(null)).toBe('团队套餐（1 份）');
    expect(dealMinLineName(3)).toBe('团队套餐保底差额（3 人）');
    expect(dealSettleNote({ deal: 66_000, arrived: 15, minCount: 18 })).toBe(
      '团队套餐按成交价 ¥660.00/人收：实到 15 人、保底 18 人，这次收 3 人保底差额 ¥1,980.00。结完这张预订不能再发牌，还有人没到请等人到齐再结',
    );
  });
});

// 1206-10（店主 2026-12-06《1206 需求》第 10 条）团队套餐清单：不要数据库的那一半——按清单的份数算主手牌付多少、超出的自付（每人一份，RE10）。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { rulesOf } from '../src/server/modules/frontdesk/group-cover-rules';
import { quotaCover, quotaText, quotaTotal, teamPayText, type GroupQuotaLine, type QuotaCharge } from '../src/shared/group-reception';

const TICKET: GroupQuotaLine = { kind: 'ticket', refId: 1, tier: null, name: '含餐门票', qty: 1, unitCents: 29900 };
const SPA: GroupQuotaLine = { kind: 'item', refId: 11, tier: 'professional', name: '瑞典舒压（专业）', qty: 1, unitCents: 39800 };
const FOOT: GroupQuotaLine = { kind: 'item', refId: 21, tier: 'standard', name: '足疗', qty: 2, unitCents: 9800 };
const QUOTA = [TICKET, SPA, FOOT];

const item = (refId: number | null, tier: QuotaCharge['tier'], quantity: number, amount: number): QuotaCharge => ({ kind: 'item', refId, tier, quantity, amount });
const ticket = (refId: number, amount: number): QuotaCharge => ({ kind: 'ticket', refId, tier: null, quantity: 1, amount });

describe('预订里的主手牌付款规则', () => {
  it('旧预订没有清单时继续按范围判断，空清单仍按清单判断', () => {
    expect(rulesOf(null)).toStrictEqual({ coverTicket: true, includedItemIds: [], includedCategories: [], selfPayItemIds: [] });
    expect(rulesOf({ coverTicket: false, includedCategories: ['门票'] })).toStrictEqual({ coverTicket: false, includedItemIds: [], includedCategories: ['门票'], selfPayItemIds: [] });
    expect(rulesOf({ lines: [] }).lines).toEqual([]);
  });

  it('清单保留预订时的档位、名称和单价，跳过数量无效的行', () => {
    const rules = rulesOf({ lines: [TICKET, { ...FOOT, qty: 0 }, SPA] });
    expect(rules.lines).toEqual([TICKET, SPA]);
    expect(quotaTotal(rules.lines!)).toBe(69700);
  });
});

describe('套餐清单的合计与文字', () => {
  it('每人套餐价 = 单价 × 数量 之和；一行字写清含什么', () => {
    expect(quotaTotal(QUOTA)).toBe(29900 + 39800 + 2 * 9800);
    expect(quotaText(QUOTA)).toBe('含餐门票 ×1、瑞典舒压（专业） ×1、足疗 ×2');
  });
});

test('按清单的份数挂主手牌、超出的自付（quotaCover）', async ({ step }) => {
  await step('清单里有的、份数之内的全额挂主（打了折的按折后）', () =>
    expect(quotaCover(QUOTA, [ticket(1, 29900), item(11, 'professional', 1, 35000), item(21, 'standard', 2, 19600)])).toEqual([29900, 35000, 19600]),
  );

  await step('超出份数的自付：足疗做了 3 次只挂 2 次；SPA 做了两次只挂一次', () => {
    expect(quotaCover(QUOTA, [item(21, 'standard', 3, 29400)])).toEqual([19600]);
    expect(quotaCover(QUOTA, [item(11, 'professional', 1, 39800), item(11, 'professional', 1, 39800)])).toEqual([39800, 0]);
  });
  await step('菜不按档位对（3d SM11，anyTier）：清单上存的专业档，点的标准照样全额挂主、做法加价也在内；份数照样用完就自付', () => {
    const dish: GroupQuotaLine = { kind: 'item', refId: 31, tier: 'professional', anyTier: true, name: '红烧肉（专业）', qty: 1, unitCents: 1500 };
    expect(quotaCover([dish], [item(31, 'standard', 1, 2500)])).toEqual([2500]);
    expect(quotaCover([dish], [item(31, 'professional', 1, 1500), item(31, 'standard', 1, 2000)])).toEqual([1500, 0]);
    // 没标的（别的项目）照旧：换了档位按清单单价封顶
    expect(quotaCover([{ ...dish, anyTier: undefined }], [item(31, 'standard', 1, 2500)])).toEqual([1500]);
  });
  await step('同一个项目换了档位：主手牌付清单上的单价、差价自付；同一个档位的先用份数', () => {
    expect(quotaCover(QUOTA, [item(11, 'premium', 1, 49800)])).toEqual([39800]);
    // 先做了优选、后做了专业：份数留给同档的专业（全额），优选全部自付
    expect(quotaCover([{ ...SPA, qty: 1 }], [item(11, 'premium', 1, 49800), item(11, 'professional', 1, 39800)])).toEqual([39800, 0]);
  });
  await step('门票：同一个票种全额挂主；换了票种的主手牌付清单上那张票的价、超出的自付；比清单便宜的全额', () => {
    expect(quotaCover(QUOTA, [ticket(1, 39900)])).toEqual([39900]);
    expect(quotaCover(QUOTA, [ticket(2, 39900)])).toEqual([29900]);
    expect(quotaCover(QUOTA, [ticket(3, 19900)])).toEqual([19900]);
  });
  await step('清单里没有的、手动金额（没有项目编号）的、金额为 0 的都自付', () => {
    expect(quotaCover(QUOTA, [item(99, 'standard', 1, 5000), item(null, null, 1, 3000), item(21, 'standard', 1, 0)])).toEqual([0, 0, 0]);
    expect(quotaCover([], [ticket(1, 29900)])).toEqual([0]);
  });
  await step('一笔里只挂一部分时不出小数：按份数比例取整到分，挂主的不超过这一笔', () => {
    const [cover] = quotaCover([{ ...FOOT, qty: 1 }], [item(21, 'standard', 3, 10000)]);
    expect(cover).toBe(3333);
    expect(Number.isInteger(cover)).toBe(true);
    for (const r of quotaCover(QUOTA, [item(11, 'premium', 1, 100), ticket(2, 100)])) expect(r).toBeLessThanOrEqual(100);
  });
});

describe('团队卡片的一句话（teamPayText）', () => {
  it('清单套餐部分自付：份数挂主、超出的自付；全部挂主照旧', () => {
    const base = { coverTicket: true, coveredCategories: [], coveredItems: [], selfPayItems: [], masterTagCode: 'A1', quota: [TICKET] };
    expect(teamPayText({ ...base, payMode: 'partial_self' })).toBe('套餐里的份数挂主手牌 A1，超出的、套餐里没有的各自付');
    expect(teamPayText({ ...base, payMode: 'all_master' })).toBe('全部挂主手牌 A1');
  });
});

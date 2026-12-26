// 轰趴房按价目表计房费的算法（店主 2026-12-11，主线交接「附 3」；docs/CRM_ROOM_FLOW.md 第 44 节，RF52–RF54 已定）：
// 6 小时内、6 到 12 小时、超 12 小时、包天；宽限；价目表里 12 小时比 6 小时还便宜的就低收。页面估算与记账共用这一个函数。全部是合成数据。

import { expect } from 'vitest';
import { test } from './steps';
import { PARTY_ROOM_DAY_MINUTES, partyRoomFee, partyRoomPartsText, partyRoomPriceText, type PartyRoomTier } from '../src/shared/party-room-price';
import { fc, forAll } from './property';

const yuan = (c: number) => `¥${c / 100}`;
/** 合成的两间：80 平只有 6 / 12 小时，120 平另有包天、且 12 小时比 6 小时便宜（与演示价目表一样是合成价） */
const small: PartyRoomTier[] = [
  { label: '80平 6小时', minutes: 360, priceCents: 99900 },
  { label: '80平 12小时', minutes: 720, priceCents: 169900 },
];
const big: PartyRoomTier[] = [
  { label: '120平 6小时', minutes: 360, priceCents: 299900 },
  { label: '120平 12小时', minutes: 720, priceCents: 259900 },
  { label: '120平 包天', minutes: PARTY_ROOM_DAY_MINUTES, priceCents: 399900 },
];
const amount = (tiers: PartyRoomTier[], h: number, m = 0, grace = 10) => partyRoomFee(tiers, h * 60 + m, grace)!.amount;

test('轰趴房按价目表几档计房费', async ({ step }) => {
  await step('6 小时内收 6 小时那一档；宽限以内不往上走，过了宽限收 12 小时', () => {
    expect(amount(small, 0, 5)).toBe(99900);
    expect(amount(small, 5)).toBe(99900);
    expect(amount(small, 6)).toBe(99900);
    expect(amount(small, 6, 10)).toBe(99900);
    expect(amount(small, 6, 11)).toBe(169900);
  });
  await step('6 到 12 小时收 12 小时那一档', () => {
    expect(amount(small, 8)).toBe(169900);
    expect(amount(small, 12, 10)).toBe(169900);
    expect(partyRoomFee(small, 8 * 60, 10)!.parts).toEqual([{ label: '80平 12小时', minutes: 720, priceCents: 169900, count: 1 }]);
  });
  await step('超 12 小时（没有包天）：先按 12 小时收一档，零头按盖得住它的最便宜一档收', () => {
    const f = partyRoomFee(small, 13 * 60, 10)!;
    expect(f.amount).toBe(169900 + 99900);
    expect(f.chargedMinutes).toBe(720 + 360);
    expect(partyRoomPartsText(f.parts, yuan)).toBe('80平 12小时 ¥1699 + 80平 6小时 ¥999');
    // 整整两个 12 小时
    expect(partyRoomFee(small, 24 * 60, 10)!.parts).toEqual([{ label: '80平 12小时', minutes: 720, priceCents: 169900, count: 2 }]);
    expect(amount(small, 19)).toBe(2 * 169900);
  });
  await step('包天：超过 12 小时、24 小时以内收包天；超过一天的按包天一天一天收，零头另算', () => {
    expect(amount(big, 13)).toBe(399900);
    expect(amount(big, 24, 10)).toBe(399900);
    const f = partyRoomFee(big, 30 * 60, 10)!;
    expect(f.parts.map((p) => [p.label, p.count])).toEqual([
      ['120平 包天', 1],
      ['120平 12小时', 1],
    ]);
    expect(f.amount).toBe(399900 + 259900);
  });
  await step('价目表里 12 小时比 6 小时还便宜：6 小时内也只收 12 小时那一档的价（就低收，RF53）', () => {
    expect(amount(big, 2)).toBe(259900);
    expect(amount(big, 8)).toBe(259900);
    expect(partyRoomPriceText({ tiers: big }, yuan)).toBe('120平 6小时 ¥2999、120平 12小时 ¥2599、120平 包天 ¥3999');
  });
  await step('没有能用的档（没价、没时长）为 null', () => {
    expect(partyRoomFee([], 60, 10)).toBeNull();
    expect(partyRoomFee([{ label: '6小时', minutes: 360, priceCents: 0 }], 60, 10)).toBeNull();
    expect(partyRoomFee([{ label: '包天', minutes: 0, priceCents: 500000 }], 60, 10)).toBeNull();
  });
  await step('属性：金额是整数分、等于各档之和，用得越久收得不会越少，且至少收最便宜的一档', () => {
    const tier = fc.record({
      label: fc.constantFrom('6小时', '12小时', '包天', '3小时'),
      minutes: fc.integer({ min: 1, max: 2000 }),
      priceCents: fc.integer({ min: 1, max: 1_000_000 }),
    });
    forAll([fc.array(tier, { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 5000 }), fc.integer({ min: 0, max: 600 }), fc.integer({ min: 0, max: 60 })], (tiers, used, more, grace) => {
      const a = partyRoomFee(tiers, used, grace)!;
      const b = partyRoomFee(tiers, used + more, grace)!;
      expect(Number.isInteger(a.amount)).toBe(true);
      expect(a.amount).toBe(a.parts.reduce((s, p) => s + p.priceCents * p.count, 0));
      expect(a.chargedMinutes).toBeGreaterThanOrEqual(a.billableMinutes);
      expect(b.amount).toBeGreaterThanOrEqual(a.amount);
      expect(a.amount).toBeGreaterThanOrEqual(Math.min(...tiers.map((t) => t.priceCents)));
    });
  });
});

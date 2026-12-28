// 店主 2026-12-14 验收的两个问题（秒级，不连数据库）：
//   · CX95 团员结账照门店的自动抹零收：几张一起合计抹一次、零头按张记；团队最后结账把团员抹掉的零头算进抹零；
//   · CX96 结账前的大字写这次还要收的（应收减押着的押金、预付），下面一行把算式写出来；结清以后「实收」不算套餐抵扣、抹零这些优惠。
import { expect } from 'vitest';
import { test } from './steps';
import { checkoutReceivedOf } from '../src/shared/checkout';
import { checkoutRoundOff, leaveRoundOffs } from '../src/shared/frontdesk-billing';
import type { TeamLeavePlan } from '../src/shared/group-reception';
import { countsAtCheckout, waivedOf } from '../src/shared/tag-deposit';
import { leaveCollectOf, leaveDueNote, leavePayRows, leaveRoundOffText } from '../src/client/features/frontline/cashierDeskTeamLeave';
import { collectNowOf, settleDeltaNote } from '../src/client/features/frontline/cashierDeskPrepay';

test('leaveRoundOffs：团员结账的抹零', async ({ step }) => {
  await step('一张：照档抹（抹到元 ¥12.10 → 抹 ¥0.10）；不抹零、不到一档的不抹', () => {
    expect(leaveRoundOffs([1210], 'jiao')).toEqual([10]);
    expect(leaveRoundOffs([1210], 'none')).toEqual([0]);
    expect(leaveRoundOffs([1215], 'fen')).toEqual([5]);
    expect(leaveRoundOffs([80], 'jiao')).toEqual([0]);
    expect(leaveRoundOffs([0], 'jiao')).toEqual([0]);
  });
  await step('几张：合计抹一次，零头记在要付最多的那张；合计整元的不抹', () => {
    expect(leaveRoundOffs([1210, 1419], 'jiao')).toEqual([0, 29]);
    expect(leaveRoundOffs([1210, 1290], 'jiao')).toEqual([0, 0]);
    // 一样多的取前面那张
    expect(leaveRoundOffs([1250, 1250], 'jiao')).toEqual([0, 0]);
    expect(leaveRoundOffs([1230, 1230, 0], 'jiao')).toEqual([60, 0, 0]);
  });
  await step('每张至少还收 1 分（预付记得下零头）；分不下就都不抹', () => {
    // 合计 ¥10.98 抹 ¥0.98：最多的那张 ¥10.00 抹 ¥0.98
    expect(leaveRoundOffs([1000, 98], 'jiao')).toEqual([98, 0]);
    // 抹到十元：合计 ¥19.00 抹 ¥9.00，两张各 ¥9.50，第一张抹 ¥9.00
    expect(leaveRoundOffs([950, 950], 'ten')).toEqual([900, 0]);
    // 合计 ¥10.99 抹 ¥0.99：¥10.00 那张抹 ¥0.99（至少还收 ¥9.01）
    expect(leaveRoundOffs([1000, 99], 'jiao')).toEqual([99, 0]);
    // 抹的总是等于合计的零头
    for (const needs of [
      [1210, 1419],
      [333, 333, 334],
      [1999, 1],
      [5, 5, 5],
    ]) {
      const r = leaveRoundOffs(needs, 'jiao');
      expect(r.reduce((n, x) => n + x, 0) === 0 || r.reduce((n, x) => n + x, 0) === needs.reduce((n, x) => n + x, 0) % 100).toBe(true);
      r.forEach((x, i) => expect(x === 0 || x < needs[i]!).toBe(true));
    }
  });
});

test('checkoutRoundOff 的 waived：团员抹掉的零头算进最后的抹零', async ({ step }) => {
  const plan = { mode: 'jiao' as const, candidates: [{ ref: 'ticket:1', amount: 49900, coverable: true }] };
  await step('团员两次抹了 ¥1.00、全团 ¥325.00：抹 ¥1.00，主手牌按 ¥324 收（不算的话不抹，主手牌要补 ¥1）', () => {
    expect(checkoutRoundOff(32500, [{ method: 'cash', amount: 0 }], plan).amount).toBe(0);
    expect(checkoutRoundOff(32500, [{ method: 'cash', amount: 0 }], plan, 100)).toEqual({ amount: 100, target: 'ticket:1' });
  });
  await step('剩下的照档再抹；不抹零的店不管 waived', () => {
    expect(checkoutRoundOff(31210, [], plan, 10).amount).toBe(10);
    expect(checkoutRoundOff(31260, [], plan, 10).amount).toBe(60);
    expect(checkoutRoundOff(31260, [], { mode: 'none', candidates: [] }, 10).amount).toBe(0);
  });
  await step('原有整单优惠已抵满或只剩几分时，团员离场抹过的零头不能再多抵', () => {
    expect(checkoutRoundOff(31210, [{ method: 'discount', amount: 31210 }], plan, 10)).toEqual({ amount: 0, target: null });
    expect(checkoutRoundOff(31210, [{ method: 'discount', amount: 31205 }], plan, 10)).toEqual({ amount: 5, target: 'ticket:1' });
    expect(
      checkoutRoundOff(
        31210,
        [
          { method: 'coupon', amount: 31000 },
          { method: 'discount', amount: 200 },
        ],
        plan,
        10,
      ).amount,
    ).toBe(10);
    // 优惠超出应收仍交由结账核对拒绝，不能产生负数抹零去凑平。
    expect(checkoutRoundOff(31210, [{ method: 'discount', amount: 31211 }], plan, 10).amount).toBe(0);
    for (let rest = 0; rest <= 210; rest++) {
      const result = checkoutRoundOff(31210, [{ method: 'discount', amount: 31210 - rest }], plan, 10);
      // 扣除已抹的部分后，不足一元的尾款不再抹；达到一元才去掉零头。
      expect(result.amount).toBe(rest < 110 ? Math.min(rest, 10) : 10 + ((rest - 10) % 100));
    }
  });
  await step('waivedOf：只算押着的、不是储值扣的', () => {
    expect(
      waivedOf([
        { method: 'cash', status: 'held', roundOff: 10 },
        { method: 'wechat', status: 'held', roundOff: 90 },
        { method: 'cash', status: 'refunded', roundOff: 30 },
        { method: 'wallet', status: 'held', roundOff: 40 },
        { method: 'cash', status: 'held' },
      ]),
    ).toBe(100);
    expect(waivedOf(null)).toBe(0);
  });
  await step('CX100 押着的抵不抵应收只有一个判断：储值扣的不抵，照原方式转记的抵（抹掉的零头跟着算）', () => {
    expect(['cash', 'wechat', 'alipay', 'bank_card'].every((method) => countsAtCheckout({ method }))).toBe(true);
    expect(countsAtCheckout({ method: 'wallet' })).toBe(false);
    expect(countsAtCheckout({ method: 'wallet', carried: false })).toBe(false);
    expect(countsAtCheckout({ method: 'wallet', carried: true })).toBe(true);
    expect(waivedOf([{ method: 'wallet', status: 'held', roundOff: 40, carried: true }])).toBe(40);
  });
});

test('团员结账的应收与说明（CX95）', async ({ step }) => {
  const split = { visitId: 2, tagCode: 'B8191', masterTagCode: 'B8190', masterAmount: 49900, selfAmount: 1210, selfFee: 110, prepaid: 0, needPrepay: 1210 } as TeamLeavePlan['splits'][number];
  const p: TeamLeavePlan = { splits: [split], pays: [1210], needPrepay: 1210, roundOffs: [10], roundOff: 10, collect: 1200, masterAmount: 49900, selfAmount: 1210, blockers: [] };
  await step('收的是抹零以后的 ¥12；说明里写抹零', () => {
    expect(leaveCollectOf(p)).toBe(1200);
    expect(leavePayRows(p).total).toBe(1200);
    expect(leaveRoundOffText(p)).toBe('，抹零 ¥0.10');
    expect(leaveDueNote(p)).toBe('本人应付 ¥12.10，抹零 ¥0.10 · 转给主手牌 B8190 ¥499.00');
  });
  await step('旧服务端不带 collect：照还差的收，不写抹零', () => {
    const old: TeamLeavePlan = { ...p, roundOffs: undefined, roundOff: undefined, collect: undefined };
    expect(leaveCollectOf(old)).toBe(1210);
    expect(leaveRoundOffText(old)).toBe('');
  });
});

test('结账前大字与结清以后的实收（CX96）', async ({ step }) => {
  await step('大字 = 应收 − 押着的押金、预付（多出来的当面退，不算负数）；再加买单不离场的', () => {
    // 验收那一单：全团应收 ¥1,521，团员预付 ¥24 → 这次收 ¥1,497
    expect(collectNowOf(152100, 152100, 2400)).toBe(149700);
    // 押的比应收多：大字是 0（下面一行写本次退）
    expect(collectNowOf(5000, 5000, 8000)).toBe(0);
    // 还有一张买单不离场的 ¥30：照加
    expect(collectNowOf(155100, 152100, 2400)).toBe(152700);
    // 只有买单不离场的：押金不抵
    expect(collectNowOf(3000, null, 2400)).toBe(3000);
  });
  await step('算式那一行：本次补、本次退、正好抵完', () => {
    expect(settleDeltaNote(152100, 2400, '预付')).toBe('应收 ¥1,521.00 − 预付 ¥24.00 = 本次补 ¥1,497.00');
    expect(settleDeltaNote(5000, 8000, '押金')).toBe('应收 ¥50.00 − 押金 ¥80.00 = 本次退 ¥30.00');
    expect(settleDeltaNote(5000, 5000)).toBe('应收 ¥50.00 − 已预付 ¥50.00，正好抵完，不用补');
  });
  await step('实收：现金、扫码、押金预付抵的都算；套餐抵扣（单项折扣）、整单优惠、门店券、会员折扣不算', () => {
    expect(
      checkoutReceivedOf([
        { method: 'cash', amount: 149700 },
        { method: 'cash', amount: 2400 },
        { method: 'line_discount', amount: 149700 },
        { method: 'discount', amount: 20 },
        { method: 'member_discount', amount: 500 },
        { method: 'store_coupon', amount: 1000 },
        { method: 'coupon', amount: 3000 },
        { method: 'wallet', amount: 1000 },
      ]),
    ).toBe(149700 + 2400 + 3000 + 1000);
  });
});

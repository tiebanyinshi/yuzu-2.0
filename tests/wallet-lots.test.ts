// 储值按每笔充值分开扣、分开退：算法（docs/WALLET_LOTS.md 第 1 节，@shared/wallet-lots）。不要数据库。
//   · 设计 1.1 的算例表逐行、三种扣款顺序各一遍；
//   · 随机：充值、消费（中途换扣款顺序）、撤销、赠金到期、合并混着来，任何时候「退款 + 转收入 = 剩余本金」、
//     转收入 = 这一批花掉的赠金、退的 = 充的 − 花的；
//   · 切换：分成批前后余额一分不差；撤销启用以前的消费补回去，不超过各批起始本金。
import { describe, expect, it } from 'vitest';
import { DEDUCTION_RULES, splitDeduction, type DeductionRule } from '../src/shared/deduction';
import { discountShare, fundsOf, lotRefundable, planLots, planRefill, spendable, splitByLots, splitWallet, type LotSourceRow } from '../src/shared/wallet-lots';
import { fc, forAll } from './property';

const CUSTOMER = { deductBonusUsed: true };

interface Lot {
  id: number;
  paid: number;
  principal: number;
  bonus: number;
  bonusUsed: number;
  /** 花在这一批上的合计（扣掉已撤销的） */
  spent: number;
}
const lotOf = (id: number, paid: number, bonus: number): Lot => ({ id, paid, principal: paid, bonus, bonusUsed: 0, spent: 0 });

function spend(lots: Lot[], amount: number, rule: DeductionRule) {
  const r = splitByLots(amount, lots, rule);
  if (!r.ok) throw new Error('余额不足');
  expect(r.principal + r.bonus).toBe(amount);
  for (const p of r.parts) {
    const l = lots.find((x) => x.id === p.lotId)!;
    l.principal -= p.principal;
    l.bonus -= p.bonus;
    l.bonusUsed += p.bonus;
    l.spent += p.principal + p.bonus;
    expect(Math.min(l.principal, l.bonus)).toBeGreaterThanOrEqual(0);
  }
  return r.parts;
}
const refundable = (l: Lot) => lotRefundable({ principalLeft: l.principal, bonusUsed: l.bonusUsed }, CUSTOMER);
/** 退最近一笔：应退大于 0 的最近一批 */
const latest = (lots: Lot[]) =>
  [...lots]
    .reverse()
    .map(refundable)
    .find((r) => r.out > 0)?.out ?? 0;
const settleAll = (lots: Lot[]) => lots.reduce((s, l) => s + refundable(l).out, 0);

describe('设计 1.1 的算例表', () => {
  const A: [number, number][] = [[5000, 1000]];
  const B: [number, number][] = [[10000, 500], [5000, 250]]; // prettier-ignore
  const C: [number, number][] = [[5000, 1000], [10000, 500]]; // prettier-ignore
  // 充值、已花、退最近一笔、全部结清（元）
  const rows: [[number, number][], number, number, number][] = [
    [A, 0, 5000, 5000],
    [A, 2000, 3000, 3000],
    [A, 4000, 1000, 1000],
    [A, 5500, 0, 0],
    [B, 0, 5000, 15000],
    [B, 3000, 5000, 12000],
    [B, 10500, 5000, 5000],
    [B, 12000, 3500, 3500],
    [B, 15500, 0, 0],
    [C, 3000, 10000, 12000],
    [C, 6000, 10000, 10000],
    [C, 7000, 9000, 9000],
  ];
  for (const rule of DEDUCTION_RULES) {
    it.each(rows)(`${rule}：充 %j、花 %d → 退最近一笔 %d、全部结清 %d`, (recharges, spent, last, all) => {
      const lots = recharges.map(([p, b], i) => lotOf(i + 1, p * 100, b * 100));
      if (spent) spend(lots, spent * 100, rule);
      expect(latest(lots)).toBe(last * 100);
      expect(settleAll(lots)).toBe(all * 100);
    });
  }

  it('写在表里的余额：花 5500 剩 500、花 15500 剩 250；退最近一笔以后卡里剩 7500', () => {
    for (const rule of DEDUCTION_RULES) {
      const a = [lotOf(1, 500_000, 100_000)];
      spend(a, 550_000, rule);
      expect(spendable({ principal: 0, bonus: 0, lots: a })).toBe(50_000);
      const b = [lotOf(1, 1_000_000, 50_000), lotOf(2, 500_000, 25_000)];
      spend(b, 300_000, rule);
      expect(b[0]!.principal + b[0]!.bonus).toBe(750_000);
      const c = [lotOf(1, 1_000_000, 50_000), lotOf(2, 500_000, 25_000)];
      spend(c, 1_550_000, rule);
      expect(c.reduce((s, l) => s + l.principal + l.bonus, 0)).toBe(25_000);
    }
  });

  it('5000 送 1000、花 2000、退 3000：转收入按扣款顺序是 0 / 333.33 / 1000', () => {
    const converted = (rule: DeductionRule) => {
      const lots = [lotOf(1, 500_000, 100_000)];
      spend(lots, 200_000, rule);
      const r = refundable(lots[0]!);
      expect(r.out).toBe(300_000);
      return r.converted;
    };
    expect(converted('principal_first')).toBe(0);
    expect(converted('proportional')).toBe(33_333);
    expect(converted('bonus_first')).toBe(100_000);
  });
});

describe('随机核对', () => {
  const money = fc.integer({ min: 1, max: 2_000_000 });
  const rule = fc.constantFrom<DeductionRule>(...DEDUCTION_RULES);
  const step = fc.oneof(
    fc.record({ op: fc.constant('recharge' as const), paid: money, bonus: fc.integer({ min: 0, max: 400_000 }) }),
    fc.record({ op: fc.constant('spend' as const), pct: fc.integer({ min: 1, max: 100 }), rule }),
    fc.record({ op: fc.constant('reverse' as const), pick: fc.nat(1000) }),
    fc.record({ op: fc.constant('expire' as const), pick: fc.nat(1000) }),
    fc.record({ op: fc.constant('merge' as const), paid: money, bonus: fc.integer({ min: 0, max: 400_000 }), pct: fc.integer({ min: 0, max: 100 }), rule }),
  );

  it('三万组：充、花、撤、到期、合并混着来，退的不多不少', () => {
    forAll(
      [fc.array(step, { minLength: 1, maxLength: 14 })],
      (steps) => {
        const lots: Lot[] = [];
        const bills: { lotId: number; principal: number; bonus: number }[][] = [];
        let seq = 0;
        for (const s of steps) {
          const total = lots.reduce((n, l) => n + l.principal + l.bonus, 0);
          if (s.op === 'recharge') lots.push(lotOf(++seq, s.paid, s.bonus));
          else if (s.op === 'spend' && total > 0) bills.push(spend(lots, Math.max(1, Math.floor((total * s.pct) / 100)), s.rule));
          else if (s.op === 'reverse' && bills.length) {
            for (const p of bills.splice(s.pick % bills.length, 1)[0]!) {
              const l = lots.find((x) => x.id === p.lotId)!;
              l.principal += p.principal;
              l.bonus += p.bonus;
              l.bonusUsed -= p.bonus;
              l.spent -= p.principal + p.bonus;
            }
          } else if (s.op === 'expire' && lots.length) lots[s.pick % lots.length]!.bonus = 0;
          else if (s.op === 'merge') {
            // 来源会员的批带着花掉的赠金搬过来，按原来的时间排到最前
            const from = lotOf(++seq, s.paid, s.bonus);
            const amount = Math.floor(((s.paid + s.bonus) * s.pct) / 100);
            if (amount > 0) spend([from], amount, s.rule);
            lots.unshift(from);
          }
          for (const l of lots) {
            const r = refundable(l);
            // 能退的 = 充的 − 花在这一批上的，最低 0；任何时候剩余本金都够退
            expect(r.out).toBe(Math.max(0, l.paid - l.spent));
            expect(r.out).toBeLessThanOrEqual(l.principal);
            if (r.out > 0) {
              expect(r.out + r.converted).toBe(l.principal);
              expect(r.converted).toBe(l.bonusUsed);
            }
          }
        }
      },
      30_000,
    );
  }, 60_000);

  it('扣回折扣：扣到退款为 0 为止，扣回的也进转收入', () => {
    forAll([money, fc.integer({ min: 0, max: 2_000_000 }), fc.integer({ min: 0, max: 3_000_000 })], (principalLeft, bonusUsed, clawback) => {
      const r = lotRefundable({ principalLeft, bonusUsed }, { deductBonusUsed: true, clawback });
      if (r.out === 0) {
        expect(r).toEqual({ out: 0, converted: 0, clawback: 0 });
        return;
      }
      expect(r.out + r.converted).toBe(principalLeft);
      expect(r.converted - r.clawback).toBe(bonusUsed);
      expect(r.clawback).toBe(clawback);
    });
    // 门店原因：花掉的赠金不扣，剩余本金全退
    expect(lotRefundable({ principalLeft: 100, bonusUsed: 70 }, { deductBonusUsed: false })).toEqual({ out: 100, converted: 0, clawback: 0 });
  });

  it('没启用（没有 lots）时与按总额算一分不差；只有一批时按批算也一样', () => {
    forAll([money, fc.integer({ min: 0, max: 2_000_000 }), fc.integer({ min: 0, max: 2_000_000 }), rule], (amount, principal, bonus, r) => {
      const old = splitDeduction(amount, { principal, bonus }, r);
      expect(splitWallet(amount, fundsOf({ principalBalance: principal, bonusBalance: bonus }), r)).toEqual(old);
      const one = splitWallet(amount, { principal, bonus, lots: [{ id: 1, principal, bonus }] }, r);
      expect(one.ok).toBe(old.ok);
      if (one.ok && old.ok) expect([one.principal, one.bonus]).toEqual([old.principal, old.bonus]);
      if (!one.ok && !old.ok) expect([one.available, one.shortfall]).toEqual([old.available, old.shortfall]);
    });
  });
});

describe('锁着的批', () => {
  const lots = [
    { id: 1, principal: 1000, bonus: 100 },
    { id: 2, principal: 2000, bonus: 0, held: true },
    { id: 3, principal: 500, bonus: 0 },
  ];
  it('跳过锁着的；只剩锁着的就是不够', () => {
    expect(splitByLots(1300, lots, 'principal_first')).toEqual({
      ok: true,
      principal: 1200,
      bonus: 100,
      parts: [
        { lotId: 1, principal: 1000, bonus: 100 },
        { lotId: 3, principal: 200, bonus: 0 },
      ],
    });
    expect(splitByLots(1601, lots, 'principal_first')).toEqual({ ok: false, reason: 'insufficient', available: 1600, shortfall: 1, held: 2000 });
    expect(spendable({ principal: 3500, bonus: 100, lots })).toBe(1600);
  });
});

describe('切换：把现有余额分成批', () => {
  const src = (id: number, amount: number, day: number, extra: Partial<LotSourceRow> = {}): LotSourceRow => ({
    source: 'recharge',
    id,
    storeId: 1,
    at: `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    amount,
    refunded: 0,
    ...extra,
  });

  it('最近的充值先占；算不到的记 carry 排最早；赠金挂到自己的那一笔，挂不到的归 carry', () => {
    const lots = planLots(
      [src(1, 1000, 1), src(2, 500, 2, { storeId: 2 }), src(3, 700, 3, { refunded: 200 })],
      900,
      [
        { id: 11, rechargeId: 1, openingId: null, memberMergeId: null, remaining: 60 },
        { id: 12, rechargeId: 3, openingId: null, memberMergeId: null, remaining: 40 },
        { id: 13, rechargeId: null, openingId: null, memberMergeId: null, remaining: 5 },
      ],
      1,
    );
    expect(lots.map((l) => [l.source, l.sourceId, l.storeId, l.principal, l.principalLeft, l.bonus])).toEqual([
      ['carry', null, 1, 0, 0, 5],
      ['recharge', 1, 1, 1000, 0, 60],
      ['recharge', 2, 2, 500, 400, 0],
      ['recharge', 3, 1, 500, 500, 40],
    ]);
    expect(planLots([src(1, 1000, 1)], 1200, [], 1).map((l) => [l.source, l.principalLeft])).toEqual([['carry', 200], ['recharge', 1000]]); // prettier-ignore
  });

  it('随机：各批合计 = 原来的余额；补回旧消费不超过起始本金、合计不变', () => {
    forAll(
      [
        fc.array(fc.record({ amount: fc.integer({ min: 1, max: 100_000 }), cut: fc.integer({ min: 0, max: 100 }), day: fc.integer({ min: 1, max: 28 }) }), { maxLength: 8 }),
        fc.nat(900_000),
        fc.nat(900_000),
      ],
      (rows, balance, back) => {
        const sources = rows.map((r, i) => src(i + 1, r.amount, r.day, { refunded: Math.floor((r.amount * r.cut) / 100) }));
        const lots = planLots(sources, balance, sources.map((s) => ({ id: s.id, rechargeId: s.id, openingId: null, memberMergeId: null, remaining: s.id })), 1); // prettier-ignore
        expect(lots.reduce((s, l) => s + l.principalLeft, 0)).toBe(balance);
        expect(lots.reduce((s, l) => s + l.bonus, 0)).toBe(sources.reduce((s, x) => s + x.id, 0));
        expect([...lots].sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0))).toEqual(lots);
        const rooms = lots.map((l, i) => ({ id: i, room: l.principal - l.principalLeft }));
        const plan = planRefill(rooms, back);
        expect(plan.parts.reduce((s, p) => s + p.principal, 0) + plan.overflow).toBe(back);
        for (const p of plan.parts) expect(p.principal).toBeLessThanOrEqual(rooms[p.lotId]!.room);
        if (plan.overflow > 0) expect(plan.parts.reduce((s, p) => s + p.principal, 0)).toBe(rooms.reduce((s, r) => s + r.room, 0));
      },
      5000,
    );
  });

  it('要补的批锁着：不绕过去补更早的', () => {
    expect(planRefill([{ id: 1, room: 500 }, { id: 2, room: 300, held: true }], 100)).toEqual({ parts: [], overflow: 0, blocked: 2 }); // prettier-ignore
    expect(planRefill([{ id: 1, room: 500, held: true }, { id: 2, room: 300 }], 100).blocked).toBeNull(); // prettier-ignore
  });
});

it('会员折扣分给储值付的部分：按折后应付的比例，向下取整；全用储值付就是全部', () => {
  expect(discountShare(20_000, 80_000, 80_000)).toBe(20_000);
  expect(discountShare(20_000, 40_000, 80_000)).toBe(10_000);
  expect(discountShare(100, 1, 3)).toBe(33);
  expect(discountShare(0, 40_000, 80_000)).toBe(0);
  expect(discountShare(20_000, 0, 0)).toBe(0);
  // 几位会员一起付：分出去的加起来不超过省下的，每位最多少一分
  const cents = fc.integer({ min: 0, max: 5_000_000 });
  forAll([cents, cents, cents, cents], (saved, a, b, cash) => {
    const payable = a + b + cash;
    const total = discountShare(saved, a, payable) + discountShare(saved, b, payable) + discountShare(saved, cash, payable);
    expect(total).toBeLessThanOrEqual(saved);
    if (payable > 0) expect(saved - total).toBeLessThan(3);
  });
});

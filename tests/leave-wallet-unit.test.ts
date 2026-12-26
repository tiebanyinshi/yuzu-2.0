// 一张会员卡付几张手牌时每张扣多少本金、多少赠金（splitInOrder，CX103，docs/CASHIER_REVAMP.md 第 15.10 节）：页面核对与服务端入账同一份。
//   · 逐张算的与「一张一张真的扣、余额跟着减」一样（分批、没分批，三种扣款顺序，随机对拍）；
//   · 先本金、先赠金的店，合计等于整笔算一次；按比例扣的店各张的赠金各自向下取整，合计可能少几分，以逐张的为准；
//   · 余额不够照整笔报差多少；锁着的批（正在办退款）不能花；
//   · 收款区里几种方式合着付几张时，会员卡那一笔分到哪几张与服务端同一个分法；还没收齐也算得准。
import { describe, expect, it } from 'vitest';
import { DEDUCTION_RULES } from '@shared/deduction';
import { splitForDues, splitInOrder } from '@shared/leave-wallet';
import { splitWallet, spendable, type LotBalance, type WalletFunds } from '@shared/wallet-lots';

let seed = 20261225;
const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

/** 照钱包记账那样一张一张扣：每张按当时的余额算，扣完改余额 */
const oneByOne = (amounts: number[], f: WalletFunds, rule: (typeof DEDUCTION_RULES)[number]) => {
  const now = { principal: f.principal, bonus: f.bonus, lots: f.lots ? f.lots.map((l) => ({ ...l })) : null };
  return amounts.map((amount) => {
    const r = splitWallet(amount, now, rule);
    if (!r.ok) throw new Error('不够');
    now.principal -= r.principal;
    now.bonus -= r.bonus;
    for (const p of 'parts' in r ? r.parts : []) {
      const lot = now.lots!.find((l) => l.id === p.lotId)!;
      lot.principal -= p.principal;
      lot.bonus -= p.bonus;
    }
    return { principal: r.principal, bonus: r.bonus };
  });
};

describe('splitInOrder', () => {
  it('随机 6000 组：每张与一张一张扣的一样，合计 = 各张之和 = 付的钱；先本金、先赠金时还等于整笔算', () => {
    const count = { lots: 0, plain: 0, penny: 0 };
    for (let i = 0; i < 6000; i++) {
      const rule = DEDUCTION_RULES[i % 3]!;
      const lots: LotBalance[] | null = rnd(2)
        ? Array.from({ length: 1 + rnd(4) }, (_, n) => ({ id: n + 1, principal: rnd(3000), bonus: rnd(2) ? rnd(900) : 0, ...(rnd(6) === 0 ? { held: true } : {}) }))
        : null;
      const funds: WalletFunds = lots
        ? { principal: lots.reduce((s, l) => s + l.principal, 0), bonus: lots.reduce((s, l) => s + l.bonus, 0), lots }
        : { principal: rnd(8000), bonus: rnd(2) ? rnd(3000) : 0, lots: null };
      const all = spendable(funds);
      if (all < 5) continue;
      const amounts: number[] = [];
      let left = 1 + rnd(all);
      while (left > 0 && amounts.length < 5) {
        const a = amounts.length === 4 ? left : 1 + rnd(left);
        amounts.push(a);
        left -= a;
      }
      const r = splitInOrder(amounts, funds, rule);
      if (!r.ok) throw new Error(`第 ${i} 组不该不够`);
      expect(r.parts).toEqual(oneByOne(amounts, funds, rule));
      const total = amounts.reduce((s, a) => s + a, 0);
      expect(r.principal + r.bonus).toBe(total);
      expect([r.principal, r.bonus]).toEqual([r.parts.reduce((s, p) => s + p.principal, 0), r.parts.reduce((s, p) => s + p.bonus, 0)]);
      const whole = splitWallet(total, funds, rule);
      if (!whole.ok) throw new Error('整笔不该不够');
      if (rule === 'proportional') count.penny += whole.bonus === r.bonus ? 0 : 1;
      else expect([r.principal, r.bonus]).toEqual([whole.principal, whole.bonus]);
      count[lots ? 'lots' : 'plain'] += 1;
    }
    expect(count.lots).toBeGreaterThan(1500);
    expect(count.plain).toBeGreaterThan(1500);
    // 按比例扣时真的有差几分的，不能拿整笔算一次来代替
    expect(count.penny).toBeGreaterThan(50);
  });

  it('本金、赠金各 1 元按比例扣，两张各 1 分：赠金一分都不扣（整笔算会扣 1 分）', () => {
    const f = { principal: 100, bonus: 100 };
    expect(splitInOrder([1, 1], f, 'proportional')).toEqual({ ok: true, parts: [{ principal: 1, bonus: 0 }, { principal: 1, bonus: 0 }], principal: 2, bonus: 0 }); // prettier-ignore
    expect(splitWallet(2, f, 'proportional')).toMatchObject({ principal: 1, bonus: 1 });
  });

  it('分批：第一张花完最早那一批再动第二批，第二张接着花', () => {
    const lots = [{ id: 7, principal: 5000, bonus: 2000 }, { id: 9, principal: 20000, bonus: 4000 }]; // prettier-ignore
    expect(splitInOrder([8712, 9588], { principal: 25000, bonus: 6000, lots }, 'principal_first')).toEqual({
      ok: true,
      parts: [{ principal: 6712, bonus: 2000 }, { principal: 9588, bonus: 0 }], // prettier-ignore
      principal: 16300,
      bonus: 2000,
    });
    expect(lots).toEqual([{ id: 7, principal: 5000, bonus: 2000 }, { id: 9, principal: 20000, bonus: 4000 }]); // prettier-ignore
  });

  it('不够：照整笔报差多少，锁着的批不算进来', () => {
    expect(splitInOrder([60, 60], { principal: 100, bonus: 0 }, 'principal_first')).toMatchObject({ ok: false, available: 100, shortfall: 20 });
    const lots = [{ id: 1, principal: 100, bonus: 0, held: true }, { id: 2, principal: 50, bonus: 0 }]; // prettier-ignore
    expect(splitInOrder([30, 30], { principal: 150, bonus: 0, lots }, 'principal_first')).toMatchObject({ ok: false, available: 50, shortfall: 10, held: 100 });
  });
});

describe('splitForDues：收款区里第几笔会员卡扣多少', () => {
  const funds = { principal: 100, bonus: 100 };
  it('一笔付两张，按比例扣各张分开取整；付一张的就是整笔', () => {
    expect(splitForDues([2], 0, [1, 1], funds, 'proportional')).toMatchObject({ principal: 2, bonus: 0 });
    expect(splitForDues([2], 0, [2], funds, 'proportional')).toMatchObject({ principal: 1, bonus: 1 });
  });
  it('现金先付了第一张：会员卡只付第二张；先刷卡再收现金的反过来。还没收齐时先算好的数，收齐以后不变', () => {
    expect(splitForDues([1, 2], 1, [1, 2], funds, 'proportional')).toMatchObject({ principal: 1, bonus: 1, parts: [{ principal: 1, bonus: 1 }] });
    const early = splitForDues([2], 0, [1, 2], funds, 'proportional');
    expect(early).toMatchObject({ principal: 2, bonus: 0 });
    expect(splitForDues([2, 1], 0, [1, 2], funds, 'proportional')).toEqual(early);
  });
  it('有一笔没填好、或多收了：先按整笔算，不报错', () => {
    for (const pays of [[2, null], [2, 0], [2, 9]]) expect(splitForDues(pays, 0, [1, 1], funds, 'proportional')).toMatchObject({ principal: 1, bonus: 1 }); // prettier-ignore
  });
  it('余额不够照这一笔报差多少', () => {
    expect(splitForDues([150], 0, [80, 70], { principal: 100, bonus: 0 }, 'principal_first')).toMatchObject({ ok: false, shortfall: 50 });
  });
});

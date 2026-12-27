// 钱的属性测试（docs/VERIFICATION.md 第 8 节）：金额换算、储值扣款的本金 / 赠金拆分、退储值的分配与赠金扣回、
// 优惠摊到行、费用分摊、整单打折、门票按时长计价、团队套餐清单的分账。不要数据库。
// 写的都是「对所有输入都该成立的事」——加起来不多不少、不超过各自的余额、不出现负数与小数、显示的和实际算的是同一个数——
// 例子用例各自在 deduction / member-refunds / orders 等用例文件里，这里不重复。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { boardPeriod } from '../src/shared/board-period';
import { discountAmountOf } from '../src/shared/bill-adjust';
import { priceTicket, TICKET_SEGMENT_MS, ticketPrice, ticketSegments } from '../src/shared/checkout';
import { DEDUCTION_RULES, splitDeduction, type DeductionRule } from '../src/shared/deduction';
import { halfClockCents, type PriceTier } from '../src/shared/catalog';
import { checkoutServiceFee, serviceFeeOf } from '../src/shared/frontdesk-billing';
import { DEFAULT_COMMISSION_RULES, lineCommission, quoteExtension, splitMinutes, TANGQI_MINUTE_BOARDS } from '../src/shared/clockroom';
import { allocate } from '../src/shared/govflow-hr';
import { dealCover, dealShortfall, dealVisitPlan, type DealCharge } from '../src/shared/group-deal';
import { quotaCover, type GroupQuotaLine, type QuotaCharge } from '../src/shared/group-reception';
import { allocateRefund, attributeBalance, refundBonus, type RefundSourceRow } from '../src/shared/member-refunds';
import { splitPassFromTicket } from '../src/shared/play-pass';
import { centsToInput, formatAmount, formatYuan, parseYuan } from '../src/shared/money';
import { allocateLineDiscounts, type OrderItemSnapshot, type RawOrderLine } from '../src/shared/orders';
import { MEAL_PERIOD_KEYS, type MealPeriodKey } from '../src/shared/dining-meals';
import { splitPrepay } from '../src/shared/tag-deposit';
import { cardPassAmounts, pickTicket, type PickInput, type PickTicketType } from '../src/shared/ticket-pick';
import { fc, forAll } from './property';

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const isCents = (n: number) => Number.isSafeInteger(n) && n >= 0;

// 金额的范围：单笔到一百万元（一亿分），余额到一千万元——比门店会遇到的大两个数量级
const amount = fc.integer({ min: 1, max: 100_000_000 });
const balancePart = fc.integer({ min: 0, max: 1_000_000_000 });
const rule = fc.constantFrom<DeductionRule>(...DEDUCTION_RULES);

describe('金额换算（src/shared/money.ts）', () => {
  // parseYuan 认 9 位元 + 2 位分
  const cents = fc.integer({ min: 0, max: 99_999_999_999 });

  test('分与输入框的往返和全角输入', async ({ step }) => {
    await step('分 → 输入框里的元 → 分：一分不差', () => {
      forAll([cents], (c) => {
        expect(parseYuan(centsToInput(c))).toBe(c);
      });
    });
    await step('分 → 显示的金额（带千分位、带 ¥）→ 分：一分不差；负数只多一个负号', () => {
      forAll([cents], (c) => {
        expect(parseYuan(formatAmount(c))).toBe(c);
        expect(parseYuan(formatYuan(c))).toBe(c);
        if (c > 0) expect(formatYuan(-c)).toBe(`-${formatYuan(c)}`);
        expect(formatAmount(c)).toMatch(/^\d{1,3}(,\d{3})*\.\d{2}$/);
      });
    });
    await step('随便输入什么：要么不认（null），要么是非负整数分——不会算出小数、负数、NaN', () => {
      forAll([fc.string()], (text) => {
        const parsed = parseYuan(text);
        if (parsed !== null) expect(isCents(parsed)).toBe(true);
      });
      forAll([fc.integer({ min: 0, max: 999_999_999 }), fc.integer({ min: 0, max: 999 })], (yuan, frac) => {
        // 三位小数不认（不悄悄四舍五入）；两位以内照字面
        expect(parseYuan(`${yuan}.${String(frac).padStart(3, '0')}`)).toBeNull();
        expect(parseYuan(`${yuan}.${String(frac % 100).padStart(2, '0')}`)).toBe(yuan * 100 + (frac % 100));
        expect(parseYuan(`-${yuan}`)).toBeNull();
      });
    });
    await step('全角数字、全角小数点与半角的结果一样', () => {
      const toFull = (s: string) => s.replace(/[0-9.]/g, (ch) => (ch === '.' ? '．' : String.fromCharCode(ch.charCodeAt(0) + 0xfee0)));
      forAll([cents], (c) => {
        expect(parseYuan(toFull(centsToInput(c)))).toBe(c);
      });
    });
  });
});

test('储值扣款的本金 / 赠金拆分（src/shared/deduction.ts）', async ({ step }) => {
  await step('三种规则都一样：扣的本金 + 赠金 = 应扣；各自不超过余额；都是非负整数分', () => {
    forAll([amount, balancePart, balancePart, rule], (a, principal, bonus, r) => {
      const res = splitDeduction(a, { principal, bonus }, r);
      const available = principal + bonus;
      if (a > available) {
        expect(res).toEqual({ ok: false, reason: 'insufficient', available, shortfall: a - available });
        return;
      }
      if (!res.ok) throw new Error('余额够却没扣成');
      expect(res.principal + res.bonus).toBe(a);
      expect(isCents(res.principal) && isCents(res.bonus)).toBe(true);
      expect(res.principal).toBeLessThanOrEqual(principal);
      expect(res.bonus).toBeLessThanOrEqual(bonus);
    });
  });
  await step('先本金：本金没扣完就不动赠金；先赠金：赠金没扣完就不动本金', () => {
    forAll([amount, balancePart, balancePart], (a, principal, bonus) => {
      if (a > principal + bonus) return;
      const pf = splitDeduction(a, { principal, bonus }, 'principal_first');
      const bf = splitDeduction(a, { principal, bonus }, 'bonus_first');
      if (!pf.ok || !bf.ok) throw new Error('余额够却没扣成');
      if (pf.bonus > 0) expect(pf.principal).toBe(principal);
      if (bf.principal > 0) expect(bf.bonus).toBe(bonus);
    });
  });
  await step('按比例：赠金那一份 = 应扣 × 赠金占比，向下取整（和精确的分数只差不到 1 分，零头在本金上）', () => {
    forAll([amount, balancePart, balancePart], (a, principal, bonus) => {
      const available = principal + bonus;
      if (a > available) return;
      const res = splitDeduction(a, { principal, bonus }, 'proportional');
      if (!res.ok) throw new Error('余额够却没扣成');
      // 精确比较（大整数）：bonus 份 ≤ a × bonus / available < bonus 份 + 1
      const exactNumerator = BigInt(a) * BigInt(bonus);
      expect(BigInt(res.bonus) * BigInt(available) <= exactNumerator).toBe(true);
      expect(exactNumerator < (BigInt(res.bonus) + 1n) * BigInt(available)).toBe(true);
      // 全部扣完时两边正好清零
      if (a === available) expect(res).toMatchObject({ principal, bonus });
    });
  });
  await step('对照：先本金、先赠金与「一分一分地扣」的笨办法结果一样', () => {
    const small = fc.integer({ min: 0, max: 300 });
    forAll([fc.integer({ min: 1, max: 600 }), small, small, fc.constantFrom<DeductionRule>('principal_first', 'bonus_first')], (a, principal, bonus, r) => {
      if (a > principal + bonus) return;
      let p = principal;
      let b = bonus;
      for (let i = 0; i < a; i++) {
        const fromPrincipal = r === 'principal_first' ? p > 0 : b === 0;
        if (fromPrincipal) p -= 1;
        else b -= 1;
      }
      expect(splitDeduction(a, { principal, bonus }, r)).toEqual({ ok: true, principal: principal - p, bonus: bonus - b });
    });
  });
  await step('连着扣到扣完：每一步余额都不为负，扣掉的合计 = 原来的余额', () => {
    forAll([balancePart, balancePart, rule, fc.array(amount, { minLength: 1, maxLength: 30 })], (principal, bonus, r, amounts) => {
      let bal = { principal, bonus };
      let taken = 0;
      for (const a of amounts) {
        const res = splitDeduction(a, bal, r);
        if (!res.ok) {
          // 不够扣：把剩下的全扣掉
          const rest = bal.principal + bal.bonus;
          if (rest === 0) break;
          const last = splitDeduction(rest, bal, r);
          if (!last.ok) throw new Error('剩多少扣多少却没扣成');
          expect(last).toMatchObject({ principal: bal.principal, bonus: bal.bonus });
          taken += rest;
          bal = { principal: 0, bonus: 0 };
          break;
        }
        bal = { principal: bal.principal - res.principal, bonus: bal.bonus - res.bonus };
        taken += a;
        expect(bal.principal >= 0 && bal.bonus >= 0).toBe(true);
      }
      expect(taken + bal.principal + bal.bonus).toBe(principal + bonus);
    });
  });
});

describe('退储值：本金归到哪几笔充值、赠金扣回多少（src/shared/member-refunds.ts）', () => {
  const source = fc.record({
    id: fc.integer({ min: 1, max: 1_000_000 }),
    day: fc.integer({ min: 1, max: 28 }),
    amount: fc.integer({ min: 1, max: 50_000_000 }),
    refundedShare: fc.integer({ min: 0, max: 100 }),
  });
  const sources = fc.uniqueArray(source, { selector: (s) => s.id, minLength: 0, maxLength: 12 }).map((rows) =>
    rows.map(
      (s): Omit<RefundSourceRow, 'remaining'> => ({
        source: 'recharge',
        id: s.id,
        docNo: `R${s.id}`,
        date: `2026-11-${String(s.day).padStart(2, '0')}`,
        at: `2026-11-${String(s.day).padStart(2, '0')}T10:00:00.000Z`,
        method: 'wechat',
        channel: 'counter',
        amount: s.amount,
        refunded: Math.floor((s.amount * s.refundedShare) / 100),
        storeId: 1,
        storeName: '总店',
      }),
    ),
  );
  const capacity = (s: { amount: number; refunded: number }) => Math.max(0, s.amount - s.refunded);

  test('本金余额归属、退款顺序与赠金扣回', async ({ step }) => {
    await step('把本金余额归到各笔充值：最近的先占，每笔不超过「收的 − 已退」，合计不多不少', () => {
      forAll([sources, fc.integer({ min: -1000, max: 600_000_000 })], (rows, balance) => {
        const out = attributeBalance(rows, balance);
        expect(out.map((s) => s.id).sort()).toEqual(rows.map((s) => s.id).sort());
        for (const s of out) {
          expect(isCents(s.remaining)).toBe(true);
          expect(s.remaining).toBeLessThanOrEqual(capacity(s));
        }
        expect(sum(out.map((s) => s.remaining))).toBe(Math.min(Math.max(0, balance), sum(rows.map(capacity))));
        // 最近的在前；前面的没占满，后面的（更早的）一定是 0
        for (let i = 1; i < out.length; i++) expect(out[i - 1]!.at >= out[i]!.at).toBe(true);
        const firstNotFull = out.findIndex((s) => s.remaining < capacity(s));
        if (firstNotFull >= 0) expect(sum(out.slice(firstNotFull + 1).map((s) => s.remaining))).toBe(0);
      });
    });
    await step('退一笔本金：从最近的一笔起分，每行不超过那一笔还剩的，合计 = 要退的（不够退时 = 能退的）', () => {
      forAll([sources, fc.integer({ min: 0, max: 600_000_000 }), fc.integer({ min: 1, max: 600_000_000 })], (rows, balance, want) => {
        const attributed = attributeBalance(rows, balance);
        const lines = allocateRefund(attributed, want);
        const remainingOf = new Map(attributed.map((s) => [s.id, s.remaining]));
        for (const l of lines) {
          expect(l.amount).toBeGreaterThan(0);
          expect(l.amount).toBeLessThanOrEqual(remainingOf.get(l.id)!);
        }
        expect(new Set(lines.map((l) => l.id)).size).toBe(lines.length);
        expect(sum(lines.map((l) => l.amount))).toBe(Math.min(want, sum(attributed.map((s) => s.remaining))));
      });
    });
    await step('扣回的赠金：0 到赠金余额之间；本金退光就全部扣回；退得多扣回的不会更少；和精确比例只差半分以内', () => {
      const principal = fc.integer({ min: 1, max: 1_000_000_000 });
      forAll([principal, balancePart, fc.integer({ min: 0, max: 1_000_000_000 }), fc.integer({ min: 0, max: 1_000_000 })], (p, bonus, a, more) => {
        const back = refundBonus(p, bonus, a);
        expect(isCents(back)).toBe(true);
        expect(back).toBeLessThanOrEqual(bonus);
        if (a >= p) expect(back).toBe(bonus);
        if (a === 0) expect(back).toBe(0);
        expect(refundBonus(p, bonus, a + more)).toBeGreaterThanOrEqual(back);
        if (a > 0 && a < p && bonus > 0) {
          // |扣回 − 赠金 × 退的 ÷ 本金| ≤ 0.5，用大整数精确比较
          const diff = 2n * BigInt(back) * BigInt(p) - 2n * BigInt(bonus) * BigInt(a);
          expect((diff < 0n ? -diff : diff) <= BigInt(p)).toBe(true);
        }
      });
    });
  });
});

describe('把项目的优惠摊到每一行（src/shared/orders.ts）', () => {
  const line = fc.record({ amount: fc.integer({ min: 0, max: 20_000_000 }), quantity: fc.integer({ min: 1, max: 20 }) });
  const groups = fc.array(fc.record({ lines: fc.array(line, { minLength: 1, maxLength: 8 }), discountShare: fc.integer({ min: 0, max: 10_000 }) }), { minLength: 1, maxLength: 6 });

  const build = (gs: { lines: { amount: number; quantity: number }[]; discountShare: number }[]) => {
    let nextId = 1;
    const lines: RawOrderLine[] = [];
    const items: OrderItemSnapshot[] = [];
    gs.forEach((g, gi) => {
      const total = sum(g.lines.map((l) => l.amount));
      for (const l of g.lines) {
        lines.push({ lineId: nextId++, itemName: `项目${gi}`, holder: '', name: `项目${gi}`, category: '洗浴', technician: null, quantity: l.quantity, unitPrice: 0, amount: l.amount });
      }
      items.push({ category: '洗浴', name: `项目${gi}`, quantity: sum(g.lines.map((l) => l.quantity)), amount: total, discount: Math.floor((total * g.discountShare) / 10_000) });
    });
    return { lines, items };
  };

  test('逐行摊分的总额与上限', async ({ step }) => {
    await step('每个项目各行的优惠相加正好等于这个项目的优惠；每行的优惠不为负、不超过这一行的金额', () => {
      forAll([groups], (gs) => {
        const { lines, items } = build(gs);
        const out = allocateLineDiscounts(lines, items);
        if (!out) throw new Error('数量与金额都对得上却没摊');
        expect(out).toHaveLength(lines.length);
        out.forEach((l, i) => {
          expect(isCents(l.discount)).toBe(true);
          expect(l.discount).toBeLessThanOrEqual(lines[i]!.amount);
        });
        for (const item of items) {
          const mine = out.filter((l) => l.name === item.name);
          expect(sum(mine.map((l) => l.discount))).toBe(item.amount > 0 ? item.discount : 0);
        }
      });
    });

    await step('行的先后换一换，每一行摊到的优惠不变（不看排在第几个）', () => {
      forAll([groups, fc.integer({ min: 1, max: 1000 })], (gs, salt) => {
        const { lines, items } = build(gs);
        const shuffled = [...lines].sort((a, b) => ((a.lineId * salt) % 7) - ((b.lineId * salt) % 7) || b.lineId - a.lineId);
        const byId = (rows: readonly RawOrderLine[], out: { discount: number }[] | null) => new Map(rows.map((l, i) => [l.lineId, out![i]!.discount]));
        expect(byId(shuffled, allocateLineDiscounts(shuffled, items))).toEqual(byId(lines, allocateLineDiscounts(lines, items)));
      });
    });
  });

  it('按行算出来的数量或金额和结账时记下的对不上：不摊（返回 null，页面改用结账时记下的显示）', () => {
    forAll([groups, fc.boolean()], (gs, breakAmount) => {
      const { lines, items } = build(gs);
      const broken = items.map((it, i) => (i === 0 ? (breakAmount ? { ...it, amount: it.amount + 1 } : { ...it, quantity: it.quantity + 1 }) : it));
      expect(allocateLineDiscounts(lines, broken)).toBeNull();
    });
  });
});

describe('费用按比例分摊到部门（src/shared/govflow-hr.ts）', () => {
  // 几个部门、万分比合计 10000：在 0–10000 上切几刀
  const splits = fc
    .uniqueArray(fc.integer({ min: 1, max: 9_999 }), { minLength: 0, maxLength: 7 })
    .map((cuts) => [0, ...cuts.sort((a, b) => a - b), 10_000])
    .map((points) => points.slice(1).map((p, i) => ({ departmentId: i + 1, bp: p - points[i]! })));

  test('部门分摊总额和比例合计', async ({ step }) => {
    await step('各部门相加正好等于原金额；都不为负；尾差只落在最后一个部门、不到部门数那么多分', () => {
      forAll([fc.integer({ min: 0, max: 100_000_000_000 }), splits], (cents, parts) => {
        const out = allocate(cents, parts);
        expect(sum(out.map((o) => o.cents))).toBe(cents);
        out.forEach((o, i) => {
          expect(isCents(o.cents)).toBe(true);
          const floor = Math.floor((cents * parts[i]!.bp) / 10_000);
          if (i < out.length - 1) expect(o.cents).toBe(floor);
          else expect(o.cents - floor).toBeLessThan(parts.length);
        });
      });
    });
    await step('比例合计不是 100% 的不分', () => {
      forAll([fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 1, max: 9_999 })], (cents, bp) => {
        expect(() => allocate(cents, [{ departmentId: 1, bp }])).toThrow();
      });
    });
  });
});

describe('整单打折减多少（src/shared/bill-adjust.ts）', () => {
  const base = fc.integer({ min: 0, max: 10_000_000_000 });
  const rate = fc.integer({ min: 0, max: 10_000 });

  it('减的在 0 到应收之间；十折不减、零折全减；折扣越大（万分比越小）减得不会越少', () => {
    forAll([base, rate, rate], (b, r1, r2) => {
      const d = discountAmountOf(b, r1);
      expect(isCents(d)).toBe(true);
      expect(d).toBeLessThanOrEqual(b);
      expect(discountAmountOf(b, 10_000)).toBe(0);
      expect(discountAmountOf(b, 0)).toBe(b);
      const [low, high] = r1 <= r2 ? [r1, r2] : [r2, r1];
      expect(discountAmountOf(b, low)).toBeGreaterThanOrEqual(discountAmountOf(b, high));
      // 折后应收 = 四舍五入（应收 × 折扣）：和精确值差不到半分
      expect(Math.abs((b - d) * 10_000 - b * r1)).toBeLessThanOrEqual(5_000);
    });
  });
});

describe('门票按在店时长计价（src/shared/checkout.ts）', () => {
  // 24 小时档不比 12 小时档便宜（后台录票种时就是这样）
  const ticket = fc.tuple(fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 0, max: 100_000 })).map(([a, extra]) => ({ price12h: a, price24h: a + extra }));
  const grace = fc.integer({ min: 0, max: 180 });
  const stay = fc.integer({ min: 0, max: 20 * TICKET_SEGMENT_MS });
  const checkedIn = new Date('2026-12-01T02:00:00.000Z');

  test('时长单调性与下次计价提示', async ({ step }) => {
    await step('多待不会更便宜；至少一档；宽限以内不跳档', () => {
      forAll([ticket, grace, stay, fc.integer({ min: 0, max: TICKET_SEGMENT_MS })], (t, g, ms, more) => {
        const now = ticketSegments(ms, g);
        const later = ticketSegments(ms + more, g);
        expect(now).toBeGreaterThanOrEqual(1);
        expect(later).toBeGreaterThanOrEqual(now);
        expect(ticketPrice(t, later)).toBeGreaterThanOrEqual(ticketPrice(t, now));
        if (ms <= TICKET_SEGMENT_MS + g * 60_000) expect(now).toBe(1);
      });
    });
    await step('页面上写的「下次跳档的时刻、跳了以后多少钱」和到那时真算出来的一样', () => {
      forAll([ticket, grace, stay, fc.integer({ min: -3, max: 0 })], (t, g, ms, delta) => {
        const at = new Date(checkedIn.getTime() + ms);
        const priced = priceTicket(t, checkedIn, at, g, delta);
        const jump = new Date(priced.nextJumpAt);
        expect(jump.getTime()).toBeGreaterThanOrEqual(at.getTime());
        // 跳档的那一刻还是原来的档，过了才跳
        expect(priceTicket(t, checkedIn, jump, g, delta)).toMatchObject({ rawSegments: priced.rawSegments, amount: priced.amount });
        expect(priceTicket(t, checkedIn, new Date(jump.getTime() + 1), g, delta)).toMatchObject({ rawSegments: priced.rawSegments + 1, amount: priced.nextAmount });
        // 降档以后不低于一档的钱
        expect(priced.segments).toBeGreaterThanOrEqual(1);
        expect(priced.amount).toBeGreaterThanOrEqual(t.price12h);
      });
    });
  });
});

describe('结账时按实际定票种（src/shared/ticket-pick.ts，1206-06 / 07 / 08）', () => {
  const TZ = 'Asia/Shanghai';
  const checkedIn = new Date('2026-12-01T13:00:00.000Z');
  const periodKey = fc.constantFrom<MealPeriodKey>(...MEAL_PERIOD_KEYS);
  const window = fc.option(
    fc.record({ start: fc.integer({ min: 0, max: 1439 }), end: fc.integer({ min: 0, max: 1439 }) }).map((w) => ({ ...w, timeZone: TZ })),
    { nil: null },
  );
  const type = (id: number, withWindow: boolean) =>
    fc
      .record({
        p12: fc.integer({ min: 0, max: 200_000 }),
        extra: fc.integer({ min: 0, max: 100_000 }),
        m12: fc.integer({ min: 0, max: 4 }),
        more: fc.integer({ min: 0, max: 2 }),
        mealPeriods: fc.uniqueArray(periodKey, { maxLength: 4 }),
        mealPrices: fc.dictionary(periodKey, fc.integer({ min: 0, max: 50_000 }), { maxKeys: 4 }),
        window: withWindow ? window : fc.constant(null),
        sortOrder: fc.integer({ min: 0, max: 100 }),
      })
      .map(
        (r): PickTicketType => ({
          id,
          name: `票${id}`,
          price12h: r.p12,
          price24h: r.p12 + r.extra,
          meals12h: r.m12,
          meals24h: r.m12 + r.more,
          mealPeriods: r.mealPeriods,
          mealPrices: r.mealPrices,
          window: r.window,
          sortOrder: r.sortOrder,
        }),
      );
  const periods = (alone: fc.Arbitrary<boolean>) =>
    fc.record(
      Object.fromEntries(MEAL_PERIOD_KEYS.map((k) => [k, fc.record({ price: fc.integer({ min: 1, max: 50_000 }), sellAlone: alone })])) as Record<
        MealPeriodKey,
        fc.Arbitrary<{ price: number; sellAlone: boolean }>
      >,
    );
  const stay = fc.integer({ min: 0, max: 4 * 24 * 3_600_000 });
  const meals = (maxMs: number) => fc.array(fc.record({ period: periodKey, ms: fc.integer({ min: 0, max: maxMs }) }), { maxLength: 7 });
  const input = (alone: fc.Arbitrary<boolean>, bookedWindow: boolean) =>
    fc
      .record({
        booked: type(1, bookedWindow),
        others: fc.tuple(type(2, false), type(3, true), type(4, false)),
        periods: periods(alone),
        stay,
        grace: fc.integer({ min: 0, max: 60 }),
        delta: fc.integer({ min: -2, max: 0 }),
        floor: fc.boolean(),
        auto: fc.boolean(),
      })
      .chain((r) =>
        meals(r.stay).map(
          (ms): PickInput => ({
            checkedInAt: checkedIn,
            end: new Date(checkedIn.getTime() + r.stay),
            graceMinutes: r.grace,
            segmentsDelta: r.delta,
            booked: r.booked,
            candidates: r.others,
            auto: r.auto,
            floor: r.floor,
            meals: ms.map((m) => ({ period: m.period, at: new Date(checkedIn.getTime() + m.ms) })),
            periods: r.periods,
          }),
        ),
      );

  test('实际应收、餐段选择与计价提示', async ({ step }) => {
    await step('应收 = 每张票的档位价 + 另收的餐；都是非负整数分；24 小时一张，夜间票只一张；团队、团购的每张不比原票的档位价便宜', () => {
      forAll([input(fc.boolean(), true)], (i) => {
        const p = pickTicket(i);
        expect(isCents(p.amount)).toBe(true);
        expect(p.amount).toBe(sum(p.cards.map((c) => c.amount)));
        expect(p.ticketAmount).toBe(sum(p.cards.map((c) => c.base)));
        expect(p.ticketAmount + p.mealAmount).toBe(p.amount);
        expect(p.mealAmount).toBeGreaterThanOrEqual(0);
        for (const c of p.cards) {
          expect(c.amount).toBe(c.base + sum(c.meals.map((m) => m.price)));
          for (const m of c.meals) expect(isCents(m.price)).toBe(true);
          if (i.floor && i.auto && c.typeId !== i.booked.id && !c.night) {
            const t = [i.booked, ...i.candidates].find((x) => x.id === c.typeId)!;
            expect(c.segments === 2 ? t.price24h : t.price12h).toBeGreaterThanOrEqual(c.segments === 2 ? i.booked.price24h : i.booked.price12h);
          }
        }
        expect(p.cards.length).toBe(p.cards[0]!.night ? 1 : Math.ceil(p.segments / 2));
        // 不自动判定的：只按入场选的那张，门票与原来按时长算的一样
        if (!i.auto) {
          expect(p.cards.every((c) => c.typeId === i.booked.id)).toBe(true);
          if (!i.booked.window) expect(p.ticketAmount).toBe(priceTicket(i.booked, i.checkedInAt, i.end, i.graceMinutes, i.segmentsDelta).amount);
        }
        // 随门票结的每一餐只算一次
        expect(sum(p.cards.map((c) => c.meals.length))).toBe(i.meals.length);
      });
    });
    await step('餐段都能单买时就低收：不比只按入场选的那张算的多', () => {
      forAll([input(fc.constant(true), false)], (i) => {
        const auto = pickTicket({ ...i, auto: true });
        const only = pickTicket({ ...i, auto: true, candidates: [] });
        expect(auto.amount).toBeLessThanOrEqual(only.amount);
      });
    });
    await step('页面上写的「下次变价的时刻、变了以后多少钱」和到那时真算出来的一样', () => {
      forAll([input(fc.boolean(), true)], (i) => {
        const p = pickTicket(i);
        const jump = new Date(p.nextJumpAt);
        expect(jump.getTime()).toBeGreaterThanOrEqual(i.end.getTime());
        expect(pickTicket({ ...i, end: jump }).amount).toBe(p.amount);
        expect(pickTicket({ ...i, end: new Date(jump.getTime() + 1000) }).amount).toBe(p.nextAmount);
      });
    });
  });
});

describe('团队套餐清单的分账（src/shared/group-reception.ts quotaCover，1206-10）', () => {
  const kind = fc.constantFrom<'ticket' | 'item'>('ticket', 'item');
  const tier = fc.constantFrom<PriceTier>('standard', 'professional', 'premium');
  const quotaLine = fc
    .record({ kind, refId: fc.integer({ min: 1, max: 4 }), tier, qty: fc.integer({ min: 1, max: 5 }), unitCents: fc.integer({ min: 0, max: 100_000 }) })
    .map((l): GroupQuotaLine => ({ ...l, tier: l.kind === 'ticket' ? null : l.tier, name: '清单' }));
  const charge = fc
    .record({ kind, refId: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }), tier, quantity: fc.integer({ min: 0, max: 6 }), amount: fc.integer({ min: -1_000, max: 1_000_000 }) })
    .map((c): QuotaCharge => ({ ...c, tier: c.kind === 'ticket' ? null : c.tier }));

  test('主账份额、数量与换档差额', async ({ step }) => {
    await step('挂主的是整数分、在 0 到这一笔之间（自付的 = 这一笔 − 挂主的，也不为负）；清单里没有的、空清单全自付', () => {
      forAll([fc.array(quotaLine, { maxLength: 6 }), fc.array(charge, { maxLength: 8 })], (quota, charges) => {
        const out = quotaCover(quota, charges);
        expect(out).toHaveLength(charges.length);
        out.forEach((m, i) => {
          const c = charges[i]!;
          expect(Number.isSafeInteger(m)).toBe(true);
          expect(m).toBeGreaterThanOrEqual(0);
          expect(m).toBeLessThanOrEqual(Math.max(0, c.amount));
          const listed = quota.some((q) => q.kind === c.kind && (c.kind === 'ticket' || q.refId === c.refId));
          if (c.refId === null || c.quantity <= 0 || !listed) expect(m).toBe(0);
        });
        expect(quotaCover([], charges).every((m) => m === 0)).toBe(true);
      });
    });
    await step('同项目同档：份数以内整笔挂主，份数用完以后的自付', () => {
      forAll([fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 1_000_000 }), tier], (qty, amt, t) => {
        const quota: GroupQuotaLine[] = [{ kind: 'item', refId: 1, tier: t, name: '项目', qty, unitCents: 100 }];
        const out = quotaCover(
          quota,
          Array.from({ length: qty + 2 }, () => ({ kind: 'item', refId: 1, tier: t, quantity: 1, amount: amt }) as QuotaCharge),
        );
        expect(out.slice(0, qty).every((m) => m === amt)).toBe(true);
        expect(out.slice(qty).every((m) => m === 0)).toBe(true);
      });
    });
    await step('换了档的：挂主的不超过清单单价 × 用掉的份数', () => {
      forAll([fc.integer({ min: 1, max: 5 }), fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 1, max: 6 }), fc.integer({ min: 0, max: 1_000_000 })], (qty, unitCents, quantity, amount) => {
        const quota: GroupQuotaLine[] = [{ kind: 'item', refId: 1, tier: 'professional', name: '项目（专业）', qty, unitCents }];
        const [m] = quotaCover(quota, [{ kind: 'item', refId: 1, tier: 'premium', quantity, amount }]);
        expect(m).toBeLessThanOrEqual(unitCents * Math.min(qty, quantity));
        expect(m).toBeLessThanOrEqual(amount);
      });
    });
  });
});

describe('团队套餐按成交价收（src/shared/group-deal.ts，店主 2026-12-11 TD5、TD7）', () => {
  const kind = fc.constantFrom<'ticket' | 'item'>('ticket', 'item');
  const tier = fc.constantFrom<PriceTier>('standard', 'professional', 'premium');
  const quotaLine = fc
    .record({ kind, refId: fc.integer({ min: 1, max: 4 }), tier, qty: fc.integer({ min: 1, max: 3 }), unitCents: fc.integer({ min: 0, max: 100_000 }) })
    .map((l): GroupQuotaLine => ({ ...l, tier: l.kind === 'ticket' ? null : l.tier, name: '清单' }));
  const charge = fc
    .record({ kind, refId: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }), tier, quantity: fc.integer({ min: 1, max: 4 }), amount: fc.integer({ min: 0, max: 1_000_000 }) })
    .map((c): DealCharge => ({ ref: 'line', name: '一笔', quota: { ...c, tier: c.kind === 'ticket' ? null : c.tier } }));

  test('按成交价抵扣和整团结账', async ({ step }) => {
    await step('抵掉的是整数分、不超过这一笔；门票一共抵的不超过清单里门票的合计（超时、换贵的票超出的照收）；清单外的不抵', () => {
      forAll([fc.array(quotaLine, { maxLength: 6 }), fc.array(charge, { maxLength: 8 })], (quota, charges) => {
        const out = dealCover(quota, charges);
        const ticketCap = sum(quota.filter((q) => q.kind === 'ticket').map((q) => q.unitCents * q.qty));
        expect(sum(out.filter((_, i) => charges[i]!.quota.kind === 'ticket'))).toBeLessThanOrEqual(ticketCap);
        out.forEach((m, i) => {
          const c = charges[i]!.quota;
          expect(isCents(m)).toBe(true);
          expect(m).toBeLessThanOrEqual(c.amount);
          if (c.refId === null || !quota.some((q) => q.kind === c.kind && (c.kind === 'ticket' || q.refId === c.refId))) expect(m).toBe(0);
        });
        // 项目照分账同一个算法（quotaCover）：分账转给主手牌的和结账抵掉的是同一批
        const items = charges.map((c) => c.quota).filter((c) => c.kind === 'item');
        const itemOut = out.filter((_, i) => charges[i]!.quota.kind === 'item');
        expect(itemOut).toEqual(quotaCover(quota, items));
      });
    });
    await step('一个团最后一起结：套餐合计 = 成交价 × max(实到, 保底)；每张牌应收 = 门市价合计 − 抵掉的 + 1 份成交价', () => {
      forAll(
        [
          fc.integer({ min: 0, max: 1_000_000 }),
          fc.array(fc.array(charge, { maxLength: 5 }), { minLength: 1, maxLength: 8 }),
          fc.option(fc.integer({ min: 1, max: 12 }), { nil: null }),
          fc.array(quotaLine, { maxLength: 4 }),
        ],
        (deal, visits, minCount, quota) => {
          const plans = visits.map((cs, i) => dealVisitPlan(`A${i}`, deal, quota, cs));
          const short = dealShortfall(deal, visits.length, minCount);
          expect(sum(plans.map((p) => p.deal)) + short.amount).toBe(deal * Math.max(visits.length, minCount ?? 0));
          plans.forEach((p, i) => {
            const list = sum(visits[i]!.map((c) => c.quota.amount));
            expect(p.coveredTotal).toBe(sum(p.covered.map((c) => c.amount)));
            expect(p.coveredTotal).toBeLessThanOrEqual(list);
            expect(isCents(list - p.coveredTotal + p.deal)).toBe(true);
          });
        },
      );
    });
  });
});

describe('手牌结账的服务费（src/shared/frontdesk-billing.ts checkoutServiceFee，店主 2026-12-07 CX03 一律折后）', () => {
  const bases = fc.array(fc.integer({ min: 0, max: 10_000_000 }), { minLength: 1, maxLength: 8 });
  const bp = fc.integer({ min: 0, max: 3000 });
  const benefit = fc.integer({ min: 0, max: 100_000_000 });

  test('个人分摊与优惠后的服务费', async ({ step }) => {
    await step('分到各人的加起来正好是合计；都是非负整数分；合计 = (基数合计 − 优惠) × 比例，优惠超过基数时为 0', () => {
      forAll([bases, bp, benefit], (bs, rate, off) => {
        const plan = { bp: rate, visits: bs.map((base, i) => ({ visitId: i + 1, base })) };
        const f = checkoutServiceFee(plan, [{ method: 'member_discount', amount: off }]);
        expect(isCents(f.amount)).toBe(true);
        expect(f.amount).toBe(serviceFeeOf(Math.max(0, sum(bs) - off), rate));
        expect(sum([...f.byVisit.values()])).toBe(f.amount);
        for (const [id, cents] of f.byVisit) {
          expect(isCents(cents)).toBe(true);
          // 基数是 0 的客人分不到
          expect(bs[id - 1]).toBeGreaterThan(0);
        }
      });
    });
    await step('优惠越多服务费不会越多；不算优惠的收款（现金、储值、挂账）不影响服务费', () => {
      forAll([bases, bp, benefit, benefit], (bs, rate, a, b) => {
        const plan = { bp: rate, visits: bs.map((base, i) => ({ visitId: i + 1, base })) };
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        expect(checkoutServiceFee(plan, [{ method: 'discount', amount: hi }]).amount).toBeLessThanOrEqual(checkoutServiceFee(plan, [{ method: 'discount', amount: lo }]).amount);
        expect(
          checkoutServiceFee(plan, [
            { method: 'cash', amount: a },
            { method: 'wallet', amount: b },
            { method: 'on_account', amount: a },
          ]).amount,
        ).toBe(checkoutServiceFee(plan, []).amount);
      });
    });
  });
});

describe('几张手牌一起付的预付按张拆（src/shared/tag-deposit.ts splitPrepay，店主 2026-12-07 CX58）', () => {
  // 权重是每张手牌当时的应付（分）；一张手牌到十万元
  const weights = fc.array(fc.integer({ min: 0, max: 10_000_000 }), { minLength: 1, maxLength: 12 });

  test('按应付比例拆分与合计', async ({ step }) => {
    await step('拆出去的加起来正好是预付；每份是正整数分；顺序不变', () => {
      forAll([amount, weights], (total, ws) => {
        const parts = ws.map((weight, i) => ({ i, weight }));
        const r = splitPrepay(total, parts);
        expect(sum(r.map((p) => p.amount))).toBe(total);
        for (const p of r) expect(Number.isSafeInteger(p.amount) && p.amount > 0).toBe(true);
        const idx = r.map((p) => p.i);
        expect(idx).toEqual([...idx].sort((a, b) => a - b));
      });
    });
    await step('按应付的比例分，每份和准确比例差不到一分；应付多的不会分得少；有应付时应付为 0 的不分', () => {
      forAll([amount, weights], (total, ws) => {
        const parts = ws.map((weight, i) => ({ i, weight }));
        const w = ws.reduce((a, b) => a + b, 0);
        const eff = w > 0 ? ws : ws.map(() => 1);
        const effSum = eff.reduce((a, b) => a + b, 0);
        const got = new Map(splitPrepay(total, parts).map((p) => [p.i, p.amount]));
        ws.forEach((_, i) => {
          const exact = (total * eff[i]!) / effSum;
          expect(Math.abs((got.get(i) ?? 0) - exact)).toBeLessThan(1);
          if (w > 0 && ws[i] === 0) expect(got.has(i)).toBe(false);
        });
        ws.forEach((_, i) =>
          ws.forEach((_, j) => {
            if (eff[i]! > eff[j]!) expect(got.get(i) ?? 0).toBeGreaterThanOrEqual(got.get(j) ?? 0);
          }),
        );
      });
    });
  });
});

describe('技师按分钟提成（src/shared/clockroom.ts splitMinutes / lineCommission，12.08 TK6）', () => {
  const planned = fc.array(fc.integer({ min: 0, max: 600 }), { minLength: 1, maxLength: 6 });
  const actual = fc.integer({ min: 0, max: 2_000 });
  test('实际分钟分配与整数分提成', async ({ step }) => {
    await step('一张钟单的实际分钟分到几条明细：加起来正好是实际分钟，都是非负整数，每条与按比例的差不到 1 分钟', () => {
      forAll([actual, planned], (a, p) => {
        const out = splitMinutes(a, p);
        expect(out).toHaveLength(p.length);
        expect(sum(out)).toBe(a);
        expect(out.every((m) => Number.isSafeInteger(m) && m >= 0)).toBe(true);
        const weights = p.some((x) => x > 0) ? p : p.map(() => 1);
        out.forEach((m, i) => expect(Math.abs(m - (a * weights[i]!) / sum(weights))).toBeLessThan(1));
      });
    });
    await step('提成是非负整数分；单价是整数分，分开算的几条合起来正好等于整张钟单按实际分钟算的', () => {
      const rules = { ...DEFAULT_COMMISSION_RULES, perMinute: { boards: TANGQI_MINUTE_BOARDS, categories: { SPA: 'spa' }, items: {} } };
      const tier = fc.constantFrom<PriceTier>('standard', 'professional', 'premium');
      forAll([actual, planned, tier], (a, p, t) => {
        const parts = splitMinutes(a, p).map((m) => lineCommission(rules, { itemId: 1, tier: t, quantity: 1, amount: 0, callType: 'rotation', category: 'SPA', minutes: m }).base);
        expect(parts.every(isCents)).toBe(true);
        const whole = lineCommission(rules, { itemId: 1, tier: t, quantity: 1, amount: 0, callType: 'rotation', category: 'SPA', minutes: a }).base;
        expect(sum(parts)).toBe(whole);
      });
    });
  });
});

describe('团队分账拆门票里的畅玩券（src/shared/play-pass.ts splitPassFromTicket，2026-12-11 WQ19、WQ20）', () => {
  // 门票那一行 = 几张票的票价 + 并进去的畅玩券；打过折的 net 不超过 gross
  const input = fc
    .tuple(fc.array(fc.integer({ min: 0, max: 2_000_000 }), { minLength: 1, maxLength: 4 }), fc.array(fc.integer({ min: 1, max: 200_000 }), { maxLength: 4 }), fc.integer({ min: 0, max: 1000 }))
    .map(([bases, passes, permille]) => {
      const gross = sum(bases) + sum(passes);
      return { gross, net: Math.floor((gross * permille) / 1000), passes };
    });

  test('券额拆分和原价合计', async ({ step }) => {
    await step('几笔加起来正好是折后的门票；都是非负整数分；每张畅玩券分到的不超过它的原价、和按比例的差不到一分', () => {
      forAll([input], ({ gross, net, passes }) => {
        const r = splitPassFromTicket(net, gross, passes);
        expect(r.ticket + sum(r.passes)).toBe(net);
        expect(isCents(r.ticket)).toBe(true);
        expect(r.passes).toHaveLength(passes.length);
        r.passes.forEach((p, i) => {
          expect(isCents(p)).toBe(true);
          expect(p).toBeLessThanOrEqual(passes[i]!);
          if (gross > 0) expect(Math.abs(p - (passes[i]! * net) / gross)).toBeLessThan(1);
        });
      });
    });
    await step('没打折的原样拆：门票 = 原价 − 畅玩券，畅玩券按原价', () => {
      forAll([input], ({ gross, passes }) => {
        const r = splitPassFromTicket(gross, gross, passes);
        expect(r.passes).toEqual(passes);
        expect(r.ticket).toBe(gross - sum(passes));
      });
    });
  });
});

describe('一张票里分几次单独买的畅玩券（src/shared/ticket-pick.ts passOf、cardPassAmounts，验收 2026-12-11 P1）', () => {
  const H12: PickTicketType = { id: 1, name: '12小时浴票', hours: 12, price12h: 16800, price24h: 33600, meals12h: 0, meals24h: 0, mealPeriods: [], mealPrices: {}, window: null, sortOrder: 1 };
  const inAt = new Date('2026-12-10T00:00:00Z');
  const at = (minutes: number) => ({ at: new Date(inAt.getTime() + minutes * 60_000) });

  test('分次购买的每张券都计入应收', async ({ step }) => {
    await step('cardPassAmounts：一张一笔，加起来正好是并进门票的畅玩券；都是非负整数分，多出来的每张是券价', () => {
      forAll([fc.integer({ min: 0, max: 200_000 }), fc.integer({ min: 0, max: 6 }), fc.integer({ min: 1, max: 200_000 })], (main, count, price) => {
        const pass = { source: 'manual' as const, amount: main + count * price, ...(count ? { extra: { count, amount: count * price } } : {}) };
        const parts = cardPassAmounts({ pass });
        expect(sum(parts)).toBe(pass.amount);
        expect(parts.every(isCents)).toBe(true);
        expect(parts).toHaveLength((main > 0 ? 1 : 0) + count);
        expect(parts.slice(parts.length - count)).toEqual(Array.from({ length: count }, () => price));
      });
    });
    await step('12 小时票、在店 7–11 小时：单独买的每一份（折成 0 的）都收到钱——门票 = 票价 + 份数 × 券价，与照价挂过几行无关；拆成几笔加起来不变', () => {
      forAll([fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 2 }), fc.integer({ min: 420, max: 660 }), fc.integer({ min: 1, max: 50_000 })], (manual, paid, stay, price) => {
        const p = pickTicket({
          checkedInAt: inAt,
          end: new Date(inAt.getTime() + stay * 60_000),
          graceMinutes: 30,
          segmentsDelta: 0,
          booked: H12,
          candidates: [H12],
          auto: true,
          floor: false,
          meals: [],
          periods: {},
          playPass: { price, autoSwap: true, leisure: [], parks: [], manual: Array.from({ length: manual }, (_, i) => at(10 + i)), manualPaid: Array.from({ length: paid }, (_, i) => at(5 + i)) },
        });
        expect(p.ticketAmount).toBe(16800 + manual * price);
        expect(sum(p.cards.flatMap((c) => cardPassAmounts(c)))).toBe(manual * price);
      });
    });
  });
});

describe('双钟项目加单钟（半个项目）的价格（src/shared/catalog.ts halfClockCents，店主 2026-12-15）', () => {
  it('是整数分、至少 1 分；两个半个和整个最多差 1 分（单数分四舍五入）；加钟入账与商品库 -4、-5 用的是同一个数', () => {
    forAll([amount, fc.integer({ min: 1, max: 600 })], (cents, minutes) => {
      const half = halfClockCents(cents);
      expect(isCents(half) && half >= 1).toBe(true);
      expect(Math.abs(half * 2 - cents)).toBeLessThanOrEqual(1);
      expect(quoteExtension(minutes, cents, 'single', 70, 'double').unitPrice).toBe(half);
      // 整个加就是原价，单钟项目带 single 也是原价
      expect(quoteExtension(minutes, cents, 'double', 70, 'double').unitPrice).toBe(cents);
      expect(quoteExtension(minutes, cents, 'single', 70, 'single').unitPrice).toBe(cents);
    });
  });
});

it('经营看板按人次拆分的两项始终与收入变动对齐，取整误差不超过半分，正负半分都向正方向取整', () => {
  const visits = fc.integer({ min: 1, max: 200_000 });
  const revenue = fc.integer({ min: 0, max: 10_000_000_000 });
  const day = { version: 1, publishedAt: '2026-03-02T00:00:00Z', sales: 0, discount: 0, orders: 0, categories: null };
  forAll([visits, visits, revenue, revenue], (previous, current, before, after) => {
    const data = [
      { ...day, businessDate: '2026-02-01', visits: previous, revenue: before },
      { ...day, businessDate: '2026-03-01', visits: current, revenue: after },
    ];
    const { volume, spend } = boardPeriod(data, '2026-03-01', '2026-03-01', 'fourWeeks')!.drivers!;
    expect(Number.isSafeInteger(volume) && Number.isSafeInteger(spend)).toBe(true);
    expect(volume + spend).toBe(after - before);
    // 把误差换回分子比较，独立核对取整方向，不用小数近似判断半分。
    const denominator = BigInt(previous);
    const error = 2n * (BigInt(current - previous) * BigInt(before) - BigInt(volume) * denominator);
    expect(error >= -denominator && error < denominator).toBe(true);
  });
});

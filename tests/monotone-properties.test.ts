// 应收只增不减的属性测试（docs/VERIFICATION.md 第 8 节）：待得更久、多来一位、多点一件、多吃一餐，收的钱不该更少。
// 拦的是改封顶、升档、抵扣、比价时不小心让「多用反而少收」。不要数据库；具体算例（几点几分收多少、礼遇送几张）在各自的用例文件里，这里抓不到，不能代替。
// 别处已有、不重复：门票按时长计价（money-properties）、轰趴房几档（party-room-price-unit）、按小时换房跨 0 点（room-fee-run-quote-unit）。
//
// 有意不查的（多用反而少收是定下来的规矩，不是写漏）：
//   · 按摩后计时的房：过了 0 点这一晚最多收过夜价（JG3、JG4、JG53），多待到 0 点以后可以变便宜；
//   · 按摩礼遇：按摩加到达标那一下，应收少一张裸票（AY1），所以这里只查多一位同行，不查多做一项按摩；
//   · 免房费：按摩做到今日过夜标准可以免房费（RF91），多做按摩会少收；
//   · 自动定票种：先找含那一餐的票再比价（RE07）。两种票各只含一段「不单独卖」的餐时，多吃一餐可以便宜一点；店主 12-05 那套票含的餐一层套一层，
//     没有这种情形（最后一条专门查它），所以随机票种那条只查餐段都能单买的；
//   · 旧的客房收费方案允许把过夜价设得比钟点价低（只有后台试算还用，新价格表存不进去）。
// 店主以后定了新的封顶、满减，先在这里写明例外再改代码，不为了变绿放宽断言。
import { describe, expect, it } from 'vitest';
import { TICKETS_1205 } from '../src/client/features/admin/ticketRulesPreset';
import { DEFAULT_STORE_TIMEZONE } from '../src/shared/business-date';
import { massageGiftPlan, type MassageGiftVisit } from '../src/shared/cashier-gifts';
import { quoteExtension } from '../src/shared/clockroom';
import { MEAL_PERIOD_KEYS, type MealPeriodKey } from '../src/shared/dining-meals';
import { checkoutServiceFee, roundOffOf } from '../src/shared/frontdesk-billing';
import { dealShortfall, dealVisitPlan, type DealCharge } from '../src/shared/group-deal';
import type { GroupQuotaLine } from '../src/shared/group-reception';
import { roomFeeQuote } from '../src/shared/room-fee-calc';
import { defaultFeePlan, feePlanProblem, type RoomFeePlan } from '../src/shared/room-fees';
import { roomPricePlanProblem, roomPriceQuote, type RoomPricePlan, type RoomPriceTimeline } from '../src/shared/room-price-plan';
import { pickTicket, type PickInput, type PickTicketType } from '../src/shared/ticket-pick';
import { fc, forAll } from './property';

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = new Date('2026-12-16T00:00:00+08:00').getTime();
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
/** 整元的价钱（分） */
const yuan = (max: number) => fc.integer({ min: 1, max }).map((n) => n * 100);
const notLess = (later: number, now: number) => expect(later).toBeGreaterThanOrEqual(now);

describe('房费：待得更久不会更便宜', () => {
  const CLOCK = { timeZone: DEFAULT_STORE_TIMEZONE, businessStartHour: 6 };
  const startMin = fc.integer({ min: 0, max: 1439 });
  const stay = fc.integer({ min: 0, max: 72 * 60 });
  const more = fc.integer({ min: 1, max: DAY / MIN });
  const tiers = fc.array(fc.record({ hours: fc.integer({ min: 1, max: 24 }), price: yuan(3000) }), { minLength: 1, maxLength: 4 }).map((l) => l.sort((a, b) => a.hours - b.hours));
  /** 存不进后台的方案不算 */
  const valid = (plan: RoomPricePlan) => fc.pre(roomPricePlanProblem(plan) === null);
  const fee = (plan: RoomPricePlan, t: RoomPriceTimeline, endMs: number) => {
    const q = roomPriceQuote(plan, t, endMs, CLOCK);
    if (typeof q === 'string') throw new Error(q);
    return q.amount;
  };

  it('按小时加封顶', () => {
    forAll(
      [yuan(900), fc.integer({ min: 1, max: 6 }), yuan(300), yuan(2000), fc.integer({ min: 2, max: 24 }), startMin, stay, more],
      (startPrice, startHours, hourPrice, capPrice, capHours, s, a, d) => {
        const plan: RoomPricePlan = { mode: 'hourly', startPrice, startHours, hourPrice, capPrice, capHours };
        valid(plan);
        const t = { mode: 'hourly' as const, startMs: T0 + s * MIN };
        notLess(fee(plan, t, t.startMs + (a + d) * MIN), fee(plan, t, t.startMs + a * MIN));
      },
    );
  });

  it('只卖套餐', () => {
    forAll([tiers, fc.nat(3), stay, more], (ts, pick, a, d) => {
      const plan: RoomPricePlan = { mode: 'package', tiers: ts };
      valid(plan);
      const t = { mode: 'package' as const, startMs: T0, tierHours: ts[pick % ts.length]!.hours };
      notLess(fee(plan, t, T0 + (a + d) * MIN), fee(plan, t, T0 + a * MIN));
    });
  });

  it('客房钟点转过夜', () => {
    forAll([yuan(900), fc.integer({ min: 1, max: 8 }), fc.option(yuan(300), { nil: null }), yuan(1500), startMin, stay, more], (startPrice, startHours, hourPrice, overnightPrice, s, a, d) => {
      const plan: RoomPricePlan = { mode: 'hotel', startPrice, startHours, hourPrice, overnightPrice };
      valid(plan);
      const t = { mode: 'hotel' as const, stay: 'clock' as const, checkInMs: T0 + s * MIN };
      notLess(fee(plan, t, t.checkInMs + (a + d) * MIN), fee(plan, t, t.checkInMs + a * MIN));
    });
  });

  it('按人按小时：待得更久、多登记一位', () => {
    const inAt = fc.integer({ min: 0, max: 300 });
    forAll([yuan(100), fc.integer({ min: 1, max: 4 }), yuan(100), fc.array(inAt, { minLength: 1, maxLength: 5 }), inAt, stay, more], (startPrice, startHours, hourPrice, guests, extra, a, d) => {
      const plan: RoomPricePlan = { mode: 'person', startPrice, startHours, hourPrice };
      valid(plan);
      fc.pre(a >= Math.max(extra, ...guests));
      const of = (l: number[]) => ({ mode: 'person' as const, bands: l.map((m, i) => ({ band: `A${i}`, startMs: T0 + m * MIN, endMs: null })) });
      const now = fee(plan, of(guests), T0 + a * MIN);
      notLess(fee(plan, of(guests), T0 + (a + d) * MIN), now);
      notLess(fee(plan, of([...guests, extra]), T0 + a * MIN), now);
    });
  });

  it('旧方案：按小时满额转套餐、只卖套餐', () => {
    forAll([fc.constantFrom('hourly' as const, 'package' as const), yuan(300), fc.integer({ min: 0, max: 4 }), tiers, fc.nat(3), stay, more], (mode, hourPrice, minHours, packages, pick, a, d) => {
      const hourly = mode === 'hourly';
      const plan: RoomFeePlan = { ...defaultFeePlan('service'), mode, hourPrice: hourly ? hourPrice : null, minHours: hourly ? minHours : 0, autoPackage: hourly, packages };
      fc.pre(feePlanProblem(plan, 'service') === null);
      const q = (m: number) => {
        const r = roomFeeQuote([{ startMs: T0, plan, room: 'F1' }], T0 + m * MIN, hourly ? null : { kind: 'package', hours: packages[pick % packages.length]!.hours });
        if (typeof r === 'string') throw new Error(r);
        return r.amount;
      };
      notLess(q(a + d), q(a));
    });
  });
});

describe('团队、加钟、服务费、礼遇', () => {
  const kind = fc.constantFrom<'ticket' | 'item'>('ticket', 'item');
  const tier = fc.constantFrom('standard' as const, 'professional' as const);
  const quotaLine = fc
    .record({ kind, refId: fc.integer({ min: 1, max: 3 }), tier, qty: fc.integer({ min: 1, max: 3 }), unitCents: yuan(1000) })
    .map((l): GroupQuotaLine => ({ ...l, tier: l.kind === 'ticket' ? null : l.tier, name: '清单' }));
  const charge = fc
    .record({ kind, refId: fc.integer({ min: 1, max: 4 }), tier, quantity: fc.integer({ min: 1, max: 3 }), amount: yuan(3000) })
    .map((c): DealCharge => ({ ref: 'line', name: '一笔', quota: { ...c, tier: c.kind === 'ticket' ? null : c.tier } }));
  const charges = fc.array(charge, { maxLength: 4 });
  const guaranteed = fc.option(fc.integer({ min: 1, max: 10 }), { nil: null });

  it('团队套餐：一位多点一件，这位不会少收；多来一位，整团（含保底差额）不会少收', () => {
    forAll([yuan(3000), fc.array(quotaLine, { maxLength: 5 }), fc.array(charges, { minLength: 1, maxLength: 6 }), charge, charges, guaranteed], (deal, quota, visits, extra, newcomer, min) => {
      const due = (cs: DealCharge[]) => sum(cs.map((c) => c.quota.amount)) - dealVisitPlan('A', deal, quota, cs).coveredTotal + deal;
      const team = (l: DealCharge[][]) => sum(l.map(due)) + dealShortfall(deal, l.length, min).amount;
      notLess(due([...visits[0]!, extra]), due(visits[0]!));
      notLess(team([...visits, newcomer]), team(visits));
    });
  });

  it('加单钟不比加双钟贵；折后金额越大，加服务费再抹零以后越大', () => {
    const mode = fc.constantFrom('none' as const, 'fen' as const, 'jiao' as const, 'ten' as const);
    forAll(
      [fc.integer({ min: 30, max: 180 }), yuan(3000), fc.integer({ min: 0, max: 500_000 }), fc.integer({ min: 1, max: 100_000 }), fc.integer({ min: 0, max: 3000 }), mode],
      (minutes, price, base, add, bp, round) => {
        notLess(quoteExtension(minutes, price, 'double').unitPrice, quoteExtension(minutes, price, 'single').unitPrice);
        const due = (b: number) => {
          const n = b + checkoutServiceFee({ bp, visits: [{ visitId: 1, base: b }] }, []).amount;
          return n - roundOffOf(n, round);
        };
        notLess(due(base + add), due(base));
      },
    );
  });

  it('按摩礼遇：多一位同行一起结，不会少收', () => {
    const rules = { enabled: true, memberEvery: 160_000, guestEvery: 180_000, bare12h: 39_900, bare24h: 49_900 };
    const guest = (visitId: number) =>
      fc
        .record({ member: fc.boolean(), massage: yuan(6000), base: yuan(600), segments: fc.constantFrom<1 | 2>(1, 2) })
        .map((r): MassageGiftVisit => ({ visitId, tagCode: `A${visitId}`, member: r.member, massage: r.massage, tickets: [{ index: 0, base: r.base, segments: r.segments }] }));
    forAll([fc.tuple(guest(1), guest(2), guest(3)), guest(4)], (visits, newcomer) => {
      const due = (l: readonly MassageGiftVisit[]) => sum(l.map((v) => v.massage + v.tickets[0]!.base)) - massageGiftPlan(rules, l).total;
      notLess(due([...visits, newcomer]), due(visits));
    });
  });
});

describe('按实际定票种：多吃一餐、多玩一样、多待一会不会更便宜', () => {
  const period = fc.constantFrom<MealPeriodKey>(...MEAL_PERIOD_KEYS);

  it('随机的票种（餐段都能单买）', () => {
    const inMs = T0 + 10 * 60 * MIN;
    const price: Record<MealPeriodKey, number> = { breakfast: 9900, lunch: 9900, dinner: 19_900, supper: 9900 };
    const type = (id: number, hours: 6 | 12 | 24) =>
      fc.record({ price: yuan(900), meal: fc.boolean(), periods: fc.uniqueArray(period, { maxLength: 4 }) }).map((r): PickTicketType => {
        const meals = r.meal ? 1 : 0;
        return { id, name: `票${id}`, hours, price12h: r.price, price24h: r.price, meals12h: meals, meals24h: meals, mealPeriods: r.periods, mealPrices: {}, window: null, sortOrder: id };
      });
    const minute = fc.integer({ min: 0, max: 600 });
    const meal = fc.record({ period, m: minute });
    const play = fc.record({ amount: yuan(200), m: minute });
    const types = fc.tuple(type(1, 12), type(2, 12), type(3, 24), type(4, 24), type(5, 6));
    const at = (m: number) => new Date(inMs + m * MIN);
    forAll(
      [types, fc.array(meal, { maxLength: 4 }), fc.array(play, { maxLength: 3 }), fc.integer({ min: 600, max: 60 * 60 }), fc.boolean(), meal, play, fc.integer({ min: 1, max: 14 * 60 })],
      (ts, meals, plays, stay, autoSwap, oneMeal, onePlay, more) => {
        const due = (o: { meals?: typeof meals; plays?: typeof plays; stay?: number }) => {
          const input: PickInput = {
            checkedInAt: at(0),
            end: at(o.stay ?? stay),
            graceMinutes: 15,
            segmentsDelta: 0,
            booked: ts[0],
            candidates: ts.slice(1),
            auto: true,
            floor: false,
            meals: (o.meals ?? meals).map((x) => ({ period: x.period, at: at(x.m) })),
            periods: Object.fromEntries(MEAL_PERIOD_KEYS.map((k) => [k, { price: price[k], sellAlone: true }])),
            playPass: { price: 16_800, autoSwap, leisure: (o.plays ?? plays).map((x) => ({ at: at(x.m), amount: x.amount, type: 'PS5' })), parks: [], manual: [] },
          };
          return pickTicket(input).amount;
        };
        const now = due({});
        notLess(due({ meals: [...meals, oneMeal] }), now);
        notLess(due({ plays: [...plays, onePlay] }), now);
        // 12 小时的票都比 6 小时的便宜是票价设反了，不算
        if (Math.min(ts[0].price12h, ts[1].price12h) < ts[4].price12h) return;
        notLess(due({ stay: 300 + more }), due({ stay: 300 }));
        const day = Math.min(stay, DAY / MIN);
        notLess(due({ stay: day + more }), due({ stay: day }));
      },
    );
  });

  it('店主 12-05 那套四种票（早餐、午餐、夜宵不单独卖）：几点来、待多久、吃哪几餐都一样', () => {
    const types = TICKETS_1205.map(
      (t, i): PickTicketType => ({
        id: i + 1,
        name: t.name,
        hours: null,
        price12h: t.price12h,
        price24h: t.price24h,
        meals12h: t.meals,
        meals24h: t.meals,
        mealPeriods: t.mealPeriods,
        mealPrices: t.mealPrices,
        window: t.window ? { ...t.window, timeZone: DEFAULT_STORE_TIMEZONE } : null,
        sortOrder: t.sortOrder,
      }),
    );
    /** 每一餐几点吃（当天第几分钟）、餐段价 */
    const served: Record<MealPeriodKey, { m: number; price: number; sellAlone: boolean }> = {
      breakfast: { m: 480, price: 9900, sellAlone: false },
      lunch: { m: 720, price: 19_900, sellAlone: false },
      dinner: { m: 1080, price: 39_900, sellAlone: true },
      supper: { m: 1440, price: 9900, sellAlone: false },
    };
    const slots = [0, 1, 2, 3].flatMap((d) => MEAL_PERIOD_KEYS.map((k) => ({ period: k, at: new Date(T0 + d * DAY + served[k].m * MIN) })));
    let added = 0;
    forAll(
      [fc.integer({ min: 0, max: 1439 }), fc.integer({ min: 1, max: 60 * 60 }), fc.integer({ min: 0, max: 720 }), fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }), fc.nat(15), fc.nat(3)],
      (inMin, stay, more, eat, add, booked) => {
        const inMs = T0 + inMin * MIN;
        const end = inMs + stay * MIN;
        const here = (s: { at: Date }) => s.at.getTime() >= inMs && s.at.getTime() <= end;
        const due = (ate: (i: number) => boolean, endMs: number) =>
          pickTicket({
            checkedInAt: new Date(inMs),
            end: new Date(endMs),
            graceMinutes: 30,
            segmentsDelta: 0,
            booked: types[booked]!,
            candidates: types,
            auto: true,
            floor: false,
            meals: slots.filter((s, i) => ate(i) && here(s)),
            periods: served,
          }).amount;
        const now = due((i) => eat[i]! && i !== add, end);
        notLess(
          due((i) => eat[i]! && i !== add, end + more * MIN),
          now,
        );
        if (!here(slots[add]!)) return;
        added++;
        notLess(
          due((i) => eat[i]! || i === add, end),
          now,
        );
      },
      2000,
    );
    // 确实试到了「在店期间多吃一餐」的情形
    expect(added).toBeGreaterThan(200);
  });
});

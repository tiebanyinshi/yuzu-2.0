// 6 小时浴票 + 畅玩券（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）的纯函数部分：pickTicket 的 6 小时票、每张票的畅玩券、随票娱乐费。
// 秒级，不要数据库。价钱是编的：12 小时浴票 168、24 小时浴票 298、6 小时浴票+畅玩券 168、畅玩券 99、含餐 24 小时 398。

import { describe, expect, it } from 'vitest';
import { ticketFace, ticketPriceText, ticketTiers } from '../src/shared/checkout';
import {
  cardPassAmounts,
  leisureExtraLineName,
  passCharged,
  pickTicket,
  ticketExtraLines,
  ticketExtraOf,
  ticketPassSuffix,
  type PickInput,
  type PickPlayPass,
  type PickTicketType,
} from '../src/shared/ticket-pick';

const sh = (s: string) => new Date(`${s}+08:00`);
const t = (id: number, name: string, hours: 6 | 12 | 24, price: number, over: Partial<PickTicketType> = {}): PickTicketType => ({
  id,
  name,
  hours,
  ...ticketTiers(hours, price, 0),
  mealPeriods: [],
  mealPrices: {},
  window: null,
  sortOrder: id * 10,
  ...over,
});
const H12 = t(1, '12小时浴票', 12, 16800);
const H24 = t(2, '24小时浴票', 24, 29800);
const SIX = t(3, '6小时浴票+畅玩券', 6, 16800);
const MEAL24 = t(4, '24小时含餐', 24, 39800, { meals12h: 3, meals24h: 3, mealPeriods: ['breakfast', 'lunch', 'supper'] });
const ALL = [H12, H24, SIX, MEAL24];
const PASS = 9900;

const play = (over: Partial<PickPlayPass> = {}): PickPlayPass => ({ price: PASS, autoSwap: true, leisure: [], parks: [], manual: [], ...over });
const pick = (over: Partial<PickInput> & Pick<PickInput, 'checkedInAt' | 'end'>) =>
  pickTicket({
    graceMinutes: 30,
    segmentsDelta: 0,
    booked: H12,
    candidates: ALL,
    auto: true,
    floor: false,
    meals: [],
    periods: { lunch: { price: 19900, sellAlone: false } },
    playPass: play(),
    ...over,
  });
const leisure = (at: string, amount: number, type = '网吧') => ({ at: sh(at), amount, type });

describe('6 小时票（WQ1、WQ2）', () => {
  it('存成两档一样的价；选票种写「6 小时 ¥168（含畅玩券）」', () => {
    expect(ticketTiers(6, 16800, 2)).toEqual({ price12h: 16800, price24h: 16800, meals12h: 2, meals24h: 2 });
    expect(ticketFace(SIX)).toEqual({ price: 16800, meals: 0 });
    expect(ticketPriceText({ ...SIX, windowStart: null, windowEnd: null })).toBe('6 小时 ¥168.00（含畅玩券）');
  });

  it('买套餐、4 小时走：收套餐价，娱乐 ¥120 全免（含在套餐的畅玩券里）', () => {
    const p = pick({ booked: SIX, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T14:00:00'), playPass: play({ leisure: [leisure('2026-12-10T11:00:00', 12000)] }) });
    expect(p).toMatchObject({ typeId: 3, amount: 16800, ticketAmount: 16800, leisureAmount: 0, tierLabel: '6 小时票' });
    expect(p.cards[0]).toMatchObject({ pass: { source: 'package', amount: 0 }, leisure: { amount: 12000, charged: 0, types: ['网吧'] } });
    expect(p.reason).toContain('娱乐 ¥120.00 含在套餐的畅玩券里');
  });

  it('宽限之内（6 小时 20 分）还算套餐；过了宽限换 12 小时票', () => {
    const inAt = sh('2026-12-10T10:00:00');
    expect(pick({ booked: SIX, checkedInAt: inAt, end: sh('2026-12-10T16:20:00') }).typeId).toBe(3);
    const over = pick({ booked: SIX, checkedInAt: inAt, end: sh('2026-12-10T16:40:00') });
    expect(over).toMatchObject({ typeId: 1, amount: 16800, ticketAmount: 16800, leisureAmount: 0 });
    expect(over.cards[0]!.pass).toBeNull();
    expect(over.reason).toContain('超过 6 小时，「6小时浴票+畅玩券」换成 12 小时的票');
  });

  it('套餐超过 6 小时、没玩娱乐：只收 12 小时票，不收畅玩券（WQ3「没玩就不收」）', () => {
    const p = pick({ booked: SIX, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00') });
    expect(p).toMatchObject({ typeId: 1, amount: 16800 });
    expect(passCharged(p.cards)).toBe(false);
  });

  it('套餐超过 6 小时、玩了 ¥120：12 小时票 + 畅玩券 99 并进门票；玩了 ¥39：12 小时票 + 随票娱乐费 39', () => {
    const base = { booked: SIX, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00') };
    const big = pick({ ...base, playPass: play({ leisure: [leisure('2026-12-10T11:00:00', 8000), leisure('2026-12-10T13:00:00', 4000, 'PS5')] }) });
    expect(big).toMatchObject({ typeId: 1, amount: 16800 + PASS, ticketAmount: 16800 + PASS, leisureAmount: 0 });
    expect(big.cards[0]!.pass).toEqual({ source: 'auto', amount: PASS });
    expect(passCharged(big.cards)).toBe(true);
    expect(big.reason).toContain('娱乐 ¥120.00 超过券价，自动收一张畅玩券');

    const small = pick({ ...base, playPass: play({ leisure: [leisure('2026-12-10T11:00:00', 3900)] }) });
    expect(small).toMatchObject({ typeId: 1, amount: 16800 + 3900, ticketAmount: 16800, leisureAmount: 3900 });
    expect(small.reason).toContain('娱乐 ¥39.00 不到券价，照实收随票娱乐费');
  });

  it('超过 6 小时、吃了午餐：换成含餐的 24 小时票（门票再换档），玩了的另算畅玩券', () => {
    const p = pick({
      booked: SIX,
      checkedInAt: sh('2026-12-10T10:00:00'),
      end: sh('2026-12-10T20:00:00'),
      meals: [{ period: 'lunch', at: sh('2026-12-10T12:00:00') }],
      playPass: play({ leisure: [leisure('2026-12-10T14:00:00', 12000)] }),
    });
    // 午餐不单独卖：先找含午餐的票 → 含餐 24 小时 398 + 券 99（娱乐 ¥120 超过券价）
    expect(p).toMatchObject({ typeId: 4, amount: 39800 + PASS, ticketAmount: 39800 + PASS, mealAmount: 0 });
    expect(p.cards[0]!.pass).toEqual({ source: 'auto', amount: PASS });
  });

  it('入场选了套餐、不自动判定的，超过 6 小时也换 12 / 24 小时的票；一种都没有才按每 6 小时一张收', () => {
    const base = { booked: SIX, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00') };
    expect(pick({ ...base, auto: false })).toMatchObject({ typeId: 1, amount: 16800 });
    const alone = pick({ ...base, auto: false, candidates: [] });
    expect(alone).toMatchObject({ typeId: 3, amount: 16800 * 2, tierLabel: '6 小时票 × 2' });
  });
});

describe('买 12 / 24 小时票、6 小时内走（WQ7）', () => {
  const day = { checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T14:00:00') };

  it('没玩娱乐：照原来的 12 小时票（与套餐同价，取入场选的）', () => {
    expect(pick(day)).toMatchObject({ typeId: 1, amount: 16800 });
  });

  it('玩了（哪怕 ¥39）：套餐同价更省，改按套餐收、娱乐免费', () => {
    const p = pick({ ...day, playPass: play({ leisure: [leisure('2026-12-10T11:00:00', 3900)] }) });
    expect(p).toMatchObject({ typeId: 3, amount: 16800, leisureAmount: 0 });
  });

  it('12 小时票比套餐便宜时：比一比，取应收少的', () => {
    const cheap = { ...H12, price12h: 12800, price24h: 25600 };
    const few = pick({ ...day, booked: cheap, candidates: [cheap, H24, SIX], playPass: play({ leisure: [leisure('2026-12-10T11:00:00', 3900)] }) });
    expect(few).toMatchObject({ typeId: 1, amount: 12800 + 3900 });
    const lots = pick({ ...day, booked: cheap, candidates: [cheap, H24, SIX], playPass: play({ leisure: [leisure('2026-12-10T11:00:00', 12000)] }) });
    expect(lots).toMatchObject({ typeId: 3, amount: 16800 });
  });
});

describe('畅玩券跟着门票、一张票一张（WQ4–WQ6、WQ15）', () => {
  it('24 小时票 + 单独买的畅玩券：前 24 小时玩的全免；在店 26 小时，最后 2 小时玩了 1 小时 → 第二张按套餐（WQ2 的 2B）', () => {
    const p = pick({
      booked: H24,
      checkedInAt: sh('2026-12-10T10:00:00'),
      end: sh('2026-12-11T12:00:00'),
      playPass: play({
        manual: [{ at: sh('2026-12-10T10:05:00') }],
        leisure: [leisure('2026-12-10T12:00:00', 16000), leisure('2026-12-11T10:30:00', 3900)],
      }),
    });
    expect(p.cards).toHaveLength(2);
    // 单独买的畅玩券买单时核算（店主 2026-12-11，WQ15）：第一张收一张、并进门票；第二张那段管不到，按套餐
    expect(p.cards[0]).toMatchObject({ typeId: 2, pass: { source: 'manual', amount: PASS }, leisure: { amount: 16000, charged: 0 } });
    expect(p.cards[1]).toMatchObject({ typeId: 3, pass: { source: 'package', amount: 0 } });
    expect(p).toMatchObject({ amount: 29800 + PASS + 16800, ticketAmount: 29800 + PASS + 16800, leisureAmount: 0 });
  });

  it('在店 26 小时、最后 2 小时没玩：第二张照 12 小时票（与套餐同价取不含券的那一张也一样的钱）', () => {
    const p = pick({ booked: H24, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-11T12:00:00') });
    expect(p.amount).toBe(29800 + 16800);
    expect(passCharged(p.cards)).toBe(false);
  });

  it('录了新生乐园门票：一定收一张畅玩券；套餐含了的不重复收', () => {
    const base = { checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00'), playPass: play({ parks: [{ at: sh('2026-12-10T11:00:00') }] }) };
    const p = pick(base);
    expect(p).toMatchObject({ typeId: 1, amount: 16800 + PASS });
    expect(p.cards[0]!.pass).toEqual({ source: 'park', amount: PASS });
    expect(p.reason).toContain('去了新生乐园，收一张畅玩券');
    const short = pick({ ...base, end: sh('2026-12-10T14:00:00') });
    expect(short).toMatchObject({ typeId: 3, amount: 16800 });
  });

  it('单独买的畅玩券买单时核算（店主 2026-12-11 WQ15「按套餐收」）：6 小时内走按套餐 168，单独买的不另收', () => {
    const p = pick({
      checkedInAt: sh('2026-12-10T10:00:00'),
      end: sh('2026-12-10T14:00:00'),
      playPass: play({ manual: [{ at: sh('2026-12-10T10:10:00') }], leisure: [leisure('2026-12-10T11:00:00', 12000)] }),
    });
    expect(p).toMatchObject({ typeId: 3, amount: 16800, ticketAmount: 16800, leisureAmount: 0 });
    expect(p.cards[0]!.pass).toEqual({ source: 'package', amount: 0, manual: true });
    expect(p.reason).toContain('单独买的畅玩券含在套餐里、不另收');
    // 没玩也一样：买了券、3 小时走，套餐与「12 小时票 + 券」比，按套餐
    const idle = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T13:00:00'), playPass: play({ manual: [{ at: sh('2026-12-10T10:10:00') }] }) });
    expect(idle).toMatchObject({ typeId: 3, amount: 16800 });
  });

  it('单独买的畅玩券、待 10 小时：12 小时票 + 畅玩券 99 并进门票，娱乐不另收', () => {
    const p = pick({
      checkedInAt: sh('2026-12-10T08:00:00'),
      end: sh('2026-12-10T18:00:00'),
      playPass: play({ manual: [{ at: sh('2026-12-10T08:10:00') }], leisure: [leisure('2026-12-10T09:00:00', 3900)] }),
    });
    expect(p).toMatchObject({ typeId: 1, amount: 16800 + PASS, ticketAmount: 16800 + PASS, leisureAmount: 0 });
    expect(p.cards[0]!.pass).toEqual({ source: 'manual', amount: PASS });
    expect(p.reason).toContain('单独买了畅玩券，买单时收一张');
  });

  it('升级前照价挂了的畅玩卷（manualPaid，已经收了钱）：那张票不再按套餐、也不再收（免得收两张）', () => {
    const p = pick({
      checkedInAt: sh('2026-12-10T10:00:00'),
      end: sh('2026-12-10T14:00:00'),
      playPass: play({ manualPaid: [{ at: sh('2026-12-10T10:10:00') }], leisure: [leisure('2026-12-10T11:00:00', 12000)] }),
    });
    expect(p).toMatchObject({ typeId: 1, amount: 16800, leisureAmount: 0 });
    expect(p.cards[0]!.pass).toEqual({ source: 'manual', amount: 0 });
  });

  it('团队套餐每人配了畅玩券（WQ19「照付」）：没玩也收一张、并进门票；6 小时内走的按套餐、不重复收', () => {
    const team = play({ team: [{ at: sh('2026-12-10T10:00:00') }] });
    const p = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00'), playPass: team });
    expect(p).toMatchObject({ typeId: 1, amount: 16800 + PASS, leisureAmount: 0 });
    expect(p.cards[0]!.pass).toEqual({ source: 'team', amount: PASS });
    expect(p.reason).toContain('团队套餐含畅玩券，照券价收一张');
    const short = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T14:00:00'), playPass: team });
    expect(short).toMatchObject({ typeId: 3, amount: 16800 });
    // 清单配 1 份：只管第一张票；第二张那段玩了 ¥39 照实收
    const long = pick({
      booked: H24,
      checkedInAt: sh('2026-12-10T10:00:00'),
      end: sh('2026-12-11T20:00:00'),
      playPass: play({ team: [{ at: sh('2026-12-10T10:00:00') }], leisure: [leisure('2026-12-11T12:00:00', 3900)] }),
    });
    expect(long.cards[0]!.pass).toEqual({ source: 'team', amount: PASS });
    expect(long.cards[1]!.pass ?? null).toBeNull();
    expect(long.leisureAmount).toBe(3900);
  });

  // 验收 2026-12-11 P1 manual-pass-separate-postings-undercharge：分几次各挂一份，原来一张票只收一张，每多挂一次少收 99。
  // 一张票最多配一张：多出来的每张照价收，与一次挂两份（照价挂了 198 的那一行，manualPaid）收的一样多
  it('分几次单独买了两份、待 10 小时：一张票只配一张，多的那张照价收——门票 168 + 198，与一次挂两份一样（原来只收 168 + 99）', () => {
    const at = { checkedInAt: sh('2026-12-10T08:00:00'), end: sh('2026-12-10T18:00:00') };
    const twice = pick({ ...at, playPass: play({ manual: [{ at: sh('2026-12-10T08:10:00') }, { at: sh('2026-12-10T08:20:00') }] }) });
    expect(twice).toMatchObject({ typeId: 1, amount: 16800 + 2 * PASS, ticketAmount: 16800 + 2 * PASS, leisureAmount: 0 });
    expect(twice.cards[0]!.pass).toEqual({ source: 'manual', amount: 2 * PASS, extra: { count: 1, amount: PASS } });
    expect(twice.reason).toContain('另外单独买的 1 张照价收 ¥99.00（一张票最多配一张）');
    expect(cardPassAmounts(twice.cards[0]!)).toEqual([PASS, PASS]);
    // 一次挂两份：那一行照价 198 挂上（不在门票里），门票只收 168；两种合计一样
    const once = pick({ ...at, playPass: play({ manualPaid: [{ at: sh('2026-12-10T08:10:00') }] }) });
    expect(once.amount + 2 * PASS).toBe(twice.amount);
    // 照价挂过的那一行之后又单独买一份：那张票已经有券，后来的照价收
    const after = pick({ ...at, playPass: play({ manualPaid: [{ at: sh('2026-12-10T08:10:00') }], manual: [{ at: sh('2026-12-10T09:00:00') }] }) });
    expect(after.cards[0]!.pass).toEqual({ source: 'manual', amount: PASS, extra: { count: 1, amount: PASS } });
    expect(cardPassAmounts(after.cards[0]!)).toEqual([PASS]);
  });

  it('分几次单独买：6 小时内走按套餐，套餐含一张、多的照价收；团队配了的同样只多收多出来的；不同的两张票各配一张、不多收', () => {
    const two = [{ at: sh('2026-12-10T10:10:00') }, { at: sh('2026-12-10T10:20:00') }];
    const short = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T14:00:00'), playPass: play({ manual: two }) });
    expect(short).toMatchObject({ typeId: 3, amount: 16800 + PASS });
    expect(short.cards[0]!.pass).toEqual({ source: 'package', amount: PASS, manual: true, extra: { count: 1, amount: PASS } });
    expect(short.reason).toContain('单独买的畅玩券含在套餐里、不另收，另外单独买的 1 张照价收 ¥99.00');
    const team = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00'), playPass: play({ team: [{ at: sh('2026-12-10T10:00:00') }], manual: two }) });
    expect(team.cards[0]!.pass).toEqual({ source: 'team', amount: 2 * PASS, extra: { count: 1, amount: PASS } });
    expect(cardPassAmounts(team.cards[0]!)).toEqual([PASS, PASS]);
    // 在店 30 小时、两天各买一份：每张票一张，不算多
    const days = pick({
      booked: H24,
      checkedInAt: sh('2026-12-10T10:00:00'),
      end: sh('2026-12-11T16:00:00'),
      playPass: play({ manual: [{ at: sh('2026-12-10T10:10:00') }, { at: sh('2026-12-11T12:00:00') }] }),
    });
    expect(days.cards.map((c) => c.pass?.extra ?? null)).toEqual([null, null]);
    expect(days.cards[0]!.pass).toMatchObject({ source: 'manual', amount: PASS });
  });

  it('每张票分开算：第一张玩了 ¥120 收一张，第二张玩了 ¥39 照实收', () => {
    const p = pick({
      booked: H24,
      checkedInAt: sh('2026-12-10T10:00:00'),
      end: sh('2026-12-11T20:00:00'),
      playPass: play({ leisure: [leisure('2026-12-10T12:00:00', 12000), leisure('2026-12-11T12:00:00', 3900, 'PS5')] }),
    });
    expect(p.cards).toHaveLength(2);
    expect(p.cards[0]).toMatchObject({ pass: { source: 'auto', amount: PASS } });
    expect(p.cards[1]).toMatchObject({ pass: null, leisure: { charged: 3900, types: ['PS5'] } });
    expect(p).toMatchObject({ ticketAmount: 29800 + PASS + 16800, leisureAmount: 3900 });
    expect(leisureExtraLineName(p.cards)).toBe('随票娱乐费 · PS5');
  });

  it('一次开台跨两张票：按开台的时间算在前一张（WQ14）', () => {
    const p = pick({ booked: H24, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-11T20:00:00'), playPass: play({ leisure: [leisure('2026-12-11T09:00:00', 12000)] }) });
    expect(p.cards[0]).toMatchObject({ pass: { source: 'auto', amount: PASS } });
    expect(p.cards[1]!.leisure).toBeNull();
  });

  it('自动换关着：娱乐费照实收（录了新生乐园的照样收券）', () => {
    const p = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00'), playPass: play({ autoSwap: false, leisure: [leisure('2026-12-10T11:00:00', 12000)] }) });
    expect(p).toMatchObject({ amount: 16800 + 12000, leisureAmount: 12000 });
  });

  it('规则不生效（没有 playPass）：与原来一样，6 小时票只在短的那一张、没有畅玩券字段', () => {
    const p = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00'), playPass: null });
    expect(p).toMatchObject({ typeId: 1, amount: 16800, leisureAmount: 0 });
    expect(p.cards[0]).not.toHaveProperty('pass');
  });

  // 2026-12-11 运维报的 P1：规则开着时随门票结（折成 0）的那几行，结账时规则不生效了（关开关、「畅玩卷」停用 / 价改成 0……）
  // 原来读不到就当没有，娱乐全免；现在照价收进随票娱乐费（docs/PLAY_PASS.md「规则不生效时娱乐照价收」）
  describe('已随门票结、结账时规则不生效了（off）：照价收', () => {
    const off = (items: { at: string; amount: number; type?: string }[]): PickPlayPass => ({
      ...play({ price: 0, autoSwap: false }),
      off: true,
      leisure: items.map((l) => leisure(l.at, l.amount, l.type)),
    });

    it('12 小时票、网吧 39：门票 168 + 随票娱乐费 39，不收畅玩券', () => {
      const p = pick({ checkedInAt: sh('2026-12-10T09:00:00'), end: sh('2026-12-10T16:00:00'), playPass: off([{ at: '2026-12-10T09:00:00', amount: 3900 }]) });
      expect(p).toMatchObject({ typeId: 1, amount: 16800 + 3900, ticketAmount: 16800, leisureAmount: 3900 });
      expect(p.cards[0]).not.toHaveProperty('pass');
      expect(p.cards[0]!.leisure).toEqual({ amount: 3900, charged: 3900, types: ['网吧'] });
      expect(p.reason).toContain('畅玩券规则现在不生效，已随门票结的 ¥39.00 照价收随票娱乐费');
    });

    it('超过券价也不自动换、录过新生乐园门票的照价收那一张；名字写上', () => {
      const p = pick({
        checkedInAt: sh('2026-12-10T09:00:00'),
        end: sh('2026-12-10T17:00:00'),
        playPass: off([
          { at: '2026-12-10T09:00:00', amount: 11860 },
          { at: '2026-12-10T15:00:00', amount: 5000, type: '新生乐园门票' },
        ]),
      });
      expect(p).toMatchObject({ amount: 16800 + 16860, ticketAmount: 16800, leisureAmount: 16860 });
      expect(passCharged(p.cards)).toBe(false);
      expect(leisureExtraLineName(p.cards)).toBe('随票娱乐费 · 网吧、新生乐园门票');
    });

    it('套餐 6 小时内也照价收（规则不生效时套餐不含娱乐）；每张票各收各的', () => {
      const six = pick({ booked: SIX, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T14:00:00'), playPass: off([{ at: '2026-12-10T11:00:00', amount: 3900 }]) });
      expect(six).toMatchObject({ typeId: 3, amount: 16800 + 3900, leisureAmount: 3900 });
      const two = pick({
        booked: H24,
        checkedInAt: sh('2026-12-10T10:00:00'),
        end: sh('2026-12-11T20:00:00'),
        playPass: off([
          { at: '2026-12-10T11:00:00', amount: 3900 },
          { at: '2026-12-11T15:00:00', amount: 1990 },
        ]),
      });
      expect(two.cards.map((c) => c.leisure?.charged)).toEqual([3900, 1990]);
      expect(two.leisureAmount).toBe(5890);
    });
  });
});

describe('页面、小票上的另收几行', () => {
  it('收了畅玩券的门票一行写「 + 畅玩券」（收银台、预结单与入账的那一行一个写法，2026-12-11 店主问「新生乐园门票却不收费」）', () => {
    const park = pick({ checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T20:00:00'), playPass: play({ parks: [{ at: sh('2026-12-10T11:00:00') }] }) });
    expect(ticketPassSuffix({ pick: park })).toBe(' + 畅玩券');
    const pkg = pick({ booked: SIX, checkedInAt: sh('2026-12-10T10:00:00'), end: sh('2026-12-10T14:00:00'), playPass: play({ leisure: [leisure('2026-12-10T11:00:00', 12000)] }) });
    expect(ticketPassSuffix({ pick: pkg })).toBe('');
    expect(ticketPassSuffix(null)).toBe('');
  });

  it('随票餐费在前、随票娱乐费在后；合计两样都算', () => {
    const view = {
      pick: {
        cards: [
          {
            typeId: 1,
            name: '12小时浴票',
            segments: 1 as const,
            night: false,
            base: 16800,
            meals: [{ period: 'dinner' as const, included: false, price: 39900, notCovered: false }],
            amount: 0,
            pass: null,
            leisure: { amount: 3900, charged: 3900, types: ['网吧'] },
          },
        ],
        reason: '',
        auto: true,
        mealAmount: 39900,
        leisureAmount: 3900,
        downgradeTotal: null,
      },
    };
    expect(ticketExtraLines(view)).toEqual([
      { kind: 'meal', name: '随票餐费 · 晚餐', amount: 39900 },
      { kind: 'leisure', name: '随票娱乐费 · 网吧', amount: 3900 },
    ]);
    expect(ticketExtraOf(view)).toBe(43800);
    expect(ticketExtraLines({ pick: { ...view.pick, mealAmount: 0, leisureAmount: 0 } })).toEqual([]);
  });
});

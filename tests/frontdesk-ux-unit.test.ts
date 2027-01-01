// 前台体验与开发任务 2026-12-15（店主，编号 01–12）里页面用的几个小工具。秒级，不连数据库。
// 拦什么：
//   01 中断恢复——亲手登记的钱里混进了押金抵扣、扫码到账、空行；
//   02 同行付款——一走一留的合计只算了离场的那一半、留场预付被押金抵掉、本次不结的被算进去；
//   04 儿童核价——要收钱的没提醒核实条件；
//   06 历史金额——主金额不是实付、套餐抵扣和抹零对不上还硬拆、照实付搜不到；
//   07 F4 减免——基数、服务费、抹零加不到屏上的应收，预览和记完以后不是一个数，限额说错；
//   08 交易号——4 位、32 位被拦，3 位、33 位放过去；
//   09 下一位——结账前取的资料还当成新的显示；
//   TY13 普通换牌——账还没取回来时按键没反应、报「先敲牌号打开一张手牌」；
//   10 客诉打印——筛着标签、搜着字，打印地址没带上；
//   12 发卡台快捷键——没接上的键没写状态、F2 还带着票种。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { checkoutMatches, checkoutMoneySplit, checkoutOffText, checkoutPrepaidText, isPosRef, type CheckoutDetail, type CheckoutPreview } from '../src/shared/checkout';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import type { PayRow } from '../src/client/features/frontdesk/payments';
import { heldRowsOf, heldText, heldTotal } from '../src/client/features/frontline/cashierDeskHeld';
import { isKid, kidTicketNote } from '../src/client/features/frontline/cashierDeskKid';
import { DEFAULT_WCP_DISCOUNT_POLICY } from '../src/shared/line-discount';
import { dueSplitText, reduceAuthLines, reduceLiveText, reducePreviewOf, wcpApproversText, type DueSplit } from '../src/client/features/frontline/cashierDeskReduce';
import { stagedHolds } from '../src/client/features/frontline/cashierDeskGroupBuy';
import { groupBuyDueOf } from '../src/shared/group-buy';
import { collectSplitOf, doneSplitOf, skipCodesOf } from '../src/client/features/frontline/cashierDeskStay';
import { billGate, settledOf, staleAfterSettle } from '../src/client/features/frontline/cashierDeskTeam';
import { complaintsPrintUrl, narrowText } from '../src/client/features/frontline/complaintDeskModel';
import { KEYS, keyText } from '../src/client/features/frontline/issueDeskModel';

const row = (extra: Partial<PayRow>): PayRow => ({ id: 1, method: 'cash', amount: '', ref: '', ...extra }) as PayRow;

describe('01 中断恢复：亲手登记的钱（heldRowsOf）', () => {
  it('现金、手工微信算；押金抵扣行、扫码到账的、没填金额的不算', () => {
    const rows = [
      row({ id: 1, method: 'wechat', amount: '200', ref: 'WX20261215' }),
      row({ id: 2, method: 'cash', amount: '348' }),
      row({ id: 3, method: 'cash', amount: '548', deposit: 'YJ20261215-0001' }),
      row({ id: 4, method: 'wechat', amount: '100', payTx: { id: 7 } as PayRow['payTx'] }),
      row({ id: 5, method: 'alipay', amount: '' }),
    ];
    const mine = heldRowsOf(rows);
    expect(mine.map((r) => r.id)).toEqual([1, 2]);
    expect(heldTotal(mine)).toBe(54_800);
    expect(heldText(mine)).toContain('¥200.00');
    expect(heldText(mine)).toContain('¥348.00');
  });
});

test('02 同行付款：一走一留一共收多少、怎么分（collectSplitOf）', async ({ step }) => {
  await step('甲离场 ¥548、乙买单留场 ¥548、丙不结：一共收 ¥1,096，三行分开写', () => {
    const s = collectSplitOf({ leaveCodes: ['B8186'], leaveDue: 54_800, offset: 0, stays: [{ tagCode: 'B8187', amount: 54_800 }], skipCodes: ['B8188'] });
    expect(s.total).toBe(109_600);
    expect(s.rows).toEqual([
      { kind: 'leave', text: 'B8186 离场结清', amount: 54_800 },
      { kind: 'stay', text: 'B8187 买单不离场 · 留场预付', amount: 54_800 },
      { kind: 'skip', text: 'B8188 本次不结', amount: null },
    ]);
  });
  await step('押金、预付只抵离场的那一份，不抵替留场的人收的', () => {
    // 乙后来离场：应收 ¥559，上次的留场预付 ¥548 抵一次，只补 ¥11
    expect(collectSplitOf({ leaveCodes: ['B8187'], leaveDue: 55_900, offset: 54_800, stays: [], skipCodes: [] }).total).toBe(1_100);
    // 预付比离场的应收还多：离场那一份抵到 0 为止，留场的照收
    expect(collectSplitOf({ leaveCodes: ['A1'], leaveDue: 10_000, offset: 30_000, stays: [{ tagCode: 'A2', amount: 20_000 }], skipCodes: [] }).total).toBe(20_000);
  });
  await step('没有人离场（只办买单不离场）：只算留场预付', () => {
    const s = collectSplitOf({ leaveCodes: [], leaveDue: 99_900, offset: 0, stays: [{ tagCode: 'A2', amount: 54_800 }], skipCodes: [] });
    expect(s.total).toBe(54_800);
    expect(s.rows.map((r) => r.kind)).toEqual(['stay']);
  });
  await step('本次不结的：同组里没离场、没买单的；合并走的、办了团员离场的不算', () => {
    const mates = [
      { visitId: 1, tagCode: 'A1' },
      { visitId: 2, tagCode: 'A2' },
      { visitId: 3, tagCode: 'A3' },
      { visitId: 4, tagCode: 'A4', merged: true },
      { visitId: 5, tagCode: 'A5', teamLeft: true },
    ];
    expect(skipCodesOf(mates, [1, 2])).toEqual(['A3']);
  });
  await step('完成页那一份（doneSplitOf）：按结账单的实收写离场的，带结账单编号；没有买单不离场的为 null', () => {
    const detail = {
      id: 77,
      bills: [{ visitId: 1, tagCode: 'A1' }],
      payments: [
        { method: 'cash', amount: 54_800 },
        { method: 'discount', amount: 100 },
      ],
    } as unknown as CheckoutDetail;
    const mates = [
      { visitId: 1, tagCode: 'A1' },
      { visitId: 2, tagCode: 'A2' },
      { visitId: 3, tagCode: 'A3' },
    ];
    expect(doneSplitOf(detail, new Map(), [], mates, [])).toBeNull();
    const d = doneSplitOf(detail, new Map(), [{ tagCode: 'A2', amount: 54_800 }], mates, [2])!;
    expect(d.id).toBe(77);
    expect(d.total).toBe(109_600);
    expect(d.rows.map((r) => `${r.kind}:${r.text}`)).toEqual(['leave:A1 离场结清', 'stay:A2 买单不离场 · 留场预付', 'skip:A3 本次不结']);
  });
});

test('04 儿童核价：门票行下面那一句（kidTicketNote）', async ({ step }) => {
  await step('只有「儿童」这一类算儿童', () => {
    expect(isKid('儿童')).toBe(true);
    expect(isKid('普通')).toBe(false);
    expect(isKid(null)).toBe(false);
  });
  await step('要收钱的提醒核实条件再调票，不说已经免票；已经是 ¥0 的只说明', () => {
    const pay = kidTicketNote('不含餐', 49_900, '按 → 改票种');
    expect(pay).toContain('现在按「不含餐」¥499.00 算，没有自动免票');
    expect(pay).toContain('按 → 改票种');
    expect(kidTicketNote('儿童免票（1 米以下）', 0, '按 → 改票种')).toBe('儿童 · 门票「儿童免票（1 米以下）」¥0.00');
  });
});

test('06 历史金额：主金额是实付，优惠、先付另列（checkoutMoneySplit）', async ({ step }) => {
  await step('套餐抵扣、抹零、先付各是各的；实付 = 此前先付 + 这次收', () => {
    const m = checkoutMoneySplit({ totalAmount: 292_180, receivedAmount: 142_400, prepaidAmount: 7_400, packageAmount: 149_700, roundOffAmount: 80 });
    expect(m).toEqual({ received: 142_400, prepaid: 7_400, now: 135_000, total: 292_180, packageOff: 149_700, roundOff: 80, otherOff: 0 });
    expect(checkoutOffText(m)).toBe('原合计 ¥2,921.80 · 套餐抵扣 ¥1,497.00 · 抹零 ¥0.80');
    expect(checkoutPrepaidText(m)).toBe('此前先付 ¥74.00 + 这次收 ¥1,350.00');
  });
  await step('没有优惠、没有先付：两行都不写；旧服务端没带实付的按原合计', () => {
    const m = checkoutMoneySplit({ totalAmount: 54_800 });
    expect(m.received).toBe(54_800);
    expect(checkoutOffText(m)).toBe('');
    expect(checkoutPrepaidText(m)).toBe('');
  });
  await step('券、会员折扣这些记成其他优惠；套餐抵扣加抹零比差额还多的不硬拆', () => {
    expect(checkoutOffText(checkoutMoneySplit({ totalAmount: 55_990, receivedAmount: 50_000, roundOffAmount: 90 }))).toBe('原合计 ¥559.90 · 抹零 ¥0.90 · 其他优惠 ¥59.00');
    const odd = checkoutMoneySplit({ totalAmount: 10_000, receivedAmount: 9_000, packageAmount: 5_000 });
    expect(odd).toMatchObject({ packageOff: 0, roundOff: 0, otherOff: 1_000, received: 9_000 });
  });
  await step('先付不会比实付还多', () => expect(checkoutMoneySplit({ totalAmount: 10_000, receivedAmount: 8_000, prepaidAmount: 9_000 })).toMatchObject({ prepaid: 8_000, now: 0 }));
  await step('历史账单的搜索：金额照原合计、照实付都搜得到', () => {
    const c = { checkoutNo: 'JZ20261215-0013', tagCodes: ['D8685'], totalAmount: 292_180, receivedAmount: 142_400, operatorName: '周小舟' };
    expect(checkoutMatches(c, '1424')).toBe(true);
    expect(checkoutMatches(c, '2921.8')).toBe(true);
    expect(checkoutMatches(c, '1425')).toBe(false);
  });
});

test('07 F4 减免：基数、服务费、抹零加到屏上的应收（cashierDeskReduce）', async ({ step }) => {
  const now: DueSplit = { base: 50_900, serviceFee: 5_090, offsets: 0, roundOff: 90, due: 55_900 };
  const after: DueSplit = { base: 30_400, serviceFee: 3_040, offsets: 0, roundOff: 40, due: 33_400 };
  await step('一行写清怎么来的；没有的那一项不写', () => {
    expect(dueSplitText(now, '现在应收')).toBe('基数 ¥509.00 + 服务费 ¥50.90 − 抹零 ¥0.90 = 现在应收 ¥559.00');
    expect(dueSplitText({ base: 50_900, serviceFee: 0, offsets: 0, roundOff: 0, due: 50_900 }, '现在应收')).toBe('基数 ¥509.00 = 现在应收 ¥509.00');
    expect(dueSplitText({ base: 50_900, serviceFee: 5_090, offsets: 5_000, roundOff: 90, due: 50_900 }, '现在应收')).toBe(
      '基数 ¥509.00 + 服务费 ¥50.90 − 已有优惠 ¥50.00 − 抹零 ¥0.90 = 现在应收 ¥509.00',
    );
  });
  await step('敲金额时下面那一行：没敲、没看懂、减多了、减了以后各有一句', () => {
    const o = { now, reducible: 50_900, preview: (amount: number) => (amount === 20_500 ? after : { ...now }), parse: (t: string) => (/^\d+$/.test(t) ? Number(t) * 100 : null) };
    expect(reduceLiveText('', o)).toBe('敲金额，这里先算出减免后的应收与本单累计优惠；整单免掉敲「免单」');
    expect(reduceLiveText('abc', o)).toBe('金额没看懂：只输数字，例如 50');
    // SY5：敲的不比能减的少，回车问要不要整单免掉（原来只拦下，整单免掉要到收款时从更多方式加）
    expect(reduceLiveText('509', o)).toBe('不比能减的 ¥509.00 少：回车问要不要整单免掉');
    expect(reduceLiveText('205', o)).toBe('减 ¥205.00 以后：基数 ¥304.00 + 服务费 ¥30.40 − 抹零 ¥0.40 = 减免后应收 ¥334.00（比现在少收 ¥225.00）');
    expect(reduceLiveText('1', o)).toContain('（和现在一样）');
  });
  await step('记了减免未开同享的会员折扣不再带：减得少的应收反而多，照实写', () => {
    const o = { now: { ...now, offsets: 5_000, due: 50_900 }, reducible: 50_900, preview: () => ({ ...now, base: 49_900, due: 54_800 }), parse: () => 1_000 };
    expect(reduceLiveText('10', o)).toContain('比现在多收 ¥39.00：未开同享的会员折扣、券不再带');
  });
  await step('谁能批：WCP 四层级比例 + 单笔金额双封顶，与服务端同一份规则', () => {
    const policy = {
      ...DEFAULT_WCP_DISCOUNT_POLICY,
      dept_lead: { floorPct: 90, maxAmountCents: 20_000 },
      gmo: { floorPct: 80, maxAmountCents: 100_000 },
    };
    // 50 万原价减 ¥50：9.99 折且 ≤ ¥200，部门负责人 / 总经办成员 / 总裁都可授权
    expect(wcpApproversText(policy, 500_000, 5_000)).toContain('部门负责人');
    // 减 ¥205：超过部门负责人 ¥200 单笔上限，总经办成员 / 总裁可授权
    const over = wcpApproversText(policy, 500_000, 20_500);
    expect(over).not.toContain('部门负责人');
    expect(over).toContain('总经办成员');
    expect(over).toContain('总裁');
    // 减 ¥1,000.01：超过总经办 ¥1,000 上限，仅总裁可授权
    expect(wcpApproversText(policy, 1_000_000, 100_001)).toBe('仅总裁可授权');
  });
  await step('授权框的几行和收银员屏上是同样的数，附统一总额池与 WCP 可授权层级', () => {
    const policy = {
      ...DEFAULT_WCP_DISCOUNT_POLICY,
      dept_lead: { floorPct: 90, maxAmountCents: 20_000 },
      gmo: { floorPct: 80, maxAmountCents: 100_000 },
    };
    const lines = reduceAuthLines({ tagCodes: ['C8510'], reason: '客诉补偿', amount: 20_500, now, after, policy });
    expect(lines[0]).toBe('手牌 C8510 · 基数 ¥509.00 + 服务费 ¥50.90 − 抹零 ¥0.90 = 现在应收 ¥559.00');
    expect(lines[1]).toBe('客诉补偿：减 ¥205.00');
    expect(lines[2]).toBe('基数 ¥304.00 + 服务费 ¥30.40 − 抹零 ¥0.40 = 减免后应收 ¥334.00');
    expect(lines[3]).toContain('统一总额池：可优惠原价总额 ¥509.00');
    expect(lines[4]).toContain('总裁');
    expect(lines).toHaveLength(5);
  });
  await step('核对没取回来、应收没算出来、金额不对：不出预览', () => {
    expect(reducePreviewOf(undefined, 50_900, 1_000, null)).toBeNull();
    expect(reducePreviewOf({} as CheckoutPreview, null, 1_000, null)).toBeNull();
    expect(reducePreviewOf({} as CheckoutPreview, 50_900, 0, null)).toBeNull();
  });
  await step('一步退房 / 一步结束挂的房费与团队套餐成交价不计入通用团购券抵扣上限（JG52、TD10）', () => {
    const hold = {
      id: 1,
      visitId: 11,
      tagCode: 'C911',
      platform: 'meituan' as const,
      code: 'GB911001',
      dealName: '通用2000',
      faceCents: 200_000,
      coverTicket: false,
      lineIds: [] as number[],
      verificationId: null,
      amount: 16_800,
      coveredCents: null,
      coverText: '通用代金券',
      problem: null,
    };
    const partyPreview = {
      visits: [{ visitId: 11, usageFees: [{ usageId: 1, usageNo: 'SY-1', spaceCode: 'P01', amount: 159_900 }] }],
      groupBuys: [hold],
    } as unknown as CheckoutPreview;
    expect(groupBuyDueOf(partyPreview, 176_700)).toBe(16_800);
    expect(stagedHolds(partyPreview, 176_700, 0)[0]?.amount).toBe(16_800);
    expect(stagedHolds(partyPreview, 176_700, 5_000)[0]?.amount).toBe(11_800);
    expect(reducePreviewOf(partyPreview, 176_700, 1_000, null)?.offsets).toBe(16_800);

    const stayPreview = {
      visits: [{ visitId: 12, stayFees: [{ stayId: 2, stayNo: 'KF-2', roomNo: 'K01', amount: 9_900 }], deal: { price: 20_000, covered: [], coveredTotal: 0, shortfall: 5_000 } }],
      groupBuys: [{ ...hold, id: 2, visitId: 12, faceCents: 100_000, amount: 41_700 }],
    } as unknown as CheckoutPreview;
    expect(groupBuyDueOf(stayPreview, 76_600)).toBe(41_700);
    expect(stagedHolds(stayPreview, 76_600, 0)[0]?.amount).toBe(41_700);
  });
});

describe('08 手工交易号：4–32 位字母数字（CRMZ2）', () => {
  it('4 位、32 位收；3 位、33 位、带符号的不收', () => {
    expect(isPosRef('1234')).toBe(true);
    expect(isPosRef('a'.repeat(32))).toBe(true);
    expect(isPosRef('123')).toBe(false);
    expect(isPosRef('1'.repeat(33))).toBe(false);
    expect(isPosRef('12-34')).toBe(false);
  });
});

describe('09 下一位：结账前取的资料先不显示（staleAfterSettle）', () => {
  const settled = settledOf({ bills: [{ visitId: 1 }, { visitId: null }] }, 1_000);
  const visit = (mateIds: number[], extra: Partial<{ dataUpdatedAt: number; isPlaceholderData: boolean }> = {}) => ({
    data: { id: 2, status: 'open', group: { mates: [2, ...mateIds].map((id) => ({ visitId: id, tagCode: `A${id}`, status: 'open' })) } } as unknown as VisitDetail,
    dataUpdatedAt: 500,
    isPlaceholderData: false,
    ...extra,
  });
  test('结账后清理旧手牌与刷新同行组', async ({ step }) => {
    await step('刚结掉的几张记下来，没有来访的账单行不算', () => expect(settled).toEqual({ ids: [1], at: 1_000 }));
    await step('资料是结账前取的、里面还列着刚结掉的那张：旧的', () => expect(staleAfterSettle(visit([1, 3]), settled)).toBe(true));
    await step('结账以后重新取过的：新的；批量带来的占位资料不算取过', () => {
      expect(staleAfterSettle(visit([1, 3], { dataUpdatedAt: 2_000 }), settled)).toBe(false);
      expect(staleAfterSettle(visit([1, 3], { dataUpdatedAt: 2_000, isPlaceholderData: true }), settled)).toBe(true);
    });
    await step('同行里没有刚结掉的那张、还没结过账、资料没取到：都不拦', () => {
      expect(staleAfterSettle(visit([3]), settled)).toBe(false);
      expect(staleAfterSettle(visit([1, 3]), { ids: [], at: 0 })).toBe(false);
      expect(staleAfterSettle({ data: undefined, dataUpdatedAt: 0 }, settled)).toBe(false);
    });
  });
});

test('TY13 普通换牌：账还没取回来，对着账办的键当场说正在取哪张（billGate）', async ({ step }) => {
  const tags = [{ code: 'A01', visit: { id: 1 } }, { code: 'A02', visit: { id: 2 } }, { code: 'A03' }] as unknown as BoardTag[];
  const gateOf = (id: number | null) => {
    const said: { tone: string; title: string; body?: string }[] = [];
    return { said, gate: billGate({ id, tags, toast: (t) => said.push(t) }) };
  };
  const press = (key: string, repeat = false) => {
    const e = { key, repeat, stopped: 0, preventDefault: () => void (e.stopped += 1) };
    return e;
  };
  await step('还在取：空格、回车、Tab、↑↓、→、Del 都拦下，说清是哪张、取到了再按', () => {
    const { gate, said } = gateOf(2);
    expect(gate.opening).toBe(true);
    for (const key of [' ', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'Delete']) {
      const e = press(key);
      expect(gate.key(e), key).toBe(true);
      expect(e.stopped, key).toBe(1);
    }
    expect(said).toHaveLength(7);
    expect(said[0]).toEqual({ tone: 'info', title: '正在取手牌 A02 的账', body: '取到了再按一次' });
  });
  await step('按住不放的连发：照样拦，不重复说', () => {
    const { gate, said } = gateOf(2);
    const e = press(' ', true);
    expect(gate.key(e)).toBe(true);
    expect(e.stopped).toBe(1);
    expect(said).toEqual([]);
  });
  await step('F12、数字、字母、Esc 不归它管（F 键与命令走 runCmd，敲牌号照常开别的牌）', () => {
    const { gate, said } = gateOf(2);
    for (const key of ['F12', '1', 'a', 'Escape', '/']) {
      const e = press(key);
      expect(gate.key(e), key).toBe(false);
      expect(e.stopped, key).toBe(0);
    }
    expect(said).toEqual([]);
  });
  await step('状态板上还没有这张：不写牌号', () => {
    const { gate, said } = gateOf(9);
    gate.say();
    expect(said[0]!.title).toBe('正在取这张手牌的账');
  });
  await step('没有在取：按键不拦；要办事时说先打开一张', () => {
    const { gate, said } = gateOf(null);
    expect(gate.opening).toBe(false);
    const e = press(' ');
    expect(gate.key(e)).toBe(false);
    expect(e.stopped).toBe(0);
    gate.say();
    expect(said).toEqual([{ tone: 'info', title: '先敲牌号打开一张手牌' }]);
  });
});

test('10 客诉打印：打印地址带上台账现在的筛选', async ({ step }) => {
  const range = { from: '2026-12-09', to: '2026-12-15', status: 'open' as const };
  await step('没筛：和原来的地址一样', () => {
    expect(complaintsPrintUrl(range)).toBe('/print/complaints/2026-12-09/2026-12-15/open?auto=1');
    expect(narrowText('', '  ')).toBe('');
  });
  await step('筛着标签、搜着字：都带进打印页', () => {
    const url = complaintsPrintUrl({ ...range, tag: '客诉', q: ' 8061 ' });
    const sp = new URL(url, 'http://x').searchParams;
    expect(sp.get('tag')).toBe('客诉');
    expect(sp.get('q')).toBe('8061');
    expect(sp.get('auto')).toBe('1');
    expect(narrowText('客诉', ' 8061 ')).toBe('标签「客诉」、搜「8061」');
    expect(narrowText('客诉', '')).toBe('标签「客诉」');
  });
});

test('12 发卡台快捷键：没接上的写状态、写去哪办；F2 只填称呼（CRMZ3、CRMZ5）', async ({ step }) => {
  await step('F2 是「称呼」，不带票种', () => {
    expect(KEYS.find((k) => k.key === 'F2')).toMatchObject({ name: '称呼', st: 'ok' });
    expect(KEYS.some((k) => k.name.includes('票种'))).toBe(false);
  });
  await step('没接上的键都写了现在去哪办；验券不都引到收银台 F11', () => {
    const off = KEYS.filter((k) => k.st !== 'ok');
    expect(off.map((k) => k.key)).toEqual(['F5', 'F6']);
    for (const k of off) expect(k.where, k.key).toBeTruthy();
    const coupon = KEYS.find((k) => k.key === 'F6')!.where!;
    expect(coupon).toContain('团购券在收银台结账时按 F11');
    expect(coupon).toContain('/权益');
    expect(coupon).toContain('不要都当团购券录');
  });
  await step('提示里的写法：没接上的带「（未开放）」', () => {
    expect(keyText(KEYS.find((k) => k.key === 'F5')!)).toBe('F5 有预约（未开放）');
    expect(keyText(KEYS.find((k) => k.key === 'F3')!)).toBe('F3 快记客诉');
  });
});

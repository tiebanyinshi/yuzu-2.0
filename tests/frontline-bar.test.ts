// 前端线第三波 · 吧台新版（docs/FRONTLINE_BAR.md）的纯逻辑：出品单合成一单一张卡、到哪一步、在哪一栏、先后、超时、
// 空格推进一步动哪几杯、撤一杯按状态分、卡片上的号、敲字对得上。
import { describe, expect, it } from 'vitest';
import {
  addonsForCups,
  withCups,
  advancePlan,
  barTickets,
  cupRows,
  orderTail,
  parsePickupNo,
  tabList,
  ticketLabel,
  ticketLate,
  ticketMatches,
  ticketState,
  voidKind,
} from '../src/client/features/frontline/barDeskModel';
import type { KitchenItem } from '../src/shared/dining';

const NOW = new Date('2026-12-02T12:00:00+08:00').getTime();
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

let seq = 0;
function cup(p: Partial<KitchenItem> & Pick<KitchenItem, 'orderNo'>): KitchenItem {
  seq += 1;
  return {
    id: seq,
    billLineId: seq,
    visitId: 7,
    tagCode: 'A8061',
    zone: 'male',
    tableSessionId: null,
    tableName: null,
    guest: '男宾',
    itemId: 1,
    name: '霸气橙子',
    quantity: 1,
    note: '',
    deliverTo: '',
    parts: [],
    status: 'queued',
    stationId: 2,
    stationName: '水吧',
    rushCount: 0,
    createdAt: minsAgo(5),
    startedAt: null,
    doneAt: null,
    servedAt: null,
    postedByName: '吧台员',
    visitClosed: false,
    outlet: 'water',
    orderNote: '',
    deliverRoom: '',
    ...p,
  };
}

describe('吧台：一单一张卡', () => {
  it('按单号、出品口合成；餐厅的菜、临时项目不在；一单有水吧果吧的分成两张', () => {
    const items = [
      cup({ orderNo: 'CD-0001' }),
      cup({ orderNo: 'CD-0001', name: '美式' }),
      cup({ orderNo: 'CD-0001', name: '西瓜', outlet: 'fruit' }),
      cup({ orderNo: 'CD-0002', name: '炒饭', outlet: 'restaurant' }),
      cup({ orderNo: 'CD-0003', name: '临时', outlet: null }),
    ];
    const water = barTickets({ items }, 'water');
    expect(water.map((t) => [t.orderNo, t.items.length])).toEqual([['CD-0001', 2]]);
    expect(barTickets({ items }, 'fruit').map((t) => t.items[0]!.name)).toEqual(['西瓜']);
    expect(water[0]!.where).toBe('手牌 A8061');
  });

  it('到哪一步：有制作中的 = 制作中；还有没开始的 = 待制作；都做好没取 = 待取餐；都取了 = 已取；都撤了 = 已撤（撤了的不算）', () => {
    expect(ticketState([{ status: 'queued' }, { status: 'cooking' }])).toBe('cooking');
    expect(ticketState([{ status: 'queued' }, { status: 'done' }])).toBe('queued');
    expect(ticketState([{ status: 'done' }, { status: 'served' }, { status: 'cancelled' }])).toBe('done');
    expect(ticketState([{ status: 'served' }, { status: 'cancelled' }])).toBe('served');
    expect(ticketState([{ status: 'cancelled' }])).toBe('gone');
  });

  it('制作栏加急的在前、再按下单先后；已取最近的在前', () => {
    const items = [
      cup({ orderNo: 'A', createdAt: minsAgo(10) }),
      cup({ orderNo: 'B', createdAt: minsAgo(3), urgent: true }),
      cup({ orderNo: 'C', createdAt: minsAgo(8) }),
      cup({ orderNo: 'D', status: 'served', servedAt: minsAgo(9) }),
      cup({ orderNo: 'E', status: 'served', servedAt: minsAgo(1) }),
    ];
    const t = barTickets({ items }, 'water');
    expect(tabList(t, 'make').map((x) => x.orderNo)).toEqual(['B', 'A', 'C']);
    expect(tabList(t, 'served').map((x) => x.orderNo)).toEqual(['E', 'D']);
  });

  it('超时照后台一个数，待制作、制作中的从下单算；待取餐不标', () => {
    const [late] = barTickets({ items: [cup({ orderNo: 'A', createdAt: minsAgo(16) })] }, 'water');
    const [ok] = barTickets({ items: [cup({ orderNo: 'B', createdAt: minsAgo(14) })] }, 'water');
    const [done] = barTickets({ items: [cup({ orderNo: 'C', createdAt: minsAgo(30), status: 'done' })] }, 'water');
    expect(ticketLate(late!, NOW, 15)).toBe(true);
    expect(ticketLate(ok!, NOW, 15)).toBe(false);
    expect(ticketLate(done!, NOW, 15)).toBe(false);
  });

  it('一杯一行：第几杯 / 一共几杯；老单一行几杯的写 1–2/3', () => {
    const [t] = barTickets({ items: [cup({ orderNo: 'A', quantity: 2 }), cup({ orderNo: 'A' })] }, 'water');
    expect(cupRows(t!).map((r) => r.seq)).toEqual(['1–2/3', '3/3']);
  });
});

describe('吧台：空格推进一步', () => {
  it('待制作 → 开始做（等叫的不动）；制作中 → 做好了（没开始的一起做好）；待取餐 → 已取餐', () => {
    const held = cup({ orderNo: 'A', hold: true });
    const free = cup({ orderNo: 'A' });
    const [q] = barTickets({ items: [held, free] }, 'water');
    expect(advancePlan(q!)).toEqual({ action: 'start', cups: [free] });
    expect(q!.held).toEqual([held]);
    const [c] = barTickets({ items: [cup({ orderNo: 'B', status: 'cooking' }), cup({ orderNo: 'B' })] }, 'water');
    expect('cups' in advancePlan(c!) && advancePlan(c!)).toMatchObject({ action: 'done' });
    const [d] = barTickets({ items: [cup({ orderNo: 'C', status: 'done' }), cup({ orderNo: 'C', status: 'served' })] }, 'water');
    const pd = advancePlan(d!);
    expect('action' in pd && pd.action === 'serve' && pd.cups.length).toBe(1);
  });
  it('同一单里一杯等叫、一杯不等叫：不等叫的做好了照样能取餐，等叫的不动（Codex 审查 8ad0089）', () => {
    const held = cup({ orderNo: 'H', hold: true });
    const ready = cup({ orderNo: 'H', status: 'done' });
    const [t] = barTickets({ items: [held, ready] }, 'water');
    expect(t!.state).toBe('queued');
    expect(advancePlan(t!)).toEqual({ action: 'serve', cups: [ready] });
    const [gone] = barTickets({ items: [cup({ orderNo: 'G', hold: true }), cup({ orderNo: 'G', status: 'served' })] }, 'water');
    expect(advancePlan(gone!)).toEqual({ reason: '没等叫的都取走了，剩下的在等叫' });
    const [cooking] = barTickets({ items: [cup({ orderNo: 'K', hold: true }), cup({ orderNo: 'K', status: 'cooking' })] }, 'water');
    expect(advancePlan(cooking!)).toMatchObject({ action: 'done' });
    expect('cups' in advancePlan(cooking!) && advancePlan(cooking!)).toMatchObject({ cups: [expect.objectContaining({ status: 'cooking' })] });
  });
  it('都在等叫、已取、已撤的写原因', () => {
    const [h] = barTickets({ items: [cup({ orderNo: 'A', hold: true })] }, 'water');
    expect(advancePlan(h!)).toEqual({ reason: '都在等叫' });
    const [s] = barTickets({ items: [cup({ orderNo: 'B', status: 'served' })] }, 'water');
    expect('reason' in advancePlan(s!)).toBe(true);
  });
});

describe('吧台：撤一杯、号、敲字', () => {
  it('撤饮品按状态（需求方第 4 条 A）：排队直接撤、制作中选责任方、做好的已取的要授权', () => {
    expect(voidKind('queued')).toBe('direct');
    expect(voidKind('cooking')).toBe('blame');
    expect(voidKind('done')).toBe('grant');
    expect(voidKind('served')).toBe('grant');
    expect(voidKind('cancelled')).toBeNull();
  });
  it('号：水吧照柚子 A012；还没取到号写单号后半截；果吧写「果吧单」', () => {
    expect(ticketLabel({ outlet: 'water', orderNo: 'CD20261202-0012' }, 12)).toBe('A012');
    expect(ticketLabel({ outlet: 'water', orderNo: 'CD20261202-0012' }, null)).toBe('单 0012');
    expect(ticketLabel({ outlet: 'fruit', orderNo: 'CD20261202-0013' }, 5)).toBe('果吧单 0013');
    expect(orderTail('X')).toBe('X');
  });
  it('敲取餐号（A012、a12、12、全角）认得；对得上取餐号、手牌号、饮品首字母', () => {
    expect(parsePickupNo('A012')).toBe(12);
    expect(parsePickupNo('a12')).toBe(12);
    expect(parsePickupNo('１２')).toBe(12);
    expect(parsePickupNo('bqcz')).toBeNull();
    const [t] = barTickets({ items: [cup({ orderNo: 'CD-0012' })] }, 'water');
    expect(ticketMatches(t!, 'A012', 12)).toBe(true);
    expect(ticketMatches(t!, 'a8061', 12)).toBe(true);
    expect(ticketMatches(t!, 'bqcz', 12)).toBe(true);
    expect(ticketMatches(t!, 'zzz', 12)).toBe(false);
  });
});

describe('限量压了杯数，加料跟着缩（Codex 审查 ed038fe）', () => {
  it('点 3 杯、每杯 2 份珍珠，只剩 1 杯 → 加 1 杯、2 份珍珠', () => {
    expect(addonsForCups([{ dishId: 9, quantity: 6 }], 3, 1)).toEqual([{ dishId: 9, quantity: 2 }]);
  });
  it('没压（fit = n）原样', () => {
    expect(
      addonsForCups(
        [
          { dishId: 9, quantity: 4 },
          { dishId: 8, quantity: 2 },
        ],
        2,
        2,
      ),
    ).toEqual([
      { dishId: 9, quantity: 4 },
      { dishId: 8, quantity: 2 },
    ]);
  });
});

describe('改杯数时加料跟着改（Codex 审查 e758adc）', () => {
  const cart = [
    { key: 'a', dishId: 1, quantity: 3 },
    { key: 'p', dishId: 9, quantity: 3, addonOf: 'a' },
    { key: 'b', dishId: 2, quantity: 1 },
    { key: 'q', dishId: 9, quantity: 1, addonOf: 'b' },
  ];
  it('3 杯每杯一份珍珠减到 2 杯 → 2 份珍珠；别的杯不动', () => {
    expect(withCups(cart, 'a', 2).map((x) => x.quantity)).toEqual([2, 2, 1, 1]);
  });
  it('加到 4 杯 → 4 份；加料至少留 1 份', () => {
    expect(withCups(cart, 'a', 4).map((x) => x.quantity)).toEqual([4, 4, 1, 1]);
    expect(
      withCups(
        [
          { key: 'a', quantity: 3 },
          { key: 'p', quantity: 1, addonOf: 'a' },
        ],
        'a',
        1,
      ).map((x) => x.quantity),
    ).toEqual([1, 1]);
  });
});

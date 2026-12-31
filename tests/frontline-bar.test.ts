// 前端线第三波 · 吧台新版（docs/FRONTLINE_BAR.md）的纯逻辑：出品单合成一单一张卡、到哪一步、在哪一栏、先后、超时、
// 空格推进一步动哪几杯、撤一杯按状态分、卡片上的号、敲字对得上。
import { expect } from 'vitest';
import { test } from './steps';
import {
  addonsForCups,
  withCups,
  advancePlan,
  barTickets,
  cupRows,
  cupsOf,
  orderTail,
  parsePickupNo,
  tableNamed,
  tabList,
  ticketLabel,
  ticketLate,
  ticketMatches,
  ticketState,
  voidKind,
} from '../src/client/features/frontline/barDeskModel';
import { dueOf, dueText, freeFruit } from '../src/client/features/frontline/orderDeskCart';
import type { KitchenItem } from '../src/shared/dining';
import { queuedItem } from './kitchen-fixtures';

const NOW = new Date('2026-12-02T12:00:00+08:00').getTime();
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

let seq = 0;
/** 水吧刚下单的一杯 */
const cup = (p: Partial<KitchenItem> & Pick<KitchenItem, 'orderNo'>): KitchenItem =>
  queuedItem({ id: ++seq, guest: '男宾', itemId: 1, name: '霸气橙子', stationId: 2, stationName: '水吧', createdAt: minsAgo(5), postedByName: '吧台员', outlet: 'water', ...p });

test('吧台：一单一张卡', async ({ step }) => {
  await step('按单号、出品口合成；餐厅的菜、临时项目不在；一单有水吧果吧的分成两张', () => {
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
  await step('到哪一步：有制作中的 = 制作中；还有没开始的 = 待制作；都做好没取 = 待取餐；都取了 = 已取；都撤了 = 已撤（撤了的不算）', () => {
    expect(ticketState([{ status: 'queued' }, { status: 'cooking' }])).toBe('cooking');
    expect(ticketState([{ status: 'queued' }, { status: 'done' }])).toBe('queued');
    expect(ticketState([{ status: 'done' }, { status: 'served' }, { status: 'cancelled' }])).toBe('done');
    expect(ticketState([{ status: 'served' }, { status: 'cancelled' }])).toBe('served');
    expect(ticketState([{ status: 'cancelled' }])).toBe('gone');
  });
  await step('制作栏加急的在前、再按下单先后；已取最近的在前', () => {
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
  await step('超时照后台一个数，待制作、制作中的从下单算；待取餐不标', () => {
    const [late] = barTickets({ items: [cup({ orderNo: 'A', createdAt: minsAgo(16) })] }, 'water');
    const [ok] = barTickets({ items: [cup({ orderNo: 'B', createdAt: minsAgo(14) })] }, 'water');
    const [done] = barTickets({ items: [cup({ orderNo: 'C', createdAt: minsAgo(30), status: 'done' })] }, 'water');
    expect(ticketLate(late!, NOW, 15)).toBe(true);
    expect(ticketLate(ok!, NOW, 15)).toBe(false);
    expect(ticketLate(done!, NOW, 15)).toBe(false);
  });
  await step('一杯一行：第几杯 / 一共几杯；老单一行几杯的写 1–2/3', () => {
    const [t] = barTickets({ items: [cup({ orderNo: 'A', quantity: 2 }), cup({ orderNo: 'A' })] }, 'water');
    expect(cupRows(t!).map((r) => r.seq)).toEqual(['1–2/3', '3/3']);
  });
});

test('吧台：空格推进一步', async ({ step }) => {
  await step('待制作 → 开始做（等叫的不动）；制作中 → 做好了（没开始的一起做好）；待取餐 → 已取餐', () => {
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
  await step('同一单里一杯等叫、一杯不等叫：不等叫的做好了照样能取餐，等叫的不动（Codex 审查 8ad0089）', () => {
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
  await step('都在等叫、已取、已撤的写原因', () => {
    const [h] = barTickets({ items: [cup({ orderNo: 'A', hold: true })] }, 'water');
    expect(advancePlan(h!)).toEqual({ reason: '都在等叫' });
    const [s] = barTickets({ items: [cup({ orderNo: 'B', status: 'served' })] }, 'water');
    expect('reason' in advancePlan(s!)).toBe(true);
  });
});

test('吧台：撤一杯、号、敲字', async ({ step }) => {
  await step('撤饮品按状态（需求方第 4 条 A）：排队直接撤、制作中选责任方、做好的已取的要授权', () => {
    expect(voidKind('queued')).toBe('direct');
    expect(voidKind('cooking')).toBe('blame');
    expect(voidKind('done')).toBe('grant');
    expect(voidKind('served')).toBe('grant');
    expect(voidKind('cancelled')).toBeNull();
  });
  await step('号：水吧照柚子 A012；还没取到号写单号后半截；果吧写「果吧单」', () => {
    expect(ticketLabel({ outlet: 'water', orderNo: 'CD20261202-0012' }, 12)).toBe('A012');
    expect(ticketLabel({ outlet: 'water', orderNo: 'CD20261202-0012' }, null)).toBe('单 0012');
    expect(ticketLabel({ outlet: 'fruit', orderNo: 'CD20261202-0013' }, 5)).toBe('果吧单 0013');
    expect(orderTail('X')).toBe('X');
  });
  await step('敲取餐号（A012、a12、12、全角）认得；对得上取餐号、手牌号、饮品首字母', () => {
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

// 试营业前排查（2026-12-31，bar-2）：正式桌名就是 A01–A12、V1、W1，取餐号屏上印 A 加三位数（A001）。原来 A01 被当成取餐号 1，
// 点不了那张桌，还会选中别人那一单，再按空格就把它记成已取
test('敲的正好是一张桌的桌名认桌，别的照旧认取餐号', async ({ step }) => {
  const tables = [...Array.from({ length: 12 }, (_, i) => ({ name: `A${String(i + 1).padStart(2, '0')}` })), { name: 'V1' }, { name: '包1' }];
  await step('A01、a12、全角 Ａ０１ 是桌；A001、001、1、12、A013（没有这张桌）是取餐号', () => {
    for (const raw of ['A01', 'a12', ' A01 ', 'Ａ０１']) expect(parsePickupNo(raw, tables), raw).toBeNull();
    expect(parsePickupNo('A001', tables)).toBe(1);
    expect(parsePickupNo('001', tables)).toBe(1);
    expect(parsePickupNo('1', tables)).toBe(1);
    expect(parsePickupNo('12', tables)).toBe(12);
    expect(parsePickupNo('A13', tables)).toBe(13);
    expect(parsePickupNo('A012', tables)).toBe(12);
  });
  await step('桌名叫「1」的店：1 是桌，取餐号敲 A001', () => {
    expect(parsePickupNo('1', [{ name: '1' }])).toBeNull();
    expect(parsePickupNo('A001', [{ name: '1' }])).toBe(1);
  });
  await step('桌台还没取到：A 加一两位数先不当取餐号（猜错了会动别人的单），A001、1 照认', () => {
    expect(parsePickupNo('A01', null)).toBeNull();
    expect(parsePickupNo('a1', null)).toBeNull();
    expect(parsePickupNo('A001', null)).toBe(1);
    expect(parsePickupNo('1', null)).toBe(1);
    expect(tableNamed('bqcz', null)).toBe(false);
  });
  await step('制作屏跟着敲的字筛：敲桌名只剩那一桌的单，不带上取餐号 1、10–19 的', () => {
    const [mine] = barTickets({ items: [cup({ orderNo: 'CD-0100', visitId: null, tagCode: null, tableSessionId: 5, tableName: 'A01' })] }, 'water');
    const [other] = barTickets({ items: [cup({ orderNo: 'CD-0101' })] }, 'water');
    expect(ticketMatches(mine!, 'a01', null, tables)).toBe(true);
    expect(ticketMatches(other!, 'A01', 1, tables)).toBe(false);
    expect(ticketMatches(other!, 'A01', 12, tables)).toBe(false);
    expect(ticketMatches(other!, 'A001', 1, tables)).toBe(true);
    expect(ticketMatches(other!, 'A012', 12, tables)).toBe(true);
    expect(ticketMatches(mine!, 'A001', null, tables)).toBe(false);
  });
});

// 试营业前排查（2026-12-31，bar-5）：下单键、换人、Esc 问的把小料也算成了杯数（一杯奶茶配一份椰果写「下单 2 杯」），杯贴、出品只有一杯
test('单里几杯：小料跟着饮品走，不另算', () => {
  expect(cupsOf([])).toBe(0);
  expect(cupsOf([{ quantity: 2 }, { quantity: 2, addonOf: 'a' }, { quantity: 4, addonOf: 'a' }, { quantity: 1 }])).toBe(3);
});

// 试营业前排查（2026-12-31，bar-3）：开了「果吧免费供应」，账上是 0，吧台、点单页的菜篮和下单键还写原价
test('果吧免费供应：菜篮、合计、下单键写客人实付的', async ({ step }) => {
  const lines = [
    { dish: { outlet: 'water' as const }, quantity: 2, unit: 1800 },
    { dish: { outlet: 'fruit' as const }, quantity: 1, unit: 3800 },
    { dish: { outlet: 'restaurant' as const }, quantity: 1, unit: 500 },
  ];
  const due = (rules?: { fruitFree?: boolean }) => dueOf(lines, (l) => l.unit, rules);
  await step('开着只免果吧的；没开、规则还没取到照原价', () => {
    expect(due({ fruitFree: true })).toBe(4100);
    expect(due({ fruitFree: false })).toBe(7900);
    expect(due({})).toBe(7900);
    expect(due()).toBe(7900);
  });
  await step('已经下架的（没有菜品）不算免费；全是免费的写「免费（¥0.00）」', () => {
    expect(freeFruit(null, { fruitFree: true })).toBe(false);
    expect(dueText(dueOf([lines[1]!], (l) => l.unit, { fruitFree: true }))).toBe('免费（¥0.00）');
    expect(dueText(4100)).toBe('¥41.00');
  });
});

test('限量压了杯数，加料跟着缩（Codex 审查 ed038fe）', async ({ step }) => {
  await step('点 3 杯、每杯 2 份珍珠，只剩 1 杯 → 加 1 杯、2 份珍珠', () => expect(addonsForCups([{ dishId: 9, quantity: 6 }], 3, 1)).toEqual([{ dishId: 9, quantity: 2 }]));
  await step('没压（fit = n）原样', () => {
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

test('改杯数时加料跟着改（Codex 审查 e758adc）', async ({ step }) => {
  const cart = [
    { key: 'a', dishId: 1, quantity: 3 },
    { key: 'p', dishId: 9, quantity: 3, addonOf: 'a' },
    { key: 'b', dishId: 2, quantity: 1 },
    { key: 'q', dishId: 9, quantity: 1, addonOf: 'b' },
  ];
  await step('3 杯每杯一份珍珠减到 2 杯 → 2 份珍珠；别的杯不动', () => expect(withCups(cart, 'a', 2).map((x) => x.quantity)).toEqual([2, 2, 1, 1]));
  await step('加到 4 杯 → 4 份；加料至少留 1 份', () => {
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

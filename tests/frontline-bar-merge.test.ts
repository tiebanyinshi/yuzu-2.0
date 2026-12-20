// 餐饮第 1 步 · 吧台照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节、docs/FRONTLINE_BAR.md 第 9 节）的纯逻辑：
// F4 撤回一步、新单高亮、F5 待做直接做好、全店今日、套餐在水吧果吧做的子项单、按档口看、送到哪张桌。
import { describe, expect } from 'vitest';
import { test } from './steps';
import {
  barParts,
  barStations,
  barTickets,
  deliverNote,
  finishPlan,
  nextStation,
  parseStationPref,
  partMatches,
  partOutlet,
  pickStation,
  stateAfter,
  tabCards,
  ticketFresh,
  todayLine,
  undoPlanOf,
  undoReached,
  undoTo,
} from '../src/client/features/frontline/barDeskModel';
import type { KitchenBoard, KitchenItem, KitchenPartItem, KitchenStation, MenuDish } from '../src/shared/dining';

const NOW = new Date('2026-12-03T12:00:00+08:00').getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const minsAgo = (m: number) => ago(m * 60_000);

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
const one = (items: KitchenItem[]) => barTickets({ items }, items[0]!.outlet === 'fruit' ? 'fruit' : 'water')[0]!;

function part(p: Partial<KitchenPartItem>): KitchenPartItem {
  seq += 1;
  return {
    id: seq,
    kitchenItemId: 900,
    orderNo: 'CD-9000',
    comboName: '午市套餐',
    name: '可乐',
    swappedFrom: null,
    quantity: 1,
    stationId: 2,
    stationName: '水吧',
    status: 'queued',
    tagCode: 'A8061',
    tableName: null,
    guest: '男宾',
    note: '',
    orderNote: '',
    createdAt: minsAgo(3),
    startedAt: null,
    doneAt: null,
    visitClosed: false,
    hold: false,
    ...p,
  };
}
const dish = (name: string, stationId: number, outlet: MenuDish['outlet']): MenuDish =>
  ({ id: ++seq, name, category: '', price: 1000, stationId, stationName: '', remaining: null, outlet, group: '' }) as MenuDish;
const station = (id: number, name: string, sortOrder: number, active = true): KitchenStation => ({ id, name, sortOrder, active, itemCount: 0 });

test('吧台 F4 撤回一步', async ({ step }) => {
  await step('每一杯撤到哪：制作中 → 待制作；做好了 → 制作中（没开始过的回待制作；先取了几份的只清掉）；已取 → 做好了', () => {
    expect(undoTo({ status: 'cooking', startedAt: minsAgo(1) })).toBe('queued');
    expect(undoTo({ status: 'done', startedAt: minsAgo(1) })).toBe('cooking');
    expect(undoTo({ status: 'done', startedAt: null })).toBe('queued');
    expect(undoTo({ status: 'done', startedAt: minsAgo(1), servedQty: 1 })).toBe('done');
    expect(undoTo({ status: 'served', startedAt: null })).toBe('done');
    expect(undoTo({ status: 'queued', startedAt: null })).toBeNull();
    expect(undoTo({ status: 'cancelled', startedAt: null })).toBeNull();
  });
  await step('制作中的一单：在做的几杯一起撤回到待制作', () => {
    const a = cup({ orderNo: 'U1', status: 'cooking', startedAt: minsAgo(1) });
    const plan = undoPlanOf(one([a]), true);
    expect(plan).toEqual({ group: [expect.objectContaining({ from: 'cooking', to: 'queued', servedQty: 0 })], all: [expect.objectContaining({ k: a })] });
  });
  await step('做好了的：开始过的回制作中，跳过开始做直接做好的回待制作；先取了一份的带着份数、只清掉', () => {
    const p1 = undoPlanOf(one([cup({ orderNo: 'U2', status: 'done', startedAt: minsAgo(2) })]), true);
    expect('group' in p1 && p1.group[0]).toMatchObject({ from: 'done', to: 'cooking' });
    const p2 = undoPlanOf(one([cup({ orderNo: 'U3', status: 'done' })]), true);
    expect('group' in p2 && p2.group[0]).toMatchObject({ to: 'queued' });
    const p3 = undoPlanOf(one([cup({ orderNo: 'U4', status: 'done', servedQty: 1 })]), true);
    expect('group' in p3 && p3.group[0]).toMatchObject({ from: 'done', to: 'done', servedQty: 1 });
  });
  await step('已取：要划菜（trackServed）时撤回到做好了；开着「出餐即算上菜」时水吧、果吧照样撤（水吧功能变更需求第 2 条，店主 2026-12-17 定果吧同水吧）', () => {
    const t = one([cup({ orderNo: 'U5', status: 'served', servedAt: minsAgo(1) })]);
    const p = undoPlanOf(t, true);
    expect('group' in p && p.group[0]).toMatchObject({ from: 'served', to: 'done' });
    const w = undoPlanOf(t, false);
    expect('group' in w && w.group[0]).toMatchObject({ from: 'served', to: 'done' });
    const f = one([cup({ orderNo: 'U5F', outlet: 'fruit', status: 'served', servedAt: minsAgo(1) })]);
    const pf = undoPlanOf(f, false);
    expect('group' in pf && pf.group[0]).toMatchObject({ from: 'served', to: 'done' });
  });
  await step('待制作（等叫的也是）、已撤的写原因', () => {
    expect(undoPlanOf(one([cup({ orderNo: 'U6' })]), true)).toEqual({ reason: '还没开始做，没有可以撤回的' });
    expect(undoPlanOf(one([cup({ orderNo: 'U7', hold: true })]), true)).toEqual({ reason: '还没开始做，没有可以撤回的' });
    expect(undoPlanOf(one([cup({ orderNo: 'U8', status: 'cancelled' })]), true)).toEqual({ reason: '已经撤了' });
  });
  await step('几杯不一样的：默认撤这一单自己那一步的几杯，每一杯都列得出来；撤了的、待制作的不列', () => {
    const cooking = cup({ orderNo: 'U9', status: 'cooking', startedAt: minsAgo(1) });
    const done = cup({ orderNo: 'U9', status: 'done', startedAt: minsAgo(2) });
    const served = cup({ orderNo: 'U9', status: 'served' });
    const t = one([cooking, done, served, cup({ orderNo: 'U9' }), cup({ orderNo: 'U9', status: 'cancelled' })]);
    expect(t.state).toBe('cooking');
    const p = undoPlanOf(t, true);
    expect('group' in p && p.group.map((c) => c.k.id)).toEqual([cooking.id]);
    expect('all' in p && p.all.map((c) => [c.k.id, c.to])).toEqual([
      [cooking.id, 'queued'],
      [done.id, 'cooking'],
      [served.id, 'done'],
    ]);
    // 水吧的已取不跟「出餐即算上菜」，照样列出来（水吧功能变更需求第 2 条）
    const q = undoPlanOf(t, false);
    expect('all' in q && q.all.map((c) => c.k.id)).toEqual([cooking.id, done.id, served.id]);
    // 待制作的一单里有做好的（没等叫的先做好了）：撤那几杯
    const mixed = one([cup({ orderNo: 'UA', hold: true }), cup({ orderNo: 'UA', status: 'done' })]);
    const pm = undoPlanOf(mixed, true);
    expect('group' in pm && pm.group.map((c) => c.from)).toEqual(['done']);
  });
  await step('撤完这一单到哪一栏；重新取看板时核对撤上了没有', () => {
    const a = cup({ orderNo: 'UB', status: 'done', startedAt: minsAgo(1) });
    const t = one([a]);
    expect(stateAfter(t, [{ k: a, to: 'cooking' }])).toBe('cooking');
    expect(undoReached({ to: 'cooking' }, { status: 'cooking' })).toBe(true);
    expect(undoReached({ to: 'done' }, { status: 'done', servedQty: 1 })).toBe(false);
    expect(undoReached({ to: 'done' }, { status: 'done', servedQty: 0 })).toBe(true);
    expect(undoReached({ to: 'queued' }, { status: 'cooking' })).toBe(false);
  });
});

test('吧台新单高亮、F5 直接做好、全店今日', async ({ step }) => {
  await step('下单 60 秒内的、还在制作栏的亮', () => {
    expect(ticketFresh({ state: 'queued', createdAt: ago(59_000) }, NOW)).toBe(true);
    expect(ticketFresh({ state: 'cooking', createdAt: ago(10_000) }, NOW)).toBe(true);
    expect(ticketFresh({ state: 'queued', createdAt: ago(60_000) }, NOW)).toBe(false);
    for (const state of ['done', 'served', 'gone'] as const) expect(ticketFresh({ state, createdAt: ago(1000) }, NOW)).toBe(false);
  });
  await step('F5：待制作的一单直接做好（等叫的不动）；制作中的照空格；做好了的不取餐，写原因', () => {
    const held = cup({ orderNo: 'F1', hold: true });
    const a = cup({ orderNo: 'F1' });
    const b = cup({ orderNo: 'F1' });
    expect(finishPlan(one([held, a, b]))).toEqual({ action: 'done', cups: [a, b] });
    const c = cup({ orderNo: 'F2', status: 'cooking' });
    const d = cup({ orderNo: 'F2' });
    expect(finishPlan(one([c, d]))).toEqual({ action: 'done', cups: [c, d] });
    const e = cup({ orderNo: 'F3', status: 'done' });
    expect(finishPlan(one([e]))).toEqual({ reason: '已经做好了；客人取走按空格（已取餐）' });
    expect(finishPlan(one([cup({ orderNo: 'F5', hold: true }), cup({ orderNo: 'F5', status: 'done' })]))).toEqual({ reason: '已经做好了；客人取走按空格（已取餐）' });
    expect(finishPlan(one([cup({ orderNo: 'F4', hold: true })]))).toEqual({ reason: '都在等叫' });
  });
  await step('全店今日一行；没有平均出餐的不写', () => {
    expect(todayLine({ orders: 12, dishes: 30, served: 20, cancelled: 1, avgMinutes: 8 })).toBe('全店今日 12 单 · 30 份 · 已上 20 · 退 1 · 平均 8 分钟出餐');
    expect(todayLine({ orders: 0, dishes: 0, served: 0, cancelled: 0, avgMinutes: null })).toBe('全店今日 0 单 · 0 份 · 已上 0 · 退 0');
  });
});

test('吧台的套餐子项单', async ({ step }) => {
  const board = (p: Partial<KitchenBoard>): Pick<KitchenBoard, 'dishes' | 'parts' | 'stations' | 'items'> => ({ dishes: [], parts: [], stations: [], items: [], ...p });

  await step('是哪个出品口的：同名同档口的菜；找不到的按档口（全是水吧的才算）；换过的按换上的名字', () => {
    const dishes = [dish('可乐', 2, 'water'), dish('西瓜汁', 3, 'fruit'), dish('炒饭', 4, 'restaurant'), dish('雪碧', 4, 'water'), dish('冰美式', 5, 'water')];
    expect(partOutlet({ dishes }, { name: '可乐', stationId: 2 })).toBe('water');
    expect(partOutlet({ dishes }, { name: '西瓜汁', stationId: 3 })).toBe('fruit');
    expect(partOutlet({ dishes }, { name: '炒饭', stationId: 4 })).toBeNull();
    // 下架了找不到名字：档口 5 全是水吧 → 水吧；档口 4 又有餐厅又有水吧 → 不在吧台
    expect(partOutlet({ dishes }, { name: '下架的', stationId: 5 })).toBe('water');
    expect(partOutlet({ dishes }, { name: '下架的', stationId: 4 })).toBeNull();
    expect(partOutlet({ dishes }, { name: '换的', stationId: 9 })).toBeNull();
    // 换过的子项单带着换上的名字
    expect(partOutlet({ dishes }, { name: '雪碧', stationId: 4 })).toBe('water');
  });
  await step('按出品口、档口筛，退了的不列；做好了的进待取餐栏；敲字对得上名字、套餐名、手牌', () => {
    const dishes = [dish('可乐', 2, 'water'), dish('西瓜汁', 2, 'fruit')];
    const parts = [part({ name: '可乐' }), part({ name: '可乐', status: 'done', doneAt: minsAgo(1) }), part({ name: '可乐', status: 'cancelled' }), part({ name: '西瓜汁' })];
    const b = board({ dishes, parts });
    const water = barParts(b, 'water', 'all');
    expect(water.map((x) => [x.p.id, x.state])).toEqual([
      [parts[0]!.id, 'queued'],
      [parts[1]!.id, 'done'],
    ]);
    expect(water[0]!.where).toBe('手牌 A8061');
    expect(water[0]!.key).toBe(`part:${parts[0]!.id}`);
    expect(barParts(b, 'fruit', 'all').map((x) => x.p.name)).toEqual(['西瓜汁']);
    expect(barParts(b, 'water', 3)).toEqual([]);
    expect(barParts(b, 'water', 2)).toHaveLength(2);
    expect(partMatches(water[0]!, 'kl')).toBe(true);
    expect(partMatches(water[0]!, '午市')).toBe(true);
    expect(partMatches(water[0]!, 'a8061')).toBe(true);
    expect(partMatches(water[0]!, 'zzz')).toBe(false);
  });
  await step('子项单和饮品一起排：加急的饮品在前，再按下单先后；已取、已撤栏没有子项单', () => {
    const tickets = barTickets({ items: [cup({ orderNo: 'T1', createdAt: minsAgo(10) }), cup({ orderNo: 'T2', createdAt: minsAgo(1), urgent: true })] }, 'water');
    const parts = barParts(board({ dishes: [dish('可乐', 2, 'water')], parts: [part({ name: '可乐', createdAt: minsAgo(5) })] }), 'water', 'all');
    expect(tabCards(tickets, parts, 'make').map((c) => (c.kind === 'part' ? 'part' : c.orderNo))).toEqual(['T2', 'T1', 'part']);
    expect(tabCards(tickets, parts, 'served')).toEqual([]);
  });
});

describe('吧台按档口看', () => {
  const stations = [station(2, '手作', 2), station(3, '调酒', 1), station(4, '热菜', 0), station(5, '停了的', 3, false), station(6, '只有单', 4)];
  const b: Pick<KitchenBoard, 'stations' | 'dishes' | 'items' | 'parts'> = {
    stations,
    dishes: [dish('橙子', 2, 'water'), dish('莫吉托', 3, 'water'), dish('炒饭', 4, 'restaurant'), dish('西瓜', 4, 'fruit'), dish('柠檬水', 5, 'water')],
    items: [cup({ orderNo: 'S1', stationId: 6 })],
    parts: [],
  };

  test('档口范围、出品筛选和失效选择', async ({ step }) => {
    await step('这个出品口的档口：挂着这个出品口的菜或今天有它的单；停用的不列；按后台先后', () => {
      expect(barStations(b, 'water').map((s) => s.name)).toEqual(['调酒', '手作', '只有单']);
      expect(barStations(b, 'fruit').map((s) => s.name)).toEqual(['热菜']);
    });
    await step('只筛这个档口的单：卡片的号、单号不变', () => {
      const items = [cup({ orderNo: 'S2', stationId: 2 }), cup({ orderNo: 'S2', stationId: 3 }), cup({ orderNo: 'S3', stationId: 3 })];
      const only = barTickets({ items: items.filter((k) => k.stationId === 3) }, 'water');
      expect(only.map((t) => [t.key, t.items.length])).toEqual([
        ['water:S2', 1],
        ['water:S3', 1],
      ]);
    });
    await step('记的档口：坏的、不在这个出品口的、只剩一个档口的看全部；F3 全部 → 一个一个 → 全部', () => {
      expect(parseStationPref('{"water":3,"fruit":"x"}')).toEqual({ water: 3 });
      expect(parseStationPref('坏的')).toEqual({});
      expect(parseStationPref(null)).toEqual({});
      const water = barStations(b, 'water');
      expect(pickStation({ water: 3 }, 'water', water)).toBe(3);
      expect(pickStation({ water: 4 }, 'water', water)).toBe('all');
      expect(pickStation({ water: 3 }, 'fruit', barStations(b, 'fruit'))).toBe('all');
      // 只剩记的那一个档口（别的停用了）：那排档口不显示、F3 不让换，看全部（停用档口没做完的单照样列）
      expect(
        pickStation(
          { water: 3 },
          'water',
          water.filter((s) => s.id === 3),
        ),
      ).toBe('all');
      expect(nextStation('all', water)).toBe(3);
      expect(nextStation(3, water)).toBe(2);
      expect(nextStation(6, water)).toBe('all');
      expect(nextStation('all', [])).toBe('all');
    });
  });
});

test('吧台卡片写送到哪', async ({ step }) => {
  await step('手牌客人扫了桌码：写「送 A3 桌」；「客房 …」照原文；桌台的也写；没有的不写', () => {
    const t = one([cup({ orderNo: 'D1', deliverTo: 'A3' })]);
    expect([t.where, t.deliver]).toEqual(['手牌 A8061', '送 A3 桌']);
    expect(deliverNote({ tableName: null, tagCode: 'A8061', deliverRoom: '', deliverTo: '客房 8201' })).toBe('送 客房 8201');
    expect(deliverNote({ tableName: 'B2', tagCode: null, deliverRoom: '', deliverTo: 'A3' })).toBe('送 A3 桌');
    expect(deliverNote({ tableName: null, tagCode: 'A8061', deliverRoom: '', deliverTo: '' })).toBe('');
  });
  await step('送达房号：没有桌号时卡上已经写着「房 …」，不重复；桌台的写「送到房 …」；只有桌码的散客 where 就是桌码，不重复', () => {
    const t = one([cup({ orderNo: 'D2', deliverRoom: '8201' })]);
    expect([t.where, t.deliver]).toEqual(['房 8201', '']);
    expect(deliverNote({ tableName: 'B2', tagCode: null, deliverRoom: '8201', deliverTo: '' })).toBe('送到房 8201');
    expect(deliverNote({ tableName: null, tagCode: null, deliverRoom: '', deliverTo: 'A3' })).toBe('');
  });
});

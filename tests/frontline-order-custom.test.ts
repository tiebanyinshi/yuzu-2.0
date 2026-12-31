// 点单页 F6 临时项目的纯逻辑（src/client/features/frontline/orderDeskCustom.ts，docs/FRONTLINE_ORDER_API.md 第 4 项）：
// 放进菜篮、发出去的 customLines、送到哪个档口、哪里不能加；离开再回来菜篮里的临时项目还在、长得不对的不放回；「结果待确认」查回时照样认得出这一单。
import { expect, vi } from 'vitest';
import { test } from './steps';
import type { DiningGuest, DiningReceipt, PendingDish } from '../src/shared/dining';
import { parseSaved, savedTargetOf, type CartLine } from '../src/client/features/frontline/orderDeskCart';
import { askCustom, customBlocked, customDishOf, customLinesOf, putCustom, stationsAt, type CustomItem } from '../src/client/features/frontline/orderDeskCustom';
import { splitDrinks } from '../src/client/features/frontline/dishOrderKit';
import { afterPlaced, recoveredOrder } from '../src/client/features/frontline/placedOrder';
import { wantsOf } from '../src/client/features/frontdesk/unplaced';

const RICE: CustomItem = { name: '加一份米饭', price: 300, stationId: 5, stationName: '热菜间', outlet: 'restaurant' };
const line = (p: Partial<CartLine> = {}): CartLine => ({ key: 'k', dishId: 11, quantity: 1, note: '', ...p });
const put = (cart: CartLine[], item: CustomItem, n = 1, key = 'c') => {
  const r = putCustom(cart, item, n, key);
  if ('error' in r) throw new Error(r.error);
  return { cart: r.cart as CartLine[], at: r.at };
};

test('临时项目放进菜篮、发出去', async ({ step }) => {
  await step('编号是负数、一样一个；页面照菜用得到名字、单价、出品口，别的编号找不到', () => {
    const one = put([line()], RICE, 2);
    const two = put(one.cart, { ...RICE, name: '开瓶费', price: 5000 }, 1, 'd');
    expect(two.cart.map((l) => l.dishId)).toEqual([11, -1, -2]);
    expect(two.at).toBe(2);
    expect(customDishOf(two.cart, -1)).toMatchObject({ id: -1, name: '加一份米饭', price: 300, stationId: 5, outlet: 'restaurant', remaining: null });
    expect(customDishOf(two.cart, -9)).toBeNull();
    expect(customDishOf(two.cart, 11)).toBeNull();
  });
  await step('一模一样的加份数；价钱、档口不同，或者那一行写了备注、标了等叫的另起一行', () => {
    const one = put([], RICE).cart;
    expect(put(one, RICE, 2).cart).toMatchObject([{ dishId: -1, quantity: 3 }]);
    expect(put(one, { ...RICE, price: 400 }).cart).toHaveLength(2);
    expect(put(one, { ...RICE, stationId: 6 }).cart).toHaveLength(2);
    expect(put([{ ...one[0]!, note: '多一点' }], RICE).cart).toHaveLength(2);
    expect(put([{ ...one[0]!, hold: true }], RICE).cart).toHaveLength(2);
  });
  await step('一单最多 10 样；第 11 样说清楚、不加', () => {
    let cart: CartLine[] = [];
    for (let i = 0; i < 10; i++) cart = put(cart, { ...RICE, name: `项目${i}` }, 1, `k${i}`).cart;
    expect(putCustom(cart, { ...RICE, name: '多出来的' }, 1, 'x')).toEqual({ error: expect.stringContaining('最多 10 样') as string });
    // 已经有的那一样照样能加份数
    expect(put(cart, { ...RICE, name: '项目3' }).cart[3]).toMatchObject({ quantity: 2 });
  });
  await step('发出去只有临时项目那几行：份数是 1、没备注没标记的不带；一样都没有时不带 customLines', () => {
    const cart = [line(), { ...put([], RICE, 2).cart[0]!, note: '多一点', hold: true }, { ...put([], { ...RICE, name: '开瓶费', price: 5000 }).cart[0]!, dishId: -2 }];
    expect(customLinesOf(cart)).toEqual({
      customLines: [
        { name: '加一份米饭', amount: 300, stationId: 5, quantity: 2, note: '多一点', hold: true },
        { name: '开瓶费', amount: 5000, stationId: 5 },
      ],
    });
    expect(customLinesOf([line()])).toEqual({});
  });
  await step('水吧的一杯一行（和饮品一样，撤一杯只撤这一杯），餐厅的不拆', () => {
    const water = put([], { ...RICE, name: '热牛奶', outlet: 'water' }, 3).cart;
    expect(splitDrinks(water, (id) => customDishOf(water, id)).map((l) => l.quantity)).toEqual([1, 1, 1]);
    const rice = put([], RICE, 3).cart;
    expect(splitDrinks(rice, (id) => customDishOf(rice, id)).map((l) => l.quantity)).toEqual([3]);
  });
});

test('送到哪个档口、哪里不能加', async ({ step }) => {
  const stations = [
    { id: 1, name: '热菜间', outlet: 'restaurant' as const },
    { id: 2, name: '明档', outlet: 'restaurant' as const },
    { id: 3, name: '水吧', outlet: 'water' as const },
  ];
  const dishAt = (stationId: number) => ({ stationId }) as never;
  await step('只列这个出品口的；挂着菜的先算，一道菜都没挂的才列全部', () => {
    expect(stationsAt({ stations, dishes: [dishAt(2), dishAt(3)] }, 'restaurant').map((s) => s.id)).toEqual([2]);
    expect(stationsAt({ stations, dishes: [] }, 'restaurant').map((s) => s.id)).toEqual([1, 2]);
    expect(stationsAt({ stations, dishes: [] }, 'fruit')).toEqual([]);
    expect(stationsAt(undefined, 'water')).toEqual([]);
  });
  await step('一个档口不问，几个才问；取消、敲错、没有档口都不加，敲错的说怎么改', async () => {
    const asked: string[] = [];
    const answers = (...xs: (string | null)[]) => {
      asked.length = 0;
      return (a: { title: string }) => (asked.push(a.title), Promise.resolve(xs.shift() ?? null));
    };
    const toast = vi.fn();
    const at = [
      { id: 1, name: '热菜间' },
      { id: 2, name: '明档' },
    ];
    const ask = (askFor: ReturnType<typeof answers>, list = at) => askCustom({ askFor, toast, outlet: 'restaurant', stations: list });
    expect(await ask(answers('加一份米饭 3 x2'), [at[0]!])).toEqual({ item: { ...RICE, stationId: 1, stationName: '热菜间' }, quantity: 2 });
    expect(asked).toEqual(['临时项目']);
    expect(await ask(answers('加一份米饭 3', '2'))).toMatchObject({ item: { stationId: 2, stationName: '明档' }, quantity: 1 });
    expect(asked).toEqual(['临时项目', '送到哪个档口']);
    expect(toast).not.toHaveBeenCalled();
    expect(await ask(answers(null))).toBeNull();
    expect(await ask(answers('加一份米饭 3', null))).toBeNull();
    expect(toast).not.toHaveBeenCalled();
    expect(await ask(answers('加一份米饭'))).toBeNull();
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ tone: 'error', body: expect.stringContaining('先写名称') as string }));
    expect(await ask(answers('加一份米饭 3'), [])).toBeNull();
    expect(asked).toEqual([]);
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: '餐厅没有在用的出品档口' }));
  });
  await step('房间点单的水吧果吧、自助桌不能加，写去哪办；别的都能', () => {
    expect(customBlocked({ roomOutlet: null, buffet: false })).toBeNull();
    expect(customBlocked({ roomOutlet: 'water', buffet: false })).toContain('收银台');
    expect(customBlocked({ roomOutlet: null, buffet: true })).toContain('自助桌');
  });
});

test('离开再回来、结果待确认', async ({ step }) => {
  const NOW = new Date('2026-12-31T12:00:00+08:00').getTime();
  const g: DiningGuest = { visitId: 31, tagCode: 'A8061', zone: 'male', guest: '男宾', checkedInAt: '2026-12-31T02:00:00.000Z', pending: [], roomNo: null };
  const raw = (lines: unknown[]) => JSON.stringify({ staffId: 7, at: NOW - 60_000, target: savedTargetOf({ kind: 'guest', g }), lines, orderNote: '', toRoom: false });
  const custom = put([], RICE, 2).cart[0]!;
  await step('菜篮里的临时项目照样放回；缺了内容、价钱不对、编号对不上的整篮不放回', () => {
    expect(parseSaved(raw([line(), custom]), 7, NOW)?.lines).toEqual([line(), custom]);
    expect(parseSaved(raw([{ ...custom, custom: undefined }]), 7, NOW)).toBeNull();
    expect(parseSaved(raw([{ ...custom, custom: { ...RICE, price: 0 } }]), 7, NOW)).toBeNull();
    expect(parseSaved(raw([{ ...custom, custom: { ...RICE, outlet: '别处' } }]), 7, NOW)).toBeNull();
    expect(parseSaved(raw([{ ...custom, dishId: 11 }]), 7, NOW)).toBeNull();
  });
  await step('刷新以后查回：从原请求恢复菜和临时项目，几张出品单里照样认出这一张、报取餐号', async () => {
    const body = { clientKey: 'a', lines: [{ itemId: 7, quantity: 1 }], customLines: [{ name: '热牛奶', amount: 800, stationId: 3, quantity: 2, hold: true }] };
    const restored = recoveredOrder({ key: 'a', url: '/api/dining/orders', body }, null);
    expect(restored.sent).toEqual([
      { dishId: 7, quantity: 1 },
      { dishId: null, quantity: 2, hold: true },
    ]);
    const order = (orderNo: string, ids: number[], no: number) => ({ orderNo, pickup: { no, token: `t${no}` }, lines: ids.map((billLineId) => ({ billLineId })) });
    const dish = (id: number, itemId: number | null, quantity: number) => ({ id, billLineId: id, itemId, quantity, addonOf: null }) as unknown as PendingDish;
    const r = await afterPlaced({
      ...restored,
      result: true,
      receipt: () => Promise.resolve({ orders: [order('K1', [1, 2], 12), order('K2', [3, 4], 13)] } as unknown as DiningReceipt),
      pending: () => Promise.resolve([dish(1, 7, 1), dish(2, null, 2), dish(3, 7, 1), dish(4, 8, 2)]),
      unit: '道',
      check: '请按 F8 核对点菜单',
    });
    expect(r.order?.pickup?.no).toBe(12);
    expect(r.marks).toBe('等叫 2 道，下单时一起标上了');
  });
  await step('只点了临时项目的一单也恢复得出来；没加上的提醒按份数算', () => {
    expect(recoveredOrder({ key: 'a', url: '/api/dining/orders', body: { clientKey: 'a', lines: [], customLines: [{ name: '开瓶费', amount: 5000, stationId: 5 }] } }, null).sent).toEqual([
      { dishId: null, quantity: 1 },
    ]);
    expect(wantsOf('/api/dining/orders', { visitId: 7, lines: [], customLines: [{ name: '加一份米饭', quantity: 2 }] })).toEqual({ 'c:加一份米饭': 2 });
  });
});

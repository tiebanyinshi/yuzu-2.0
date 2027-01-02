// 点单页与自助桌的酒水（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 3、6 节）的纯逻辑：
//   · 给自助桌加菜：页面写的自助 ¥0、酒水多少记哪张手牌，就是入账的两个数（用文档 3.3 节那组固定的数）；
//   · 下好了、刷新以后查回来的，写的也是这两张账；整单都是酒水的到客人手牌的点菜单上认出品单；
//   · 按手牌点酒水送哪张自助桌：空着不送、不在自助餐区的不收；
//   · 桌台页「另收费酒水」按手牌小计，作废的不算钱；酒水没勾全四个餐段的提示。
import { expect } from 'vitest';
import { test } from './steps';
import type { DiningGuest, TablesBoard, TableTagDrink } from '../src/shared/dining';
import { drinkMealsHint } from '../src/client/features/dining/DishTimeFields';
import { addonApart, askDeliverTable, buffetCartOf, buffetText, drinkSplitOf, drinkSplitText, splitReceiptTarget } from '../src/client/features/frontline/orderDeskBuffet';
import type { Target } from '../src/client/features/frontline/orderDeskCart';
import { inDining } from '../src/client/features/frontline/orderDeskSeat';
import { drinksByTag } from '../src/client/features/frontline/tableDeskDrinks';

const PORK = { name: '小炒肉', outlet: 'restaurant' as const, group: '热菜' };
const BEER = { name: '青岛啤酒', outlet: 'restaurant' as const, group: '酒水' };
const TEA = { name: '柠檬茶', outlet: 'water' as const, group: '手作饮料' };
const RICE = { name: '加米饭', outlet: 'restaurant' as const, group: '小吃' };
const PRICE = new Map<string, number>([
  [PORK.name, 4800],
  [BEER.name, 1800],
  [TEA.name, 2600],
  [RICE.name, 300],
]);
const line = (dish: typeof PORK | typeof BEER | typeof TEA, dishId: number, quantity: number, addonOf?: string) => ({
  key: `k${dishId}${addonOf ?? ''}`,
  dishId,
  quantity,
  dish,
  ...(addonOf ? { addonOf } : {}),
});
const cartOf = (...lines: ReturnType<typeof line>[]) => buffetCartOf(lines, (l) => PRICE.get(l.dish!.name)! * l.quantity);

test('给自助桌加菜：页面写的两行数就是入账的数', async ({ step }) => {
  await step('小炒肉 ×2、青岛啤酒 ×3：自助 ¥0，酒水 ¥54.00 记手牌 A8060；全部照价还是 ¥150.00', () => {
    const c = cartOf(line(PORK, 1, 2), line(BEER, 2, 3));
    expect(c.totals).toEqual({ freeQuantity: 2, paidQuantity: 3, paidTotal: 5400, listTotal: 15000 });
    expect([...c.free]).toEqual(['k1']);
    expect(buffetText(c.totals, 'A8060')).toBe('自助 ¥0 · 酒水 ¥54.00 记手牌 A8060');
    expect(buffetText(c.totals, '')).toBe('自助 ¥0 · 酒水 ¥54.00 记手牌');
  });
  await step('只有菜、只有酒水：各写各的；水吧的饮品勾了自助位置照旧免费', () => {
    expect(buffetText(cartOf(line(PORK, 1, 1), line(TEA, 3, 1)).totals, 'A8060')).toBe('自助 ¥0');
    const only = cartOf(line(BEER, 2, 1));
    expect(buffetText(only.totals, 'A8060')).toBe('酒水 ¥18.00 记手牌 A8060');
    expect(only.free.size).toBe(0);
  });
  await step('加料跟着主菜：配在酒水上的一起收钱，配在菜上的一起免费；菜上配酒水的挑出来，不能这样下', () => {
    const c = cartOf(line(PORK, 1, 1), line(RICE, 4, 1, 'k1'), line(BEER, 2, 1), line(RICE, 4, 1, 'k2'));
    expect(c.totals).toMatchObject({ freeQuantity: 1, paidQuantity: 1, paidTotal: 2100 });
    expect(c.apart).toBeNull();
    expect(cartOf(line(PORK, 1, 1), line(BEER, 2, 1, 'k1')).apart).toBe('青岛啤酒');
    expect(addonApart(PORK, BEER)).toBe('是酒水，自助桌上请单独点');
    expect([addonApart(BEER, BEER), addonApart(PORK, RICE), addonApart(PORK, null)]).toEqual([null, null, null]);
  });
});

test('下好了写的是两张账，刷新以后查回来的一样', async ({ step }) => {
  const dishOf = (id: number) => (id === 1 ? PORK : id === 2 ? BEER : null);
  const body = (lines: { itemId: number; addonOf?: number }[]) => ({ clientKey: 'x', lines, visitId: 7, tagCode: 'A8060', expectedPaid: 5400, expectedTotal: 15000 });
  const table: Target = { kind: 'table', sessionId: 9, name: 'Z1', guests: 3, label: '' };
  await step('菜和酒水都有：在桌上的点菜单认出品单', () => {
    const s = drinkSplitOf(body([{ itemId: 1 }, { itemId: 2 }]), dishOf)!;
    expect(drinkSplitText(s, 'Z1')).toBe('自助菜品记到桌 Z1（¥0），酒水 ¥54.00 记到手牌 A8060（送桌 Z1）');
    expect(splitReceiptTarget(table, s)).toBe(table);
  });
  await step('整单都是酒水：桌上没有这一单，到客人手牌的点菜单上认', () => {
    const s = drinkSplitOf(body([{ itemId: 2 }, { itemId: 1, addonOf: 0 }]), dishOf)!;
    expect(drinkSplitText(s, 'Z1')).toBe('酒水 ¥54.00 记到手牌 A8060（送桌 Z1）');
    expect(splitReceiptTarget(table, s)).toMatchObject({ kind: 'guest', g: { visitId: 7, tagCode: 'A8060' } });
  });
  await step('没拆单的（收费桌、只有菜、按手牌点的）不当成拆单', () => {
    for (const b of [null, { clientKey: 'x', lines: [{ itemId: 1 }], expectedTotal: 4800 }, { visitId: 7, lines: [{ itemId: 2 }], expectedTotal: 1800, deliverTable: 3 }])
      expect(drinkSplitOf(b, dishOf)).toBeNull();
    expect(splitReceiptTarget(table, null)).toBe(table);
  });
});

test('按手牌点酒水：送到哪张自助桌可以不写', async ({ step }) => {
  const t = (id: number, name: string, area: string, more: object = {}) => ({ id, name, area, active: true, state: 'available', session: null, ...more });
  const tables = [t(1, 'Z01', '三楼自助'), t(2, 'A05', '散桌'), t(3, 'Z02', '三楼自助', { active: false }), t(4, 'Z03', '三楼自助', { state: 'maintenance' })] as unknown as TablesBoard['tables'];
  const ask = async (...answers: (string | null)[]) => {
    const said: string[] = [];
    const kit = { askFor: async () => answers.shift() ?? null };
    const toast = (x: { title: string }) => void said.push(x.title);
    return { to: await askDeliverTable({ kit, toast: toast as never, tables, buffetAreas: ['三楼自助'], tagCode: 'A8060' }), said };
  };
  await step('敲桌号认得出（z1 = Z01），空桌也行；空着回车 = 客人自己来取；按 Esc 照原来的', async () => {
    expect(await ask('z1')).toEqual({ to: { id: 1, name: 'Z01', area: '三楼自助' }, said: [] });
    expect((await ask('')).to).toBeNull();
    expect((await ask(null)).to).toBeUndefined();
  });
  await step('没有的桌、收费区的桌、停用和维修的桌说清楚再问一次', async () => {
    expect(await ask('X9', 'A05', 'Z02', 'Z03', 'Z01')).toEqual({ to: { id: 1, name: 'Z01', area: '三楼自助' }, said: ['没有桌「X9」', '桌 A05 不在自助餐区', '桌 Z02 停用了', '桌 Z03 在维修'] });
  });
  await step('送房间的、房间点单的不问；只点酒水的岗位照样能写', () => {
    const g = (p: Partial<DiningGuest> = {}, room?: object) => ({ kind: 'guest', g: { visitId: 1, tagCode: 'A8060', roomNo: null, ...p }, ...(room ? { room } : {}) }) as unknown as Target;
    const c = { tablesOn: true, drinksOnly: true, toRoom: false };
    expect(inDining(g(), c)?.tagCode).toBe('A8060');
    for (const [x, r] of [
      [g({ deliverRoom: '301' }), c],
      [g({}, { key: 'r1' }), c],
      [g({ roomNo: '301' }), { ...c, toRoom: true }],
      [g(), { ...c, tablesOn: false }],
    ] as const)
      expect(inDining(x, r)).toBeNull();
  });
});

test('桌台页的另收费酒水、菜品里的餐段提示', async ({ step }) => {
  await step('按手牌分段小计，作废的列着、不算钱', () => {
    const d = (lineId: number, tagCode: string, amount: number, status: 'active' | 'voided' = 'active') =>
      ({ lineId, tagCode, amount, status, name: '青岛啤酒', quantity: 1, pending: 0, postedAt: '' }) satisfies TableTagDrink;
    expect(drinksByTag([d(1, 'A8060', 1800), d(2, 'A8061', 3600), d(3, 'A8060', 1800, 'voided')]).map((g) => [g.tagCode, g.total, g.lines.length])).toEqual([
      ['A8060', 1800, 2],
      ['A8061', 3600, 1],
    ]);
  });
  await step('餐厅的酒水没勾全四个餐段才提示；菜、水吧的饮品、没选档口的不提示', () => {
    expect(drinkMealsHint('restaurant', ' 酒水 ', ['lunch', 'dinner'])).toBe(true);
    expect(drinkMealsHint('restaurant', '酒水', ['breakfast', 'lunch', 'dinner', 'supper'])).toBe(false);
    for (const [o, g] of [
      ['restaurant', '热菜'],
      ['restaurant', '酒水套餐'],
      ['water', '手作饮料'],
      [null, '酒水'],
    ] as const)
      expect(drinkMealsHint(o, g, ['lunch'])).toBe(false);
  });
});

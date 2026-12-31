// 桌台页、点菜单：加料跟着主菜走（试营业前排查，2026-12-31）。加料在厨房单独一张出品单，桌台页只当主菜那一行的附注；
// 原来划菜、起菜、标记只发主菜的编号：主菜划完了加料还挂着、格子一直写「待上 1」，等叫的起了菜加料还在等叫。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { addonNote, addonState, addonsUnder, heldIn, holdAllBody, markBody, markIds, rushOf, servedText, servePlan, serveRow, type AddonRow } from '../src/client/features/frontline/tableDeskAddons';
import { markOptions } from '../src/client/features/frontline/tableDeskBills';
import { lineState, type Line } from '../src/client/features/frontline/tableDeskModel';
import type { PendingDish } from '../src/shared/dining';

const NOW = new Date('2026-12-31T19:00:00+08:00').getTime();
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const WARN = 30;
const beef = 1;
const egg = 2;
const line = (id: number, name: string, p: Partial<Line> = {}): Line =>
  ({ id, name, itemId: id, quantity: 1, unitPrice: 1000, amount: 1000, status: 'active', voidReason: null, kitchen: { status: 'done', note: '' }, ...p }) as unknown as Line;
/** 出品单：编号 = 明细编号 × 10 */
const dish = (lineId: number, name: string, p: Partial<PendingDish> = {}): PendingDish => ({
  id: lineId * 10,
  billLineId: lineId,
  itemId: lineId,
  name,
  quantity: 1,
  note: '',
  status: 'done',
  rushCount: 0,
  createdAt: minsAgo(6),
  amount: 1000,
  postedBy: 1,
  postedAt: minsAgo(6),
  ...p,
});
const main = (p: Partial<PendingDish> = {}) => dish(beef, '干炒牛河', p);
const addon = (p: Partial<PendingDish> = {}) => dish(egg, '加煎蛋', { addonOf: beef, ...p });
/** 桌台页组出来的那一行：主菜 + 它名下没上的加料 */
const row = (p: PendingDish | undefined, pending: PendingDish[], l: Partial<Line> = {}): AddonRow => ({
  line: line(beef, '干炒牛河', { quantity: p?.quantity ?? 1, ...l }),
  p,
  water: false,
  addons: [line(egg, '加煎蛋')],
  waiting: addonsUnder(beef, pending),
});
const planOf = (x: AddonRow) => {
  const plan = servePlan(x, NOW, WARN);
  if ('no' in plan) throw new Error(plan.no);
  return plan;
};
const refusal = (x: AddonRow) => {
  const plan = servePlan(x, NOW, WARN);
  return 'no' in plan ? [plan.no, plan.sub ?? ''] : null;
};
const why = (e: unknown) => (e as Error).message;
/** 记下划了哪几张、各几份；failing 里的编号划不成 */
const sender = (failing: number[] = []) => {
  const sent: [number, number][] = [];
  const send = async (p: PendingDish, quantity: number) => {
    if (failing.includes(p.id)) throw new Error('别的屏刚划过');
    sent.push([p.id, quantity]);
  };
  return { sent, send };
};

test('划菜（F4）：主菜和名下的加料', async ({ step }) => {
  await step('都出餐了：划主菜，加料跟着一起划，结果里写明', async () => {
    const x = row(main(), [main(), addon()]);
    const plan = planOf(x);
    const { sent, send } = sender();
    const r = await serveRow(plan, 1, send, why);
    expect(sent).toEqual([
      [10, 1],
      [20, 1],
    ]);
    expect(servedText(x, plan, 1, r)).toEqual({ title: '已划菜：干炒牛河 ×1 上齐了，连同加料 加煎蛋', more: [] });
  });
  await step('主菜早就划完、只剩加料：在这一行按 F4 划的就是加料，原来写「已经上过了」', async () => {
    const x = row(undefined, [addon()], { kitchen: { status: 'served', note: '' } as Line['kitchen'] });
    const plan = planOf(x);
    expect(plan.main).toBeNull();
    const { sent, send } = sender();
    const r = await serveRow(plan, 0, send, why);
    expect(sent).toEqual([[20, 1]]);
    expect(servedText(x, plan, 0, r).title).toBe('已划菜：加煎蛋 ×1（干炒牛河 的加料）');
  });
  await step('主菜只上了几份：加料先不划；全上齐才一起划', async () => {
    const m = main({ quantity: 3, servedQty: 1 });
    const x = row(m, [m, addon({ quantity: 3 })]);
    const plan = planOf(x);
    const part = sender();
    expect(servedText(x, plan, 1, await serveRow(plan, 1, part.send, why)).title).toBe('已划菜：干炒牛河 上了 1 份，还差 1 份');
    expect(part.sent).toEqual([[10, 1]]);
    const all = sender();
    await serveRow(plan, 2, all.send, why);
    expect(all.sent).toEqual([
      [10, 2],
      [20, 3],
    ]);
  });
  await step('加料还没出餐：主菜照划，写明加料出餐以后在这一行再按 F4；这时按 F4 说还没出餐', async () => {
    const cooking = addon({ status: 'cooking' });
    const x = row(main(), [main(), cooking]);
    const plan = planOf(x);
    const { sent, send } = sender();
    const r = await serveRow(plan, 1, send, why);
    expect(sent).toEqual([[10, 1]]);
    expect(servedText(x, plan, 1, r)).toEqual({ title: '已划菜：干炒牛河 ×1 上齐了', more: ['加料 加煎蛋 还没出餐，出餐以后在这一行再按 F4'] });
    expect(refusal(row(undefined, [cooking]))).toEqual(['干炒牛河 的加料 加煎蛋 厨房还没出餐', '出餐以后在这一行按 F4 划']);
    expect(refusal(row(undefined, [addon({ status: 'queued', hold: true })]))![0]).toBe('干炒牛河 的加料 加煎蛋 还在等叫，先按 F2 起菜');
  });
  await step('主菜没划成：整个算没成，加料不动；主菜划了、加料没划成：写出来，不当成都上齐了', async () => {
    const plan = planOf(row(main(), [main(), addon()]));
    const bad = sender([10]);
    await expect(serveRow(plan, 1, bad.send, why)).rejects.toThrow('别的屏刚划过');
    expect(bad.sent).toEqual([]);
    const half = sender([20]);
    const r = await serveRow(plan, 1, half.send, why);
    expect(r.done).toEqual([]);
    expect(servedText(row(main(), [addon()]), plan, 1, r)).toEqual({ title: '已划菜：干炒牛河 ×1 上齐了', more: ['加料 加煎蛋 没划成：别的屏刚划过'] });
    // 只剩加料、又没划成：照没成报
    await expect(serveRow(planOf(row(undefined, [addon()])), 0, sender([20]).send, why)).rejects.toThrow('别的屏刚划过');
  });
  await step('没有加料的照旧：等叫的先起菜、没出餐的不能划、上过的不用划', () => {
    expect(refusal(row(main({ status: 'queued', hold: true }), []))![0]).toBe('干炒牛河 还在等叫，先按 F2 起菜');
    expect(refusal(row(main({ status: 'cooking' }), []))![0]).toBe('厨房还没出餐（在做 6 分钟），出餐后才能划');
    expect(refusal(row(undefined, []))![0]).toBe('干炒牛河 已经上过了');
    expect(refusal(row(undefined, [], { kitchen: null }))![0]).toBe('干炒牛河 不进厨房，不用划');
    expect(refusal(row(undefined, [], { status: 'voided', voidReason: '客人不要了' }))![0]).toBe('干炒牛河 已经退了');
  });
});

test('这一行写的状态：主菜上齐了、加料没上，写加料的，对得上格子里的「待上」', () => {
  const served = row(undefined, [addon()], { kitchen: { status: 'served', note: '' } as Line['kitchen'] });
  const own = lineState(served.line, undefined, false, NOW, WARN);
  expect(own.text).toBe('已上');
  expect(addonState(served, own, NOW, WARN)).toEqual({ text: '加料已出餐，待上', tone: 'done' });
  expect(addonNote(served, NOW, WARN)).toBe('加料 加煎蛋（已出餐，待上）');
  // 主菜还没上齐：照主菜写，加料只写名字
  const both = row(main(), [main(), addon()]);
  expect(addonState(both, { text: '已出餐，待上', tone: 'done' }, NOW, WARN).text).toBe('已出餐，待上');
  expect(addonNote(both, NOW, WARN)).toBe('加料 加煎蛋');
});

test('起菜、催菜、标记：加料跟着主菜', async ({ step }) => {
  const held = main({ status: 'queued', hold: true });
  const heldAddon = addon({ status: 'queued', hold: true });
  await step('F2 起菜：等叫的主菜和加料一起起；主菜早起了、只剩加料等叫的也起；同一张不重复', () => {
    expect(heldIn([row(held, [held, heldAddon])]).map((p) => p.id)).toEqual([10, 20]);
    expect(heldIn([row(main({ status: 'cooking' }), [heldAddon])]).map((p) => p.id)).toEqual([20]);
    expect(heldIn([row(held, [heldAddon]), { p: heldAddon, waiting: [] }]).map((p) => p.id)).toEqual([10, 20]);
  });
  await step('F3 催菜：主菜上了、加料还在等厨房的，催加料；都出餐了的不换', () => {
    expect(rushOf(row(undefined, [addon({ status: 'cooking' })]))?.id).toBe(20);
    expect(rushOf(row(main({ status: 'cooking' }), [addon({ status: 'cooking' })]))?.id).toBe(10);
    expect(rushOf(row(main(), [addon()]))?.id).toBe(10);
    expect(rushOf(row(undefined, []))).toBeNull();
  });
  await step('桌台 F8 单道标记：等叫 / 起菜、加急、打包连加料一起发；加料已经在做的不标等叫（接口整批核对，带上会整批被拒）', () => {
    const opts = markOptions(held, [held, heldAddon], [heldAddon]);
    expect(opts.find((o) => o.label === '起菜')).toMatchObject({ ids: [10, 20], patch: { hold: false } });
    expect(opts.find((o) => o.label === '加急')!.ids).toEqual([10, 20]);
    expect(opts.find((o) => o.label === '打包')!.ids).toEqual([10, 20]);
    expect(markIds(held, [addon({ status: 'cooking' })], { hold: false })).toEqual([10]);
    expect(markIds(main({ status: 'cooking' }), [addon()], { urgent: true })).toEqual([10]);
  });
  await step('点单页点菜单：F2 起菜、F7 整单起菜都连加料；道数只数主菜', () => {
    expect(markBody(held, [held, heldAddon], 'hold')).toEqual({ ids: [10, 20], hold: false });
    expect(markBody(heldAddon, [held, heldAddon], 'hold')).toEqual({ ids: [20], hold: false });
    expect(holdAllBody([held, heldAddon])).toEqual({ count: 1, body: { ids: [10, 20], hold: false } });
    expect(holdAllBody([main({ status: 'queued' }), addon({ status: 'queued' })])).toEqual({ count: 1, body: { ids: [10, 20], hold: true } });
    // 主菜早就起了、只剩加料等叫：也起得了
    expect(holdAllBody([main({ status: 'cooking' }), heldAddon])).toEqual({ count: 1, body: { ids: [20], hold: false } });
    expect(holdAllBody([main()])).toBeNull();
  });
});

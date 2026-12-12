// 餐饮菜单与包房套餐（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》，docs/DINING_ROOM_SETS.md）：
//   · 第 1 批（RS1、RS2）：点单页的菜单带上分区（楼层）与每道菜限定的分区，点单页按楼层只列这一层的菜；下单照旧按桌核对。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { slotKey, type DiningMenu, type DiningZonesAdmin } from '../src/shared/dining';
import type { DishRow, DishesBoard } from '../src/shared/dishes';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
const item: Record<string, number> = {};
const station: Record<string, number> = {};

const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones;
const zoneId = async (name: string) => (await zones()).find((z) => z.name === name)!.id;
const dishOf = async (name: string) => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body.dishes.find((d) => d.name === name)!;
const updateDish = (d: DishRow, patch: Record<string, unknown>) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${d.id}`, {
    clientKey: randomUUID(),
    rev: d.rev,
    name: d.name,
    category: d.category,
    slot: slotKey(d),
    stationId: d.stationId,
    imageId: d.imageId,
    methods: d.methods,
    addons: [],
    combo: [],
    ...patch,
  });
const menu = async () => {
  const r = await api<DiningMenu>(ctx.app, ctx.clerk, 'GET', '/api/dining/menu');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  station['中厨'] = r.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, price] of [
    ['二楼炒饭', 3800],
    ['三楼鲍鱼', 18800],
    ['白灼菜心', 2800],
  ] as const) {
    const d = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name,
      category: '餐饮',
      slot: 'restaurant:餐饮',
      stationId: station['中厨'],
      prices: { standard: price },
    });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    item[name] = d.body.dish.id;
  }
  for (const name of ['二楼餐厅', '三楼餐厅']) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name })).status).toBe(200);
});
afterAll(async () => ctx?.close());

describe('第 1 批：菜单带楼层（分区）', () => {
  it('没有菜限分区时菜都不带 zoneIds；菜单带这家店的分区（在用的、停用的都在）', async () => {
    const m = await menu();
    expect(m.zones!.map((z) => z.name)).toEqual(expect.arrayContaining(['二楼餐厅', '三楼餐厅']));
    expect(m.zones!.every((z) => typeof z.active === 'boolean')).toBe(true);
    expect(m.dishes.filter((d) => d.zoneIds)).toEqual([]);
  });

  it('限了分区的菜带上分区编号（按分区的排序），没限的不带；停用的分区照样带', async () => {
    const two = await zoneId('二楼餐厅');
    const three = await zoneId('三楼餐厅');
    expect((await updateDish(await dishOf('二楼炒饭'), { zoneIds: [two] })).status).toBe(200);
    expect((await updateDish(await dishOf('三楼鲍鱼'), { zoneIds: [three, two] })).status).toBe(200);
    const m = await menu();
    const byName = (n: string) => m.dishes.find((d) => d.name === n)!;
    expect(byName('二楼炒饭').zoneIds).toEqual([two]);
    expect(byName('三楼鲍鱼').zoneIds).toEqual([two, three]);
    expect(byName('白灼菜心').zoneIds).toBeUndefined();

    expect((await updateDish(await dishOf('三楼鲍鱼'), { zoneIds: [three] })).status).toBe(200);
    const off = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${three}`, { name: '三楼餐厅', active: false, buffet: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    const after = await menu();
    expect(after.zones!.find((z) => z.id === three)!.active).toBe(false);
    expect(after.dishes.find((d) => d.name === '三楼鲍鱼')!.zoneIds).toEqual([three]);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${three}`, { name: '三楼餐厅', active: true, buffet: false })).status).toBe(200);
  });
});

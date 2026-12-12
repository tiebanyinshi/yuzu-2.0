// 餐饮菜单与包房套餐（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》，docs/DINING_ROOM_SETS.md）：
//   · 第 1 批（RS1、RS2）：点单页的菜单带上分区（楼层）与每道菜限定的分区，点单页按楼层只列这一层的菜；下单照旧按桌核对。
//   · 第 2 批：包房套餐（套餐 + 人数范围 room_set_meals），走菜品管理同一个接口；菜单带 roomSet。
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

const createDish = (body: Record<string, unknown>, key = randomUUID()) =>
  api<{ dish: DishRow; replayed: boolean; error?: { code: string } }>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
    clientKey: key,
    category: '餐饮',
    slot: 'restaurant:餐饮',
    stationId: station['中厨'],
    ...body,
  });

describe('第 2 批：包房套餐与人数范围', () => {
  it('新建包房套餐：同一道菜照旧单卖、也在套餐里；菜单带人数范围；同一个操作编号重提拿回第一次的', async () => {
    const key = randomUUID();
    const body = {
      name: '包房套餐 888',
      prices: { standard: 88800 },
      combo: [
        { itemId: item['二楼炒饭'], quantity: 1 },
        { itemId: item['白灼菜心'], quantity: 2 },
      ],
      roomSet: { minGuests: 6, maxGuests: 8 },
    };
    const r = await createDish(body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.dish.roomSet).toEqual({ minGuests: 6, maxGuests: 8 });
    expect(r.body.dish.combo.map((c) => c.name)).toEqual(['二楼炒饭', '白灼菜心']);
    const again = await createDish(body, key);
    expect(again.body.replayed).toBe(true);
    expect(again.body.dish.id).toBe(r.body.dish.id);

    const m = await menu();
    const set = m.dishes.find((d) => d.name === '包房套餐 888')!;
    expect(set.roomSet).toEqual({ minGuests: 6, maxGuests: 8 });
    expect(set.combo!.map((c) => c.name)).toEqual(['二楼炒饭', '白灼菜心']);
    expect(m.dishes.find((d) => d.name === '二楼炒饭')!.roomSet).toBeUndefined();
    expect((await dishOf('二楼炒饭')).usedBy).toContain('套餐「包房套餐 888」');
  });

  it('人数：最少大于最多、0 位被拒；包房套餐至少含一道菜', async () => {
    const bad = await createDish({ name: '包房套餐 X', prices: { standard: 50000 }, combo: [{ itemId: item['白灼菜心'], quantity: 1 }], roomSet: { minGuests: 8, maxGuests: 6 } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('最少人数不能大于最多人数');
    const zero = await createDish({ name: '包房套餐 X', prices: { standard: 50000 }, combo: [{ itemId: item['白灼菜心'], quantity: 1 }], roomSet: { minGuests: 0, maxGuests: 6 } });
    expect(zero.status).toBe(400);
    const empty = await createDish({ name: '包房套餐 X', prices: { standard: 50000 }, combo: [], roomSet: { minGuests: 4, maxGuests: 6 } });
    expect(empty.status).toBe(422);
    expect(empty.body.error?.code).toBe('ROOM_SET_EMPTY');
    expect((await dishOf('包房套餐 888')).combo.length).toBe(2);
  });

  it('改人数范围记审计；不带 roomSet 的保存不改；清空套餐内容被拒；null 不再是包房套餐', async () => {
    const d = await dishOf('包房套餐 888');
    const combo = d.combo.map((c) => ({ itemId: c.itemId, quantity: c.quantity }));
    const r = await updateDish(d, { combo, roomSet: { minGuests: 8, maxGuests: 10 } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'dish_saved' AND target_id = ${String(d.id)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toContain('包房套餐 包房套餐（适合 6–8 人） → 包房套餐（适合 8–10 人）');

    const kept = await updateDish(await dishOf('包房套餐 888'), { combo, methods: ['少辣'] });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect((await dishOf('包房套餐 888')).roomSet).toEqual({ minGuests: 8, maxGuests: 10 });

    const emptied = await updateDish(await dishOf('包房套餐 888'), { combo: [] });
    expect(emptied.status).toBe(422);
    expect(emptied.body.error.code).toBe('ROOM_SET_EMPTY');

    expect((await updateDish(await dishOf('包房套餐 888'), { combo, roomSet: null })).status).toBe(200);
    expect((await dishOf('包房套餐 888')).roomSet).toBeUndefined();
    expect((await menu()).dishes.find((x) => x.name === '包房套餐 888')!.roomSet).toBeUndefined();
    expect((await updateDish(await dishOf('包房套餐 888'), { combo, roomSet: { minGuests: 6, maxGuests: 8 } })).status).toBe(200);
  });

  it('包房套餐最多含 20 样，普通套餐照旧 12 样', async () => {
    const ids: number[] = [];
    for (let i = 1; i <= 13; i++) {
      const r = await createDish({ name: `桌菜 ${i}`, prices: { standard: 1000 + i } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      ids.push(r.body.dish.id);
    }
    const combo = ids.map((itemId) => ({ itemId, quantity: 1 }));
    const plain = await createDish({ name: '普通大套餐', prices: { standard: 99900 }, combo });
    expect(plain.status).toBe(422);
    expect(plain.body.error?.code).toBe('DISH_COMBO_TOO_MANY');
    const set = await createDish({ name: '包房套餐 1288', prices: { standard: 128800 }, combo, roomSet: { minGuests: 10, maxGuests: 12 } });
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    expect(set.body.dish.combo.length).toBe(13);
    // 包房套餐改回普通套餐：超过 12 样的被拒
    const back = await updateDish(set.body.dish, { combo, roomSet: null });
    expect(back.status).toBe(422);
    expect(back.body.error.code).toBe('DISH_COMBO_TOO_MANY');
  });
});

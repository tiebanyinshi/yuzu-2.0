// 娱乐部水吧、果吧全链路权限与餐厅出品口隔离（店主 2026-12-30 直接指示）：
// · 按岗位新建的娱乐部员工（ent.staff）与负责人（ent.lead）可直接新建/定价、编辑、上下架、改价、改计价方式水吧与果吧商品；
// · 可在水吧、果吧下单，推进吧台出品（开始做 / 做好了）并设置/恢复今日沽清；
// · 对餐厅（restaurant）商品的新建、编辑、上下架、改价与改计价方式一律 403 拒绝（验证 dish-price-mode.ts 按出品口隔离）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DishSaveResult, DishesBoard } from '../src/shared/dishes';
import type { KitchenBoard } from '../src/shared/dining';
import { api, hireStaff, setup, type TestContext } from './helpers';

let ctx: TestContext;
const stationIds: Record<'water' | 'fruit' | 'restaurant', number> = { water: 0, fruit: 0, restaurant: 0 };

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  for (const [key, name] of [
    ['water', '水吧'],
    ['fruit', '果吧'],
    ['restaurant', '中厨热菜'],
  ] as const) {
    const r = await api<{ stations: { id: number; name: string }[] }>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    stationIds[key] = r.body.stations.find((s) => s.name === name)!.id;
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 3, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx?.close());

test('娱乐部员工操作水吧、果吧商品管理、沽清、下单出品与餐厅出品口隔离', async ({ step }) => {
  const entStaff = (await hireStaff(ctx, 'ent_bar_staff', 'ent.staff')).cookie;
  const entLead = (await hireStaff(ctx, 'ent_bar_lead', 'ent.lead')).cookie;

  // 店主先建一道餐厅热菜，用来验证娱乐部不能越权修改餐厅菜品
  const restCreate = await api<DishSaveResult>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
    clientKey: randomUUID(),
    name: '招牌红烧肉',
    category: '餐饮',
    slot: 'restaurant:餐饮',
    stationId: stationIds.restaurant,
    prices: { standard: 6800 },
    methods: [],
    addons: [],
    combo: [],
    imageId: null,
    active: true,
  });
  expect(restCreate.status, JSON.stringify(restCreate.body)).toBe(201);
  const restDish = restCreate.body.dish;

  let waterDishId = 0;
  let fruitDishId = 0;

  await step('娱乐部员工可新建水吧饮品与果吧果盘、编辑、改价、改计价方式与上下架', async () => {
    const wRes = await api<DishSaveResult>(ctx.app, entStaff, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '手打暴柠茶',
      category: '水吧',
      slot: 'water:手作饮料',
      stationId: stationIds.water,
      prices: { standard: 2800 },
      methods: ['正常冰', '少糖'],
      addons: [],
      combo: [],
      imageId: null,
      active: true,
    });
    expect(wRes.status, JSON.stringify(wRes.body)).toBe(201);
    waterDishId = wRes.body.dish.id;

    const fRes = await api<DishSaveResult>(ctx.app, entStaff, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '缤纷鲜果切',
      category: '果吧',
      slot: 'fruit:',
      stationId: stationIds.fruit,
      prices: { standard: 3800 },
      methods: [],
      addons: [],
      combo: [],
      imageId: null,
      active: true,
    });
    expect(fRes.status, JSON.stringify(fRes.body)).toBe(201);
    fruitDishId = fRes.body.dish.id;

    // 改价、上下架、改计价方式均通过
    const reprice = await api<DishSaveResult>(ctx.app, entStaff, 'POST', `/api/dining/dishes/${waterDishId}/price`, {
      clientKey: randomUUID(),
      prices: { standard: 3200 },
      expected: { standard: 2800 },
      rev: wRes.body.dish.rev,
      reason: '换用鲜香水柠檬调价',
    });
    expect(reprice.status, JSON.stringify(reprice.body)).toBe(200);
    expect(reprice.body.dish.price).toBe(3200);

    const modeRes = await api(ctx.app, entStaff, 'POST', `/api/dining/dishes/${fruitDishId}/price-mode`, { priceMode: 'open' });
    expect(modeRes.status, JSON.stringify(modeRes.body)).toBe(200);
    expect((await api(ctx.app, entStaff, 'POST', `/api/dining/dishes/${fruitDishId}/price-mode`, { priceMode: 'fixed' })).status).toBe(200);

    const offRes = await api<DishSaveResult>(ctx.app, entStaff, 'POST', `/api/dining/dishes/${fruitDishId}/active`, {
      clientKey: randomUUID(),
      active: false,
      rev: (await api<DishesBoard>(ctx.app, entStaff, 'GET', '/api/dining/dishes')).body.dishes.find((d) => d.id === fruitDishId)!.rev,
    });
    expect(offRes.status, JSON.stringify(offRes.body)).toBe(200);
    const onRes = await api<DishSaveResult>(ctx.app, entLead, 'POST', `/api/dining/dishes/${fruitDishId}/active`, {
      clientKey: randomUUID(),
      active: true,
      rev: offRes.body.dish.rev,
    });
    expect(onRes.status, JSON.stringify(onRes.body)).toBe(200);
  });

  await step('出品口严格隔离：娱乐部员工与负责人均不能新建、编辑、上下架、改价或改计价方式餐厅（restaurant）菜品', async () => {
    for (const cookie of [entStaff, entLead]) {
      const noCreate = await api(ctx.app, cookie, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        name: '越权热菜',
        category: '餐饮',
        slot: 'restaurant:餐饮',
        stationId: stationIds.restaurant,
        prices: { standard: 5800 },
        methods: [],
        addons: [],
        combo: [],
        imageId: null,
        active: true,
      });
      expect(noCreate.status).toBe(403);

      const noPrice = await api(ctx.app, cookie, 'POST', `/api/dining/dishes/${restDish.id}/price`, {
        clientKey: randomUUID(),
        prices: { standard: 9900 },
        expected: { standard: 6800 },
        rev: restDish.rev,
        reason: '越权改价',
      });
      expect(noPrice.status).toBe(403);

      const noMode = await api(ctx.app, cookie, 'POST', `/api/dining/dishes/${restDish.id}/price-mode`, { priceMode: 'open' });
      expect(noMode.status).toBe(403);

      const noActive = await api(ctx.app, cookie, 'POST', `/api/dining/dishes/${restDish.id}/active`, {
        clientKey: randomUUID(),
        active: false,
        rev: restDish.rev,
      });
      expect(noActive.status).toBe(403);
    }
  });

  await step('娱乐部员工可设置/恢复水吧与果吧今日沽清（严格不触碰餐厅沽清），并在客人手牌上下单与推进吧台出品', async () => {
    // 娱乐部不能修改餐厅热菜的沽清
    expect((await api(ctx.app, entStaff, 'PUT', `/api/kitchen/limits/${restDish.id}`, { remaining: 0 })).status).toBe(403);
    expect((await api(ctx.app, entLead, 'PUT', `/api/kitchen/limits/${restDish.id}`, { remaining: 0 })).status).toBe(403);
    // 店主先把餐厅热菜沽清，娱乐部给水吧、果吧设限量后调「全部恢复」：只恢复水吧与果吧，餐厅沽清保持 0 不动
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${restDish.id}`, { remaining: 0 })).status).toBe(200);
    expect((await api(ctx.app, entStaff, 'PUT', `/api/kitchen/limits/${waterDishId}`, { remaining: 5 })).status).toBe(200);
    expect((await api(ctx.app, entStaff, 'PUT', `/api/kitchen/limits/${fruitDishId}`, { remaining: 3 })).status).toBe(200);
    const restored = await api<{ restored: number; board: KitchenBoard }>(ctx.app, entStaff, 'POST', '/api/kitchen/limits/restore-all', {});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.restored).toBe(2);
    expect(restored.body.board.dishes.find((d) => d.id === restDish.id)?.remaining).toBe(0);
    expect(restored.body.board.dishes.find((d) => d.id === waterDishId)?.remaining).toBeNull();
    expect(restored.body.board.dishes.find((d) => d.id === fruitDishId)?.remaining).toBeNull();

    // 重新把水吧今日限量设为 5 份
    const lim = await api(ctx.app, entStaff, 'PUT', `/api/kitchen/limits/${waterDishId}`, { remaining: 5 });
    expect(lim.status, JSON.stringify(lim.body)).toBe(200);

    // 接待发牌后，娱乐部员工在水吧、果吧下单并推进制作 → 待取餐
    const checkin = await api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'B001', zone: 'male' }],
    });
    expect(checkin.status, JSON.stringify(checkin.body)).toBe(201);
    const visitId = checkin.body.visits[0]!.id;

    const order = await api<{ pending: { id: number; name: string }[] }>(ctx.app, entStaff, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId,
      expectedTotal: 3200 + 3800,
      lines: [
        { itemId: waterDishId, quantity: 1, note: '少糖' },
        { itemId: fruitDishId, quantity: 1, note: '' },
      ],
    });
    expect(order.status, JSON.stringify(order.body)).toBe(200);
    expect(order.body.pending).toHaveLength(2);

    for (const item of order.body.pending) {
      expect((await api(ctx.app, entStaff, 'POST', `/api/kitchen/items/${item.id}/start`, { from: 'queued' })).status).toBe(200);
      expect((await api(ctx.app, entStaff, 'POST', `/api/kitchen/items/${item.id}/done`, { from: 'cooking' })).status).toBe(200);
    }
    const kb = (await api<KitchenBoard>(ctx.app, entStaff, 'GET', '/api/kitchen')).body;
    expect(kb.items.filter((k) => order.body.pending.some((p) => p.id === k.id)).map((k) => k.status)).toEqual(['done', 'done']);
  });
});

// 娱乐部水吧、果吧全链路权限与餐厅出品口隔离（店主 2026-12-30 直接指示）：
// · 按岗位新建的娱乐部员工（ent.staff）与负责人（ent.lead）可直接新建/定价、编辑、上下架、改价、改计价方式水吧与果吧商品；
// · 可在水吧、果吧下单，推进吧台出品（开始做 / 做好了）并设置/恢复今日沽清；
// · 对餐厅（restaurant）商品的新建、编辑、上下架、改价与改计价方式一律 403 拒绝（验证 dish-price-mode.ts 按出品口隔离）。
// 餐厅的酒水（店主 2026-12-31，issue #1230，迁移 1198）：
// · 点单页刷手牌、休闲娱乐开房以后送房（轰趴房、棋牌房）都能点餐厅「酒水」；餐品一律 403，「啤酒鸭」在热菜里、按餐品算；
// · 能退餐厅的酒水（小额直退、大额当场授权），退餐品 403；酒水的建档、改价、上下架、沽清照旧归餐厅。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DishSaveResult, DishesBoard } from '../src/shared/dishes';
import type { DiningMenu, KitchenBoard } from '../src/shared/dining';
import type { RoomCenterBoard } from '../src/shared/room-center';
import { createStaff } from '../src/server/modules/staff';
import { api, hireStaff, PASSWORD, setup, type TestContext } from './helpers';
import { importSpaces } from './room-kit';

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

test('娱乐部在餐厅只点、只退酒水：点单页、休闲娱乐的房间、退菜、商品与沽清隔离（issue #1230）', async ({ step }) => {
  const staff = (await hireStaff(ctx, 'ent_drink_staff', 'ent.staff')).cookie;
  const lead = (await hireStaff(ctx, 'ent_drink_lead', 'ent.lead')).cookie;
  const both = [
    ['娱乐部员工', staff],
    ['娱乐部负责人', lead],
  ] as const;
  const front = (await hireStaff(ctx, 'ent_cmp_front', 'front.staff')).cookie;
  await createStaff(ctx.sql, { username: 'ent_duty', displayName: '合成值班', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });

  const code = (x: { body: { error?: { code: string } } }) => x.body.error?.code;
  const item: Record<string, { id: number; price: number; rev: string }> = {};
  const make = async (name: string, slot: string, price: number, more: Record<string, unknown> = {}) => {
    const x = await api<DishSaveResult>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name,
      category: '餐饮',
      slot,
      stationId: stationIds[slot.split(':')[0] as 'restaurant'],
      prices: { standard: price },
      methods: [],
      addons: [],
      combo: [],
      imageId: null,
      active: true,
      ...more,
    });
    expect(x.status, JSON.stringify(x.body)).toBe(201);
    item[name] = { id: x.body.dish.id, price, rev: x.body.dish.rev };
  };
  await make('合成啤酒', 'restaurant:酒水', 1800);
  await make('合成洋酒', 'restaurant:酒水', 28800);
  await make('啤酒鸭', 'restaurant:餐饮', 6800);
  await make('合成花生', 'restaurant:餐饮', 800);
  await make('配花生的啤酒', 'restaurant:酒水', 2000, { addons: [item['合成花生']!.id] });
  await make('合成柠檬茶', 'water:手作饮料', 2200);

  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'E', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  let tagNo = 0;
  const enter = async () => {
    const tagCode = `E${String(++tagNo).padStart(3, '0')}`;
    const x = await api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
    expect(x.status, JSON.stringify(x.body)).toBe(201);
    return { tagCode, visitId: x.body.visits[0]!.id };
  };
  const order = (cookie: string, visitId: number, names: string[], more: Record<string, unknown> = {}) =>
    api<{ pending: { id: number; name: string }[]; error?: { code: string; message: string } }>(ctx.app, cookie, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId,
      lines: names.map((n) => ({ itemId: item[n]!.id, quantity: 1 })),
      expectedTotal: names.reduce((sum, n) => sum + item[n]!.price, 0),
      ...more,
    });
  const lineOf = async (visitId: number, name: string) =>
    ((await api(ctx.app, ctx.owner, 'GET', `/api/frontdesk/visits/${visitId}`)).body.lines as { id: number; name: string; status: string }[])
      .filter((l) => l.name === name && l.status === 'active')
      .at(-1)!;
  const voidLine = (cookie: string, id: number, more: Record<string, unknown> = {}) =>
    api(ctx.app, cookie, 'POST', `/api/frontdesk/lines/${id}/void`, { reason: '客人不要了', blame: 'guest', ...more });

  await step('水吧果吧的点单页：刷手牌点餐厅的酒水不用选桌，能和水吧的一起下；餐品、带「酒」字的热菜 403，一样都不挂', async () => {
    for (const [who, cookie] of both) {
      const g = await enter();
      const ok = await order(cookie, g.visitId, ['合成啤酒', '合成柠檬茶']);
      expect(ok.status, `${who} ${JSON.stringify(ok.body)}`).toBe(200);
      expect(ok.body.pending.map((p) => p.name).sort()).toEqual(['合成啤酒', '合成柠檬茶']);
      for (const names of [['啤酒鸭'], ['合成花生'], ['合成啤酒', '啤酒鸭']]) {
        const no = await order(cookie, g.visitId, names);
        expect([no.status, code(no)], `${who} ${names.join('、')}`).toEqual([403, 'OUTLET_FORBIDDEN']);
        expect(no.body.error!.message).toContain('在餐厅只能点酒水');
      }
      // 酒水带的加料是餐品：加料单独一行，照样拦，不能借加料点餐品
      const addon = await order(cookie, g.visitId, [], {
        lines: [
          { itemId: item['配花生的啤酒']!.id, quantity: 1 },
          { itemId: item['合成花生']!.id, quantity: 1, addonOf: 0 },
        ],
        expectedTotal: 2800,
      });
      expect([addon.status, code(addon)], who).toEqual([403, 'OUTLET_FORBIDDEN']);
      expect(await lineOf(g.visitId, '啤酒鸭')).toBeUndefined();
      expect(await lineOf(g.visitId, '合成花生')).toBeUndefined();
    }
  });

  await step('前台加项目、临时项目绕不过去：餐品 403，手填的临时项目不能下到餐厅的档口；水吧的临时项目、餐厅的酒水能下', async () => {
    const g = await enter();
    const charge = (body: Record<string, unknown>) => api(ctx.app, staff, 'POST', `/api/frontdesk/visits/${g.visitId}/charges`, { clientKey: randomUUID(), lines: [], ...body });
    const duck = await charge({ lines: [{ itemId: item['啤酒鸭']!.id, quantity: 1 }], expectedTotal: 6800 });
    expect([duck.status, code(duck)]).toEqual([403, 'OUTLET_FORBIDDEN']);
    // 手填金额另要一项权限，娱乐部默认没有；店里单独给了某个人的，餐厅的档口照样下不了
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: ['consume.customAmount'], remove: [] })} WHERE username = 'ent_drink_staff'`;
    try {
      const temp = await charge({ customLines: [{ name: '临时啤酒', amount: 1000, stationId: stationIds.restaurant }], expectedTotal: 1000 });
      expect([temp.status, code(temp)]).toEqual([403, 'OUTLET_FORBIDDEN']);
      const juice = await charge({ customLines: [{ name: '临时果汁', amount: 1000, stationId: stationIds.water }], expectedTotal: 1000 });
      expect(juice.status, JSON.stringify(juice.body)).toBe(200);
    } finally {
      await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: [] })} WHERE username = 'ent_drink_staff'`;
    }
    expect((await charge({ lines: [{ itemId: item['合成啤酒']!.id, quantity: 1 }], expectedTotal: 1800 })).status).toBe(200);
  });

  await step('休闲娱乐开房以后点单：轰趴房、棋牌房默认开着，酒水挂房里客人的手牌、出品单写「房 …」；餐品照样 403；店里关了的房型点不了', async () => {
    const spaces = await importSpaces(ctx, {
      zones: ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成娱乐区,Sample Leisure,合成样例'].join('\r\n'),
      spaces: [
        '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
        'L2,P,P301,派对房,8,合成轰趴三号,,合成派对房 P301,',
        'L2,Q,Q301,娱乐室,4,合成棋牌一号,,合成棋牌房 Q301,',
        'L2,S,S301,SPA,1,合成SPA一号,,合成 SPA S301,',
      ].join('\r\n'),
    });
    const rooms = async () => ((await api(ctx.app, staff, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms;
    const outletsOf = async (c: string) => (await rooms()).find((x) => x.code === c)!.orderOutlets;
    expect(await outletsOf('P301')).toEqual(['restaurant', 'water', 'fruit']);
    expect(await outletsOf('Q301')).toEqual(['restaurant', 'water', 'fruit']);
    expect(await outletsOf('S301')).toEqual([]);

    for (const [room, cookie] of [
      ['P301', staff],
      ['Q301', lead],
    ] as const) {
      const g = await enter();
      const open = await api(ctx.app, cookie, 'POST', `/api/room-center/rooms/${spaces[room]}/usage`, { clientKey: randomUUID(), tagCode: g.tagCode, guests: 4, note: '' });
      expect(open.status, `${room} ${JSON.stringify(open.body)}`).toBe(200);
      const ok = await order(cookie, g.visitId, ['合成啤酒'], { deliverRoom: room });
      expect(ok.status, `${room} ${JSON.stringify(ok.body)}`).toBe(200);
      const kitchen = (await api<KitchenBoard>(ctx.app, staff, 'GET', '/api/kitchen')).body.items.find((k) => k.id === ok.body.pending[0]!.id)!;
      expect(kitchen).toMatchObject({ name: '合成啤酒', tagCode: g.tagCode, outlet: 'restaurant' });
      expect(kitchen.deliverTo, room).toBe(`房 ${room}`);
      // 只按房号找客人的一样能下（下单时再核对一次这间房还是这位客人）
      expect((await order(cookie, g.visitId, ['合成啤酒'], { deliverRoom: room, roomOnly: true })).status).toBe(200);
      const no = await order(cookie, g.visitId, ['啤酒鸭'], { deliverRoom: room });
      expect([no.status, code(no)], room).toEqual([403, 'OUTLET_FORBIDDEN']);
      expect((await api(ctx.app, cookie, 'GET', `/api/room-center/rooms/s${spaces[room]}/orders`)).status).toBe(200);
    }
    // 单间设过的照设的：棋牌房关掉餐饮，酒水就送不进这一间
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${spaces.Q301}/order-outlets`, { outlets: ['water'] })).status).toBe(200);
    expect(await outletsOf('Q301')).toEqual(['water']);
    const g = (await rooms()).find((x) => x.code === 'Q301')!.usage!;
    const closed = await order(lead, g.visitId, ['合成啤酒'], { deliverRoom: 'Q301' });
    expect([closed.status, code(closed)]).toEqual([409, 'ROOM_ORDER_CLOSED']);
    expect(closed.body.error!.message).toContain('棋牌、电竞等娱乐房');
  });

  await step('退菜：餐厅的酒水小额直接退；大额的、别人点的要值班经理当场授权；餐品 403，连授权都申请不了', async () => {
    for (const [who, cookie] of both) {
      const g = await enter();
      expect((await order(cookie, g.visitId, ['合成啤酒'])).status).toBe(200);
      const small = await voidLine(cookie, (await lineOf(g.visitId, '合成啤酒')).id);
      expect(small.status, `${who} ${JSON.stringify(small.body)}`).toBe(200);
      // 餐品是餐厅的同事点的（送到前台，不用选桌）
      expect((await order(ctx.owner, g.visitId, ['啤酒鸭'], { deliverRoom: '大厅' })).status).toBe(200);
      const duck = await lineOf(g.visitId, '啤酒鸭');
      const no = await voidLine(cookie, duck.id);
      expect([no.status, code(no)], who).toEqual([403, 'OUTLET_VOID_FORBIDDEN']);
      expect(no.body.error.message).toContain('在餐厅只能退酒水');
      const ask = await api(ctx.app, cookie, 'POST', '/api/auth/authorize', { purpose: 'line_void', username: 'ent_duty', password: PASSWORD, scope: { lineId: duck.id, reason: '客人不要了' } });
      expect([ask.status, code(ask)], who).toEqual([403, 'OUTLET_VOID_FORBIDDEN']);
      expect((await lineOf(g.visitId, '啤酒鸭')).status).toBe('active');
    }
    const g = await enter();
    expect((await order(staff, g.visitId, ['合成洋酒'])).status).toBe(200);
    // 自己刚点的（15 分钟内）照现行规矩直接退；同事点的大额要授权
    expect((await voidLine(staff, (await lineOf(g.visitId, '合成洋酒')).id)).status).toBe(200);
    expect((await order(lead, g.visitId, ['合成洋酒'])).status).toBe(200);
    const big = await lineOf(g.visitId, '合成洋酒');
    const need = await voidLine(staff, big.id);
    expect([need.status, code(need)]).toEqual([403, 'VOID_NEEDS_GRANT']);
    const grant = await api(ctx.app, staff, 'POST', '/api/auth/authorize', { purpose: 'line_void', username: 'ent_duty', password: PASSWORD, scope: { lineId: big.id, reason: '客人不要了' } });
    expect(grant.status, JSON.stringify(grant.body)).toBe(200);
    expect((await voidLine(staff, big.id, { grantId: grant.body.grantId })).status).toBe(200);
  });

  await step('手填的临时项目没有小分类，按餐品算：餐厅的临时项目娱乐部退不了', async () => {
    const g = await enter();
    const temp = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/visits/${g.visitId}/charges`, {
      clientKey: randomUUID(),
      lines: [],
      customLines: [{ name: '临时炒粉', amount: 1000, stationId: stationIds.restaurant }],
      expectedTotal: 1000,
    });
    expect(temp.status, JSON.stringify(temp.body)).toBe(200);
    const no = await voidLine(staff, (await lineOf(g.visitId, '临时炒粉')).id);
    expect([no.status, code(no)]).toEqual([403, 'OUTLET_VOID_FORBIDDEN']);
  });

  await step('餐厅的酒水照旧归餐厅管：娱乐部不能建、改价、上下架，也不能设、恢复沽清', async () => {
    const beer = item['合成啤酒']!;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${beer.id}`, { remaining: 3 })).status).toBe(200);
    for (const [who, cookie] of both) {
      const create = await api(ctx.app, cookie, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        name: `越权酒水${who}`,
        category: '餐饮',
        slot: 'restaurant:酒水',
        stationId: stationIds.restaurant,
        prices: { standard: 1800 },
        methods: [],
        addons: [],
        combo: [],
        imageId: null,
        active: true,
      });
      expect(create.status, who).toBe(403);
      const price = await api(ctx.app, cookie, 'POST', `/api/dining/dishes/${beer.id}/price`, {
        clientKey: randomUUID(),
        prices: { standard: 100 },
        expected: { standard: 1800 },
        rev: beer.rev,
        reason: '越权改价',
      });
      expect(price.status, who).toBe(403);
      expect((await api(ctx.app, cookie, 'POST', `/api/dining/dishes/${beer.id}/active`, { clientKey: randomUUID(), active: false, rev: beer.rev })).status, who).toBe(403);
      expect((await api(ctx.app, cookie, 'PUT', `/api/kitchen/limits/${beer.id}`, { remaining: 0 })).status, who).toBe(403);
      expect((await api(ctx.app, cookie, 'POST', '/api/kitchen/limits/restore-all', {})).status, who).toBe(200);
    }
    const menu = (await api<DiningMenu>(ctx.app, ctx.owner, 'GET', '/api/dining/menu')).body;
    expect(menu.dishes.find((d) => d.id === beer.id)!.remaining).toBe(3);
  });

  await step('点整个餐厅的岗位：前厅部员工餐品、酒水都能点能退；刷手牌点酒水不用选桌，点餐品照旧要选桌', async () => {
    const g = await enter();
    expect((await order(front, g.visitId, ['啤酒鸭', '合成啤酒'], { deliverRoom: '大厅' })).status).toBe(200);
    for (const n of ['啤酒鸭', '合成啤酒']) {
      const v = await voidLine(front, (await lineOf(g.visitId, n)).id);
      expect(v.status, `${n} ${JSON.stringify(v.body)}`).toBe(200);
    }
    // 店主 2027-01-02 MX14：餐厅的酒水谁刷手牌点都不用选桌（原来只有娱乐部）；餐品照旧要选桌，夹在一单里的也一样
    expect((await order(front, g.visitId, ['合成啤酒'])).status).toBe(200);
    for (const ns of [['啤酒鸭'], ['合成啤酒', '啤酒鸭']]) {
      const no = await order(front, g.visitId, ns);
      expect([no.status, code(no)], ns.join()).toEqual([422, 'TABLE_REQUIRED']);
    }
  });

  await step('餐品都停售、餐厅的小分类只剩酒水类：已经挂账的餐品照旧退不了，也点不了（Codex P1）', async () => {
    const g = await enter();
    expect((await order(ctx.owner, g.visitId, ['啤酒鸭', '合成啤酒'], { deliverRoom: '大厅' })).status).toBe(200);
    const duck = await lineOf(g.visitId, '啤酒鸭');
    // 合成库里直接停售餐厅的餐品，再建一道新分类的酒：没有在售的菜用的「餐饮」从名单里自动去掉
    await ctx.sql`UPDATE service_items SET active = false WHERE dining_outlet = 'restaurant' AND dining_group <> '酒水'`;
    await make('合成精酿', 'restaurant', 3800, { slot: undefined, group: '精品酒' });
    const [row] = await ctx.sql<{ groups: string[] }[]>`SELECT value->'outletGroups'->'restaurant' AS groups FROM settings WHERE key = 'dining_rules'`;
    expect(row!.groups).toEqual(['酒水', '精品酒']);
    for (const [who, cookie] of both) {
      const no = await voidLine(cookie, duck.id);
      expect([no.status, code(no)], who).toEqual([403, 'OUTLET_VOID_FORBIDDEN']);
    }
    expect((await lineOf(g.visitId, '啤酒鸭')).status).toBe('active');
    // 没有分类的菜、上架着但分类不在名单里的，照样点不了；新分类的酒能点
    await ctx.sql`UPDATE service_items SET active = true, category = '' WHERE id = ${item['啤酒鸭']!.id}`;
    const food = await order(staff, g.visitId, ['啤酒鸭']);
    expect([food.status, code(food)]).toEqual([403, 'OUTLET_FORBIDDEN']);
    expect((await order(staff, g.visitId, ['合成精酿'])).status).toBe(200);
    expect((await voidLine(staff, (await lineOf(g.visitId, '合成啤酒')).id)).status).toBe(200);
  });
});

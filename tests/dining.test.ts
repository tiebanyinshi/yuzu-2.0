// S5 餐饮第一步：出品档口、点单（挂在手牌账单上）、厨房出品屏（KDS）与沽清。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { diningGuest, diningGuestOf } from '../src/server/modules/dining';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';

let ctx: TestContext;
let boss: string;
let duty: string;
let cook: string;
let am: string;
let tagNo = 0;
const item: Record<string, number> = {};
const station: Record<string, number> = {};

const enter = async () => {
  const v = await checkinTag(ctx, seqTag('K', ++tagNo));
  return { id: v.id, code: v.tagCode };
};
const order = (visitId: number, lines: { itemId: number; quantity: number; note?: string }[], expectedTotal: number, cookie = ctx.clerk, clientKey = randomUUID()) =>
  api(ctx.app, cookie, 'POST', '/api/dining/orders', { clientKey, visitId, lines, expectedTotal });
const board = async (cookie = cook) => (await api(ctx.app, cookie, 'GET', '/api/kitchen')).body;
type KItem = { id: number; orderNo: string; visitId: number; name: string; quantity: number; note: string; status: string; rushCount: number; visitClosed: boolean; cancelledAt?: string | null };
const itemsOf = async (visitId: number) => ((await board()).items as KItem[]).filter((k) => k.visitId === visitId);
const act = (id: number, action: string, cookie = cook, from?: string) => api(ctx.app, cookie, 'POST', `/api/kitchen/items/${id}/${action}`, from ? { from } : undefined);
const limit = (itemId: number, remaining: number | null, cookie = cook) => api(ctx.app, cookie, 'PUT', `/api/kitchen/limits/${itemId}`, { remaining });
const rules = (body: Record<string, unknown>, cookie = ctx.owner) => api(ctx.app, cookie, 'PUT', '/api/admin/dining/rules', body);
const remainingOf = async (itemId: number) =>
  ((await api(ctx.app, ctx.clerk, 'GET', '/api/dining/menu')).body.dishes as { id: number; remaining: number | null }[]).find((d) => d.id === itemId)?.remaining;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'cook', displayName: '厨房', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'am', displayName: '客户经理', role: 'account_manager', password: PASSWORD, mustChangePassword: false });
  boss = await login(ctx.app, 'boss');
  duty = await login(ctx.app, 'duty');
  cook = await login(ctx.app, 'cook');
  am = await login(ctx.app, 'am');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, category, price] of [
    ['宫保鸡丁', '热菜', 4800],
    ['拍黄瓜', '凉菜', 1800],
    ['柠檬茶', '水吧', 1500],
    ['一次性拖鞋', '洗浴用品', 500],
  ] as const) {
    item[name] = await addItem(ctx, { name, category, price });
  }
});
afterAll(async () => ctx.close());

describe('餐饮功能关闭（默认）', () => {
  it('前台照常挂账，记在「门票与洗浴项目」，不进厨房；点单页与口味备注都不可用', async () => {
    const v = await enter();
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/charges`, { clientKey: randomUUID(), lines: [{ itemId: item['宫保鸡丁'], quantity: 1 }], expectedTotal: 4800 });
    expect(r.status).toBe(200);
    expect(r.body.lines.at(-1)).toMatchObject({ source: 'bath', kitchen: null });
    expect((await order(v.id, [{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800)).body.error.code).toBe('DISH_NOT_KITCHEN');
    const noted = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: item['宫保鸡丁'], quantity: 1, note: '少辣' }],
      expectedTotal: 4800,
    });
    expect(noted.body.error.code).toBe('DISH_NOTE_NOT_ALLOWED');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/auth/me')).body.dining).toBe(false);
  });
});

describe('后台「餐饮」', () => {
  it('档口由能管理价目的岗位维护、旧的「菜品挂档口」接口已删；规则只有店主能改；规则总表有餐饮一组', async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/stations', { name: '热菜' })).status).toBe(403);
    for (const name of ['热菜', '凉菜', '水吧']) {
      const r = await api(ctx.app, boss, 'POST', '/api/admin/dining/stations', { name });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
    }
    expect((await api(ctx.app, boss, 'POST', '/api/admin/dining/stations', { name: ' 热菜 ' })).body.error.code).toBe('STATION_NAME_TAKEN');
    await mapItems(ctx, [
      { id: item['宫保鸡丁']!, stationId: station['热菜'] },
      { id: item['拍黄瓜']!, stationId: station['凉菜'] },
      { id: item['柠檬茶']!, stationId: station['水吧'] },
    ]);
    const mapped = await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining');
    expect(mapped.status).toBe(200);
    expect(mapped.body.stations.find((s: { name: string }) => s.name === '热菜').itemCount).toBe(1);
    // 需要技师的项目不进厨房；旧的「菜品挂档口」接口（连同这条校验）已删，再调返回 404
    const foot = (await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '按摩', price: 12800 })).body.items.find((i: { name: string }) => i.name === '足疗').id;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/items', { items: [{ id: foot, required: true }] })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/items', { items: [{ id: foot, stationId: station['热菜'] }] })).status).toBe(404);
    // 挂档口只剩菜品管理一条路：需要技师的项目就算（旧数据里）挂着档口也不是菜，菜品表不列、不能上下架（代替旧接口的 ITEM_NEEDS_TECHNICIAN）
    await mapItems(ctx, [{ id: foot, stationId: station['热菜'] }]);
    const board = (await api(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body as { dishes: { id: number }[] };
    expect(board.dishes.some((d) => d.id === item['宫保鸡丁'])).toBe(true);
    expect(board.dishes.some((d) => d.id === foot)).toBe(false);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${foot}/active`, { clientKey: randomUUID(), active: false, rev: '1' })).status).toBe(404);
    await mapItems(ctx, [{ id: foot, stationId: null }]);
    expect(mapped.body.items.find((i: { name: string }) => i.name === '宫保鸡丁')).toMatchObject({ stationId: station['热菜'], technicianRequired: false });
    expect((await rules({ enabled: true }, boss)).status).toBe(403);
    expect((await rules({ enabled: true, firstCupFree: false })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/auth/me')).body.dining).toBe(true);
    const catalog = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/rules')).body as { key: string; group: string }[];
    expect(catalog.filter((r) => r.group === 'dining').map((r) => r.key)).toEqual([
      'dining_rules.enabled',
      'dining_rules.trackServed',
      'dining_rules.warnMinutes',
      'dining_zones.buffet', // 菜单配置第 2 批：自助餐区挪到「餐饮设置 → 分区」，规则总表跟着进餐饮一组
      'mp_food_max_quantity',
      'mp_food_max_total_cents',
    ]); // 8.0.7：扫码点餐的上限（N1）可调
  });
});

test('点单与厨房出品', async ({ step }) => {
  await step('点单挂到客人的账单（记在餐饮），同一次下单一张出品单，口味备注进厨房；不进厨房的菜只能到前台登记', async () => {
    const v = await enter();
    const r = await order(
      v.id,
      [
        { itemId: item['宫保鸡丁']!, quantity: 2, note: '少辣' },
        { itemId: item['柠檬茶']!, quantity: 1 },
      ],
      4800 * 2 + 1500,
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.pending.map((p: { name: string; quantity: number; note: string; status: string; rushCount: number }) => [p.name, p.quantity, p.note, p.status, p.rushCount])).toEqual([
      ['宫保鸡丁', 2, '少辣', 'queued', 0],
      ['柠檬茶', 1, '', 'queued', 0],
    ]);
    expect(r.body.pending.every((p: { billLineId: number }) => Number.isInteger(p.billLineId))).toBe(true);
    const ks = await itemsOf(v.id);
    expect(ks.map((k) => [k.name, k.quantity, k.note, k.status])).toEqual([
      ['宫保鸡丁', 2, '少辣', 'queued'],
      ['柠檬茶', 1, '', 'queued'],
    ]);
    expect(new Set(ks.map((k) => k.orderNo)).size).toBe(1);
    const detail = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.id}`)).body;
    expect(detail.lines.map((l: { source: string; kitchen: { status: string; note: string } | null }) => [l.source, l.kitchen?.status, l.kitchen?.note])).toEqual([
      ['dining', 'queued', '少辣'],
      ['dining', 'queued', ''],
    ]);
    const bad = await order(v.id, [{ itemId: item['一次性拖鞋']!, quantity: 1 }], 500);
    expect(bad.body.error.code).toBe('DISH_NOT_KITCHEN');
    // 前台加项目点了进厨房的菜，同样进厨房
    const fd = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/charges`, { clientKey: randomUUID(), lines: [{ itemId: item['拍黄瓜'], quantity: 1 }], expectedTotal: 1800 });
    expect(fd.status).toBe(200);
    expect((await itemsOf(v.id)).map((k) => k.name)).toContain('拍黄瓜');
  });
  await step('同一操作编号重提不重复下单；同一编号改了口味备注按不同请求拒绝', async () => {
    const v = await enter();
    const key = randomUUID();
    const lines = [{ itemId: item['拍黄瓜']!, quantity: 1, note: '多放蒜' }];
    expect((await order(v.id, lines, 1800, ctx.clerk, key)).status).toBe(200);
    expect((await order(v.id, lines, 1800, ctx.clerk, key)).status).toBe(200);
    expect(await itemsOf(v.id)).toHaveLength(1);
    expect((await order(v.id, [{ ...lines[0]!, note: '不要蒜' }], 1800, ctx.clerk, key)).status).toBe(409);
  });
  await step('厨房：开始做 → 出餐 → 上菜，可以撤回一步；催单记次数；服务员只能上菜，客户经理看不到厨房', async () => {
    const v = await enter();
    await order(v.id, [{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800);
    const [k] = await itemsOf(v.id);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/items/${k!.id}/rush`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/items/${k!.id}/rush`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await itemsOf(v.id))[0]!.rushCount).toBe(2);
    expect((await act(k!.id, 'start')).status).toBe(200);
    expect((await act(k!.id, 'undo')).status).toBe(200);
    expect((await itemsOf(v.id))[0]!.status).toBe('queued');
    expect((await act(k!.id, 'start')).status).toBe(200);
    expect((await act(k!.id, 'start')).body.error.code).toBe('DISH_CHANGED');
    expect((await act(k!.id, 'done')).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/items/${k!.id}/rush`, { clientKey: randomUUID() })).body.error.code).toBe('DISH_CHANGED');
    expect((await act(k!.id, 'serve')).status).toBe(200);
    expect((await itemsOf(v.id))[0]!.status).toBe('served');
    // 后勤（厨房）不能点单；客户经理看不到厨房、不能点单
    expect((await order(v.id, [{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800, cook)).status).toBe(403);
    expect((await api(ctx.app, am, 'GET', '/api/kitchen')).status).toBe(403);
    expect((await order(v.id, [{ itemId: item['宫保鸡丁']!, quantity: 1 }], 4800, am)).status).toBe(403);
    // 数据库兜底：出品单的菜品与数量不能改，状态不能乱跳，不能删
    await expect(ctx.sql`UPDATE kitchen_items SET quantity = 5 WHERE id = ${k!.id}`).rejects.toThrow('不可修改');
    await expect(ctx.sql`UPDATE kitchen_items SET status = 'queued', done_at = NULL, served_at = NULL WHERE id = ${k!.id}`).rejects.toThrow('出品状态不能');
    await expect(ctx.sql`DELETE FROM kitchen_items WHERE id = ${k!.id}`).rejects.toThrow('禁止删除');
  });
  await step('昨晚的单换了营业日才上：看板上还有它、撤得回来（试营业前排查，2026-12-31）；昨天就上完的不列', async () => {
    const v = await enter();
    await order(
      v.id,
      [
        { itemId: item['拍黄瓜']!, quantity: 1 },
        { itemId: item['宫保鸡丁']!, quantity: 1 },
      ],
      1800 + 4800,
    );
    const [late, old] = await itemsOf(v.id);
    for (const k of [late!, old!]) {
      expect((await act(k.id, 'done')).status).toBe(200);
      expect((await act(k.id, 'serve')).status).toBe(200);
    }
    await ctx.sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE kitchen_items SET business_date = business_date - 1 WHERE id IN (${late!.id}, ${old!.id})`;
      await tx`UPDATE kitchen_items SET served_at = served_at - interval '1 day', done_at = done_at - interval '1 day', created_at = created_at - interval '1 day' WHERE id = ${old!.id}`;
    });
    const recent = (await itemsOf(v.id)).map((k) => k.id);
    expect(recent).toContain(late!.id);
    expect(recent).not.toContain(old!.id);
    expect((await act(late!.id, 'undo', cook, 'served')).status).toBe(200);
  });
  await step('连点两下「撤回」只退一步；只有点单权限的岗位只能上菜与撤回上菜（在锁内判断）', async () => {
    const v = await enter();
    await order(
      v.id,
      [
        { itemId: item['柠檬茶']!, quantity: 1 },
        { itemId: item['拍黄瓜']!, quantity: 1 },
      ],
      3300,
    );
    const [a, b] = await itemsOf(v.id);
    // 没开始做就出餐：撤回回到待做；第二下带着旧状态（已出餐）被拒绝
    expect((await act(a!.id, 'done', cook, 'queued')).status).toBe(200);
    expect((await act(a!.id, 'undo', cook, 'done')).status).toBe(200);
    expect((await act(a!.id, 'undo', cook, 'done')).body.error.code).toBe('DISH_CHANGED');
    expect((await itemsOf(v.id)).find((k) => k.id === a!.id)!.status).toBe('queued');
    // 值班经理去掉「厨房出品屏」权限后只能上菜
    const before = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/permissions')).body.effective.duty_manager as string[];
    const setDuty = (list: string[]) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/permissions', { roles: { duty_manager: list } });
    expect((await setDuty(before.filter((p) => p !== 'dining.kitchen'))).status).toBe(200);
    try {
      expect((await act(b!.id, 'start', duty)).body.error.code).toBe('KITCHEN_ONLY');
      expect((await act(b!.id, 'done', cook)).status).toBe(200);
      expect((await act(b!.id, 'undo', duty)).body.error.code).toBe('KITCHEN_ONLY');
      expect((await act(b!.id, 'serve', duty, 'done')).status).toBe(200);
      expect((await act(b!.id, 'undo', duty, 'served')).status).toBe(200);
      expect((await act(b!.id, 'undo', duty, 'done')).body.error.code).toBe('KITCHEN_ONLY');
      expect((await itemsOf(v.id)).find((k) => k.id === b!.id)!.status).toBe('done');
      // 分次上了几份、还没上齐的，服务员自己也撤得回（试营业前排查，2026-12-31）：只清已上份数，不动厨房那一步；重按被拒
      await order(v.id, [{ itemId: item['拍黄瓜']!, quantity: 2 }], 3600);
      const two = (await itemsOf(v.id)).find((k) => k.quantity === 2)!;
      const partial = (servedQty: number, action: string, body: object = {}) => api(ctx.app, duty, 'POST', `/api/kitchen/items/${two.id}/${action}`, { from: 'done', servedQty, ...body });
      expect((await act(two.id, 'done', cook)).status).toBe(200);
      expect((await partial(0, 'serve', { quantity: 1 })).status).toBe(200);
      expect((await partial(1, 'undo')).status).toBe(200);
      expect((await itemsOf(v.id)).find((k) => k.id === two.id)).toMatchObject({ status: 'done', servedQty: 0 });
      expect((await partial(1, 'undo')).body.error.code).toBe('DISH_CHANGED');
      expect((await api(ctx.app, duty, 'PUT', `/api/kitchen/limits/${item['拍黄瓜']}`, { remaining: 3 })).status).toBe(403);
    } finally {
      expect((await setDuty(before)).status).toBe(200);
    }
  });
  await step('规则「出餐即算上菜」：餐厅菜出餐直接记为已上菜，水吧照旧进待取餐（#815）', async () => {
    expect((await rules({ trackServed: false })).status).toBe(200);
    try {
      const v = await enter();
      await order(
        v.id,
        [
          { itemId: item['拍黄瓜']!, quantity: 1 },
          { itemId: item['柠檬茶']!, quantity: 1 },
        ],
        1800 + 1500,
      );
      const ks = await itemsOf(v.id);
      for (const k of ks) expect((await act(k.id, 'done')).status).toBe(200);
      const after = await itemsOf(v.id);
      expect(after.find((k) => k.name === '拍黄瓜')!.status).toBe('served');
      expect(after.find((k) => k.name === '柠檬茶')!.status).toBe('done');
    } finally {
      expect((await rules({ trackServed: true })).status).toBe(200);
    }
  });
});

test('沽清与退菜', async ({ step }) => {
  await step('限量份数下单时扣减，不够整笔拒绝；退菜按原份数加回；沽清后不能点；取消沽清不限量；只有厨房的岗位能设', async () => {
    const dish = item['宫保鸡丁']!;
    expect((await limit(dish, 3, ctx.clerk)).status).toBe(200); // 店员默认也能在厨房屏上设
    expect((await limit(dish, 3, am)).status).toBe(403);
    expect((await limit(item['一次性拖鞋']!, 0)).body.error.code).toBe('DISH_NOT_KITCHEN');
    const v = await enter();
    expect((await order(v.id, [{ itemId: dish, quantity: 2 }], 9600)).status).toBe(200);
    expect(await remainingOf(dish)).toBe(1);
    const over = await order(v.id, [{ itemId: dish, quantity: 2 }], 9600);
    expect(over.body.error.code).toBe('DISH_SOLD_OUT');
    expect(over.body.error.message).toContain('只剩 1 份');
    // 退菜（作废这条明细）：出品单已退，份数加回
    const line = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.id}`)).body.lines.find((l: { itemId: number; status: string }) => l.itemId === dish && l.status === 'active');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${line.id}/void`, { reason: '客人不要了' })).status).toBe(200);
    expect(await remainingOf(dish)).toBe(3);
    const cancelled = ((await board()).items as KItem[]).find((k) => k.visitId === v.id && k.name === '宫保鸡丁');
    expect(cancelled!.status).toBe('cancelled');
    // 8.3.46（后厨接口清单第 11 项）：带退菜时间
    expect(Math.abs(Date.parse(cancelled!.cancelledAt!) - Date.now())).toBeLessThan(60_000);
    // 沽清：0 份不能点；取消沽清后不限量
    expect((await limit(dish, 0)).status).toBe(200);
    expect((await order(v.id, [{ itemId: dish, quantity: 1 }], 4800)).body.error.message).toContain('已沽清');
    expect((await limit(dish, null)).status).toBe(200);
    expect(await remainingOf(dish)).toBeNull();
    expect((await order(v.id, [{ itemId: dish, quantity: 5 }], 24000)).status).toBe(200);
  });
  await step('最后一份两台同时点：只有一台成功', async () => {
    const dish = item['拍黄瓜']!;
    expect((await limit(dish, 1)).status).toBe(200);
    const [a, b] = [await enter(), await enter()];
    const results = await Promise.all([order(a.id, [{ itemId: dish, quantity: 1 }], 1800), order(b.id, [{ itemId: dish, quantity: 1 }], 1800, duty)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await remainingOf(dish)).toBe(0);
    expect((await limit(dish, null)).status).toBe(200);
  });
});

test('结账与补录', async ({ step }) => {
  await step('结账核对列出还没上的菜（只提醒）；结账后厨房屏标出客人已离店', async () => {
    const v = await enter();
    await order(v.id, [{ itemId: item['柠檬茶']!, quantity: 1 }], 1500);
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v.id}`)).body;
    expect(preview.dishes).toEqual([{ tagCode: v.code, name: '柠檬茶', quantity: 1, status: 'queued' }]);
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [v.id],
      expectedTotal: preview.totalAmount,
      payments: [{ method: 'cash', amount: preview.totalAmount }],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect((await itemsOf(v.id))[0]).toMatchObject({ status: 'queued', visitClosed: true });
    // 下单的回复按来访取：客人在下单与回复之间结账离店，已生效的点单不会被说成「没有在店客人」（Codex 审查 PR #18）
    expect(await diningGuestOf(ctx.sql, v.id)).toMatchObject({ visitId: v.id, tagCode: v.code, pending: [expect.objectContaining({ name: '柠檬茶', status: 'queued' })] });
    await expect(diningGuest(ctx.sql, v.code)).rejects.toMatchObject({ status: 404 });
  });
  await step('按纸质单补录的菜早已上过：出品单直接记为已上菜，不扣沽清', async () => {
    const dish = item['柠檬茶']!;
    expect((await limit(dish, 5)).status).toBe(200);
    // 纸质单：2 小时前接待、半小时前点了两杯柠檬茶
    tagNo += 1;
    const code = `K${String(tagNo).padStart(3, '0')}`;
    const inAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const checkin = await api(ctx.app, duty, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male' }], backfill: { slipNo: 'P-0901', at: inAt } });
    expect(checkin.status, JSON.stringify(checkin.body)).toBe(201);
    const v = { id: checkin.body.visits[0].id as number };
    const at = new Date(Date.now() - 30 * 60_000).toISOString();
    const r = await api(ctx.app, duty, 'POST', `/api/frontdesk/visits/${v.id}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: dish, quantity: 2 }],
      expectedTotal: 3000,
      backfill: { slipNo: 'P-0901', at },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [k] = await ctx.sql<{ status: string; limitTaken: boolean }[]>`SELECT status, limit_taken FROM kitchen_items WHERE visit_id = ${v.id}`;
    expect(k).toEqual({ status: 'served', limitTaken: false });
    expect(await remainingOf(dish)).toBe(5);
    expect((await limit(dish, null)).status).toBe(200);
    const checks = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string }[];
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });
  await step('8.2.33 收银台补单（noKitchen）：菜只记账、不出厨房单（直接已上菜，不扣沽清）；不带时照旧进厨房', async () => {
    const dish = item['柠檬茶']!;
    expect((await limit(dish, 5)).status).toBe(200);
    const v = await enter();
    const key = randomUUID();
    const body = { clientKey: key, lines: [{ itemId: dish, quantity: 2 }], expectedTotal: 3000, noKitchen: true };
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/charges`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [k] = await ctx.sql<{ status: string; limitTaken: boolean }[]>`SELECT status, limit_taken FROM kitchen_items WHERE visit_id = ${v.id}`;
    expect(k).toEqual({ status: 'served', limitTaken: false });
    expect(await remainingOf(dish)).toBe(5);
    // 厨房屏上没有待做的
    expect((await itemsOf(v.id)).filter((i) => i.status === 'queued')).toEqual([]);
    // 账照样记上
    const bill = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v.id}`)).body as { lines: { name: string; amount: number; status: string }[] };
    expect(bill.lines.filter((l) => l.status === 'active').map((l) => [l.name, l.amount])).toEqual([['柠檬茶', 3000]]);
    // 同一个操作编号去掉 noKitchen 重提：摘要不同，拒绝（不会被当成另一笔进厨房）
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/charges`, { ...body, noKitchen: undefined });
    expect(again.status).toBe(409);
    // 不带 noKitchen：照旧排进厨房、扣沽清
    const w = await enter();
    const plain = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${w.id}/charges`, { clientKey: randomUUID(), lines: [{ itemId: dish, quantity: 1 }], expectedTotal: 1500 });
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    const [q] = await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE visit_id = ${w.id}`;
    expect(q!.status).toBe('queued');
    expect(await remainingOf(dish)).toBe(4);
    // noKitchen 只认 true
    const bad = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${w.id}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: dish, quantity: 1 }],
      expectedTotal: 1500,
      noKitchen: false,
    });
    expect(bad.status).toBe(400);
    // 别的入口不认 noKitchen：点单页下单带了照样拒绝，什么都不建（Codex 安全审查 d26bceb 的 P2）
    const u = await enter();
    const viaOrder = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: u.id,
      lines: [{ itemId: dish, quantity: 1 }],
      expectedTotal: 1500,
      noKitchen: true,
    });
    expect(viaOrder.status, JSON.stringify(viaOrder.body)).toBe(400);
    expect(await ctx.sql`SELECT id FROM kitchen_items WHERE visit_id = ${u.id}`).toHaveLength(0);
    expect(await remainingOf(dish)).toBe(4);
    expect((await limit(dish, null)).status).toBe(200);
  });
});

describe('下单时一起标等叫、加急、打包（8.3.46 点3、吧8）', () => {
  it('手牌下单带标记：出品单上就有，不用补标；标 false 的与不带一样（摘要不变）；不进厨房的拒绝；补单的不记等叫', async () => {
    const v = await enter();
    const key = randomUUID();
    const body = (cucumber: Record<string, unknown>) => ({
      clientKey: key,
      visitId: v.id,
      lines: [
        { itemId: item['宫保鸡丁'], quantity: 1, hold: true, urgent: true },
        { itemId: item['拍黄瓜'], quantity: 1, ...cucumber },
      ],
      expectedTotal: 4800 + 1800,
    });
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', body({ takeaway: true, hold: false }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const flagsOf = async (visitId: number) =>
      (
        await ctx.sql<{ name: string; hold: boolean; urgent: boolean; takeaway: boolean; status: string }[]>`
          SELECT bl.name, k.hold, k.urgent, k.takeaway, k.status FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id WHERE k.visit_id = ${visitId} ORDER BY k.id`
      ).map((k) => [k.name, k.hold, k.urgent, k.takeaway, k.status]);
    expect(await flagsOf(v.id)).toEqual([
      ['宫保鸡丁', true, true, false, 'queued'],
      ['拍黄瓜', false, false, true, 'queued'],
    ]);
    // 等叫的厨房不能开始做
    const held = (await itemsOf(v.id)).find((k) => k.name === '宫保鸡丁')!;
    expect((await act(held.id, 'start')).body.error.code).toBe('DISH_HELD');
    // 标 false 的当没带：同一个编号去掉 hold: false 重提，照原样返回、不多下一单
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', body({ takeaway: true }));
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await flagsOf(v.id)).toHaveLength(2);
    // 不进厨房的项目不能标
    const slipper = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: item['一次性拖鞋'], quantity: 1, urgent: true }],
      expectedTotal: 500,
    });
    expect(slipper.body.error.code).toBe('DISH_FLAG_NOT_ALLOWED');
    // 收银台补单（noKitchen）：菜一建就是已上菜，等叫不记（打包照记）
    const w = await enter();
    const back = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${w.id}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: item['宫保鸡丁'], quantity: 1, hold: true, takeaway: true }],
      expectedTotal: 4800,
      noKitchen: true,
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await flagsOf(w.id)).toEqual([['宫保鸡丁', false, false, true, 'served']]);
  });
});

describe('自检', () => {
  it('点单、退菜、补录、结账之后：出品单与餐饮明细一致', async () => {
    const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; detail: string }[];
    const k = fd.find((c) => c.key === 'kitchen_items')!;
    expect(k.ok, k.detail).toBe(true);
    expect(k.detail).toMatch(/出品单 \d+ 道/);
    for (const c of fd) expect(c.ok, `${c.key}：${c.detail}`).toBe(true);
  });
});

// 菜品 SKU 表第 3 批 3b（docs/DISH_SKU_MATRIX.md 第 3 节「表里这几列在编辑框里是同样的几格」）：菜品管理的编辑框照表的几列写。
//   · 分类：出品口跟着档口1 所属的那一处；档口1 没换的照这道菜原来的出品口（SM13）；名单里没有的新分类加进这一处的名单；果吧不分类；
//   · 价目分类编辑框不显示：新菜按出品口给（餐饮 / 水吧 / 果吧）；
//   · 出餐位置：写进每道菜自己的出餐位置（与上传菜品表同一份）；只存和默认不一样的，别的菜导出的表不变；
//     停用的位置上原来能点的照原样留着；一个都不勾的拒绝；
//   · 菜品表（看板）带出每道菜那一行的出餐时间、出餐位置，档口带属于哪一处，分区带是不是自助。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin } from '../src/shared/dining';
import type { DishesBoard, DishRow } from '../src/shared/dishes';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { loadDiningOutlets } from '../src/server/modules/dining-v8139';
import { loadDishLocations } from '../src/server/modules/dish-locations';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
const station: Record<string, number> = {};

const board = async () => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
const dishOf = async (name: string) => (await board()).dishes.find((d) => d.name === name)!;
const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones;
const zoneId = async (name: string) => (await zones()).find((z) => z.name === name)!.id;
const groupsOf = async (outlet: 'restaurant' | 'water') => (await loadDiningOutlets(ctx.sql)).find((o) => o.key === outlet)!.groups;

/** 编辑框新建（交分类，不交出品口） */
const create = (name: string, at: string, body: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, stationId: station[at], prices: { standard: 2000 }, ...body });
/** 编辑框保存（照编辑框交的那几格） */
const edit = (d: DishRow, patch: Record<string, unknown>) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${d.id}`, {
    clientKey: randomUUID(),
    rev: d.rev,
    name: d.name,
    category: d.category,
    group: d.group,
    stationId: d.stationId,
    imageId: d.imageId,
    methods: d.methods,
    addons: [],
    combo: [],
    ...patch,
  });

/** 导出的表：每道菜一行 { 列名: 值 } */
async function exportedRows() {
  const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx', headers: { cookie: ctx.owner } });
  expect(r.statusCode, r.body).toBe(200);
  const ws = readXlsx(r.rawPayload).sheets.find((s) => s.name === 'SKU餐段矩阵')!;
  const line = (n: number) => {
    const row = ws.rows.get(n)!;
    return Array.from({ length: Math.max(...row.keys()) + 1 }, (_, c) => (row.get(c)?.value ?? '').trim());
  };
  const header = line(2);
  return new Map([...ws.rows.keys()].filter((n) => n > 2).map((n) => [line(n)[1]!, Object.fromEntries(header.map((h, i) => [h, line(n)[i] ?? '']))]));
}

const lastSaved = async (id: number) => {
  const [row] = await ctx.sql<{ detail: { changes: { label: string; before: string; after: string }[] } }[]>`
    SELECT detail FROM audit_logs WHERE action = 'dish_saved' AND target_id = ${String(id)} ORDER BY id DESC LIMIT 1`;
  return row?.detail.changes ?? [];
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  for (const name of ['热菜档', '水吧台', '果吧台']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const name of ['2楼零点', '餐厅包房', '其他包房']) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '3楼自助餐厅', buffet: true })).status).toBe(200);
  // 原来就有的菜（照旧交出品口与小类）
  for (const [name, slot, at] of [
    ['回锅肉', 'restaurant:餐饮', '热菜档'],
    ['柠檬茶', 'water:手作饮料', '水吧台'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot, stationId: station[at], prices: { standard: 1800 } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
  await syncProductLibrary(ctx.sql);
});
afterAll(async () => ctx?.close());

describe('菜品表带出表里那一行', () => {
  it('档口带属于哪一处，分区带是不是自助，每道菜带出餐时间与出餐位置（「其他包房」单列）', async () => {
    const b = await board();
    expect(b.stations.find((s) => s.id === station['热菜档'])!.outlet).toBe('restaurant');
    expect(b.stations.find((s) => s.id === station['水吧台'])!.outlet).toBe('water');
    expect(b.stations.find((s) => s.id === station['果吧台'])!.outlet).toBe('fruit');
    expect(b.zones?.find((z) => z.name === '3楼自助餐厅')!.buffet).toBe(true);
    expect(b.zones?.find((z) => z.name === '2楼零点')!.buffet).toBe(false);
    const pork = b.dishes.find((d) => d.name === '回锅肉')!;
    expect(pork.sheet!.meals).toEqual(['breakfast', 'lunch', 'dinner', 'supper']);
    // 没换算的门店照原来的规则：餐厅的菜每个位置都能点（「其他包房」不算分区那一列）
    const named = async (ids: number[]) => (await zones()).filter((z) => ids.includes(z.id)).map((z) => z.name);
    const shown = (await zones()).filter((z) => z.active && z.name !== '其他包房').map((z) => z.name);
    expect((await named(pork.sheet!.zones)).sort()).toEqual(shown.sort());
    expect(shown).toEqual(expect.arrayContaining(['2楼零点', '3楼自助餐厅', '餐厅包房']));
    expect(pork.sheet!.rooms).toBe(true);
    // 水吧的菜：自助位置不免费，默认不勾
    const tea = b.dishes.find((d) => d.name === '柠檬茶')!;
    expect(await named(tea.sheet!.zones)).not.toContain('3楼自助餐厅');
  });
});

test('编辑框的分类：出品口跟着档口1', async ({ step }) => {
  await step('餐厅档口 + 新分类：归到餐厅，新分类接在餐厅名单最后；价目分类按出品口给', async () => {
    expect(await groupsOf('restaurant')).not.toContain('凉菜');
    const r = await create('拍黄瓜', '热菜档', { group: '凉菜' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const d = await dishOf('拍黄瓜');
    expect([d.outlet, d.group, d.category]).toEqual(['restaurant', '凉菜', '餐饮']);
    const groups = await groupsOf('restaurant');
    expect(groups.at(-1)).toBe('凉菜');
    // 同一个分类再建一道：名单不重复加
    expect((await create('凉拌木耳', '热菜档', { group: '凉菜' })).status).toBe(201);
    expect((await groupsOf('restaurant')).filter((g) => g === '凉菜')).toHaveLength(1);
  });
  await step('水吧档口归到水吧、果吧档口不分类', async () => {
    expect((await create('鲜榨橙汁', '水吧台', { group: '鲜榨' })).status).toBe(201);
    const juice = await dishOf('鲜榨橙汁');
    expect([juice.outlet, juice.group, juice.category]).toEqual(['water', '鲜榨', '水吧']);
    expect(await groupsOf('water')).toContain('鲜榨');
    expect((await create('果盘', '果吧台', { group: '随便写的' })).status).toBe(201);
    const fruit = await dishOf('果盘');
    expect([fruit.outlet, fruit.group, fruit.category]).toEqual(['fruit', '', '果吧']);
  });
  await step('分类没填、带空格冒号、分类和出品口一起交：拒绝', async () => {
    expect(code(await create('空分类', '热菜档', { group: '  ' }))).toBe('DISH_GROUP_REQUIRED');
    expect(code(await create('坏分类', '热菜档', { group: '凉:菜' }))).toBe('DISH_GROUP_INVALID');
    expect(code(await create('两样都交', '热菜档', { group: '凉菜', slot: 'restaurant:餐饮' }))).toBe('DISH_SLOT_TWICE');
    expect(code(await create('都没交', '热菜档'))).toBe('DISH_GROUP_REQUIRED');
    expect((await board()).dishes.map((d) => d.name)).not.toContain('都没交');
  });
  await step('换档口1 到水吧台：这道菜挪到水吧；档口1 没换的照原来的出品口（档口后来改了那一处也不挪）', async () => {
    const d = await dishOf('凉拌木耳');
    const r = await edit(d, { stationId: station['水吧台'], group: '小食' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const moved = await dishOf('凉拌木耳');
    expect([moved.outlet, moved.group]).toEqual(['water', '小食']);
    // 旧库里档口与菜不在同一处（合成）：档口1 没换，编辑分类照这道菜原来的出品口
    await ctx.sql`UPDATE kitchen_stations SET outlet = 'water' WHERE id = ${station['热菜档']!}`;
    try {
      const pork = await dishOf('回锅肉');
      expect((await edit(pork, { group: '热菜' })).status).toBe(200);
      const after = await dishOf('回锅肉');
      expect([after.outlet, after.group]).toEqual(['restaurant', '热菜']);
    } finally {
      await ctx.sql`UPDATE kitchen_stations SET outlet = 'restaurant' WHERE id = ${station['热菜档']!}`;
    }
  });
});

test('编辑框的出餐位置', async ({ step }) => {
  await step('第一次保存出餐位置：别的菜照默认、导出的表不变；这道菜照勾的写，改了什么记清', async () => {
    expect((await loadDishLocations(ctx.sql)).size).toBe(0);
    const before = await exportedRows();
    const tea = await dishOf('柠檬茶');
    const r = await edit(tea, { locations: { zones: [await zoneId('2楼零点')], rooms: false } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await loadDishLocations(ctx.sql)).get(tea.id)).toEqual({ zones: [await zoneId('2楼零点')], rooms: false });
    const after = await exportedRows();
    for (const [name, row] of before) if (name !== '柠檬茶') expect(after.get(name), name).toEqual(row);
    const teaRow = after.get('柠檬茶')!;
    expect([teaRow['2楼零点'], teaRow['餐厅包房'], teaRow['3楼自助餐厅'], teaRow['其他包房']]).toEqual(['√', '', '', '']);
    const sheet = (await dishOf('柠檬茶')).sheet!;
    expect(sheet).toMatchObject({ zones: [await zoneId('2楼零点')], rooms: false });
    const change = (await lastSaved(tea.id)).find((c) => c.label === '出餐位置')!;
    expect(change.after).toBe('2楼零点');
    expect(change.before).toContain('餐厅包房');
    expect(change.before).toContain('其他包房');
  });
  await step('新建时勾的出餐位置照写；勾的和原来一样不算改', async () => {
    const zoneIds = [await zoneId('3楼自助餐厅'), await zoneId('餐厅包房')];
    expect((await create('自助小炒', '热菜档', { group: '凉菜', locations: { zones: zoneIds, rooms: true } })).status).toBe(201);
    const made = await dishOf('自助小炒');
    expect([...made.sheet!.zones].sort()).toEqual([...zoneIds].sort());
    expect(made.sheet!.rooms).toBe(true);
    const n = (await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'dish_saved' AND target_id = ${String(made.id)}`).length;
    expect((await edit(made, { locations: { zones: [...zoneIds].reverse(), rooms: true } })).status).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'dish_saved' AND target_id = ${String(made.id)}`).length).toBe(n);
  });
  await step('一个都不勾、勾了「其他包房」那个分区或不认识的位置、与能点的分区一起交：拒绝，什么都不改', async () => {
    const d = await dishOf('拍黄瓜');
    const kept = d.sheet;
    expect(code(await edit(d, { locations: { zones: [], rooms: false } }))).toBe('DISH_LOCATIONS_EMPTY');
    expect(code(await edit(d, { locations: { zones: [await zoneId('其他包房')], rooms: false } }))).toBe('DISH_ZONE_UNKNOWN');
    expect(code(await edit(d, { locations: { zones: [999999], rooms: true } }))).toBe('DISH_ZONE_UNKNOWN');
    expect(code(await edit(d, { locations: { zones: [await zoneId('2楼零点')], rooms: true }, zoneIds: [] }))).toBe('DISH_ZONES_TWICE');
    expect((await dishOf('拍黄瓜')).sheet).toEqual(kept);
  });
  await step('只勾「其他包房」可以（只在房间里点）', async () => {
    const d = await dishOf('拍黄瓜');
    expect((await edit(d, { locations: { zones: [], rooms: true } })).status).toBe(200);
    expect((await dishOf('拍黄瓜')).sheet).toMatchObject({ zones: [], rooms: true });
  });
  await step('停用的位置上原来能点的照原样留着；编辑框只交在用的位置', async () => {
    const d = await dishOf('自助小炒');
    const buffet = await zoneId('3楼自助餐厅');
    const room = await zoneId('餐厅包房');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${room}`, { name: '餐厅包房', active: false })).status).toBe(200);
    try {
      // 停用的不在编辑框里：只交在用的
      expect(code(await edit(await dishOf('自助小炒'), { locations: { zones: [room], rooms: true } }))).toBe('DISH_ZONE_UNKNOWN');
      const r = await edit(await dishOf('自助小炒'), { locations: { zones: [buffet, await zoneId('2楼零点')], rooms: false } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const stored = (await loadDishLocations(ctx.sql))!.get(d.id)!;
      expect([...(stored.zones ?? [])].sort()).toEqual([buffet, room, await zoneId('2楼零点')].sort());
      expect(stored.rooms).toBe(false);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${room}`, { name: '餐厅包房', active: true })).status).toBe(200);
    }
  });
});

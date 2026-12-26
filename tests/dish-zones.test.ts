// 菜品按菜限制能点的分区（店主 2026-12-11，dish-zones.ts）：
//   · 菜品编辑带「能点的分区」：存了以后菜品表上带出来；分区要是这家店的；不带的不改；
//   · 桌台点单：限了分区的菜在别的分区的桌上整笔拒绝（按菜品表的出餐位置，SM28 起）；在那几个分区照常；只刷手牌点水吧的不看分区；
//   · 删分区不再被限了分区的菜拦，顺手从菜的位置里去掉（迁移 1041 起没有「没换算的门店」那一支）；
//   · 「导出全部」带「关联消费分区」（几个用「//」隔开）与「售卖餐段」。
//   （原来的门店模板导入——《菜品和奶茶导入模板》——菜品理顺第 4c 批起去掉了：菜只从全品类价目表导入，店主 2026-12-13 需求 ①。）
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiningZonesAdmin } from '../src/shared/dining';
import { readSheet } from '../src/server/lib/sheet-read';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, openTable } from './desk-kit';
import { dishKit } from './dish-kit';

let ctx: TestContext;
let tagNo = 0;
const item: Record<string, number> = {};
const table: Record<string, number> = {};
const station: Record<string, number> = {};

const message = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones;
const zoneId = async (name: string) => (await zones()).find((z) => z.name === name)!.id;
const { board, dishOf, updateDish } = dishKit(() => ctx);
const open = (tableId: number) => openTable(ctx, tableId);
const tableOrder = (sessionId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
const enter = async () => (await checkinTag(ctx, seqTag('M', ++tagNo))).id;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  for (const name of ['中厨', '水吧', '果吧档']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, price, slot, at] of [
    ['小炒肉', 5800, 'restaurant:餐饮', '中厨'],
    ['杨枝甘露', 3800, 'water:手作饮料', '水吧'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot, stationId: station[at], prices: { standard: price } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    item[name] = r.body.dish.id;
  }
  for (const [name, area] of [
    ['D1', '大厅'],
    ['B1', '包房'],
    ['B2', '包房'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '露台' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 10, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx?.close());

describe('菜品编辑：能点的分区', () => {
  it('选了分区存下来、菜品表上带出来；分区要是这家店的；不带的不改；空数组去掉限制', async () => {
    const boardNow = await board();
    expect(boardNow.zones!.map((z) => z.name)).toEqual(expect.arrayContaining(['大厅', '包房', '露台']));
    expect((await dishOf('杨枝甘露')).zoneIds).toEqual([]);

    const bad = await updateDish(await dishOf('杨枝甘露'), { zoneIds: [999_999] });
    expect(bad.status).toBe(422);
    expect(code(bad)).toBe('DISH_ZONE_UNKNOWN');

    const ok = await updateDish(await dishOf('杨枝甘露'), { zoneIds: [await zoneId('包房')] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await dishOf('杨枝甘露')).zoneIds).toEqual([await zoneId('包房')]);
    const [audit] = await ctx.sql<{ detail: { summary?: string; changes?: unknown } }[]>`
      SELECT detail FROM audit_logs WHERE target_type = 'item' AND target_id = ${item['杨枝甘露']!} ORDER BY id DESC LIMIT 1`;
    expect(JSON.stringify(audit!.detail)).toContain('能点的分区');

    // 不带 zoneIds 的保存（旧页面）不动限制
    const keep = await updateDish(await dishOf('杨枝甘露'), { name: '杨枝甘露' });
    expect(keep.status, JSON.stringify(keep.body)).toBe(200);
    expect((await dishOf('杨枝甘露')).zoneIds).toEqual([await zoneId('包房')]);
  });
});

describe('桌台点单按菜限定的分区核对', () => {
  it('别的分区的桌整笔拒绝、写明哪道菜在哪不能点；限定的分区照常；只刷手牌点水吧的不看分区', async () => {
    const hall = await open(table.D1!);
    const no = await tableOrder(
      hall,
      [
        { itemId: item['小炒肉']!, quantity: 1 },
        { itemId: item['杨枝甘露']!, quantity: 1 },
      ],
      9600,
    );
    expect(no.status).toBe(422);
    expect(code(no)).toBe('DISH_NOT_IN_ZONE');
    expect(message(no)).toBe('「杨枝甘露」在「大厅」不能点（菜品表里这个出餐位置没勾），请换一道菜');
    const fine = await tableOrder(hall, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800);
    expect(fine.status, JSON.stringify(fine.body)).toBe(200);

    const room = await open(table.B1!);
    const ok = await tableOrder(room, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    const visitId = await enter();
    const wrist = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId: item['杨枝甘露']!, quantity: 1 }], expectedTotal: 3800 });
    expect(wrist.status, JSON.stringify(wrist.body)).toBe(200);
  });
});

describe('删分区', () => {
  it('不再被限了分区的菜拦：删了顺手从菜的位置里去掉；空数组去掉限制', async () => {
    const terrace = await zoneId('露台');
    expect((await updateDish(await dishOf('小炒肉'), { zoneIds: [terrace, await zoneId('大厅')] })).status).toBe(200);
    const yes = await api(ctx.app, ctx.owner, 'POST', `/api/admin/dining/zones/${terrace}/delete`, {});
    expect(yes.status, JSON.stringify(yes.body)).toBe(200);
    expect((await dishOf('小炒肉')).zoneIds).toEqual([await zoneId('大厅')]);
    expect((await updateDish(await dishOf('小炒肉'), { zoneIds: [] })).status).toBe(200);
    expect((await dishOf('小炒肉')).zoneIds).toEqual([]);
  });
});

describe('导出全部', () => {
  // 菜品理顺第 4c 批（店主 2026-12-13 需求 ①）：菜品管理不再导入（菜只从全品类价目表导入），导出照旧带「关联消费分区」「售卖餐段」
  it('「关联消费分区」几个用 // 隔开、「售卖餐段」写成中文；第二家店的用例接着用这道菜', async () => {
    const [hall, box] = [await zoneId('大厅'), await zoneId('包房')];
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '鸳鸯奶茶',
      category: '餐饮',
      slot: 'water:手作饮料',
      stationId: station['水吧'],
      prices: { standard: 2800 },
      zoneIds: [hall, box],
      salePeriods: ['breakfast', 'lunch', 'dinner'],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/export.xlsx', headers: { cookie: ctx.owner } });
    const sheet = readSheet({ xlsxBase64: res.rawPayload.toString('base64') });
    const nameCol = sheet.header.indexOf('名称');
    const milk = sheet.rows.find((row) => row.cells[nameCol] === '鸳鸯奶茶')!;
    expect(milk.cells[sheet.header.indexOf('关联消费分区')]).toBe('大厅//包房');
    expect(milk.cells[sheet.header.indexOf('售卖餐段')]).toBe('早餐、午餐、晚餐');
    // 第二家店那一条按「本店只限包房」核对
    expect((await updateDish(await dishOf('鸳鸯奶茶'), { zoneIds: [box] })).status).toBe(200);
  });
});

describe('第二家店', () => {
  it('分区限制按店各存一份：第二家店看不到本店的限制，设了也不影响本店', async () => {
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '分区测试有限公司', taxNo: '91440300MA5XXXXXX2' });
    expect(entity.status, JSON.stringify(entity.body)).toBe(201);
    const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'ZT', name: '分区测试店', entityId: entity.body.id });
    expect(store.status, JSON.stringify(store.body)).toBe(201);
    const hqZones = (await dishOf('鸳鸯奶茶')).zoneIds;
    expect(hqZones).toEqual([await zoneId('包房')]);

    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store.body.id })).status).toBe(200);
    try {
      expect((await dishOf('鸳鸯奶茶')).zoneIds).toEqual([]);
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '大堂' })).status).toBe(200);
      const lobby = await zoneId('大堂');
      // 本店的分区编号在这家店不认
      expect(code(await updateDish(await dishOf('鸳鸯奶茶'), { zoneIds: [hqZones![0]] }))).toBe('DISH_ZONE_UNKNOWN');
      expect((await updateDish(await dishOf('鸳鸯奶茶'), { zoneIds: [lobby] })).status).toBe(200);
      expect((await dishOf('鸳鸯奶茶')).zoneIds).toEqual([lobby]);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
    }
    expect((await dishOf('鸳鸯奶茶')).zoneIds).toEqual(hqZones);
  });
});

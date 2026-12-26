// 菜品 SKU 表第 2 批 2b（店主 2026-12-14 SM1、SM13、SM28，docs/DISH_SKU_MATRIX.md 第 4 节）：出品档口属于哪一处。
//   · 新建档口没选的照名字算（带「水吧」「果吧」的算那一处，别的算餐厅），选了的照选的；后台档口列表带出来；
//   · 改成别的一处：主档口是它、还在原来那一处的菜不让改（菜跟着主档口走），先在菜品表里换档口或分类；
//   · 升级时按挂着的菜写上还空着的档口那一段 2026-12-21 随迁移 1041 删掉（店主「现在就删旧表」）；
//   · 上传菜品表：新写的档口2、档口3 不在档口1 那一处的报错（SM13），原来就挂着的照旧（原样导出再传回不变）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiningAdmin } from '../src/shared/dining';
import type { DishSheetPreview } from '../src/shared/dish-sheet';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
const station: Record<string, number> = {};

const admin = async () => (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
const stationOf = async (name: string) => (await admin()).stations.find((s) => s.name === name)!;
const save = (name: string, body: Record<string, unknown>) => api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station[name]}`, { name, ...body });

async function addStation(name: string, outlet?: string) {
  const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name, ...(outlet ? { outlet } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  station[name] = r.body.stations.find((s) => s.name === name)!.id;
}

async function addDish(name: string, slot: string, at: string, extra: Record<string, unknown> = {}) {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot, stationId: station[at], prices: { standard: 1800 }, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
}

/** 导出的表：表头与每行 { 列名: 值 } */
async function exported() {
  const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx', headers: { cookie: ctx.owner } });
  expect(r.statusCode, r.body).toBe(200);
  const ws = readXlsx(r.rawPayload).sheets.find((s) => s.name === 'SKU餐段矩阵')!;
  const line = (n: number) => {
    const row = ws.rows.get(n)!;
    return Array.from({ length: Math.max(...row.keys()) + 1 }, (_, c) => (row.get(c)?.value ?? '').trim());
  };
  const header = line(2);
  const rows = [...ws.rows.keys()].filter((n) => n > 2).map((n) => Object.fromEntries(header.map((h, i) => [h, line(n)[i] ?? ''])));
  return { header, rows };
}

function sheetFile(header: string[], rows: Record<string, string>[]) {
  const buf = buildWorkbook([
    { name: 'SKU餐段矩阵', widths: header.map(() => 10), rows: [{ cells: header.map(() => null) }, { cells: header }, ...rows.map((r) => ({ cells: header.map((h) => r[h] ?? null) }))] },
  ]);
  return { fileName: '菜品SKU表.xlsx', xlsxBase64: buf.toString('base64') };
}
const preview = (file: object) => api<DishSheetPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/preview', file);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
  await addStation('热菜档');
  await addStation('水吧台');
  await addStation('果吧台');
  await addStation('吧台调饮', 'water');
  await addDish('回锅肉', 'restaurant:餐饮', '热菜档');
  await addDish('柠檬茶', 'water:手作饮料', '水吧台');
  const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
  await syncProductLibrary(ctx.sql);
});
afterAll(async () => ctx?.close());

describe('出品档口属于哪一处（SM1）', () => {
  it('新建：没选的照名字算，选了的照选的；后台列表带出来，审计写清', async () => {
    expect((await stationOf('热菜档')).outlet).toBe('restaurant');
    expect((await stationOf('水吧台')).outlet).toBe('water');
    expect((await stationOf('果吧台')).outlet).toBe('fruit');
    expect((await stationOf('吧台调饮')).outlet).toBe('water');
    const [stored] = await ctx.sql<{ outlet: string }[]>`SELECT outlet FROM kitchen_stations WHERE id = ${station['吧台调饮']!}`;
    expect(stored!.outlet).toBe('water');
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'kitchen_station_saved' AND target_id = ${station['吧台调饮']!} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toBe('新建出品档口「吧台调饮」（水吧）');
    const bad = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '烧腊档', outlet: 'bar' });
    expect(bad.status).toBe(400);
  });

  it('改成别的一处：还挂着原来那一处的菜不让改（菜跟着主档口走）；没有菜的、改成和菜一样的照常', async () => {
    const busy = await save('热菜档', { outlet: 'water' });
    expect(busy.status).toBe(422);
    expect(code(busy)).toBe('STATION_OUTLET_IN_USE');
    expect((busy.body as unknown as { error: { message: string } }).error.message).toContain('「回锅肉」');
    expect((await stationOf('热菜档')).outlet).toBe('restaurant');
    // 下架的菜也算（以后上架还是挂在这里）
    const pork = await ctx.sql<{ id: number }[]>`SELECT id FROM service_items WHERE name = '回锅肉'`;
    await ctx.sql`UPDATE service_items SET active = false WHERE id = ${pork[0]!.id}`;
    expect(code(await save('热菜档', { outlet: 'fruit' }))).toBe('STATION_OUTLET_IN_USE');
    await ctx.sql`UPDATE service_items SET active = true WHERE id = ${pork[0]!.id}`;
    // 改成和菜一样的（没变）照常存；没有菜的档口能改，审计写「属于 果吧 → 水吧」
    expect((await save('热菜档', { outlet: 'restaurant', sortOrder: 3 })).status).toBe(200);
    const ok = await save('果吧台', { outlet: 'water' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.stations.find((s) => s.id === station['果吧台'])!.outlet).toBe('water');
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'kitchen_station_saved' AND target_id = ${station['果吧台']!} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toContain('属于 果吧 → 水吧');
    // 不带 outlet 的（老页面）不改
    expect((await save('果吧台', { sortOrder: 5 })).status).toBe(200);
    expect((await stationOf('果吧台')).outlet).toBe('water');
    expect((await save('果吧台', { outlet: 'fruit' })).status).toBe(200);
  });
});

describe('上传菜品表：几个档口要在同一处（SM13）', () => {
  it('新写的档口2 在别的一处报错；原来就挂着的照旧，原样导出再传回没有问题', async () => {
    // 升级前就挂着别处的同时出单档口（SM13 以前菜品管理里能加；这里直接写进去造出这个样子）
    const [pork] = await ctx.sql<{ id: number }[]>`SELECT id FROM service_items WHERE name = '回锅肉'`;
    await ctx.sql`INSERT INTO dish_print_stations (item_id, station_id, task, updated_by) VALUES (${pork!.id}, ${station['水吧台']!}, '', ${ctx.ownerId})`;
    const { header, rows } = await exported();
    const same = await preview(sheetFile(header, rows));
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    expect(same.body.issues).toEqual([]);
    // 档口按多数推算以后挂在别处档口上的少数几道（混合档的餐厅菜、平票档的餐厅菜和果吧的菜）原样传回不挪出品口
    expect(same.body.changes.filter((c) => ['混合三', '平票菜', '平票果'].includes(c.name))).toEqual([]);
    // 柠檬茶（水吧）新写一个餐厅的档口2：报错
    const tea = rows.find((r) => r['菜品名称'] === '柠檬茶')!;
    const bad = await preview(
      sheetFile(
        header,
        rows.map((r) => (r === tea ? { ...r, 档口2: '热菜档' } : r)),
      ),
    );
    expect(bad.status, JSON.stringify(bad.body)).toBe(200);
    expect(bad.body.issues.some((i) => i.name === '柠檬茶' && i.message === '档口「热菜档」属于餐厅，和档口1「水吧台」（水吧）不在同一处')).toBe(true);
    // 同一处的档口照常
    const fine = await preview(
      sheetFile(
        header,
        rows.map((r) => (r === tea ? { ...r, 档口2: '吧台调饮' } : r)),
      ),
    );
    expect(fine.body.issues).toEqual([]);
  });
});

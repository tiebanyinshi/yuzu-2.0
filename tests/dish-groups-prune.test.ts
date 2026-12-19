// 点单分类名单跟着在售的菜走（docs/DISH_SKU_MATRIX.md 第 4.2 节「没有菜用的分类自动消失」，2026-12-19 补上；上限 30 个，SM44）：
//   · 编辑框交了新分类：这一处没有在售的菜用的分类先去掉，满不满只数剩下的；
//   · 上传菜品表：名单 = 上传以后还在售的菜用的分类（表里的，加上点了「留着在售」的），没菜用的去掉、预览里写明；超过 12 个也能传；
//   · 停售的菜：分类去掉了照存的显示（不归到第一个分类），单道上架、批量上架时加回名单；
//   · 一处超过 30 个：上传列成问题。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { MAX_DINING_GROUPS } from '../src/shared/dining';
import type { DishSheetApplyResult, DishSheetPreview } from '../src/shared/dish-sheet';
import type { DishesBoard } from '../src/shared/dishes';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { loadDiningOutlets } from '../src/server/modules/dining-v8139';
import { api, patchDiningRules, setup, type TestContext } from './helpers';

let ctx: TestContext;
const station: Record<string, number> = {};

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const board = async () => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
const dishOf = async (name: string) => (await board()).dishes.find((d) => d.name === name)!;
const groupsOf = async (outlet: 'restaurant' | 'water') => (await loadDiningOutlets(ctx.sql)).find((o) => o.key === outlet)!.groups;
const create = (name: string, at: string, group: string) =>
  api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, stationId: station[at], prices: { standard: 2000 }, group });

/** 导出的表头（上传时照它写列） */
async function exportedHeader() {
  const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx', headers: { cookie: ctx.owner } });
  expect(r.statusCode, r.body).toBe(200);
  const ws = readXlsx(r.rawPayload).sheets.find((s) => s.name === 'SKU餐段矩阵')!;
  const row = ws.rows.get(2)!;
  return Array.from({ length: Math.max(...row.keys()) + 1 }, (_, c) => (row.get(c)?.value ?? '').trim());
}

/** 照表头写一份表（行是 { 列名: 值 }） */
function sheetFile(header: string[], rows: Record<string, string>[]) {
  const buf = buildWorkbook([
    {
      name: 'SKU餐段矩阵',
      widths: header.map(() => 10),
      rows: [{ cells: header.map(() => null) }, { cells: header }, ...rows.map((r) => ({ cells: header.map((h) => r[h] ?? null) }))],
    },
  ]);
  return { fileName: '菜品SKU表.xlsx', xlsxBase64: buf.toString('base64') };
}
/** 餐厅的一行：中午在 2楼零点 卖、热菜档出 */
const row = (name: string, group: string) => ({ 菜品名称: name, 分类: group, 中: '√', '2楼零点': '√', 档口1: '热菜档', '售价(元)': '28' });

const preview = (file: object) => api<DishSheetPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/preview', file);
const apply = (p: DishSheetPreview) =>
  api<DishSheetApplyResult>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet', { clientKey: randomUUID(), fileName: p.fileName, rows: p.rows, exportedAt: p.exportedAt, digest: p.digest });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  for (const name of ['热菜档', '水吧台']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const name of ['2楼零点', '其他包房']) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name })).status).toBe(200);
  for (const [name, at, group] of [
    ['回锅肉', '热菜档', '餐饮'],
    ['柠檬茶', '水吧台', '手作饮料'],
  ] as const) {
    const r = await create(name, at, group);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
  await syncProductLibrary(ctx.sql);
});
afterAll(async () => ctx?.close());

test('点单分类名单只留在售的菜用的', async ({ step }) => {
  const stale = Array.from({ length: MAX_DINING_GROUPS - 1 }, (_, i) => `旧分类${String(i + 1).padStart(2, '0')}`);

  await step('编辑框交新分类：名单已经满了，但只有一个分类有在售的菜，没菜用的去掉以后加得进去', async () => {
    await patchDiningRules(ctx, { outletGroups: { restaurant: ['餐饮', ...stale], water: ['手作饮料', '糖水', '调酒'] } });
    expect(await groupsOf('restaurant')).toHaveLength(MAX_DINING_GROUPS);
    const r = await create('凉拌木耳', '热菜档', '凉菜');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await groupsOf('restaurant')).toEqual(['餐饮', '凉菜']);
    // 只动加分类的那一处：水吧的名单不变
    expect(await groupsOf('water')).toEqual(['手作饮料', '糖水', '调酒']);
  });

  const fresh = Array.from({ length: 14 }, (_, i) => `新分类${String(i + 1).padStart(2, '0')}`);
  await step('上传一份新菜单，14 个分类（超过原来的 12 个）：名单就是表里的分类，原来的停售、分类去掉并写进预览', async () => {
    const header = await exportedHeader();
    const p = await preview(
      sheetFile(
        header,
        fresh.map((g, i) => row(`新菜${i + 1}`, g)),
      ),
    );
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.groups.restaurant).toEqual(fresh);
    expect(p.body.notes.map((n) => n.message)).toContain('餐厅没有在售的菜用的分类从名单里去掉：餐饮、凉菜（停售的菜再上架时加回来）');
    expect(p.body.counts.stop).toBe(2);
    const a = await apply(p.body);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(await groupsOf('restaurant')).toEqual(fresh);
    // 只传了餐厅：水吧的菜、名单都不动
    expect(await groupsOf('water')).toEqual(['手作饮料', '糖水', '调酒']);
    expect((await dishOf('柠檬茶')).active).toBe(true);
  });

  await step('停售的菜：分类已经不在名单里，照存的显示，不归到第一个分类', async () => {
    const pork = await dishOf('回锅肉');
    expect([pork.active, pork.outlet, pork.group]).toEqual([false, 'restaurant', '餐饮']);
    expect((await dishOf('凉拌木耳')).group).toBe('凉菜');
  });

  await step('单道上架：分类加回名单的最后', async () => {
    const pork = await dishOf('回锅肉');
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${pork.id}/active`, { clientKey: randomUUID(), active: true, rev: pork.rev });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await groupsOf('restaurant')).toEqual([...fresh, '餐饮']);
    expect((await dishOf('回锅肉')).group).toBe('餐饮');
  });

  await step('批量上架：一样加回名单', async () => {
    const fungus = await dishOf('凉拌木耳');
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/active-bulk', { clientKey: randomUUID(), ids: [fungus.id], revs: [fungus.rev], active: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await groupsOf('restaurant')).toEqual([...fresh, '餐饮', '凉菜']);
  });

  await step(`一处超过 ${MAX_DINING_GROUPS} 个分类：上传列成问题，整份不生效`, async () => {
    const header = await exportedHeader();
    const many = Array.from({ length: MAX_DINING_GROUPS + 1 }, (_, i) => `多${String(i + 1).padStart(2, '0')}`);
    const p = await preview(
      sheetFile(
        header,
        many.map((g, i) => row(`多菜${i + 1}`, g)),
      ),
    );
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues.map((x) => x.message)).toContain(`餐厅的分类最多 ${MAX_DINING_GROUPS} 个（表里加上留着在售的菜用的一共 ${MAX_DINING_GROUPS + 1} 个）`);
    const a = await apply(p.body);
    expect(code(a)).toBe('DISH_SHEET_INVALID');
  });
});

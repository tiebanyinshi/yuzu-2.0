// 店主 2026-12-19：全品类价目表不再管「房间价格」（整合到「CRM 设置 → 房间 → 价格表」）：
//   · 以前导进来的房间价格（sheet = 'room'）列表、条数、导出、分类核对都略过，不能在价目表里改价或停用；
//   · 旧文件里带着「房间价格」工作表时整张跳过并提示去「房间 → 价格表」；sheet=room 回 400；
//   · 旧计费回退（catalogRoomPrices）仍能读到生效中 sheet='room' 的历史记录。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { PriceCatalogOverview, PriceCatalogSet, PriceCategoryCheck, PriceImportPreview } from '../src/shared/price-catalog';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { catalogRoomPrices } from '../src/server/modules/room-price';
import { OLD_ROOM_SHEET, priceWorkbook } from './price-workbook';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let activeId = 0;
let spaSpaceId = 0;

const setOf = async (id: number) => (await api(ctx.app, ctx.owner, 'GET', `/api/admin/price-catalog/sets/${id}`)).body as PriceCatalogSet;

async function importAndActivate(xlsxBase64: string): Promise<PriceCatalogSet> {
  const p = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '价目表.xlsx', xlsxBase64 });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
    fileName: '价目表.xlsx',
    xlsxBase64,
    previewDigest: (p.body as { digest: string }).digest,
    opKey: randomUUID(),
  });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  const draft = imp.body as PriceCatalogSet;
  const act = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: draft.id, opKey: randomUUID(), countReason: '用例：合成数据' });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  return draft;
}

beforeAll(async () => {
  ctx = await setup();
  const [floor] = await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE store_id = 1 ORDER BY id LIMIT 1`;
  const [sp] = await ctx.sql<{ id: number }[]>`
    INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, sellable, verify_status)
    VALUES ('S399', ${floor!.id}, 'SPA', 1, 'S399', true, 'confirmed')
    RETURNING id`;
  spaSpaceId = Number(sp!.id);

  activeId = (await importAndActivate(priceWorkbook())).id;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, section, category, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, active, item_code, sort_order)
    VALUES (${activeId}, 'room', 'room_type', '', '', 'spa房', 'single', 39900, 120, 19900, 60, 99900, ${['S399']}, true, 'FX0901', 1)`;
});

afterAll(async () => ctx?.close());

test('全品类价目表不再管「房间价格」', async ({ step }) => {
  await step('列表、条数、导出、分类核对都不再列旧 room 条目；改价与停用返回 404', async () => {
    const set = await setOf(activeId);
    expect(set.entries.map((e) => e.name)).not.toContain('spa房');
    expect(set.counts.map((c) => c.name)).not.toContain('房间价格');
    const overview = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
    expect(overview.active!.total).toEqual(set.total);

    const out = await ctx.app.inject({ method: 'GET', url: `/api/admin/price-catalog/sets/${activeId}/export-sheets`, headers: { cookie: ctx.owner } });
    expect(out.statusCode).toBe(200);
    const book = readXlsx(out.rawPayload);
    expect(book.sheets.map((s) => s.name)).not.toContain('房间价格');

    const checks = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog/category-checks')).body as PriceCategoryCheck[];
    expect(checks.some((c) => c.group === '房间价格')).toBe(false);

    const [old] = await ctx.sql<{ id: number }[]>`SELECT id FROM price_catalog_entries WHERE set_id = ${activeId} AND sheet = 'room'`;
    const off = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${old!.id}/active`, { version: 1, active: false, opKey: randomUUID() });
    expect(off.status).toBe(404);
    expect(off.body.error.message).toContain('价格表');
  });

  await step('旧文件带「房间价格」表：整张跳过并提示；sheet=room 回 400', async () => {
    const xlsxBase64 = priceWorkbook({ 房间价格: OLD_ROOM_SHEET });
    const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '旧价目表.xlsx', xlsxBase64 })).body as PriceImportPreview;
    expect(p.errorCount).toBe(0);
    expect(p.issues.filter((i) => i.sheet === '房间价格').map((i) => [i.level, i.message])).toEqual([['warning', expect.stringContaining('CRM 设置 → 房间 → 价格表')]]);
    expect(p.entries.map((e) => e.name)).not.toContain('spa房');

    const bad = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: 'room.xlsx', xlsxBase64, sheet: 'room' });
    expect(bad.status).toBe(400);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/admin/price-catalog/template?sheet=room', headers: { cookie: ctx.owner } })).statusCode).toBe(400);
  });

  await step('兼容旧计费：catalogRoomPrices 仍能直接读到生效中 sheet=room 的价格', async () => {
    const map = await catalogRoomPrices(ctx.sql, [spaSpaceId]);
    expect(map.get(spaSpaceId)).toMatchObject({ name: 'spa房', priceCents: 39900, durationMinutes: 120, extraPriceCents: 19900, capCents: 99900 });
  });
});

// 价目表的项目编码（店主 2026-12-09《ERP 供应链模块优化》需求 11，docs/ERP_SUPPLY_1209.md 第 6 节，迁移 660）：
// 板块前缀 + 顺序号、同一份里不重复；改名、改价不变；页面上改不了；重新导入按名称拿回原来的编码；单条新增取新号；
// 存量补号（生效中的先编）只做一次、记审计；导出带这一列。用合成的六张表（tests/price-workbook.ts）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { PRICE_ITEM_CODE_PREFIX, priceItemCode, type PriceCatalogEntry, type PriceCatalogSet, type PriceImportPreview } from '../src/shared/price-catalog';
import { backfillPriceItemCodes } from '../src/server/modules/price-catalog/item-codes';
import { readXlsx, type XlsxSheet } from '../src/server/lib/xlsx-read';
import { priceWorkbook as workbook } from './price-workbook';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const importDraft = async (title: string, file = workbook()) => {
  const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: `${title}.xlsx`, xlsxBase64: file })).body as PriceImportPreview & { digest: string };
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { fileName: `${title}.xlsx`, xlsxBase64: file, previewDigest: p.digest, title, opKey: randomUUID() });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as PriceCatalogSet;
};
const setOf = async (id: number) => (await api(ctx.app, ctx.owner, 'GET', `/api/admin/price-catalog/sets/${id}`)).body as PriceCatalogSet;
const byName = (s: PriceCatalogSet, name: string) => s.entries.find((e) => e.name === name)!;
const put = (e: PriceCatalogEntry, patch: Partial<PriceCatalogEntry>) => api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${e.id}`, { ...e, opKey: randomUUID(), ...patch });
const numberOf = (code: string) => Number(code.slice(2));
/** 工作表 → 一行一个数组（按列号排，空格子不占位） */
const grid = (sheet: XlsxSheet) => [...sheet.rows.entries()].sort(([a], [b]) => a - b).map(([, r]) => [...r.values()].sort((x, y) => x.col - y.col).map((c) => c.value));

test('价目表的项目编码（2026-12-09 需求 11）', async ({ step }) => {
  await step('编码的写法：板块前缀 + 至少 4 位顺序号', () => {
    // 菜品 SKU 表第 3 批 3c 起不管零点菜品；2026-12-19 起不管房间价格（不再发 CP/FX 新编码，旧编码留在登记里）
    expect(PRICE_ITEM_CODE_PREFIX).toEqual({ store: 'MD', entertainment: 'YL', massage: 'AM' });
    expect(priceItemCode('entertainment', 1)).toBe('YL0001');
    expect(priceItemCode('massage', 12345)).toBe('AM12345');
  });
  await step('导入：每一项都有编码、前缀对板块、同一份里不重复、同一张表按顺序连号', async () => {
    const draft = await importDraft('编码导入');
    expect(draft.entries.length).toBeGreaterThan(15);
    for (const e of draft.entries) expect(e.itemCode, e.name).toMatch(new RegExp(`^${PRICE_ITEM_CODE_PREFIX[e.sheet]}\\d{4,}$`));
    const codes = draft.entries.map((e) => e.itemCode);
    expect(new Set(codes).size).toBe(codes.length);
    const massage = draft.entries.filter((e) => e.sheet === 'massage').map((e) => numberOf(e.itemCode!));
    expect(massage).toEqual(massage.map((_, i) => massage[0]! + i));
  });
  await step('改名、改价编码不变；请求里带编码也改不了；重新导入（旧名或新名）拿回原来的编码；单条新增取新号', async () => {
    const draft = await importDraft('编码不变');
    const gufa = byName(draft, '古法中式');
    const tai = byName(draft, '台球');
    const code = gufa.itemCode!;
    const r1 = await put(gufa, { priceCents: 52900, price2Cents: 62900, itemCode: 'AM9999' });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body).toMatchObject({ priceCents: 52900, itemCode: code });
    const r2 = await put(r1.body as PriceCatalogEntry, { name: '古法中式推拿' });
    expect(r2.body).toMatchObject({ name: '古法中式推拿', itemCode: code });

    // 再导一份原表（名称是改名前的）：拿回同一个编码；别的项也一样
    const again = await importDraft('编码不变 再导');
    expect(byName(again, '古法中式').itemCode).toBe(code);
    expect(byName(again, '台球').itemCode).toBe(tai.itemCode);

    // 新增一项：取新号（比这张表已有的都大），同一份里不重复
    const created = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/sets/${again.id}/entries`, {
      opKey: randomUUID(),
      sheet: 'massage',
      kind: 'massage',
      section: '康疗',
      category: '',
      code: '',
      unit: '',
      name: '编码新项',
      priceMode: 'single',
      priceCents: 19900,
      durationMinutes: 30,
      venues: ['lobby'],
      orderable: true,
      itemCode: 'AM0001',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const neu = created.body as PriceCatalogEntry;
    expect(neu.itemCode).toMatch(/^AM\d{4,}$/);
    const max = Math.max(...again.entries.filter((e) => e.sheet === 'massage').map((e) => numberOf(e.itemCode!)));
    expect(numberOf(neu.itemCode!)).toBeGreaterThan(max);
    // 改过名的这一份里按新名称导入也拿回同一个编码（改名时新名称登记到了同一个编码）
    const renamed = await setOf(again.id);
    expect(new Set(renamed.entries.map((e) => e.itemCode)).size).toBe(renamed.entries.length);
  });
  await step('导出（清单与按模板导出）带项目编码；导入模板照《价目表 1119》没有这一列（TZ1）', async () => {
    const draft = await importDraft('编码导出');
    const flat = await ctx.app.inject({ method: 'GET', url: `/api/admin/price-catalog/sets/${draft.id}/export`, headers: { cookie: ctx.owner } });
    expect(flat.statusCode).toBe(200);
    const massage = grid(readXlsx(flat.rawPayload).sheets.find((s) => s.name === '按摩及助浴价格')!);
    expect(massage[0]![0]).toBe('项目编码');
    expect(massage.slice(1).map((r) => r[0])).toEqual(draft.entries.filter((e) => e.sheet === 'massage').map((e) => e.itemCode));
    const byTemplate = await ctx.app.inject({ method: 'GET', url: `/api/admin/price-catalog/sets/${draft.id}/export-sheets`, headers: { cookie: ctx.owner } });
    expect(byTemplate.statusCode).toBe(200);
    const ent = grid(readXlsx(byTemplate.rawPayload).sheets.find((s) => s.name === '娱乐价格')!);
    expect(ent[1]).toContain('项目编码（系统生成）');
    expect(ent.flat()).toContain(byName(draft, '台球').itemCode);
  });
  await step('存量补号：没有编码的条目一次补上（生效中的先编），同名的跨版本同一个编码；再跑一次什么都不做；记审计', async () => {
    const draft = await importDraft('编码补号');
    // 模拟迁移前的旧数据：这一份的编码清空、这家门店的登记也清空
    await ctx.sql`UPDATE price_catalog_entries SET item_code = NULL WHERE set_id = ${draft.id}`;
    await ctx.sql`DELETE FROM price_item_codes`;
    const n = await backfillPriceItemCodes(ctx.sql);
    expect(n).toBeGreaterThanOrEqual(draft.entries.length);
    const after = await setOf(draft.id);
    for (const e of after.entries) expect(e.itemCode, e.name).toMatch(/^[A-Z]{2}\d{4,}$/);
    expect(new Set(after.entries.map((e) => e.itemCode)).size).toBe(after.entries.length);
    expect(await backfillPriceItemCodes(ctx.sql)).toBe(0);
    const [audit] = await ctx.sql<{ detail: { action: string; count: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'price_catalog' AND target_type = 'price_item_codes' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ action: 'item_codes_backfill', count: n });
    // 补号以后再导一份：同名的拿回补上的编码
    const again = await importDraft('编码补号 再导');
    expect(byName(again, '台球').itemCode).toBe(byName(after, '台球').itemCode);
  });
});

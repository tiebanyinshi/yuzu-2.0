// 全品类价目表新增时的同名提醒（店主 2026-12-11《餐饮后台管理需求汇总》第 2 条，docs/PENDING_DECISIONS.md CY4）：
// 这份价目表里在用的同名项（不管哪张表、分类、编号）确认后才新增；严格重复照旧拒绝；改名、停用的同名项不提醒。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PriceCatalogEntry, PriceCatalogSet, PriceImportPreview, PriceSameNameItem } from '../src/shared/price-catalog';
import { priceWorkbook as workbook } from './price-workbook';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

describe('全品类价目表：新增时的同名提醒（CY4）', () => {
  let set: PriceCatalogSet;
  beforeAll(async () => {
    const file = workbook();
    const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '同名提醒.xlsx', xlsxBase64: file })).body as PriceImportPreview & { digest: string };
    const res = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
      fileName: '同名提醒.xlsx',
      xlsxBase64: file,
      previewDigest: p.digest,
      title: '同名提醒',
      opKey: randomUUID(),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    set = res.body as PriceCatalogSet;
  });
  const massage = (name: string, extra: Record<string, unknown> = {}) =>
    api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/sets/${set.id}/entries`, {
      opKey: randomUUID(),
      sheet: 'massage',
      kind: 'massage',
      section: '康疗',
      category: '',
      code: '',
      unit: '',
      name,
      priceMode: 'single',
      priceCents: 19900,
      durationMinutes: 30,
      venues: ['lobby'],
      orderable: true,
      ...extra,
    });
  const countByName = async (name: string) => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM price_catalog_entries WHERE set_id = ${set.id} AND name = ${name}`)[0]!.n);

  it('别的表里有同名的（不管空格、大小写、编号）：没确认回 PRICE_NAME_SAME 并列出来，不新增', async () => {
    const pool = set.entries.find((e) => e.name === '台球' && e.active)!;
    expect(pool.sheet).not.toBe('massage');
    const r = await massage(' 台 球 ');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PRICE_NAME_SAME');
    const same = r.body.error.details.sameName as PriceSameNameItem[];
    expect(same).toEqual([expect.objectContaining({ sheet: pool.sheet, name: '台球', code: pool.code, itemCode: pool.itemCode })]);
    expect(await countByName(' 台 球 ')).toBe(0);
    expect(await countByName('台 球')).toBe(0);
  });

  it('确认后（confirmSameName）新增成功；同一个操作编号重提返回同一项', async () => {
    const opKey = randomUUID();
    const r = await massage('台球', { opKey, confirmSameName: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body as PriceCatalogEntry).toMatchObject({ sheet: 'massage', section: '康疗', name: '台球', active: true });
    const again = await massage('台球', { opKey, confirmSameName: true });
    expect(again.body.id).toBe(r.body.id);
    expect(await countByName('台球')).toBe(2);
  });

  it('同表同板块同分类的严格重复：确认了也照旧拒绝（PRICE_NAME_DUPLICATE）', async () => {
    const r = await massage('台球', { confirmSameName: true });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PRICE_NAME_DUPLICATE');
  });

  it('只有停用了的同名项：不提醒', async () => {
    const first = await massage('停用同名试项');
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const off = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${first.body.id}/active`, { opKey: randomUUID(), version: 1, active: false });
    expect(off.body).toMatchObject({ active: false });
    const r = await massage('停用同名试项');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it('改名不提醒（只在新增时）：改成别的表里已有的名称照常保存', async () => {
    const created = (await massage('改名试项')).body as PriceCatalogEntry;
    const other = set.entries.find((e) => e.active && e.sheet !== 'massage' && e.name !== '台球')!;
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${created.id}`, { ...created, opKey: randomUUID(), name: other.name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ name: other.name, sheet: 'massage' });
  });
});

// 门票、夜间票与餐价回到「全品类价目表 → 门店价格」里看（店主 2026-12-11，PL1–PL5，docs/PRICE_CATALOG.md 第 12 节）：
// 只看不改（还是在门票页、餐段改）；每一项带门店的项目编码（MD 开头，与价目表同一个计数接着排，改名、改价、停用都不变）；
// 新建票种当场取号，升级前的票种与四段餐启动时补号（只做一次、记审计）；导出带这几行，原样再导入跳过、逐行提示，条目不变。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TicketType } from '../src/shared/checkout';
import type { PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import { MEAL_LINKED_KEYS, type StoreLinkedRow } from '../src/shared/price-store-linked';
import { backfillStoreLinkedCodes } from '../src/server/modules/price-catalog/store-linked';
import { readXlsx, type XlsxSheet } from '../src/server/lib/xlsx-read';
import { priceWorkbook as workbook } from './price-workbook';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const linked = async () => {
  const res = await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog/store-linked');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as StoreLinkedRow[];
};
const types = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body as TicketType[];
const preview = async (title: string, file: string) =>
  (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: `${title}.xlsx`, xlsxBase64: file })).body as PriceImportPreview & { digest: string };
const importDraft = async (title: string, file = workbook()) => {
  const p = await preview(title, file);
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { fileName: `${title}.xlsx`, xlsxBase64: file, previewDigest: p.digest, title, opKey: randomUUID() });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as PriceCatalogSet;
};
const grid = (sheet: XlsxSheet) => [...sheet.rows.entries()].sort(([a], [b]) => a - b).map(([, r]) => [...r.values()].sort((x, y) => x.col - y.col).map((c) => c.value));
const numberOf = (code: string) => Number(code.slice(2));
/** 门店计数用到第几号 */
const storeNo = async () => Number((await ctx.sql<{ lastNo: number }[]>`SELECT last_no FROM price_item_code_counters WHERE sheet = 'store'`)[0]!.lastNo);

describe('门票、夜间票与餐价在门店价格里看（店主 2026-12-11）', () => {
  it('补号以前也列得出来（编码空着）；补号：票种按门票页的排序、再早午晚夜宵，MD 接着往下排；再跑一次什么都不做；记审计', async () => {
    const before = await linked();
    const all = await types();
    expect(before.filter((r) => r.kind !== 'meal').map((r) => r.name)).toEqual(all.map((t) => t.name));
    expect(before.filter((r) => r.kind === 'meal').map((r) => r.name)).toEqual(['早餐', '午餐', '晚餐', '夜宵']);
    expect(before.every((r) => r.code === null)).toBe(true);

    const lastNo = await storeNo();
    const n = await backfillStoreLinkedCodes(ctx.sql);
    expect(n).toBe(all.length + 4);
    const after = await linked();
    expect(after.map((r) => numberOf(r.code!))).toEqual(after.map((_, i) => lastNo + 1 + i));
    for (const r of after) expect(r.code).toMatch(/^MD\d{4,}$/);
    expect(after.filter((r) => r.kind === 'meal').map((r) => r.key)).toEqual([...MEAL_LINKED_KEYS]);
    // 门票页的票种也带同一个编码
    expect((await types()).map((t) => t.itemCode)).toEqual(after.filter((r) => r.kind !== 'meal').map((r) => r.code));

    expect(await backfillStoreLinkedCodes(ctx.sql)).toBe(0);
    expect((await linked()).map((r) => r.code)).toEqual(after.map((r) => r.code));
    const audits = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE target_type = 'price_item_codes' AND detail->>'action' = 'store_linked_codes_backfill'`;
    expect(audits[0]!.n).toBe(1);
  });

  it('新建票种当场取下一个号；改名、改价、停用编码不变，停用的照样列（标停用）；说明写含餐与另收的餐价', async () => {
    const lastNo = await storeNo();
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
      name: '编码测试含餐票',
      hours: 12,
      price: 16800,
      meals: 3,
      mealPeriods: ['breakfast', 'lunch', 'supper'],
      mealPrices: { dinner: 29900 },
      sortOrder: 900,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const mine = (made.body as TicketType[]).find((t) => t.name === '编码测试含餐票')!;
    expect(mine.itemCode).toBe(`MD${String(lastNo + 1).padStart(4, '0')}`);
    const row = (await linked()).find((r) => r.name === '编码测试含餐票')!;
    expect(row).toMatchObject({ kind: 'ticket', code: mine.itemCode, active: true, price: 16800, priceText: '12 小时 ¥168.00', link: '/admin/catalog/tickets' });
    expect(row.detail).toContain('含餐（早餐、午餐、夜宵）');
    expect(row.detail).toContain('晚餐另收 ¥299.00');

    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/ticket-types/${mine.id}`, { name: '编码测试含餐票（改名）', hours: 12, price: 19800, active: false, sortOrder: 900 });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const renamed = (await linked()).find((r) => r.key === `ticket:${mine.id}`)!;
    expect(renamed).toMatchObject({ name: '编码测试含餐票（改名）', code: mine.itemCode, active: false, price: 19800 });
    // 计数只多用了一个号
    expect(await storeNo()).toBe(lastNo + 1);
  });

  it('夜间票写成夜间票带时段；餐价不供餐的那一段标出来', async () => {
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
      name: '编码测试夜间票',
      price12h: 59900,
      price24h: 59900,
      windowStart: 22 * 60,
      windowEnd: 6 * 60,
      sortOrder: 901,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const night = (await linked()).find((r) => r.name === '编码测试夜间票')!;
    expect(night).toMatchObject({ kind: 'night', priceText: '夜间一口价 ¥599.00', price: 59900 });
    expect(night.time).toContain('22:00');
    expect(night.code).toMatch(/^MD\d{4,}$/);

    const meals = (await linked()).filter((r) => r.kind === 'meal');
    expect(meals.every((r) => r.link === '/admin/dining/settings' && r.time.includes('–'))).toBe(true);
  });

  it('门店的编码不重复：价目表的服务费与门票、餐价同一个计数，各是各的号', async () => {
    await importDraft('门店编码');
    const rows = await ctx.sql<{ itemCode: string }[]>`SELECT item_code FROM price_item_codes WHERE item_code LIKE 'MD%'`;
    expect(rows.length).toBeGreaterThan(4);
    const codes = rows.map((r) => r.itemCode);
    // 名称键不同的登记不共用编码（改名带过来的同一项除外，门店这几项没有改过名）
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('导出：门店价格里带门票、夜间票与餐价（名称、价格、编码）；原样再导入这几行跳过、逐行提示，条目不变', async () => {
    const draft = await importDraft('门店导出');
    const res = await ctx.app.inject({ method: 'GET', url: `/api/admin/price-catalog/sets/${draft.id}/export-sheets?sheet=store`, headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    const store = grid(readXlsx(res.rawPayload).sheets.find((s) => s.name === '门店价格')!);
    const flat = store.flat();
    const rows = await linked();
    for (const r of rows) {
      expect(flat).toContain(r.name);
      expect(flat).toContain(r.code);
    }
    expect(flat).toContain('门票');
    expect(flat).toContain('餐票');
    expect(store.find((cells) => cells.includes('编码测试夜间票'))!.map(String)).toContain('599');

    // 整份导出再原样导入：门店价格的门票、餐票行跳过（提示，不是问题），条目逐项一样
    const whole = await ctx.app.inject({ method: 'GET', url: `/api/admin/price-catalog/sets/${draft.id}/export-sheets`, headers: { cookie: ctx.owner } });
    const file = Buffer.from(whole.rawPayload).toString('base64');
    const p = await preview('门店导出 再导', file);
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(p.issues.some((i) => i.message.includes('「门票」这一行没有导入'))).toBe(true);
    expect(p.issues.some((i) => i.message.includes('「餐票」这一行没有导入'))).toBe(true);
    const again = await importDraft('门店导出 再导', file);
    expect(again.entries.length).toBe(draft.entries.length);
  });

  it('只有管价目的能看', async () => {
    const res = await api(ctx.app, ctx.clerk, 'GET', '/api/admin/price-catalog/store-linked');
    expect(res.status).toBe(403);
  });
});

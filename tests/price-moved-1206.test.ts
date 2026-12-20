// 1206-03（店主 2026-12-06《1206 需求》第 3 条，docs/PRICE_CATALOG.md 第 10 节，RE03）：门票、夜间票只在「价目与套餐 → 门票」配，
// 餐价只认「餐饮 → 餐段」，全品类价目表不再管这三类。拦的是：升级前导进来的门票类条目还出现在列表、条数、切换生效落库里；
// 页面（或旧页面）还能新增、启用门票类。迁移 866 的升级核对在 tests/upgrade-price-moved.test.ts。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import { priceWorkbook as workbook } from './price-workbook';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const MOVED = ['ticket', 'night_ticket', 'meal_ticket'];

async function importDraft(title: string): Promise<PriceCatalogSet> {
  const file = workbook();
  const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: `${title}.xlsx`, xlsxBase64: file })).body as PriceImportPreview & { digest: string };
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { fileName: `${title}.xlsx`, xlsxBase64: file, previewDigest: p.digest, title, opKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(201);
  return r.body as PriceCatalogSet;
}

describe('1206-03 门票、夜间票、餐票不在价目表里管', () => {
  it('升级前导进来的门票类条目：列表、条数、切换生效都略过；不能新增、不能启用，停用照常', async () => {
    const draft = await importDraft('升级前');
    expect(draft.entries.some((e) => MOVED.includes(e.kind))).toBe(false);
    const before = draft.total.actual;
    // 模拟升级前导进来的：草稿里直接插两条门票、一条餐票（在用）
    const old = await ctx.sql<{ id: number; name: string }[]>`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, section, name, price_mode, price_cents, unit, duration_minutes, includes_meal, sort_order)
      VALUES (${draft.id}, 'store', 'ticket', '门票', '12H 不含餐', 'single', 49900, '张', 720, false, 1),
             (${draft.id}, 'store', 'night_ticket', '夜间票', '夜间票', 'single', 59900, '张', NULL, NULL, 2),
             (${draft.id}, 'store', 'meal_ticket', '餐票', '早餐', 'single', 9900, '张', NULL, NULL, 3)
      RETURNING id, name`;
    const set = (await api(ctx.app, ctx.owner, 'GET', `/api/admin/price-catalog/sets/${draft.id}`)).body as PriceCatalogSet;
    expect(set.entries.map((e) => e.name)).not.toContain('12H 不含餐');
    expect(set.entries.some((e) => MOVED.includes(e.kind))).toBe(false);
    // 应有条数不算零点菜品与房间价格（3c / 2026-12-19 起均不在价目表里）
    expect(set.total).toEqual({ expected: 75, actual: before });
    expect(set.counts.find((c) => c.sheet === 'store')).toMatchObject({ expected: 0, actual: 0 });

    // 不能新增门票、夜间票、餐票：写明去哪配
    for (const kind of MOVED) {
      const r = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/sets/${draft.id}/entries`, {
        opKey: randomUUID(),
        sheet: 'store',
        kind,
        name: '新门票',
        priceMode: 'single',
        priceCents: 39900,
      });
      expect(r.status, kind).toBe(422);
      expect(r.body.error.message).toContain('「价目与套餐 → 门票」');
    }
    // 旧页面改它、启用它都不行；停用照常（不删，改动记录留着）
    const ticket = old.find((o) => o.name === '12H 不含餐')!;
    const edit = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${ticket.id}`, {
      opKey: randomUUID(),
      version: 1,
      section: '门票',
      name: '12H 不含餐',
      priceMode: 'single',
      priceCents: 52900,
      unit: '张',
      durationMinutes: 720,
    });
    expect(edit.status).toBe(422);
    const off = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${ticket.id}/active`, { opKey: randomUUID(), version: 1, active: false, reason: '门票在门票页配' });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    const on = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${ticket.id}/active`, { opKey: randomUUID(), version: 2, active: true });
    expect(on.status).toBe(422);
    expect(on.body.error.message).toContain('价目表里不再管');
    const [kept] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM price_catalog_entries WHERE set_id = ${draft.id} AND kind = ANY(${MOVED}::text[])`;
    expect(kept!.n).toBe(3);

    // 切换生效：门票类不落成收银项目，餐票也不建（客人吃饭走餐厅入口登记）
    const act = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { opKey: randomUUID(), draftId: draft.id, countReason: '合成的演练表' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const items = await ctx.sql<{ name: string }[]>`SELECT name FROM service_items WHERE catalog_managed AND active AND name IN ('12H 不含餐', '夜间票', '早餐')`;
    expect(items).toEqual([]);
    // 生效的价目表（收银台试算读的）里也没有
    const active = (await api(ctx.app, ctx.clerk, 'GET', '/api/price-catalog/active')).body as { entries: { kind: string }[] };
    expect(active.entries.some((e) => MOVED.includes(e.kind))).toBe(false);
  });
});

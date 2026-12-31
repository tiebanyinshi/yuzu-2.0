// 重点观察：价目表改了按摩及助浴的板块，收银项目类别没跟上、「项目与房间」还列在原来那一行；到期 2027-03-31；来源 PR #844
// 店主 2026-12-18：新加的 SPA 项目要自动进「房间 → 项目与房间」的 SPA 那一行（docs/PRICE_CATALOG.md 第 7 节）。
// 那张表按收银项目的类别分行；价目表新建的按摩及助浴项目，类别 = 板块。全部是合成数据：
//   · 生效中的价目表新增一项 SPA：收银项目类别是 SPA，项目与房间的分类里有 SPA；
//   · 先建在头疗房、再改到 SPA：类别跟着改成 SPA（原来停在头疗房，表里列在头疗房那一行）；
//   · 以前改了板块没跟上的：启动时的对齐改成板块、记一条审计，再跑一次什么都不改；门店原有、按名称对上的项目类别不动（PC28）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { massageWorkbook as workbook } from './price-workbook';
import { api, setup, type TestContext } from './helpers';
import { alignPriceItemCategories } from '../src/server/modules/price-catalog';
import type { PriceCatalogEntry, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { Catalog, ServiceItem } from '../src/shared/types';

const URL = '/api/admin/price-catalog';
let ctx: TestContext;
let setId = 0;

const items = async () => (await api<Catalog>(ctx.app, ctx.owner, 'GET', '/api/catalog?all=1')).body.items;
const itemNamed = async (name: string): Promise<ServiceItem> => (await items()).find((i) => i.name === name)!;
const matrixRows = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body.itemCategoryOptions;
/** 页面上那张表一行里的项目：类别是这一类、在用、要技师（RoomItemMatrixCard 同一个取法） */
const rowItems = async (cat: string) => (await items()).filter((i) => i.active && i.technicianRequired && i.category.trim() === cat).map((i) => i.name);

const entry = (over: Partial<PriceCatalogEntry> & { name: string; section: string }) => ({
  sheet: 'massage',
  kind: 'massage',
  category: '',
  code: '',
  priceMode: 'dual',
  priceCents: 128000,
  price2Cents: 148000,
  rateBp: null,
  unit: '',
  durationMinutes: 120,
  venues: ['room'],
  gender: 'any',
  orderable: true,
  reason: '',
  ...over,
});
const add = async (over: Parameters<typeof entry>[0]) => {
  const r = await api<PriceCatalogEntry>(ctx.app, ctx.owner, 'POST', `${URL}/sets/${setId}/entries`, { ...entry(over), opKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const edit = async (e: PriceCatalogEntry, over: Partial<PriceCatalogEntry>) => {
  const r = await api<PriceCatalogEntry>(ctx.app, ctx.owner, 'POST', `${URL}/entries/${e.id}`, { ...entry({ ...e, ...over }), version: e.version, opKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  ctx = await setup();
  const file = {
    fileName: '合成.xlsx',
    sheet: 'massage',
    xlsxBase64: workbook([
      ['康疗', '房间'],
      ['SPA', '房间'],
      ['头疗房', '房间'],
    ]).toString('base64'),
  };
  const p = await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', URL + '/import/preview', file);
  expect(p.body.errorCount).toBe(0);
  const draft = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', URL + '/import', { ...file, previewDigest: p.body.digest, opKey: randomUUID() });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  setId = draft.body.id;
  const activate = await api(ctx.app, ctx.owner, 'POST', URL + '/activate', { draftId: setId, countReason: '合成的板块演练', opKey: randomUUID() });
  expect(activate.status, JSON.stringify(activate.body)).toBe(200);
});
afterAll(async () => ctx?.close());

describe('按摩及助浴的收银项目类别跟着板块走', () => {
  it('生效中的价目表新增一项 SPA：类别是 SPA，列在项目与房间的 SPA 那一行', async () => {
    await add({ name: '合成头疗入静 SPA 套餐', section: 'SPA' });
    const it = await itemNamed('合成头疗入静 SPA 套餐');
    expect([it.category, it.active, it.technicianRequired]).toEqual(['SPA', true, true]);
    expect(await matrixRows()).toContain('SPA');
    expect(await rowItems('SPA')).toContain('合成头疗入静 SPA 套餐');
  });

  it('先建在头疗房、再改到 SPA：类别跟着改，挪到 SPA 那一行；再改回去也跟着回去', async () => {
    const e = await add({ name: '合成改板块套餐', section: '头疗房' });
    expect((await itemNamed('合成改板块套餐')).category).toBe('头疗房');
    const moved = await edit(e, { section: 'SPA' });
    const it = await itemNamed('合成改板块套餐');
    expect([it.category, it.catalogCategory?.name]).toEqual(['SPA', 'SPA']);
    expect(await rowItems('SPA')).toContain('合成改板块套餐');
    expect(await rowItems('头疗房')).not.toContain('合成改板块套餐');
    await edit(moved, { section: '康疗' });
    expect((await itemNamed('合成改板块套餐')).category).toBe('康疗');
  });

  it('以前没跟上的启动时对齐、记审计，再跑不改；门店原有、按名称对上的在 MC3 下同步对齐唯一分类镜像', async () => {
    // MC3：所有按摩项目（含门店原有同名项目）都统一绑定唯一项目分类，只读镜像 category 与 item_room_groups.name 对齐
    const own = await api<Catalog>(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成原有头疗', category: '头疗', durationMinutes: 60, technicianRequired: true, price: 19800 });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    await add({ name: '合成原有头疗', section: 'SPA' });
    const ownItem = await itemNamed('合成原有头疗');
    expect([ownItem.category, ownItem.catalogManaged, ownItem.catalogCategory?.name]).toEqual(['SPA', false, 'SPA']);
    // 升级前改了板块、类别还停在原来那一类的样子
    const stale = await itemNamed('合成头疗入静 SPA 套餐');
    await ctx.sql`UPDATE service_items SET category = '头疗房' WHERE id = ${stale.id}`;
    expect(await rowItems('SPA')).not.toContain('合成头疗入静 SPA 套餐');
    const logs: string[] = [];
    expect(await alignPriceItemCategories(ctx.sql, (m) => logs.push(m))).toBe(1);
    expect(logs.join('')).toContain('「合成头疗入静 SPA 套餐」头疗房 → SPA');
    expect(await rowItems('SPA')).toContain('合成头疗入静 SPA 套餐');
    expect((await itemNamed('合成原有头疗')).category).toBe('SPA');
    const audits = await ctx.sql<{ detail: { items: { itemId: number; from: string; to: string }[] } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'price_catalog' AND detail->>'action' = 'align_item_categories'`;
    expect(audits.map((a) => a.detail.items)).toEqual([[{ itemId: stale.id, name: '合成头疗入静 SPA 套餐', from: '头疗房', to: 'SPA' }]]);
    expect(await alignPriceItemCategories(ctx.sql)).toBe(0);
    expect((await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'price_catalog' AND detail->>'action' = 'align_item_categories'`).length).toBe(1);
  });
});

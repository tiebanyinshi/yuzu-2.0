// 店主 2026-12-19：全品类价目表不再管「房间价格」（整合到「CRM 设置 → 房间 → 价格表」）：
//   · 以前导进来的房间价格（sheet = 'room'）列表、条数、导出、分类核对都略过，不能在价目表里改价或停用；
//   · 旧文件里带着「房间价格」工作表时整张跳过并提示去「房间 → 价格表」；sheet=room 回 400；
//   · 还没纳入「房间 → 价格表」的房（这里两间都没设收法）旧计费仍能读到 sheet='room' 的历史记录；
//     已纳入的不许再回退到这里（店主 2026-12-26），见 tests/room-legacy-price.test.ts。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { PriceCatalogOverview, PriceCatalogSet, PriceCategoryCheck, PriceImportPreview } from '../src/shared/price-catalog';
import { DEFAULT_ROOM_CENTER_RULES } from '../src/shared/room-center-rules';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { catalogPartyRoomPrices, catalogRoomPrices } from '../src/server/modules/room-price';
import { massageWorkbook, OLD_ROOM_SHEET, priceSheet, priceWorkbook } from './price-workbook';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let activeId = 0;
let spaSpaceId = 0;
let partySpaceId = 0;

const setOf = async (id: number) => (await api(ctx.app, ctx.owner, 'GET', `/api/admin/price-catalog/sets/${id}`)).body as PriceCatalogSet;

/** 「新房费计价」没开、「按导入的房间价格」开着（默认）时，这两间读到的旧价 */
const RULES = { ...DEFAULT_ROOM_CENTER_RULES, newRoomFee: { enabled: false, since: null, periods: [] } };
const servicePrices = () => catalogRoomPrices(ctx.sql, [{ spaceId: spaSpaceId, since: new Date() }], RULES);
const partyPrices = () => catalogPartyRoomPrices(ctx.sql, [partySpaceId], { use: 'open', tableTypes: [], rules: RULES });

async function importAndActivate(xlsxBase64: string, extra: Record<string, unknown> = {}): Promise<PriceCatalogSet> {
  const p = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '价目表.xlsx', xlsxBase64, ...extra });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
    fileName: '价目表.xlsx',
    xlsxBase64,
    previewDigest: (p.body as { digest: string }).digest,
    opKey: randomUUID(),
    ...extra,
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
  const [party] = await ctx.sql<{ id: number }[]>`
    INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, sellable, verify_status)
    VALUES ('P399', ${floor!.id}, 'PARTY', 10, 'P399', true, 'confirmed')
    RETURNING id`;
  partySpaceId = Number(party!.id);

  activeId = (await importAndActivate(priceWorkbook())).id;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, section, category, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, variants, active, item_code, sort_order)
    VALUES
      (${activeId}, 'room', 'room_type', '', '', 'spa房', 'single', 39900, 120, 19900, 60, 99900, ${['S399']}, ${ctx.sql.json([])}, true, 'FX0901', 1),
      (${activeId}, 'room', 'party_room', '', '', '轰趴房', 'single', 299900, 360, NULL, NULL, NULL, ${['P399']}, ${ctx.sql.json([{ label: '70平 6小时', minutes: 360, priceCents: 299900, roomNumbers: ['P399'] }])}, true, 'FX0902', 2)`;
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
    const map = await servicePrices();
    expect(map.get(spaSpaceId)).toMatchObject({ name: 'spa房', priceCents: 39900, durationMinutes: 120, extraPriceCents: 19900, capCents: 99900 });
    const party = await partyPrices();
    expect(party.get(partySpaceId)?.tiers[0]).toMatchObject({ label: '70平 6小时', minutes: 360, priceCents: 299900 });
  });

  // 重点观察：全品类价目表不再管房间价格后，跨全量导入与单条追加激活仍保留旧房费回退与轰趴房档位（不复活已停用项、不受草稿影响）；到期 2027-03-20；来源 PR #880 补修
  await step('跨全量导入与单条追加激活仍保留旧房费回退，不受草稿影响且不复活已停用项', async () => {
    // 1) 新建一份全品类导入（不含房间价格、与 S1 内容不同）并激活，旧 S1 变为 retired
    const s2 = await importAndActivate(
      priceWorkbook({
        娱乐价格: priceSheet('娱乐价格', [['汤崎（宝安池里）'], ['类型', '数量', '价格', '备注'], ['畅玩卷', null, 109, '新生及娱乐'], ['PS5游戏机', 17, '39/2h', '加钟/19.9']]),
      }),
    );
    expect(s2.id).toBeGreaterThan(activeId);
    const mapAfterFull = await servicePrices();
    expect(mapAfterFull.get(spaSpaceId)?.priceCents).toBe(39900);
    const partyAfterFull = await partyPrices();
    expect(partyAfterFull.get(partySpaceId)?.tiers[0]?.priceCents).toBe(299900);

    // 2) 单条按摩追加激活，仍应回退读到 S1 的房费与轰趴房档位
    const appendXlsx = massageWorkbook([['康疗', '房间', '']]).toString('base64');
    const s3 = await importAndActivate(appendXlsx, { mode: 'append', sheet: 'massage' });
    expect(s3.id).toBeGreaterThan(s2.id);
    const mapAfterAppend = await servicePrices();
    expect(mapAfterAppend.get(spaSpaceId)?.priceCents).toBe(39900);
    const partyAfterAppend = await partyPrices();
    expect(partyAfterAppend.get(partySpaceId)?.tiers[0]?.priceCents).toBe(299900);

    // 3) 未激活的 draft 价目表即便含 sheet='room' 也不得覆盖旧回退价
    const [draft] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (store_id, status, title, file_name, file_sha256, created_by)
      VALUES (1, 'draft', '用例草稿', 'draft.xlsx', ${randomUUID().replaceAll('-', '').padEnd(64, '0').slice(0, 64)}, ${ctx.ownerId})
      RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, section, category, name, price_mode, price_cents, duration_minutes, room_numbers, variants, active, item_code, sort_order)
      VALUES (${draft!.id}, 'room', 'room_type', '', '', 'spa房', 'single', 88800, 120, ${['S399']}, ${ctx.sql.json([])}, true, 'FX0999', 1)`;
    expect((await servicePrices()).get(spaSpaceId)?.priceCents).toBe(39900);

    // 4) 若在最新含未删 room 行的历史表（S1）里停用某房型，不得从更早的历史表（S0）把已停用项复活
    const [s0] = await ctx.sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (store_id, status, title, file_name, file_sha256, created_by, activated_by, activated_at)
      VALUES (1, 'retired', '更早历史', 's0.xlsx', ${randomUUID().replaceAll('-', '').padEnd(64, '0').slice(0, 64)}, ${ctx.ownerId}, ${ctx.ownerId}, '2026-01-01T00:00:00Z')
      RETURNING id`;
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, section, category, name, price_mode, price_cents, duration_minutes, room_numbers, variants, active, item_code, sort_order)
      VALUES (${s0!.id}, 'room', 'room_type', '', '', 'spa房', 'single', 19900, 120, ${['S399']}, ${ctx.sql.json([])}, true, 'FX0900', 1)`;
    await ctx.sql`UPDATE price_catalog_entries SET active = false WHERE set_id = ${activeId} AND sheet = 'room' AND kind = 'room_type'`;
    expect((await servicePrices()).get(spaSpaceId)).toBeUndefined();
    expect((await partyPrices()).get(partySpaceId)?.tiers[0]?.priceCents).toBe(299900);
  });
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ItemRecipe } from '../src/shared/stock-usage';
import type { CostCard } from '../src/shared/cost-cards';
import { matchesRecipe, recipeRelation } from '../src/shared/recipe-review';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

it('同名商品、不同来源的相同编号不能串销售码；物料停用和缺成本单独提示', async () => {
  const id = await addItem(ctx, { name: '核对水', category: '零售', price: 300 });
  const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: 'RR-M', name: '同名水', inventoryUnit: '瓶', purchaseUnit: '箱', purchaseFactorMilli: 24000 });
  expect(m.status).toBe(201);
  const materialId = m.body.id;
  const saved = await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/recipes/${id}`, { expectedVersion: 0, lines: [{ materialId, qtyMilli: 1000 }] });
  expect(saved.status).toBe(200);
  const [category] = await ctx.sql<{ id: number }[]>`SELECT id FROM product_categories ORDER BY id LIMIT 1`;
  for (const [kind, code] of [
    ['service_item', 'ZX9951'],
    ['price_entry', 'ZX9952'],
  ] as const) {
    await ctx.sql`INSERT INTO product_skus (source_kind,source_key,sku_code,code_origin,category_id,name,coded_at)
       VALUES(${kind},${String(id)},${code},'library',${category!.id},'核对水',now())
       ON CONFLICT (source_kind,source_key) DO UPDATE SET sku_code=excluded.sku_code,code_origin=excluded.code_origin,category_id=excluded.category_id,coded_at=now(),gone=false`;
  }
  const read = async () => {
    const data = await api<ItemRecipe[]>(ctx.app, ctx.owner, 'GET', '/api/inventory/recipes');
    const rows = data.body.filter((r) => r.itemId === id);
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };
  const current = await read();
  expect(current).toMatchObject({ skuCode: 'ZX9951', unitCostCents: null, lines: [{ materialId, available: true, avgCostE4: null, estimated: null }] });
  for (const key of ['zx9951', '核对水', '零售', 'rr-m', '同名水']) expect(matchesRecipe(current, key)).toBe(true);
  expect(matchesRecipe(current, 'ZX9952')).toBe(false);
  await ctx.sql`UPDATE product_skus SET gone=true WHERE source_kind='service_item' AND source_key=${String(id)}`;
  await ctx.sql`UPDATE materials SET active=false,ref_price_cents=2400 WHERE id=${materialId}`;
  expect(await read()).toMatchObject({ skuCode: null, unitCostCents: 100, lines: [{ materialCode: 'RR-M', available: false, estimated: true }] });
  await ctx.sql`UPDATE service_items SET active=false WHERE id=${id}`;
  expect((await read()).active).toBe(false);
  await ctx.sql`UPDATE service_items SET dish_deleted_at=now(),dish_deleted_by=(SELECT id FROM staff ORDER BY id LIMIT 1) WHERE id=${id}`;
  const afterDelete = await api<ItemRecipe[]>(ctx.app, ctx.owner, 'GET', '/api/inventory/recipes');
  expect(afterDelete.status).toBe(200);
  expect(afterDelete.body.some((r) => r.itemId === id)).toBe(false);
});

it('旧卡只有同时能看库存、成本和这张卡的人才能看到来源；独立原料即使编号一样也不认成配方', async () => {
  const staff = await createStaff(ctx.sql, { username: 'rr-chef', displayName: '核对厨师', role: 'clerk', position: 'kitchen.staff', password: PASSWORD, mustChangePassword: false });
  const chef = await login(ctx.app, 'rr-chef');
  const id = await addItem(ctx, { name: '测试拼盘', category: '零售', price: 2400 });
  const [m] = await ctx.sql<{ id: number }[]>`INSERT INTO materials(code,name,category,inventory_unit,purchase_unit,purchase_factor_milli)
    VALUES ('RR-F','测试水果','','份','份',1000) RETURNING id`;
  const [r] = await ctx.sql<{ id: number }[]>`INSERT INTO item_recipes(item_id,version,created_by) VALUES(${id},1,${staff}) RETURNING id`;
  await ctx.sql`INSERT INTO item_recipe_lines(recipe_id,material_id,qty_milli) VALUES(${r!.id},${m!.id},1000)`;
  const [c] = await ctx.sql<{ id: number }[]>`INSERT INTO cost_cards(card_no,board,name,business_date,base_total_cents,client_key,request_hash,created_by,dept,item_id,source_recipe_id,cost_incomplete)
    VALUES ('CB-REVIEW','dining','测试拼盘','2026-01-11',0,gen_random_uuid(),'h',${staff},'kitchen',${id},${r!.id},true) RETURNING id`;
  await ctx.sql`INSERT INTO cost_card_lines(card_id,material_id,material_name,unit,qty_milli,loss_bp,unit_cost_e4,cost_known,line_cents)
    VALUES (${c!.id},${m!.id},'测试水果','份',1000,0,0,false,0)`;
  const get = async (cookie: string) => (await api<CostCard[]>(ctx.app, cookie, 'GET', '/api/erp/cost-cards/cards?date=2026-01-11')).body.find((x) => x.cardNo === 'CB-REVIEW')!;
  const mine = await get(chef);
  expect(mine.legacy).toBe(true);
  expect(mine).not.toHaveProperty('source');
  expect(mine.lines[0]).not.toHaveProperty('materialId');
  const card = await get(ctx.owner);
  const recipe = { itemId: id, recipeId: Number(r!.id) };
  expect(card.source).toEqual({ serviceItemId: id, recipeId: recipe.recipeId, incomplete: true });
  expect(card.lines[0]?.materialId).toBe(Number(m!.id));
  expect(recipeRelation(recipe, card)).toBe('旧卡取自本版配方');
  expect(recipeRelation({ ...recipe, recipeId: null }, card)).toContain('版本不同');
  expect(recipeRelation({ ...recipe, itemId: id + 1 }, card)).toContain('其他销售项目');
  expect(recipeRelation(recipe, { ...card, legacy: false })).toContain('独立原料');
  expect(recipeRelation({ itemId: id, recipeId: null }, { legacy: true, source: { serviceItemId: null, recipeId: null, incomplete: false } })).toContain('未记');
});

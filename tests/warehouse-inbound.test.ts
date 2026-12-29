// 库管按台账入库要能对到唯一的 SKU。旧货入库新建的 SKU 一旦并走就不能再启用，不能把销售待扣料留在它上面。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIn } from '../src/server/modules/inventory/common';
import { processStockUsage } from '../src/server/modules/stock-usage';
import { createStaff } from '../src/server/modules/staff';
import type { Material } from '../src/shared/inventory';
import type { InTransitList } from '../src/shared/inbound';
import { shiftDate } from '../src/shared/labels';
import type { LedgerImportPreview } from '../src/shared/ledger-import';
import type { ServiceItem } from '../src/shared/types';
import { addItem, chargeVisit, checkinTag, payInCash } from './desk-kit';
import { api, login, milli as q, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let keeper: string;
let supplierId: number;
let today: string;
const path = '/api/inventory/ledger/import';
const material = async (code: string, name: string, specification: string, barcode: string) => {
  const r = await api<Material>(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
    code,
    name,
    specification,
    barcode,
    inventoryUnit: '瓶',
    purchaseUnit: '箱',
    purchaseFactorMilli: q(12),
    refPriceCents: 2400,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const stock = async (id: number) => Number((await ctx.sql`SELECT stock_milli FROM materials WHERE id = ${id}`)[0]!.stockMilli);
const ledger = (...rows: string[]) => ({
  fileName: '入库.csv',
  csv: ['序号,日期,供应商,入库,物料名称,规格,物料编号,库存单位,条码,库位', ...rows.map((row, i) => `${i + 1},${today},W-SUP,${row}`)].join('\n'),
});
const preview = async (file: ReturnType<typeof ledger>) => {
  const r = await api<LedgerImportPreview>(ctx.app, keeper, 'POST', `${path}/preview`, file);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  await createStaff(ctx.sql, { username: 'inbound-keeper', displayName: '库管', role: 'backoffice', position: 'finance.keeper', password: PASSWORD, mustChangePassword: false });
  keeper = await login(ctx.app, 'inbound-keeper');
  const supplier = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'W-SUP', name: '入库供应商' });
  expect(supplier.status, JSON.stringify(supplier.body)).toBe(201);
  supplierId = supplier.body.find((s: { code: string }) => s.code === 'W-SUP').id;
});
afterAll(async () => ctx.close());

it('同名另一规格停用后，台账不能把那批货记到仍在用的 SKU，也不能改掉好行的库位', async () => {
  const big = await material('W-BIG', '同名水', '550ml', '69000100001');
  const small = await material('W-SMALL', '同名水', '330ml', '69000100002');
  const file = ledger('2,同名水,550ml,,瓶,,A1', '6,同名水,330ml,,瓶,,A2');
  const before = await preview(file);
  expect(before.rows.map((r) => r.material?.id)).toEqual([big.id, small.id]);
  expect(before.rows[0]!.material).toMatchObject({ code: big.code, specification: '550ml', barcode: big.barcode });
  await ctx.sql`UPDATE materials SET active = false WHERE id = ${small.id}`;
  const p = await preview(file);
  const applied = await api(ctx.app, keeper, 'POST', path, { ...file, clientKey: randomUUID(), previewDigest: p.digest });
  expect({ issues: p.issueCount, status: applied.status, stock: await stock(big.id) }).toEqual({ issues: 1, status: 422, stock: 0 });
  expect(p.rows[1]!.issues.join()).toContain('330ml');
  expect(applied.body.error.code).toBe('IMPORT_INVALID');
  expect((await ctx.sql`SELECT location FROM materials WHERE id = ${big.id}`)[0]!.location).toBe('');
  expect(await stock(small.id)).toBe(0);
});

it('台账逐行核对编号、名称、规格、库存单位、条码和小数位。只填编号或按模板将编号填在名称列也能入库，重提只入一次', async () => {
  const a = await material('W-A', '同名茶', '500ml', '69000100003');
  const b = await material('W-B', '同名茶', '250ml', '69000100004');
  await ctx.sql`UPDATE materials SET former_codes = '{W-OLD}' WHERE id = ${b.id}`;
  const p = await preview(ledger('1,同名茶', '1,果汁,,W-A', '1,同名茶,250ml,W-A', '1,同名茶,500ml,W-A,箱', '1,同名茶,500ml,W-A,瓶,69000100004', '1.5,同名茶,500ml'));
  expect(p.rows.map((r) => r.issues.join())).toEqual(['同名茶', '果汁', '250ml', '箱', '条码', '小数'].map((text) => expect.stringContaining(text)));
  const file = ledger('2,,,W-A', '3,w-old,,,瓶,69000100004');
  const before = await preview(file);
  await ctx.sql`UPDATE materials SET specification = '600ml' WHERE id = ${a.id}`;
  const stale = await api(ctx.app, keeper, 'POST', path, { ...file, clientKey: randomUUID(), previewDigest: before.digest });
  expect(stale.body.error.code).toBe('IMPORT_STALE');
  expect(await stock(a.id)).toBe(0);
  expect(await stock(b.id)).toBe(0);
  const valid = await preview(file);
  expect(valid.rows.map((r) => r.issues)).toEqual([[], []]);
  const payload = { ...file, clientKey: randomUUID(), previewDigest: valid.digest };
  const send = () => api(ctx.app, keeper, 'POST', path, payload);
  const results = await Promise.all([send(), send()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
  expect(await stock(a.id)).toBe(q(2));
  expect(await stock(b.id)).toBe(q(3));
});

it('编号不分大小写查找时，不能在不同 SKU 里任选一个，也不能把另一件的名称认成编号', async () => {
  await material('W-CASE', '大号水壶', '2L', '69000100007');
  await material('w-case', '小号水壶', '1L', '69000100008');
  await material('W-CUP', '保温杯', '300ml', '69000100009');
  await material('W-NAME', 'W-CUP', '杯套', '69000100010');
  const p = await preview(ledger('1,,,W-CASE', '1,w-case', '1,W-CUP', '1,W-CUP,杯套,W-NAME'));
  expect(p.rows.map((r) => r.issues.length)).toEqual([1, 1, 1, 0]);
  expect(p.rows[3]!.material?.code).toBe('W-NAME');
});

const setRecipe = async (itemId: number, expectedVersion: number, materialId: number) => {
  const r = await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/recipes/${itemId}`, { expectedVersion, lines: [{ materialId, qtyMilli: q(1) }] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

async function sell(itemId: number, quantity: number, prefix: string) {
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix, from: 1, to: 1, width: 3, zone: 'male' })).status).toBe(200);
  const visit = await checkinTag(ctx, `${prefix}001`);
  await chargeVisit(ctx, visit.id, [{ itemId, quantity }], 500 * quantity);
  await payInCash(ctx, [visit.id]);
}

it('旧货已售，换配方后也要等原 SKU 扣料完再合并。只转剩余库存，重跑扣料不再扣', async () => {
  const into = await material('W-TARGET', '标准瓶装水', '500ml', '69000100005');
  const created = await api(ctx.app, keeper, 'POST', '/api/inventory/old-stock', {
    clientKey: randomUUID(),
    fileName: '',
    rows: [{ row: 1, name: '旧仓待整理饮品', materialId: null, spec: '500ml', unit: '瓶', qtyMilli: q(10), categoryId: null, location: '', date: null, priceE4: null, again: false }],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const from = created.body.made[0].id as number;
  const itemId = await addItem(ctx, { name: '零售瓶装水', category: '零售', price: 500 });
  await setRecipe(itemId, 0, from);
  await sell(itemId, 3, 'W');
  await setRecipe(itemId, 1, into.id);
  const merge = () => api(ctx.app, ctx.owner, 'POST', `/api/inventory/materials/${from}/merge`, { clientKey: randomUUID(), intoId: into.id });
  const first = await merge();
  expect({ status: first.status, remaining: await stock(from), target: await stock(into.id) }).toEqual({ status: 422, remaining: q(10), target: 0 });
  expect(first.body.error).toMatchObject({ code: 'MERGE_IN_USE', message: expect.stringContaining('待扣料') });
  expect(await processStockUsage(ctx)).toMatchObject({ docs: 1, lines: 1, blocked: 0 });
  expect(await stock(from)).toBe(q(7));
  expect((await merge()).status).toBe(201);
  expect(await processStockUsage(ctx)).toMatchObject({ docs: 0, lines: 0, blocked: 0 });
  expect(await stock(from)).toBe(0);
  expect(await stock(into.id)).toBe(q(7));
});

it('采购 1 箱 12 瓶，实收 8、待判 4。零售 SKU 的配方需要 9 瓶，补齐再扣，先进先出只剩第二批 3 瓶', async () => {
  const m = await material('W-JUICE', '橙汁原料', '200ml', '69000100006');
  const order = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
    clientKey: randomUUID(),
    supplierId,
    orderDate: today,
    approveNow: true,
    lines: [{ materialId: m.id, purchaseQtyMilli: q(1), priceCents: 2400 }],
  });
  expect(order.status, JSON.stringify(order.body)).toBe(201);
  const po = order.body.po;
  const poLineId = po.lines[0].id;
  const receive = async (batchNo: string, accepted: number, hold: number) => {
    const r = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'receipt',
      docDate: today,
      supplierId,
      purchaseOrderId: po.id,
      lines: [{ materialId: m.id, barcode: m.barcode, poLineId, deliveredMilli: q(accepted + hold), acceptedMilli: q(accepted), holdMilli: q(hold), batchNo, expiresOn: shiftDate(today, 20) }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.doc).toMatchObject({ status: 'confirmed', amountCents: 200 * accepted });
  };
  const transit = async () => {
    const r = await api<InTransitList>(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=0');
    return r.body.lines.find((l) => l.poLineId === poLineId);
  };
  const lots = async () => (await api(ctx.app, keeper, 'GET', `/api/inventory/materials/${m.id}/card`)).body.expiryLots;
  await receive('A', 8, 4);
  expect(await transit()).toMatchObject({ orderedMilli: q(12), receivedMilli: q(8), remainingMilli: q(4) });
  expect(await lots()).toEqual([expect.objectContaining({ batchNo: 'A', remainingMilli: q(8) })]);

  const itemId = await addItem(ctx, { name: '零售橙汁', category: '零售', price: 500 });
  const catalog = await api<{ items: ServiceItem[] }>(ctx.app, ctx.clerk, 'GET', '/api/catalog');
  expect(catalog.body.items.find((i) => i.id === itemId)?.skuCode).toMatch(/^SP\d+$/);
  await setRecipe(itemId, 0, m.id);
  await sell(itemId, 9, 'J');
  expect(await processStockUsage(ctx)).toMatchObject({ docs: 0, blocked: 1 });
  expect(await stock(m.id)).toBe(q(8));

  await receive('B', 4, 0);
  expect(await transit()).toBeUndefined();
  expect(await processStockUsage(ctx)).toMatchObject({ docs: 1, lines: 1, blocked: 0 });
  expect(await stock(m.id)).toBe(q(3));
  expect(await lots()).toEqual([expect.objectContaining({ batchNo: 'B', remainingMilli: q(3) })]);
  const moves = await ctx.sql`SELECT qty_delta_milli FROM stock_moves WHERE material_id = ${m.id} ORDER BY id`;
  expect(moves.map((r) => Number(r.qtyDeltaMilli))).toEqual([q(8), q(4), -q(9)]);
});

it('前面有两千行已终止，也能看到后面的在途物品，按剩余数量显示', async () => {
  const m = await material('W-LATE', '晚到的茶', '800ml', '69000100011');
  const [po] = await ctx.sql`INSERT INTO purchase_orders(doc_no, supplier_id, status, order_date, expected_date, created_by, is_synthetic)
    VALUES ('W-TRANSIT', ${supplierId}, 'draft', ${today}, ${today}, ${ctx.ownerId}, true) RETURNING id`;
  await ctx.sql`INSERT INTO purchase_order_lines(po_id,line_no,material_id,purchase_qty_milli,purchase_unit,inventory_unit,factor_milli,base_qty_milli,price_cents,amount_cents,stopped_milli)
    SELECT ${po!.id}, i, ${m.id}, 1000, '箱', '瓶', 12000, 12000, 2400, 2400, CASE WHEN i<=2000 THEN 12000 ELSE 3000 END FROM generate_series(1,2001) i`;
  await ctx.sql`UPDATE purchase_orders SET status = 'approved', approved_by = ${ctx.ownerId}, approved_at=now() WHERE id = ${po!.id}`;
  const r = await api<InTransitList>(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=0');
  expect(r.status).toBe(200);
  expect(r.body.lines.filter((l) => l.materialId === m.id)).toEqual([expect.objectContaining({ remainingMilli: q(9) })]);
});

it('在途翻页期间前一行终止，下一页不漏行', async () => {
  const m = await material('W-MORE', '在途饮料', '600ml', '69000100012');
  const [po] = await ctx.sql`INSERT INTO purchase_orders(doc_no,supplier_id,status,order_date,expected_date,created_by,is_synthetic)
    VALUES ('W-MORE-PO',${supplierId},'draft',${today},${shiftDate(today, -1)},${ctx.ownerId},true) RETURNING id`;
  const rows = await ctx.sql`INSERT INTO purchase_order_lines(po_id,line_no,material_id,purchase_qty_milli,purchase_unit,inventory_unit,factor_milli,base_qty_milli,price_cents,amount_cents)
    SELECT ${po!.id}, i, ${m.id}, 1000, '箱', '瓶', 12000, 12000, 2400, 2400 FROM generate_series(1,3) i RETURNING id,line_no`;
  await ctx.sql`UPDATE purchase_orders SET status='approved',approved_by=${ctx.ownerId},approved_at=now() WHERE id=${po!.id}`;
  const first = await api<InTransitList>(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=0&limit=2');
  expect(first.body.lines).toHaveLength(2);
  expect(first.body.nextCursor).toBe(first.body.lines[1]!.poLineId);
  await ctx.sql`UPDATE purchase_order_lines SET stopped_milli=base_qty_milli WHERE id=${first.body.lines[0]!.poLineId}`;
  const last = await api<InTransitList>(ctx.app, keeper, 'GET', `/api/inventory/in-transit?days=0&before=${first.body.nextCursor}`);
  expect(last.body.nextCursor).toBeNull();
  const all = [...first.body.lines, ...last.body.lines].filter((l) => l.materialId === m.id);
  expect(all.map((l) => l.poLineId)).toEqual(rows.sort((a, b) => a.lineNo - b.lineNo).map((l) => Number(l.id)));
});

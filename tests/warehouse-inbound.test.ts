// 库管按台账入库要能对到唯一的 SKU。旧货入库新建的 SKU 一旦并走就不能再启用，不能把销售待扣料留在它上面。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIn } from '../src/server/modules/inventory/common';
import { processStockUsage } from '../src/server/modules/stock-usage';
import { createStaff } from '../src/server/modules/staff';
import type { Material } from '../src/shared/inventory';
import type { InTransitList } from '../src/shared/inbound';
import { shiftDate } from '../src/shared/labels';
import type { ServiceItem } from '../src/shared/types';
import { addItem, chargeVisit, checkinTag, payInCash } from './desk-kit';
import { api, login, milli as q, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let keeper: string;
let supplierId: number;
let today: string;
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

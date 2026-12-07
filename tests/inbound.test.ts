// 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md，迁移 930、931）：
//   · 货架档案：按仓新增、同仓编码不重复、停用（只停用不删除）
//   · P02：不关联采购单手工添加物品入库；关联采购单后改数量、删一行、追加采购单以外的物品，按实际入库为准；
//     每行记仓库 + 货架，货架要属于这张单进的仓、在用；这个仓有货架时每行必选；按货架看库存（先进先出推算）
//   · P03：一次保存多行；有一行缺货架或条码与档案不一致时整单不保存、列出行号、库存不变

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CENTRAL_WAREHOUSE_ID } from '../src/shared/inventory';
import { todayIn } from '../src/server/modules/inventory/common';
import { docRequestHashes, parseDocRequest } from '../src/server/modules/inventory/docs';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold } from './helpers';

let ctx: TestContext;
let keeper: string;
let today: string;
let supplierId: number;
let deptWarehouseId: number;
let departmentId: number;
const q = (n: number) => Math.round(n * 1000);
const mats: { id: number; code: string; barcode: string }[] = [];
let shelfA: number;
let shelfB: number;
let shelfDept: number;

const stock = async (id: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${id}`)[0]!.s);
const docCount = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM inv_docs WHERE doc_type = 'receipt'`)[0]!.n);

async function material(code: string, barcode: string) {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
    code,
    name: `入库测试${code}`,
    inventoryUnit: '瓶',
    purchaseUnit: '瓶',
    purchaseFactorMilli: q(1),
    barcode,
  });
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.id as number, code, barcode };
}

const line = (m: { id: number }, over: Record<string, unknown> = {}) => ({ materialId: m.id, deliveredMilli: q(2), acceptedMilli: q(2), priceCents: 300, shelfId: shelfA, ...over });
const directReceipt = (lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  api(ctx.app, keeper, 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId, direct: true, lines, ...extra });

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  await createStaff(ctx.sql, { username: 'keeper', displayName: '物资小林', role: 'backoffice', duties: ['stock'], password: PASSWORD, mustChangePassword: false });
  keeper = await login(ctx.app, 'keeper');
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S001', name: '合成供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'S001').id;
  const d = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: '入库测试部' });
  departmentId = d.body.find((x: { name: string }) => x.name === '入库测试部').id;
  deptWarehouseId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${departmentId}`)[0]!.id);
  for (let i = 1; i <= 6; i++) mats.push(await material(`IN00${i}`, `69000000000${i}`));
});
afterAll(async () => ctx.close());

describe('货架档案', () => {
  it('按仓新增、同仓编码不分大小写不重复、别的仓可以同名；没有维护档案权限的不能加；停用以后不在默认列表里', async () => {
    const add = (body: Record<string, unknown>, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', '/api/inventory/shelves', body);
    expect((await add({ warehouseId: CENTRAL_WAREHOUSE_ID, code: 'J-1', name: '干货区' })).status).toBe(200);
    expect((await add({ warehouseId: CENTRAL_WAREHOUSE_ID, code: 'J-2' })).status).toBe(200);
    expect((await add({ warehouseId: deptWarehouseId, code: 'J-1' })).status).toBe(200);
    const dup = await add({ warehouseId: CENTRAL_WAREHOUSE_ID, code: 'j-1' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('SHELF_EXISTS');
    expect((await add({ warehouseId: CENTRAL_WAREHOUSE_ID, code: 'K-9' }, keeper)).status).toBe(403);
    expect((await add({ warehouseId: CENTRAL_WAREHOUSE_ID, code: '' })).status).toBe(400);
    expect((await add({ warehouseId: CENTRAL_WAREHOUSE_ID, code: 'X'.repeat(21) })).status).toBe(400);

    const list = (await api(ctx.app, keeper, 'GET', '/api/inventory/shelves')).body as { id: number; warehouseId: number; code: string; name: string; warehouseName: string }[];
    shelfA = list.find((x) => x.warehouseId === CENTRAL_WAREHOUSE_ID && x.code === 'J-1')!.id;
    shelfB = list.find((x) => x.warehouseId === CENTRAL_WAREHOUSE_ID && x.code === 'J-2')!.id;
    shelfDept = list.find((x) => x.warehouseId === deptWarehouseId)!.id;
    expect(list.find((x) => x.id === shelfA)!.name).toBe('干货区');
    expect(list.find((x) => x.id === shelfA)!.warehouseName).toBeTruthy();

    // 停用、启用（只停用不删除）
    const k = await add({ warehouseId: CENTRAL_WAREHOUSE_ID, code: 'K-1' });
    const shelfK = (k.body as { id: number; code: string; warehouseId: number }[]).find((x) => x.code === 'K-1' && x.warehouseId === CENTRAL_WAREHOUSE_ID)!.id;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/inventory/shelves/${shelfK}`, { code: 'K-1', name: '', active: false })).status).toBe(200);
    expect(((await api(ctx.app, keeper, 'GET', '/api/inventory/shelves')).body as { id: number }[]).some((x) => x.id === shelfK)).toBe(false);
    expect(((await api(ctx.app, keeper, 'GET', '/api/inventory/shelves?all=1')).body as { id: number }[]).some((x) => x.id === shelfK)).toBe(true);
    const off = await directReceipt([line(mats[0]!, { shelfId: shelfK })]);
    expect(off.body.error.code).toBe('RECEIPT_LINE_INVALID');
    expect(off.body.error.message).toContain('已停用');
    await expect(ctx.sql`DELETE FROM warehouse_shelves WHERE id = ${shelfK}`).rejects.toThrow();
  });
});

describe('P02 采购单选填、每行仓库 + 货架', () => {
  it('不关联采购单手工添加 2 件物品入库：每行记下货架，详情读回仓库与货架，库存增加', async () => {
    const [a, b] = [mats[0]!, mats[1]!];
    const before = [await stock(a.id), await stock(b.id)];
    const res = await directReceipt([line(a, { shelfId: shelfA, deliveredMilli: q(3), acceptedMilli: q(3) }), line(b, { shelfId: shelfB, warehouseId: CENTRAL_WAREHOUSE_ID })]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.doc.status).toBe('confirmed');
    expect(res.body.doc.lines.map((l: { shelfId: number; shelfCode: string }) => [l.shelfId, l.shelfCode])).toEqual([
      [shelfA, 'J-1'],
      [shelfB, 'J-2'],
    ]);
    expect(await stock(a.id)).toBe(before[0]! + q(3));
    expect(await stock(b.id)).toBe(before[1]! + q(2));
    // 台账留痕：流水记着单号、物品、数量、经办人，货架在单据行上
    const moves = await ctx.sql<{ shelfId: number; operatorId: number; qty: number }[]>`
      SELECT l.shelf_id, sm.operator_id, sm.qty_delta_milli AS qty FROM stock_moves sm JOIN inv_doc_lines l ON l.id = sm.doc_line_id
      WHERE sm.doc_id = ${res.body.doc.id} ORDER BY sm.id`;
    expect(moves.map((m) => Number(m.shelfId))).toEqual([shelfA, shelfB]);
    expect(moves.every((m) => Number(m.operatorId) > 0)).toBe(true);
    // 生效以后货架不能改（明细守护）
    await expect(ctx.sql`UPDATE inv_doc_lines SET shelf_id = ${shelfB} WHERE doc_id = ${res.body.doc.id} AND shelf_id = ${shelfA}`).rejects.toThrow();
  });

  it('这个仓有货架时每行必选；货架不属于这张单的仓、仓库与单据不一致都拒收，整单不保存并列出行号', async () => {
    const n = await docCount();
    const missing = await directReceipt([line(mats[0]!), line(mats[1]!, { shelfId: null })]);
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('RECEIPT_LINE_INVALID');
    expect(missing.body.error.details.rows).toEqual([2]);
    expect(missing.body.error.message).toContain('第 2 行未选货架');
    const other = await directReceipt([line(mats[0]!, { shelfId: shelfDept })]);
    expect(other.body.error.message).toContain('不属于所选仓库');
    const wrongWh = await directReceipt([line(mats[0]!, { warehouseId: deptWarehouseId })]);
    expect(wrongWh.body.error.message).toContain('仓库与这张单进的仓不一致');
    expect(await docCount()).toBe(n);
  });

  it('关联采购单：改一行数量、删一行、追加 1 行采购单以外的物品，保存以实际入库为准；追加的行不占采购单的未到数量', async () => {
    const [a, b, c] = [mats[2]!, mats[3]!, mats[4]!];
    const po = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
      clientKey: randomUUID(),
      supplierId,
      orderDate: today,
      approveNow: true,
      lines: [
        { materialId: a.id, purchaseQtyMilli: q(10), priceCents: 500 },
        { materialId: b.id, purchaseQtyMilli: q(10), priceCents: 600 },
      ],
    });
    expect(po.status, JSON.stringify(po.body)).toBe(201);
    const poLines = po.body.po.lines as { id: number; materialId: number }[];
    const before = [await stock(a.id), await stock(b.id), await stock(c.id)];
    const res = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'receipt',
      docDate: today,
      supplierId,
      purchaseOrderId: po.body.po.id,
      lines: [
        // 采购单的第一行：数量从 10 改成 4
        { materialId: a.id, poLineId: poLines.find((l) => l.materialId === a.id)!.id, deliveredMilli: q(4), acceptedMilli: q(4), shelfId: shelfA },
        // 第二行删掉不收；追加采购单以外的物品，按手填单价
        { materialId: c.id, poLineId: null, deliveredMilli: q(5), acceptedMilli: q(5), priceCents: 250, shelfId: shelfB },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.doc.status).toBe('confirmed');
    // 物资经办看不到单价（8.3.14 FR-08），金额从库里读
    expect(Number((await ctx.sql<{ a: number }[]>`SELECT amount_cents AS a FROM inv_docs WHERE id = ${res.body.doc.id}`)[0]!.a)).toBe(4 * 500 + 5 * 250);
    expect(await stock(a.id)).toBe(before[0]! + q(4));
    expect(await stock(b.id)).toBe(before[1]!);
    expect(await stock(c.id)).toBe(before[2]! + q(5));
    // 采购单的未到数量只按采购单行算：第一行还差 6，第二行还差 10
    const got = (await api(ctx.app, ctx.owner, 'GET', `/api/purchase-orders/${po.body.po.id}`)).body;
    const pl = (got.po ?? got).lines as { materialId: number; receivedMilli: number }[];
    expect(pl.find((l) => l.materialId === a.id)!.receivedMilli).toBe(q(4));
    expect(pl.find((l) => l.materialId === b.id)!.receivedMilli).toBe(0);
    // 追加的行没写单价拒收
    const noPrice = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'receipt',
      docDate: today,
      supplierId,
      purchaseOrderId: po.body.po.id,
      lines: [{ materialId: c.id, poLineId: null, deliveredMilli: q(1), acceptedMilli: q(1), shelfId: shelfB }],
    });
    expect(noPrice.status).toBe(400);
  });
});

describe('P03 批量入库与逐行校验', () => {
  it('连续录入 5 条一次保存：5 条明细、库存同步增加；其中 1 条缺货架时整单失败、库存不动；条码与档案不一致的列出行号', async () => {
    const five = mats.slice(0, 5);
    const before = await Promise.all(five.map((m) => stock(m.id)));
    const n = await docCount();
    const bad = await directReceipt(five.map((m, i) => line(m, { shelfId: i === 3 ? null : shelfA, barcode: m.barcode })));
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.rows).toEqual([4]);
    expect(await docCount()).toBe(n);
    expect(await Promise.all(five.map((m) => stock(m.id)))).toEqual(before);

    const wrongCode = await directReceipt(five.map((m, i) => line(m, { barcode: i === 1 ? mats[5]!.barcode : m.barcode, shelfId: i === 4 ? null : shelfA })));
    expect(wrongCode.body.error.details.rows).toEqual([2, 5]);
    expect(wrongCode.body.error.message).toContain('与物料档案不一致');
    expect(await docCount()).toBe(n);

    // 同一物品扫两次：再增一行（可以放不同货架）
    const ok = await directReceipt([...five.map((m) => line(m, { barcode: m.barcode })), line(five[0]!, { shelfId: shelfB, barcode: five[0]!.barcode })]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.doc.lines).toHaveLength(6);
    expect(await Promise.all(five.map((m) => stock(m.id)))).toEqual(before.map((b, i) => b + q(i === 0 ? 4 : 2)));
  });

  it('原样重提认得出：没填货架、条码的请求摘要与升级前一样', () => {
    const raw = { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId, direct: true, lines: [{ materialId: 1, deliveredMilli: q(1), acceptedMilli: q(1), priceCents: 100 }] };
    const parsed = parseDocRequest(raw);
    const now = docRequestHashes(parsed.body, parsed.meta).requestHash;
    const legacy = docRequestHashes(
      {
        ...parsed.body,
        lines: parsed.body.lines.map((l) => {
          const { shelfId: _s, warehouseId: _w, barcode: _b, ...rest } = l as Record<string, unknown>;
          return rest;
        }),
      } as typeof parsed.body,
      parsed.meta,
    ).requestHash;
    expect(now).toBe(legacy);
  });
});

describe('按货架看库存（先进先出推算）', () => {
  it('结存从最近的入库往前分给各次入库的货架；出库以后先扣早的；没记货架的老结存算未指定；合计等于结存', async () => {
    const m = await material('IN099', '690000000099');
    // 期初 3（没有货架）→ 收 10 到 J-1 → 收 5 到 J-2 → 领料 8 到部门
    const opening = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'opening',
      docDate: today,
      lines: [{ materialId: m.id, qtyMilli: q(3) }],
      approveNow: true,
    });
    expect(opening.status, JSON.stringify(opening.body)).toBe(201);
    expect((await directReceipt([line(m, { deliveredMilli: q(10), acceptedMilli: q(10), shelfId: shelfA })])).status).toBe(201);
    expect((await directReceipt([line(m, { deliveredMilli: q(5), acceptedMilli: q(5), shelfId: shelfB })])).status).toBe(201);
    const view = async (shelfId?: number) =>
      (await api(ctx.app, keeper, 'GET', `/api/inventory/shelf-stock?warehouseId=${CENTRAL_WAREHOUSE_ID}${shelfId ? `&shelfId=${shelfId}` : ''}`)).body as {
        materialId: number;
        shelfId: number | null;
        qtyMilli: number;
      }[];
    const mine = async () => (await view()).filter((r) => r.materialId === m.id);
    expect(await mine()).toEqual([
      { materialId: m.id, shelfId: null, qtyMilli: q(3) },
      { materialId: m.id, shelfId: shelfA, qtyMilli: q(10) },
      { materialId: m.id, shelfId: shelfB, qtyMilli: q(5) },
    ]);
    const issue = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'issue',
      docDate: today,
      departmentId,
      handler: '小王',
      lines: [{ materialId: m.id, qtyMilli: q(8) }],
    });
    expect(issue.status, JSON.stringify(issue.body)).toBe(201);
    const after = await mine();
    expect(after).toEqual([
      { materialId: m.id, shelfId: shelfA, qtyMilli: q(5) },
      { materialId: m.id, shelfId: shelfB, qtyMilli: q(5) },
    ]);
    expect(after.reduce((s, r) => s + r.qtyMilli, 0)).toBe(await stock(m.id));
    // 按货架筛选：只看 J-2
    expect((await view(shelfB)).filter((r) => r.materialId === m.id)).toEqual([{ materialId: m.id, shelfId: shelfB, qtyMilli: q(5) }]);
    // 部门小仓：领进来的没有货架，算未指定
    const dept = (await api(ctx.app, keeper, 'GET', `/api/inventory/shelf-stock?warehouseId=${deptWarehouseId}`)).body as { materialId: number; shelfId: number | null; qtyMilli: number }[];
    expect(dept.filter((r) => r.materialId === m.id)).toEqual([{ materialId: m.id, shelfId: null, qtyMilli: q(8) }]);
  });
});

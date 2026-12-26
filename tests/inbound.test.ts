// 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md，迁移 950、951）：
//   · P02：不关联采购单手工添加物品入库；关联采购单后改数量、删一行、追加采购单以外的物品，按实际入库为准；
//     每行记仓库 + 货架位置（一段说明文字，店主 2026-12-08：不建货架档案）；仓库要是这张单进的仓；收货页带的每行货架位置必填；
//     按货架看库存（先进先出推算）
//   · P03：一次保存多行；有一行条码与档案不一致或仓库不对时整单不保存、列出行号、库存不变

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { CENTRAL_WAREHOUSE_ID } from '../src/shared/inventory';
import { todayIn } from '../src/server/modules/inventory/common';
import { docRequestHashes, parseDocRequest } from '../src/server/modules/inventory/docs';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold, milli as q } from './helpers';

let ctx: TestContext;
let keeper: string;
let today: string;
let supplierId: number;
let deptWarehouseId: number;
let departmentId: number;
const mats: { id: number; code: string; barcode: string }[] = [];
const shelfA = 'J-1 干货区';
const shelfB = '冷库二层';

const stock = async (id: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${id}`)[0]!.s);
const docCount = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM inv_docs WHERE doc_type = 'receipt'`)[0]!.n);

// 参考价 3 元（店主 2026-12-13 起库管不带单价，没有采购单的行按物料参考价入账，docs/ERP_SUPPLY_1209.md 第 22 节）
async function material(code: string, barcode: string, refPriceCents: number | null = 300) {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
    code,
    name: `入库测试${code}`,
    inventoryUnit: '瓶',
    purchaseUnit: '瓶',
    purchaseFactorMilli: q(1),
    barcode,
    refPriceCents,
  });
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.id as number, code, barcode };
}

const line = (m: { id: number }, over: Record<string, unknown> = {}) => ({ materialId: m.id, deliveredMilli: q(2), acceptedMilli: q(2), shelf: shelfA, ...over });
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

describe('P02 采购单选填、每行仓库 + 货架', () => {
  it('不关联采购单手工添加 2 件物品入库：每行记下货架位置，详情读回，库存增加', async () => {
    const [a, b] = [mats[0]!, mats[1]!];
    const before = [await stock(a.id), await stock(b.id)];
    const res = await directReceipt([line(a, { shelf: `  ${shelfA} `, deliveredMilli: q(3), acceptedMilli: q(3) }), line(b, { shelf: shelfB, warehouseId: CENTRAL_WAREHOUSE_ID })]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.doc.status).toBe('confirmed');
    // 首尾空格去掉
    expect(res.body.doc.lines.map((l: { shelf: string }) => l.shelf)).toEqual([shelfA, shelfB]);
    expect(await stock(a.id)).toBe(before[0]! + q(3));
    expect(await stock(b.id)).toBe(before[1]! + q(2));
    // 台账留痕：流水记着单号、物品、数量、经办人，货架在单据行上
    const moves = await ctx.sql<{ shelf: string; operatorId: number; qty: number }[]>`
      SELECT l.shelf, sm.operator_id, sm.qty_delta_milli AS qty FROM stock_moves sm JOIN inv_doc_lines l ON l.id = sm.doc_line_id
      WHERE sm.doc_id = ${res.body.doc.id} ORDER BY sm.id`;
    expect(moves.map((m) => m.shelf)).toEqual([shelfA, shelfB]);
    expect(moves.every((m) => Number(m.operatorId) > 0)).toBe(true);
    // 生效以后货架不能改（明细守护）
    await expect(ctx.sql`UPDATE inv_doc_lines SET shelf = ${shelfB} WHERE doc_id = ${res.body.doc.id} AND shelf = ${shelfA}`).rejects.toThrow();
    // 最多 40 个字（服务端与库里的约束都拦）
    expect((await directReceipt([line(a, { shelf: '位'.repeat(41) })])).status).toBe(400);
    const [check] = await ctx.sql<{ convalidated: boolean; def: string }[]>`
      SELECT convalidated, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'inv_doc_lines_shelf_len'`;
    expect(check).toEqual({ convalidated: true, def: expect.stringContaining('char_length(shelf) <= 40') });
  });

  it('货架位置选填（店主 2026-12-08）：空白记空；仓库与单据不一致拒收，整单不保存并列出行号；没带这一项的旧调用照旧能收', async () => {
    const blank = await directReceipt([line(mats[0]!), line(mats[1]!, { shelf: '   ' })]);
    expect(blank.status, JSON.stringify(blank.body)).toBe(201);
    expect(blank.body.doc.lines.map((l: { shelf: string }) => l.shelf)).toEqual([shelfA, '']);
    const n = await docCount();
    // 表头选了入库仓库、某行写了别的仓：拒收（表头不选、逐行选仓的按仓拆成几张，店主 2026-12-12，tests/receipt-batch.test.ts）
    const wrongWh = await directReceipt([line(mats[0]!), line(mats[1]!, { warehouseId: CENTRAL_WAREHOUSE_ID })], { warehouseId: deptWarehouseId });
    expect(wrongWh.status).toBe(422);
    expect(wrongWh.body.error.code).toBe('RECEIPT_LINE_INVALID');
    expect(wrongWh.body.error.details.rows).toEqual([2]);
    expect(wrongWh.body.error.message).toContain('第 2 行仓库与这张单进的仓不一致');
    expect(await docCount()).toBe(n);
    // 台账导入、升级前的页面不带货架位置：记空
    const legacy = await directReceipt([{ materialId: mats[0]!.id, deliveredMilli: q(1), acceptedMilli: q(1) }]);
    expect(legacy.status, JSON.stringify(legacy.body)).toBe(201);
    expect(legacy.body.doc.lines[0].shelf).toBe('');
  });

  test('关联采购单后修改原行或新增行', async ({ step }) => {
    await step('关联采购单：改一行数量、删一行、追加 1 行采购单以外的物品，保存以实际入库为准；追加的行不占采购单的未到数量', async () => {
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
      // 追加的行库管不带单价，按物料参考价入账：这里的参考价 2.5 元
      await ctx.sql`UPDATE materials SET ref_price_cents = 250 WHERE id = ${c.id}`;
      const res = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'receipt',
        docDate: today,
        supplierId,
        purchaseOrderId: po.body.po.id,
        lines: [
          // 采购单的第一行：数量从 10 改成 4
          { materialId: a.id, poLineId: poLines.find((l) => l.materialId === a.id)!.id, deliveredMilli: q(4), acceptedMilli: q(4), shelf: shelfA },
          // 第二行删掉不收；追加采购单以外的物品，按参考价
          { materialId: c.id, poLineId: null, deliveredMilli: q(5), acceptedMilli: q(5), shelf: shelfB },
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
      // 追加的行没写单价（店主 2026-12-13，docs/ERP_SUPPLY_1209.md 第 22 节：登记收货的页面不填单价）：物料没有参考价的拒收，不按 0 入账（原来一律 400）
      await ctx.sql`UPDATE materials SET ref_price_cents = NULL WHERE id = ${c.id}`;
      const extra = () =>
        api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
          clientKey: randomUUID(),
          docType: 'receipt',
          docDate: today,
          supplierId,
          purchaseOrderId: po.body.po.id,
          lines: [{ materialId: c.id, poLineId: null, deliveredMilli: q(1), acceptedMilli: q(1), shelf: shelfB }],
        });
      const noPrice = await extra();
      expect(noPrice.status).toBe(422);
      expect(noPrice.body.error.code).toBe('RECEIPT_PRICE_UNKNOWN');
      // 有参考价的按参考价入账
      await ctx.sql`UPDATE materials SET ref_price_cents = 300 WHERE id = ${c.id}`;
      const byRef = await extra();
      expect(byRef.status, JSON.stringify(byRef.body)).toBe(201);
      expect(Number((await ctx.sql<{ a: number }[]>`SELECT amount_cents AS a FROM inv_docs WHERE id = ${byRef.body.doc.id}`)[0]!.a)).toBe(300);
    });

    // 重点观察：关联采购单另加的行绕过库管入库开关与采购单控量控价；到期 2027-03-09；来源 Issue #332 ib7-po-extra-line-bypasses-direct-receipt-off-and-po-limits
    await step('关联采购单另加的行（基线 #332）：不能是采购单里有的物料（绕过采购单价与未到数量）；库管入库关掉后不能另加；采购单带出的行照收', async () => {
      const [a, c] = [mats[0]!, mats[5]!];
      const po = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId,
        orderDate: today,
        approveNow: true,
        lines: [{ materialId: a.id, purchaseQtyMilli: q(10), priceCents: 500 }],
      });
      expect(po.status, JSON.stringify(po.body)).toBe(201);
      const poLineA = (po.body.po.lines as { id: number; materialId: number }[]).find((l) => l.materialId === a.id)!.id;
      const post = (lines: Record<string, unknown>[]) =>
        api(ctx.app, keeper, 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId, purchaseOrderId: po.body.po.id, lines });
      const fromPo = (n: number) => ({ materialId: a.id, poLineId: poLineA, deliveredMilli: q(n), acceptedMilli: q(n), shelf: shelfA });
      const n = await docCount();
      const before = await stock(a.id);
      // 采购单的物料另加一行（数量超过采购单，不按采购单价）——拒收，整单不保存
      const dup = await post([fromPo(10), { materialId: a.id, poLineId: null, deliveredMilli: q(20), acceptedMilli: q(20), shelf: shelfB }]);
      expect(dup.status, JSON.stringify(dup.body)).toBe(422);
      expect(dup.body.error.code).toBe('PO_LINE_REQUIRED');
      const only = await post([{ materialId: a.id, poLineId: null, deliveredMilli: q(30), acceptedMilli: q(30), shelf: shelfB }]);
      expect(only.body.error.code).toBe('PO_LINE_REQUIRED');
      expect(await docCount()).toBe(n);
      expect(await stock(a.id)).toBe(before);

      const settings = (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/settings')).body;
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...settings, directReceipt: false })).body.directReceipt).toBe(false);
      try {
        // 库管入库关着：采购单以外的物品不能另加
        const extra = await post([fromPo(2), { materialId: c.id, poLineId: null, deliveredMilli: q(1), acceptedMilli: q(1), shelf: shelfB }]);
        expect(extra.status, JSON.stringify(extra.body)).toBe(422);
        expect(extra.body.error.code).toBe('DIRECT_RECEIPT_OFF');
        expect(await docCount()).toBe(n);
        // 只收采购单带出的行照旧
        const ok = await post([fromPo(2)]);
        expect(ok.status, JSON.stringify(ok.body)).toBe(201);
        expect(await stock(a.id)).toBe(before + q(2));
      } finally {
        await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...settings, directReceipt: true });
      }
    });
  });
});

test('P03 批量入库与逐行校验', async ({ step }) => {
  await step('连续录入 5 条一次保存：5 条明细、库存同步增加；其中 1 条条码与档案不一致时整单失败、库存不动；几行有问题一起列出行号', async () => {
    const five = mats.slice(0, 5);
    const before = await Promise.all(five.map((m) => stock(m.id)));
    const n = await docCount();
    const bad = await directReceipt(five.map((m, i) => line(m, { barcode: i === 3 ? mats[5]!.barcode : m.barcode })));
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.rows).toEqual([4]);
    expect(await docCount()).toBe(n);
    expect(await Promise.all(five.map((m) => stock(m.id)))).toEqual(before);

    const wrongCode = await directReceipt(
      five.map((m, i) => line(m, { barcode: i === 1 ? mats[5]!.barcode : m.barcode, ...(i === 4 ? { warehouseId: CENTRAL_WAREHOUSE_ID } : {}) })),
      { warehouseId: deptWarehouseId },
    );
    expect(wrongCode.body.error.details.rows).toEqual([2, 5]);
    expect(wrongCode.body.error.message).toContain('与物料档案不一致');
    expect(wrongCode.body.error.message).toContain('第 5 行仓库与这张单进的仓不一致');
    expect(await docCount()).toBe(n);

    // 同一物品扫两次：再增一行（可以放不同货架）
    const ok = await directReceipt([...five.map((m) => line(m, { barcode: m.barcode })), line(five[0]!, { shelf: shelfB, barcode: five[0]!.barcode })]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.doc.lines).toHaveLength(6);
    expect(await Promise.all(five.map((m) => stock(m.id)))).toEqual(before.map((b, i) => b + q(i === 0 ? 4 : 2)));
  });
  await step('原样重提认得出：没带货架位置、仓库、条码的请求摘要与升级前一样', () => {
    const raw = { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId, direct: true, lines: [{ materialId: 1, deliveredMilli: q(1), acceptedMilli: q(1), priceCents: 100 }] };
    const parsed = parseDocRequest(raw);
    const now = docRequestHashes(parsed.body, parsed.meta).requestHash;
    const legacy = docRequestHashes(
      {
        ...parsed.body,
        lines: parsed.body.lines.map((l) => {
          const { shelf: _s, warehouseId: _w, barcode: _b, ...rest } = l as Record<string, unknown>;
          return rest;
        }),
      } as typeof parsed.body,
      parsed.meta,
    ).requestHash;
    expect(now).toBe(legacy);
  });
});

describe('按货架看库存（先进先出推算）', () => {
  it('结存从最近的入库往前分给各次入库填的货架位置；出库以后先扣早的；没填货架的老结存算未填；同一位置合成一行；合计等于结存', async () => {
    const m = await material('IN099', '690000000099');
    // 初始库存 3（没有货架）→ 收 4 到 J-1、6 到 J-1（同一位置）→ 收 5 到冷库二层 → 领料 8 到部门
    const opening = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'opening',
      docDate: today,
      lines: [{ materialId: m.id, qtyMilli: q(3) }],
      approveNow: true,
    });
    expect(opening.status, JSON.stringify(opening.body)).toBe(201);
    expect((await directReceipt([line(m, { deliveredMilli: q(4), acceptedMilli: q(4) }), line(m, { deliveredMilli: q(6), acceptedMilli: q(6) })])).status).toBe(201);
    expect((await directReceipt([line(m, { deliveredMilli: q(5), acceptedMilli: q(5), shelf: shelfB })])).status).toBe(201);
    const view = async (warehouseId: number) =>
      (await api(ctx.app, keeper, 'GET', `/api/inventory/shelf-stock?warehouseId=${warehouseId}`)).body as { materialId: number; shelf: string; qtyMilli: number }[];
    const mine = async () => (await view(CENTRAL_WAREHOUSE_ID)).filter((r) => r.materialId === m.id);
    const sorted = <T extends { shelf: string }>(rows: T[]) => [...rows].sort((x, y) => x.shelf.localeCompare(y.shelf));
    expect(sorted(await mine())).toEqual(
      sorted([
        { materialId: m.id, shelf: '', qtyMilli: q(3) },
        { materialId: m.id, shelf: shelfA, qtyMilli: q(10) },
        { materialId: m.id, shelf: shelfB, qtyMilli: q(5) },
      ]),
    );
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
    expect(sorted(after)).toEqual(
      sorted([
        { materialId: m.id, shelf: shelfA, qtyMilli: q(5) },
        { materialId: m.id, shelf: shelfB, qtyMilli: q(5) },
      ]),
    );
    expect(after.reduce((s, r) => s + r.qtyMilli, 0)).toBe(await stock(m.id));
    // 部门小仓：领进来的没有货架，算未填
    expect((await view(deptWarehouseId)).filter((r) => r.materialId === m.id)).toEqual([{ materialId: m.id, shelf: '', qtyMilli: q(8) }]);
  });
});

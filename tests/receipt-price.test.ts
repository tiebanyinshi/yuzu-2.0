// 入库价格（店主 2026-12-25「库管要管入库价格呀」，docs/DEPT_ASSETS.md 第 6 节，迁移 1112、1113）：
// 库管看得到、核对收货单价；和采购单不一样的先按采购价入账，采购确认后另开差价单补应付和成本；比上次贵的提醒采购和财务。
// 拦的是：库管一个人既收货又定价、确认以后改了原单原流水、成本被已经用掉的数量带偏、同一条价格差并发确认补两次。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { todayIn } from '../src/server/modules/inventory/common';
import { inventoryChecks } from '../src/server/modules/inventory/reports';
import { expenseChecks } from '../src/server/modules/expenses';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold } from './helpers';

let ctx: TestContext;
let today: string;
let keeper: string;
let buyer: string;
let buyer2: string;
let payer: string;
let plain: string; // 能收货、不管价格
let supplierId: number;
let cashSupplierId: number;
const ids: Record<string, number> = {};
const q = (n: number) => Math.round(n * 1000);
type Res = { status: number; body: any };
const ok = async (p: Promise<Res>, status = 200) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const get = (who: string, url: string) => ok(api(ctx.app, who, 'GET', url));
const material = async (code: string, refPriceCents: number | null = null) =>
  (await ok(api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `价格物料${code}`, inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(10), refPriceCents }), 201))
    .id as number;
const poFor = async (lines: { materialId: number; boxes: number; priceCents: number }[], sup = supplierId) =>
  (
    await ok(
      api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId: sup,
        orderDate: today,
        approveNow: true,
        lines: lines.map((l) => ({ materialId: l.materialId, purchaseQtyMilli: q(l.boxes), priceCents: l.priceCents })),
      }),
      201,
    )
  ).po as { id: number; lines: { id: number; materialId: number }[] };
const doc = (who: string, body: Record<string, unknown>, clientKey: string = randomUUID()) => api(ctx.app, who, 'POST', '/api/inventory/docs', { clientKey, docDate: today, ...body });
/** 按采购单收 boxes 箱，送货单上每箱 paper 分 */
const receive = async (materialId: number, boxes: number, price: number, paper: number | null, sup = supplierId) => {
  const po = await poFor([{ materialId, boxes, priceCents: price }], sup);
  const r = await ok(
    doc(keeper, {
      docType: 'receipt',
      supplierId: sup,
      purchaseOrderId: po.id,
      lines: [{ materialId, poLineId: po.lines[0]!.id, deliveredMilli: q(boxes * 10), acceptedMilli: q(boxes * 10), paperPriceCents: paper }],
    }),
    201,
  );
  expect(r.doc.status).toBe('confirmed');
  return { ...r.doc, poId: po.id } as { id: number; docNo: string; poId: number; amountCents: number; lines: { id: number; priceCents: number }[] };
};
const price = (who: string, docId: number, body: Record<string, unknown>, clientKey: string = randomUUID()): Promise<Res> =>
  api(ctx.app, who, 'POST', `/api/inventory/docs/${docId}/price`, { clientKey, ...body });
const diffsOf = async (docId: number) => (await get(buyer, `/api/inventory/docs/${docId}`)).priceDiffs as any[];
const balance = async (sup = supplierId) => Number((await ctx.sql<{ c: number }[]>`SELECT coalesce(sum(amount_delta_cents), 0) AS c FROM ap_entries WHERE supplier_id = ${sup}`)[0]!.c);
/** 平均成本（分 / 个） */
const avg = async (id: number) => Number((await ctx.sql<{ c: number }[]>`SELECT avg_cost_e4 AS c FROM materials WHERE id = ${id}`)[0]!.c) / 10_000;
const stock = async (id: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${id}`)[0]!.s);
const notices = async (staffId: number, type: string) =>
  ctx.sql<{ title: string; body: string }[]>`SELECT title, body FROM oa_notifications WHERE staff_id = ${staffId} AND ref_type = ${type} ORDER BY id`;

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  for (const [username, duties] of [
    ['rp_keeper', ['stock']],
    ['rp_plain', ['stock']],
    ['rp_buyer', ['purchase']],
    ['rp_buyer2', ['purchase']],
    ['rp_payer', ['payable']],
  ] as const) {
    ids[username] = Number(await createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', password: PASSWORD, duties: [...duties], mustChangePassword: false }));
  }
  await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['inventory.receiptPrice'] })} WHERE id = ${ids.rp_plain!}`;
  [keeper, plain, buyer, buyer2, payer] = (await Promise.all(['rp_keeper', 'rp_plain', 'rp_buyer', 'rp_buyer2', 'rp_payer'].map((u) => login(ctx.app, u)))) as [string, string, string, string, string];
  const sup = async (code: string, settlement: string) => {
    const list = (await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code, name: `供应商${code}`, settlement })).body as { id: number; code: string }[];
    return Number(list.find((x) => x.code === code)!.id);
  };
  supplierId = await sup('RP1', 'credit');
  cashSupplierId = await sup('RP2', 'cash');
});
afterAll(async () => {
  await ctx?.close();
});

test('入库价格', async ({ step }) => {
  await step('库管看得到收货单和采购单每行的单价；采购单合计、别的单据、参考价照旧看不到；不管价格的照旧全空', async () => {
    const m = await material('RP01', 1000);
    const r = await receive(m, 2, 1200, null);
    const mine = await get(keeper, `/api/inventory/docs/${r.id}`);
    expect(mine).toMatchObject({ amountCents: 2400, priceDiffs: [] });
    expect(mine.lines[0]).toMatchObject({ priceCents: 1200, amountCents: 2400 });
    const po = await get(keeper, `/api/purchase-orders/${r.poId}`);
    expect(po.lines[0]).toMatchObject({ priceCents: 1200, amountCents: null });
    expect(po).toMatchObject({ totalCents: null, receivedCents: null, unpaidCents: null });
    expect((await get(keeper, `/api/inventory/materials/${m}`)).refPriceCents).toBeNull();
    expect((await get(plain, `/api/inventory/docs/${r.id}`)).lines[0].priceCents).toBeNull();
    expect((await get(plain, `/api/purchase-orders/${r.poId}`)).lines[0].priceCents).toBeNull();
    const ret = await ok(doc(keeper, { docType: 'supplier_return', sourceDocId: r.id, note: '坏了要退', lines: [{ sourceLineId: r.lines[0]!.id, qtyMilli: q(1) }] }), 201);
    expect(ret.doc.amountCents).toBeNull();
    const listed = (await get(keeper, '/api/inventory/docs')) as { id: number; amountCents: number | null }[];
    expect(listed.find((d) => d.id === r.id)!.amountCents).toBe(2400);
    expect(listed.find((d) => d.id === ret.doc.id)!.amountCents).toBeNull();
    for (const url of ['/api/inventory/cost', '/api/payables/overview']) expect((await api(ctx.app, keeper, 'GET', url)).status, url).toBe(403);
  });

  await step('不管价格的人绕过页面带价被拒；无采购单（direct）拒收；按采购单收货后比价提示返回参考价与上次进价', async () => {
    const m = await material('RP02', 1000);
    const line = { materialId: m, deliveredMilli: q(10), acceptedMilli: q(10) };
    const direct = { docType: 'receipt', supplierId, direct: true };
    const bad = await doc(plain, { ...direct, lines: [{ ...line, priceCents: 1 }] });
    expect([bad.status, bad.body.error.code]).toEqual([403, 'RECEIPT_PRICE_NOT_ALLOWED']);
    const po = await poFor([{ materialId: m, boxes: 1, priceCents: 1000 }]);
    const bad2 = await doc(plain, { docType: 'receipt', supplierId, purchaseOrderId: po.id, lines: [{ ...line, poLineId: po.lines[0]!.id, paperPriceCents: 1 }] });
    expect([bad2.status, bad2.body.error.code]).toEqual([403, 'RECEIPT_PRICE_NOT_ALLOWED']);
    const directOff = await doc(keeper, { ...direct, lines: [line] });
    expect([directOff.status, directOff.body.error.code]).toEqual([422, 'DIRECT_RECEIPT_OFF']);
    expect((await ok(doc(keeper, { docType: 'receipt', supplierId, purchaseOrderId: po.id, lines: [{ ...line, poLineId: po.lines[0]!.id }] }), 201)).doc.amountCents).toBe(1000);
    expect(await get(keeper, `/api/inventory/receipt-price-hints?ids=${m}`)).toMatchObject([{ materialId: m, refPriceCents: 1000, last: { priceCents: 1000 } }]);
  });

  await step('贵了：先按采购价入账并通知采购；确认后另开收货差价单，应付、成本补上，原单原流水不动；填价的人不能自己确认；原样重提不补两次', async () => {
    const m = await material('RP03');
    const before = await balance();
    const r = await receive(m, 2, 1000, 1200);
    expect(r.amountCents).toBe(2000);
    expect(await balance()).toBe(before + 2000);
    expect(await avg(m)).toBe(100);
    const [d] = await diffsOf(r.id);
    expect(d).toMatchObject({ status: 'pending', poPriceCents: 1000, actualPriceCents: 1200, can: { decide: true, cancel: false } });
    expect((await notices(ids.rp_buyer!, 'receipt_price')).at(-1)!.title).toContain(r.docNo);
    expect((await get(buyer, '/api/inventory/price-diffs')).some((x: { docId: number }) => x.docId === r.id)).toBe(true);
    expect((await price(keeper, r.id, { action: 'accept', ids: [d.id] })).status).toBe(403);
    const moves = await ctx.sql`SELECT * FROM stock_moves WHERE doc_id = ${r.id} ORDER BY id`;
    const key = randomUUID();
    await ok(price(buyer, r.id, { action: 'accept', ids: [d.id] }, key));
    expect((await ok(price(buyer, r.id, { action: 'accept', ids: [d.id] }, key))).replayed).toBe(true);
    expect((await price(buyer2, r.id, { action: 'accept', ids: [d.id] })).status).toBe(409);
    const [done] = await diffsOf(r.id);
    expect(done).toMatchObject({ status: 'accepted', deltaCents: 400 });
    expect(await balance()).toBe(before + 2400);
    expect([await avg(m), await stock(m)]).toEqual([120, q(20)]);
    expect(await ctx.sql`SELECT * FROM stock_moves WHERE doc_id = ${r.id} ORDER BY id`).toEqual(moves);
    const fix = await get(payer, `/api/inventory/docs/${done.adjustDoc.id}`);
    expect(fix).toMatchObject({ docType: 'receipt', status: 'confirmed', amountCents: 400, priceFixOf: { id: r.id, docNo: r.docNo } });
    expect(fix.lines[0]).toMatchObject({ qtyMilli: 0, priceCents: 200 });
    // 采购单的已收金额跟着变、到货数量不变；货款页能单独付这张差价单
    const po = await get(buyer, `/api/purchase-orders/${r.poId}`);
    expect(po).toMatchObject({ receivedCents: 2400, unpaidCents: 2400 });
    expect(po.lines[0].receivedMilli).toBe(q(20));
    // 下次比价按实际价；原单有差价单以后不能直接冲销
    expect((await get(keeper, `/api/inventory/receipt-price-hints?ids=${m}`))[0].last.priceCents).toBe(1200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${r.id}/void`, { reason: '试着冲销' })).status).toBe(409);
    // 退供应商按实际价扣
    const ret = await ok(doc(keeper, { docType: 'supplier_return', sourceDocId: r.id, note: '退一箱', lines: [{ sourceLineId: r.lines[0]!.id, qtyMilli: q(10) }] }), 201);
    expect((await get(payer, `/api/inventory/docs/${ret.doc.id}`)).amountCents).toBe(1200);
    // 差价单冲销：应付、成本回到采购价，可以重新填
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${ret.doc.id}/cancel`, { reason: '不退了' }));
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${done.adjustDoc.id}/void`, { reason: '价格确认错了' }));
    expect([await balance(), await avg(m), await stock(m)]).toEqual([before + 2000, 100, q(20)]);
    expect((await diffsOf(r.id))[0].status).toBe('voided');
    await ok(price(keeper, r.id, { action: 'raise', lines: [{ lineId: r.lines[0]!.id, priceCents: 1100 }] }));
    expect((await diffsOf(r.id)).map((x) => x.status)).toEqual(['voided', 'pending']);
  });

  await step('便宜了：开退货差价单，先抵没付的；已经付清的变成退货余额', async () => {
    const m = await material('RP04');
    const r = await receive(m, 1, 1000, 900);
    await ok(
      api(ctx.app, payer, 'POST', '/api/payables/payments', {
        clientKey: randomUUID(),
        supplierId,
        payDate: today,
        amountCents: 950,
        method: 'bank_transfer',
        evidence: '转账尾号 1234',
        allocations: [{ kind: 'receipt', targetId: r.id, amountCents: 950 }],
      }),
      201,
    );
    const before = await balance();
    await ok(price(buyer, r.id, { action: 'accept', ids: [(await diffsOf(r.id))[0].id] }));
    const [d] = await diffsOf(r.id);
    expect(d.deltaCents).toBe(-100);
    expect(await balance()).toBe(before - 100);
    expect(await avg(m)).toBe(90);
    expect((await get(payer, `/api/inventory/docs/${d.adjustDoc.id}`)).returnCredit).toMatchObject({ appliedCents: 50, availableCents: 50 });
  });

  await step('已经用掉一部分：只按还在库里的改成本，用掉的不回头算；退过的数量不补差价', async () => {
    const m = await material('RP05');
    const r = await receive(m, 2, 1000, 2000);
    await ok(doc(keeper, { docType: 'direct_use', note: '清洁用掉', lines: [{ materialId: m, qtyMilli: q(15) }] }), 201);
    await ok(price(buyer, r.id, { action: 'accept', ids: [(await diffsOf(r.id))[0].id] }));
    // 剩 5 个按 2 元；差价照收下的 20 个全补
    expect([await avg(m), (await diffsOf(r.id))[0].deltaCents]).toEqual([200, 2000]);
    const m2 = await material('RP06');
    const r2 = await receive(m2, 2, 1000, 1500);
    const ret = await ok(doc(keeper, { docType: 'supplier_return', sourceDocId: r2.id, note: '退一箱', lines: [{ sourceLineId: r2.lines[0]!.id, qtyMilli: q(10) }] }), 201);
    let id = ret.doc.id as number;
    if (ret.doc.status === 'submitted') await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${id}/approve`, {}));
    const wait = await price(buyer, r2.id, { action: 'accept', ids: [(await diffsOf(r2.id))[0].id] });
    expect([wait.status, wait.body.error.code]).toEqual([409, 'RETURN_PENDING']);
    await ok(api(ctx.app, buyer, 'POST', `/api/inventory/docs/${id}/supplier-answer`, { agreed: true, date: today }));
    await ok(price(buyer, r2.id, { action: 'accept', ids: [(await diffsOf(r2.id))[0].id] }));
    expect((await diffsOf(r2.id))[0].deltaCents).toBe(500);
    id = r2.id;
  });

  await step('现付的只改成本、不记应付；按采购价要写原因、账不动；库管能撤回；收货单冲销时等确认的一起撤', async () => {
    const m = await material('RP07');
    const before = await balance(cashSupplierId);
    const r = await receive(m, 1, 1000, 1300, cashSupplierId);
    await ok(price(buyer, r.id, { action: 'accept', ids: [(await diffsOf(r.id))[0].id] }));
    expect([await balance(cashSupplierId), await avg(m)]).toEqual([before, 130]);
    const m2 = await material('RP08');
    const r2 = await receive(m2, 1, 1000, 1300);
    const b2 = await balance();
    const [d2] = await diffsOf(r2.id);
    expect((await price(buyer, r2.id, { action: 'reject', ids: [d2.id] })).status).toBe(400);
    await ok(price(buyer, r2.id, { action: 'reject', ids: [d2.id], note: '供应商同意按采购价' }));
    expect([(await diffsOf(r2.id))[0].status, await balance(), await avg(m2)]).toEqual(['rejected', b2, 100]);
    expect((await notices(ids.rp_keeper!, 'receipt_price')).at(-1)!.body).toContain('供应商同意按采购价');
    await ok(price(keeper, r2.id, { action: 'raise', lines: [{ lineId: r2.lines[0]!.id, priceCents: 1250 }] }));
    const d3 = (await diffsOf(r2.id)).at(-1);
    await ok(price(keeper, r2.id, { action: 'cancel', ids: [d3.id] }));
    await ok(price(keeper, r2.id, { action: 'raise', lines: [{ lineId: r2.lines[0]!.id, priceCents: 1260 }] }));
    await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${r2.id}/void`, { reason: '收错了' }));
    expect((await diffsOf(r2.id)).map((x) => x.status)).toEqual(['rejected', 'cancelled', 'cancelled']);
  });

  await step('并发：两位采购同时确认同一条，只补一次；同一编号换内容被拒', async () => {
    const m = await material('RP09');
    const r = await receive(m, 1, 1000, 1100);
    const before = await balance();
    const [d] = await diffsOf(r.id);
    const both = await Promise.all([price(buyer, r.id, { action: 'accept', ids: [d.id] }), price(buyer2, r.id, { action: 'accept', ids: [d.id] })]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await balance()).toBe(before + 100);
    const key = randomUUID();
    await ok(price(keeper, (await receive(await material('RP10'), 1, 1000, null)).id, { action: 'raise', lines: [{ lineId: r.lines[0]!.id, priceCents: 1 }] }, key), 400);
    const r3 = await receive(await material('RP11'), 1, 1000, null);
    const raises = await Promise.all([1100, 1200].map((c) => price(keeper, r3.id, { action: 'raise', lines: [{ lineId: r3.lines[0]!.id, priceCents: c }] }, key)));
    expect(raises.map((x) => x.status).sort()).toEqual([200, 409]);
  });

  await step('比上次进价贵 10% 以上提醒采购和财务；填 0 不提醒；差价单不进供应商评分的收货次数', async () => {
    const m = await material('RP12', 1000);
    const buy = (cents: number) => receive(m, 1, cents, null);
    const n = async () => (await notices(ids.rp_payer!, 'price_alert')).filter((x) => x.body.includes('RP12')).length;
    await buy(1000);
    await buy(1090);
    expect(await n()).toBe(0);
    await buy(1199);
    expect(await n()).toBe(1);
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { priceAlertPct: 0 }));
    await buy(9999);
    expect(await n()).toBe(1);
  });

  await step('退货与改价交叉：草稿退货按旧价不能提交，重新保存才行；确认以前的退货、确认以后的退货都只能倒着冲', async () => {
    const back = (r: { id: number; lines: { id: number }[] }, extra: Record<string, unknown> = {}) => ({
      docType: 'supplier_return',
      sourceDocId: r.id,
      note: '退一箱',
      lines: [{ sourceLineId: r.lines[0]!.id, qtyMilli: q(10) }],
      ...extra,
    });
    const act = (id: number, path: string, body: Record<string, unknown> = {}) => api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${id}/${path}`, body);
    const finish = async (id: number) => {
      if ((await get(payer, `/api/inventory/docs/${id}`)).status === 'submitted') await ok(act(id, 'approve'));
      await ok(act(id, 'supplier-answer', { agreed: true, date: today }));
    };
    const acceptAll = async (id: number) => ok(price(buyer, id, { action: 'accept', ids: (await diffsOf(id)).filter((d) => d.status === 'pending').map((d) => d.id) }));

    const before = await balance();
    const r = await receive(await material('RP13'), 2, 1000, 1500);
    const draft = await ok(doc(keeper, back(r, { action: 'save' })), 201);
    expect(draft.doc.status).toBe('draft');
    await acceptAll(r.id);
    const stale = await act(draft.doc.id, 'submit');
    expect([stale.status, stale.body.error.code]).toEqual([409, 'RETURN_PRICE_CHANGED']);
    await ok(api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${draft.doc.id}`, { ...back(r), docDate: today, action: 'submit' }));
    await finish(draft.doc.id);
    expect(await balance()).toBe(before + 1500);
    // 按实际价退过货，差价单不能先冲
    const fixId = (await diffsOf(r.id))[0].adjustDoc.id as number;
    expect((await act(fixId, 'void', { reason: '试着冲销' })).status).toBe(409);
    await ok(act(draft.doc.id, 'void', { reason: '不退了' }));
    expect(await balance()).toBe(before + 3000);
    await ok(act(fixId, 'void', { reason: '价格错了' }));
    expect(await balance()).toBe(before + 2000);

    // 先退一箱、再确认差价：退货不能先冲
    const r2 = await receive(await material('RP14'), 2, 1000, 1500);
    const b2 = await balance();
    const ret2 = await ok(doc(keeper, back(r2)), 201);
    await finish(ret2.doc.id);
    await acceptAll(r2.id);
    expect(await balance()).toBe(b2 - 500);
    expect((await act(ret2.doc.id, 'void', { reason: '试着冲销' })).status).toBe(409);
    await ok(act((await diffsOf(r2.id))[0].adjustDoc.id, 'void', { reason: '重新算' }));
    await ok(act(ret2.doc.id, 'void', { reason: '不退了' }));
    expect(await balance()).toBe(b2);

    // 货都退完了才确认：没有差价单，退货冲销以后能重新填价
    const r3 = await receive(await material('RP15'), 1, 1000, 1500);
    const ret3 = await ok(doc(keeper, back(r3)), 201);
    await finish(ret3.doc.id);
    await acceptAll(r3.id);
    expect((await diffsOf(r3.id))[0]).toMatchObject({ status: 'accepted', deltaCents: 0, adjustDoc: null });
    await ok(act(ret3.doc.id, 'void', { reason: '不退了' }));
    expect((await diffsOf(r3.id))[0].status).toBe('voided');
    await ok(price(keeper, r3.id, { action: 'raise', lines: [{ lineId: r3.lines[0]!.id, priceCents: 1500 }] }));
  });

  await step('草稿由别人提交：价格差记在填价的人名下，自己不能确认；差价单的备注不露价格', async () => {
    await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: ['inventory.read', 'inventory.operate', 'inventory.receiptPrice'], remove: [] })} WHERE id = ${ids.rp_buyer2!}`;
    const m = await material('RP16');
    const po = await poFor([{ materialId: m, boxes: 1, priceCents: 1000 }]);
    const body = (paper: number) => ({
      docType: 'receipt',
      supplierId,
      purchaseOrderId: po.id,
      action: 'save',
      lines: [{ materialId: m, poLineId: po.lines[0]!.id, deliveredMilli: q(10), acceptedMilli: q(10), paperPriceCents: paper }],
    });
    const made = await ok(doc(buyer2, body(1300)), 201);
    // 库管原样保存、提交，价没动，还算原来填的人
    await ok(api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${made.doc.id}`, { ...body(1300), docDate: today }));
    await ok(api(ctx.app, keeper, 'POST', `/api/inventory/docs/${made.doc.id}/submit`, {}));
    const [d] = await diffsOf(made.doc.id);
    expect(d.raisedByName).toBe('rp_buyer2');
    expect((await price(buyer2, made.doc.id, { action: 'accept', ids: [d.id] })).status).toBe(403);
    await ok(price(buyer, made.doc.id, { action: 'accept', ids: [d.id] }));
    const fix = await get(plain, `/api/inventory/docs/${(await diffsOf(made.doc.id))[0].adjustDoc.id}`);
    expect(fix.lines[0].priceCents).toBeNull();
    expect(JSON.stringify(fix)).not.toMatch(/¥|13\.00|10\.00/);
  });

  await step('账目自检全过', async () => {
    for (const c of [...(await inventoryChecks(ctx.sql)), ...(await expenseChecks(ctx.sql))]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  });
});

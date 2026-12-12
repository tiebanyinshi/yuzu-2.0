// 采购商城按物品下单（店主 2026-12-12 ES38，docs/ERP_SUPPLY_1209.md 第 20 节）：「已录入的商品就算库存为 0 也应该支持可下单，不用自主申请；
// 部门下完单之后，采购会先去核库，如果库存没有，采购那边可以推荐现有的货品可平替的，看看是否按平替的商品去发给部门，如果都没有再转申请采购单下单」。
//   · 提交：清单行 { materialId, qtyMilli }，不指定供应商、没有价，按物品的采购单位；停用的、重复的拒绝
//   · 核库：按物品下单的行总仓没货也进「待核库」；选了报价的行照旧只有总仓有货才核
//   · 平替：替代品选项带分类（同类排前面）；部门在商城详情里看到平替、直接答复；同意了从总仓领用，不同意转采购
//   · 补资料、退回必补项：按物品下单的行与选品的行一样只能改数量
// 店主 2026-12-12（ES39）：「核库操作是采购收到这笔部门在商城下的单之后做的，部门只管下单」——下面的核库都由采购（zhouyi）做，部门核不了。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { shiftDate } from '../src/shared/labels';
import type { MallRequest } from '../src/shared/mall';
import type { StockMaterialOption } from '../src/shared/requests';
import type { ShopRoutePreview } from '../src/shared/shop';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let keeper: string; // 库管 lixiao：照旧也能核库
let buyer: string; // 采购 zhouyi：采购审核、SKU
let boss: string; // 店主 linlan：SKU 审核上架
let req: string; // 部门申购
let other: string; // 别的部门
let storeId: number;
let entityId: number;
let today: string;
const q = (n: number) => Math.round(n * 1000);
const mats: Record<'none' | 'sub' | 'far' | 'quoted', { id: number; name: string }> = {} as never;

const ok = async <T>(p: Promise<{ status: number; body: unknown }>, status = 200): Promise<T> => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as T;
};
const header = (over: Record<string, unknown> = {}) => ({
  clientKey: randomUUID(),
  storeId,
  entityId,
  contactName: '客房小周',
  budgetProject: '客房消耗',
  needBy: shiftDate(today, 3),
  deliveryAddress: '客房布草间',
  paymentIntent: 'company_direct',
  priority: 'normal',
  note: '',
  ...over,
});
const order = (lines: unknown[], cookie = req, over: Record<string, unknown> = {}) => api(ctx.app, cookie, 'POST', '/api/erp/shop/requests', { ...header(over), kind: 'catalog', lines });
const detail = (id: number, cookie = req) => ok<MallRequest>(api(ctx.app, cookie, 'GET', `/api/erp/shop/requests/${id}`));
const check = (id: number, lines: unknown[], cookie = buyer) => api(ctx.app, cookie, 'POST', `/api/erp/requests/${id}/stock-check`, { clientKey: randomUUID(), lines });
const answer = (id: number, lineId: number, accept: boolean, cookie = req) => api(ctx.app, cookie, 'POST', `/api/erp/requests/${id}/lines/${lineId}/substitute`, { clientKey: randomUUID(), accept });

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  // 用例基线里「提需核库」关着：这里验证核库，打开
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockCheckEnabled: true }));
  keeper = await login(ctx.app, 'lixiao', 'yuzu2026');
  buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  boss = await login(ctx.app, 'linlan', 'yuzu2026');
  const dept = async (name: string) => {
    await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name });
    return ((await api(ctx.app, ctx.owner, 'GET', '/api/inventory/departments?all=1')).body as { id: number; name: string }[]).find((d) => d.name === name)!.id;
  };
  const deptId = await dept('ES38 客房部');
  const otherDept = await dept('ES38 别的部门');
  await createStaff(ctx.sql, { username: 'es38_req', displayName: '客房小周', role: 'backoffice', duties: ['request'], departmentId: deptId, password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'es38_other', displayName: '别部门小王', role: 'backoffice', duties: ['request'], departmentId: otherDept, password: PASSWORD, mustChangePassword: false });
  req = await login(ctx.app, 'es38_req');
  other = await login(ctx.app, 'es38_other');
  storeId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM stores ORDER BY id LIMIT 1`)[0]!.id);
  entityId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM legal_entities ORDER BY id LIMIT 1`)[0]!.id);
  const make = async (key: keyof typeof mats, code: string, name: string, category: string, stock: number) => {
    const m = await ok<{ id: number }>(api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name, category, inventoryUnit: '包', purchaseUnit: '箱', purchaseFactorMilli: q(10) }), 201);
    mats[key] = { id: m.id, name };
    if (stock > 0) {
      await ok(
        api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'opening', docDate: today, approveNow: true, lines: [{ materialId: m.id, qtyMilli: q(stock) }] }),
        201,
      );
    }
  };
  await make('none', 'ES38-A', 'ES38 抽纸（没报价没货）', 'ES38纸品', 0);
  await make('sub', 'ES38-B', 'ES38 卷纸（同类有货）', 'ES38纸品', 50);
  await make('far', 'ES38-C', 'ES38 洗手液（别的分类有货）', 'ES38洗护', 20);
  await make('quoted', 'ES38-D', 'ES38 擦手纸（有报价没货）', 'ES38纸品', 0);
}, 120_000);
afterAll(async () => ctx.close());

describe('按物品下单（ES38）', () => {
  it('没有报价、仓库没货的物品直接提：挂着物品、没有供应商和价、按采购单位；进待核库；商城详情写仓库现有', async () => {
    const r = await order([{ materialId: mats.none.id, qtyMilli: q(3) }]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const m = (r.body as { request: MallRequest }).request;
    expect(m.lines[0]).toMatchObject({ materialId: mats.none.id, name: mats.none.name, unit: '箱', qtyMilli: q(3), supplier: null, skuCode: '', refPriceCents: null, customKind: null, stock: null });
    // 总仓没货也先核库（看有没有能平替的）
    expect(m).toMatchObject({ stockCheck: 'pending', displayStatus: 'stock_check' });
    expect(m.lines[0]!.centralStock).toMatchObject({ stockMilli: 0, inventoryUnit: '包', category: 'ES38纸品' });
    expect(m.can.answerSubstitute).toBe(false);
  });

  it('选了报价的行总仓没货照旧不核库（只改按物品下单的行）；同一张里有按物品下单的行就核库', async () => {
    const created = await ok<{ id: number }>(
      api(ctx.app, buyer, 'POST', '/api/erp/shop/skus', {
        materialId: mats.quoted.id,
        supplierId: Number((await ctx.sql<{ id: number }[]>`SELECT id FROM suppliers WHERE code = 'S004'`)[0]!.id),
        skuCode: `ES38-${randomUUID().slice(0, 6)}`,
        priceCents: 1200,
        taxRateBp: 1300,
        moqMilli: q(1),
        leadDays: 3,
        freightCents: 0,
        validUntil: shiftDate(today, 90),
        storeIds: [],
      }),
      201,
    );
    await ctx.sql`UPDATE suppliers SET admission = 'approved' WHERE code = 'S004'`;
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/shop/skus/${created.id}/submit`, {}));
    const sku = await ok<{ priceVersion: number }>(api(ctx.app, boss, 'POST', `/api/erp/shop/skus/${created.id}/approve`, {}));
    const onlySku = await ok<{ request: MallRequest }>(order([{ skuId: created.id, priceVersion: sku.priceVersion, qtyMilli: q(2) }]), 201);
    expect(onlySku.request.stockCheck).toBe('skipped');
    // 同一样物品按报价、按物品各一行：拒绝（合成一行）
    expect(
      (
        await order([
          { skuId: created.id, priceVersion: sku.priceVersion, qtyMilli: q(2) },
          { materialId: mats.quoted.id, qtyMilli: q(1) },
        ])
      ).body.error.code,
    ).toBe('DUPLICATE_MATERIAL');
    // 一张里混着：报价的行与按物品下单的行，按页面的顺序；有按物品下单的行就进待核库
    const mixed = await ok<{ request: MallRequest }>(
      order([
        { skuId: created.id, priceVersion: sku.priceVersion, qtyMilli: q(2) },
        { materialId: mats.none.id, qtyMilli: q(1) },
      ]),
      201,
    );
    expect(mixed.request.lines.map((l) => [l.materialId, l.skuCode !== ''])).toEqual([
      [mats.quoted.id, true],
      [mats.none.id, false],
    ]);
    expect(mixed.request.stockCheck).toBe('pending');
  });

  it('停用的、不受管的、同一样物品两行的拒绝；原样重提给同一张', async () => {
    expect(
      (
        await order([
          { materialId: mats.none.id, qtyMilli: q(1) },
          { materialId: mats.none.id, qtyMilli: q(2) },
        ])
      ).body.error.code,
    ).toBe('DUPLICATE_MATERIAL');
    const off = await ok<{ id: number }>(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code: 'ES38-X', name: 'ES38 停用的', inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000 }),
      201,
    );
    await ctx.sql`UPDATE materials SET active = false WHERE id = ${off.id}`;
    expect((await order([{ materialId: off.id, qtyMilli: q(1) }])).body.error.code).toBe('MATERIAL_INACTIVE');
    expect((await order([{ materialId: 99_999_999, qtyMilli: q(1) }])).body.error.code).toBe('MATERIAL_INACTIVE');
    const body = { ...header(), kind: 'catalog', lines: [{ materialId: mats.none.id, qtyMilli: q(2) }] };
    const first = await ok<{ request: MallRequest }>(api(ctx.app, req, 'POST', '/api/erp/shop/requests', body), 201);
    const again = await ok<{ request: MallRequest; replayed: boolean }>(api(ctx.app, req, 'POST', '/api/erp/shop/requests', body));
    expect(again).toMatchObject({ replayed: true, request: { id: first.request.id } });
  });

  it('提交前的流程预览：按物品下单的行核库节点亮着、写明没有价', async () => {
    const qs = new URLSearchParams({ storeId: String(storeId), kind: 'catalog', materials: `${mats.none.id}:${q(2)}` });
    const p = await ok<ShopRoutePreview>(api(ctx.app, req, 'GET', `/api/erp/shop/route-preview?${qs}`));
    expect(p.nodes.find((n) => n.key === 'stock_check')).toMatchObject({ status: 'active' });
    expect(p.hints.some((h) => h.code === 'unpriced_material')).toBe(true);
    const none = await ok<ShopRoutePreview>(api(ctx.app, req, 'GET', `/api/erp/shop/route-preview?storeId=${storeId}&kind=catalog`));
    expect(none.nodes.find((n) => n.key === 'stock_check')).toMatchObject({ status: 'skipped' });
  });
});

describe('核库推荐平替（ES38）', () => {
  it('核库是采购做（ES39）：采购收到部门在商城下的单就能核、待核库里看得到；部门只管下单、核不了；库管照旧能核', async () => {
    const r = (await ok<{ request: MallRequest }>(order([{ materialId: mats.none.id, qtyMilli: q(1) }]), 201)).request;
    const lineId = r.lines[0]!.id;
    const queue = await ok<{ requests: { id: number; stockCheck: string }[]; me: { canStock: boolean } }>(api(ctx.app, buyer, 'GET', '/api/erp/requests?stock=open'));
    expect(queue.me.canStock).toBe(true);
    expect(queue.requests.find((x) => x.id === r.id)).toMatchObject({ stockCheck: 'pending' });
    expect((await ok<{ canStockCheck: boolean }>(api(ctx.app, buyer, 'GET', `/api/erp/requests/${r.id}`))).canStockCheck).toBe(true);
    // 部门只管下单：核不了
    expect((await check(r.id, [{ lineId, decision: 'purchase' }], req)).status).toBe(403);
    expect((await ok<{ canStockCheck: boolean }>(api(ctx.app, req, 'GET', `/api/erp/requests/${r.id}`))).canStockCheck).toBe(false);
    // 库管照旧也能核（ERP 填的需求单还是库管核）
    expect((await ok<{ canStockCheck: boolean }>(api(ctx.app, keeper, 'GET', `/api/erp/requests/${r.id}`))).canStockCheck).toBe(true);
    await ok(check(r.id, [{ lineId, decision: 'purchase' }]));
    expect((await detail(r.id)).lines[0]!.stock).toMatchObject({ decision: 'purchase', decidedByName: '周一（采购）' });
  });

  it('替代品选项带分类；采购核库提议平替 → 部门在商城里看到、只有本部门能答复；同意了从总仓领用、整单转领用', async () => {
    const options = await ok<StockMaterialOption[]>(api(ctx.app, buyer, 'GET', '/api/erp/requests/stock-materials'));
    expect(options.find((o) => o.id === mats.sub.id)).toMatchObject({ category: 'ES38纸品', stockMilli: q(50) });
    expect(
      options.some((o) => o.id === mats.none.id),
      '没货的不在替代品里',
    ).toBe(false);

    const r = (await ok<{ request: MallRequest }>(order([{ materialId: mats.none.id, qtyMilli: q(1) }]), 201)).request;
    const lineId = r.lines[0]!.id;
    // 没货的不能领用
    expect((await check(r.id, [{ lineId, decision: 'issue', qtyMilli: q(1) }])).body.error.code).toBe('INSUFFICIENT_STOCK');
    await ok(check(r.id, [{ lineId, decision: 'substitute', materialId: mats.sub.id, qtyMilli: q(10) }]));

    const seen = await detail(r.id);
    expect(seen).toMatchObject({ stockCheck: 'confirming', displayStatus: 'stock_confirming', can: { answerSubstitute: true } });
    expect(seen.lines[0]!.stock).toMatchObject({ decision: 'substitute', decidedByName: '周一（采购）', substitute: { materialId: mats.sub.id, qtyMilli: q(10), unit: '包', state: 'pending' } });
    // 别的部门看不到这张单，更答复不了
    expect((await answer(r.id, lineId, true, other)).status).toBe(403);

    const res = await ok<{ outcome: string }>(answer(r.id, lineId, true));
    expect(res.outcome).toBe('accepted');
    const done = await detail(r.id);
    expect(done).toMatchObject({ status: 'issued', displayStatus: 'issued', can: { answerSubstitute: false } });
    expect(done.lines[0]!.stock).toMatchObject({ substitute: { state: 'accepted' }, issueDoc: { voided: false } });
    expect(Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${mats.sub.id}`)[0]!.s)).toBe(q(40));
  });

  it('部门不用平替：这一行转采购，进采购审核', async () => {
    const r = (await ok<{ request: MallRequest }>(order([{ materialId: mats.none.id, qtyMilli: q(1) }]), 201)).request;
    const lineId = r.lines[0]!.id;
    await ok(check(r.id, [{ lineId, decision: 'substitute', materialId: mats.far.id, qtyMilli: q(2) }]));
    expect((await ok<{ outcome: string }>(answer(r.id, lineId, false))).outcome).toBe('declined');
    const after = await detail(r.id);
    expect(after).toMatchObject({ status: 'submitted', stockCheck: 'done', displayStatus: 'reviewing' });
    expect(after.lines[0]!.stock).toMatchObject({ decision: 'substitute', substitute: { state: 'declined' } });
  });

  it('都没有就转采购；退回时按物品下单的行只能标数量，补资料只改得了数量（名称跟着物品资料）', async () => {
    const r = (await ok<{ request: MallRequest }>(order([{ materialId: mats.none.id, qtyMilli: q(4) }]), 201)).request;
    const lineId = r.lines[0]!.id;
    await ok(check(r.id, [{ lineId, decision: 'purchase' }]));
    expect((await detail(r.id)).displayStatus).toBe('reviewing');
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/requests/${r.id}/return`, { reason: '数量不对', fixItems: [{ lineId, field: 'details', requirement: '写规格' }] })).body.error.code).toBe(
      'FIX_ITEM_NOT_EDITABLE',
    );
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${r.id}/return`, { reason: '数量不对', fixItems: [{ lineId, field: 'qty', requirement: '改成 2 箱' }] }));
    const back = await detail(r.id);
    expect(back.can.resubmit).toBe(true);
    const put = await api(ctx.app, req, 'PUT', `/api/erp/shop/requests/${r.id}/resubmit`, {
      clientKey: randomUUID(),
      expectedUpdatedAt: back.updatedAt,
      mode: 'rewrite',
      remark: '改了数量',
      contactName: '客房小周',
      budgetProject: '客房消耗',
      needBy: shiftDate(today, 5),
      deliveryAddress: '客房布草间',
      priority: 'normal',
      note: '',
      lines: [{ id: lineId, qtyMilli: q(2), name: '想改个名字', unit: '个', details: '随便写' }],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const again = await detail(r.id);
    expect(again.lines[0]).toMatchObject({ materialId: mats.none.id, name: mats.none.name, unit: '箱', qtyMilli: q(2), customKind: null });
    // 重新提交以后照旧先核库
    expect(again.stockCheck).toBe('pending');
  });
});

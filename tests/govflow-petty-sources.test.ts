// 03、25–27、33、S01、X02：真实商城报价与 OA 两个入口，不使用外部服务。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { setup, login, api, type TestContext } from './helpers';
import { setupPeople, act, type People } from './govflow-helpers';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { todayIn } from '../src/server/lib/dates';
import { shiftDate } from '../src/shared/labels';

let ctx: TestContext;
let p: People;
let boss: string;
let skuId: number;
let storeId: number;
let entityId: number;
let canonical: string;
let priceVersion: number;
let day: string;
const alias = '合成钳具城一分部';
const post = (url: string, body: object, cookie = boss) => api(ctx.app, cookie, 'POST', url, body);
const mall = (departmentId: number, qtyMilli = 6000) =>
  post('/api/erp/shop/requests', {
    clientKey: randomUUID(),
    kind: 'catalog',
    priority: 'normal',
    paymentIntent: 'dept_petty',
    departmentId,
    entityId,
    storeId,
    contactName: '合成测试',
    deliveryAddress: '合成仓库',
    needBy: shiftDate(day, 3),
    budgetProject: '测试耗材',
    lines: [{ skuId, priceVersion, qtyMilli }],
  });
const form = (departmentId: number, supplierName = alias, amountCents = 600000) => ({
  departmentId,
  supplierName,
  items: '测试耗材',
  amountCents,
  qty: 3,
  kind: 'goods',
  clientKey: randomUUID(),
  quoteNote: '三家比价确认',
  necessityNote: '到货后补库',
  splitNote: '一次申报',
});
const submit = (b: object) => post('/api/gf/petty', b, p.cookies.gf_clerk!);
const quota = async (id: number) => (await api(ctx.app, p.cookies.gf_ic!, 'GET', `/api/gf/petty/quota/${id}`)).body;
const dept = async () => Number((await ctx.sql`INSERT INTO departments(name,sort_order,head_id) VALUES(${'测试' + randomUUID().slice(0, 6)},95,${p.ids.gf_head!}) RETURNING id`)[0]!.id);
const cancel = async (id: number) => expect((await post(`/api/erp/requests/${id}/cancel`, { reason: '取消合成测试' })).status).toBe(200);
beforeAll(async () => {
  ctx = await setup();
  await seedInventoryDemo(ctx.sql, ctx.config);
  p = await setupPeople(ctx);
  boss = ctx.owner;
  const buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  day = todayIn(ctx.config.timezone);
  const [s] = await ctx.sql`SELECT id,entity_id FROM stores ORDER BY id LIMIT 1`;
  storeId = Number(s!.id);
  entityId = Number(s!.entityId);
  const [sp] = await ctx.sql`UPDATE suppliers SET admission='approved' WHERE code='S004' RETURNING id,name`;
  canonical = sp!.name;
  const [m] = await ctx.sql`SELECT id FROM materials WHERE code='M016'`;
  const created = await post(
    '/api/erp/shop/skus',
    {
      skuCode: 'X02-SYN',
      supplierId: Number(sp!.id),
      materialId: Number(m!.id),
      priceCents: 100000,
      taxRateBp: 0,
      moqMilli: 1,
      freightCents: 1,
      validUntil: shiftDate(day, 30),
      leadDays: 3,
      storeIds: [],
    },
    buyer,
  );
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  skuId = created.body.id;
  expect((await post(`/api/erp/shop/skus/${skuId}/submit`, {}, buyer)).status).toBe(200);
  const approved = await post(`/api/erp/shop/skus/${skuId}/approve`, {});
  expect(approved.status).toBe(200);
  priceVersion = approved.body.priceVersion;
}, 60000);
afterAll(async () => ctx.close());

it('别名必须由有权供应链负责人维护，先商城后 OA 按主体累计，取消释放，不泄露商城单价', async () => {
  const endpoint = '/api/gf/petty/aliases?supplierCode=S004';
  const view = async () => (await api(ctx.app, p.cookies.gf_sc!, 'GET', endpoint)).body;
  expect((await api(ctx.app, p.cookies.gf_clerk!, 'GET', endpoint)).status).toBe(403);
  const checked = await view();
  expect(checked).toMatchObject({ entityId, supplierName: canonical, supplierCode: 'S004', aliases: [] });
  const link = { supplierCode: 'S004', alias, checked };
  expect((await post('/api/gf/petty/aliases', { supplierCode: 'S004', alias }, p.cookies.gf_sc!)).status).toBe(400);
  for (const overrides of [{ supplierName: '合成变更' }, { entityId: entityId + 1 }, { supplierId: checked.supplierId + 1 }]) {
    expect((await post('/api/gf/petty/aliases', { ...link, checked: { ...checked, ...overrides } }, p.cookies.gf_sc!)).body.error.code).toBe('GF_ALIAS_CHANGED');
  }
  expect((await post('/api/gf/petty/aliases', link, p.cookies.gf_clerk!)).status).toBe(403);
  await Promise.all([link, { ...link, alias: alias + ' ' }].map(async (input) => expect((await post('/api/gf/petty/aliases', input, p.cookies.gf_sc!)).status).toBe(200)));
  expect((await view()).aliases).toEqual([alias]);
  const d = await dept();
  const a = await mall(d);
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  expect(await quota(d)).toMatchObject({ dayFrozen: 600001, monthFrozen: 600001 });
  const b = form(p.deptId, alias, 400000);
  const v = await post('/api/gf/petty/preview', b, p.cookies.gf_clerk!);
  expect(v.body).toMatchObject({ supplierRoute: 'formal', combinedCents: null, pricesHidden: true });
  expect((await submit(b)).body.error.code).toBe('GF_TO_FORMAL');
  await cancel(a.body.request.id);
  expect(await quota(d)).toMatchObject({ dayFrozen: 0, monthFrozen: 0 });
});

it('先 OA 再商城，跨部门供应商累计独立于部门限额，原单撤回后恢复', async () => {
  const b = await submit(form(p.deptId, alias));
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const other = await mall(await dept());
  expect(other.body.error?.code).toBe('GF_PETTY_FORMAL');
  const doc = await api(ctx.app, p.cookies.gf_clerk!, 'GET', `/api/gf/docs/${b.body.docId}`);
  expect((await post(`/api/gf/docs/${b.body.docId}/withdraw`, { version: doc.body.version }, p.cookies.gf_clerk!)).status).toBe(200);
});

it('同主体跨部门反向并发只放一单，采购部门与商城也不能绕开', async () => {
  const d = await dept();
  const [a, b] = await Promise.all([mall(d), submit(form(p.deptId, canonical))]);
  expect([a.status, b.status].sort()).toEqual(a.status === 201 ? [201, 422] : [200, 422]);
  if (a.status === 201) {
    expect(b.body.error.code).toBe('GF_TO_FORMAL');
    await cancel(a.body.request.id);
  } else {
    expect(a.body.error.code).toBe('GF_PETTY_FORMAL');
    expect((await mall(d)).body.error.code).toBe('GF_PETTY_FORMAL');
    expect(
      (await post(`/api/gf/docs/${b.body.docId}/withdraw`, { version: (await api(ctx.app, p.cookies.gf_clerk!, 'GET', `/api/gf/docs/${b.body.docId}`)).body.version }, p.cookies.gf_clerk!)).status,
    ).toBe(200);
  }
});

it('不同供应商共享额度，跨日末签沿用原申请日与月，普通占用只记一次', async () => {
  const d = await dept();
  const first = await mall(d);
  expect(first.status).toBe(201);
  const v = await submit(form(d, '隔离的第二个供应商'));
  expect(v.status, JSON.stringify(v.body)).toBe(200);
  const id = v.body.docId;
  expect(await quota(d)).toMatchObject({ dayFrozen: 600001 });
  const old = shiftDate(day.slice(0, 7) + '-01', -1);
  // 同时把两个合成来源放到上月最后一天，模拟申请后跨月签齐。
  await ctx.sql`UPDATE gf_docs SET payload=jsonb_set(payload,'{day}',to_jsonb(${old}::text)) WHERE id=${id}`;
  await ctx.sql`UPDATE purchase_requests SET petty_day=${old} WHERE id=${first.body.request.id}`;
  for (const [i, u] of ['gf_head', 'gf_chief', 'gf_cfo'].entries()) expect((await act(ctx, p.cookies[u]!, id, i + 1)).status).toBe(200);
  const rows = await ctx.sql`SELECT pool,amount_cents,biz_date::text AS day FROM gf_quota_ledger WHERE doc_id=${id} ORDER BY pool`;
  expect(rows.map((r) => [r.pool, Number(r.amountCents), r.day])).toEqual([
    ['normal', 399999, old],
    ['special', 200001, old],
  ]);
  expect((await quota(d)).dayFrozen).toBe(0);
});

it('正式草稿保留原件、重试不多建，不可用同号再次发起 OA', async () => {
  const b = form(p.deptId, alias, 1000001);
  const r = await post('/api/gf/petty/formal', b);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await post('/api/gf/petty/formal', b)).body.draftKey).toBe(b.clientKey);
  expect((await post('/api/gf/petty/formal', { ...b, qty: 5 })).status).toBe(409);
  const draft = (await api(ctx.app, boss, 'GET', `/api/erp/requests/drafts/${b.clientKey}`)).body;
  expect(draft.pettySource).toMatchObject({ amountCents: b.amountCents, items: b.items, splitNote: b.splitNote, storeId, entityId });
  expect(draft.body.lines[0]).toMatchObject({ supplierInfo: alias, qty: '3', refPrice: '' });
  expect((await post('/api/gf/petty', b)).body.error.code).toBe('GF_PETTY_TRANSFERRED');
  expect((await quota(p.deptId)).dayFrozen).toBe(0);
});

it('零采转正式单带入来源，申请人即使是店主也须等待独立主管确认', async () => {
  const b = form(p.deptId, '合成正式转入商号', 1000001);
  expect((await post('/api/gf/petty/formal', b)).status).toBe(200);
  const [m] = await ctx.sql`SELECT id FROM materials WHERE code='M016'`;
  const submitBody = {
    clientKey: randomUUID(),
    departmentId: p.deptId,
    draftKey: b.clientKey,
    lines: [{ materialId: Number(m!.id), name: '测试耗材', purpose: '客用消耗', unit: '件', qtyMilli: 3000 }],
  };
  const r = await post('/api/erp/requests', submitBody);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.request).toMatchObject({ pettySource: { supplier: b.supplierName, amountCents: b.amountCents }, deptConfirm: { state: 'pending' } });
  expect((await post('/api/erp/requests/' + r.body.request.id + '/dept-confirm', {})).status).toBe(403);
  expect((await post('/api/erp/requests', { ...submitBody, clientKey: randomUUID() })).body.error.code).toBe('DRAFT_CLOSED');
  await cancel(r.body.request.id);
});

it('22 同信用代码在 OA 停用后商城、零采、采购均拒绝，撤销和重放保留原结果', async () => {
  const d = await dept();
  const code = '91110000123456789A';
  const [s] = await ctx.sql`UPDATE suppliers SET credit_code=${code} WHERE code='S004' RETURNING id`;
  const [m] = await ctx.sql`SELECT id FROM materials WHERE code='M016'`;
  const opened = await mall(d, 1000);
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  const request = opened.body.request.id;
  const payload = { clientKey: randomUUID(), supplierId: Number(s!.id), orderDate: day, action: 'save', lines: [{ materialId: Number(m!.id), purchaseQtyMilli: 1000, priceCents: 100 }] };
  const saved = await post('/api/purchase-orders', payload);
  expect(saved.status, JSON.stringify(saved.body)).toBe(201);
  const id = saved.body.po.id;
  await ctx.sql`INSERT INTO gf_suppliers(supplier_no,name,credit_code,status,created_by) VALUES ('GFTEST22','停用合成供应商',${code},'disabled',${p.ids.gf_sc!}),('GFTEST22B','合成已退出厂商','91110000123456789B','exited',${p.ids.gf_sc!})`;
  const refused = await mall(d, 1000);
  expect(refused.body.error?.code, JSON.stringify(refused.body)).toBe('GF_SUPPLIER_STOPPED');
  for (const name of [canonical, '停用合成供应商', '合成 已退出厂商']) {
    const r = await submit(form(p.deptId, name, 10000));
    expect(r.body.error?.code, JSON.stringify(r.body)).toBe('GF_SUPPLIER_STOPPED');
  }
  const blocked = await post('/api/purchase-orders/' + id + '/submit', {});
  expect(blocked.body.error?.code, JSON.stringify(blocked.body)).toBe('GF_SUPPLIER_STOPPED');
  expect((await post('/api/purchase-orders', payload)).body.po.id).toBe(id);
  expect((await ctx.sql`SELECT status FROM purchase_orders WHERE id=${id}`)[0]!.status).toBe('draft');
  await cancel(request);
  expect((await post('/api/purchase-orders/' + id + '/cancel', { reason: '供应商停用' })).status).toBe(200);
});

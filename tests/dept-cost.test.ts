// 每月使用成本（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节，迁移 1101）：和「库存 → 成本」对得上、单列的不进合计、谁能看。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMonths, monthEnd, monthOf, monthStart, type DeptCostDetail, type DeptCostDoc, type DeptCostSummary } from '../src/shared/dept-cost';
import type { CostReport } from '../src/shared/stock-usage';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today = '';
let month = '';
let last = '';
let lastDay = '';
let bathId = 0;
let bathWh = 0;
let head = '';
let clerk = '';
let keeper = '';
let finance = '';
let outreach = '';
const P = '/api/erp/dept-cost';
const q = (n: number) => Math.round(n * 1000);
const post = (cookie: string, url: string, body: Record<string, unknown>) => api(ctx.app, cookie, 'POST', url, { clientKey: randomUUID(), ...body });
const doc = async (body: Record<string, unknown>): Promise<number> => {
  const r = await post(ctx.owner, '/api/inventory/docs', { docDate: today, approveNow: true, ...body });
  if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  if (r.body.doc.status !== 'confirmed') throw new Error(`没有生效：${r.body.doc.status}`);
  return r.body.doc.id;
};
const material = async (code: string, category: string | null, refPriceCents: number | null, over: Record<string, unknown> = {}): Promise<number> => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
    code,
    name: `成本物品${code}`,
    inventoryUnit: '个',
    purchaseUnit: '个',
    purchaseFactorMilli: 1000,
    refPriceCents,
    ...over,
  });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  if (category) await ctx.sql`UPDATE materials SET category_id = (SELECT id FROM material_categories WHERE code = ${category}) WHERE id = ${r.body.id}`;
  return r.body.id;
};
const get = async <T>(cookie: string, path = '', m = month) => api<T>(ctx.app, cookie, 'GET', `${P}${path}?month=${m}`);
const summary = async (m = month) => (await get<DeptCostSummary>(ctx.owner, '', m)).body;
const bath = async (m = month) => (await summary(m)).rows.find((r) => r.departmentId === bathId)!;
const report = async (m = month) => (await api<CostReport>(ctx.app, ctx.owner, 'GET', `/api/inventory/cost?from=${monthStart(m)}&to=${monthEnd(m)}`)).body;
/** 对账：两边的耗用加报损一样（盘点差异只在这边，单列的四样里设备分摊只在这边） */
const reconcile = async (m = month) => {
  const c = (await summary(m)).company!;
  expect(c.consumeCents + c.damageCents + c.saleCents + c.recipeCents + c.linenCents).toBe((await report(m)).usage.totalCents);
  expect(c.totalCents).toBe(c.consumeCents + c.damageCents + c.countCents + c.virtualCents);
};

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  month = monthOf(today);
  last = addMonths(month, -1);
  lastDay = monthEnd(last);
  const [d] = await ctx.sql<{ id: number; wh: number }[]>`SELECT d.id, w.id AS wh FROM departments d JOIN warehouses w ON w.department_id = d.id WHERE d.name = '男宾部'`;
  bathId = Number(d!.id);
  bathWh = Number(d!.wh);
  const mk = async (username: string, over: Record<string, unknown>) => {
    const id = await createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', password: PASSWORD, mustChangePassword: false, ...over } as never);
    return { id, cookie: await login(ctx.app, username) };
  };
  const h = await mk('dc-head', { position: 'male.lead', departmentId: bathId });
  head = h.cookie;
  await ctx.sql`UPDATE departments SET head_id = ${h.id} WHERE id = ${bathId}`;
  clerk = (await mk('dc-clerk', { position: 'male.staff', departmentId: bathId })).cookie;
  keeper = (await mk('dc-keeper', { position: 'finance.keeper' })).cookie;
  finance = (await mk('dc-finance', { position: 'finance.lead' })).cookie;
  outreach = (await mk('dc-outreach', { position: 'outreach.lead' })).cookie;
});
afterAll(async () => ctx?.close());

describe('和「库存 → 成本」对得上', () => {
  let shoe = 0;
  it('耗用、报损、台面日耗、盘点、作废都算对：领到部门不算；作废按作废那天冲回', async () => {
    shoe = await material('DC-1', '0406', 250);
    const brush = await material('DC-2', '0406', 100, { counterUse: true });
    await doc({ docType: 'opening', lines: [shoe, brush].map((materialId) => ({ materialId, qtyMilli: q(100) })) });
    const issue = (materialId: number, n: number, docDate = today) => doc({ docType: 'issue', docDate, departmentId: bathId, handler: '男宾部', lines: [{ materialId, qtyMilli: q(n) }] });
    await issue(shoe, 40);
    expect(await bath()).toMatchObject({ totalCents: 0 });
    // 台面日耗品领到部门就算用掉
    await issue(brush, 10);
    expect(await bath()).toMatchObject({ consumeCents: 1_000 });
    const use = (n: number, docDate = today, docType = 'direct_use') =>
      doc({ docType, docDate, warehouseId: bathWh, purpose: '客用消耗', note: '合成', lines: [{ materialId: shoe, qtyMilli: q(n) }] });
    await use(4);
    const wrong = await use(6);
    await use(2, today, 'damage');
    await use(3, lastDay);
    expect(await bath()).toMatchObject({ consumeCents: 1_000 + 2_500, damageCents: 500, previousCents: 750 });
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${wrong}/void`, { reason: '点错了' })).status).toBe(200);
    expect(await bath()).toMatchObject({ consumeCents: 1_000 + 1_000, damageCents: 500 });
    expect((await bath(last)).totalCents).toBe(750);
    await reconcile();
    await reconcile(last);
  });

  it('盘点：少了加、多了减；原因选「耗用」的已经在耗用里，不重复', async () => {
    const before = await bath();
    const stock = async () => Number((await ctx.sql<{ n: number }[]>`SELECT stock_milli AS n FROM warehouse_stock WHERE warehouse_id = ${bathWh} AND material_id = ${shoe}`)[0]!.n);
    const count = async (delta: number, diffReason: string) => {
      const book = await stock();
      await doc({ docType: 'count', warehouseId: bathWh, lines: [{ materialId: shoe, countedMilli: book + q(delta), expectedBookMilli: book, diffReason, diffNote: '合成' }] });
    };
    await count(-2, 'unknown');
    expect((await bath()).countCents).toBe(500);
    await count(1, 'unknown');
    expect((await bath()).countCents).toBe(250);
    await count(-4, 'consumed');
    const after = await bath();
    expect(after.countCents).toBe(250);
    expect(after.consumeCents).toBe(before.consumeCents + 1_000);
    expect(after.totalCents).toBe(after.consumeCents + after.damageCents + 250);
    await reconcile();
  });

  it('卖出的商品、总仓自动扣的料单列，不进合计；总仓自己的报损算在总仓那一行', async () => {
    const wine = await material('DC-3', '0210', 5_000);
    const rice = await material('DC-4', '0106', 300);
    await doc({ docType: 'opening', lines: [wine, rice].map((materialId) => ({ materialId, qtyMilli: q(50) })) });
    const before = (await summary()).company!;
    const batch = async (kind: string, materialId: number, n: number) => {
      const id = await doc({ docType: 'direct_use', purpose: '客用消耗', note: '合成', lines: [{ materialId, qtyMilli: q(n) }] });
      await ctx.sql`INSERT INTO stock_usage_batches (kind, warehouse_id, status, inv_doc_id, doc_date) VALUES (${kind}, 1, 'done', ${id}, ${today})`;
    };
    await batch('sale', wine, 2);
    await batch('recipe', rice, 3);
    await doc({ docType: 'damage', note: '摔了', lines: [{ materialId: wine, qtyMilli: q(1) }] });
    const s = await summary();
    expect(s.company).toMatchObject({ saleCents: 10_000, recipeCents: 900, damageCents: before.damageCents + 5_000, totalCents: before.totalCents + 5_000 });
    expect(s.rows.find((r) => r.departmentId === 0)).toMatchObject({ name: '总仓', damageCents: 5_000, saleCents: 10_000, recipeCents: 900 });
    await reconcile();
  });

  it('没有成本、按 0 算的列出来；有成本的不列', async () => {
    const mystery = await material('DC-5', null, null);
    await doc({ docType: 'opening', lines: [{ materialId: mystery, qtyMilli: q(5) }] });
    await doc({ docType: 'issue', departmentId: bathId, handler: '男宾部', lines: [{ materialId: mystery, qtyMilli: q(5) }] });
    await doc({ docType: 'direct_use', warehouseId: bathWh, purpose: '客用消耗', note: '合成', lines: [{ materialId: mystery, qtyMilli: q(1) }] });
    expect((await summary()).unpriced.map((u) => u.code)).toEqual(['DC-5']);
  });

  it('点进去：大类、每样东西、每张单加起来都等于上一层', async () => {
    const d = (await get<DeptCostDetail>(ctx.owner, `/${bathId}`)).body;
    expect(d.materials.reduce((n, m) => n + m.totalCents, 0) + d.virtuals.reduce((n, v) => n + v.cents, 0)).toBe(d.row.totalCents);
    expect(d.materials.find((m) => m.code === 'DC-1')!.major).toBe('客用消耗品');
    expect(d.materials.find((m) => m.code === 'DC-5')!.major).toBe('没归类');
    const m = d.materials.find((x) => x.code === 'DC-1')!;
    const docs = (await get<DeptCostDoc[]>(ctx.owner, `/${bathId}/materials/${m.materialId}`)).body;
    expect(docs.reduce((n, x) => n + x.cents, 0)).toBe(m.totalCents);
    expect(docs.some((x) => x.voided && x.cents < 0)).toBe(true);
    const csv = await ctx.app.inject({ method: 'GET', url: `${P}/export?month=${month}`, headers: { cookie: ctx.owner } });
    expect(csv.body).toContain('全公司');
    expect(csv.body).toContain('DC-1');
  });
});

describe('虚拟资产与设备', () => {
  it('主管确认以后才算，按天摊进这个部门；设备单列', async () => {
    const before = await bath();
    const fields = { name: '合成软件', kind: 'software', keeperId: ctx.ownerId, costCents: 10_000, boughtOn: today, expiresOn: null };
    const made = await post(clerk, '/api/erp/virtual-assets', { departmentId: bathId, ...fields });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await bath()).virtualCents).toBe(0);
    const a = made.body.asset;
    expect((await post(head, `/api/erp/virtual-assets/${a.id}/act`, { action: 'confirm', expectedVersion: a.version })).status).toBe(200);
    expect(await bath()).toMatchObject({ virtualCents: 10_000, totalCents: before.totalCents + 10_000 });
    // 长期有效的后来填了打算用几个月：改成按天摊
    const edit = await post(head, `/api/erp/virtual-assets/${a.id}/act`, { action: 'edit', expectedVersion: a.version + 1, fields: { ...fields, plannedMonths: 10 } });
    expect(edit.body.asset.plannedMonths).toBe(10);
    const daily = (await bath()).virtualCents;
    expect(daily).toBeGreaterThan(0);
    expect(daily).toBeLessThan(100);
    // 停用：剩下的一次算进当月
    await post(head, `/api/erp/virtual-assets/${a.id}/act`, { action: 'stop', expectedVersion: a.version + 2, reason: '不用了' });
    expect((await bath()).virtualCents).toBe(10_000);

    const total = (await bath()).totalCents;
    const card = await post(ctx.owner, '/api/erp/assets', { name: '合成空调', category: 'fixed', departmentId: bathId, originalCents: 360_000, acquiredOn: today, quantity: 1 });
    expect(card.status, JSON.stringify(card.body)).toBe(201);
    expect(await bath()).toMatchObject({ assetCents: 10_000, totalCents: total });
    const id = card.body.card.id;
    await api(ctx.app, ctx.owner, 'POST', `/api/erp/assets/${id}/change`, { kind: 'edit', name: '合成空调', expectedVersion: card.body.card.version, usefulMonths: 12 });
    expect((await bath()).assetCents).toBe(30_000);
  });
});

describe('谁能看', () => {
  it('主管只看自己部门，看不到别的部门和全公司；员工、库管、外联部直接访问接口也拒绝', async () => {
    const s = (await get<DeptCostSummary>(head)).body;
    expect(s).toMatchObject({ all: false, company: null });
    expect(s.rows.map((r) => r.departmentId)).toEqual([bathId]);
    expect(s.unpriced.map((u) => u.code)).toEqual(['DC-5']);
    expect((await get(head, `/${bathId}`)).status).toBe(200);
    const [other] = await ctx.sql<{ id: number }[]>`SELECT id FROM departments WHERE active AND id <> ${bathId} ORDER BY id LIMIT 1`;
    for (const path of [`/${other!.id}`, '/0', `/${other!.id}/materials/1`, '/0/materials/1']) expect((await get(head, path)).status, path).toBe(403);
    expect((await get<string>(head, '/export')).body).not.toContain('全公司');
    expect((await get(finance)).status).toBe(200);
    for (const [who, cookie] of Object.entries({ clerk, keeper, outreach }))
      for (const path of ['', '/export', `/${bathId}`, `/${bathId}/materials/1`]) expect((await get(cookie, path)).status, `${who} ${path}`).toBe(403);
    expect((await api(ctx.app, null, 'GET', P)).status).toBe(401);
    // 登录信息里带着自己当主管的部门，导航按它显示
    expect((await api(ctx.app, head, 'GET', '/api/auth/me')).body.headOf).toEqual([bathId]);
    expect((await api(ctx.app, clerk, 'GET', '/api/auth/me')).body.headOf).toEqual([]);
  });
  it('起算月份：之前的不给数；看到的不是最新的改不动；主管改不了', async () => {
    const put = (cookie: string, startMonth: string | null, expected: string | null) => api(ctx.app, cookie, 'PUT', `${P}/start`, { startMonth, expected });
    expect((await put(head, month, null)).status).toBe(403);
    expect((await put(finance, month, null)).status).toBe(200);
    expect((await put(finance, month, null)).status).toBe(200);
    expect((await put(finance, last, null)).status).toBe(409);
    expect(await summary(last)).toMatchObject({ beforeStart: true, rows: [], company: null, startMonth: month });
    expect((await get(ctx.owner, `/${bathId}`, last)).status).toBe(400);
    expect((await get(ctx.owner, '/export', last)).status).toBe(400);
    expect((await bath()).previousCents).toBeNull();
    expect((await put(finance, null, month)).status).toBe(200);
    expect((await bath(last)).totalCents).toBe(750);
  });
  it('还没到的月份拒绝', async () => {
    expect((await get(ctx.owner, '', addMonths(month, 1))).status).toBe(400);
  });
});

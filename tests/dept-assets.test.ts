// 部门资产页（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：耗用、报损按管法核对，选了用途不用写说明，确认作废，结存带管法，设备不带原值。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WarehouseStockRow } from '../src/shared/inventory';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let dept: { id: number; wh: number };
let staff: string;
let other: string;
const m: Record<'towel' | 'broom' | 'wine' | 'sheet', number> = { towel: 0, broom: 0, wine: 0, sheet: 0 };

const doc = (cookie: string, body: Record<string, unknown>) => api(ctx.app, cookie, 'POST', '/api/erp/dept-stock/docs', { clientKey: randomUUID(), docDate: today, warehouseId: dept.wh, ...body });
const use = (materialId: number, over: Record<string, unknown> = {}) => doc(staff, { docType: 'direct_use', purpose: '客用消耗', lines: [{ materialId, qtyMilli: 1000 }], ...over });
const stock = async (): Promise<WarehouseStockRow[]> => (await api(ctx.app, staff, 'GET', `/api/erp/dept-stock/${dept.id}/stock`)).body;
const left = async (id: number) => (await stock()).find((r) => r.materialId === id)!.stockMilli;

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  const depts = await ctx.sql<{ id: number; name: string; wh: number }[]>`SELECT d.id, d.name, w.id AS wh FROM departments d JOIN warehouses w ON w.department_id = d.id`;
  dept = depts.find((d) => d.name === '男宾部')!;
  const mk = (username: string, departmentId: number) =>
    createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', duties: ['request'] as never, departmentId, password: PASSWORD, mustChangePassword: false });
  await mk('da-staff', dept.id);
  await mk('da-other', depts.find((d) => d.name === '餐饮部')!.id);
  [staff, other] = (await Promise.all(['da-staff', 'da-other'].map((u) => login(ctx.app, u)))) as [string, string];
  for (const [key, code] of Object.entries({ towel: '0407', broom: '0907', wine: '0210', sheet: '0604' }) as [keyof typeof m, string][]) {
    const [row] = await ctx.sql<{ id: number }[]>`
      INSERT INTO materials (code, name, inventory_unit, purchase_unit, purchase_factor_milli, category_id, former_codes)
      VALUES (${`DAS-${key}`}, ${`资产页 ${key}`}, '个', '箱', 10000, (SELECT id FROM material_categories WHERE code = ${code}), ${[`OLD-${key}`]}) RETURNING id`;
    m[key] = Number(row!.id);
  }
  const r = await doc(ctx.owner, { docType: 'opening', approveNow: true, lines: Object.values(m).map((materialId) => ({ materialId, qtyMilli: 20_000 })) });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
});
afterAll(() => ctx?.close());

describe('部门资产页', () => {
  it('结存带实际的管法、小类编码与旧编码', async () => {
    expect((await stock()).find((r) => r.materialId === m.broom)).toMatchObject({
      manageMode: 'durable',
      categoryCode: '0907',
      formerCodes: ['OLD-broom'],
      purchaseUnit: '箱',
      purchaseFactorMilli: 10_000,
    });
  });

  it('只有消耗的能填耗用；耐用的、商品报损；布草都不在这里办', async () => {
    expect((await use(m.towel)).status).toBe(201);
    for (const id of [m.broom, m.wine, m.sheet]) {
      const r = await use(id);
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('MANAGE_MODE_MISMATCH');
    }
    const damage = (id: number) => doc(staff, { docType: 'damage', note: '摔坏了', lines: [{ materialId: id, qtyMilli: 1000 }] });
    expect((await damage(m.broom)).status).toBe(201);
    expect((await damage(m.sheet)).status).toBe(422);
    expect(await left(m.broom)).toBeLessThanOrEqual(20_000);
    expect(await left(m.wine)).toBe(20_000);
  });

  it('选了用途不用写说明；用途是「其他」的、没带用途的要写', async () => {
    const r = await use(m.towel);
    expect(r.body.doc).toMatchObject({ status: 'confirmed', usePurpose: '客用消耗', note: '' });
    expect((await use(m.towel, { purpose: '其他' })).status).toBe(400);
    expect((await use(m.towel, { purpose: '其他', note: '给施工队了' })).status).toBe(201);
    expect((await use(m.towel, { purpose: null })).status).toBe(400);
  });

  it('原样重提只记一次，中间改了管法也拿回原结果；确认作废以后原请求晚到不再登记；别人查不了、作废不了', async () => {
    const key = randomUUID();
    const before = await left(m.towel);
    const first = await use(m.towel, { clientKey: key });
    expect(first.status).toBe(201);
    await ctx.sql`UPDATE materials SET manage_mode = 'durable' WHERE id = ${m.towel}`;
    const again = await use(m.towel, { clientKey: key });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.doc.id).toBe(first.body.doc.id);
    await ctx.sql`UPDATE materials SET manage_mode = NULL WHERE id = ${m.towel}`;
    expect(await left(m.towel)).toBe(before - 1000);
    expect((await api(ctx.app, staff, 'GET', `/api/erp/ops/${key}?type=inv_doc`)).body).toMatchObject({ found: true, refId: first.body.doc.id });
    expect((await api(ctx.app, other, 'GET', `/api/erp/ops/${key}?type=inv_doc`)).status).toBe(403);

    const lost = randomUUID();
    expect((await api(ctx.app, staff, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'inv_doc', summary: '没填成的耗用' })).body.abandoned).toBe(true);
    const late = await use(m.towel, { clientKey: lost });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('OP_ABANDONED');
    expect(await left(m.towel)).toBe(before - 1000);
  });

  it('设备：本部门的看得到、不带原值，报废的不列；别的部门看不到', async () => {
    const card = (name: string) => ({ clientKey: randomUUID(), name, category: 'fixed', departmentId: dept.id, location: '前厅', keeper: '小王', originalCents: 123_400, acquiredOn: today });
    const keep = await api(ctx.app, ctx.owner, 'POST', '/api/erp/assets', card('资产页冰箱'));
    expect(keep.status, JSON.stringify(keep.body)).toBe(201);
    const gone = await api(ctx.app, ctx.owner, 'POST', '/api/erp/assets', card('资产页旧电视'));
    await api(ctx.app, ctx.owner, 'POST', `/api/erp/assets/${gone.body.card.id}/change`, { kind: 'scrap', expectedVersion: 1, reason: '屏幕坏了' });
    const r = await api(ctx.app, staff, 'GET', `/api/erp/dept-stock/${dept.id}/assets`);
    expect(r.body.items.map((a: { name: string }) => a.name)).toEqual(['资产页冰箱']);
    expect(JSON.stringify(r.body)).not.toContain('123400');
    expect((await api(ctx.app, other, 'GET', `/api/erp/dept-stock/${dept.id}/assets`)).status).toBe(403);
  });
});

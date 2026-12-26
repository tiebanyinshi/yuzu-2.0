// 旧货出库（店主 2026-12-26「出库的话出库到他们对应的那里」「进货领用都录」，docs/OLD_STOCK.md 第 3 节，迁移 1147）。
// 拦的是：总仓扣了、部门小仓没加；食材一直挂在小仓里；出得比有的多；同一张单录两遍；补录的单让部门再签收一次；自查对不上。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InvDoc, InventorySettings, Material } from '../src/shared/inventory';
import type { OldStockContext, OldStockOutRowInput, OldStockResult, OldStockTable } from '../src/shared/old-stock';
import { createStaff } from '../src/server/modules/staff';
import { api, login, milli as q, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let keeper = '';
let bath = '';
let men = { id: 0, name: '男宾部', warehouseId: 0 };
let kitchen = { id: 0, name: '出品部', warehouseId: 0 };
const P = '/api/inventory/old-stock';
type Body = Record<string, unknown>;
const uniq = (name: string) => `${name}${randomUUID().slice(0, 6)}`;
/** 先录进货，得到总仓里有货的一样 */
const stocked = async (qty = 20, over: Body = {}) => {
  const name = uniq('旧货');
  const r = await api<OldStockResult>(ctx.app, keeper, 'POST', P, {
    clientKey: randomUUID(),
    date: '2026-11-01',
    rows: [{ row: 1, materialId: null, name, unit: '瓶', qtyMilli: q(qty), priceE4: 20_000, ...over }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.made[0]!;
};
const row = (m: { id: number; name: string }, over: Partial<OldStockOutRowInput> = {}, n = 1): OldStockOutRowInput => ({
  row: n,
  materialId: m.id,
  name: m.name,
  spec: '',
  unit: '瓶',
  qtyMilli: q(5),
  date: null,
  departmentId: men.id,
  used: false,
  note: '',
  again: false,
  ...over,
});
const out = (rows: OldStockOutRowInput[], over: Body = {}, cookie = keeper) =>
  api<OldStockResult>(ctx.app, cookie, 'POST', `${P}/out`, { clientKey: randomUUID(), fileName: '', date: '2026-11-02', rows, ...over });
const central = async (id: number) => (await api<Material>(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${id}`)).body.stockMilli;
const inDept = async (id: number, warehouseId: number) => {
  const [r] = await ctx.sql<{ n: number }[]>`SELECT coalesce(sum(stock_milli), 0)::bigint AS n FROM warehouse_stock WHERE material_id = ${id} AND warehouse_id = ${warehouseId}`;
  return Number(r!.n);
};
const errorOf = (r: { body: unknown }) => (r.body as { error: { code: string; message: string; details?: { rows?: { row: number; code: string; message: string }[] } } }).error;
const doc = async (id: number, cookie = ctx.owner) => (await api<InvDoc>(ctx.app, cookie, 'GET', `/api/inventory/docs/${id}`)).body;

beforeAll(async () => {
  ctx = await setup();
  const mk = async (username: string, position: string) => {
    await createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', position: position as never, password: PASSWORD, mustChangePassword: false });
    return login(ctx.app, username);
  };
  keeper = await mk('oo-keeper', 'finance.keeper');
  bath = await mk('oo-bath', 'male.staff');
  const dept = async (name: string) => {
    const [d] = await ctx.sql<
      { id: number; warehouseId: number }[]
    >`SELECT d.id, w.id AS warehouse_id FROM departments d JOIN warehouses w ON w.department_id = d.id WHERE d.name = ${name} AND d.active`;
    return { id: Number(d!.id), name, warehouseId: Number(d!.warehouseId) };
  };
  men = await dept('男宾部');
  kitchen = await dept('出品部');
});
afterAll(async () => ctx?.close());

describe('出库', () => {
  it('从总仓减、进那个部门的小仓；算用掉的不挂在小仓；一天一个部门一张单，不用签收', async () => {
    const [towel, meat] = [await stocked(), await stocked()];
    const r = await out(
      [
        row(towel, { note: '开荒用' }),
        row(meat, { departmentId: kitchen.id, used: true, qtyMilli: q(8), name: `${meat.name}写法不同`, date: '2026-11-03' }, 2),
        row(towel, { date: '2026-11-03', qtyMilli: q(2) }, 3),
      ],
      { fileName: '出库单.xlsx' },
    );
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.docs.map((d) => [d.docDate, d.department, d.lines]).sort()).toEqual([
      ['2026-11-02', '男宾部', 1],
      ['2026-11-03', '出品部', 1],
      ['2026-11-03', '男宾部', 1],
    ]);
    expect(r.body.made).toEqual([]);
    expect([await central(towel.id), await inDept(towel.id, men.warehouseId)]).toEqual([q(13), q(7)]);
    expect([await central(meat.id), await inDept(meat.id, kitchen.warehouseId)]).toEqual([q(12), 0]);
    const eaten = await doc(r.body.docs.find((d) => d.department === '出品部')!.id);
    expect(eaten).toMatchObject({ docType: 'issue', status: 'confirmed', fromOldStock: true, deptSign: null, lines: [{ note: expect.stringContaining('写法不同') }] });
    // 部门那边不出现待签收，也签不了
    const list = await api<{ rows?: { id: number }[] } | { id: number }[]>(ctx.app, ctx.owner, 'GET', '/api/inventory/docs?type=issue&unsigned=1');
    expect(JSON.stringify(list.body)).not.toContain(r.body.docs[0]!.docNo);
    expect((await api(ctx.app, bath, 'POST', `/api/erp/dept-stock/docs/${r.body.docs[0]!.id}/sign`, { note: '' })).status).toBeGreaterThanOrEqual(400);
    // 库存自查：结存等于流水合计，领料单两边对得上
    const check = await api<{ items: { key: string; ok: boolean; detail: string }[] } | { key: string; ok: boolean; detail: string }[]>(ctx.app, ctx.owner, 'GET', '/api/inventory/checks');
    expect(check.status, JSON.stringify(check.body)).toBe(200);
    const items = Array.isArray(check.body) ? check.body : check.body.items;
    expect(items.length).toBeGreaterThan(5);
    expect(items.filter((x) => !x.ok)).toEqual([]);
  });

  it('员工餐的食材出到「员工食堂」：单独一张单，领走就算用掉，不记到出品部', async () => {
    const canteen = (await api<{ id: number; name: string; canteen: boolean }[]>(ctx.app, keeper, 'GET', '/api/inventory/departments')).body.find((d) => d.canteen)!;
    expect(canteen.name).toBe('员工食堂');
    const veg = await stocked();
    const r = await out([row(veg, { departmentId: canteen.id, used: true, qtyMilli: q(6) }), row(veg, { departmentId: kitchen.id, used: true, qtyMilli: q(4) }, 2)]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.docs.map((d) => d.department).sort()).toEqual(['出品部', '员工食堂']);
    const used = await ctx.sql<{ departmentId: number; qty: number }[]>`
      SELECT w.department_id, -sum(v.qty_delta_milli)::int AS qty FROM stock_moves v JOIN warehouses w ON w.id = v.warehouse_id
      WHERE v.material_id = ${veg.id} AND v.move_type = 'direct_use' GROUP BY w.department_id ORDER BY 1`;
    expect(Object.fromEntries(used.map((u) => [u.departmentId, u.qty]))).toEqual({ [canteen.id]: q(6), [kitchen.id]: q(4) });
  });

  it('台面日耗品不管怎么标都当场耗用', async () => {
    const soap = await stocked();
    await ctx.sql`UPDATE materials SET counter_use = true WHERE id = ${soap.id}`;
    expect((await out([row(soap)])).status).toBe(201);
    expect([await central(soap.id), await inDept(soap.id, men.warehouseId)]).toEqual([q(15), 0]);
  });

  it('有一行不对整份不出：总仓不够（按行往下减）、单位不对、没选部门、停用的部门、日期不对', async () => {
    const [a, b] = [await stocked(10), await stocked()];
    const [off] = await ctx.sql<{ id: number }[]>`INSERT INTO departments (name, active) VALUES (${uniq('停用')}, false) RETURNING id`;
    const e = errorOf(
      await out([
        row(a, { qtyMilli: q(7) }, 1),
        row(a, { qtyMilli: q(4), departmentId: kitchen.id }, 2),
        row(a, { qtyMilli: q(3), departmentId: kitchen.id }, 3),
        row(b, { unit: '箱' }, 4),
        row(b, { departmentId: Number(off!.id) }, 5),
        row(b, { date: '2099-01-01' }, 6),
      ]),
    );
    expect(e.details!.rows!.map((x) => [x.row, x.code])).toEqual([
      [2, 'short'],
      [4, 'invalid'],
      [5, 'invalid'],
      [6, 'invalid'],
    ]);
    expect(e.message).toContain('总仓只剩 3 瓶');
    expect(errorOf(await out([row(b, { departmentId: null })])).message).toContain('要选领用部门');
    expect((await out([row(b, { departmentId: null })], { departmentId: kitchen.id })).status).toBe(201);
    expect([await central(a.id), await inDept(a.id, men.warehouseId), await inDept(b.id, kitchen.warehouseId)]).toEqual([q(10), 0, q(5)]);
  });

  it('同一张单再录先问；没收到回音原样重提只出一次；作废以后晚到的不出', async () => {
    const m = await stocked();
    const body = { clientKey: randomUUID() };
    const [a, b] = await Promise.all([out([row(m)], body), out([row(m)], body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(await central(m.id)).toBe(q(15));
    expect(errorOf(await out([row(m)])).details!.rows![0]!.code).toBe('again');
    // 自己写了日期、不是同一天，或者别的部门：是另一笔
    expect((await out([row(m, { date: '2026-11-05' }), row(m, { departmentId: kitchen.id }, 2)])).status).toBe(201);
    expect((await out([row(m, { again: true, qtyMilli: q(1) })])).status).toBe(201);
    expect(await central(m.id)).toBe(q(4));
    const c = (await api<OldStockContext>(ctx.app, keeper, 'GET', P)).body;
    expect(c.issued.filter((x) => x.materialId === m.id && x.departmentId === men.id)).toHaveLength(2);
    expect((await api(ctx.app, keeper, 'GET', `/api/erp/ops/${body.clientKey}?type=old_stock_out`)).body).toMatchObject({ found: true, refId: a.body.import.id });
    const clientKey = randomUUID();
    expect((await api(ctx.app, keeper, 'POST', `/api/erp/ops/${clientKey}/abandon`, { type: 'old_stock_out', summary: '旧货出库' })).status).toBe(200);
    expect(errorOf(await out([row(m, { again: true })], { clientKey })).code).toBe('OP_ABANDONED');
  });

  it('两个人同时出同一样，加起来不会超过总仓有的', async () => {
    const m = await stocked(8);
    const rs = await Promise.all([out([row(m)]), out([row(m, { departmentId: kitchen.id })])]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await central(m.id)).toBe(q(3));
  });

  it('录错了能冲：两边的数都退回来；补录的是以前月份也能冲', async () => {
    const m = await stocked();
    const r = await out([row(m), row(m, { used: true, departmentId: kitchen.id }, 2)], { date: '2026-10-09' });
    for (const d of r.body.docs) {
      const v = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${d.id}/void`, { reason: '录错了' });
      expect(v.status, JSON.stringify(v.body)).toBe(200);
    }
    expect([await central(m.id), await inDept(m.id, men.warehouseId), await inDept(m.id, kitchen.warehouseId)]).toEqual([q(20), 0, 0]);
  });

  it('一千行一次出完', async () => {
    const m = await stocked(5000);
    const rows = Array.from({ length: 1000 }, (_, i) => row(m, { qtyMilli: q(1), departmentId: i % 2 ? men.id : kitchen.id, used: i % 4 === 0 }, i + 1));
    const t = Date.now();
    const r = await out(rows);
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(201);
    expect(Date.now() - t).toBeLessThan(20_000);
    expect(r.body.docs).toHaveLength(10);
    expect(await central(m.id)).toBe(q(4000));
  }, 60_000);
});

describe('开关、权限、表格', () => {
  it('和旧货入库同一个开关；没有录库存权限的进不来', async () => {
    const m = await stocked();
    expect((await out([row(m)], {}, bath)).status).toBe(403);
    const now = (await api<InventorySettings>(ctx.app, ctx.owner, 'GET', '/api/inventory/settings')).body;
    await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...now, oldStock: false });
    try {
      expect(errorOf(await out([row(m)])).code).toBe('OLD_STOCK_OFF');
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...now, oldStock: true });
    }
  });
  it('门店的出库单读得出；空白表格里能选部门', async () => {
    const read = (body: Body) => api<OldStockTable>(ctx.app, keeper, 'POST', `${P}/read?way=out`, body);
    const r = await read({ fileName: '出库单.csv', csv: '序号,商品编码,商品名称,规格型号,单位,应发数量,实发数量,单价,金额,备注\n1,,甲,,瓶,5,4,,,\n合计,,,,,5,4,,,' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.sheets[0]).toMatchObject({ guess: { name: 2, unit: 4, qty: 6, dept: null }, rows: [{ row: 2 }] });
    const res = await ctx.app.inject({ method: 'GET', url: `${P}/template?way=out`, headers: { cookie: keeper } });
    expect(res.statusCode).toBe(200);
    expect(decodeURIComponent(String(res.headers['content-disposition']))).toContain('旧货出库表格.xlsx');
    expect(errorOf(await read({ fileName: '空.xlsx', xlsxBase64: res.rawPayload.toString('base64') })).code).toBe('IMPORT_EMPTY');
  });
});

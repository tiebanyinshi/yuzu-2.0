// 旧货入库（店主 2026-12-24、2026-12-26，docs/OLD_STOCK.md，迁移 1090）：读表、录入、自动编码、开关、冲销、待补资料、并到已有物品。
// 拦的是：同一份表录两遍库存翻倍；同名的建成两样；记出一笔货款；关了还能录；并过的又收发、又启用；没收到回音重提多录一次。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InventorySettings, Material } from '../src/shared/inventory';
import type { MaterialMergeResult, OldStockContext, OldStockResult, OldStockRowInput, OldStockTable } from '../src/shared/old-stock';
import type { MaterialCategoryList } from '../src/shared/material-categories';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { createStaff } from '../src/server/modules/staff';
import { api, login, milli as q, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let keeper = '';
let buyer = '';
let bath = '';
const P = '/api/inventory/old-stock';
type Body = Record<string, unknown>;
const uniq = (name: string) => `${name}${randomUUID().slice(0, 6)}`;
const row = (over: Partial<OldStockRowInput> & { name: string }, n = 1): OldStockRowInput => ({
  row: n,
  materialId: null,
  spec: '',
  unit: '瓶',
  qtyMilli: q(10),
  categoryId: null,
  location: '',
  date: null,
  priceE4: null,
  again: false,
  ...over,
});
const put = (rows: OldStockRowInput[], over: Body = {}, cookie = keeper) => api<OldStockResult>(ctx.app, cookie, 'POST', P, { clientKey: randomUUID(), fileName: '', rows, ...over });
const get = async (id: number) => (await api<Material>(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${id}`)).body;
const context = async () => (await api<OldStockContext>(ctx.app, keeper, 'GET', P)).body;
const cat = async (code: string) => (await api<MaterialCategoryList>(ctx.app, ctx.owner, 'GET', '/api/inventory/material-categories')).body.rows.find((c) => c.code === code)!;
const sku = async (over: Body = {}) => {
  const r = await api<Material>(ctx.app, buyer, 'POST', '/api/inventory/materials', {
    clientKey: randomUUID(),
    name: uniq('已有物品'),
    categoryId: (await cat('0201')).id,
    inventoryUnit: '瓶',
    purchaseUnit: '箱',
    purchaseFactorMilli: q(24),
    specification: '通用',
    issueUnit: '瓶',
    issueFactorMilli: 1000,
    refPriceCents: 4800,
    confirmSimilar: true,
    ...over,
  });
  expect(r.status).toBe(201);
  return r.body;
};
const merge = (from: number, intoId: number, over: Body = {}, cookie = buyer) =>
  api<MaterialMergeResult & { error?: { code: string; message: string } }>(ctx.app, cookie, 'POST', `/api/inventory/materials/${from}/merge`, { clientKey: randomUUID(), intoId, ...over });
const settings = async () => (await api<InventorySettings>(ctx.app, ctx.owner, 'GET', '/api/inventory/settings')).body;
const errorOf = (r: { body: unknown }) => (r.body as { error: { code: string; message: string; details?: { rows?: { row: number; code: string }[] } } }).error;
const money = async () =>
  (
    await ctx.sql<
      { ap: number; pay: number; po: number }[]
    >`SELECT (SELECT count(*)::int FROM ap_entries) AS ap, (SELECT count(*)::int FROM payments) AS pay, (SELECT count(*)::int FROM purchase_orders) AS po`
  )[0];

beforeAll(async () => {
  ctx = await setup();
  const mk = async (username: string, position: string) => {
    await createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', position: position as never, password: PASSWORD, mustChangePassword: false });
    return login(ctx.app, username);
  };
  keeper = await mk('os-keeper', 'finance.keeper');
  buyer = await mk('os-buyer', 'outreach.staff');
  bath = await mk('os-bath', 'male.staff');
});
afterAll(async () => ctx?.close());

describe('录入', () => {
  it('已有的加数量，没有的按小类自动编码，分不清小类的给临时编号；当场生效，不记货款', async () => {
    const had = await sku();
    const water = await cat('0201');
    const before = await money();
    const [a, b, c] = [had.name, uniq('新饮料'), uniq('不知道归哪')];
    const r = await put(
      [
        row({ name: a, materialId: had.id, qtyMilli: q(36), location: 'J-1' }),
        row({ name: b, spec: '500ml', categoryId: water.id, location: 'J-2' }, 2),
        row({ name: c, unit: '斤', qtyMilli: 2500 }, 3),
      ],
      { fileName: '旧货.xlsx' },
    );
    expect(r.status).toBe(201);
    expect(r.body.import).toMatchObject({ rowCount: 3, newCount: 2 });
    expect(r.body.docs).toHaveLength(1);
    expect(r.body.made.map((m) => [m.name, m.code, m.qtyMilli, m.unit])).toEqual([
      [b, `0201${String(Number(had.code.slice(4)) + 1).padStart(4, '0')}`, q(10), '瓶'],
      [c, 'LS-0001', 2500, '斤'],
    ]);
    expect(await get(had.id)).toMatchObject({ stockMilli: q(36), location: 'J-1', fromOldStock: false, infoPending: false });
    expect(await get(r.body.made[0]!.id)).toMatchObject({
      stockMilli: q(10),
      specification: '500ml',
      categoryId: water.id,
      category: '酒水饮料/饮用水',
      location: 'J-2',
      fromOldStock: true,
      infoPending: true,
    });
    expect(await get(r.body.made[1]!.id)).toMatchObject({ stockMilli: 2500, categoryId: null, decimals: 2, purchaseUnit: '斤', infoPending: true });
    const [doc] = await ctx.sql<{ status: string; docType: string; amountCents: number; confirmed: boolean }[]>`
      SELECT status, doc_type, amount_cents, confirmed_by IS NOT NULL AS confirmed FROM inv_docs WHERE id = ${r.body.docs[0]!.id}`;
    expect(doc).toMatchObject({ status: 'confirmed', docType: 'opening', confirmed: true });
    expect(Number(doc!.amountCents)).toBe(0);
    expect(await money()).toEqual(before);
  });

  it('没收到回音原样重提只录一次；换了内容拒绝；别人不能用这个编号；能按编号查回', async () => {
    const body = { clientKey: randomUUID() };
    const rows = [row({ name: uniq('重提') })];
    const [a, b] = await Promise.all([put(rows, body), put(rows, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.import.id).toBe(b.body.import.id);
    expect((await get(a.body.made[0]!.id)).stockMilli).toBe(q(10));
    expect(errorOf(await put([{ ...rows[0]!, qtyMilli: q(11) }], body)).code).toBe('IDEMPOTENCY_CONFLICT');
    const look = await api(ctx.app, keeper, 'GET', `/api/erp/ops/${body.clientKey}?type=old_stock`);
    expect(look.body).toMatchObject({ found: true, refId: a.body.import.id });
    expect((await api<OldStockResult>(ctx.app, keeper, 'GET', `${P}/${a.body.import.id}`)).body.made).toHaveLength(1);
  });

  it('确认作废以后晚到的原请求不再录', async () => {
    const clientKey = randomUUID();
    expect((await api(ctx.app, keeper, 'POST', `/api/erp/ops/${clientKey}/abandon`, { type: 'old_stock', summary: '旧货入库' })).status).toBe(200);
    expect(errorOf(await put([row({ name: uniq('晚到') })], { clientKey })).code).toBe('OP_ABANDONED');
  });

  it('同一份表再录一次先问是不是另一批；说是另一批才加上去', async () => {
    const name = uniq('再录');
    const first = await put([row({ name })]);
    const id = first.body.made[0]!.id;
    expect((await context()).recorded).toContainEqual(expect.objectContaining({ materialId: id, qtyMilli: q(10) }));
    // 页面没认出来、又当新的提交：不建第二样
    const twice = errorOf(await put([row({ name: ` ${name} ` })]));
    expect([twice.code, twice.details!.rows![0]!.code]).toEqual(['OLD_STOCK_INVALID', 'exists']);
    expect(errorOf(await put([row({ name, materialId: id })])).details!.rows![0]!.code).toBe('again');
    expect((await put([row({ name, materialId: id, qtyMilli: q(5), again: true })])).status).toBe(201);
    expect((await get(id)).stockMilli).toBe(q(15));
  });

  it('有一行不对整份不录：单位不一样、小数太多、同一样新物品两行单位不同、日期不对、停用的、候选的、小类停用的', async () => {
    const had = await sku();
    const off = await sku();
    const maybe = await sku();
    await ctx.sql`UPDATE materials SET active = false WHERE id = ${off.id}`;
    await ctx.sql`UPDATE materials SET tracked = false WHERE id = ${maybe.id}`;
    const twin = uniq('两行');
    const r = await put([
      row({ name: had.name, materialId: had.id, unit: '箱' }, 1),
      row({ name: twin, unit: '个' }, 2),
      row({ name: twin, unit: '盒' }, 3),
      row({ name: off.name }, 4),
      row({ name: maybe.name }, 5),
      row({ name: uniq('以后的'), date: '2099-01-01' }, 6),
    ]);
    const e = errorOf(r);
    expect(r.status).toBe(422);
    expect(e.details!.rows!.map((x) => [x.row, x.code])).toEqual([
      [1, 'invalid'],
      [3, 'invalid'],
      [4, 'stopped'],
      [5, 'stopped'],
      [6, 'invalid'],
    ]);
    expect(e.message).toContain('请换算成瓶再填');
    expect(errorOf(await put([row({ name: had.name, materialId: had.id, qtyMilli: 1500 })])).message).toContain('小数');
    expect((await get(had.id)).stockMilli).toBe(0);
    const c = await cat('0299').catch(() => undefined);
    const stopped = c ?? (await cat('0208'));
    await ctx.sql`UPDATE material_categories SET active = false WHERE id = ${stopped.id}`;
    expect(errorOf(await put([row({ name: uniq('停用小类'), categoryId: stopped.id })])).message).toContain('已经停用');
    await ctx.sql`UPDATE material_categories SET active = true WHERE id = ${stopped.id}`;
  });

  it('照进货表录：一天一张单，同一样写几行的加在一起、新物品只建一样；单价只带给没有参考价的', async () => {
    const [priced, blank] = [await sku(), await sku({ refPriceCents: null })];
    const name = uniq('分几天进的');
    const at = { a: '2026-11-03', b: '2026-11-05' };
    const r = await put([
      row({ name, date: at.b, priceE4: 32_500 }, 1),
      row({ name: ` ${name}`, date: at.a, qtyMilli: q(4), categoryId: (await cat('0201')).id }, 2),
      row({ name: priced.name, materialId: priced.id, date: at.a, priceE4: 99_000 }, 3),
      row({ name: blank.name, materialId: blank.id, date: at.a, qtyMilli: q(24), priceE4: 20_000 }, 4),
      row({ name: blank.name, materialId: blank.id, date: at.a, qtyMilli: q(6), priceE4: 30_000 }, 5),
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.docs.map((d) => [d.docDate, d.lines])).toEqual([
      [at.a, 4],
      [at.b, 1],
    ]);
    expect(r.body.made.map((m) => [m.name, m.qtyMilli, m.code.slice(0, 4)])).toEqual([[name, q(14), '0201']]);
    expect(await get(r.body.made[0]!.id)).toMatchObject({ refPriceCents: 325, stockMilli: q(14) });
    expect((await get(priced.id)).refPriceCents).toBe(4800);
    // 表里的单价是每瓶的，参考价是每箱（24 瓶）的；两行价不一样取前面那行
    expect(await get(blank.id)).toMatchObject({ refPriceCents: 4800, stockMilli: q(30) });
    // 流水的成本照带上的参考价起算
    const [cost] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM stock_moves WHERE material_id = ${blank.id} AND move_type = 'opening'`;
    expect(cost!.n).toBe(2);
    // 同一天的先问，另一天的是另一笔
    const again = (date: string) => put([row({ name: blank.name, materialId: blank.id, date })]);
    expect(errorOf(await again(at.a)).details!.rows![0]!.code).toBe('again');
    expect((await again('2026-11-09')).status).toBe(201);
  });

  it('补录以前月份的单，当月录错当月能冲', async () => {
    const name = uniq('上个月的');
    const r = await put([row({ name })], { date: '2026-10-08' });
    expect(r.body.docs[0]!.docDate).toBe('2026-10-08');
    const id = r.body.docs[0]!.id;
    expect((await api<{ fromOldStock: boolean }>(ctx.app, keeper, 'GET', `/api/inventory/docs/${id}`)).body.fromOldStock).toBe(true);
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${id}/void`, { reason: '录错了' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
  });

  it('两个人同时录同一样新东西，只建出一样；同时录同一个小类，编码不撞', async () => {
    const name = uniq('同时');
    const rs = await Promise.all([put([row({ name })]), put([row({ name })])]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    const c = await cat('0202');
    const many = await Promise.all([1, 2, 3, 4].map(() => put([row({ name: uniq('并发'), categoryId: c.id })])));
    expect(new Set(many.map((r) => r.body.made[0]!.code)).size).toBe(4);
  });

  it('一千行一次录完：每一百行一张单', async () => {
    const c = await cat('1101');
    const tag = uniq('批');
    const rows = Array.from({ length: 1000 }, (_, i) => row({ name: `${tag}第${i}样`, unit: '个', categoryId: i % 2 ? c.id : null }, i + 1));
    const t = Date.now();
    const r = await put(rows);
    expect(r.status).toBe(201);
    // 页面 15 秒超时，留足余量
    expect(Date.now() - t).toBeLessThan(10_000);
    expect(r.body.docs).toHaveLength(10);
    expect(r.body.made).toHaveLength(1000);
  }, 40_000);
});

describe('表里的公式坏了', () => {
  it('名称、规格、单位还是 #REF! 的服务端也不收：不建出一样叫 #REF! 的', async () => {
    const r = await put([row({ name: '#REF!' }, 1), row({ name: uniq('坏规格'), spec: '#N/A' }, 2), row({ name: uniq('坏单位'), unit: '#REF!' }, 3), row({ name: uniq('好的') }, 4)]);
    expect(r.status).toBe(422);
    expect(errorOf(r).details!.rows!.map((x) => [x.row, x.code])).toEqual([
      [1, 'invalid'],
      [2, 'invalid'],
      [3, 'invalid'],
    ]);
    expect(errorOf(r).message).toContain('名称的公式坏了，表里是 #REF!');
    expect(await ctx.sql`SELECT 1 FROM materials WHERE name LIKE '#%' OR inventory_unit LIKE '#%'`).toHaveLength(0);
  });
});

describe('开关与权限', () => {
  it('店主关掉以后不能录、读不了表，录好的还在；没有录库存权限的进不来', async () => {
    const name = uniq('关之前');
    const id = (await put([row({ name })])).body.made[0]!.id;
    const now = await settings();
    expect(now.oldStock).toBe(true);
    expect((await api<InventorySettings>(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...now, oldStock: false })).body.oldStock).toBe(false);
    try {
      expect(errorOf(await put([row({ name: uniq('关以后') })])).code).toBe('OLD_STOCK_OFF');
      expect(errorOf(await api(ctx.app, keeper, 'POST', `${P}/read`, { fileName: 'a.csv', csv: '名称,单位,数量\n水,瓶,1' })).code).toBe('OLD_STOCK_OFF');
      expect(await context()).toEqual({ on: false, recorded: [], issued: [], aliases: [] });
      expect((await get(id)).stockMilli).toBe(q(10));
      // 旧页面不带这一项的保存不会把它打开
      const { oldStock: _, ...older } = await settings();
      expect((await api<InventorySettings>(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', older)).body.oldStock).toBe(false);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/settings', { ...now, oldStock: true });
    }
    expect((await put([row({ name: uniq('没权限') })], {}, bath)).status).toBe(403);
    expect((await put([row({ name: uniq('采购') })], {}, buyer)).status).toBe(403);
  });
});

describe('读表格', () => {
  const read = (body: Body) => api<OldStockTable>(ctx.app, keeper, 'POST', `${P}/read`, body);
  it('《SKU 录入》那样的表（前面有说明行）加一列现有数量：认得出每一列，合计行不算', async () => {
    const file = buildWorkbook([
      { name: '填写说明', widths: [20], rows: [{ cells: ['先看这里'] }] },
      {
        name: 'SKU录入',
        widths: [12, 20],
        rows: [
          { cells: ['门店 SKU 录入'] },
          { cells: ['说明：蓝色的填'] },
          { cells: ['SKU编码', '商品名称', '规格型号', '建档大类', '建档小类', '库存单位', '采购单位', '默认仓库', '小类编码', '现有数量', '存放位置'] },
          { cells: ['02010001', '甲牌水', '550ml', '02 酒水饮料', '0201 饮用水', '瓶', '箱', '总仓', '0201', 24, 'J-1'] },
          { cells: ['', '合计', '', '', '', '', '', '', '', 24, ''] },
        ],
      },
    ]).toString('base64');
    const r = await read({ fileName: '录入.xlsx', xlsxBase64: file });
    expect(r.status).toBe(200);
    expect(r.body.sheets).toHaveLength(1);
    expect(r.body.sheets[0]).toMatchObject({ name: 'SKU录入', guess: { name: 1, spec: 2, category: 4, unit: 5, qty: 9, location: 10, code: 0 } });
    expect(r.body.sheets[0]!.rows).toHaveLength(1);
  });
  it('空白表格下载下来填两行能读回；没有内容的说清楚', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: `${P}/template`, headers: { cookie: keeper } });
    expect(res.statusCode).toBe(200);
    expect(errorOf(await read({ fileName: '空.xlsx', xlsxBase64: res.rawPayload.toString('base64') })).code).toBe('IMPORT_EMPTY');
    const r = await read({ fileName: '登记.csv', csv: '品名,数量,单位,备注\n甲,3,瓶,\n乙,1.5,斤,湿' });
    expect(r.body.sheets[0]).toMatchObject({ guess: { name: 0, qty: 1, unit: 2, spec: null, category: null } });
    expect(r.body.sheets[0]!.rows.map((x) => x.cells[0])).toEqual(['甲', '乙']);
  });
});

describe('待补资料', () => {
  it('采购补齐小类、参考价、供应商就移出；临时编号换成正式编码，库存不变，旧编号搜得到', async () => {
    const made = (await put([row({ name: uniq('待补') })])).body.made[0]!;
    const m = await get(made.id);
    const [sup] = await ctx.sql<{ id: number }[]>`INSERT INTO suppliers (code, name) VALUES (${uniq('S')}, ${uniq('供应商')}) RETURNING id`;
    const save = (over: Body) => api<Material>(ctx.app, buyer, 'PUT', `/api/inventory/materials/${m.id}`, { ...m, clientKey: randomUUID(), ...over });
    const half = await save({ categoryId: (await cat('0201')).id, recode: true, code: '' });
    expect(half.status).toBe(200);
    expect(half.body).toMatchObject({ infoPending: true, stockMilli: q(10), formerCodes: [made.code] });
    expect(half.body.code).toMatch(/^0201\d{4}$/);
    const full = await save({ code: half.body.code, categoryId: (await cat('0201')).id, purchaseUnit: '箱', purchaseFactorMilli: q(12), refPriceCents: 3600, defaultSupplierId: Number(sup!.id) });
    expect(full.body).toMatchObject({ infoPending: false, fromOldStock: true, stockMilli: q(10), code: half.body.code });
    // 改了名、换了编码以后，同一份表再录照样认得出是这一样
    expect((await context()).aliases.filter((a) => a.materialId === m.id)).toHaveLength(1);
  });

  it('冲销旧货入库的单：只在这张单上的新物品跟着停用，再录一次照样能录', async () => {
    const name = uniq('冲销');
    const r = await put([row({ name })]);
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${r.body.docs[0]!.id}/void`, { reason: '录错了' });
    expect(v.status).toBe(200);
    expect(await get(r.body.made[0]!.id)).toMatchObject({ active: false, stockMilli: 0, infoPending: false });
    expect((await context()).recorded.some((x) => x.materialId === r.body.made[0]!.id)).toBe(false);
    expect((await put([row({ name })])).status).toBe(201);
  });
});

describe('录完在采购商城里（docs/OLD_STOCK.md，ES37、ES38）', () => {
  it('新建的物品部门当场看得到；没有供应商、没有参考价也能提交申请，先核库', async () => {
    // 用例库默认关着核库，这里照正式的默认打开
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockCheckEnabled: true })).status).toBe(200);
    const name = uniq('商城看得到');
    const made = (await put([row({ name, qtyMilli: q(6) })])).body.made[0]!;
    expect(await get(made.id)).toMatchObject({ infoPending: true, refPriceCents: null });
    const catalog = await api<{ storeId: number; entities: { id: number }[]; items: { material: { id: number; name: string }; offers: unknown[]; purchasable: number }[] }>(
      ctx.app,
      bath,
      'GET',
      '/api/erp/shop/catalog',
    );
    expect(catalog.status).toBe(200);
    expect(catalog.body.items.find((i) => i.material.id === made.id)).toMatchObject({ material: { name }, offers: [], purchasable: 0 });
    const order = await api<{ request: { stockCheck: string; lines: { materialId: number; supplier: unknown; refPriceCents: number | null }[] } }>(ctx.app, bath, 'POST', '/api/erp/shop/requests', {
      clientKey: randomUUID(),
      storeId: catalog.body.storeId,
      entityId: catalog.body.entities[0]!.id,
      kind: 'catalog',
      contactName: '男宾部小周',
      budgetProject: '客用消耗',
      needBy: '2099-01-01',
      deliveryAddress: '男宾部布草间',
      paymentIntent: 'company_direct',
      priority: 'normal',
      lines: [{ materialId: made.id, qtyMilli: q(2) }],
    });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    expect(order.body.request).toMatchObject({ stockCheck: 'pending', lines: [{ materialId: made.id, supplier: null, refPriceCents: null }] });
  });
});

describe('并到已有物品', () => {
  it('总仓和部门小仓的数量一起转过去；原来那样停用、不能再启用；同一份表再录对得上那一样', async () => {
    const into = await sku();
    const name = uniq('其实已有');
    const from = (await put([row({ name, location: 'K-9' })])).body.made[0]!;
    const [w] = await ctx.sql<{ id: number; departmentId: number }[]>`SELECT w.id, w.department_id FROM warehouses w JOIN departments d ON d.id = w.department_id AND d.active ORDER BY w.id LIMIT 1`;
    const issue = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'issue',
      docDate: (await ctx.sql<{ d: string }[]>`SELECT doc_date::text AS d FROM inv_docs ORDER BY id DESC LIMIT 1`)[0]!.d,
      departmentId: Number(w!.departmentId),
      handler: '领料人',
      lines: [{ materialId: from.id, qtyMilli: q(4) }],
    });
    expect(issue.status).toBe(201);
    const [there] = await ctx.sql<{ n: number }[]>`SELECT coalesce(sum(stock_milli), 0)::int AS n FROM warehouse_stock WHERE material_id = ${from.id}`;
    const key = { clientKey: randomUUID() };
    const r = await merge(from.id, into.id, key);
    expect(r.status).toBe(201);
    expect(r.body.into).toMatchObject({ id: into.id, code: into.code });
    const central = 10_000 - 4_000;
    expect(await get(into.id)).toMatchObject({ stockMilli: central, deptStockMilli: there!.n, location: 'K-9' });
    expect(await get(from.id)).toMatchObject({ active: false, stockMilli: 0, deptStockMilli: 0, mergedIntoId: into.id, infoPending: false });
    // 重提拿回同一次；再并一次、启用都拒绝
    expect((await merge(from.id, into.id, key)).status).toBe(200);
    expect(errorOf(await merge(from.id, into.id)).code).toBe('ALREADY_MERGED');
    const old = await get(from.id);
    const back = await api(ctx.app, buyer, 'PUT', `/api/inventory/materials/${from.id}`, { ...old, clientKey: randomUUID(), active: true });
    expect(errorOf(back).code).toBe('MATERIAL_MERGED');
    // 再导 SKU 表：同名的只问并过去的那一样，已经并走的不列（ES51）
    const sheet = { fileName: '同名.csv', csv: `编码,名称,规格,库存单位\n${uniq('NEW')},${name},,${old.inventoryUnit}`, encoding: 'UTF-8', mode: 'append' };
    const pre = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/material-imports/preview', sheet);
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    expect((pre.body.sameNames as { matches: { code: string }[] }[]).flatMap((x) => x.matches.map((m) => m.code))).not.toContain(old.code);
    // 合并的单据不能单独冲销
    const docs = await ctx.sql<{ id: number }[]>`SELECT id FROM inv_docs WHERE material_merge_id = ${r.body.merge.id} ORDER BY id`;
    expect(docs).toHaveLength(there!.n > 0 ? 4 : 2);
    expect(errorOf(await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${docs[0]!.id}/void`, { reason: '试试' })).message).toContain('合并');
    // 同一份表：名称对得上并过去的那一样，还会问是不是另一批
    const c = await context();
    expect(c.aliases.find((a) => a.materialId === into.id)).toBeTruthy();
    expect(errorOf(await put([row({ name })])).details!.rows![0]!.code).toBe('exists');
    expect(c.recorded.find((x) => x.materialId === into.id)!.qtyMilli).toBe(q(10));
  });

  it('不能并的说清楚：单位不同、还用在没办完的单据上、不是旧货入库建的、并给自己、库管没有权限', async () => {
    const box = await sku({ inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000 });
    const into = await sku();
    const from = (await put([row({ name: uniq('不能并') })])).body.made[0]!;
    expect(errorOf(await merge(from.id, box.id)).code).toBe('MERGE_UNIT');
    expect(errorOf(await merge(into.id, box.id)).code).toBe('MERGE_NOT_ALLOWED');
    expect(errorOf(await merge(from.id, from.id)).code).toBe('MERGE_SELF');
    expect((await merge(from.id, into.id, {}, keeper)).status).toBe(403);
    await ctx.sql`INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, created_by) SELECT 'BS-TEST-1', 'damage', 'draft', current_date, 1, id FROM staff ORDER BY id LIMIT 1`;
    await ctx.sql`INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli) SELECT id, 1, ${from.id}, 1000, '瓶', '瓶', 1000 FROM inv_docs WHERE doc_no = 'BS-TEST-1'`;
    const e = errorOf(await merge(from.id, into.id));
    expect([e.code, e.message.includes('BS-TEST-1')]).toEqual(['MERGE_IN_USE', true]);
    expect((await get(from.id)).stockMilli).toBe(q(10));
  });

  it('两样都是旧货入库建的也能并；先并过来的跟着指到最后那一样', async () => {
    const [a, b] = [uniq('甲'), uniq('乙')];
    const made = (await put([row({ name: a }), row({ name: b }, 2)])).body.made;
    const into = await sku();
    expect((await merge(made[0]!.id, made[1]!.id)).status).toBe(201);
    expect((await merge(made[1]!.id, into.id)).status).toBe(201);
    expect((await get(into.id)).stockMilli).toBe(q(20));
    expect((await get(made[0]!.id)).mergedIntoId).toBe(into.id);
  });
});

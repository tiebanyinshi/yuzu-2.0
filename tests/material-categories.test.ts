// 物品分类与编码（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节，迁移 1099）：分类增改与导入、自动编号、归类、换编码、权限拆分。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Material } from '../src/shared/inventory';
import type { CategoryImportPreview, MaterialCategoryList, MaterialCategoryRow, UnclassifiedGroup } from '../src/shared/material-categories';
import { searchMaterials } from '../src/shared/inbound';
import { matchesMaterial } from '../src/client/features/inventory/inputs';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let keeper = '';
let finance = '';
let buyer = '';
let bath = '';
const P = '/api/inventory/material-categories';
type Body = Record<string, unknown>;
const post = (cookie: string, url: string, body: Body) => api(ctx.app, cookie, 'POST', url, { clientKey: randomUUID(), ...body });
const put = (cookie: string, url: string, body: Body) => api(ctx.app, cookie, 'PUT', url, { clientKey: randomUUID(), ...body });
const list = async () => (await api<MaterialCategoryList>(ctx.app, ctx.owner, 'GET', P)).body;
const cat = async (code: string): Promise<MaterialCategoryRow> => (await list()).rows.find((c) => c.code === code)!;
const sku = (over: Body = {}): Body => ({ name: `分类物品${randomUUID().slice(0, 8)}`, inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000, confirmSimilar: true, ...over });
const old = async (code: string, category = '', name = `旧物品${code}`) =>
  Number(
    (
      await ctx.sql<
        { id: number }[]
      >`INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli) VALUES (${code}, ${name}, ${category}, '个', '个', 1000) RETURNING id`
    )[0]!.id,
  );
const get = async (id: number) => (await api<Material>(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${id}`)).body;

beforeAll(async () => {
  ctx = await setup();
  const mk = async (username: string, position: string) => {
    await createStaff(ctx.sql, { username, displayName: username, role: 'backoffice', position: position as never, password: PASSWORD, mustChangePassword: false });
    return login(ctx.app, username);
  };
  keeper = await mk('mc-keeper', 'finance.keeper');
  finance = await mk('mc-finance', 'finance.lead');
  buyer = await mk('mc-buyer', 'outreach.staff');
  bath = await mk('mc-bath', 'male.staff');
});
afterAll(async () => ctx?.close());

describe('自动编号', () => {
  it('接着这个小类用过的最大流水编，换过的旧编码也算用过；两个人同时建不撞号', async () => {
    const c = await cat('0202');
    await old('0202000007');
    const former = await old('X-1');
    await ctx.sql`UPDATE materials SET former_codes = '{0202000011}' WHERE id = ${former}`;
    // 位数不对的、别的小类的不算
    await old('02029');
    const made = await Promise.all(Array.from({ length: 6 }, () => post(buyer, '/api/inventory/materials', sku({ categoryId: c.id }))));
    expect(made.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(made.map((r) => r.body.code).sort()).toEqual(['0202000012', '0202000013', '0202000014', '0202000015', '0202000016', '0202000017']);
    expect(made[0]!.body).toMatchObject({ category: '日常消耗品/一次性用品', categoryId: c.id, effectiveMode: 'consume', manageMode: null });
  });
  it('流水用到 999999 就补中间的空号', async () => {
    await old('0903999999');
    await old('0903000001');
    const r = await post(buyer, '/api/inventory/materials', sku({ categoryId: (await cat('0903')).id }));
    expect(r.body.code).toBe('0903000002');
  });
  it('原样重提拿回同一样，不多建；同一编号换了内容、并发来的只成一笔', async () => {
    const c = await cat('0203');
    const body = sku({ categoryId: c.id, clientKey: randomUUID() });
    const [a, b] = await Promise.all([post(buyer, '/api/inventory/materials', body), post(buyer, '/api/inventory/materials', body)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).toBe(b.body.id);
    const key = randomUUID();
    const two = await Promise.all(['甲', '乙'].map((n) => post(buyer, '/api/inventory/materials', sku({ categoryId: c.id, clientKey: key, name: `并发${n}` }))));
    expect(two.map((r) => r.status).sort()).toEqual([201, 409]);
    const look = await api(ctx.app, buyer, 'GET', `/api/erp/ops/${key}?type=material_save`);
    expect(look.body).toMatchObject({ found: true, refId: two.find((r) => r.status === 201)!.body.id });
  });
  it('确认作废以后原请求再来被拒', async () => {
    const key = randomUUID();
    expect((await api(ctx.app, buyer, 'POST', `/api/erp/ops/${key}/abandon`, { type: 'material_save', summary: '新增 SKU' })).status).toBe(200);
    const r = await post(buyer, '/api/inventory/materials', sku({ categoryId: (await cat('0203')).id, clientKey: key }));
    expect(r.body.error?.code ?? r.body.code).toBe('OP_ABANDONED');
  });
  it('没选小类又没填编码的、选了停用小类的不让建', async () => {
    expect((await post(buyer, '/api/inventory/materials', sku())).status).toBe(422);
    const c = await cat('0902');
    expect((await put(finance, `${P}/${c.id}`, { ...c, active: false })).status).toBe(200);
    expect((await post(buyer, '/api/inventory/materials', sku({ categoryId: c.id }))).status).toBe(422);
  });
  it('名称相同或很相近的先拦一次、写明是哪几样；确认以后才建', async () => {
    const c = await cat('0204');
    await old('SIM-1', '', '抽取式面巾纸 200抽');
    const body = sku({ categoryId: c.id, name: '抽取式面巾纸200 抽', confirmSimilar: false });
    const r = await post(buyer, '/api/inventory/materials', body);
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain('SIM-1');
    expect((await post(buyer, '/api/inventory/materials', { ...body, confirmSimilar: true })).status).toBe(201);
    // 别处的旧调用不带这一项：照旧直接建，不突然被拒
    const { confirmSimilar: _omit, ...plain } = body;
    expect((await post(buyer, '/api/inventory/materials', { ...plain, code: 'SIM-2' })).status).toBe(201);
  });
});

describe('改小类与编码', () => {
  it('换小类给新编码，旧编码搜得到、不再给别人；换回去也行', async () => {
    const [a, b] = [await cat('0205'), await cat('0704')];
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: a.id }))).body as Material;
    const r = await put(buyer, `/api/inventory/materials/${m.id}`, { ...m, category: '随便写', categoryId: b.id, recode: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: m.id, category: '低值易耗品/器皿用具类', formerCodes: [m.code], effectiveMode: 'durable' });
    expect(r.body.code).toMatch(/^0704\d{6}$/);
    expect(matchesMaterial(r.body, m.code)).toBe(true);
    expect(searchMaterials([r.body], m.code).exact).toHaveLength(1);
    // 手填旧编码的不行，自动编的也跳过它
    expect((await api(ctx.app, buyer, 'POST', '/api/inventory/materials', sku({ code: m.code }))).status).toBe(409);
    const next = await post(buyer, '/api/inventory/materials', sku({ categoryId: a.id }));
    expect(next.body.code > m.code).toBe(true);
    // 改回原来的编码：旧编码那一格换成刚才的
    const back = await put(buyer, `/api/inventory/materials/${m.id}`, { ...r.body, code: m.code });
    expect(back.body).toMatchObject({ code: m.code, formerCodes: [r.body.code] });
  });
  it('旧页面不带归类的保存：小类、管法、文字分类都保持原样', async () => {
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: (await cat('0205')).id, manageMode: 'durable' }))).body as Material;
    const { id, name, code, inventoryUnit, purchaseUnit, purchaseFactorMilli } = m;
    const r = await api(ctx.app, buyer, 'PUT', `/api/inventory/materials/${id}`, { name, code, inventoryUnit, purchaseUnit, purchaseFactorMilli, category: '客用品' });
    expect(r.body).toMatchObject({ category: '日常消耗品/清洁用品', categoryId: m.categoryId, manageMode: 'durable', effectiveMode: 'durable' });
  });
  it('库存照旧：换编码不动结存与流水', async () => {
    const id = await old('MOVE-1');
    const today = (await ctx.sql<{ d: string }[]>`SELECT (now() AT TIME ZONE ${ctx.config.timezone})::date::text AS d`)[0]!.d;
    expect((await post(ctx.owner, '/api/inventory/docs', { docType: 'opening', docDate: today, approveNow: true, lines: [{ materialId: id, qtyMilli: 5000 }] })).status).toBe(201);
    await put(finance, `/api/inventory/materials/${id}/classify`, { categoryId: (await cat('0801')).id, recode: true });
    const m = await get(id);
    expect(m).toMatchObject({ stockMilli: 5000, formerCodes: ['MOVE-1'], anyMoves: true });
  });
});

describe('整批归类', () => {
  it('按原来的文字分类分组，一次写入；编码不变、先不归的留着、重提不重复，记得下是谁归的', async () => {
    const ids: number[] = [];
    for (const c of ['G1', 'G2', 'G3']) ids.push(await old(`GRP-${c}`, '清洁用品'));
    const other = await old('GRP-X', '杂项');
    const groups = (await api<UnclassifiedGroup[]>(ctx.app, finance, 'GET', `${P}/unclassified`)).body;
    const c = await cat('0205');
    expect(groups.find((g) => g.text === '清洁用品')).toMatchObject({ total: 3, active: 3, suggestedId: c.id });
    expect(groups.find((g) => g.text === '杂项')!.suggestedId).toBeNull();
    const body = { clientKey: randomUUID(), groups: [{ text: '清洁用品', categoryId: c.id, exceptIds: [ids[2]] }] };
    const r = await post(finance, `${P}/assign`, body);
    expect(r.body).toMatchObject({ materials: 2 });
    expect((await post(finance, `${P}/assign`, body)).body).toEqual(r.body);
    expect(await get(ids[0]!)).toMatchObject({ code: 'GRP-G1', category: '日常消耗品/清洁用品', categoryId: c.id });
    expect((await get(ids[2]!)).categoryId).toBeNull();
    expect((await get(other)).categoryId).toBeNull();
    const [log] = await ctx.sql<{ username: string; detail: { groups: { from: string; materialIds: number[] }[] } }[]>`
      SELECT s.username, a.detail FROM audit_logs a JOIN staff s ON s.id = a.staff_id WHERE a.id = ${r.body.opId}`;
    expect(log).toMatchObject({ username: 'mc-finance', detail: { groups: [{ from: '清洁用品', materialIds: [ids[0], ids[1]] }] } });
    // 勾几样一起换小类
    const picked = await post(buyer, `${P}/assign`, { picked: { materialIds: [ids[0], ids[2]], categoryId: (await cat('0208')).id } });
    expect(picked.body.materials).toBe(2);
    // 归过的不能再在商城那边改文字分类
    const shop = await post(ctx.owner, '/api/erp/shop/materials/batch-category', { materialIds: [ids[0]], category: '别的' });
    expect(shop.status).not.toBe(200);
    expect((await get(ids[0]!)).category).toBe('日常消耗品/其他消耗品');
  });
  it('四千多样一次归得完', async () => {
    await ctx.sql`INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli)
      SELECT 'BULK' || n, '大批物品' || n, '大批', '个', '个', 1000 FROM generate_series(1, 4500) AS n`;
    const r = await post(finance, `${P}/assign`, { groups: [{ text: '大批', categoryId: (await cat('0604')).id }] });
    expect(r.body.materials).toBe(4500);
    await ctx.sql`DELETE FROM materials WHERE code LIKE 'BULK%'`;
  });
});

describe('维护分类表', () => {
  it('新建、改名、改管法：大类改名同一个大类一起改，SKU 的文字分类跟着变；看到的不是最新的拒绝；有 SKU 的编码不能改', async () => {
    const made = await post(finance, P, { code: '0905', majorName: '环境改造', name: '假山石', manageMode: 'durable' });
    expect(made.status).toBe(200);
    expect((await post(finance, P, { code: '0905', majorName: '环境改造', name: '重复', manageMode: 'durable' })).status).toBe(409);
    expect((await post(finance, P, { code: '0906', majorName: '写错了', name: '别的', manageMode: 'durable' })).status).toBe(422);
    const c = await cat('0905');
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: c.id }))).body as Material;
    expect((await put(finance, `${P}/${c.id}`, { ...c, code: '0907' })).status).toBe(422);
    const r = await put(finance, `${P}/${c.id}`, { ...c, majorName: '环境布置', name: '石头', manageMode: 'consume' });
    expect(r.status).toBe(200);
    expect(await get(m.id)).toMatchObject({ category: '环境布置/石头', effectiveMode: 'consume' });
    expect(new Set((await list()).rows.filter((x) => x.code.startsWith('09')).map((x) => x.majorName))).toEqual(new Set(['环境布置']));
    expect((await put(finance, `${P}/${c.id}`, { ...c, name: '晚到的' })).status).toBe(409);
    expect((await put(finance, `${P}/${c.id}`, { ...(await cat('0905')), name: '很长很长很长很长很长的名字' })).status).toBe(422);
  });

  const nb = '\u00a0';
  const file = (rows: (string | number | null)[][]) => ({
    fileName: '存货分类.xlsx',
    xlsxBase64: buildWorkbook([
      {
        name: '指引',
        widths: Array(6).fill(12),
        merges: ['A1:F1', 'A2:B2', 'C2:D2', 'E2:E3', 'F2:F3'],
        rows: [
          { cells: [{ v: '存货分类及对应会计科目指引' }] },
          { cells: ['存货大类', null, '存货小类', null, '具体释义', '包含内容'].map((v) => ({ v })) },
          { cells: ['编码', '名称', '编码', '名称', null, null].map((v) => ({ v })) },
          ...rows.map((cells) => ({ cells: cells.map((v) => ({ v })) })),
        ],
      },
    ]).toString('base64'),
  });
  it('导入：两行合并表头、不换行空格、丢了 0 的编码、合并的大类都认；预览不写，表里没有的不动', async () => {
    const f = file([
      [`${nb}01`, '食材类', 101, '蔬菜类', '新鲜蔬菜', '青菜、土豆'],
      [null, null, `${nb}0112`, '半成品', '加工过的', '丸子'],
      [10, '新大类', 1001, '新小类', '', ''],
      [null, '备注：以上由财务维护', null, null, null, null],
    ]);
    const before = (await list()).rows.length;
    const p = await api<CategoryImportPreview>(ctx.app, finance, 'POST', `${P}/import/preview`, f);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ createCount: 2, updateCount: 1, issues: [] });
    expect((await list()).rows).toHaveLength(before);
    expect((await post(finance, `${P}/import`, { ...f, digest: 'a'.repeat(64) })).status).toBe(409);
    const key = randomUUID();
    const r = await post(finance, `${P}/import`, { ...f, digest: p.body.digest, clientKey: key });
    expect(r.body).toMatchObject({ categories: 3 });
    expect((await post(finance, `${P}/import`, { ...f, digest: p.body.digest, clientKey: key })).body).toEqual(r.body);
    expect(await cat('0101')).toMatchObject({ definition: '新鲜蔬菜', contents: '青菜、土豆' });
    expect(await cat('0112')).toMatchObject({ majorName: '食材类', manageMode: 'consume' });
    expect((await list()).rows).toHaveLength(before + 2);
    const again = await api<CategoryImportPreview>(ctx.app, finance, 'POST', `${P}/import/preview`, f);
    expect((await post(finance, `${P}/import`, { ...f, digest: again.body.digest })).status).toBe(422);
  });
  it('导入：有问题的行写明原因，勾了跳过才写其余的；下载的表原样导回来没有要改的', async () => {
    const f = file([
      ['01', '食材类', '0201', '放错了', '', ''],
      ['01', '食材类', '0113', '又一个', '', ''],
      ['01', '食材类', '0113', '重复的', '', ''],
    ]);
    const p = await api<CategoryImportPreview>(ctx.app, finance, 'POST', `${P}/import/preview`, f);
    expect(p.body.issues.map((i) => i.row)).toEqual([4, 6]);
    expect((await post(finance, `${P}/import`, { ...f, digest: p.body.digest })).status).toBe(422);
    expect((await post(finance, `${P}/import`, { ...f, digest: p.body.digest, skipInvalid: true })).body.categories).toBe(1);
    const res = await ctx.app.inject({ method: 'GET', url: `${P}/workbook`, headers: { cookie: finance } });
    const same = await api<CategoryImportPreview>(ctx.app, finance, 'POST', `${P}/import/preview`, { fileName: '现在的.xlsx', xlsxBase64: res.rawPayload.toString('base64') });
    expect(same.body).toMatchObject({ createCount: 0, updateCount: 0, issues: [], unchangedCount: (await list()).rows.length });
  });
});

describe('谁能做什么（DA3）', () => {
  it('财务管分类、采购建 SKU、库管只补条码和库位、部门档案单独管', async () => {
    const id = await old('PERM-1');
    const c = await cat('0801');
    const status = async (cookie: string) => ({
      category: (await post(cookie, P, { code: '01', majorName: '', name: '', manageMode: 'x' })).status,
      sku: (await post(cookie, '/api/inventory/materials', {})).status,
      classify: (await put(cookie, `/api/inventory/materials/${id}/classify`, { categoryId: c.id })).status,
      shelf: (await put(cookie, `/api/inventory/materials/${id}/shelf`, { location: 'A-1' })).status,
      supplier: (await post(cookie, '/api/inventory/suppliers', {})).status,
      department: (await post(cookie, '/api/inventory/departments', {})).status,
      list: (await api(ctx.app, cookie, 'GET', P)).status,
    });
    // 400、422 = 进得去、内容不对；403 = 没有这项权限
    expect(await status(ctx.owner)).toEqual({ category: 400, sku: 422, classify: 200, shelf: 200, supplier: 400, department: 400, list: 200 });
    expect(await status(finance)).toEqual({ category: 400, sku: 403, classify: 200, shelf: 403, supplier: 403, department: 403, list: 200 });
    expect(await status(buyer)).toEqual({ category: 403, sku: 422, classify: 200, shelf: 200, supplier: 400, department: 403, list: 200 });
    expect(await status(keeper)).toEqual({ category: 403, sku: 403, classify: 403, shelf: 200, supplier: 403, department: 403, list: 200 });
    expect(await status(bath)).toEqual({ category: 403, sku: 403, classify: 403, shelf: 403, supplier: 403, department: 403, list: 200 });
    const r = await put(keeper, `/api/inventory/materials/${id}/shelf`, { barcode: '6901234567892', name: '改名也没用' });
    expect(r.body).toMatchObject({ barcode: '6901234567892', location: 'A-1', name: '旧物品PERM-1', refPriceCents: null });
  });
});

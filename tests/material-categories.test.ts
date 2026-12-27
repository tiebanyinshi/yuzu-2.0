// 物品分类与编码（店主 2026-12-25、2026-12-26，docs/DEPT_ASSETS.md 第 3.1 节，迁移 1099、1144）：分类增改与导入、自动编号、归类换编码、权限拆分。
// 拦的是：两个人同时建撞号；发过的编码又变了；旧编码搜不到、对不上；分类表认错工作表；重提多归一次。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Material } from '../src/shared/inventory';
import type { CategoryImportPreview, MaterialCategoryList, MaterialCategoryRow, UnclassifiedItem } from '../src/shared/material-categories';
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
const sku = (over: Body = {}): Body => ({
  name: `分类物品${randomUUID().slice(0, 8)}`,
  specification: '通用',
  inventoryUnit: '个',
  purchaseUnit: '个',
  purchaseFactorMilli: 1000,
  issueUnit: '个',
  issueFactorMilli: 1000,
  confirmSimilar: true,
  ...over,
});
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
    const c = await cat('0406');
    await old('04060007');
    const former = await old('X-1');
    await ctx.sql`UPDATE materials SET former_codes = '{04060011}' WHERE id = ${former}`;
    // 位数不对的（原来 10 位的也是）、别的小类的不算
    await old('04069');
    await old('0406000099');
    const made = await Promise.all(Array.from({ length: 6 }, () => post(buyer, '/api/inventory/materials', sku({ categoryId: c.id }))));
    expect(made.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(made.map((r) => r.body.code).sort()).toEqual(['04060012', '04060013', '04060014', '04060015', '04060016', '04060017']);
    expect(made[0]!.body).toMatchObject({ category: '客用消耗品/一次性浴用及穿戴品', categoryId: c.id, effectiveMode: 'consume', manageMode: null });
  });
  it('流水用到 9999 就补中间的空号', async () => {
    await old('09039999');
    await old('09030001');
    const r = await post(buyer, '/api/inventory/materials', sku({ categoryId: (await cat('0903')).id }));
    expect(r.body.code).toBe('09030002');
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
    expect((await post(buyer, '/api/inventory/materials', { ...plain, code: '02040088' })).status).toBe(201);
  });
});

describe('改小类与编码', () => {
  it('还是旧编码的归类时换成 8 位新编码，旧编码搜得到、不再给别人', async () => {
    const c = await cat('0907');
    const id = await old('0410000321', '清洁用具');
    const m = await get(id);
    const r = await put(buyer, `/api/inventory/materials/${id}`, { ...m, category: '随便写', categoryId: c.id, recode: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id, category: '运营器具及设备/清洁工具及容器', formerCodes: ['0410000321'], effectiveMode: 'durable' });
    expect(r.body.code).toMatch(/^0907\d{4}$/);
    expect(matchesMaterial(r.body, m.code)).toBe(true);
    expect(searchMaterials([r.body], m.code).exact).toHaveLength(1);
    expect((await api(ctx.app, buyer, 'POST', '/api/inventory/materials', sku({ code: m.code }))).status).toBe(409);
  });
  it('换了小类编码跟着换，不带 recode 的旧页面也一样；换回去拿回原来的号，用过的号不给别人；小类没动的不换', async () => {
    const [a, b] = [await cat('0407'), await cat('0907')];
    const url = (id: number) => `/api/inventory/materials/${id}`;
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: a.id }))).body as Material;
    const next = (await post(buyer, '/api/inventory/materials', sku({ categoryId: a.id }))).body as Material;
    const body = { ...m, categoryId: b.id, clientKey: randomUUID() };
    const moved = await put(buyer, url(m.id), body);
    expect(moved.body).toMatchObject({ code: expect.stringMatching(/^0907\d{4}$/), formerCodes: [m.code], categoryId: b.id, category: '运营器具及设备/清洁工具及容器' });
    // 没收到结果原样重提：拿回同一个编码，不再编一个
    expect((await put(buyer, url(m.id), body)).body).toMatchObject({ code: moved.body.code, formerCodes: [m.code] });
    expect(searchMaterials([moved.body], m.code).exact).toHaveLength(1);
    // 小类没动：改别的资料、点了换编码都不换
    expect((await put(buyer, url(m.id), { ...moved.body, name: `${m.name} 改名`, recode: true })).body).toMatchObject({ code: moved.body.code });
    // 腾出来的号算用过，新建的接着往后
    const later = (await post(buyer, '/api/inventory/materials', sku({ categoryId: a.id }))).body as Material;
    expect(Number(later.code)).toBe(Number(next.code) + 1);
    expect((await put(finance, `${url(m.id)}/classify`, { categoryId: a.id })).body).toMatchObject({ code: m.code, formerCodes: [moved.body.code], categoryId: a.id });
    expect((await put(finance, `${url(m.id)}/classify`, { categoryId: b.id })).body).toMatchObject({ code: moved.body.code, formerCodes: [m.code] });
  });
  it('只改管法、不带小类的不动编码；换了编码，库存和流水还是原来那样东西的', async () => {
    const [a, b] = [await cat('0407'), await cat('0907')];
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: a.id }))).body as Material;
    await ctx.sql`UPDATE materials SET stock_milli = 5000 WHERE id = ${m.id}`;
    expect((await put(finance, `/api/inventory/materials/${m.id}/classify`, { manageMode: 'durable' })).body).toMatchObject({ code: m.code, manageMode: 'durable' });
    // 页面明说不换编码的（升级前打开的旧页面）也照换
    expect((await put(buyer, `/api/inventory/materials/${m.id}`, { ...(await get(m.id)), categoryId: b.id, recode: false })).status).toBe(200);
    expect(await get(m.id)).toMatchObject({ code: expect.stringMatching(/^0907\d{4}$/), stockMilli: 5000, formerCodes: [m.code] });
  });
  it('系统编的编码不能手工改；页面打开以后别人换过小类的，晚到的保存被拒，换好的小类和编码不会被改回去', async () => {
    const [a, b] = [await cat('0407'), await cat('0907')];
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: a.id }))).body as Material;
    expect((await put(buyer, `/api/inventory/materials/${m.id}`, { ...m, code: 'HAND-1' })).status).toBe(409);
    const moved = (await put(finance, `/api/inventory/materials/${m.id}/classify`, { categoryId: b.id })).body as Material;
    const late = await put(buyer, `/api/inventory/materials/${m.id}`, { ...m, name: '晚到的改名' });
    expect(late.status).toBe(409);
    expect(JSON.stringify(late.body)).toContain('CODE_ISSUED');
    expect(await get(m.id)).toMatchObject({ name: m.name, code: moved.code, categoryId: b.id });
    const id = await old('LATE-1');
    const before = await get(id);
    const now = (await put(finance, `/api/inventory/materials/${id}/classify`, { categoryId: a.id, recode: true })).body as Material;
    expect((await put(buyer, `/api/inventory/materials/${id}`, { ...before, categoryId: undefined })).status).toBe(409);
    expect(await get(id)).toMatchObject({ code: now.code, formerCodes: ['LATE-1'] });
  });
  it('旧页面不带归类的保存：小类、管法、文字分类都保持原样', async () => {
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: (await cat('0701')).id, manageMode: 'durable' }))).body as Material;
    const { id, name, code, inventoryUnit, purchaseUnit, purchaseFactorMilli } = m;
    const r = await api(ctx.app, buyer, 'PUT', `/api/inventory/materials/${id}`, { name, code, inventoryUnit, purchaseUnit, purchaseFactorMilli, category: '客用品' });
    expect(r.body).toMatchObject({ category: '清洁洗涤用品/环境清洁剂', categoryId: m.categoryId, manageMode: 'durable', effectiveMode: 'durable' });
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
  it('按名称给出建议；核对过的一次写入并换编码，挨着的旧编码换完还挨着；没选的留着、重提不重复，记得下是谁归的', async () => {
    const ids: number[] = [];
    for (const n of [3, 1, 2]) ids.push(await old(`041000000${n}`, '物料类/清洁用具', `平板拖把${n}`));
    const other = await old('GRP-X', '杂项', '说不清的东西');
    const exact = await old('GRP-Y', '餐饮食材/豆制品', '说不清的吃的');
    const off = await old('GRP-Z', '', '停用的平板拖把');
    await ctx.sql`UPDATE materials SET active = false WHERE id = ${off}`;
    const items = (await api<UnclassifiedItem[]>(ctx.app, finance, 'GET', `${P}/unclassified`)).body;
    const c = await cat('0907');
    const of = (id: number) => items.find((i) => i.id === id)!;
    expect(of(ids[0]!)).toMatchObject({ code: '0410000003', category: '物料类/清洁用具', suggestedId: c.id });
    expect(of(other).suggestedId).toBeNull();
    expect(of(off)).toBeUndefined();
    expect(of(exact).suggestedId).toBe((await cat('0107')).id);
    const body = { clientKey: randomUUID(), groups: [{ categoryId: c.id, materialIds: ids }] };
    const r = await post(finance, `${P}/assign`, body);
    expect(r.body).toMatchObject({ materials: 3, recoded: 3 });
    expect((await post(finance, `${P}/assign`, body)).body).toEqual(r.body);
    const done = await Promise.all(ids.map(get));
    expect(done.map((m) => [m.category, m.categoryId, m.formerCodes?.[0]])).toEqual([3, 1, 2].map((n) => ['运营器具及设备/清洁工具及容器', c.id, `041000000${n}`]));
    const serial = done.map((m) => Number(m.code.slice(4)));
    expect(done.every((m) => m.code.startsWith('0907'))).toBe(true);
    expect([serial[0]! - serial[1]!, serial[2]! - serial[1]!]).toEqual([2, 1]);
    expect((await get(other)).categoryId).toBeNull();
    const [log] = await ctx.sql<{ username: string; detail: { groups: { from: string; materialIds: number[]; codes: string[][] }[] } }[]>`
      SELECT s.username, a.detail FROM audit_logs a JOIN staff s ON s.id = a.staff_id WHERE a.id = ${r.body.opId}`;
    expect(log).toMatchObject({ username: 'mc-finance', detail: { groups: [{ from: '物料类/清洁用具', materialIds: [...ids].sort((x, y) => x - y) }] } });
    expect(log!.detail.groups[0]!.codes).toContainEqual(['0410000001', done[1]!.code]);
    // 已经归过的不再动；SKU 列表里勾几样改小类的（reassign）才换，编码跟着换成新小类的
    expect((await post(finance, `${P}/assign`, { groups: [{ categoryId: c.id, materialIds: ids }] })).status).toBe(422);
    const to = await cat('0708');
    const picked = await post(buyer, `${P}/assign`, { reassign: true, groups: [{ categoryId: to.id, materialIds: [ids[0], other] }] });
    expect(picked.body).toMatchObject({ materials: 2, recoded: 2 });
    expect(await get(ids[0]!)).toMatchObject({ code: expect.stringMatching(/^0708\d{4}$/), categoryId: to.id, formerCodes: ['0410000003', done[0]!.code] });
    expect((await get(other)).code).toMatch(/^0708\d{4}$/);
    // 一起换回去：以前在这个小类用过的拿回原号，没用过的发新号；都已经在这个小类的没有要改的
    const back = { reassign: true, groups: [{ categoryId: c.id, materialIds: [ids[0], other] }] };
    expect((await post(buyer, `${P}/assign`, back)).body).toMatchObject({ materials: 2, recoded: 2 });
    expect((await get(ids[0]!)).code).toBe(done[0]!.code);
    expect(done.map((m) => m.code)).not.toContain((await get(other)).code);
    expect((await post(buyer, `${P}/assign`, back)).status).toBe(422);
    // 以前换小类没换编码留下的（编码还是 0907 的）：再归一次，编码跟上
    await ctx.sql`UPDATE materials SET category_id = ${to.id} WHERE id = ${ids[1]!}`;
    expect((await post(buyer, `${P}/assign`, { reassign: true, groups: [{ categoryId: to.id, materialIds: [ids[0], ids[1]] }] })).body).toMatchObject({ materials: 2, recoded: 2 });
    expect((await get(ids[1]!)).code).toMatch(/^0708\d{4}$/);
    expect((await post(buyer, `${P}/assign`, { groups: [{ categoryId: c.id, materialIds: [exact, exact] }] })).status).toBe(400);
    // 归过的不能再在商城那边改文字分类
    const shop = await post(ctx.owner, '/api/erp/shop/materials/batch-category', { materialIds: [ids[0]], category: '别的' });
    expect(shop.status).not.toBe(200);
    expect((await get(ids[0]!)).category).toBe('清洁洗涤用品/清洁耗材及替换件');
  });
  it('一边整批归类、一边有人在同一个小类里建 SKU：都成，不撞号', async () => {
    const c = await cat('0708');
    const ids = await Promise.all(Array.from({ length: 5 }, (_, n) => old(`RACE-${n}`)));
    const [batch, ...made] = await Promise.all([
      post(finance, `${P}/assign`, { groups: [{ categoryId: c.id, materialIds: ids }] }),
      ...Array.from({ length: 4 }, () => post(buyer, '/api/inventory/materials', sku({ categoryId: c.id }))),
    ]);
    expect([batch.status, ...made.map((r) => r.status)]).toEqual([200, 201, 201, 201, 201]);
    const [n] = await ctx.sql<{ n: number; d: number }[]>`SELECT count(*)::int AS n, count(DISTINCT code)::int AS d FROM materials WHERE category_id = ${c.id}`;
    expect(n!.n).toBe(n!.d);
  });
  it('几个人同时往一个小类里改、同时改同一样：都成的不撞号，同一样只换一次', async () => {
    const [from, to] = [await cat('0702'), await cat('0703')];
    const made: Material[] = [];
    for (let i = 0; i < 4; i += 1) made.push((await post(buyer, '/api/inventory/materials', sku({ categoryId: from.id }))).body as Material);
    const move = (m: Material) => put(buyer, `/api/inventory/materials/${m.id}`, { ...m, categoryId: to.id });
    const rs = await Promise.all([...made.map(move), post(buyer, '/api/inventory/materials', sku({ categoryId: to.id })), move(made[0]!)]);
    // 同一样提交了两次（两个操作编号）：先到的换好，后到的编码对不上，请刷新
    expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201, 409]);
    const now = await Promise.all(made.map((m) => get(m.id)));
    expect(now.every((m) => m.code.startsWith('0703'))).toBe(true);
    expect(now.map((m) => m.formerCodes)).toEqual(made.map((m) => [m.code]));
    expect(new Set(now.map((m) => m.code)).size).toBe(4);
  });
  it('四千多样一次归得完', async () => {
    const rows = await ctx.sql<{ id: number }[]>`INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli)
      SELECT 'BULK' || n, '大批物品' || n, '大批', '个', '个', 1000 FROM generate_series(1, 4500) AS n RETURNING id`;
    const r = await post(finance, `${P}/assign`, { groups: [{ categoryId: (await cat('0604')).id, materialIds: rows.map((x) => Number(x.id)) }] });
    expect(r.body).toMatchObject({ materials: 4500, recoded: 4500 });
    await ctx.sql`DELETE FROM materials WHERE name LIKE '大批物品%'`;
  });
});

describe('维护分类表', () => {
  it('新建、改名、改管法：大类改名同一个大类一起改，SKU 的文字分类跟着变；看到的不是最新的拒绝；有 SKU 的编码不能改', async () => {
    const made = await post(finance, P, { code: '1206', majorName: '环境装饰用品', name: '假山石', manageMode: 'durable' });
    expect(made.status).toBe(200);
    expect((await post(finance, P, { code: '1206', majorName: '环境装饰用品', name: '重复', manageMode: 'durable' })).status).toBe(409);
    expect((await post(finance, P, { code: '1207', majorName: '写错了', name: '别的', manageMode: 'durable' })).status).toBe(422);
    const c = await cat('1206');
    const m = (await post(buyer, '/api/inventory/materials', sku({ categoryId: c.id }))).body as Material;
    expect((await put(finance, `${P}/${c.id}`, { ...c, code: '1208' })).status).toBe(422);
    const r = await put(finance, `${P}/${c.id}`, { ...c, majorName: '环境布置', name: '石头', manageMode: 'consume' });
    expect(r.status).toBe(200);
    expect(await get(m.id)).toMatchObject({ category: '环境布置/石头', effectiveMode: 'consume' });
    expect(new Set((await list()).rows.filter((x) => x.code.startsWith('12')).map((x) => x.majorName))).toEqual(new Set(['环境布置']));
    expect((await put(finance, `${P}/${c.id}`, { ...c, name: '晚到的' })).status).toBe(409);
    expect((await put(finance, `${P}/${c.id}`, { ...(await cat('1206')), name: '很长很长很长很长很长的名字' })).status).toBe(422);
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
      [`${nb}01`, '餐饮食材', 101, '蔬菜类', '新鲜蔬菜', '青菜、土豆'],
      [null, null, `${nb}0116`, '半成品', '加工过的', '丸子'],
      [13, '新大类', 1301, '新小类', '', ''],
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
    expect(await cat('0116')).toMatchObject({ majorName: '餐饮食材', manageMode: 'consume' });
    expect((await list()).rows).toHaveLength(before + 2);
    const again = await api<CategoryImportPreview>(ctx.app, finance, 'POST', `${P}/import/preview`, f);
    expect((await post(finance, `${P}/import`, { ...f, digest: again.body.digest })).status).toBe(422);
  });
  it('导入：有问题的行写明原因，勾了跳过才写其余的；下载的表原样导回来没有要改的', async () => {
    const f = file([
      ['01', '餐饮食材', '0201', '放错了', '', ''],
      ['01', '餐饮食材', '0117', '又一个', '', ''],
      ['01', '餐饮食材', '0117', '重复的', '', ''],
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

describe('门店《SKU 录入》表', () => {
  const cells = (row: (string | number | null)[]) => ({ cells: row.map((v) => ({ v })) });
  const book = (skus: (string | number | null)[][], dict: (string | number | null)[][]) => ({
    fileName: '门店SKU录入.xlsx',
    xlsxBase64: buildWorkbook([
      {
        name: 'SKU录入',
        widths: Array(12).fill(12),
        rows: [
          cells(['门店 SKU 录入', '从第 6 行开始。']),
          cells(['先选大类，再选小类。同小类流水号不重复，填 1 至 9999。']),
          cells([
            'SKU编码',
            '商品名称',
            '规格型号',
            '建档大类',
            '建档小类',
            '流水号',
            '库存单位',
            '采购单位',
            '采购换算',
            '领用单位',
            '领用换算',
            '参考采购价',
            '商品条码',
            '管理效期',
            '保质期（天）',
            '安全库存',
            '大类编码',
            '大类名称',
            '小类编码',
            '小类名称',
            '备注',
          ]),
          ...skus.map(cells),
        ],
      },
      {
        name: '分类字典',
        widths: Array(6).fill(12),
        rows: [
          cells(['分类字典', null, '12 个大类，122 个小类。每个大类末尾留有 2 个备用编码，可以补充新小类。']),
          cells(['分类与固定编码', null, null, '遇到一件物品能归进多个小类时，先核对右侧说明']),
          cells(['大类', '小类码', '小类名称', '常见物品', '归类说明', '下拉显示']),
          ...dict.map(cells),
        ],
      },
    ]).toString('base64'),
  });
  it('分类字典直接导：找得到第二张表，「01 餐饮食材」拆得开，备用码跳过并说明，常见物品与归类说明带进来', async () => {
    const f = book(
      [],
      [
        ['01 餐饮食材', '0107', '豆制品', '豆腐、腐竹', '干腐竹也归这里', '0107 豆制品'],
        ['01 餐饮食材', '0118', null, null, null, null],
        ['02 酒水饮料', '0213', '自酿酒', '米酒', null, '0213 自酿酒'],
        ['02 酒水饮料', '0214', null, '写了一半', null, null],
      ],
    );
    const p = await api<CategoryImportPreview>(ctx.app, finance, 'POST', `${P}/import/preview`, f);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ rowCount: 3, createCount: 1, updateCount: 1, issues: [{ label: '0214' }] });
    expect(p.body.notices.join()).toContain('1 个小类码还没写名称');
    expect((await post(finance, `${P}/import`, { ...f, digest: p.body.digest, skipInvalid: true })).body.categories).toBe(2);
    expect(await cat('0107')).toMatchObject({ majorName: '餐饮食材', contents: '豆腐、腐竹', definition: '干腐竹也归这里' });
    expect(await cat('0213')).toMatchObject({ majorName: '酒水饮料', name: '自酿酒' });
    expect(await cat('0118')).toBeUndefined();
  });
  it('SKU 录入那张从「SKU 物料信息导入」导：规格、换算、参考价、小类都读得到', async () => {
    const f = book(
      [['01070055', '示例老豆腐', '400g/盒', '01 餐饮食材', '0107 豆制品', 55, '盒', '箱', 24, '盒', 1, 48.5, '6900000000017', '是', 7, 10, '01', '餐饮食材', '0107', '豆制品', null]],
      [],
    );
    const url = '/api/inventory/material-imports';
    const p = await api(ctx.app, buyer, 'POST', `${url}/preview`, { ...f, mode: 'append' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    // 表里的编码、流水号（55）不用，系统按小类接着编（店主 2026-12-27，ES79）
    expect(p.body).toMatchObject({ ready: [{ code: '01070001' }], failed: [] });
    const r = await api(ctx.app, buyer, 'POST', url, { ...f, mode: 'append', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const [row] = await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE code = '01070001'`;
    expect(await get(Number(row!.id))).toMatchObject({
      specification: '400g/盒',
      category: '餐饮食材/豆制品',
      categoryId: (await cat('0107')).id,
      purchaseUnit: '箱',
      purchaseFactorMilli: 24000,
      refPriceCents: 4850,
      expiryTracked: true,
      shelfLifeDays: 7,
      lowStockMilli: 10000,
    });
    expect((await post(buyer, '/api/inventory/materials', sku({ categoryId: (await cat('0107')).id }))).body.code).toBe('01070002');
  });
});

describe('换完编码，拿旧编码的表来导', () => {
  const url = '/api/inventory/material-imports';
  const csv = (rows: string[]) => ({ fileName: '旧编码.csv', csv: ['新物品编号,物资大类,物资子类,原物品编号,物品名称,单位', ...rows].join('\n') });
  it('追加：算已有的，跳过；全部覆盖：对得上原来那一样，不停用、不把编码改回去、不另建一样', async () => {
    const c = await cat('0402');
    const [a, b] = [await old('0403000001', '', '示例沐浴露'), await old('0403000002', '', '示例润肤露')];
    await post(finance, `${P}/assign`, { groups: [{ categoryId: c.id, materialIds: [a, b] }] });
    const [now, now2] = [await get(a), await get(b)];
    // 第二行两列都是旧编码：新编号那一列是 SCM 当时重编的，系统里没有过
    const f = csv(['0403000001,物料类,洗护,0403000001,示例沐浴露 新名字,瓶', '0499000009,物料类,洗护,0403000002,示例润肤露,瓶']);
    const add = await api(ctx.app, buyer, 'POST', `${url}/preview`, { ...f, mode: 'append' });
    expect(add.body.ready).toEqual([]);
    expect(JSON.stringify(add.body.skipped)).toContain(`现在是 ${now.code}`);
    const p = await api(ctx.app, buyer, 'POST', `${url}/preview`, { ...f, mode: 'replace' });
    expect(p.body.updates).toEqual([
      { row: 2, code: now.code, name: '示例沐浴露 新名字', from: null },
      { row: 3, code: now2.code, name: '示例润肤露', from: null },
    ]);
    expect(p.body.ready).toEqual([]);
    expect(p.body.deactivate.map((m: { code: string }) => m.code)).not.toContain(now.code);
    const r = await api(ctx.app, buyer, 'POST', url, { ...f, mode: 'replace', confirmReplace: true, clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect(await get(a)).toMatchObject({ code: now.code, name: '示例沐浴露 新名字', formerCodes: ['0403000001'], active: true, category: '客用消耗品/沐浴及洁肤' });
    expect(await get(b)).toMatchObject({ code: now2.code, active: true });
    // 「全部覆盖」把表里没有的都停用了，恢复给后面的用例用
    await ctx.sql`UPDATE materials SET active = true`;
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

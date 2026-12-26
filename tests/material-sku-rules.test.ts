// 新建和导入按门店《SKU 录入》表的必填选填核对（店主 2026-12-26「新建和导入时需要严格按照里面必填和选填的规则来，如果不对需要提醒」，ES57–ES64，迁移 1153，docs/ERP_V11.md 第 4.4 节）。
// 拦的是：缺了必填的还建得出来；换算、效期、编码对不上没人说；编码给了别的东西时那一行悄悄漏掉；没有单独一栏的几列丢了；
// 旧编码的同一样另建一份；升级前已经建好的，原样重提反而被新规则挡住。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Material, MaterialImportPreview } from '../src/shared/inventory';
import type { MaterialCategoryList } from '../src/shared/material-categories';
import { SKU_SHEET_REQUIRED } from '../src/shared/material-rules';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
type Body = Record<string, unknown>;
type Cell = string | number | null;
const M = '/api/inventory/materials';
const URL = '/api/inventory/material-imports';
const cat = async (code: string) => (await api<MaterialCategoryList>(ctx.app, ctx.owner, 'GET', '/api/inventory/material-categories')).body.rows.find((c) => c.code === code)!;
const create = (body: Body) => api<Material & { error?: { code: string; message: string } }>(ctx.app, ctx.owner, 'POST', M, { clientKey: randomUUID(), confirmSimilar: true, ...body });
const get = async (code: string) => {
  const [row] = await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE code = ${code}`;
  return row ? (await api<Material>(ctx.app, ctx.owner, 'GET', `${M}/${row.id}`)).body : null;
};
/** 以前建的：没有小类、没有领用单位 */
const old = async (code: string, name: string, over: Body = {}) =>
  Number(
    (await ctx.sql<{ id: number }[]>`INSERT INTO materials ${ctx.sql({ code, name, category: '', inventory_unit: '个', purchase_unit: '个', purchase_factor_milli: 1000, ...over })} RETURNING id`)[0]!
      .id,
  );

/** 《SKU 录入》表：标题、说明两行，第 3 行表头 */
const HEAD = [
  'SKU编码',
  ...SKU_SHEET_REQUIRED,
  '参考采购价',
  '品牌',
  '商品条码',
  '管理类型',
  '启用状态',
  '管理效期',
  '保质期（天）',
  '安全库存',
  '库存上限',
  '默认供应商',
  '常用部门',
  '最小采购量',
  '调整大类',
  '调整小类',
  '备注',
];
const GOOD: Record<string, Cell> = {
  规格型号: '通用',
  建档大类: '09 运营器具及设备',
  建档小类: '0907 清洁工具及容器',
  库存单位: '把',
  采购单位: '把',
  采购换算: 1,
  领用单位: '把',
  领用换算: 1,
};
const line = (名称: string, 流水号: Cell, over: Record<string, Cell> = {}) => ({ ...GOOD, 商品名称: 名称, 流水号, ...over });
const book = (rows: Record<string, Cell>[], head: string[] = HEAD) => ({
  fileName: 'SKU录入.xlsx',
  mode: 'append',
  xlsxBase64: buildWorkbook([
    {
      name: 'SKU录入',
      widths: head.map(() => 12),
      rows: [{ cells: ['门店 SKU 录入'] }, { cells: ['说明'] }, { cells: head }, ...rows.map((r) => ({ cells: head.map((h) => ({ v: r[h] ?? null })) }))],
    },
  ]).toString('base64'),
});
const preview = async (f: Body) => {
  const r = await api<MaterialImportPreview>(ctx.app, ctx.owner, 'POST', `${URL}/preview`, f);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const apply = (f: Body, over: Body = {}) => api(ctx.app, ctx.owner, 'POST', URL, { ...f, clientKey: randomUUID(), ...over });
const said = (list: { row: number; message: string }[], row: number) => list.find((x) => x.row === row)?.message ?? '';

beforeAll(async () => {
  ctx = await setup();
}, 120_000);
afterAll(async () => ctx?.close());

describe('新建', () => {
  it('缺必填的不让建，缺什么都写明；补齐以后建得出来，品牌、领用单位存得住', async () => {
    const c = await cat('0907');
    const bad = await create({ name: '缺项拖把', categoryId: c.id, inventoryUnit: '把', purchaseUnit: '把', purchaseFactorMilli: 1000, expiryTracked: true });
    expect(bad.status).toBe(422);
    expect(bad.body.error?.code).toBe('SKU_INCOMPLETE');
    for (const w of ['规格型号', '领用单位', '领用换算', '保质期天数']) expect(bad.body.error?.message).toContain(w);
    expect(await ctx.sql`SELECT 1 FROM materials WHERE name = '缺项拖把'`).toHaveLength(0);
    const good = await create({
      name: '示例洗手液',
      specification: '5 L/桶',
      brand: '示例牌',
      categoryId: (await cat('0403')).id,
      inventoryUnit: '毫升',
      purchaseUnit: '桶',
      purchaseFactorMilli: 5_000_000,
      issueUnit: '升',
      issueFactorMilli: 1_000_000,
    });
    expect(good.status, JSON.stringify(good.body)).toBe(201);
    expect(good.body).toMatchObject({ brand: '示例牌', issueUnit: '升', issueFactorMilli: 1_000_000 });
  });
  it('编码自己填的，要是这个小类的八位编码', async () => {
    const body = {
      name: '自编拖把',
      specification: '通用',
      categoryId: (await cat('0907')).id,
      inventoryUnit: '把',
      purchaseUnit: '把',
      purchaseFactorMilli: 1000,
      issueUnit: '把',
      issueFactorMilli: 1000,
    };
    for (const code of ['TB-1', '09060001', '09070000', '0907000001']) expect((await create({ ...body, code })).status, code).toBe(422);
    expect((await create({ ...body, code: '09070500' })).body.code).toBe('09070500');
  });
  it('已经建好、没收到结果的原样重提：照旧拿回那一样，不被新规则挡住', async () => {
    const body = {
      clientKey: randomUUID(),
      name: '升级前建的',
      categoryId: (await cat('0907')).id,
      specification: '通用',
      inventoryUnit: '把',
      purchaseUnit: '把',
      purchaseFactorMilli: 1000,
      issueUnit: '把',
      issueFactorMilli: 1000,
    };
    const first = await create(body);
    expect(first.status).toBe(201);
    // 小类后来停用了：新的建不了，原来那笔照样查得回
    const c = await cat('0907');
    await ctx.sql`UPDATE material_categories SET active = false WHERE id = ${c.id}`;
    expect((await create(body)).body.id).toBe(first.body.id);
    expect((await create({ ...body, clientKey: randomUUID() })).status).toBe(422);
    await ctx.sql`UPDATE material_categories SET active = true WHERE id = ${c.id}`;
  });
  it('修改以前建的不拦；不带领用单位的保持原样，和库存单位一样的跟着改', async () => {
    const id = await old('OLD-EDIT', '老拖把');
    const m = (await api<Material>(ctx.app, ctx.owner, 'GET', `${M}/${id}`)).body;
    const put = (over: Body) => api<Material>(ctx.app, ctx.owner, 'PUT', `${M}/${id}`, { ...m, issueUnit: undefined, issueFactorMilli: undefined, brand: undefined, ...over });
    expect((await put({ note: '改一下' })).status).toBe(200);
    expect((await put({ issueUnit: '个', issueFactorMilli: 1000, brand: '老牌' })).body).toMatchObject({ issueUnit: '个', brand: '老牌' });
    expect((await put({ inventoryUnit: '把', purchaseUnit: '把' })).body).toMatchObject({ inventoryUnit: '把', issueUnit: '把', issueFactorMilli: 1000, brand: '老牌' });
  });
});

describe('按《SKU 录入》表导入', () => {
  it('必填的列少了，整份不收，写明少哪几列', async () => {
    const f = book(
      [line('少列', 1)],
      HEAD.filter((h) => !['领用换算', '规格型号'].includes(h)),
    );
    const r = await api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, f);
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain('规格型号」「领用换算');
    // 「SKU编码」那一列可以没有：按小类和流水号算
    const bare = book(
      [line('没有编码列', 6)],
      HEAD.filter((h) => h !== 'SKU编码'),
    );
    expect(await preview(bare)).toMatchObject({ needsCodeChoice: false, ready: [{ code: '09070006' }] });
    expect((await apply(bare)).status).toBe(201);
    expect(await get('09070006')).toMatchObject({ name: '没有编码列' });
  });
  it('逐行核对：缺的、对不上的写明原因，好的那几行照导', async () => {
    const rows = [
      line('好的一行', 101), // 第 4 行
      line('', 102, { 规格型号: null, 领用单位: null }), // 5
      line('大类不对', 103, { 建档大类: '01 餐饮食材' }), // 6
      line('小类没有', 104, { 建档小类: '0999 没有这个' }), // 7
      line('流水号不对', 'A1'), // 8
      line('换算不对', 105, { 采购换算: 2 }), // 9
      line('价格不对', 106, { 参考采购价: '面议' }), // 10
      line('效期没天数', 107, { 管理效期: '是' }), // 11
      line('不管效期', 108, { 管理效期: '否', '保质期（天）': 30 }), // 12
      line('上下限反了', 109, { 安全库存: 10, 库存上限: 5 }), // 13
      line('编码对不上', 110, { SKU编码: '09070999' }), // 14
      line('好的 一行', 111), // 15：和第 4 行名称、规格、品牌都一样
      line('好的一行', 112, { 品牌: '另一个牌子' }), // 16：品牌不同是两样
      line('流水号重了', 101), // 17
      line('调整只填一半', 113, { 调整大类: '09 运营器具及设备' }), // 18
    ];
    const p = await preview(book(rows));
    expect(p.format).toBe('sku');
    expect(p.ready.map((r) => r.row)).toEqual([4, 16]);
    const want: [number, string[]][] = [
      [5, ['商品名称', '规格型号', '领用单位']],
      [6, ['对不上']],
      [7, ['分类字典里没有']],
      [8, ['流水号']],
      [9, ['采购换算要填 1']],
      [10, ['参考采购价']],
      [11, ['保质期天数']],
      [12, ['不用填保质期']],
      [13, ['比库存上限还大']],
      [14, ['09070110']],
      [15, ['第 4 行']],
      [17, ['第 4 行重复']],
      [18, ['一起填']],
    ];
    expect(p.failed.map((x) => x.row)).toEqual(want.map(([row]) => row));
    for (const [row, words] of want) for (const w of words) expect(said(p.failed, row), `第 ${row} 行`).toContain(w);
  });
  it('价格记到分并提醒；没有单独一栏的记进备注；管法、启用状态、调整小类、供应商照表；编码空着按流水号算', async () => {
    await ctx.sql`INSERT INTO suppliers (code, name) VALUES ('SKU-S1', '示例供应商')`;
    const f = book([
      line('示例推车', 201, { 参考采购价: 90.3333333333, 品牌: '示例牌', 管理类型: '设备设施', 启用状态: '启用', 默认供应商: '示例供应商', 常用部门: '后厨', 最小采购量: 2, 备注: '带刹车' }), // 4
      line('示例小方巾', 202, { 建档大类: '04 客用消耗品', 建档小类: '0406', 管理类型: '耐用工具', 启用状态: '待确认', 默认供应商: '没这家' }), // 5
      line('示例挪类', 203, { 调整大类: '04 客用消耗品', 调整小类: '0406 一次性浴用及穿戴品', 启用状态: '停用', 参考采购价: 0.001 }), // 6
      line('示例浮点', 204, { 参考采购价: 9.350000000000001 }), // 7
      line('示例香料', 205, { 库存单位: '千克', 采购单位: '袋', 采购换算: 2.5, 领用单位: '克', 领用换算: 0.001 }), // 8
    ]);
    const p = await preview(f);
    expect(p.failed).toEqual([]);
    expect(said(p.warnings, 4)).toContain('90.33');
    expect(
      p.warnings
        .filter((w) => w.row === 5)
        .map((w) => w.message)
        .join(),
    ).toMatch(/没这家.*待确认/);
    expect(said(p.warnings, 6)).toContain('不到 1 分');
    expect(p.warnings.some((w) => w.row === 7)).toBe(false);
    const r = await apply(f);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const cart = (await get('09070201'))!;
    expect(cart).toMatchObject({
      refPriceCents: 9033,
      brand: '示例牌',
      category: '运营器具及设备/清洁工具及容器',
      manageMode: null,
      effectiveMode: 'durable',
      active: true,
      issueUnit: '把',
      specification: '通用',
    });
    expect(cart.note).toBe('常用部门：后厨；最小采购量：2；带刹车');
    expect(cart.defaultSupplierId).not.toBeNull();
    // 小类是消耗、表里写了耐用工具的单独记；待确认的先停用
    expect(await get('04060202')).toMatchObject({ manageMode: 'durable', active: false, defaultSupplierId: null });
    // 编码照建档小类，归到调整后的小类
    expect(await get('09070203')).toMatchObject({ category: '客用消耗品/一次性浴用及穿戴品', active: false, refPriceCents: null });
    expect(await get('09070204')).toMatchObject({ refPriceCents: 935 });
    expect(await get('09070205')).toMatchObject({ decimals: 3, purchaseFactorMilli: 2500, issueUnit: '克', issueFactorMilli: 1 });
  });
  it('公式坏了（#REF!、#N/A）：写明是哪一列、不重复报别的；名称坏了的不建成「#REF!」；品牌这类当没填照导', async () => {
    const rows = [
      line('示例坏价格', 801, { 参考采购价: '#REF!', 规格型号: null }), // 第 4 行：别的问题照旧一起说
      line('#REF!', 802), // 5
      line('#REF!', 803), // 6：和上一行都是「#REF!」，不算同一样
      line('示例坏换算', 804, { 采购换算: '#DIV/0!', 建档小类: ' #n/a ' }), // 7
      line('示例坏品牌', 805, { 品牌: '#N/A', 默认供应商: '#N/A', 常用部门: '#REF!', 参考采购价: 5 }), // 8
      line('示例没坏', 806, { 备注: '尺寸写在 #REF! 旁边' }), // 9：整格才算
    ];
    const f = book(rows);
    const p = await preview(f);
    expect(p.ready.map((r) => r.row)).toEqual([8, 9]);
    expect(p.failed.map((x) => x.row)).toEqual([4, 5, 6, 7]);
    expect(said(p.failed, 4)).toBe('参考采购价的公式坏了，表里是 #REF!；没填规格型号（不限规格的写「通用」）');
    for (const row of [5, 6]) expect(p.failed.find((x) => x.row === row)).toMatchObject({ name: '', message: '商品名称的公式坏了，表里是 #REF!' });
    expect(said(p.failed, 7).split('；').sort()).toEqual(['建档小类的公式坏了，表里是 #N/A', '采购换算的公式坏了，表里是 #DIV/0!']);
    for (const w of ['品牌', '默认供应商', '常用部门']) expect(p.warnings.map((x) => x.message).join()).toContain(`${w}的公式坏了`);
    expect(p.formulaErrors).toEqual(
      expect.arrayContaining([
        { column: '参考采购价', error: '#REF!', rows: 1, blocks: true },
        { column: '商品名称', error: '#REF!', rows: 2, blocks: true },
        { column: '品牌', error: '#N/A', rows: 1, blocks: false },
      ]),
    );
    expect((await apply(f)).status).toBe(201);
    expect(await get('09070805')).toMatchObject({ brand: '', note: '', defaultSupplierId: null, refPriceCents: 500 });
    expect(await get('09070806')).toMatchObject({ note: '尺寸写在 #REF! 旁边' });
    expect(await ctx.sql`SELECT 1 FROM materials WHERE name LIKE '#%'`).toHaveLength(0);
    // 已经建好的那几行再导是跳过，坏了的格子不再提
    const again = await preview(book([line('示例坏品牌', 805, { 参考采购价: '#REF!' })]));
    expect(again).toMatchObject({ failed: [], formulaErrors: [], skipped: [{ row: 4 }] });
  });
  it('同一份再导全部跳过；编码给了别的东西的要提醒并给出能用的号', async () => {
    const f = book([line('先来的', 301), line('先来的二', 302)]);
    expect((await apply(f)).status).toBe(201);
    expect((await preview(f)).skipped.map((x) => x.row)).toEqual([4, 5]);
    await old('X-301', '换过编码的', { former_codes: ['09070303'] });
    const p = await preview(book([line('后到的', 301), line('先来的', 301, { 规格型号: '加长' }), line('先来的', 302), line('后到的二', 303)]));
    expect(p.skipped).toEqual([]);
    expect(p.failed.map((x) => x.row)).toEqual([4, 5, 6, 7]);
    expect(said(p.failed, 4)).toMatch(/已经是「先来的 通用」.*流水号可以改成 \d+/);
    expect(said(p.failed, 7)).toContain('现在是 X-301');
    // 同一个小类里撞了几行的，给的号各不相同
    const free = p.failed.map((x) => /可以改成 (\d+)/.exec(x.message)?.[1]);
    expect(new Set(free).size).toBe(4);
  });
  it('已有的旧编码那一样：选「同一样」就换成表里的编码、按表补齐，不另建；八位新编码的不改', async () => {
    const id = await old('0410009001', '旧编码水桶');
    await ctx.sql`UPDATE materials SET stock_milli = 0, brand = '' WHERE id = ${id}`;
    const f = book([line('旧编码水桶', 401, { 规格型号: '20 L', 参考采购价: 12, 品牌: '示例牌' }), line('好拖把', 402)]);
    const p = await preview(f);
    expect(p.sameNames).toMatchObject([{ row: 4, matches: [{ code: '0410009001' }] }]);
    expect(p.ready.map((r) => r.row)).toEqual([5]);
    // 没选完不能写
    const early = await apply(f);
    expect([early.status, early.body.error.code]).toEqual([422, 'CHOICE_REQUIRED']);
    const sameNames = [{ row: 4, same: '0410009001', seen: ['0410009001'] }];
    const p2 = await preview({ ...f, sameNames });
    expect(p2.updates).toMatchObject([{ row: 4, code: '09070401', from: '0410009001' }]);
    const r = await apply(f, { sameNames });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await get('09070401')).toMatchObject({
      id,
      formerCodes: ['0410009001'],
      specification: '20 L',
      refPriceCents: 1200,
      brand: '示例牌',
      category: '运营器具及设备/清洁工具及容器',
      issueUnit: '把',
    });
    // 已经是八位新编码的：选同一样只是不新建
    const p3 = await preview({ ...book([line('好拖把', 403, { 参考采购价: 5 })]), sameNames: [{ row: 4, same: '09070402', seen: ['09070402'] }] });
    expect(p3.updates).toEqual([]);
    expect(p3.skipped.map((x) => x.row)).toEqual([4]);
    // 两边品牌都写了、又不一样的，不问
    expect((await preview(book([line('旧编码水桶', 404, { 规格型号: '20 L', 品牌: '别的牌子' })]))).ready.map((x) => x.row)).toEqual([4]);
  });
  it('旧编码那一样已有流水、库存单位和表里不同：单位不改，按表里单位写的换算、价格也不改', async () => {
    await old('0410009002', '有流水的水桶', { ref_price_cents: 700 });
    await old('0410009003', '有流水的公斤货', { inventory_unit: '公斤', purchase_unit: '公斤', decimals: 2 });
    const [a, b] = [(await get('0410009002'))!, (await get('0410009003'))!];
    const entered = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/old-stock', {
      clientKey: randomUUID(),
      fileName: '',
      rows: [a, b].map((m, i) => ({
        row: i + 1,
        materialId: m.id,
        name: m.name,
        spec: '',
        unit: m.inventoryUnit,
        categoryId: null,
        qtyMilli: 3000,
        location: '',
        date: null,
        priceE4: null,
        again: false,
      })),
    });
    expect(entered.status, JSON.stringify(entered.body)).toBe(201);
    const f = book([
      line('有流水的水桶', 701, { 库存单位: '只', 采购单位: '箱', 采购换算: 12, 领用单位: '只', 参考采购价: 99, 安全库存: 5 }),
      line('有流水的公斤货', 702, { 库存单位: '千克', 采购单位: '袋', 采购换算: 25, 领用单位: '千克' }),
    ]);
    const sameNames = [
      { row: 4, same: '0410009002', seen: ['0410009002'] },
      { row: 5, same: '0410009003', seen: ['0410009003'] },
    ];
    const p = await preview({ ...f, sameNames });
    expect(p.failed).toEqual([]);
    expect(
      p.warnings
        .filter((w) => w.row === 4)
        .map((w) => w.message)
        .join(),
    ).toMatch(/保持「个」不改.*也不改|也不改.*保持「个」不改/);
    expect((await apply(f, { sameNames })).status).toBe(201);
    expect(await get('09070701')).toMatchObject({
      id: a.id,
      inventoryUnit: '个',
      purchaseUnit: '个',
      purchaseFactorMilli: 1000,
      issueUnit: '',
      refPriceCents: 700,
      lowStockMilli: null,
      stockMilli: 3000,
    });
    expect(await get('09070702')).toMatchObject({ id: b.id, inventoryUnit: '公斤', purchaseUnit: '袋', purchaseFactorMilli: 25_000, issueUnit: '公斤', stockMilli: 3000 });
  });
});

describe('模板', () => {
  it('表头带全必填的列，空着不能导；「录入示例」那几行照抄能导；「小类」带下一个流水号', async () => {
    const t = await ctx.app.inject({ method: 'GET', url: `${URL}/template`, headers: { cookie: ctx.owner } });
    expect(t.statusCode).toBe(200);
    const sheets = readXlsx(t.rawPayload).sheets;
    const rowOf = (name: string, r: number) =>
      [
        ...(sheets
          .find((s) => s.name === name)!
          .rows.get(r)
          ?.values() ?? []),
      ].map((c) => c.value as Cell);
    const head = rowOf('SKU录入', 3).map(String);
    for (const h of SKU_SHEET_REQUIRED) expect(head).toContain(h);
    const empty = await api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, { fileName: '空.xlsx', mode: 'append', xlsxBase64: t.rawPayload.toString('base64') });
    expect(JSON.stringify(empty.body)).toContain('只有表头');
    const samples = [2, 3, 4].map((r) => Object.fromEntries(rowOf('录入示例', 1).map((h, i) => [String(h), rowOf('录入示例', r)[i] ?? null])));
    expect(await preview(book(samples, head))).toMatchObject({ format: 'sku', failed: [], ready: [{ code: '02010001' }, { code: '01020001' }, { code: '04010001' }] });
    const [used] = await ctx.sql<{ top: number }[]>`SELECT max(right(code, 4)::int) AS top FROM materials WHERE code ~ '^0907[0-9]{4}$'`;
    const row = Array.from({ length: 200 }, (_, i) => rowOf('小类', i + 2)).find((r) => String(r[0]).startsWith('0907'))!;
    expect(Number(row[2])).toBe(used!.top + 1);
  });
});

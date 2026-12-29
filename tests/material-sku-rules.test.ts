// 新建和导入按门店《SKU 录入》表的必填选填核对（店主 2026-12-26「新建和导入时需要严格按照里面必填和选填的规则来，如果不对需要提醒」，ES57–ES64，迁移 1153，docs/ERP_V11.md 第 4.4 节）。
// 拦的是：缺了必填的还建得出来；换算、效期对不上没人说；没有单独一栏的几列丢了；
// 旧编码的同一样另建一份；升级前已经建好的，原样重提反而被新规则挡住。
// 编号由系统来（店主 2026-12-27「改成自动接号」「流水号不按表格的走，不是必填项」，ES79）：照表里的流水号编、没填就不让导、
// 有问题的行占了号、几个人同时建撞了号或少建了一样，都算错。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Material, MaterialImportPreview, MaterialImportResult } from '../src/shared/inventory';
import type { MaterialCategoryList } from '../src/shared/material-categories';
import { SKU_SHEET_REQUIRED } from '../src/shared/material-rules';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { api, holdLock, setup, waitForLockWaiters, type TestContext } from './helpers';

let ctx: TestContext;
type Body = Record<string, unknown>;
type Cell = string | number | null;
const M = '/api/inventory/materials';
const URL = '/api/inventory/material-imports';
const cat = async (code: string) => (await api<MaterialCategoryList>(ctx.app, ctx.owner, 'GET', '/api/inventory/material-categories')).body.rows.find((c) => c.code === code)!;
const create = (body: Body) => api<Material & { error?: { code: string; message: string } }>(ctx.app, ctx.owner, 'POST', M, { clientKey: randomUUID(), confirmSimilar: true, ...body });
const load = async (rows: { id: number }[]) => {
  expect(rows.length).toBeLessThan(2);
  return rows[0] ? (await api<Material>(ctx.app, ctx.owner, 'GET', `${M}/${rows[0].id}`)).body : null;
};
const get = async (code: string) => load(await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE code = ${code}`);
const named = async (name: string) => load(await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE name = ${name}`);
/** 这个小类接下来第 n 个编码：接着现在的编码和换掉的旧编码里最大的号 */
const next = async (n = 1, prefix = '0907') => {
  const [r] = await ctx.sql<{ top: number }[]>`
    SELECT coalesce(max(right(c, 4)::int), 0) AS top FROM materials m CROSS JOIN LATERAL unnest(array_append(m.former_codes, m.code)) AS c WHERE c ~ ${`^${prefix}[0-9]{4}$`}`;
  return `${prefix}${String(Number(r!.top) + n).padStart(4, '0')}`;
};
/** 以前建的：没有小类、没有领用单位 */
const old = async (code: string, name: string, over: Body = {}) =>
  Number(
    (await ctx.sql<{ id: number }[]>`INSERT INTO materials ${ctx.sql({ code, name, category: '', inventory_unit: '个', purchase_unit: '个', purchase_factor_milli: 1000, ...over })} RETURNING id`)[0]!
      .id,
  );

/** 《SKU 录入》表：标题、说明两行，第 3 行表头。门店那份表带「流水号」，系统不看它 */
const HEAD = [
  'SKU编码',
  ...SKU_SHEET_REQUIRED,
  '流水号',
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
const line = (名称: string, over: Record<string, Cell> = {}) => ({ ...GOOD, 商品名称: 名称, ...over });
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
const apply = (f: Body, over: Body = {}) =>
  api<{ import: MaterialImportResult; replayed: boolean } & { error: { code: string } }>(ctx.app, ctx.owner, 'POST', URL, { ...f, clientKey: randomUUID(), ...over });
/** 手工新建一样的必填 */
const GOOD_BODY = { specification: '通用', inventoryUnit: '把', purchaseUnit: '把', purchaseFactorMilli: 1000, issueUnit: '把', issueFactorMilli: 1000 };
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

describe('修改 SKU 的单位与换算', () => {
  it('同一领用单位没带换算时沿用原值，换成新的独立单位要明确换算，拒绝后原值不动', async () => {
    const id = await old('OLD-BOX', '成箱纸杯', { issue_unit: '包', issue_factor_milli: 50000 });
    const before = (await get('OLD-BOX'))!;
    const put = (over: Body) => api<Material>(ctx.app, ctx.owner, 'PUT', `${M}/${id}`, { ...before, issueFactorMilli: undefined, ...over });
    const unchanged = await put({ note: '只改备注' });
    expect(unchanged.body).toMatchObject({ issueUnit: '包', issueFactorMilli: 50000, note: '只改备注' });
    expect((await put({ issueUnit: '箱' })).status).toBe(422);
    expect(await get('OLD-BOX')).toMatchObject({ issueUnit: '包', issueFactorMilli: 50000 });
    expect((await put({ issueUnit: '个' })).body).toMatchObject({ issueUnit: '个', issueFactorMilli: 1000 });
  });
  it('带编号的修改也不能让同名单位出现不同换算。旧界面省略的换算仍须符合修改后的精度', async () => {
    const c = await cat('0907');
    const m = (
      await create({
        ...GOOD_BODY,
        name: '按千克领用的香料',
        categoryId: c.id,
        inventoryUnit: '千克',
        decimals: 3,
        purchaseUnit: '袋',
        purchaseFactorMilli: 2500,
        issueUnit: '克',
        issueFactorMilli: 1,
      })
    ).body;
    expect(m.id).toBeTruthy();
    const put = (over: Body) => api<Material>(ctx.app, ctx.owner, 'PUT', `${M}/${m.id}`, { ...m, clientKey: randomUUID(), categoryId: c.id, ...over });
    expect((await put({ issueUnit: '袋', issueFactorMilli: 3000 })).status).toBe(422);
    expect((await put({ purchaseUnit: '千克' })).status).toBe(422);
    expect((await put({ decimals: 1, issueUnit: undefined, issueFactorMilli: undefined })).status).toBe(422);
    expect(await get(m.code)).toMatchObject({ decimals: 3, issueUnit: '克', issueFactorMilli: 1 });
    const clientKey = randomUUID();
    const edit = { clientKey, issueUnit: '袋', issueFactorMilli: 2500 };
    expect((await put(edit)).status).toBe(200);
    expect((await put(edit)).body).toMatchObject({ issueUnit: '袋', issueFactorMilli: 2500 });
  });
});

describe('按《SKU 录入》表导入', () => {
  it('必填的列少了，整份不收，写明少哪几列', async () => {
    const f = book(
      [line('少列')],
      HEAD.filter((h) => !['领用换算', '规格型号'].includes(h)),
    );
    const r = await api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, f);
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain('规格型号」「领用换算');
    // 「SKU编码」「流水号」两列都可以没有
    const bare = book(
      [line('没有编码列')],
      HEAD.filter((h) => !['SKU编码', '流水号'].includes(h)),
    );
    const code = await next();
    expect(await preview(bare)).toMatchObject({ format: 'sku', needsCodeChoice: false, ready: [{ code }] });
    expect((await apply(bare)).status).toBe(201);
    expect(await get(code)).toMatchObject({ name: '没有编码列', category: '运营器具及设备/清洁工具及容器' });
  });
  it('逐行核对：缺的、对不上的写明原因，好的那几行照导', async () => {
    const rows = [
      line('好的一行'), // 第 4 行
      line('', { 规格型号: null, 领用单位: null }), // 5
      line('大类不对', { 建档大类: '01 餐饮食材' }), // 6
      line('小类没有', { 建档小类: '0999 没有这个' }), // 7
      line('流水号乱填', { 流水号: 'A1' }), // 8：不看流水号，照建
      line('换算不对', { 采购换算: 2 }), // 9
      line('价格不对', { 参考采购价: '面议' }), // 10
      line('效期没天数', { 管理效期: '是' }), // 11
      line('不管效期', { 管理效期: '否', '保质期（天）': 30 }), // 12
      line('上下限反了', { 安全库存: 10, 库存上限: 5 }), // 13
      line('编码对不上', { SKU编码: '09070999', 流水号: 1 }), // 14：表里的编码不用，照建
      line('好的 一行'), // 15：和第 4 行名称、规格、品牌都一样
      line('好的一行', { 品牌: '另一个牌子' }), // 16：品牌不同是两样
      line('没有这一样', { SKU编码: '0907' }), // 17
      line('调整只填一半', { 调整大类: '09 运营器具及设备' }), // 18
    ];
    const p = await preview(book(rows));
    expect(p.format).toBe('sku');
    // 有问题的行不占号，表内重复行默认保留第 4 行、跳过第 15 行（不进 failed）
    const free = await Promise.all([1, 2, 3, 4, 5].map((n) => next(n)));
    expect(p.ready.map((r) => [r.row, r.code])).toEqual([4, 8, 14, 16, 17].map((row, i) => [row, free[i]]));
    expect(p.duplicateGroups).toEqual([
      expect.objectContaining({
        firstRow: 4,
        name: '好的一行',
        specification: '通用',
        brand: '',
        keepRow: 4,
        rows: [expect.objectContaining({ row: 4 }), expect.objectContaining({ row: 15 })],
      }),
    ]);
    expect(said(p.skipped, 15)).toContain('第 4 行');
    const want: [number, string[]][] = [
      [5, ['商品名称', '规格型号', '领用单位']],
      [6, ['对不上']],
      [7, ['分类字典里没有']],
      [9, ['采购换算要填 1']],
      [10, ['参考采购价']],
      [11, ['保质期天数']],
      [12, ['不用填保质期']],
      [13, ['比库存上限还大']],
      [18, ['一起填']],
    ];
    expect(p.failed.map((x) => x.row)).toEqual(want.map(([row]) => row));
    for (const [row, words] of want) for (const w of words) expect(said(p.failed, row), `第 ${row} 行`).toContain(w);
  });
  it('表内重复项：提醒后确认每组只导入一项（可切换保留行、不记为失败、不误报条码重复，首行有问题不拦后续有效行）', async () => {
    await ctx.sql`INSERT INTO suppliers (code, name) VALUES ('DUP-S1', '去重测试供应商')`;
    const quoteCols = ['供应商编码', '未税单价（元）', '价格有效期至'];
    const rows = [
      line('去重鲜虫草花', { 参考采购价: 10, 商品条码: '6901234560001' }), // 第 4 行
      line('去重小葱', { 参考采购价: 3 }), // 第 5 行
      line('去重鲜虫草花', { 参考采购价: 12.5, 商品条码: '6901234560001', 供应商编码: 'DUP-S1', '未税单价（元）': 11, 价格有效期至: '2099-12-31' }), // 第 6 行：和第 4 行同名称规格品牌，带同条码与报价
      line('去重鲜虫草花', { 参考采购价: 14 }), // 第 7 行：3 行重复
      line('去重小葱', { 参考采购价: 3.5 }), // 第 8 行：和第 5 行重复
      line('去重首行坏', { 库存单位: null }), // 第 9 行：自己缺单位
      line('去重首行坏', { 参考采购价: 6 }), // 第 10 行：前一行有问题，这一行完整有效，不应被拦
    ];
    const f = book(rows, [...HEAD, ...quoteCols]);
    const p = await preview(f);
    // 重复行不进 failed（只有第 9 行缺单位），同条码也不误报重复
    expect(p.failed.map((x) => x.row)).toEqual([9]);
    expect(p.duplicateGroups).toEqual([
      expect.objectContaining({
        firstRow: 4,
        name: '去重鲜虫草花',
        keepRow: 4,
        rows: [
          expect.objectContaining({ row: 4, refPriceCents: 1000, hasQuote: false }),
          expect.objectContaining({ row: 6, refPriceCents: 1250, hasQuote: true }),
          expect.objectContaining({ row: 7, refPriceCents: 1400, hasQuote: false }),
        ],
      }),
      expect.objectContaining({
        firstRow: 5,
        name: '去重小葱',
        keepRow: 5,
        rows: [expect.objectContaining({ row: 5, refPriceCents: 300 }), expect.objectContaining({ row: 8, refPriceCents: 350 })],
      }),
    ]);
    expect(p.ready.map((x) => x.row)).toEqual([4, 5, 10]);
    expect(p.skipped.map((x) => x.row)).toEqual([6, 7, 8]);
    // 没勾确认直接写入：拒绝（CHOICE_REQUIRED），不建任何一条
    const blocked = await apply(f);
    expect([blocked.status, blocked.body.error.code]).toEqual([422, 'CHOICE_REQUIRED']);
    expect(await named('去重鲜虫草花')).toBeNull();
    // 切换保留第 6 行（带报价、参考价 12.5 元）：预览更新，第 4、7 行跳过，报价跟着第 6 行建
    const keepRows = [
      { firstRow: 4, keepRow: 6 },
      { firstRow: 5, keepRow: 5 },
    ];
    const p2 = await preview({ ...f, keepRows });
    expect(p2.duplicateGroups[0]!.keepRow).toBe(6);
    expect(p2.ready.map((x) => x.row)).toEqual([5, 6, 10]);
    expect(p2.skipped.map((x) => x.row)).toEqual([4, 7, 8]);
    expect(p2.quotes).toMatchObject([{ row: 6, materialName: '去重鲜虫草花', priceCents: 1100 }]);
    // 指定不存在的保留行：写入报 IMPORT_STALE
    const stale = await apply(f, { dedupeRows: true, keepRows: [{ firstRow: 4, keepRow: 99 }] });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'IMPORT_STALE']);
    // 确认每组只导入一项后写入：只建 3 样（第 5、6、10 行），第 4、7、8 行记入 skipped，仅第 9 行在 failed
    const key = randomUUID();
    const r = await apply(f, { clientKey: key, dedupeRows: true, keepRows });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ createdCount: 3, quoteCount: 1 });
    expect(r.body.import.skipped.map((x) => x.row)).toEqual([4, 7, 8]);
    expect(r.body.import.failed.map((x) => x.row)).toEqual([9]);
    expect(await named('去重鲜虫草花')).toMatchObject({ refPriceCents: 1250, barcode: '6901234560001' });
    expect(await named('去重小葱')).toMatchObject({ refPriceCents: 300 });
    expect(await named('去重首行坏')).toMatchObject({ refPriceCents: 600 });
    // 同一个操作编号原样重提拿回原结果；改选不同保留行重提同一编号报 409
    const replay = await apply(f, { clientKey: key, dedupeRows: true, keepRows });
    expect([replay.status, replay.body.replayed, replay.body.import.id]).toEqual([200, true, r.body.import.id]);
    const mismatch = await apply(f, { clientKey: key, dedupeRows: true, keepRows: [{ firstRow: 4, keepRow: 4 }] });
    expect(mismatch.status).toBe(409);
  });
  it('价格记到分并提醒；没有单独一栏的记进备注；管法、启用状态、调整小类、供应商照表', async () => {
    await ctx.sql`INSERT INTO suppliers (code, name) VALUES ('SKU-S1', '示例供应商')`;
    const f = book([
      line('示例推车', { 参考采购价: 90.3333333333, 品牌: '示例牌', 管理类型: '设备设施', 启用状态: '启用', 默认供应商: '示例供应商', 常用部门: '后厨', 最小采购量: 2, 备注: '带刹车' }), // 4
      line('示例小方巾', { 建档大类: '04 客用消耗品', 建档小类: '0406', 管理类型: '耐用工具', 启用状态: '待确认', 默认供应商: '没这家' }), // 5
      line('示例挪类', { 调整大类: '04 客用消耗品', 调整小类: '0406 一次性浴用及穿戴品', 启用状态: '停用', 参考采购价: 0.001 }), // 6
      line('示例浮点', { 参考采购价: 9.350000000000001 }), // 7
      line('示例香料', { 库存单位: '千克', 采购单位: '袋', 采购换算: 2.5, 领用单位: '克', 领用换算: 0.001 }), // 8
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
    const cart = (await named('示例推车'))!;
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
    expect(await named('示例小方巾')).toMatchObject({ code: expect.stringMatching(/^0406/), manageMode: 'durable', active: false, defaultSupplierId: null });
    // 填了调整小类的：归到调整后的小类，编号也用它的
    expect(await named('示例挪类')).toMatchObject({ code: expect.stringMatching(/^0406/), category: '客用消耗品/一次性浴用及穿戴品', active: false, refPriceCents: null });
    expect(await named('示例浮点')).toMatchObject({ refPriceCents: 935 });
    expect(await named('示例香料')).toMatchObject({ decimals: 3, purchaseFactorMilli: 2500, issueUnit: '克', issueFactorMilli: 1 });
  });
  it('公式坏了（#REF!、#N/A）：写明是哪一列、不重复报别的；名称坏了的不建成「#REF!」；品牌这类当没填照导', async () => {
    const rows = [
      line('示例坏价格', { 参考采购价: '#REF!', 规格型号: null }), // 第 4 行：别的问题照旧一起说
      line('#REF!'), // 5
      line('#REF!'), // 6：和上一行都是「#REF!」，不算同一样
      line('示例坏换算', { 采购换算: '#DIV/0!', 建档小类: ' #n/a ' }), // 7
      line('示例坏品牌', { 品牌: '#N/A', 默认供应商: '#N/A', 常用部门: '#REF!', 参考采购价: 5 }), // 8
      line('示例没坏', { SKU编码: '#REF!', 流水号: '#N/A', 备注: '尺寸写在 #REF! 旁边' }), // 9：整格才算；编码、流水号系统不看，坏了不管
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
    expect(await named('示例坏品牌')).toMatchObject({ brand: '', note: '', defaultSupplierId: null, refPriceCents: 500 });
    expect(await named('示例没坏')).toMatchObject({ note: '尺寸写在 #REF! 旁边' });
    expect(await ctx.sql`SELECT 1 FROM materials WHERE name LIKE '#%'`).toHaveLength(0);
    // 已经建好的那几行再导是跳过，坏了的格子不再提
    const again = await preview(book([line('示例坏品牌', { SKU编码: (await named('示例坏品牌'))!.code, 参考采购价: '#REF!' })]));
    expect(again).toMatchObject({ failed: [], formulaErrors: [], skipped: [{ row: 4 }] });
  });
  it('表里写的编码只用来认已有的：名称规格也一样的跳过；给了别的东西的照建、另外编号', async () => {
    expect((await apply(book([line('先来的'), line('先来的二')]))).status).toBe(201);
    const [a, b] = [(await named('先来的'))!, (await named('先来的二'))!];
    await old('X-301', '换过编码的', { former_codes: ['09070303'] });
    const p = await preview(
      book([
        line('先来的', { SKU编码: a.code }), // 4：就是它
        line('后到的', { SKU编码: b.code }), // 5：编码是别的东西的
        line('先来的', { SKU编码: a.code, 规格型号: '加长' }), // 6：规格不一样，不算它；「通用」就是没写规格，照旧问
        line('后到的二', { SKU编码: '09070303' }), // 7：别的物品换掉的旧编码
      ]),
    );
    expect(p.failed).toEqual([]);
    expect(p.skipped.map((x) => [x.row, x.code])).toEqual([[4, a.code]]);
    expect(p.ready.map((x) => [x.row, x.code])).toEqual([
      [5, await next(1)],
      [7, await next(2)],
    ]);
    expect(p.sameNames).toMatchObject([{ row: 6, code: '', matches: [{ code: a.code }] }]);
    for (const [row, owner] of [
      [5, '先来的二'],
      [7, '换过编码的'],
    ] as const)
      expect(said(p.warnings, row)).toContain(`是「${owner}`);
  });
  it('改好的表再导一次：没写编码的按名称规格认出来问，选「同一样」不另建、不占号', async () => {
    expect((await apply(book([line('再导一样'), line('再导缺项', { 规格型号: null })]))).body.import).toMatchObject({ createdCount: 1, numberedCount: 1 });
    const had = (await named('再导一样'))!;
    const f = book([line('再导一样'), line('再导缺项')]);
    const p = await preview(f);
    const fresh = await next();
    expect(p.sameNames).toMatchObject([{ row: 4, code: '', matches: [{ code: had.code }] }]);
    expect(p.ready).toMatchObject([{ row: 5, code: fresh }]);
    const r = await apply(f, { sameNames: [{ row: 4, same: had.code, seen: [had.code] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ createdCount: 1, updatedCount: 0, skipped: [{ row: 4, name: '再导一样' }], numbered: [{ row: 5, code: fresh, name: '再导缺项' }] });
    expect((await named('再导一样'))!.code).toBe(had.code);
  });
  it('已有的旧编码那一样：选「同一样」就换成系统编的新编码、按表补齐，不另建；八位新编码的不改', async () => {
    const id = await old('0410009001', '旧编码水桶');
    await ctx.sql`UPDATE materials SET stock_milli = 0, brand = '' WHERE id = ${id}`;
    // 编码照表里的流水号拼出来的（和它的旧编码对不上）：照名称规格问
    const f = book([line('旧编码水桶', { SKU编码: '09070990', 规格型号: '20 L', 参考采购价: 12, 品牌: '示例牌' }), line('好拖把')]);
    const p = await preview(f);
    expect(p.sameNames).toMatchObject([{ row: 4, matches: [{ code: '0410009001' }] }]);
    expect(p.ready.map((r) => r.row)).toEqual([5]);
    // 没选完不能写
    const early = await apply(f);
    expect([early.status, early.body.error.code]).toEqual([422, 'CHOICE_REQUIRED']);
    const sameNames = [{ row: 4, same: '0410009001', seen: ['0410009001'] }];
    const [first, second] = [await next(1), await next(2)];
    const p2 = await preview({ ...f, sameNames });
    expect(p2.updates).toMatchObject([{ row: 4, code: first, from: '0410009001' }]);
    expect(p2.ready).toMatchObject([{ row: 5, code: second }]);
    const r = await apply(f, { sameNames });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import.numbered.map((x) => x.code)).toEqual([first, second]);
    expect(await get(first)).toMatchObject({
      id,
      formerCodes: ['0410009001'],
      specification: '20 L',
      refPriceCents: 1200,
      brand: '示例牌',
      category: '运营器具及设备/清洁工具及容器',
      issueUnit: '把',
    });
    // 已经是八位新编码的：选同一样只是不新建
    const p3 = await preview({ ...book([line('好拖把', { 参考采购价: 5 })]), sameNames: [{ row: 4, same: second, seen: [second] }] });
    expect(p3.updates).toEqual([]);
    expect(p3.skipped.map((x) => x.row)).toEqual([4]);
    // 两边品牌都写了、又不一样的，不问
    expect((await preview(book([line('旧编码水桶', { 规格型号: '20 L', 品牌: '别的牌子' })]))).ready.map((x) => x.row)).toEqual([4]);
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
      line('有流水的水桶', { 库存单位: '只', 采购单位: '箱', 采购换算: 12, 领用单位: '只', 参考采购价: 99, 安全库存: 5 }),
      line('有流水的公斤货', { 库存单位: '千克', 采购单位: '袋', 采购换算: 25, 领用单位: '千克' }),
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
    expect(await named('有流水的水桶')).toMatchObject({
      id: a.id,
      code: expect.stringMatching(/^0907\d{4}$/),
      inventoryUnit: '个',
      purchaseUnit: '个',
      purchaseFactorMilli: 1000,
      issueUnit: '',
      refPriceCents: 700,
      lowStockMilli: null,
      stockMilli: 3000,
    });
    expect(await named('有流水的公斤货')).toMatchObject({ id: b.id, inventoryUnit: '公斤', purchaseUnit: '袋', purchaseFactorMilli: 25_000, issueUnit: '公斤', stockMilli: 3000 });
  });
});

describe('系统接着编号（ES79）', () => {
  it('几个小类各接各的号，停用的、换掉的旧编码都算用过；带报价的，报价编码跟着新编码', async () => {
    await ctx.sql`INSERT INTO suppliers (code, name) VALUES ('NO-S1', '编号供应商')`;
    await old('08020007', '停用的耗材', { active: false });
    await old('X-802', '换过的耗材', { former_codes: ['08020009'] });
    const quote = { 供应商编码: 'NO-S1', '未税单价（元）': 3, 价格有效期至: '2099-12-31' };
    const at = { 建档大类: '08 工程物资', 建档小类: '0802 水质检测耗材' };
    const f = book(
      [line('接号耗材一', { ...at, ...quote }), line('接号拖把', { ...quote }), line('接号耗材坏', { ...at, 库存单位: null }), line('接号耗材二', { ...at, ...quote })],
      [...HEAD, ...Object.keys(quote)],
    );
    const mop = await next();
    const want = ['08020010', mop, '08020011'];
    const p = await preview(f);
    expect(p.ready.map((x) => x.code)).toEqual(want);
    expect(p.quotes.map((x) => x.skuCode)).toEqual(want.map((c) => `${c}-NO-S1`));
    const r = await apply(f);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ createdCount: 3, quoteCount: 3, numberedCount: 3 });
    const skus = await ctx.sql<{ skuCode: string; name: string }[]>`
      SELECT k.sku_code, m.name FROM mall_skus k JOIN materials m ON m.id = k.material_id JOIN suppliers s ON s.id = k.supplier_id WHERE s.code = 'NO-S1' ORDER BY k.id`;
    expect(skus.map((x) => [x.name, x.skuCode])).toEqual([
      ['接号耗材一', '08020010-NO-S1'],
      ['接号拖把', `${mop}-NO-S1`],
      ['接号耗材二', '08020011-NO-S1'],
    ]);
  });
  it('没收到结果原样重提：拿回原来那次，不再编一遍号；同一个编号换了内容拒绝', async () => {
    const f = { ...book([line('重提一样')]), clientKey: randomUUID() };
    const first = await apply(f, { clientKey: f.clientKey });
    expect(first.status).toBe(201);
    expect((await create({ ...GOOD_BODY, name: '中间建的', categoryId: (await cat('0907')).id })).status).toBe(201);
    const again = await apply(f, { clientKey: f.clientKey });
    expect(again.body).toMatchObject({ replayed: true, import: { id: first.body.import.id, numbered: first.body.import.numbered } });
    expect((await apply(book([line('换了内容')]), { clientKey: f.clientKey })).status).toBe(409);
    expect(await named('换了内容')).toBeNull();
  });
  it('两份表和手工新建同时在一个小类里建：各拿各的号，一样不少', async () => {
    const c = await cat('0907');
    const from = Number((await next()).slice(4));
    // 先占住这个小类，三笔都排到锁上再一起放
    const release = await holdLock(ctx.sql, (tx) => tx`SELECT id FROM material_categories WHERE id = ${c.id} FOR UPDATE`);
    const jobs = [apply(book([line('同时甲一'), line('同时甲二')])), apply(book([line('同时乙一'), line('同时乙二')])), create({ ...GOOD_BODY, name: '同时手工', categoryId: c.id })];
    await waitForLockWaiters(ctx.sql, 3);
    await release();
    for (const r of await Promise.all(jobs)) expect(r.status, JSON.stringify(r.body)).toBe(201);
    const rows = await ctx.sql<{ code: string }[]>`SELECT code FROM materials WHERE name LIKE '同时%' ORDER BY code`;
    expect(rows.map((r) => Number(r.code.slice(4)))).toEqual([0, 1, 2, 3, 4].map((i) => from + i));
  });
  it('排好的号刚被手工改编码用掉（那条路不锁小类）：整份换下一个号再写，不少建、不当成已有的跳过', async () => {
    const [taken, after] = [await next(1), await next(2)];
    const id = await old('Y-1', '抢号的');
    const other = await ctx.sql.reserve();
    await other`BEGIN`;
    await other`UPDATE materials SET code = ${taken} WHERE id = ${id}`;
    const job = apply(book([line('被抢了号')]));
    await waitForLockWaiters(ctx.sql, 1);
    await other`COMMIT`;
    other.release();
    const r = await job;
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ createdCount: 1, skipped: [], failed: [], numbered: [{ code: after }] });
    expect((await named('被抢了号'))!.code).toBe(after);
    expect(await ctx.sql`SELECT 1 FROM erp_imports WHERE id = ${r.body.import.id}`).toHaveLength(1);
  });
  it('号编到头了：写明是哪个小类，一样都不建', async () => {
    // 现用和曾用的号都不能重发。保留第 9998 号这一处空档，不为占号单独建、删近万条物料。
    const former = Array.from({ length: 9997 }, (_, i) => '0801' + String(i + 1).padStart(4, '0'));
    const id = await old('08019999', '占到头的', { former_codes: former });
    const at = { 建档大类: '08 工程物资', 建档小类: '0801' };
    expect((await preview(book([line('最后一个空号', at)]))).ready).toMatchObject([{ code: '08019998' }]);
    const full = await api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, book([line('最后一个空号', at), line('放不下了', at)]));
    expect([full.status, full.body.error.code]).toEqual([422, 'CATEGORY_CODES_FULL']);
    expect(full.body.error.message).toContain('0801');
    expect(await named('最后一个空号')).toBeNull();
    expect(await named('放不下了')).toBeNull();
    await ctx.sql`DELETE FROM materials WHERE id = ${id}`;
  });
});

describe('模板', () => {
  it('表头带全必填的列、没有流水号，空着不能导；「录入示例」那几行照抄能导，编码由系统编', async () => {
    const t = await ctx.app.inject({ method: 'GET', url: `${URL}/template`, headers: { cookie: ctx.owner } });
    expect(t.statusCode).toBe(200);
    const sheets = readXlsx(t.rawPayload).sheets;
    /** 空着的格子不在里面：按列号补成 null */
    const rowOf = (name: string, r: number) => {
      const cells = sheets.find((x) => x.name === name)!.rows.get(r)!;
      const first = Math.min(
        ...sheets
          .find((x) => x.name === name)!
          .rows.get(1)!
          .keys(),
      );
      return Array.from({ length: Math.max(...cells.keys()) - first + 1 }, (_, i) => (cells.get(first + i)?.value ?? null) as Cell);
    };
    const head = rowOf('SKU录入', 3).map(String);
    for (const h of SKU_SHEET_REQUIRED) expect(head).toContain(h);
    expect(head).not.toContain('流水号');
    const empty = await api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, { fileName: '空.xlsx', mode: 'append', xlsxBase64: t.rawPayload.toString('base64') });
    expect(JSON.stringify(empty.body)).toContain('只有表头');
    const samples = [2, 3, 4].map((r) => Object.fromEntries(rowOf('录入示例', 1).map((h, i) => [String(h), rowOf('录入示例', r)[i] ?? null])));
    expect(await preview(book(samples, head))).toMatchObject({ format: 'sku', failed: [], ready: [{ code: await next(1, '0201') }, { code: await next(1, '0102') }, { code: await next(1, '0401') }] });
    expect(rowOf('小类', 2)).toEqual([expect.stringMatching(/^\d{4} /), expect.stringMatching(/^\d{2} /)]);
  });
});

describe('全部覆盖', () => {
  it('表里写的编码是别的物品的：那一样不停用（可能是改了名称的它），这一行有没有填错都一样', async () => {
    const [a, b] = [(await named('先来的'))!, (await named('先来的二'))!];
    const f = { ...book([line('改了名的甲', { SKU编码: a.code }), line('改了名的乙', { SKU编码: b.code, 库存单位: null }), line('再导一样', { SKU编码: b.code, 采购单位: null })]), mode: 'replace' };
    const p = await preview(f);
    expect(p.updates).toEqual([]);
    expect(p.ready).toMatchObject([{ row: 4, code: await next(), name: '改了名的甲' }]);
    expect(said(p.warnings, 4)).toContain(`表里写的编码 ${a.code} 是「先来的`);
    expect(said(p.failed, 5)).toContain(`原物料 ${b.code}「先来的二」保留不动`);
    // 名称是一样、编码是另一样的，又没填全：两样都留着
    const c = (await named('再导一样'))!;
    expect(said(p.failed, 6)).toContain(`${b.code}「先来的二」、${c.code}「再导一样」保留不动`);
    const off = p.deactivate.map((x) => x.code);
    expect(off.length).toBeGreaterThan(0);
    expect(off).not.toContain(a.code);
    expect(off).not.toContain(b.code);
    expect(off).not.toContain(c.code);
  });
  it('表里写了编码的按编码更新，没写的问过再更新、编码不变；新的接着编号', async () => {
    const [a, b] = [(await named('先来的'))!, (await named('先来的二'))!];
    const f = { ...book([line('先来的', { SKU编码: a.code, 品牌: '新牌子' }), line('先来的二', { 品牌: '二牌子' }), line('覆盖新来的'), line('再导一样', { 库存单位: null })]), mode: 'replace' };
    const kept = (await named('再导一样'))!;
    const sameNames = [{ row: 5, same: b.code, seen: [b.code] }];
    const fresh = await next();
    const p = await preview({ ...f, sameNames });
    expect(p.updates.map((x) => [x.row, x.code, x.from])).toEqual([
      [4, a.code, null],
      [5, b.code, null],
    ]);
    expect(p.ready).toMatchObject([{ row: 6, code: fresh }]);
    // 没写编码的那一行有问题：原来那样按名称认得出，不当成「表里没有」停用
    expect(said(p.failed, 7)).toContain(`原物料 ${kept.code}「再导一样」保留不动`);
    expect(p.deactivate.some((x) => x.code === kept.code)).toBe(false);
    const r = await apply(f, { sameNames, confirmReplace: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import).toMatchObject({ createdCount: 1, updatedCount: 2, renamedCount: 0, numbered: [{ row: 6, code: fresh }] });
    expect(await get(a.code)).toMatchObject({ id: a.id, brand: '新牌子', active: true });
    expect(await get(b.code)).toMatchObject({ id: b.id, brand: '二牌子', active: true });
  });

  it('导错了退回（ES85）：换的编码还原，新建的停用、号还占着；改好表再导认得出，不另建、不撞号', async () => {
    const bucket = await old('0410009901', '退回旧桶');
    const f = { ...book([line('退回旧桶', { 规格型号: '20 L' }), line('退回新来的')]), mode: 'replace' };
    const [first, second] = [await next(1), await next(2)];
    const r = await apply(f, { sameNames: [{ row: 4, same: '0410009901', seen: ['0410009901'] }], confirmReplace: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.import.numbered.map((x: { row: number; code: string }) => [x.row, x.code]).sort()).toEqual([
      [4, expect.any(String)],
      [5, expect.any(String)],
    ]);
    const [b, n] = [(await named('退回旧桶'))!, (await named('退回新来的'))!];
    expect([b.code, n.code].sort()).toEqual([first, second]);
    const revert = `${URL}/${r.body.import.id}/revert`;
    const look = await api(ctx.app, ctx.owner, 'GET', revert);
    expect(look.body.restore).toMatchObject([{ code: b.code, toCode: '0410009901' }]);
    expect(look.body.deactivate).toEqual([{ code: n.code, name: '退回新来的' }]);
    const back = await api(ctx.app, ctx.owner, 'POST', revert, { clientKey: randomUUID(), digest: look.body.digest });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    expect(await named('退回旧桶')).toMatchObject({ id: bucket, code: '0410009901', specification: '', active: true });
    expect(await named('退回新来的')).toMatchObject({ id: n.id, code: n.code, active: false });

    // 改好表再导：两样都按名称认出来问；旧桶重新发号，不和停用的那一样撞；停用的那一样重新启用、编码不变
    const again = { ...book([line('退回旧桶', { 规格型号: '18 L' }), line('退回新来的'), line('退回以后才有的')]), mode: 'replace' };
    expect((await preview(again)).sameNames.map((x) => [x.row, ...x.matches.map((m) => m.code)])).toEqual([
      [4, '0410009901'],
      [5, n.code],
    ]);
    const sameNames = [
      { row: 4, same: '0410009901', seen: ['0410009901'] },
      { row: 5, same: n.code, seen: [n.code] },
    ];
    const r2 = await apply(again, { sameNames, confirmReplace: true });
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(r2.body.import).toMatchObject({ createdCount: 1, updatedCount: 2, renamedCount: 1 });
    expect(await named('退回新来的')).toMatchObject({ id: n.id, code: n.code, active: true });
    const [b2, late] = [(await named('退回旧桶'))!, (await named('退回以后才有的'))!];
    expect(b2.id).toBe(bucket);
    expect(new Set([b2.code, late.code, n.code]).size).toBe(3);
    for (const x of [b2, late]) expect(x.code).toMatch(/^0907\d{4}$/);
  });
});

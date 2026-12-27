// SKU 导出、按表更新、表里带的商品图（店主 2026-12-27「三样都做」，docs/ERP_V11.md 第 4.7 节）。
// 拦的是：导出来的表原样导回去被说成改了一堆、或者被必填规则挡住；空着的格子把原来的资料清掉；表里没有的物料被停用；
// 两种导出混成一份；带图的表图没跟着进去也不说；同一张图加两遍、超过 6 张；看不到单价的人从导出或预览里看到价钱。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MaterialImportPreview, MaterialImportResult, MaterialImportRevertPreview } from '../src/shared/inventory';
import type { MaterialCategoryList } from '../src/shared/material-categories';
import { MATERIAL_EXPORTS, SKU_SHEET_IMAGES, SKU_SHEET_REQUIRED, type MaterialExportKind } from '../src/shared/material-rules';
import { materialExport } from '../src/server/modules/inventory/material-export';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { api, ok, setup, type TestContext } from './helpers';
import { png, wpsSheet, type WpsCell } from './wps-sheet';

let ctx: TestContext;
type Body = Record<string, unknown>;
const URL = '/api/inventory/material-imports';
const HEAD_ROW = 3;

/** 导出来的表：表头和每一行（从第 4 行起），值都是文字 */
interface Sheet {
  head: string[];
  rows: Record<string, string>[];
}
const parse = (file: Buffer): Sheet => {
  const cells = readXlsx(file).sheets[0]!.rows;
  const text = (r: number, c: number) => String(cells.get(r)?.get(c)?.value ?? '');
  const head = Array.from({ length: Math.max(...cells.get(HEAD_ROW)!.keys()) + 1 }, (_, c) => text(HEAD_ROW, c));
  const last = Math.max(...cells.keys());
  return { head, rows: Array.from({ length: last - HEAD_ROW }, (_, i) => Object.fromEntries(head.map((h, c) => [h, text(HEAD_ROW + 1 + i, c)]))) };
};
const exported = async (kind: MaterialExportKind): Promise<Sheet> => {
  const res = await ctx.app.inject({ method: 'GET', url: MATERIAL_EXPORTS[kind].path, headers: { cookie: ctx.owner } });
  expect(res.statusCode).toBe(200);
  expect(decodeURIComponent(String(res.headers['content-disposition']))).toMatch(new RegExp(`${MATERIAL_EXPORTS[kind].file}_\\d{4}-\\d{2}-\\d{2}\\.xlsx`));
  return parse(res.rawPayload);
};
const book = (s: { head: string[]; rows: Record<string, WpsCell>[] }, images: Record<string, Buffer> = {}, floating: number[] = []) => ({
  fileName: 'SKU物料信息.xlsx',
  xlsxBase64: wpsSheet([['SKU 物料信息'], ['说明'], s.head, ...s.rows.map((r) => s.head.map((h) => r[h]))], images, floating).toString('base64'),
});
const preview = (f: Body, mode: string) => ok<MaterialImportPreview>(api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, { ...f, mode }));
const send = (f: Body, mode: string, over: Body = {}) => api(ctx.app, ctx.owner, 'POST', URL, { ...f, mode, clientKey: randomUUID(), ...over });
const apply = async (f: Body, mode: string, over: Body = {}) => (await ok<{ import: MaterialImportResult }>(send(f, mode, over), 201)).import;
/** 浏览器那一步：把预览说的那几张传上去，换回「路径 → 编号」 */
const uploads = async (p: MaterialImportPreview, images: Record<string, Buffer>) => {
  const list = Object.values(images);
  const out: { path: string; imageId: number }[] = [];
  for (const path of new Set(p.pictures.flatMap((x) => x.paths))) {
    const n = Number(/image(\d+)\.png$/.exec(path)![1]);
    const img = await ok<{ id: number }>(api(ctx.app, ctx.owner, 'POST', '/api/erp/images', { mime: 'image/png', data: list[n - 1]!.toString('base64') }), 201);
    out.push({ path, imageId: img.id });
  }
  return out;
};
const said = (list: { row: number; message: string }[], row: number) =>
  list
    .filter((x) => x.row === row)
    .map((x) => x.message)
    .join('；');
const material = async (code: string) => (await ctx.sql`SELECT * FROM materials WHERE code = ${code}`)[0]!;
const photos = async (code: string) =>
  (await ctx.sql<{ imageId: number }[]>`SELECT mi.image_id FROM material_images mi JOIN materials m ON m.id = mi.material_id WHERE m.code = ${code} ORDER BY mi.sort_no`).map((r) => Number(r.imageId));

const GOOD: Record<string, WpsCell> = {
  规格型号: '通用',
  建档大类: '09 运营器具及设备',
  建档小类: '0907 清洁工具及容器',
  库存单位: '把',
  采购单位: '把',
  采购换算: 1,
  领用单位: '把',
  领用换算: 1,
};
const NEW_HEAD = ['SKU编码', ...SKU_SHEET_REQUIRED, '参考采购价', ...SKU_SHEET_IMAGES];

beforeAll(async () => {
  ctx = await setup();
  const cats = (await ok<MaterialCategoryList>(api(ctx.app, ctx.owner, 'GET', '/api/inventory/material-categories'))).rows;
  const cat = (code: string) => cats.find((c) => c.code === code)!.id;
  const [s1] = await ctx.sql<{ id: number }[]>`INSERT INTO suppliers (code, name) VALUES ('EXP-A', '同名供应商') RETURNING id`;
  await ctx.sql`INSERT INTO suppliers (code, name) VALUES ('EXP-B', '同名供应商')`;
  const base = { category: '', inventory_unit: '个', purchase_unit: '个', purchase_factor_milli: 1000 };
  // 各种以前留下来的样子：旧 10 位编码没归类没领用单位的、归了类没换码的、换过小类的、管法单独定的、按斤称的、供应商重名的、管效期没填天数的
  for (const m of [
    { code: '0101000001', name: '旧货没归类', category: '老分类/杂项', specification: '', ref_price_cents: 3650 },
    { code: '0907000002', name: '旧货归了类', category_id: cat('0907'), specification: '大号' },
    { code: '0907000003', name: '旧货要换类', category_id: cat('0907'), specification: '小号' },
    { code: '09070011', name: '换过小类的', category_id: cat('0403'), specification: '通用', issue_unit: '个', ref_price_cents: 1200 },
    { code: '09070012', name: '管法单独定的', category_id: cat('0907'), specification: '通用', issue_unit: '个', manage_mode: 'durable', brand: '示例牌', location: 'A-01', barcode: '6900000000011' },
    {
      code: '04030021',
      name: '洗手液',
      category_id: cat('0403'),
      specification: '5 L/桶',
      inventory_unit: '毫升',
      purchase_unit: '桶',
      purchase_factor_milli: 5_000_000,
      issue_unit: '升',
      issue_factor_milli: 1_000_000,
      low_stock_milli: 2_500,
      decimals: 2,
      default_supplier_id: s1!.id,
    },
    { code: '04030022', name: '管效期没填天数', category_id: cat('0403'), specification: '通用', issue_unit: '个', expiry_tracked: true, note: '第一行\n第二行' },
    { code: '09070013', name: '停用的', category_id: cat('0907'), active: false },
    { code: '09070014', name: '候选的', category_id: cat('0907'), tracked: false },
  ])
    await ctx.sql`INSERT INTO materials ${ctx.sql({ ...base, ...m } as never)}`;
}, 120_000);
afterAll(async () => ctx?.close());

describe('导出，改完按表更新导回来', () => {
  it('在用的都在，停用、候选的不导；原样导回去：没有要改的、没有有问题的、也不提醒', async () => {
    const s = await exported('all');
    const codes = s.rows.map((r) => r['SKU编码']);
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM materials WHERE active AND tracked`;
    expect(codes).toHaveLength(n!.n);
    expect(codes).not.toContain('09070013');
    expect(codes).not.toContain('09070014');
    const row = (code: string) => s.rows.find((r) => r['SKU编码'] === code)!;
    expect(row('0101000001')).toMatchObject({ 建档小类: '', 领用单位: '', 管理类型: '', 参考采购价: '36.5' });
    expect(row('0907000002')).toMatchObject({ 建档小类: '0907 清洁工具及容器' });
    // 编码由系统编（ES79）：导出来的表也没有流水号
    expect(s.head).not.toContain('流水号');
    // 换过小类、编码还没跟着换的：写现在的小类，原样导回去不换编码
    expect(row('09070011')).toMatchObject({ 建档小类: expect.stringMatching(/^0403 /) });
    expect(s.head).not.toContain('调整小类');
    expect(row('09070012')).toMatchObject({ 管理类型: '耐用工具', 品牌: '示例牌', 库位: 'A-01', 商品条码: '6900000000011', 现有几张: '0' });
    expect(row('04030021')).toMatchObject({ 采购换算: '5000', 领用换算: '1000', 安全库存: '2.5', 默认供应商: 'EXP-A' });
    const p = await preview(book(s), 'update');
    expect(p.failed).toEqual([]);
    expect(p.updates).toEqual([]);
    expect(p.warnings).toEqual([]);
    expect(p).toMatchObject({ unchanged: n!.n, ready: [], skipped: [], deactivate: [], sameNames: [], pictures: [] });
    const none = await send(book(s), 'update');
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('IMPORT_NOTHING');
  });

  it('只改改过的那几项，空着的格子不改；没有的新建，表里没有的不动；同一份多确认一次可以再写', async () => {
    const s = await exported('all');
    const pick = (code: string, over: Record<string, WpsCell>) => ({ ...s.rows.find((r) => r['SKU编码'] === code)!, ...over });
    const before = await material('04030021');
    const f = book({
      head: s.head,
      rows: [
        pick('09070012', { 参考采购价: 38, 规格型号: '加厚', 品牌: '', 商品条码: '', 库位: '' }),
        pick('09070011', { 建档大类: '09 运营器具及设备', 建档小类: '0907 清洁工具及容器' }),
        pick('0101000001', { 商品名称: '' }),
        pick('0907000003', { 建档大类: '04 清洁用品', 建档小类: '0403 随便写的' }),
        { ...GOOD, 商品名称: '表里新加的拖把', SKU编码: '09070031' },
        { 商品名称: '缺必填的', 建档大类: GOOD['建档大类'], 建档小类: GOOD['建档小类'] },
      ],
    });
    const p = await preview(f, 'update');
    expect(p.updates.find((u) => u.code === '09070012')!.changes).toEqual(['规格 通用 → 加厚', '参考价 空着 → ¥38.00']);
    // 换到的小类就是编码那个小类：编码不用换
    expect(p.updates.find((u) => u.code === '09070011')!.changes).toEqual([expect.stringMatching(/^小类 0403 .* → 0907 /)]);
    // 旧编码的换了小类：编码跟着换
    const recoded = p.updates.find((u) => u.from === '0907000003')!;
    expect(recoded.code).toMatch(/^0403\d{4}$/);
    expect(recoded.changes).toEqual([`编码 0907000003 → ${recoded.code}`, expect.stringMatching(/^小类 0907 .* → 0403 /)]);
    for (const row of [5, 7]) expect(said(p.warnings, row)).toContain('管理类型跟着变成');
    // 系统里没有的编码不照用：接着这个小类用过的号编
    expect(p.ready.map((r) => r.code)).toEqual(['09070015']);
    expect(p.deactivate).toEqual([]);
    expect(said(p.failed, 6)).toContain('商品名称');
    expect(said(p.failed, 9)).toContain('库存单位');
    const r = await apply(f, 'update');
    expect(r).toMatchObject({ mode: 'update', createdCount: 1, deactivatedCount: 0 });
    expect(await material('09070012')).toMatchObject({ specification: '加厚', refPriceCents: 3800, brand: '示例牌', location: 'A-01', barcode: '6900000000011', manageMode: 'durable' });
    expect(await material('04030021')).toEqual(before);
    expect(await material('0101000001')).toMatchObject({ name: '旧货没归类', active: true });
    // 再写同一份：先说写过，确认了可以再写
    const again = await preview(f, 'update');
    expect(again.duplicateOf).toMatchObject({ id: r.id, mode: 'update' });
    expect((await send(f, 'update')).body).toMatchObject({ replayed: true, import: { id: r.id } });
    await ctx.sql`UPDATE materials SET specification = '又改过' WHERE code = '09070012'`;
    // 换了小类、管理类型还写着原来的那两行：上面第一次照新小类走并提醒，再导一次才算单独定
    expect((await preview(f, 'update')).updates.map((u) => [u.row, ...u.changes!])).toEqual([
      [4, '规格 又改过 → 加厚'],
      [5, '管法 照小类 → 消耗'],
      [7, '管法 照小类 → 耐用'],
    ]);
    // 上次新建的那一行没有系统里的编码：按名称规格认出来问，选「同一样」不另建
    expect((await send(f, 'update', { repeatOf: r.id })).body.error.code).toBe('CHOICE_REQUIRED');
    const sameNames = [{ row: 8, same: '09070015', seen: ['09070015'] }];
    expect(await apply(f, 'update', { repeatOf: r.id, sameNames })).toMatchObject({ repeatNo: 1, createdCount: 0, updatedCount: 3 });
    expect(await material('09070012')).toMatchObject({ specification: '加厚' });
  });

  it('表里换了小类：编码跟着换成新小类的，旧编码认得出；拿换之前导出的表再导，按旧编码对上、换回去拿回原号', async () => {
    const s = await exported('all');
    const was = s.rows.find((r) => r['SKU编码'] === '09070012')!;
    // 以前导出的表带「调整」两格，照样认
    const old = { head: [...s.head, '调整大类', '调整小类'], rows: [{ ...was, 调整大类: '04 易耗品', 调整小类: '0403' }] };
    const plain = { head: s.head, rows: [{ ...was, 建档大类: '04 易耗品', 建档小类: '0403' }] };
    const [p, q] = [await preview(book(old), 'update'), await preview(book(plain), 'update')];
    expect(p.failed).toEqual([]);
    const code = p.updates[0]!.code;
    expect(code).toMatch(/^0403\d{4}$/);
    expect(p.updates).toMatchObject([{ from: '09070012', changes: [`编码 09070012 → ${code}`, expect.stringMatching(/^小类 0907 .* → 0403 /)] }]);
    expect(q.updates.map((u) => [u.from, u.code])).toEqual([['09070012', code]]);
    const { id } = await material('09070012');
    expect(await apply(book(plain), 'update')).toMatchObject({ updatedCount: 1, renamedCount: 1, numbered: [{ row: 4, code }] });
    expect(await material(code)).toMatchObject({ id, formerCodes: ['09070012'] });
    // 换之前导出的那份：小类写的还是 0907
    const back = await preview(book({ head: s.head, rows: [was] }), 'update');
    expect(back.updates).toMatchObject([{ code: '09070012', from: code }]);
    // 全部覆盖也一样换
    const all = await preview(book({ head: s.head, rows: [was] }), 'replace');
    expect(all.updates).toMatchObject([{ code: '09070012', from: code }]);
    expect(await apply(book({ head: s.head, rows: [was] }), 'update')).toMatchObject({ renamedCount: 1 });
    expect(await material('09070012')).toMatchObject({ id, formerCodes: [code] });
  });

  it('改了名称：按表更新照编码认，改的是原来那样；误选「追加」不另建一样，说该选「按表更新」', async () => {
    const s = await exported('all');
    const pick = (code: string, over: Record<string, WpsCell>) => ({ ...s.rows.find((r) => r['SKU编码'] === code)!, ...over });
    // 八位的、十位旧编码的都照编码认，编码不变；同一个编码写了两行的不猜
    const f = book({ head: s.head, rows: [pick('09070012', { 商品名称: '改过名的' }), pick('0907000002', { 商品名称: '旧编码改名' }), pick('0907000002', { 商品名称: '又写一行' })] });
    const p = await preview(f, 'update');
    expect(p.updates.map((u) => [u.row, u.code, u.from, ...u.changes!])).toEqual([
      [4, '09070012', null, '名称 管法单独定的 → 改过名的'],
      [5, '0907000002', null, '名称 旧货归了类 → 旧编码改名'],
    ]);
    expect(p).toMatchObject({ ready: [], sameNames: [] });
    expect(said(p.failed, 6)).toContain('与第 5 行重复');
    const edited = [pick('09070012', { 商品名称: '改过名的', 商品条码: '' })];
    const wrong = await preview(book({ head: s.head, rows: edited }), 'append');
    expect(wrong).toMatchObject({ ready: [], sameNames: [] });
    expect(said(wrong.skipped, 4)).toContain('按表更新');
    // 全部覆盖也照编码更新原来那样，不停用它、不另建
    const all = await preview(book({ head: s.head, rows: edited }), 'replace');
    expect(all.ready).toEqual([]);
    expect(all.updates).toMatchObject([{ row: 4, code: '09070012', name: '改过名的' }]);
    // 「现有几张」删掉了，看不出是导出来的：当新的另外编号，写入前提醒那个编码是谁的
    const cut = await preview(book({ head: s.head.filter((h) => h !== '现有几张'), rows: edited }), 'append');
    expect(cut.ready).toMatchObject([{ row: 4, name: '改过名的' }]);
    expect(said(cut.warnings, 4)).toContain('表里写的编码 09070012 是「管法单独定的');
  });

  it('原样选「追加」：编码、名称都对得上的全部跳过，十位旧编码的也不问、不另建', async () => {
    const s = await exported('all');
    const p = await preview(book(s), 'append');
    expect(p).toMatchObject({ ready: [], updates: [], failed: [], sameNames: [] });
    expect(p.skipped).toHaveLength(s.rows.length);
  });

  it('按表换了小类又退回：编码和小类一起退，那个号留着不给别人；导入以后又换过小类的两样都不退', async () => {
    const s = await exported('all');
    const { id } = await material('09070012');
    const { id: other } = await material('09070011');
    const move = (code: string, 建档大类: string, 建档小类: string) => ({ ...s.rows.find((r) => r['SKU编码'] === code)!, 建档大类, 建档小类 });
    const r = await apply(book({ head: s.head, rows: [move('09070012', '08 工程物资', '0802'), move('09070011', '08 工程物资', '0802')] }), 'update');
    expect(r).toMatchObject({ updatedCount: 2, renamedCount: 2, canRevert: true });
    const [code, second] = r.numbered.map((x) => x.code);
    expect([code, second].every((c) => c!.startsWith('0802'))).toBe(true);
    // 导入以后又有人把其中一样换到别的小类
    const [cat] = await ctx.sql<{ id: number }[]>`SELECT id FROM material_categories WHERE code = '0702'`;
    await ok(api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${other}/classify`, { categoryId: cat!.id, clientKey: randomUUID() }));
    const url = `${URL}/${r.id}/revert`;
    const pv = await ok<MaterialImportRevertPreview>(api(ctx.app, ctx.owner, 'GET', url));
    expect(pv.restore).toMatchObject([{ code, toCode: '09070012' }]);
    expect(pv.restore[0]!.fields).toEqual(expect.arrayContaining(['编码', '分类']));
    expect(pv.kept).toMatchObject([{ reason: expect.stringMatching(/^导入以后又改过编码、分类.*编码、分类.*不改回$/) }]);
    await ok(api(ctx.app, ctx.owner, 'POST', url, { clientKey: randomUUID(), digest: pv.digest }), 201);
    expect(await material('09070012')).toMatchObject({ id, category: '运营器具及设备/清洁工具及容器', formerCodes: expect.arrayContaining([code]) });
    expect(await ctx.sql`SELECT code FROM materials WHERE id = ${other}`).toEqual([{ code: expect.stringMatching(/^0702\d{4}$/) }]);
    // 退掉的号不发给别的：再往那个小类建，接着往后编
    const next = await preview(book({ head: NEW_HEAD, rows: [{ ...GOOD, 商品名称: '退回以后新建的', 建档大类: '08 工程物资', 建档小类: '0802' }] }), 'append');
    expect(Number(next.ready[0]!.code)).toBe(Math.max(Number(code), Number(second)) + 1);
  });

  it('按表更新时没写编码、和旧编码的那样同名：选「同一样」就换成系统编的新编码，改动里写明', async () => {
    const f = book({ head: NEW_HEAD, rows: [{ ...GOOD, 商品名称: '旧货归了类', 规格型号: '大号' }] });
    const sameNames = [{ row: 4, same: '0907000002', seen: ['0907000002'] }];
    expect((await preview(f, 'update')).sameNames).toMatchObject([{ row: 4, matches: [{ code: '0907000002' }] }]);
    const p = await ok<MaterialImportPreview>(api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, { ...f, mode: 'update', sameNames }));
    expect(p.updates).toMatchObject([{ row: 4, code: '09070016', from: '0907000002' }]);
    expect(p.updates[0]!.changes).toContain('编码 0907000002 → 09070016');
  });

  it('看不到单价的：导出里参考采购价空着', async () => {
    const { file } = await materialExport(ctx.sql, 'all', false);
    expect(new Set(parse(file).rows.map((r) => r['参考采购价']))).toEqual(new Set(['']));
  });
});

describe('表里带商品图', () => {
  it('初次导入：新建的带着图进去；同样的请求再发一次不重复', async () => {
    const images = { ID_A: png(1), ID_B: png(2) };
    const f = book(
      {
        head: NEW_HEAD,
        rows: [
          { ...GOOD, 商品名称: '带图拖把', [SKU_SHEET_IMAGES[0]]: 'ID_A', [SKU_SHEET_IMAGES[1]]: 'ID_B' },
          { ...GOOD, 商品名称: '没图拖把' },
        ],
      },
      images,
    );
    const p = await preview(f, 'append');
    expect(p.failed).toEqual([]);
    expect(p.pictures).toEqual([{ row: 4, code: '09070016', name: '带图拖把', existing: false, paths: ['xl/media/image1.png', 'xl/media/image2.png'] }]);
    const body = { ...f, mode: 'append', images: await uploads(p, images), mediaKey: 'k1', clientKey: randomUUID() };
    const first = await api(ctx.app, ctx.owner, 'POST', URL, body);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.import).toMatchObject({ createdCount: 2, imageCount: 2, imageMaterials: 1 });
    const again = await api(ctx.app, ctx.owner, 'POST', URL, body);
    expect(again.body).toMatchObject({ replayed: true, import: { id: first.body.import.id } });
    expect(await photos('09070016')).toEqual(body.images.map((x) => x.imageId));
    expect(await photos('09070017')).toEqual([]);
  });

  it('未有商品图的那一份是另一个导出：只列没图的，补上图导回来就加上，资料不动，下一次导出不再列', async () => {
    const s = await exported('no-image');
    const codes = s.rows.map((r) => r['SKU编码']);
    expect(codes).toContain('09070012');
    expect(codes).not.toContain('09070016');
    expect(s.head.indexOf(SKU_SHEET_IMAGES[0])).toBe(3);
    const images = { ID_C: png(3) };
    const at = codes.indexOf('09070012');
    s.rows[at] = { ...s.rows[at]!, [SKU_SHEET_IMAGES[0]]: 'ID_C' };
    const f = book(s, images);
    const before = await material('09070012');
    const p = await preview(f, 'append');
    expect(p.pictures).toEqual([{ row: 4 + at, code: '09070012', name: '管法单独定的', existing: true, paths: ['xl/media/image1.png'] }]);
    expect(said(p.skipped, 4 + at)).toContain('1 张图照加');
    const r = await apply(f, 'append', { images: await uploads(p, images), mediaKey: 'k2' });
    expect(r).toMatchObject({ createdCount: 0, updatedCount: 0, imageCount: 1 });
    expect(await photos('09070012')).toHaveLength(1);
    expect(await material('09070012')).toEqual(before);
    expect((await exported('no-image')).rows.map((x) => x['SKU编码'])).not.toContain('09070012');
  });

  it('加在原来的后面，同一张不重复，最多 6 张；放错地方的写明第几行', async () => {
    const images = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`ID_${i}`, png(2 + i)]));
    const head = ['SKU编码', '商品名称', '库存单位', '商品图', '图2', '照片3', '图4', '图5', '图6', '备注'];
    const row = { SKU编码: '09070016', 商品名称: '带图拖把', 库存单位: '把', 商品图: 'ID_0', 图2: 'ID_1', 照片3: 'ID_2', 图4: 'ID_3', 图5: 'ID_4', 图6: 'ID_5' };
    const f = book({ head, rows: [row, { SKU编码: '09070017', 商品名称: '没图拖把', 库存单位: '把', 备注: 'ID_6' }] }, images, [5]);
    const had = await photos('09070016');
    const p = await preview(f, 'append');
    expect(said(p.warnings, 4)).toContain('最多 6 张');
    expect(said(p.warnings, 5)).toContain('浮在格子上面');
    expect(said(p.warnings, 5)).toContain('「备注」列里有图片');
    const sent = await uploads(p, images);
    const r = await apply(f, 'append', { images: sent });
    // 第一张（ID_0）原来就有：不再加，后面的补满 6 张
    expect(sent[0]!.imageId).toBe(had[1]);
    expect(r.imageCount).toBe(4);
    expect(await photos('09070016')).toEqual([...had, ...sent.slice(1, 5).map((x) => x.imageId)]);
    expect(said(r.warnings, 4)).toContain('有 1 张没加');
    expect(await photos('09070017')).toEqual([]);
  });

  it('没传上来的写明；编号不是图片库里的整份拒绝；和「批量导入商品图」同时加也不撞', async () => {
    const images = { ID_X: png(21), ID_Y: png(22) };
    const head = ['SKU编码', '商品名称', '库存单位', '商品图1', '商品图2'];
    const f = book({ head, rows: [{ SKU编码: '09070017', 商品名称: '没图拖把', 库存单位: '把', 商品图1: 'ID_X', 商品图2: 'ID_Y' }] }, images);
    const sent = await uploads(await preview(f, 'append'), images);
    const bad = await send(f, 'append', { images: [{ path: sent[0]!.path, imageId: 999_999_999 }] });
    expect(bad.body.error.code).toBe('IMAGE_INVALID');
    const other = { ID_Z: png(23) };
    const [r, shop] = await Promise.all([
      apply(f, 'append', { images: sent.slice(0, 1) }),
      api(ctx.app, ctx.owner, 'POST', '/api/erp/shop/materials/images/import', {
        ...book({ head: head.slice(0, 4), rows: [{ SKU编码: '09070017', 商品名称: '没图拖把', 商品图1: 'ID_Z' }] }, other),
        mode: 'append',
        apply: true,
      }),
    ]);
    expect(shop.status, JSON.stringify(shop.body)).toBe(200);
    expect(said(r.warnings, 4)).toContain('有 1 张图没传上来');
    expect(await photos('09070017')).toHaveLength(2);
  });

  it('按表更新带着图进去，导错了能退回：资料改回、加的图拿掉、那次新建的停用；后来又换过图的不动', async () => {
    const images = { ID_P: png(31), ID_Q: png(32), ID_R: png(33) };
    const head = ['SKU编码', ...SKU_SHEET_REQUIRED, SKU_SHEET_IMAGES[0]];
    // 单位、换算、小类都空着：已有的照现在的
    const file = (name: string) =>
      book(
        {
          head,
          rows: [
            { SKU编码: '09070016', 商品名称: '带图拖把', 规格型号: name, [SKU_SHEET_IMAGES[0]]: 'ID_P' },
            { SKU编码: '09070012', 商品名称: '管法单独定的', 规格型号: name, [SKU_SHEET_IMAGES[0]]: 'ID_Q' },
            { ...GOOD, 商品名称: `${name}新建的`, [SKU_SHEET_IMAGES[0]]: 'ID_R' },
          ],
        },
        images,
      );
    // 09070016 前面已经放满 6 张：先拿掉两张，才加得进去
    await ctx.sql`DELETE FROM material_images WHERE sort_no > 4 AND material_id = (SELECT id FROM materials WHERE code = '09070016')`;
    const state = async (code: string) => ({ row: { ...(await material(code)), updatedAt: null }, photos: await photos(code) });
    const before = { a: await state('09070016'), b: await state('09070012') };
    const f = file('要退回的规格');
    const p = await preview(f, 'update');
    expect(p.failed).toEqual([]);
    const r = await apply(f, 'update', { images: await uploads(p, images) });
    expect(r).toMatchObject({ mode: 'update', createdCount: 1, updatedCount: 2, imageCount: 3, canRevert: true });
    expect(await photos('09070016')).toHaveLength(before.a.photos.length + 1);
    // 09070012 后来有人把图又换过：资料照退，图不动
    const [mine] = await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE code = '09070012'`;
    await ctx.sql`DELETE FROM material_images WHERE material_id = ${mine!.id} AND sort_no = 1`;
    const later = await photos('09070012');
    const revert = `${URL}/${r.id}/revert`;
    const seen = await ok<MaterialImportRevertPreview>(api(ctx.app, ctx.owner, 'GET', revert));
    expect(seen.restore.map((x) => [x.code, x.fields])).toEqual(
      expect.arrayContaining([
        ['09070016', ['规格', '商品图']],
        ['09070012', ['规格']],
      ]),
    );
    expect(seen.kept).toEqual([expect.objectContaining({ code: '09070012', reason: '导入以后又改过商品图，商品图不改回' })]);
    expect(seen.deactivate.map((x) => x.code)).toEqual(['09070018']);
    await ok(api(ctx.app, ctx.owner, 'POST', revert, { clientKey: randomUUID(), digest: seen.digest }), 201);
    expect(await state('09070016')).toEqual(before.a);
    expect(await state('09070012')).toEqual({ row: before.b.row, photos: later });
    expect(await material('09070018')).toMatchObject({ active: false });
  });
});

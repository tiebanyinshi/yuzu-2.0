// 饮品扫码页资料批量导入（店主 2026-12-14，docs/PRINT_DESIGN.md 第 2 节）：
//   · 下载模板：在售的水吧饮品一款一行（SKU 编码、菜单名称），预填现在的资料；别的出品口的菜不在里面；只有「管理设置」能下载；
//   · 预览什么都不写；按 SKU 编码对上（没写按菜单名称），逐行报问题（不认识、不是水吧、编码与名称对不上、同一款写两行、配色、数字、发布要求）；
//   · 导入即发布（店主 2026-12-14）：还没公开的按填的域名发布、生成扫码链接；已公开的只换资料，链接不变；有问题的行整份不写，勾「跳过」只导没问题的；
//   · 表里没有的列不改那一项；同一份再导一次没有要改的；预览以后有人改过资料整份拒绝（IMPORT_CHANGED）；
//   · 操作编号照单款发布：原样重提回第一次的结果，同一编号换内容拒绝，确认作废以后晚到的原请求不写。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { DRINK_IMPORT_COLUMNS, type DrinkCard, type DrinkImportPreview, type DrinkImportRecord } from '../src/shared/drink-card';
import { readSheet } from '../src/server/lib/sheet-read';
import { syncProductLibrary } from '../src/server/modules/product-library';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
const id: Record<string, number> = {};
const sku: Record<string, string> = {};
const skuOf = (name: string) => sku[name]!;
const URL = '/api/admin/dining/drinks/import';
const ORIGIN = 'https://tea.example';

/** CSV：一格里有逗号、换行的加引号 */
const csvOf = (head: string[], rows: (string | number)[][]) =>
  [head, ...rows].map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c))).join(',')).join('\r\n');
const preview = async (file: { csv?: string; xlsxBase64?: string }, cookie = ctx.owner) => {
  const r = await api<DrinkImportPreview>(ctx.app, cookie, 'POST', URL + '/preview', { fileName: '饮品.csv', ...file });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const record = async () => (await api<DrinkImportRecord>(ctx.app, ctx.owner, 'GET', URL)).body;
/** 照页面：先取导入记录的版本，再带预览的摘要提交 */
const apply = async (file: { csv?: string; xlsxBase64?: string }, p: DrinkImportPreview, extra: Record<string, unknown> = {}) => {
  const body = { fileName: '饮品.csv', ...file, storeId: 1, version: (await record()).version, clientKey: randomUUID(), digest: p.digest, origin: ORIGIN, ...extra };
  return { body, r: await api<DrinkImportRecord>(ctx.app, ctx.owner, 'PUT', URL, body) };
};
const card = async (name: string) => (await api<DrinkCard>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/drinks/' + id[name])).body;

const HEAD = ['SKU编码', '菜单名称', '展示名', '杯身配色', '简介', '原料与说明', '对应规格及数据依据', '热量（千卡）', '糖（克）', '过敏原提示', '检测报告链接'];

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, trackServed: true, warnMinutes: 15 })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧' });
  const bar = st.body.stations.find((s: { name: string }) => s.name === '水吧').id;
  const dishes: [string, string][] = [
    ['柠檬茶', 'water:手作饮料'],
    ['椰子水', 'water:手作饮料'],
    ['冰美式', 'water:手作饮料'],
    ['小炒肉', 'restaurant:餐饮'],
  ];
  for (const [name, slot] of dishes) {
    const d = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), category: '饮品', slot, stationId: bar, name, prices: { standard: 2600 } });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    id[name] = d.body.dish.id;
  }
  await syncProductLibrary(ctx.sql);
  const rows = await ctx.sql<{ sourceKey: string; skuCode: string }[]>`SELECT source_key, sku_code FROM product_skus WHERE source_kind = 'service_item' AND sku_code IS NOT NULL`;
  for (const [name, itemId] of Object.entries(id)) sku[name] = rows.find((r) => r.sourceKey === String(itemId))!.skuCode;
});

afterAll(async () => {
  await ctx?.close();
});

test('下载模板', async ({ step }) => {
  await step('在售的水吧饮品一款一行，带 SKU 编码；读回来认得出；店员下载不了', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: URL + '/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(decodeURIComponent(String(r.headers['content-disposition']))).toContain('饮品扫码页资料导入模板.xlsx');
    const sheet = readSheet({ xlsxBase64: r.rawPayload.toString('base64') }, { findHeader: (c) => c.includes('菜单名称') });
    expect(sheet.header).toEqual(DRINK_IMPORT_COLUMNS.map((c) => c.name));
    expect(sheet.headerRow).toBe(2);
    expect(sheet.rows.map((x) => x.cells.slice(0, 4))).toEqual([
      [sku['柠檬茶'], '柠檬茶', '柠檬茶', '椰白'],
      [sku['椰子水'], '椰子水', '椰子水', '椰白'],
      [sku['冰美式'], '冰美式', '冰美式', '椰白'],
    ]);
    expect((await ctx.app.inject({ method: 'GET', url: URL + '/template', headers: { cookie: ctx.clerk } })).statusCode).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', URL + '/preview', { fileName: 'x.csv', csv: csvOf(HEAD, []) })).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', URL)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'PUT', URL, { fileName: 'x.csv', csv: 'a', storeId: 1, version: 0, clientKey: randomUUID(), digest: '0'.repeat(64) })).status).toBe(403);
  });
  await step('没填过的模板原样导回：都没有简介、原料，不能发布', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: URL + '/template', headers: { cookie: ctx.owner } });
    const p = await preview({ xlsxBase64: r.rawPayload.toString('base64') });
    expect(p.rowCount).toBe(3);
    expect(p.publishCount + p.updateCount).toBe(0);
    expect(p.issues.map((i) => i.message)).toEqual(['请填写饮品介绍或原料', '请填写饮品介绍或原料', '请填写饮品介绍或原料']);
  });
});

test('预览与导入即发布', async ({ step }) => {
  // 编码在 beforeAll 里才有：用到时再取
  const good = () => [
    [skuOf('柠檬茶'), '柠檬茶', '', '青茶', '茶汤与柠檬', '柠檬：广东香水柠檬；红茶:锡兰红茶;冰块', '500 毫升一杯，按配方计算', '120 千卡', 18, '', ''],
    ['', '椰子水', '鲜椰子水', '', '现开椰青', '', '', '', '', '无', 'https://lab.example/r/1'],
  ];
  const bad = () => [
    ['', '冰美式', '', '咖啡', '冷萃', '', '', 15, '', '', ''],
    ['', '珍珠奶茶', '', '', '奶茶', '', '', '', '', '', ''],
    [skuOf('小炒肉'), '', '', '', '炒菜', '', '', '', '', '', ''],
    [skuOf('柠檬茶'), '椰子水', '', '', '对不上', '', '', '', '', '', ''],
    ['', '柠檬茶', '', '', '写重了', '', '', '', '', '', ''],
    ['', '椰子水', '', '紫色', '配色不对', '', '', 'abc', '', '', 'http://lab.example'],
  ];
  let file: { csv: string };
  let p: DrinkImportPreview;

  await step('预览逐行报问题，什么都不写', async () => {
    file = { csv: csvOf(HEAD, [...good(), ...bad()]) };
    p = await preview(file);
    expect(p).toMatchObject({ rowCount: 8, publishCount: 2, updateCount: 0, unchangedCount: 0, origin: '', untouched: [] });
    expect(p.rows.map((r) => [r.row, r.menuName, r.action, r.skuCode])).toEqual([
      [2, '柠檬茶', 'publish', sku['柠檬茶']],
      [3, '椰子水', 'publish', sku['椰子水']],
    ]);
    const msg = (row: number) =>
      p.issues
        .filter((i) => i.row === row)
        .map((i) => i.message)
        .join('；');
    expect(msg(4)).toContain('请填写营养数据对应的规格和依据');
    expect(msg(5)).toContain('不是在售的水吧饮品');
    expect(msg(6)).toBe(`SKU 编码「${sku['小炒肉']}」不是在售的水吧饮品`);
    expect(msg(7)).toContain('对不上');
    expect(msg(8)).toBe('和第 2 行是同一款「柠檬茶」');
    expect(msg(9)).toBe('和第 3 行是同一款「椰子水」');
    expect((await card('柠檬茶')).version).toBe(0);
  });
  await step('有问题的行整份不写；勾「跳过」以后还要域名；新发布的按域名生成扫码链接', async () => {
    const strict = await apply(file, p);
    expect(strict.r.status).toBe(422);
    expect(code(strict.r)).toBe('IMPORT_INVALID');
    const noOrigin = await apply(file, p, { skipInvalid: true, origin: '' });
    expect(noOrigin.r.status).toBe(400);
    expect((await apply(file, p, { skipInvalid: true, origin: ORIGIN + '/menu' })).r.status).toBe(400);
    const { body, r } = await apply(file, p, { skipInvalid: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.last).toMatchObject({ fileName: '饮品.csv', published: ['柠檬茶', '椰子水'], updated: [], unchanged: 0, skipped: 6, by: '测试店主' });
    const lemon = await card('柠檬茶');
    expect(lemon.link).toMatch(new RegExp(`^${ORIGIN}/d/1-${id['柠檬茶']}-[\\w-]{12}$`));
    expect(lemon.details).toEqual({
      name: '柠檬茶',
      intro: '茶汤与柠檬',
      tone: 'tea',
      ingredients: [
        { name: '柠檬', detail: '广东香水柠檬' },
        { name: '红茶', detail: '锡兰红茶' },
        { name: '冰块', detail: '' },
      ],
      portion: '500 毫升一杯，按配方计算',
      measures: { energy: 120, sugar: 18 },
      allergens: '',
      report: '',
    });
    const coco = await card('椰子水');
    expect(coco.details).toMatchObject({ name: '鲜椰子水', tone: 'coconut', allergens: '无', report: 'https://lab.example/r/1', ingredients: [] });
    // 顾客扫码看得到
    const pub = await api(ctx.app, null, 'GET', '/api/public/drinks/' + lemon.link!.split('/').pop());
    expect(pub.status).toBe(200);
    expect(pub.body.intro).toBe('茶汤与柠檬');
    // 冰美式有问题、跳过：没写、没公开
    expect((await card('冰美式')).version).toBe(0);
    // 原样重提：回第一次的结果，不再写；带「作废」的同一编号也只回结果；同一编号换内容拒绝
    expect((await api(ctx.app, ctx.owner, 'PUT', URL, body)).body).toEqual(r.body);
    expect((await api(ctx.app, ctx.owner, 'PUT', URL, { ...body, cancel: true })).body).toEqual(r.body);
    expect((await api(ctx.app, ctx.owner, 'PUT', URL, { ...body, skipInvalid: false })).status).toBe(409);
    expect((await card('柠檬茶')).version).toBe(lemon.version);
    expect(await record()).toEqual(r.body);
  });
  await step('同一份再导一次：都已公开、资料一样，没有要改的；模板带上导入的资料，原样导回也一样', async () => {
    const again = await preview({ csv: csvOf(HEAD, good()) });
    expect(again).toMatchObject({ publishCount: 0, updateCount: 0, unchangedCount: 2, origin: ORIGIN, issues: [], untouched: ['冰美式'] });
    const nothing = await apply({ csv: csvOf(HEAD, good()) }, again);
    expect(nothing.r.status).toBe(422);
    expect(code(nothing.r)).toBe('IMPORT_NOTHING');
    const t = await ctx.app.inject({ method: 'GET', url: URL + '/template', headers: { cookie: ctx.owner } });
    const round = await preview({ xlsxBase64: t.rawPayload.toString('base64') });
    expect(round.rows.map((r) => [r.menuName, r.action])).toEqual([
      ['柠檬茶', 'unchanged'],
      ['椰子水', 'unchanged'],
    ]);
    expect(round.issues.map((i) => i.label)).toEqual(['冰美式']);
  });
  await step('已公开的只换资料、链接不变；表里没有的列不改', async () => {
    const before = await card('柠檬茶');
    const f = { csv: csvOf(['菜单名称', '过敏原提示'], [['柠檬茶', '含咖啡因']]) };
    const q = await preview(f);
    expect(q.rows).toEqual([expect.objectContaining({ menuName: '柠檬茶', action: 'update', published: true, changes: ['过敏原'] })]);
    const { r } = await apply(f, q, { origin: '' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.last).toMatchObject({ published: [], updated: ['柠檬茶'] });
    const after = await card('柠檬茶');
    expect(after).toMatchObject({ link: before.link, origin: ORIGIN, version: before.version + 1, details: { ...before.details, allergens: '含咖啡因' } });
  });
  await step('预览以后单款编辑页改过资料：整份拒绝，不盖掉', async () => {
    const f = { csv: csvOf(['菜单名称', '简介'], [['椰子水', '导入的简介']]) };
    const q = await preview(f);
    const c = await card('椰子水');
    const edit = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/drinks/' + id['椰子水'], {
      clientKey: randomUUID(),
      storeId: 1,
      version: c.version,
      origin: c.origin,
      publish: true,
      details: { ...c.details, intro: '店长改的简介' },
    });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    const { r } = await apply(f, q);
    expect(r.status).toBe(409);
    expect(code(r)).toBe('IMPORT_CHANGED');
    expect((await card('椰子水')).details.intro).toBe('店长改的简介');
  });
  await step('确认作废以后，晚到的原请求不写；别的门店、旧版本拒绝', async () => {
    const f = { csv: csvOf(['菜单名称', '简介'], [['椰子水', '晚到的简介']]) };
    const q = await preview(f);
    const rec = await record();
    const body = { fileName: '饮品.csv', ...f, storeId: 1, version: rec.version, clientKey: randomUUID(), digest: q.digest, origin: ORIGIN };
    expect((await api(ctx.app, ctx.owner, 'PUT', URL, { ...body, storeId: 2 })).status).toBe(409);
    const cancelled = await api<DrinkImportRecord>(ctx.app, ctx.owner, 'PUT', URL, { ...body, cancel: true });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body).toMatchObject({ version: rec.version + 1, operation: { key: body.clientKey, cancelled: true }, last: rec.last });
    // 晚到的原请求：同一编号，回作废后的记录，不写
    expect((await api(ctx.app, ctx.owner, 'PUT', URL, body)).body).toEqual(cancelled.body);
    expect((await card('椰子水')).details.intro).toBe('店长改的简介');
    // 拿旧版本另起一个编号：版本对不上拒绝
    expect((await api(ctx.app, ctx.owner, 'PUT', URL, { ...body, clientKey: randomUUID() })).status).toBe(409);
  });
  await step('表头认不出、只有名称没有资料列、空表', async () => {
    const noHead = await api(ctx.app, ctx.owner, 'POST', URL + '/preview', { fileName: 'x.csv', csv: csvOf(['名字', '简介'], [['柠檬茶', 'x']]) });
    expect(code(noHead)).toBe('IMPORT_COLUMNS');
    const onlyName = await api(ctx.app, ctx.owner, 'POST', URL + '/preview', { fileName: 'x.csv', csv: csvOf(['菜单名称'], [['柠檬茶']]) });
    expect(code(onlyName)).toBe('IMPORT_COLUMNS');
    const empty = await api(ctx.app, ctx.owner, 'POST', URL + '/preview', { fileName: 'x.csv', csv: csvOf(HEAD, []) });
    expect(code(empty)).toBe('IMPORT_EMPTY');
  });
});

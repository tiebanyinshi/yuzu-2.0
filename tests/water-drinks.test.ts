// 水吧饮品的温度、糖度成批配置（店主 2026-12-15，docs/WATER_DRINKS.md，docs/PENDING_DECISIONS.md WD1–WD9）：
//   · 导出「水吧饮品表」（?outlet=water）：只有水吧的饮品，最后两列温度、糖度；上传只改水吧，别处的菜一道不动（SM21）；
//   · 表里写「冷/热+2」「正常糖 / 少糖」：整理成标准写法，换掉这杯的温度、糖度（必选、第一个默认），别的做法（规格）留着；
//   · 别处的菜填了温度、糖度，写法不对，和规格重名：整份不生效；新饮品连温度、糖度一起建；
//   · 退回上一份：温度、糖度改回上传前；以前导出的表（没有这两列）不动做法；
//   · 店主自己的表（SM43）：编码空着的按菜名对上现有的饮品（不当新菜、不报重名），问题在弹窗里就地改、拿掉一行、表里没有的留着在售。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DishSheetApplyResult, DishSheetPreview, DishSheetUpload } from '../src/shared/dish-sheet';
import type { DishesBoard } from '../src/shared/dishes';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
const station: Record<string, number> = {};

const dishOf = async (name: string) => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body.dishes.find((d) => d.name === name)!;
/** 这杯的做法读成「组：名字+加价」 */
const methodsOf = async (name: string) => {
  const d = await dishOf(name);
  return {
    groups: d.methodGroups.map((g) => `${g.name}${g.required ? '（必选）' : ''}`),
    options: d.methodOptions.map((o) => `${o.group}:${o.name}${o.price ? `+${o.price}` : ''}`),
  };
};

async function exported(query = '') {
  const r = await ctx.app.inject({ method: 'GET', url: `/api/dining/dishes/sheet.xlsx${query}`, headers: { cookie: ctx.owner } });
  expect(r.statusCode, r.body).toBe(200);
  const book = readXlsx(r.rawPayload);
  const ws = book.sheets.find((s) => s.name === 'SKU餐段矩阵')!;
  const line = (n: number) => {
    const row = ws.rows.get(n);
    if (!row) return [];
    return Array.from({ length: Math.max(...row.keys()) + 1 }, (_, c) => (row.get(c)?.value ?? '').trim());
  };
  const header = line(2);
  const records = [...ws.rows.keys()]
    .filter((n) => n > 2)
    .map((n) => line(n))
    .map((row) => Object.fromEntries(header.map((h, i) => [h, row[i] ?? ''])) as Record<string, string>);
  const notes = book.sheets.find((s) => s.name === '说明')!;
  const noteText = [...notes.rows.values()].map((row) => [...row.values()].map((c) => c.value ?? '').join(' ')).join('\n');
  return { header, records, noteText, disposition: String(r.headers['content-disposition'] ?? ''), buffer: r.rawPayload };
}

function sheetFile(header: string[], rows: Record<string, string | number>[]) {
  const buf = buildWorkbook([
    {
      name: 'SKU餐段矩阵',
      widths: header.map(() => 10),
      rows: [{ cells: header.map(() => null) }, { cells: header }, ...rows.map((r) => ({ cells: header.map((h) => r[h] ?? null) }))],
    },
  ]);
  return { fileName: '水吧饮品表.xlsx', xlsxBase64: buf.toString('base64') };
}

const preview = (file: object) => api<DishSheetPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/preview', file);
const apply = (p: DishSheetPreview, keep: number[] = p.kept.map((k) => k.itemId)) =>
  api<DishSheetApplyResult & { replayed: boolean }>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet', {
    clientKey: randomUUID(),
    fileName: p.fileName,
    rows: p.rows,
    exportedAt: p.exportedAt,
    keep,
    digest: p.digest,
  });
const detailsOf = (p: DishSheetPreview, name: string) => p.changes.find((c) => c.name === name)?.details.join('；') ?? '';

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  for (const name of ['热菜档', '水吧台']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  const dishes = [
    { name: '回锅肉', price: 4800, slot: 'restaurant:餐饮', at: '热菜档', methods: [], methodGroups: [] },
    // 原来就有「规格」的饮品：换温度、糖度时规格留着
    {
      name: '柠檬茶',
      price: 1600,
      slot: 'water:手作饮料',
      at: '水吧台',
      methods: [
        { name: '大杯', group: '规格', price: 300 },
        { name: '中杯', group: '规格', price: 0 },
      ],
      methodGroups: [{ name: '规格', required: true }],
    },
    {
      name: '杨枝甘露',
      price: 2200,
      slot: 'water:糖水',
      at: '水吧台',
      methods: [
        { name: '正常冰', group: '温度', price: 0 },
        { name: '少冰', group: '温度', price: 0 },
        { name: '去冰', group: '温度', price: 0 },
        { name: '正常糖', group: '糖度', price: 0 },
        { name: '少糖', group: '糖度', price: 0 },
      ],
      methodGroups: [
        { name: '温度', required: true },
        { name: '糖度', required: true },
      ],
    },
  ];
  for (const d of dishes) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: d.name,
      category: '餐饮',
      slot: d.slot,
      stationId: station[d.at],
      prices: { standard: d.price },
      methods: d.methods,
      methodGroups: d.methodGroups,
      addons: [],
      combo: [],
      imageId: null,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '三楼水吧区' })).status).toBe(200);
  const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
  await syncProductLibrary(ctx.sql);
});
afterAll(async () => ctx?.close());

test('水吧饮品表：导出', async ({ step }) => {
  await step('只有水吧的饮品；末尾包含规格/容量、温度、糖度、自定义规格；文件名「水吧饮品表」；说明里写清只改水吧', async () => {
    const { header, records, noteText, disposition } = await exported('?outlet=water');
    expect(header.slice(-4)).toEqual(['规格/容量', '温度', '糖度', '自定义规格']);
    expect(records.map((r) => r['菜品名称']).sort()).toEqual(['杨枝甘露', '柠檬茶'].sort());
    const mango = records.find((r) => r['菜品名称'] === '杨枝甘露')!;
    expect([mango['温度'], mango['糖度'], mango['自定义规格']]).toEqual(['正常冰/少冰/去冰', '正常糖/少糖', '']);
    // 原来设的「规格」做法组导进「自定义规格」列；温度、糖度空着
    const tea = records.find((r) => r['菜品名称'] === '柠檬茶')!;
    expect([tea['温度'], tea['糖度'], tea['自定义规格']]).toEqual(['', '', '规格（必选）：大杯+3/中杯']);
    expect(decodeURIComponent(disposition)).toContain('水吧饮品表.xlsx');
    expect(noteText).toContain('这一份只有水吧的菜');
    expect(noteText).toContain('第一个是点单时默认选的');
  });
  await step('整张菜品表也带这几列；别处的菜温度、糖度、自定义规格空着；出品口写错的拒绝', async () => {
    const { header, records } = await exported();
    expect(header.slice(-4)).toEqual(['规格/容量', '温度', '糖度', '自定义规格']);
    const pork = records.find((r) => r['菜品名称'] === '回锅肉')!;
    expect([pork['温度'], pork['糖度'], pork['自定义规格']]).toEqual(['', '', '']);
    const bad = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx?outlet=bar', headers: { cookie: ctx.owner } });
    expect(bad.statusCode).toBe(400);
  });
});

test('水吧饮品表：上传', async ({ step }) => {
  await step('写法整理成标准的：换上这杯的温度、糖度（必选、第一个默认），规格留着；只改水吧、别处的菜不停售', async () => {
    const { header, records } = await exported('?outlet=water');
    const tea = records.find((r) => r['菜品名称'] === '柠檬茶')!;
    Object.assign(tea, { 温度: '冷 / 热 +2', 糖度: '正常糖、少糖，无糖（不推荐）' });
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.counts).toMatchObject({ new: 0, update: 1, stop: 0 });
    expect(p.body.outlets).toEqual(['water']);
    expect(detailsOf(p.body, '柠檬茶')).toContain('温度 （不设） → 冷/热+2');
    expect(detailsOf(p.body, '柠檬茶')).toContain('糖度 （不设） → 正常糖/少糖/无糖（不推荐）');
    const r = await apply(p.body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await methodsOf('柠檬茶')).toEqual({
      groups: ['温度（必选）', '糖度（必选）', '规格（必选）'],
      options: ['温度:冷', '温度:热+200', '糖度:正常糖', '糖度:少糖', '糖度:无糖（不推荐）', '规格:大杯+300', '规格:中杯'],
    });
    expect((await dishOf('回锅肉')).active).toBe(true);
    // 原样再传：没有要改的（写法来回一样）
    const again = await exported('?outlet=water');
    const p2 = await preview(sheetFile(again.header, again.records));
    expect(p2.body.changes).toEqual([]);
    expect(code(await apply(p2.body))).toBe('IMPORT_NOTHING');
  });
  await step('别处的菜填了温度、写法不对、和规格重名：逐行报出来，整份不生效', async () => {
    const { header, records } = await exported();
    records.find((r) => r['菜品名称'] === '回锅肉')!['温度'] = '热';
    Object.assign(records.find((r) => r['菜品名称'] === '杨枝甘露')!, { 温度: '正常冰/特别特别特别特别少冰', 糖度: '正常糖/正常糖' });
    records.find((r) => r['菜品名称'] === '柠檬茶')!['糖度'] = '大杯/少糖';
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const text = p.body.issues.map((i) => i.message).join('\n');
    expect(text).toContain('「温度」只给水吧的饮品填：这道菜属于餐厅');
    expect(text).toContain('温度「特别特别特别特别少冰」太长了：一种最多 8 个字');
    expect(text).toContain('糖度里「正常糖」写了两次');
    expect(text).toContain('「大杯」在糖度和规格里都有：一种只能写在一处');
    expect(code(await apply(p.body))).toBeTruthy();
    expect((await methodsOf('杨枝甘露')).options).toEqual(['温度:正常冰', '温度:少冰', '温度:去冰', '糖度:正常糖', '糖度:少糖']);
  });
  await step('新饮品连温度、糖度一起建；空着的那一项不设；退回上一份：新的停售，温度、糖度改回上传前', async () => {
    const { header, records } = await exported('?outlet=water');
    Object.assign(records.find((r) => r['菜品名称'] === '柠檬茶')!, { 温度: '冷', 糖度: '' });
    records.push({ 菜品名称: '芒果冰沙', 分类: '水果茶', 中: '√', 晚: '√', 三楼水吧区: '√', 档口1: '水吧台', '售价(元)': '18', 温度: '冰沙', 糖度: '' });
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.counts).toMatchObject({ new: 1, update: 1, stop: 0 });
    expect(detailsOf(p.body, '芒果冰沙')).toContain('温度 冰沙；糖度 不设');
    expect(detailsOf(p.body, '柠檬茶')).toContain('温度 冷/热+2 → 冷');
    expect(detailsOf(p.body, '柠檬茶')).toContain('糖度 正常糖/少糖/无糖（不推荐） → （不设）');
    expect((await apply(p.body)).status).toBe(200);
    expect(await methodsOf('芒果冰沙')).toEqual({ groups: ['温度（必选）'], options: ['温度:冰沙'] });
    expect(await methodsOf('柠檬茶')).toEqual({ groups: ['温度（必选）', '规格（必选）'], options: ['温度:冷', '规格:大杯+300', '规格:中杯'] });

    const list = (await api<{ uploads: DishSheetUpload[] }>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes/sheet/uploads')).body.uploads;
    const latest = list.find((u) => u.canRollback)!;
    const rp = await api<DishSheetPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback/preview', { uploadId: latest.id });
    expect(rp.status, JSON.stringify(rp.body)).toBe(200);
    expect(rp.body.issues).toEqual([]);
    expect(detailsOf(rp.body, '柠檬茶')).toContain('温度 冷 → 冷/热+2');
    const rb = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback', { clientKey: randomUUID(), uploadId: latest.id, digest: rp.body.digest });
    expect(rb.status, JSON.stringify(rb.body)).toBe(200);
    expect((await dishOf('芒果冰沙')).active).toBe(false);
    expect(await methodsOf('柠檬茶')).toEqual({
      groups: ['温度（必选）', '糖度（必选）', '规格（必选）'],
      options: ['温度:冷', '温度:热+200', '糖度:正常糖', '糖度:少糖', '糖度:无糖（不推荐）', '规格:大杯+300', '规格:中杯'],
    });
  });
  await step('以前导出的表（没有规格/容量、温度、糖度、自定义规格这几列）：只改表里有的，做法与规格一个不动', async () => {
    const { header, records } = await exported('?outlet=water');
    const oldHeader = header.slice(0, -4);
    records.find((r) => r['菜品名称'] === '杨枝甘露')!['售价(元)'] = '23';
    const before = await methodsOf('杨枝甘露');
    const p = await preview(
      sheetFile(
        oldHeader,
        records.filter((r) => r['菜品名称'] !== '芒果冰沙'),
      ),
    );
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(detailsOf(p.body, '杨枝甘露')).toBe('售价 22 → 23');
    expect((await apply(p.body)).status).toBe(200);
    expect(await methodsOf('杨枝甘露')).toEqual(before);
    expect((await dishOf('杨枝甘露')).prices).toEqual([{ tier: 'standard', price: 2300 }]);
  });
  await step('批量写入基础规格/容量（如 550ml）、仅热饮与自定义规格/标签，支持退回上一份且点单菜单同步带出 spec', async () => {
    const { header, records } = await exported('?outlet=water');
    Object.assign(records.find((r) => r['菜品名称'] === '杨枝甘露')!, {
      '规格/容量': '550ml',
      温度: '热',
      糖度: '',
      自定义规格: '奶底（必选）：鲜奶/燕麦奶+3；去奶盖/不要吸管',
    });
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(detailsOf(p.body, '杨枝甘露')).toContain('规格/容量 （未填） → 550ml');
    expect(detailsOf(p.body, '杨枝甘露')).toContain('温度 正常冰/少冰/去冰 → 热');
    expect(detailsOf(p.body, '杨枝甘露')).toContain('自定义规格 （不设） → 奶底（必选）：鲜奶/燕麦奶+3；去奶盖/不要吸管');
    expect((await apply(p.body)).status).toBe(200);
    expect((await dishOf('杨枝甘露')).spec).toBe('550ml');
    expect(await methodsOf('杨枝甘露')).toEqual({
      groups: ['温度（必选）', '奶底（必选）'],
      options: ['温度:热', '奶底:鲜奶', '奶底:燕麦奶+300', ':去奶盖', ':不要吸管'],
    });
    const menuRes = await api<{ dishes: { name: string; spec?: string }[] }>(ctx.app, ctx.owner, 'GET', '/api/dining/menu');
    expect(menuRes.status).toBe(200);
    expect(menuRes.body.dishes.find((d) => d.name === '杨枝甘露')?.spec).toBe('550ml');

    // 退回上一份：基础规格与自定义规格一并恢复
    const list = (await api<{ uploads: DishSheetUpload[] }>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes/sheet/uploads')).body.uploads;
    const latest = list.find((u) => u.canRollback)!;
    const rp = await api<DishSheetPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback/preview', { uploadId: latest.id });
    expect(rp.status, JSON.stringify(rp.body)).toBe(200);
    const rb = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback', { clientKey: randomUUID(), uploadId: latest.id, digest: rp.body.digest });
    expect(rb.status, JSON.stringify(rb.body)).toBe(200);
    expect((await dishOf('杨枝甘露')).spec).toBe('');
    expect(await methodsOf('杨枝甘露')).toEqual({
      groups: ['温度（必选）', '糖度（必选）'],
      options: ['温度:正常冰', '温度:少冰', '温度:去冰', '糖度:正常糖', '糖度:少糖'],
    });
  });
});

test('店主自己的表与弹窗里就地改（SM43）', async ({ step }) => {
  await step('编码空着：按菜名对上现有的饮品（下架了的重新上架），不当新菜、不报重名；别的行按编码认走了的那道不算', async () => {
    const { header, records } = await exported('?outlet=water');
    const codes = Object.fromEntries(records.map((r) => [r['菜品名称'], r['SKU编码']]));
    expect(codes['柠檬茶']).toMatch(/\S/);
    // 柠檬茶按编码改了名，另一行编码空着、叫原来的名字：是新的一杯
    const renamed = records.map((r) => ({ ...r }));
    renamed.find((r) => r['菜品名称'] === '柠檬茶')!['菜品名称'] = '柠檬茶（大杯）';
    renamed.push({ ...records.find((r) => r['菜品名称'] === '柠檬茶')!, SKU编码: '' });
    const pr = await preview(sheetFile(header, renamed));
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect(pr.body.issues).toEqual([]);
    expect(pr.body.changes.filter((c) => c.kind === 'new').map((c) => c.name)).toEqual(['柠檬茶']);

    // 编码全空着（照自己的表抄的），再加一行下架了的芒果冰沙
    const mine: Record<string, string>[] = records.map((r) => ({ ...r, SKU编码: '' }));
    mine.push({ 菜品名称: '芒果冰沙', 分类: '水果茶', 中: '√', 晚: '√', 三楼水吧区: '√', 档口1: '水吧台', '售价(元)': '18', 温度: '冰沙', 糖度: '' });
    const p = await preview(sheetFile(header, mine));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.counts).toMatchObject({ new: 0, stop: 0, resume: 1 });
    expect(p.body.notes.map((n) => n.message)).toContain(`编码空着的 ${records.length + 1} 行按菜名对上了现有的菜：改这几道，不新加（变更清单里写着编码）`);
    const mango = p.body.changes.find((c) => c.name === '芒果冰沙')!;
    expect(mango.kind).toBe('resume');
    expect(mango.code).toMatch(/\S/);
    expect((await apply(p.body)).status).toBe(200);
    expect((await dishOf('芒果冰沙')).active).toBe(true);
    const names = (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body.dishes.map((d) => d.name);
    expect(names.filter((n) => n === '芒果冰沙')).toHaveLength(1);
  });

  await step('问题指着哪一格；弹窗里改了那一格、拿掉不要的行，重新核对就过，生效的是改过的', async () => {
    const { header, records } = await exported('?outlet=water');
    const rows = records.map((r) => ({ ...r }));
    rows.find((r) => r['菜品名称'] === '柠檬茶')!['档口1'] = '';
    rows.push({ 菜品名称: '芋圆奶茶', 分类: '手作饮料', 中: '√', 三楼水吧区: '√', 档口1: '水吧台', '售价(元)': 'abc', 温度: '冷/热/冷', 糖度: '' });
    rows.push({ 菜品名称: '', 分类: '手作饮料' });
    const no = (name: string) => rows.findIndex((r) => r['菜品名称'] === name) + 3;
    const junk = rows.length + 2;
    const file = sheetFile(header, rows);
    const p = await preview(file);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const at = (row: number) => p.body.issues.filter((i) => i.row === row).map((i) => i.field);
    expect(at(no('柠檬茶'))).toEqual(['station']);
    expect(at(no('芋圆奶茶')).sort()).toEqual(['price', 'temp']);
    expect(at(junk)).toContain('name');
    expect(p.body.stations).toContain('水吧台');
    expect(p.body.zoneNames).toContain('三楼水吧区');

    // 只改了一格还有问题的照报；改成看不懂的售价照样拦
    const half = await preview({ ...file, fixes: [{ row: no('芋圆奶茶'), price: '十九' }] });
    expect(half.body.issues.find((i) => i.row === no('芋圆奶茶') && i.field === 'price')?.message).toContain('售价「十九」看不懂');

    const fixes = [
      { row: no('柠檬茶'), station: '水吧台' },
      { row: no('芋圆奶茶'), price: '19', temp: '冷 / 热' },
      { row: junk, skip: true },
    ];
    const ok = await preview({ ...file, fixes });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.issues).toEqual([]);
    expect(ok.body.counts).toMatchObject({ new: 1, stop: 0 });
    expect(ok.body.rows.some((r) => r.row === junk)).toBe(false);
    expect(ok.body.rows.find((r) => r.name === '芋圆奶茶')).toMatchObject({ price: 1900, temp: '冷/热' });
    expect((await apply(ok.body)).status).toBe(200);
    expect((await dishOf('芋圆奶茶')).prices).toEqual([{ tier: 'standard', price: 1900 }]);
    expect(await methodsOf('芋圆奶茶')).toEqual({ groups: ['温度（必选）'], options: ['温度:冷', '温度:热'] });
    expect((await dishOf('柠檬茶')).stationId).toBe(station['水吧台']);
  });

  await step('表里没有的饮品点「留着在售」：不停售；提交的和预览的不一样（没带上）整笔拒绝', async () => {
    const { header, records } = await exported('?outlet=water');
    const mango = await dishOf('杨枝甘露');
    const file = sheetFile(
      header,
      records.filter((r) => r['菜品名称'] !== '杨枝甘露'),
    );
    const p = await preview(file);
    expect(p.body.changes.find((c) => c.kind === 'stop')).toMatchObject({ name: '杨枝甘露', itemId: mango.id });
    const kept = await preview({ ...file, keep: [mango.id] });
    expect(kept.body.issues).toEqual([]);
    expect(kept.body.counts.stop).toBe(0);
    expect(kept.body.kept).toEqual([{ itemId: mango.id, code: expect.stringMatching(/\S/), name: '杨枝甘露' }]);
    expect(code(await apply(kept.body, []))).toBe('IMPORT_CHANGED');
    // 表里和现在一样、只是留着：没有要改的
    expect(code(await apply(kept.body))).toBe('IMPORT_NOTHING');
    expect((await dishOf('杨枝甘露')).active).toBe(true);
  });
});

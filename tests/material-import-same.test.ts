// SKU 物料信息导入的同名提醒（店主 2026-12-26「加上同名提醒」，ES51，docs/ERP_SUPPLY_1209.md 第 27 节）：
//   · 编码不同、名称和规格与已有物料或表里前面一行相同的，预览里列出来、不算进要建的；没选完不能写（CHOICE_REQUIRED）；
//   · 追加选「同一样」：不新建、原物料不改，这一行的报价挂在原来那样上；选「不是」照建；
//   · 全部覆盖选「同一样」：原物料按这一行更新、改成表里的编码（库存跟着它、不停用）；选「不是」照建、原来那样停用；
//   · 预览以后又多了一样同名的、选的那一样改了名，都要重新选；没有同名要选的请求，操作编号的摘要和以前一样

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { MaterialImportPreview, MaterialImportSameName, MaterialImportSamePick } from '../src/shared/inventory';
import { shiftDate } from '../src/shared/labels';
import { SameItemIndex, sameItemKey } from '../src/shared/material-similar';
import { todayIn } from '../src/server/modules/inventory/common';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
}, 120_000);
afterAll(async () => ctx?.close());

const URL = '/api/inventory/material-imports';
type Mode = 'append' | 'replace';
const table = (fileName: string, mode: Mode, rows: string[], head = '编码,名称,规格,库存单位,参考价（元）,条形码') => ({ fileName, csv: [head, ...rows].join('\n'), encoding: 'UTF-8', mode });
type Body = ReturnType<typeof table> & { sameNames?: MaterialImportSamePick[]; [k: string]: unknown };
async function preview(body: Body): Promise<MaterialImportPreview> {
  const r = await api(ctx.app, ctx.owner, 'POST', `${URL}/preview`, body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as MaterialImportPreview;
}
const apply = (body: Body, clientKey: string = randomUUID()) => api(ctx.app, ctx.owner, 'POST', URL, { ...body, clientKey, confirmReplace: body.mode === 'replace' });
const pick = (x: MaterialImportSameName, same: string | null): MaterialImportSamePick => ({ row: x.row, same, seen: x.matches.map((m) => m.code) });
async function material(code: string, name: string, extra: Record<string, unknown> = {}) {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name, inventoryUnit: '包', purchaseUnit: '包', purchaseFactorMilli: 1000, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: number };
}
const row = (code: string) =>
  ctx.sql<{ id: number; name: string; specification: string; active: boolean; refPriceCents: number | null; stockMilli: number; formerCodes: string[] }[]>`
    SELECT id, name, specification, active, ref_price_cents, stock_milli, former_codes FROM materials WHERE code = ${code}`.then((r) => r[0]);
const rowsOf = (list: { row: number }[]) => list.map((x) => x.row);

test('名称和规格怎么算相同（纯函数）', async ({ step }) => {
  await step('写法不同的算一样，数字中间的小数点、乘号不能丢', () => {
    expect(sameItemKey('可乐（罐装） 330ML')).toBe(sameItemKey('可乐(罐装)330ml'));
    expect(sameItemKey('抽纸 3×100抽')).toBe(sameItemKey('抽纸3x100抽'));
    expect(sameItemKey('清水笋 2.5KG*6包')).not.toBe(sameItemKey('清水笋 25KG*6包'));
    expect(sameItemKey('垫片 3-5mm')).not.toBe(sameItemKey('垫片 35mm'));
  });
  await step('规格有一边没写也列；规格写在名称里的认得出；两边都写了又不一样的不列', () => {
    const index = new SameItemIndex<string>();
    index.add('可乐', '330ml', 'A');
    index.add('可乐', '500ml', 'B');
    index.add('清水笋 2.5KG*6包', '', 'C');
    index.add('可乐', '', 'D');
    expect(index.find('可乐', '500ML')).toEqual(['B', 'D']);
    expect(index.find('可乐', '')).toEqual(['D', 'A', 'B']);
    expect(index.find('可乐', '2L')).toEqual(['D']);
    expect(index.find('清水笋', '2.5kg*6包')).toEqual(['C']);
    expect(index.find('雪碧', '330ml')).toEqual([]);
    expect(index.find('——', '')).toEqual([]);
  });
});

test('追加', async ({ step }) => {
  await step('分两张表导：后一张里编码不同、同名的列出来问，不算进要建的；没选不能写', async () => {
    const first = table('甲表.csv', 'append', ['SA001,同名毛巾,70*140,条,12,', 'SA002,同名浴巾,,条,30,']);
    expect((await preview(first)).sameNames).toEqual([]);
    expect((await apply(first)).status).toBe(201);

    const second = table('乙表.csv', 'append', ['SB001,同名毛巾,70×140,条,15,', 'SA002,同名浴巾,,条,31,', 'SB003,同名毛巾,35*75,条,6,', 'SB004,新拖鞋,,双,3,']);
    const pv = await preview(second);
    // 第 4 行规格不一样，照建；第 3 行编码相同，照旧跳过
    expect(pv.ready.map((r) => r.code)).toEqual(['SB003', 'SB004']);
    expect(rowsOf(pv.skipped)).toEqual([3]);
    expect(pv.sameNames).toEqual([
      expect.objectContaining({
        row: 2,
        code: 'SB001',
        decided: false,
        same: null,
        matches: [{ code: 'SA001', name: '同名毛巾', specification: '70*140', unit: '条', active: true, existing: true, row: null }],
      }),
    ]);
    const no = await apply(second);
    expect(no.status).toBe(422);
    expect(no.body.error.code).toBe('CHOICE_REQUIRED');
    expect(no.body.error.message).toContain('第 2 行「同名毛巾」');
    expect(await row('SB004')).toBeUndefined();

    // 选了是同一样：不新建，原来那样不改
    const chosen = { ...second, sameNames: [pick(pv.sameNames[0]!, 'SA001')] };
    const pv2 = await preview(chosen);
    expect(pv2.sameNames[0]).toMatchObject({ decided: true, same: 'SA001' });
    expect(rowsOf(pv2.skipped)).toEqual([2, 3]);
    expect(pv2.skipped[0]!.message).toContain('SA001「同名毛巾」选了是同一样，不新建');
    const ap = await apply(chosen);
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 2, updatedCount: 0 });
    expect(await row('SB001')).toBeUndefined();
    expect(await row('SA001')).toMatchObject({ specification: '70*140', refPriceCents: 1200 });
  });
  await step('选「不是同一样」照建；停用的也列、写明已停用', async () => {
    await material('SC001', '停用的香薰', { active: false });
    const body = table('丙表.csv', 'append', ['SC002,停用的香薰,,瓶,20,']);
    const pv = await preview(body);
    expect(pv.sameNames[0]!.matches[0]).toMatchObject({ code: 'SC001', active: false });
    const ap = await apply({ ...body, sameNames: [pick(pv.sameNames[0]!, null)] });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(await row('SC002')).toMatchObject({ name: '停用的香薰', active: true });
    expect(await row('SC001')).toMatchObject({ active: false });
  });
  await step('同一张表里前面一行同名也问；选了同一样只建前面那一行，前面那行有问题的一起不导', async () => {
    const rows = ['SD001,同表水杯,300ml,个,5,', 'SD002,同表水杯,300ML,个,5,'];
    const body = table('丁表.csv', 'append', rows);
    const pv = await preview(body);
    expect(pv.ready.map((r) => r.code)).toEqual(['SD001']);
    expect(pv.sameNames).toEqual([expect.objectContaining({ row: 3, matches: [expect.objectContaining({ code: 'SD001', existing: false, row: 2 })] })]);
    const chosen = { ...body, sameNames: [pick(pv.sameNames[0]!, 'SD001')] };
    const ap = await apply(chosen);
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import.createdCount).toBe(1);
    expect(ap.body.import.skipped).toEqual([expect.objectContaining({ row: 3, message: expect.stringContaining('表里第 2 行') })]);
    expect(await row('SD002')).toBeUndefined();

    // 第 2 行的条形码已经用在别的物料上：它不导入，说了和它同一样的第 3 行也不导入
    await material('SD009', '占着条码的', { barcode: '6900000000017' });
    const bad = table('丁表二.csv', 'append', ['SD011,同表茶杯,,个,5,6900000000017', 'SD012,同表茶杯,,个,5,']);
    const b1 = await preview(bad);
    const b2 = await preview({ ...bad, sameNames: [pick(b1.sameNames[0]!, 'SD011')] });
    expect(rowsOf(b2.failed)).toEqual([2, 3]);
    expect(b2.failed[1]!.message).toContain('第 2 行有问题没导入');
  });
  await step('条形码和同名的那一样相同：先问是不是同一样，说不是才报条形码重复', async () => {
    await material('SE001', '带码矿泉水', { barcode: '6900000000024' });
    const body = table('戊表.csv', 'append', ['SE002,带码矿泉水,,瓶,2,6900000000024']);
    const pv = await preview(body);
    expect(pv.failed).toEqual([]);
    expect(rowsOf(pv.sameNames)).toEqual([2]);
    const no = await preview({ ...body, sameNames: [pick(pv.sameNames[0]!, null)] });
    expect(no.failed).toEqual([expect.objectContaining({ row: 2, message: expect.stringContaining('条形码') })]);
    // 选了「不是」报了问题，还能改选
    expect(no.sameNames[0]).toMatchObject({ decided: true, same: null });
  });
  await step('自己有问题的行不用选，改好表再导', async () => {
    const pv = await preview(table('己表.csv', 'append', ['SF001,同名浴巾,,,30,']));
    expect(rowsOf(pv.failed)).toEqual([2]);
    expect(pv.sameNames).toEqual([]);
  });
});

test('预览以后变了、重提', async ({ step }) => {
  await step('选了「不是」以后又多一样同名的、选的那一样改了名：都要重新选，不写', async () => {
    const a = await material('SG001', '会变的蜡烛');
    const body = table('庚表.csv', 'append', ['SG010,会变的蜡烛,,个,3,']);
    const pv = await preview(body);
    const kept = { ...body, sameNames: [pick(pv.sameNames[0]!, null)] };
    const same = { ...body, sameNames: [pick(pv.sameNames[0]!, 'SG001')] };
    await material('SG002', '会变的蜡烛');
    const more = await apply(kept);
    expect([more.status, more.body.error.code]).toEqual([422, 'CHOICE_REQUIRED']);
    // 两样都改了名：选的「同一样」对不上了，不能当成新的建
    await ctx.sql`UPDATE materials SET name = '改了名 ' || code WHERE code IN ('SG001', 'SG002')`;
    const gone = await apply(same);
    expect([gone.status, gone.body.error.code]).toEqual([409, 'IMPORT_STALE']);
    expect(await row('SG010')).toBeUndefined();
    expect((await row('SG001'))!.id).toBe(a.id);
  });
  await step('两份表同时导、各有一样同名的：先写的建成，后写的停下来问', async () => {
    const results = await Promise.all([apply(table('辛表一.csv', 'append', ['SH001,同时导的灯泡,,个,3,'])), apply(table('辛表二.csv', 'append', ['SH002,同时导的灯泡,,个,3,']))]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await ctx.sql`SELECT 1 FROM materials WHERE name = '同时导的灯泡'`).toHaveLength(1);
  });
  await step('同一个操作编号原样重提拿回原来那次；换了选择的拒绝；旧页面不带选择的重提也对得上', async () => {
    const body = table('壬表.csv', 'append', ['SI001,改了名 SG001,,个,3,', 'SI002,重提的新品,,个,3,']);
    const pv = await preview(body);
    const chosen = { ...body, sameNames: [pick(pv.sameNames[0]!, 'SG001')] };
    const key = randomUUID();
    const ap = await apply(chosen, key);
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    const again = await apply(chosen, key);
    expect([again.status, again.body.replayed, again.body.import.id]).toEqual([200, true, ap.body.import.id]);
    expect((await apply({ ...body, sameNames: [pick(pv.sameNames[0]!, null)] }, key)).status).toBe(409);

    const plain = table('癸表.csv', 'append', ['SI010,没有同名的,,个,3,']);
    const key2 = randomUUID();
    expect((await apply(plain, key2)).status).toBe(201);
    const replay = await apply({ ...plain, sameNames: [] }, key2);
    expect([replay.status, replay.body.replayed]).toEqual([200, true]);
  });
});

test('带报价的行', async ({ step }) => {
  await step('选了同一样：报价挂在原来那样上、编码用它的；表里前面一行同名的挂在那一行新建的上', async () => {
    const [s] = await ctx.sql<{ id: number; code: string }[]>`
      INSERT INTO suppliers (code, name, admission) VALUES ('GSAME', '同名测试供应商', 'approved') RETURNING id, code`;
    const m = await material('SJ001', '有报价的果汁');
    const until = shiftDate(today, 90);
    const head = '编码,名称,规格,库存单位,供应商编码,未税单价（元）,价格有效期至';
    const body = table('报价表.csv', 'append', [`SJ002,有报价的果汁,,包,${s!.code},8,${until}`, `SJ003,新的果酱,,瓶,,,`, `SJ004,新的果酱,,瓶,${s!.code},9,${until}`], head);
    const pv = await preview(body);
    expect(pv.quotes).toEqual([]);
    expect(rowsOf(pv.sameNames)).toEqual([2, 4]);
    const chosen = { ...body, sameNames: [pick(pv.sameNames[0]!, 'SJ001'), pick(pv.sameNames[1]!, 'SJ003')] };
    const pv2 = await preview(chosen);
    expect(pv2.quotes.map((q) => [q.row, q.skuCode, q.existingMaterial])).toEqual([
      [2, 'SJ001-GSAME', true],
      [4, 'SJ003-GSAME', false],
    ]);
    const ap = await apply(chosen);
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 1, quoteCount: 2, quoteLost: [] });
    const jam = await row('SJ003');
    const quotes = await ctx.sql<{ skuCode: string; materialId: number }[]>`SELECT sku_code, material_id FROM mall_skus WHERE supplier_id = ${s!.id} ORDER BY sku_code`;
    expect(quotes.map((q) => [q.skuCode, Number(q.materialId)])).toEqual([
      ['SJ001-GSAME', m.id],
      ['SJ003-GSAME', jam!.id],
    ]);
  });
});

test('全部覆盖', async ({ step }) => {
  await step('没选：原来那样先不列进要停用的；选同一样：按表更新、改成表里的编码、库存跟着它；选不是：照建，原来那样停用', async () => {
    const a = await material('SK001', '覆盖的茶叶', { specification: '500g' });
    const b = await material('SK002', '覆盖的咖啡');
    const opening = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docDate: today,
      docType: 'opening',
      approveNow: true,
      lines: [{ materialId: a.id, qtyMilli: 5000 }],
    });
    expect(opening.status, JSON.stringify(opening.body)).toBe(201);
    // 第 4 行编码对上的就是 SK003，第 5 行又写了一次同名的
    await material('SK003', '覆盖的糖');
    const body = table('全部覆盖.csv', 'replace', ['SK101,覆盖的茶叶,500G,包,66,', 'SK102,覆盖的咖啡,,包,80,', 'SK003,覆盖的糖,,包,5,', 'SK103,覆盖的糖,,包,6,', 'SK104,覆盖的茶叶,500g,包,67,']);
    const pv = await preview(body);
    expect(rowsOf(pv.sameNames)).toEqual([2, 3, 5, 6]);
    expect(pv.sameNames[2]!.matches).toEqual([expect.objectContaining({ code: 'SK003', existing: true, row: 4 })]);
    const off = pv.deactivate.map((d) => d.code);
    expect(off).not.toContain('SK001');
    expect(off).not.toContain('SK002');

    const [tea, coffee, sugar, tea2] = pv.sameNames;
    const chosen = { ...body, sameNames: [pick(tea!, 'SK001'), pick(coffee!, null), pick(sugar!, 'SK003'), pick(tea2!, 'SK001')] };
    const pv2 = await preview(chosen);
    expect(pv2.updates).toEqual([
      { row: 2, code: 'SK101', name: '覆盖的茶叶', from: 'SK001' },
      { row: 4, code: 'SK003', name: '覆盖的糖', from: null },
    ]);
    expect(pv2.ready.map((r) => r.code)).toEqual(['SK102']);
    expect(rowsOf(pv2.skipped)).toEqual([5, 6]);
    expect(pv2.deactivate.map((d) => d.code)).toContain('SK002');
    expect(pv2.deactivate.map((d) => d.code)).not.toContain('SK001');

    const ap = await apply(chosen);
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 1, updatedCount: 2, renamedCount: 1 });
    expect(await row('SK101')).toMatchObject({ id: a.id, active: true, refPriceCents: 6600, stockMilli: 5000, formerCodes: ['SK001'] });
    expect(await row('SK001')).toBeUndefined();
    expect(await row('SK102')).toMatchObject({ active: true });
    expect(await row('SK002')).toMatchObject({ id: b.id, active: false });
    expect(await row('SK103')).toBeUndefined();
  });
  await step('同名的那一行自己有别的问题（条形码被别的物料占着）：不用选，对上的那一样保留不停用', async () => {
    await material('SL001', '覆盖的蜂蜜');
    await material('SL002', '占条码的瓶子', { barcode: '6900000000031' });
    const pv = await preview(table('全部覆盖二.csv', 'replace', ['SL101,覆盖的蜂蜜,,瓶,20,6900000000031']));
    expect(rowsOf(pv.failed)).toEqual([2]);
    expect(pv.sameNames).toEqual([]);
    const off = pv.deactivate.map((d) => d.code);
    expect(off).toContain('SL002');
    expect(off).not.toContain('SL001');
  });
});

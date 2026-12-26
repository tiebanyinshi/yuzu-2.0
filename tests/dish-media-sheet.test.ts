// 电子菜单第 E1 批「菜品图文」批量上传（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 5 节、第 14 节验收要点，MU4、MU14、MU15、MU17、MU28）：
//   · 照片按 SKU 编码、按菜名都对得上；两个同名的菜按菜名对不上、列出来；表里不存在的编码整行不收；SKU 一道都没多；空格子不动原来的；
//   · 预览只读；生效在锁里重算，预览以后别人改过这几道菜回 IMPORT_CHANGED；原样重提拿回原结果、不多改一次；同编号换内容拒绝；
//   · 设计师（只有「维护电子菜单」）能传；什么权限都没有的拒绝。英文齐、长菜名、照片文件名三条规则在 dish-media-rules.test.ts（不要数据库）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { slotKey } from '../src/shared/dining';
import type { DishesBoard } from '../src/shared/dishes';
import type { DishMediaSheetPlan } from '../src/shared/dish-media-sheet';
import { syncProductLibrary } from '../src/server/modules/product-library/sync';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
// 另一张（内容不同，图片表按内容去重）
const PNG2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

let ctx: TestContext;
let designer: string;
const item: Record<string, number> = {};
const code: Record<string, string> = {};

const board = async () => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
const dishRow = async (id: number) => (await board()).dishes.find((d) => d.id === id)!;
const upload = async (cookie: string, data = PNG) => (await api(ctx.app, cookie, 'POST', '/api/dining/dishes/images', { mime: 'image/png', data })).body.id as number;
const csvOf = (rows: string[][]) => rows.map((r) => r.join(',')).join('\n');
const HEAD = ['SKU 编码', '菜名', '平板上的菜名', '英文名', '菜名后的小字', '小字英文', '介绍', '介绍英文', '口味标签', '口味标签英文', '单位英文'];
const preview = (cookie: string, body: Record<string, unknown>) => api<DishMediaSheetPlan>(ctx.app, cookie, 'POST', '/api/dining/dishes/media-sheet/preview', body);
const apply = (cookie: string, body: Record<string, unknown>) => api(ctx.app, cookie, 'POST', '/api/dining/dishes/media-sheet/apply', body);
const dishCount = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM service_items WHERE station_id IS NOT NULL`)[0]!.n);

beforeAll(async () => {
  ctx = await setup();
  for (const [name, price] of [
    ['红烧肉', 5800],
    ['清炒时蔬', 2200],
    ['柠檬茶', 1800],
    ['柠檬茶二', 1900],
  ] as const) {
    item[name] = await addItem(ctx, { name, category: '午餐', price });
  }
  // 两道同名的菜（MU15：按菜名对不上，要用编码）
  await ctx.sql`UPDATE service_items SET name = '柠檬茶' WHERE id = ${item['柠檬茶二']!}`;
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '厨房' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '厨房').id;
  await mapItems(
    ctx,
    Object.values(item).map((id) => ({ id, stationId })),
  );
  await syncProductLibrary(ctx.sql);
  for (const [n, id] of Object.entries(item)) {
    const [row] = await ctx.sql<{ skuCode: string }[]>`SELECT sku_code FROM product_skus WHERE source_kind = 'service_item' AND source_key = ${String(id)}`;
    code[n] = row!.skuCode;
  }
  await createStaff(ctx.sql, { username: 'artist', displayName: '设计师', role: 'designer', password: PASSWORD, mustChangePassword: false });
  const m = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/permissions')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/permissions', { roles: { designer: [...m.effective.designer, 'emenu.manage'] } })).status).toBe(200);
  designer = await login(ctx.app, 'artist');
});

afterAll(async () => {
  await ctx?.close();
});

test('批量上传（MU4、MU28）', async ({ step }) => {
  await step('预览：按编码、按菜名都对得上；同名按菜名对不上；不存在的编码整行不收；空格子不动；预览不改库', async () => {
    const pork = item['红烧肉']!;
    // 先给红烧肉一段已有的英文介绍：表里空着的这一格不能被清掉
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${pork}/media`, {
          clientKey: randomUUID(),
          rev: (await dishRow(pork)).rev,
          intro: '慢炖两小时',
          introEn: 'Slow braised for two hours',
        })
      ).status,
    ).toBe(200);
    const img = await upload(designer);
    const big = await upload(designer, PNG2);
    const csv = csvOf([
      HEAD,
      [code['红烧肉']!, '红烧肉', '', 'Braised Pork', '', '', '', '', '招牌/微辣', 'Signature/Mild', ''],
      ['', '清炒时蔬', '', 'Seasonal Greens', '', '', '', '', '', '', ''],
      ['CP999999', '不存在的菜', '', 'Ghost', '', '', '', '', '', '', ''],
      ['', '柠檬茶', '', 'Lemon Tea', '', '', '', '', '', '', ''],
      [code['清炒时蔬']!, '红烧肉', '', 'Wrong', '', '', '', '', '', '', ''],
    ]);
    const before = await dishCount();
    const r = await preview(designer, {
      fileName: '图文表.csv',
      csv,
      photos: [
        { fileName: `${code['红烧肉']}.jpg`, imageId: img },
        { fileName: '清炒时蔬-大图.jpg', imageId: big },
        { fileName: '柠檬茶.jpg', imageId: img },
        { fileName: '新菜.jpg', imageId: img },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const byName = Object.fromEntries(r.body.changes.map((c) => [c.name, c]));
    expect(byName['红烧肉']!.fields).toEqual(['英文名', '口味标签', '口味标签英文', '主图']);
    expect(byName['红烧肉']!.code).toBe(code['红烧肉']);
    expect(byName['红烧肉']!.englishGaps).toEqual([]);
    expect(byName['清炒时蔬']!.fields).toEqual(['英文名', '详情大图']);
    const rejects = r.body.rejects.map((x) => `${x.row ?? x.fileName}:${x.message}`);
    expect(rejects.some((x) => x.startsWith('4:') && x.includes('CP999999') && x.includes('不新建'))).toBe(true);
    expect(rejects.some((x) => x.startsWith('5:') && x.includes('有 2 道菜都叫「柠檬茶」'))).toBe(true);
    expect(rejects.some((x) => x.startsWith('6:') && x.includes('对不上'))).toBe(true);
    expect(rejects.some((x) => x.startsWith('柠檬茶.jpg:') && x.includes('SKU 编码'))).toBe(true);
    expect(rejects.some((x) => x.startsWith('新菜.jpg:') && x.includes('不新建'))).toBe(true);
    // 预览只读
    expect((await dishRow(pork)).nameEn ?? '').toBe('');

    // 生效：只改对得上的两道；英文介绍（表里空着）没被清掉；菜一道都没多
    const key = randomUUID();
    const body = {
      clientKey: key,
      planHash: r.body.planHash,
      fileName: '图文表.csv',
      csv,
      photos: [
        { fileName: `${code['红烧肉']}.jpg`, imageId: img },
        { fileName: '清炒时蔬-大图.jpg', imageId: big },
        { fileName: '柠檬茶.jpg', imageId: img },
        { fileName: '新菜.jpg', imageId: img },
      ],
    };
    const done = await apply(designer, body);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ changed: 2, rejected: 5, replayed: false });
    const p = await dishRow(pork);
    expect([p.nameEn, p.media.attrs, p.media.attrsEn, p.imageId, p.media.intro, p.media.introEn]).toEqual([
      'Braised Pork',
      ['招牌', '微辣'],
      ['Signature', 'Mild'],
      img,
      '慢炖两小时',
      'Slow braised for two hours',
    ]);
    const v = await dishRow(item['清炒时蔬']!);
    expect([v.nameEn, v.media.detailImageId]).toEqual(['Seasonal Greens', big]);
    expect(await dishCount()).toBe(before);

    // 原样重提：拿回原结果，不多改；同编号换内容拒绝
    const again = await apply(designer, body);
    expect([again.status, again.body.replayed, again.body.changed]).toEqual([200, true, 2]);
    expect((await apply(designer, { ...body, fileName: '别的.csv' })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 设计师能查回这一类的编号
    expect((await api(ctx.app, designer, 'GET', `/api/dining/dishes/ops/${key}?type=media_bulk`)).status).toBe(200);
    // 同一份再传一次：没有要改的
    const third = await preview(designer, { fileName: '图文表.csv', csv });
    expect(third.body.changes).toEqual([]);
    expect((await apply(designer, { clientKey: randomUUID(), planHash: third.body.planHash, fileName: '图文表.csv', csv })).body.error.code).toBe('IMPORT_NOTHING');
  });
  await step('预览以后有人改了这道菜：生效时对不上，整份不改（IMPORT_CHANGED）', async () => {
    const veg = item['清炒时蔬']!;
    const csv = csvOf([HEAD, [code['清炒时蔬']!, '', '', '', '爽口', 'Crisp', '', '', '', '', '']]);
    const r = await preview(designer, { csv });
    expect(r.body.changes.map((c) => c.name)).toEqual(['清炒时蔬']);
    // 别人在这期间改了它的介绍
    expect(
      (await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${veg}/media`, { clientKey: randomUUID(), rev: (await dishRow(veg)).rev, nameEn: 'Seasonal Greens', intro: '时令' })).status,
    ).toBe(200);
    const stale = await apply(designer, { clientKey: randomUUID(), planHash: r.body.planHash, csv });
    expect(stale.body.error.code).toBe('IMPORT_CHANGED');
    expect((await dishRow(veg)).media.tagline).toBe('');
  });
  await step('设计师能改平板上的菜名（MU17）；没有任何权限的拒绝；只传照片也行', async () => {
    const pork = item['红烧肉']!;
    const csv = csvOf([HEAD, [code['红烧肉']!, '', '招牌红烧肉', '', '', '', '', '', '', '', '']]);
    const r = await preview(designer, { csv });
    expect(r.body.changes[0]!.fields).toEqual(['平板上的菜名']);
    expect((await apply(designer, { clientKey: randomUUID(), planHash: r.body.planHash, csv })).status).toBe(200);
    expect((await dishRow(pork)).media.menuName).toBe('招牌红烧肉');
    expect((await preview(ctx.clerk, { csv })).status).toBe(403);
    const img = await upload(designer, PNG2);
    const photos = [{ fileName: '招牌红烧肉-大图.jpg', imageId: img }];
    // 照片只认 SKU 编码与菜名（平板上的菜名不算）
    const only = await preview(designer, { photos });
    expect(only.body.rejects.map((x) => x.message)).toEqual([expect.stringContaining('对不上')]);
    const byCode = await preview(designer, { photos: [{ fileName: `${code['红烧肉']}-大图.jpg`, imageId: img }] });
    expect(byCode.body.changes[0]!.fields).toEqual(['详情大图']);
  });
});

describe('中文单位挪进菜品编辑（MU33）', () => {
  it('编辑带单位：改了记下来、平板读得到；不带的不改；主图原样带回不被清掉', async () => {
    const pork = item['红烧肉']!;
    const d = await dishRow(pork);
    expect(d.imageId).not.toBeNull();
    const fields = { name: d.name, category: d.category, slot: slotKey(d), stationId: d.stationId, imageId: d.imageId, methods: d.methods, addons: [], combo: [] };
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${pork}`, { clientKey: randomUUID(), rev: d.rev, ...fields, unit: '份' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await dishRow(pork);
    expect([after.unit, after.imageId]).toEqual(['份', d.imageId]);
    // 不带单位的（升级前的页面）：不改
    const again = await api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${pork}`, { clientKey: randomUUID(), rev: after.rev, ...fields, name: '红烧肉' });
    expect(again.status).toBe(200);
    expect((await dishRow(pork)).unit).toBe('份');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${pork}`, { clientKey: randomUUID(), rev: after.rev, ...fields, unit: '一二三四五' })).status).toBe(400);
  });
});

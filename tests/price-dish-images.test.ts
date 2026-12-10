// 品牌部新菜单（docs/PRICE_CATALOG.md 第 11 节，迁移 922–923）：四张零点工作表、中英两行的名称与分类、WPS「嵌入单元格」图片。
// 图片按每一格自己的图片编号对回这一行，不按先后（合成表里故意让图片的先后与行的先后对不上）；没上传的图不能导；
// 勾了「覆盖餐厅原有的菜」切换生效时，图片、英文名、单位写到收银项目（菜品）与电子菜单，餐厅里没对上的菜下架（酒水不动）。
// 用合成的小表，不放门店的原表。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zip } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { parsePriceCatalog, splitZhEn } from '../src/server/modules/price-catalog/parse';
import type { PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { DishesBoard } from '../src/shared/dishes';
import type { EmenuReplaceResult } from '../src/shared/emenu';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

type Cell = string | number | null;
/** 1×1 的 PNG 后面补几个字节：内容各不相同，去重时算不同的图 */
const png = (n: number) => Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(n, n)]);

/** WPS 存的样子：几张工作表，图片格写 DISPIMG 公式，cellimages.xml 里按图片编号找到 media 下的文件 */
function brandBook(sheets: { name: string; rows: Cell[][] }[], images: Record<string, { file: string; data: Buffer }>): Buffer {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const cell = (r: number, c: number, v: Cell) => {
    const ref = `${String.fromCharCode(65 + c)}${r}`;
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    if (typeof v === 'string' && v.startsWith('ID_')) return `<c r="${ref}" t="str"><f>_xlfn.DISPIMG("${v}",1)</f><v>=DISPIMG("${v}",1)</v></c>`;
    return v ? `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>` : '';
  };
  const ws = (rows: Cell[][]) => `<worksheet><sheetData>${rows.map((row, i) => `<row r="${i + 1}">${row.map((v, c) => cell(i + 1, c, v)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const ids = Object.keys(images);
  const ci = `<etc:cellImages xmlns:etc="x" xmlns:xdr="y" xmlns:a="z" xmlns:r="w">${ids
    .map((n, i) => `<etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 1}" name="${n}"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/></xdr:blipFill></xdr:pic></etc:cellImage>`)
    .join('')}</etc:cellImages>`;
  const ciRels = `<Relationships>${ids.map((n, i) => `<Relationship Id="rId${i + 1}" Target="media/${images[n]!.file}"/>`).join('')}</Relationships>`;
  return zip([
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(`<workbook xmlns:r="w"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(`<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`),
    },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(ws(s.rows)) })),
    { name: 'xl/cellimages.xml', data: Buffer.from(ci) },
    { name: 'xl/_rels/cellimages.xml.rels', data: Buffer.from(ciRels) },
    ...ids.map((n) => ({ name: `xl/media/${images[n]!.file}`, data: images[n]!.data, store: true })),
  ]);
}

const HEAD: Cell[] = ['序号', '菜品分类', '图片', '菜品名称', '售价', '单位', '成本'];
// 图片编号与文件名故意与行的先后对不上：按先后配会全部错位
const IMAGES = {
  ID_ABALONE: { file: 'image9.png', data: png(1) },
  ID_PORRIDGE: { file: 'image2.png', data: png(2) },
  ID_PIGEON: { file: 'image7.png', data: png(3) },
  ID_NOODLE: { file: 'image1.png', data: png(4) },
};
const sheets = [
  // 工作表的先后也故意打乱：按标题认餐段，照 2 楼、早、午、晚排
  {
    name: '晚餐零点',
    rows: [
      ['晚餐零点菜品'],
      HEAD,
      [1, '中式零点\nChinese Dishes', 'ID_ABALONE', '蚝皇扣鲍鱼\nAbalone with Oyster Sauce', 238, '位', 80],
      [2, null, 'ID_NOODLE', '红烧肥肠面\nBraised Pork Intestine Noodles', 58, '碗'],
    ],
  },
  {
    name: '餐厅零点菜单',
    rows: [['2楼餐厅零点菜品'], HEAD, [1, '中餐零点\nChinese À La Carte', 'ID_ABALONE', '蚝皇扣鲍鱼\nAbalone with Oyster Sauce', null, '位']],
  },
  {
    name: '早餐零点',
    rows: [['早餐零点菜品'], HEAD, [1, '粥品\nCongee', 'ID_PORRIDGE', '生滚牛肉粥\nBeef Congee', 38, '份'], [2, null, null, '有机豌豆苗\nOrganic Pea Shoots', 28, '份']],
  },
  {
    name: '午餐零点',
    rows: [['午餐零点菜品'], HEAD, [1, '中式零点\nChinese Dishes', 'ID_PIGEON', '玻璃脆皮妙龄乳鸽\nCrispy Roast Pigeon', 168, '只']],
  },
  // 成本卡这类不是零点菜品的表：不读
  { name: '西厨房零点成本卡', rows: [['西厨房零点成本卡'], ['品名', '用量'], ['黄油', 10]] },
];

const previewOf = async (xlsx: Buffer, extra: object = {}) =>
  api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '厨房零点总表_中英对照.xlsx', xlsxBase64: xlsx.toString('base64'), sheet: 'dish', ...extra });

describe('品牌部新菜单：中英、单元格图片、覆盖原有的菜', () => {
  it('中英两行拆开：带中文的行是中文名，不带的是英文名；只有一行的整行是中文名', () => {
    expect(splitZhEn('蚝皇扣鲍鱼\nAbalone with Oyster Sauce')).toEqual({ zh: '蚝皇扣鲍鱼', en: 'Abalone with Oyster Sauce' });
    expect(splitZhEn('Mini牛肉汉堡\nMini Beef Burger')).toEqual({ zh: 'Mini牛肉汉堡', en: 'Mini Beef Burger' });
    expect(splitZhEn('生滚牛肉粥')).toEqual({ zh: '生滚牛肉粥', en: '' });
  });

  it('读表：四张零点表按餐段排，每道菜的图按这一格自己的图片编号对上（不按先后）；没图的提醒；图片编号找不到报错', () => {
    const book = readXlsx(brandBook(sheets, IMAGES));
    const p = parsePriceCatalog(book, { only: 'dish', fileName: 'x.xlsx' });
    expect(p.entries.map((e) => [e.section, e.category, e.categoryEn, e.name, e.nameEn, e.priceCents, e.unit, e.imageRef, e.sourceRow])).toEqual([
      ['2楼零点', '中式零点', 'Chinese À La Carte', '蚝皇扣鲍鱼', 'Abalone with Oyster Sauce', null, '位', 'xl/media/image9.png', 3],
      ['早餐', '粥品', 'Congee', '生滚牛肉粥', 'Beef Congee', 3800, '份', 'xl/media/image2.png', 3],
      ['早餐', '粥品', 'Congee', '有机豌豆苗', 'Organic Pea Shoots', 2800, '份', null, 4],
      ['午餐', '中式零点', 'Chinese Dishes', '玻璃脆皮妙龄乳鸽', 'Crispy Roast Pigeon', 16800, '只', 'xl/media/image7.png', 3],
      ['晚餐', '中式零点', 'Chinese Dishes', '蚝皇扣鲍鱼', 'Abalone with Oyster Sauce', 23800, '位', 'xl/media/image9.png', 3],
      ['晚餐', '中式零点', 'Chinese Dishes', '红烧肥肠面', 'Braised Pork Intestine Noodles', 5800, '碗', 'xl/media/image1.png', 4],
    ]);
    // 提醒写明是哪张工作表的哪一行
    expect(p.issues.find((i) => i.field === '图片')).toMatchObject({ sheet: '早餐零点', row: 4, level: 'warning' });
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);

    const broken = sheets.map((s) => (s.name === '午餐零点' ? { ...s, rows: [s.rows[0]!, HEAD, [1, '中式零点', 'ID_NOWHERE', '玻璃脆皮妙龄乳鸽', 168, '只']] } : s));
    const q = parsePriceCatalog(readXlsx(brandBook(broken, IMAGES)), { only: 'dish', fileName: 'x.xlsx' });
    expect(q.issues.find((i) => i.level === 'error')).toMatchObject({ sheet: '午餐零点', row: 3, field: '图片' });
  });

  it('导入：图没传完不能导；按路径传好以后预览带图片编号；勾「覆盖」切换生效，图片、英文、单位写到菜品，餐厅里没对上的菜下架、酒水不动', async () => {
    // 餐厅原有的菜（不在新菜单里）与一瓶酒
    const [station] = await ctx.sql<{ id: number }[]>`INSERT INTO kitchen_stations (name) VALUES ('合成热菜') RETURNING id`;
    const [old] = await ctx.sql<{ id: number }[]>`
      INSERT INTO service_items (name, category, price, station_id, dining_outlet, dining_group) VALUES ('合成旧菜·干炒牛河', '餐饮', 4800, ${station!.id}, 'restaurant', '餐饮') RETURNING id`;
    const [wine] = await ctx.sql<{ id: number }[]>`
      INSERT INTO service_items (name, category, price, station_id, dining_outlet, dining_group) VALUES ('合成红酒', '酒水', 38800, ${station!.id}, 'restaurant', '酒水') RETURNING id`;

    const xlsx = brandBook(sheets, IMAGES);
    const first = await previewOf(xlsx);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const p1 = first.body as PriceImportPreview & { digest: string };
    expect(p1.imageRefs).toEqual(['xl/media/image9.png', 'xl/media/image2.png', 'xl/media/image7.png', 'xl/media/image1.png']);
    // 没传图就导：拒绝（有图的菜不悄悄没图导进去）
    const early = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
      fileName: 'x.xlsx',
      xlsxBase64: xlsx.toString('base64'),
      sheet: 'dish',
      previewDigest: p1.digest,
      opKey: randomUUID(),
    });
    expect(early.status, JSON.stringify(early.body)).toBe(422);

    // 页面做的事：按路径取出每张图、传上去，记下「路径 → 图片编号」
    const map: Record<string, number> = {};
    for (const img of Object.values(IMAGES)) {
      const up = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/images', { mime: 'image/png', data: img.data.toString('base64') });
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      map[`xl/media/${img.file}`] = (up.body as { id: number }).id;
    }
    // 只传一部分：预览报「还没有上传」
    const partial = (await previewOf(xlsx, { images: { 'xl/media/image9.png': map['xl/media/image9.png'] } })).body as PriceImportPreview;
    expect(partial.issues.filter((i) => i.level === 'error').map((i) => [i.sheet, i.row])).toEqual([
      ['零点菜品价格', 3],
      ['零点菜品价格', 3],
      ['零点菜品价格', 4],
    ]);
    const p2 = (await previewOf(xlsx, { images: map })).body as PriceImportPreview & { digest: string };
    expect(p2.errorCount).toBe(0);
    const imageOf = (section: string, name: string) => p2.entries.find((e) => e.section === section && e.name === name)!.imageId;
    expect(imageOf('晚餐', '红烧肥肠面')).toBe(map['xl/media/image1.png']);
    expect(imageOf('午餐', '玻璃脆皮妙龄乳鸽')).toBe(map['xl/media/image7.png']);
    expect(imageOf('早餐', '有机豌豆苗') ?? null).toBeNull();

    const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
      fileName: 'x.xlsx',
      xlsxBase64: xlsx.toString('base64'),
      sheet: 'dish',
      images: map,
      replaceDishes: true,
      previewDigest: p2.digest,
      opKey: randomUUID(),
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const draft = imp.body as PriceCatalogSet;
    expect(draft.replaceDishes).toBe(true);
    // 只导别的表时不能勾「覆盖」
    const wrong = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
      fileName: 'x.xlsx',
      xlsxBase64: xlsx.toString('base64'),
      sheet: 'massage',
      replaceDishes: true,
      previewDigest: 'a'.repeat(64),
      opKey: randomUUID(),
    });
    expect(wrong.status, JSON.stringify(wrong.body)).toBe(422);

    const act = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { opKey: randomUUID(), draftId: draft.id, countReason: '合成的小表' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);

    const items = await ctx.sql<{ id: number; name: string; active: boolean; dishNameEn: string; dishUnit: string; dishImageId: number | null; catalogKey: string | null }[]>`
      SELECT id, name, active, dish_name_en, dish_unit, dish_image_id, catalog_key FROM service_items WHERE catalog_managed AND active ORDER BY catalog_sort, id`;
    const item = (key: string) => items.find((i) => i.catalogKey?.includes(key))!;
    expect(item('晚餐|中式零点|红烧肥肠面')).toMatchObject({ dishNameEn: 'Braised Pork Intestine Noodles', dishUnit: '碗', dishImageId: map['xl/media/image1.png'] });
    expect(item('晚餐|中式零点|蚝皇扣鲍鱼')).toMatchObject({ dishNameEn: 'Abalone with Oyster Sauce', dishUnit: '位', dishImageId: map['xl/media/image9.png'] });
    expect(item('早餐|粥品|生滚牛肉粥')).toMatchObject({ dishNameEn: 'Beef Congee', dishImageId: map['xl/media/image2.png'] });
    expect(item('午餐|中式零点|玻璃脆皮妙龄乳鸽')).toMatchObject({ dishNameEn: 'Crispy Roast Pigeon', dishUnit: '只', dishImageId: map['xl/media/image7.png'] });
    // 2 楼零点没定价：不建（待定价），图与英文留在价目表条目上
    expect(items.find((i) => i.catalogKey?.includes('2楼零点'))).toBeUndefined();

    const [gone] = await ctx.sql<{ active: boolean }[]>`SELECT active FROM service_items WHERE id = ${old!.id}`;
    const [kept] = await ctx.sql<{ active: boolean }[]>`SELECT active FROM service_items WHERE id = ${wine!.id}`;
    expect(gone!.active).toBe(false);
    expect(kept!.active).toBe(true);

    // 菜品管理看得到英文名与单位
    const board = (await api(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body as DishesBoard;
    const noodle = board.dishes.find((d) => d.id === item('晚餐|中式零点|红烧肥肠面').id);
    expect(noodle).toMatchObject({ nameEn: 'Braised Pork Intestine Noodles', unit: '碗' });

    // 电子菜单初稿：菜带上图、英文名、单位；分类按「餐段·分类」，早午晚带上供应时段
    const gen = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/draft');
    expect(gen.status, JSON.stringify(gen.body)).toBe(200);
    const [ed] = await ctx.sql<{ nameEn: string; unit: string; imageId: number | null; category: string; periods: string[] }[]>`
      SELECT d.name_en, d.unit, d.image_id, c.name AS category, c.periods
      FROM emenu_dishes d JOIN emenu_dish_specs sp ON sp.dish_id = d.id
      JOIN emenu_page_dishes pd ON pd.dish_id = d.id JOIN emenu_pages p ON p.id = pd.page_id JOIN emenu_categories c ON c.id = p.category_id
      WHERE sp.item_id = ${item('晚餐|中式零点|红烧肥肠面').id}`;
    expect({ ...ed, imageId: Number(ed!.imageId) }).toEqual({
      nameEn: 'Braised Pork Intestine Noodles',
      unit: '碗',
      imageId: map['xl/media/image1.png'],
      category: '晚餐·中式零点',
      periods: ['dinner'],
    });
    const cats = await ctx.sql<{ name: string }[]>`SELECT name FROM emenu_categories ORDER BY sort_order, id`;
    expect(cats.map((c) => c.name)).toEqual(expect.arrayContaining(['早餐·粥品', '午餐·中式零点', '晚餐·中式零点']));
  });

  it('电子菜单按价目表覆盖：表里每道菜一一对应（名称、英文、图片照表，表里没图的清掉），按餐段·分类带图排；表外的餐厅菜撤下、酒水不动；再点一次什么都不变', async () => {
    const itemOf = async (name: string) => Number((await ctx.sql<{ id: number }[]>`SELECT id FROM service_items WHERE name = ${name} AND active ORDER BY id DESC LIMIT 1`)[0]!.id);
    const dishOfItem = async (itemId: number) =>
      (
        await ctx.sql<{ id: number; name: string; nameEn: string; unit: string; imageId: number | null; active: boolean }[]>`
        SELECT d.id, d.name, d.name_en, d.unit, d.image_id, d.active FROM emenu_dishes d JOIN emenu_dish_specs sp ON sp.dish_id = d.id WHERE sp.item_id = ${itemId}`
      )[0];
    const noodle = await itemOf('红烧肥肠面');
    const congee = await itemOf('生滚牛肉粥');
    const pea = await itemOf('有机豌豆苗');
    const [station] = await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_stations WHERE name = '合成热菜'`;
    const wine = await itemOf('合成红酒');
    const [staff] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff ORDER BY id LIMIT 1`;
    const by = staff!.id;
    // 电子菜单里被改过的样子：肥肠面换了名字、英文、图；豌豆苗配了一张表里没有的图
    const [stray] = await ctx.sql<{ id: number }[]>`SELECT id FROM emenu_images ORDER BY id LIMIT 1`;
    const noodleDish = (await dishOfItem(noodle))!;
    await ctx.sql`UPDATE emenu_dishes SET name = '旧名字', name_en = 'Old Name', image_id = ${stray!.id} WHERE id = ${noodleDish.id}`;
    const peaDish = (await dishOfItem(pea))!;
    await ctx.sql`UPDATE emenu_dishes SET image_id = ${stray!.id} WHERE id = ${peaDish.id}`;
    // 粥和一个「小份」并成一道菜（大小份）：粥要拆出来另成一道，剩下的小份不在表里、撤下
    const [small] = await ctx.sql<{ id: number }[]>`
      INSERT INTO service_items (name, category, price, station_id, dining_outlet, dining_group) VALUES ('合成小份粥', '餐饮', 1800, ${station!.id}, 'restaurant', '餐饮') RETURNING id`;
    await ctx.sql`DELETE FROM emenu_dish_specs WHERE item_id = ${congee}`;
    const [combo] = await ctx.sql<{ id: number }[]>`INSERT INTO emenu_dishes (name, created_by, updated_by) VALUES ('合成粥（大小份）', ${by}, ${by}) RETURNING id`;
    await ctx.sql`INSERT INTO emenu_dish_specs (dish_id, item_id, label, sort_no) VALUES (${combo!.id}, ${congee}, '大份', 0), (${combo!.id}, ${small!.id}, '小份', 1)`;
    // 原来的「餐饮」分类里的旧菜（不在表里）、「酒水」分类里的红酒
    const [oldCat] = await ctx.sql<{ id: number }[]>`INSERT INTO emenu_categories (name, created_by, updated_by) VALUES ('合成餐饮', ${by}, ${by}) RETURNING id`;
    const [oldDish] = await ctx.sql<{ id: number }[]>`INSERT INTO emenu_dishes (name, created_by, updated_by) VALUES ('合成旧菜', ${by}, ${by}) RETURNING id`;
    const [oldItem] = await ctx.sql<{ id: number }[]>`SELECT id FROM service_items WHERE name = '合成旧菜·干炒牛河'`;
    await ctx.sql`INSERT INTO emenu_dish_specs (dish_id, item_id) VALUES (${oldDish!.id}, ${oldItem!.id})`;
    const [oldPage] = await ctx.sql<{ id: number }[]>`INSERT INTO emenu_pages (category_id, sort_no, layout) VALUES (${oldCat!.id}, 0, 'list_text') RETURNING id`;
    await ctx.sql`INSERT INTO emenu_page_dishes (page_id, slot_no, dish_id) VALUES (${oldPage!.id}, 0, ${oldDish!.id}), (${oldPage!.id}, 1, ${combo!.id})`;
    let wineDish = await dishOfItem(wine);
    if (!wineDish) {
      const [d] = await ctx.sql<{ id: number }[]>`INSERT INTO emenu_dishes (name, created_by, updated_by) VALUES ('合成红酒', ${by}, ${by}) RETURNING id`;
      await ctx.sql`INSERT INTO emenu_dish_specs (dish_id, item_id) VALUES (${d!.id}, ${wine})`;
      wineDish = (await dishOfItem(wine))!;
    }
    const [wineCat] = await ctx.sql<{ id: number }[]>`INSERT INTO emenu_categories (name, created_by, updated_by) VALUES ('合成酒水', ${by}, ${by}) RETURNING id`;
    const [winePage] = await ctx.sql<{ id: number }[]>`INSERT INTO emenu_pages (category_id, sort_no, layout) VALUES (${wineCat!.id}, 0, 'list_text') RETURNING id`;
    await ctx.sql`INSERT INTO emenu_page_dishes (page_id, slot_no, dish_id) VALUES (${winePage!.id}, 0, ${wineDish.id})`;

    // 没有「维护电子菜单」的不能覆盖
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/emenu/replace')).status).toBe(403);
    const imageIdOf = async (file: string) => Number((await ctx.sql<{ id: number }[]>`SELECT image_id AS id FROM price_catalog_entries WHERE image_id IS NOT NULL AND name = ${file}`)[0]!.id);
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/replace');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const res = (r.body as { replaced: EmenuReplaceResult }).replaced;
    // 能点的 5 道（2 楼那道待定价，进不了）
    expect(res).toMatchObject({ dishes: 5, pendingPrice: 1, notBuilt: [] });
    expect(res.created).toBe(1);

    // 名称、英文、图片照表；表里没图的清掉
    expect(await dishOfItem(noodle)).toMatchObject({ id: noodleDish.id, name: '红烧肥肠面', nameEn: 'Braised Pork Intestine Noodles', unit: '碗', active: true });
    expect(Number((await dishOfItem(noodle))!.imageId)).toBe(await imageIdOf('红烧肥肠面'));
    expect(await dishOfItem(pea)).toMatchObject({ name: '有机豌豆苗', nameEn: 'Organic Pea Shoots', imageId: null, active: true });
    const congeeDish = (await dishOfItem(congee))!;
    expect(congeeDish).toMatchObject({ name: '生滚牛肉粥', nameEn: 'Beef Congee', active: true });
    expect(congeeDish.id).not.toBe(combo!.id);
    // 表外的：旧菜、剩下小份的那道停用并撤出菜单页，「合成餐饮」一页不剩、停用；红酒不动
    const state = async (id: number) =>
      (
        await ctx.sql<{ active: boolean; placed: boolean }[]>`
      SELECT active, EXISTS (SELECT 1 FROM emenu_page_dishes WHERE dish_id = ${id}) AS placed FROM emenu_dishes WHERE id = ${id}`
      )[0];
    expect(await state(oldDish!.id)).toEqual({ active: false, placed: false });
    expect(await state(combo!.id)).toEqual({ active: false, placed: false });
    expect(await state(wineDish.id)).toEqual({ active: true, placed: true });
    expect((await ctx.sql<{ active: boolean }[]>`SELECT active FROM emenu_categories WHERE id = ${oldCat!.id}`)[0]!.active).toBe(false);
    expect((await ctx.sql<{ active: boolean }[]>`SELECT active FROM emenu_categories WHERE id = ${wineCat!.id}`)[0]!.active).toBe(true);

    // 版面：表里的分类在最前面、照表的先后，「三菜 · 等宽」每道带图，早午晚带供应时段；表里的每道菜只出现一次
    const placed = await ctx.sql<{ category: string; periods: string[]; layout: string; sortNo: number; slotNo: number; name: string }[]>`
      SELECT c.name AS category, c.periods, p.layout, p.sort_no, pd.slot_no, d.name
      FROM emenu_categories c JOIN emenu_pages p ON p.category_id = c.id JOIN emenu_page_dishes pd ON pd.page_id = p.id JOIN emenu_dishes d ON d.id = pd.dish_id
      WHERE c.active AND c.name LIKE '%·%' ORDER BY c.sort_order, c.id, p.sort_no, pd.slot_no`;
    expect(placed.map((x) => [x.category, x.periods, x.layout, x.name])).toEqual([
      ['早餐·粥品', ['breakfast'], 'trio_row', '生滚牛肉粥'],
      ['早餐·粥品', ['breakfast'], 'trio_row', '有机豌豆苗'],
      ['午餐·中式零点', ['lunch'], 'trio_row', '玻璃脆皮妙龄乳鸽'],
      ['晚餐·中式零点', ['dinner'], 'trio_row', '蚝皇扣鲍鱼'],
      ['晚餐·中式零点', ['dinner'], 'trio_row', '红烧肥肠面'],
    ]);
    const firstCats = await ctx.sql<{ name: string }[]>`SELECT name FROM emenu_categories WHERE active ORDER BY sort_order, id LIMIT 3`;
    expect(firstCats.map((c) => c.name)).toEqual(['早餐·粥品', '午餐·中式零点', '晚餐·中式零点']);

    // 再点一次：结果一样，什么都不改
    const again = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/replace')).body as { replaced: EmenuReplaceResult };
    expect(again.replaced).toMatchObject({ dishes: 5, created: 0, updated: 0, retired: 0 });
  });
});

// 品牌部新菜单（docs/PRICE_CATALOG.md 第 11 节，迁移 990–991）：四张零点工作表、中英两行的名称与分类、WPS「嵌入单元格」图片。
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
});

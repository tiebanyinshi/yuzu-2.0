// 「批量导入商品图」下载的模板（店主 2026-12-27）：在用的物料已经列好（编码、名称、规格、分类），不用自己抄编码，只往后面几格放图。
// 还没有图的排在前面，导完一批再下一份，剩下没图的又在最上面。没放图的行导入时跳过。

import { SHOP_MAX_MATERIAL_IMAGES } from '@shared/shop';
import type { Db } from '../db';
import { colName, type WbCell } from '../lib/xlsx';
import { writeWorkbook } from '../spreadsheets/run';

const HEAD_ROW = 3;
const INFO_COLUMNS = ['物料编码', '物料名称', '规格型号', '分类', '现有几张'];

const GUIDE: [string, string][] = [
  ['怎么放图', '用 WPS 打开。点中这样物料的「图片1（封面）」那一格，选「插入 → 图片」，插入方式选「嵌入单元格」。'],
  ['图片要嵌进格子', '浮在格子上面的图片读不进来，导入时会写明是第几行。'],
  ['放几张', `一样物料最多 ${SHOP_MAX_MATERIAL_IMAGES} 张，图片1 是封面，后面几格是第 2 张起。只有一张就只放图片1。`],
  ['图片多大', '每张不超过 1 MB，JPEG、PNG、WebP 都行。整个文件不超过 10 MB，图多就分几份导。'],
  ['不放图的行', '空着就行，不用删。导入时跳过，这样物料原来的图不变。'],
  ['找物料', '表头有筛选箭头，可以按分类筛。还没有图的排在最前面。'],
  ['分几次导', '导完一批再下载一次模板，剩下没图的又排在最前面。'],
  ['表里没有的物料', '先在「信息管理 → SKU 维护」建好，再下载一次模板。停用的物料不在表里。'],
];

export async function shopImageTemplate(db: Db): Promise<Buffer> {
  const materials = await db<{ code: string; name: string; specification: string | null; category: string | null; images: number }[]>`
    SELECT m.code, m.name, m.specification, m.category, count(mi.image_id)::int AS images
    FROM materials m LEFT JOIN material_images mi ON mi.material_id = m.id
    WHERE m.tracked AND m.active GROUP BY m.id ORDER BY count(mi.image_id) > 0, m.code`;
  const images = Array.from({ length: SHOP_MAX_MATERIAL_IMAGES }, (_, i) => (i ? `图片${i + 1}` : '图片1（封面）'));
  const cols = [...INFO_COLUMNS, ...images];
  const [firstImage, last] = [colName(INFO_COLUMNS.length), colName(cols.length - 1)];
  const lastRow = HEAD_ROW + Math.max(materials.length, 1);
  const body = (v: string | number | null): WbCell => ({ v, style: 'body' });
  return writeWorkbook([
    {
      name: '商品图',
      widths: [14, 24, 24, 24, 10, ...images.map(() => 15)],
      merges: [`A1:${last}1`, `A2:${last}2`],
      freezeRows: HEAD_ROW,
      autoFilter: `A${HEAD_ROW}:${last}${lastRow}`,
      active: true,
      rows: [
        { cells: [{ v: '商品图批量导入', style: 'title' }], height: 24 },
        {
          cells: [{ v: '用 WPS 打开，点中图片那一格，选「插入 → 图片 → 嵌入单元格」。没有图的行空着就行，不用删。物料编码不要改。详细的看「填写说明」那一张。', style: 'note' }],
          height: 20,
        },
        { cells: cols.map((v) => ({ v, style: v === INFO_COLUMNS[0] || v === images[0] ? ('required' as const) : ('optional' as const) })) },
        ...materials.map((m) => ({ cells: [m.code, m.name, m.specification, m.category, m.images].map(body), height: 54 })),
      ],
      validations: [{ sqref: `${firstImage}${HEAD_ROW + 1}:${last}${lastRow}`, promptTitle: '放图片', prompt: '插入 → 图片 → 嵌入单元格' }],
    },
    { name: '填写说明', widths: [18, 80], rows: GUIDE.map((g) => ({ cells: g.map(body), height: 34 })) },
  ]);
}

// 商品库与商城 SKU 各有自己的表头写法，定位表头与随后逐行取值要用同一套规则。
import { PRODUCT_SHEET, PRODUCT_TIER_COLUMNS } from '@shared/product-library';
import type { SheetOptions } from '../lib/sheet-read';

/** 规范名 → 表头里可能的写法（去空格、全角括号与斜杠换半角后比，不分大小写） */
const ALIASES: Record<string, string[]> = {
  SKU编码: ['SKU编码', 'SKU', 'SKU编号', '商品编码'],
  物料编码: ['物料编码', '物品编号', 'SCM物品编号', '新物品编号', '物料编号'],
  物料名称: ['物料名称', '物品名称', '商品名称'],
  供应商编码: ['供应商编码', '供应商编号'],
  供应商名称: ['供应商名称', '供应商'],
  '未税单价（元）': ['未税单价（元）', '未税单价', '单价（元）', '单价'],
  '税率（%）': ['税率（%）', '税率'],
  起订量: ['起订量', '最小起订量'],
  '交期（天）': ['交期（天）', '交期'],
  '运费（元）': ['运费（元）', '运费'],
  价格有效期至: ['价格有效期至', '有效期至', '价格有效期', '有效期'],
  适用门店: ['适用门店', '门店'],
  备注: ['备注'],
};
const norm = (s: string) =>
  s
    .replace(/[\s*＊]/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .toUpperCase();
const NORM = Object.fromEntries(Object.entries(ALIASES).map(([k, v]) => [k, v.map(norm)]));
export const columnsOf = (header: string[]) => {
  const normed = header.map(norm);
  const col = new Map<string, number>();
  for (const [name, aliases] of Object.entries(NORM)) {
    const i = aliases.map((a) => normed.indexOf(a)).find((x) => x >= 0);
    if (i !== undefined) col.set(name, i);
  }
  return col;
};
const isHeader = (cells: string[]) => {
  const col = columnsOf(cells);
  return col.has('SKU编码') && (col.has('物料编码') || col.has('物料名称'));
};
export const skuOptions: SheetOptions = {
  findHeader: isHeader,
  headerScan: 12,
  anySheet: true,
  dateColumnsFor: (header) => {
    const i = columnsOf(header).get('价格有效期至');
    return [i === undefined ? null : header[i]];
  },
};

/** 表头认法：去空格，「SKU编码」「sku 编码」都是「SKU 编码」，「资深价」就是「优选价」 */
export function headerKey(h: string): string {
  const k = h.replace(/^[\s*＊]+/, '').trim();
  const flat = k.replace(/\s+/g, '').toUpperCase();
  if (flat === 'SKU编码') return 'SKU 编码';
  if (flat === '资深价') return PRODUCT_TIER_COLUMNS.premium;
  return k;
}

/** 读表：整份导出（四张表）读「商品清单」那一张；只有一张的读第一张认得出表头的 */
export const productOptions: SheetOptions = { sheetName: PRODUCT_SHEET, anySheet: true, findHeader: (cells) => cells.some((c) => ['登记号', 'SKU 编码', '类目编码'].includes(headerKey(c))) };

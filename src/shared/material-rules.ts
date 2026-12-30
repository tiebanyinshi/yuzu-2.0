// 新建一样 SKU 要填齐什么（店主 2026-12-26「新建和导入时需要严格按照里面必填和选填的规则来，如果不对需要提醒」）：
// 照门店《SKU 录入》表「录入示例」写的规则和它「录入检查」那一列的公式。新建 SKU 的页面、接口、按这份表导入共用同一份。
// 修改已有的不拦：以前建的没有领用单位。旧货入库先录后补，也不走这里（docs/OLD_STOCK.md）。

import type { ManageMode } from './material-categories';

/** 《SKU 录入》表的列：必填的表里都要有，每一行都要填。没有「流水号」：编码由系统按小类接着编，不按表格的（店主 2026-12-27，ES79） */
export const SKU_SHEET_REQUIRED = ['商品名称', '规格型号', '建档大类', '建档小类', '库存单位', '采购单位', '采购换算', '领用单位', '领用换算'] as const;
/** 选填的；后面几样系统没有单独一栏，导入时记进备注 */
export const SKU_SHEET_OPTIONAL = [
  '参考采购价',
  '品牌',
  '商品条码',
  '管理类型',
  '启用状态',
  '管理效期',
  '保质期（天）',
  '安全库存',
  '默认供应商',
  '常用部门',
  '默认仓库',
  '是否可售',
  '库存上限',
  '采购周期（天）',
  '最小采购量',
  '会计科目',
  '备注',
] as const;

/** 表里放商品图的几列（WPS「嵌入单元格」的图）；一样物料最多 6 张，和 SHOP_MAX_MATERIAL_IMAGES 一样 */
export const SKU_SHEET_IMAGES = ['商品图1（封面）', '商品图2', '商品图3', '商品图4', '商品图5', '商品图6'] as const;
/** 这一列放的是不是商品图：表头带「图」字，或写的是照片 */
export const isImageHeader = (h: string) => /图|照片|相片/.test(h) && !/图片说明|备注/.test(h);
/** 管法在《SKU 录入》表「管理类型」里怎么写 */
export const MANAGE_MODE_SHEET_NAMES: Record<ManageMode, string> = { consume: '消耗品', linen: '周转用品', durable: '耐用工具', goods: '零售商品' };

/**
 * SKU 维护的两种导出（店主 2026-12-27：两样都要、是两个功能，也都不是「批量导入商品图」的模板）：
 * all 在用的 SKU 全部资料，改完按「按表更新」导回来；no-image 还没有商品图的物料，补上图再导回来
 */
export const MATERIAL_EXPORTS = {
  all: { path: '/api/inventory/material-exports/all', file: 'SKU物料信息', sheet: 'SKU物料信息' },
  'no-image': { path: '/api/inventory/material-exports/no-image', file: '未有商品图物料信息', sheet: '未有商品图' },
} as const;
export type MaterialExportKind = keyof typeof MATERIAL_EXPORTS;
/** 导出才有的一列，另存成 CSV 也认得出 */
export const EXPORTED_IMAGE_COUNT = '现有几张';
/** 是不是系统导出来的表：里面的编码是系统发的，导回来照编码认，不管选哪种方式（ES80） */
export const isExportedSheet = (s: { name?: string; header: readonly string[] }) =>
  Object.values(MATERIAL_EXPORTS).some((e) => e.sheet === s.name?.trim()) || s.header.some((h) => h.trim() === EXPORTED_IMAGE_COUNT);

export interface SkuUnits {
  inventoryUnit: string;
  purchaseUnit: string;
  /** 1 个采购单位合多少库存单位（千分之一）；没填、填得不对是 null */
  purchaseFactorMilli: number | null;
  issueUnit: string;
  issueFactorMilli: number | null;
}
const ONE = 1000;

/** 三种单位和两个换算：都要填；单位一样的换算要对得上 */
export function unitProblems(u: SkuUnits): string[] {
  const [stock, buy, issue] = [u.inventoryUnit, u.purchaseUnit, u.issueUnit].map((v) => v.trim());
  const empty = [
    ['库存单位', stock],
    ['采购单位', buy],
    ['领用单位', issue],
  ].filter(([, v]) => !v);
  const out = empty.length ? [`没填${empty.map(([label]) => label).join('、')}`] : [];
  const factor = (label: string, unit: string | undefined, milli: number | null) => {
    if (milli === null || milli <= 0) out.push(`${label}换算要填大于 0 的数，最多 3 位小数（1 个${label}单位合多少库存单位）`);
    else if (unit && unit === stock && milli !== ONE) out.push(`${label}单位和库存单位一样，${label}换算要填 1`);
  };
  factor('采购', buy, u.purchaseFactorMilli);
  factor('领用', issue, u.issueFactorMilli);
  if (buy && buy === issue && buy !== stock && u.purchaseFactorMilli && u.issueFactorMilli && u.purchaseFactorMilli !== u.issueFactorMilli) out.push('领用单位和采购单位一样，两个换算要相等');
  return out;
}

export interface SkuBasics extends SkuUnits {
  name: string;
  specification: string;
  /** null = 表里没写 */
  expiryTracked: boolean | null;
  shelfLifeDays: number | null;
}

/** 新建时还差什么、哪里不对；没问题是空的。小类和编码另外核对（要看分类表） */
export function skuProblems(m: SkuBasics): string[] {
  const out: string[] = [];
  if (!m.name.trim()) out.push('没填商品名称');
  if (!m.specification.trim()) out.push('没填规格型号（不限规格的写「通用」）');
  out.push(...unitProblems(m));
  if (m.expiryTracked && !m.shelfLifeDays) out.push('管效期的要填保质期天数');
  if (m.expiryTracked === false && m.shelfLifeDays !== null) out.push('不管效期的不用填保质期天数');
  return out;
}

/** 比名称用：全角半角、大小写、空格、括号、乘号的写法不同都算一样 */
export function tidyName(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[×✕✖]/g, '*')
    .replace(/[\s()[\]【】]/g, '');
}

const UNIT_WORDS: Record<string, string> = { kg: '公斤', 千克: '公斤', g: '克', l: '升', ml: '毫升', m: '米' };
const unitKey = (unit: string) => {
  const u = tidyName(unit);
  return UNIT_WORDS[u] ?? u;
};
export const sameUnit = (a: string, b: string) => unitKey(a) === unitKey(b);
/** 按重量、长度记的：可以填小数，新建时留两位小数 */
export const isMeasuredUnit = (unit: string) => ['公斤', '斤', '克', '两', '升', '毫升', '米'].includes(unitKey(unit));

/** 表里写的小类：「0201 饮用水」「0201」「饮用水」「饮品/饮用水」都认；同名的小类有几个时要写编码 */
export function matchCategory<T extends { code: string; majorName: string; name: string }>(text: string, categories: readonly T[]): T | null {
  const t = text.normalize('NFKC').trim();
  if (!t) return null;
  const code = /^\d{4}(?!\d)/.exec(t)?.[0];
  if (code) return categories.find((c) => c.code === code) ?? null;
  const last = tidyName(t.split('/').at(-1)!);
  const named = categories.filter((c) => tidyName(c.name) === last && (!t.includes('/') || tidyName(c.majorName) === tidyName(t.split('/')[0]!)));
  return named.length === 1 ? named[0]! : null;
}

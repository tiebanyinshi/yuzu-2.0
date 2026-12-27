// 「SKU 物料信息导入」下载的模板：门店《SKU 录入》表的样式（店主 2026-12-26；以前是 SCM 商品分类明细的样式，那种表照旧能导）。
// 必填的表头标色；小类、大类、管理类型这些从下拉里选。编码由系统按小类接着编，表里没有「流水号」（店主 2026-12-27，ES79）；以前下载的带这一列的照旧能导，不看它。
// 店主 2026-12-11（ES28）：后面的供应商报价几列选填，同一行一并建这一家的报价，不建的空着。
// 店主 2026-12-27：再加几列「商品图」，嵌进单元格的图跟着物料一起导入；下拉和小类、大类两张表抽出来给导出（material-export.ts）共用。

import { MATERIAL_QUOTE_COLUMNS, MATERIAL_IMPORT_MAX_ROWS } from '@shared/inventory';
import { SKU_SHEET_IMAGES, SKU_SHEET_OPTIONAL, SKU_SHEET_REQUIRED } from '@shared/material-rules';
import type { Db } from '../../db';
import { writeWorkbook } from '../../spreadsheets/run';
import { colName, type WbName, type WbSheet, type WbValidation } from '../../lib/xlsx';

export const HEAD_ROW = 3;
const MODES = ['消耗品', '周转用品', '耐用工具', '设备设施', '零售商品'];
const TIPS: Record<string, string> = {
  SKU编码: '新物品空着，系统按小类接着编；系统里已有的可以填它的编码，免得再问',
  规格型号: '必填；不限规格的写「通用」',
  库存单位: '盘点时数的单位，如「瓶」；有出入库以后不能改',
  采购换算: '1 个采购单位合多少库存单位；单位一样填 1',
  领用换算: '1 个领用单位合多少库存单位；单位一样填 1',
  参考采购价: '每个采购单位多少元',
  '保质期（天）': '管理效期写「是」的必填，写「否」的空着',
  安全库存: '按库存单位；低于它提醒',
  默认供应商: '供应商档案里的名称或编码',
  ...Object.fromEntries(SKU_SHEET_IMAGES.map((c) => [c, '选填；WPS 里选「插入 → 图片 → 嵌入单元格」'])),
};
const SAMPLES: (string | number | null)[][] = [
  [null, '瓶装饮用水', '500 mL/瓶', '02 酒水饮料', '0201 饮用水', '瓶', '箱', 24, '瓶', 1, 36],
  [null, '鲜橙', '散装称重', '01 餐饮食材', '0102 鲜切及整果', '克', '千克', 1000, '千克', 1000, 9],
  [null, '洗发水', '5 L/桶', '04 客用消耗品', '0401 洗发及护发', '毫升', '桶', 5000, '升', 1000, 85],
];

const body = (cells: (string | number | null)[]) => ({ cells: cells.map((v) => ({ v, style: 'body' as const })) });
const WIDE = ['商品名称', '规格型号', '建档大类', '建档小类', '调整大类', '调整小类'];
/** 表头长的（商品图1（封面）、保质期（天））按字数放宽，不折行 */
export const skuColumnWidth = (c: string) => (WIDE.includes(c) ? 22 : c.startsWith('商品图') ? Math.max(15, c.length * 2 + 2) : Math.max(12, c.length * 2 + 2));

/** 大类、小类、管理类型这些从下拉里选；「小类」「大类」两张表也是下拉的来源 */
export async function skuSheetParts(db: Db, cols: readonly string[], rows: number): Promise<{ validations: WbValidation[]; sheets: WbSheet[]; names: WbName[] }> {
  const categories = await db<{ code: string; majorName: string; name: string }[]>`SELECT code, major_name, name FROM material_categories WHERE active ORDER BY code`;
  const majors = [...new Set(categories.map((c) => `${c.code.slice(0, 2)} ${c.majorName}`))];
  const major = { name: 'opt_major' };
  const minor = { name: 'opt_minor' };
  const lists: Record<string, WbValidation['list']> = {
    ...(categories.length ? { 建档大类: major, 建档小类: minor, 调整大类: major, 调整小类: minor } : {}),
    管理类型: MODES,
    启用状态: ['启用', '停用', '待确认'],
    管理效期: ['是', '否'],
    是否可售: ['是', '否'],
  };
  return {
    validations: cols.flatMap((c, i): WbValidation[] => {
      const sqref = `${colName(i)}${HEAD_ROW + 1}:${colName(i)}${HEAD_ROW + rows}`;
      if (lists[c]) return [{ sqref, list: lists[c], error: '请从下拉里选' }];
      return TIPS[c] ? [{ sqref, promptTitle: c, prompt: TIPS[c] }] : [];
    }),
    sheets: [
      {
        name: '小类',
        widths: [26, 18],
        freezeRows: 1,
        rows: [{ cells: ['建档小类', '建档大类'] }, ...categories.map((c) => body([`${c.code} ${c.name}`, `${c.code.slice(0, 2)} ${c.majorName}`]))],
      },
      { name: '大类', widths: [26], rows: majors.map((m) => body([m])) },
    ],
    names: categories.length
      ? [
          { name: minor.name, sheet: '小类', range: `$A$2:$A$${categories.length + 1}` },
          { name: major.name, sheet: '大类', range: `$A$1:$A$${majors.length}` },
        ]
      : [],
  };
}

export async function materialImportTemplate(db: Db): Promise<Buffer> {
  const cols = ['SKU编码', ...SKU_SHEET_REQUIRED, ...SKU_SHEET_OPTIONAL, ...SKU_SHEET_IMAGES, ...MATERIAL_QUOTE_COLUMNS];
  const required = new Set<string>(SKU_SHEET_REQUIRED);
  const head = cols.map((c) => ({ v: c, style: required.has(c) ? ('required' as const) : ('optional' as const) }));
  const widths = cols.map(skuColumnWidth);
  const parts = await skuSheetParts(db, cols, MATERIAL_IMPORT_MAX_ROWS);
  const note = `从第 ${HEAD_ROW + 1} 行开始填，每行一样东西。标色的 ${SKU_SHEET_REQUIRED.length} 列必填，其余选填；先选大类，再选同一个大类里的小类；SKU 编码空着，导入时系统接着现有的号编。一样东西的规格、尺码不同就分开建。有商品图的嵌进「商品图」那几格，跟着一起导入。最后几列是供应商报价，不建报价的空着。`;
  return writeWorkbook(
    [
      {
        name: 'SKU录入',
        widths,
        merges: ['A1:L1', 'A2:L2'],
        freezeRows: HEAD_ROW,
        active: true,
        rows: [{ cells: [{ v: '门店 SKU 录入', style: 'title' }], height: 24 }, { cells: [{ v: note, style: 'note' }], height: 44 }, { cells: head }],
        validations: parts.validations,
      },
      { name: '录入示例', widths, rows: [{ cells: head.slice(0, SAMPLES[0]!.length) }, ...SAMPLES.map(body)] },
      ...parts.sheets,
    ],
    parts.names,
  );
}

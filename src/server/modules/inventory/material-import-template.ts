// 「SKU 物料信息导入」下载的模板：门店《SKU 录入》表的样式（店主 2026-12-26；以前是 SCM 商品分类明细的样式，那种表照旧能导）。
// 必填的表头标色；小类、大类、管理类型这些从下拉里选；「小类」那张带每个小类下一个没用过的流水号，免得和已有的撞。
// 店主 2026-12-11（ES28）：后面的供应商报价几列选填，同一行一并建这一家的报价，不建的空着。

import { MATERIAL_QUOTE_COLUMNS, MATERIAL_IMPORT_MAX_ROWS } from '@shared/inventory';
import { SKU_SHEET_OPTIONAL, SKU_SHEET_REQUIRED } from '@shared/material-rules';
import type { Db } from '../../db';
import { buildWorkbook, colName, type WbValidation } from '../../lib/xlsx';

const HEAD_ROW = 3;
const MODES = ['消耗品', '周转用品', '耐用工具', '设备设施', '零售商品'];
const TIPS: Record<string, string> = {
  SKU编码: '空着就行，按小类和流水号编；填了要和它们对得上',
  规格型号: '必填；不限规格的写「通用」',
  流水号: '1–9999，同一个小类里不重复；接着哪个号往下填，看「小类」那张的第三列',
  库存单位: '盘点时数的单位，如「瓶」；有出入库以后不能改',
  采购换算: '1 个采购单位合多少库存单位；单位一样填 1',
  领用换算: '1 个领用单位合多少库存单位；单位一样填 1',
  参考采购价: '每个采购单位多少元',
  '保质期（天）': '管理效期写「是」的必填，写「否」的空着',
  安全库存: '按库存单位；低于它提醒',
  默认供应商: '供应商档案里的名称或编码',
};
const SAMPLES: (string | number | null)[][] = [
  ['02010001', '瓶装饮用水', '500 mL/瓶', '02 酒水饮料', '0201 饮用水', 1, '瓶', '箱', 24, '瓶', 1, 36],
  ['01020001', '鲜橙', '散装称重', '01 餐饮食材', '0102 鲜切及整果', 1, '克', '千克', 1000, '千克', 1000, 9],
  ['04010001', '洗发水', '5 L/桶', '04 客用消耗品', '0401 洗发及护发', 1, '毫升', '桶', 5000, '升', 1000, 85],
];

export async function materialImportTemplate(db: Db): Promise<Buffer> {
  const categories = await db<{ code: string; majorName: string; name: string; next: number }[]>`
    SELECT c.code, c.major_name, c.name, coalesce(max(right(u.code, 4)::int), 0) + 1 AS next
    FROM material_categories c
    LEFT JOIN (SELECT code FROM materials UNION SELECT unnest(former_codes) FROM materials) u ON u.code ~ '^[0-9]{8}$' AND left(u.code, 4) = c.code
    WHERE c.active GROUP BY c.code, c.major_name, c.name ORDER BY c.code`;
  const majors = [...new Set(categories.map((c) => `${c.code.slice(0, 2)} ${c.majorName}`))];
  const cols = ['SKU编码', ...SKU_SHEET_REQUIRED, ...SKU_SHEET_OPTIONAL, ...MATERIAL_QUOTE_COLUMNS];
  const required = new Set<string>(SKU_SHEET_REQUIRED);
  const head = cols.map((c) => ({ v: c, style: required.has(c) ? ('required' as const) : ('optional' as const) }));
  const lists: Record<string, WbValidation['list']> = {
    ...(categories.length ? { 建档大类: { name: 'opt_major' }, 建档小类: { name: 'opt_minor' } } : {}),
    管理类型: MODES,
    启用状态: ['启用', '停用', '待确认'],
    管理效期: ['是', '否'],
    是否可售: ['是', '否'],
  };
  const validations = cols.flatMap((c, i): WbValidation[] => {
    const sqref = `${colName(i)}${HEAD_ROW + 1}:${colName(i)}${HEAD_ROW + MATERIAL_IMPORT_MAX_ROWS}`;
    if (lists[c]) return [{ sqref, list: lists[c], error: '请从下拉里选' }];
    return TIPS[c] ? [{ sqref, promptTitle: c, prompt: TIPS[c] }] : [];
  });
  const widths = cols.map((c) => (['商品名称', '规格型号', '建档大类', '建档小类'].includes(c) ? 22 : 12));
  const note = `从第 ${HEAD_ROW + 1} 行开始填，每行一样东西。标色的 ${SKU_SHEET_REQUIRED.length} 列必填，其余选填；先选大类，再选同一个大类里的小类。一样东西的规格、尺码不同就分开建。最后几列是供应商报价，不建报价的空着。`;
  const body = (cells: (string | number | null)[]) => ({ cells: cells.map((v) => ({ v, style: 'body' as const })) });
  return buildWorkbook(
    [
      {
        name: 'SKU录入',
        widths,
        merges: ['A1:L1', 'A2:L2'],
        freezeRows: HEAD_ROW,
        active: true,
        rows: [{ cells: [{ v: '门店 SKU 录入', style: 'title' }], height: 24 }, { cells: [{ v: note, style: 'note' }], height: 44 }, { cells: head }],
        validations,
      },
      { name: '录入示例', widths, rows: [{ cells: head.slice(0, SAMPLES[0]!.length) }, ...SAMPLES.map(body)] },
      {
        name: '小类',
        widths: [26, 18, 16],
        freezeRows: 1,
        rows: [{ cells: ['建档小类', '建档大类', '流水号从这个往下填'] }, ...categories.map((c) => body([`${c.code} ${c.name}`, `${c.code.slice(0, 2)} ${c.majorName}`, c.next]))],
      },
      { name: '大类', widths: [26], rows: majors.map((m) => body([m])) },
    ],
    categories.length
      ? [
          { name: 'opt_minor', sheet: '小类', range: `$A$2:$A$${categories.length + 1}` },
          { name: 'opt_major', sheet: '大类', range: `$A$1:$A$${majors.length}` },
        ]
      : [],
  );
}

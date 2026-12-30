// SKU 维护的两种导出（店主 2026-12-27，docs/ERP_V11.md 第 4.7 节）。两样是两个功能，各有各的入口和文件：
//   · all「SKU 物料信息」：在用的 SKU 全部资料，按《SKU 录入》表的列写，改完在「SKU 物料信息导入」选「按表更新」导回来；
//   · no-image「未有商品图的物料信息」：在用、还没有商品图的物料，图片那几列排在前面，补上图再导回来。
// 也都不是「批量导入商品图」的模板（shop-image-template.ts）：那一份列着全部物料，只管放图。
// 空着的格子导回来时不改，所以以前没填的（领用单位、分类）照空着写，不替它补。候选的、停用的、并掉的不导。

import type { FastifyInstance } from 'fastify';
import { effectiveManageMode, type ManageMode } from '@shared/material-categories';
import { EXPORTED_IMAGE_COUNT, MANAGE_MODE_SHEET_NAMES, MATERIAL_EXPORTS, SKU_SHEET_IMAGES, type MaterialExportKind } from '@shared/material-rules';
import { tidyName } from '@shared/material-rules';
import type { Db } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { replyXlsx } from '../../lib/replies';
import { downloadSignal, writeWorkbook } from '../../spreadsheets/run';
import { colName, type WbCell } from '../../lib/xlsx';
import { HEAD_ROW, skuColumnWidth, skuSheetParts } from './material-import-template';
import { canSeePrices } from './price-guard';

interface Row {
  code: string;
  name: string;
  specification: string;
  brand: string;
  /** 归在哪个小类；还没归类是 null */
  categoryCode: string | null;
  categoryName: string | null;
  majorName: string | null;
  manageMode: ManageMode | null;
  ofCategory: ManageMode | null;
  inventoryUnit: string;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  issueUnit: string;
  issueFactorMilli: number;
  refPriceCents: number | null;
  barcode: string | null;
  expiryTracked: boolean;
  shelfLifeDays: number | null;
  lowStockMilli: number | null;
  supplierCode: string | null;
  supplierName: string | null;
  location: string;
  note: string;
  images: number;
}

const INFO = '建档大类 建档小类 库存单位 采购单位 采购换算 领用单位 领用换算 参考采购价 品牌 商品条码 管理类型 启用状态 管理效期 保质期（天） 安全库存 默认供应商 库位 备注'.split(' ');
const COLUMNS: Record<MaterialExportKind, string[]> = {
  all: ['SKU编码', '商品名称', '规格型号', ...INFO, EXPORTED_IMAGE_COUNT, ...SKU_SHEET_IMAGES],
  'no-image': ['SKU编码', '商品名称', '规格型号', ...SKU_SHEET_IMAGES, ...INFO],
};
const TITLES: Record<MaterialExportKind, string> = { all: 'SKU 物料信息', 'no-image': '未有商品图的物料信息' };
const EMBED = '用 WPS 点中那一格，选「插入 → 图片 → 嵌入单元格」';
const NOTES: Record<MaterialExportKind, string> = {
  all: `改完到「SKU 物料信息导入」选「按表更新」导回来：只改改过的，空着的格子不改，表里没有的物料不动。SKU 编码不要改；要换分类就改「建档大类」和「建档小类」，编码跟着换成新小类的。要加图就嵌进「商品图」那几格（${EMBED}）。`,
  'no-image': `这些物料还没有商品图。${EMBED}，商品图1 是封面。没图的行空着就行。存好后到「SKU 物料信息导入」选这个文件，图会加到对应的物料上。SKU 编码不要改。`,
};

const loadRows = (db: Db, noImage: boolean) => db<Row[]>`
  SELECT m.code, m.name, m.specification, m.brand, m.manage_mode, c.manage_mode AS of_category,
         c.code AS category_code, c.name AS category_name, c.major_name,
         m.inventory_unit, m.purchase_unit, m.purchase_factor_milli, m.issue_unit, m.issue_factor_milli, m.ref_price_cents, m.barcode,
         m.expiry_tracked, m.shelf_life_days, m.low_stock_milli, s.code AS supplier_code, s.name AS supplier_name, m.location, m.note, x.images
  FROM materials m
  LEFT JOIN material_categories c ON c.id = m.category_id
  LEFT JOIN suppliers s ON s.id = m.default_supplier_id
  CROSS JOIN LATERAL (SELECT count(*)::int AS images FROM material_images mi WHERE mi.material_id = m.id) x
  WHERE m.active AND m.tracked ${noImage ? db`AND x.images = 0` : db``}
  ORDER BY m.code`;

export async function materialExport(db: Db, kind: MaterialExportKind, prices: boolean, signal?: AbortSignal): Promise<{ file: Buffer; count: number }> {
  const rows = await loadRows(db, kind === 'no-image');
  // 两家供应商同名的写编码，导回来才认得准
  const names = new Map<string, number>();
  for (const s of await db<{ name: string }[]>`SELECT name FROM suppliers`) names.set(tidyName(s.name), (names.get(tidyName(s.name)) ?? 0) + 1);
  const cols = COLUMNS[kind];
  const cells = (m: Row): Record<string, string | number | null> => {
    return {
      SKU编码: m.code,
      商品名称: m.name,
      规格型号: m.specification,
      // 写现在的小类；还没归类的空着，导回来不会替它归类
      建档大类: m.categoryCode && `${m.categoryCode.slice(0, 2)} ${m.majorName}`,
      建档小类: m.categoryCode && `${m.categoryCode} ${m.categoryName}`,
      库存单位: m.inventoryUnit,
      采购单位: m.purchaseUnit,
      采购换算: m.purchaseFactorMilli / 1000,
      领用单位: m.issueUnit,
      领用换算: m.issueUnit ? m.issueFactorMilli / 1000 : null,
      参考采购价: prices && m.refPriceCents !== null ? m.refPriceCents / 100 : null,
      品牌: m.brand,
      商品条码: m.barcode,
      // 没归类又没单独定的空着：以后归了类照小类走
      管理类型: m.manageMode || m.ofCategory ? MANAGE_MODE_SHEET_NAMES[effectiveManageMode(m.manageMode, m.ofCategory)] : null,
      启用状态: '启用',
      管理效期: m.expiryTracked ? '是' : '否',
      '保质期（天）': m.expiryTracked ? m.shelfLifeDays : null,
      安全库存: m.lowStockMilli === null ? null : m.lowStockMilli / 1000,
      默认供应商: m.supplierName && names.get(tidyName(m.supplierName))! > 1 ? m.supplierCode : m.supplierName,
      库位: m.location,
      备注: m.note,
      [EXPORTED_IMAGE_COUNT]: m.images,
    };
  };
  const highlight = new Set(['SKU编码', ...(kind === 'no-image' ? [SKU_SHEET_IMAGES[0]] : [])]);
  const parts = await skuSheetParts(db, cols, Math.max(rows.length, 1));
  const last = colName(cols.length - 1);
  const file = await writeWorkbook(
    [
      {
        name: MATERIAL_EXPORTS[kind].sheet,
        widths: cols.map(skuColumnWidth),
        merges: ['A1:L1', 'A2:L2'],
        freezeRows: HEAD_ROW,
        autoFilter: `A${HEAD_ROW}:${last}${HEAD_ROW + Math.max(rows.length, 1)}`,
        active: true,
        rows: [
          { cells: [{ v: TITLES[kind], style: 'title' }], height: 24 },
          { cells: [{ v: NOTES[kind], style: 'note' }], height: 44 },
          { cells: cols.map((v): WbCell => ({ v, style: highlight.has(v) ? 'required' : 'optional' })) },
          ...rows.map((m) => {
            const v = cells(m);
            return { cells: cols.map((c): WbCell => ({ v: v[c] ?? null, style: 'body' })), ...(kind === 'no-image' ? { height: 54 } : {}) };
          }),
        ],
        validations: parts.validations,
      },
      ...parts.sheets,
    ],
    parts.names,
    signal,
  );
  return { file, count: rows.length };
}

export function registerMaterialExportRoutes(app: FastifyInstance, deps: Deps) {
  for (const kind of Object.keys(MATERIAL_EXPORTS) as MaterialExportKind[]) {
    const { path, file: name } = MATERIAL_EXPORTS[kind];
    // 和导入同一个权限；看不到单价的，参考采购价那一列空着（导回来也不会改）
    app.get(path, { preHandler: guard('inventory.master') }, async (req, reply) => {
      const { file, count } = await materialExport(deps.sql, kind, canSeePrices(req.actor), downloadSignal(reply));
      await writeAudit(deps.sql, { staffId: req.actor.id, action: 'export', targetType: 'materials', targetId: kind, detail: { count }, ip: req.ip });
      return replyXlsx(reply, `${name}_${todayIn(deps.config.timezone)}.xlsx`, file);
    });
  }
}

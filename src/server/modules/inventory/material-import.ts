// 物料批量导入（8.3.14 ERP V1.1 FR-04，docs/ERP_V11.md 第 4 节）：下载模板 → 选 CSV 或 Excel → 预览逐行校验 → 写入。
//
// 与供应商导入（imports.ts）不同的地方（需求原文）：
//   · 编码已存在的跳过并提示（不报错、不覆盖）；有问题的行不建、其余照常建——结果写明建了几样、跳过与失败的行号和原因，
//     导入记录里留着这份结果（erp_imports.result），事后还能查；
//   · 每一行照手工建物料的同一套校验（MaterialInput），默认供应商按编码找。
// 同一个文件（按内容摘要）只写入一次，写入带操作编号（页面先存在本机，结果待确认时按编号查回或确认作废，AGENTS.md）。
// 并发：不锁物料表，每行 INSERT … ON CONFLICT DO NOTHING——编码在这期间被别人建了的同样记为跳过，条形码撞了的记为失败。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MATERIAL_IMPORT_COLUMNS, MATERIAL_IMPORT_MAX_ROWS, MATERIAL_IMPORT_REQUIRED, type MaterialImportIssue, type MaterialImportPreview, type MaterialImportResult } from '@shared/inventory';
import { parseYuan } from '@shared/money';
import { parseQty } from '@shared/quantity';
import type { Db, Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { attachment } from '../../lib/csv';
import type { Actor, Deps } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { readSheet, type Sheet } from '../../lib/sheet-read';
import { parse } from '../../lib/validate';
import { buildXlsx } from '../../lib/xlsx';
import { erpOpAbandoned } from '../erp-ops';
import { setTxTimeouts } from './common';
import { MaterialInput } from './master';

const FileFields = z.object({
  fileName: z.string().trim().min(1, '缺少文件名').max(200, '文件名太长'),
  csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  encoding: z.string().max(16).default(''),
});
const oneFile = (f: { csv?: string; xlsxBase64?: string }) => !!f.csv !== !!f.xlsxBase64;
const FileInput = FileFields.refine(oneFile, { message: '请选择一个 CSV 或 Excel 文件', path: ['csv'] });
const ApplyInput = FileFields.extend({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') }).refine(oneFile, { message: '请选择一个 CSV 或 Excel 文件', path: ['csv'] });

const YES = new Set(['是', '管', 'Y', 'y', 'yes', 'YES', '1', '√', '✓']);
const NO = new Set(['', '否', '不管', 'N', 'n', 'no', 'NO', '0']);

type Ready = { row: number; code: string; name: string; input: z.infer<typeof MaterialInput> };
interface Plan {
  sheet: Sheet;
  ready: Ready[];
  skipped: MaterialImportIssue[];
  failed: MaterialImportIssue[];
}

const FIELD_LABELS: Record<string, string> = {
  code: '编码',
  name: '名称',
  category: '分类',
  specification: '规格',
  inventoryUnit: '库存单位',
  decimals: '小数位',
  purchaseUnit: '采购单位',
  purchaseFactorMilli: '换算',
  refPriceCents: '参考价',
  lowStockMilli: '低库存提醒',
  barcode: '条形码',
  location: '库位',
  shelfLifeDays: '保质期天数',
  note: '备注',
};

/** 解析并逐行校验（预览与写入用同一套；写入时在事务里再查一次） */
async function plan(db: Db, f: { csv?: string; xlsxBase64?: string }): Promise<Plan> {
  const sheet = readSheet(f);
  const col = new Map(MATERIAL_IMPORT_COLUMNS.map((c) => [c as string, sheet.header.indexOf(c)]));
  const missing = MATERIAL_IMPORT_REQUIRED.filter((c) => col.get(c)! < 0);
  if (missing.length) throw unprocessable('IMPORT_HEADER', `表头缺少「${missing.join('」「')}」列（模板的列：${MATERIAL_IMPORT_COLUMNS.join('、')}）`);
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '文件里只有表头，没有要导入的行');
  if (sheet.rows.length > MATERIAL_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一份文件最多 ${MATERIAL_IMPORT_MAX_ROWS} 行，请分批导入`);
  const cell = (r: Sheet['rows'][number], name: string) => {
    const i = col.get(name) ?? -1;
    return i >= 0 ? (r.cells[i] ?? '').trim() : '';
  };
  const existingCodes = new Set((await db<{ code: string }[]>`SELECT code FROM materials`).map((m) => m.code));
  const existingBarcodes = new Set((await db<{ barcode: string }[]>`SELECT barcode FROM materials WHERE barcode IS NOT NULL`).map((m) => m.barcode));
  const supplierByCode = new Map((await db<{ id: number; code: string; active: boolean }[]>`SELECT id, code, active FROM suppliers`).map((s) => [s.code, s]));
  const seenCodes = new Map<string, number>();
  const seenBarcodes = new Map<string, number>();
  const ready: Ready[] = [];
  const skipped: MaterialImportIssue[] = [];
  const failed: MaterialImportIssue[] = [];
  for (const r of sheet.rows) {
    const code = cell(r, '编码');
    const name = cell(r, '名称');
    if (code && existingCodes.has(code)) {
      skipped.push({ row: r.row, code, message: `编码 ${code} 已有物料，跳过（导入不覆盖，要改请在物料档案里改）` });
      continue;
    }
    const p: string[] = [];
    if (code && seenCodes.has(code)) p.push(`编码 ${code} 与第 ${seenCodes.get(code)} 行重复`);
    if (code) seenCodes.set(code, r.row);
    const decimalsText = cell(r, '小数位');
    const decimals = decimalsText === '' ? 0 : /^[0-3]$/.test(decimalsText) ? Number(decimalsText) : null;
    if (decimals === null) p.push(`小数位「${decimalsText}」只能是 0–3`);
    const d = decimals ?? 3;
    const unit = cell(r, '库存单位');
    const factorText = cell(r, '换算');
    const factor = factorText === '' ? 1000 : parseQty(factorText, 3);
    if (factor === null || factor <= 0) p.push(`换算「${factorText}」要是大于 0 的数（1 个采购单位合多少库存单位）`);
    const priceText = cell(r, '参考价（元）').replace(/[¥￥元]/g, '');
    const price = priceText === '' ? null : parseYuan(priceText);
    if (priceText !== '' && (price === null || price < 0)) p.push(`参考价「${priceText}」不对（写元，最多 2 位小数）`);
    const lowText = cell(r, '低库存提醒');
    const low = lowText === '' ? null : parseQty(lowText, d);
    if (lowText !== '' && (low === null || low < 0)) p.push(`低库存提醒「${lowText}」不对（最多 ${d} 位小数）`);
    const supplierCode = cell(r, '默认供应商编码');
    const supplier = supplierCode ? supplierByCode.get(supplierCode) : undefined;
    if (supplierCode && !supplier) p.push(`没有编码为 ${supplierCode} 的供应商`);
    else if (supplier && !supplier.active) p.push(`供应商 ${supplierCode} 已停用`);
    const expiryText = cell(r, '管效期');
    const expiry = YES.has(expiryText) ? true : NO.has(expiryText) ? false : null;
    if (expiry === null) p.push(`管效期「${expiryText}」写「是」或「否」（空着按否）`);
    const shelfText = cell(r, '保质期天数');
    const shelf = shelfText === '' ? null : /^\d+$/.test(shelfText) ? Number(shelfText) : NaN;
    if (Number.isNaN(shelf)) p.push(`保质期天数「${shelfText}」要是整数`);
    const barcode = cell(r, '条形码');
    if (barcode && existingBarcodes.has(barcode)) p.push(`条形码 ${barcode} 已用在别的物料上`);
    else if (barcode && seenBarcodes.has(barcode)) p.push(`条形码 ${barcode} 与第 ${seenBarcodes.get(barcode)} 行重复`);
    if (barcode) seenBarcodes.set(barcode, r.row);
    const raw = {
      code,
      name,
      category: cell(r, '分类'),
      specification: cell(r, '规格'),
      inventoryUnit: unit,
      decimals: decimals ?? 0,
      purchaseUnit: cell(r, '采购单位') || unit,
      purchaseFactorMilli: factor ?? 1000,
      refPriceCents: price,
      defaultSupplierId: supplier?.id ?? null,
      lowStockMilli: low,
      expiryTracked: expiry ?? false,
      shelfLifeDays: Number.isNaN(shelf) ? null : shelf,
      location: cell(r, '库位'),
      barcode,
      note: cell(r, '备注'),
    };
    const checked = MaterialInput.safeParse(raw);
    if (!checked.success) {
      for (const issue of checked.error.issues) {
        const label = FIELD_LABELS[String(issue.path[0] ?? '')];
        const msg = label && !issue.message.includes(label) ? `${label}：${issue.message}` : issue.message;
        if (!p.includes(msg)) p.push(msg);
      }
    }
    if (p.length || !checked.success) failed.push({ row: r.row, code, message: p.join('；') });
    else ready.push({ row: r.row, code, name, input: checked.data });
  }
  return { sheet, ready, skipped, failed };
}

async function duplicateOf(db: Db, sha256: string): Promise<MaterialImportPreview['duplicateOf']> {
  const [row] = await db<NonNullable<MaterialImportPreview['duplicateOf']>[]>`
    SELECT i.id, i.created_at, s.display_name AS created_by_name FROM erp_imports i JOIN staff s ON s.id = i.created_by
    WHERE i.kind = 'materials' AND i.file_sha256 = ${sha256}`;
  return row ?? null;
}

export async function previewMaterialImport(deps: Deps, raw: unknown): Promise<MaterialImportPreview> {
  const f = parse(FileInput, raw);
  const p = await plan(deps.sql, f);
  return {
    fileName: f.fileName,
    fileSha256: p.sheet.sha256,
    encoding: f.xlsxBase64 ? 'Excel' : f.encoding || 'UTF-8',
    rowCount: p.sheet.rows.length,
    ready: p.ready.map(({ row, code, name }) => ({ row, code, name })),
    skipped: p.skipped,
    failed: p.failed,
    duplicateOf: await duplicateOf(deps.sql, p.sheet.sha256),
  };
}

export async function getMaterialImport(db: Db, importId: number): Promise<MaterialImportResult> {
  const [row] = await db<
    {
      id: number;
      fileName: string;
      rowCount: number;
      result: { createdCount: number; skipped: MaterialImportIssue[]; failed: MaterialImportIssue[] } | null;
      createdByName: string;
      createdAt: string;
    }[]
  >`
    SELECT i.id, i.file_name, i.row_count, i.result, s.display_name AS created_by_name, i.created_at
    FROM erp_imports i JOIN staff s ON s.id = i.created_by WHERE i.id = ${importId} AND i.kind = 'materials'`;
  if (!row) throw notFound('导入记录不存在');
  const r = row.result ?? { createdCount: 0, skipped: [], failed: [] };
  return {
    id: Number(row.id),
    fileName: row.fileName,
    rowCount: row.rowCount,
    createdCount: r.createdCount,
    skipped: r.skipped,
    failed: r.failed,
    createdByName: row.createdByName,
    createdAt: row.createdAt,
  };
}

export async function listMaterialImports(db: Db): Promise<MaterialImportResult[]> {
  const rows = await db<{ id: number }[]>`SELECT id FROM erp_imports WHERE kind = 'materials' ORDER BY id DESC LIMIT 50`;
  const out: MaterialImportResult[] = [];
  for (const r of rows) out.push(await getMaterialImport(db, Number(r.id)));
  return out;
}

async function insertRows(tx: Tx, rows: Ready[], importId: number) {
  const skipped: MaterialImportIssue[] = [];
  const failed: MaterialImportIssue[] = [];
  let created = 0;
  for (const { row, code, input: m } of rows) {
    const [hit] = await tx<{ id: number }[]>`
      INSERT INTO materials (code, name, category, specification, inventory_unit, decimals, purchase_unit, purchase_factor_milli,
                             ref_price_cents, default_supplier_id, low_stock_milli, cover_days, counter_use, weighed, expiry_tracked, shelf_life_days,
                             replenish_mode, tracked, active, note, location, barcode, import_id)
      VALUES (${m.code}, ${m.name}, ${m.category}, ${m.specification}, ${m.inventoryUnit}, ${m.decimals}, ${m.purchaseUnit},
              ${m.purchaseFactorMilli}, ${m.refPriceCents}, ${m.defaultSupplierId}, ${m.lowStockMilli}, ${m.coverDays}, ${m.counterUse}, ${m.weighed},
              ${m.expiryTracked}, ${m.shelfLifeDays}, ${m.replenishMode ?? 'auto'}, ${m.tracked}, ${m.active}, ${m.note}, ${m.location ?? ''}, ${m.barcode ?? null}, ${importId})
      ON CONFLICT DO NOTHING
      RETURNING id`;
    if (hit) {
      created += 1;
      continue;
    }
    // 预览之后、写入之前别人刚建了同编码（或用了同一个条形码）的物料
    const [byCode] = await tx<{ id: number }[]>`SELECT id FROM materials WHERE code = ${code}`;
    if (byCode) skipped.push({ row, code, message: `编码 ${code} 已有物料，跳过（导入不覆盖，要改请在物料档案里改）` });
    else failed.push({ row, code, message: `条形码 ${m.barcode} 已用在别的物料上` });
  }
  return { created, skipped, failed };
}

/** 写入：整份在一个事务里；同一个文件只写一次（重复提交得到原来那次的结果） */
export async function applyMaterialImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ import: MaterialImportResult; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  const requestHash = hashRequest({ ...f, clientKey: undefined, kind: 'materials' });
  const r = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, f.clientKey);
    const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${f.clientKey}`;
    if (seen) {
      if (seen.opType !== 'erp_import' || seen.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次导入，请刷新页面后重新选择文件');
      return { id: Number(seen.refId), replayed: true };
    }
    await assertNotFenced(tx, f.clientKey, 'erp_import', erpOpAbandoned);
    const first = readSheet(f);
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`erp_import:materials:${first.sha256}`}, 0))`;
    const keep = (importId: number) => tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'erp_import', ${requestHash}, ${importId}, ${actor.id})`;
    const dup = await duplicateOf(tx, first.sha256);
    if (dup) {
      await keep(dup.id);
      return { id: dup.id, replayed: true };
    }
    const p = await plan(tx, f);
    if (!p.ready.length) {
      throw unprocessable('IMPORT_NOTHING', `没有能建的物料：${p.skipped.length} 行编码已存在、${p.failed.length} 行有问题`, { skipped: p.skipped, failed: p.failed });
    }
    // 导入记录只追加，结果（建了几样、跳过与失败的行）要在建完物料后一次写进去：先取好记录编号，物料记着它，
    // 最后再写导入记录（物料到导入记录的外键推迟到提交时核对，迁移 791）
    const [seq] = await tx<{ id: number }[]>`SELECT nextval(pg_get_serial_sequence('erp_imports', 'id'))::bigint AS id`;
    const importId = Number(seq!.id);
    const done = await insertRows(tx, p.ready, importId);
    const result = { createdCount: done.created, skipped: [...p.skipped, ...done.skipped].sort((a, b) => a.row - b.row), failed: [...p.failed, ...done.failed].sort((a, b) => a.row - b.row) };
    if (!done.created) throw unprocessable('IMPORT_NOTHING', '没有能建的物料：要建的编码或条形码刚被别人用了，请重新预览', result);
    await tx`
      INSERT INTO erp_imports (id, kind, file_name, file_sha256, row_count, total_cents, created_by, result)
      VALUES (${importId}, 'materials', ${f.fileName}, ${p.sheet.sha256}, ${p.sheet.rows.length}, 0, ${actor.id}, ${tx.json(result as never)})`;
    await keep(importId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'erp_import',
      targetType: 'erp_import',
      targetId: importId,
      detail: { kind: 'materials', fileName: f.fileName, rows: p.sheet.rows.length, created: done.created, skipped: result.skipped.length, failed: result.failed.length, sha256: p.sheet.sha256 },
      ip,
    });
    return { id: importId, replayed: false };
  });
  return { import: await getMaterialImport(deps.sql, r.id), replayed: r.replayed };
}

/** 模板：表头 + 两行示例（示例行导入前删掉；编码已存在的示例会被跳过） */
export function materialImportTemplate(): Buffer {
  const widths: Record<string, number> = { 名称: 18, 规格: 16, 默认供应商编码: 14, 备注: 20, '参考价（元）': 11 };
  return buildXlsx({
    name: '物料导入',
    columns: MATERIAL_IMPORT_COLUMNS.map((c) => ({ header: c, width: widths[c] ?? 10 })),
    rows: [
      ['M901', '示例：洗发水（请替换）', '洗浴用品', '5L/桶', '桶', 0, '箱', 4, 180, '', 2, '6901234567890', 'A-01', '否', '', '导入前删掉示例行'],
      ['M902', '示例：鲜牛奶（请替换）', '餐饮', '1L', '升', 1, '箱', 12, 96, '', 6, '', 'B-02', '是', 7, '换算：1 箱 = 12 升'],
    ],
  });
}

export function registerMaterialImportRoutes(app: FastifyInstance, deps: Deps) {
  const master = guard('inventory.master');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/inventory/material-imports/template', { preHandler: master }, async (_req, reply) => {
    attachment(reply, '物料导入模板.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return reply.send(materialImportTemplate());
  });
  app.get('/api/inventory/material-imports', { preHandler: master }, async () => listMaterialImports(deps.sql));
  app.get('/api/inventory/material-imports/:id', { preHandler: master }, async (req) => getMaterialImport(deps.sql, parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id));
  app.post('/api/inventory/material-imports/preview', { preHandler: master, bodyLimit }, async (req) => previewMaterialImport(deps, req.body));
  app.post('/api/inventory/material-imports', { preHandler: master, bodyLimit }, async (req, reply) => {
    const r = await applyMaterialImport(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
}

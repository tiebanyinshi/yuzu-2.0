// 采购商城 SKU 批量导入（8.3.60，店主 2026-12-05「采购商场板块里的SKU维护里也帮我增加批量导入功能」；docs/MALL_V8132.md 第 6 节）：
// 下载模板 → 选 CSV 或 Excel → 预览逐行校验 → 写入。规矩与「新建 SKU」「改 SKU」一样：
//   · 一行一条 SKU = 一个物料 × 一家供应商 × 一个价；物料要在用、受管，供应商要在用；含税单价不超过 100 万元；
//   · 建成草稿（可选「导入后一并提交审核」，同点「提交」）；上架照旧要另一位有「采购规则」权限的同事审核；
//   · SKU 编码已有的：预览里问要不要覆盖（店主 2026-12-05）。不勾跳过；勾了按那条 SKU 的状态改——草稿直接按表改，
//     提交以后的不能换物料、供应商，交期、备注直接改，价格等核心信息：已上架的提一张「改动」（审核通过才生效），待审核、已停用的改不了（有问题）；
//   · 有问题的行不建不改、其余照常；
//   · 同一个文件只写一次；写入带操作编号（mall_sku_import），结果待确认时查回、原样重提或作废。
// 并发：新建不锁 SKU 表，一句 INSERT … ON CONFLICT DO NOTHING——编码在这期间被别人建了的记为跳过（与新建 SKU 一样不锁物料、供应商）；
// 覆盖已有的先按 id 升序 FOR UPDATE 锁住要改的那几条 SKU，锁住以后重新算一遍（读到没锁上的再补锁重算），与逐条改 SKU 同一把锁。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseYuan } from '@shared/money';
import { parseQty } from '@shared/quantity';
import {
  grossCents,
  SHOP_SKU_IMPORT_COLUMNS,
  SHOP_SKU_IMPORT_MAX_ROWS,
  SHOP_SKU_IMPORT_REQUIRED,
  SHOP_SKU_STATUS_LABELS,
  SHOP_TAX_RATES,
  type ShopSkuCore,
  type ShopSkuImportAction,
  type ShopSkuImportExisting,
  type ShopSkuImportIssue,
  type ShopSkuImportPreview,
  type ShopSkuImportReady,
  type ShopSkuImportResult,
  type ShopSkuStatus,
} from '@shared/shop';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { attachment } from '../lib/csv';
import { todayIn } from '../lib/dates';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { readSheet, type Sheet } from '../lib/sheet-read';
import { setTxTimeouts } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { buildXlsx } from '../lib/xlsx';
import { erpOpAbandoned } from './erp-ops';

const FileFields = z.object({
  fileName: z.string().trim().min(1, '缺少文件名').max(200, '文件名太长'),
  csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  encoding: z.string().max(16).default(''),
  /** 编码已有的：true = 覆盖（按状态改或提改动），false = 跳过 */
  overwrite: z.boolean().default(false),
});
const oneFile = (f: { csv?: string; xlsxBase64?: string }) => !!f.csv !== !!f.xlsxBase64;
const FileInput = FileFields.refine(oneFile, { message: '请选择一个 CSV 或 Excel 文件', path: ['csv'] });
const ApplyInput = FileFields.extend({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 建好以后一并提交审核（同在 SKU 维护里逐条点「提交」）；覆盖的草稿也一并提交 */
  submit: z.boolean().default(false),
}).refine(oneFile, { message: '请选择一个 CSV 或 Excel 文件', path: ['csv'] });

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
const columnsOf = (header: string[]) => {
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
const readSkuSheet = (f: { csv?: string; xlsxBase64?: string }) =>
  readSheet(f, {
    findHeader: isHeader,
    headerScan: 12,
    anySheet: true,
    dateColumnsFor: (header) => {
      const i = columnsOf(header).get('价格有效期至');
      return [i === undefined ? null : header[i]];
    },
  });

/** 税率：13、13%、0.13 都认，只能是商城的几档 */
function taxOf(text: string): number | null {
  if (text === '') return 1300;
  const t = text.replace(/[%％\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  const bp = n < 1 && n > 0 ? Math.round(n * 10_000) : Math.round(n * 100);
  return (SHOP_TAX_RATES as readonly number[]).includes(bp) ? bp : null;
}

/** 日期：2026-12-31、2026/12/31、2026.12.31 都认 */
function dateOf(text: string): string | null {
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text);
  if (!m) return null;
  const s = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

type Ready = ShopSkuImportReady & {
  materialId: number;
  supplierId: number;
  moqMilli: number;
  leadDays: number;
  freightCents: number;
  validUntil: string;
  storeIds: number[];
  note: string;
};
/** 已有的 SKU（覆盖时要比的几项） */
interface ExistingSku {
  id: number;
  skuCode: string;
  status: ShopSkuStatus;
  corePending: boolean;
  materialId: number;
  supplierId: number;
  materialName: string;
  supplierName: string;
  priceCents: number;
  taxRateBp: number;
  moqMilli: number;
  freightCents: number;
  validUntil: string;
  storeIds: number[];
}
type Upd = Ready & { id: number; action: ShopSkuImportAction; before: ShopSkuCore };
interface Plan {
  sheet: Sheet;
  ready: Ready[];
  existing: ShopSkuImportExisting[];
  updates: Upd[];
  skipped: ShopSkuImportIssue[];
  failed: ShopSkuImportIssue[];
  warnings: ShopSkuImportIssue[];
}

async function plan(db: Db, f: { csv?: string; xlsxBase64?: string }, today: string, overwrite = false): Promise<Plan> {
  const sheet = readSkuSheet(f);
  const col = columnsOf(sheet.header);
  const missing: string[] = SHOP_SKU_IMPORT_REQUIRED.filter((c) => !col.has(c));
  if (!col.has('物料编码') && !col.has('物料名称')) missing.push('物料编码（或物料名称）');
  if (!col.has('供应商编码') && !col.has('供应商名称')) missing.push('供应商编码（或供应商名称）');
  if (missing.length) throw unprocessable('IMPORT_HEADER', `表头缺少「${missing.join('」「')}」列（模板的列：${SHOP_SKU_IMPORT_COLUMNS.join('、')}）`);
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '文件里只有表头，没有要导入的行');
  if (sheet.rows.length > SHOP_SKU_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一份文件最多 ${SHOP_SKU_IMPORT_MAX_ROWS} 行，请分批导入`);

  const materials = await db<{ id: number; code: string; name: string; unit: string; active: boolean; tracked: boolean }[]>`
    SELECT id, code, name, purchase_unit AS unit, active, tracked FROM materials`;
  const suppliers = await db<{ id: number; code: string; name: string; active: boolean; admission: string }[]>`SELECT id, code, name, active, admission FROM suppliers`;
  const stores = await db<{ id: number; code: string; name: string }[]>`SELECT id, code, name FROM stores WHERE active`;
  const skus = new Map(
    (
      await db<ExistingSku[]>`
        SELECT k.id, k.sku_code, k.status, k.core_pending, k.material_id, k.supplier_id, m.name AS material_name, sp.name AS supplier_name,
               k.price_cents, k.tax_rate_bp, k.moq_milli, k.freight_cents, to_char(k.valid_until, 'YYYY-MM-DD') AS valid_until, k.store_ids
        FROM mall_skus k JOIN materials m ON m.id = k.material_id JOIN suppliers sp ON sp.id = k.supplier_id`
    ).map((k) => [k.skuCode, k]),
  );
  const matByCode = new Map(materials.map((m) => [m.code, m]));
  const supByCode = new Map(suppliers.map((s) => [s.code, s]));
  const byName = <T extends { name: string }>(list: T[], name: string) => list.filter((x) => x.name === name);
  const storeOf = new Map<string, number>();
  for (const s of stores) {
    storeOf.set(s.code, Number(s.id));
    storeOf.set(s.name, Number(s.id));
  }

  const ready: Ready[] = [];
  const existing: ShopSkuImportExisting[] = [];
  const updates: Upd[] = [];
  const skipped: ShopSkuImportIssue[] = [];
  const failed: ShopSkuImportIssue[] = [];
  const warnings: ShopSkuImportIssue[] = [];
  const seen = new Map<string, number>();
  for (const r of sheet.rows) {
    const cell = (name: string) => {
      const i = col.get(name);
      return i === undefined ? '' : (r.cells[i] ?? '').trim();
    };
    const skuCode = cell('SKU编码');
    const old = skuCode ? skus.get(skuCode) : undefined;
    if (old) {
      existing.push({ row: r.row, skuCode, status: old.status, materialName: old.materialName, supplierName: old.supplierName });
      if (!overwrite) {
        skipped.push({ row: r.row, skuCode, message: `SKU 编码 ${skuCode} 已经有了，跳过（要覆盖请在预览里勾「覆盖已有的 SKU」）` });
        continue;
      }
    }
    const p: string[] = [];
    if (!skuCode) p.push('SKU 编码空着');
    else if (skuCode.length > 40) p.push('SKU 编码最多 40 个字');
    else if (seen.has(skuCode)) p.push(`SKU 编码 ${skuCode} 与第 ${seen.get(skuCode)} 行重复`);
    if (skuCode) seen.set(skuCode, r.row);

    const mCode = cell('物料编码');
    const mName = cell('物料名称');
    const mHits = mCode ? [matByCode.get(mCode)].filter((x) => !!x) : mName ? byName(materials, mName) : [];
    const material = mHits.length === 1 ? mHits[0]! : null;
    if (!mCode && !mName) p.push('物料编码空着');
    else if (mHits.length > 1) p.push(`叫「${mName}」的物料有 ${mHits.length} 样，请写物料编码`);
    else if (!material) p.push(mCode ? `没有编码为 ${mCode} 的物料` : `没有叫「${mName}」的物料`);
    else if (!material.active || !material.tracked) p.push(`物料 ${material.code}「${material.name}」已停用或不是受管物料`);

    const sCode = cell('供应商编码');
    const sName = cell('供应商名称');
    const sHits = sCode ? [supByCode.get(sCode)].filter((x) => !!x) : sName ? byName(suppliers, sName) : [];
    const supplier = sHits.length === 1 ? sHits[0]! : null;
    if (!sCode && !sName) p.push('供应商编码空着');
    else if (sHits.length > 1) p.push(`叫「${sName}」的供应商有 ${sHits.length} 家，请写供应商编码`);
    else if (!supplier) p.push(sCode ? `没有编码为 ${sCode} 的供应商` : `没有叫「${sName}」的供应商`);
    else if (!supplier.active) p.push(`供应商 ${supplier.code}「${supplier.name}」已停用`);

    const priceText = cell('未税单价（元）').replace(/[¥￥元]/g, '');
    const price = parseYuan(priceText);
    if (price === null || price <= 0) p.push(`未税单价「${priceText}」要大于 0（写元，最多 2 位小数）`);
    const taxText = cell('税率（%）');
    const tax = taxOf(taxText);
    if (tax === null) p.push(`税率「${taxText}」只能是 ${SHOP_TAX_RATES.map((b) => `${b / 100}%`).join('、')}（空着按 13%）`);
    if (price !== null && price > 0 && tax !== null && grossCents(price, tax) > 100_000_000) p.push('含税单价不能超过 100 万元');
    const moqText = cell('起订量');
    const moq = moqText === '' ? 1000 : parseQty(moqText, 3);
    if (moq === null || moq <= 0 || moq > 1_000_000_000) p.push(`起订量「${moqText}」要大于 0`);
    const leadText = cell('交期（天）');
    const lead = leadText === '' ? 3 : /^\d+$/.test(leadText) ? Number(leadText) : NaN;
    if (Number.isNaN(lead) || lead > 365) p.push(`交期「${leadText}」写 0–365 的整天数`);
    const freightText = cell('运费（元）').replace(/[¥￥元]/g, '');
    const freight = freightText === '' ? 0 : parseYuan(freightText);
    if (freight === null || freight < 0 || freight > 100_000_000) p.push(`运费「${freightText}」不对（写元，空着按包邮）`);
    const dateText = cell('价格有效期至');
    const validUntil = dateOf(dateText);
    if (!validUntil) p.push(dateText ? `价格有效期「${dateText}」写成 2026-12-31 这样的日期` : '价格有效期至空着');
    const storeText = cell('适用门店');
    const storeIds: number[] = [];
    for (const part of storeText
      .split(/[、,，;；]+/)
      .map((x) => x.trim())
      .filter(Boolean)) {
      const id = storeOf.get(part);
      if (id === undefined) p.push(`没有叫「${part}」的在用门店`);
      else if (!storeIds.includes(id)) storeIds.push(id);
    }
    const note = cell('备注');
    if (note.length > 200) p.push('备注最多 200 个字');

    if (p.length || !material || !supplier || price === null || tax === null || moq === null || freight === null || !validUntil) {
      failed.push({ row: r.row, skuCode, message: p.join('；') });
      continue;
    }
    // 覆盖已有的：按那条 SKU 的状态定怎么改（同在 SKU 维护里改；提交以后核心信息走改动审核）
    let action: ShopSkuImportAction | null = null;
    let before: ShopSkuCore | null = null;
    if (old) {
      before = {
        priceCents: Number(old.priceCents),
        taxRateBp: old.taxRateBp,
        moqMilli: Number(old.moqMilli),
        freightCents: Number(old.freightCents),
        validUntil: old.validUntil,
        storeIds: old.storeIds.map(Number),
      };
      const sameCore =
        before.priceCents === price &&
        before.taxRateBp === tax &&
        before.moqMilli === moq &&
        before.freightCents === freight &&
        before.validUntil === validUntil &&
        [...before.storeIds].sort().join() === [...storeIds].sort().join();
      const label = SHOP_SKU_STATUS_LABELS[old.status];
      let why: string | null = null;
      if (old.status === 'draft') action = 'draft';
      else if (Number(old.materialId) !== Number(material.id) || Number(old.supplierId) !== Number(supplier.id)) why = `${label}的 SKU 不能换物料、供应商（只有草稿能换）`;
      else if (sameCore) action = 'minor';
      else if (old.status !== 'approved') why = `${label}的 SKU 改价格、税率、起订量、运费、有效期、适用门店要先${old.status === 'pending' ? '审核上架' : '重新上架'}再提改动`;
      else if (old.corePending) why = '这条 SKU 已经有一张改动在审核，等审核完再导';
      else action = 'change';
      if (why) {
        failed.push({ row: r.row, skuCode, message: why });
        continue;
      }
    }
    if (validUntil < today) warnings.push({ row: r.row, skuCode, message: `价格有效期 ${validUntil} 已过，上架后也不能采购` });
    if (supplier.admission !== 'approved') warnings.push({ row: r.row, skuCode, message: `供应商「${supplier.name}」还没准入，准入以前这条 SKU 不能采购` });
    const item: Ready = {
      row: r.row,
      skuCode,
      materialId: Number(material.id),
      materialName: material.name,
      supplierId: Number(supplier.id),
      supplierName: supplier.name,
      unit: material.unit,
      priceCents: price,
      taxRateBp: tax,
      moqMilli: moq,
      leadDays: lead,
      freightCents: freight,
      validUntil,
      storeIds,
      note,
    };
    if (old && action && before) updates.push({ ...item, id: Number(old.id), action, before });
    else ready.push(item);
  }
  return { sheet, ready, existing, updates, skipped, failed, warnings };
}

async function duplicateOf(db: Db, sha256: string): Promise<ShopSkuImportPreview['duplicateOf']> {
  const [row] = await db<NonNullable<ShopSkuImportPreview['duplicateOf']>[]>`
    SELECT i.id, i.created_at, s.display_name AS created_by_name FROM erp_imports i JOIN staff s ON s.id = i.created_by
    WHERE i.kind = 'mall_skus' AND i.file_sha256 = ${sha256}`;
  return row ?? null;
}

export async function previewSkuImport(deps: Deps, raw: unknown): Promise<ShopSkuImportPreview> {
  const f = parse(FileInput, raw);
  const p = await plan(deps.sql, f, todayIn(deps.config.timezone), f.overwrite);
  return {
    fileName: f.fileName,
    fileSha256: p.sheet.sha256,
    rowCount: p.sheet.rows.length,
    ready: p.ready.map(({ row, skuCode, materialName, supplierName, unit, priceCents, taxRateBp }) => ({ row, skuCode, materialName, supplierName, unit, priceCents, taxRateBp })),
    existing: p.existing,
    overwrite: f.overwrite,
    updates: p.updates.map(({ row, skuCode, action }) => ({ row, skuCode, action })),
    skipped: p.skipped,
    failed: p.failed,
    warnings: p.warnings,
    duplicateOf: await duplicateOf(deps.sql, p.sheet.sha256),
  };
}

interface StoredResult {
  createdCount: number;
  updatedCount?: number;
  changeCount?: number;
  submitted: boolean;
  skuIds: number[];
  skipped: ShopSkuImportIssue[];
  failed: ShopSkuImportIssue[];
  warnings: ShopSkuImportIssue[];
}

export async function getSkuImport(db: Db, importId: number): Promise<ShopSkuImportResult> {
  const [row] = await db<{ id: number; fileName: string; rowCount: number; result: StoredResult; createdByName: string; createdAt: string }[]>`
    SELECT i.id, i.file_name, i.row_count, i.result, s.display_name AS created_by_name, i.created_at
    FROM erp_imports i JOIN staff s ON s.id = i.created_by WHERE i.id = ${importId} AND i.kind = 'mall_skus'`;
  if (!row) throw notFound('导入记录不存在');
  const r = row.result;
  return {
    id: Number(row.id),
    fileName: row.fileName,
    rowCount: row.rowCount,
    createdCount: r.createdCount,
    updatedCount: r.updatedCount ?? 0,
    changeCount: r.changeCount ?? 0,
    submitted: r.submitted,
    skipped: r.skipped,
    failed: r.failed,
    warnings: r.warnings,
    createdByName: row.createdByName,
    createdAt: row.createdAt,
  };
}

async function listSkuImports(db: Db): Promise<ShopSkuImportResult[]> {
  const rows = await db<{ id: number }[]>`SELECT id FROM erp_imports WHERE kind = 'mall_skus' ORDER BY id DESC LIMIT 20`;
  const out: ShopSkuImportResult[] = [];
  for (const r of rows) out.push(await getSkuImport(db, Number(r.id)));
  return out;
}

/** 写入：整份在一个事务里；同一个文件只写一次（重复提交得到原来那次的结果） */
export async function applySkuImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ import: ShopSkuImportResult; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  const requestHash = hashRequest({ ...f, clientKey: undefined, kind: 'mall_skus' });
  const today = todayIn(deps.config.timezone);
  const r = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, f.clientKey);
    const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${f.clientKey}`;
    if (seen) {
      if (seen.opType !== 'mall_sku_import' || seen.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次导入，请刷新页面后重新选择文件');
      return { id: Number(seen.refId), replayed: true };
    }
    await assertNotFenced(tx, f.clientKey, 'mall_sku_import', erpOpAbandoned);
    const first = readSkuSheet(f);
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`erp_import:mall_skus:${first.sha256}`}, 0))`;
    const keep = (importId: number) =>
      tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'mall_sku_import', ${requestHash}, ${importId}, ${actor.id})`;
    const dup = await duplicateOf(tx, first.sha256);
    if (dup) {
      await keep(dup.id);
      return { id: dup.id, replayed: true };
    }
    // 覆盖已有的：按 id 升序锁住要改的那几条 SKU 再算；算出来要改的有没锁上的（预览之后变了）就补锁再算，直到要改的都在锁里
    const locked = new Set<number>();
    let p = await plan(tx, f, today, f.overwrite);
    for (let unlocked = p.updates.map((u) => u.id).filter((id) => !locked.has(id)); unlocked.length; unlocked = p.updates.map((u) => u.id).filter((id) => !locked.has(id))) {
      await tx`SELECT id FROM mall_skus WHERE id = ANY(${unlocked}::bigint[]) ORDER BY id FOR UPDATE`;
      for (const id of unlocked) locked.add(id);
      p = await plan(tx, f, today, f.overwrite);
    }
    if (!p.ready.length && !p.updates.length) {
      throw unprocessable('IMPORT_NOTHING', `没有能导入的 SKU：${p.skipped.length} 行编码已存在、${p.failed.length} 行有问题`, { skipped: p.skipped, failed: p.failed });
    }
    const reason = `批量导入覆盖（${f.fileName}）`.slice(0, 200);
    for (const u of p.updates) {
      if (u.action === 'draft') {
        // 草稿：同在 SKU 维护里改草稿（报价单位照物料现在的抄）；勾了提交审核的一并提交
        await tx`
          UPDATE mall_skus SET material_id = ${u.materialId}, supplier_id = ${u.supplierId}, price_cents = ${u.priceCents}, tax_rate_bp = ${u.taxRateBp},
                 moq_milli = ${u.moqMilli}, lead_days = ${u.leadDays}, freight_cents = ${u.freightCents}, valid_until = ${u.validUntil}, store_ids = ${u.storeIds},
                 note = ${u.note}, unit = m.purchase_unit, unit_factor_milli = m.purchase_factor_milli, version = version + 1, updated_at = now()
                 ${f.submit ? tx`, status = 'pending', submitted_by = ${actor.id}, submitted_at = now()` : tx``}
          FROM materials m WHERE mall_skus.id = ${u.id} AND m.id = ${u.materialId}`;
      } else {
        // 提交以后：交期、备注直接改；核心信息变了的（只有已上架的走到这里）提一张改动，审核期间这条 SKU 暂停采购
        await tx`UPDATE mall_skus SET lead_days = ${u.leadDays}, note = ${u.note}, version = version + 1, updated_at = now() WHERE id = ${u.id}`;
        if (u.action === 'change') {
          const after: ShopSkuCore = { priceCents: u.priceCents, taxRateBp: u.taxRateBp, moqMilli: u.moqMilli, freightCents: u.freightCents, validUntil: u.validUntil, storeIds: u.storeIds };
          await tx`INSERT INTO mall_sku_changes (sku_id, before, after, reason, requested_by) VALUES (${u.id}, ${tx.json({ ...u.before })}, ${tx.json({ ...after })}, ${reason}, ${actor.id})`;
          await tx`UPDATE mall_skus SET core_pending = true WHERE id = ${u.id}`;
        }
      }
      await writeAudit(tx, { staffId: actor.id, action: 'mall_sku', targetType: 'mall_sku', targetId: u.id, detail: { action: u.action === 'change' ? 'import_change_request' : 'import_edit' }, ip });
    }
    const data = p.ready.map((k, ord) => ({
      ord,
      material_id: k.materialId,
      supplier_id: k.supplierId,
      sku_code: k.skuCode,
      price_cents: k.priceCents,
      tax_rate_bp: k.taxRateBp,
      moq_milli: k.moqMilli,
      lead_days: k.leadDays,
      freight_cents: k.freightCents,
      valid_until: k.validUntil,
      store_ids: k.storeIds,
      note: k.note,
    }));
    // 报价按的采购单位与换算照物料现在的抄（同新建 SKU）；勾了提交审核的直接建成待审核（同点「提交」）
    const hit = !data.length
      ? []
      : await tx<{ id: number; skuCode: string }[]>`
      INSERT INTO mall_skus (material_id, supplier_id, sku_code, price_cents, tax_rate_bp, moq_milli, lead_days, freight_cents, valid_until, store_ids, note, created_by,
                             unit, unit_factor_milli, status, submitted_by, submitted_at)
      SELECT x.material_id, x.supplier_id, x.sku_code, x.price_cents, x.tax_rate_bp, x.moq_milli, x.lead_days, x.freight_cents, x.valid_until,
             ARRAY(SELECT jsonb_array_elements_text(x.store_ids)::bigint), x.note, ${actor.id}, m.purchase_unit, m.purchase_factor_milli,
             ${f.submit ? 'pending' : 'draft'}, ${f.submit ? actor.id : null}, ${f.submit ? tx`now()` : null}
      FROM jsonb_to_recordset(${tx.json(data as never)}) AS x(ord int, material_id bigint, supplier_id bigint, sku_code text, price_cents bigint, tax_rate_bp int,
           moq_milli bigint, lead_days int, freight_cents bigint, valid_until date, store_ids jsonb, note text)
      JOIN materials m ON m.id = x.material_id
      ORDER BY x.ord
      ON CONFLICT DO NOTHING
      RETURNING id, sku_code`;
    const done = new Set(hit.map((h) => h.skuCode));
    // 预览之后、写入之前别人刚建了同编码的 SKU
    const late = p.ready.filter((k) => !done.has(k.skuCode)).map((k) => ({ row: k.row, skuCode: k.skuCode, message: `SKU 编码 ${k.skuCode} 刚被别人建了，跳过` }));
    if (!hit.length && !p.updates.length) throw unprocessable('IMPORT_NOTHING', '没有能建的 SKU：要建的编码刚被别人用了，请重新预览', { skipped: late });
    const result: StoredResult = {
      createdCount: hit.length,
      updatedCount: p.updates.length,
      changeCount: p.updates.filter((u) => u.action === 'change').length,
      submitted: f.submit,
      skuIds: [...hit.map((h) => Number(h.id)), ...p.updates.map((u) => u.id)],
      skipped: [...p.skipped, ...late].sort((a, b) => a.row - b.row),
      failed: p.failed,
      warnings: p.warnings,
    };
    const [rec] = await tx<{ id: number }[]>`
      INSERT INTO erp_imports (kind, file_name, file_sha256, row_count, total_cents, created_by, result)
      VALUES ('mall_skus', ${f.fileName}, ${p.sheet.sha256}, ${p.sheet.rows.length}, 0, ${actor.id}, ${tx.json(result as never)})
      RETURNING id`;
    const importId = Number(rec!.id);
    await keep(importId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'mall_sku_import',
      targetType: 'erp_import',
      targetId: importId,
      detail: {
        fileName: f.fileName,
        rows: p.sheet.rows.length,
        created: hit.length,
        updated: p.updates.length,
        changes: result.changeCount,
        submitted: f.submit,
        skuIds: result.skuIds,
        skipped: result.skipped.length,
        failed: result.failed.length,
        sha256: p.sheet.sha256,
      },
      ip,
    });
    return { id: importId, replayed: false };
  });
  return { import: await getSkuImport(deps.sql, r.id), replayed: r.replayed };
}

/** 模板：表头 + 两行示例（示例行导入前删掉；物料、供应商写本店的编码） */
export function skuImportTemplate(): Buffer {
  const widths: Record<string, number> = { SKU编码: 14, 物料名称: 18, 供应商名称: 18, 价格有效期至: 13, 适用门店: 16, 备注: 20 };
  return buildXlsx({
    name: 'SKU导入',
    columns: SHOP_SKU_IMPORT_COLUMNS.map((c) => ({ header: (SHOP_SKU_IMPORT_REQUIRED as readonly string[]).includes(c) ? `${c}*` : c, width: widths[c] ?? 11 })),
    rows: [
      ['SKU-0001', 'M001', '示例：洗发水（请替换）', 'S001', '示例供应商', 180, 13, 2, 3, 0, '2026-12-31', '', '导入前删掉示例行'],
      ['SKU-0002', 'M002', '示例：鲜牛奶（请替换）', 'S002', '', 96, 9, 1, 1, 15, '2026-06-30', '城市汤泉', '物料、供应商写编码或名称都认'],
    ],
  });
}

export function registerShopSkuImportRoutes(app: FastifyInstance, deps: Deps) {
  const manage = guardAny('purchase.manage');
  const P = '/api/erp/shop/sku-imports';
  const bodyLimit = 4 * 1024 * 1024;
  app.get(`${P}/template`, { preHandler: manage }, async (_req, reply) => {
    attachment(reply, '商城SKU导入模板.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return reply.send(skuImportTemplate());
  });
  app.get(P, { preHandler: manage }, async () => listSkuImports(deps.sql));
  app.get(`${P}/:id`, { preHandler: manage }, async (req) => getSkuImport(deps.sql, parse(idParam, req.params).id));
  app.post(`${P}/preview`, { preHandler: manage, bodyLimit }, async (req) => previewSkuImport(deps, req.body));
  app.post(P, { preHandler: manage, bodyLimit }, async (req, reply) => {
    const r = await applySkuImport(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
}

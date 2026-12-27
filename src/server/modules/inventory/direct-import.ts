// 库管入库的台账模板与一键导入（8.1.9，docs/ERP_V819.md 第 3.2 节，PENDING_DECISIONS KR4、KR5）：库存页「库管入库」旁的
// 「下载模板」「导入台账」。模板三个工作表：入库台账（表头一行，橙色必填、灰色选填，供应商、物品是下拉，点到单元格有提示）、
// 填写说明、选项（下载时的供应商、物料与单位）。上传 Excel 或 CSV → 逐行核对、预览 → 一键生成库管入库单并确认入库
// （与手填的「确认入库」一样进库存、记成本，挂账供应商记应付）。
// 按「入库日期 + 供应商 + 单据分组」合成，一张最多 100 行、超过的按顺序拆开；一份最多 500 行；有一行有问题整份不写；
// 同一份文件（按内容摘要）只能导入一次（重复入库会多出库存）。
// 加锁：操作编号的咨询锁（业务类型 receipt_import，与「确认作废」串行）→ 同一份文件的咨询锁 → 写导入记录 →
//   按日期取好单号（单号计数，与新建单据同一顺序）→ 按 id 升序锁住这次要动的全部物料 → 逐张建单、确认入库（收货单原来的锁）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  RECEIPT_IMPORT_COLUMNS,
  RECEIPT_IMPORT_LINES_PER_DOC,
  RECEIPT_IMPORT_MAX_ROWS,
  RECEIPT_IMPORT_REQUIRED,
  type ReceiptImportGroup,
  type ReceiptImportPreview,
  type ReceiptImportResult,
  type ReceiptImportRow,
} from '@shared/direct-receipts';
import { formatAmount, parseYuan } from '@shared/money';
import { lineAmountCents, toBaseQty } from '@shared/quantity';
import type { Db } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import type { Sheet } from '../../lib/sheet-read';
import { prepareImport, readImportFile } from '../../spreadsheets/run';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { replyOnce } from '../../lib/replies';
import { badRows, oneFile, sheetFile } from '../../lib/sheet-upload';
import type { Material } from '@shared/inventory';
import { isoDate, qtyMilliOf } from '../request-import';
import { loadInventorySettings } from './common';
import { createImportedDoc, nextReceiptNo } from './docs';
import { codeNameIndex, supplierMatcher } from './import-match';
import { priceGuard } from './price-guard';

const PICK_ONE = { message: '请选择一个 Excel 或 CSV 文件', path: ['csv'] };
const PreviewInput = sheetFile(120).refine(oneFile, PICK_ONE);
const ApplyInput = sheetFile(120)
  .extend({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') })
  .refine(oneFile, PICK_ONE);

const DATE_COLUMNS = ['入库日期', '生产日期', '到期日'];

type Mat = Pick<Material, 'id' | 'code' | 'formerCodes' | 'name' | 'inventoryUnit' | 'purchaseUnit' | 'purchaseFactorMilli' | 'decimals' | 'expiryTracked' | 'shelfLifeDays'>;

/** 逐行核对。返回预览（含要合成的单据）；读不了文件、表头不对的直接报错 */
const sheetOf = (f: z.infer<typeof PreviewInput>) => readImportFile(f, { required: RECEIPT_IMPORT_REQUIRED, dateColumns: DATE_COLUMNS });

async function plan(db: Db, sheet: Sheet, f: z.infer<typeof PreviewInput>, timezone: string): Promise<ReceiptImportPreview> {
  const col = (name: string) => sheet.header.indexOf(name);
  const missing = RECEIPT_IMPORT_REQUIRED.filter((c) => col(c) < 0);
  if (missing.length) throw unprocessable('IMPORT_COLUMNS', `表头少了：${missing.join('、')}（请用「下载模板」的入库台账：${RECEIPT_IMPORT_COLUMNS.join('、')}）`);
  const cell = (cells: string[], name: string) => {
    const i = col(name);
    return i < 0 ? '' : (cells[i] ?? '').trim();
  };
  const content = RECEIPT_IMPORT_COLUMNS.filter((c) => c !== '序号');
  const rows = sheet.rows.filter((r) => content.some((c) => cell(r.cells, c) !== ''));
  if (rows.length === 0) throw unprocessable('IMPORT_EMPTY', '文件里没有要导入的行');
  if (rows.length > RECEIPT_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一份文件最多 ${RECEIPT_IMPORT_MAX_ROWS} 行，请分批导入`);

  const today = todayIn(timezone);
  const settings = await loadInventorySettings(db);
  const matchSupplier = await supplierMatcher(db);
  const mats = await db<Mat[]>`
    SELECT id, code, former_codes, name, inventory_unit, purchase_unit, purchase_factor_milli, decimals, expiry_tracked, shelf_life_days
    FROM materials WHERE active AND tracked`;
  const byCodeOrName = codeNameIndex(mats);

  const out: ReceiptImportRow[] = rows.map((r) => {
    const issues: string[] = [];
    if (!settings.directReceipt) issues.push('库管入库已在库存设置里关掉');
    // 入库日期
    const dateText = cell(r.cells, '入库日期');
    let docDate: string | null = null;
    if (!dateText) issues.push('入库日期：没填');
    else {
      docDate = isoDate(dateText);
      if (!docDate) issues.push(`入库日期：「${dateText}」看不懂（写成 2026-11-18 这样）`);
      else if (docDate > today) issues.push('入库日期：不能晚于今天');
    }
    // 供应商：编号或名称
    const supText = cell(r.cells, '供应商');
    const supplier = supText ? matchSupplier(supText, issues) : null;
    if (!supText) issues.push('供应商：没填');
    // 物品：物料编号优先，其次名称
    const name = cell(r.cells, '物品名称');
    const code = cell(r.cells, '物料编号');
    let material: Mat | null = null;
    if (!name && !code) issues.push('物品名称：没填');
    if (code) {
      material = byCodeOrName.code(code);
      if (!material) issues.push(`物料编号：「${code}」不在物料档案里（或已停用、不是库存物料）`);
      else if (name && name !== material.name.trim()) {
        issues.push(`物料编号：「${code}」是「${material.name}」，与物品名称「${name}」对不上`);
        material = null;
      }
    } else if (name) {
      const found = byCodeOrName.named(name);
      if (found.length === 0) issues.push(`物品名称：「${name}」不在物料档案里；先在库存「物料」里建档`);
      else if (found.length > 1) issues.push(`物品名称：档案里有 ${found.length} 个「${name}」，请在「物料编号」写是哪一个（${found.map((m) => m.code).join('、')}）`);
      else material = found[0]!;
    }
    // 单位：空着按库存单位；写采购单位的按包装换算
    const unit = cell(r.cells, '单位');
    let pack = false;
    if (material && unit && unit !== material.inventoryUnit) {
      if (unit === material.purchaseUnit) pack = true;
      else issues.push(`单位：「${unit}」不是「${material.name}」的库存单位（${material.inventoryUnit}）或采购单位（${material.purchaseUnit}）`);
    }
    const toBase = (label: string, text: string): number | null => {
      const q = qtyMilliOf(text);
      if (q === null) {
        issues.push(text ? `${label}：「${text}」不对（要大于 0，最多 3 位小数）` : `${label}：没填`);
        return null;
      }
      if (!material) return null;
      const base = pack ? toBaseQty(q, Number(material.purchaseFactorMilli)) : q;
      if (base === null || base % 10 ** (3 - material.decimals) !== 0) {
        issues.push(`${label}：换算后不是整${material.inventoryUnit}（「${material.name}」最多 ${material.decimals} 位小数），请按${material.inventoryUnit}写`);
        return null;
      }
      return base;
    };
    const deliveredText = cell(r.cells, '送达数量');
    const deliveredMilli = toBase('送达数量', deliveredText);
    const acceptedText = cell(r.cells, '合格实收');
    let acceptedMilli = deliveredMilli;
    if (acceptedText) {
      const t = acceptedText.replace(/,/g, '').trim();
      if (t === '0') acceptedMilli = 0;
      else acceptedMilli = toBase('合格实收', acceptedText);
    }
    const rejectReason = cell(r.cells, '拒收原因');
    if (deliveredMilli !== null && acceptedMilli !== null) {
      if (acceptedMilli > deliveredMilli) issues.push('合格实收：不能多于送达数量');
      else if (acceptedMilli < deliveredMilli && !rejectReason) issues.push('拒收原因：合格实收比送达少，请写拒收原因');
    }
    if (rejectReason.length > 100) issues.push('拒收原因：最多 100 个字');
    // 单价：元，每采购单位
    const priceText = cell(r.cells, '单价');
    let priceCents: number | null = null;
    if (!priceText) issues.push('单价：没填');
    else {
      priceCents = parseYuan(priceText);
      if (priceCents === null || priceCents < 0) {
        issues.push(`单价：「${priceText}」不对（写元，最多 2 位小数）`);
        priceCents = null;
      } else if (priceCents > 100_000_000) issues.push('单价：太大了（最多 100 万元）');
    }
    const amountCents = material && priceCents !== null && acceptedMilli !== null ? lineAmountCents(acceptedMilli, priceCents, Number(material.purchaseFactorMilli)) : null;
    // 金额：选填，用来核对
    const amountText = cell(r.cells, '金额');
    if (amountText && amountCents !== null) {
      const given = parseYuan(amountText);
      if (given === null) issues.push(`金额：「${amountText}」不对（写元，最多 2 位小数）`);
      else if (Math.abs(given - amountCents) > 1) {
        issues.push(`金额：写的 ¥${formatAmount(given)} 与合格实收 × 单价算出来的 ¥${formatAmount(amountCents)} 对不上（单价按每${material!.purchaseUnit}）`);
      }
    }
    // 批号与效期
    const batchNo = cell(r.cells, '批号') || null;
    if (batchNo && batchNo.length > 40) issues.push('批号：最多 40 个字');
    const dateOf = (label: string) => {
      const t = cell(r.cells, label);
      if (!t) return null;
      const d = isoDate(t);
      if (!d) issues.push(`${label}：「${t}」看不懂（写成 2026-11-18 这样）`);
      return d;
    };
    const producedOn = dateOf('生产日期');
    const expiresOn = dateOf('到期日');
    if (material?.expiryTracked && !expiresOn && !(producedOn && material.shelfLifeDays)) {
      issues.push(`到期日：「${material.name}」管效期，请写到期日${material.shelfLifeDays ? '（或生产日期）' : ''}`);
    }
    const handler = cell(r.cells, '收货人');
    if (handler.length > 32) issues.push('收货人：最多 32 个字');
    const group = cell(r.cells, '单据分组');
    if (group.length > 40) issues.push('单据分组：最多 40 个字');
    const note = cell(r.cells, '备注');
    if (note.length > 100) issues.push('备注：最多 100 个字');
    return {
      row: r.row,
      seq: cell(r.cells, '序号'),
      docDate,
      supplier: supplier ? { id: Number(supplier.id), code: supplier.code, name: supplier.name } : null,
      material: material ? { id: Number(material.id), code: material.code, name: material.name, inventoryUnit: material.inventoryUnit, purchaseUnit: material.purchaseUnit } : null,
      deliveredMilli,
      acceptedMilli,
      unit,
      priceCents,
      amountCents,
      rejectReason,
      batchNo,
      producedOn,
      expiresOn,
      handler,
      group,
      note,
      issues,
    };
  });
  const [prev] = await db<{ id: number; createdAt: string; createdByName: string; docCount: number }[]>`
    SELECT i.id, i.created_at, s.display_name AS created_by_name, i.doc_count FROM receipt_imports i JOIN staff s ON s.id = i.created_by
    WHERE i.file_sha256 = ${sheet.sha256}`;
  const issueCount = out.filter((r) => r.issues.length).length;
  return {
    fileName: f.fileName,
    sha256: sheet.sha256,
    rows: out,
    groups: issueCount ? [] : chunks(out).map(groupOf),
    issueCount,
    amountCents: out.reduce((t, r) => t + (r.amountCents ?? 0), 0),
    previous: prev ? { id: Number(prev.id), createdAt: prev.createdAt, createdByName: prev.createdByName, docCount: Number(prev.docCount) } : null,
  };
}

const groupOf = (g: ReceiptImportRow[]): ReceiptImportGroup => ({
  docDate: g[0]!.docDate!,
  supplierName: g[0]!.supplier!.name,
  group: g[0]!.group,
  lines: g.length,
  amountCents: g.reduce((t, r) => t + (r.amountCents ?? 0), 0),
});

/** 按「入库日期 + 供应商 + 单据分组」合（按第一次出现的顺序），一张最多 100 行，超过的按顺序拆开 */
function chunks(rows: ReceiptImportRow[]): ReceiptImportRow[][] {
  const groups = new Map<string, ReceiptImportRow[]>();
  for (const r of rows) {
    const key = `${r.docDate}|${r.supplier!.id}|${r.group}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: ReceiptImportRow[][] = [];
  for (const g of groups.values()) for (let i = 0; i < g.length; i += RECEIPT_IMPORT_LINES_PER_DOC) out.push(g.slice(i, i + RECEIPT_IMPORT_LINES_PER_DOC));
  return out;
}

export async function previewReceiptImport(deps: Deps, raw: unknown): Promise<ReceiptImportPreview> {
  const f = parse(PreviewInput, raw);
  return plan(deps.sql, await sheetOf(f), f, deps.config.timezone);
}

export async function receiptImportResult(db: Db, importId: number, replayed: boolean): Promise<ReceiptImportResult> {
  const [imp] = await db<ReceiptImportResult['import'][]>`
    SELECT i.id, i.file_name, i.row_count, i.doc_count, i.amount_cents, i.created_at, s.display_name AS created_by_name
    FROM receipt_imports i JOIN staff s ON s.id = i.created_by WHERE i.id = ${importId}`;
  const docs = await db<ReceiptImportResult['docs']>`
    SELECT d.id, d.doc_no, d.doc_date, s.name AS supplier_name, d.amount_cents,
           (SELECT count(*)::int FROM inv_doc_lines l WHERE l.doc_id = d.id) AS line_count
    FROM inv_docs d JOIN suppliers s ON s.id = d.supplier_id WHERE d.import_id = ${importId} ORDER BY d.id`;
  return {
    import: { ...imp!, id: Number(imp!.id), amountCents: Number(imp!.amountCents) },
    docs,
    replayed,
  };
}

export async function applyReceiptImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<ReceiptImportResult> {
  const f = parse(ApplyInput, raw);
  const requestHash = hashRequest({ ...f, clientKey: undefined });
  const prepared = await prepareImport(sheetOf(f));
  const r = await withTx(deps.sql, async (tx) => {
    const op = { key: f.clientKey, type: 'receipt_import', requestHash, staffId: actor.id } as const;
    const done = await claimOp(tx, op, { mismatch: '该操作编号已用于另一次导入，请刷新页面后重新选择文件' });
    if (done !== null) return { id: done, replayed: true };
    const sheet = prepared();
    // 同一份文件串行处理：「以前导入过」的核对与写入不会两边都漏看（文件摘要的唯一约束兜底）
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`receipt_import:${sheet.sha256}`}, 0))`;
    const p = await plan(tx, sheet, f, deps.config.timezone);
    if (p.issueCount) throw badRows(p.rows, '导入');
    if (p.previous) {
      throw conflict('IMPORT_REPEAT', `这份文件 ${p.previous.createdByName} 已经导入过（生成 ${p.previous.docCount} 张库管入库），同一份文件不能再导入：重复入库会多出库存`, {
        importId: p.previous.id,
      });
    }
    const groups = chunks(p.rows);
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO receipt_imports (client_key, file_sha256, file_name, row_count, doc_count, amount_cents, created_by)
      VALUES (${f.clientKey}, ${p.sha256}, ${f.fileName}, ${p.rows.length}, ${groups.length}, ${p.amountCents}, ${actor.id})
      RETURNING id`;
    const importId = Number(imp!.id);
    // 先按日期取好单号，再按 id 升序锁住全部物料（与新建单据的顺序一致：单号计数 → 物料；之后每张单再锁同一批物料不会等）
    const order = groups.map((g, i) => ({ g, i })).sort((a, b) => (a.g[0]!.docDate! < b.g[0]!.docDate! ? -1 : a.g[0]!.docDate! > b.g[0]!.docDate! ? 1 : a.i - b.i));
    const docNos = new Map<number, string>();
    for (const { g, i } of order) docNos.set(i, await nextReceiptNo(tx, g[0]!.docDate!));
    const materialIds = [...new Set(p.rows.map((x) => x.material!.id))].sort((a, b) => a - b);
    await tx`SELECT id FROM materials WHERE id IN ${tx(materialIds)} ORDER BY id FOR UPDATE`;
    // 锁住物料以后再算一遍（Codex 审查 785ca18）：上面那一遍读物料时还没上锁，期间有人改了换算、单位或效期设置，
    // 数量与金额就是按旧档案算的，而开单（prepare）按新档案算——两边对不上。锁住以后的这一遍与上一遍逐行比，不一样就整份不导
    const again = await plan(tx, sheet, f, deps.config.timezone);
    if (JSON.stringify(again.rows) !== JSON.stringify(p.rows)) {
      throw conflict('IMPORT_STALE', '导入的这一刻有物料的档案（单位换算、效期等）刚被改过，这份台账没有导入；请重新预览、核对后再导入');
    }
    const note = `台账导入：${f.fileName}`.slice(0, 200);
    for (const [i, rows] of groups.entries()) {
      const head = rows[0]!;
      await createImportedDoc(
        tx,
        deps,
        {
          docType: 'receipt',
          docDate: head.docDate!,
          note: [note, head.group ? `分组 ${head.group}` : ''].filter(Boolean).join(' · ').slice(0, 200),
          supplierId: head.supplier!.id,
          purchaseOrderId: null,
          handler: head.handler,
          direct: true,
          lines: rows.map((l) => ({
            materialId: l.material!.id,
            poLineId: null,
            deliveredMilli: l.deliveredMilli!,
            acceptedMilli: l.acceptedMilli!,
            rejectReason: l.rejectReason,
            priceCents: l.priceCents!,
            batchNo: l.batchNo,
            producedOn: l.producedOn,
            expiresOn: l.expiresOn,
            note: [l.seq ? `序号 ${l.seq}` : '', l.note].filter(Boolean).join(' · ').slice(0, 100),
          })),
        },
        actor,
        { docNo: docNos.get(i)!, importId, note, refused: '没能直接入库（按审批规则要确认），台账导入整份没写' },
      );
    }
    await saveErpOp(tx, op, importId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'receipt_import',
      targetType: 'receipt_import',
      targetId: importId,
      detail: { fileName: f.fileName, rows: p.rows.length, docs: groups.length, amountCents: p.amountCents, sha256: p.sha256 },
      ip,
    });
    return { id: importId, replayed: false };
  });
  return receiptImportResult(deps.sql, r.id, r.replayed);
}

export function registerReceiptImportRoutes(app: FastifyInstance, deps: Deps) {
  const bodyLimit = 4_000_000;
  const operate = guard('inventory.operate');
  // 8.1.20 起旧的「入库台账」模板停用（店主《库存页面导入台账调整》：旧模板同步停用，PENDING_DECISIONS LD9），换成出入库台账
  // （ledger-import.ts）。导入接口还留着：只给这一版以前「结果待确认」的旧导入查回、原样重提或确认作废，页面上没有入口了
  app.get('/api/inventory/direct-receipts/template', { preHandler: operate }, async (_req, reply) => {
    return reply.code(410).send({ error: { code: 'TEMPLATE_RETIRED', message: '入库台账模板已停用，请在「库管入库」页右上角下载新的出入库台账模板' } });
  });
  // 单价保密（8.3.14 FR-08，Codex 审查 404b13f）：旧入库台账导入的预览、导入、查回结果同样按权限藏金额
  app.post('/api/inventory/direct-receipts/import/preview', { preSerialization: priceGuard, preHandler: operate, bodyLimit }, async (req) => previewReceiptImport(deps, req.body));
  app.post('/api/inventory/direct-receipts/import', { preSerialization: priceGuard, preHandler: operate, bodyLimit }, async (req, reply) =>
    replyOnce(reply, await applyReceiptImport(deps, req.body, req.actor, req.ip)),
  );
  app.get('/api/inventory/direct-receipts/imports/:id', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    return receiptImportResult(deps.sql, id, false);
  });
}

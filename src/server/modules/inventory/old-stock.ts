// 旧货入库（店主 2026-12-24，docs/OLD_STOCK.md）：给库管的临时入口，把仓库原有的货按现有数量录进总仓。
//   · 系统里有的物料加数量（已经有库存流水的也能加）；没有的自动建临时物料（编号 LS-0001 起、资料待补），采购以后补齐或并到已有物料；
//   · 库管确认就生效，不走审批；只记数量，不记货款、不碰采购单与应付；
//   · 「ERP 设置 → 旧货入库（临时）」关掉以后不能再录，录好的库存与补资料不受影响。
// 单据就是总仓的「初始库存」（inv_docs.old_stock_id 有值），每 100 行一张，冲销照原来的规则。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 旧货入库的咨询锁（同一时间只有一次在录）→ 单号、临时编号计数 → 物料（id 升序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildMatchIndex,
  guessColumns,
  isMeasuredUnit,
  isTotalRow,
  looksLikeHeader,
  matchOldStock,
  OLD_STOCK_LINES_PER_DOC,
  OLD_STOCK_MAX_ROWS,
  OLD_STOCK_TEMPLATE_FILE,
  oldStockKey,
  sameUnit,
  TEMP_CODE_PREFIX,
  type OldStockContext,
  type OldStockResult,
  type OldStockSheet,
  type OldStockTable,
} from '@shared/old-stock';
import { fitsDecimals, formatQty } from '@shared/quantity';
import type { Db, Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, isUniqueViolation, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { attachment } from '../../lib/files';
import { hashRequest } from '../../lib/idempotency';
import { readSheets, type Sheet } from '../../lib/sheet-read';
import { nextDocNo, setTxTimeouts } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { buildXlsx } from '../../lib/xlsx';
import { erpOpAbandoned } from '../erp-ops';
import { applyMove, CENTRAL_WAREHOUSE_ID, loadInventorySettings, lockMaterials, logApproval } from './common';
import { INV_DOC_META } from '@shared/inventory';

const FileInput = z
  .object({
    fileName: z.string().trim().min(1, '缺少文件名').max(120, '文件名太长'),
    csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  })
  .refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['csv'] });

const RowInput = z.object({
  row: z.number().int().min(1).max(100_000),
  materialId: z.number().int().positive().nullable(),
  name: z.string().trim().min(1, '要填名称').max(40, '名称最多 40 个字'),
  spec: z.string().trim().max(80, '规格最多 80 个字').default(''),
  unit: z.string().trim().min(1, '要填单位').max(8, '单位最多 8 个字'),
  qtyMilli: z.number('数量必须是数字').int('数量最多 3 位小数').positive('数量必须大于 0').max(1_000_000_000_000, '数量过大'),
  location: z.string().trim().max(20, '库位最多 20 个字').default(''),
  again: z.boolean().default(false),
});
const CreateInput = z.object({
  clientKey: z.uuid('操作编号格式不正确'),
  fileName: z.string().trim().max(120, '文件名太长').default(''),
  rows: z.array(RowInput).min(1, '至少录一样').max(OLD_STOCK_MAX_ROWS, `一次最多录 ${OLD_STOCK_MAX_ROWS} 样，请分批`),
});
type Row = z.output<typeof RowInput>;

const offError = () => unprocessable('OLD_STOCK_OFF', '「旧货入库」已经关掉了：新到的货请走正常收货，数量有差的用盘点调整');

// ───────────────────────── 读表格 ─────────────────────────

/** 单元格是数字的，表里常存成 12.300000000000001 这样的浮点尾巴：收成最多 6 位小数再给页面 */
const cleanNumber = (t: string) => (/^-?\d+\.\d{7,}$/.test(t) || /^-?\d+(\.\d+)?e[+-]?\d+$/i.test(t) ? String(Math.round(Number(t) * 1e6) / 1e6) : t);

/** 读库管的表格：各工作表的表头与行原样给页面，列由页面按表头猜好、库管可以改。认不出表头的表当第一行就是表头 */
export function readOldStockTable(raw: unknown): OldStockTable {
  const f = parse(FileInput, raw);
  const limits = { xlsxLimits: { maxRow: 20_000, maxCols: 200, maxCells: 200_000 } };
  let found: (Sheet & { name: string })[] = readSheets(f, { findHeader: looksLikeHeader, ...limits }).filter((s) => s.header.length > 0 && s.rows.length > 0);
  if (f.csv !== undefined && found.length && !looksLikeHeader(found[0]!.header)) found = [];
  if (found.length === 0) found = readSheets(f, { findHeader: (cells) => cells.filter(Boolean).length >= 2, ...limits }).filter((s) => s.header.length > 0 && s.rows.length > 0);
  if (found.length === 0) throw unprocessable('IMPORT_EMPTY', '表格里没有找到要录的行：第一行放表头（名称、单位、数量），下面一行一样');
  const sheets: OldStockSheet[] = found.map((s) => {
    const guess = guessColumns(s.header);
    return {
      name: s.name,
      header: s.header,
      guess,
      rows: s.rows
        .map((r) => ({ row: r.row, cells: r.cells.map(cleanNumber) }))
        .filter((r) => r.cells.some((c) => c !== '') && !(guess.name !== null && isTotalRow(r.cells[guess.name] ?? '')) && !r.cells.some((c) => isTotalRow(c))),
    };
  });
  const most = Math.max(...sheets.map((s) => s.rows.length));
  if (most > OLD_STOCK_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一次最多录 ${OLD_STOCK_MAX_ROWS} 样，这张表有 ${most} 行：请分成几个文件`);
  return { sheets };
}

/** 空白表格：库管照着填；列名就是导入时认的那几个 */
export const oldStockTemplate = () =>
  buildXlsx([
    {
      name: '旧货入库',
      columns: [
        { header: '名称', width: 26 },
        { header: '规格', width: 18 },
        { header: '单位', width: 10 },
        { header: '现有数量', width: 12 },
        { header: '库位', width: 12 },
      ],
      rows: [],
    },
  ]);

// ───────────────────────── 以前录过的 ─────────────────────────

/** 没冲销的旧货入库录过哪些；并到别的物料的算在那一样上 */
const recordedRows = (db: Db) => db<{ materialId: number; qtyMilli: number; lastOn: string }[]>`
  SELECT coalesce(m.merged_into_id, m.id) AS material_id, sum(l.qty_milli)::bigint AS qty_milli, max(d.doc_date)::text AS last_on
  FROM inv_docs d JOIN inv_doc_lines l ON l.doc_id = d.id JOIN materials m ON m.id = l.material_id
  WHERE d.old_stock_id IS NOT NULL AND d.status = 'confirmed' GROUP BY 1`;
/** 库管以前写过的名称 → 现在是哪一样（采购改了名、并到别的物料以后，同一份表再录照样对得上） */
const aliasRows = (db: Db) => db<{ key: string; materialId: number }[]>`
  SELECT m.old_stock_key AS key, x.id AS material_id FROM materials m JOIN materials x ON x.id = coalesce(m.merged_into_id, m.id)
  WHERE m.old_stock_key IS NOT NULL AND x.active AND x.tracked ORDER BY m.id`;

export async function oldStockContext(db: Db): Promise<OldStockContext> {
  const { oldStock } = await loadInventorySettings(db);
  if (!oldStock) return { on: false, recorded: [], aliases: [] };
  return { on: true, recorded: await recordedRows(db), aliases: await aliasRows(db) };
}

// ───────────────────────── 入库 ─────────────────────────

interface Known {
  id: number;
  code: string;
  barcode: string | null;
  name: string;
  specification: string;
}
interface Issue {
  row: number;
  code: 'again' | 'exists' | 'invalid';
  message: string;
}

const qtyDecimals = (milli: number) => (milli % 1000 === 0 ? 0 : milli % 100 === 0 ? 1 : milli % 10 === 0 ? 2 : 3);

/** 临时编号：LS-0001 起，一直往后排、不重用；人手建过同样编号的跳过 */
async function nextTempCodes(tx: Tx, count: number): Promise<string[]> {
  const taken = new Set((await tx<{ code: string }[]>`SELECT upper(code) AS code FROM materials WHERE code ILIKE ${`${TEMP_CODE_PREFIX}%`}`).map((r) => r.code));
  const codes: string[] = [];
  while (codes.length < count) {
    const want = count - codes.length;
    const [row] = await tx<{ lastNo: number }[]>`
      INSERT INTO doc_counters (doc_type, business_date, last_no) VALUES ('material_temp', '2026-01-01', ${want})
      ON CONFLICT (doc_type, business_date) DO UPDATE SET last_no = doc_counters.last_no + ${want}
      RETURNING last_no`;
    for (let n = Number(row!.lastNo) - want + 1; n <= Number(row!.lastNo); n++) {
      const code = `${TEMP_CODE_PREFIX}${String(n).padStart(4, '0')}`;
      if (!taken.has(code)) codes.push(code);
    }
  }
  return codes;
}

export async function createOldStock(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<OldStockResult> {
  const input = parse(CreateInput, raw);
  const requestHash = hashRequest({ ...input, clientKey: undefined });
  const date = todayIn(deps.config.timezone);
  try {
    const r = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockOpKey(tx, input.clientKey);
      const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
        SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
      if (seen) {
        if (seen.opType !== 'old_stock' || seen.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次入库，请刷新页面后重新填写');
        return { id: Number(seen.refId), replayed: true };
      }
      await assertNotFenced(tx, input.clientKey, 'old_stock', erpOpAbandoned);
      if (!(await loadInventorySettings(tx)).oldStock) throw offError();
      // 同一时间只有一次旧货入库在写：「系统里有没有」「以前录过没有」的核对与写入不会两边都漏看
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('old_stock', 0))`;
      const docNos: string[] = [];
      for (let i = 0; i < input.rows.length; i += OLD_STOCK_LINES_PER_DOC) docNos.push(await nextDocNo(tx, 'inv_opening', INV_DOC_META.opening.prefix, date));
      const mats = await lockMaterials(tx, input.rows.map((x) => x.materialId).filter((x) => x !== null));

      // 锁里重新核对一遍：页面算的只是提示
      const known = await tx<Known[]>`SELECT id, code, barcode, name, specification FROM materials WHERE active AND tracked ORDER BY id`;
      const index = buildMatchIndex(known, await aliasRows(tx));
      const recorded = new Map((await recordedRows(tx)).map((x) => [x.materialId, x]));
      const issues: Issue[] = [];
      const seenRow = new Map<string, number>();
      for (const x of input.rows) {
        const say = (code: Issue['code'], message: string) => issues.push({ row: x.row, code, message });
        const dupKey = x.materialId === null ? `n:${oldStockKey(x.name, x.spec)}` : `m:${x.materialId}`;
        const first = seenRow.get(dupKey);
        if (first !== undefined) {
          say('invalid', `和第 ${first} 行是同一样，请合成一行`);
          continue;
        }
        seenRow.set(dupKey, x.row);
        if (x.materialId === null) {
          const { exact } = matchOldStock(x.name, x.spec, index);
          if (exact) say('exists', `系统里已经有「${exact.name}」（${exact.code}），请重新核对这一行`);
          continue;
        }
        const m = mats.get(x.materialId)!;
        if (!m.active) say('invalid', `「${m.name}」已停用`);
        else if (!m.tracked) say('invalid', `「${m.name}」是候选物料，尚未纳入库存管理`);
        else if (!sameUnit(x.unit, m.inventoryUnit)) say('invalid', `「${m.name}」在系统里按「${m.inventoryUnit}」记，请换算成${m.inventoryUnit}再填`);
        else if (!fitsDecimals(x.qtyMilli, m.decimals)) say('invalid', `「${m.name}」的数量最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`);
        const before = recorded.get(x.materialId);
        if (before && !x.again) say('again', `「${m.name}」之前录过 ${formatQty(before.qtyMilli)} ${m.inventoryUnit}（${before.lastOn}），是另一批吗`);
      }
      if (issues.length) {
        const shown = issues.slice(0, 3).map((x) => `第 ${x.row} 行 ${x.message}`);
        throw unprocessable('OLD_STOCK_INVALID', `有 ${issues.length} 行要先核对：${shown.join('；')}`, { rows: issues });
      }

      const fresh = input.rows.filter((x) => x.materialId === null);
      const [imp] = await tx<{ id: number }[]>`
        INSERT INTO old_stock_imports (client_key, file_name, row_count, new_count, doc_count, created_by)
        VALUES (${input.clientKey}, ${input.fileName}, ${input.rows.length}, ${fresh.length}, ${docNos.length}, ${actor.id})
        RETURNING id`;
      const importId = Number(imp!.id);
      const target = new Map<Row, number>();
      if (fresh.length) {
        const codes = await nextTempCodes(tx, fresh.length);
        const made = await tx<{ id: number; code: string }[]>`
          INSERT INTO materials (code, name, specification, inventory_unit, decimals, purchase_unit, purchase_factor_milli, location, info_pending, old_stock_id, old_stock_key)
          SELECT x.code, x.name, x.spec, x.unit, x.decimals, x.unit, 1000, x.location, true, ${importId}, x.key
          FROM jsonb_to_recordset(${tx.json(
            fresh.map((x, i) => ({
              code: codes[i]!,
              name: x.name,
              spec: x.spec,
              unit: x.unit,
              decimals: Math.max(qtyDecimals(x.qtyMilli), isMeasuredUnit(x.unit) ? 2 : 0),
              location: x.location,
              key: oldStockKey(x.name, x.spec),
            })) as never,
          )}) AS x(code text, name text, spec text, unit text, decimals smallint, location text, key text)
          RETURNING id, code`;
        const byCode = new Map(made.map((m) => [m.code, Number(m.id)]));
        fresh.forEach((x, i) => target.set(x, byCode.get(codes[i]!)!));
        for (const [id, m] of await lockMaterials(tx, [...byCode.values()])) mats.set(id, m);
      }

      const note = (input.fileName ? `旧货入库：${input.fileName}` : '旧货入库').slice(0, 200);
      for (const [i, docNo] of docNos.entries()) {
        const rows = input.rows.slice(i * OLD_STOCK_LINES_PER_DOC, (i + 1) * OLD_STOCK_LINES_PER_DOC);
        const [doc] = await tx<{ id: number }[]>`
          INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, note, old_stock_id, created_by, submitted_by, submitted_at, confirmed_by, confirmed_at)
          VALUES (${docNo}, 'opening', 'confirmed', ${date}, ${CENTRAL_WAREHOUSE_ID}, ${note}, ${importId}, ${actor.id}, ${actor.id}, now(), ${actor.id}, now())
          RETURNING id`;
        const docId = Number(doc!.id);
        const lines = await tx<{ id: number; lineNo: number }[]>`
          INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli, note)
          SELECT ${docId}, x.no, x.mid, x.qty, m.inventory_unit, m.purchase_unit, m.purchase_factor_milli, x.note
          FROM jsonb_to_recordset(${tx.json(
            rows.map((x, n) => {
              const mid = x.materialId ?? target.get(x)!;
              const m = known.find((k) => k.id === mid);
              // 库管写的名称和档案不一样的，在明细上留一笔原来怎么写的，以后对得回那张表
              const wrote = m && oldStockKey(x.name, x.spec) !== oldStockKey(m.name, m.specification) ? `表里写的：${[x.name, x.spec].filter(Boolean).join(' ')}`.slice(0, 100) : '';
              return { no: n + 1, mid, qty: x.qtyMilli, note: wrote };
            }) as never,
          )}) AS x(no int, mid bigint, qty bigint, note text) JOIN materials m ON m.id = x.mid
          RETURNING id, line_no`;
        const lineId = new Map(lines.map((l) => [l.lineNo, Number(l.id)]));
        for (const [n, x] of rows.entries()) {
          await applyMove(tx, mats.get(x.materialId ?? target.get(x)!)!, x.qtyMilli, {
            moveType: 'opening',
            docId,
            lineId: lineId.get(n + 1)!,
            docDate: date,
            operatorId: actor.id,
            warehouseId: CENTRAL_WAREHOUSE_ID,
            warehouseName: '总仓',
          });
        }
        await logApproval(tx, 'inv_doc', docId, 'create', actor.id, note);
        await logApproval(tx, 'inv_doc', docId, 'submit', actor.id);
      }
      // 物料档案没写库位的，带上库管写的；已经有库位的不改
      const places = input.rows.filter((x) => x.materialId !== null && x.location).map((x) => ({ id: x.materialId, location: x.location }));
      if (places.length) {
        await tx`
          UPDATE materials m SET location = x.location, updated_at = now()
          FROM jsonb_to_recordset(${tx.json(places as never)}) AS x(id bigint, location text) WHERE m.id = x.id AND m.location = ''`;
      }
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'old_stock', ${requestHash}, ${importId}, ${actor.id})`;
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'old_stock',
        targetType: 'old_stock',
        targetId: importId,
        detail: { op: 'create', fileName: input.fileName, rows: input.rows.length, made: fresh.length, docs: docNos },
        ip,
      });
      return { id: importId, replayed: false };
    });
    return await oldStockResult(deps.sql, r.id, r.replayed);
  } catch (error) {
    if (isUniqueViolation(error, 'materials_code_key')) throw conflict('CODE_EXISTS', '临时编号刚被别人占用了，这次没有入库，请再点一次「确认入库」');
    throw error;
  }
}

export async function oldStockResult(db: Db, id: number, replayed = false): Promise<OldStockResult> {
  const [imp] = await db<OldStockResult['import'][]>`SELECT id, row_count, new_count FROM old_stock_imports WHERE id = ${id}`;
  if (!imp) throw notFound('这次旧货入库不存在');
  const docs = await db<OldStockResult['docs']>`SELECT id, doc_no FROM inv_docs WHERE old_stock_id = ${id} ORDER BY id`;
  const made = await db<OldStockResult['made']>`
    SELECT m.id, m.code, m.name, l.qty_milli, m.inventory_unit AS unit
    FROM materials m JOIN inv_docs d ON d.old_stock_id = ${id} JOIN inv_doc_lines l ON l.doc_id = d.id AND l.material_id = m.id
    WHERE m.old_stock_id = ${id} ORDER BY m.id`;
  return { import: imp, docs, made, replayed };
}

/**
 * 冲销旧货入库的单据以后（调用方已锁住物料）：只在这张单上用过、还没补资料的临时物料跟着停用，
 * 不留在「待补资料」里；补过资料的、别处也用过的留着。
 */
export async function retireVoidedTemps(tx: Tx, docId: number) {
  await tx`
    UPDATE materials m SET active = false, updated_at = now()
    WHERE m.info_pending AND m.active AND m.stock_milli = 0
      AND m.id IN (SELECT material_id FROM inv_doc_lines WHERE doc_id = ${docId})
      AND NOT EXISTS (SELECT 1 FROM inv_doc_lines l WHERE l.material_id = m.id AND l.doc_id <> ${docId})
      AND NOT EXISTS (SELECT 1 FROM warehouse_stock ws WHERE ws.material_id = m.id AND ws.stock_milli > 0)`;
}

export function registerOldStockRoutes(app: FastifyInstance, deps: Deps) {
  const operate = guard('inventory.operate');
  app.get('/api/inventory/old-stock', { preHandler: operate }, async () => oldStockContext(deps.sql));
  app.get('/api/inventory/old-stock/template', { preHandler: operate }, async (_req, reply) => {
    attachment(reply, OLD_STOCK_TEMPLATE_FILE, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return reply.send(oldStockTemplate());
  });
  app.get('/api/inventory/old-stock/:id', { preHandler: operate }, async (req) => oldStockResult(deps.sql, parse(idParam, req.params).id));
  app.post('/api/inventory/old-stock/read', { preHandler: operate, bodyLimit: 4_000_000 }, async (req) => {
    if (!(await loadInventorySettings(deps.sql)).oldStock) throw offError();
    return readOldStockTable(req.body);
  });
  app.post('/api/inventory/old-stock', { preHandler: operate, bodyLimit: 1_000_000 }, async (req, reply) => {
    const r = await createOldStock(deps, req.body, req.actor, req.ip);
    if (!r.replayed) reply.code(201);
    return r;
  });
}

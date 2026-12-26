// 旧货入库（店主 2026-12-24、2026-12-26，docs/OLD_STOCK.md）：给库管的临时入口，把以前进的货补录进总仓；领走的在 old-stock-out.ts。
//   · 系统里有的物料加数量（已经有库存流水的也能加）；没有的自动新建：选了小类的按小类编正式编码，分不清的先给临时编号 LS-0001 起；
//     小类、参考价、供应商没填齐的进「待补资料」，采购以后补齐或并到已有物料；
//   · 库管确认就生效，不走审批；不记货款、不碰采购单与应付；表里的单价只在系统没有参考价时带上；
//   · 同一样写了几行的都记，数量加在一起；写了日期的按那天记；
//   · 「ERP 设置 → 旧货入库（临时）」关掉以后不能再录，录好的库存与补资料不受影响。
// 单据就是总仓的「初始库存」（inv_docs.old_stock_id 有值），一天一张、每张最多 100 行；冲销看录入的月份，不看补录的日期。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 旧货入库的咨询锁（同一时间只有一次在录）→ 小类（id 升序，要取号）→
//   临时编号、单号计数 → 物料（id 升序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { formulaError } from '@shared/formula-errors';
import {
  buildMatchIndex,
  guessColumns,
  isMeasuredUnit,
  isStoppedMaterial,
  isTotalRow,
  looksLikeHeader,
  matchOldStock,
  OLD_STOCK_COL_LABELS,
  OLD_STOCK_LINES_PER_DOC,
  OLD_STOCK_MAX_ROWS,
  OLD_STOCK_TEMPLATE_FILES,
  oldDateProblem,
  oldStockKey,
  recordedBefore,
  sameUnit,
  TEMP_CODE_PREFIX,
  type MatchItem,
  type OldStockContext,
  type OldStockIssued,
  type OldStockRecorded,
  type OldStockResult,
  type OldStockSheet,
  type OldStockTable,
  type OldStockWay,
} from '@shared/old-stock';
import { CENTRAL_WAREHOUSE_ID, INV_DOC_META } from '@shared/inventory';
import { fitsDecimals, formatQty, qtyDecimals } from '@shared/quantity';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { dateIn, todayIn } from '../../lib/dates';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { replyOnce, replyXlsx } from '../../lib/replies';
import { readSheets } from '../../lib/sheet-read';
import { oneFile, sheetFile } from '../../lib/sheet-upload';
import { nextDocNo, withTx } from '../../lib/tx';
import { dateSchema, idParam, parse } from '../../lib/validate';
import { buildWorkbook, colName, type WbValidation } from '../../lib/xlsx';
import { lockCategories, nextMaterialCodes } from './category-write';
import { applyMove, infoPendingSql, loadInventorySettings, lockMaterials, logApproval, type LockedMaterial } from './common';
import { settleHolds } from './holds';

const FileInput = sheetFile(120).refine(oneFile, { message: '请选择一个 Excel 或 CSV 文件', path: ['csv'] });

/** 入库、出库每一行都有的 */
export const LineInput = z.object({
  row: z.number().int().min(1).max(100_000),
  name: z.string().trim().min(1, '要填名称').max(40, '名称最多 40 个字'),
  spec: z.string().trim().max(80, '规格最多 80 个字').default(''),
  unit: z.string().trim().min(1, '要填单位').max(8, '单位最多 8 个字'),
  qtyMilli: z.number('数量必须是数字').int('数量最多 3 位小数').positive('数量必须大于 0').max(1_000_000_000_000, '数量过大'),
  date: dateSchema().nullable().default(null),
  again: z.boolean().default(false),
});
/** 整张的：操作编号、文件名、没写日期的行按哪天记（不带就是今天） */
export const SheetInput = z.object({
  clientKey: z.uuid('操作编号格式不正确'),
  fileName: z.string().trim().max(120, '文件名太长').default(''),
  date: dateSchema().nullable().default(null),
});
export const rowsOf = <T extends z.ZodType>(row: T) => z.array(row).min(1, '至少录一行').max(OLD_STOCK_MAX_ROWS, `一次最多录 ${OLD_STOCK_MAX_ROWS} 行，请分批`);

const RowInput = LineInput.extend({
  materialId: z.number().int().positive().nullable(),
  categoryId: z.number().int().positive().nullable().default(null),
  location: z.string().trim().max(20, '存放位置最多 20 个字').default(''),
  priceE4: z.number().int().positive().max(10_000_000_000, '单价过大').nullable().default(null),
});
const CreateInput = SheetInput.extend({ rows: rowsOf(RowInput) });
type Row = z.output<typeof RowInput>;

export const offError = () => unprocessable('OLD_STOCK_OFF', '旧货的入库、出库已经关掉了：新到的货走正常收货，部门领货走领料，数量有差的用盘点调整');

// ───────────────────────── 读表格 ─────────────────────────

/** 单元格是数字的，表里常存成 12.300000000000001 这样的浮点尾巴：收成最多 6 位小数再给页面 */
const cleanNumber = (t: string) => (/^-?\d+\.\d{7,}$/.test(t) || /^-?\d+(\.\d+)?e[+-]?\d+$/i.test(t) ? String(Math.round(Number(t) * 1e6) / 1e6) : t);

/** 读库管的表格：各工作表的表头与行原样给页面，列由页面按表头猜好、库管可以改。认不出表头的表当第一行就是表头 */
export function readOldStockTable(raw: unknown, way: OldStockWay = 'in'): OldStockTable {
  const f = parse(FileInput, raw);
  const isHeader = (cells: string[]) => looksLikeHeader(cells, way);
  const limits = { xlsxLimits: { maxRow: 20_000, maxCols: 200, maxCells: 200_000 } };
  // 有一张认得出表头，就只看认得出的（空白表格里的「小类」那张不是要录的货）；都认不出才把第一行有字的当表头，让库管自己选列
  const titled = readSheets(f, { findHeader: isHeader, ...limits }).filter((s) => isHeader(s.header));
  const sheetsOf = titled.length ? titled : readSheets(f, { findHeader: (cells) => cells.filter(Boolean).length >= 2, ...limits });
  // 「录入示例」里是演示的行，不是仓库里的货
  const found = sheetsOf.filter((s) => s.header.length > 0 && s.rows.length > 0 && !/示例|样例/.test(s.name));
  if (found.length === 0) throw unprocessable('IMPORT_EMPTY', '表格里没有找到要录的行：第一行放表头（名称、单位、数量），下面一行一样');
  const sheets: OldStockSheet[] = found.map((s) => {
    const guess = guessColumns(s.header, way);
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
  if (most > OLD_STOCK_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一次最多录 ${OLD_STOCK_MAX_ROWS} 行，这张表有 ${most} 行：请分成几个文件`);
  return { sheets };
}

interface TemplateCol {
  v: string;
  width: number;
  must?: boolean;
  /** 选中这一格时的提示 */
  tip?: string;
  /** 从下拉里选：可选的值放在同名的工作表里 */
  list?: { sheet: string; range: string; cells: string[][]; error: string };
}
/** 空白表格：列名照门店《SKU 录入》《入库明细表》《出库单》的叫法，这样填好的和库管自己的表认列用同一套 */
async function templateCols(db: Db, way: OldStockWay): Promise<TemplateCol[]> {
  const date = { v: '日期', width: 13, tip: `选填，写成 2026-12-20；空着的按${way === 'in' ? '入库' : '出库'}那天记` };
  const name = { v: '商品名称', width: 26, must: true };
  const spec = { v: '规格型号', width: 18, tip: '选填；同名不同规格的要写清楚，免得当成同一样' };
  if (way === 'out') {
    const departments = await db<{ name: string }[]>`SELECT name FROM departments WHERE active ORDER BY sort_order, id`;
    return [
      date,
      { v: '领用部门', width: 16, list: { sheet: '部门', range: 'opt_department', cells: departments.map((d) => [d.name]), error: '请从下拉里选部门' } },
      { v: '商品编码', width: 14, tip: '选填；知道系统里的编码就写，对得更准' },
      name,
      spec,
      { v: '单位', width: 10, must: true },
      { v: '实发数量', width: 12, must: true, tip: '实际领走多少' },
      { v: '备注', width: 20 },
    ];
  }
  const categories = await db<{ code: string; majorName: string; name: string }[]>`SELECT code, major_name, name FROM material_categories WHERE active ORDER BY code`;
  return [
    date,
    name,
    spec,
    { v: '建档小类', width: 20, list: { sheet: '小类', range: 'opt_category', cells: categories.map((c) => [`${c.code} ${c.name}`, c.majorName]), error: '请从下拉里选小类；分不清的空着' } },
    { v: '库存单位', width: 10, must: true, tip: '按能数的最小单位写，例如「瓶」不写「箱」；入库以后不能改' },
    { v: '入库数量', width: 12, must: true, tip: '这次进了多少；领走的另外录「旧货出库」' },
    { v: '单价', width: 10, tip: '选填，元；系统里还没有参考价的会带上，不记货款' },
    { v: '存放位置', width: 14 },
  ];
}
export async function oldStockTemplate(db: Db, way: OldStockWay = 'in'): Promise<Buffer> {
  const cols = await templateCols(db, way);
  const last = OLD_STOCK_MAX_ROWS + 1;
  const at = (i: number) => `${colName(i)}2:${colName(i)}${last}`;
  const lists = cols.flatMap((c) => (c.list?.cells.length ? [c.list] : []));
  return buildWorkbook(
    [
      {
        name: way === 'in' ? '旧货入库' : '旧货出库',
        widths: cols.map((c) => c.width),
        freezeRows: 1,
        active: true,
        rows: [{ height: 24, cells: cols.map((c) => ({ v: c.v, style: c.must ? ('required' as const) : ('optional' as const) })) }],
        validations: cols.flatMap((c, i): WbValidation[] => {
          if (c.list?.cells.length) return [{ sqref: at(i), list: { name: c.list.range }, error: c.list.error }];
          return c.tip ? [{ sqref: at(i), promptTitle: c.v, prompt: c.tip }] : [];
        }),
      },
      ...lists.map((l) => ({ name: l.sheet, widths: [24, 16], rows: l.cells.map((cells) => ({ cells })) })),
    ],
    lists.map((l) => ({ name: l.range, sheet: l.sheet, range: `$A$1:$A$${l.cells.length}` })),
  );
}

// ───────────────────────── 以前录过的 ─────────────────────────

/** 没冲销的旧货入库录过哪些；并到别的物料的算在那一样上 */
const recordedRows = (db: Db) => db<OldStockRecorded[]>`
  SELECT coalesce(m.merged_into_id, m.id) AS material_id, d.doc_date::text AS date, sum(l.qty_milli)::bigint AS qty_milli
  FROM inv_docs d JOIN inv_doc_lines l ON l.doc_id = d.id JOIN materials m ON m.id = l.material_id
  WHERE d.old_stock_id IS NOT NULL AND d.doc_type = 'opening' AND d.status = 'confirmed' GROUP BY 1, 2`;
/** 没冲销的旧货出库录过哪些 */
export const issuedRows = (db: Db) => db<OldStockIssued[]>`
  SELECT coalesce(m.merged_into_id, m.id) AS material_id, d.department_id, d.doc_date::text AS date, sum(l.qty_milli)::bigint AS qty_milli
  FROM inv_docs d JOIN inv_doc_lines l ON l.doc_id = d.id JOIN materials m ON m.id = l.material_id
  WHERE d.old_stock_id IS NOT NULL AND d.doc_type = 'issue' AND d.status = 'confirmed' GROUP BY 1, 2, 3`;
/** 库管以前写过的名称 → 现在是哪一样（采购改了名、并到别的物料以后，同一份表再录照样对得上） */
const aliasRows = (db: Db) => db<{ key: string; materialId: number }[]>`
  SELECT m.old_stock_key AS key, x.id AS material_id FROM materials m JOIN materials x ON x.id = coalesce(m.merged_into_id, m.id)
  WHERE m.old_stock_key IS NOT NULL AND x.active AND x.tracked ORDER BY m.id`;

export async function oldStockContext(db: Db): Promise<OldStockContext> {
  const { oldStock } = await loadInventorySettings(db);
  if (!oldStock) return { on: false, recorded: [], issued: [], aliases: [] };
  return { on: true, recorded: await recordedRows(db), issued: await issuedRows(db), aliases: await aliasRows(db) };
}

// ───────────────────────── 入库 ─────────────────────────

interface Known extends MatchItem {
  active: boolean;
  tracked: boolean;
  fromOldStock: boolean;
  mergedIntoId: number | null;
}
export interface RowIssue {
  row: number;
  code: 'again' | 'exists' | 'stopped' | 'short' | 'invalid';
  message: string;
}

/** 临时编号：LS-0001 起，一直往后排、不重用；人手建过同样编号的跳过 */
async function nextTempCodes(tx: Tx, count: number): Promise<string[]> {
  const taken = new Set((await tx<{ code: string }[]>`SELECT upper(code) AS code FROM materials WHERE upper(code) LIKE ${`${TEMP_CODE_PREFIX}%`}`).map((r) => r.code));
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

/** 名称、规格、单位还是 #REF! 这样坏了的公式：不能照着建出一样来（页面已经先说过一遍） */
export function formulaProblem(x: Pick<Row, 'name' | 'spec' | 'unit'>): string | null {
  const bad = (['name', 'spec', 'unit'] as const).filter((c) => formulaError(x[c]));
  return bad.length ? `${bad.map((c) => OLD_STOCK_COL_LABELS[c]).join('、')}的公式坏了，表里是 ${formulaError(x[bad[0]!])}：改成对的内容` : null;
}
/** 对上了系统里的那一样，这一行能不能记；没问题为 null */
export function lineProblem(x: Pick<Row, 'unit' | 'qtyMilli'>, m: LockedMaterial): string | null {
  if (!m.active) return `「${m.name}」已停用`;
  if (!m.tracked) return `「${m.name}」是候选物料，还没纳入库存`;
  if (!sameUnit(x.unit, m.inventoryUnit)) return `「${m.name}」在系统里按「${m.inventoryUnit}」记，请换算成${m.inventoryUnit}再填`;
  return fitsDecimals(x.qtyMilli, m.decimals) ? null : `「${m.name}」的数量最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`;
}
export function byMaterial<T extends { materialId: number }>(rows: readonly T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const x of rows) map.set(x.materialId, [...(map.get(x.materialId) ?? []), x]);
  return map;
}

/** 锁里重新核对每一行：页面算的只是提示。返回要先改的几行 */
async function checkRows(tx: Tx, rows: Row[], mats: Map<number, LockedMaterial>, today: string): Promise<RowIssue[]> {
  const all = await tx<Known[]>`
    SELECT id, code, barcode, former_codes, name, specification, active, tracked, old_stock_id IS NOT NULL AS from_old_stock, merged_into_id FROM materials ORDER BY id`;
  const usable = buildMatchIndex(
    all.filter((m) => m.active && m.tracked),
    await aliasRows(tx),
  );
  const stopped = buildMatchIndex(all.filter(isStoppedMaterial), []);
  const recorded = byMaterial(await recordedRows(tx));
  const issues: RowIssue[] = [];
  const units = new Map<string, Row>();
  for (const x of rows) {
    const say = (code: RowIssue['code'], message: string) => issues.push({ row: x.row, code, message });
    const wrong = formulaProblem(x) ?? (x.date ? oldDateProblem(x.date, today) : null);
    if (wrong) {
      say('invalid', wrong);
      continue;
    }
    if (x.materialId === null) {
      // 新物品写了几行的只建一样，单位要一致
      const key = oldStockKey(x.name, x.spec);
      const first = units.get(key) ?? x;
      units.set(key, first);
      const { exact } = matchOldStock(x.name, x.spec, usable);
      const off = exact ? null : matchOldStock(x.name, x.spec, stopped).exact;
      if (exact) say('exists', `系统里已经有「${exact.name}」（${exact.code}），请重新核对这一行；不是同一样的，把规格写清楚`);
      else if (off) say('stopped', `系统里有「${off.name}」（${off.code}），但${off.active ? '还是候选、没纳入库存' : '已经停用'}：请采购先启用，再录`);
      else if (!sameUnit(first.unit, x.unit)) say('invalid', `和第 ${first.row} 行是同一样，单位要一样（那行写的是「${first.unit}」）`);
      continue;
    }
    const m = mats.get(x.materialId)!;
    const problem = lineProblem(x, m);
    if (problem) say('invalid', problem);
    const before = recordedBefore(recorded.get(x.materialId), x.date);
    if (before && !x.again) say('again', `「${m.name}」之前录过 ${formatQty(before.qtyMilli)} ${m.inventoryUnit}（${before.lastOn}），是另一笔吗`);
  }
  return issues;
}

/** 一样新物品：同一样写了几行的合成一样，小类、存放位置、单价取第一个写了的 */
interface Fresh {
  key: string;
  row: number;
  name: string;
  spec: string;
  unit: string;
  categoryId: number | null;
  location: string;
  priceE4: number | null;
  decimals: number;
}
function freshOf(rows: Row[]): Map<string, Fresh> {
  const out = new Map<string, Fresh>();
  for (const x of rows) {
    if (x.materialId !== null) continue;
    const key = oldStockKey(x.name, x.spec);
    const decimals = Math.max(qtyDecimals(x.qtyMilli), isMeasuredUnit(x.unit) ? 2 : 0);
    const had = out.get(key);
    if (!had) out.set(key, { key, row: x.row, name: x.name, spec: x.spec, unit: x.unit, categoryId: x.categoryId, location: x.location, priceE4: x.priceE4, decimals });
    else {
      had.categoryId ??= x.categoryId;
      had.priceE4 ??= x.priceE4;
      had.location ||= x.location;
      had.decimals = Math.max(had.decimals, decimals);
    }
  }
  return out;
}
/** 万分之一元 / 库存单位 → 参考价（分 / 采购单位） */
const refCents = (priceE4: number, factorMilli: number) => Math.round((priceE4 * factorMilli) / 100_000);

/** 给新物品编码：选了小类的按小类接着往下编，没选的给临时编号。返回每行的编码与小类 */
async function codesFor(tx: Tx, fresh: Fresh[]) {
  const categories = await lockCategories(
    tx,
    fresh.flatMap((x) => (x.categoryId === null ? [] : [x.categoryId])),
    true,
  );
  const issues: RowIssue[] = [];
  for (const x of fresh) {
    const c = x.categoryId === null ? null : categories.get(x.categoryId)!;
    if (c && !c.active) issues.push({ row: x.row, code: 'invalid', message: `小类「${c.code} ${c.name}」已经停用，请换一个` });
  }
  const codes = new Map<Fresh, string>();
  if (issues.length) return { issues, codes, categories };
  for (const c of categories.values()) {
    const rows = fresh.filter((x) => x.categoryId === c.id);
    const next = await nextMaterialCodes(tx, c, rows.length);
    rows.forEach((x, i) => codes.set(x, next[i]!));
  }
  const temps = fresh.filter((x) => x.categoryId === null);
  if (temps.length) {
    const next = await nextTempCodes(tx, temps.length);
    temps.forEach((x, i) => codes.set(x, next[i]!));
  }
  return { issues, codes, categories };
}

export const mustCheck = (issues: RowIssue[]) =>
  unprocessable(
    'OLD_STOCK_INVALID',
    `有 ${issues.length} 行要先核对：${issues
      .slice(0, 3)
      .map((x) => `第 ${x.row} 行 ${x.message}`)
      .join('；')}`,
    { rows: issues },
  );

export async function createOldStock(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<OldStockResult> {
  const input = parse(CreateInput, raw);
  const op = { key: input.clientKey, type: 'old_stock', requestHash: hashRequest({ ...input, clientKey: undefined }), staffId: actor.id } as const;
  const freshBy = freshOf(input.rows);
  const fresh = [...freshBy.values()];
  const run = () =>
    withTx(deps.sql, async (tx) => {
      const prior = await claimOp(tx, op);
      if (prior !== null) return { id: prior, replayed: true };
      if (!(await loadInventorySettings(tx)).oldStock) throw offError();
      // 同一时间只有一次旧货入库在写：「系统里有没有」「以前录过没有」的核对与写入不会两边都漏看
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('old_stock', 0))`;
      const { issues: bad, codes, categories } = await codesFor(tx, fresh);
      if (bad.length) throw mustCheck(bad);
      const today = todayIn(deps.config.timezone);
      const plans = planDocs(input.rows, (x) => x.date ?? input.date ?? today);
      const docNos: string[] = [];
      for (const d of plans) docNos.push(await nextDocNo(tx, 'inv_opening', INV_DOC_META.opening.prefix, d.key));
      const mats = await lockMaterials(
        tx,
        input.rows.flatMap((x) => (x.materialId === null ? [] : [{ materialId: x.materialId }])),
      );
      const wrongDate = input.date && oldDateProblem(input.date, today);
      if (wrongDate) throw unprocessable('OLD_STOCK_DATE', wrongDate);
      const issues = await checkRows(tx, input.rows, mats, today);
      if (issues.length) throw mustCheck(issues);

      const [imp] = await tx<{ id: number }[]>`
        INSERT INTO old_stock_imports (client_key, file_name, row_count, new_count, doc_count, created_by)
        VALUES (${input.clientKey}, ${input.fileName}, ${input.rows.length}, ${fresh.length}, ${docNos.length}, ${actor.id})
        RETURNING id`;
      const importId = Number(imp!.id);
      const madeId = new Map<string, number>();
      const target = (x: Row) => x.materialId ?? madeId.get(oldStockKey(x.name, x.spec))!;
      if (fresh.length) {
        const made = await tx<{ id: number; code: string }[]>`
          INSERT INTO materials (code, name, specification, category, category_id, inventory_unit, decimals, purchase_unit, purchase_factor_milli, ref_price_cents, location, old_stock_id, old_stock_key)
          SELECT x.code, x.name, x.spec, x.category, x.category_id, x.unit, x.decimals, x.unit, 1000, x.price, x.location, ${importId}, x.key
          FROM jsonb_to_recordset(${tx.json(
            fresh.map((x) => ({
              code: codes.get(x)!,
              name: x.name,
              spec: x.spec,
              category: x.categoryId === null ? '' : categories.get(x.categoryId)!.text,
              category_id: x.categoryId,
              unit: x.unit,
              decimals: x.decimals,
              price: x.priceE4 === null ? null : refCents(x.priceE4, 1000),
              location: x.location,
              key: x.key,
            })) as never,
          )}) AS x(code text, name text, spec text, category text, category_id bigint, unit text, decimals smallint, price bigint, location text, key text)
          RETURNING id, code`;
        const idOf = new Map(made.map((m) => [m.code, Number(m.id)]));
        for (const x of fresh) madeId.set(x.key, idOf.get(codes.get(x)!)!);
        for (const [id, m] of await lockMaterials(
          tx,
          made.map((m) => ({ materialId: Number(m.id) })),
        ))
          mats.set(id, m);
      }
      await fillBlanks(tx, input.rows, mats);
      await writeDocs(tx, { plans, target, mats, docNos, importId, fileName: input.fileName }, actor);
      await settleHolds(tx, [...mats.keys()], { cause: 'stock', actorId: actor.id });
      await saveErpOp(tx, op, importId);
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
  // 自动编的号刚好被别处（导入、手填）用掉时换下一个再来，最多三次；每次都是新的事务，前一次整笔没写
  for (let tries = 1; ; tries += 1) {
    try {
      const r = await run();
      return await oldStockResult(deps.sql, r.id, r.replayed);
    } catch (error) {
      if (!isUniqueViolation(error, 'materials_code_key')) throw error;
      if (tries >= 3) throw conflict('CODE_EXISTS', '新物品的编码刚被别人占用了，这次没有入库，请再点一次「确认入库」');
    }
  }
}

/** 同一天（同一个部门）的放一张单，每张最多 100 行；按天从早到晚排 */
export function planDocs<T>(rows: readonly T[], keyOf: (x: T) => string): { key: string; rows: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const x of rows) {
    const key = keyOf(x);
    const list = groups.get(key);
    if (list) list.push(x);
    else groups.set(key, [x]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([key, list]) =>
      Array.from({ length: Math.ceil(list.length / OLD_STOCK_LINES_PER_DOC) }, (_, i) => ({ key, rows: list.slice(i * OLD_STOCK_LINES_PER_DOC, (i + 1) * OLD_STOCK_LINES_PER_DOC) })),
    );
}

/** 已有的物料：档案里空着的库位、参考价带上库管写的，已经有的不改。参考价要在记流水之前填好，成本按它起算 */
async function fillBlanks(tx: Tx, rows: Row[], mats: Map<number, LockedMaterial>) {
  const places = new Map<number, string>();
  const prices = new Map<number, number>();
  for (const x of rows) {
    if (x.materialId === null) continue;
    const m = mats.get(x.materialId)!;
    if (x.location && !places.has(m.id)) places.set(m.id, x.location);
    if (x.priceE4 !== null && m.refPriceCents === null && !prices.has(m.id)) prices.set(m.id, refCents(x.priceE4, m.purchaseFactorMilli));
  }
  if (places.size) {
    await tx`
      UPDATE materials m SET location = x.location, updated_at = now()
      FROM jsonb_to_recordset(${tx.json([...places].map(([id, location]) => ({ id, location })) as never)}) AS x(id bigint, location text) WHERE m.id = x.id AND m.location = ''`;
  }
  if (prices.size) {
    await tx`
      UPDATE materials m SET ref_price_cents = x.price, updated_at = now()
      FROM jsonb_to_recordset(${tx.json([...prices].map(([id, price]) => ({ id, price })) as never)}) AS x(id bigint, price bigint) WHERE m.id = x.id`;
    for (const [id, price] of prices) mats.get(id)!.refPriceCents = price;
  }
}

/** 表里写的名称和档案不一样的，在明细上留一笔原来怎么写的，以后对得回那张表 */
export const wroteNote = (x: { name: string; spec: string }, m: LockedMaterial) =>
  oldStockKey(x.name, '') === oldStockKey(m.name, '') || x.name.trim().toLowerCase() === m.code.toLowerCase() ? '' : `表里写的：${[x.name, x.spec].filter(Boolean).join(' ')}`;

/** 写一张当场生效的旧货单据（单头、明细、登记与提交的记录），返回各行的明细 id。流水由调用方记 */
export async function insertOldDoc(
  tx: Tx,
  o: {
    docNo: string;
    docType: 'opening' | 'issue';
    date: string;
    warehouseId: number;
    departmentId: number | null;
    note: string;
    importId: number;
    lines: { materialId: number; qtyMilli: number; note: string }[];
  },
  actor: Actor,
): Promise<{ docId: number; lineIds: number[] }> {
  const [doc] = await tx<{ id: number }[]>`
    INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, department_id, note, old_stock_id, created_by, submitted_by, submitted_at, confirmed_by, confirmed_at)
    VALUES (${o.docNo}, ${o.docType}, 'confirmed', ${o.date}, ${o.warehouseId}, ${o.departmentId}, ${o.note.slice(0, 200)}, ${o.importId}, ${actor.id}, ${actor.id}, now(), ${actor.id}, now())
    RETURNING id`;
  const docId = Number(doc!.id);
  const lines = await tx<{ id: number; lineNo: number }[]>`
    INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli, note)
    SELECT ${docId}, x.no, x.mid, x.qty, m.inventory_unit, m.purchase_unit, m.purchase_factor_milli, x.note
    FROM jsonb_to_recordset(${tx.json(o.lines.map((l, n) => ({ no: n + 1, mid: l.materialId, qty: l.qtyMilli, note: l.note.slice(0, 100) })) as never)}) AS x(no int, mid bigint, qty bigint, note text)
    JOIN materials m ON m.id = x.mid
    RETURNING id, line_no`;
  await logApproval(tx, 'inv_doc', docId, 'create', actor.id, o.note.slice(0, 200));
  await logApproval(tx, 'inv_doc', docId, 'submit', actor.id);
  const byNo = new Map(lines.map((l) => [Number(l.lineNo), Number(l.id)]));
  return { docId, lineIds: o.lines.map((_, n) => byNo.get(n + 1)!) };
}

/** 开总仓的初始库存单并记流水，当场生效 */
async function writeDocs(
  tx: Tx,
  o: { plans: { key: string; rows: Row[] }[]; target: (x: Row) => number; mats: Map<number, LockedMaterial>; docNos: string[]; importId: number; fileName: string },
  actor: Actor,
) {
  const note = o.fileName ? `旧货入库：${o.fileName}` : '旧货入库';
  for (const [i, d] of o.plans.entries()) {
    const lines = d.rows.map((x) => ({ materialId: o.target(x), qtyMilli: x.qtyMilli, note: wroteNote(x, o.mats.get(o.target(x))!) }));
    const doc = { docNo: o.docNos[i]!, docType: 'opening' as const, date: d.key, warehouseId: CENTRAL_WAREHOUSE_ID, departmentId: null, note, importId: o.importId, lines };
    const { docId, lineIds } = await insertOldDoc(tx, doc, actor);
    for (const [n, l] of lines.entries()) {
      const ref = { moveType: 'opening' as const, docId, lineId: lineIds[n]!, docDate: d.key, operatorId: actor.id, warehouseId: CENTRAL_WAREHOUSE_ID, warehouseName: '总仓' };
      await applyMove(tx, o.mats.get(l.materialId)!, l.qtyMilli, ref);
    }
  }
}

export async function oldStockResult(db: Db, id: number, replayed = false): Promise<OldStockResult> {
  const [imp] = await db<OldStockResult['import'][]>`SELECT id, row_count, new_count FROM old_stock_imports WHERE id = ${id}`;
  if (!imp) throw notFound('这次旧货入库不存在');
  const docs = await db<OldStockResult['docs']>`
    SELECT d.id, d.doc_no, d.doc_date::text AS doc_date, dep.name AS department, (SELECT count(*)::int FROM inv_doc_lines l WHERE l.doc_id = d.id) AS lines
    FROM inv_docs d LEFT JOIN departments dep ON dep.id = d.department_id WHERE d.old_stock_id = ${id} ORDER BY d.id`;
  const made = await db<OldStockResult['made']>`
    SELECT m.id, m.code, m.name, sum(l.qty_milli)::bigint AS qty_milli, m.inventory_unit AS unit
    FROM materials m JOIN inv_docs d ON d.old_stock_id = ${id} JOIN inv_doc_lines l ON l.doc_id = d.id AND l.material_id = m.id
    WHERE m.old_stock_id = ${id} GROUP BY m.id ORDER BY m.id`;
  return { import: { ...imp, id: Number(imp.id) }, docs, made, replayed };
}

/**
 * 冲销旧货入库的单据以后（调用方已锁住物料）：只在这张单上用过、资料还没补齐的新物品跟着停用，不留在「待补资料」里；
 * 补齐了的、别处也用过的留着。再录一次会重新建一样
 */
export async function retireVoided(tx: Tx, docId: number) {
  await tx`
    UPDATE materials m SET active = false, updated_at = now()
    WHERE ${infoPendingSql(tx)} AND m.stock_milli = 0
      AND m.id IN (SELECT material_id FROM inv_doc_lines WHERE doc_id = ${docId})
      AND NOT EXISTS (SELECT 1 FROM inv_doc_lines l WHERE l.material_id = m.id AND l.doc_id <> ${docId})
      AND NOT EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.material_id = m.id)
      AND NOT EXISTS (SELECT 1 FROM purchase_request_lines l WHERE l.material_id = m.id)
      AND NOT EXISTS (SELECT 1 FROM mall_skus k WHERE k.material_id = m.id)
      AND NOT EXISTS (SELECT 1 FROM warehouse_stock ws WHERE ws.material_id = m.id AND ws.stock_milli > 0)`;
}

/** 旧货单据是补录的，日期可以是以前的月份：冲销看录进来的那天，录错了当月能冲。不是旧货单据为 null */
export async function oldStockEnteredOn(db: Db, docId: number, timeZone: string): Promise<string | null> {
  const [d] = await db<{ at: string }[]>`SELECT created_at AS at FROM inv_docs WHERE id = ${docId} AND old_stock_id IS NOT NULL`;
  return d ? dateIn(d.at, timeZone) : null;
}

const WayInput = z.object({ way: z.enum(['in', 'out']).default('in') });

export function registerOldStockRoutes(app: FastifyInstance, deps: Deps) {
  const operate = guard('inventory.operate');
  app.get('/api/inventory/old-stock', { preHandler: operate }, async () => oldStockContext(deps.sql));
  app.get('/api/inventory/old-stock/template', { preHandler: operate }, async (req, reply) => {
    const { way } = parse(WayInput, req.query);
    return replyXlsx(reply, OLD_STOCK_TEMPLATE_FILES[way], await oldStockTemplate(deps.sql, way));
  });
  app.get('/api/inventory/old-stock/:id', { preHandler: operate }, async (req) => oldStockResult(deps.sql, parse(idParam, req.params).id));
  app.post('/api/inventory/old-stock/read', { preHandler: operate, bodyLimit: 4_000_000 }, async (req) => {
    if (!(await loadInventorySettings(deps.sql)).oldStock) throw offError();
    return readOldStockTable(req.body, parse(WayInput, req.query).way);
  });
  app.post('/api/inventory/old-stock', { preHandler: operate, bodyLimit: 1_000_000 }, async (req, reply) => replyOnce(reply, await createOldStock(deps, req.body, req.actor, req.ip)));
}

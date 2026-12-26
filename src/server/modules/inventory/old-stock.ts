// 旧货入库（店主 2026-12-24、2026-12-26，docs/OLD_STOCK.md）：给库管的临时入口，把仓库原有的货按现有数量录进总仓。
//   · 系统里有的物料加数量（已经有库存流水的也能加）；没有的自动新建：选了小类的按小类编正式编码，分不清的先给临时编号 LS-0001 起；
//     小类、参考价、供应商没填齐的进「待补资料」，采购以后补齐或并到已有物料；
//   · 库管确认就生效，不走审批；只记数量，不记货款、不碰采购单与应付；
//   · 「ERP 设置 → 旧货入库（临时）」关掉以后不能再录，录好的库存与补资料不受影响。
// 单据就是总仓的「初始库存」（inv_docs.old_stock_id 有值），每 100 行一张，冲销照原来的规则。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 旧货入库的咨询锁（同一时间只有一次在录）→ 小类（id 升序，要取号）→
//   临时编号、单号计数 → 物料（id 升序）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildMatchIndex,
  guessColumns,
  isMeasuredUnit,
  isStoppedMaterial,
  isTotalRow,
  looksLikeHeader,
  matchOldStock,
  OLD_STOCK_LINES_PER_DOC,
  OLD_STOCK_MAX_ROWS,
  OLD_STOCK_TEMPLATE_FILE,
  oldStockKey,
  sameUnit,
  TEMP_CODE_PREFIX,
  type MatchItem,
  type OldStockContext,
  type OldStockResult,
  type OldStockSheet,
  type OldStockTable,
} from '@shared/old-stock';
import { CENTRAL_WAREHOUSE_ID, INV_DOC_META } from '@shared/inventory';
import { fitsDecimals, formatQty } from '@shared/quantity';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { replyOnce, replyXlsx } from '../../lib/replies';
import { readSheets } from '../../lib/sheet-read';
import { oneFile, sheetFile } from '../../lib/sheet-upload';
import { nextDocNo, withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { buildWorkbook } from '../../lib/xlsx';
import { lockCategories, nextMaterialCodes } from './category-write';
import { applyMove, infoPendingSql, loadInventorySettings, lockMaterials, logApproval, type LockedMaterial } from './common';
import { settleHolds } from './holds';

const FileInput = sheetFile(120).refine(oneFile, { message: '请选择一个 Excel 或 CSV 文件', path: ['csv'] });

const RowInput = z.object({
  row: z.number().int().min(1).max(100_000),
  materialId: z.number().int().positive().nullable(),
  name: z.string().trim().min(1, '要填名称').max(40, '名称最多 40 个字'),
  spec: z.string().trim().max(80, '规格最多 80 个字').default(''),
  unit: z.string().trim().min(1, '要填单位').max(8, '单位最多 8 个字'),
  qtyMilli: z.number('数量必须是数字').int('数量最多 3 位小数').positive('数量必须大于 0').max(1_000_000_000_000, '数量过大'),
  categoryId: z.number().int().positive().nullable().default(null),
  location: z.string().trim().max(20, '存放位置最多 20 个字').default(''),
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
  // 有一张认得出表头，就只看认得出的（空白表格里的「小类」那张不是要录的货）；都认不出才把第一行有字的当表头，让库管自己选列
  const titled = readSheets(f, { findHeader: looksLikeHeader, ...limits }).filter((s) => looksLikeHeader(s.header));
  const sheetsOf = titled.length ? titled : readSheets(f, { findHeader: (cells) => cells.filter(Boolean).length >= 2, ...limits });
  // 「录入示例」里是演示的行，不是仓库里的货
  const found = sheetsOf.filter((s) => s.header.length > 0 && s.rows.length > 0 && !/示例|样例/.test(s.name));
  if (found.length === 0) throw unprocessable('IMPORT_EMPTY', '表格里没有找到要录的行：第一行放表头（名称、单位、现有数量），下面一行一样');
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

const TEMPLATE_COLS = [
  { v: '商品名称', width: 26, must: true },
  { v: '规格型号', width: 18, must: false },
  { v: '建档小类', width: 20, must: false },
  { v: '库存单位', width: 10, must: true },
  { v: '现有数量', width: 12, must: true },
  { v: '存放位置', width: 14, must: false },
];
/** 空白表格：列名照门店《SKU 录入》表，另加「现有数量」「存放位置」；小类从下拉里选 */
export async function oldStockTemplate(db: Db): Promise<Buffer> {
  const categories = await db<{ code: string; majorName: string; name: string }[]>`SELECT code, major_name, name FROM material_categories WHERE active ORDER BY code`;
  const last = OLD_STOCK_MAX_ROWS + 1;
  return buildWorkbook(
    [
      {
        name: '旧货入库',
        widths: TEMPLATE_COLS.map((c) => c.width),
        freezeRows: 1,
        active: true,
        rows: [{ height: 24, cells: TEMPLATE_COLS.map((c) => ({ v: c.v, style: c.must ? ('required' as const) : ('optional' as const) })) }],
        validations: [
          { sqref: `B2:B${last}`, promptTitle: '规格型号', prompt: '选填；同名不同规格的要写清楚，免得当成同一样' },
          ...(categories.length ? [{ sqref: `C2:C${last}`, list: { name: 'opt_category' }, error: '请从下拉里选小类；分不清的空着' }] : []),
          { sqref: `D2:D${last}`, promptTitle: '库存单位', prompt: '按能数的最小单位写，例如「瓶」不写「箱」；入库以后不能改' },
          { sqref: `E2:E${last}`, promptTitle: '现有数量', prompt: '仓库里现在实际有多少，不补以前的进出' },
        ],
      },
      { name: '小类', widths: [24, 16], rows: categories.map((c) => ({ cells: [`${c.code} ${c.name}`, c.majorName] })) },
    ],
    categories.length ? [{ name: 'opt_category', sheet: '小类', range: `$A$1:$A$${categories.length}` }] : [],
  );
}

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

interface Known extends MatchItem {
  active: boolean;
  tracked: boolean;
  fromOldStock: boolean;
  mergedIntoId: number | null;
}
interface Issue {
  row: number;
  code: 'again' | 'exists' | 'stopped' | 'invalid';
  message: string;
}

const qtyDecimals = (milli: number) => (milli % 1000 === 0 ? 0 : milli % 100 === 0 ? 1 : milli % 10 === 0 ? 2 : 3);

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

/** 锁里重新核对每一行：页面算的只是提示。返回要先改的几行 */
async function checkRows(tx: Tx, rows: Row[], mats: Map<number, LockedMaterial>): Promise<Issue[]> {
  const all = await tx<Known[]>`
    SELECT id, code, barcode, former_codes, name, specification, active, tracked, old_stock_id IS NOT NULL AS from_old_stock, merged_into_id FROM materials ORDER BY id`;
  const usable = buildMatchIndex(
    all.filter((m) => m.active && m.tracked),
    await aliasRows(tx),
  );
  const stopped = buildMatchIndex(all.filter(isStoppedMaterial), []);
  const recorded = new Map((await recordedRows(tx)).map((x) => [x.materialId, x]));
  const issues: Issue[] = [];
  const seen = new Map<string, number>();
  for (const x of rows) {
    const say = (code: Issue['code'], message: string) => issues.push({ row: x.row, code, message });
    const dupKey = x.materialId === null ? `n:${oldStockKey(x.name, x.spec)}` : `m:${x.materialId}`;
    const first = seen.get(dupKey);
    if (first !== undefined) {
      say('invalid', `和第 ${first} 行是同一样，请合成一行`);
      continue;
    }
    seen.set(dupKey, x.row);
    if (x.materialId === null) {
      const { exact } = matchOldStock(x.name, x.spec, usable);
      const off = exact ? null : matchOldStock(x.name, x.spec, stopped).exact;
      if (exact) say('exists', `系统里已经有「${exact.name}」（${exact.code}），请重新核对这一行；不是同一样的，把规格写清楚`);
      else if (off) say('stopped', `系统里有「${off.name}」（${off.code}），但${off.active ? '还是候选、没纳入库存' : '已经停用'}：请采购先启用，再录`);
      continue;
    }
    const m = mats.get(x.materialId)!;
    if (!m.active) say('invalid', `「${m.name}」已停用`);
    else if (!m.tracked) say('invalid', `「${m.name}」是候选物料，还没纳入库存`);
    else if (!sameUnit(x.unit, m.inventoryUnit)) say('invalid', `「${m.name}」在系统里按「${m.inventoryUnit}」记，请换算成${m.inventoryUnit}再填`);
    else if (!fitsDecimals(x.qtyMilli, m.decimals)) say('invalid', `「${m.name}」的数量最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`);
    const before = recorded.get(x.materialId);
    if (before && !x.again) say('again', `「${m.name}」之前录过 ${formatQty(before.qtyMilli)} ${m.inventoryUnit}（${before.lastOn}），是另一批吗`);
  }
  return issues;
}

/** 给新物品编码：选了小类的按小类接着往下编，没选的给临时编号。返回每行的编码与小类 */
async function codesFor(tx: Tx, fresh: Row[]) {
  const categories = await lockCategories(
    tx,
    fresh.flatMap((x) => (x.categoryId === null ? [] : [x.categoryId])),
    true,
  );
  const issues: Issue[] = [];
  for (const x of fresh) {
    const c = x.categoryId === null ? null : categories.get(x.categoryId)!;
    if (c && !c.active) issues.push({ row: x.row, code: 'invalid', message: `小类「${c.code} ${c.name}」已经停用，请换一个` });
  }
  const codes = new Map<Row, string>();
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

const mustCheck = (issues: Issue[]) =>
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
  const fresh = input.rows.filter((x) => x.materialId === null);
  const run = () =>
    withTx(deps.sql, async (tx) => {
      const prior = await claimOp(tx, op);
      if (prior !== null) return { id: prior, replayed: true };
      if (!(await loadInventorySettings(tx)).oldStock) throw offError();
      // 同一时间只有一次旧货入库在写：「系统里有没有」「以前录过没有」的核对与写入不会两边都漏看
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('old_stock', 0))`;
      const { issues: bad, codes, categories } = await codesFor(tx, fresh);
      if (bad.length) throw mustCheck(bad);
      const date = todayIn(deps.config.timezone);
      const docNos: string[] = [];
      for (let i = 0; i < input.rows.length; i += OLD_STOCK_LINES_PER_DOC) docNos.push(await nextDocNo(tx, 'inv_opening', INV_DOC_META.opening.prefix, date));
      const mats = await lockMaterials(
        tx,
        input.rows.flatMap((x) => (x.materialId === null ? [] : [{ materialId: x.materialId }])),
      );
      const issues = await checkRows(tx, input.rows, mats);
      if (issues.length) throw mustCheck(issues);

      const [imp] = await tx<{ id: number }[]>`
        INSERT INTO old_stock_imports (client_key, file_name, row_count, new_count, doc_count, created_by)
        VALUES (${input.clientKey}, ${input.fileName}, ${input.rows.length}, ${fresh.length}, ${docNos.length}, ${actor.id})
        RETURNING id`;
      const importId = Number(imp!.id);
      const target = new Map<Row, number>(input.rows.flatMap((x) => (x.materialId === null ? [] : [[x, x.materialId] as const])));
      if (fresh.length) {
        const made = await tx<{ id: number; code: string }[]>`
          INSERT INTO materials (code, name, specification, category, category_id, inventory_unit, decimals, purchase_unit, purchase_factor_milli, location, old_stock_id, old_stock_key)
          SELECT x.code, x.name, x.spec, x.category, x.category_id, x.unit, x.decimals, x.unit, 1000, x.location, ${importId}, x.key
          FROM jsonb_to_recordset(${tx.json(
            fresh.map((x) => ({
              code: codes.get(x)!,
              name: x.name,
              spec: x.spec,
              category: x.categoryId === null ? '' : categories.get(x.categoryId)!.text,
              category_id: x.categoryId,
              unit: x.unit,
              decimals: Math.max(qtyDecimals(x.qtyMilli), isMeasuredUnit(x.unit) ? 2 : 0),
              location: x.location,
              key: oldStockKey(x.name, x.spec),
            })) as never,
          )}) AS x(code text, name text, spec text, category text, category_id bigint, unit text, decimals smallint, location text, key text)
          RETURNING id, code`;
        const idOf = new Map(made.map((m) => [m.code, Number(m.id)]));
        for (const x of fresh) target.set(x, idOf.get(codes.get(x)!)!);
        for (const [id, m] of await lockMaterials(
          tx,
          made.map((m) => ({ materialId: Number(m.id) })),
        ))
          mats.set(id, m);
      }
      await writeDocs(tx, { rows: input.rows, target, mats, docNos, importId, date, fileName: input.fileName }, actor);
      // 物料档案没写库位的，带上库管写的；已经有库位的不改
      const places = input.rows.filter((x) => x.materialId !== null && x.location).map((x) => ({ id: x.materialId, location: x.location }));
      if (places.length) {
        await tx`
          UPDATE materials m SET location = x.location, updated_at = now()
          FROM jsonb_to_recordset(${tx.json(places as never)}) AS x(id bigint, location text) WHERE m.id = x.id AND m.location = ''`;
      }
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

/** 开总仓的初始库存单并记流水：每 100 行一张，当场生效 */
async function writeDocs(tx: Tx, o: { rows: Row[]; target: Map<Row, number>; mats: Map<number, LockedMaterial>; docNos: string[]; importId: number; date: string; fileName: string }, actor: Actor) {
  const note = (o.fileName ? `旧货入库：${o.fileName}` : '旧货入库').slice(0, 200);
  for (const [i, docNo] of o.docNos.entries()) {
    const rows = o.rows.slice(i * OLD_STOCK_LINES_PER_DOC, (i + 1) * OLD_STOCK_LINES_PER_DOC);
    const [doc] = await tx<{ id: number }[]>`
      INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, note, old_stock_id, created_by, submitted_by, submitted_at, confirmed_by, confirmed_at)
      VALUES (${docNo}, 'opening', 'confirmed', ${o.date}, ${CENTRAL_WAREHOUSE_ID}, ${note}, ${o.importId}, ${actor.id}, ${actor.id}, now(), ${actor.id}, now())
      RETURNING id`;
    const docId = Number(doc!.id);
    const lines = await tx<{ id: number; lineNo: number }[]>`
      INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli, note)
      SELECT ${docId}, x.no, x.mid, x.qty, m.inventory_unit, m.purchase_unit, m.purchase_factor_milli, x.note
      FROM jsonb_to_recordset(${tx.json(
        rows.map((x, n) => {
          const mid = o.target.get(x)!;
          // 库管写的名称和档案不一样的，在明细上留一笔原来怎么写的，以后对得回那张表
          const wrote = oldStockKey(x.name, '') === oldStockKey(o.mats.get(mid)!.name, '') ? '' : `表里写的：${[x.name, x.spec].filter(Boolean).join(' ')}`.slice(0, 100);
          return { no: n + 1, mid, qty: x.qtyMilli, note: wrote };
        }) as never,
      )}) AS x(no int, mid bigint, qty bigint, note text) JOIN materials m ON m.id = x.mid
      RETURNING id, line_no`;
    const lineId = new Map(lines.map((l) => [Number(l.lineNo), Number(l.id)]));
    for (const [n, x] of rows.entries()) {
      await applyMove(tx, o.mats.get(o.target.get(x)!)!, x.qtyMilli, {
        moveType: 'opening',
        docId,
        lineId: lineId.get(n + 1)!,
        docDate: o.date,
        operatorId: actor.id,
        warehouseId: CENTRAL_WAREHOUSE_ID,
        warehouseName: '总仓',
      });
    }
    await logApproval(tx, 'inv_doc', docId, 'create', actor.id, note);
    await logApproval(tx, 'inv_doc', docId, 'submit', actor.id);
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

export function registerOldStockRoutes(app: FastifyInstance, deps: Deps) {
  const operate = guard('inventory.operate');
  app.get('/api/inventory/old-stock', { preHandler: operate }, async () => oldStockContext(deps.sql));
  app.get('/api/inventory/old-stock/template', { preHandler: operate }, async (_req, reply) => replyXlsx(reply, OLD_STOCK_TEMPLATE_FILE, await oldStockTemplate(deps.sql)));
  app.get('/api/inventory/old-stock/:id', { preHandler: operate }, async (req) => oldStockResult(deps.sql, parse(idParam, req.params).id));
  app.post('/api/inventory/old-stock/read', { preHandler: operate, bodyLimit: 4_000_000 }, async (req) => {
    if (!(await loadInventorySettings(deps.sql)).oldStock) throw offError();
    return readOldStockTable(req.body);
  });
  app.post('/api/inventory/old-stock', { preHandler: operate, bodyLimit: 1_000_000 }, async (req, reply) => replyOnce(reply, await createOldStock(deps, req.body, req.actor, req.ip)));
}

// 桌台批量导入（店主 2026-12-11，规则见 @shared/tables-import 开头）：后台「餐饮 → 桌台」新建桌台旁边的「批量导入」。
// 店主 2026-12-13（第三次，TZ16）：桌台只在这里导，空间台账「导入」不再认《桌台列表》（认出来的告诉导入的人到这里导）。
// 下载模板 → 选 Excel 或 CSV → 预览（什么都不写）→ 导入（整份一起写，有一行不对都不写）。
// 店主 2026-12-13（TZ14）：已有、不一样的照表改；写入方式「覆盖桌台」「以新表为准（表里没有的删掉）」。
// 店主 2026-12-14（TZ17）：模板改成与「新建桌台」一样的七列（桌号、分区、座位、排序、包房房型、低消、服务费），原来的《桌台列表》照样认。
//
// 加锁（docs/LOCKING.md 第 1 节「桌台」）：与「新建桌台」同一个顺序——门店的「分区」咨询锁（lockZones，先拿）→ 在锁里重新核对一遍
// （与预览时一样算，桌台、房型、分区都在锁里读）→ 补进分区列表（ensureZone，同一把锁）→ 要改、要删的已有桌台按 id 升序 FOR UPDATE
// （与开台、转台、结账锁桌台同一个「桌台 → 开台」），锁住以后核对要删的没有客人在用 → 一句插入新桌台 → 改、删。房型只读、不加锁（同「新建桌台」）。
// 保存桌台、分区增改也先拿「分区」咨询锁，导入的计划在锁里算，不会被改；开台不拿分区锁，但开台先锁桌台一行，所以在锁住桌台以后再核对在不在用。
// 同一家店同时导两份、或导入时别人新建了同名的桌，桌号的唯一索引兜底，报「已有桌台」请重新预览。
// 操作编号（2026-12-13，审查 P1：会改、会删以后，没收到结果再导一次可能盖掉别人这期间的修改）：业务类型沿用 space_import
// （与房间、台位的导入同一套「结果待确认」，权限「管理价目」也在它的查回、作废名单里），最先拿编号的锁（lockOpKey，在分区锁之前，
// 与房型台账导入一样）：同一编号、同一内容原样重提只回第一次的结果、不再写；作废过的编号拒绝（OP_ABANDONED）。编号指向这次的审计记录。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_DINING_ZONES, MAX_TABLE_AREA, MAX_TABLE_NAME } from '@shared/dining';
import { formatYuan } from '@shared/money';
import { importHeadKey } from '@shared/space-import';
import { serviceFeeText } from '@shared/table-charges';
import {
  MAX_TABLE_IMPORT_ROWS,
  TABLE_LIST_COLUMNS,
  TABLE_LIST_NOTES,
  TABLE_IMPORT_MODES,
  TABLE_IMPORT_ALIASES,
  TABLE_IMPORT_COLUMNS,
  TABLE_IMPORT_DEFAULT_SEATS,
  TABLE_IMPORT_PLAIN_TYPES,
  TABLE_IMPORT_REQUIRED_COLUMNS,
  TABLE_IMPORT_ROOM_WORDS,
  TABLE_IMPORT_TEMPLATE_FILE,
  tableMinSpendOf,
  tableSeatsOf,
  tableServiceFeeOf,
  tableSortOf,
  type TableImportColumn,
  type TableImportIssue,
  type TableImportMode,
  type TableImportPreview,
  type TableImportRemove,
  type TableImportResult,
  type TableImportRow,
} from '@shared/tables-import';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { assertNotFenced } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { prepareImport, readTableFile } from '../spreadsheets/run';
import type { Sheet } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { xlsxReply } from '../lib/xlsx-reply';
import { listTemplate } from '../lib/list-template';
import { takenAs } from '../lib/taken';
import { ensureZone, lockZones } from './dining-zones';
import { erpOpAbandoned } from './erp-ops';
import { assertImportStore, priorSpaceImport } from './space-import-op';
import { tablesAdmin } from './tables';

const FileInput = z
  .object({
    fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
    csv: z.string().max(1_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  })
  .refine((f) => (f.csv === undefined) !== (f.xlsxBase64 === undefined), '请选择一个 Excel 或 CSV 文件');
type FileInput = z.infer<typeof FileInput>;

/** 导入：文件 + 写入方式（不带的按「覆盖桌台」：2026-12-13 以前的页面不带，结果待确认时原样重提照旧认）；「以新表为准」带二次确认时页面上写的「现有 N 张、删 M 张」 */
const ApplyInput = z
  .object({
    fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
    csv: z.string().max(1_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
    mode: z.enum(TABLE_IMPORT_MODES, '请选择写入方式').default('overlay'),
    replaceCount: z
      .object({ tables: z.number().int().min(0), removes: z.number().int().min(0) })
      .nullable()
      .default(null),
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    /** 提交时的门店：切了店再重提的拒绝（STORE_MISMATCH），不写进另一家店 */
    storeId: z.number().int().positive().optional(),
  })
  .refine((f) => (f.csv === undefined) !== (f.xlsxBase64 === undefined), '请选择一个 Excel 或 CSV 文件')
  .refine((f) => f.mode !== 'replace' || f.replaceCount !== null, { message: '「以新表为准」要先二次确认', path: ['replaceCount'] });

/** 下载模板：与「新建桌台」一样的七列（第一行填写须知，第二行表头，只有桌号必填，TZ17） */
export const tableImportTemplate = (): Promise<Buffer> => listTemplate(TABLE_LIST_COLUMNS, TABLE_LIST_NOTES, 204);

/** 表头比对：全角半角一样（「低消(元)」也认）、去掉空格与星号（有的表在必填列上标 *），不分大小写 */
const aliasKeys = (c: TableImportColumn) => TABLE_IMPORT_ALIASES[c].map(importHeadKey);
/** 这一列在表头的第几格：别名按先后找（老表「桌台号」「桌台名称」都在时认「桌台号」）；没有为 -1 */
const columnAt = (header: string[], c: TableImportColumn) => {
  const keys = header.map(importHeadKey);
  for (const a of aliasKeys(c)) {
    const at = keys.indexOf(a);
    if (at >= 0) return at;
  }
  return -1;
};
/** 名字比对：与桌号唯一索引一样，去首尾空格、不分大小写 */
const nameKey = (s: string) => s.trim().toLowerCase();
const minSpendText = (cents: number) => (cents ? `低消 ${formatYuan(cents)}` : '不设低消');
const feeText = (bp: number | null) => (bp === null ? '服务费跟门店默认' : bp === 0 ? '不收服务费' : serviceFeeText(bp));

/** 这几张桌上有客人在用的（开着台、没转挂账；拼台、并台的附台都算）：桌台 id → 开台单号。删之前在锁住桌台以后再核对一次 */
async function busyTables(db: Db | Tx, ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db<{ tableId: number; sessionNo: string }[]>`
    SELECT DISTINCT ON (table_id) table_id, session_no FROM table_sessions
    WHERE table_id IN ${db(ids)} AND status = 'open' AND parked_at IS NULL ORDER BY table_id, id`;
  return new Map(rows.map((r) => [Number(r.tableId), r.sessionNo]));
}

/** 按这家店此刻的桌台、房型、分区把文件算一遍（预览与导入同一套；导入时在分区锁里算） */
async function planTableImport(db: Db | Tx, f: FileInput, sheet: Sheet): Promise<TableImportPreview> {
  const col = {} as Record<TableImportColumn, number>;
  for (const c of TABLE_IMPORT_COLUMNS) col[c] = columnAt(sheet.header, c);
  const missing = TABLE_IMPORT_REQUIRED_COLUMNS.filter((c) => col[c] < 0);
  if (missing.length)
    throw unprocessable('IMPORT_COLUMNS', `表头少了：${missing.join('、')}。请用「下载模板」的表（${TABLE_IMPORT_COLUMNS.join('、')}，与「新建桌台」一样），表头在填写须知下面一行`, {
      missing,
    });
  /** 排序、低消、服务费：表里没有这一列的，已有的桌不改这一样 */
  const columns = { sortOrder: col['排序'] >= 0, minSpend: col['低消（元）'] >= 0, serviceFee: col['服务费（%）'] >= 0 };
  /** 报错时用表里写的列名（老表写「桌台号」「标准用餐人数」，新表写「桌号」「座位」） */
  const label = (c: TableImportColumn) => sheet.header[col[c]]?.trim() || c;
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '表里没有桌台：表头下面一行起，一行写一张桌');
  if (sheet.rows.length > MAX_TABLE_IMPORT_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多导入 ${MAX_TABLE_IMPORT_ROWS} 张桌，这份有 ${sheet.rows.length} 行，请分成几份`);

  const store = currentStoreId();
  // 删掉的桌（迁移 680）也读：表里再写到同一个桌号时按原来那张恢复（桌号的唯一索引管删了的，不另建）
  const tables = (
    await db<
      {
        id: number;
        name: string;
        area: string;
        seats: number;
        sortOrder: number;
        active: boolean;
        roomTypeId: number | null;
        minSpend: number;
        serviceFeeBp: number | null;
        deleted: boolean;
      }[]
    >`
      SELECT id, name, area, seats, sort_order, active, room_type_id, min_spend::int AS min_spend, service_fee_bp, deleted_at IS NOT NULL AS deleted
      FROM dining_tables WHERE store_id = ${store} ORDER BY sort_order, id`
  ).map((t) => ({ ...t, id: Number(t.id), roomTypeId: t.roomTypeId === null ? null : Number(t.roomTypeId) }));
  const roomTypes = await db<{ id: number; name: string; active: boolean }[]>`
    SELECT id, name, active FROM dining_room_types WHERE store_id = ${store} ORDER BY sort_order, id`;
  const zones = await db<{ name: string; active: boolean }[]>`SELECT name, active FROM dining_zones WHERE store_id = ${store}`;
  const tableByName = new Map(tables.map((t) => [nameKey(t.name), t]));
  const typeByName = new Map(roomTypes.map((r) => [nameKey(r.name), r]));
  const zoneByName = new Map(zones.map((z0) => [z0.name, z0]));
  const plain = new Set<string>(TABLE_IMPORT_PLAIN_TYPES);

  const rows: TableImportRow[] = [];
  const issues: TableImportIssue[] = [];
  const seen = new Map<string, number>();
  const newZones: string[] = [];
  /** 不是房型名、也不像包房的包房房型（「自助餐台」）：建成普通桌台，预览里提一句 */
  const plainTypes = new Set<string>();
  /** 照表改了包房房型、低消、服务费的已有桌（开着台的结账时按新的算，预览里提一句） */
  const chargeChanged: { id: number; name: string }[] = [];
  for (const r of sheet.rows) {
    const cell = (c: TableImportColumn) => (col[c] < 0 ? '' : (r.cells[col[c]] ?? '').trim());
    const problems: string[] = [];
    const name = cell('桌号');
    const typeText = cell('包房房型');
    const area = cell('分区');
    const seatsText = cell('座位');

    if (!name) problems.push(`${label('桌号')}没填`);
    else if (name.length > MAX_TABLE_NAME) problems.push(`${label('桌号')}「${name}」超过 ${MAX_TABLE_NAME} 个字`);
    const dupRow = name ? seen.get(nameKey(name)) : undefined;
    if (dupRow !== undefined) problems.push(`${label('桌号')}「${name}」和第 ${dupRow} 行重了`);
    else if (name) seen.set(nameKey(name), r.row);

    // 包房房型（老表叫桌台类型）：先按房型名找（房型叫「大厅」也按房型），再看是不是「散台」这类；别的不猜
    let roomType: { id: number; name: string } | null = null;
    if (typeText) {
      const rt = typeByName.get(nameKey(typeText));
      if (rt && !rt.active) problems.push(`${label('包房房型')}「${typeText}」这个包房房型已停用：先在上面「包房房型」里启用，或换一个`);
      else if (rt) roomType = { id: rt.id, name: rt.name };
      else if (!plain.has(typeText) && !TABLE_IMPORT_ROOM_WORDS.test(typeText)) plainTypes.add(typeText);
      else if (!plain.has(typeText))
        problems.push(
          `${label('包房房型')}「${typeText}」不认识：包房写「包房房型」里的房型名${
            roomTypes.some((x) => x.active)
              ? `（现有：${roomTypes
                  .filter((x) => x.active)
                  .map((x) => x.name)
                  .join('、')}）`
              : '（还没有，先在上面「包房房型」里建）'
          }，不是包房的空着`,
        );
    }

    if (area.length > MAX_TABLE_AREA) problems.push(`${label('分区')}「${area}」超过 ${MAX_TABLE_AREA} 个字`);
    const zone = area ? zoneByName.get(area) : undefined;
    if (zone && !zone.active) problems.push(`${label('分区')}「${area}」已停用：先在「餐饮设置 → 分区」里启用，或换一个分区`);
    const newZone = !!area && !zone && area.length <= MAX_TABLE_AREA;

    const seats = tableSeatsOf(seatsText);
    if (seats === null) problems.push(`${label('座位')}「${seatsText}」不对：写 1–99 的整数，空着按 ${TABLE_IMPORT_DEFAULT_SEATS} 位`);
    const sortText = cell('排序');
    const sortOrder = tableSortOf(sortText);
    if (sortOrder === null) problems.push(`${label('排序')}「${sortText}」不对：写 0–9999 的整数，小的排前面，空着按 0`);
    const minText = cell('低消（元）');
    const minSpend = tableMinSpendOf(minText);
    if (minSpend === null) problems.push(`${label('低消（元）')}「${minText}」不对：写金额（元），如 800 或 800.50，最多 1,000,000；空着为不设`);
    const feeTextRaw = cell('服务费（%）');
    const fee = tableServiceFeeOf(feeTextRaw);
    if (fee === 'unclear') problems.push(`${label('服务费（%）')}「${feeTextRaw}」看不准：写 10 就是 10%，不到 1% 的要带「%」（单元格设成了百分比格式的，改成常规再写）`);
    else if (fee === 'bad') problems.push(`${label('服务费（%）')}「${feeTextRaw}」不对：写 0–30 的数，如 10 就是 10%；空着为跟门店默认，填 0 为这张桌不收`);
    const serviceFeeBp = typeof fee === 'object' ? fee.bp : null;

    // 已经有这张桌（店主 2026-12-13，TZ14）：表里有的几样都一样、在用的算「已有，不变」（同一份表再导一次不重复写），不一样的照表改，停用的启用，删掉过的恢复；
    // 排序、低消、服务费表里没有这一列的不比、不改（TZ17）
    const have = name && dupRow === undefined ? tableByName.get(nameKey(name)) : undefined;
    let action: TableImportRow['action'] = 'create';
    const changes: string[] = [];
    if (have && problems.length === 0) {
      const typeName = (id: number | null) => (id ? `包房房型「${roomTypes.find((x) => x.id === id)?.name ?? '别的房型'}」` : '不是包房');
      if (have.deleted) changes.push('恢复（以前删掉的）');
      else if (!have.active) changes.push('启用');
      if (have.area !== area) changes.push(`分区「${have.area || '不分区'}」→「${area || '不分区'}」`);
      if (have.seats !== seats) changes.push(`座位 ${have.seats} → ${seats}`);
      if (columns.sortOrder && have.sortOrder !== sortOrder) changes.push(`排序 ${have.sortOrder} → ${sortOrder}`);
      const chargeBefore = changes.length;
      if ((have.roomTypeId ?? null) !== (roomType?.id ?? null)) changes.push(`${typeName(have.roomTypeId)} → ${typeName(roomType?.id ?? null)}`);
      if (columns.minSpend && have.minSpend !== minSpend) changes.push(`${minSpendText(have.minSpend)} → ${minSpendText(minSpend!)}`);
      if (columns.serviceFee && (have.serviceFeeBp ?? null) !== serviceFeeBp) changes.push(`${feeText(have.serviceFeeBp ?? null)} → ${feeText(serviceFeeBp)}`);
      if (changes.length > chargeBefore && !have.deleted) chargeChanged.push({ id: have.id, name: have.name });
      action = changes.length ? 'update' : 'unchanged';
    }

    if (problems.length) {
      issues.push(...problems.map((message) => ({ row: r.row, message })));
      continue;
    }
    if (newZone && !newZones.includes(area)) {
      if (zones.length + newZones.length >= MAX_DINING_ZONES) {
        issues.push({ row: r.row, message: `一家店最多 ${MAX_DINING_ZONES} 个分区，${label('分区')}「${area}」加不进去了：请从已有的分区里选` });
        continue;
      }
      newZones.push(area);
    }
    rows.push({
      row: r.row,
      name,
      area,
      seats: seats!,
      sortOrder: sortOrder!,
      roomTypeId: roomType?.id ?? null,
      roomTypeName: roomType?.name ?? null,
      minSpend: minSpend!,
      serviceFeeBp,
      action,
      changes,
      newZone,
    });
  }
  // 「以新表为准」会删掉的：没删过、表里没写到的桌（有问题的行写到的桌号也算写到了，不删）
  const inFile = new Set(sheet.rows.map((r) => nameKey(r.cells[col['桌号']] ?? '')).filter(Boolean));
  const gone = tables.filter((t) => !t.deleted && !inFile.has(nameKey(t.name)));
  const busy = await busyTables(
    db,
    gone.map((t) => t.id),
  );
  const removes: TableImportRemove[] = gone.map((t) => ({ name: t.name, area: t.area, active: t.active, busy: busy.get(t.id) ?? null }));
  // 开着台的桌改了包房房型、低消、服务费：不拦（与「编辑桌台」一样），结账时按新的算，预览里写明哪几张
  const openNow = await busyTables(
    db,
    chargeChanged.map((t) => t.id),
  );
  const notices: string[] = [];
  if (plainTypes.size)
    notices.push(`${label('包房房型')}${[...plainTypes].map((t) => `「${t}」`).join('')}不是「包房房型」里的房型：建成普通桌台（不是包房、没有低消）。是包房的话先在「包房房型」里建同名的房型再导`);
  if (openNow.size)
    notices.push(
      `${chargeChanged
        .filter((t) => openNow.has(t.id))
        .map((t) => `「${t.name}」`)
        .join('')}正开着台：照表改了包房房型、低消或服务费，这一桌结账时按改过的算`,
    );
  return {
    fileName: f.fileName,
    columns,
    rowCount: sheet.rows.length,
    createCount: rows.filter((x) => x.action === 'create').length,
    updateCount: rows.filter((x) => x.action === 'update').length,
    unchangedCount: rows.filter((x) => x.action === 'unchanged').length,
    current: tables.filter((t) => !t.deleted).length,
    removes,
    newZones,
    rows,
    issues,
    notices,
  };
}

export async function previewTableImport(deps: Deps, raw: unknown): Promise<TableImportPreview> {
  const f = parse(FileInput, raw);
  return planTableImport(deps.sql, f, await readTableFile(f));
}

/** 审计记录里存的这次导入（原样重提时从这里回第一次的结果） */
interface ImportDetail {
  mode?: TableImportMode;
  names?: string[];
  updated?: unknown[];
  removed?: string[];
  unchanged?: number;
  newZones?: string[];
}

export async function applyTableImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<TableImportResult> {
  const f = parse(ApplyInput, raw);
  assertImportStore(f.storeId);
  const requestHash = hashRequest({ ...f, clientKey: undefined });
  const prepared = await prepareImport(readTableFile(f));
  const out = await deps.sql.begin(async (tx): Promise<Omit<TableImportResult, 'admin'>> => {
    await setTxTimeouts(tx);
    // 操作编号最先（与房型台账导入一样）：同一编号原样重提回第一次的结果；作废过的拒绝
    const prior = await priorSpaceImport(tx, f.clientKey, [requestHash]);
    if (prior !== null) {
      const [a] = await tx<{ detail: ImportDetail }[]>`SELECT detail FROM audit_logs WHERE id = ${prior}`;
      const d = a?.detail ?? {};
      return {
        import: { id: prior },
        replayed: true,
        mode: d.mode ?? f.mode,
        created: d.names?.length ?? 0,
        updated: d.updated?.length ?? 0,
        unchanged: d.unchanged ?? 0,
        removed: d.removed ?? [],
        newZones: d.newZones ?? [],
      };
    }
    await assertNotFenced(tx, f.clientKey, 'space_import', erpOpAbandoned);
    // 分区锁（与新建桌台、分区增改同一把），在锁里重新算一遍：预览以后别人改过的照这一刻的算
    await lockZones(tx);
    const plan = await planTableImport(tx, f, prepared());
    if (plan.issues.length) {
      const head = plan.issues
        .slice(0, 3)
        .map((i) => `第 ${i.row} 行：${i.message}`)
        .join('；');
      throw unprocessable('IMPORT_INVALID', `有 ${plan.issues.length} 处要先改好，整份没有导入。${head}${plan.issues.length > 3 ? '……请重新预览看全部' : ''}`, { issues: plan.issues });
    }
    const removes = f.mode === 'replace' ? plan.removes : [];
    if (f.mode === 'replace' && (f.replaceCount!.tables !== plan.current || f.replaceCount!.removes !== removes.length)) {
      throw conflict('REPLACE_STALE', `确认之后桌台变了（现在 ${plan.current} 张，表里没有的 ${removes.length} 张），请重新预览再确认`);
    }
    for (const area of plan.newZones) await ensureZone(tx, area, ctx.actor.id);

    // 要改、要删的已有桌台按 id 升序锁住（开台、转台、结账都先锁桌台），锁住以后核对要删的没有客人在用
    const store = currentStoreId();
    const updates = plan.rows.filter((r) => r.action === 'update');
    const names = [...updates.map((r) => r.name), ...removes.map((r) => r.name)].map((n) => n.toLowerCase());
    const locked = names.length
      ? (
          await tx<{ id: number; name: string }[]>`
            SELECT id, name FROM dining_tables WHERE store_id = ${store} AND lower(btrim(name)) IN ${tx(names)} ORDER BY id FOR UPDATE`
        ).map((t) => ({ id: Number(t.id), key: t.name.trim().toLowerCase() }))
      : [];
    const idOf = (name: string) => locked.find((t) => t.key === name.trim().toLowerCase())!.id;
    const removeIds = removes.map((r) => idOf(r.name));
    const busy = await busyTables(tx, removeIds);
    if (busy.size) {
      const list = removes.filter((r) => busy.has(idOf(r.name))).map((r) => `${r.name}（${busy.get(idOf(r.name))}）`);
      throw conflict('TABLES_IN_USE', `有客人在用的桌台不能删：${list.join('、')}。结账或转台以后再导入，整份没有导入`, { tables: list });
    }

    const creates = plan.rows.filter((r) => r.action === 'create');
    let firstId: number | null = null;
    if (creates.length) {
      // 表里没有排序、低消、服务费这一列的，按 0 / 不设 / 跟门店默认（读的时候已经是这几个值，与「新建桌台」空着一样）
      const values = creates.map((r) => ({
        name: r.name,
        area: r.area,
        seats: r.seats,
        sort_order: r.sortOrder,
        active: true,
        created_by: ctx.actor.id,
        min_spend: r.minSpend,
        service_fee_bp: r.serviceFeeBp,
        room_type_id: r.roomTypeId,
      }));
      // 预览以后、锁外有人新建了同名的桌（新建桌台不一定拿分区锁）：唯一索引挡住，整份不写
      const ids = await tx<{ id: number }[]>`
        INSERT INTO dining_tables ${tx(values, 'name', 'area', 'seats', 'sort_order', 'active', 'created_by', 'min_spend', 'service_fee_bp', 'room_type_id')}
        RETURNING id`.catch(takenAs(null, () => conflict('TABLE_NAME_TAKEN', '表里有桌号刚被别人建了，整份没有导入：请重新预览')));
      firstId = Number(ids[0]!.id);
    }
    // 照表改：分区、座位、包房房型，停用的启用（删掉过的，触发器顺手清掉删除标记，迁移 680）；排序、低消、服务费表里有这一列的才改（TZ17）
    const cols = plan.columns;
    for (const r of updates) {
      await tx`
        UPDATE dining_tables SET area = ${r.area}, seats = ${r.seats}, room_type_id = ${r.roomTypeId}, active = true, updated_at = now()
               ${cols.sortOrder ? tx`, sort_order = ${r.sortOrder}` : tx``}
               ${cols.minSpend ? tx`, min_spend = ${r.minSpend}` : tx``}
               ${cols.serviceFee ? tx`, service_fee_bp = ${r.serviceFeeBp}` : tx``}
        WHERE id = ${idOf(r.name)}`;
    }
    // 以新表为准：表里没有的删掉（停用并记删除，后台不列，历史单据照旧）
    if (removeIds.length) await tx`UPDATE dining_tables SET active = false, deleted_at = now(), deleted_by = ${ctx.actor.id}, updated_at = now() WHERE id IN ${tx(removeIds)}`;

    // 审计每次都记（什么都没变的也记一条），操作编号指向它
    const touched = firstId ?? (updates.length ? idOf(updates[0]!.name) : (removeIds[0] ?? null));
    const list = (xs: string[]) => `${xs.slice(0, 20).join('、')}${xs.length > 20 ? '……' : ''}`;
    const parts = [
      creates.length ? `新建 ${creates.length} 张（${list(creates.map((r) => r.name))}）` : '',
      updates.length ? `照表改 ${updates.length} 张（${list(updates.map((r) => r.name))}）` : '',
      removes.length ? `删掉 ${removes.length} 张（${list(removes.map((r) => r.name))}）` : '',
    ].filter(Boolean);
    const auditId = await auditOp(tx, ctx, {
      action: 'dining_tables_imported',
      targetType: 'dining_table',
      targetId: touched ?? undefined,
      detail: {
        summary: `批量导入桌台（${f.mode === 'replace' ? '以新表为准' : '覆盖'}，${f.fileName}）：${parts.join('；') || '表里的桌都已经有了、一样，没有改'}`,
        fileName: f.fileName,
        mode: f.mode,
        clientKey: f.clientKey,
        names: creates.map((r) => r.name),
        updated: updates.map((r) => ({ name: r.name, changes: r.changes })),
        removed: removes.map((r) => r.name),
        unchanged: plan.unchangedCount,
        newZones: plan.newZones,
      },
    });
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'space_import', ${requestHash}, ${auditId}, ${ctx.actor.id})`;
    return {
      import: { id: auditId },
      replayed: false,
      mode: f.mode,
      created: creates.length,
      updated: updates.length,
      unchanged: plan.unchangedCount,
      removed: removes.map((r) => r.name),
      newZones: plan.newZones,
    };
  });
  return { ...out, admin: await tablesAdmin(deps.sql) };
}

export function registerTableImportRoutes(app: FastifyInstance, deps: Deps) {
  // 与「新建桌台」同一权限（管理价目）
  const manage = guard('catalog.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/admin/dining/tables/import/template', { preHandler: manage }, async (_req, reply) => xlsxReply(reply, TABLE_IMPORT_TEMPLATE_FILE, await tableImportTemplate()));
  app.post('/api/admin/dining/tables/import/preview', { preHandler: manage, bodyLimit }, async (req) => previewTableImport(deps, req.body));
  app.post('/api/admin/dining/tables/import', { preHandler: manage, bodyLimit }, async (req) => applyTableImport(deps, req.body, ctxOf(req)));
}

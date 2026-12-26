// 房间价格表 5d-3「导入导出以表为准」（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 6.1、6.2、6.3 节，JG10、JG13、JG14、JG24、JG27）。
//   · 导出 GET /api/admin/room-price-table/export：店里这张表的样子（标题、表头、一组的房间类型纵向合并），右边多「板块」「怎么收」「SKU编码」三列，
//     SKU 编码只读（导回时按它对上同一个房型，在 Excel 里改名不换码）；
//   · 预览 POST /api/admin/room-price-table/import/preview（只读）：读法照 @shared/room-price-table，分四块——新建、改了哪些格子（旧 → 新）、
//     停用哪些、要先改表的地方（有一处整份不写；有人在用的房间要停用或换行的，整份不写并列出房号）；中文房号的建议编号要导入的人确认才用（JG14）；
//     明显异常的价标黄（JG24）；每行的商品库编码怎么来（沿用 / 对上价目表旧条目 / 新发，第 6.3 节）；
//   · 导入 POST /api/admin/room-price-table/import：带操作编号（业务类型沿用 space_import，与《房间与房价》导入同一套查回、作废），
//     带预览算出来的摘要，锁里重算一遍，对不上拒绝；写好以后系统里的价格表跟这张表一样（以表为准）：表里有、系统没有的新建，都有的照表改，
//     系统有、表里没有的停用并标删除（迁移 987）；每行记改动记录「导入《文件名》」，导入记录写进 room_type_imports（方式 replace）。
// 不动钱：新收法只存（5e 接计费）。第 6.2 节说的客房房间与会员价、OTA 对照、包房终端绑定、第二张「项目与房间」表这一批不碰（5d-4 与 5e）。
// 锁顺序（docs/LOCKING.md「房间价格表」）：操作编号（lockOpKey）→ 台账咨询锁 → 房型咨询锁 → 全部房间类型（id 升序 FOR UPDATE）
//   → 全部房型（id 升序 FOR UPDATE）→ 它们的收费方案 → 涉及的空间（id 升序 FOR UPDATE）→ 锁住以后重算、核对有没有人在用 → 写入。
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEPARTMENT_NAMES } from '@shared/room-center-rules';
import { fullPricePlan, type RoomPriceMode } from '@shared/room-price-plan';
import {
  applyRoomPriceTableFixes,
  diffRoomPriceTable,
  exportRoomPriceTable,
  isRoomPriceTableHeader,
  MAX_ROOM_PRICE_FIX_CELL,
  MAX_ROOM_PRICE_TABLE_ROWS,
  parseRoomPriceTable,
  ROOM_PRICE_TABLE_COLUMNS,
  ROOM_PRICE_TABLE_FIX_BASE,
  ROOM_PRICE_TABLE_FIXABLE,
  roomPriceTableHeaderKey,
  roomPriceTableRowCells,
  type RoomPriceTableColumn,
  type RoomPriceTableFixes,
  type RoomPriceTableParse,
  type RoomPriceTableRow,
  type RoomPriceTableSnapshot,
} from '@shared/room-price-table';
import {
  boardTabOf,
  defaultGroupHead,
  DEFAULT_PRICE_MORE,
  ROOM_PRICE_TABLE_FILE,
  ROOM_SETTINGS_FIXABLE,
  sourceOfMode,
  type RoomPriceImportPreview,
  type RoomSettingsFixColumn,
  type RoomSettingsFixes,
  type RoomSkuPlan,
  type RoomPriceTableView,
} from '@shared/room-groups';
import { MAX_BUSINESS_TYPE, ROOM_BUSINESS_TYPE, ROOM_UNLINK_HINT } from '@shared/spaces';
import { can } from '@shared/permissions';
import type { RoomTypeImportRecord } from '@shared/room-types';
import { isUniqueViolation, type Db } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { assertNotFenced } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { readSheet } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { buildWorkbook, type WbCell } from '../lib/xlsx';
import { xlsxReply } from '../lib/xlsx-reply';
import { productWrite } from './product-library-hook';
import { erpOpAbandoned } from './erp-ops';
import { lockSettings } from '../lib/rule-settings';
import {
  loadPlaces,
  planRoomSettings,
  readRoomSettings,
  roomSettingsSheet,
  settingsFloors,
  touchesAutoExcluded,
  writeRoomSettings,
  type FreshRoom,
  type MainRoom,
  type SettingsFix,
  type SettingsPlan,
  type SettingsSheet,
} from './room-price-settings';
import { loadRoomPriceTable, recordRoomPriceChange, writePlanCols } from './room-price-table';
import { registerRoomListImportRoutes } from './room-list-import';
import { bedCodeReason, bedCodesTaken, roomNoIn } from './room-codes';
import { busySpaceIds } from './room-types';
import { lockLedger } from './spaces';
import { assertImportStore, priorSpaceImport } from './space-import-op';
import { assertSessionsKept, groupDispatchIds } from './room-dispatch';
import { lockCategories } from './table-types';

const FileFields = {
  fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
  csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  /** 中文房号确认用的编号（中文名 → 编号，导入的人确认才给，JG14） */
  codes: z.record(z.string().max(40), z.string().max(8)).default({}),
  /** 新建的房放哪一层（这一行没有别的房可以照着放时要选） */
  floorId: z.number().int().positive().nullable().default(null),
  /** 导入框里改的格子（店主 2026-12-18：有问题在流程里解决）：文件行号 → 列 → 改成的值；文件本身不动，读表时套上去 */
  fixes: z
    .record(
      z.string().regex(/^\d{1,6}$/, '改的行号不对，请重新选文件'),
      z.partialRecord(
        z.enum(ROOM_PRICE_TABLE_FIXABLE as [RoomPriceTableColumn, ...RoomPriceTableColumn[]], '改的列不认识，请重新选文件'),
        z.string().max(MAX_ROOM_PRICE_FIX_CELL, `一格最多 ${MAX_ROOM_PRICE_FIX_CELL} 个字`),
      ),
    )
    .refine((f) => Object.keys(f).length <= MAX_ROOM_PRICE_TABLE_ROWS, { message: `一次最多改 ${MAX_ROOM_PRICE_TABLE_ROWS} 行` })
    .default({}),
  /** 第二张表「单间设置」在导入框里改的格子（JG55）：这一张的行号 → 列 → 改成的值 */
  settingsFixes: z
    .record(
      z.string().regex(/^\d{1,6}$/, '改的行号不对，请重新选文件'),
      z.partialRecord(z.enum(ROOM_SETTINGS_FIXABLE, '改的列不认识，请重新选文件'), z.string().max(MAX_ROOM_PRICE_FIX_CELL, `一格最多 ${MAX_ROOM_PRICE_FIX_CELL} 个字`)),
    )
    .refine((f) => Object.keys(f).length <= MAX_ROOM_PRICE_TABLE_ROWS, { message: `一次最多改 ${MAX_ROOM_PRICE_TABLE_ROWS} 行` })
    .default({}),
  /** 第二张表在导入框里选了「这一行不导」的行号（JG55）：这间房的单间设置照系统里的不动 */
  settingsSkip: z.array(z.number().int().positive().max(999_999)).max(MAX_ROOM_PRICE_TABLE_ROWS, `一次最多 ${MAX_ROOM_PRICE_TABLE_ROWS} 行不导`).default([]),
};
const PreviewInput = z.object(FileFields).refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });
const ApplyInput = z
  .object({
    ...FileFields,
    /** 预览给的摘要：锁里重算对不上拒绝 */
    digest: z.string().regex(/^[0-9a-f]{64}$/, '请先预览再导入'),
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    storeId: z.number().int().positive().optional(),
  })
  .refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const key = (g: string, n: string) => `${g}\u0000${n}`;

interface SpaceRow {
  id: number;
  code: string;
  active: boolean;
  floorId: number;
  zoneId: number | null;
  businessType: string;
  displayName: string;
  /** 几人间（台账 `spaces.capacity`）：空着的导入时照这一行补上（RF37） */
  capacity: number | null;
}

interface State {
  table: RoomPriceTableView;
  snapshot: RoomPriceTableSnapshot;
  /** 快照里一行（组 + 名称）→ 房型编号 */
  categoryOf: Map<string, number>;
  /** 房型编号 → 商品库编码 */
  skuOf: Map<number, string>;
  spaces: Map<string, SpaceRow>;
  /** 价目表里的旧房型条目：名称 → 项目编码（第 6.3 节「对上档案」） */
  entries: Map<string, { code: string; name: string }>;
}

async function loadState(deps: Deps, db: Db, parsed: RoomPriceTableParse): Promise<State> {
  const table = await loadRoomPriceTable(deps, db);
  const skus = await db<{ sourceKey: string; skuCode: string | null }[]>`
    SELECT source_key, sku_code FROM product_skus WHERE source_kind = 'room_category' AND sku_code IS NOT NULL`;
  const skuOf = new Map(skus.map((s) => [Number(s.sourceKey), s.skuCode!]));
  // 还没归组的旧房型：表里有同名的行（同一组里没有对上的）就当它在表里那一组（导入时归进来）；别的放一个空名字的组，表里没有就停用
  const tableNames = new Map<string, string>();
  for (const g of parsed.groups) for (const r of g.rows) if (!tableNames.has(norm(r.name))) tableNames.set(norm(r.name), g.name);
  const categoryOf = new Map<string, number>();
  const groups: RoomPriceTableSnapshot['groups'] = table.groups.map((g) => ({ name: g.name, department: g.department, rows: [] }));
  const groupNamed = (name: string) => {
    let g = groups.find((x) => x.name === name);
    if (!g) {
      g = { name, department: null, rows: [] };
      groups.push(g);
    }
    return g;
  };
  const rows = [...table.groups.flatMap((g) => g.rows.map((r) => ({ r, group: g.name }))), ...table.ungrouped.map((r) => ({ r, group: tableNames.get(norm(r.name)) ?? '' }))];
  for (const { r, group } of rows) {
    groupNamed(group).rows.push({
      name: r.name,
      capacity: r.capacity,
      remark: r.remark,
      // 还没设新收法的旧房型：先当「不收」比（表里写了的照表改）
      plan: r.plan ?? fullPricePlan({ mode: 'free' }),
      rooms: r.rooms.map((x) => (x.displayName ? { code: x.code, displayName: x.displayName } : { code: x.code })),
      skuCode: skuOf.get(r.categoryId) ?? null,
    });
    categoryOf.set(key(group, r.name), r.categoryId);
  }
  const inUse = table.groups
    .flatMap((g) => g.rows)
    .concat(table.ungrouped)
    .flatMap((r) => r.rooms.filter((x) => x.inUse).map((x) => x.code));
  const codes = [...new Set(parsed.groups.flatMap((g) => g.rows.flatMap((r) => r.rooms)).concat(rows.flatMap(({ r }) => r.rooms.map((x) => x.code))))];
  // 房号照价格表的口径（休息大厅设了床位号的按床位号），只认本店的（JG55：原来按空间编码、不分店找，床位停用、改名找不到那一间，
  // 别的店同一个编码的空间会被当成这家的「恢复」）；停用、删了的也取（同一房号按原来那间恢复，迁移 987）
  const spaceRows = codes.length
    ? await db<SpaceRow[]>`
        SELECT id, coalesce(bed_no, code) AS code, active, floor_id, zone_id, business_type, display_name, capacity
        FROM spaces WHERE ${roomNoIn(db, codes)}`
    : [];
  const entries = new Map<string, { code: string; name: string }>();
  for (const e of await db<{ itemCode: string; name: string }[]>`
    SELECT e.item_code, e.name FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id
    WHERE s.status = 'active' AND e.item_code IS NOT NULL AND e.deleted_at IS NULL AND e.kind IN ('room_type', 'party_room')
    ORDER BY e.id`)
    if (!entries.has(norm(e.name))) entries.set(norm(e.name), { code: e.itemCode, name: e.name });
  return { table, snapshot: { groups: groups.filter((g) => g.name || g.rows.length), inUse }, categoryOf, skuOf, spaces: new Map(spaceRows.map((s) => [s.code, s])), entries };
}

/**
 * 停用着、没删的旧房型里，和表里某一行同名的（不分大小写、去掉两头空格，与房型名唯一索引 room_categories_name_uq 同一个口径）。
 * 价格表只列在用的房型，这些看不见，名字却还占着（迁移 987 的唯一索引只放过删了的）：从前「只用导入的房型」导入停用的、
 * 房态里手动停用的都会这样。表里同名的那一行新建（或改成这个名字）时撞上唯一索引，导入回 500、页面一直「结果待确认」，
 * 原样重提还是 500（店主 2026-12-18 截图：价格表根本传不上去）。以表为准：导入时把它们标删除、腾出名字（与表里没有的行同一个处理），
 * 预览里列出来。
 */
async function dormantCategories(db: Db, parsed: RoomPriceTableParse): Promise<{ id: number; name: string; row: number }[]> {
  const rows = parsed.groups.flatMap((g) => g.rows);
  if (!rows.length) return [];
  // 同名的取表里第一行（行号给预览，看得见是哪一行要用这个名字）
  const hits = await db<{ id: number; name: string; i: number }[]>`
    SELECT c.id, c.name, min(t.i)::int AS i
    FROM room_categories c JOIN unnest(${rows.map((r) => r.name)}::text[]) WITH ORDINALITY AS t (n, i) ON lower(btrim(t.n)) = lower(btrim(c.name))
    WHERE c.store_id = ${currentStoreId()} AND c.deleted_at IS NULL AND NOT c.active
    GROUP BY c.id, c.name ORDER BY c.id`;
  return hits.map((h) => ({ id: Number(h.id), name: h.name, row: rows[h.i - 1]?.row ?? 0 }));
}

const UNIQUE_LABELS: Record<string, string> = { room_categories_name_uq: '房型名', room_groups_name_uq: '房间类型', spaces_code_uq: '房号', spaces_bed_no_uq: '床位号' };

/**
 * 导入事务里撞上的数据库保护（兜底）：事务已经回滚、什么都没改，回明确的「没导入」和原因，不回 500。
 * 原来回 500，页面只能当「结果待确认」，查回查不到、原样重提还是 500，一直卡在框上面（店主 2026-12-18）；
 * 预览已经把能想到的都列成「要先处理」，走到这里的是没想到的，说清楚撞的是什么，照现在的再预览一遍
 */
function importDbError(e: unknown): unknown {
  const pg = e as { code?: string; constraint_name?: string; detail?: string; message?: string } | null;
  if (isUniqueViolation(e)) {
    const label = UNIQUE_LABELS[pg?.constraint_name ?? ''];
    const value = /\)=\((?:\d+, )?(.+)\) already exists/.exec(pg?.detail ?? '')?.[1];
    const what = label ? `${label}${value ? `「${value}」` : ''}和系统里已有的重了` : (pg?.message ?? '有名字或编号和系统里已有的重了');
    return unprocessable('IMPORT_INVALID', `这次没有导入，什么都没改：${what}。请照现在的预览改好再导`);
  }
  if (pg?.code === 'P0001') return unprocessable('IMPORT_INVALID', `这次没有导入，什么都没改：${pg.message ?? '数据库拒绝了这次写入'}`);
  return e;
}

function readTable(f: { csv?: string; xlsxBase64?: string; fixes: RoomPriceTableFixes }): {
  parsed: RoomPriceTableParse;
  sha256: string;
  header: string[];
  rows: { row: number; cells: string[] }[];
} {
  const sheet = readSheet(f, { findHeader: (cells) => isRoomPriceTableHeader(cells), headerScan: 10, anySheet: true });
  if (!isRoomPriceTableHeader(sheet.header)) throw unprocessable('IMPORT_KIND', '认不出是店里的《房间价格表》：表头要有「房间类型」「房间名称」「房号」。请用价格表右上角「导出」的那一份改好再导回来');
  // 导入框里改的格子套上去再读（文件本身不动，摘要 sha256 照文件算）
  const fixed = applyRoomPriceTableFixes(sheet.header, sheet.rows, f.fixes);
  if (fixed.badRows.length) throw unprocessable('IMPORT_FIX_ROW', `框里改的第 ${fixed.badRows.join('、')} 行不在这份表里：请重新选文件`);
  return { parsed: parseRoomPriceTable(fixed.header, fixed.rows, sheet.headerRow), sha256: sheet.sha256, header: fixed.header, rows: fixed.rows };
}

/**
 * 框里改的格子去掉没改任何一格的行；一格没改为 null。
 * 一格没改时请求散列、预览摘要都跟加「框里改」以前一模一样（不带 fixes 这一项）：部署前提交、没收到结果的导入，
 * 部署后按原内容重新提交照样认、拿回原来那一次（Codex 审查 #826 的 P1）
 */
function fixesOf(x: RoomPriceTableFixes): RoomPriceTableFixes | null {
  const rows = Object.entries(x).filter(([, cols]) => Object.keys(cols).length > 0);
  return rows.length ? Object.fromEntries(rows) : null;
}

/** 第二张表在框里改的、不导的（JG55）：同上，一样没有时为 null，散列、摘要都不带 */
function settingsFixOf(f: { settingsFixes: RoomSettingsFixes; settingsSkip: number[] }): { settingsFixes?: RoomSettingsFixes; settingsSkip?: number[] } | null {
  const rows = Object.entries(f.settingsFixes).filter(([, cols]) => Object.keys(cols).length > 0);
  const skip = [...new Set(f.settingsSkip)].sort((a, b) => a - b);
  if (!rows.length && !skip.length) return null;
  return { ...(rows.length ? { settingsFixes: Object.fromEntries(rows) } : {}), ...(skip.length ? { settingsSkip: skip } : {}) };
}
const settingsFix = (x: ReturnType<typeof settingsFixOf>): SettingsFix => ({ fixes: x?.settingsFixes ?? {}, skip: x?.settingsSkip ?? [] });

/** 第二张表要在框里改的行：有问题的、框里改过的、选了不导的 */
function settingsFixRowsOf(sheet: SettingsSheet | null, plan: SettingsPlan | null): RoomPriceImportPreview['settingsFixRows'] {
  if (!sheet) return [];
  const bad = new Set((plan?.blocked ?? []).map((b) => b.row));
  return sheet.all
    .filter((r) => bad.has(r.row) || r.fixed.length > 0 || r.skipped)
    .map((r) => ({
      row: r.row,
      code: r.cells['房号'],
      cells: Object.fromEntries(ROOM_SETTINGS_FIXABLE.map((c) => [c, r.cells[c]])) as Record<RoomSettingsFixColumn, string>,
      fixed: r.fixed,
      skipped: r.skipped,
    }));
}

/** 框里要给改的行：有 error 的、要先改表里写了行号的、框里改过的（改好了也留着，看得见改了什么）；表头那一行的问题（缺列、只有表头）改格子解决不了，不列 */
function fixRowsOf(
  t: { parsed: RoomPriceTableParse; header: string[]; rows: { row: number; cells: string[] }[] },
  blocked: readonly { row: number }[],
  fixes: RoomPriceTableFixes,
): Pick<RoomPriceImportPreview, 'fixRows' | 'fixColumns'> {
  const present = new Set(t.header.map(roomPriceTableHeaderKey));
  const fixColumns = ROOM_PRICE_TABLE_FIXABLE.filter((c) => (ROOM_PRICE_TABLE_FIX_BASE as readonly string[]).includes(c) || present.has(c));
  const want = new Set<number>([...t.parsed.issues.filter((i) => i.level === 'error').map((i) => i.row), ...blocked.map((b) => b.row), ...Object.keys(fixes).map(Number)]);
  const fixRows = t.rows
    .filter((r) => r.row > t.parsed.headerRow && want.has(r.row))
    .map((r) => {
      const cells = roomPriceTableRowCells(t.header, r.cells);
      return { row: r.row, cells: Object.fromEntries(fixColumns.map((c) => [c, cells[c] ?? ''])), fixed: fixColumns.filter((c) => fixes[String(r.row)]?.[c] !== undefined) };
    });
  return { fixRows, fixColumns };
}

const confirmedCodes = (codes: Record<string, string>) => Object.fromEntries(Object.entries(codes).map(([k, v]) => [k, v.normalize('NFKC').trim().toUpperCase()]));

/** 算预览（只读）；apply 在锁里用同一个函数重算 */
/** canRules：导入的人能不能改房态规则（settings.manage）：改不了的，第二张表改「不参加自动排房」要先改表（与房态规则、单间设置对话框同一道门） */
async function computePreview(
  deps: Deps,
  db: Db,
  f: {
    fileName: string;
    csv?: string;
    xlsxBase64?: string;
    codes: Record<string, string>;
    floorId: number | null;
    fixes: RoomPriceTableFixes;
    settingsFixes: RoomSettingsFixes;
    settingsSkip: number[];
  },
  canRules: boolean,
) {
  const fixes = fixesOf(f.fixes);
  const sFix = settingsFixOf(f);
  const sheet = readTable({ ...f, fixes: fixes ?? {} });
  // 第二张表「单间设置」（5d-5，JG51）：没有这一张为 null，单间设置一律不动；框里改的、不导的套上去（JG55）
  const settings = readRoomSettings(f, settingsFix(sFix));
  const places = settings ? await loadPlaces(db) : null;
  const { parsed, sha256 } = sheet;
  const codes = confirmedCodes(f.codes);
  const state = await loadState(deps, db, parsed);
  const d = diffRoomPriceTable(state.snapshot, parsed, codes);
  const blocked: RoomPriceImportPreview['blocked'] = [...d.blocked];
  // 全店房型不重名（不同组也不行）：表里两组写了同一个名字的要先改表
  const seen = new Map<string, RoomPriceTableRow>();
  for (const g of parsed.groups)
    for (const r of g.rows) {
      const other = seen.get(norm(r.name));
      if (other && other.group !== g.name) blocked.push({ code: r.name, row: r.row, reason: `房间名称「${r.name}」在「${other.group}」（第 ${other.row} 行）也有：全店房型不能重名，请改一个` });
      else seen.set(norm(r.name), r);
    }
  if (parsed.groups.some((g) => [...g.name].length > 12))
    for (const g of parsed.groups.filter((x) => [...x.name].length > 12)) blocked.push({ code: g.name, row: g.row, reason: `房间类型「${g.name}」超过 12 个字` });
  // 新建的房：停用或删了的同一房号按原来那间恢复（迁移 987）；真新建的照这一行原来的房放，没有就要选楼层
  const restored = d.newRooms.filter((r) => state.spaces.has(r.code)).map((r) => r.code);
  const fresh = d.newRooms.filter((r) => !state.spaces.has(r.code));
  const rowNo = (group: string, name: string) => parsed.groups.find((g) => g.name === group)?.rows.find((r) => r.name === name)?.row ?? 0;
  // 真新建的房号是某张床位的空间编码（床位设了床位号，价格表按床位号认，按编码找不到它）：照写会撞上空间编码唯一索引，导入回 500。
  // 要先改：要的是这张床位就写床位号，新建的房换一个房号（与《房间与房价》导入同一个处理）
  for (const [code, bedNo] of await bedCodesTaken(
    db,
    fresh.map((r) => r.code),
  )) {
    const r = fresh.find((x) => x.code === code)!;
    blocked.push({ code, row: rowNo(r.group, r.name), reason: bedCodeReason(code, bedNo) });
  }
  // 停用着、没删的同名旧房型：导入时标删除，名字给表里这一行（不然撞上房型名唯一索引，导入回 500）
  const dormant = await dormantCategories(db, parsed);
  // 补人数（店主 2026-12-18，RF37，#426）：台账里已有、几人间空着的房照表里这一行的「可入住人数」补上；已经设了的不改，这一行没写人数的不补
  let filledCapacity: RoomPriceImportPreview['filledCapacity'] = [];
  const filled = new Set<string>();
  for (const g of parsed.groups)
    for (const r of g.rows) {
      if (r.capacity === null) continue;
      for (const c of [...r.rooms, ...r.namedRooms.flatMap((n) => (codes[n.name] ? [codes[n.name]!] : []))]) {
        const s = state.spaces.get(c);
        if (!s || s.capacity !== null || filled.has(c)) continue;
        filled.add(c);
        filledCapacity.push({ code: c, group: g.name, name: r.name, capacity: r.capacity });
      }
    }
  const placeOf = (group: string, name: string): number | null => {
    const id = state.categoryOf.get(key(group, name));
    const row = id === undefined ? undefined : [...state.table.groups.flatMap((g) => g.rows), ...state.table.ungrouped].find((x) => x.categoryId === id);
    return row?.rooms[0]?.floorId ?? null;
  };
  // 停在别处、台账里还在用的同一房号（台位这类不归房型的）拿过来也算移：有人在用的拦下
  const activeTaken = restored.filter((c) => state.spaces.get(c)!.active);
  const busyTaken = await busySpaceIds(
    db,
    deps,
    activeTaken.map((c) => Number(state.spaces.get(c)!.id)),
  );
  for (const c of activeTaken) if (busyTaken.has(Number(state.spaces.get(c)!.id))) blocked.push({ code: c, row: 0, reason: `${c} 有人在用，不能换到表里那一行` });
  // 挂着客房房间的客房（价格表 2026-12-18 起列出客房）：以表为准要停用的先在「房间 → 客房」处理——只停空间，客房房间还在、还能入住
  // （与空间台账停用同一条 SPACE_HAS_ROOM；停用着、还挂着空间的也算，JG63）。原来价格表看不见客房，以表为准从不停它们
  const goneId = new Map(d.disabledRooms.map((r) => [Number(state.spaces.get(r.code)!.id), r.code] as const));
  if (goneId.size)
    for (const r of await db<{ spaceId: number; roomNo: string }[]>`
      SELECT space_id, room_no FROM rooms WHERE space_id IN ${db([...goneId.keys()])} ORDER BY room_no`) {
      const code = goneId.get(Number(r.spaceId))!;
      blocked.push({ code, row: 0, reason: `${code} 挂着客房房间「${r.roomNo}」，表里没有它、以表为准要停用：${ROOM_UNLINK_HINT}，或把它写回表里` });
    }
  // 挂着客房房间的只能放在按客房收、业态是「客房」的行（JG62，与改房号同一条，room-price-rooms.ts）：换行、恢复以后业态跟着组头改，客房房间还挂着
  const going = new Map([...d.movedRooms, ...d.newRooms.filter((r) => state.spaces.has(r.code))].map((r) => [Number(state.spaces.get(r.code)!.id), r] as const));
  if (going.size)
    for (const l of await db<{ spaceId: number; roomNo: string }[]>`
      SELECT space_id, room_no FROM rooms WHERE space_id IN ${db([...going.keys()])} ORDER BY room_no`) {
      const r = going.get(Number(l.spaceId))!;
      const to = parsed.groups.find((g) => g.name === r.group)?.rows.find((x) => x.name === r.name);
      const head = state.table.groups.find((g) => g.name === r.group);
      const type = head ? head.businessType || state.spaces.get(r.code)!.businessType : [...r.group].slice(0, MAX_BUSINESS_TYPE).join('');
      if (to?.plan?.mode === 'hotel' && type === ROOM_BUSINESS_TYPE) continue;
      blocked.push({
        code: r.code,
        row: to?.row ?? 0,
        reason: `${r.code} 挂着客房房间「${l.roomNo}」，只能放在怎么收是「客房」、业态是「客房」的行：${ROOM_UNLINK_HINT}，或把它写回客房那一行`,
      });
    }
  // 新建的房放哪一层：照这一行已有的房 → 框里选的楼层 → 第二张表写的楼层（只写了区域的照区域那一层，JG55）；都没有才要选
  const sheetFloor = settingsFloors(settings, places);
  const newFloor = (r: { group: string; name: string; code: string }): number | null => placeOf(r.group, r.name) ?? f.floorId ?? sheetFloor.get(r.code) ?? null;
  const floorless = fresh.filter((r) => newFloor(r) === null);
  const needFloor = floorless.length > 0;
  if (needFloor)
    blocked.push({
      code: floorless.map((r) => r.code).join('、'),
      row: 0,
      reason: `有新建的房（${floorless.map((r) => r.code).join('、')}），这一行还没有别的房可以照着放、「单间设置」里也没写楼层或区域：请选新建的房放在哪一层`,
    });
  // 商品库编码怎么来（第 6.3 节）
  const skus: RoomSkuPlan[] = [];
  const oldByKey = new Map<string, number>(state.categoryOf);
  for (const g of parsed.groups)
    for (const r of g.rows) {
      if (!r.plan) continue;
      if (r.plan.mode === 'free') {
        skus.push({ group: g.name, name: r.name, row: r.row, how: 'none', code: null });
        continue;
      }
      const id = r.skuCode ? [...state.skuOf].find(([, c]) => c === r.skuCode)?.[0] : oldByKey.get(key(g.name, r.name));
      const kept = id === undefined ? undefined : state.skuOf.get(id);
      if (kept) skus.push({ group: g.name, name: r.name, row: r.row, how: 'keep', code: kept });
      else {
        const e = state.entries.get(norm(r.name)) ?? state.entries.get(norm(r.rawName));
        skus.push(e ? { group: g.name, name: r.name, row: r.row, how: 'link', code: e.code, from: e.name } : { group: g.name, name: r.name, row: r.row, how: 'new', code: null });
      }
    }
  let settingsPlan: SettingsPlan | null = null;
  if (settings && places) {
    const main = new Map<string, MainRoom>();
    for (const g of parsed.groups)
      for (const r of g.rows) {
        const room: MainRoom = { categoryId: state.categoryOf.get(key(g.name, r.name)) ?? null, capacity: r.capacity };
        for (const c of r.rooms) main.set(c, room);
        for (const n of r.namedRooms) if (codes[n.name]) main.set(codes[n.name]!, room);
      }
    // 这次新建、恢复的房：建好以后的样子（与下面导入时 INSERT / 恢复的写法一致），第二张表的设置同一个事务里接着写
    const fresh = new Map<string, FreshRoom>();
    const renamed = new Map(d.renamedRooms.map((x) => [x.code, x.after]));
    for (const nr of d.newRooms) {
      const row = parsed.groups.find((g) => g.name === nr.group)?.rows.find((r) => r.name === nr.name);
      const sp = state.spaces.get(nr.code);
      fresh.set(nr.code, { spaceId: sp ? Number(sp.id) : null, displayName: nr.displayName ?? nr.code, capacity: row?.capacity ?? 1, floorId: newFloor(nr) });
      if (!sp && nr.displayName) renamed.set(nr.code, nr.displayName);
    }
    settingsPlan = await planRoomSettings(db, settings, { table: state.table, main, renamed, fresh, canRules, places });
    blocked.push(...settingsPlan.blocked);
    // 第二张表写到的房，几人间照第二张表写（空着 = 跟这一行），补人数里不再列，免得一间房两处说法
    const bySheet = new Set(settingsPlan.writes.map((w) => w.code));
    filledCapacity = filledCapacity.filter((c) => !bySheet.has(c.code));
  }
  const preview: Omit<RoomPriceImportPreview, 'digest'> = {
    fileName: f.fileName,
    sha256,
    issues: [...parsed.issues, ...(settingsPlan?.warns ?? [])],
    skipped: parsed.skipped,
    namedRooms: parsed.groups.flatMap((g) => g.rows.flatMap((r) => r.namedRooms.map((n) => ({ row: r.row, name: n.name, suggested: n.suggested })))),
    newGroups: d.newGroups,
    newRows: d.newRows,
    changedCells: d.changedCells,
    newRooms: fresh,
    restoredRooms: restored,
    movedRooms: d.movedRooms,
    renamedRooms: d.renamedRooms,
    filledCapacity,
    disabledRooms: d.disabledRooms,
    disabledRows: d.disabledRows,
    disabledGroups: d.disabledGroups.filter((g) => g !== ''),
    // 没有时不带这一项：摘要与加这一项以前一样（部署前没收到结果的导入，部署后按原内容重新提交照样认）
    ...(dormant.length ? { dormantRows: dormant.map((x) => ({ name: x.name, row: x.row })) } : {}),
    blocked,
    skus,
    needFloor,
    roomSettings: settingsPlan?.changes ?? null,
    // 第二张表的问题不挂到第一张表同号的行上（JG55）
    ...fixRowsOf(
      sheet,
      blocked.filter((b) => !b.sheet),
      fixes ?? {},
    ),
    settingsFixRows: settingsFixRowsOf(settings, settingsPlan),
    ok: parsed.ok && blocked.length === 0,
  };
  const digest = createHash('sha256')
    // fixRows、fixColumns、settingsFixRows 由文件与改动算出来（文件的 sha256、改动都已在摘要里），不另算；没改格子时与加这一项以前同一个摘要
    .update(
      JSON.stringify({
        ...preview,
        fileName: undefined,
        fixRows: undefined,
        fixColumns: undefined,
        settingsFixRows: undefined,
        codes,
        floorId: f.floorId,
        ...(fixes ? { fixes } : {}),
        ...sFix,
      }),
    )
    .digest('hex');
  return { preview: { ...preview, digest }, parsed, codes, state, newFloor, settingsPlan, dormant };
}

export async function previewRoomPriceImport(deps: Deps, raw: unknown, canRules: boolean): Promise<RoomPriceImportPreview> {
  const f = parse(PreviewInput, raw);
  return (await computePreview(deps, deps.sql, f, canRules)).preview;
}

/** 导入（以表为准） */
export async function applyRoomPriceImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ import: RoomTypeImportRecord; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  assertImportStore(f.storeId);
  // 没在框里改、没选不导的：散列跟加这几项以前一模一样（部署前没收到结果的导入照样认）
  const sFix = settingsFixOf(f);
  const requestHash = hashRequest({ ...f, clientKey: undefined, fixes: fixesOf(f.fixes) ?? undefined, settingsFixes: sFix?.settingsFixes, settingsSkip: sFix?.settingsSkip });
  // 写库撞上的数据库保护（重名、重号、触发器）：事务已回滚，回明确的「没导入」和原因（importDbError），不回 500
  const write = withTx(deps.sql, async (tx) => {
    const prior = await priorSpaceImport(tx, f.clientKey, [requestHash]);
    if (prior !== null) return { id: prior, replayed: true };
    await assertNotFenced(tx, f.clientKey, 'space_import', erpOpAbandoned);
    // 第二张表写了「不参加自动排房」的要改房态规则：规则锁排在台账锁前面（与休闲娱乐一键建同一个方向，docs/LOCKING.md）
    if (touchesAutoExcluded(readRoomSettings(f, settingsFix(sFix)))) await lockSettings(tx);
    await lockLedger(tx);
    await lockCategories(tx);
    await tx`SELECT id FROM room_groups WHERE store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    await tx`SELECT id FROM room_categories WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
    await tx`SELECT category_id FROM room_category_fee_plans WHERE store_id = ${currentStoreId()} ORDER BY category_id FOR UPDATE`;
    const canRules = can(ctx.actor, 'settings.manage');
    const first = await computePreview(deps, tx, f, canRules);
    const spaceIds = [...first.state.spaces.values()].map((s) => Number(s.id)).sort((a, b) => a - b);
    if (spaceIds.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(spaceIds)} ORDER BY id FOR UPDATE`;
    // 锁住以后重算（有没有人在用、房在哪一行都以这时为准）
    const { preview: p, parsed, codes, state, newFloor, settingsPlan, dormant } = await computePreview(deps, tx, f, canRules);
    const errors = p.issues.filter((i) => i.level === 'error');
    if (errors.length || p.blocked.length) {
      throw unprocessable(
        'IMPORT_INVALID',
        `有 ${errors.length + p.blocked.length} 处要先改好才能导入：${[...errors.map((i) => `第 ${i.row} 行 ${i.message}`), ...p.blocked.map((b) => b.reason)].slice(0, 3).join('；')}`,
        {
          issues: errors,
          blocked: p.blocked,
        },
      );
    }
    if (p.digest !== f.digest) throw conflict('IMPORT_CHANGED', '预览以后价格表或房间变了（可能有人同时在改、有房开了），这次没有导入；请重新预览再确认');
    const fixedCells = p.fixRows.reduce((n, r) => n + r.fixed.length, 0) + p.settingsFixRows.reduce((n, r) => n + (r.skipped ? 0 : r.fixed.length), 0);
    const skippedRows = p.settingsFixRows.filter((r) => r.skipped).length;
    const inBox = [fixedCells ? `改了 ${fixedCells} 格` : '', skippedRows ? `单间设置 ${skippedRows} 行不导` : ''].filter(Boolean).join('、');
    const note = `导入《${f.fileName}》${inBox ? `（导入框里${inBox}）` : ''}`.slice(0, 200);
    const at = ctx.at ?? new Date();
    const actor = ctx.actor.id;

    // 组头派技师（JG57）：导入可能删组、把行挪到别的组、新组按名字给默认的派不派；写完再看，不再算派技师的房里还有派不了钟的钟单整笔拒绝
    const dispatching = await groupDispatchIds(tx);

    // ⓪ 表里没有的房间类型先停用并标删除，再建新的：只差大小写的（系统里「Spa房」、表里「SPA房」）腾出名字，不撞房间类型唯一索引
    const goneGroups = state.table.groups.filter((g) => !parsed.groups.some((x) => x.name === g.name)).map((g) => g.id);
    if (goneGroups.length)
      await tx`UPDATE room_groups SET active = false, deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_by = ${actor}, updated_at = ${at} WHERE id IN ${tx(goneGroups)}`;

    // ① 房间类型：新建的照名字给默认组头；表里写了板块的照写的改
    const groupId = new Map(state.table.groups.map((g) => [g.name, g.id]));
    let sort = Math.max(0, ...state.table.groups.map((g) => g.sortOrder));
    for (const g of parsed.groups) {
      const modes = g.rows.flatMap((r) => (r.plan ? [r.plan.mode as RoomPriceMode] : []));
      const old = state.table.groups.find((x) => x.name === g.name);
      if (!old) {
        const head = { ...defaultGroupHead(g.name, modes), ...(g.department ? { department: g.department } : {}) };
        head.businessType = [...g.name].slice(0, MAX_BUSINESS_TYPE).join('');
        sort = Math.min(9999, sort + 1);
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO room_groups (name, department, dispatch_technician, business_type, board_tab, product_category_code, sort_order, created_by, created_at, updated_by, updated_at)
          VALUES (${g.name}, ${head.department ?? ''}, ${head.dispatchTechnician}, ${head.businessType}, '', '', ${sort}, ${actor}, ${at}, ${actor}, ${at})
          RETURNING id`;
        groupId.set(g.name, Number(row!.id));
        await recordRoomPriceChange(
          tx,
          {
            groupId: Number(row!.id),
            categoryId: null,
            action: 'import',
            fields: ['房间类型', '板块'],
            before: null,
            after: { 房间类型: g.name, 板块: head.department ? DEPARTMENT_NAMES[head.department] : '' },
            note,
          },
          ctx,
        );
      } else if (g.department && g.department !== old.department) {
        await tx`UPDATE room_groups SET department = ${g.department}, version = version + 1, updated_by = ${actor}, updated_at = ${at} WHERE id = ${old.id}`;
        await recordRoomPriceChange(
          tx,
          {
            groupId: old.id,
            categoryId: null,
            action: 'import',
            fields: ['板块'],
            before: { 板块: old.department ? DEPARTMENT_NAMES[old.department] : '' },
            after: { 板块: DEPARTMENT_NAMES[g.department] },
            note,
          },
          ctx,
        );
      }
    }
    const heads = new Map(
      (
        await tx<{ id: number; name: string; department: string; boardTab: string; businessType: string }[]>`
        SELECT id, name, department, board_tab, business_type FROM room_groups WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL`
      ).map((g) => [Number(g.id), g]),
    );

    // ② 停用：表里没有的行、房、组（停用并标删除，迁移 987）。先停、后建：腾出来的名字新行能用
    const matchedOld = new Set<number>();
    const rowCategory = new Map<RoomPriceTableRow, number>();
    const skuToCategory = new Map([...state.skuOf].map(([cid, code]) => [code, cid]));
    for (const g of parsed.groups)
      for (const r of g.rows) {
        const cid = r.skuCode ? skuToCategory.get(r.skuCode) : state.categoryOf.get(key(g.name, r.name));
        if (cid !== undefined) {
          rowCategory.set(r, cid);
          matchedOld.add(cid);
        }
      }
    const disabledRooms = p.disabledRooms.map((r) => Number(state.spaces.get(r.code)!.id));
    if (disabledRooms.length) await tx`UPDATE spaces SET active = false, deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_at = ${at} WHERE id IN ${tx(disabledRooms)}`;
    const goneRows = [...state.categoryOf.values()].filter((cid) => !matchedOld.has(cid));
    if (goneRows.length) {
      await tx`UPDATE room_categories SET active = false, deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_by = ${actor}, updated_at = ${at} WHERE id IN ${tx(goneRows)}`;
      for (const cid of goneRows)
        await recordRoomPriceChange(tx, { groupId: null, categoryId: cid, action: 'delete', fields: ['房间名称'], before: { 房间名称: '' }, after: { 房间名称: null }, note }, ctx);
    }
    // 停用着、没删的同名旧房型（价格表看不见）：标删除，名字给表里那一行（迁移 987：删了的不再恢复，名字可以给新房型用）
    if (dormant.length) {
      await tx`
        UPDATE room_categories SET deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_by = ${actor}, updated_at = ${at}
        WHERE id IN ${tx(dormant.map((x) => x.id))} AND NOT active AND deleted_at IS NULL`;
      for (const x of dormant)
        await recordRoomPriceChange(tx, { groupId: null, categoryId: x.id, action: 'delete', fields: ['房间名称'], before: { 房间名称: x.name }, after: { 房间名称: null }, note }, ctx);
    }

    // ③ 行：对上的照表改，新的新建；收法、更多设置写进收费方案
    const allRows = [...state.table.groups.flatMap((g) => g.rows), ...state.table.ungrouped];
    const [maxSort] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS n FROM room_categories WHERE store_id = ${currentStoreId()}`;
    let catSort = maxSort!.n;
    // 改名的行（按 SKU 编码对上、表里换了名字）先换成各自的临时名：表里两行对调名字、新行用了别的行原来的名字，
    // 逐行改时不撞房型名唯一索引；下面照表写回正式的名字（同一个事务，改动记录照原名记）
    const renaming = [...rowCategory].filter(([r, cid]) => {
      const old = allRows.find((x) => x.categoryId === cid);
      return !!old && old.name !== r.name;
    });
    for (const [, cid] of renaming) await tx`UPDATE room_categories SET name = ${`\u2063${cid}`} WHERE id = ${cid}`;
    for (const g of parsed.groups) {
      const gid = groupId.get(g.name)!;
      const head = heads.get(gid)!;
      const tab = boardTabOf({ name: head.name, boardTab: head.boardTab });
      const crm = head.department === 'kangmei' || head.department === 'leisure' ? DEPARTMENT_NAMES[head.department] : '';
      for (const r of g.rows) {
        const plan = r.plan!;
        let cid = rowCategory.get(r);
        const old = cid === undefined ? undefined : allRows.find((x) => x.categoryId === cid);
        if (cid === undefined || !old) {
          catSort = Math.min(9999, catSort + 1);
          const [row] = await tx<{ id: number }[]>`
            INSERT INTO room_categories (name, source, sort_order, group_id, capacity, fee_note, group_name, crm_module, created_by, created_at, updated_by, updated_at)
            VALUES (${r.name}, ${sourceOfMode(plan.mode)}, ${catSort}, ${gid}, ${r.capacity}, ${r.remark}, ${tab}, ${crm}, ${actor}, ${at}, ${actor}, ${at})
            RETURNING id`;
          cid = Number(row!.id);
          rowCategory.set(r, cid);
          await writePlanCols(tx, cid, plan, DEFAULT_PRICE_MORE, false, ctx);
          await recordRoomPriceChange(
            tx,
            {
              groupId: gid,
              categoryId: cid,
              action: 'import',
              fields: ['房间名称', '人数', '备注', '收费'],
              before: null,
              after: { 房间名称: r.name, 人数: r.capacity, 备注: r.remark, 收费: plan },
              note,
            },
            ctx,
          );
          continue;
        }
        const before = {
          房间名称: old.name,
          人数: old.capacity,
          备注: old.remark,
          收费: old.plan,
          房间类型: old.groupId === null ? '' : (state.table.groups.find((x) => x.id === old.groupId)?.name ?? ''),
        };
        const after = { 房间名称: r.name, 人数: r.capacity, 备注: r.remark, 收费: plan, 房间类型: g.name };
        const fields = (Object.keys(after) as (keyof typeof after)[]).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
        if (!fields.length) continue;
        await tx`
          UPDATE room_categories SET name = ${r.name}, capacity = ${r.capacity}, fee_note = ${r.remark}, group_id = ${gid}, group_name = ${tab}, crm_module = ${crm},
                 active = true, version = version + 1, updated_by = ${actor}, updated_at = ${at}
          WHERE id = ${cid}`;
        if (fields.includes('收费')) await writePlanCols(tx, cid, plan, old.more, old.planVersion !== null, ctx);
        await recordRoomPriceChange(
          tx,
          {
            groupId: gid,
            categoryId: cid,
            action: 'import',
            fields: [...fields],
            before: Object.fromEntries(fields.map((k) => [k, before[k]])),
            after: Object.fromEntries(fields.map((k) => [k, after[k]])),
            note,
          },
          ctx,
        );
      }
    }

    // ④ 房：新建、恢复、移过来、改显示名
    const rowOfRoom = new Map<string, { r: RoomPriceTableRow; group: string; displayName?: string }>();
    for (const g of parsed.groups)
      for (const r of g.rows) {
        for (const code of r.rooms) rowOfRoom.set(code, { r, group: g.name, displayName: r.roomNames[code] });
        for (const n of r.namedRooms) if (codes[n.name]) rowOfRoom.set(codes[n.name]!, { r, group: g.name, displayName: n.name });
      }
    for (const nr of p.newRooms) {
      const at0 = rowOfRoom.get(nr.code)!;
      const cid = rowCategory.get(at0.r)!;
      const head = heads.get(groupId.get(at0.group)!)!;
      const floorId = newFloor({ group: at0.group, name: at0.r.name, code: nr.code })!;
      await tx`
        INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, room_category_id, sellable, verify_status, verified_by, verified_at, note, created_by)
        VALUES (${nr.code}, ${floorId}, ${head.businessType || [...at0.group].slice(0, MAX_BUSINESS_TYPE).join('')}, ${at0.r.capacity ?? 1}, ${at0.displayName ?? nr.code}, ${cid},
                true, 'confirmed', ${actor}, now(), ${note}, ${actor})`;
    }
    for (const code of [...p.restoredRooms, ...p.movedRooms.map((m) => m.code)]) {
      const at0 = rowOfRoom.get(code)!;
      // 业态跟着房间类型走（JG16）：组头设了的照组头，没设的照旧
      const bt = heads.get(groupId.get(at0.group)!)!.businessType;
      await tx`
        UPDATE spaces SET active = true, room_category_id = ${rowCategory.get(at0.r)!}, business_type = ${bt || tx`business_type`}, version = version + 1, updated_at = ${at}
        WHERE id = ${state.spaces.get(code)!.id}`;
    }
    // 房还在原来那一行、行改了名（按编码对上的）：照旧直接指定到这一行
    for (const [code, at0] of rowOfRoom) {
      const s = state.spaces.get(code);
      if (s?.active) await tx`UPDATE spaces SET room_category_id = ${rowCategory.get(at0.r)!} WHERE id = ${s.id} AND room_category_id IS DISTINCT FROM ${rowCategory.get(at0.r)!}`;
    }
    // 按这一间的编号改（JG55：原来按房号、不分店改，设了床位号的床位改不到，别的店同一个编码的会跟着改）
    for (const rn of p.renamedRooms) await tx`UPDATE spaces SET display_name = ${rn.after || rn.code}, version = version + 1, updated_at = ${at} WHERE id = ${state.spaces.get(rn.code)!.id}`;
    // 补人数（RF37）：只补锁里重算时还空着的（摘要对得上才走到这里），已经设了的不碰
    for (const fc of p.filledCapacity)
      await tx`UPDATE spaces SET capacity = ${fc.capacity}, version = version + 1, updated_at = ${at} WHERE id = ${state.spaces.get(fc.code)!.id} AND capacity IS NULL`;
    // ④-2 第二张表「单间设置」（5d-5）：锁里重算的那一份
    if (settingsPlan) await writeRoomSettings(tx, settingsPlan, { ...ctx, at }, note);
    await assertSessionsKept(tx, dispatching);

    // ⑤ 导入记录（只追加）、操作编号、审计
    const rowsCount = parsed.groups.reduce((n, g) => n + g.rows.length, 0);
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, updated_types, unchanged_types, removed_types,
                                     created_rooms, updated_rooms, removed_rooms, skipped_types, client_key, request_hash, created_by)
      VALUES ('replace', ${f.fileName}, ${p.sha256}, ${rowsCount}, ${p.newRows.length}, ${new Set(p.changedCells.map((c) => key(c.group, c.name))).size},
              ${Math.max(0, rowsCount - p.newRows.length - new Set(p.changedCells.map((c) => key(c.group, c.name))).size)}, ${goneRows.length},
              ${p.newRooms.length + p.restoredRooms.length}, ${p.movedRooms.length + p.renamedRooms.length + p.filledCapacity.length}, ${p.disabledRooms.length},
              ${p.skipped.map((s) => `第 ${s.row} 行「${s.name}」（${s.reason}）`.slice(0, 80))}, ${f.clientKey}, ${requestHash}, ${actor})
      RETURNING id`;
    const importId = Number(imp!.id);
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'space_import', ${requestHash}, ${importId}, ${actor})`;
    await writeAudit(tx, {
      staffId: actor,
      action: 'room_price_table',
      targetType: 'room_type_import',
      targetId: importId,
      detail: {
        summary: `以表为准导入《${f.fileName}》：新建 ${p.newGroups.length} 个房间类型 / ${p.newRows.length} 行 / ${p.newRooms.length} 间，改 ${p.changedCells.length} 格，${p.filledCapacity.length ? `补人数 ${p.filledCapacity.length} 间，` : ''}停用 ${goneRows.length} 行 / ${p.disabledRooms.length} 间`,
        fileName: f.fileName,
        sha256: p.sha256,
        codes,
        ...(p.filledCapacity.length ? { filledCapacity: Object.fromEntries(p.filledCapacity.map((c) => [c.code, c.capacity])) } : {}),
        // 导入框里改过的格子：文件里没有，审计里留一份，照着能还原这次实际导的表
        ...(fixesOf(f.fixes) ? { fixes: fixesOf(f.fixes) } : {}),
        ...sFix,
      },
      ip: ctx.ip,
    });
    return { id: importId, replayed: false };
  });
  const id = await write.catch((e: unknown) => {
    throw importDbError(e);
  });
  const [rec] = await deps.sql<RoomTypeImportRecord[]>`
    SELECT i.id, i.mode, i.file_name, i.type_count, i.created_types, i.updated_types, i.unchanged_types, i.removed_types, i.created_rooms, i.updated_rooms,
           i.removed_rooms, i.skipped_types, i.created_at, s.display_name AS created_by_name
    FROM room_type_imports i LEFT JOIN staff s ON s.id = i.created_by WHERE i.id = ${id.id}`;
  return { import: rec!, replayed: id.replayed };
}

// ───────────────────────── 导出 ─────────────────────────

/** 导出：店里这张表的样子，右边多「板块」「怎么收」「SKU编码」（只读）三列；房间类型按组纵向合并 */
export async function exportRoomPriceTableXlsx(deps: Deps): Promise<Buffer> {
  const table = await loadRoomPriceTable(deps);
  const skus = await deps.sql<{ sourceKey: string; skuCode: string | null }[]>`SELECT source_key, sku_code FROM product_skus WHERE source_kind = 'room_category'`;
  const skuOf = new Map(skus.map((s) => [Number(s.sourceKey), s.skuCode]));
  const x = exportRoomPriceTable({
    groups: table.groups.map((g) => ({
      name: g.name,
      department: g.department,
      rows: g.rows
        .filter((r) => r.plan)
        .map((r) => ({
          name: r.name,
          capacity: r.capacity,
          remark: r.remark,
          plan: r.plan!,
          rooms: r.rooms.map((m) => (m.displayName ? { code: m.code, displayName: m.displayName } : { code: m.code })),
          skuCode: skuOf.get(r.categoryId) ?? null,
        })),
    })),
  });
  const cols = ROOM_PRICE_TABLE_COLUMNS.length;
  const last = String.fromCharCode(64 + cols);
  const sku = ROOM_PRICE_TABLE_COLUMNS.indexOf('SKU编码');
  const rows: { cells: (WbCell | string | null)[] }[] = [
    { cells: [{ v: x.title, style: 'title' }, ...Array<null>(cols - 1).fill(null)] },
    { cells: x.header.map((h, i): WbCell => ({ v: h, style: i === sku ? 'optional' : 'required' })) },
    ...x.rows.map((r) => ({ cells: r.map((v, i): WbCell => ({ v, style: i === sku ? 'note' : 'body' })) })),
  ];
  const merges = [`A1:${last}1`, ...x.groupSpans.filter((s) => s.to > s.from).map((s) => `A${s.from + 3}:A${s.to + 3}`)];
  return buildWorkbook([{ name: '房间价格表', widths: [12, 18, 10, 9, 26, 16, 14, 24, 30, 10, 10, 10], rows, merges, freezeRows: 2, active: true }, await roomSettingsSheet(deps.sql, table)]);
}

export function registerRoomPriceImportRoutes(app: FastifyInstance, deps: Deps): void {
  // 权限照现在：与房型、《房间与房价》导入同一道门
  const admin = guardAny('settings.manage', 'catalog.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/admin/room-price-table/export', { preHandler: admin }, async (_req, reply) => xlsxReply(reply, ROOM_PRICE_TABLE_FILE, await exportRoomPriceTableXlsx(deps)));
  app.post('/api/admin/room-price-table/import/preview', { preHandler: admin, bodyLimit }, async (req) => previewRoomPriceImport(deps, req.body, can(req.actor, 'settings.manage')));
  app.post('/api/admin/room-price-table/import', { preHandler: admin, bodyLimit, ...productWrite(deps, '导入房间价格表') }, async (req, reply) => {
    const r = await applyRoomPriceImport(deps, req.body, ctxOf(req));
    reply.code(r.replayed ? 200 : 201);
    return { ...r, table: await loadRoomPriceTable(deps) };
  });
  registerRoomListImportRoutes(app, deps);
}

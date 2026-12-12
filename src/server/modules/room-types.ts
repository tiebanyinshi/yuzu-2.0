// 空间台账的新导入模版「房型台账」（店主 2026-12-07《CRM空间台账模版替换与导入需求说明》，docs/SPACES.md 第 13 节）。
// 第一批：模版下载、解析与预览、按新模版导出。第二批：写入——
//   · 覆盖房型：文件里的房型一样的不动、有变化的更新（收费参考、费用备注、区域、板块、其他备注，房间的归属、几人房、容量）、没有的新建；
//   · 以新表为准（原名「只用导入的房型」「更替所有房型」）：技师服务、开单即占用两类房型里文件没写的房型与房间都删掉（店主 2026-12-12，
//     docs/CRM_ROOM_FLOW.md 第 46 节：从台账拿掉、不进停用列表，历史单据照旧；原来是停用，SL6），只留文件里的；
//     有人用着的房间整份拦下、按房型列出；页面二次确认时带回「将删除现有全部 N 个房型 / M 个房间」，与此刻对不上拒绝；
//     删掉的房间以后文件里再写到同一个房号，按原来那间恢复（迁移 987 的触发器）；删掉的房型不恢复，同名的算新房型；
//   · 系统里没有的房型要逐个（或全部）确认，没确认的不建、它的房间不动，不挡别的行；
//   · 带操作编号（业务类型沿用 space_import），记一条导入记录（经办人、时间、方式、条数）。
// 加锁：操作编号 → 空间台账的咨询锁 → 房型的咨询锁 → 要改的空间（id 升序，排他）；之后再核对占用（派钟、开单给空间一行加锁，排在这里后面）。
// 解析在 @shared/room-types（页面与服务端共用）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_ROOM_TYPE_MODULE,
  ROOM_TYPE_COLUMNS,
  ROOM_TYPE_MODES,
  floorDigitOf,
  formatRoomNote,
  labelOfCapacity,
  normalizeRoomTypeHeader,
  parseRoomTypeSheet,
  type RoomTypeImportRecord,
  type RoomTypePreview,
  type RoomTypePreviewRoom,
  type RoomTypeIssue,
  type RoomTypePreviewRow,
  type RoomTypeRow,
} from '@shared/room-types';
import { roomKindOf } from '@shared/room-center';
import { MAX_BUSINESS_TYPE, SPACE_BUSINESS_TYPES, TECHNICIAN_BUSINESS_TYPES } from '@shared/spaces';
import type { Db } from '../db';
import type { Actor, Deps } from '../lib/context';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { attachment } from '../lib/csv';
import { conflict, unprocessable } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { buildXlsx } from '../lib/xlsx';
import { readSheet } from '../lib/sheet-read';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { erpOpAbandoned } from './erp-ops';
import { businessDate } from './frontdesk';
import { loadRoomFacts, statusOfFacts } from './room-center-core';
import { lockCategories } from './table-types';
import { lockLedger } from './spaces';
import { loadUsageRules } from './usages';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET_NAME = '房间价格';
const WIDTHS = [12, 8, 16, 22, 10, 12, 36, 20];
/** 「以新表为准」管的两类房型（客房按入住单、大厅类按床位，不在这里删，SL6） */
const REPLACE_SOURCES = ['service', 'party'];

const FileFields = {
  fileName: z.string().trim().min(1, '缺少文件名').max(200, '文件名太长'),
  csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
};
const oneFile = (f: { csv?: string; xlsxBase64?: string }) => !!f.csv !== !!f.xlsxBase64;
const PreviewInput = z.object(FileFields).refine(oneFile, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });
const ApplyInput = z
  .object({
    ...FileFields,
    mode: z.enum(ROOM_TYPE_MODES, '请选择写入方式'),
    /** 确认要新建的房型（名字）；没写进来的新房型不建 */
    confirmNew: z.array(z.string().trim().max(40)).max(300).default([]),
    /** 「以新表为准」二次确认时页面上写的「现有 N 个房型 / M 间」：与此刻对不上拒绝 */
    replaceCount: z
      .object({ types: z.number().int().min(0), rooms: z.number().int().min(0) })
      .nullable()
      .default(null),
    /** 2026-12-08 店主：「覆盖房型」可以跳过有问题的行、先写其余的（表头缺列、空文件这类整份的问题照旧拦；「以新表为准」要整份没有问题） */
    skipInvalid: z.boolean().default(false),
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    /** 页面提交时的门店（#332 room-type-import-wrong-store-on-retry）：切了店再重提的拒绝，不写进另一家店；升级前的页面不带 */
    storeId: z.number().int().positive().optional(),
  })
  .refine(oneFile, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] })
  .refine((f) => f.mode !== 'replace' || !f.skipInvalid, { message: '「以新表为准」要整份文件没有问题，不能跳过有问题的行', path: ['skipInvalid'] })
  .refine((f) => f.mode !== 'replace' || f.replaceCount !== null, { message: '「以新表为准」要先二次确认', path: ['replaceCount'] });

/** 表头：第一行有「房型」「房间备注」的（模版的标题行之类在前面也认）；Excel 不只看第一张 */
const readRoomTypeSheet = (f: { csv?: string; xlsxBase64?: string }) =>
  readSheet(f, {
    findHeader: (cells) => {
      const h = cells.map(normalizeRoomTypeHeader);
      return h.includes('房型') && h.includes('房间备注');
    },
    headerScan: 10,
    anySheet: true,
  });

export function roomTypeTemplate(): Buffer {
  return buildXlsx({
    name: SHEET_NAME,
    columns: ROOM_TYPE_COLUMNS.map((header, i) => ({ header, width: WIDTHS[i] })),
    rows: [['头疗房', '8间', '399/2H起开', '超时199/H\n999封顶过夜', 'SPA', '房态中心', '单人间：S310—S311（2间）\n双人间：S312—S318（6间）', null]],
  });
}

interface Category {
  id: number;
  name: string;
  source: string;
  businessTypes: string[];
  sortOrder: number;
  active: boolean;
  feeRef: string;
  feeNote: string;
  area: string;
  crmModule: string;
  otherNote: string;
  /** 大类（迁移 981）：空 = 自己就是一个大类 */
  groupName: string;
}
interface Room {
  id: number;
  code: string;
  businessType: string;
  capacity: number | null;
  active: boolean;
  floorCode: string;
  roomCategoryId: number | null;
  roomKind: string;
  /** 休息大厅的床位号（迁移 773）：表里写的「L101」可能是床位号，不是空间编码 */
  bedNo: string | null;
}

export async function loadState(db: Db) {
  const all = await db<Category[]>`
    SELECT id, name, source, business_types, sort_order, active, fee_ref, fee_note, area, crm_module, other_note, group_name
    FROM room_categories WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY sort_order, id`;
  const categories = all.filter((c) => c.active);
  // 删掉的房间（迁移 987）也在里面、算停用的：文件里再写到同一个房号时按原来那间恢复（编码全店唯一，不另建）
  const rooms = await db<Room[]>`
    SELECT s.id, s.code, s.business_type, s.capacity, s.active, f.code AS floor_code, s.room_category_id, s.room_kind, s.bed_no
    FROM spaces s JOIN floors f ON f.id = s.floor_id WHERE s.store_id = ${currentStoreId()} ORDER BY s.code`;
  const floors = await db<{ id: number; code: string }[]>`SELECT id, code FROM floors WHERE store_id = ${currentStoreId()} AND active`;
  /** 现在一间房归哪个房型（与房态中心同一口径：直接指定的在用房型在先，没指定的按业态归第一个管它的在用房型） */
  const typeOf = (r: Room) =>
    (r.roomCategoryId === null ? undefined : categories.find((c) => c.id === Number(r.roomCategoryId))) ?? categories.find((c) => c.businessTypes.includes(r.businessType)) ?? null;
  // 表里的房号按空间编码找，找不到再按床位号找（床位改过号的「L101」就是那张床，不另建：773 的触发器也不许新编码撞床位号）
  const byCode = new Map(rooms.map((r) => [r.code, r]));
  const byBed = new Map(rooms.filter((r) => r.bedNo).map((r) => [r.bedNo!, r]));
  const roomOf = (code: string): Room | undefined => byCode.get(code) ?? byBed.get(code);
  return { all, categories, rooms, floors: new Map(floors.map((f) => [f.code, Number(f.id)])), typeOf, roomOf };
}
export type State = Awaited<ReturnType<typeof loadState>>;

/** 新房间的业态（SL9）：房型名去掉「房」后是常用业态的用它（头疗房 → 头疗），否则区域是常用业态的用区域，都不是就用区域原文 */
function businessTypeFor(row: RoomTypeRow): string {
  const known = new Set<string>([...SPACE_BUSINESS_TYPES, ...TECHNICIAN_BUSINESS_TYPES]);
  const stem = row.name.replace(/[房间]$/, '').trim();
  if (known.has(stem)) return stem;
  if (known.has(row.area)) return row.area;
  return [...row.area].slice(0, MAX_BUSINESS_TYPE).join('');
}

const catFields = (row: RoomTypeRow) => ({ feeRef: row.feeRef, feeNote: row.feeNote, area: row.area, crmModule: row.module, otherNote: row.otherNote });
const FIELD_LABELS = { feeRef: '收费参考', feeNote: '费用备注', area: '区域', crmModule: '板块', otherNote: '其他备注' } as const;

export interface Plan {
  sha256: string;
  rowCount: number;
  issues: RoomTypePreview['issues'];
  rows: (RoomTypePreviewRow & { category: Category | null; businessType: string })[];
  state: State;
  /** 以新表为准管的范围：在用的技师服务、开单即占用房型与归在里面的在用房间 */
  scopeTypes: Category[];
  scopeRooms: Room[];
}

/** 价目表「房间价格」来的行（店主 2026-12-11，room-types-price.ts）与房型台账文件的不同处 */
export interface PlanOpts {
  /** 新房间放哪一层（楼层编码）；推不出为 null。默认按房号推（SL2） */
  floorOf?: (row: RoomTypeRow, code: string, state: State) => string | null;
  /** 新房间的业态（默认 SL9） */
  businessTypeOf?: (row: RoomTypeRow, state: State) => string;
  /** 只管房间归哪个房型：房型上的收费参考等五样不比、不改；房间的几人房与容量只在这一组写了几人房时比、改 */
  keepFields?: boolean;
  /** 房型的大类（价目表来的：SPA 房这一类里的头疗房）：新建的照它写，已有的不一样时改（「大类」）；不给的不管大类 */
  groupOf?: (row: RoomTypeRow) => string;
  /** 价目表新版式（keepFields 时）：写了区域、CRM模块的照写进房型；没给的那样不改（店主 2026-12-11，docs/CRM_ROOM_FLOW.md 第 29 节） */
  fieldsOf?: (row: RoomTypeRow) => { area?: string; crmModule?: string };
}

/** 新房间按房号推楼层（SL2）：字母后第一位数字，那一层要在 */
export const floorByDigit = (code: string, state: State): string | null => {
  const digit = floorDigitOf(code);
  return digit !== null && state.floors.has(`L${digit}`) ? `L${digit}` : null;
};

async function plan(db: Db, f: { csv?: string; xlsxBase64?: string }): Promise<Plan> {
  const sheet = readRoomTypeSheet(f);
  return planRows(db, parseRoomTypeSheet(sheet.header, sheet.rows), sheet.sha256);
}

/** 按解析好的行算每个房型、每间房要怎么写（只读）：房型台账导入与价目表切换生效共用 */
export async function planRows(db: Db, parsed: { rows: RoomTypeRow[]; issues: RoomTypeIssue[] }, sha256: string, opts: PlanOpts = {}): Promise<Plan> {
  const floorOf = opts.floorOf ?? ((_row: RoomTypeRow, code: string, st: State) => floorByDigit(code, st));
  const businessTypeOf = opts.businessTypeOf ?? businessTypeFor;
  const state = await loadState(db);
  const { all, categories, rooms, typeOf } = state;
  const activeByName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
  const anyByName = new Map([...all].reverse().map((c) => [c.name.toLowerCase(), c]));
  const byCode = { get: state.roomOf };
  const rows = parsed.rows.map((row) => {
    const active = activeByName.get(row.name.toLowerCase()) ?? null;
    // 同名停用的房型（没删的房型名字在门店里唯一；删掉的不在这里，同名的算新房型）：写入时重新启用这一条
    const category = active ?? anyByName.get(row.name.toLowerCase()) ?? null;
    const changes: string[] = [];
    if (active && !opts.keepFields) {
      const want = catFields(row);
      for (const k of Object.keys(want) as (keyof typeof want)[]) if (active[k] !== want[k]) changes.push(FIELD_LABELS[k]);
    }
    if (active && opts.groupOf && active.groupName !== opts.groupOf(row)) changes.push('大类');
    if (active && opts.keepFields && opts.fieldsOf) {
      const want = opts.fieldsOf(row);
      for (const k of Object.keys(want) as (keyof typeof want)[]) if (active[k] !== want[k]) changes.push(FIELD_LABELS[k]);
    }
    const previewRooms: RoomTypePreviewRoom[] = row.groups.flatMap((g) =>
      g.rooms.map((code) => {
        const had = byCode.get(code);
        const current = had?.active ? typeOf(had) : null;
        const guess = had ? null : floorOf(row, code, state);
        const roomChanges: string[] = [];
        if (had) {
          if (!had.active) roomChanges.push('启用');
          // 已经按业态归在这个房型里的不用改；换房型、停用过的、新房型的都直接指定
          if (!active || !current || current.id !== active.id) roomChanges.push('归房型');
          // 价目表来的（keepFields）只在写了几人房的那几间比
          const kinds = !opts.keepFields || g.label !== '';
          if (kinds && had.roomKind !== g.label) roomChanges.push('几人房');
          if (kinds && g.capacity !== null && had.capacity !== g.capacity) roomChanges.push('容量');
        }
        return {
          code,
          label: g.label,
          capacity: g.capacity,
          state: !had ? 'new' : !had.active ? 'inactive' : current && active && current.id === active.id ? 'same' : 'moved',
          currentType: current?.name ?? null,
          floor: had ? had.floorCode : guess,
          changes: roomChanges,
        } satisfies RoomTypePreviewRoom;
      }),
    );
    const change: RoomTypePreviewRow['change'] = !active ? 'new' : changes.length || previewRooms.some((r) => r.state === 'new' || r.changes.length) ? 'updated' : 'unchanged';
    return { ...row, isNew: !active, categoryId: active?.id ?? null, rooms: previewRooms, change, changes, category, businessType: businessTypeOf(row, state) };
  });
  // 新房间要推得出楼层
  const issues = [...parsed.issues];
  // 一种业态只能是房间或台位（店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 22 节）：台位（PS5、台球……）不归房型，导入也不能把它按房号归进来
  const tableTypes = new Set((await loadUsageRules(db)).leisureTypes ?? []);
  for (const r of rows) {
    const lost = r.rooms.filter((x) => x.state === 'new' && !x.floor).map((x) => x.code);
    if (lost.length) issues.push({ row: r.row, message: `新房间 ${lost.join('、')} 推不出楼层（按房号字母后第一位数字找楼层 L1、L2…），请先在「楼层与区域」里建好那一层` });
    const tables = r.rooms.map((x) => ({ code: x.code, type: byCode.get(x.code)?.businessType ?? r.businessType })).filter((x) => tableTypes.has(x.type));
    if (tables.length) {
      const type = tables[0]!.type;
      issues.push({
        row: r.row,
        message: `${tables.map((x) => x.code).join('、')} 是台位（「${type}」在休闲娱乐的台位里），台位不归房型：去掉这几个房号，或先在「房态房型 → 台位」里去掉「${type}」`,
      });
    }
  }
  const scopeTypes = categories.filter((c) => REPLACE_SOURCES.includes(c.source));
  const scopeIds = new Set(scopeTypes.map((c) => c.id));
  const scopeRooms = rooms.filter((r) => r.active && scopeIds.has(typeOf(r)?.id ?? -1));
  return { sha256, rowCount: parsed.rows.length, issues, rows, state, scopeTypes, scopeRooms };
}

/** 会被「以新表为准」删掉的房型与房间（只算确认过的行：没确认的新房型不建，但它的房号也不算在文件里） */
function replaceTargets(p: Plan, confirmed: (name: string) => boolean) {
  const kept = p.rows.filter((r) => !r.isNew || confirmed(r.name));
  const keepNames = new Set(kept.map((r) => r.name.toLowerCase()));
  const keepCodes = new Set(kept.flatMap((r) => r.rooms.map((x) => x.code)));
  const removeTypes = p.scopeTypes.filter((c) => !keepNames.has(c.name.toLowerCase()));
  const removeRooms = p.scopeRooms.filter((r) => !keepCodes.has(r.code) && !(r.bedNo && keepCodes.has(r.bedNo)));
  return { removeTypes, removeRooms };
}

/** 这几个空间里有人用着的（登记单、钟单、使用单、虫洞休息、排着的钟）：停用、删除之前核对（调用方已锁住这几个空间） */
export async function busySpaceIds(db: Db, deps: Deps, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const [now] = await db<{ now: string }[]>`SELECT now() AS now`;
  const facts = await loadRoomFacts(db, await businessDate(db, deps, new Date(now!.now)), ids);
  const busy = new Set([...facts.values()].filter((f) => statusOfFacts(f).inUse).map((f) => Number(f.space.id)));
  for (const r of await db<{ spaceId: number }[]>`
    SELECT space_id FROM wormhole_stays WHERE status = 'open' AND space_id IN ${db(ids)}
    UNION SELECT space_id FROM queued_clocks WHERE status = 'queued' AND space_id IN ${db(ids)}`)
    busy.add(Number(r.spaceId));
  return busy;
}

/** 要删掉的房间里有人用着的，按现在的房型分组 */
export async function busyRooms(db: Db, deps: Deps, rooms: Room[], state: State): Promise<{ type: string; rooms: string[] }[]> {
  if (rooms.length === 0) return [];
  const busy = await busySpaceIds(
    db,
    deps,
    rooms.map((r) => Number(r.id)),
  );
  const groups = new Map<string, string[]>();
  for (const r of rooms.filter((x) => busy.has(Number(x.id)))) {
    const name = state.typeOf(r)?.name ?? r.businessType;
    groups.set(name, [...(groups.get(name) ?? []), r.code]);
  }
  return [...groups].map(([type, codes]) => ({ type, rooms: codes }));
}

export async function previewRoomTypes(deps: Deps, body: unknown): Promise<RoomTypePreview> {
  const f = parse(PreviewInput, body);
  const p = await plan(deps.sql, f);
  // 预览按「新房型都确认」算以新表为准会删掉哪些（页面上不确认的新房型另外提示）
  const { removeTypes, removeRooms } = replaceTargets(p, () => true);
  const rows = p.rows.map(({ category: _c, businessType: _b, ...r }) => r);
  const all = rows.flatMap((r) => r.rooms);
  return {
    fileName: f.fileName,
    fileSha256: p.sha256,
    rows,
    issues: p.issues,
    summary: {
      types: rows.length,
      newTypes: rows.filter((r) => r.isNew).length,
      existingTypes: rows.filter((r) => !r.isNew).length,
      rooms: all.length,
      newRooms: all.filter((r) => r.state === 'new').length,
      movedRooms: all.filter((r) => r.state === 'moved').length,
      updated: rows.filter((r) => r.change === 'updated').length,
      unchanged: rows.filter((r) => r.change === 'unchanged').length,
    },
    current: { types: p.scopeTypes.length, rooms: p.scopeRooms.length },
    replace: {
      types: p.scopeTypes.length,
      rooms: p.scopeRooms.length,
      removeTypes: removeTypes.map((c) => c.name),
      removeRooms: removeRooms.length,
      blockers: await busyRooms(deps.sql, deps, removeRooms, p.state),
    },
  };
}

async function getImport(db: Db, id: number): Promise<RoomTypeImportRecord> {
  const [r] = await db<RoomTypeImportRecord[]>`
    SELECT i.id, i.mode, i.file_name, i.type_count, i.created_types, i.updated_types, i.unchanged_types, i.removed_types,
           i.created_rooms, i.updated_rooms, i.removed_rooms, i.skipped_types, s.display_name AS created_by_name, i.created_at
    FROM room_type_imports i JOIN staff s ON s.id = i.created_by WHERE i.id = ${id}`;
  return r!;
}

export async function listRoomTypeImports(db: Db): Promise<RoomTypeImportRecord[]> {
  return db<RoomTypeImportRecord[]>`
    SELECT i.id, i.mode, i.file_name, i.type_count, i.created_types, i.updated_types, i.unchanged_types, i.removed_types,
           i.created_rooms, i.updated_rooms, i.removed_rooms, i.skipped_types, s.display_name AS created_by_name, i.created_at
    FROM room_type_imports i JOIN staff s ON s.id = i.created_by WHERE i.store_id = ${currentStoreId()} ORDER BY i.id DESC LIMIT 100`;
}

export async function applyRoomTypeImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ import: RoomTypeImportRecord; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  if (f.storeId !== undefined && f.storeId !== currentStoreId()) {
    throw conflict('STORE_MISMATCH', '这次导入是在另一家门店提交的：请切回原来的门店再查回或重提');
  }
  // 后加的、取默认值的 skipInvalid 不进摘要（#332 room-type-import-skip-invalid-default-false-request-hash）：
  // 加它之前提交、「结果待确认」的导入升级后原样重提照样认得出；加它以后、这次修之前记下的摘要（带 skipInvalid: false）也认
  const requestHash = hashRequest({ ...f, clientKey: undefined, skipInvalid: f.skipInvalid || undefined });
  const with326Hash = hashRequest({ ...f, clientKey: undefined });
  const confirmedNames = new Set(f.confirmNew.map((n) => n.toLowerCase()));
  const confirmed = (name: string) => confirmedNames.has(name.toLowerCase());
  const r = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, f.clientKey);
    const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${f.clientKey}`;
    if (seen) {
      if (seen.opType !== 'space_import' || (seen.requestHash !== requestHash && seen.requestHash !== with326Hash))
        throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次导入，请刷新页面后重新选择文件');
      return { id: Number(seen.refId), replayed: true };
    }
    await assertNotFenced(tx, f.clientKey, 'space_import', erpOpAbandoned);
    await lockLedger(tx);
    await lockCategories(tx);
    const p = await plan(tx, f);
    // 跳过有问题的行（只限覆盖）：问题落在某一行的跳过那一行；不在任何一行上的（表头、空文件、行数超限）照旧整份拦
    const badRows = new Set(p.issues.map((i) => i.row));
    const fileIssues = p.issues.filter((i) => !p.rows.some((row) => row.row === i.row));
    const blocking = f.skipInvalid ? fileIssues : p.issues;
    if (blocking.length) {
      throw unprocessable(
        'IMPORT_INVALID',
        `有 ${blocking.length} 处要先改好才能导入：${blocking
          .slice(0, 3)
          .map((i) => `第 ${i.row} 行 ${i.message}`)
          .join('；')}`,
        { issues: blocking },
      );
    }
    const valid = p.rows.filter((row) => !badRows.has(row.row));
    const rows = valid.filter((row) => !row.isNew || confirmed(row.name));
    const skipped = [
      ...valid.filter((row) => row.isNew && !confirmed(row.name)).map((row) => row.name),
      ...p.rows.filter((row) => badRows.has(row.row)).map((row) => `第 ${row.row} 行${row.name ? `「${row.name}」` : ''}（有问题，没写）`),
    ];
    if (rows.length === 0) throw unprocessable('IMPORT_NOTHING_NEW', '没有要写的：新房型一个都没勾选创建，或者其余的行都有问题');
    const { removeTypes, removeRooms } = f.mode === 'replace' ? replaceTargets(p, confirmed) : { removeTypes: [], removeRooms: [] };
    if (f.mode === 'replace' && (f.replaceCount!.types !== p.scopeTypes.length || f.replaceCount!.rooms !== p.scopeRooms.length)) {
      throw conflict('REPLACE_STALE', `确认之后房型或房间变了（现在 ${p.scopeTypes.length} 个房型 / ${p.scopeRooms.length} 间），请重新预览再确认`);
    }

    // 要改的已有空间按 id 升序锁住（派钟、开单给空间一行加锁，排在这里后面），锁住以后再核对占用
    const byCode = { get: p.state.roomOf };
    const touched = [...new Set([...rows.flatMap((row) => row.rooms.filter((x) => x.changes.length).map((x) => byCode.get(x.code)!.id)), ...removeRooms.map((x) => x.id)])]
      .map(Number)
      .sort((a, b) => a - b);
    if (touched.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(touched)} ORDER BY id FOR UPDATE`;
    const blockers = await busyRooms(tx, deps, removeRooms, p.state);
    if (blockers.length) {
      throw conflict('ROOM_TYPES_IN_USE', `有人用着的房间不能删：${blockers.map((b) => `${b.type}（${b.rooms.join('、')}）`).join('；')}。请先处理这些房间再导入`, { blockers });
    }
    if (rows.some((row) => row.rooms.some((x) => x.state === 'new'))) {
      const codes = rows.flatMap((row) => row.rooms.filter((x) => x.state === 'new').map((x) => x.code));
      const beds = await tx<{ code: string; bedNo: string }[]>`SELECT code, bed_no FROM spaces WHERE store_id = ${currentStoreId()} AND bed_no IN ${tx(codes)} ORDER BY bed_no`;
      if (beds.length) throw conflict('SPACE_CODE_TAKEN', `房号 ${beds.map((b) => `${b.bedNo}（床位 ${b.code} 的床位号）`).join('、')} 已被占用，请换一个`);
    }

    const { counts } = await writeRoomTypeRows(tx, p, rows, actor, { note: `房型台账导入「${f.fileName}」` });
    // 以新表为准：文件里没有的删掉（店主 2026-12-12，迁移 987：停用并记删除，台账、停用列表都不再列）
    for (const c of removeTypes)
      await tx`UPDATE room_categories SET active = false, deleted_at = now(), deleted_by = ${actor.id}, version = version + 1, updated_by = ${actor.id}, updated_at = now() WHERE id = ${c.id}`;
    if (removeRooms.length)
      await tx`UPDATE spaces SET active = false, deleted_at = now(), deleted_by = ${actor.id}, version = version + 1, updated_at = now() WHERE id IN ${tx(removeRooms.map((x) => Number(x.id)))}`;
    // 导入记录只追加：条数都算好以后一次写
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, updated_types, unchanged_types, removed_types,
                                     created_rooms, updated_rooms, removed_rooms, skipped_types, client_key, request_hash, created_by)
      VALUES (${f.mode}, ${f.fileName}, ${p.sha256}, ${rows.length}, ${counts.createdTypes}, ${counts.updatedTypes}, ${counts.unchangedTypes}, ${removeTypes.length},
              ${counts.createdRooms}, ${counts.updatedRooms}, ${removeRooms.length}, ${skipped}, ${f.clientKey}, ${requestHash}, ${actor.id})
      RETURNING id`;
    const importId = Number(imp!.id);
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'space_import', ${requestHash}, ${importId}, ${actor.id})`;
    const summary =
      f.mode === 'replace'
        ? `以新表为准「${f.fileName}」：删掉 ${removeTypes.length} 个房型 / ${removeRooms.length} 间，新建 ${counts.createdTypes} 个房型 / ${counts.createdRooms} 间，更新 ${counts.updatedTypes} 个`
        : `覆盖房型「${f.fileName}」：更新 ${counts.updatedTypes} / 新建 ${counts.createdTypes} / 未变 ${counts.unchangedTypes}（房间新建 ${counts.createdRooms}、更新 ${counts.updatedRooms}）`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'space_import',
      targetType: 'room_type_import',
      targetId: importId,
      detail: {
        summary: `${summary}${skipped.length ? `；没写入：${skipped.join('、')}` : ''}`,
        mode: f.mode,
        fileName: f.fileName,
        sha256: p.sha256,
        removedTypes: removeTypes.map((c) => c.name),
        removedRooms: removeRooms.map((x) => x.code),
        skipped,
        ...counts,
      },
      ip,
    });
    return { id: importId, replayed: false };
  });
  return { import: await getImport(deps.sql, r.id), replayed: r.replayed };
}

/**
 * 写房型与房间（「覆盖房型」那一段；房型台账导入与价目表切换生效共用）。调用方已按 docs/LOCKING.md 第 5 节锁好台账、房型与要改的空间。
 * keepFields（价目表来的）：已有房型只重新启用、照 groupOf 改大类，不改收费参考等五样；已有房间改归哪个房型、重新启用，写了几人房的才改几人房与容量
 */
export async function writeRoomTypeRows(
  tx: Db,
  p: Plan,
  rows: Plan['rows'],
  actor: Actor,
  opts: { note: string; keepFields?: boolean; groupOf?: (row: RoomTypeRow) => string; fieldsOf?: PlanOpts['fieldsOf'] },
) {
  const usageTypes = (await loadUsageRules(tx)).businessTypes;
  const byCode = { get: p.state.roomOf };
  const counts = { createdTypes: 0, updatedTypes: 0, unchangedTypes: 0, createdRooms: 0, updatedRooms: 0 };
  const created: string[] = [];
  const moved: string[] = [];
  let sort = Math.max(0, ...p.state.all.map((c) => c.sortOrder));
  for (const row of rows) {
    const fields = catFields(row);
    let catId: number;
    if (row.category) {
      catId = Number(row.category.id);
      if (opts.keepFields && (row.isNew || row.changes.length)) {
        // 价目表来的：停用着的重新启用、大类照价目表；新版式写了区域、CRM模块的照写（收费参考等别的不改）
        const group = opts.groupOf ? opts.groupOf(row) : row.category.groupName;
        const want = opts.fieldsOf?.(row) ?? {};
        await tx`
          UPDATE room_categories SET active = true, group_name = ${group}, area = ${want.area ?? row.category.area}, crm_module = ${want.crmModule ?? row.category.crmModule},
                 version = version + 1, updated_by = ${actor.id}, updated_at = now()
          WHERE id = ${catId}`;
      } else if (!opts.keepFields && (row.isNew || row.changes.length)) {
        await tx`
          UPDATE room_categories SET fee_ref = ${fields.feeRef}, fee_note = ${fields.feeNote}, area = ${fields.area}, crm_module = ${fields.crmModule},
                 other_note = ${fields.otherNote}, active = true, version = version + 1, updated_by = ${actor.id}, updated_at = now()
          WHERE id = ${catId}`;
      }
    } else {
      sort = Math.min(9999, sort + 10);
      const [c] = await tx<{ id: number }[]>`
        INSERT INTO room_categories (name, source, business_types, sort_order, fee_ref, fee_note, area, crm_module, other_note, group_name, created_by, created_at, updated_by, updated_at)
        VALUES (${row.name}, ${roomKindOf(row.businessType, usageTypes)}, ${[]}::text[], ${sort}, ${fields.feeRef}, ${fields.feeNote}, ${fields.area}, ${fields.crmModule},
                ${fields.otherNote}, ${opts.groupOf?.(row) ?? ''}, ${actor.id}, now(), ${actor.id}, now())
        RETURNING id`;
      catId = Number(c!.id);
    }
    if (row.isNew) counts.createdTypes++;
    else if (row.change === 'updated') counts.updatedTypes++;
    else counts.unchangedTypes++;
    for (const g of row.groups) {
      for (const code of g.rooms) {
        const had = byCode.get(code);
        const planned = row.rooms.find((x) => x.code === code)!;
        if (!had) {
          await tx`
            INSERT INTO spaces (code, floor_id, business_type, capacity, display_name, room_category_id, room_kind, note, created_by)
            VALUES (${code}, ${p.state.floors.get(planned.floor!)!}, ${row.businessType}, ${g.capacity}, ${code}, ${catId}, ${g.label},
                    ${opts.note.slice(0, 200)}, ${actor.id})`;
          counts.createdRooms++;
          created.push(code);
        } else if (planned.changes.length) {
          if (opts.keepFields && !g.label) {
            await tx`UPDATE spaces SET room_category_id = ${catId}, active = true, version = version + 1, updated_at = now() WHERE id = ${had.id}`;
          } else {
            await tx`
              UPDATE spaces SET room_category_id = ${catId}, room_kind = ${g.label}, capacity = ${g.capacity ?? had.capacity}, active = true,
                     version = version + 1, updated_at = now()
              WHERE id = ${had.id}`;
          }
          counts.updatedRooms++;
          moved.push(code);
        }
      }
    }
  }
  return { counts, created, moved };
}

/** 按新模版导出：每个在用的房型一行，房间按几人房分行、连号压成区间；再导入不丢不重 */
export async function roomTypeExport(db: Db): Promise<Buffer> {
  const { categories, rooms, typeOf } = await loadState(db);
  const rows = categories.map((c) => {
    const mine = rooms.filter((r) => r.active && typeOf(r)?.id === c.id);
    const kinds = [...new Set(mine.map((r) => r.roomKind || labelOfCapacity(r.capacity)))];
    const groups = kinds.map((label) => ({ label, rooms: mine.filter((r) => (r.roomKind || labelOfCapacity(r.capacity)) === label).map((r) => r.code) }));
    const areas = [...new Set(mine.map((r) => r.businessType))];
    const area = c.area || areas[0] || c.businessTypes[0] || '';
    return [c.name, `${mine.length}间`, c.feeRef, c.feeNote, area, c.crmModule || DEFAULT_ROOM_TYPE_MODULE, formatRoomNote(groups), c.otherNote];
  });
  return buildXlsx({ name: SHEET_NAME, columns: ROOM_TYPE_COLUMNS.map((header, i) => ({ header, width: WIDTHS[i] })), rows });
}

export function registerRoomTypeRoutes(app: FastifyInstance, deps: Deps) {
  const admin = guardAny('settings.manage', 'catalog.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/admin/spaces/room-types/template', { preHandler: admin }, async (_req, reply) => {
    attachment(reply, '空间台账导入模版.xlsx', XLSX_TYPE);
    return reply.send(roomTypeTemplate());
  });
  app.post('/api/admin/spaces/room-types/preview', { preHandler: admin, bodyLimit }, async (req) => previewRoomTypes(deps, req.body));
  app.get('/api/admin/spaces/room-types/imports', { preHandler: admin }, async () => listRoomTypeImports(deps.sql));
  app.post('/api/admin/spaces/room-types/imports', { preHandler: admin, bodyLimit }, async (req, reply) => {
    const r = await applyRoomTypeImport(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
  app.get('/api/admin/spaces/room-types/export', { preHandler: admin }, async (req, reply) => {
    const file = await roomTypeExport(deps.sql);
    await writeAudit(deps.sql, { staffId: req.actor.id, action: 'export', targetType: 'room_types', ip: req.ip });
    attachment(reply, '空间台账（房型）.xlsx', XLSX_TYPE);
    return reply.send(file);
  });
}

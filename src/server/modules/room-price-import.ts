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
  diffRoomPriceTable,
  exportRoomPriceTable,
  isRoomPriceTableHeader,
  parseRoomPriceTable,
  ROOM_PRICE_TABLE_COLUMNS,
  type RoomPriceTableParse,
  type RoomPriceTableRow,
  type RoomPriceTableSnapshot,
} from '@shared/room-price-table';
import { boardTabOf, defaultGroupHead, DEFAULT_PRICE_MORE, ROOM_PRICE_TABLE_FILE, sourceOfMode, type RoomPriceImportPreview, type RoomSkuPlan, type RoomPriceTableView } from '@shared/room-groups';
import { MAX_BUSINESS_TYPE } from '@shared/spaces';
import type { RoomTypeImportRecord } from '@shared/room-types';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { readSheet } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { buildWorkbook, type WbCell } from '../lib/xlsx';
import { erpOpAbandoned } from './erp-ops';
import { loadRoomPriceTable, recordRoomPriceChange, writePlanCols } from './room-price-table';
import { busySpaceIds } from './room-types';
import { lockLedger } from './spaces';
import { lockCategories } from './table-types';
import { unbindTerminalsOfRoomsTx } from './room-terminal-unbind';

const FileFields = {
  fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
  csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  /** 中文房号确认用的编号（中文名 → 编号，导入的人确认才给，JG14） */
  codes: z.record(z.string().max(40), z.string().max(8)).default({}),
  /** 新建的房放哪一层（这一行没有别的房可以照着放时要选） */
  floorId: z.number().int().positive().nullable().default(null),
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
  const spaceRows = codes.length ? await db<SpaceRow[]>`SELECT id, code, active, floor_id, zone_id, business_type, display_name FROM spaces WHERE code IN ${db(codes)}` : [];
  const entries = new Map<string, { code: string; name: string }>();
  for (const e of await db<{ itemCode: string; name: string }[]>`
    SELECT e.item_code, e.name FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id
    WHERE s.status = 'active' AND e.item_code IS NOT NULL AND e.deleted_at IS NULL AND e.kind IN ('room_type', 'party_room')
    ORDER BY e.id`)
    if (!entries.has(norm(e.name))) entries.set(norm(e.name), { code: e.itemCode, name: e.name });
  return { table, snapshot: { groups: groups.filter((g) => g.name || g.rows.length), inUse }, categoryOf, skuOf, spaces: new Map(spaceRows.map((s) => [s.code, s])), entries };
}

function readTable(f: { csv?: string; xlsxBase64?: string }): { parsed: RoomPriceTableParse; sha256: string } {
  const sheet = readSheet(f, { findHeader: (cells) => isRoomPriceTableHeader(cells), headerScan: 10, anySheet: true });
  if (!isRoomPriceTableHeader(sheet.header)) throw unprocessable('IMPORT_KIND', '认不出是店里的《房间价格表》：表头要有「房间类型」「房间名称」「房号」。请用价格表右上角「导出」的那一份改好再导回来');
  return { parsed: parseRoomPriceTable(sheet.header, sheet.rows, sheet.headerRow), sha256: sheet.sha256 };
}

const confirmedCodes = (codes: Record<string, string>) => Object.fromEntries(Object.entries(codes).map(([k, v]) => [k, v.normalize('NFKC').trim().toUpperCase()]));

/** 算预览（只读）；apply 在锁里用同一个函数重算 */
async function computePreview(deps: Deps, db: Db, f: { fileName: string; csv?: string; xlsxBase64?: string; codes: Record<string, string>; floorId: number | null }) {
  const { parsed, sha256 } = readTable(f);
  const codes = confirmedCodes(f.codes);
  const state = await loadState(deps, db, parsed);
  const d = diffRoomPriceTable(state.snapshot, parsed, codes);
  const blocked = [...d.blocked];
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
  const needFloor = fresh.some((r) => placeOf(r.group, r.name) === null) && f.floorId === null;
  if (needFloor) blocked.push({ code: fresh.map((r) => r.code).join('、'), row: 0, reason: '有新建的房，这一行还没有别的房可以照着放：请选新建的房放在哪一层' });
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
  const preview: Omit<RoomPriceImportPreview, 'digest'> = {
    fileName: f.fileName,
    sha256,
    issues: parsed.issues,
    skipped: parsed.skipped,
    namedRooms: parsed.groups.flatMap((g) => g.rows.flatMap((r) => r.namedRooms.map((n) => ({ row: r.row, name: n.name, suggested: n.suggested })))),
    newGroups: d.newGroups,
    newRows: d.newRows,
    changedCells: d.changedCells,
    newRooms: fresh,
    restoredRooms: restored,
    movedRooms: d.movedRooms,
    renamedRooms: d.renamedRooms,
    disabledRooms: d.disabledRooms,
    disabledRows: d.disabledRows,
    disabledGroups: d.disabledGroups.filter((g) => g !== ''),
    blocked,
    skus,
    needFloor,
    ok: parsed.ok && blocked.length === 0,
  };
  const digest = createHash('sha256')
    .update(JSON.stringify({ ...preview, fileName: undefined, codes, floorId: f.floorId }))
    .digest('hex');
  return { preview: { ...preview, digest }, parsed, codes, state, placeOf };
}

export async function previewRoomPriceImport(deps: Deps, raw: unknown): Promise<RoomPriceImportPreview> {
  const f = parse(PreviewInput, raw);
  return (await computePreview(deps, deps.sql, f)).preview;
}

/** 导入（以表为准） */
export async function applyRoomPriceImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ import: RoomTypeImportRecord; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  if (f.storeId !== undefined && f.storeId !== currentStoreId()) throw conflict('STORE_MISMATCH', '这次导入是在另一家门店提交的：请切回原来的门店再查回或重提');
  const requestHash = hashRequest({ ...f, clientKey: undefined });
  const id = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, f.clientKey);
    const [seenOp] = await tx<{ opType: string; requestHash: string; refId: number }[]>`SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${f.clientKey}`;
    if (seenOp) {
      if (seenOp.opType !== 'space_import' || seenOp.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次导入，请刷新页面后重新选择文件');
      return { id: Number(seenOp.refId), replayed: true };
    }
    await assertNotFenced(tx, f.clientKey, 'space_import', erpOpAbandoned);
    await lockLedger(tx);
    await lockCategories(tx);
    await tx`SELECT id FROM room_groups WHERE store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    await tx`SELECT id FROM room_categories WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
    await tx`SELECT category_id FROM room_category_fee_plans WHERE store_id = ${currentStoreId()} ORDER BY category_id FOR UPDATE`;
    const first = await computePreview(deps, tx, f);
    const spaceIds = [...first.state.spaces.values()].map((s) => Number(s.id)).sort((a, b) => a - b);
    if (spaceIds.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(spaceIds)} ORDER BY id FOR UPDATE`;
    // 锁住以后重算（有没有人在用、房在哪一行都以这时为准）
    const { preview: p, parsed, codes, state, placeOf } = await computePreview(deps, tx, f);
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
    const note = `导入《${f.fileName}》`.slice(0, 200);
    const at = ctx.at ?? new Date();
    const actor = ctx.actor.id;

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
    if (disabledRooms.length) {
      await tx`UPDATE spaces SET active = false, deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_at = ${at} WHERE id IN ${tx(disabledRooms)}`;
      await unbindTerminalsOfRoomsTx(tx, disabledRooms, { actorId: actor, at, ip: ctx.ip, reason: '价格表导入删房间' });
    }
    const goneRows = [...state.categoryOf.values()].filter((cid) => !matchedOld.has(cid));
    if (goneRows.length) {
      await tx`UPDATE room_categories SET active = false, deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_by = ${actor}, updated_at = ${at} WHERE id IN ${tx(goneRows)}`;
      for (const cid of goneRows)
        await recordRoomPriceChange(tx, { groupId: null, categoryId: cid, action: 'delete', fields: ['房间名称'], before: { 房间名称: '' }, after: { 房间名称: null }, note }, ctx);
    }
    const goneGroups = state.table.groups.filter((g) => !parsed.groups.some((x) => x.name === g.name)).map((g) => g.id);
    if (goneGroups.length)
      await tx`UPDATE room_groups SET active = false, deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_by = ${actor}, updated_at = ${at} WHERE id IN ${tx(goneGroups)}`;

    // ③ 行：对上的照表改，新的新建；收法、更多设置写进收费方案
    const allRows = [...state.table.groups.flatMap((g) => g.rows), ...state.table.ungrouped];
    const [maxSort] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS n FROM room_categories WHERE store_id = ${currentStoreId()}`;
    let catSort = maxSort!.n;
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
      const floorId = placeOf(at0.group, at0.r.name) ?? f.floorId!;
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
    for (const rn of p.renamedRooms) await tx`UPDATE spaces SET display_name = ${rn.after || rn.code}, version = version + 1, updated_at = ${at} WHERE code = ${rn.code}`;

    // ⑤ 导入记录（只追加）、操作编号、审计
    const rowsCount = parsed.groups.reduce((n, g) => n + g.rows.length, 0);
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, updated_types, unchanged_types, removed_types,
                                     created_rooms, updated_rooms, removed_rooms, skipped_types, client_key, request_hash, created_by)
      VALUES ('replace', ${f.fileName}, ${p.sha256}, ${rowsCount}, ${p.newRows.length}, ${new Set(p.changedCells.map((c) => key(c.group, c.name))).size},
              ${Math.max(0, rowsCount - p.newRows.length - new Set(p.changedCells.map((c) => key(c.group, c.name))).size)}, ${goneRows.length},
              ${p.newRooms.length + p.restoredRooms.length}, ${p.movedRooms.length + p.renamedRooms.length}, ${p.disabledRooms.length},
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
        summary: `以表为准导入《${f.fileName}》：新建 ${p.newGroups.length} 个房间类型 / ${p.newRows.length} 行 / ${p.newRooms.length} 间，改 ${p.changedCells.length} 格，停用 ${goneRows.length} 行 / ${p.disabledRooms.length} 间`,
        fileName: f.fileName,
        sha256: p.sha256,
        codes,
      },
      ip: ctx.ip,
    });
    return { id: importId, replayed: false };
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
  return buildWorkbook([{ name: '房间价格表', widths: [12, 18, 10, 9, 26, 16, 14, 24, 30, 10, 10, 10], rows, merges, freezeRows: 2, active: true }]);
}

export function registerRoomPriceImportRoutes(app: FastifyInstance, deps: Deps): void {
  // 权限照现在：与房型、《房间与房价》导入同一道门
  const admin = guardAny('settings.manage', 'catalog.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/admin/room-price-table/export', { preHandler: admin }, async (_req, reply) => {
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(ROOM_PRICE_TABLE_FILE)}`);
    return exportRoomPriceTableXlsx(deps);
  });
  app.post('/api/admin/room-price-table/import/preview', { preHandler: admin, bodyLimit }, async (req) => previewRoomPriceImport(deps, req.body));
  app.post('/api/admin/room-price-table/import', { preHandler: admin, bodyLimit }, async (req, reply) => {
    const r = await applyRoomPriceImport(deps, req.body, ctxOf(req));
    reply.code(r.replayed ? 200 : 201);
    return { ...r, table: await loadRoomPriceTable(deps) };
  });
}

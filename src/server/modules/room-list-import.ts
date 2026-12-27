// 后台「房间 → 价格表」《房间列表》导入（店主 2026-12-19）：
//   · 模板下载 GET /api/admin/room-price-table/room-list/template：原来的 7 列《房间列表导入模板.xlsx》；
//   · 预览 POST /api/admin/room-price-table/room-list/preview（只读）：按「房间类型 + 可容纳人数」对到价格表已有的房型行（保留房价设置），
//     识别新建、恢复、换房型、更新（人数/楼层/区域/显示名/英文名/描述）、删除（sync 模式下本次涉及房型里表外多余的房间）、被拦下的（有人在用 / 挂着客房房间）；
//   · 导入 POST /api/admin/room-price-table/room-list/import：带操作编号（idempotency_keys op_type = 'space_import'），
//     锁顺序（docs/LOCKING.md「房间价格表」）：lockOpKey → lockLedger → lockCategories → room_groups → room_categories → spaces FOR UPDATE。
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  isRoomListHeader,
  parseRoomList,
  ROOM_LIST_COLUMNS,
  ROOM_LIST_IMPORT_MODES,
  ROOM_LIST_NOTES,
  ROOM_LIST_SCOPE_META,
  ROOM_LIST_SCOPES,
  matchRoomListTarget,
  type RoomListImportMode,
  type RoomListImportPreview,
  type RoomListRow,
  type RoomListScope,
} from '@shared/room-list-import';
import type { RoomPriceTableView } from '@shared/room-groups';
import { MAX_BUSINESS_TYPE, ROOM_BUSINESS_TYPE, ROOM_UNLINK_HINT } from '@shared/spaces';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { assertNotFenced } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { listTemplate } from '../lib/list-template';
import type { Sheet } from '../lib/sheet-read';
import { prepareImport, readImportFile } from '../spreadsheets/run';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { xlsxReply } from '../lib/xlsx-reply';
import { erpOpAbandoned } from './erp-ops';
import { bedCodeReason, bedCodesTaken, roomNoIn } from './room-codes';
import { loadRoomPriceTable, recordRoomPriceChange } from './room-price-table';
import { busySpaceIds } from './room-types';
import { loadFloorsZones, resolveArea, type FloorRow, type ZoneRow } from './space-import-zones';
import { lockLedger } from './spaces';
import { assertImportStore, priorSpaceImport } from './space-import-op';
import { lockCategories } from './table-types';

const FileFields = {
  fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
  csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  mode: z.enum(ROOM_LIST_IMPORT_MODES).default('sync'),
  scope: z.enum(ROOM_LIST_SCOPES).default('room'),
};

const PreviewInput = z.object(FileFields).refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });

const ApplyInput = z
  .object({
    ...FileFields,
    digest: z.string().regex(/^[0-9a-f]{64}$/, '请先预览再导入'),
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    storeId: z.number().int().positive().optional(),
  })
  .refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });

interface SpaceRow {
  id: number;
  code: string;
  active: boolean;
  deletedAt: Date | null;
  floorId: number;
  zoneId: number | null;
  roomCategoryId: number | null;
  businessType: string;
  capacity: number;
  displayName: string;
  nameEn: string;
  note: string;
}

interface PlannedRow {
  src: RoomListRow;
  targetCategoryId: number | null;
  targetGroupName: string;
  targetRowName: string;
  targetBusinessType: string;
  bedNo: string | null;
  floor: FloorRow;
  zone: ZoneRow | null;
  space: SpaceRow | null;
  homeCategoryId: number | null;
  homeGroupName: string;
  homeRowName: string;
  action: 'create' | 'restore' | 'move' | 'update' | 'unchanged';
  changes: string[];
}

interface PlanState {
  preview: RoomListImportPreview;
  planned: PlannedRow[];
  removed: { spaceId: number; code: string; group: string; rowName: string; categoryId: number | null }[];
  spaces: Map<string, SpaceRow>;
  table: RoomPriceTableView;
}

async function computeRoomListPreview(deps: Deps, db: Db, sheet: Sheet, f: { fileName: string; mode: RoomListImportMode; scope: RoomListScope }): Promise<PlanState> {
  if (!isRoomListHeader(sheet.header)) {
    throw unprocessable('IMPORT_KIND', '认不出是《房间列表》：表头要有「房号」「房间类型」。请下载右上角的《房间列表导入模板》，填好再上传');
  }
  const parsed = parseRoomList(sheet.header, sheet.rows);
  const table = await loadRoomPriceTable(deps, db);
  const { floors, zones } = await loadFloorsZones(db);
  const floorById = new Map(floors.map((x) => [x.id, x]));
  const zoneById = new Map(zones.map((x) => [x.id, x]));

  const rowIndex = new Map<number, { groupName: string; rowName: string; businessType: string; groupId: number | null }>();
  const currentHome = new Map<number, { categoryId: number; groupName: string; rowName: string }>();
  for (const g of table.groups) {
    for (const r of g.rows) {
      rowIndex.set(r.categoryId, { groupName: g.name, rowName: r.name, businessType: g.businessType, groupId: g.id });
      for (const rm of r.rooms) currentHome.set(rm.spaceId, { categoryId: r.categoryId, groupName: g.name, rowName: r.name });
    }
  }
  for (const r of table.ungrouped) {
    rowIndex.set(r.categoryId, { groupName: '还没归组', rowName: r.name, businessType: '', groupId: null });
    for (const rm of r.rooms) currentHome.set(rm.spaceId, { categoryId: r.categoryId, groupName: '还没归组', rowName: r.name });
  }

  const codes = [...new Set(parsed.rows.map((r) => r.code))];
  const spaceRows = codes.length
    ? await db<SpaceRow[]>`
        SELECT id, coalesce(bed_no, code) AS code, active, deleted_at, floor_id, zone_id, room_category_id, business_type, capacity, display_name, name_en, note
        FROM spaces WHERE ${roomNoIn(db, codes)}`
    : [];
  const spaces = new Map(
    spaceRows.map((s) => [
      s.code,
      {
        ...s,
        id: Number(s.id),
        floorId: Number(s.floorId),
        zoneId: s.zoneId === null ? null : Number(s.zoneId),
        roomCategoryId: s.roomCategoryId === null ? null : Number(s.roomCategoryId),
        capacity: Number(s.capacity),
      },
    ]),
  );

  const blocked: RoomListImportPreview['blocked'] = [];
  const notices = [...parsed.notices];
  const planned: PlannedRow[] = [];
  const coveredCategoryIds = new Set<number>();
  const coveredBusinessTypes = new Set<string>();
  const inFileCodes = new Set(parsed.rows.map((r) => r.code));

  for (const src of parsed.rows) {
    const areaRes = resolveArea(src.area, floors, zones);
    if ('error' in areaRes) {
      blocked.push({ code: src.code, row: src.row, reason: areaRes.error });
      continue;
    }
    const space = spaces.get(src.code) ?? null;
    const home = space ? (currentHome.get(space.id) ?? null) : null;
    const matched = matchRoomListTarget(src, table, home?.categoryId ?? space?.roomCategoryId ?? null);

    if (f.scope === 'room' && !matched) {
      blocked.push({ code: src.code, row: src.row, reason: `价格表里没有对上「${src.type} / ${src.capacity}人」的房型行，请先在价格表新建对应房型` });
      continue;
    }

    if (matched) {
      for (const cid of matched.coveredCategoryIds) coveredCategoryIds.add(cid);
      if (f.scope === 'room' && matched.ambiguous && (!space || !space.active || home?.categoryId !== matched.row.categoryId)) {
        notices.push(`第 ${src.row} 行 ${src.code}（${src.type} ${src.capacity}人）有多个同人数房型，暂归到「${matched.row.name}」，导入后如需调整可在价格表改房号`);
      }
    }

    const rawBt = f.scope === 'lobby' ? '休息大厅' : f.scope === 'leisure' ? src.type : matched?.group?.businessType || space?.businessType || matched?.group?.name || src.type;
    const targetBt = [...rawBt].slice(0, MAX_BUSINESS_TYPE).join('');
    if (targetBt) coveredBusinessTypes.add(targetBt);

    const targetCategoryId = matched ? matched.row.categoryId : null;
    const targetGroupName = matched ? (matched.group?.name ?? '还没归组') : f.scope === 'lobby' ? '休息大厅' : targetBt;
    const targetRowName = matched ? matched.row.name : f.scope === 'lobby' ? '休息大厅' : targetBt;
    const bedNo = f.scope === 'lobby' ? src.code : null;

    const changes: string[] = [];
    let action: PlannedRow['action'] = 'unchanged';
    if (!space) {
      action = 'create';
    } else if (!space.active || space.deletedAt !== null) {
      action = 'restore';
    } else {
      if (space.capacity !== src.capacity) changes.push(`人数 ${space.capacity} → ${src.capacity}`);
      if (space.floorId !== areaRes.floor.id) changes.push(`楼层 ${floorById.get(space.floorId)?.name ?? space.floorId} → ${areaRes.floor.name}`);
      if (areaRes.zone && space.zoneId !== areaRes.zone.id) changes.push(`区域 ${space.zoneId ? (zoneById.get(space.zoneId)?.name ?? '') : '未分'} → ${areaRes.zone.name}`);
      if (src.name !== null && src.name !== space.displayName) changes.push(`显示名 ${space.displayName || '（空）'} → ${src.name}`);
      if (src.nameEn !== null && src.nameEn !== space.nameEn) changes.push(`英文名 ${space.nameEn || '（空）'} → ${src.nameEn}`);
      if (src.note !== null && src.note !== space.note) changes.push(`描述已更新`);
      if (f.scope !== 'room' && targetBt && space.businessType !== targetBt) changes.push(`类型 ${space.businessType || '（空）'} → ${targetBt}`);
      if (targetCategoryId !== null && home?.categoryId !== targetCategoryId) action = 'move';
      else if (changes.length > 0) action = 'update';
    }
    planned.push({
      src,
      targetCategoryId,
      targetGroupName,
      targetRowName,
      targetBusinessType: targetBt,
      bedNo,
      floor: areaRes.floor,
      zone: areaRes.zone,
      space,
      homeCategoryId: home?.categoryId ?? null,
      homeGroupName: home?.groupName ?? '未归组',
      homeRowName: home?.rowName ?? '未归组',
      action,
      changes,
    });
  }

  // 新建的房号是某张床位的空间编码：照写会撞上空间编码唯一索引，导入回 500（与价格表导入同一条，room-codes.ts）
  const fresh = planned.filter((p) => p.action === 'create');
  for (const [code, bedNo] of await bedCodesTaken(
    db,
    fresh.map((p) => p.src.code),
  ))
    blocked.push({ code, row: fresh.find((p) => p.src.code === code)!.src.row, reason: bedCodeReason(code, bedNo) });

  // sync 模式：room 按涉及的房型清理；lobby / leisure 按涉及的 business_type 清理表外多余编号
  const removed: PlanState['removed'] = [];
  if (f.mode === 'sync') {
    if (f.scope === 'room' && coveredCategoryIds.size > 0) {
      for (const cid of coveredCategoryIds) {
        const info = rowIndex.get(cid);
        const rowView = table.groups
          .flatMap((g) => g.rows)
          .concat(table.ungrouped)
          .find((r) => r.categoryId === cid);
        if (!rowView || !info) continue;
        for (const rm of rowView.rooms) {
          if (!inFileCodes.has(rm.code)) {
            removed.push({ spaceId: rm.spaceId, code: rm.code, group: info.groupName, rowName: info.rowName, categoryId: cid });
          }
        }
      }
    } else if (f.scope !== 'room' && coveredBusinessTypes.size > 0) {
      const bts = [...coveredBusinessTypes];
      const existingByBt = await db<{ id: number; code: string; businessType: string; roomCategoryId: number | null }[]>`
        SELECT id, coalesce(bed_no, code) AS code, business_type, room_category_id
        FROM spaces
        WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL AND active AND business_type IN ${db(bts)}`;
      for (const ex of existingByBt) {
        if (!inFileCodes.has(ex.code)) {
          removed.push({
            spaceId: Number(ex.id),
            code: ex.code,
            group: ex.businessType,
            rowName: ex.businessType,
            categoryId: ex.roomCategoryId === null ? null : Number(ex.roomCategoryId),
          });
        }
      }
    }
  }

  // 检查占用与客房关联：targetCategoryId 为空时修改 business_type（action='update'）及恢复改业态也必须经过守卫
  const changesBusinessType = (p: PlannedRow) => Boolean(p.space && p.space.active && f.scope !== 'room' && p.targetBusinessType && p.space.businessType !== p.targetBusinessType);
  const checkBusyIds = [
    ...planned.filter((p) => p.space && p.space.active && (p.action === 'move' || p.action === 'restore' || changesBusinessType(p))).map((p) => p.space!.id),
    ...removed.map((r) => r.spaceId),
  ];
  const busy = checkBusyIds.length ? await busySpaceIds(db, deps, checkBusyIds) : new Set<number>();

  const touchedSpaceIds = [...new Set([...planned.filter((p) => p.space).map((p) => p.space!.id), ...removed.map((r) => r.spaceId)])];
  // 停用着、还挂着空间的客房房间一样挡（JG63，与价格表同一条）
  const hotelRooms = touchedSpaceIds.length ? await db<{ spaceId: number; roomNo: string }[]>`SELECT space_id, room_no FROM rooms WHERE space_id IN ${db(touchedSpaceIds)}` : [];
  const hotelBySpace = new Map(hotelRooms.map((r) => [Number(r.spaceId), r.roomNo]));

  for (const p of planned) {
    const btChanged = changesBusinessType(p);
    if (p.space && (p.action === 'move' || btChanged) && busy.has(p.space.id)) {
      blocked.push({ code: p.src.code, row: p.src.row, reason: `${p.src.code} 有人在用，不能从「${p.homeRowName}」换到「${p.targetRowName}」` });
    }
    if (p.space && (p.action === 'move' || p.action === 'restore' || btChanged)) {
      const roomNo = hotelBySpace.get(p.space.id);
      if (roomNo && p.targetBusinessType !== ROOM_BUSINESS_TYPE) {
        blocked.push({ code: p.src.code, row: p.src.row, reason: `${p.src.code} 挂着客房房间「${roomNo}」，不能移出客房类型：${ROOM_UNLINK_HINT}` });
      }
    }
  }
  for (const r of removed) {
    if (busy.has(r.spaceId)) blocked.push({ code: r.code, row: 0, reason: `${r.code} 有人在用，不能去掉` });
    const roomNo = hotelBySpace.get(r.spaceId);
    if (roomNo) blocked.push({ code: r.code, row: 0, reason: `${r.code} 挂着客房房间「${roomNo}」，不能直接去掉：${ROOM_UNLINK_HINT}` });
  }

  const created = planned
    .filter((p) => p.action === 'create')
    .map((p) => ({ code: p.src.code, group: p.targetGroupName, rowName: p.targetRowName, capacity: p.src.capacity, floorName: p.floor.name }));
  const restored = planned
    .filter((p) => p.action === 'restore')
    .map((p) => ({ code: p.src.code, group: p.targetGroupName, rowName: p.targetRowName, capacity: p.src.capacity, floorName: p.floor.name }));
  const moved = planned
    .filter((p) => p.action === 'move')
    .map((p) => ({ code: p.src.code, fromGroup: p.homeGroupName, fromRow: p.homeRowName, toGroup: p.targetGroupName, toRow: p.targetRowName, changes: p.changes }));
  const updated = planned.filter((p) => p.action === 'update').map((p) => ({ code: p.src.code, group: p.targetGroupName, rowName: p.targetRowName, changes: p.changes }));
  const unchangedCount = planned.filter((p) => p.action === 'unchanged').length;
  const removedList = removed.map((r) => ({ code: r.code, group: r.group, rowName: r.rowName }));

  const basePreview: Omit<RoomListImportPreview, 'digest'> = {
    fileName: f.fileName,
    sha256: sheet.sha256,
    mode: f.mode,
    totalRows: parsed.rows.length,
    issues: parsed.issues,
    notices,
    blocked,
    created,
    restored,
    moved,
    updated,
    removed: removedList,
    unchangedCount,
    ok: parsed.issues.length === 0 && blocked.length === 0,
  };
  const digest = createHash('sha256')
    .update(JSON.stringify({ ...basePreview, fileName: undefined }))
    .digest('hex');
  return { preview: { ...basePreview, digest }, planned, removed, spaces, table };
}

export async function previewRoomListImport(deps: Deps, raw: unknown): Promise<RoomListImportPreview> {
  const f = parse(PreviewInput, raw);
  return (await computeRoomListPreview(deps, deps.sql, await readImportFile(f, 'room-list'), f)).preview;
}

export async function applyRoomListImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ replayed: boolean; table: RoomPriceTableView; summary: string }> {
  const f = parse(ApplyInput, raw);
  assertImportStore(f.storeId);
  const requestHash = hashRequest({ ...f, clientKey: undefined });
  const prepared = await prepareImport(readImportFile(f, 'room-list'));
  const write = await withTx(deps.sql, async (tx) => {
    if ((await priorSpaceImport(tx, f.clientKey, [requestHash])) !== null) return { replayed: true, summary: '这份《房间列表》之前已经导入过了' };
    await assertNotFenced(tx, f.clientKey, 'space_import', erpOpAbandoned);
    await lockLedger(tx);
    await lockCategories(tx);
    await tx`SELECT id FROM room_groups WHERE store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    await tx`SELECT id FROM room_categories WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
    const sheet = prepared();
    const first = await computeRoomListPreview(deps, tx, sheet, f);
    const lockIds = [...new Set([...first.spaces.values()].map((s) => s.id).concat(first.removed.map((r) => r.spaceId)))].sort((a, b) => a - b);
    if (lockIds.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(lockIds)} ORDER BY id FOR UPDATE`;

    const { preview: p, planned, removed } = await computeRoomListPreview(deps, tx, sheet, f);
    if (!p.ok) {
      throw unprocessable(
        'IMPORT_INVALID',
        `有 ${p.issues.length + p.blocked.length} 处要先处理好才能导入：${[...p.issues.map((i) => `第 ${i.row} 行 ${i.message}`), ...p.blocked.map((b) => b.reason)].slice(0, 3).join('；')}`,
        { issues: p.issues, blocked: p.blocked },
      );
    }
    if (p.digest !== f.digest) throw conflict('IMPORT_CHANGED', '预览以后价格表或房间变了，这次没有导入；请重新预览再确认');

    const at = ctx.at ?? new Date();
    const actor = ctx.actor.id;
    const note = `导入《${f.fileName}》（房间列表${f.mode === 'sync' ? '同步对齐' : '只新增与更新'}）`.slice(0, 200);

    for (const item of planned) {
      const s = item.src;
      if (item.action === 'create') {
        await tx`
          INSERT INTO spaces (code, bed_no, floor_id, zone_id, business_type, capacity, display_name, name_en, note, room_category_id, sellable, verify_status, verified_by, verified_at, created_by)
          VALUES (${s.code}, ${item.bedNo}, ${item.floor.id}, ${item.zone?.id ?? null}, ${item.targetBusinessType}, ${s.capacity}, ${s.name ?? s.code}, ${s.nameEn ?? ''}, ${s.note ?? ''},
                  ${item.targetCategoryId}, true, 'confirmed', ${actor}, ${at}, ${actor})`;
      } else if (item.action === 'restore') {
        await tx`
          UPDATE spaces SET active = true, deleted_at = NULL, deleted_by = NULL, floor_id = ${item.floor.id},
                 zone_id = ${item.zone?.id ?? tx`zone_id`}, business_type = ${item.targetBusinessType || tx`business_type`},
                 bed_no = ${item.bedNo ?? tx`bed_no`},
                 capacity = ${s.capacity}, display_name = ${s.name ?? tx`display_name`}, name_en = ${s.nameEn ?? tx`name_en`}, note = ${s.note ?? tx`note`},
                 room_category_id = ${item.targetCategoryId ?? tx`room_category_id`}, version = version + 1, updated_at = ${at}
          WHERE id = ${item.space!.id}`;
      } else if (item.action === 'move' || item.action === 'update') {
        await tx`
          UPDATE spaces SET floor_id = ${item.floor.id},
                 zone_id = ${item.zone?.id ?? tx`zone_id`},
                 business_type = ${(item.action === 'move' || f.scope !== 'room') && item.targetBusinessType ? item.targetBusinessType : tx`business_type`},
                 bed_no = ${item.bedNo ?? tx`bed_no`},
                 capacity = ${s.capacity},
                 display_name = ${s.name ?? tx`display_name`},
                 name_en = ${s.nameEn ?? tx`name_en`},
                 note = ${s.note ?? tx`note`},
                 room_category_id = ${item.targetCategoryId ?? tx`room_category_id`},
                 version = version + 1, updated_at = ${at}
          WHERE id = ${item.space!.id}`;
      }
      if (item.action === 'move' && item.targetCategoryId !== null) {
        await recordRoomPriceChange(
          tx,
          {
            groupId: null,
            categoryId: item.targetCategoryId,
            action: 'import',
            fields: ['房号'],
            before: { 房号: `${item.homeRowName}（原归属）` },
            after: { 房号: `${s.code} → ${item.targetRowName}${item.changes.length ? `（${item.changes.join('、')}）` : ''}` },
            note,
          },
          ctx,
        );
      }
    }

    if (removed.length) {
      const removedIds = removed.map((r) => r.spaceId);
      await tx`UPDATE spaces SET active = false, deleted_at = ${at}, deleted_by = ${actor}, version = version + 1, updated_at = ${at} WHERE id IN ${tx(removedIds)}`;
      for (const r of removed) {
        if (r.categoryId === null) continue;
        await recordRoomPriceChange(
          tx,
          {
            groupId: null,
            categoryId: r.categoryId,
            action: 'delete',
            fields: ['房号'],
            before: { 房号: r.code },
            after: { 房号: null },
            note,
          },
          ctx,
        );
      }
    }

    const summary = `新建 ${p.created.length}、恢复 ${p.restored.length}、换房型 ${p.moved.length}、更新 ${p.updated.length}、去掉 ${p.removed.length}`;
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, updated_types, unchanged_types, removed_types,
                                     created_rooms, updated_rooms, removed_rooms, skipped_types, client_key, request_hash, created_by)
      VALUES (${f.mode === 'sync' ? 'replace' : 'overlay'}, ${f.fileName}, ${p.sha256}, ${new Set(planned.map((x) => x.targetCategoryId)).size}, 0, 0, 0, 0,
              ${p.created.length + p.restored.length}, ${p.moved.length + p.updated.length}, ${p.removed.length}, ${[]}, ${f.clientKey}, ${requestHash}, ${actor})
      RETURNING id`;
    const importId = Number(imp!.id);
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'space_import', ${requestHash}, ${importId}, ${actor})`;
    await writeAudit(tx, {
      staffId: actor,
      action: 'room_price_table',
      targetType: 'room_type_import',
      targetId: importId,
      detail: { summary: `导入《房间列表》${f.fileName}：${summary}`, fileName: f.fileName, sha256: p.sha256, mode: f.mode },
      ip: ctx.ip,
    });
    return { replayed: false, summary };
  });
  return { ...write, table: await loadRoomPriceTable(deps) };
}

const TemplateQuery = z.object({ kind: z.enum(ROOM_LIST_SCOPES).optional() });

export function registerRoomListImportRoutes(app: FastifyInstance, deps: Deps): void {
  const admin = guardAny('settings.manage', 'catalog.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/admin/room-price-table/room-list/template', { preHandler: admin }, async (req, reply) => {
    const scope: RoomListScope = parse(TemplateQuery, req.query ?? {}).kind ?? 'room';
    return xlsxReply(reply, ROOM_LIST_SCOPE_META[scope].fileName, await listTemplate(ROOM_LIST_COLUMNS, ROOM_LIST_NOTES, 165));
  });
  app.post('/api/admin/room-price-table/room-list/preview', { preHandler: admin, bodyLimit }, async (req) => previewRoomListImport(deps, req.body));
  app.post('/api/admin/room-price-table/room-list/import', { preHandler: admin, bodyLimit }, async (req, reply) => {
    const r = await applyRoomListImport(deps, req.body, ctxOf(req));
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
}

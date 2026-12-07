// 空间台账的新导入模版「房型台账」（店主 2026-12-07《CRM空间台账模版替换与导入需求说明》，docs/SPACES.md 第 13 节）。
// 第一批：模版下载、解析与预览（新 / 旧房型、每间房的状态、逐行问题）、按新模版导出。只读，不写库。
// 解析在 @shared/room-types（页面与服务端共用）；这里读文件、与系统里已有的房型和房间比对。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_ROOM_TYPE_MODULE,
  ROOM_TYPE_COLUMNS,
  floorDigitOf,
  formatRoomNote,
  labelOfCapacity,
  normalizeRoomTypeHeader,
  parseRoomTypeSheet,
  type RoomTypePreview,
  type RoomTypePreviewRow,
} from '@shared/room-types';
import type { Db } from '../db';
import type { Deps } from '../lib/context';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { attachment } from '../lib/csv';
import { buildXlsx } from '../lib/xlsx';
import { readSheet } from '../lib/sheet-read';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET_NAME = '房间价格';
const WIDTHS = [12, 8, 16, 22, 10, 12, 36, 20];

export const RoomTypeFileInput = z
  .object({
    fileName: z.string().trim().min(1, '缺少文件名').max(200, '文件名太长'),
    csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  })
  .refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });

/** 表头：第一行有「房型」「房间备注」的（模版的标题行之类在前面也认）；Excel 不只看第一张 */
export const readRoomTypeSheet = (f: { csv?: string; xlsxBase64?: string }) =>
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
  businessTypes: string[];
  sortOrder: number;
}
interface Room {
  code: string;
  businessType: string;
  capacity: number | null;
  active: boolean;
  floorCode: string;
}

async function loadState(db: Db) {
  const categories = await db<Category[]>`
    SELECT id, name, business_types, sort_order FROM room_categories WHERE store_id = ${currentStoreId()} AND active ORDER BY sort_order, id`;
  const rooms = await db<Room[]>`
    SELECT s.code, s.business_type, s.capacity, s.active, f.code AS floor_code
    FROM spaces s JOIN floors f ON f.id = s.floor_id WHERE s.store_id = ${currentStoreId()} ORDER BY s.code`;
  const floors = await db<{ code: string }[]>`SELECT code FROM floors WHERE store_id = ${currentStoreId()} AND active`;
  /** 现在一间房按业态归哪个房型（与房态中心同一口径：第一个管这个业态的在用房型） */
  const typeOf = (businessType: string) => categories.find((c) => c.businessTypes.includes(businessType)) ?? null;
  return { categories, rooms, floors: new Set(floors.map((f) => f.code)), typeOf };
}

export async function previewRoomTypes(db: Db, body: unknown): Promise<RoomTypePreview> {
  const f = parse(RoomTypeFileInput, body);
  const sheet = readRoomTypeSheet(f);
  const parsed = parseRoomTypeSheet(sheet.header, sheet.rows);
  const { categories, rooms, floors, typeOf } = await loadState(db);
  const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
  const byCode = new Map(rooms.map((r) => [r.code, r]));
  const rows: RoomTypePreviewRow[] = parsed.rows.map((row) => {
    const cat = byName.get(row.name.toLowerCase()) ?? null;
    return {
      ...row,
      isNew: !cat,
      categoryId: cat?.id ?? null,
      rooms: row.groups.flatMap((g) =>
        g.rooms.map((code) => {
          const had = byCode.get(code);
          const current = had?.active ? typeOf(had.businessType) : null;
          const digit = floorDigitOf(code);
          const guess = digit !== null && floors.has(`L${digit}`) ? `L${digit}` : null;
          return {
            code,
            label: g.label,
            capacity: g.capacity,
            state: !had ? ('new' as const) : !had.active ? ('inactive' as const) : current && cat && current.id === cat.id ? ('same' as const) : ('moved' as const),
            currentType: current?.name ?? null,
            floor: had ? had.floorCode : guess,
          };
        }),
      ),
    };
  });
  const all = rows.flatMap((r) => r.rooms);
  const activeRooms = rooms.filter((r) => r.active && typeOf(r.businessType));
  return {
    fileName: f.fileName,
    fileSha256: sheet.sha256,
    rows,
    issues: parsed.issues,
    summary: {
      types: rows.length,
      newTypes: rows.filter((r) => r.isNew).length,
      existingTypes: rows.filter((r) => !r.isNew).length,
      rooms: all.length,
      newRooms: all.filter((r) => r.state === 'new').length,
      movedRooms: all.filter((r) => r.state === 'moved').length,
    },
    current: { types: categories.length, rooms: activeRooms.length },
  };
}

/** 按新模版导出：每个在用的房型一行，房间按几人房分行、连号压成区间；再导入不丢不重 */
export async function roomTypeExport(db: Db): Promise<Buffer> {
  const { categories, rooms, typeOf } = await loadState(db);
  const rows = categories.map((c) => {
    const mine = rooms.filter((r) => r.active && typeOf(r.businessType)?.id === c.id);
    const labels = [...new Set(mine.map((r) => r.capacity ?? 0))].sort((a, b) => a - b);
    const groups = labels.map((cap) => ({ label: labelOfCapacity(cap || null), rooms: mine.filter((r) => (r.capacity ?? 0) === cap).map((r) => r.code) }));
    const areas = [...new Set(mine.map((r) => r.businessType))];
    return [c.name, `${mine.length}间`, '', '', areas[0] ?? c.businessTypes[0] ?? '', DEFAULT_ROOM_TYPE_MODULE, formatRoomNote(groups), areas.length > 1 ? `业态：${areas.join('、')}` : ''];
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
  app.post('/api/admin/spaces/room-types/preview', { preHandler: admin, bodyLimit }, async (req) => previewRoomTypes(deps.sql, req.body));
  app.get('/api/admin/spaces/room-types/export', { preHandler: admin }, async (req, reply) => {
    const file = await roomTypeExport(deps.sql);
    await writeAudit(deps.sql, { staffId: req.actor.id, action: 'export', targetType: 'room_types', ip: req.ip });
    attachment(reply, '空间台账（房型）.xlsx', XLSX_TYPE);
    return reply.send(file);
  });
}

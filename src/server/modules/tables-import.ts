// 桌台批量导入（店主 2026-12-11，规则见 @shared/tables-import 开头）：后台「餐饮 → 桌台」新建桌台旁边的「批量导入」。
// 下载模板（门店给的《桌台列表导入表格》，照原样）→ 选 Excel 或 CSV → 预览（什么都不写）→ 导入（整份一起写，有一行不对都不写）。
//
// 加锁（docs/LOCKING.md 第 1 节「桌台」）：与「新建桌台」同一个顺序——门店的「分区」咨询锁（lockZones，先拿）→ 在锁里重新核对一遍
// （与预览时一样算，桌台、房型、分区都在锁里读）→ 补进分区列表（ensureZone，同一把锁）→ 一句插入新桌台。房型只读、不加锁（同「新建桌台」）。
// 同一家店同时导两份、或导入时别人新建了同名的桌，桌号的唯一索引兜底，报「已有桌台」请重新预览。
// 没有另记操作编号：已经有、而且四样都一样的桌算「已有，不变」，没收到结果的那一次原样再导一次，建过的不会再建。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_DINING_ZONES, MAX_TABLE_AREA, MAX_TABLE_NAME } from '@shared/dining';
import {
  MAX_TABLE_IMPORT_ROWS,
  TABLE_IMPORT_ALIASES,
  TABLE_IMPORT_COLUMNS,
  TABLE_IMPORT_DEFAULT_SEATS,
  TABLE_IMPORT_PLAIN_TYPES,
  TABLE_IMPORT_TEMPLATE_FILE,
  type TableImportColumn,
  type TableImportIssue,
  type TableImportPreview,
  type TableImportResult,
  type TableImportRow,
} from '@shared/tables-import';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { attachment } from '../lib/csv';
import { conflict, unprocessable } from '../lib/errors';
import { readSheet } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { buildWorkbook } from '../lib/xlsx';
import { ensureZone, lockZones } from './dining-zones';
import { tablesAdmin } from './tables';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const FileInput = z
  .object({
    fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
    csv: z.string().max(1_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  })
  .refine((f) => (f.csv === undefined) !== (f.xlsxBase64 === undefined), '请选择一个 Excel 或 CSV 文件');
type FileInput = z.infer<typeof FileInput>;

/**
 * 下载模板：门店给的《桌台列表导入表格》照原样——一张表、第一行四列表头（深红底白字、居中），下面空着一行一张桌。
 * 不加说明行、下拉（门店的表没有）；怎么填写在导入窗口里。
 */
export function tableImportTemplate(): Buffer {
  return buildWorkbook([
    {
      name: '桌台列表',
      widths: [15.5, 13, 13, 13],
      rows: [{ cells: TABLE_IMPORT_COLUMNS.map((v) => ({ v, style: 'banner' as const })), height: 22 }],
      freezeRows: 1,
      active: true,
    },
  ]);
}

/** 表头比对：去掉空格、星号（有的表在必填列上标 *），不分大小写 */
const headKey = (s: string) => s.replace(/[\s*＊]/g, '').toLowerCase();
const aliasKeys = (c: TableImportColumn) => TABLE_IMPORT_ALIASES[c].map(headKey);
const isHeaderRow = (cells: string[]) => cells.some((c) => aliasKeys('桌台号').includes(headKey(c)));
/** 名字比对：与桌号唯一索引一样，去首尾空格、不分大小写 */
const nameKey = (s: string) => s.trim().toLowerCase();

/** 标准用餐人数：空着按默认；「6」「6人」「6 位」「6.0」都认 */
function seatsOf(raw: string): number | null {
  const t = raw.replace(/\s*(人|位|座)$/, '').trim();
  if (t === '') return TABLE_IMPORT_DEFAULT_SEATS;
  if (!/^\d+(\.0+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : null;
}

/** 按这家店此刻的桌台、房型、分区把文件算一遍（预览与导入同一套；导入时在分区锁里算） */
export async function planTableImport(db: Db | Tx, f: FileInput): Promise<TableImportPreview> {
  const sheet = readSheet(f, { findHeader: isHeaderRow, anySheet: true });
  const col = {} as Record<TableImportColumn, number>;
  const missing: string[] = [];
  for (const c of TABLE_IMPORT_COLUMNS) {
    const at = sheet.header.findIndex((h) => aliasKeys(c).includes(headKey(h)));
    if (at < 0) missing.push(c);
    col[c] = at;
  }
  if (missing.length) throw unprocessable('IMPORT_COLUMNS', `表头少了：${missing.join('、')}。请用「下载模板」的表（${TABLE_IMPORT_COLUMNS.join('、')}），第一行是表头`, { missing });
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '表里没有桌台：表头下面一行起，一行写一张桌');
  if (sheet.rows.length > MAX_TABLE_IMPORT_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多导入 ${MAX_TABLE_IMPORT_ROWS} 张桌，这份有 ${sheet.rows.length} 行，请分成几份`);

  const store = currentStoreId();
  const tables = await db<{ id: number; name: string; area: string; seats: number; active: boolean; roomTypeId: number | null }[]>`
    SELECT id, name, area, seats, active, room_type_id FROM dining_tables WHERE store_id = ${store}`;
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
  for (const r of sheet.rows) {
    const cell = (c: TableImportColumn) => (r.cells[col[c]] ?? '').trim();
    const problems: string[] = [];
    const name = cell('桌台号');
    const typeText = cell('桌台类型');
    const area = cell('消费分区');
    const seatsText = cell('标准用餐人数');

    if (!name) problems.push('桌台号没填');
    else if (name.length > MAX_TABLE_NAME) problems.push(`桌台号「${name}」超过 ${MAX_TABLE_NAME} 个字`);
    const dupRow = name ? seen.get(nameKey(name)) : undefined;
    if (dupRow !== undefined) problems.push(`桌台号「${name}」和第 ${dupRow} 行重了`);
    else if (name) seen.set(nameKey(name), r.row);

    // 桌台类型：先按房型名找（房型叫「大厅」也按房型），再看是不是「散台」这类；别的不猜
    let roomType: { id: number; name: string } | null = null;
    if (typeText) {
      const rt = typeByName.get(nameKey(typeText));
      if (rt && !rt.active) problems.push(`桌台类型「${typeText}」这个包房房型已停用：先在上面「包房房型」里启用，或换一个`);
      else if (rt) roomType = { id: rt.id, name: rt.name };
      else if (!plain.has(typeText))
        problems.push(
          `桌台类型「${typeText}」不认识：包房写「包房房型」里的房型名${
            roomTypes.some((x) => x.active)
              ? `（现有：${roomTypes
                  .filter((x) => x.active)
                  .map((x) => x.name)
                  .join('、')}）`
              : '（还没有，先在上面「包房房型」里建）'
          }，不是包房写「散台」或空着`,
        );
    }

    if (area.length > MAX_TABLE_AREA) problems.push(`消费分区「${area}」超过 ${MAX_TABLE_AREA} 个字`);
    const zone = area ? zoneByName.get(area) : undefined;
    if (zone && !zone.active) problems.push(`消费分区「${area}」已停用：先在「餐饮设置 → 分区」里启用，或换一个分区`);
    const newZone = !!area && !zone && area.length <= MAX_TABLE_AREA;

    const seats = seatsOf(seatsText);
    if (seats === null) problems.push(`标准用餐人数「${seatsText}」不对：写 1–99 的整数，空着按 ${TABLE_IMPORT_DEFAULT_SEATS} 位`);

    // 已经有这张桌：四样都一样的算「已有，不变」（同一份表再导一次不重复建），不一样的请在列表里改
    const have = name && dupRow === undefined ? tableByName.get(nameKey(name)) : undefined;
    let action: TableImportRow['action'] = 'create';
    if (have && problems.length === 0) {
      const diff = [
        have.area !== area && `分区是「${have.area || '不分区'}」`,
        have.seats !== seats && `座位是 ${have.seats}`,
        (have.roomTypeId ?? null) !== (roomType?.id ?? null) && `${have.roomTypeId ? `包房房型是「${roomTypes.find((x) => x.id === have.roomTypeId)?.name ?? '别的房型'}」` : '不是包房'}`,
      ].filter(Boolean);
      if (diff.length) problems.push(`已有桌台「${have.name}」，${diff.join('、')}：要改请在桌台列表里点「编辑」，或从表里删掉这一行`);
      else if (!have.active) problems.push(`已有桌台「${have.name}」，已停用：要用请在桌台列表里点「编辑」启用，或从表里删掉这一行`);
      else action = 'unchanged';
    }

    if (problems.length) {
      issues.push(...problems.map((message) => ({ row: r.row, message })));
      continue;
    }
    if (newZone && !newZones.includes(area)) {
      if (zones.length + newZones.length >= MAX_DINING_ZONES) {
        issues.push({ row: r.row, message: `一家店最多 ${MAX_DINING_ZONES} 个分区，消费分区「${area}」加不进去了：请从已有的分区里选` });
        continue;
      }
      newZones.push(area);
    }
    rows.push({ row: r.row, name, area, seats: seats!, roomTypeId: roomType?.id ?? null, roomTypeName: roomType?.name ?? null, action, newZone });
  }
  return {
    fileName: f.fileName,
    rowCount: sheet.rows.length,
    createCount: rows.filter((x) => x.action === 'create').length,
    unchangedCount: rows.filter((x) => x.action === 'unchanged').length,
    newZones,
    rows,
    issues,
  };
}

export async function previewTableImport(deps: Deps, raw: unknown): Promise<TableImportPreview> {
  return planTableImport(deps.sql, parse(FileInput, raw));
}

export async function applyTableImport(deps: Deps, raw: unknown, ctx: OpContext): Promise<TableImportResult> {
  const f = parse(FileInput, raw);
  const out = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 分区锁先拿（与新建桌台、分区增改同一把），在锁里重新算一遍：预览以后别人改过的照这一刻的算
    await lockZones(tx);
    const plan = await planTableImport(tx, f);
    if (plan.issues.length) {
      const head = plan.issues
        .slice(0, 3)
        .map((i) => `第 ${i.row} 行：${i.message}`)
        .join('；');
      throw unprocessable('IMPORT_INVALID', `有 ${plan.issues.length} 处要先改好，整份没有导入。${head}${plan.issues.length > 3 ? '……请重新预览看全部' : ''}`, { issues: plan.issues });
    }
    for (const area of plan.newZones) await ensureZone(tx, area, ctx.actor.id);
    const creates = plan.rows.filter((r) => r.action === 'create');
    if (creates.length) {
      const values = creates.map((r) => ({
        name: r.name,
        area: r.area,
        seats: r.seats,
        sort_order: 0,
        active: true,
        created_by: ctx.actor.id,
        min_spend: 0,
        service_fee_bp: null,
        room_type_id: r.roomTypeId,
      }));
      let ids: { id: number }[];
      try {
        ids = await tx<{ id: number }[]>`
          INSERT INTO dining_tables ${tx(values, 'name', 'area', 'seats', 'sort_order', 'active', 'created_by', 'min_spend', 'service_fee_bp', 'room_type_id')} RETURNING id`;
      } catch (e) {
        // 预览以后、锁外有人新建了同名的桌（新建桌台不一定拿分区锁）：唯一索引挡住，整份不写
        if ((e as { code?: string }).code === '23505') throw conflict('TABLE_NAME_TAKEN', '表里有桌号刚被别人建了，整份没有导入：请重新预览');
        throw e;
      }
      const names = creates.map((r) => r.name);
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'dining_tables_imported',
        targetType: 'dining_table',
        targetId: ids[0]!.id,
        detail: {
          summary: `批量导入桌台 ${creates.length} 张（${f.fileName}）：${names.slice(0, 20).join('、')}${names.length > 20 ? '……' : ''}`,
          fileName: f.fileName,
          names,
          ids: ids.map((x) => Number(x.id)),
          unchanged: plan.unchangedCount,
          newZones: plan.newZones,
        },
        ip: ctx.ip,
      });
    }
    return { created: creates.length, unchanged: plan.unchangedCount, newZones: plan.newZones };
  });
  return { ...out, admin: await tablesAdmin(deps.sql) };
}

export function registerTableImportRoutes(app: FastifyInstance, deps: Deps) {
  // 与「新建桌台」同一权限（管理价目）
  const manage = guard('catalog.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/admin/dining/tables/import/template', { preHandler: manage }, async (_req, reply) => {
    attachment(reply, TABLE_IMPORT_TEMPLATE_FILE, XLSX_TYPE);
    return reply.send(tableImportTemplate());
  });
  app.post('/api/admin/dining/tables/import/preview', { preHandler: manage, bodyLimit }, async (req) => previewTableImport(deps, req.body));
  app.post('/api/admin/dining/tables/import', { preHandler: manage, bodyLimit }, async (req) => applyTableImport(deps, req.body, ctxOf(req)));
}

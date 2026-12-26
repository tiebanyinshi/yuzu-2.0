// 空间台账「导入」（「房间 → 导入导出」）一个入口按表头认表（店主 2026-12-13 TZ3–TZ16；2026-12-15 FJ25，docs/ROOM_BILLING_1215.md 第 10 节；读法在 @shared/space-import）：
//   · 预览 POST /api/admin/spaces/import/preview：《房间与房价》（room-price-sheet.ts）或《台位与价格》（space-device-import.ts），各回各的预览（只读）；
//   · 《房间与房价》写入 POST /api/admin/spaces/room-types/imports（room-types.ts 的 applyRoomTypeImport：
//     操作编号 → 台账咨询锁 → 房型咨询锁 → 要改的空间 id 升序 FOR UPDATE），客房那一类的行提交以后照 2e 对上客房房型、建客房房间；
//   · 《台位与价格》写入走 space-device-import.ts；
//   · 不再收的旧模版（FJ25）：《娱乐设备》（4a）、《房间列表》与八列的房型台账（4b）认出来的写明改导哪一张（IMPORT_KIND_RETIRED）。
//     两条写入都先按操作编号查回，改版以前发出、结果待确认的旧请求原样重提照旧回原来的结果，查不到的才拒绝；模版下载一起去掉；
//   · 《桌台列表》店主 2026-12-13（第三次，TZ16）起不在这里导：「餐饮 → 桌台」的「批量导入」本来就有（tables-import.ts，
//     模板、预览、两种写入方式都在那里），认出来的拒绝（IMPORT_KIND_TABLES），告诉导入的人去那里导。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  isTableListHeader,
  retiredImportOf,
  spaceImportKindOf,
  type HotelImportResult,
  type RetiredImport,
  type SpaceImportKind,
  type SpaceImportPreview,
  type SpaceImportResult,
} from '@shared/space-import';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Actor, Deps } from '../lib/context';
import { AppError, unprocessable } from '../lib/errors';
import { readSheet, type Sheet } from '../lib/sheet-read';
import { parse } from '../lib/validate';
import { productWrite } from './product-library-hook';
import { applyRoomTypeImport, previewOfPlan, type Plan } from './room-types';
import { previewTablePrices, registerDeviceImportRoutes } from './space-device-import';
import { placeImportedHotelRooms, planRoomPrices } from './room-price-sheet';

const FileInput = z
  .object({
    fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
    csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  })
  .refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });
type FileInput = z.infer<typeof FileInput>;

/** 读文件，按表头认出是哪一张（前 10 行里找表头：旧模版第一行是填写须知）。
 * 不再收的旧模版（FJ25）与《桌台列表》（TZ16）也找得到表头：拒绝，写明改导哪一张、或去「餐饮 → 桌台」的「批量导入」 */
export function readSpaceSheet(f: { csv?: string; xlsxBase64?: string }): { sheet: Sheet; kind: SpaceImportKind } {
  const sheet = readSheet(f, {
    findHeader: (cells) => spaceImportKindOf(cells) !== null || retiredImportOf(cells) !== null || isTableListHeader(cells),
    headerScan: 10,
    anySheet: true,
  });
  const retired = retiredImportOf(sheet.header);
  if (retired) throw retiredImportError(retired);
  if (spaceImportKindOf(sheet.header) === null && isTableListHeader(sheet.header))
    throw unprocessable('IMPORT_KIND_TABLES', '这是《桌台列表》：桌台在「餐饮 → 桌台」点「批量导入」导（下载模板、预览、两种写入方式都在那里），空间台账只导房间与台位');
  const kind = spaceImportKindOf(sheet.header);
  if (!kind) throw unprocessable('IMPORT_KIND', '认不出是哪一张表：请用「导出《房间与房价》」「导出《台位与价格》」那一份，照现在的改好再导回来');
  return { sheet, kind };
}

/** 不再收的旧模版（店主 2026-12-15 FJ25）：写明改导哪一张、怎么拿到它；《房间列表》已恢复到价格表 */
export function retiredImportError(r: RetiredImport): AppError {
  if (r.name === '房间列表') {
    return unprocessable('IMPORT_KIND_RETIRED', `《房间列表》已整合到「CRM 设置 → 空间台账 → 导入」：请到那里下载 7 列模板并上传（${r.how}）`, {
      retired: r.name,
      use: r.use,
    });
  }
  return unprocessable('IMPORT_KIND_RETIRED', `《${r.name}》不再收（店主 2026-12-15 定）：请改用《${r.use}》——在「房间 → 导入导出」点「导出《${r.use}》」，照现在的改好再导回来（${r.how}）`, {
    retired: r.name,
    use: r.use,
  });
}

/** 写入时的计划：只有《房间与房价》（在操作编号查回以后才调用，不再收的旧模版、《桌台列表》在 readSpaceSheet 就拒绝了） */
async function planRoomSheet(db: Db, f: { csv?: string; xlsxBase64?: string }): Promise<Plan> {
  const { sheet, kind } = readSpaceSheet(f);
  if (kind === 'prices') return planRoomPrices(db, sheet);
  throw unprocessable('IMPORT_KIND', '这是《台位与价格》，不是房间：请重新选择文件、预览以后再导入');
}

export async function previewSpaceImport(deps: Deps, raw: unknown, actor: Actor): Promise<SpaceImportPreview> {
  const f = parse(FileInput, raw);
  const { sheet, kind } = readSpaceSheet(f);
  if (kind === 'tablePrices') return { kind, ...(await previewTablePrices(deps.sql, sheet, f.fileName, actor)) };
  const p = await planRoomPrices(deps.sql, sheet);
  return { kind, rooms: await previewOfPlan(deps, p, f.fileName), notices: p.notices };
}

/** 《房间与房价》导入；客房那一类的行提交以后对上客房房型、建客房房间（没做成不影响已经写好的房间，写明原因） */
export async function applySpaceImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<SpaceImportResult> {
  const r = await applyRoomTypeImport(deps, raw, actor, ip, planRoomSheet);
  let hotel: HotelImportResult | null = null;
  // 《房间与房价》客房这一类的行：照 2e 对上客房房型、建客房房间（placeImportedHotelRooms 自己写明做不成的）
  if (!r.replayed && r.place?.length) {
    try {
      hotel = await placeImportedHotelRooms(deps, { actor, ip }, r.place);
    } catch (e) {
      const why = e instanceof AppError ? e.message : '服务器出错';
      hotel = { created: [], updated: [], removed: [], blocked: [`客房房间没对上（${why}）：房间已经导好了，在房型详情里点「全部对上」「建客房房间」`] };
    }
  }
  return { import: r.import, replayed: r.replayed, hotel };
}

export function registerSpaceImportRoutes(app: FastifyInstance, deps: Deps) {
  const admin = guardAny('settings.manage', 'catalog.manage');
  const bodyLimit = 4 * 1024 * 1024;
  // 模版下载（GET /api/admin/spaces/import/template、/api/admin/spaces/room-types/template）第 4 批起去掉（FJ25）：导出《房间与房价》《台位与价格》改了再导
  app.post('/api/admin/spaces/import/preview', { preHandler: admin, bodyLimit }, async (req) => previewSpaceImport(deps, req.body, req.actor));
  app.post('/api/admin/spaces/room-types/imports', { preHandler: admin, bodyLimit, ...productWrite(deps, '导入《房间与房价》') }, async (req, reply) => {
    const r = await applySpaceImport(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
  registerDeviceImportRoutes(app, deps);
}

// 设备按表格导入（店主 2026-12-16，规则见 @shared/device-sheet 开头，docs/HARDWARE.md 第 4.1 节）：后台「设备 → 导入」
// 选门店的《电子设备统计表》→ 预览（什么都不写；每个部门登记到哪个区域可以改）→ 导入（整份一个事务，有问题的不写）。
//
// 操作编号（「结果待确认」，业务类型沿用 device_create：这次导入就是一次登记好几台设备，权限、查回、作废都与「登记设备」一样）：
//   · 编号记在这次登记的第一台设备上（devices.client_key，唯一约束兜底），请求摘要与这次的编号清单记在审计里；
//   · 原样重提回第一次的结果，同一编号换了内容（或用在单台登记上）拒绝；作废过的编号拒绝（OP_ABANDONED）；
//   · 查回（fences.ts 的 deviceOpRef）按 devices.client_key 找得到，作废接口也就认得这笔已经写了。
// 加锁（docs/LOCKING.md 第 5 节「设备」）：操作编号的咨询锁 → 设备导入的咨询锁（与按采购清单导入同一把，导入之间串行）→
// 在锁里读这家店的设备、照预览的同一套重算一遍，与页面带来的摘要对不上拒绝（IMPORT_CHANGED）→ 插入新设备。
// 有补登时可一并补齐旧版缺失的登记资料。只锁明细里的旧记录，争用或版本变化就整份拒绝。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEVICE_AREA_NAMES, isDeviceSheetHeader, MAX_DEVICE_SHEET_ROWS, planDeviceSheet, type DeviceSheetPreview, type DeviceSheetResult, type ExistingDevice } from '@shared/device-sheet';
import { isPrinterConfigHeader } from '@shared/printer-config';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { readSheets } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { erpOpAbandoned } from './erp-ops';

const FileFields = {
  // 旧客户端未传时保留接入设备模式及原请求摘要。
  allDevices: z.boolean().optional(),
  fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
  csv: z.string().max(1_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  /** 部门 → 区域（导入的人在预览里选的；没选的按部门名猜） */
  areas: z.record(z.string().max(40), z.enum(DEVICE_AREA_NAMES as [string, ...string[]], '区域只能从列表里选')).default({}),
};
const oneFile = (f: { csv?: string; xlsxBase64?: string }) => (f.csv === undefined) !== (f.xlsxBase64 === undefined);
const PreviewInput = z.object(FileFields).refine(oneFile, '请选择一个 Excel 或 CSV 文件');
const ApplyInput = z
  .object({
    ...FileFields,
    planHash: z.string('请先预览').regex(/^[0-9a-f]{64}$/, '请先预览'),
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    /** 提交时的门店：切了店再重提的拒绝（STORE_MISMATCH），不写进另一家店 */
    storeId: z.number().int().positive().optional(),
  })
  .refine(oneFile, '请选择一个 Excel 或 CSV 文件');
type PreviewInput = z.infer<typeof PreviewInput>;

/** 审计里记的这次导入（原样重提时从这里回第一次的结果） */
interface ImportDetail {
  clientKey?: string;
  requestHash?: string;
  codes?: string[];
}

/** 按这家店此刻的设备把文件算一遍（预览与导入同一套；导入时在导入锁里算） */
export async function planDeviceSheetImport(db: Db | Tx, f: PreviewInput): Promise<DeviceSheetPreview> {
  const sheets = readSheets(f, { findHeader: isDeviceSheetHeader });
  // 《出单机配置表》也有「设备名称」「型号」两列，不拦的话会当成统计表每行登记一台，IP、MAC、档口全丢（#874）
  if (sheets.some((s) => isPrinterConfigHeader(s.header))) {
    throw unprocessable('IMPORT_WRONG_SHEET', '这是《出单机配置表》：请在「设备 → 导入」的「出单机配置表」里导入。在这里导只会登记设备，不填 IP、不绑档口');
  }
  if (!sheets.some((s) => isDeviceSheetHeader(s.header))) {
    throw unprocessable('IMPORT_COLUMNS', '没找到表头：要有「设备名称」，还要有「台数」或「型号」（门店的《电子设备统计表》：序号、设备名称、设备类别、品牌、型号、台数……）');
  }
  const total = sheets.reduce((n, s) => n + s.rows.length, 0);
  if (total > MAX_DEVICE_SHEET_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多读 ${MAX_DEVICE_SHEET_ROWS} 行，这份有 ${total} 行，请分成几份`);
  const existing = await db<ExistingDevice[]>`SELECT code, name, kind, model, area, enabled, options, note, version FROM devices WHERE store_id = ${currentStoreId()} ORDER BY id`;
  const plan = planDeviceSheet({ fileName: f.fileName, sheets: sheets.map((s) => ({ name: s.name, header: s.header, rows: s.rows })), existing, areas: f.areas, allDevices: f.allDevices });
  // 摘要：要登记的每一台（编号、名称、设置……）、跳过与已登记的、部门的区域与问题；页面带着它来导入
  const planHash = hashRequest({ departments: plan.departments, rows: plan.rows, issues: plan.issues });
  return { fileName: f.fileName, ...plan, planHash };
}

export async function previewDeviceSheet(deps: Deps, raw: unknown): Promise<DeviceSheetPreview> {
  return planDeviceSheetImport(deps.sql, parse(PreviewInput, raw));
}

export async function applyDeviceSheet(deps: Deps, raw: unknown, ctx: OpContext): Promise<DeviceSheetResult> {
  const f = parse(ApplyInput, raw);
  if (f.storeId !== undefined && f.storeId !== currentStoreId()) {
    throw conflict('STORE_MISMATCH', '这次导入是在另一家门店提交的：请切回原来的门店再查回或重提');
  }
  const requestHash = hashRequest({ ...f, clientKey: undefined });
  try {
    return await deps.sql.begin(async (tx): Promise<DeviceSheetResult> => {
      await setTxTimeouts(tx);
      // 操作编号最先：同一编号原样重提回第一次的结果；作废过的拒绝
      await lockOpKey(tx, f.clientKey);
      const [seen] = await tx<{ id: number }[]>`SELECT id FROM devices WHERE client_key = ${f.clientKey}`;
      if (seen) {
        const [a] = await tx<{ id: number; detail: ImportDetail }[]>`
          SELECT id, detail FROM audit_logs
          WHERE action = 'devices_sheet_imported' AND target_type = 'device' AND target_id = ${seen.id} ORDER BY id LIMIT 1`;
        if (!a || a.detail.clientKey !== f.clientKey || a.detail.requestHash !== requestHash) {
          throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次登记，请刷新页面后重新选择文件');
        }
        return { replayed: true, id: Number(seen.id), created: a.detail.codes ?? [], importId: Number(a.id) };
      }
      await assertNotFenced(tx, f.clientKey, 'device_create', erpOpAbandoned);
      // 与按采购清单导入同一把锁：两份导入不会同时算编号
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('yuzu.devices.import', 0))`;
      const plan = await planDeviceSheetImport(tx, f);
      if (plan.issues.length) {
        const head = plan.issues
          .slice(0, 3)
          .map((i) => (i.row ? `${i.sheet ? `${i.sheet} ` : ''}第 ${i.row} 行：${i.message}` : i.message))
          .join('；');
        throw unprocessable('IMPORT_INVALID', `有 ${plan.issues.length} 处要先改好，整份没有导入。${head}${plan.issues.length > 3 ? '……请重新预览看全部' : ''}`, { issues: plan.issues });
      }
      if (plan.planHash !== f.planHash) throw conflict('IMPORT_CHANGED', '预览以后设备登记有变化（或换了文件、改了区域），请重新预览再导入');
      const devices = plan.rows.flatMap((r) => r.create);
      if (devices.length === 0) throw unprocessable('IMPORT_NOTHING', '没有要登记的，所选范围已全部登记');

      const backfill = plan.rows.flatMap((r) => r.backfill ?? []);
      if (backfill.length) {
        // 批量锁不等待终端上报或人工编辑。少一行就整笔回滚，不会只补到一部分。
        const changed = await tx`
          WITH source AS (
            SELECT * FROM jsonb_to_recordset(${tx.json(backfill as never)}::jsonb) AS s(code text, version int, registry jsonb)
          ), matched AS (
            SELECT d.id, s.registry FROM devices d JOIN source s ON d.code = s.code AND d.version = s.version
            WHERE d.store_id = ${currentStoreId()} AND NOT (d.options ? 'registry') AND NOT (d.options ? 'archived')
            ORDER BY d.id FOR UPDATE OF d SKIP LOCKED
          )
          UPDATE devices d SET options = jsonb_set(d.options, '{registry}', m.registry), version = d.version + 1, updated_at = now()
          FROM matched m WHERE m.id = d.id AND d.store_id = ${currentStoreId()} RETURNING d.id`;
        if (changed.length !== backfill.length) throw conflict('IMPORT_CHANGED', '旧设备正在使用或已修改，请重新预览后再补登');
      }

      const values = devices.map((d, i) => ({
        code: d.code,
        name: d.name,
        kind: d.kind,
        brand: d.brand,
        model: d.model,
        area: d.area,
        connection: d.connection,
        options: tx.json(d.options as never),
        enabled: !d.options.registry?.pending,
        catalog_key: d.catalogKey,
        note: d.note,
        // 编号记在第一台上（查回、作废按它认）
        client_key: i === 0 ? f.clientKey : null,
        created_by: ctx.actor.id,
      }));
      const inserted = await tx<{ id: number; clientKey: string | null }[]>`
        INSERT INTO devices ${tx(values, 'code', 'name', 'kind', 'brand', 'model', 'area', 'connection', 'options', 'enabled', 'catalog_key', 'note', 'client_key', 'created_by')}
        RETURNING id, client_key`;
      // 审计挂在带操作编号的那一台上（查回按 client_key 找到它，再找这条审计）
      const firstId = Number(inserted.find((r) => r.clientKey === f.clientKey)!.id);
      const codes = devices.map((d) => d.code);
      const list = codes.length > 30 ? `${codes.slice(0, 30).join('、')}……` : codes.join('、');
      const auditId = await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'devices_sheet_imported',
        targetType: 'device',
        targetId: firstId,
        detail: {
          summary: `按表格登记设备（${f.fileName}）：${codes.length} 台（${list}）${plan.registeredCount ? `；已登记 ${plan.registeredCount} 台没重复登记` : ''}${plan.skippedUnits ? `；跳过 ${plan.skippedUnits} 台` : ''}`,
          fileName: f.fileName,
          clientKey: f.clientKey,
          requestHash,
          codes,
          areas: Object.fromEntries(plan.departments.map((d) => [d.name, d.area])),
          allDevices: !!f.allDevices,
          backfilledCodes: backfill.map((d) => d.code),
          registered: plan.registeredCount,
          skippedUnits: plan.skippedUnits,
        },
        ip: ctx.ip,
      });
      return { replayed: false, id: firstId, created: codes, importId: auditId };
    });
  } catch (error) {
    // 单台登记不拿导入锁：预览以后有人登记了同一个编号，唯一索引挡住，整份不写
    if (isUniqueViolation(error, 'devices_code_key')) throw conflict('IMPORT_CHANGED', '有设备编号刚被别人登记了，整份没有导入：请重新预览');
    throw error;
  }
}

export function registerDeviceSheetRoutes(app: FastifyInstance, deps: Deps) {
  // 与「登记设备」同一权限（维护设备）
  const manage = guard('device.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.post('/api/devices/sheet-import/preview', { preHandler: manage, bodyLimit }, async (req) => previewDeviceSheet(deps, req.body));
  app.post('/api/devices/sheet-import', { preHandler: manage, bodyLimit }, async (req) => applyDeviceSheet(deps, req.body, ctxOf(req)));
}

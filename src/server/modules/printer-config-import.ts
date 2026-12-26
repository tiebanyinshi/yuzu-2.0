// 出单机配置表（店主 2026-12-19，#874、#977，规则见 @shared/printer-config 开头，docs/HARDWARE.md 第 4.2 节）：后台「设备 → 导入」
// 下载模板 → 填好选回来预览（什么都不写）→ 写入（整份一个事务，有一处不对整份不写）：新登记、更新小票打印机，顺手绑出品档口。
//
// 操作编号（「结果待确认」，业务类型 device_config，迁移 1094）：配置表常常只更新、一台都不新登记，没有设备可挂编号，记在 idempotency_keys，
// ref_id 是这次导入的审计记录；原样重提从审计里回第一次的结果，换了内容拒绝，作废过的拒绝。
// 加锁（docs/LOCKING.md 第 5 节「设备」）：操作编号 → 与另外两种设备导入同一把导入锁 → 算一遍、对摘要 → 档口（id 升序）→ 本店这几个档口的打印机配置 →
// 要改、要绑的已有设备（id 升序）→ 锁住以后再算一遍、对摘要 → 写。算两遍是因为在后台改设备、改档口都不拿导入锁，锁住行以后读到的才算数。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isDeviceSheetHeader } from '@shared/device-sheet';
import { DEVICE_AREAS, type Device } from '@shared/devices';
import { can } from '@shared/permissions';
import {
  isPrinterConfigHeader,
  MAX_PRINTER_CONFIG_ROWS,
  planPrinterConfig,
  PRINTER_CONFIG_COLUMNS,
  PRINTER_CONFIG_SAMPLE,
  PRINTER_CONFIG_SHEET,
  PRINTER_CONFIG_TEMPLATE_FILE,
  type ConfigStation,
  type PrinterConfigKey,
  type PrinterConfigPreview,
  type PrinterConfigResult,
} from '@shared/printer-config';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { attachment } from '../lib/csv';
import { conflict, unprocessable } from '../lib/errors';
import { assertNotFenced, deviceOpRef, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { readSheets } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { buildWorkbook, colName, type WbCell, type WbSheet } from '../lib/xlsx';
import { listDevices, saveDeviceChange } from './devices';
import { setStationPrinter } from './dining';
import { erpOpAbandoned } from './erp-ops';
import { lockStationForParent } from './kitchen-pass';
import { assertStationPrinter } from './kitchen-print';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// ───────────────────────── 模板 ─────────────────────────

/** 唯一一条示例（店主 2026-12-19：只留 1 条，不预填门店的档口）：名称里带「示例」，忘了删也不导入 */
const SAMPLE: Record<PrinterConfigKey, string | number | null> = {
  station: '热菜档口',
  code: 'PRN-HC-01',
  name: `后厨1号出单机（${PRINTER_CONFIG_SAMPLE}）`,
  brand: '爱普生',
  model: 'TM-T83III',
  area: '后厨',
  mac: 'AA-BB-CC-DD-EE-01',
  ip: '192.168.1.50',
  port: 9100,
  paper: 80,
  parent: null,
  note: '示例行，填写时可覆盖或删除',
};

const NOTES = [
  '一、一行一台网口小票打印机。橙色列必填，灰色列选填。',
  '二、当前 IP 空着的行不导入。每台要固定 IP。',
  '三、设备编号：设备登记表里已有的填它的编号，按编号更新；空着先按 MAC 认，认不出就新登记，系统编号。',
  '四、已登记的设备，空着的格子保持原来的值；要清掉某一项到「设备登记表」里改。',
  '五、MAC 写 AA-BB-CC-DD-EE-01 这样，在打印机自检页上；要带「-」或「:」，纯数字会被 Excel 去掉开头的 0。',
  '六、端口空着按 9100；纸宽只有 80 和 58，新登记空着按 80。',
  '七、区域从下拉里选，新登记空着按后厨。',
  '八、档口名称写「餐饮 → 餐饮设置 → 出品档口」里的名字，几个档口共用一台用「、」隔开；没有的先去建好。一个档口只能配一台。',
  '九、上级档口只分一层，空着不改；档口的上下级全公司一套，改了两家店都变。',
  '十、标签机、接在电脑上的 USB 打印机不要填在这里，到设备页逐台登记。',
  `十一、设备名称带「${PRINTER_CONFIG_SAMPLE}」的行不导入。`,
  '十二、导入后到「设备」页逐台点「测试打印」。',
];

export function printerConfigTemplate(): Buffer {
  const lists: Partial<Record<PrinterConfigKey, { list: string[]; error: string }>> = {
    area: { list: DEVICE_AREAS.map((a) => a.name), error: '请从下拉里选区域' },
    paper: { list: ['80', '58'], error: '纸宽只有 80 和 58' },
  };
  const sheet: WbSheet = {
    name: PRINTER_CONFIG_SHEET,
    widths: PRINTER_CONFIG_COLUMNS.map((c) => c.width),
    rows: [
      { cells: PRINTER_CONFIG_COLUMNS.map((c): WbCell => ({ v: c.header, style: c.required ? 'required' : 'optional' })), height: 24 },
      { cells: PRINTER_CONFIG_COLUMNS.map((c): WbCell => ({ v: SAMPLE[c.key], style: 'body' })) },
    ],
    freezeRows: 1,
    active: true,
    validations: PRINTER_CONFIG_COLUMNS.map((c, i) => ({
      sqref: `${colName(i)}2:${colName(i)}${MAX_PRINTER_CONFIG_ROWS + 1}`,
      ...lists[c.key],
      promptTitle: c.header,
      prompt: c.tip,
    })),
  };
  const notes: WbSheet = {
    name: '填写说明',
    widths: [110],
    rows: [{ cells: [{ v: `${PRINTER_CONFIG_SHEET} · 填写说明`, style: 'title' }], height: 30 }, ...NOTES.map((v) => ({ cells: [{ v, style: 'body' as const }], height: 34 }))],
  };
  return buildWorkbook([sheet, notes]);
}

// ───────────────────────── 预览与写入 ─────────────────────────

const FileFields = {
  fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
  csv: z.string().max(1_000_000, '文件太大，请分批导入').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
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
type ImportDetail = Partial<Pick<PrinterConfigResult, 'created' | 'updated' | 'bound'>>;

/** 按这家店此刻的设备与档口把文件算一遍（预览与写入同一套）；devices 是算的时候读到的那一份 */
async function planConfig(db: Db | Tx, f: PreviewInput, actor: Actor): Promise<{ plan: PrinterConfigPreview; devices: Map<number, Device> }> {
  const sheets = readSheets(f, { findHeader: isPrinterConfigHeader }).filter((s) => isPrinterConfigHeader(s.header));
  if (sheets.length === 0) {
    if (readSheets(f, { findHeader: isDeviceSheetHeader }).some((s) => isDeviceSheetHeader(s.header))) throw unprocessable('IMPORT_WRONG_SHEET', '这是《电子设备统计表》：请在「按表格导入」里导入');
    throw unprocessable('IMPORT_COLUMNS', '没找到表头：要有「当前IP」，还要有「设备编号」「设备名称」「档口名称」之一，请照模板填');
  }
  const total = sheets.reduce((n, s) => n + s.rows.length, 0);
  if (total > MAX_PRINTER_CONFIG_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多读 ${MAX_PRINTER_CONFIG_ROWS} 行，这份有 ${total} 行，请分成几份`);
  const devices = await listDevices(db);
  const stations = await db<ConfigStation[]>`
    SELECT s.id, s.name, s.active, s.parent_id, sp.device_id AS printer_device_id, d.code AS printer_code
    FROM kitchen_stations s
    LEFT JOIN kitchen_station_printers sp ON sp.station_id = s.id AND sp.store_id = ${currentStoreId()}
    LEFT JOIN devices d ON d.id = sp.device_id
    ORDER BY s.id`;
  const plan = planPrinterConfig({
    sheets: sheets.map((s) => ({ name: s.name, header: s.header, rows: s.rows })),
    devices,
    stations,
    // 与「餐饮设置 → 出品档口」同一组权限：只给了「维护设备」的人不能借导入改档口
    canBind: can(actor, 'catalog.manage') || can(actor, 'dining.settings'),
  });
  const planHash = hashRequest({ rows: plan.rows, issues: plan.issues });
  return { plan: { fileName: f.fileName, ...plan, planHash }, devices: new Map(devices.map((d) => [d.id, d])) };
}

async function previewPrinterConfig(deps: Deps, raw: unknown, actor: Actor): Promise<PrinterConfigPreview> {
  return (await planConfig(deps.sql, parse(PreviewInput, raw), actor)).plan;
}

const changedSince = () => conflict('IMPORT_CHANGED', '预览以后设备或出品档口有变化（或换了文件），整份没有导入：请重新预览');

async function applyPrinterConfig(deps: Deps, raw: unknown, ctx: OpContext): Promise<PrinterConfigResult> {
  const f = parse(ApplyInput, raw);
  const store = currentStoreId();
  if (f.storeId !== undefined && f.storeId !== store) throw conflict('STORE_MISMATCH', '这次导入是在另一家门店提交的：请切回原来的门店再查回或重提');
  const requestHash = hashRequest({ ...f, clientKey: undefined });
  try {
    return await deps.sql.begin(async (tx): Promise<PrinterConfigResult> => {
      await setTxTimeouts(tx);
      // 操作编号最先：同一编号原样重提回第一次的结果；换了内容、用在别的操作上、作废过的拒绝
      await lockOpKey(tx, f.clientKey);
      const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${f.clientKey}`;
      if (seen) {
        if (seen.opType !== 'device_config' || seen.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次导入，请刷新页面后重新选择文件');
        const [a] = await tx<{ detail: ImportDetail }[]>`SELECT detail FROM audit_logs WHERE id = ${seen.refId}`;
        return { id: Number(seen.refId), replayed: true, created: a?.detail.created ?? [], updated: a?.detail.updated ?? [], bound: a?.detail.bound ?? 0 };
      }
      if ((await deviceOpRef(tx, f.clientKey, 'device_create')) !== null) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于登记设备，请刷新页面后重新选择文件');
      await assertNotFenced(tx, f.clientKey, 'device_config', erpOpAbandoned);
      // 与按采购清单、按表格导入同一把锁：几份导入不会同时算编号
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('yuzu.devices.import', 0))`;

      const { plan: first } = await planConfig(tx, f, ctx.actor);
      if (first.issues.length) {
        const head = first.issues
          .slice(0, 3)
          .map((i) => `${i.sheet ? `${i.sheet} ` : ''}第 ${i.row} 行：${i.message}`)
          .join('；');
        throw unprocessable('IMPORT_INVALID', `有 ${first.issues.length} 处要先改好，整份没有导入。${head}${first.issues.length > 3 ? '……请重新预览看全部' : ''}`, { issues: first.issues });
      }
      if (first.planHash !== f.planHash) throw changedSince();
      if (first.createCount + first.updateCount === 0) throw unprocessable('IMPORT_NOTHING', '没有要改的：表里的设备与档口都已经是这样了');

      // 按固定顺序锁住要动的行，锁住以后再算一遍；第一遍的摘要已经等于预览，锁的行不会漏
      const ids = (list: (number | null | undefined)[]) => [...new Set(list.filter((x): x is number => typeof x === 'number'))].sort((a, b) => a - b);
      const stationIds = ids(first.rows.flatMap((r) => r.stations.flatMap((s) => [s.id, s.parent?.id])));
      if (stationIds.length) {
        await tx`SELECT id FROM kitchen_stations WHERE id IN ${tx(stationIds)} ORDER BY id FOR NO KEY UPDATE`;
        await tx`SELECT station_id FROM kitchen_station_printers WHERE store_id = ${store} AND station_id IN ${tx(stationIds)} ORDER BY station_id FOR UPDATE`;
      }
      const deviceIds = ids(first.rows.filter((r) => r.next || r.stations.some((s) => s.bind)).map((r) => r.deviceId));
      if (deviceIds.length) await tx`SELECT id FROM devices WHERE store_id = ${store} AND id IN ${tx(deviceIds)} ORDER BY id FOR UPDATE`;
      const { plan, devices } = await planConfig(tx, f, ctx.actor);
      if (plan.planHash !== f.planHash) throw changedSince();

      // 改已登记的：与后台逐台修改同一段写库（换了连接或纸宽的，排着没发的任务记失败）
      const idOf = new Map<string, number>();
      for (const r of plan.rows) {
        if (r.deviceId === null) continue;
        idOf.set(r.code, r.deviceId);
        if (!r.next) continue;
        const { host, port, options, catalogKey: _c, ...fields } = r.next;
        await saveDeviceChange(
          tx,
          devices.get(r.deviceId)!,
          { ...fields, connection: 'network' },
          { host, port, bridgeKey: null, hostDeviceId: null, options },
          { ...fields, connection: 'network', host, port, options, fileName: f.fileName, changes: r.changes },
          ctx,
        );
      }
      const creates = plan.rows.flatMap((r) => (r.action === 'create' && r.next ? [{ code: r.code, next: r.next }] : []));
      if (creates.length) {
        const values = creates.map(({ code, next }) => ({
          code,
          name: next.name,
          kind: 'printer',
          brand: next.brand,
          model: next.model,
          area: next.area,
          connection: 'network',
          host: next.host,
          port: next.port,
          options: tx.json(next.options as never),
          catalog_key: next.catalogKey,
          note: next.note,
          created_by: ctx.actor.id,
        }));
        const inserted = await tx<{ id: number; code: string }[]>`
          INSERT INTO devices ${tx(values, 'code', 'name', 'kind', 'brand', 'model', 'area', 'connection', 'host', 'port', 'options', 'catalog_key', 'note', 'created_by')}
          RETURNING id, code`;
        for (const d of inserted) idOf.set(d.code, Number(d.id));
      }

      // 设备都写好了再绑档口：刚登记的那台也能绑（锁在上面按顺序拿过了，这两处是用餐饮设置的同一份规则再核对一遍）
      for (const r of plan.rows) {
        for (const s of r.stations) {
          if (s.parent) {
            await lockStationForParent(tx, s.id, s.parent.id);
            await tx`UPDATE kitchen_stations SET parent_id = ${s.parent.id}, updated_at = now() WHERE id = ${s.id}`;
          }
          if (s.bind) {
            const deviceId = idOf.get(r.code)!;
            await assertStationPrinter(tx, deviceId);
            await setStationPrinter(tx, s.id, deviceId, ctx.actor.id);
          }
          const printerText = s.bind ? `，本店出单打印机 ${s.bind.from ?? '不出纸单'} → ${r.code}` : '';
          const parentText = s.parent ? `，上级档口 ${s.parent.from ?? '没有'} → ${s.parent.name}` : '';
          await writeAudit(tx, {
            staffId: ctx.actor.id,
            action: 'kitchen_station_saved',
            targetType: 'kitchen_station',
            targetId: s.id,
            detail: { summary: `按出单机配置表改出品档口「${s.name}」${printerText}${parentText}`.slice(0, 200) },
            ip: ctx.ip,
          });
        }
      }

      const created = creates.map((c) => c.code);
      const updated = plan.rows.filter((r) => r.action === 'update').map((r) => r.code);
      const list = (codes: string[]) => (codes.length > 30 ? `${codes.slice(0, 30).join('、')}……` : codes.join('、'));
      const parts = [
        created.length ? `新登记 ${created.length} 台（${list(created)}）` : '',
        updated.length ? `更新 ${updated.length} 台（${list(updated)}）` : '',
        plan.bindCount ? `绑出品档口 ${plan.bindCount} 个` : '',
      ].filter(Boolean);
      // 审计沿用「设备按表格导入」这一类，detail.sheet 写明是哪种表
      const auditId = await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'devices_sheet_imported',
        targetType: 'device',
        targetId: idOf.get(created[0] ?? updated[0]!),
        detail: {
          summary: `按${PRINTER_CONFIG_SHEET}导入（${f.fileName}）：${parts.join('；')}`,
          sheet: PRINTER_CONFIG_SHEET,
          fileName: f.fileName,
          clientKey: f.clientKey,
          created,
          updated,
          bound: plan.bindCount,
        },
        ip: ctx.ip,
      });
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'device_config', ${requestHash}, ${auditId}, ${ctx.actor.id})`;
      return { id: auditId, replayed: false, created, updated, bound: plan.bindCount };
    });
  } catch (error) {
    // 单台登记不拿导入锁：算好编号以后有人登记了同一个，唯一索引挡住，整份不写
    if (isUniqueViolation(error, 'devices_code_key')) throw changedSince();
    throw error;
  }
}

export function registerPrinterConfigRoutes(app: FastifyInstance, deps: Deps) {
  // 与「登记设备」同一权限（维护设备）；改出品档口另外核对餐饮设置的权限（planConfig 的 canBind）
  const manage = guard('device.manage');
  const bodyLimit = 4 * 1024 * 1024;
  app.get('/api/devices/config-import/template', { preHandler: manage }, async (_req, reply) => {
    attachment(reply, PRINTER_CONFIG_TEMPLATE_FILE, XLSX_TYPE);
    return reply.send(printerConfigTemplate());
  });
  app.post('/api/devices/config-import/preview', { preHandler: manage, bodyLimit }, async (req) => previewPrinterConfig(deps, req.body, req.actor));
  app.post('/api/devices/config-import', { preHandler: manage, bodyLimit }, async (req) => applyPrinterConfig(deps, req.body, ctxOf(req)));
}

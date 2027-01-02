// 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节；2027-01-01 扩展按档口分机出纸）：
// · 先登记、后派发（照厨房单 kitchen-print.ts）：下单的同一个事务里，若打印方式不是「本机打印」、这一单有水吧/果吧商品：
//   单独绑了杯贴标签机的档口（cup_label_station_printers）各登记一行（station_id = 档口 id）；未单独绑定的档口若门店选了默认杯贴标签机
//   （cup_label_settings.device_id）则合并登记一行（station_id IS NULL）。下单事务不碰打印机的锁；各台标签机独立队列，互不阻塞。
// · 同一单跨多档口（如 1 奶茶 + 1 咖啡）时，两边各自只打本档口杯贴，但杯号按整单总杯数连编（1/2、2/2），方便送房核对。
// · 下单 30 分钟内没能交给标签机的（标签机停用了、没配好）不再自动交：杯贴是给刚做的饮品贴的，在吧台页列成「没打出来」，人决定补打还是不用打。
// · 吧台页右栏（cupLabelStatus，跟着吧台页 5 秒取一次）：展示默认与各档口标签机状态、没打出来的杯贴（带档口名）；每张两个键「补打」「不用打了」。
// · 补打优先打到该档口现在选的那台（未单配则落回默认机，再落回上一次那台）；排着、等恢复的那一次先取消，正在发的不让补（锁住打印任务以后看）。
// · 打印方式是「本机打印」的不登记、不派发（同厨房单 ZB11）；补录纸质单、收银台补单（一建就是已上菜）不出杯贴（同厨房单、取餐号）。
// 锁的顺序（docs/LOCKING.md 第 5 节「杯贴」）：（补打、不用打了先锁操作编号的咨询锁）→ 杯贴一行（FOR UPDATE）→ 标签机（FOR SHARE，几台按 id 升序）→ 原来的打印任务（FOR UPDATE，
// 与发送线程「打印机 FOR SHARE → 任务」同序）→ 插入打印任务与打印记录。存设置：操作编号（咨询锁）→ 这家店的设置一行（没有先插入，再 FOR UPDATE）→ 删了重插本店档口映射。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CUP_LABEL_ALERT_MS,
  CUP_LABEL_FRESH_MS,
  CUP_LABEL_STUCK_MS,
  CUP_LABEL_UNSENT_MS,
  cupLabelTicketRef,
  type CupLabelAlert,
  type CupLabelConfig,
  type CupLabelPrinter,
  type CupLabelPrintReason,
  type CupLabelState,
  type CupLabelStationPrinterStatus,
  type CupLabelStatus,
} from '@shared/cup-label-print';
import { isDiningOutlet, stationOutletByName } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { DEVICE_ERROR_LABELS, NETWORK_CONNECTIONS, PRINT_PAYLOAD_MAX_BYTES, type DeviceErrorCode } from '@shared/devices';
import { KITCHEN_TICKET_STATE_LABELS } from '@shared/kitchen-print';
import { guardAny } from '../auth/guard';
import type { Db, Sql, Tx } from '../db';
import { buildCupLabels, cupLabelOptionsOf } from '../devices/cup-labels';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { auditOp } from '../lib/op-audit';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { cupLabelsOf, waterDrinkRows } from './cup-label-data';
import { enqueueJob } from './devices';
import {
  assertSlipPrinter,
  CUP_LABEL,
  dispatchSlips,
  insertSlipPrint,
  latestSlipPrint,
  settleLatestJob,
  shareSlipPrinters,
  slipPrinterOptions,
  slipPrinterProblem,
  type DispatchOptions,
  type PrintLog,
  type SlipJob,
  type SlipPrinter,
} from './kitchen-ticket-jobs';
import { loadSettings } from './settings';

// ───────────────────────── 后台：这家店的杯贴标签机 ─────────────────────────

/** 后台「餐饮 → 餐饮设置 → 水吧杯贴」可以选的：当前门店的标签打印机（网口、打印服务器接的） */
export const labelPrinterOptions = (db: Db) => slipPrinterOptions(db, CUP_LABEL);

/** 这家店选的默认杯贴标签机与按档口杯贴标签机 */
export async function cupLabelConfig(db: Db): Promise<CupLabelConfig> {
  const store = currentStoreId();
  const [[row], stationPrinters] = await Promise.all([
    db<{ deviceId: number | null; version: number; updatedAt: Date; updatedBy: string }[]>`
      SELECT s.device_id, s.version, s.updated_at, st.display_name AS updated_by
      FROM cup_label_settings s JOIN staff st ON st.id = s.updated_by WHERE s.store_id = ${store}`,
    db<{ stationId: number; deviceId: number }[]>`
      SELECT station_id, device_id FROM cup_label_station_printers WHERE store_id = ${store} ORDER BY station_id`,
  ]);
  return {
    deviceId: row?.deviceId == null ? null : Number(row.deviceId),
    stationPrinters: stationPrinters.map((r) => ({ stationId: Number(r.stationId), deviceId: Number(r.deviceId) })),
    version: row ? Number(row.version) : 0,
    updatedAt: row ? new Date(row.updatedAt).toISOString() : null,
    updatedBy: row?.updatedBy ?? null,
  };
}

const ConfigInput = z
  .object({
    clientKey: z.uuid('操作编号不正确'),
    /** 页面看到的版本（cupLabelConfig 的 version）：对不上的拒绝 */
    expectedVersion: z.number().int().min(0),
    /** 默认兜底标签机；null = 未单独配的档口不自动出 */
    deviceId: z.number().int().positive().nullable(),
    /** 按档口单独配的杯贴标签机（旧调用不带则保留当前已存的档口配置） */
    stationPrinters: z
      .array(z.object({ stationId: z.number().int().positive(), deviceId: z.number().int().positive() }))
      .max(100)
      .optional(),
  })
  .refine((x) => !x.stationPrinters || new Set(x.stationPrinters.map((p) => p.stationId)).size === x.stationPrinters.length, '同一个档口配了两台杯贴标签机');

/**
 * 存这家店的杯贴标签机（默认机 + 按档口映射，同传菜方案 saveKitchenPass 的做法）：带操作编号与页面看到的版本——现在已经是要存的样子按存好了算
 * （原样重提、之前那次已经存上了）；不是的，版本对不上拒绝（VERSION_CONFLICT），晚到的旧请求盖不掉后来存的。记审计。
 * 换了只影响之后交给打印机的杯贴；已经交出去的照旧打在原来那台。
 */
export async function saveCupLabelConfig(tx: Tx, raw: unknown, ctx: OpContext) {
  const input = parse(ConfigInput, raw);
  const store = currentStoreId();
  // 操作编号在前：同一编号的两次提交（重提、连点）排队，后一次读到前一次存好的
  await lockOpKey(tx, input.clientKey);
  await tx`INSERT INTO cup_label_settings (store_id, device_id, updated_by) VALUES (${store}, NULL, ${ctx.actor.id}) ON CONFLICT (store_id) DO NOTHING`;
  const [before] = await tx<{ deviceId: number | null; version: number; opKey: string | null }[]>`
    SELECT device_id, version, op_key FROM cup_label_settings WHERE store_id = ${store} FOR UPDATE`;
  const hadRows = await tx<{ stationId: number; deviceId: number }[]>`
    SELECT station_id, device_id FROM cup_label_station_printers WHERE store_id = ${store} ORDER BY station_id`;
  const hadList = hadRows.map((r) => ({ stationId: Number(r.stationId), deviceId: Number(r.deviceId) }));
  const nextList = (input.stationPrinters ?? hadList).map((p) => ({ stationId: p.stationId, deviceId: p.deviceId })).sort((a, b) => a.stationId - b.stationId);
  const was = before!.deviceId == null ? null : Number(before!.deviceId);
  const hadSet = new Set(hadList.map((p) => `${p.stationId}:${p.deviceId}`));
  const wantedSet = new Set(nextList.map((p) => `${p.stationId}:${p.deviceId}`));
  if (was === input.deviceId && hadSet.size === wantedSet.size && [...wantedSet].every((x) => hadSet.has(x))) return;
  if (before!.opKey === input.clientKey) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次保存上了，请刷新页面后重新选');
  if (Number(before!.version) !== input.expectedVersion) throw conflict('VERSION_CONFLICT', '杯贴标签机刚被别人改过（或者之前没收到结果的那一次已经存上了），请刷新后再改');

  const stationIds = nextList.map((p) => p.stationId);
  const stations = stationIds.length ? await tx<{ id: number; name: string; outlet: string | null }[]>`SELECT id, name, outlet FROM kitchen_stations WHERE id IN ${tx(stationIds)} ORDER BY id` : [];
  const stationById = new Map(stations.map((s) => [Number(s.id), s]));
  for (const p of nextList) {
    const s = stationById.get(p.stationId);
    if (!s) throw notFound('档口不存在，请刷新后重选');
    const outlet = isDiningOutlet(s.outlet) ? s.outlet : stationOutletByName(s.name);
    if (outlet !== 'water' && outlet !== 'fruit') throw unprocessable('STATION_OUTLET_INVALID', `「${s.name}」不是水吧或果吧档口，不能配杯贴标签机`);
  }
  // 新配或改绑的标签机才核对（已配着的设备后来停用了不挡解绑或修改别的档口）
  const changedDevices = new Set<number>();
  if (input.deviceId !== null && input.deviceId !== was) changedDevices.add(input.deviceId);
  for (const p of nextList) {
    if (!hadSet.has(`${p.stationId}:${p.deviceId}`)) changedDevices.add(p.deviceId);
  }
  for (const devId of [...changedDevices].sort((a, b) => a - b)) await assertSlipPrinter(tx, CUP_LABEL, devId);

  await tx`
    UPDATE cup_label_settings SET device_id = ${input.deviceId}, version = version + 1, op_key = ${input.clientKey}, updated_by = ${ctx.actor.id}, updated_at = now()
    WHERE store_id = ${store}`;
  if (input.stationPrinters !== undefined) {
    await tx`DELETE FROM cup_label_station_printers WHERE store_id = ${store}`;
    for (const p of nextList) {
      await tx`
        INSERT INTO cup_label_station_printers (store_id, station_id, device_id, updated_by)
        VALUES (${store}, ${p.stationId}, ${p.deviceId}, ${ctx.actor.id})`;
    }
  }
  const allDevIds = [...new Set([was, input.deviceId, ...nextList.map((p) => p.deviceId)].filter((x): x is number => x !== null))];
  const names = new Map((allDevIds.length ? await tx<{ id: number; name: string }[]>`SELECT id, name FROM devices WHERE id IN ${tx(allDevIds)}` : []).map((d) => [Number(d.id), d.name]));
  const text = (id: number | null) => (id === null ? '不自动出' : (names.get(id) ?? `#${id}`));
  const stationPart =
    input.stationPrinters !== undefined ? (nextList.length ? `；档口：${nextList.map((p) => `${stationById.get(p.stationId)!.name}→${text(p.deviceId)}`).join('、')}` : '；档口：清空') : '';
  await auditOp(tx, ctx, {
    action: 'cup_label_printer_saved',
    targetType: 'store',
    targetId: store,
    detail: { summary: `水吧杯贴 ${text(was)} → ${text(input.deviceId)}${stationPart}`.slice(0, 200) },
  });
}

// ───────────────────────── 下单时登记 ─────────────────────────

/**
 * 下单的事务里（出品单写完以后）：打印方式不是本机打印、这一单有水吧/果吧商品时，按档口登记杯贴任务：
 * · 单独绑了杯贴标签机的档口各插一行（station_id = 档口 id）；
 * · 未单独绑定的档口，若门店选了默认杯贴标签机则合并插一行（station_id IS NULL）。
 * 只读设置与出品单，不锁打印机；标签机停用了、没配好照样登记（吧台页列出来，后台改好以后 30 分钟内的照样自动打）。
 */
export async function registerCupLabels(tx: Tx, a: { orderNo: string; date: string; at: Date; actorId: number }) {
  const [[s], stationRows] = await Promise.all([
    tx<{ deviceId: number | null }[]>`SELECT device_id FROM cup_label_settings WHERE store_id = yuzu_store()`,
    tx<{ stationId: number; deviceId: number }[]>`SELECT station_id, device_id FROM cup_label_station_printers WHERE store_id = yuzu_store()`,
  ]);
  const defaultDeviceId = s?.deviceId == null ? null : Number(s.deviceId);
  const stationMap = new Set(stationRows.map((r) => Number(r.stationId)));
  if (defaultDeviceId === null && stationMap.size === 0) return;
  if ((await loadSettings(tx)).printMode === 'local') return;
  const rows = await waterDrinkRows(tx, a.orderNo);
  if (rows.length === 0) return;

  const byStation = new Map<number, number[]>();
  const fallbackIds: number[] = [];
  for (const r of rows) {
    if (stationMap.has(r.stationId)) {
      const list = byStation.get(r.stationId);
      if (list) list.push(r.kitchenItemId);
      else byStation.set(r.stationId, [r.kitchenItemId]);
    } else if (defaultDeviceId !== null) {
      fallbackIds.push(r.kitchenItemId);
    }
  }
  for (const stationId of [...byStation.keys()].sort((x, y) => x - y)) {
    const ids = byStation.get(stationId)!;
    await tx`
      INSERT INTO cup_label_tickets (order_no, station_id, kitchen_item_ids, business_date, created_by, created_at)
      VALUES (${a.orderNo}, ${stationId}, ${ids}::bigint[], ${a.date}, ${a.actorId}, ${a.at})`;
  }
  if (fallbackIds.length > 0) {
    await tx`
      INSERT INTO cup_label_tickets (order_no, station_id, kitchen_item_ids, business_date, created_by, created_at)
      VALUES (${a.orderNo}, NULL, ${fallbackIds}::bigint[], ${a.date}, ${a.actorId}, ${a.at})`;
  }
}

// ───────────────────────── 交给标签机 ─────────────────────────

interface TicketRow {
  id: number;
  storeId: number;
  orderNo: string;
  stationId: number | null;
  stationName: string | null;
  kitchenItemIds: number[];
  createdBy: number;
  createdAt: Date;
  dismissedAt: Date | null;
}

const ticketColumns = (db: Db) => db`t.id, t.store_id, t.order_no, t.station_id, ks.name AS station_name, t.kitchen_item_ids, t.created_by, t.created_at, t.dismissed_at`;
const normTicket = (t: TicketRow): TicketRow => ({
  ...t,
  id: Number(t.id),
  storeId: Number(t.storeId),
  stationId: t.stationId == null ? null : Number(t.stationId),
  stationName: t.stationName ?? null,
  kitchenItemIds: t.kitchenItemIds.map(Number),
  createdBy: Number(t.createdBy),
});

/** 按杯贴行解析当前应发往哪台标签机（别名 t）：按档口拆出的票优先走该档口标签机，未单配时回退门店默认杯贴机 */
const targetPrinterSql = (db: Db) => db`
  coalesce(
    CASE WHEN t.station_id IS NOT NULL THEN (SELECT sp.device_id FROM cup_label_station_printers sp WHERE sp.store_id = t.store_id AND sp.station_id = t.station_id) END,
    (SELECT s.device_id FROM cup_label_settings s WHERE s.store_id = t.store_id)
  )`;

/** 按单据所在门店读取有效打印方式（与 kitchen-print.ts 同一口径） */
const storePrintModeSql = (db: Db, storeExpr: ReturnType<Db>) => db`
  coalesce(
    CASE WHEN ${storeExpr} <> ${DEFAULT_STORE_ID} THEN (SELECT ss.value #>> '{}' FROM store_settings ss WHERE ss.store_id = ${storeExpr} AND ss.key = 'print_mode') END,
    (SELECT st.value #>> '{}' FROM settings st WHERE st.key = 'print_mode'),
    'local'
  )`;

/** 锁住一张杯贴（当前门店） */
async function lockTicket(tx: Tx, id: number): Promise<TicketRow | null> {
  const [t] = await tx<TicketRow[]>`
    SELECT ${ticketColumns(tx)} FROM cup_label_tickets t LEFT JOIN kitchen_stations ks ON ks.id = t.station_id
    WHERE t.id = ${id} AND t.store_id = ${currentStoreId()} FOR UPDATE OF t`;
  return t ? normTicket(t) : null;
}

/** 这张杯贴现在该打到哪台标签机（有档口则优先查档口映射，未配再落回门店默认机） */
async function configuredPrinterId(db: Db, storeId: number, stationId: number | null): Promise<number | null> {
  if (stationId !== null) {
    const [sp] = await db<{ deviceId: number }[]>`
      SELECT device_id FROM cup_label_station_printers WHERE store_id = ${storeId} AND station_id = ${stationId}`;
    if (sp) return Number(sp.deviceId);
  }
  const [s] = await db<{ deviceId: number | null }[]>`SELECT device_id FROM cup_label_settings WHERE store_id = ${storeId}`;
  return s?.deviceId == null ? null : Number(s.deviceId);
}

/**
 * 给一张杯贴建一次打印（事务里，杯贴已锁、标签机已 FOR SHARE）：按登记的那几行现排内容（退了的不打，按整单连编杯号），按那台登记的标签宽高与指令排，
 * 插打印任务与打印记录。标签机离线、故障的直接进「等打印机恢复」。饮品都退了返回 null（不打）
 */
async function insertPrint(tx: Tx, deps: Deps, t: TicketRow, d: SlipPrinter, reason: CupLabelPrintReason, by: { staffId: number | null; clientKey?: string }): Promise<SlipJob | null> {
  const doc = await cupLabelsOf(tx, t.orderNo, t.kitchenItemIds);
  if (!doc) return null;
  const payload = buildCupLabels(doc, cupLabelOptionsOf(d.options, deps.config.timezone));
  if (payload.length > PRINT_PAYLOAD_MAX_BYTES) throw unprocessable('PRINT_TOO_LONG', '这一单的杯贴太多，打不到标签机上，请用浏览器打印');
  const head = doc.pickupNo !== null ? pickupLabel(doc.pickupNo) : doc.where || doc.orderNo;
  const prefix = t.stationName ? `杯贴 ${t.stationName}` : '杯贴';
  const label = `${prefix} ${head}（${doc.labels.length} 张）`;
  return insertSlipPrint(tx, CUP_LABEL, t, d, { ref: cupLabelTicketRef(t.id), label, payload, reason }, by);
}

/** 还有没退的饮品（别名 t）：与 cupLabelsOf 同一个范围（登记的那几行；登记的都不是加料） */
const liveSql = (db: Db) => db`EXISTS (SELECT 1 FROM kitchen_items k WHERE k.id = ANY (t.kitchen_item_ids) AND k.status <> 'cancelled')`;

/**
 * 派发任务要处理的一页（杯贴 id 大于 after）：还没交出去、没点「不用打了」、下单 30 分钟以内、还有没退的饮品，
 * 而且目标标签机现在能收（与 slipPrinterProblem 同一套条件，事务里锁住以后还会再核对一遍；不能收的不进候选，免得每一轮占满一页）。
 */
async function findCandidates(sql: Sql, now: Date, after: number, limit: number): Promise<{ ticketId: number; storeId: number }[]> {
  const rows = await sql<{ ticketId: number; storeId: number }[]>`
    SELECT t.id AS ticket_id, t.store_id
    FROM cup_label_tickets t
    JOIN devices d ON d.id = ${targetPrinterSql(sql)}
    WHERE t.id > ${after} AND t.created_at > ${new Date(now.getTime() - CUP_LABEL_FRESH_MS)} AND t.dismissed_at IS NULL
      AND ${storePrintModeSql(sql, sql`t.store_id`)} <> 'local'
      AND d.enabled AND d.kind = 'label_printer' AND d.connection IN ${sql([...NETWORK_CONNECTIONS])} AND d.host IS NOT NULL AND d.port IS NOT NULL
      AND d.store_id = t.store_id
      AND NOT EXISTS (SELECT 1 FROM cup_label_prints p WHERE p.ticket_id = t.id) AND ${liveSql(sql)}
    ORDER BY t.id LIMIT ${limit}`;
  return rows.map((r) => ({ ticketId: Number(r.ticketId), storeId: Number(r.storeId) }));
}

/** 处理一张：锁住杯贴，核对还没交出去、没被点「不用打了」，再交给目标标签机 */
async function dispatchOne(deps: Deps, ticketId: number): Promise<SlipJob | null> {
  return deps.sql.begin(async (tx) => {
    const t = await lockTicket(tx, ticketId);
    if (!t || t.dismissedAt !== null) return null;
    if (await latestSlipPrint(tx, CUP_LABEL, t.id)) return null;
    if ((await loadSettings(tx)).printMode === 'local') return null;
    const deviceId = await configuredPrinterId(tx, t.storeId, t.stationId);
    if (deviceId === null) return null;
    const d = (await shareSlipPrinters(tx, [deviceId])).get(deviceId);
    if (slipPrinterProblem(CUP_LABEL, d, t.storeId)) return null;
    return insertPrint(tx, deps, t, d!, 'first', { staffId: null });
  });
}

/** 派发任务（跟在每 2 秒的设备心跳后面）：还没交出去的杯贴交给标签机 */
export const dispatchCupLabels = (deps: Deps, opts: DispatchOptions = {}) =>
  dispatchSlips(
    deps,
    CUP_LABEL,
    opts,
    (now, after, limit) => findCandidates(deps.sql, now, after, limit),
    (c) => dispatchOne(deps, c.ticketId),
  );

// ───────────────────────── 吧台页：杯贴现在怎样 ─────────────────────────

/** 吧台页右栏的「杯贴」（当前门店；跟着吧台页 5 秒取一次）：默认与按档口标签机状态，以及 12 小时内没打出来的杯贴 */
export async function cupLabelStatus(db: Db, now = new Date()): Promise<CupLabelStatus> {
  const storeId = currentStoreId();
  const [[cfg], stationCfg, settings] = await Promise.all([
    db<Omit<SlipPrinter, 'options'>[]>`
      SELECT d.id, d.store_id, d.kind, d.enabled, d.connection, d.host, d.port, d.status, d.status_code, d.name
      FROM cup_label_settings s JOIN devices d ON d.id = s.device_id WHERE s.store_id = ${storeId}`,
    db<(Omit<SlipPrinter, 'options'> & { stationId: number; stationName: string; stationActive: boolean })[]>`
      SELECT sp.station_id, ks.name AS station_name, ks.active AS station_active,
             d.id, d.store_id, d.kind, d.enabled, d.connection, d.host, d.port, d.status, d.status_code, d.name
      FROM cup_label_station_printers sp
      JOIN kitchen_stations ks ON ks.id = sp.station_id
      JOIN devices d ON d.id = sp.device_id
      WHERE sp.store_id = ${storeId}
      ORDER BY ks.sort_order, ks.id`,
    loadSettings(db),
  ]);
  const toPrinter = (d: Omit<SlipPrinter, 'options'>): CupLabelPrinter => ({
    id: Number(d.id),
    name: d.name,
    enabled: d.enabled,
    status: d.status,
    statusCode: d.statusCode,
    problem: slipPrinterProblem(CUP_LABEL, d, storeId),
  });
  const printer: CupLabelPrinter | null = cfg ? toPrinter(cfg) : null;
  const stationPrinterById = new Map<number, CupLabelStationPrinterStatus>();
  const stationPrinters: CupLabelStationPrinterStatus[] = [];
  for (const r of stationCfg) {
    const item: CupLabelStationPrinterStatus = { ...toPrinter(r), stationId: Number(r.stationId), stationName: r.stationName };
    stationPrinterById.set(item.stationId, item);
    if (r.stationActive) stationPrinters.push(item);
  }
  const localMode = settings.printMode === 'local';
  const rows = await db<
    (TicketRow & { prints: number; jobStatus: string | null; jobCreatedAt: Date | null; waitCode: DeviceErrorCode | null; errorCode: DeviceErrorCode | null; deviceName: string | null })[]
  >`
    SELECT ${ticketColumns(db)},
           (SELECT count(*) FROM cup_label_prints p WHERE p.ticket_id = t.id)::int AS prints,
           j.status AS job_status, j.created_at AS job_created_at, j.wait_code, j.error_code, d.name AS device_name
    FROM cup_label_tickets t
    LEFT JOIN kitchen_stations ks ON ks.id = t.station_id
    LEFT JOIN LATERAL (SELECT job_id FROM cup_label_prints p WHERE p.ticket_id = t.id ORDER BY p.id DESC LIMIT 1) lp ON true
    LEFT JOIN device_jobs j ON j.id = lp.job_id LEFT JOIN devices d ON d.id = j.device_id
    WHERE t.store_id = ${storeId} AND t.created_at > ${new Date(now.getTime() - CUP_LABEL_ALERT_MS)} AND t.dismissed_at IS NULL AND ${liveSql(db)}
      AND (j.id IS NULL OR j.status IN ('waiting', 'failed', 'canceled', 'queued', 'sending'))
    ORDER BY t.id LIMIT 100`;
  const tickets: CupLabelAlert[] = [];
  for (const r0 of rows) {
    const r = { ...r0, ...normTicket(r0) };
    let state: CupLabelState;
    if (r.jobStatus === null) {
      if (now.getTime() - new Date(r.createdAt).getTime() < CUP_LABEL_UNSENT_MS) continue;
      state = 'unsent';
    } else if (r.jobStatus === 'queued' || r.jobStatus === 'sending') {
      if (now.getTime() - new Date(r.jobCreatedAt!).getTime() < CUP_LABEL_STUCK_MS) continue;
      state = 'stuck';
    } else state = r.jobStatus as CupLabelState;
    const doc = await cupLabelsOf(db, r.orderNo, r.kitchenItemIds);
    if (!doc) continue;
    const targetPrinter = (r.stationId !== null ? stationPrinterById.get(r.stationId) : undefined) ?? printer;
    const code = state === 'waiting' ? r.waitCode : state === 'failed' ? r.errorCode : null;
    const why =
      state === 'unsent'
        ? localMode
          ? '打印方式是本机打印'
          : !targetPrinter
            ? '后台已经不选杯贴标签机'
            : (targetPrinter.problem ?? (now.getTime() - new Date(r.createdAt).getTime() >= CUP_LABEL_FRESH_MS ? '下单 30 分钟内没能交给标签机，不再自动打' : '标签机还没准备好'))
        : code
          ? DEVICE_ERROR_LABELS[code]
          : null;
    tickets.push({
      ticketId: r.id,
      orderNo: r.orderNo,
      stationId: r.stationId,
      stationName: r.stationName,
      pickupNo: doc.pickupNo,
      where: doc.where,
      cups: doc.labels.length,
      createdAt: new Date(r.createdAt).toISOString(),
      state,
      code,
      detail: [KITCHEN_TICKET_STATE_LABELS[state] + (why ? `（${why}）` : ''), r.deviceName ?? targetPrinter?.name ?? null].filter(Boolean).join(' · '),
      deviceName: r.deviceName,
      prints: r.prints,
    });
  }
  return { printer, stationPrinters, localMode, tickets };
}

// ───────────────────────── 补打、不用打了 ─────────────────────────

const ReprintInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

/**
 * 人点「补打」：打到该档口现在选的标签机（未单配则落回默认机，再落回上一次那台）。同一个操作编号只打一张（原样重提照样成功）、用在别的杯贴拒绝；
 * 正在发送的不能补（锁住任务以后看）；排着、等恢复的那一次先取消。
 */
export async function reprintCupLabel(deps: Deps, id: number, raw: unknown, ctx: OpContext, log?: PrintLog) {
  const input = parse(ReprintInput, raw);
  const replay = async (db: Db) => {
    const [j] = await db<{ id: number; docRef: string | null }[]>`SELECT id, doc_ref FROM device_jobs WHERE client_key = ${input.clientKey}`;
    if (!j) return null;
    if (j.docRef !== cupLabelTicketRef(id)) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一个打印任务，请刷新页面后重试');
    return Number(j.id);
  };
  // 按编号查回排在最前：已经补打过的原样重提直接算成功，不再核对现在的状态
  if ((await replay(deps.sql)) !== null) return { ok: true as const };
  const made = await deps.sql.begin(async (tx) => {
    // 操作编号在前（同一编号同时补两张杯贴的，后一个排到锁后、查到前一个的任务按「用在别的杯贴」拒绝，不撞唯一约束）
    await lockOpKey(tx, input.clientKey);
    const t = await lockTicket(tx, id);
    if (!t) throw notFound('这张杯贴不存在');
    if ((await replay(tx)) !== null) return null;
    if (t.dismissedAt !== null) throw conflict('TICKET_DISMISSED', '这张杯贴已经点过「不用打了」');
    if ((await loadSettings(tx)).printMode === 'local') throw unprocessable('PRINT_MODE_LOCAL', DEVICE_ERROR_LABELS.PRINT_MODE_LOCAL);
    const latest = await latestSlipPrint(tx, CUP_LABEL, t.id);
    const target = (await configuredPrinterId(tx, t.storeId, t.stationId)) ?? latest?.deviceId ?? null;
    if (target === null) throw unprocessable('DEVICE_NOT_CONFIGURED', '后台没选杯贴标签机：请在「餐饮 → 餐饮设置 → 水吧杯贴」选一台，或按 F7 用打印页打');
    const printers = await shareSlipPrinters(tx, latest ? [target, latest.deviceId] : [target]);
    const problem = slipPrinterProblem(CUP_LABEL, printers.get(target), t.storeId);
    if (problem) throw unprocessable('DEVICE_UNAVAILABLE', problem);
    if (latest) await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张杯贴正在打，等打完（或没打成）再看');
    const r = await insertPrint(tx, deps, t, printers.get(target)!, 'manual', { staffId: ctx.actor.id, clientKey: input.clientKey });
    if (!r) throw conflict('TICKET_EMPTY', '这一单的饮品都退了，不用再打');
    await auditOp(tx, ctx, {
      action: 'cup_label_reprint',
      targetType: 'cup_label',
      targetId: t.id,
      detail: { orderNo: t.orderNo, ...(t.stationId !== null ? { stationId: t.stationId } : {}), deviceId: r.deviceId, jobId: r.jobId },
    });
    return r;
  });
  if (made?.queued) enqueueJob(deps, made.jobId, made.deviceId, log);
  return { ok: true as const };
}

const DismissInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

/**
 * 「不用打了」（已经手写，或用 F7 打过了）：带操作编号，同一个编号原样重提照样成功，用在别的杯贴拒绝；
 * 只记一次（别人先点过的也算成功）；排着、等恢复的那一次一起取消，正在发的不让点（锁住任务以后看）。
 */
export async function dismissCupLabel(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(DismissInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, input.clientKey);
    const t = await lockTicket(tx, id);
    if (!t) throw notFound('这张杯贴不存在');
    const [used] = await tx<{ id: number }[]>`SELECT id FROM cup_label_tickets WHERE dismissed_key = ${input.clientKey}`;
    if (used && Number(used.id) !== t.id) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一张杯贴，请刷新页面后重试');
    if (t.dismissedAt !== null) return;
    const latest = await latestSlipPrint(tx, CUP_LABEL, t.id);
    if (latest) {
      await shareSlipPrinters(tx, [latest.deviceId]);
      // 正在发的不让点：发不成会回到「等打印机恢复」，记了「不用打了」却照样打出来
      await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张杯贴正在打，等打完（或没打成）再点「不用打了」');
    }
    await tx`UPDATE cup_label_tickets SET dismissed_by = ${ctx.actor.id}, dismissed_at = now(), dismissed_key = ${input.clientKey} WHERE id = ${t.id}`;
    await auditOp(tx, ctx, {
      action: 'cup_label_dismissed',
      targetType: 'cup_label',
      targetId: t.id,
      detail: { orderNo: t.orderNo, ...(t.stationId !== null ? { stationId: t.stationId } : {}) },
    });
  });
  return { ok: true as const };
}

export function registerCupLabelPrintRoutes(app: FastifyInstance, deps: Deps) {
  const log: PrintLog = (msg, err) => app.log.error({ err }, msg);
  // 吧台页右栏「杯贴」：与杯贴页同一套权限（厨房屏或点单）
  app.get('/api/dining/cup-print', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (): Promise<CupLabelStatus> => cupLabelStatus(deps.sql));
  app.post('/api/dining/cup-print/:id/reprint', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) =>
    reprintCupLabel(deps, parse(idParam, req.params).id, req.body, ctxOf(req), log),
  );
  app.post('/api/dining/cup-print/:id/dismiss', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) => dismissCupLabel(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}

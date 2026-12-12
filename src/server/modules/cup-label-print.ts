// 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节；FRONTLINE_BAR 需求第 2 条 A）：
// · 先登记、后派发（照厨房单 kitchen-print.ts）：下单的同一个事务里，这一单有水吧的饮品、这家店在后台选了杯贴标签机，就插一行杯贴
//   （cup_label_tickets，registerCupLabels，记下是水吧饮品的那几行出品单）——单子下成功就一定有这一行，之后重启、标签机离线都只会晚打。
//   下单的事务不碰打印机的锁。派发任务（dispatchCupLabels）跟在每 2 秒的设备心跳后面，把还没交出去的杯贴排好内容、交给那台标签机的按台队列
//   （与打到标签机同一套：离线、故障进「等打印机恢复」，恢复后补打；等太久（「小票机断网时最多等几分钟」）的不再打）。
// · 下单 30 分钟内没能交给标签机的（标签机停用了、没配好）不再自动交：杯贴是给刚做的饮品贴的，在吧台页列成「没打出来」，人决定补打还是不用打。
// · 吧台页右栏（cupLabelStatus，跟着吧台页 5 秒取一次）：杯贴打到哪台、现在怎样，没打出来的杯贴；每张两个键「补打」「不用打了」。
// · 补打打到后台现在选的那台（没选了的打回上一次那台）；排着、等恢复的那一次先取消，正在发的不让补（锁住打印任务以后看）。
// · 打印方式是「本机打印」的不登记、不派发（同厨房单 ZB11）；补录纸质单、收银台补单（一建就是已上菜）不出杯贴（同厨房单、取餐号）。
// 锁的顺序（docs/LOCKING.md 第 5 节「杯贴」）：（补打、不用打了先锁操作编号的咨询锁）→ 杯贴一行（FOR UPDATE）→ 标签机（FOR SHARE，几台按 id 升序）→ 原来的打印任务（FOR UPDATE，
// 与发送线程「打印机 FOR SHARE → 任务」同序）→ 插入打印任务与打印记录。存设置：操作编号（咨询锁）→ 这家店的设置一行（没有先插入，再 FOR UPDATE）。

import { randomUUID } from 'node:crypto';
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
  type CupLabelStatus,
} from '@shared/cup-label-print';
import { pickupLabel } from '@shared/dining-meals';
import { DEVICE_ERROR_LABELS, NETWORK_CONNECTIONS, PRINT_PAYLOAD_MAX_BYTES, type DeviceErrorCode, type DeviceStatus } from '@shared/devices';
import { KITCHEN_TICKET_STATE_LABELS, type KitchenPrinterOption } from '@shared/kitchen-print';
import { guardAny } from '../auth/guard';
import type { Db, Sql, Tx } from '../db';
import { buildCupLabels, cupLabelOptionsOf } from '../devices/cup-labels';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { currentStoreId, runInStore } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { cupLabelsOf, waterDrinkIds } from './cup-label-data';
import { enqueueJob } from './devices';
import { loadSettings } from './settings';

type Log = (msg: string, err: unknown) => void;

// ───────────────────────── 后台：这家店的杯贴标签机 ─────────────────────────

/** 后台「餐饮 → 餐饮设置 → 水吧杯贴」可以选的：当前门店的标签打印机（网口、打印服务器接的） */
export async function labelPrinterOptions(db: Db): Promise<KitchenPrinterOption[]> {
  return db<KitchenPrinterOption[]>`
    SELECT id, code, name, area, enabled, status, status_code FROM devices
    WHERE store_id = ${currentStoreId()} AND kind = 'label_printer' AND connection IN ${db([...NETWORK_CONNECTIONS])} ORDER BY area, code`;
}

/** 这家店选的杯贴标签机（没有设置的一行为不自动出） */
export async function cupLabelConfig(db: Db): Promise<CupLabelConfig> {
  const [row] = await db<{ deviceId: number | null; version: number; updatedAt: Date; updatedBy: string }[]>`
    SELECT s.device_id, s.version, s.updated_at, st.display_name AS updated_by
    FROM cup_label_settings s JOIN staff st ON st.id = s.updated_by WHERE s.store_id = ${currentStoreId()}`;
  return {
    deviceId: row?.deviceId == null ? null : Number(row.deviceId),
    version: row ? Number(row.version) : 0,
    updatedAt: row ? new Date(row.updatedAt).toISOString() : null,
    updatedBy: row?.updatedBy ?? null,
  };
}

const ConfigInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  /** 页面看到的版本（cupLabelConfig 的 version）：对不上的拒绝 */
  expectedVersion: z.number().int().min(0),
  /** 打到哪台标签机；null = 不自动出 */
  deviceId: z.number().int().positive().nullable(),
});

/** 选的标签机要是当前门店的、启用的、网口或打印服务器接的标签打印机 */
async function assertLabelPrinter(tx: Tx, deviceId: number) {
  const [d] = await tx<{ kind: string; enabled: boolean; connection: string }[]>`
    SELECT kind, enabled, connection FROM devices WHERE id = ${deviceId} AND store_id = ${currentStoreId()}`;
  if (!d) throw notFound('标签机不存在，请刷新后重试');
  if (d.kind !== 'label_printer' || !NETWORK_CONNECTIONS.includes(d.connection as never)) throw unprocessable('DEVICE_UNSUPPORTED', '杯贴要选网口或打印服务器接的标签打印机');
  if (!d.enabled) throw unprocessable('DEVICE_DISABLED', '这台标签机已停用，请先在「设备」里启用');
}

/**
 * 存这家店的杯贴标签机（同传菜方案 saveKitchenPass 的做法）：带操作编号与页面看到的版本——现在已经是要存的样子按存好了算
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
  const was = before!.deviceId == null ? null : Number(before!.deviceId);
  if (was === input.deviceId) return;
  if (before!.opKey === input.clientKey) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次保存上了，请刷新页面后重新选');
  if (Number(before!.version) !== input.expectedVersion) throw conflict('VERSION_CONFLICT', '杯贴标签机刚被别人改过（或者之前没收到结果的那一次已经存上了），请刷新后再改');
  if (input.deviceId !== null) await assertLabelPrinter(tx, input.deviceId);
  await tx`
    UPDATE cup_label_settings SET device_id = ${input.deviceId}, version = version + 1, op_key = ${input.clientKey}, updated_by = ${ctx.actor.id}, updated_at = now()
    WHERE store_id = ${store}`;
  const ids = [was, input.deviceId].filter((x): x is number => x !== null);
  const names = new Map((ids.length ? await tx<{ id: number; name: string }[]>`SELECT id, name FROM devices WHERE id IN ${tx(ids)}` : []).map((d) => [Number(d.id), d.name]));
  const text = (id: number | null) => (id === null ? '不自动出' : (names.get(id) ?? `#${id}`));
  await writeAudit(tx, {
    staffId: ctx.actor.id,
    action: 'cup_label_printer_saved',
    targetType: 'store',
    targetId: store,
    detail: { summary: `水吧杯贴 ${text(was)} → ${text(input.deviceId)}`.slice(0, 200) },
    ip: ctx.ip,
  });
}

// ───────────────────────── 下单时登记 ─────────────────────────

/**
 * 下单的事务里（出品单写完以后）：这家店选了杯贴标签机、打印方式不是本机打印、这一单有水吧的饮品，就登记一张杯贴。
 * 只读设置与出品单，不锁打印机；标签机停用了、没配好照样登记（吧台页列出来，后台改好以后 30 分钟内的照样自动打）。
 */
export async function registerCupLabels(tx: Tx, a: { orderNo: string; date: string; at: Date; actorId: number }) {
  const [s] = await tx<{ deviceId: number | null }[]>`SELECT device_id FROM cup_label_settings WHERE store_id = yuzu_store()`;
  if (s?.deviceId == null) return;
  if ((await loadSettings(tx)).printMode === 'local') return;
  const ids = await waterDrinkIds(tx, a.orderNo);
  if (ids.length === 0) return;
  await tx`
    INSERT INTO cup_label_tickets (order_no, kitchen_item_ids, business_date, created_by, created_at)
    VALUES (${a.orderNo}, ${ids}::bigint[], ${a.date}, ${a.actorId}, ${a.at})`;
}

// ───────────────────────── 交给标签机 ─────────────────────────

interface TicketRow {
  id: number;
  storeId: number;
  orderNo: string;
  kitchenItemIds: number[];
  createdBy: number;
  createdAt: Date;
  dismissedAt: Date | null;
}

interface PrinterRow {
  id: number;
  storeId: number;
  kind: string;
  enabled: boolean;
  connection: string;
  host: string | null;
  port: number | null;
  status: DeviceStatus;
  statusCode: DeviceErrorCode | null;
  options: { labelLanguage?: 'tspl' | 'escpos'; labelWidthMm?: number; labelHeightMm?: number };
  name: string;
}

const ticketColumns = (db: Db) => db`t.id, t.store_id, t.order_no, t.kitchen_item_ids, t.created_by, t.created_at, t.dismissed_at`;
const normTicket = (t: TicketRow): TicketRow => ({ ...t, id: Number(t.id), storeId: Number(t.storeId), kitchenItemIds: t.kitchenItemIds.map(Number), createdBy: Number(t.createdBy) });

/** 锁住一张杯贴（当前门店） */
async function lockTicket(tx: Tx, id: number): Promise<TicketRow | null> {
  const [t] = await tx<TicketRow[]>`SELECT ${ticketColumns(tx)} FROM cup_label_tickets t WHERE t.id = ${id} AND t.store_id = ${currentStoreId()} FOR UPDATE`;
  return t ? normTicket(t) : null;
}

/** 锁几台标签机（FOR SHARE，id 升序：与改设备的 FOR UPDATE 串行，几张杯贴同时派发互不挡） */
async function sharePrinters(tx: Tx, ids: number[]): Promise<Map<number, PrinterRow>> {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (sorted.length === 0) return new Map();
  const rows = await tx<PrinterRow[]>`
    SELECT id, store_id, kind, enabled, connection, host, port, status, status_code, options, name FROM devices WHERE id IN ${tx(sorted)} ORDER BY id FOR SHARE`;
  return new Map(rows.map((r) => [Number(r.id), r]));
}

/** 这台标签机现在能不能收杯贴：不能的说为什么（派发跳过、吧台页里写；人点补打时报错）。离线、缺纸照样收（进「等打印机恢复」） */
function printerProblem(d: Pick<PrinterRow, 'storeId' | 'enabled' | 'kind' | 'connection' | 'host' | 'port'> | undefined, storeId: number): string | null {
  if (!d || Number(d.storeId) !== storeId) return '标签机不存在';
  if (!d.enabled) return DEVICE_ERROR_LABELS.DEVICE_DISABLED;
  if (d.kind !== 'label_printer') return '杯贴只能打到标签打印机';
  if (!NETWORK_CONNECTIONS.includes(d.connection as never) || !d.host || !d.port) return DEVICE_ERROR_LABELS.DEVICE_NOT_CONFIGURED;
  return null;
}

/** 这家店现在选的杯贴标签机 */
async function configuredPrinterId(db: Db, storeId: number): Promise<number | null> {
  const [s] = await db<{ deviceId: number | null }[]>`SELECT device_id FROM cup_label_settings WHERE store_id = ${storeId}`;
  return s?.deviceId == null ? null : Number(s.deviceId);
}

/**
 * 给一张杯贴建一次打印（事务里，杯贴已锁、标签机已 FOR SHARE）：按登记的那几行现排内容（退了的不打），按那台登记的标签宽高与指令排，
 * 插打印任务与打印记录。标签机离线、故障的直接进「等打印机恢复」。饮品都退了返回 null（不打）
 */
async function insertPrint(
  tx: Tx,
  deps: Deps,
  t: TicketRow,
  d: PrinterRow,
  reason: CupLabelPrintReason,
  by: { staffId: number | null; clientKey?: string },
): Promise<{ jobId: number; deviceId: number; queued: boolean } | null> {
  const doc = await cupLabelsOf(tx, t.orderNo, t.kitchenItemIds);
  if (!doc) return null;
  const payload = buildCupLabels(doc, cupLabelOptionsOf(d.options, deps.config.timezone));
  if (payload.length > PRINT_PAYLOAD_MAX_BYTES) throw unprocessable('PRINT_TOO_LONG', '这一单的杯贴太多，打不到标签机上，请用浏览器打印');
  const waiting = d.status === 'offline' || d.status === 'error';
  const waitCode: DeviceErrorCode | null = waiting ? (d.statusCode ?? (d.status === 'offline' ? 'DEVICE_OFFLINE' : 'DEVICE_FAULT')) : null;
  const head = doc.pickupNo !== null ? pickupLabel(doc.pickupNo) : doc.where || doc.orderNo;
  const label = `杯贴 ${head}（${doc.labels.length} 张）`.slice(0, 60);
  const [job] = await tx<{ id: number }[]>`
    INSERT INTO device_jobs (store_id, device_id, kind, status, client_key, created_by, doc_ref, doc_label, payload, first_waited_at, wait_code)
    VALUES (${t.storeId}, ${d.id}, 'cup_label', ${waiting ? 'waiting' : 'queued'}, ${by.clientKey ?? randomUUID()}, ${by.staffId ?? t.createdBy},
            ${cupLabelTicketRef(t.id)}, ${label}, ${payload}, ${waiting ? tx`now()` : null}, ${waitCode})
    RETURNING id`;
  await tx`INSERT INTO cup_label_prints (ticket_id, job_id, reason, created_by) VALUES (${t.id}, ${job!.id}, ${reason}, ${by.staffId})`;
  return { jobId: Number(job!.id), deviceId: Number(d.id), queued: !waiting };
}

/** 最近一次打印与它的打印任务 */
async function latestPrint(db: Db, ticketId: number) {
  const [row] = await db<{ printId: number; jobId: number; deviceId: number; status: string }[]>`
    SELECT p.id AS print_id, j.id AS job_id, j.device_id, j.status
    FROM cup_label_prints p JOIN device_jobs j ON j.id = p.job_id WHERE p.ticket_id = ${ticketId} ORDER BY p.id DESC LIMIT 1`;
  return row ? { printId: Number(row.printId), jobId: Number(row.jobId), deviceId: Number(row.deviceId), status: row.status } : null;
}

/** 还有没退的饮品（别名 t）：与 cupLabelsOf 同一个范围（登记的那几行；登记的都不是加料） */
const liveSql = (db: Db) => db`EXISTS (SELECT 1 FROM kitchen_items k WHERE k.id = ANY (t.kitchen_item_ids) AND k.status <> 'cancelled')`;

/** 一页最多几张；一轮最多翻几页（2 秒一轮；正常一页都用不满） */
export const CUP_DISPATCH_PAGE = 200;
const CUP_DISPATCH_MAX_PAGES = 20;

/**
 * 派发任务要处理的一页（杯贴 id 大于 after）：还没交出去、没点「不用打了」、下单 30 分钟以内、还有没退的饮品，
 * 而且这家店选的标签机现在能收（与 printerProblem 同一套条件，事务里锁住以后还会再核对一遍；不能收的不进候选，免得每一轮占满一页）。
 */
async function findCandidates(sql: Sql, now: Date, after: number, limit: number): Promise<{ ticketId: number; storeId: number }[]> {
  const rows = await sql<{ ticketId: number; storeId: number }[]>`
    SELECT t.id AS ticket_id, t.store_id
    FROM cup_label_tickets t
    JOIN cup_label_settings s ON s.store_id = t.store_id
    JOIN devices d ON d.id = s.device_id
    WHERE t.id > ${after} AND t.created_at > ${new Date(now.getTime() - CUP_LABEL_FRESH_MS)} AND t.dismissed_at IS NULL
      AND d.enabled AND d.kind = 'label_printer' AND d.connection IN ${sql([...NETWORK_CONNECTIONS])} AND d.host IS NOT NULL AND d.port IS NOT NULL
      AND d.store_id = t.store_id
      AND NOT EXISTS (SELECT 1 FROM cup_label_prints p WHERE p.ticket_id = t.id) AND ${liveSql(sql)}
    ORDER BY t.id LIMIT ${limit}`;
  return rows.map((r) => ({ ticketId: Number(r.ticketId), storeId: Number(r.storeId) }));
}

/** 处理一张：锁住杯贴，核对还没交出去、没被点「不用打了」，再交给这家店现在选的那台 */
async function dispatchOne(deps: Deps, ticketId: number): Promise<{ jobId: number; deviceId: number; queued: boolean } | null> {
  return deps.sql.begin(async (tx) => {
    const t = await lockTicket(tx, ticketId);
    if (!t || t.dismissedAt !== null) return null;
    if (await latestPrint(tx, t.id)) return null;
    if ((await loadSettings(tx)).printMode === 'local') return null;
    const deviceId = await configuredPrinterId(tx, t.storeId);
    if (deviceId === null) return null;
    const d = (await sharePrinters(tx, [deviceId])).get(deviceId);
    if (printerProblem(d, t.storeId)) return null;
    return insertPrint(tx, deps, t, d!, 'first', { staffId: null });
  });
}

/**
 * 派发任务（跟在每 2 秒的设备心跳后面）：还没交出去的杯贴交给标签机。一张出错不挡别的（不同门店各在自己的门店里处理）；
 * 按杯贴 id 升序（下单的先后）交，同一台标签机按交的顺序打。
 */
export async function dispatchCupLabels(deps: Deps, opts: { now?: Date; log?: Log; pageSize?: number } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const pageSize = opts.pageSize ?? CUP_DISPATCH_PAGE;
  let made = 0;
  let after = 0;
  for (let page = 0; page < CUP_DISPATCH_MAX_PAGES; page += 1) {
    const list = await findCandidates(deps.sql, now, after, pageSize);
    for (const c of list) {
      try {
        const r = await runInStore(c.storeId, () => dispatchOne(deps, c.ticketId));
        if (r) {
          made += 1;
          if (r.queued) enqueueJob(deps, r.jobId, r.deviceId, opts.log);
        }
      } catch (error) {
        opts.log?.(`杯贴 ${c.ticketId} 派发失败，2 秒后再试`, error);
      }
    }
    if (list.length < pageSize) break;
    after = list[list.length - 1]!.ticketId;
  }
  return made;
}

// ───────────────────────── 吧台页：杯贴现在怎样 ─────────────────────────

/** 吧台页右栏的「杯贴」（当前门店；跟着吧台页 5 秒取一次）：打到哪台、现在怎样，12 小时内没打出来的杯贴 */
export async function cupLabelStatus(db: Db, now = new Date()): Promise<CupLabelStatus> {
  const storeId = currentStoreId();
  const [[cfg], settings] = await Promise.all([
    db<(Omit<PrinterRow, 'host' | 'port' | 'options'> & { host: string | null; port: number | null })[]>`
      SELECT d.id, d.store_id, d.kind, d.enabled, d.connection, d.host, d.port, d.status, d.status_code, d.name
      FROM cup_label_settings s JOIN devices d ON d.id = s.device_id WHERE s.store_id = ${storeId}`,
    loadSettings(db),
  ]);
  const printer: CupLabelPrinter | null = cfg
    ? { id: Number(cfg.id), name: cfg.name, enabled: cfg.enabled, status: cfg.status, statusCode: cfg.statusCode, problem: printerProblem(cfg, storeId) }
    : null;
  const localMode = settings.printMode === 'local';
  const rows = await db<
    (TicketRow & { prints: number; jobStatus: string | null; jobCreatedAt: Date | null; waitCode: DeviceErrorCode | null; errorCode: DeviceErrorCode | null; deviceName: string | null })[]
  >`
    SELECT ${ticketColumns(db)},
           (SELECT count(*) FROM cup_label_prints p WHERE p.ticket_id = t.id)::int AS prints,
           j.status AS job_status, j.created_at AS job_created_at, j.wait_code, j.error_code, d.name AS device_name
    FROM cup_label_tickets t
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
    const code = state === 'waiting' ? r.waitCode : state === 'failed' ? r.errorCode : null;
    const why =
      state === 'unsent'
        ? localMode
          ? '打印方式是本机打印'
          : !printer
            ? '后台已经不选杯贴标签机'
            : (printer.problem ?? (now.getTime() - new Date(r.createdAt).getTime() >= CUP_LABEL_FRESH_MS ? '下单 30 分钟内没能交给标签机，不再自动打' : '标签机还没准备好'))
        : code
          ? DEVICE_ERROR_LABELS[code]
          : null;
    tickets.push({
      ticketId: r.id,
      orderNo: r.orderNo,
      pickupNo: doc.pickupNo,
      where: doc.where,
      cups: doc.labels.length,
      createdAt: new Date(r.createdAt).toISOString(),
      state,
      code,
      detail: [KITCHEN_TICKET_STATE_LABELS[state] + (why ? `（${why}）` : ''), r.deviceName].filter(Boolean).join(' · '),
      deviceName: r.deviceName,
      prints: r.prints,
    });
  }
  return { printer, localMode, tickets };
}

// ───────────────────────── 补打、不用打了 ─────────────────────────

const ReprintInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

/**
 * 人点补打、「不用打了」时处理上一次的打印任务（标签机已 FOR SHARE）：锁住任务行、按锁住以后的状态决定——
 * 排着、等恢复的取消（取消不到一行就报错，不另打一张）；正在发的拒绝（发送线程先锁了任务、改成发送中的，补打就会多出一张）。
 */
async function settleLatestJob(tx: Tx, jobId: number, staffId: number, busy: string) {
  const [j] = await tx<{ status: string }[]>`SELECT status FROM device_jobs WHERE id = ${jobId} FOR UPDATE`;
  if (j?.status === 'sending') throw conflict('TICKET_PRINTING', busy);
  if (j?.status !== 'queued' && j?.status !== 'waiting') return;
  const done = await tx`UPDATE device_jobs SET status = 'canceled', canceled_by = ${staffId}, finished_at = now() WHERE id = ${jobId} AND status IN ('queued', 'waiting') RETURNING id`;
  if (done.length !== 1) throw conflict('TICKET_PRINTING', busy);
}

/**
 * 人点「补打」：打到这家店现在选的标签机（没选了的打回上一次那台）。同一个操作编号只打一张（原样重提照样成功）、用在别的杯贴拒绝；
 * 正在发送的不能补（锁住任务以后看）；排着、等恢复的那一次先取消。
 */
export async function reprintCupLabel(deps: Deps, id: number, raw: unknown, ctx: OpContext, log?: Log) {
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
    const latest = await latestPrint(tx, t.id);
    const target = (await configuredPrinterId(tx, t.storeId)) ?? latest?.deviceId ?? null;
    if (target === null) throw unprocessable('DEVICE_NOT_CONFIGURED', '后台没选杯贴标签机：请在「餐饮 → 餐饮设置 → 水吧杯贴」选一台，或按 F7 用打印页打');
    const printers = await sharePrinters(tx, latest ? [target, latest.deviceId] : [target]);
    const problem = printerProblem(printers.get(target), t.storeId);
    if (problem) throw unprocessable('DEVICE_UNAVAILABLE', problem);
    if (latest) await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张杯贴正在打，等打完（或没打成）再看');
    const r = await insertPrint(tx, deps, t, printers.get(target)!, 'manual', { staffId: ctx.actor.id, clientKey: input.clientKey });
    if (!r) throw conflict('TICKET_EMPTY', '这一单的饮品都退了，不用再打');
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cup_label_reprint',
      targetType: 'cup_label',
      targetId: t.id,
      detail: { orderNo: t.orderNo, deviceId: r.deviceId, jobId: r.jobId },
      ip: ctx.ip,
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
    const latest = await latestPrint(tx, t.id);
    if (latest) {
      await sharePrinters(tx, [latest.deviceId]);
      // 正在发的不让点：发不成会回到「等打印机恢复」，记了「不用打了」却照样打出来
      await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张杯贴正在打，等打完（或没打成）再点「不用打了」');
    }
    await tx`UPDATE cup_label_tickets SET dismissed_by = ${ctx.actor.id}, dismissed_at = now(), dismissed_key = ${input.clientKey} WHERE id = ${t.id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'cup_label_dismissed',
      targetType: 'cup_label',
      targetId: t.id,
      detail: { orderNo: t.orderNo },
      ip: ctx.ip,
    });
  });
  return { ok: true as const };
}

export function registerCupLabelPrintRoutes(app: FastifyInstance, deps: Deps) {
  const log: Log = (msg, err) => app.log.error({ err }, msg);
  // 吧台页右栏「杯贴」：与杯贴页同一套权限（厨房屏或点单）
  app.get('/api/dining/cup-print', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (): Promise<CupLabelStatus> => cupLabelStatus(deps.sql));
  app.post('/api/dining/cup-print/:id/reprint', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) =>
    reprintCupLabel(deps, parse(idParam, req.params).id, req.body, ctxOf(req), log),
  );
  app.post('/api/dining/cup-print/:id/dismiss', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) => dismissCupLabel(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}

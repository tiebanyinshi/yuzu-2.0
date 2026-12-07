// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房打印与防漏单。
//
// · 先登记、后派发：下单的同一个事务里给有出单打印机的档口各插一行厨房单（kitchen_tickets，registerKitchenTickets）——单子下成功就一定有这一行，
//   之后重启、打印机离线、断网都只会晚打。下单的事务不碰打印机的锁。派发任务（dispatchKitchenTickets）跟在每 2 秒的设备心跳后面，
//   把还没交出去的厨房单排好内容、交给那台打印机的按台队列（与结账单同一套：离线、故障进「等打印机恢复」，恢复后按顺序补打）。
// · 厨房单不过期（ZB7）：等打印机恢复多久都不放弃（devices.ts 的 resumeWaitingJobs 不让它过期），只有人点「不用打了」才不打。
// · 缺纸回补（ZB6）：打印机收下了不等于打出来了——某台打印机变成缺纸时，它前 2 分钟内打完的厨房单再排一次，换好纸一起补打，单头写「可能重复」。
// · 发了一半、重启时还在发的（DEVICE_INTERRUPTED）自动重打一次（单头写「上一次可能没打完」）；还不行进横幅等人处理。
// · 横幅（kitchenPrintAlerts，跟着厨房看板 5 秒取一次）：没打出来的厨房单与档口打印机的问题；每张只有「补打」「不用打了」两个键（ZB9）。
// · 档口是全公司一套的分类，打印机按店分：出单打印机配在「门店 + 档口」上（kitchen_station_printers），两家店各配各的（Codex #275 第 1 轮）。
// 锁的顺序（docs/LOCKING.md 第 1、5 节）：厨房单一行（FOR UPDATE）→ 打印机（FOR SHARE，几台按 id 升序）→ 原来的打印任务（FOR UPDATE，
// 与发送线程「打印机 FOR SHARE → 任务」同序，按锁住以后的状态决定取消还是拒绝）→ 插入打印任务与打印记录。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEVICE_ERROR_LABELS, NETWORK_CONNECTIONS, PRINT_PAYLOAD_MAX_BYTES, type DeviceErrorCode, type DeviceStatus } from '@shared/devices';
import { INSTANCE_LABELS } from '@shared/instance';
import {
  KITCHEN_TICKET_SCAN_MS,
  KITCHEN_TICKET_STATE_LABELS,
  KITCHEN_TICKET_STUCK_MS,
  KITCHEN_TICKET_UNSENT_MS,
  kitchenTicketRef,
  PAPER_OUT_LOOKBACK_MS,
  type KitchenPrintAlerts,
  type KitchenPrintReason,
  type KitchenPrinterIssue,
  type KitchenPrinterOption,
  type KitchenTicketAlert,
  type KitchenTicketState,
} from '@shared/kitchen-print';
import { guardAny } from '../auth/guard';
import type { Db, Sql, Tx } from '../db';
import { buildKitchenTicket, kitchenWhere, type KitchenTicketDoc, type KitchenTicketLine } from '../devices/kitchen-slip';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId, runInStore } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { enqueueJob } from './devices';
import { loadSettings } from './settings';

type Log = (msg: string, err: unknown) => void;

// ───────────────────────── 下单时登记 ─────────────────────────

/**
 * 下单的事务里（出品单写完以后）：这一单进了哪几个档口，配了出单打印机的各登记一张厨房单。
 * 打印方式是「本机打印」的不登记（ZB11：厨房单只走网口打印机）。只读档口、设置，不锁打印机。
 */
export async function registerKitchenTickets(tx: Tx, a: { orderNo: string; stationIds: number[]; date: string; at: Date; actorId: number }) {
  const ids = [...new Set(a.stationIds)].sort((x, y) => x - y);
  if (ids.length === 0) return;
  // 这家店（与厨房单 store_id 的默认值同一个 yuzu_store()）给哪几个档口配了出单打印机
  const stations = await tx<{ id: number }[]>`
    SELECT station_id AS id FROM kitchen_station_printers WHERE store_id = yuzu_store() AND station_id IN ${tx(ids)} ORDER BY station_id`;
  if (stations.length === 0) return;
  if ((await loadSettings(tx)).printMode === 'local') return;
  for (const s of stations) {
    await tx`
      INSERT INTO kitchen_tickets (order_no, station_id, business_date, created_by, created_at)
      VALUES (${a.orderNo}, ${s.id}, ${a.date}, ${a.actorId}, ${a.at})`;
  }
}

// ───────────────────────── 排单子的内容 ─────────────────────────

interface TicketRow {
  id: number;
  storeId: number;
  orderNo: string;
  stationId: number;
  stationName: string;
  printerDeviceId: number | null;
  createdBy: number;
  dismissedAt: Date | null;
}

/** 厨房单与它的档口、这家店给档口配的出单打印机（锁的时候 FOR UPDATE OF t） */
const ticketSelect = (db: Db) => db`
  SELECT t.id, t.store_id, t.order_no, t.station_id, s.name AS station_name, sp.device_id AS printer_device_id, t.created_by, t.dismissed_at
  FROM kitchen_tickets t JOIN kitchen_stations s ON s.id = t.station_id
  LEFT JOIN kitchen_station_printers sp ON sp.store_id = t.store_id AND sp.station_id = t.station_id`;

/** 一张厨房单的内容：这一单在这个档口的菜（退了的不打），加上套餐在这个档口单独出的几样。没有可打的返回 null */
export async function kitchenTicketDoc(db: Db, t: Pick<TicketRow, 'storeId' | 'orderNo' | 'stationId' | 'stationName'>, reason: KitchenPrintReason): Promise<KitchenTicketDoc | null> {
  const [head] = await db<{ tagCode: string | null; tableName: string | null; deliverRoom: string; deliverTo: string; guest: string | null; postedBy: string; orderedAt: Date; orderNote: string }[]>`
    SELECT h.code AS tag_code, dt.name AS table_name, k.deliver_room, k.deliver_to,
           coalesce(m.name, nullif(v.guest_label, ''), tm.name, nullif(ts.guest_label, '')) AS guest,
           p.display_name AS posted_by, k.created_at AS ordered_at, k.order_note
    FROM kitchen_items k JOIN staff p ON p.id = k.created_by
    LEFT JOIN visits v ON v.id = k.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN table_sessions ts ON ts.id = k.table_session_id LEFT JOIN dining_tables dt ON dt.id = ts.table_id LEFT JOIN members tm ON tm.id = ts.member_id
    WHERE k.order_no = ${t.orderNo} AND k.store_id = ${t.storeId} ORDER BY k.id LIMIT 1`;
  if (!head) return null;
  const items = await db<{ id: number; name: string; quantity: number; note: string; urgent: boolean; hold: boolean; takeaway: boolean }[]>`
    SELECT k.id, bl.name, k.quantity, k.note, k.urgent, k.hold, k.takeaway
    FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id
    WHERE k.order_no = ${t.orderNo} AND k.store_id = ${t.storeId} AND k.station_id = ${t.stationId} AND k.status <> 'cancelled'
    ORDER BY k.id`;
  const parts = items.length
    ? await db<{ kitchenItemId: number; name: string; quantity: number }[]>`
        SELECT kitchen_item_id, name, quantity FROM kitchen_item_parts
        WHERE kitchen_item_id IN ${db(items.map((i) => i.id))} AND NOT split AND status <> 'cancelled' ORDER BY id`
    : [];
  const splits = await db<{ name: string; quantity: number; comboName: string; note: string; urgent: boolean; hold: boolean; takeaway: boolean }[]>`
    SELECT p.name, p.quantity, bl.name AS combo_name, k.note, k.urgent, k.hold, k.takeaway
    FROM kitchen_item_parts p JOIN kitchen_items k ON k.id = p.kitchen_item_id JOIN bill_lines bl ON bl.id = k.bill_line_id
    WHERE k.order_no = ${t.orderNo} AND k.store_id = ${t.storeId} AND p.split AND p.station_id = ${t.stationId} AND p.status <> 'cancelled'
    ORDER BY p.id`;
  const lines: KitchenTicketLine[] = [
    ...items.map((i) => ({
      name: i.name,
      quantity: i.quantity,
      note: i.note,
      urgent: i.urgent,
      hold: i.hold,
      takeaway: i.takeaway,
      parts: parts.filter((p) => Number(p.kitchenItemId) === Number(i.id)).map((p) => ({ name: p.name, quantity: p.quantity })),
    })),
    ...splits.map((p) => ({ name: p.name, quantity: p.quantity, note: p.note, urgent: p.urgent, hold: p.hold, takeaway: p.takeaway, parts: [], comboOf: p.comboName })),
  ];
  if (lines.length === 0) return null;
  return {
    stationName: t.stationName,
    where: kitchenWhere(head),
    guest: head.guest,
    orderNo: t.orderNo,
    orderedAt: new Date(head.orderedAt),
    postedBy: head.postedBy,
    orderNote: head.orderNote,
    reason,
    lines,
  };
}

// ───────────────────────── 交给打印机 ─────────────────────────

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
  options: { paperWidth?: 58 | 80 };
  name: string;
}

/** 锁几台打印机（FOR SHARE，id 升序：与改设备的 FOR UPDATE 串行，几张单子同时派发互不挡） */
async function sharePrinters(tx: Tx, ids: number[]): Promise<Map<number, PrinterRow>> {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (sorted.length === 0) return new Map();
  const rows = await tx<PrinterRow[]>`
    SELECT id, store_id, kind, enabled, connection, host, port, status, status_code, options, name FROM devices WHERE id IN ${tx(sorted)} ORDER BY id FOR SHARE`;
  return new Map(rows.map((r) => [Number(r.id), r]));
}

/** 这台打印机现在能不能收厨房单：不能的说为什么（派发任务跳过、横幅里写；人点补打时报错） */
function printerProblem(d: PrinterRow | undefined, storeId: number): string | null {
  if (!d || Number(d.storeId) !== storeId) return '打印机不存在';
  if (!d.enabled) return DEVICE_ERROR_LABELS.DEVICE_DISABLED;
  if (d.kind !== 'printer') return '厨房单只能打到小票打印机';
  if (!NETWORK_CONNECTIONS.includes(d.connection as never) || !d.host || !d.port) return DEVICE_ERROR_LABELS.DEVICE_NOT_CONFIGURED;
  return null;
}

/**
 * 给一张厨房单建一次打印（事务里，厨房单已锁、打印机已 FOR SHARE）：排好内容、插打印任务与打印记录。
 * 打印机离线、故障的直接进「等打印机恢复」。返回要交给发送队列的任务（等恢复的由心跳补打，不用交）
 */
async function insertPrint(
  tx: Tx,
  deps: Deps,
  t: TicketRow,
  d: PrinterRow,
  reason: KitchenPrintReason,
  by: { staffId: number | null; clientKey?: string },
): Promise<{ jobId: number; deviceId: number; queued: boolean } | null> {
  const doc = await kitchenTicketDoc(tx, t, reason);
  if (!doc) return null;
  const payload = buildKitchenTicket(doc, {
    instanceLabel: INSTANCE_LABELS[deps.config.instance],
    production: deps.config.instance === 'prod',
    timeZone: deps.config.timezone,
    paperWidth: d.options.paperWidth === 58 ? 58 : 80,
  });
  if (payload.length > PRINT_PAYLOAD_MAX_BYTES) throw unprocessable('PRINT_TOO_LONG', '这张厨房单太长，打不到小票机上');
  const waiting = d.status === 'offline' || d.status === 'error';
  const waitCode: DeviceErrorCode | null = waiting ? (d.statusCode ?? (d.status === 'offline' ? 'DEVICE_OFFLINE' : 'DEVICE_FAULT')) : null;
  const label = `厨房单 ${t.stationName} ${doc.where}`.slice(0, 60);
  const [job] = await tx<{ id: number }[]>`
    INSERT INTO device_jobs (store_id, device_id, kind, status, client_key, created_by, doc_ref, doc_label, payload, first_waited_at, wait_code)
    VALUES (${t.storeId}, ${d.id}, 'kitchen_ticket', ${waiting ? 'waiting' : 'queued'}, ${by.clientKey ?? randomUUID()}, ${by.staffId ?? t.createdBy},
            ${kitchenTicketRef(t.id)}, ${label}, ${payload}, ${waiting ? tx`now()` : null}, ${waitCode})
    RETURNING id`;
  await tx`INSERT INTO kitchen_ticket_prints (ticket_id, job_id, reason, created_by) VALUES (${t.id}, ${job!.id}, ${reason}, ${by.staffId})`;
  return { jobId: Number(job!.id), deviceId: Number(d.id), queued: !waiting };
}

/** 最近一次打印与它的打印任务 */
async function latestPrint(db: Db, ticketId: number) {
  const [row] = await db<{ printId: number; reason: KitchenPrintReason; jobId: number; deviceId: number; status: string }[]>`
    SELECT p.id AS print_id, p.reason, j.id AS job_id, j.device_id, j.status
    FROM kitchen_ticket_prints p JOIN device_jobs j ON j.id = p.job_id WHERE p.ticket_id = ${ticketId} ORDER BY p.id DESC LIMIT 1`;
  return row ?? null;
}

interface Candidate {
  ticketId: number;
  storeId: number;
  reason: Exclude<KitchenPrintReason, 'manual'>;
  /** 找到它时最近一次打印是哪一条（第一次打的为空）：事务里核对没变才打，别人刚处理过的不重复 */
  latestPrintId: number | null;
  /** 补打打回上一次那台；第一次打按档口现在配的 */
  deviceId: number | null;
}

/** 还有可打的菜（没全退）：这个档口的菜，或套餐在这个档口单独出的 */
const liveSql = (db: Db) => db`
  (EXISTS (SELECT 1 FROM kitchen_items k WHERE k.order_no = t.order_no AND k.store_id = t.store_id AND k.station_id = t.station_id AND k.status <> 'cancelled')
   OR EXISTS (SELECT 1 FROM kitchen_item_parts p JOIN kitchen_items k ON k.id = p.kitchen_item_id
              WHERE k.order_no = t.order_no AND k.store_id = t.store_id AND p.split AND p.station_id = t.station_id AND p.status <> 'cancelled'))`;

/** 一页最多几张：不能派发的（打印机停用、没配好）不进候选，每一轮按厨房单 id 往后翻页扫完，不会被同一批旧单占满 */
export const KITCHEN_DISPATCH_PAGE = 200;
/** 一轮最多翻几页（2 秒一轮；正常一页都用不满） */
const KITCHEN_DISPATCH_MAX_PAGES = 20;

/**
 * 打印机现在能收厨房单（与 printerProblem 同一套条件，事务里锁住以后还会再核对一遍）：
 * 停用的、不是小票机、没配好地址的、不是这家店的不进候选——不然它们每一轮都被选中又被跳过，占满一页，后面的单子轮不到（Codex #275 第 1 轮）。
 * 离线、缺纸照样进：交给打印机的「等恢复」队列。
 */
const printerReady = (db: Db) => db`
  (d.enabled AND d.kind = 'printer' AND d.connection IN ${db([...NETWORK_CONNECTIONS])} AND d.host IS NOT NULL AND d.port IS NOT NULL AND d.store_id = t.store_id)`;

/** 派发任务要处理的一页（厨房单 id 大于 after）：还没交出去的、缺纸回补的、上次没打完要自动重打的（只看最近 24 小时下的单） */
async function findCandidates(sql: Sql, now: Date, after: number, limit: number): Promise<Candidate[]> {
  const since = new Date(now.getTime() - KITCHEN_TICKET_SCAN_MS);
  const rows = await sql<{ ticketId: number; storeId: number; latestPrintId: number | null; deviceId: number; reason: Exclude<KitchenPrintReason, 'manual'> }[]>`
    WITH latest AS (
      SELECT DISTINCT ON (p.ticket_id) p.ticket_id, p.id, p.reason, p.job_id
      FROM kitchen_ticket_prints p JOIN kitchen_tickets t ON t.id = p.ticket_id
      WHERE t.id > ${after} AND t.created_at > ${since} AND t.dismissed_at IS NULL
      ORDER BY p.ticket_id, p.id DESC)
    SELECT * FROM (
      -- 还没交出去的：交给这家店给档口配的那台
      SELECT t.id AS ticket_id, t.store_id, NULL::bigint AS latest_print_id, sp.device_id, 'first' AS reason
      FROM kitchen_tickets t
      JOIN kitchen_station_printers sp ON sp.store_id = t.store_id AND sp.station_id = t.station_id
      JOIN devices d ON d.id = sp.device_id
      WHERE t.id > ${after} AND t.created_at > ${since} AND t.dismissed_at IS NULL AND ${printerReady(sql)}
        AND NOT EXISTS (SELECT 1 FROM kitchen_ticket_prints p WHERE p.ticket_id = t.id) AND ${liveSql(sql)}
      UNION ALL
      -- 打过的：补打打回上一次那台
      SELECT l.ticket_id, t.store_id, l.id AS latest_print_id, j.device_id,
             CASE
               -- 发了一半、重启时还在发的：自动重打一次（上一次就是自动重打的不再打，等人处理）
               WHEN j.status = 'failed' AND j.error_code = 'DEVICE_INTERRUPTED' AND l.reason <> 'interrupted' THEN 'interrupted'
               -- 这台打印机现在缺纸，而这张是缺纸前 2 分钟以来打完的（含心跳发现缺纸时正在发、之后才发完的）：可能还在打印机里没出来
               WHEN j.status = 'done' AND d.status = 'error' AND d.status_code = 'DEVICE_PAPER_OUT'
                    AND j.finished_at > d.status_changed_at - make_interval(secs => ${PAPER_OUT_LOOKBACK_MS / 1000})
                 THEN 'paper_out'
             END AS reason
      FROM latest l JOIN kitchen_tickets t ON t.id = l.ticket_id JOIN device_jobs j ON j.id = l.job_id JOIN devices d ON d.id = j.device_id
      WHERE ${printerReady(sql)} AND ${liveSql(sql)}) x
    WHERE reason IS NOT NULL
    ORDER BY ticket_id LIMIT ${limit}`;
  return rows.map((r) => ({
    ticketId: Number(r.ticketId),
    storeId: Number(r.storeId),
    reason: r.reason,
    latestPrintId: r.latestPrintId === null ? null : Number(r.latestPrintId),
    deviceId: Number(r.deviceId),
  }));
}

/** 处理一张：锁住厨房单，核对还是那个情况（没被点「不用打了」、最近一次打印没变），再交给打印机 */
async function dispatchOne(deps: Deps, c: Candidate): Promise<{ jobId: number; deviceId: number; queued: boolean } | null> {
  return deps.sql.begin(async (tx) => {
    const [t] = await tx<TicketRow[]>`${ticketSelect(tx)} WHERE t.id = ${c.ticketId} FOR UPDATE OF t`;
    if (!t || t.dismissedAt !== null) return null;
    const latest = await latestPrint(tx, t.id);
    if ((latest?.printId ?? null) !== c.latestPrintId) return null;
    if ((await loadSettings(tx)).printMode === 'local') return null;
    const deviceId = c.reason === 'first' ? t.printerDeviceId : c.deviceId;
    if (deviceId === null) return null;
    const printers = await sharePrinters(tx, [deviceId]);
    const d = printers.get(Number(deviceId));
    // 打印机不能用的（停用了、没配好）：不建任务，横幅里写为什么，等人处理
    if (printerProblem(d, Number(t.storeId))) return null;
    return insertPrint(tx, deps, t, d!, c.reason, { staffId: null });
  });
}

/**
 * 派发任务（跟在每 2 秒的设备心跳后面）：还没交出去的厨房单交给打印机，缺纸回补、上次没打完的自动再排一次。
 * 一张出错不挡别的；按厨房单 id 升序（下单的先后）交，同一台打印机按交的顺序打。
 */
export async function dispatchKitchenTickets(deps: Deps, opts: { now?: Date; log?: Log; pageSize?: number } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const pageSize = opts.pageSize ?? KITCHEN_DISPATCH_PAGE;
  let made = 0;
  let after = 0;
  for (let page = 0; page < KITCHEN_DISPATCH_MAX_PAGES; page += 1) {
    const list = await findCandidates(deps.sql, now, after, pageSize);
    for (const c of list) {
      try {
        const r = await runInStore(c.storeId, () => dispatchOne(deps, c));
        if (r) {
          made += 1;
          if (r.queued) enqueueJob(deps, r.jobId, r.deviceId, opts.log);
        }
      } catch (error) {
        opts.log?.(`厨房单 ${c.ticketId} 派发失败，2 秒后再试`, error);
      }
    }
    // 这一页里没派成的（别人刚处理过、打印方式是本机打印……）不挡后面的：接着往后翻
    if (list.length < pageSize) break;
    after = list[list.length - 1]!.ticketId;
  }
  return made;
}

// ───────────────────────── 横幅 ─────────────────────────

/** 厨房屏、后厨总览顶上的横幅：没打出来的厨房单、档口打印机的问题（当前门店；跟着看板 5 秒取一次） */
export async function kitchenPrintAlerts(db: Db, now = new Date()): Promise<KitchenPrintAlerts> {
  const storeId = currentStoreId();
  const since = new Date(now.getTime() - KITCHEN_TICKET_SCAN_MS);
  const stationPrinters = await db<{ stationName: string; deviceId: number; name: string; enabled: boolean; status: DeviceStatus; statusCode: DeviceErrorCode | null }[]>`
    SELECT s.name AS station_name, d.id AS device_id, d.name, d.enabled, d.status, d.status_code
    FROM kitchen_station_printers sp JOIN kitchen_stations s ON s.id = sp.station_id JOIN devices d ON d.id = sp.device_id
    WHERE s.active AND sp.store_id = ${storeId} ORDER BY s.sort_order, s.id`;
  const localMode = stationPrinters.length > 0 && (await loadSettings(db)).printMode === 'local';
  const issues = new Map<number, KitchenPrinterIssue>();
  for (const p of stationPrinters) {
    const bad = !p.enabled || p.status !== 'online';
    if (!bad) continue;
    const id = Number(p.deviceId);
    const cur = issues.get(id);
    if (cur) cur.stations.push(p.stationName);
    else {
      const label = !p.enabled ? '已停用' : p.statusCode ? DEVICE_ERROR_LABELS[p.statusCode] : p.status === 'offline' ? '离线' : p.status === 'error' ? '故障' : '状态未知';
      issues.set(id, { deviceId: id, name: p.name, status: p.enabled ? p.status : 'disabled', code: p.statusCode, label, stations: [p.stationName] });
    }
  }
  const rows = await db<
    {
      ticketId: number;
      orderNo: string;
      stationId: number;
      stationName: string;
      createdAt: Date;
      prints: number;
      jobStatus: string | null;
      jobCreatedAt: Date | null;
      waitCode: DeviceErrorCode | null;
      errorCode: DeviceErrorCode | null;
      deviceId: number | null;
      deviceName: string | null;
      storeId: number;
      printerDeviceId: number | null;
    }[]
  >`
    SELECT t.id AS ticket_id, t.order_no, t.station_id, s.name AS station_name, t.created_at, t.store_id, sp.device_id AS printer_device_id,
           (SELECT count(*) FROM kitchen_ticket_prints p WHERE p.ticket_id = t.id)::int AS prints,
           j.status AS job_status, j.created_at AS job_created_at, j.wait_code, j.error_code, j.device_id, d.name AS device_name
    FROM kitchen_tickets t JOIN kitchen_stations s ON s.id = t.station_id
    LEFT JOIN kitchen_station_printers sp ON sp.store_id = t.store_id AND sp.station_id = t.station_id
    LEFT JOIN LATERAL (SELECT job_id FROM kitchen_ticket_prints p WHERE p.ticket_id = t.id ORDER BY p.id DESC LIMIT 1) lp ON true
    LEFT JOIN device_jobs j ON j.id = lp.job_id LEFT JOIN devices d ON d.id = j.device_id
    WHERE t.store_id = ${storeId} AND t.created_at > ${since} AND t.dismissed_at IS NULL AND ${liveSql(db)}
      AND (j.id IS NULL OR j.status IN ('waiting', 'failed', 'canceled', 'queued', 'sending'))
    ORDER BY t.id`;
  const tickets: KitchenTicketAlert[] = [];
  for (const r of rows) {
    let state: KitchenTicketState;
    if (r.jobStatus === null) {
      if (now.getTime() - new Date(r.createdAt).getTime() < KITCHEN_TICKET_UNSENT_MS) continue;
      state = 'unsent';
    } else if (r.jobStatus === 'queued' || r.jobStatus === 'sending') {
      if (now.getTime() - new Date(r.jobCreatedAt!).getTime() < KITCHEN_TICKET_STUCK_MS) continue;
      state = 'stuck';
    } else state = r.jobStatus as KitchenTicketState;
    const code = state === 'waiting' ? r.waitCode : state === 'failed' ? r.errorCode : null;
    const doc = await kitchenTicketDoc(db, { storeId: Number(r.storeId), orderNo: r.orderNo, stationId: Number(r.stationId), stationName: r.stationName }, 'first');
    if (!doc) continue;
    const why =
      state === 'unsent'
        ? localMode
          ? '打印方式是本机打印'
          : r.printerDeviceId === null
            ? '档口已经不出纸单'
            : (issues.get(Number(r.printerDeviceId))?.label ?? '打印机还没准备好')
        : code
          ? DEVICE_ERROR_LABELS[code]
          : null;
    tickets.push({
      ticketId: Number(r.ticketId),
      orderNo: r.orderNo,
      stationId: Number(r.stationId),
      stationName: r.stationName,
      where: doc.where,
      dishes: doc.lines.length,
      portions: doc.lines.reduce((s, l) => s + l.quantity, 0),
      createdAt: new Date(r.createdAt).toISOString(),
      state,
      code,
      detail: [KITCHEN_TICKET_STATE_LABELS[state] + (why ? `（${why}）` : ''), r.deviceName].filter(Boolean).join(' · '),
      deviceId: r.deviceId === null ? null : Number(r.deviceId),
      deviceName: r.deviceName,
      prints: r.prints,
    });
  }
  const targets = tickets.length ? (await kitchenPrinterOptions(db)).filter((d) => d.enabled && d.status === 'online').map((d) => ({ id: Number(d.id), name: d.name })) : [];
  return { localMode, printers: [...issues.values()], tickets, targets };
}

// ───────────────────────── 补打、不用打了 ─────────────────────────

const ReprintInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 打到哪台：不带为上一次那台（没打过的为档口配的） */
  deviceId: z.number().int().positive().optional(),
});

async function lockTicket(tx: Tx, id: number): Promise<TicketRow> {
  const [t] = await tx<TicketRow[]>`${ticketSelect(tx)} WHERE t.id = ${id} AND t.store_id = ${currentStoreId()} FOR UPDATE OF t`;
  if (!t) throw notFound('这张厨房单不存在');
  return t;
}

/**
 * 人点补打、「不用打了」时处理上一次的打印任务（打印机已 FOR SHARE）：锁住任务行、按锁住以后的状态决定——
 * 排着、等恢复的取消（取消不到一行就报错，不另打一张）；正在发的拒绝（发送线程先锁了任务、改成发送中的，补打就会多出一张）。
 * 发送线程的顺序是「打印机 FOR SHARE → 任务 FOR UPDATE」，这里同序（Codex #275 第 1 轮）。
 */
async function settleLatestJob(tx: Tx, jobId: number, staffId: number, busy: string) {
  const [j] = await tx<{ status: string }[]>`SELECT status FROM device_jobs WHERE id = ${jobId} FOR UPDATE`;
  if (j?.status === 'sending') throw conflict('TICKET_PRINTING', busy);
  if (j?.status !== 'queued' && j?.status !== 'waiting') return;
  const done = await tx`UPDATE device_jobs SET status = 'canceled', canceled_by = ${staffId}, finished_at = now() WHERE id = ${jobId} AND status IN ('queued', 'waiting') RETURNING id`;
  if (done.length !== 1) throw conflict('TICKET_PRINTING', busy);
}

/** 人点「补打」（ZB9）：同一个操作编号只打一张；正在发送的不能补（锁住任务以后看）；排着、等恢复的那一次先取消，再按选的打印机打 */
export async function reprintKitchenTicket(deps: Deps, id: number, raw: unknown, ctx: OpContext, log?: Log) {
  const input = parse(ReprintInput, raw);
  // 同一个编号原样重提返回成功、不多打；用在别的厨房单、改打到别台的拒绝
  const replay = async (db: Db) => {
    const [j] = await db<{ id: number; docRef: string | null; deviceId: number }[]>`SELECT id, doc_ref, device_id FROM device_jobs WHERE client_key = ${input.clientKey}`;
    if (!j) return null;
    if (j.docRef !== kitchenTicketRef(id) || (input.deviceId !== undefined && Number(j.deviceId) !== input.deviceId)) {
      throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一个打印任务，请刷新页面后重试');
    }
    return Number(j.id);
  };
  if ((await replay(deps.sql)) !== null) return { ok: true as const };
  const made = await deps.sql.begin(async (tx) => {
    const t = await lockTicket(tx, id);
    if ((await replay(tx)) !== null) return null;
    if (t.dismissedAt !== null) throw conflict('TICKET_DISMISSED', '这张已经点过「不用打了」');
    if ((await loadSettings(tx)).printMode === 'local') throw unprocessable('PRINT_MODE_LOCAL', DEVICE_ERROR_LABELS.PRINT_MODE_LOCAL);
    const latest = await latestPrint(tx, t.id);
    const target = input.deviceId ?? latest?.deviceId ?? t.printerDeviceId;
    if (!target) throw unprocessable('DEVICE_NOT_CONFIGURED', '这个档口没配出单打印机，请选一台打印机');
    const printers = await sharePrinters(tx, latest ? [Number(target), Number(latest.deviceId)] : [Number(target)]);
    const problem = printerProblem(printers.get(Number(target)), Number(t.storeId));
    if (problem) throw unprocessable('DEVICE_UNAVAILABLE', problem);
    if (latest) await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张正在打，等打完（或没打成）再看');
    const r = await insertPrint(tx, deps, t, printers.get(Number(target))!, 'manual', { staffId: ctx.actor.id, clientKey: input.clientKey });
    if (!r) throw conflict('TICKET_EMPTY', '这张单上的菜都退了，不用再打');
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'kitchen_ticket_reprint',
      targetType: 'kitchen_ticket',
      targetId: t.id,
      detail: { orderNo: t.orderNo, station: t.stationName, deviceId: r.deviceId, jobId: r.jobId },
      ip: ctx.ip,
    });
    return r;
  });
  if (made?.queued) enqueueJob(deps, made.jobId, made.deviceId, log);
  return { ok: true as const };
}

const DismissInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

/**
 * 「不用打了」（厨房已照屏做了）：带操作编号，同一个编号原样重提照样成功，用在别的厨房单拒绝；
 * 只记一次（别人先点过的也算成功）；排着、等恢复的那一次一起取消，正在发的不让点（锁住任务以后看）。
 */
export async function dismissKitchenTicket(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(DismissInput, raw);
  await deps.sql.begin(async (tx) => {
    const t = await lockTicket(tx, id);
    const [used] = await tx<{ id: number }[]>`SELECT id FROM kitchen_tickets WHERE dismissed_key = ${input.clientKey}`;
    if (used && Number(used.id) !== Number(t.id)) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一张厨房单，请刷新页面后重试');
    if (t.dismissedAt !== null) return;
    const latest = await latestPrint(tx, t.id);
    if (latest) {
      await sharePrinters(tx, [Number(latest.deviceId)]);
      // 正在发的不让点：发不成会回到「等打印机恢复」，记了「不用打了」却照样打出来
      await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张正在打，等打完（或没打成）再点「不用打了」');
    }
    await tx`UPDATE kitchen_tickets SET dismissed_by = ${ctx.actor.id}, dismissed_at = now(), dismissed_key = ${input.clientKey} WHERE id = ${t.id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'kitchen_ticket_dismissed',
      targetType: 'kitchen_ticket',
      targetId: t.id,
      detail: { orderNo: t.orderNo, station: t.stationName },
      ip: ctx.ip,
    });
  });
  return { ok: true as const };
}

// ───────────────────────── 后台：档口的出单打印机 ─────────────────────────

/** 后台档口页可以选的出单打印机：当前门店的小票打印机（网口、打印服务器接的） */
export async function kitchenPrinterOptions(db: Db): Promise<KitchenPrinterOption[]> {
  return db<KitchenPrinterOption[]>`
    SELECT id, code, name, area, enabled, status, status_code FROM devices
    WHERE store_id = ${currentStoreId()} AND kind = 'printer' AND connection IN ${db([...NETWORK_CONNECTIONS])} ORDER BY area, code`;
}

/** 档口改出单打印机时核对：当前门店的、能用的小票打印机（停用的不让选） */
export async function assertStationPrinter(tx: Tx, deviceId: number | null) {
  if (deviceId === null) return;
  const [d] = await tx<{ kind: string; enabled: boolean; connection: string }[]>`
    SELECT kind, enabled, connection FROM devices WHERE id = ${deviceId} AND store_id = ${currentStoreId()}`;
  if (!d) throw notFound('打印机不存在，请刷新后重试');
  if (d.kind !== 'printer' || !NETWORK_CONNECTIONS.includes(d.connection as never)) throw unprocessable('DEVICE_UNSUPPORTED', '出单打印机要选网口或打印服务器接的小票打印机');
  if (!d.enabled) throw unprocessable('DEVICE_DISABLED', '这台打印机已停用，请先在「设备」里启用');
}

export function registerKitchenPrintRoutes(app: FastifyInstance, deps: Deps) {
  const log: Log = (msg, err) => app.log.error({ err }, msg);
  // 横幅跟着厨房看板（/api/kitchen 的 print）取，不另开接口
  app.post('/api/kitchen/tickets/:id/reprint', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) =>
    reprintKitchenTicket(deps, parse(idParam, req.params).id, req.body, ctxOf(req), log),
  );
  app.post('/api/kitchen/tickets/:id/dismiss', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) =>
    dismissKitchenTicket(deps, parse(idParam, req.params).id, req.body, ctxOf(req)),
  );
}

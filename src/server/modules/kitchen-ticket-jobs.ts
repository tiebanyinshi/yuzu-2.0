// 厨房单（kitchen-print.ts）与水吧杯贴（cup-label-print.ts）出纸的共用步骤：选打印机、锁打印机、建一次打印、补打前处理上一次、按页派发。
// 登记表、排版与补打的规则各在自己的模块。锁的顺序见 docs/LOCKING.md 第 1、5 节。

import { randomUUID } from 'node:crypto';
import { DEVICE_ERROR_LABELS, isWebUsbPrinter, NETWORK_CONNECTIONS, type DeviceErrorCode, type DeviceOptions, type DeviceStatus } from '@shared/devices';
import type { KitchenPrinterOption } from '@shared/kitchen-print';
import type { Db, Tx } from '../db';
import type { Deps } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId, runInStore } from '../lib/store-context';
import { enqueueJob } from './devices';

/** 一种单子：打印任务的种类、打印记录表、出在哪种打印机上，以及提示里的叫法 */
export const KITCHEN_SLIP = {
  name: '厨房单',
  job: 'kitchen_ticket',
  prints: 'kitchen_ticket_prints',
  printer: 'printer',
  printerName: '打印机',
  wrongKind: '厨房单只能打到小票打印机',
  unsupported: '出单打印机要选网口或打印服务器接的小票打印机',
} as const;
export const CUP_LABEL = {
  name: '杯贴',
  job: 'cup_label',
  prints: 'cup_label_prints',
  printer: 'label_printer',
  printerName: '标签机',
  wrongKind: '杯贴只能打到标签打印机',
  unsupported: '杯贴要选网口或打印服务器接的标签打印机',
} as const;
type Slip = typeof KITCHEN_SLIP | typeof CUP_LABEL;

export type PrintLog = (msg: string, err: unknown) => void;
/** 建好的一次打印：queued 的要交给发送队列（WebUSB 直连机留在队列由浏览器拉取）；等打印机恢复的由心跳补打，不用交 */
export type SlipJob = { jobId: number; deviceId: number; queued: boolean; webusb?: boolean };

export interface SlipPrinter {
  id: number;
  storeId: number;
  kind: string;
  enabled: boolean;
  connection: string;
  host: string | null;
  port: number | null;
  status: DeviceStatus;
  statusCode: DeviceErrorCode | null;
  options: DeviceOptions;
  name: string;
}

const allowsWebUsb = (slip: Slip) => slip.printer === 'printer';

/** 后台可以选的出单打印机：当前门店的、这一种的（网口、打印服务器接的，小票机还支持吧台页绑定的浏览器 WebUSB 直连机） */
export async function slipPrinterOptions(db: Db, slip: Slip): Promise<KitchenPrinterOption[]> {
  const rows = await db<(Omit<KitchenPrinterOption, 'webusb'> & { connection: string; options: DeviceOptions })[]>`
    SELECT id, code, name, area, enabled, status, status_code, connection, options FROM devices
    WHERE store_id = ${currentStoreId()} AND kind = ${slip.printer}
      AND (connection IN ${db([...NETWORK_CONNECTIONS])}
           OR (${allowsWebUsb(slip)} AND connection = 'none' AND coalesce((options->>'webusb')::boolean, false)))
      AND NOT (options ? 'archived') AND options #>> '{registry,pending}' IS NULL ORDER BY area, code`;
  return rows.map(({ connection, options, ...r }) => (connection === 'none' && options.webusb ? { ...r, webusb: true } : r));
}

/** 后台选打印机时核对：当前门店的、启用的（停用的不让选）、网口/打印服务器或浏览器 WebUSB 直连的这一种打印机 */
export async function assertSlipPrinter(tx: Tx, slip: Slip, deviceId: number) {
  const [d] = await tx<{ kind: string; enabled: boolean; connection: string; options: DeviceOptions }[]>`
    SELECT kind, enabled, connection, options FROM devices WHERE id = ${deviceId} AND store_id = ${currentStoreId()} FOR SHARE`;
  if (!d) throw notFound(`${slip.printerName}不存在，请刷新后重试`);
  const validConn = NETWORK_CONNECTIONS.includes(d.connection as never) || (allowsWebUsb(slip) && isWebUsbPrinter(d));
  if (d.kind !== slip.printer || !validConn) throw unprocessable('DEVICE_UNSUPPORTED', slip.unsupported);
  if (!d.enabled) throw unprocessable('DEVICE_DISABLED', `这台${slip.printerName}已停用，请先在「设备」里启用`);
}

/** 锁几台打印机（FOR SHARE，id 升序：与改设备的 FOR UPDATE 串行，几张单子同时派发互不挡） */
export async function shareSlipPrinters(tx: Tx, ids: number[]): Promise<Map<number, SlipPrinter>> {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (sorted.length === 0) return new Map();
  const rows = await tx<SlipPrinter[]>`
    SELECT id, store_id, kind, enabled, connection, host, port, status, status_code, options, name FROM devices WHERE id IN ${tx(sorted)} ORDER BY id FOR SHARE`;
  return new Map(rows.map((r) => [Number(r.id), r]));
}

/** 这台现在能不能收这种单：不能的说为什么（派发跳过、横幅与吧台页里写；人点补打时报错）。离线、缺纸照样收（进「等打印机恢复」） */
export function slipPrinterProblem(slip: Slip, d: (Omit<SlipPrinter, 'options'> & { options?: DeviceOptions }) | undefined, storeId: number): string | null {
  if (!d || Number(d.storeId) !== storeId) return `${slip.printerName}不存在`;
  if (!d.enabled) return DEVICE_ERROR_LABELS.DEVICE_DISABLED;
  if (d.kind !== slip.printer) return slip.wrongKind;
  if (allowsWebUsb(slip) && isWebUsbPrinter(d)) return null;
  if (!NETWORK_CONNECTIONS.includes(d.connection as never) || !d.host || !d.port) return DEVICE_ERROR_LABELS.DEVICE_NOT_CONFIGURED;
  return null;
}

/** 给一张单插打印任务与打印记录（单子已锁、打印机已 FOR SHARE）：打印机离线、故障的直接进「等打印机恢复」 */
export async function insertSlipPrint(
  tx: Tx,
  slip: Slip,
  t: { id: number; storeId: number; createdBy: number },
  d: SlipPrinter,
  doc: { ref: string; label: string; payload: Buffer; reason: string },
  by: { staffId: number | null; clientKey?: string },
): Promise<SlipJob> {
  const waiting = d.status === 'offline' || d.status === 'error';
  const waitCode: DeviceErrorCode | null = waiting ? (d.statusCode ?? (d.status === 'offline' ? 'DEVICE_OFFLINE' : 'DEVICE_FAULT')) : null;
  const [job] = await tx<{ id: number }[]>`
    INSERT INTO device_jobs (store_id, device_id, kind, status, client_key, created_by, doc_ref, doc_label, payload, first_waited_at, wait_code)
    VALUES (${t.storeId}, ${d.id}, ${slip.job}, ${waiting ? 'waiting' : 'queued'}, ${by.clientKey ?? randomUUID()}, ${by.staffId ?? t.createdBy},
            ${doc.ref}, ${doc.label.slice(0, 60)}, ${doc.payload}, ${waiting ? tx`now()` : null}, ${waitCode})
    RETURNING id`;
  await tx`INSERT INTO ${tx(slip.prints)} (ticket_id, job_id, reason, created_by) VALUES (${t.id}, ${job!.id}, ${doc.reason}, ${by.staffId})`;
  return { jobId: Number(job!.id), deviceId: Number(d.id), queued: !waiting, webusb: isWebUsbPrinter(d) };
}

/** 最近一次打印与它的打印任务 */
export async function latestSlipPrint(db: Db, slip: Slip, ticketId: number) {
  const [row] = await db<{ printId: number; jobId: number; deviceId: number; status: string }[]>`
    SELECT p.id AS print_id, j.id AS job_id, j.device_id, j.status
    FROM ${db(slip.prints)} p JOIN device_jobs j ON j.id = p.job_id WHERE p.ticket_id = ${ticketId} ORDER BY p.id DESC LIMIT 1`;
  return row ? { printId: Number(row.printId), jobId: Number(row.jobId), deviceId: Number(row.deviceId), status: row.status } : null;
}

/**
 * 人点补打、「不用打了」时处理上一次的打印任务（打印机已 FOR SHARE）：锁住任务行、按锁住以后的状态决定——
 * 排着、等恢复的取消（取消不到一行就报错，不另打一张）；正在发的拒绝（发送线程先锁了任务、改成发送中的，补打就会多出一张）。
 * 发送线程的顺序是「打印机 FOR SHARE → 任务 FOR UPDATE」，这里同序（Codex #275 第 1 轮）。
 */
export async function settleLatestJob(tx: Tx, jobId: number, staffId: number, busy: string) {
  const [j] = await tx<{ status: string }[]>`SELECT status FROM device_jobs WHERE id = ${jobId} FOR UPDATE`;
  if (j?.status === 'sending') throw conflict('TICKET_PRINTING', busy);
  if (j?.status !== 'queued' && j?.status !== 'waiting') return;
  const done = await tx`UPDATE device_jobs SET status = 'canceled', canceled_by = ${staffId}, finished_at = now() WHERE id = ${jobId} AND status IN ('queued', 'waiting') RETURNING id`;
  if (done.length !== 1) throw conflict('TICKET_PRINTING', busy);
}

/** 一页最多几张；一轮最多翻几页（2 秒一轮；正常一页都用不满） */
const DISPATCH_PAGE = 200;
const DISPATCH_MAX_PAGES = 20;
export type DispatchOptions = { now?: Date; log?: PrintLog; pageSize?: number };

/**
 * 一轮派发：按单子 id 升序（下单的先后）往后翻页取候选（find 给出 id 大于 after 的一页），各在自己的门店里处理，同一台打印机按交的顺序打。
 * 一张出错不挡别的；一页里没派成的（别人刚处理过、打印方式是本机打印……）不挡后面的，接着往后翻。返回建了几次打印
 */
export async function dispatchSlips<C extends { ticketId: number; storeId: number }>(
  deps: Deps,
  slip: Slip,
  opts: DispatchOptions,
  find: (now: Date, after: number, limit: number) => Promise<C[]>,
  dispatch: (c: C, now: Date) => Promise<SlipJob | null>,
): Promise<number> {
  const now = opts.now ?? new Date();
  const pageSize = opts.pageSize ?? DISPATCH_PAGE;
  let made = 0;
  let after = 0;
  for (let page = 0; page < DISPATCH_MAX_PAGES; page += 1) {
    const list = await find(now, after, pageSize);
    for (const c of list) {
      try {
        const r = await runInStore(c.storeId, () => dispatch(c, now));
        if (r) {
          made += 1;
          if (r.queued && !r.webusb) enqueueJob(deps, r.jobId, r.deviceId, opts.log);
        }
      } catch (error) {
        opts.log?.(`${slip.name} ${c.ticketId} 派发失败，2 秒后再试`, error);
      }
    }
    if (list.length < pageSize) break;
    after = list[list.length - 1]!.ticketId;
  }
  return made;
}

// 水吧 / 果吧谷歌浏览器 WebUSB 直连出单（店主 2026-12-31 方案一）：
// 商米 D3 等安卓终端暂不便安装柚子门店 App 时，由吧台页（/crm/new/bar）的 Chrome 网页经 WebUSB 直连爱普生 TM-T83III 等 USB 小票机：
//   1. 绑定（POST /api/kitchen/webusb/bind）：按本浏览器持久化 clientId 自动建/改一台本机 WebUSB 小票机（connection = 'none', options.webusb = true），
//      勾选本机负责的水吧/果吧档口（kitchen_station_printers）及可选「包房/平板水吧果吧总单」（settings['bar_master_printer:<store>']）；
//   2. 轮询拉单与心跳（POST /api/kitchen/webusb/poll）：每 2 秒上报 USB 在线状态、推进未派发的厨房单、唤醒等恢复队列，并按 FIFO 一次领 1 张打印任务返回 ESC/POS Base64；
//   3. 回执（POST /api/kitchen/webusb/ack）：写 USB 成功后标 done；写之前发现断线退回 waiting 等重连自动补打；写到一半中断标 DEVICE_INTERRUPTED 走厨房单自动补打 1 次。
// 加锁顺序（docs/LOCKING.md 第 5 节）：
//   · bind：lockOpKey → lockDeviceLinks（yuzu.devices.links）→ yuzu.webusb.bind 门店咨询锁 → 水吧/果吧档口（kitchen_stations id 升序 FOR NO KEY UPDATE）
//     → 本店这些档口的出单配置（kitchen_station_printers FOR UPDATE）→ 送房总单设置（settings['bar_master_printer:<store>'] FOR UPDATE）→ 设备行（devices FOR UPDATE）；
//   · poll / ack：设备行（FOR SHARE / 心跳独立短事务 FOR UPDATE）→ 打印任务行（device_jobs FOR UPDATE）。全局严格单向无环。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEVICE_ERROR_LABELS, isDeviceErrorCode, isWebUsbPrinter, type DeviceErrorCode, type DeviceJobKind, type DeviceOptions, type DeviceStatus } from '@shared/devices';
import { isDiningOutlet, stationOutletByName } from '@shared/dining';
import { defaultWebUsbPrinterName, type BarWebUsbHardwareInfo, type BarWebUsbPollResponse, type BarWebUsbStationOption, type BarWebUsbStatus } from '@shared/kitchen-webusb';
import { guardAny } from '../auth/guard';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { buildDeviceJobBytes, getDevice, recordStatus, toWaiting } from './devices';
import { dispatchKitchenTickets } from './kitchen-print';

const HardwareSchema = z
  .object({
    vid: z.string().trim().max(16).optional(),
    pid: z.string().trim().max(16).optional(),
    product: z.string().trim().max(60).optional(),
    serial: z.string().trim().max(64).optional(),
  })
  .optional();

const StatusQuery = z.object({
  clientId: z.uuid('浏览器终端标识格式不正确'),
});

const BindInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  clientId: z.uuid('浏览器终端标识格式不正确'),
  expectedVersion: z.number().int().min(0).optional(),
  name: z.string().trim().max(40, '名称最多 40 个字').optional(),
  stationIds: z.array(z.number().int().positive()).max(32),
  barMaster: z.boolean(),
  enabled: z.boolean().default(true),
  hardware: HardwareSchema,
});

const TestInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  clientId: z.uuid('浏览器终端标识格式不正确'),
});

const PollInput = z.object({
  clientId: z.uuid('浏览器终端标识格式不正确'),
  usbReady: z.boolean(),
  errorCode: z.string().trim().max(40).optional(),
});

const AckInput = z.object({
  clientId: z.uuid('浏览器终端标识格式不正确'),
  jobId: z.number().int().positive(),
  ok: z.boolean(),
  /** 尚未向 USB 端点写入任何字节前即发现设备未就绪：退回 waiting 等重连自动补打，不计发送中断 */
  beforeWrite: z.boolean().optional(),
  errorCode: z.string().trim().max(40).optional(),
  errorMessage: z.string().trim().max(300).optional(),
});

const barMasterKey = (storeId: number) => `bar_master_printer:${storeId}`;

interface StoredBarMaster {
  deviceId?: number | null;
  version?: number;
  opKey?: string | null;
}

interface WebUsbDeviceOptions extends DeviceOptions {
  webusbOpKey?: string;
  webusbOpDigest?: string;
}

function bindDigest(input: { stationIds: readonly number[]; barMaster: boolean; enabled: boolean; name?: string }): string {
  const sorted = [...new Set(input.stationIds)].sort((a, b) => a - b);
  return createHash('sha256')
    .update(JSON.stringify({ stationIds: sorted, barMaster: input.barMaster, enabled: input.enabled, name: input.name ?? '' }))
    .digest('hex')
    .slice(0, 24);
}

async function findWebUsbDevice(db: Db, storeId: number, clientId: string) {
  const [row] = await db<
    {
      id: number;
      code: string;
      name: string;
      brand: string;
      model: string;
      area: string;
      kind: string;
      connection: string;
      enabled: boolean;
      status: DeviceStatus;
      statusCode: DeviceErrorCode | null;
      version: number;
      options: WebUsbDeviceOptions;
    }[]
  >`
    SELECT id, code, name, brand, model, area, kind, connection, enabled, status, status_code, version, options
    FROM devices
    WHERE store_id = ${storeId}
      AND kind = 'printer'
      AND connection = 'none'
      AND coalesce((options->>'webusb')::boolean, false)
      AND options->>'webusbClientId' = ${clientId}
      AND NOT (options ? 'archived')
    ORDER BY id LIMIT 1`;
  return row ?? null;
}

async function loadBarStations(db: Db): Promise<{ id: number; name: string; outlet: 'water' | 'fruit' }[]> {
  const rows = await db<{ id: number; name: string; outlet: string | null }[]>`
    SELECT id, name, outlet FROM kitchen_stations WHERE active ORDER BY sort_order, id`;
  const out: { id: number; name: string; outlet: 'water' | 'fruit' }[] = [];
  for (const r of rows) {
    const outlet = isDiningOutlet(r.outlet) ? r.outlet : stationOutletByName(r.name);
    if (outlet === 'water' || outlet === 'fruit') out.push({ id: Number(r.id), name: r.name, outlet });
  }
  return out;
}

export async function getBarWebUsbStatus(db: Db, clientId: string): Promise<BarWebUsbStatus> {
  const storeId = currentStoreId();
  const [mine, barStations, stationBindings, [barMasterRow]] = await Promise.all([
    findWebUsbDevice(db, storeId, clientId),
    loadBarStations(db),
    db<{ stationId: number; deviceId: number; deviceName: string }[]>`
      SELECT sp.station_id, sp.device_id, d.name AS device_name
      FROM kitchen_station_printers sp JOIN devices d ON d.id = sp.device_id
      WHERE sp.store_id = ${storeId}`,
    db<{ deviceId: number | null; deviceName: string | null }[]>`
      SELECT d.id AS device_id, d.name AS device_name
      FROM settings s LEFT JOIN devices d ON d.id = (s.value->>'deviceId')::bigint
      WHERE s.key = ${barMasterKey(storeId)}`,
  ]);
  const myId = mine ? Number(mine.id) : null;
  const queuedCount =
    myId === null
      ? 0
      : Number(
          (
            await db<{ n: number }[]>`
              SELECT count(*)::int AS n FROM device_jobs WHERE device_id = ${myId} AND status IN ('queued', 'waiting', 'sending')`
          )[0]?.n ?? 0,
        );
  const byStation = new Map(stationBindings.map((b) => [Number(b.stationId), { deviceId: Number(b.deviceId), deviceName: b.deviceName }]));
  const stations: BarWebUsbStationOption[] = barStations.map((s) => {
    const b = byStation.get(s.id);
    return {
      id: s.id,
      name: s.name,
      outlet: s.outlet,
      boundDeviceId: b?.deviceId ?? null,
      boundDeviceName: b?.deviceName ?? null,
      mine: myId !== null && b?.deviceId === myId,
    };
  });
  const masterId = barMasterRow?.deviceId == null ? null : Number(barMasterRow.deviceId);
  return {
    device: mine
      ? {
          id: Number(mine.id),
          code: mine.code,
          name: mine.name,
          enabled: mine.enabled,
          version: mine.version,
          status: mine.status,
          statusCode: mine.statusCode,
          queuedCount,
          ...(mine.options.webusbHardware ? { hardware: mine.options.webusbHardware } : {}),
        }
      : null,
    stations,
    barMaster: {
      boundDeviceId: masterId,
      boundDeviceName: masterId === null ? null : (barMasterRow?.deviceName ?? `#${masterId}`),
      mine: myId !== null && masterId === myId,
    },
  };
}

async function nextWebUsbCode(tx: Tx, storeId: number): Promise<string> {
  const existing = new Set((await tx<{ code: string }[]>`SELECT code FROM devices WHERE store_id = ${storeId} AND code LIKE 'PRN-SB-USB%'`).map((r) => r.code));
  for (let i = 1; i <= 99; i += 1) {
    const cand = `PRN-SB-USB${String(i).padStart(2, '0')}`;
    if (!existing.has(cand)) return cand;
  }
  return `PRN-SB-USB${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

export async function bindBarWebUsbPrinter(deps: Deps, raw: unknown, ctx: OpContext): Promise<BarWebUsbStatus> {
  const input = parse(BindInput, raw);
  const storeId = currentStoreId();
  const wantedStations = [...new Set(input.stationIds)].sort((a, b) => a - b);
  if (input.enabled && wantedStations.length === 0 && !input.barMaster) {
    throw badRequest('请至少勾选一个要负责出单的档口或「包房/平板水吧果吧总单」');
  }
  const digest = bindDigest({ stationIds: wantedStations, barMaster: input.barMaster, enabled: input.enabled, name: input.name });

  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, input.clientKey);
    await tx`SELECT pg_advisory_xact_lock(hashtext('yuzu.devices.links'), ${storeId}::int)`;
    await tx`SELECT pg_advisory_xact_lock(hashtext('yuzu.webusb.bind'), ${storeId}::int)`;

    const barStations = await loadBarStations(tx);
    const barStationMap = new Map(barStations.map((s) => [s.id, s]));
    const allBarIds = barStations.map((s) => s.id).sort((a, b) => a - b);
    if (allBarIds.length > 0) {
      await tx`SELECT id FROM kitchen_stations WHERE id IN ${tx(allBarIds)} ORDER BY id FOR NO KEY UPDATE`;
      await tx`
        SELECT station_id FROM kitchen_station_printers
        WHERE store_id = ${storeId} AND station_id IN ${tx(allBarIds)} ORDER BY station_id FOR UPDATE`;
    }

    const mKey = barMasterKey(storeId);
    await tx`
      INSERT INTO settings (key, value, updated_at, updated_by)
      VALUES (${mKey}, ${tx.json({ deviceId: null, version: 0, opKey: null } as never)}, now(), ${ctx.actor.id})
      ON CONFLICT (key) DO NOTHING`;
    const [masterRow] = await tx<{ value: StoredBarMaster | null }[]>`SELECT value FROM settings WHERE key = ${mKey} FOR UPDATE`;
    const masterBefore = masterRow?.value ?? {};
    const masterWas = masterBefore.deviceId == null ? null : Number(masterBefore.deviceId);
    const masterVer = masterBefore.version == null ? 0 : Number(masterBefore.version);

    const existing = await findWebUsbDevice(tx, storeId, input.clientId);
    if (existing) {
      await tx`SELECT id FROM devices WHERE id = ${existing.id} FOR UPDATE`;
      // 按编号查回排在动态校验之前（yuzu-write-path §2.2）：已落库的编号原样重提直接返回，不被后来的档口停用拦住
      if (existing.options.webusbOpKey === input.clientKey) {
        if (existing.options.webusbOpDigest !== digest) {
          throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次绑定配置，请刷新页面后重试');
        }
        return;
      }
      const myBound =
        allBarIds.length > 0
          ? (
              await tx<{ stationId: number }[]>`
                SELECT station_id FROM kitchen_station_printers
                WHERE store_id = ${storeId} AND device_id = ${existing.id} AND station_id IN ${tx(allBarIds)} ORDER BY station_id`
            ).map((r) => Number(r.stationId))
          : [];
      const activeWanted = input.enabled ? wantedStations : [];
      const wantedMaster = input.enabled && input.barMaster;
      const myMaster = masterWas === Number(existing.id);
      const sameName = !input.name?.trim() || input.name.trim() === existing.name;
      if (existing.enabled === input.enabled && sameName && myMaster === wantedMaster && myBound.length === activeWanted.length && myBound.every((id, idx) => id === activeWanted[idx])) {
        return;
      }
      if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
        throw conflict('VERSION_CONFLICT', '本机 USB 出单机设置刚改过，请刷新页面后再保存');
      }
    } else if (input.expectedVersion !== undefined && input.expectedVersion !== 0) {
      throw conflict('VERSION_CONFLICT', '本机 USB 出单机状态已变化，请刷新页面后再保存');
    }

    for (const sid of wantedStations) {
      if (!barStationMap.has(sid)) throw unprocessable('STATION_NOT_BAR', '只能绑定在用的水吧或果吧档口');
    }

    const chosenNames = wantedStations.map((id) => barStationMap.get(id)!.name);
    const targetName = (input.name?.trim() || existing?.name || defaultWebUsbPrinterName(chosenNames, input.barMaster)).slice(0, 40);
    const hw: BarWebUsbHardwareInfo | undefined = input.hardware ?? existing?.options.webusbHardware;
    const model = (hw?.product?.trim() || existing?.model || 'TM-T83III').slice(0, 60);
    const nextOptions: WebUsbDeviceOptions = {
      ...existing?.options,
      paperWidth: existing?.options.paperWidth === 58 ? 58 : 80,
      touchill: existing?.options.touchill ?? true,
      webusb: true,
      webusbClientId: input.clientId,
      ...(hw ? { webusbHardware: hw } : {}),
      webusbOpKey: input.clientKey,
      webusbOpDigest: digest,
    };

    let deviceId: number;
    if (!existing) {
      const code = await nextWebUsbCode(tx, storeId);
      const [inserted] = await tx<{ id: number }[]>`
        INSERT INTO devices (store_id, code, name, kind, brand, model, area, connection, options, enabled, status, note, created_by)
        VALUES (${storeId}, ${code}, ${targetName}, 'printer', 'EPSON', ${model}, '水吧', 'none',
                ${tx.json(nextOptions as never)}, ${input.enabled}, 'online', '吧台浏览器 WebUSB 直连自动出单', ${ctx.actor.id})
        RETURNING id`;
      deviceId = Number(inserted!.id);
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'device_created',
        targetType: 'device',
        targetId: deviceId,
        detail: { code, name: targetName, webusb: true },
        ip: ctx.ip,
      });
    } else {
      deviceId = Number(existing.id);
      await tx`
        UPDATE devices
        SET name = ${targetName}, model = ${model}, options = ${tx.json(nextOptions as never)},
            enabled = ${input.enabled}, version = version + 1, updated_at = now()
        WHERE id = ${deviceId}`;
      if (!input.enabled) {
        await tx`
          UPDATE device_jobs SET status = 'failed', error_code = 'DEVICE_DISABLED', error_message = '本机 USB 自动接单已停用', finished_at = now()
          WHERE device_id = ${deviceId} AND status IN ('queued', 'waiting')`;
      }
    }

    // 先解除本店水吧/果吧档口里原先指向本机、但本次未勾选的关联；再将本次勾选的档口指向本机（停用时全部解绑）
    const activeTargets = input.enabled ? wantedStations : [];
    if (allBarIds.length > 0) {
      await tx`
        DELETE FROM kitchen_station_printers
        WHERE store_id = ${storeId} AND device_id = ${deviceId} AND station_id IN ${tx(allBarIds)}`;
    }
    for (const sid of activeTargets) {
      await tx`
        INSERT INTO kitchen_station_printers (store_id, station_id, device_id, updated_by)
        VALUES (${storeId}, ${sid}, ${deviceId}, ${ctx.actor.id})
        ON CONFLICT (store_id, station_id) DO UPDATE SET device_id = EXCLUDED.device_id, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    }

    // 送房/平板总单：勾选则指向本机；未勾选（或停用）且原先指向本机则清空（原先指向其他设备的不动）
    const nextMaster = input.enabled && input.barMaster ? deviceId : masterWas === deviceId ? null : masterWas;
    if (nextMaster !== masterWas) {
      const stored: StoredBarMaster = { deviceId: nextMaster, version: masterVer + 1, opKey: input.clientKey };
      await tx`UPDATE settings SET value = ${tx.json(stored as never)}, updated_at = now(), updated_by = ${ctx.actor.id} WHERE key = ${mKey}`;
    }

    const summaryParts = [
      `浏览器 USB 出单机「${targetName}」`,
      input.enabled ? (chosenNames.length ? `档口：${chosenNames.join('、')}` : '未绑分档口') : '已停用接单',
      input.enabled && input.barMaster ? '含包房/平板总单' : '',
    ].filter(Boolean);
    await auditOp(tx, ctx, {
      action: 'kitchen_pass_saved',
      targetType: 'store',
      targetId: storeId,
      detail: { summary: summaryParts.join(' · ').slice(0, 200) },
    });
  });

  return getBarWebUsbStatus(deps.sql, input.clientId);
}

export async function testBarWebUsbPrinter(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ jobId: number }> {
  const input = parse(TestInput, raw);
  const storeId = currentStoreId();
  return deps.sql.begin(async (tx) => {
    await lockOpKey(tx, input.clientKey);
    const mine = await findWebUsbDevice(tx, storeId, input.clientId);
    if (!mine) throw notFound('请先点「保存并开启自动出单」完成本机绑定后再试打');
    await tx`SELECT id FROM devices WHERE id = ${mine.id} FOR UPDATE`;
    const [prior] = await tx<{ id: number; deviceId: number; kind: string }[]>`
      SELECT id, device_id, kind FROM device_jobs WHERE client_key = ${input.clientKey}`;
    if (prior) {
      if (Number(prior.deviceId) !== Number(mine.id) || prior.kind !== 'test_page') {
        throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一个打印任务，请刷新页面后重试');
      }
      return { jobId: Number(prior.id) };
    }
    if (!mine.enabled) throw unprocessable('DEVICE_DISABLED', '本机 USB 自动接单已停用，请先启用后再试打');
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO device_jobs (store_id, device_id, kind, status, client_key, created_by)
      VALUES (${storeId}, ${mine.id}, 'test_page', 'queued', ${input.clientKey}, ${ctx.actor.id})
      RETURNING id`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'device_job_created',
      targetType: 'device',
      targetId: Number(mine.id),
      detail: { code: mine.code, kind: 'test_page', jobId: row!.id, webusb: true },
      ip: ctx.ip,
    });
    return { jobId: Number(row!.id) };
  });
}

export async function pollBarWebUsbJobs(deps: Deps, raw: unknown): Promise<BarWebUsbPollResponse> {
  const input = parse(PollInput, raw);
  const storeId = currentStoreId();
  const now = new Date();
  const mine = await findWebUsbDevice(deps.sql, storeId, input.clientId);
  if (!mine || !mine.enabled) {
    return { registered: Boolean(mine), deviceId: mine ? Number(mine.id) : null, job: null, remaining: 0 };
  }
  const deviceId = Number(mine.id);
  const errCode: DeviceErrorCode = isDeviceErrorCode(input.errorCode) ? input.errorCode : 'BRIDGE_OFFLINE';
  await recordStatus(deps.sql, deviceId, input.usbReady ? 'online' : 'offline', input.usbReady ? null : errCode, {
    seen: input.usbReady,
    now,
    expectVersion: mine.version,
  });

  if (!input.usbReady) {
    const [cnt] = await deps.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM device_jobs WHERE device_id = ${deviceId} AND status IN ('queued', 'waiting')`;
    return { registered: true, deviceId, job: null, remaining: Number(cnt?.n ?? 0) };
  }

  // USB 在线：先把刚下的还未派发厨房单推进队列，并把这台之前因断连/锁屏等恢复（waiting）的任务立刻唤醒回 queued
  await dispatchKitchenTickets(deps, { now });
  const claimed = await deps.sql.begin(async (tx) => {
    const [d] = await tx<{ enabled: boolean; kind: string; connection: string; options: DeviceOptions }[]>`
      SELECT enabled, kind, connection, options FROM devices WHERE id = ${deviceId} AND store_id = ${storeId} FOR SHARE`;
    if (!d?.enabled || !isWebUsbPrinter(d)) return null;
    await tx`UPDATE device_jobs SET status = 'queued' WHERE device_id = ${deviceId} AND status = 'waiting'`;
    const [next] = await tx<{ id: number; kind: DeviceJobKind; docLabel: string | null; payload: Buffer | null; firstWaitedAt: Date | null }[]>`
      SELECT id, kind, doc_label, payload, first_waited_at
      FROM device_jobs
      WHERE device_id = ${deviceId} AND status = 'queued'
      ORDER BY id ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED`;
    if (!next) return { job: null, device: null, remaining: 0 };
    await tx`UPDATE device_jobs SET status = 'sending', started_at = ${now} WHERE id = ${next.id}`;
    const device = await getDevice(tx, deviceId);
    const [rest] = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM device_jobs WHERE device_id = ${deviceId} AND status = 'queued'`;
    return { job: next, device, remaining: Number(rest?.n ?? 0) };
  });

  if (!claimed || !claimed.job || !claimed.device) {
    return { registered: true, deviceId, job: null, remaining: 0 };
  }

  try {
    const bytes = await buildDeviceJobBytes(deps, Number(claimed.job.id), claimed.job, claimed.device, now);
    return {
      registered: true,
      deviceId,
      job: {
        jobId: Number(claimed.job.id),
        kind: claimed.job.kind,
        label: claimed.job.docLabel,
        payloadBase64: bytes.toString('base64'),
      },
      remaining: claimed.remaining,
    };
  } catch (error) {
    await deps.sql`
      UPDATE device_jobs
      SET status = 'failed', error_code = 'DEVICE_FAULT',
          error_message = ${`排印指令出错：${(error as Error).message}`.slice(0, 300)}, finished_at = now()
      WHERE id = ${claimed.job.id} AND status = 'sending'`;
    throw error;
  }
}

export async function ackBarWebUsbJob(deps: Deps, raw: unknown): Promise<{ ok: true }> {
  const input = parse(AckInput, raw);
  const storeId = currentStoreId();
  const mine = await findWebUsbDevice(deps.sql, storeId, input.clientId);
  if (!mine) throw notFound('未找到本机绑定的 USB 出单机');
  const deviceId = Number(mine.id);

  await deps.sql.begin(async (tx) => {
    await tx`SELECT id FROM devices WHERE id = ${deviceId} FOR SHARE`;
    const [job] = await tx<{ id: number; status: string; kind: DeviceJobKind }[]>`
      SELECT id, status, kind FROM device_jobs WHERE id = ${input.jobId} AND device_id = ${deviceId} AND store_id = ${storeId} FOR UPDATE`;
    if (!job) throw notFound('打印任务不存在');
    if (job.status === 'done' || job.status === 'canceled') return;

    if (input.ok) {
      await tx`
        UPDATE device_jobs
        SET status = 'done', attempts = attempts + 1, error_code = NULL, error_message = NULL, finished_at = now()
        WHERE id = ${job.id} AND status IN ('sending', 'queued', 'waiting')`;
      return;
    }

    const code: DeviceErrorCode = isDeviceErrorCode(input.errorCode) ? input.errorCode : input.beforeWrite ? 'BRIDGE_OFFLINE' : 'DEVICE_INTERRUPTED';
    if (input.beforeWrite && job.kind !== 'test_page') {
      await toWaiting(tx, Number(job.id), code, 1);
      return;
    }
    const msg = (input.errorMessage?.trim() || DEVICE_ERROR_LABELS[code]).slice(0, 300);
    await tx`
      UPDATE device_jobs
      SET status = 'failed', attempts = attempts + 1, error_code = ${code}, error_message = ${msg}, finished_at = now()
      WHERE id = ${job.id} AND status IN ('sending', 'queued', 'waiting')`;
  });

  if (input.ok) {
    await recordStatus(deps.sql, deviceId, 'online', null, { seen: true, expectVersion: mine.version });
  }
  return { ok: true };
}

export function registerKitchenWebUsbRoutes(app: FastifyInstance, deps: Deps) {
  const barGuard = { preHandler: guardAny('dining.kitchen', 'dining.order') };
  app.get('/api/kitchen/webusb/status', barGuard, async (req) => getBarWebUsbStatus(deps.sql, parse(StatusQuery, req.query ?? {}).clientId));
  app.post('/api/kitchen/webusb/bind', barGuard, async (req) => bindBarWebUsbPrinter(deps, req.body, ctxOf(req)));
  app.post('/api/kitchen/webusb/test', barGuard, async (req) => testBarWebUsbPrinter(deps, req.body, ctxOf(req)));
  app.post('/api/kitchen/webusb/poll', barGuard, async (req) => pollBarWebUsbJobs(deps, req.body));
  app.post('/api/kitchen/webusb/ack', barGuard, async (req) => ackBarWebUsbJob(deps, req.body));
}

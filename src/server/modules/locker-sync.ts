// 泰格 V4.0 衣柜锁同步引擎（店主 2026-12-27，docs/LOCKERS_V8149.md 第 9 节）：
//   · 只对接衣柜（含 VIP 柜）；锁牌外出不转消费模式；反结账默认不自动解锁（柜况页手动触发）。
//   · 事务外异步下发 + 单柜串行状态收敛（desired_seq）：前台开牌、换牌、结账、团员/代付收牌、撤销来访在数据库主事务提交之后
//     原子推进目标模式与 desired_seq，再在内存按 tagId 串行调柜锁桥。若网络往返期间前台又产生更高版本号，旧结果不覆盖新目标并立即追发最新状态，
//     彻底杜绝「先开后关网络乱序把空柜解锁」；泰格断网绝不阻塞开牌与结账，失败由每分钟定时任务按指数退避自动补发。
//   · 双向对账：支持接收泰格主动推送（POST /api/lockers/bridge/cabinet-status）以及定时/手动拉取远端运行状态与芯片号。

import { z } from 'zod';
import { isPlaceholderTag, type BoardTag, type TagKind, type TagZone } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import {
  computeLockerSyncIssues,
  isLockerNeedsCleaning,
  LOCKER_CARRY_SOURCES,
  LOCKER_DIRTY_CARRY,
  LOCKER_DIRTY_SOURCES,
  lockerHealth,
  liveLockerStatus,
  summarizeLockerSync,
  LOCKER_REMOTE_HAND_STATUSES,
  LOCKER_REMOTE_MODES,
  LOCKER_REMOTE_RUN_STATUSES,
  LOCKER_REMOTE_SELL_STATUSES,
  parseLockerSource,
  type LockerClothesMeta,
  type LockerClothesMode,
  type LockerModeResult,
  type LockerRetryResult,
  type LockerRemoteHandStatus,
  type LockerRemoteMode,
  type LockerRemoteRunStatus,
  type LockerRemoteSellStatus,
  type LockerSyncItemView,
  type LockerSyncOverview,
  type LockerSyncSource,
  type LockerSyncStatus,
} from '@shared/lockers';
import type { AppConfig } from '../config';
import { isUniqueViolation, type Db, type Sql, type Tx } from '../db';
import { lockerControllerFor, type LockerController } from '../devices/locker-controller';
import { writeAudit } from '../lib/audit';
import type { OpContext } from '../lib/context';
import { AppError, conflict, notFound } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { claimOp, findOp, saveErpOp } from '../lib/op-keys';
import { currentStoreId, runInStore } from '../lib/store-context';
import { eachIsolated, every } from '../lib/throttle';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';

export interface ClothesSyncTask {
  tagId: number;
  storeId?: number;
  mode: LockerClothesMode;
  source: LockerSyncSource;
  reason: string;
}

type SyncDeps = { sql: Sql; config: AppConfig };

/** 单柜串行队列：同一时间同一张柜只允许一条在途同步链，防并发乱序 */
const tagChains = new Map<number, Promise<void>>();
const activeTasks = new Set<Promise<void>>();
const autoReconcileGate = new WeakMap<AppConfig, (now?: number) => boolean>();

/** 全局异步下发并发信号量：限制大团批量开牌/结账瞬间打向泰格单机 SQLite 的并发请求数，防 5s 超时拥塞 */
const MAX_CONCURRENT_DISPATCH = 4;
let inFlightDispatches = 0;
const dispatchWaiters: Array<() => void> = [];

async function withDispatchSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlightDispatches >= MAX_CONCURRENT_DISPATCH) {
    await new Promise<void>((resolve) => dispatchWaiters.push(resolve));
  }
  inFlightDispatches += 1;
  try {
    return await fn();
  } finally {
    inFlightDispatches -= 1;
    const next = dispatchWaiters.shift();
    if (next) next();
  }
}

const RETRY_BASE_SECONDS = 15;
const RETRY_MAX_SECONDS = 300;
const AUTO_RECONCILE_INTERVAL_MS = 5 * 60_000;
/**
 * 每分钟补发限的是总时长，不是个数（试营业前排查，2026-12-31）：原来一轮最多 10 个，桥断过一阵、300 人在店时要补半小时，
 * 客人拿着手牌开不了柜。桥不回话试一个就停，照旧不拖长共享的每分钟任务
 */
const SWEEP_BUDGET_MS = 5_000;
/**
 * 柜况页「一键重试」一次最多花多久：桥不回话时一笔要等约 11 秒（下发 5 秒超时 + 回查 5 秒超时），页面 15 秒就当失败，
 * 所以试到不回话就停，前面最多补 3 秒；剩下的每分钟任务接着补
 */
export const MANUAL_RETRY_BUDGET_MS = 3_000;
/** 花满预算时补了这么多个以上：桥是快的、只是积压多，照样对账；没到这么多就是桥慢，这一轮不对账 */
const SWEEP_FAST_BRIDGE = 10;

function backoffSeconds(retryCount: number): number {
  return Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** Math.min(Math.max(0, retryCount - 1), 5));
}

function iso(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : String(d);
}

/** 测试或停机时等待所有在途异步衣柜同步任务落盘结束 */
export async function waitForLockerSyncIdle(): Promise<void> {
  while (activeTasks.size > 0) {
    await Promise.allSettled(activeTasks);
  }
}

function enqueueSerial(tagId: number, work: () => Promise<void>): Promise<void> {
  const prev = tagChains.get(tagId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(work)
    .finally(() => {
      if (tagChains.get(tagId) === next) tagChains.delete(tagId);
      activeTasks.delete(next);
    });
  tagChains.set(tagId, next);
  activeTasks.add(next);
  return next;
}

function canSyncForStore(config: AppConfig, storeId: number, controller: LockerController): boolean {
  return storeId === config.lockers.storeId && controller.info.canSync;
}

/** 当前这家店接着泰格衣柜同步没有（没接桥、桥不带 sync、接的是别的店都不算）：没接着时库里留着的旧柜况不作数 */
export const lockerSyncLive = (config: AppConfig): boolean => canSyncForStore(config, currentStoreId(), lockerControllerFor(config.lockers));

// 旧版下发成功时会在同一条 UPDATE 里用 now() 补出 ok 和回报时刻；这类记录等真正回报。
export const reportedStatusSql = (db: Db) => db`
  CASE WHEN s.remote_run_status = 'ok' AND s.remote_reported_at = s.synced_at THEN NULL ELSE s.remote_run_status END`;

type LockerMarks = Pick<BoardTag, 'lockerFault' | 'lockerReport' | 'needsCleaning'>;
export type LockerBoardRow = Omit<BoardTag, 'visit' | keyof LockerMarks> & { lockerRunStatus: LockerRemoteRunStatus | null; lockerReportedAt: string | null; lockerSource: string | null };

export function lockerMarksOf(r: Pick<LockerBoardRow, 'lockerRunStatus' | 'lockerReportedAt' | 'lockerSource'> & { visitId: number | null }, enabled: boolean, now: number): LockerMarks {
  const report = { remoteRunStatus: r.lockerRunStatus, remoteReportedAt: r.lockerReportedAt };
  const health = lockerHealth(enabled, report, now);
  return {
    lockerFault: health === 'comm_fault' || health === 'lock_fault' ? health : null,
    lockerReport: enabled ? { ...report, remoteRunStatus: liveLockerStatus(health) } : undefined,
    needsCleaning: isLockerNeedsCleaning({ inStore: r.visitId !== null, desiredSource: r.lockerSource }),
  };
}

/**
 * 写新来源时留住「还没打扫」的记号（SQL 片段，用在 ON CONFLICT DO UPDATE 里）：上一位走了还没打扫，又手动同步、又发牌再撤销，
 * 来源换成新的，待打扫不能跟着没了（试营业前排查，2026-12-31；写法见 shared/lockers.ts 的 LOCKER_DIRTY_CARRY）
 */
const carrySourceSql = (db: Db) => db`
  CASE WHEN EXCLUDED.desired_source = ANY(${[...LOCKER_CARRY_SOURCES]}::text[])
        AND (right(locker_sync_states.desired_source, length(${LOCKER_DIRTY_CARRY}::text)) = ${LOCKER_DIRTY_CARRY}::text
             OR locker_sync_states.desired_source = ANY(${[...LOCKER_DIRTY_SOURCES]}::text[]))
       THEN EXCLUDED.desired_source || ${LOCKER_DIRTY_CARRY}::text ELSE EXCLUDED.desired_source END`;

/** 在给定事务内原子推进单柜目标状态与版本号（按调用方事务提交先后严格定序，防并发换客乱序） */
async function upsertDesiredModeTx(tx: Tx, storeId: number, tagId: number, tagCode: string, mode: LockerClothesMode, source: LockerSyncSource, reason: string): Promise<number> {
  const [row] = await tx<{ desiredSeq: string }[]>`
    INSERT INTO locker_sync_states (
      tag_id, store_id, tag_code, desired_mode, desired_seq, desired_source, desired_reason, desired_at,
      sync_status, retry_count, next_retry_at, last_error, updated_at
    ) VALUES (
      ${tagId}, ${storeId}, ${tagCode}, ${mode}, 1, ${source}, ${reason}, now(),
      'pending', 0, now(), NULL, now()
    )
    ON CONFLICT (tag_id) DO UPDATE SET
      store_id = EXCLUDED.store_id,
      tag_code = EXCLUDED.tag_code,
      desired_mode = EXCLUDED.desired_mode,
      desired_seq = locker_sync_states.desired_seq + 1,
      desired_source = ${carrySourceSql(tx)},
      desired_reason = EXCLUDED.desired_reason,
      desired_at = now(),
      sync_status = 'pending',
      retry_count = 0,
      next_retry_at = now(),
      last_error = NULL,
      updated_at = now()
    RETURNING desired_seq`;
  return Number(row!.desiredSeq);
}

/**
 * 没接桥时客人用过的柜照样要打扫（试营业前排查，2026-12-31）：只记「待打扫」，没有锁要动、不排下发。
 * 以前接过桥、锁还停在进场的（或那次没收到回话的）留成待同步，桥回来以后关上
 */
async function markDirtyTx(tx: Tx, storeId: number, tagId: number, tagCode: string, source: LockerSyncSource, reason: string): Promise<void> {
  await tx`
    INSERT INTO locker_sync_states (
      tag_id, store_id, tag_code, desired_mode, desired_seq, desired_source, desired_reason, desired_at,
      sync_status, retry_count, updated_at
    ) VALUES (
      ${tagId}, ${storeId}, ${tagCode}, 'free', 0, ${source}, ${reason}, now(),
      'idle', 0, now()
    )
    ON CONFLICT (tag_id) DO UPDATE SET
      store_id = EXCLUDED.store_id,
      tag_code = EXCLUDED.tag_code,
      desired_mode = EXCLUDED.desired_mode,
      desired_seq = locker_sync_states.desired_seq + 1,
      desired_source = EXCLUDED.desired_source,
      desired_reason = EXCLUDED.desired_reason,
      desired_at = now(),
      sync_status = CASE
        WHEN locker_sync_states.sync_status = 'uncertain' THEN 'pending'
        WHEN locker_sync_states.applied_mode IS NULL THEN 'idle'
        WHEN locker_sync_states.applied_mode = 'free' THEN 'synced'
        ELSE 'pending' END,
      retry_count = 0,
      next_retry_at = now(),
      last_error = NULL,
      updated_at = now()`;
}

interface SyncRow {
  tagId: string;
  storeId: string;
  code: string;
  zone: TagZone;
  kind: TagKind;
  vipLevel: number | null;
  cardUid: string | null;
  desiredMode: LockerClothesMode | null;
  desiredSeq: string;
  desiredSource: string | null;
  desiredReason: string | null;
  appliedMode: LockerClothesMode | null;
  syncStatus: LockerSyncStatus;
  retryCount: number;
}

/**
 * 单柜收敛执行：持续把 locker_sync_states 最新目标下发给柜锁桥，直到目标与版本稳定或本轮遇到失败（交给退避重试）。
 * 绝不在数据库事务里等待硬件响应。
 */
async function drainTagSync(deps: SyncDeps, tagId: number, controller: LockerController, auditCtx: OpContext | null = null): Promise<LockerModeResult | null> {
  let lastResult: LockerModeResult | null = null;
  for (let round = 0; round < 5; round++) {
    const [row] = await deps.sql<SyncRow[]>`
      SELECT s.tag_id, s.store_id, t.code, t.zone, t.kind, t.vip_level, t.card_uid,
             s.desired_mode, s.desired_seq, s.desired_source, s.desired_reason,
             s.applied_mode, s.sync_status, s.retry_count
      FROM locker_sync_states s
      JOIN hand_tags t ON t.id = s.tag_id
      WHERE s.tag_id = ${tagId} AND t.deleted_at IS NULL`;
    if (!row || !row.desiredMode) return lastResult;
    if (isPlaceholderTag(row.code)) return lastResult;
    const storeId = Number(row.storeId);
    if (!canSyncForStore(deps.config, storeId, controller)) return lastResult;
    if (row.syncStatus === 'synced' && row.appliedMode === row.desiredMode) {
      return lastResult ?? { code: row.code, mode: row.desiredMode, ok: true, uncertain: false, message: '已是目标状态' };
    }
    const seenSeq = Number(row.desiredSeq);
    const mode = row.desiredMode;
    const meta: LockerClothesMeta = { code: row.code, zone: row.zone, kind: row.kind, vipLevel: row.vipLevel, cardUid: row.cardUid };
    const result = await controller.setClothesMode(meta, mode);
    lastResult = result;

    const updated = await withTx(deps.sql, async (tx) => {
      if (result.ok) {
        return tx<{ tagId: string }[]>`
          UPDATE locker_sync_states
          SET applied_mode = ${mode},
              sync_status = 'synced',
              last_attempt_at = now(),
              synced_at = now(),
              last_error = NULL,
              retry_count = 0,
              next_retry_at = NULL,
              remote_mode = ${mode},
              -- 指令只确认目标模式；不推断锁好坏，也不续期。
              remote_run_status = CASE WHEN remote_run_status = 'ok' AND remote_reported_at = synced_at THEN NULL ELSE remote_run_status END,
              updated_at = now()
          WHERE tag_id = ${tagId} AND desired_seq = ${seenSeq}
          RETURNING tag_id`;
      }
      const nextRetries = row.retryCount + 1;
      const delaySec = backoffSeconds(nextRetries);
      const nextStatus: LockerSyncStatus = result.uncertain ? 'uncertain' : 'failed';
      return tx<{ tagId: string }[]>`
        UPDATE locker_sync_states
        SET sync_status = ${nextStatus},
            last_attempt_at = now(),
            last_error = ${result.message.slice(0, 200)},
            retry_count = ${nextRetries},
            next_retry_at = now() + make_interval(secs => ${delaySec}),
            updated_at = now()
        WHERE tag_id = ${tagId} AND desired_seq = ${seenSeq}
        RETURNING tag_id`;
    });

    // desired_seq 已被更新的业务写入推进：不写旧结果审计，立刻追发最新目标模式
    if (!updated.length) continue;

    const shouldAudit = !!auditCtx || result.ok || row.retryCount === 0;
    if (shouldAudit) {
      const detail = {
        code: row.code,
        mode,
        source: parseLockerSource(row.desiredSource).source ?? 'manual',
        reason: row.desiredReason ?? '',
        driver: controller.info.driver,
        ok: result.ok,
        uncertain: result.uncertain,
        message: result.message,
        auto: !auditCtx,
      };
      if (auditCtx) {
        await runInStore(storeId, () => auditOp(deps.sql, auditCtx, { action: 'locker_clothes_synced', targetType: 'hand_tag', targetId: tagId, detail }));
      } else {
        await runInStore(storeId, () => writeAudit(deps.sql, { staffId: null, action: 'locker_clothes_synced', targetType: 'hand_tag', targetId: tagId, detail }));
      }
    }
    return result;
  }
  return lastResult;
}

/**
 * 在前台业务事务内原子落盘目标衣柜模式与 desired_seq（与发牌/换牌/结账/离场/撤销同事务提交，严格按业务提交顺序定序）：
 *   · 按 tag_id 升序写入，始终排在所有业务表锁之后，绝不死锁；
 *   · 事务回滚时一并回滚；事务提交后再调用 dispatchClothesSync 在事务外异步下发硬件；
 *   · 没接桥（或桥接的是别的店）时没有锁要动，客人用过的柜照样标「待打扫」。返回的只有要下发的。
 */
export async function stageClothesSyncTx(tx: Tx, deps: SyncDeps, tasks: readonly ClothesSyncTask[], controller: LockerController = lockerControllerFor(deps.config.lockers)): Promise<number[]> {
  if (!tasks.length) return [];
  const fallbackStore = currentStoreId();
  const dedup = new Map<number, ClothesSyncTask & { storeId: number; sync: boolean }>();
  for (const t of tasks) {
    const storeId = t.storeId ?? fallbackStore;
    const sync = canSyncForStore(deps.config, storeId, controller);
    if (!sync && !isLockerNeedsCleaning({ inStore: false, desiredSource: t.source })) continue;
    dedup.set(t.tagId, { ...t, storeId, sync });
  }
  if (!dedup.size) return [];

  const ids = [...dedup.keys()].sort((a, b) => a - b);
  const rows = await tx<{ id: string; storeId: string; code: string }[]>`
    SELECT id, store_id, code FROM hand_tags WHERE id IN ${tx(ids)} AND deleted_at IS NULL ORDER BY id`;

  const staged: number[] = [];
  for (const r of rows) {
    if (isPlaceholderTag(r.code)) continue;
    const tagId = Number(r.id);
    const task = dedup.get(tagId);
    if (!task || Number(r.storeId) !== task.storeId) continue;
    if (!task.sync) {
      await markDirtyTx(tx, task.storeId, tagId, r.code, task.source, task.reason);
      continue;
    }
    await upsertDesiredModeTx(tx, task.storeId, tagId, r.code, task.mode, task.source, task.reason);
    staged.push(tagId);
  }
  return staged;
}

/**
 * 业务事务提交后非阻塞触发单柜串行下发（硬件调用完全在数据库事务之外，任何异常绝不向上抛出）。
 * 若此时进程重启或网络抖动，locker_sync_states 已持久记为 pending，后台每分钟任务会自动补发。
 */
export function dispatchClothesSync(deps: SyncDeps, tagIds: readonly number[], controller: LockerController = lockerControllerFor(deps.config.lockers)): void {
  if (!tagIds.length || !controller.info.canSync) return;
  for (const tagId of new Set(tagIds)) {
    void enqueueSerial(tagId, async () => {
      try {
        await withDispatchSlot(() => drainTagSync(deps, tagId, controller, null));
      } catch {
        // 后台异步补偿会在下一分钟自动重试，不让未捕获异常退出进程
      }
    });
  }
}

/** 柜况页手动同步单柜（反结账恢复解锁、消费禁开临时锁柜、异常校准、失败立即重发） */
export async function syncClothesManual(
  deps: SyncDeps,
  tagId: number,
  mode: LockerClothesMode,
  reason: string,
  ctx: OpContext,
  controller: LockerController = lockerControllerFor(deps.config.lockers),
): Promise<LockerModeResult> {
  const storeId = currentStoreId();
  if (!canSyncForStore(deps.config, storeId, controller)) {
    throw new AppError(503, 'LOCKER_SYNC_NOT_CONFIGURED', '还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync），不能同步衣柜锁');
  }
  const code = await withTx(deps.sql, async (tx) => {
    const [tag] = await tx<{ id: string; code: string }[]>`
      SELECT id, code FROM hand_tags WHERE id = ${tagId} AND store_id = ${storeId} AND deleted_at IS NULL FOR UPDATE`;
    if (!tag || isPlaceholderTag(tag.code)) throw notFound('没有这个衣柜');
    if (mode === 'consumption') {
      // 锁住 hand_tags 后另查一次 visits，确认当前仍在店使用中（与结账/离场锁手牌串行，防把刚离场空柜锁成消费禁开）
      const [occ] = await tx<{ inStore: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM visits WHERE tag_id = ${tagId} AND status = 'open') AS in_store`;
      if (!occ?.inStore) throw conflict('LOCKER_NOT_IN_USE', `柜 ${tag.code} 当前未在店使用，空柜直接设空闲关锁即可`);
    }
    await upsertDesiredModeTx(tx, storeId, tagId, tag.code, mode, 'manual', reason);
    return tag.code;
  });
  let result: LockerModeResult | null = null;
  await enqueueSerial(tagId, async () => {
    result = await drainTagSync(deps, tagId, controller, ctx);
  });
  return result ?? { code, mode, ok: false, uncertain: true, message: '同步结果待确认，请刷新柜况核对' };
}

/** 读取本店衣柜同步与清洁总览（供柜况页 10 秒轮询、清洁刷新与对账后返回） */
export async function getClothesSyncOverview(deps: SyncDeps, controller: LockerController = lockerControllerFor(deps.config.lockers)): Promise<LockerSyncOverview> {
  const storeId = currentStoreId();
  const enabled = canSyncForStore(deps.config, storeId, controller);
  if (!enabled) {
    const [hasAny] = await deps.sql`SELECT 1 FROM locker_sync_states WHERE store_id = ${storeId} LIMIT 1`;
    if (!hasAny) {
      return { enabled: false, summary: summarizeLockerSync([], false, Date.now()), items: [] };
    }
  }
  const rows = await deps.sql<
    {
      tagId: string;
      code: string;
      localCardUid: string | null;
      inStore: boolean;
      manualEntryVisitId: number | null;
      desiredMode: LockerClothesMode | null;
      desiredSeq: string | null;
      desiredSource: string | null;
      desiredReason: string | null;
      desiredAt: Date | null;
      appliedMode: LockerClothesMode | null;
      syncStatus: LockerSyncStatus | null;
      lastAttemptAt: Date | null;
      syncedAt: Date | null;
      lastError: string | null;
      retryCount: number | null;
      nextRetryAt: Date | null;
      remoteMode: LockerRemoteMode | null;
      remoteRunStatus: LockerRemoteRunStatus | null;
      remoteSellStatus: LockerRemoteSellStatus | null;
      remoteHandStatus: LockerRemoteHandStatus | null;
      remoteCardUid: string | null;
      remoteReportedAt: Date | null;
    }[]
  >`
    SELECT t.id AS tag_id, t.code, t.card_uid AS local_card_uid,
           v.id IS NOT NULL AS in_store,
           -- 和后台补齐用同一个占柜起点。只提示实有补录、早于上次离场且仍留在空闲目标的柜。
           CASE WHEN ${enabled} AND s.desired_mode = 'free' AND split_part(s.desired_source, ':', 1) <> 'manual'
             AND v.id IS NOT NULL AND v.ticket_end_at IS NULL AND EXISTS (SELECT 1 FROM backfill_entries b WHERE b.op_key = v.checkin_key AND b.kind = 'checkin')
             AND greatest(v.checked_in_at, (SELECT max(c.created_at) FROM visit_tag_changes c WHERE c.visit_id = v.id AND c.to_tag_id = t.id))
               < greatest((SELECT max(coalesce(prev.ticket_end_at,prev.closed_at)) FROM visits prev WHERE prev.tag_id = t.id AND prev.id <> v.id AND prev.status <> 'cancelled'),
                          (SELECT max(ch.created_at) FROM visit_tag_changes ch WHERE ch.from_tag_id = t.id AND ch.visit_id <> v.id))
             THEN v.id END AS manual_entry_visit_id,
           s.desired_mode, s.desired_seq, s.desired_source, s.desired_reason, s.desired_at,
           s.applied_mode, s.sync_status, s.last_attempt_at, s.synced_at, s.last_error, s.retry_count, s.next_retry_at,
           s.remote_mode, ${reportedStatusSql(deps.sql)} AS remote_run_status, s.remote_sell_status, s.remote_hand_status, s.remote_card_uid, s.remote_reported_at
    FROM hand_tags t
    LEFT JOIN locker_sync_states s ON s.tag_id = t.id AND s.store_id = t.store_id
    LEFT JOIN visits v ON v.tag_id = t.id AND v.status = 'open'
    WHERE t.store_id = ${storeId} AND t.deleted_at IS NULL AND t.placeholder_of IS NULL
    ORDER BY t.code`;

  const now = Date.now();
  const items: LockerSyncItemView[] = [];
  for (const r of rows) {
    if (isPlaceholderTag(r.code)) continue;
    const syncStatus: LockerSyncStatus = r.syncStatus ?? 'idle';
    const expectedMode: LockerClothesMode = r.inStore ? (r.desiredMode === 'consumption' ? 'consumption' : 'in') : 'free';
    const needsCleaning = isLockerNeedsCleaning({ inStore: r.inStore, desiredSource: r.desiredSource });
    const remoteReportedAt = iso(r.remoteReportedAt);
    const remoteRunStatus = liveLockerStatus(lockerHealth(enabled, { remoteRunStatus: r.remoteRunStatus, remoteReportedAt }, now));
    const issues = enabled
      ? computeLockerSyncIssues({
          inStore: r.inStore,
          syncStatus,
          desiredMode: r.desiredMode,
          remoteMode: r.remoteMode,
          remoteRunStatus,
        })
      : [];
    items.push({
      tagId: Number(r.tagId),
      code: r.code,
      inStore: r.inStore,
      manualEntryVisitId: r.manualEntryVisitId,
      needsCleaning,
      expectedMode,
      desiredMode: r.desiredMode,
      desiredSeq: Number(r.desiredSeq ?? 0),
      desiredSource: parseLockerSource(r.desiredSource).source,
      desiredReason: r.desiredReason,
      desiredAt: iso(r.desiredAt),
      appliedMode: r.appliedMode,
      syncStatus,
      lastAttemptAt: iso(r.lastAttemptAt),
      syncedAt: iso(r.syncedAt),
      lastError: r.lastError,
      retryCount: Number(r.retryCount ?? 0),
      nextRetryAt: iso(r.nextRetryAt),
      remoteMode: r.remoteMode,
      remoteRunStatus,
      remoteSellStatus: r.remoteSellStatus,
      remoteHandStatus: r.remoteHandStatus,
      remoteCardUid: r.remoteCardUid,
      remoteReportedAt,
      localCardUid: r.localCardUid,
      issues,
    });
  }
  return { enabled, summary: summarizeLockerSync(items, enabled, now), items };
}

/**
 * 前台自主刷新衣柜清洁状态（无需泰格实体清洁卡，带操作编号幂等与确认作废保护）：
 *   · dirty = false（默认）：将单柜或本区待打扫空柜刷新为「已打扫」（若已接泰格且目标模式为 in 则同步推进 free 关锁）；
 *   · dirty = true：巡场发现空柜未收拾时手动标为「待打扫」。
 * 锁序：lockOpKey → hand_tags（按 id 升序 FOR UPDATE）→ 独立二次查询 visits 与 locker_sync_states → locker_sync_states（按 id 升序）→ audit_logs → idempotency_keys。
 * 同一 clientKey 原样重提直接回放原结果（不被后续客人入场或清洁状态变化挡住），内容不同明确拒绝，已确认作废拒绝。
 */
export async function updateClothesCleaningState(
  deps: SyncDeps,
  tagIds: readonly number[],
  ctx: OpContext,
  opts: { clientKey: string; dirty?: boolean; batch?: boolean },
  controller: LockerController = lockerControllerFor(deps.config.lockers),
): Promise<{ ok: true; opId: number; updated: number; codes: string[] }> {
  const storeId = currentStoreId();
  const dirty = Boolean(opts.dirty);
  const batch = Boolean(opts.batch);
  const uniqueIds = [...new Set(tagIds)].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const requestHash = hashRequest({ storeId, dirty, batch, tagIds: uniqueIds });
  const op = { key: opts.clientKey, type: 'locker_clean' as const, requestHash, staffId: ctx.actor.id };

  const loadReplay = async (db: Sql | Tx, auditId: number): Promise<{ opId: number; updated: number; codes: string[] }> => {
    const [row] = await db<{ detail: { updated?: unknown; codes?: unknown } | null }[]>`SELECT detail FROM audit_logs WHERE id = ${auditId}`;
    const codes = Array.isArray(row?.detail?.codes) ? row.detail.codes.filter((c): c is string => typeof c === 'string') : [];
    const updated = typeof row?.detail?.updated === 'number' ? row.detail.updated : codes.length;
    return { opId: auditId, updated, codes };
  };

  const syncEnabled = canSyncForStore(deps.config, storeId, controller);
  const source: LockerSyncSource = dirty ? 'dirty' : 'cleaned';
  const reason = dirty ? '前台标待清洁' : '前台刷新已清洁';

  const run = async () =>
    withTx(deps.sql, async (tx) => {
      const priorAuditId = await claimOp(tx, op);
      if (priorAuditId !== null) {
        const replayed = await loadReplay(tx, priorAuditId);
        return { ...replayed, toDispatch: [] as number[] };
      }

      const affectedCodes: string[] = [];
      const dispatchIds: number[] = [];

      if (uniqueIds.length > 0) {
        // 先锁住 hand_tags（按 id 升序 FOR UPDATE），再在独立语句里复查 visits 与 desired_mode，防 READ COMMITTED 快照漏看刚提交的开牌
        const lockedTags = await tx<{ id: string; code: string }[]>`
          SELECT id, code
          FROM hand_tags
          WHERE store_id = ${storeId} AND deleted_at IS NULL AND placeholder_of IS NULL AND id IN ${tx(uniqueIds)}
          ORDER BY id
          FOR UPDATE`;
        if (!batch && lockedTags.length === 0) throw notFound('没有这个衣柜');

        const lockedIds = lockedTags.map((t) => Number(t.id));
        if (lockedIds.length > 0) {
          const states = await tx<{ id: string; inStore: boolean; desiredMode: LockerClothesMode | null }[]>`
            SELECT t.id,
                   EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open') AS in_store,
                   s.desired_mode
            FROM hand_tags t
            LEFT JOIN locker_sync_states s ON s.tag_id = t.id
            WHERE t.id IN ${tx(lockedIds)}
            ORDER BY t.id`;
          const stateById = new Map(states.map((s) => [Number(s.id), s]));

          for (const t of lockedTags) {
            if (isPlaceholderTag(t.code)) continue;
            const tagId = Number(t.id);
            const cur = stateById.get(tagId);
            if (cur?.inStore) {
              if (!batch) throw conflict('LOCKER_IN_USE', `柜 ${t.code} 有客人正在使用，退牌后再刷新清洁状态`);
              continue;
            }
            const needHwLock = !dirty && syncEnabled && (cur?.desiredMode === 'in' || cur?.desiredMode === 'consumption');
            if (needHwLock) {
              await upsertDesiredModeTx(tx, storeId, tagId, t.code, 'free', source, reason);
              dispatchIds.push(tagId);
            } else {
              await tx`
                INSERT INTO locker_sync_states (
                  tag_id, store_id, tag_code, desired_mode, desired_seq, desired_source, desired_reason, desired_at,
                  sync_status, retry_count, updated_at
                ) VALUES (
                  ${tagId}, ${storeId}, ${t.code}, 'free', 0, ${source}, ${reason}, now(),
                  'idle', 0, now()
                )
                ON CONFLICT (tag_id) DO UPDATE SET
                  store_id = EXCLUDED.store_id,
                  tag_code = EXCLUDED.tag_code,
                  desired_mode = CASE WHEN ${syncEnabled} THEN locker_sync_states.desired_mode ELSE 'free' END,
                  desired_source = ${source},
                  desired_reason = ${reason},
                  desired_at = now(),
                  updated_at = now()`;
            }
            affectedCodes.push(t.code);
          }
        }
      }

      const auditId = await auditOp(tx, ctx, {
        action: 'locker_clothes_cleaned',
        targetType: batch ? 'store' : 'hand_tag',
        targetId: batch ? storeId : (uniqueIds[0] ?? storeId),
        detail: {
          dirty,
          batch,
          updated: affectedCodes.length,
          codes: affectedCodes.slice(0, 50),
        },
      });
      await saveErpOp(tx, op, auditId);
      return { opId: auditId, updated: affectedCodes.length, codes: affectedCodes, toDispatch: dispatchIds };
    });

  let outcome: { opId: number; updated: number; codes: string[]; toDispatch: number[] };
  try {
    outcome = await run();
  } catch (error) {
    if (!isUniqueViolation(error, 'idempotency_keys_pkey')) throw error;
    const priorAuditId = await findOp(deps.sql, op, { mismatch: '这个操作编号已用于另一笔内容不同的操作，请刷新页面后重新填写', sameStaff: true });
    if (priorAuditId === null) throw error;
    const replayed = await loadReplay(deps.sql, priorAuditId);
    return { ok: true, ...replayed };
  }

  if (outcome.toDispatch.length) dispatchClothesSync(deps, outcome.toDispatch, controller);
  return { ok: true, opId: outcome.opId, updated: outcome.updated, codes: outcome.codes };
}

/** 批量写入泰格远端状态（主动拉取对账与 /sendCabinetStatus 实时推送共用；绝不覆盖 desired_*） */
async function saveRemoteSnapshots(
  sql: Sql,
  storeId: number,
  updates: readonly {
    tagId: number;
    code: string;
    runMode?: LockerRemoteMode | null;
    runStatus?: LockerRemoteRunStatus | null;
    sellStatus?: LockerRemoteSellStatus | null;
    handStatus?: LockerRemoteHandStatus | null;
    cardUid?: string | null;
    hasCardUid?: boolean;
  }[],
): Promise<number> {
  if (!updates.length) return 0;
  const ordered = [...updates].sort((a, b) => a.tagId - b.tagId);
  await withTx(sql, async (tx) => {
    for (const u of ordered) {
      await tx`
        INSERT INTO locker_sync_states (
          tag_id, store_id, tag_code, sync_status,
          remote_mode, remote_run_status, remote_sell_status, remote_hand_status, remote_card_uid, remote_reported_at, updated_at
        ) VALUES (
          ${u.tagId}, ${storeId}, ${u.code}, 'idle',
          ${u.runMode ?? null}, ${u.runStatus ?? null}, ${u.sellStatus ?? null}, ${u.handStatus ?? null},
          ${u.hasCardUid ? (u.cardUid ?? null) : null}, CASE WHEN ${!!u.runStatus} THEN now() END, now()
        )
        ON CONFLICT (tag_id) DO UPDATE SET
          store_id = EXCLUDED.store_id,
          tag_code = EXCLUDED.tag_code,
          remote_mode = COALESCE(EXCLUDED.remote_mode, locker_sync_states.remote_mode),
          remote_run_status = COALESCE(EXCLUDED.remote_run_status, locker_sync_states.remote_run_status),
          remote_sell_status = COALESCE(EXCLUDED.remote_sell_status, locker_sync_states.remote_sell_status),
          remote_hand_status = COALESCE(EXCLUDED.remote_hand_status, locker_sync_states.remote_hand_status),
          remote_card_uid = CASE WHEN ${Boolean(u.hasCardUid)} THEN ${u.cardUid ?? null} ELSE COALESCE(EXCLUDED.remote_card_uid, locker_sync_states.remote_card_uid) END,
          -- 这一次没带锁好坏的（只报了芯片号、模式）：旧的好坏接着按原来的时刻算
          remote_reported_at = COALESCE(EXCLUDED.remote_reported_at, locker_sync_states.remote_reported_at),
          updated_at = now()`;
    }
  });
  return updates.length;
}

/**
 * 在店客人的柜按「在店」补齐期望状态（试营业前排查，2026-12-31）：营业中途才接上桥、桥拆掉那阵发的牌，发牌时没处记「要解锁」，
 * 接上以后也没有谁再补，客人一直开不了柜。只补这一位进店（或换到这张牌）以后没人动过的：
 *   · 没有这一行、没有期望状态，或者期望状态是上一位那时留下的 → 改成进场、排进同步；
 *   · 这一位在店期间人工设过的（消费禁开、同步关锁）、反结账回到在店的（店主：不自动解锁）时刻都更晚，不动。
 * 补过的就是进场了，再跑一遍一行都不改；不另写审计（下发成功那一条照常记）。
 * 锁序照「业务表 → locker_sync_states（tag_id 升序）」：手牌取的是外键本来就要取的那把共享锁，只是排在写状态之前；
 * 前台正在办的牌跳过、下一分钟再补，后台任务不等前台，也不让前台等
 */
async function backfillInStoreDesired(sql: Sql, storeId: number): Promise<number> {
  const rows = await sql`
    WITH occ AS (
      SELECT t.id AS tag_id, t.store_id, t.code, o.since
      FROM visits v
      JOIN hand_tags t ON t.id = v.tag_id
      LEFT JOIN locker_sync_states s ON s.tag_id = t.id
      CROSS JOIN LATERAL (
        SELECT greatest(v.checked_in_at, (SELECT max(c.created_at) FROM visit_tag_changes c WHERE c.visit_id = v.id AND c.to_tag_id = t.id)) AS since
      ) o
      WHERE v.status = 'open' AND t.store_id = ${storeId} AND t.deleted_at IS NULL AND t.placeholder_of IS NULL
        AND (s.desired_mode IS NULL OR (s.desired_mode <> 'in' AND s.desired_at < o.since))
      ORDER BY t.id
      FOR KEY SHARE OF t SKIP LOCKED
    )
    INSERT INTO locker_sync_states (
      tag_id, store_id, tag_code, desired_mode, desired_seq, desired_source, desired_reason, desired_at, sync_status, retry_count, next_retry_at, updated_at
    )
    SELECT tag_id, store_id, code, 'in', 1, 'checkin', '客人在店，接上柜锁桥以后补上', now(), 'pending', 0, now(), now() FROM occ ORDER BY tag_id
    ON CONFLICT (tag_id) DO UPDATE SET
      desired_mode = EXCLUDED.desired_mode,
      desired_seq = locker_sync_states.desired_seq + 1,
      desired_source = ${carrySourceSql(sql)},
      desired_reason = EXCLUDED.desired_reason,
      desired_at = now(),
      sync_status = 'pending',
      retry_count = 0,
      next_retry_at = now(),
      last_error = NULL,
      updated_at = now()
    -- 拿到这一行时再核对一遍：前台这一刻刚结账、刚手动设过的不盖掉
    WHERE locker_sync_states.desired_mode IS NULL
       OR (locker_sync_states.desired_mode <> 'in' AND locker_sync_states.desired_at < (SELECT occ.since FROM occ WHERE occ.tag_id = EXCLUDED.tag_id))
    RETURNING tag_id`;
  return rows.length;
}

/** 主动向泰格拉取本店衣柜运行状态（可选同时拉取芯片号）并更新对账缓存 */
export async function reconcileClothesLockers(
  deps: SyncDeps,
  opts: { pullCards?: boolean; ctx?: OpContext } = {},
  controller: LockerController = lockerControllerFor(deps.config.lockers),
): Promise<LockerSyncOverview> {
  const storeId = currentStoreId();
  if (!canSyncForStore(deps.config, storeId, controller)) {
    throw new AppError(503, 'LOCKER_SYNC_NOT_CONFIGURED', '还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync），不能拉取泰格状态');
  }
  const tags = await deps.sql<{ id: string; code: string; zone: TagZone; kind: TagKind; vipLevel: number | null; cardUid: string | null }[]>`
    SELECT id, code, zone, kind, vip_level, card_uid
    FROM hand_tags
    WHERE store_id = ${storeId} AND deleted_at IS NULL AND placeholder_of IS NULL
    ORDER BY code`;
  const liveTags = tags.filter((t) => !isPlaceholderTag(t.code));
  if (!liveTags.length) return getClothesSyncOverview(deps, controller);
  const metas: LockerClothesMeta[] = liveTags.map((t) => ({ code: t.code, zone: t.zone, kind: t.kind, vipLevel: t.vipLevel, cardUid: t.cardUid }));
  const statuses: Awaited<ReturnType<LockerController['clothesStatus']>> = [];
  const cards: Array<{ code: string; cardUid: string | null; known: boolean }> = [];
  try {
    // 实机泰格 SQLite 每查询 50 柜约 0.75s（200 柜超 3s 易撞 5s 桥超时）；按 50 柜分批 + 受控双路并发（最多 2 批在途）兼顾实机安全与对账提速
    const batches: LockerClothesMeta[][] = [];
    for (let i = 0; i < metas.length; i += 50) batches.push(metas.slice(i, i + 50));
    const statusBatches: Array<Awaited<ReturnType<LockerController['clothesStatus']>> | undefined> = [];
    const cardBatches: Array<Array<{ code: string; cardUid: string | null; known: boolean }> | undefined> = [];
    let cursor = 0;
    let firstError: unknown = null;
    const workers = Array.from({ length: Math.min(2, batches.length) }, async () => {
      while (firstError === null) {
        const idx = cursor++;
        if (idx >= batches.length) break;
        try {
          const slice = batches[idx]!;
          statusBatches[idx] = await controller.clothesStatus(slice);
          if (opts.pullCards) cardBatches[idx] = await controller.clothesCards(slice);
        } catch (err) {
          if (firstError === null) firstError = err;
          break;
        }
      }
    });
    await Promise.all(workers);
    if (firstError !== null) throw firstError;
    for (const part of statusBatches) if (part) statuses.push(...part);
    if (opts.pullCards) for (const part of cardBatches) if (part) cards.push(...part);
  } catch (error) {
    throw new AppError(502, 'LOCKER_CONTROLLER_DOWN', `柜锁桥没有回应，暂时拉不到泰格锁柜状态（${error instanceof Error ? error.message : String(error)}）`);
  }
  const byCode = new Map(liveTags.map((t) => [t.code.toUpperCase(), { id: Number(t.id), code: t.code }]));
  const cardByCode = new Map(cards.map((c) => [c.code.toUpperCase(), c]));
  const updates: Parameters<typeof saveRemoteSnapshots>[2] extends readonly (infer T)[] ? T[] : never = [];
  for (const s of statuses) {
    const tag = byCode.get(s.code.toUpperCase());
    if (!tag) continue;
    const cardHit = cardByCode.get(s.code.toUpperCase());
    if (!s.known && !cardHit?.known) continue;
    updates.push({
      tagId: tag.id,
      code: tag.code,
      runMode: s.runMode,
      runStatus: s.known ? s.runStatus : null,
      sellStatus: s.sellStatus,
      handStatus: s.handStatus,
      cardUid: cardHit ? cardHit.cardUid : s.cardUid,
      hasCardUid: !!cardHit || s.cardUid !== null,
    });
  }
  await saveRemoteSnapshots(deps.sql, storeId, updates);
  await backfillInStoreDesired(deps.sql, storeId);
  const overview = await getClothesSyncOverview(deps, controller);
  if (opts.ctx) {
    await auditOp(deps.sql, opts.ctx, {
      action: 'locker_clothes_reconciled',
      targetType: 'store',
      targetId: storeId,
      detail: {
        pullCards: !!opts.pullCards,
        updated: updates.length,
        summary: overview.summary,
        driver: controller.info.driver,
      },
    });
  }
  return overview;
}

/**
 * 立刻重试本店待同步 / 失败 / 待确认的衣柜。每分钟任务与柜况页「一键重试」都带总时长和「不回话就停」：
 * 前者不拖住共享的每分钟任务，后者不让页面先等超时。remaining 是这次没轮到的
 */
export async function retryFailedClothesSync(
  deps: SyncDeps,
  ctx?: OpContext,
  controller: LockerController = lockerControllerFor(deps.config.lockers),
  opts: { maxDurationMs?: number; stopOnUncertain?: boolean } = {},
): Promise<LockerRetryResult> {
  const storeId = currentStoreId();
  if (!canSyncForStore(deps.config, storeId, controller)) {
    if (ctx) throw new AppError(503, 'LOCKER_SYNC_NOT_CONFIGURED', '还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    return { attempted: 0, succeeded: 0, failed: 0, bridgeUnavailable: false, remaining: 0 };
  }
  await backfillInStoreDesired(deps.sql, storeId);
  const rows = await deps.sql<{ tagId: string; code: string }[]>`
    SELECT s.tag_id, t.code
    FROM locker_sync_states s
    JOIN hand_tags t ON t.id = s.tag_id
    WHERE s.store_id = ${storeId}
      AND t.deleted_at IS NULL
      AND s.desired_mode IS NOT NULL
      AND s.sync_status IN ('pending', 'failed', 'uncertain')
      AND (${Boolean(ctx)} OR s.next_retry_at IS NULL OR s.next_retry_at <= now())
    -- 客人在店、等着开柜的先补；空柜关锁晚一会儿不耽误人
    ORDER BY (s.desired_mode = 'in' AND EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = s.tag_id AND v.status = 'open')) DESC, s.updated_at ASC, s.tag_id`;
  const startedAt = Date.now();
  let attempted = 0;
  let succeeded = 0;
  let failed = 0;
  let bridgeUnavailable = false;
  await eachIsolated(
    rows,
    async (r) => {
      if (opts.stopOnUncertain && bridgeUnavailable) return;
      if (opts.maxDurationMs !== undefined && attempted > 0 && Date.now() - startedAt >= opts.maxDurationMs) return;
      const tagId = Number(r.tagId);
      // 这一柜正在下发（刚发牌、刚结账那一笔还没回来）：不排在它后面再等一遍
      if (tagChains.has(tagId)) return;
      attempted += 1;
      let res: LockerModeResult | null = null;
      await enqueueSerial(tagId, async () => {
        res = await drainTagSync(deps, tagId, controller, ctx ?? null);
      });
      const out = res as LockerModeResult | null;
      if (out?.ok) {
        succeeded += 1;
      } else {
        failed += 1;
        if (out?.uncertain) bridgeUnavailable = true;
      }
    },
    (r) => `衣柜 ${r.code}`,
  );
  return { attempted, succeeded, failed, bridgeUnavailable, remaining: rows.length - attempted };
}

const BridgeCabinetStatusBody = z.object({
  command: z.string().trim().max(16).optional(),
  items: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(32),
        zone: z.enum(['male', 'female', 'child']).optional(),
        runMode: z.enum(LOCKER_REMOTE_MODES).nullable().optional(),
        runStatus: z.enum(LOCKER_REMOTE_RUN_STATUSES).nullable().optional(),
        sellStatus: z.enum(LOCKER_REMOTE_SELL_STATUSES).nullable().optional(),
        handStatus: z.enum(LOCKER_REMOTE_HAND_STATUSES).nullable().optional(),
        cardUid: z.string().trim().max(64).nullable().optional(),
      }),
    )
    .max(1000)
    .default([]),
});

const stripLeadingZeros = (digits: string) => digits.replace(/^0+(?=\d)/, '');

/** 接收柜锁桥转发来的泰格 /sendCabinetStatus 实时衣柜状态推送（兼容无分区编号推送纯数字柜号如 8060 → A8060） */
export async function recordBridgeCabinetStatus(deps: SyncDeps, rawBody: unknown): Promise<{ ok: true; updated: number }> {
  const input = parse(BridgeCabinetStatusBody, rawBody ?? {});
  const storeId = deps.config.lockers.storeId;
  if (!input.items.length) return { ok: true, updated: 0 };
  const codes = [...new Set(input.items.map((x) => x.code.toUpperCase()))];
  const tags = await deps.sql<{ id: string; code: string; zone: TagZone }[]>`
    SELECT id, code, zone FROM hand_tags
    WHERE store_id = ${storeId} AND deleted_at IS NULL AND placeholder_of IS NULL AND upper(code) = ANY(${codes}::text[])`;
  const byCode = new Map(tags.map((t) => [t.code.toUpperCase(), { id: Number(t.id), code: t.code, zone: t.zone }]));

  // 当泰格现场未配分区编号（cabinetSpaceCode=""）时，推送回调只带纯数字编号（如 "8060" / "6001"）：
  // 仅对未精确命中的纯数字项按本店手牌数字后缀无歧义回查（唯一命中或按 zone 消歧唯一命中才落盘，绝不猜测）
  const unmatchedDigits = input.items.some((it) => !byCode.has(it.code.toUpperCase()) && /^\d+$/.test(it.code));
  const byDigits = new Map<string, Array<{ id: number; code: string; zone: TagZone }>>();
  if (unmatchedDigits) {
    const storeTags = await deps.sql<{ id: string; code: string; zone: TagZone }[]>`
      SELECT id, code, zone FROM hand_tags
      WHERE store_id = ${storeId} AND deleted_at IS NULL AND placeholder_of IS NULL`;
    for (const t of storeTags) {
      if (isPlaceholderTag(t.code)) continue;
      const m = /^[A-Z]{0,2}(\d+)$/.exec(t.code.toUpperCase());
      if (!m) continue;
      const key = stripLeadingZeros(m[1]!);
      const bucket = byDigits.get(key) ?? [];
      bucket.push({ id: Number(t.id), code: t.code, zone: t.zone });
      byDigits.set(key, bucket);
    }
  }

  const updates: Parameters<typeof saveRemoteSnapshots>[2] extends readonly (infer T)[] ? T[] : never = [];
  for (const it of input.items) {
    const upper = it.code.toUpperCase();
    let tag = byCode.get(upper);
    if (!tag && /^\d+$/.test(upper)) {
      const candidates = byDigits.get(stripLeadingZeros(upper)) ?? [];
      if (candidates.length === 1) {
        tag = candidates[0];
      } else if (candidates.length > 1 && it.zone) {
        const zoned = candidates.filter((c) => c.zone === it.zone);
        if (zoned.length === 1) tag = zoned[0];
      }
    }
    if (!tag || isPlaceholderTag(tag.code)) continue;
    const cleanedCard = it.cardUid ? normalizeCardUid(it.cardUid) : null;
    const validCard = cleanedCard && CARD_UID_PATTERN.test(cleanedCard) ? cleanedCard : null;
    updates.push({
      tagId: tag.id,
      code: tag.code,
      runMode: it.runMode ?? null,
      runStatus: it.runStatus ?? null,
      sellStatus: it.sellStatus ?? null,
      handStatus: it.handStatus ?? null,
      cardUid: validCard,
      hasCardUid: validCard !== null,
    });
  }
  const updated = await runInStore(storeId, () => saveRemoteSnapshots(deps.sql, storeId, updates));
  return { ok: true, updated };
}

/** 每分钟后台定时任务（jobs.ts 调用）：有界时间预算 + 桥不可达快速熔断重试失败同步，并在桥可达时每 5 分钟轻量对账 */
export async function sweepClothesLockerSync(deps: SyncDeps, now = new Date(), budgetMs = SWEEP_BUDGET_MS): Promise<number> {
  const cfg = deps.config.lockers;
  const controller = lockerControllerFor(cfg);
  if (!controller.info.canSync) return 0;
  return runInStore(cfg.storeId, async () => {
    const startedAt = Date.now();
    const r = await retryFailedClothesSync(deps, undefined, controller, {
      maxDurationMs: budgetMs,
      stopOnUncertain: true,
    });
    if (r.bridgeUnavailable) return r.succeeded;
    if (Date.now() - startedAt >= budgetMs && r.attempted < SWEEP_FAST_BRIDGE) return r.succeeded;
    let gate = autoReconcileGate.get(deps.config);
    if (!gate) {
      gate = every(AUTO_RECONCILE_INTERVAL_MS);
      autoReconcileGate.set(deps.config, gate);
    }
    if (gate(now.getTime())) {
      await reconcileClothesLockers(deps, { pullCards: false }, controller);
    }
    return r.succeeded;
  });
}

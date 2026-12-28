// 泰格 V4.0 衣柜锁同步引擎（店主 2026-12-27 / 12-28，docs/LOCKERS_V8149.md 第 9 节）：
//   · 只对接衣柜（含 VIP 柜）；锁牌外出不转消费模式；反结账默认不自动解锁（柜况页手动触发）。
//   · 三态灯效与离场待清洁闭环（第 9.5 节）：
//       - 未使用/清扫完毕：free（灭灯关锁，手牌不可开）
//       - 开牌/在店/用户刷卡开完后：in（暖色常亮，手牌可开）
//       - 结账/先离场/换牌旧柜（开启 LOCKER_CLEANING_ON_LEAVE 时）：手牌自动标 cleaning（发卡台拦截不可发）+ 下发 out（蓝光常亮待清扫）
//       - 服务员清扫完成：① 柜前刷泰格清扫卡 → 泰格回调/对账回报 free 时自动把 cleaning 恢复 normal 并推进 synced；
//                         ② 柜况页点单柜/本区「清洁完成」→ 恢复 normal 并下发 free 灭灯锁柜。
//   · 事务外异步下发 + 单柜串行状态收敛（desired_seq）：在业务事务内按 tag_id 升序落盘目标模式与 desired_seq，提交后内存按 tagId 串行调桥；
//     泰格断网绝不阻塞开牌与结账，每分钟后台任务按指数退避补偿并每 5 分钟轻量对账。

import { z } from 'zod';
import { isPlaceholderTag, tagArea, type FrontdeskBoard, type TagKind, type TagServiceStatus, type TagZone } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import {
  computeLockerSyncIssues,
  LOCKER_REMOTE_HAND_STATUSES,
  LOCKER_REMOTE_MODES,
  LOCKER_REMOTE_RUN_STATUSES,
  LOCKER_REMOTE_SELL_STATUSES,
  type LockerCleanOpLookupResult,
  type LockerClothesMeta,
  type LockerClothesMode,
  type LockerModeResult,
  type LockerRemoteHandStatus,
  type LockerRemoteMode,
  type LockerRemoteRunStatus,
  type LockerRemoteSellStatus,
  type LockerSyncItemView,
  type LockerSyncOverview,
  type LockerSyncSource,
  type LockerSyncStatus,
  type LockerSyncSummary,
} from '@shared/lockers';
import type { AppConfig } from '../config';
import type { Sql, Tx } from '../db';
import { lockerControllerFor, type LockerController } from '../devices/locker-controller';
import { writeAudit } from '../lib/audit';
import type { OpContext } from '../lib/context';
import { AppError, conflict, notFound } from '../lib/errors';
import { assertNotFenced, fenceKey, isFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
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

const RETRY_BASE_SECONDS = 15;
const RETRY_MAX_SECONDS = 300;
const AUTO_RECONCILE_INTERVAL_MS = 5 * 60_000;
const SWEEP_RETRY_LIMIT = 10;
const SWEEP_BUDGET_MS = 5_000;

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

/** 本店离场（结账 / 先离场 / 换牌旧柜）时是否自动标待清洁（蓝光脏柜） */
export function shouldMarkCleaningOnLeave(config: AppConfig, storeId: number = currentStoreId(), controller: LockerController = lockerControllerFor(config.lockers)): boolean {
  return canSyncForStore(config, storeId, controller) && config.lockers.cleaningOnLeave !== false;
}

/** 给发卡台/柜况共用的手牌板附带泰格衣柜锁实时同步与报警实况（未接 sync 时原样返回） */
export async function withBoardLockerSync(db: Sql | Tx, config: AppConfig, board: FrontdeskBoard, controller: LockerController = lockerControllerFor(config.lockers)): Promise<FrontdeskBoard> {
  const storeId = currentStoreId();
  if (!canSyncForStore(config, storeId, controller)) return board;
  const syncRows = await db<
    {
      tagId: string;
      syncStatus: LockerSyncStatus;
      desiredMode: LockerClothesMode | null;
      remoteMode: LockerRemoteMode | null;
      remoteRunStatus: LockerRemoteRunStatus | null;
      remoteCardUid: string | null;
      localCardUid: string | null;
    }[]
  >`
    SELECT t.id AS tag_id, t.card_uid AS local_card_uid,
           s.sync_status, s.desired_mode, s.remote_mode, s.remote_run_status, s.remote_card_uid
    FROM hand_tags t
    LEFT JOIN locker_sync_states s ON s.tag_id = t.id
    WHERE t.store_id = ${storeId} AND t.deleted_at IS NULL AND t.placeholder_of IS NULL`;
  const byId = new Map(syncRows.map((r) => [Number(r.tagId), r]));
  let lockerAlarms = 0;
  let lockerSyncErrors = 0;
  const tags = board.tags.map((t) => {
    const s = byId.get(Number(t.id));
    const syncStatus: LockerSyncStatus = s?.syncStatus ?? 'idle';
    const remoteMode = s?.remoteMode ?? null;
    const remoteRunStatus = s?.remoteRunStatus ?? null;
    const lockerSync = {
      syncStatus,
      desiredMode: s?.desiredMode ?? null,
      remoteMode,
      remoteRunStatus,
      issues: computeLockerSyncIssues({
        inStore: t.visit !== null,
        serviceStatus: t.serviceStatus,
        syncStatus,
        remoteMode,
        remoteRunStatus,
        remoteCardUid: s?.remoteCardUid ?? null,
        localCardUid: s?.localCardUid ?? null,
      }),
    };
    if (remoteRunStatus === 'comm_fault' || remoteRunStatus === 'lock_fault') lockerAlarms += 1;
    if (syncStatus === 'failed' || syncStatus === 'uncertain') lockerSyncErrors += 1;
    return { ...t, lockerSync };
  });
  return { ...board, tags, stats: { ...board.stats, lockerAlarms, lockerSyncErrors } };
}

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
      desired_source = EXCLUDED.desired_source,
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
  desiredSource: LockerSyncSource | null;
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
              remote_run_status = COALESCE(remote_run_status, 'ok'),
              remote_reported_at = now(),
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
        source: row.desiredSource ?? 'manual',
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
 *   · 事务回滚时一并回滚；事务提交后再调用 dispatchClothesSync 在事务外异步下发硬件。
 */
export async function stageClothesSyncTx(tx: Tx, deps: SyncDeps, tasks: readonly ClothesSyncTask[], controller: LockerController = lockerControllerFor(deps.config.lockers)): Promise<number[]> {
  if (!tasks.length) return [];
  const fallbackStore = currentStoreId();
  const dedup = new Map<number, ClothesSyncTask & { storeId: number }>();
  for (const t of tasks) {
    const storeId = t.storeId ?? fallbackStore;
    if (!canSyncForStore(deps.config, storeId, controller)) continue;
    dedup.set(t.tagId, { ...t, storeId });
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
        await drainTagSync(deps, tagId, controller, null);
      } catch {
        // 后台异步补偿会在下一分钟自动重试，不让未捕获异常退出进程
      }
    });
  }
}

/**
 * 客人离场收回实物手牌时（结账、团员先离场、代付离场、换牌旧柜）在业务事务内统一登记同步任务：
 *   · 开启 LOCKER_CLEANING_ON_LEAVE（默认开）且门店接了 sync：先把正常且未锁定的衣柜置为 cleaning（待清洁/蓝光脏柜，发卡台立即拦截不可再发），
 *     同时下发 desired_mode = 'out'（泰格蓝光常亮）；
 *   · 若已锁定的旧牌（如挂失换牌 lockOld）或关闭了离场待清洁：直接下发 desired_mode = 'free'（灭灯关锁）。
 * 锁顺序：调用方已在业务事务开头按 id 升序锁住对应 hand_tags，此处只更新这些已锁行，随后按 tag_id 升序 upsert locker_sync_states，绝不死锁。
 */
export async function stageClothesLeaveTx(
  tx: Tx,
  deps: SyncDeps,
  tasks: readonly { tagId: number; storeId?: number; source: LockerSyncSource; reason: string; skipCleaning?: boolean }[],
  controller: LockerController = lockerControllerFor(deps.config.lockers),
): Promise<number[]> {
  if (!tasks.length) return [];
  const fallbackStore = currentStoreId();
  const dedup = new Map<number, { tagId: number; storeId: number; source: LockerSyncSource; reason: string; skipCleaning: boolean }>();
  for (const t of tasks) {
    const storeId = t.storeId ?? fallbackStore;
    if (!canSyncForStore(deps.config, storeId, controller)) continue;
    dedup.set(t.tagId, { tagId: t.tagId, storeId, source: t.source, reason: t.reason, skipCleaning: Boolean(t.skipCleaning) });
  }
  if (!dedup.size) return [];

  const ids = [...dedup.keys()].sort((a, b) => a - b);
  const rows = await tx<{ id: string; storeId: string; code: string; locked: boolean; active: boolean; serviceStatus: TagServiceStatus }[]>`
    SELECT id, store_id, code, locked, active, service_status
    FROM hand_tags
    WHERE id IN ${tx(ids)} AND deleted_at IS NULL
    ORDER BY id`;

  const syncTasks: ClothesSyncTask[] = [];
  for (const r of rows) {
    if (isPlaceholderTag(r.code)) continue;
    const tagId = Number(r.id);
    const task = dedup.get(tagId);
    if (!task || Number(r.storeId) !== task.storeId) continue;
    const enterCleaning = deps.config.lockers.cleaningOnLeave !== false && !task.skipCleaning && r.active && !r.locked && r.serviceStatus === 'normal';
    if (enterCleaning) {
      await tx`
        UPDATE hand_tags
        SET service_status = 'cleaning',
            service_note = '离场待清洁',
            service_by = NULL,
            service_at = now(),
            updated_at = now()
        WHERE id = ${tagId} AND service_status = 'normal'`;
      syncTasks.push({ tagId, storeId: task.storeId, mode: 'out', source: task.source, reason: `${task.reason}（蓝光待清洁）` });
    } else {
      syncTasks.push({ tagId, storeId: task.storeId, mode: 'free', source: task.source, reason: task.reason });
    }
  }
  return stageClothesSyncTx(tx, deps, syncTasks, controller);
}

/** 柜况页手动同步单柜（反结账恢复解锁、手动标蓝光待清、异常校准、失败立即重发） */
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
  const tag = await withTx(deps.sql, async (tx) => {
    const [row] = await tx<{ id: string; code: string; serviceStatus: TagServiceStatus; inUse: boolean }[]>`
      SELECT t.id, t.code, t.service_status,
             EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open') AS in_use
      FROM hand_tags t
      WHERE t.id = ${tagId} AND t.store_id = ${storeId} AND t.deleted_at IS NULL
      FOR UPDATE OF t`;
    if (!row || isPlaceholderTag(row.code)) throw notFound('没有这个衣柜');
    if (mode === 'free' && !row.inUse && row.serviceStatus === 'cleaning') {
      await tx`
        UPDATE hand_tags SET service_status = 'normal', service_note = NULL, service_by = NULL, service_at = NULL, updated_at = now()
        WHERE id = ${tagId}`;
    } else if (mode === 'out' && !row.inUse && row.serviceStatus === 'normal') {
      await tx`
        UPDATE hand_tags SET service_status = 'cleaning', service_note = '待清洁', service_by = ${ctx.actor.id}, service_at = now(), updated_at = now()
        WHERE id = ${tagId}`;
    }
    await upsertDesiredModeTx(tx, storeId, tagId, row.code, mode, 'manual', reason);
    return row;
  });
  let result: LockerModeResult | null = null;
  await enqueueSerial(tagId, async () => {
    result = await drainTagSync(deps, tagId, controller, ctx);
  });
  return result ?? { code: tag.code, mode, ok: false, uncertain: true, message: '同步结果待确认，请刷新柜况核对' };
}

const cleanOpAbandoned = () => conflict('OP_ABANDONED', '这笔清洁完成操作已在「结果待确认」时由员工作废，不会再生效；如仍需要，请重新操作');

/** 单柜「清洁完成」：把待清洁（cleaning）恢复为空闲可发（normal），若接了泰格同步则同步下发 free（灭灯锁柜）；带 clientKey 幂等与作废栅栏 */
export async function markClothesCleaned(
  deps: SyncDeps,
  tagId: number,
  clientKey: string,
  reason: string,
  ctx: OpContext,
  controller: LockerController = lockerControllerFor(deps.config.lockers),
): Promise<{ tagId: number; code: string; synced: LockerModeResult | null; replayed: boolean }> {
  const storeId = currentStoreId();
  const canSync = canSyncForStore(deps.config, storeId, controller);
  const requestHash = hashRequest({ op: 'locker_clean_single', storeId, tagId, reason });
  const { code, shouldSync, replayed } = await withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, clientKey);
    const [done] = await tx<{ storeId: string; opKind: string; requestHash: string; cleanedCodes: string[] }[]>`
      SELECT store_id, op_kind, request_hash, cleaned_codes
      FROM locker_clean_ops
      WHERE client_key = ${clientKey}::uuid`;
    if (done) {
      if (Number(done.storeId) !== storeId || done.opKind !== 'single' || done.requestHash !== requestHash) {
        throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的清洁完成请求，请刷新页面后重新操作');
      }
      return { code: done.cleanedCodes[0] ?? '', shouldSync: false, replayed: true };
    }
    await assertNotFenced(tx, clientKey, 'locker_clean', cleanOpAbandoned);
    const [row] = await tx<{ id: string; code: string; serviceStatus: TagServiceStatus; inUse: boolean }[]>`
      SELECT t.id, t.code, t.service_status,
             EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open') AS in_use
      FROM hand_tags t
      WHERE t.id = ${tagId} AND t.store_id = ${storeId} AND t.deleted_at IS NULL
      FOR UPDATE OF t`;
    if (!row || isPlaceholderTag(row.code)) throw notFound('没有这个衣柜');
    if (row.inUse) throw conflict('TAG_IN_USE', `衣柜 ${row.code} 正在使用中，不能标清洁完成`);
    if (row.serviceStatus !== 'cleaning') throw conflict('TAG_NOT_CLEANING', `衣柜 ${row.code} 当前不是待清洁状态`);
    await tx`
      UPDATE hand_tags SET service_status = 'normal', service_note = NULL, service_by = NULL, service_at = NULL, updated_at = now()
      WHERE id = ${tagId}`;
    await tx`
      INSERT INTO locker_clean_ops (client_key, store_id, op_kind, request_hash, tag_id, zone_key, cleaned_codes, skipped_codes, reason, operator_id)
      VALUES (${clientKey}::uuid, ${storeId}, 'single', ${requestHash}, ${tagId}, NULL, ${[row.code]}::text[], ${[]}::text[], ${reason}, ${ctx.actor.id})`;
    await auditOp(tx, ctx, {
      action: 'locker_clothes_cleaned',
      targetType: 'hand_tag',
      targetId: tagId,
      detail: { clientKey, code: row.code, reason, auto: false, via: 'manual' },
    });
    if (canSync) {
      await upsertDesiredModeTx(tx, storeId, tagId, row.code, 'free', 'clean_done', `清洁完成灭灯：${reason}`);
    }
    return { code: row.code, shouldSync: canSync, replayed: false };
  });
  let synced: LockerModeResult | null = null;
  if (shouldSync) {
    await enqueueSerial(tagId, async () => {
      synced = await drainTagSync(deps, tagId, controller, ctx);
    });
  }
  return { tagId, code, synced, replayed };
}

/** 分区批量「本区清扫完」（F7）：把指定分区（如 male:A / female:VIP）所有待清洁衣柜恢复为空闲可发（排除 excludeCodes），并异步下发 free 灭灯锁柜；带 clientKey 幂等与作废栅栏 */
export async function markZoneClothesCleaned(
  deps: SyncDeps,
  zoneKey: string,
  excludeCodes: readonly string[],
  clientKey: string,
  reason: string,
  ctx: OpContext,
  controller: LockerController = lockerControllerFor(deps.config.lockers),
): Promise<{ cleanedCodes: string[]; skippedCodes: string[]; zoneKey: string; replayed: boolean }> {
  const storeId = currentStoreId();
  const canSync = canSyncForStore(deps.config, storeId, controller);
  const parts = zoneKey.split(':');
  const sex = parts[0] as TagZone;
  const area = parts[1] ?? '';
  if (!['male', 'female', 'child'].includes(sex) || !area) {
    throw new AppError(400, 'BAD_ZONE_KEY', '分区参数格式不正确（如 male:A、female:VIP）');
  }
  const excludedList = [...new Set(excludeCodes.map((c) => c.trim().toUpperCase()).filter(Boolean))].sort();
  const excluded = new Set(excludedList);
  const requestHash = hashRequest({ op: 'locker_clean_zone', storeId, zoneKey, excludeCodes: excludedList, reason });
  const { cleanedIds, cleanedCodes, skippedCodes, replayed } = await withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, clientKey);
    const [done] = await tx<{ storeId: string; opKind: string; requestHash: string; cleanedCodes: string[]; skippedCodes: string[] }[]>`
      SELECT store_id, op_kind, request_hash, cleaned_codes, skipped_codes
      FROM locker_clean_ops
      WHERE client_key = ${clientKey}::uuid`;
    if (done) {
      if (Number(done.storeId) !== storeId || done.opKind !== 'zone' || done.requestHash !== requestHash) {
        throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的本区清扫请求，请刷新页面后重新操作');
      }
      return { cleanedIds: [] as number[], cleanedCodes: done.cleanedCodes, skippedCodes: done.skippedCodes, replayed: true };
    }
    await assertNotFenced(tx, clientKey, 'locker_clean', cleanOpAbandoned);
    const rows = await tx<{ id: string; code: string; kind: TagKind; inUse: boolean }[]>`
      SELECT t.id, t.code, t.kind,
             EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open') AS in_use
      FROM hand_tags t
      WHERE t.store_id = ${storeId}
        AND t.deleted_at IS NULL
        AND t.placeholder_of IS NULL
        AND t.zone = ${sex}
        AND t.service_status = 'cleaning'
      ORDER BY t.id
      FOR UPDATE OF t`;
    const matched = rows.filter((r) => {
      if (isPlaceholderTag(r.code) || r.inUse) return false;
      const keyArea = r.kind === 'vip' ? 'VIP' : tagArea(r.code) || '—';
      return keyArea === area;
    });
    const toClean: { id: number; code: string }[] = [];
    const skipped: string[] = [];
    for (const r of matched) {
      if (excluded.has(r.code.toUpperCase())) skipped.push(r.code);
      else toClean.push({ id: Number(r.id), code: r.code });
    }
    if (toClean.length) {
      const ids = toClean.map((x) => x.id);
      await tx`
        UPDATE hand_tags SET service_status = 'normal', service_note = NULL, service_by = NULL, service_at = NULL, updated_at = now()
        WHERE id IN ${tx(ids)}`;
      if (canSync) {
        await stageClothesSyncTx(
          tx,
          deps,
          toClean.map((x) => ({ tagId: x.id, storeId, mode: 'free' as const, source: 'clean_done' as const, reason: `本区清扫完灭灯：${reason}` })),
          controller,
        );
      }
      await auditOp(tx, ctx, {
        action: 'locker_clothes_cleaned',
        targetType: 'store',
        targetId: storeId,
        detail: { clientKey, zoneKey, cleanedCodes: toClean.map((x) => x.code), skippedCodes: skipped, reason, auto: false, via: 'zone_batch' },
      });
    }
    await tx`
      INSERT INTO locker_clean_ops (client_key, store_id, op_kind, request_hash, tag_id, zone_key, cleaned_codes, skipped_codes, reason, operator_id)
      VALUES (${clientKey}::uuid, ${storeId}, 'zone', ${requestHash}, NULL, ${zoneKey}, ${toClean.map((x) => x.code)}::text[], ${skipped}::text[], ${reason}, ${ctx.actor.id})`;
    return { cleanedIds: toClean.map((x) => x.id), cleanedCodes: toClean.map((x) => x.code), skippedCodes: skipped, replayed: false };
  });
  if (!replayed && canSync && cleanedIds.length) dispatchClothesSync(deps, cleanedIds, controller);
  return { cleanedCodes, skippedCodes, zoneKey, replayed };
}

/** 「结果待确认」按操作编号查回清洁完成记录（仅查本店） */
export async function lookupClothesCleanOp(deps: SyncDeps, clientKey: string): Promise<LockerCleanOpLookupResult> {
  const storeId = currentStoreId();
  const [row] = await deps.sql<
    {
      clientKey: string;
      opKind: 'single' | 'zone';
      tagId: string | null;
      zoneKey: string | null;
      cleanedCodes: string[];
      skippedCodes: string[];
      reason: string;
      createdAt: Date;
    }[]
  >`
    SELECT client_key, op_kind, tag_id, zone_key, cleaned_codes, skipped_codes, reason, created_at
    FROM locker_clean_ops
    WHERE client_key = ${clientKey}::uuid AND store_id = ${storeId}`;
  if (row) {
    return {
      found: true,
      abandoned: false,
      op: {
        clientKey: row.clientKey,
        opKind: row.opKind,
        tagId: row.tagId ? Number(row.tagId) : null,
        zoneKey: row.zoneKey,
        cleanedCodes: row.cleanedCodes,
        skippedCodes: row.skippedCodes,
        reason: row.reason,
        createdAt: iso(row.createdAt) ?? '',
      },
    };
  }
  return { found: false, abandoned: await isFenced(deps.sql, clientKey, ['locker_clean']), op: null };
}

/** 「结果待确认」确认作废清洁完成操作编号：已经生效的只查回、不作废；未生效的登记 op_fences（locker_clean）阻止迟到请求 */
export async function abandonClothesCleanOp(deps: SyncDeps, clientKey: string, ctx: OpContext): Promise<LockerCleanOpLookupResult> {
  const out = await withTx(deps.sql, async (tx) => {
    const r = await fenceKey(tx, clientKey, 'locker_clean', ctx.actor.id);
    if ('inserted' in r && r.inserted) {
      await auditOp(tx, ctx, {
        action: 'frontdesk_abandon',
        targetType: 'operation',
        targetId: clientKey,
        detail: { key: clientKey, type: 'locker_clean' },
      });
    }
    return r;
  });
  if ('existingOpType' in out) return lookupClothesCleanOp(deps, clientKey);
  return { found: false, abandoned: true, op: null };
}

/** 读取本店衣柜同步总览（供柜况页 10 秒轮询与对账后返回） */
export async function getClothesSyncOverview(deps: SyncDeps, controller: LockerController = lockerControllerFor(deps.config.lockers)): Promise<LockerSyncOverview> {
  const storeId = currentStoreId();
  const enabled = canSyncForStore(deps.config, storeId, controller);
  if (!enabled) {
    return { enabled: false, summary: { total: 0, synced: 0, pending: 0, failed: 0, fault: 0, modeMismatch: 0, cardMismatch: 0 }, items: [] };
  }
  const rows = await deps.sql<
    {
      tagId: string;
      code: string;
      localCardUid: string | null;
      serviceStatus: TagServiceStatus;
      inStore: boolean;
      desiredMode: LockerClothesMode | null;
      desiredSeq: string | null;
      desiredSource: LockerSyncSource | null;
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
    SELECT t.id AS tag_id, t.code, t.card_uid AS local_card_uid, t.service_status,
           EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open') AS in_store,
           s.desired_mode, s.desired_seq, s.desired_source, s.desired_reason, s.desired_at,
           s.applied_mode, s.sync_status, s.last_attempt_at, s.synced_at, s.last_error, s.retry_count, s.next_retry_at,
           s.remote_mode, s.remote_run_status, s.remote_sell_status, s.remote_hand_status, s.remote_card_uid, s.remote_reported_at
    FROM hand_tags t
    LEFT JOIN locker_sync_states s ON s.tag_id = t.id
    WHERE t.store_id = ${storeId} AND t.deleted_at IS NULL AND t.placeholder_of IS NULL
    ORDER BY t.code`;

  const summary: LockerSyncSummary = { total: 0, synced: 0, pending: 0, failed: 0, fault: 0, modeMismatch: 0, cardMismatch: 0 };
  const items: LockerSyncItemView[] = [];
  for (const r of rows) {
    if (isPlaceholderTag(r.code)) continue;
    const syncStatus: LockerSyncStatus = r.syncStatus ?? 'idle';
    const expectedMode: LockerClothesMode = r.inStore ? 'in' : r.serviceStatus === 'cleaning' ? 'out' : 'free';
    const issues = computeLockerSyncIssues({
      inStore: r.inStore,
      serviceStatus: r.serviceStatus,
      syncStatus,
      remoteMode: r.remoteMode,
      remoteRunStatus: r.remoteRunStatus,
      remoteCardUid: r.remoteCardUid,
      localCardUid: r.localCardUid,
    });
    summary.total += 1;
    if (syncStatus === 'synced') summary.synced += 1;
    else if (syncStatus === 'pending') summary.pending += 1;
    else if (syncStatus === 'failed' || syncStatus === 'uncertain') summary.failed += 1;
    if (issues.includes('hardware_fault')) summary.fault += 1;
    if (issues.includes('mode_mismatch')) summary.modeMismatch += 1;
    if (issues.includes('card_mismatch')) summary.cardMismatch += 1;
    items.push({
      tagId: Number(r.tagId),
      code: r.code,
      inStore: r.inStore,
      serviceStatus: r.serviceStatus,
      expectedMode,
      desiredMode: r.desiredMode,
      desiredSeq: Number(r.desiredSeq ?? 0),
      desiredSource: r.desiredSource,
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
      remoteRunStatus: r.remoteRunStatus,
      remoteSellStatus: r.remoteSellStatus,
      remoteHandStatus: r.remoteHandStatus,
      remoteCardUid: r.remoteCardUid,
      remoteReportedAt: iso(r.remoteReportedAt),
      localCardUid: r.localCardUid,
      issues,
    });
  }
  return { enabled: true, summary, items };
}

interface RemoteSnapshotUpdate {
  tagId: number;
  code: string;
  runMode?: LockerRemoteMode | null;
  runStatus?: LockerRemoteRunStatus | null;
  sellStatus?: LockerRemoteSellStatus | null;
  handStatus?: LockerRemoteHandStatus | null;
  cardUid?: string | null;
  hasCardUid?: boolean;
  /** 对账拉取前捕获的 desired_seq（无同步行时为 0）；若期间业务推进了 desired_seq，跳过过时快照覆盖 */
  expectedSeq?: number;
  /**
   * 自动清洁世代栅栏（PR #1072 审查 P1）：
   *   · number：对账拉取前已确认该柜处于 out/synced 的 desired_seq，写回时仍相等才允许按 free 恢复空闲；
   *   · null：对账拉取前尚未处于 out/synced，严禁用本次快照自动清洁；
   *   · undefined：泰格实时推送回调（/sendCabinetStatus），无批量轮询窗口。
   */
  expectedOutSeq?: number | null;
}

/**
 * 批量写入泰格远端状态（主动拉取对账与 /sendCabinetStatus 实时推送共用）：
 *   · 正常仅更新 remote_* 字段，绝不覆盖未完成的 desired_*；对账快照受 expectedSeq 世代栅栏约束，绝不覆盖期间发生过新状态切换的柜；
 *   · 泰格清扫卡自动闭环（第 9.5 节）：当某柜处于 cleaning（待清洁）且已确认泰格切到 out（desired_mode='out'、applied_mode='out'、sync_status='synced'），
 *     且通过 expectedOutSeq 世代核对、无在店来访时，若泰格回报 runMode='free'（服务员刷清扫卡完成打扫、柜锁灭灯），自动按「hand_tags(id 升序) → locker_sync_states(tag_id 升序)」
 *     恢复手牌为 normal（空闲可发）、推进 desired_mode='free' / sync_status='synced' 并记审计 locker_clothes_cleaned。
 */
async function saveRemoteSnapshots(sql: Sql, storeId: number, updates: readonly RemoteSnapshotUpdate[]): Promise<number> {
  if (!updates.length) return 0;
  const ordered = [...updates].sort((a, b) => a.tagId - b.tagId);
  const freeUpdates = ordered.filter((u) => u.runMode === 'free' && u.expectedOutSeq !== null);
  const freeById = new Map(freeUpdates.map((u) => [u.tagId, u]));
  const freeIds = [...freeById.keys()];
  await withTx(sql, async (tx) => {
    const autoCleanable = new Set<number>();
    if (freeIds.length) {
      // 严格遵循全局锁顺序：hand_tags（id 升序 FOR UPDATE）→ locker_sync_states（tag_id 升序）
      const candidates = await tx<{ id: string; desiredSeq: string }[]>`
        SELECT t.id, s.desired_seq
        FROM hand_tags t
        JOIN locker_sync_states s ON s.tag_id = t.id
        WHERE t.id IN ${tx(freeIds)}
          AND t.store_id = ${storeId}
          AND t.deleted_at IS NULL
          AND t.service_status = 'cleaning'
          AND s.desired_mode = 'out'
          AND s.applied_mode = 'out'
          AND s.sync_status = 'synced'
          AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open')
        ORDER BY t.id
        FOR UPDATE OF t`;
      for (const c of candidates) {
        const tagId = Number(c.id);
        const upd = freeById.get(tagId);
        if (!upd) continue;
        if (upd.expectedOutSeq === undefined || Number(c.desiredSeq) === upd.expectedOutSeq) {
          autoCleanable.add(tagId);
        }
      }
    }
    for (const u of ordered) {
      const cleanedByCard = u.runMode === 'free' && autoCleanable.has(u.tagId);
      if (cleanedByCard) {
        await tx`
          UPDATE hand_tags SET service_status = 'normal', service_note = NULL, service_by = NULL, service_at = NULL, updated_at = now()
          WHERE id = ${u.tagId} AND service_status = 'cleaning'`;
        await tx`
          UPDATE locker_sync_states
          SET desired_mode = 'free',
              desired_seq = desired_seq + 1,
              desired_source = 'clean_auto',
              desired_reason = '泰格清扫卡清扫完成灭灯',
              desired_at = now(),
              applied_mode = 'free',
              sync_status = 'synced',
              synced_at = now(),
              last_error = NULL,
              retry_count = 0,
              next_retry_at = NULL,
              remote_mode = 'free',
              remote_run_status = COALESCE(${u.runStatus ?? null}, remote_run_status),
              remote_sell_status = COALESCE(${u.sellStatus ?? null}, remote_sell_status),
              remote_hand_status = COALESCE(${u.handStatus ?? null}, remote_hand_status),
              remote_card_uid = CASE WHEN ${Boolean(u.hasCardUid)} THEN ${u.cardUid ?? null} ELSE COALESCE(${u.cardUid ?? null}, remote_card_uid) END,
              remote_reported_at = now(),
              updated_at = now()
          WHERE tag_id = ${u.tagId}`;
        await writeAudit(tx, {
          staffId: null,
          action: 'locker_clothes_cleaned',
          targetType: 'hand_tag',
          targetId: u.tagId,
          detail: { code: u.code, reason: '泰格清扫卡清扫完成灭灯', auto: true, via: 'taige_cleaner_card' },
        });
        continue;
      }
      if (u.expectedSeq !== undefined) {
        await tx`
          INSERT INTO locker_sync_states (
            tag_id, store_id, tag_code, sync_status,
            remote_mode, remote_run_status, remote_sell_status, remote_hand_status, remote_card_uid, remote_reported_at, updated_at
          ) VALUES (
            ${u.tagId}, ${storeId}, ${u.code}, 'idle',
            ${u.runMode ?? null}, ${u.runStatus ?? null}, ${u.sellStatus ?? null}, ${u.handStatus ?? null},
            ${u.hasCardUid ? (u.cardUid ?? null) : null}, now(), now()
          )
          ON CONFLICT (tag_id) DO UPDATE SET
            store_id = EXCLUDED.store_id,
            tag_code = EXCLUDED.tag_code,
            remote_mode = COALESCE(EXCLUDED.remote_mode, locker_sync_states.remote_mode),
            remote_run_status = COALESCE(EXCLUDED.remote_run_status, locker_sync_states.remote_run_status),
            remote_sell_status = COALESCE(EXCLUDED.remote_sell_status, locker_sync_states.remote_sell_status),
            remote_hand_status = COALESCE(EXCLUDED.remote_hand_status, locker_sync_states.remote_hand_status),
            remote_card_uid = CASE WHEN ${Boolean(u.hasCardUid)} THEN ${u.cardUid ?? null} ELSE COALESCE(EXCLUDED.remote_card_uid, locker_sync_states.remote_card_uid) END,
            remote_reported_at = now(),
            updated_at = now()
          WHERE locker_sync_states.desired_seq = ${u.expectedSeq}`;
      } else {
        await tx`
          INSERT INTO locker_sync_states (
            tag_id, store_id, tag_code, sync_status,
            remote_mode, remote_run_status, remote_sell_status, remote_hand_status, remote_card_uid, remote_reported_at, updated_at
          ) VALUES (
            ${u.tagId}, ${storeId}, ${u.code}, 'idle',
            ${u.runMode ?? null}, ${u.runStatus ?? null}, ${u.sellStatus ?? null}, ${u.handStatus ?? null},
            ${u.hasCardUid ? (u.cardUid ?? null) : null}, now(), now()
          )
          ON CONFLICT (tag_id) DO UPDATE SET
            store_id = EXCLUDED.store_id,
            tag_code = EXCLUDED.tag_code,
            remote_mode = COALESCE(EXCLUDED.remote_mode, locker_sync_states.remote_mode),
            remote_run_status = COALESCE(EXCLUDED.remote_run_status, locker_sync_states.remote_run_status),
            remote_sell_status = COALESCE(EXCLUDED.remote_sell_status, locker_sync_states.remote_sell_status),
            remote_hand_status = COALESCE(EXCLUDED.remote_hand_status, locker_sync_states.remote_hand_status),
            remote_card_uid = CASE WHEN ${Boolean(u.hasCardUid)} THEN ${u.cardUid ?? null} ELSE COALESCE(EXCLUDED.remote_card_uid, locker_sync_states.remote_card_uid) END,
            remote_reported_at = now(),
            updated_at = now()`;
      }
    }
  });
  return updates.length;
}

/** 主动向泰格拉取本店衣柜运行状态（可选同时拉取芯片号）并逐批按世代栅栏写入对账缓存 */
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
  let totalUpdated = 0;
  for (let i = 0; i < liveTags.length; i += 200) {
    const batchTags = liveTags.slice(i, i + 200);
    const batchIds = batchTags.map((t) => Number(t.id));
    // 发起桥请求前捕获本批每张柜的同步世代（desired_seq）与是否已确认进入 out/synced，防止并发结账后被旧快照误清脏柜
    const preStates = await deps.sql<{ tagId: string; desiredSeq: string; desiredMode: LockerClothesMode | null; appliedMode: LockerClothesMode | null; syncStatus: LockerSyncStatus }[]>`
      SELECT tag_id, desired_seq, desired_mode, applied_mode, sync_status
      FROM locker_sync_states
      WHERE tag_id IN ${deps.sql(batchIds)}`;
    const preById = new Map(preStates.map((r) => [Number(r.tagId), r]));
    const slice: LockerClothesMeta[] = batchTags.map((t) => ({ code: t.code, zone: t.zone, kind: t.kind, vipLevel: t.vipLevel, cardUid: t.cardUid }));
    let statuses: Awaited<ReturnType<LockerController['clothesStatus']>>;
    let cards: Array<{ code: string; cardUid: string | null; known: boolean }> = [];
    try {
      statuses = await controller.clothesStatus(slice);
      if (opts.pullCards) cards = await controller.clothesCards(slice);
    } catch (error) {
      throw new AppError(502, 'LOCKER_CONTROLLER_DOWN', `柜锁桥没有回应，暂时拉不到泰格锁柜状态（${error instanceof Error ? error.message : String(error)}）`);
    }
    const byCode = new Map(batchTags.map((t) => [t.code.toUpperCase(), { id: Number(t.id), code: t.code }]));
    const cardByCode = new Map(cards.map((c) => [c.code.toUpperCase(), c]));
    const batchUpdates: RemoteSnapshotUpdate[] = [];
    for (const s of statuses) {
      const tag = byCode.get(s.code.toUpperCase());
      if (!tag) continue;
      const cardHit = cardByCode.get(s.code.toUpperCase());
      if (!s.known && !cardHit?.known) continue;
      const pre = preById.get(tag.id);
      const expectedSeq = pre ? Number(pre.desiredSeq) : 0;
      const expectedOutSeq = pre && pre.desiredMode === 'out' && pre.appliedMode === 'out' && pre.syncStatus === 'synced' ? expectedSeq : null;
      batchUpdates.push({
        tagId: tag.id,
        code: tag.code,
        runMode: s.runMode,
        runStatus: s.runStatus,
        sellStatus: s.sellStatus,
        handStatus: s.handStatus,
        cardUid: cardHit ? cardHit.cardUid : s.cardUid,
        hasCardUid: !!cardHit || s.cardUid !== null,
        expectedSeq,
        expectedOutSeq,
      });
    }
    totalUpdated += await saveRemoteSnapshots(deps.sql, storeId, batchUpdates);
  }
  const overview = await getClothesSyncOverview(deps, controller);
  if (opts.ctx) {
    await auditOp(deps.sql, opts.ctx, {
      action: 'locker_clothes_reconciled',
      targetType: 'store',
      targetId: storeId,
      detail: {
        pullCards: !!opts.pullCards,
        updated: totalUpdated,
        summary: overview.summary,
        driver: controller.info.driver,
      },
    });
  }
  return overview;
}

/** 立刻重试本店待同步 / 失败 / 待确认的衣柜（定时任务带时间预算与桥不可达熔断，防拖住共享每分钟任务调度器） */
export async function retryFailedClothesSync(
  deps: SyncDeps,
  ctx?: OpContext,
  controller: LockerController = lockerControllerFor(deps.config.lockers),
  opts: { limit?: number; maxDurationMs?: number; stopOnUncertain?: boolean } = {},
): Promise<{ attempted: number; succeeded: number; failed: number; bridgeUnavailable: boolean }> {
  const storeId = currentStoreId();
  if (!canSyncForStore(deps.config, storeId, controller)) {
    if (ctx) throw new AppError(503, 'LOCKER_SYNC_NOT_CONFIGURED', '还没有接泰格衣柜同步能力（LOCKER_CAPABILITIES 需含 sync）');
    return { attempted: 0, succeeded: 0, failed: 0, bridgeUnavailable: false };
  }
  const limit = opts.limit ?? 50;
  const rows = await deps.sql<{ tagId: string; code: string }[]>`
    SELECT s.tag_id, t.code
    FROM locker_sync_states s
    JOIN hand_tags t ON t.id = s.tag_id
    WHERE s.store_id = ${storeId}
      AND t.deleted_at IS NULL
      AND s.desired_mode IS NOT NULL
      AND s.sync_status IN ('pending', 'failed', 'uncertain')
      AND (${Boolean(ctx)} OR s.next_retry_at IS NULL OR s.next_retry_at <= now())
    ORDER BY s.updated_at ASC
    LIMIT ${limit}`;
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
      attempted += 1;
      const tagId = Number(r.tagId);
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
  return { attempted, succeeded, failed, bridgeUnavailable };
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
  // 仅对未精确命中的纯数字项，按本店手牌数字后缀做无歧义回查（唯一命中或按 zone 消歧唯一命中才落盘，绝不猜测）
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
export async function sweepClothesLockerSync(deps: SyncDeps, now = new Date()): Promise<number> {
  const cfg = deps.config.lockers;
  const controller = lockerControllerFor(cfg);
  if (!controller.info.canSync) return 0;
  return runInStore(cfg.storeId, async () => {
    const startedAt = Date.now();
    const r = await retryFailedClothesSync(deps, undefined, controller, {
      limit: SWEEP_RETRY_LIMIT,
      maxDurationMs: SWEEP_BUDGET_MS,
      stopOnUncertain: true,
    });
    if (r.bridgeUnavailable || Date.now() - startedAt >= SWEEP_BUDGET_MS) return r.succeeded;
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

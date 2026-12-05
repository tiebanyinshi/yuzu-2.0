// 附件存到库外 S4 · 隔离区与 GC（QM14，docs/BLOB_OFFLOAD.md 第 6.3 节、docs/BLOB_OFFLOAD_S3_S7.md 第 5 节）：
//   · 开关 blob_gc 默认关（enabled: false）：关着时只输出报告（列出哪些对象满足条件、哪些被哪条挡住），绝不挪动也不删除文件；
//   · 四个条件必须同时满足才进同卷隔离区（.quarantine/<key>）：
//       1) 没有业务行引用（复用 S3 的 blobObjectRefTables()，含历史版本与软删除行）；
//       2) 不在任何仍保留的备份清单里（blob_manifests.expires_at 为空或未过期）；
//       3) 不在回退窗口里（最近一次换 blob_offload 开关、回填、搬回之后 rollbackWindowDays 天内，默认 30 天，按整个安全域保守保护）；
//       4) 不在在途上传、在途搬运里（未完成未作废的 training_uploads 按内容摘要或未传完时的长度保守保护）；
//     另外卷上有、blob_objects 里没有的未登记孤儿文件，须同时满足改名时间早于 24 小时与上述四条件，同样先进隔离区；
//   · 隔离期满（默认 7 天）后再按上述四条件重查一遍，仍全部满足才真删 .quarantine/<key> 并把台账标为 purged（不删台账行）；
//     期满前或期满复查时发现重新被引用 / 进清单 / 在途上传，则自动原样拿回（restored），绝不误删；
//   · 并发互斥：GC 持 pg_try_advisory_lock(hashtext('blob_gc')) 独占锁（拿不到即跳过本轮）；所有写入/回填/搬回/备份持共享锁；
//     人工拿回 blob-gc-restore 持阻塞独占锁，每一步写审计日志。

import { createHash } from 'node:crypto';
import type { Db, Sql } from '../db';
import { writeAudit } from '../lib/audit';
import { BLOB_DOMAINS, blobCorrupt, blobMissing, blobStoreOf, parseBlobKey, type BlobDomain, type BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { lockSettings } from '../lib/rule-settings';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { blobObjectRefTables, withBlobGcExclusiveLock, withBlobGcExclusiveTryLock } from './blobs';

export const BLOB_GC_SETTING_KEY = 'blob_gc';
export const DEFAULT_QUARANTINE_DAYS = 7;
export const DEFAULT_ROLLBACK_WINDOW_DAYS = 30;
export const DEFAULT_ORPHAN_MIN_AGE_MS = 24 * 3600_000;

export interface BlobGcSettings {
  enabled: boolean;
  quarantineDays: number;
  rollbackWindowDays: number;
}

export type BlobGcBlockReason = 'referenced' | 'in_backup_manifest' | 'in_rollback_window' | 'in_flight_upload' | 'too_recent_orphan';

export interface BlobGcItem {
  key: string;
  domain: BlobDomain;
  sizeBytes: number;
  reason?: string;
}

export interface BlobGcSkippedItem {
  key: string;
  domain: BlobDomain;
  sizeBytes: number;
  reason: BlobGcBlockReason;
}

export interface BlobGcProblem {
  key: string;
  action: 'quarantine' | 'restore' | 'purge';
  reason: string;
}

export interface BlobGcReport {
  /** 本轮是否只出报告未改动文件（--dry-run 或开关 blob_gc 为关） */
  dryRun: boolean;
  /** 开关 blob_gc 当前是否开启 */
  enabled: boolean;
  /** 本轮是否因写入/回填/搬回/备份持有 blob_gc 锁而跳过 */
  skippedLocked: boolean;
  /** 卷不可用导致中止（代号） */
  unavailable: string | null;
  quarantined: BlobGcItem[];
  restored: BlobGcItem[];
  purged: BlobGcItem[];
  /** dryRun 时预览会执行的操作 */
  wouldQuarantine: BlobGcItem[];
  wouldRestore: BlobGcItem[];
  wouldPurge: BlobGcItem[];
  /** 仍在隔离期内（未到期且未被重新引用）的对象数 */
  retainedInQuarantine: number;
  /** 未满足四条件或未满 24 小时的跳过明细 */
  skipped: BlobGcSkippedItem[];
  problems: BlobGcProblem[];
}

export interface BlobGcRestoreResult {
  quarantineId: number;
  objectId: number | null;
  key: string;
  domain: BlobDomain;
  sizeBytes: number;
  fileAction: 'restored' | 'already_live';
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const errorCode = (e: unknown) => (e instanceof AppError ? e.code : e instanceof Error ? e.message : String(e));

function validDays(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 365 ? raw : fallback;
}

/** 读取 GC 开关与窗口设置（默认关、隔离期 7 天、回退窗口 30 天） */
export async function blobGcSettings(db: Db): Promise<BlobGcSettings> {
  const row = await settingRow<{ enabled?: unknown; quarantineDays?: unknown; rollbackWindowDays?: unknown }>(db, BLOB_GC_SETTING_KEY);
  const v = row?.value;
  return {
    enabled: v?.enabled === true,
    quarantineDays: validDays(v?.quarantineDays, DEFAULT_QUARANTINE_DAYS),
    rollbackWindowDays: validDays(v?.rollbackWindowDays, DEFAULT_ROLLBACK_WINDOW_DAYS),
  };
}

/** 修改 GC 开关与隔离期/回退窗口（运维命令 blob-gc-mode；开启前先核对卷已挂载可写，允许 low_space 以便腾空间） */
export async function setBlobGcSettings(sql: Sql, store: BlobStore | null, patch: Partial<BlobGcSettings>, staffId: number): Promise<{ before: BlobGcSettings; after: BlobGcSettings }> {
  const current = await blobGcSettings(sql);
  const next: BlobGcSettings = {
    enabled: patch.enabled ?? current.enabled,
    quarantineDays: patch.quarantineDays ?? current.quarantineDays,
    rollbackWindowDays: patch.rollbackWindowDays ?? current.rollbackWindowDays,
  };
  if (!Number.isInteger(next.quarantineDays) || next.quarantineDays < 1 || next.quarantineDays > 365) {
    throw new AppError(422, 'INVALID_INPUT', '隔离期天数必须是 1 到 365 的整数');
  }
  if (!Number.isInteger(next.rollbackWindowDays) || next.rollbackWindowDays < 1 || next.rollbackWindowDays > 365) {
    throw new AppError(422, 'INVALID_INPUT', '回退窗口天数必须是 1 到 365 的整数');
  }
  if (next.enabled) {
    if (!store) throw new AppError(422, 'BLOB_STORE_NOT_CONFIGURED', '没有配置附件存储（YUZU_BLOB_DIR），不能开启 blob_gc');
    const h = await store.health();
    if (!h.ok && h.problem !== 'low_space') {
      throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', `附件存储不可用（${h.problem}），先把卷准备好再开启 blob_gc`, { problem: h.problem });
    }
  }
  let before = current;
  await sql.begin(async (tx) => {
    await lockSettings(tx);
    before = await blobGcSettings(tx);
    await upsertSetting(tx, BLOB_GC_SETTING_KEY, next, staffId);
    await writeAudit(tx, { staffId, action: 'settings_updated', targetType: 'settings', detail: { key: BLOB_GC_SETTING_KEY, before, after: next } });
  });
  return { before, after: next };
}

interface ProtectionSnapshot {
  referencedObjectIds: Set<number>;
  referencedKeys: Set<string>;
  manifestKeys: Set<string>;
  rollbackBlockedDomains: Map<BlobDomain, Date>;
  inFlightTrainingSha256s: Set<string>;
  inFlightTrainingSizes: Set<number>;
}

/** 计算仍在回退窗口内的安全域及到期时刻（最近一次切换 blob_offload 开关、回填、搬回之后 rollbackWindowDays 天内；S4 GC 与 S7 清旧列共用） */
export async function collectRollbackBlockedDomains(conn: Db, now: Date, rollbackWindowDays: number): Promise<Map<BlobDomain, Date>> {
  const rollbackMs = rollbackWindowDays * 86400_000;
  const rollbackBlockedDomains = new Map<BlobDomain, Date>();
  const switchRows = await conn<{ domain: string | null; latest: string | Date }[]>`
    SELECT detail->>'domain' AS domain, max(created_at) AS latest
    FROM audit_logs
    WHERE action = 'settings_updated' AND target_type = 'settings' AND detail->>'key' = 'blob_offload'
    GROUP BY detail->>'domain'`;
  let globalSwitchMs = 0;
  let latestAnyAuditMs = 0;
  const switchByDomain = new Map<string, number>();
  for (const r of switchRows) {
    const ms = new Date(r.latest).getTime();
    if (ms > latestAnyAuditMs) latestAnyAuditMs = ms;
    if (r.domain) switchByDomain.set(r.domain, ms);
    else if (ms > globalSwitchMs) globalSwitchMs = ms;
  }
  const [globalSetting] = await conn<{ updatedAt: string | Date | null }[]>`SELECT updated_at FROM settings WHERE key = 'blob_offload'`;
  const settingMs = globalSetting?.updatedAt ? new Date(globalSetting.updatedAt).getTime() : 0;
  if (settingMs > latestAnyAuditMs + 1000) globalSwitchMs = Math.max(globalSwitchMs, settingMs);

  const moveRows = await conn<{ domain: string; latest: string | Date }[]>`
    SELECT detail->>'domain' AS domain, max(created_at) AS latest
    FROM audit_logs
    WHERE action IN ('blob_backfilled', 'blob_pulled_back') AND detail ? 'domain'
    GROUP BY detail->>'domain'`;
  const moveByDomain = new Map<string, number>();
  for (const r of moveRows) moveByDomain.set(r.domain, new Date(r.latest).getTime());

  for (const d of BLOB_DOMAINS) {
    const latestMs = Math.max(globalSwitchMs, switchByDomain.get(d) ?? 0, moveByDomain.get(d) ?? 0);
    if (latestMs > 0 && latestMs + rollbackMs > now.getTime()) {
      rollbackBlockedDomains.set(d, new Date(latestMs + rollbackMs));
    }
  }
  return rollbackBlockedDomains;
}

/** 采集四项保护条件（在 blob_gc 独占锁下执行） */
async function collectProtection(conn: Sql, now: Date, rollbackWindowDays: number, candidateTrainingSizes: Set<number>): Promise<ProtectionSnapshot> {
  // 1) 业务表引用（含历史版本、软删除行：不过滤 active / deleted_at；同时记 object_id 与 key，兜底孤儿台账 object_id 为空后又被登记引用的情况）
  const referencedObjectIds = new Set<number>();
  const referencedKeys = new Set<string>();
  for (const ref of blobObjectRefTables()) {
    const cols = await conn<{ columnName: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${ref.table} AND column_name = ${ref.column}`;
    if (!cols.length) continue;
    const rows = await conn.unsafe<{ objectId: string; key: string | null }[]>(
      `SELECT DISTINCT r.${ident(ref.column)}::text AS object_id, o.key
       FROM public.${ident(ref.table)} r
       LEFT JOIN public.blob_objects o ON o.id = r.${ident(ref.column)}
       WHERE r.${ident(ref.column)} IS NOT NULL`,
    );
    for (const r of rows) {
      referencedObjectIds.add(Number(r.objectId));
      if (r.key) referencedKeys.add(r.key);
    }
  }

  // 2) 仍在保留期（expires_at 未过或为空）的备份清单
  const manifestKeys = new Set<string>();
  const manifestRows = await conn<{ key: string }[]>`
    SELECT DISTINCT obj->>'key' AS key
    FROM blob_manifests m,
         LATERAL jsonb_array_elements(m.objects) AS obj
    WHERE (m.expires_at IS NULL OR m.expires_at > ${now}) AND obj ? 'key'`;
  for (const r of manifestRows) {
    if (r.key) manifestKeys.add(r.key);
  }

  // 3) 回退窗口：最近一次切换 blob_offload 开关、回填、搬回之后 rollbackWindowDays 天内整域不收（按安全域独立切换时只保护该域；全局切换保护全部域）
  const rollbackBlockedDomains = await collectRollbackBlockedDomains(conn, now, rollbackWindowDays);

  // 4) 在途上传：未完成、未作废的 training_uploads（所有块齐且长度命中候选时按精确摘要保护；未传完的按字节长度保守保护）
  const inFlightTrainingSha256s = new Set<string>();
  const inFlightTrainingSizes = new Set<number>();
  const [hasUploads] = await conn<{ ok: boolean }[]>`SELECT to_regclass('public.training_uploads') IS NOT NULL AS ok`;
  if (hasUploads?.ok) {
    const openUploads = await conn<{ id: string; sizeBytes: string; chunkCount: number; uploadedChunks: number }[]>`
      SELECT u.id::text AS id, u.size_bytes::text AS size_bytes, u.chunk_count, count(c.seq)::int AS uploaded_chunks
      FROM training_uploads u
      LEFT JOIN training_upload_chunks c ON c.upload_id = u.id
      WHERE u.status = 'open'
      GROUP BY u.id`;
    for (const u of openUploads) {
      const size = Number(u.sizeBytes);
      if (u.uploadedChunks < u.chunkCount) {
        inFlightTrainingSizes.add(size);
        continue;
      }
      if (!candidateTrainingSizes.has(size)) continue;
      // 块齐且有同长度候选：逐块算精确 SHA-256（不把 200 MB 一次读进内存）
      const hash = createHash('sha256');
      let complete = true;
      for (let seq = 0; seq < u.chunkCount; seq++) {
        const [chunk] = await conn<{ data: Buffer }[]>`SELECT data FROM training_upload_chunks WHERE upload_id = ${Number(u.id)} AND seq = ${seq}`;
        if (!chunk) {
          complete = false;
          break;
        }
        hash.update(chunk.data);
      }
      if (complete) inFlightTrainingSha256s.add(hash.digest('hex'));
      else inFlightTrainingSizes.add(size);
    }
  }

  return { referencedObjectIds, referencedKeys, manifestKeys, rollbackBlockedDomains, inFlightTrainingSha256s, inFlightTrainingSizes };
}

function blockReasonOf(
  item: { objectId: number | null; domain: BlobDomain; key: string; sha256: string; sizeBytes: number },
  p: ProtectionSnapshot,
): Exclude<BlobGcBlockReason, 'too_recent_orphan'> | null {
  if ((item.objectId !== null && p.referencedObjectIds.has(item.objectId)) || p.referencedKeys.has(item.key)) return 'referenced';
  if (p.manifestKeys.has(item.key)) return 'in_backup_manifest';
  if (p.rollbackBlockedDomains.has(item.domain)) return 'in_rollback_window';
  if (item.domain === 'training' || item.domain === 'training-staging') {
    if (p.inFlightTrainingSha256s.has(item.sha256) || p.inFlightTrainingSizes.has(item.sizeBytes)) return 'in_flight_upload';
  }
  return null;
}

/**
 * 执行一轮库外对象 GC（阶段 1 移入隔离区 + 阶段 2 隔离区自动拿回与期满真删）。
 * 规则：
 *   · 开关 blob_gc 为关或传入 dryRun=true 时只出报告，绝不移动或删除文件；
 *   · 持 pg_try_advisory_lock('blob_gc') 独占锁，拿不到立刻返回 skippedLocked=true；
 *   · 任意一步碰到卷不可用（BLOB_STORE_UNAVAILABLE）立即停下并报告，不继续删改。
 */
export async function runBlobGc(sql: Sql, store: BlobStore, opts: { dryRun?: boolean; staffId?: number | null; now?: Date; domain?: BlobDomain; orphanMinAgeMs?: number } = {}): Promise<BlobGcReport> {
  const now = opts.now ?? new Date();
  const orphanMinAgeMs = opts.orphanMinAgeMs ?? DEFAULT_ORPHAN_MIN_AGE_MS;
  const cfg = await blobGcSettings(sql);
  const dryRun = Boolean(opts.dryRun) || !cfg.enabled;

  const emptyReport = (skippedLocked: boolean): BlobGcReport => ({
    dryRun,
    enabled: cfg.enabled,
    skippedLocked,
    unavailable: null,
    quarantined: [],
    restored: [],
    purged: [],
    wouldQuarantine: [],
    wouldRestore: [],
    wouldPurge: [],
    retainedInQuarantine: 0,
    skipped: [],
    problems: [],
  });

  const locked = await withBlobGcExclusiveTryLock(sql, async (conn) => {
    const report = emptyReport(false);

    // 读取在线对象登记、隔离区活跃台账、以及卷上在线目录文件列表
    const registeredRows = await conn<{ id: string; domain: string; key: string; sha256: string; sizeBytes: string; status: string }[]>`
      SELECT id::text AS id, domain, key, sha256, size_bytes::text AS size_bytes, status
      FROM blob_objects
      WHERE ${opts.domain ?? null}::text IS NULL OR domain = ${opts.domain ?? null}
      ORDER BY id`;

    const quarantineRows = await conn<{ id: string; objectId: string | null; domain: string; key: string; sha256: string; sizeBytes: string; expiresAt: string | Date }[]>`
      SELECT id::text AS id, object_id::text AS object_id, domain, key, sha256, size_bytes::text AS size_bytes, expires_at
      FROM blob_gc_quarantine
      WHERE status = 'quarantined' AND (${opts.domain ?? null}::text IS NULL OR domain = ${opts.domain ?? null})
      ORDER BY expires_at, id`;

    let diskFiles: Awaited<ReturnType<BlobStore['listObjects']>> = [];
    try {
      diskFiles = await store.listObjects(opts.domain);
    } catch (error) {
      if (error instanceof AppError && error.code === 'BLOB_STORE_UNAVAILABLE') {
        report.unavailable = String(error.details?.problem ?? error.code);
        return report;
      }
      throw error;
    }

    // 收集所有位于 training / training-staging 的候选字节长度，用于按需精准计算在途上传摘要
    const candidateTrainingSizes = new Set<number>();
    for (const r of registeredRows) {
      if (r.domain === 'training' || r.domain === 'training-staging') candidateTrainingSizes.add(Number(r.sizeBytes));
    }
    for (const q of quarantineRows) {
      if (q.domain === 'training' || q.domain === 'training-staging') candidateTrainingSizes.add(Number(q.sizeBytes));
    }
    for (const f of diskFiles) {
      if (f.domain === 'training' || f.domain === 'training-staging') candidateTrainingSizes.add(f.size);
    }

    const protection = await collectProtection(conn, now, cfg.rollbackWindowDays, candidateTrainingSizes);
    const activeQuarantineKeys = new Set(quarantineRows.map((q) => q.key));
    const registeredByKey = new Map(registeredRows.map((r) => [r.key, r]));
    const expiresAt = new Date(now.getTime() + cfg.quarantineDays * 86400_000);

    // ── 阶段 1A：扫描已登记对象（status 非 quarantined / deleted）──
    for (const r of registeredRows) {
      if (r.status === 'quarantined' || r.status === 'deleted') continue;
      if (activeQuarantineKeys.has(r.key)) continue;
      const domain = r.domain as BlobDomain;
      const sizeBytes = Number(r.sizeBytes);
      const objectId = Number(r.id);
      const blocked = blockReasonOf({ objectId, domain, key: r.key, sha256: r.sha256, sizeBytes }, protection);
      if (blocked) {
        report.skipped.push({ key: r.key, domain, sizeBytes, reason: blocked });
        continue;
      }
      if (dryRun) {
        report.wouldQuarantine.push({ key: r.key, domain, sizeBytes, reason: 'unreferenced' });
        continue;
      }
      let fileAction: 'moved' | 'already_quarantined' | 'missing';
      try {
        fileAction = await store.quarantine(r.key);
      } catch (error) {
        if (error instanceof AppError && error.code === 'BLOB_STORE_UNAVAILABLE') {
          report.unavailable = String(error.details?.problem ?? error.code);
          return report;
        }
        report.problems.push({ key: r.key, action: 'quarantine', reason: errorCode(error) });
        continue;
      }
      try {
        let recorded = false;
        await conn.begin(async (tx) => {
          const [cur] = await tx<{ status: string }[]>`SELECT status FROM blob_objects WHERE id = ${objectId} FOR UPDATE`;
          if (!cur || cur.status === 'quarantined' || cur.status === 'deleted') return;
          await tx`
            INSERT INTO blob_gc_quarantine (object_id, domain, key, sha256, size_bytes, status, reason, quarantined_at, expires_at, quarantined_by)
            VALUES (${objectId}, ${domain}, ${r.key}, ${r.sha256}, ${sizeBytes}, 'quarantined', 'unreferenced', ${now}, ${expiresAt}, ${opts.staffId ?? null})`;
          await tx`UPDATE blob_objects SET status = 'quarantined', updated_at = now() WHERE id = ${objectId}`;
          await writeAudit(tx, {
            staffId: opts.staffId ?? null,
            action: 'blob_gc_quarantined',
            targetType: 'blob',
            targetId: r.key,
            detail: { objectId, domain, sizeBytes, reason: 'unreferenced', expiresAt: expiresAt.toISOString(), fileAction },
          });
          recorded = true;
        });
        if (recorded) {
          activeQuarantineKeys.add(r.key);
          report.quarantined.push({ key: r.key, domain, sizeBytes, reason: 'unreferenced' });
        } else if (fileAction === 'moved') {
          await store.restoreQuarantined(r.key, r.sha256, sizeBytes).catch(() => undefined);
        }
      } catch (error) {
        if (fileAction === 'moved') await store.restoreQuarantined(r.key, r.sha256, sizeBytes).catch(() => undefined);
        report.problems.push({ key: r.key, action: 'quarantine', reason: errorCode(error) });
      }
    }

    // ── 阶段 1B：扫描卷上有、blob_objects 未登记（或曾 deleted 后残留）的孤儿文件（须改名时间早于 24 小时且满足四条件）──
    for (const f of diskFiles) {
      if (activeQuarantineKeys.has(f.key)) continue;
      const existing = registeredByKey.get(f.key);
      if (existing && existing.status !== 'deleted') continue;
      if (now.getTime() - f.mtimeMs < orphanMinAgeMs) {
        report.skipped.push({ key: f.key, domain: f.domain, sizeBytes: f.size, reason: 'too_recent_orphan' });
        continue;
      }
      const existingObjectId = existing ? Number(existing.id) : null;
      const blocked = blockReasonOf({ objectId: existingObjectId, domain: f.domain, key: f.key, sha256: f.sha256, sizeBytes: f.size }, protection);
      if (blocked) {
        report.skipped.push({ key: f.key, domain: f.domain, sizeBytes: f.size, reason: blocked });
        continue;
      }
      if (dryRun) {
        report.wouldQuarantine.push({ key: f.key, domain: f.domain, sizeBytes: f.size, reason: 'orphan_file' });
        continue;
      }
      let fileAction: 'moved' | 'already_quarantined' | 'missing';
      try {
        fileAction = await store.quarantine(f.key);
      } catch (error) {
        if (error instanceof AppError && error.code === 'BLOB_STORE_UNAVAILABLE') {
          report.unavailable = String(error.details?.problem ?? error.code);
          return report;
        }
        report.problems.push({ key: f.key, action: 'quarantine', reason: errorCode(error) });
        continue;
      }
      try {
        await conn.begin(async (tx) => {
          await tx`
            INSERT INTO blob_gc_quarantine (object_id, domain, key, sha256, size_bytes, status, reason, quarantined_at, expires_at, quarantined_by)
            VALUES (${existingObjectId}, ${f.domain}, ${f.key}, ${f.sha256}, ${f.size}, 'quarantined', 'orphan_file', ${now}, ${expiresAt}, ${opts.staffId ?? null})`;
          if (existingObjectId !== null) {
            await tx`UPDATE blob_objects SET status = 'quarantined', updated_at = now() WHERE id = ${existingObjectId}`;
          }
          await writeAudit(tx, {
            staffId: opts.staffId ?? null,
            action: 'blob_gc_quarantined',
            targetType: 'blob',
            targetId: f.key,
            detail: { objectId: existingObjectId, domain: f.domain, sizeBytes: f.size, reason: 'orphan_file', expiresAt: expiresAt.toISOString(), fileAction },
          });
        });
        activeQuarantineKeys.add(f.key);
        report.quarantined.push({ key: f.key, domain: f.domain, sizeBytes: f.size, reason: 'orphan_file' });
      } catch (error) {
        if (fileAction === 'moved') await store.restoreQuarantined(f.key, f.sha256, f.size).catch(() => undefined);
        report.problems.push({ key: f.key, action: 'quarantine', reason: errorCode(error) });
      }
    }

    // ── 阶段 2：处理隔离区活跃台账（重新被引用的自动拿回；隔离期满且复查四条件全过的真删）──
    for (const q of quarantineRows) {
      const quarantineId = Number(q.id);
      const objectId = q.objectId !== null ? Number(q.objectId) : null;
      const domain = q.domain as BlobDomain;
      const sizeBytes = Number(q.sizeBytes);
      const dueAt = new Date(q.expiresAt);
      const blocked = blockReasonOf({ objectId, domain, key: q.key, sha256: q.sha256, sizeBytes }, protection);

      // 若对象重新被业务行引用、进入活跃备份清单或命中在途上传：绝不删除，自动原样拿回
      if (blocked === 'referenced' || blocked === 'in_backup_manifest' || blocked === 'in_flight_upload') {
        const restoreReason = blocked === 'referenced' ? 're_referenced' : blocked;
        if (dryRun) {
          report.wouldRestore.push({ key: q.key, domain, sizeBytes, reason: restoreReason });
          continue;
        }
        let res: 'restored' | 'already_live' | 'missing' | 'corrupt';
        try {
          res = await store.restoreQuarantined(q.key, q.sha256, sizeBytes);
        } catch (error) {
          if (error instanceof AppError && error.code === 'BLOB_STORE_UNAVAILABLE') {
            report.unavailable = String(error.details?.problem ?? error.code);
            return report;
          }
          report.problems.push({ key: q.key, action: 'restore', reason: errorCode(error) });
          continue;
        }
        if (res === 'missing' || res === 'corrupt') {
          report.problems.push({ key: q.key, action: 'restore', reason: res });
          continue;
        }
        await conn.begin(async (tx) => {
          await tx`
            UPDATE blob_gc_quarantine
            SET status = 'restored', restored_at = ${now}, restored_by = ${opts.staffId ?? null}, restore_reason = ${restoreReason}
            WHERE id = ${quarantineId} AND status = 'quarantined'`;
          if (objectId !== null) {
            await tx`UPDATE blob_objects SET status = 'stored', updated_at = now() WHERE id = ${objectId}`;
          }
          await writeAudit(tx, {
            staffId: opts.staffId ?? null,
            action: 'blob_gc_restored',
            targetType: 'blob',
            targetId: q.key,
            detail: { quarantineId, objectId, domain, sizeBytes, reason: restoreReason, fileAction: res },
          });
        });
        report.restored.push({ key: q.key, domain, sizeBytes, reason: restoreReason });
        continue;
      }

      // 回退窗口内不真删（继续保留在隔离区）
      if (blocked === 'in_rollback_window') {
        report.skipped.push({ key: q.key, domain, sizeBytes, reason: 'in_rollback_window' });
        report.retainedInQuarantine++;
        continue;
      }

      // 未到期：继续留在隔离区
      if (dueAt.getTime() > now.getTime()) {
        report.retainedInQuarantine++;
        continue;
      }

      // 隔离期满且四条件复查全部通过：真删 .quarantine/<key>，台账标 purged（不删台账行）
      if (dryRun) {
        report.wouldPurge.push({ key: q.key, domain, sizeBytes });
        continue;
      }
      let unlinked: boolean;
      try {
        unlinked = await store.removeQuarantined(q.key);
      } catch (error) {
        if (error instanceof AppError && error.code === 'BLOB_STORE_UNAVAILABLE') {
          report.unavailable = String(error.details?.problem ?? error.code);
          return report;
        }
        report.problems.push({ key: q.key, action: 'purge', reason: errorCode(error) });
        continue;
      }
      await conn.begin(async (tx) => {
        await tx`
          UPDATE blob_gc_quarantine
          SET status = 'purged', purged_at = ${now}, purged_by = ${opts.staffId ?? null}
          WHERE id = ${quarantineId} AND status = 'quarantined'`;
        if (objectId !== null) {
          await tx`UPDATE blob_objects SET status = 'deleted', updated_at = now() WHERE id = ${objectId}`;
        }
        await writeAudit(tx, {
          staffId: opts.staffId ?? null,
          action: 'blob_gc_purged',
          targetType: 'blob',
          targetId: q.key,
          detail: { quarantineId, objectId, domain, sizeBytes, fileRemoved: unlinked },
        });
      });
      report.purged.push({ key: q.key, domain, sizeBytes });
    }

    // ── 收尾：清理因重新上传/回填在提交后进程异常而残余的已拿回隔离副本（仅在在线文件完好时删除，绝不影响活跃隔离项）──
    if (!dryRun) {
      const restoredRows = await conn<{ key: string }[]>`
        SELECT DISTINCT key FROM blob_gc_quarantine
        WHERE status = 'restored' AND (${opts.domain ?? null}::text IS NULL OR domain = ${opts.domain ?? null})`;
      for (const r of restoredRows) {
        if (activeQuarantineKeys.has(r.key)) continue;
        if (await store.stat(r.key)) {
          await store.removeQuarantined(r.key).catch(() => undefined);
        }
      }
    }

    return report;
  });

  return locked.acquired ? locked.value : emptyReport(true);
}

/** 人工把隔离期内的对象原样拿回（运维命令 blob-gc-restore <key> --operator <店主账号>） */
export async function restoreQuarantinedBlob(sql: Sql, store: BlobStore, rawKey: string, opts: { staffId: number; now?: Date }): Promise<BlobGcRestoreResult> {
  const { domain, sha256 } = parseBlobKey(rawKey);
  const key = `${domain}/${sha256.slice(0, 2)}/${sha256}`;
  const now = opts.now ?? new Date();

  return withBlobGcExclusiveLock(sql, async (conn) => {
    const [q] = await conn<{ id: string; objectId: string | null; sizeBytes: string; sha256: string }[]>`
      SELECT id::text AS id, object_id::text AS object_id, size_bytes::text AS size_bytes, sha256
      FROM blob_gc_quarantine
      WHERE key = ${key} AND status = 'quarantined'`;
    if (!q) {
      throw new AppError(404, 'BLOB_QUARANTINE_NOT_FOUND', `隔离区里没有待拿回的对象：${key}`);
    }
    const quarantineId = Number(q.id);
    const objectId = q.objectId !== null ? Number(q.objectId) : null;
    const sizeBytes = Number(q.sizeBytes);

    const fileAction = await store.restoreQuarantined(key, q.sha256, sizeBytes);
    if (fileAction === 'missing') throw blobMissing(key);
    if (fileAction === 'corrupt') throw blobCorrupt(key);

    await conn.begin(async (tx) => {
      await tx`
        UPDATE blob_gc_quarantine
        SET status = 'restored', restored_at = ${now}, restored_by = ${opts.staffId}, restore_reason = 'manual'
        WHERE id = ${quarantineId} AND status = 'quarantined'`;
      if (objectId !== null) {
        await tx`UPDATE blob_objects SET status = 'stored', updated_at = now() WHERE id = ${objectId}`;
      }
      await writeAudit(tx, {
        staffId: opts.staffId,
        action: 'blob_gc_restored',
        targetType: 'blob',
        targetId: key,
        detail: { quarantineId, objectId, domain, sizeBytes, reason: 'manual', fileAction },
      });
    });

    return { quarantineId, objectId, key, domain, sizeBytes, fileAction };
  });
}

/** 定时任务入口（jobs.ts 每 6 小时调用）：开关 blob_gc 为关或未配专用卷时什么都不做 */
export async function runBlobGcScheduled(deps: { sql: Sql; config: object }, now = new Date()): Promise<BlobGcReport | null> {
  const store = blobStoreOf(deps.config);
  if (!store) return null;
  const cfg = await blobGcSettings(deps.sql);
  if (!cfg.enabled) return null;
  return runBlobGc(deps.sql, store, { dryRun: false, staffId: null, now });
}

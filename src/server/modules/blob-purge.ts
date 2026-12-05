// 附件存到库外 S7 · 按批清理库内旧副本与封口核验（QM14，迁移 799，docs/BLOB_OFFLOAD.md 第 4.12 节、docs/BLOB_OFFLOAD_S3_S7.md 第 8 节）：
//   · 只清理 storage = 'external' 且库内仍保留旧副本的行（training 删除 training_blob_chunks 分块，
//     其余 8 张表将内容列置 NULL；oa_attachments.thumb 与 oa_payroll_files.iv/tag/key_id 原样保留），
//     storage = 'db' 的行绝不触碰；
//   · 严格安全门禁：
//       1) 实际清理须该域 blob_offload 档位为 write（防误清正在回退的域）；
//       2) 默认受 blob_gc.rollbackWindowDays 回退窗口保护（默认 30 天，可通过 blob-gc-mode --rollback-days N 缩短；
//          仅在店主明确批准提前清列且完成备份核验时传 --skip-rollback-window，并写入审计 detail）；
//       3) 默认要求 blob_objects.backed_up_at 非空（已进过 S3 备份目标；演练/测试可显式传 requireBackedUp: false）；
//       4) 清理前在 blob_gc 共享咨询锁内逐个从 BlobStore 读回核对完整长度与 SHA-256（工资条密文同时核对库内
//          ciphertext 与 blob_objects.sha256 一致），任一缺失/损坏/非 stored 状态保留库内旧副本并记录 failed；
//   · 按批提交、断点续跑：主键升序游标扫描（失败行推进游标不死循环），每批一个事务（行锁按主键升序，
//     blob_gc 共享锁排在所有业务锁之前，符合 LOCKING.md），每批记一条 blob_db_copies_purged 审计；
//   · 封口核验（--validate）：全部 external 旧副本清零后，为单列 bytea 表添加 <表名>_external_no_data_check
//     （先 NOT VALID 再非阻塞 VALIDATE CONSTRAINT），并登记 blob_purge_seals（激活 training 封口触发器），
//     记 blob_purge_validated 审计；幂等可重跑；
//   · 物理磁盘空间回收（VACUUM FULL）不在本模块自动执行，须在店主批准的停机窗口按 docs/RELEASE_V800.md 执行。

import { createHash } from 'node:crypto';
import type { Sql } from '../db';
import { writeAudit } from '../lib/audit';
import type { BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { blobGcSettings, collectRollbackBlockedDomains } from './blob-gc';
import { BYTEA_DOMAIN_SPECS, type SingleByteaSpec } from './blob-moves';
import { blobOffloadMode, externalNoDataConstraintName, hasExternalNoDataConstraint, isDomainPurgeSealed, withBlobGcExclusiveLock, withBlobGcSharedLock, type BlobOffloadDomain } from './blobs';

export const DEFAULT_PURGE_BATCH_SIZE = 20;
export const MAX_PURGE_BATCH_SIZE = 200;

export interface BlobPurgeOptions {
  staffId: number;
  /** 这一轮最多处理多少份（跨表安全域 media 共享同一上限）；不传为不限 */
  limit?: number;
  /** 每批事务处理多少份（1–200，默认 20） */
  batchSize?: number;
  /** 只预览待清份数、可释放逻辑字节与未备份数，不修改数据库、不写审计 */
  dryRun?: boolean;
  /** 全部 external 旧副本清零后添加并 VALIDATE 守卫约束、登记 blob_purge_seals */
  validate?: boolean;
  /** 仅在店主明确批准提前清列（如项目早期缩短窗口）时跳过回退窗口拦截；写入审计 detail */
  skipRollbackWindow?: boolean;
  /** 默认 true：要求 blob_objects.backed_up_at IS NOT NULL；未进备份的对象跳过并记 BLOB_NOT_BACKED_UP */
  requireBackedUp?: boolean;
  /** 封口备注（≤ 200 字，写入 blob_purge_seals.note） */
  note?: string;
  /** 测试注入当前时间 */
  now?: Date;
  log?: (line: string) => void;
}

export interface BlobPurgeTableReport {
  table: string;
  purged: number;
  wouldPurge: number;
  deletedChunks: number;
  clearedBytes: number;
  wouldClearBytes: number;
  remaining: number;
  dbUntouched: number;
  unbackedUp: number;
  constraintValidated: boolean;
}

export interface BlobPurgeReport {
  domain: BlobOffloadDomain;
  dryRun: boolean;
  purged: number;
  wouldPurge: number;
  deletedChunks: number;
  clearedBytes: number;
  wouldClearBytes: number;
  batches: number;
  failed: { ref: string; code: string }[];
  remaining: number;
  dbUntouched: number;
  unavailable: string | null;
  rollbackBlockedUntil: string | null;
  validated: boolean;
  alreadySealed: boolean;
  tables: BlobPurgeTableReport[];
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const sha256Hex = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const errorCode = (e: unknown) => (e instanceof AppError ? e.code : e instanceof Error ? e.message : String(e));
const pgCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function validateOptions(opts: BlobPurgeOptions): { limit: number; batchSize: number; note: string; requireBackedUp: boolean } {
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  if (opts.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 1)) {
    throw new AppError(422, 'INVALID_INPUT', '--limit 必须是大于 0 的整数');
  }
  const batchSize = opts.batchSize ?? DEFAULT_PURGE_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_PURGE_BATCH_SIZE) {
    throw new AppError(422, 'INVALID_INPUT', `--batch-size 必须是 1 到 ${MAX_PURGE_BATCH_SIZE} 的整数`);
  }
  const note = (opts.note ?? '').trim();
  if (note.length > 200) {
    throw new AppError(422, 'INVALID_INPUT', '--note 长度不能超过 200 字');
  }
  return { limit, batchSize, note, requireBackedUp: opts.requireBackedUp ?? true };
}

async function verifyExternalObject(store: BlobStore, key: string, sizeBytes: number, verifiedInBatch: Set<string>): Promise<void> {
  if (verifiedInBatch.has(key)) return;
  const stream = await store.get(key, sizeBytes);
  stream.destroy();
  verifiedInBatch.add(key);
}

// ───────────────────────── training（training_blob_chunks 分块表）─────────────────────────

async function trainingPurgeCounts(sql: Sql): Promise<{ remaining: number; dbUntouched: number; unbackedUp: number; totalCopyBytes: number }> {
  const [counts] = await sql<{ db: number }[]>`SELECT count(*)::int AS db FROM public.training_blobs WHERE storage = 'db'`;
  const [ext] = await sql<{ remaining: number; unbackedUp: number; bytes: string }[]>`
    SELECT count(*)::int AS remaining,
           count(*) FILTER (WHERE o.backed_up_at IS NULL)::int AS unbacked_up,
           coalesce(sum(c.bytes), 0)::text AS bytes
    FROM public.training_blobs b
    JOIN (
      SELECT sha256, sum(octet_length(data)) AS bytes
      FROM public.training_blob_chunks
      GROUP BY sha256
    ) c ON c.sha256 = b.sha256
    LEFT JOIN public.blob_objects o ON o.id = b.object_id
    WHERE b.storage = 'external'`;
  return {
    remaining: ext?.remaining ?? 0,
    dbUntouched: counts?.db ?? 0,
    unbackedUp: ext?.unbackedUp ?? 0,
    totalCopyBytes: Number(BigInt(ext?.bytes ?? '0')),
  };
}

async function dryRunTraining(sql: Sql, limit: number, requireBackedUp: boolean, tableRep: BlobPurgeTableReport, report: BlobPurgeReport): Promise<void> {
  const c = await trainingPurgeCounts(sql);
  tableRep.remaining = c.remaining;
  tableRep.dbUntouched = c.dbUntouched;
  tableRep.unbackedUp = c.unbackedUp;
  if (!c.remaining) return;

  const take = Number.isFinite(limit) ? limit : c.remaining;
  const rows = await sql<{ sha256: string; status: string | null; backedUpAt: Date | string | null; bytes: string }[]>`
    SELECT b.sha256, o.status, o.backed_up_at,
           (SELECT coalesce(sum(octet_length(ch.data)), 0)::text FROM public.training_blob_chunks ch WHERE ch.sha256 = b.sha256) AS bytes
    FROM public.training_blobs b
    LEFT JOIN public.blob_objects o ON o.id = b.object_id
    WHERE b.storage = 'external'
      AND EXISTS (SELECT 1 FROM public.training_blob_chunks ch WHERE ch.sha256 = b.sha256)
    ORDER BY b.sha256
    LIMIT ${take}`;
  let sumBytes = 0n;
  for (const r of rows) {
    if (r.status !== 'stored') {
      report.failed.push({ ref: r.sha256, code: 'BLOB_OBJECT_NOT_STORED' });
      continue;
    }
    if (requireBackedUp && !r.backedUpAt) {
      report.failed.push({ ref: r.sha256, code: 'BLOB_NOT_BACKED_UP' });
      continue;
    }
    tableRep.wouldPurge++;
    sumBytes += BigInt(r.bytes);
  }
  tableRep.wouldClearBytes = Number(sumBytes);
  report.wouldPurge += tableRep.wouldPurge;
  report.wouldClearBytes += tableRep.wouldClearBytes;
}

async function purgeTraining(
  sql: Sql,
  store: BlobStore,
  opts: BlobPurgeOptions,
  cfg: { limit: number; batchSize: number; requireBackedUp: boolean },
  tableRep: BlobPurgeTableReport,
  report: BlobPurgeReport,
): Promise<void> {
  let after = '';
  for (;;) {
    const attempted = report.purged + report.failed.length;
    if (attempted >= cfg.limit) break;
    const take = Math.min(cfg.batchSize, Number.isFinite(cfg.limit) ? cfg.limit - attempted : cfg.batchSize);
    const candidates = await sql<
      {
        sha256: string;
        sizeBytes: string | number;
        objectId: string | number | null;
        objectKey: string | null;
        objectDomain: string | null;
        objectSha: string | null;
        objectSize: string | number | null;
        objectStatus: string | null;
        backedUpAt: Date | string | null;
      }[]
    >`
      SELECT b.sha256, b.size_bytes, b.object_id,
             o.key AS object_key, o.domain AS object_domain, o.sha256 AS object_sha,
             o.size_bytes AS object_size, o.status AS object_status, o.backed_up_at
      FROM public.training_blobs b
      LEFT JOIN public.blob_objects o ON o.id = b.object_id
      WHERE b.storage = 'external'
        AND b.sha256 > ${after}
        AND EXISTS (SELECT 1 FROM public.training_blob_chunks ch WHERE ch.sha256 = b.sha256)
      ORDER BY b.sha256
      LIMIT ${take}`;
    if (!candidates.length) break;
    after = candidates[candidates.length - 1]!.sha256;

    let stopUnavailable = false;
    await withBlobGcSharedLock(sql, async (conn) => {
      const verifiedKeys = new Set<string>();
      const ready: { sha256: string; objectId: number }[] = [];
      for (const c of candidates) {
        const expectedSize = Number(c.sizeBytes);
        if (c.objectId == null || !c.objectKey) {
          report.failed.push({ ref: c.sha256, code: 'BLOB_MISSING' });
          opts.log?.(`✗ training/${c.sha256.slice(0, 12)}…：BLOB_MISSING（缺少对象登记）`);
          continue;
        }
        if (c.objectStatus !== 'stored') {
          report.failed.push({ ref: c.sha256, code: 'BLOB_OBJECT_NOT_STORED' });
          opts.log?.(`✗ training/${c.sha256.slice(0, 12)}…：BLOB_OBJECT_NOT_STORED（当前状态 ${c.objectStatus}）`);
          continue;
        }
        if (c.objectDomain !== 'training' || c.objectSha?.toLowerCase() !== c.sha256.toLowerCase() || Number(c.objectSize) !== expectedSize) {
          report.failed.push({ ref: c.sha256, code: 'BLOB_CORRUPT' });
          opts.log?.(`✗ training/${c.sha256.slice(0, 12)}…：BLOB_CORRUPT（登记元数据不符）`);
          continue;
        }
        if (cfg.requireBackedUp && !c.backedUpAt) {
          report.failed.push({ ref: c.sha256, code: 'BLOB_NOT_BACKED_UP' });
          opts.log?.(`✗ training/${c.sha256.slice(0, 12)}…：BLOB_NOT_BACKED_UP（尚未进过 S3 备份目标）`);
          continue;
        }
        try {
          await verifyExternalObject(store, c.objectKey, expectedSize, verifiedKeys);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'BLOB_STORE_UNAVAILABLE') {
            report.unavailable = String((error as AppError).details?.problem ?? code);
            stopUnavailable = true;
            return;
          }
          report.failed.push({ ref: c.sha256, code });
          opts.log?.(`✗ training/${c.sha256.slice(0, 12)}…：${code}`);
          continue;
        }
        ready.push({ sha256: c.sha256, objectId: Number(c.objectId) });
      }
      if (stopUnavailable || !ready.length) return;

      ready.sort((a, b) => cmpStr(a.sha256, b.sha256));
      const expectedBySha = new Map(ready.map((r) => [r.sha256, r.objectId]));
      const batchResult = await conn.begin(async (tx) => {
        const locked = await tx<{ sha256: string; storage: string; objectId: string | number | null }[]>`
          SELECT sha256, storage, object_id
          FROM public.training_blobs
          WHERE sha256 = ANY(${ready.map((r) => r.sha256)}::text[])
          ORDER BY sha256
          FOR UPDATE`;
        const shas = locked.filter((r) => r.storage === 'external' && r.objectId != null && Number(r.objectId) === expectedBySha.get(r.sha256)).map((r) => r.sha256);
        if (!shas.length) return null;
        const deleted = await tx<{ sha256: string; bytes: string }[]>`
          DELETE FROM public.training_blob_chunks
          WHERE sha256 = ANY(${shas}::text[])
          RETURNING sha256, octet_length(data)::text AS bytes`;
        if (!deleted.length) return null;
        const purgedShas = new Set<string>();
        let bytes = 0n;
        for (const d of deleted) {
          purgedShas.add(d.sha256);
          bytes += BigInt(d.bytes);
        }
        const sortedPurged = [...purgedShas].sort(cmpStr);
        await writeAudit(tx, {
          staffId: opts.staffId,
          action: 'blob_db_copies_purged',
          targetType: 'blob',
          targetId: 'training',
          detail: {
            domain: 'training',
            table: 'training_blobs',
            batchRows: sortedPurged.length,
            deletedChunks: deleted.length,
            clearedBytes: Number(bytes),
            requireBackedUp: cfg.requireBackedUp,
            skippedRollbackWindow: opts.skipRollbackWindow === true,
            firstSha: sortedPurged[0],
            lastSha: sortedPurged[sortedPurged.length - 1],
          },
        });
        return { rows: sortedPurged.length, chunks: deleted.length, bytes: Number(bytes) };
      });
      if (batchResult) {
        tableRep.purged += batchResult.rows;
        tableRep.deletedChunks += batchResult.chunks;
        tableRep.clearedBytes += batchResult.bytes;
        report.purged += batchResult.rows;
        report.deletedChunks += batchResult.chunks;
        report.clearedBytes += batchResult.bytes;
        report.batches++;
        opts.log?.(`✓ training_blobs 批次清理 ${batchResult.rows} 份（${batchResult.chunks} 块，${batchResult.bytes} 字节）`);
      }
    });
    if (stopUnavailable) break;
  }

  const c = await trainingPurgeCounts(sql);
  tableRep.remaining = c.remaining;
  tableRep.dbUntouched = c.dbUntouched;
  tableRep.unbackedUp = c.unbackedUp;
}

// ───────────────────────── 单列 bytea 业务表（8 张）─────────────────────────

async function byteaPurgeCounts(sql: Sql, spec: SingleByteaSpec): Promise<{ remaining: number; dbUntouched: number; unbackedUp: number }> {
  const tbl = `public.${ident(spec.table)}`;
  const col = ident(spec.dataColumn);
  const [row] = await sql.unsafe<{ remaining: number; db: number; unbackedUp: number }[]>(
    `SELECT count(*) FILTER (WHERE r.storage = 'external' AND r.${col} IS NOT NULL)::int AS remaining,
            count(*) FILTER (WHERE r.storage = 'db')::int AS db,
            count(*) FILTER (WHERE r.storage = 'external' AND r.${col} IS NOT NULL AND o.backed_up_at IS NULL)::int AS unbacked_up
     FROM ${tbl} r
     LEFT JOIN public.blob_objects o ON o.id = r.object_id`,
  );
  return { remaining: row?.remaining ?? 0, dbUntouched: row?.db ?? 0, unbackedUp: row?.unbackedUp ?? 0 };
}

async function dryRunByteaTable(sql: Sql, spec: SingleByteaSpec, limit: number, requireBackedUp: boolean, tableRep: BlobPurgeTableReport, report: BlobPurgeReport): Promise<void> {
  const c = await byteaPurgeCounts(sql, spec);
  tableRep.remaining = c.remaining;
  tableRep.dbUntouched = c.dbUntouched;
  tableRep.unbackedUp = c.unbackedUp;
  const used = report.wouldPurge + report.failed.length;
  if (!c.remaining || used >= limit) return;

  const tbl = `public.${ident(spec.table)}`;
  const col = ident(spec.dataColumn);
  const take = Number.isFinite(limit) ? Math.min(c.remaining, limit - used) : c.remaining;
  const rows = await sql.unsafe<{ id: string | number; status: string | null; backedUpAt: Date | string | null; bytes: string }[]>(
    `SELECT r.id, o.status, o.backed_up_at, octet_length(r.${col})::text AS bytes
     FROM ${tbl} r
     LEFT JOIN public.blob_objects o ON o.id = r.object_id
     WHERE r.storage = 'external' AND r.${col} IS NOT NULL
     ORDER BY r.id
     LIMIT $1`,
    [take],
  );
  let sumBytes = 0n;
  for (const r of rows) {
    const ref = `${spec.table}#${r.id}`;
    if (r.status !== 'stored') {
      report.failed.push({ ref, code: 'BLOB_OBJECT_NOT_STORED' });
      continue;
    }
    if (requireBackedUp && !r.backedUpAt) {
      report.failed.push({ ref, code: 'BLOB_NOT_BACKED_UP' });
      continue;
    }
    tableRep.wouldPurge++;
    sumBytes += BigInt(r.bytes);
  }
  tableRep.wouldClearBytes = Number(sumBytes);
  report.wouldPurge += tableRep.wouldPurge;
  report.wouldClearBytes += tableRep.wouldClearBytes;
}

async function purgeByteaTable(
  sql: Sql,
  store: BlobStore,
  spec: SingleByteaSpec,
  opts: BlobPurgeOptions,
  cfg: { limit: number; batchSize: number; requireBackedUp: boolean },
  tableRep: BlobPurgeTableReport,
  report: BlobPurgeReport,
): Promise<boolean> {
  const tbl = `public.${ident(spec.table)}`;
  const col = ident(spec.dataColumn);
  const sizeCol = ident(spec.sizeColumn ?? 'size_bytes');
  const pkType = spec.pkType ?? 'bigint';
  const shaMode = spec.shaMode ?? 'column';
  const arrType = pkType === 'text' ? 'text[]' : 'bigint[]';
  const shaSelect = shaMode === 'ciphertext' ? 'NULL::text' : shaMode === 'id' ? 'r.id' : 'r.sha256';

  let after: string | number = pkType === 'text' ? '' : 0;
  let stopped = false;

  for (;;) {
    const attempted = report.purged + report.failed.length;
    if (attempted >= cfg.limit) break;
    const take = Math.min(cfg.batchSize, Number.isFinite(cfg.limit) ? cfg.limit - attempted : cfg.batchSize);
    const candidates = await sql.unsafe<
      {
        id: string | number;
        rowSha: string | null;
        sizeBytes: string | number;
        objectId: string | number | null;
        objectKey: string | null;
        objectDomain: string | null;
        objectSha: string | null;
        objectSize: string | number | null;
        objectStatus: string | null;
        backedUpAt: Date | string | null;
      }[]
    >(
      `SELECT r.id, ${shaSelect} AS row_sha, r.${sizeCol} AS size_bytes, r.object_id,
              o.key AS object_key, o.domain AS object_domain, o.sha256 AS object_sha,
              o.size_bytes AS object_size, o.status AS object_status, o.backed_up_at
       FROM ${tbl} r
       LEFT JOIN public.blob_objects o ON o.id = r.object_id
       WHERE r.storage = 'external' AND r.${col} IS NOT NULL AND r.id > $1
       ORDER BY r.id
       LIMIT $2`,
      [after, take],
    );
    if (!candidates.length) break;
    const lastId = candidates[candidates.length - 1]!.id;
    after = pkType === 'text' ? String(lastId) : Number(lastId);

    await withBlobGcSharedLock(sql, async (conn) => {
      const verifiedKeys = new Set<string>();
      const ready: { idKey: string; id: string | number; objectId: number }[] = [];
      for (const c of candidates) {
        const id = pkType === 'text' ? String(c.id) : Number(c.id);
        const idKey = String(c.id);
        const ref = `${spec.table}#${idKey}`;
        if (c.objectId == null || !c.objectKey || !c.objectSha || c.objectSize == null) {
          report.failed.push({ ref, code: 'BLOB_MISSING' });
          opts.log?.(`✗ ${ref}：BLOB_MISSING（缺少对象登记）`);
          continue;
        }
        if (c.objectStatus !== 'stored') {
          report.failed.push({ ref, code: 'BLOB_OBJECT_NOT_STORED' });
          opts.log?.(`✗ ${ref}：BLOB_OBJECT_NOT_STORED（当前状态 ${c.objectStatus}）`);
          continue;
        }
        const expectedObjSha = c.objectSha.toLowerCase();
        const expectedObjSize = Number(c.objectSize);
        if (c.objectDomain !== spec.domain) {
          report.failed.push({ ref, code: 'BLOB_CORRUPT' });
          opts.log?.(`✗ ${ref}：BLOB_CORRUPT（安全域不符）`);
          continue;
        }
        if (shaMode !== 'ciphertext' && (expectedObjSha !== c.rowSha?.toLowerCase() || expectedObjSize !== Number(c.sizeBytes))) {
          report.failed.push({ ref, code: 'BLOB_CORRUPT' });
          opts.log?.(`✗ ${ref}：BLOB_CORRUPT（登记摘要或长度不符）`);
          continue;
        }
        if (cfg.requireBackedUp && !c.backedUpAt) {
          report.failed.push({ ref, code: 'BLOB_NOT_BACKED_UP' });
          opts.log?.(`✗ ${ref}：BLOB_NOT_BACKED_UP（尚未进过 S3 备份目标）`);
          continue;
        }
        if (shaMode === 'ciphertext') {
          // 工资条原件：按密文寻址，单行读出核对库内密文与 blob_objects.sha256 一致（常数内存）
          const [bodyRow] = await conn.unsafe<{ storage: string; objectId: string | number | null; body: Buffer | null }[]>(`SELECT storage, object_id, ${col} AS body FROM ${tbl} WHERE id = $1`, [
            id,
          ]);
          if (!bodyRow || bodyRow.storage !== 'external' || bodyRow.body === null) continue;
          if (Number(bodyRow.objectId) !== Number(c.objectId) || bodyRow.body.length !== expectedObjSize || sha256Hex(bodyRow.body) !== expectedObjSha) {
            report.failed.push({ ref, code: 'BLOB_CORRUPT' });
            opts.log?.(`✗ ${ref}：BLOB_CORRUPT（库内密文与库外登记摘要不符）`);
            continue;
          }
        }
        try {
          await verifyExternalObject(store, c.objectKey, expectedObjSize, verifiedKeys);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'BLOB_STORE_UNAVAILABLE') {
            report.unavailable = String((error as AppError).details?.problem ?? code);
            stopped = true;
            return;
          }
          report.failed.push({ ref, code });
          opts.log?.(`✗ ${ref}：${code}`);
          continue;
        }
        ready.push({ idKey, id, objectId: Number(c.objectId) });
      }
      if (stopped || !ready.length) return;

      ready.sort((a, b) => (pkType === 'text' ? cmpStr(a.idKey, b.idKey) : Number(a.id) - Number(b.id)));
      const expectedById = new Map(ready.map((r) => [r.idKey, r.objectId]));
      const batchResult = await conn.begin(async (tx) => {
        const locked = await tx.unsafe<{ id: string | number; storage: string; objectId: string | number | null; bytes: string | null }[]>(
          `SELECT id, storage, object_id, octet_length(${col})::text AS bytes
           FROM ${tbl}
           WHERE id = ANY($1::${arrType})
           ORDER BY id
           FOR UPDATE`,
          [ready.map((r) => r.idKey)],
        );
        const eligible = locked.filter((r) => r.storage === 'external' && r.objectId != null && r.bytes !== null && Number(r.objectId) === expectedById.get(String(r.id)));
        if (!eligible.length) return null;
        const targetIds = eligible.map((r) => String(r.id));
        await tx.unsafe(`UPDATE ${tbl} SET ${col} = NULL WHERE id = ANY($1::${arrType})`, [targetIds]);
        let bytes = 0n;
        for (const r of eligible) bytes += BigInt(r.bytes!);
        await writeAudit(tx, {
          staffId: opts.staffId,
          action: 'blob_db_copies_purged',
          targetType: 'blob',
          targetId: `${spec.domain}/${spec.table}`,
          detail: {
            domain: spec.domain,
            table: spec.table,
            batchRows: eligible.length,
            clearedBytes: Number(bytes),
            requireBackedUp: cfg.requireBackedUp,
            skippedRollbackWindow: opts.skipRollbackWindow === true,
            firstId: pkType === 'text' ? targetIds[0] : Number(targetIds[0]),
            lastId: pkType === 'text' ? targetIds[targetIds.length - 1] : Number(targetIds[targetIds.length - 1]),
          },
        });
        return { rows: eligible.length, bytes: Number(bytes) };
      });
      if (batchResult) {
        tableRep.purged += batchResult.rows;
        tableRep.clearedBytes += batchResult.bytes;
        report.purged += batchResult.rows;
        report.clearedBytes += batchResult.bytes;
        report.batches++;
        opts.log?.(`✓ ${spec.table} 批次清理 ${batchResult.rows} 行（${batchResult.bytes} 字节）`);
      }
    });
    if (stopped) break;
  }

  const c = await byteaPurgeCounts(sql, spec);
  tableRep.remaining = c.remaining;
  tableRep.dbUntouched = c.dbUntouched;
  tableRep.unbackedUp = c.unbackedUp;
  return stopped;
}

// ───────────────────────── 第 2 层封口约束安装与 VALIDATE ─────────────────────────

async function sealTrainingDomain(sql: Sql, opts: BlobPurgeOptions, note: string): Promise<{ alreadySealed: boolean }> {
  return withBlobGcExclusiveLock(sql, async (conn) =>
    conn.begin(async (tx) => {
      await tx`LOCK TABLE public.training_blobs, public.training_blob_chunks IN SHARE ROW EXCLUSIVE MODE`;
      const [more] = await tx<{ hasMore: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM public.training_blobs b
          JOIN public.training_blob_chunks c ON c.sha256 = b.sha256
          WHERE b.storage = 'external'
        ) AS has_more`;
      if (more?.hasMore) {
        throw new AppError(409, 'BLOB_PURGE_INCOMPLETE', 'training_blob_chunks 仍有属于 storage = external 的旧块，请先重跑 blob-purge-db-copies --domain training');
      }
      const wasSealed = await isDomainPurgeSealed(tx, 'training');
      if (wasSealed && !note) return { alreadySealed: true };
      await tx`
        INSERT INTO public.blob_purge_seals (domain, sealed_by, note)
        VALUES ('training', ${opts.staffId}, ${note})
        ON CONFLICT (domain) DO UPDATE
        SET sealed_at = now(), sealed_by = EXCLUDED.sealed_by,
            note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE public.blob_purge_seals.note END`;
      if (!wasSealed) {
        await writeAudit(tx, {
          staffId: opts.staffId,
          action: 'blob_purge_validated',
          targetType: 'blob',
          targetId: 'training',
          detail: {
            domain: 'training',
            tables: ['training_blobs', 'training_blob_chunks'],
            guards: ['training_blob_chunks_external_guard', 'training_blobs_sealed_guard'],
            requireBackedUp: opts.requireBackedUp ?? true,
            skippedRollbackWindow: opts.skipRollbackWindow === true,
            ...(note ? { note } : {}),
          },
        });
      }
      return { alreadySealed: wasSealed };
    }),
  );
}

async function sealByteaDomain(sql: Sql, domain: Exclude<BlobOffloadDomain, 'training'>, specs: readonly SingleByteaSpec[], opts: BlobPurgeOptions, note: string): Promise<{ alreadySealed: boolean }> {
  const wasSealed = await isDomainPurgeSealed(sql, domain);
  const newlyValidated: string[] = [];

  for (const spec of specs) {
    const tbl = `public.${ident(spec.table)}`;
    const col = ident(spec.dataColumn);
    const conname = externalNoDataConstraintName(spec.table);

    // 1) 短暂持 blob_gc 独占锁 + 表 SHARE ROW EXCLUSIVE：原子确认无残留后挂 NOT VALID 约束（不扫表）
    await withBlobGcExclusiveLock(sql, async (conn) =>
      conn.begin(async (tx) => {
        const st = await hasExternalNoDataConstraint(tx, spec.table);
        if (st.exists) return;
        await tx.unsafe(`LOCK TABLE ${tbl} IN SHARE ROW EXCLUSIVE MODE`);
        const [more] = await tx.unsafe<{ hasMore: boolean }[]>(`SELECT EXISTS (SELECT 1 FROM ${tbl} WHERE storage = 'external' AND ${col} IS NOT NULL) AS has_more`);
        if (more?.hasMore) {
          throw new AppError(409, 'BLOB_PURGE_INCOMPLETE', `表 ${spec.table} 仍有未清理的库外行旧副本，请先重跑 blob-purge-db-copies --domain ${domain}`);
        }
        await tx.unsafe(`ALTER TABLE ${tbl} ADD CONSTRAINT ${ident(conname)} CHECK (storage <> 'external' OR ${col} IS NULL) NOT VALID`);
      }),
    );

    // 2) 释放独占锁后非阻塞 VALIDATE CONSTRAINT（SHARE UPDATE EXCLUSIVE，不挡并发读写）
    const cur = await hasExternalNoDataConstraint(sql, spec.table);
    if (!cur.validated) {
      try {
        await sql.unsafe(`ALTER TABLE ${tbl} VALIDATE CONSTRAINT ${ident(conname)}`);
      } catch (error) {
        if (pgCode(error) === '23514') {
          throw new AppError(409, 'BLOB_PURGE_INCOMPLETE', `表 ${spec.table} 校验 ${conname} 失败：仍有未清理的库外行旧副本，请先重跑 blob-purge-db-copies --domain ${domain}`);
        }
        throw error;
      }
      newlyValidated.push(conname);
    }
  }

  if (wasSealed && newlyValidated.length === 0 && !note) return { alreadySealed: true };

  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO public.blob_purge_seals (domain, sealed_by, note)
      VALUES (${domain}, ${opts.staffId}, ${note})
      ON CONFLICT (domain) DO UPDATE
      SET sealed_at = now(), sealed_by = EXCLUDED.sealed_by,
          note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE public.blob_purge_seals.note END`;
    if (!wasSealed || newlyValidated.length > 0) {
      await writeAudit(tx, {
        staffId: opts.staffId,
        action: 'blob_purge_validated',
        targetType: 'blob',
        targetId: domain,
        detail: {
          domain,
          tables: specs.map((s) => s.table),
          constraints: specs.map((s) => externalNoDataConstraintName(s.table)),
          newlyValidated,
          requireBackedUp: opts.requireBackedUp ?? true,
          skippedRollbackWindow: opts.skipRollbackWindow === true,
          ...(note ? { note } : {}),
        },
      });
    }
  });

  return { alreadySealed: wasSealed && newlyValidated.length === 0 };
}

// ───────────────────────── 主入口 ─────────────────────────

/** 按安全域分批清理 storage = 'external' 行的库内旧副本（可选 --validate 封口核验守卫约束） */
export async function purgeDomainDbCopies(sql: Sql, store: BlobStore | null, domain: BlobOffloadDomain, opts: BlobPurgeOptions): Promise<BlobPurgeReport> {
  const cfg = validateOptions(opts);
  const dryRun = opts.dryRun === true;
  const now = opts.now ?? new Date();

  const gcCfg = await blobGcSettings(sql);
  const blocked = await collectRollbackBlockedDomains(sql, now, gcCfg.rollbackWindowDays);
  const blockedUntil = blocked.get(domain) ?? null;

  if (!dryRun) {
    const mode = await blobOffloadMode(sql, domain);
    if (mode !== 'write') {
      throw new AppError(409, 'BLOB_MODE_NOT_WRITE', `清理库内旧副本要求 ${domain} 开关为 write（防止误清正在回退的域）：当前为 ${mode}`);
    }
    if (blockedUntil && !opts.skipRollbackWindow) {
      throw new AppError(
        409,
        'BLOB_IN_ROLLBACK_WINDOW',
        `安全域 ${domain} 仍在回退窗口内（当前配置 ${gcCfg.rollbackWindowDays} 天，截止 ${blockedUntil.toISOString()}）；可等待到期、用 blob-gc-mode --rollback-days <N> 缩短窗口，或在店主明确批准且核验完整备份后加 --skip-rollback-window`,
        { domain, rollbackWindowDays: gcCfg.rollbackWindowDays, blockedUntil: blockedUntil.toISOString() },
      );
    }
    if (!store) {
      throw new AppError(422, 'BLOB_STORE_NOT_CONFIGURED', '没有配置附件存储（YUZU_BLOB_DIR），不能清理库内旧副本');
    }
    const health = await store.health();
    // 清理库内旧副本只读库外卷以核对摘要，不向卷写入，因此 low_space 放行
    if (!health.ok && health.problem !== 'low_space') {
      throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', `附件存储不可用（${health.problem}），先恢复专用卷再清理库内旧副本`, { problem: health.problem });
    }
  }

  const report: BlobPurgeReport = {
    domain,
    dryRun,
    purged: 0,
    wouldPurge: 0,
    deletedChunks: 0,
    clearedBytes: 0,
    wouldClearBytes: 0,
    batches: 0,
    failed: [],
    remaining: 0,
    dbUntouched: 0,
    unavailable: null,
    rollbackBlockedUntil: blockedUntil ? blockedUntil.toISOString() : null,
    validated: false,
    alreadySealed: false,
    tables: [],
  };

  if (domain === 'training') {
    const tableRep: BlobPurgeTableReport = {
      table: 'training_blobs',
      purged: 0,
      wouldPurge: 0,
      deletedChunks: 0,
      clearedBytes: 0,
      wouldClearBytes: 0,
      remaining: 0,
      dbUntouched: 0,
      unbackedUp: 0,
      constraintValidated: await isDomainPurgeSealed(sql, 'training'),
    };
    if (dryRun) await dryRunTraining(sql, cfg.limit, cfg.requireBackedUp, tableRep, report);
    else await purgeTraining(sql, store!, opts, cfg, tableRep, report);
    report.tables.push(tableRep);
    report.remaining = tableRep.remaining;
    report.dbUntouched = tableRep.dbUntouched;

    if (opts.validate && !dryRun && !report.unavailable && report.failed.length === 0 && report.remaining === 0) {
      const sealed = await sealTrainingDomain(sql, opts, cfg.note);
      tableRep.constraintValidated = true;
      report.validated = true;
      report.alreadySealed = sealed.alreadySealed;
    } else {
      report.validated = tableRep.constraintValidated;
      report.alreadySealed = tableRep.constraintValidated;
    }
    return report;
  }

  const specs = BYTEA_DOMAIN_SPECS[domain];
  for (const spec of specs) {
    const tableRep: BlobPurgeTableReport = {
      table: spec.table,
      purged: 0,
      wouldPurge: 0,
      deletedChunks: 0,
      clearedBytes: 0,
      wouldClearBytes: 0,
      remaining: 0,
      dbUntouched: 0,
      unbackedUp: 0,
      constraintValidated: (await hasExternalNoDataConstraint(sql, spec.table)).validated,
    };
    if (dryRun) {
      await dryRunByteaTable(sql, spec, cfg.limit, cfg.requireBackedUp, tableRep, report);
    } else if (!report.unavailable) {
      await purgeByteaTable(sql, store!, spec, opts, cfg, tableRep, report);
    } else {
      const c = await byteaPurgeCounts(sql, spec);
      tableRep.remaining = c.remaining;
      tableRep.dbUntouched = c.dbUntouched;
      tableRep.unbackedUp = c.unbackedUp;
    }
    report.tables.push(tableRep);
    report.remaining += tableRep.remaining;
    report.dbUntouched += tableRep.dbUntouched;
  }

  if (opts.validate && !dryRun && !report.unavailable && report.failed.length === 0 && report.remaining === 0) {
    const sealed = await sealByteaDomain(sql, domain, specs, opts, cfg.note);
    for (const t of report.tables) t.constraintValidated = true;
    report.validated = true;
    report.alreadySealed = sealed.alreadySealed;
  } else {
    const allValidated = (await isDomainPurgeSealed(sql, domain)) && report.tables.every((t) => t.constraintValidated);
    report.validated = allValidated;
    report.alreadySealed = allValidated;
  }

  return report;
}

// 库外附件通用搬运器（QM14 S6，docs/BLOB_OFFLOAD_S3_S7.md 第 7 节第 5 条）：
//   · 按安全域登记搬运规格（training 走 4 MB 分块表；oa / erp / govflow / payroll / design / media 走单列 bytea 表，media 覆盖三张图片表）；
//   · payroll（oa_payroll_files）仅搬运 AES-256-GCM 密文 ciphertext，按密文 SHA-256 寻址（oa_payroll_files.sha256 是明文摘要，不作为库外 key）；
//   · studio_assets 主键 id 即 64 位 SHA-256（text 游标）；
//   · 回填（blob-backfill --domain <域>）：开关要是 write；事务外读出内容、store.put 写进库外并读回核对（B7），
//     再在事务里锁行、登记对象、改标 external、记审计 blob_backfilled；不删库里旧列（B13，S7 才清）；
//   · 搬回（blob-pull-back --domain <域>）：开关不能是 write；库里旧列还在且摘要对得上的直接改标 db（不需挂卷），
//     不在的从库外整份核对读回后写回旧列（只追加表另有触发器在库内二次核对 sha256），改标 db 并记审计 blob_pulled_back；
//   · 断点续传：游标按主键 / sha256 递增且单行按需读出（常数内存，不一次拉整批大文件）；全程持 blob_gc 共享咨询锁（排在所有业务锁之前）。

import { createHash } from 'node:crypto';
import { TRAINING_CHUNK_BYTES } from '@shared/training';
import type { Db, Sql } from '../db';
import { writeAudit } from '../lib/audit';
import { blobKey, type BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import {
  blobOffloadMode,
  hasExternalNoDataConstraint,
  isDomainPurgeSealed,
  registerBlobObject,
  verifyAllBlobObjects,
  withBlobGcSharedLock,
  type BlobOffloadDomain,
  type BlobVerifyReport,
} from './blobs';
import { chunkBytes, dbBlobChunks, dbChunksIntact } from './training-blobs';

export interface BlobMoveReport {
  /** 这一次改标了几份 */
  moved: number;
  /** 没搬成的（摘要对不上、对象丢了……），下一次照旧会再试 */
  failed: { sha256: string; code: string }[];
  /** 还剩几份没搬（含没搬成的） */
  remaining: number;
  /** 卷用不了、停在半路（代号） */
  unavailable: string | null;
  /** 回填全部搬完以后的全量核对（逐个读回核对摘要） */
  verify: BlobVerifyReport | null;
}

export interface BlobMoveOptions {
  staffId: number;
  limit?: number;
  log?: (line: string) => void;
}

interface DomainMover {
  readonly domain: BlobOffloadDomain;
  readonly label: string;
  backfill(sql: Sql, store: BlobStore, opts: BlobMoveOptions): Promise<BlobMoveReport>;
  pullBack(sql: Sql, store: BlobStore | null, opts: BlobMoveOptions): Promise<BlobMoveReport>;
}

const errorCode = (error: unknown) => (error instanceof AppError ? error.code : error instanceof Error ? error.message : String(error));
const sha256Hex = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

function requireWriteMode(mode: string, domain: BlobOffloadDomain) {
  if (mode !== 'write') {
    throw new AppError(409, 'BLOB_MODE_NOT_WRITE', `回填要 ${domain} 的开关是 write（新写已经放库外）以后才做：先用 blob-mode write --domain ${domain} 换档`);
  }
}

function requireNotWriteMode(mode: string, domain: BlobOffloadDomain) {
  if (mode === 'write') {
    throw new AppError(409, 'BLOB_MODE_IS_WRITE', `${domain} 的开关还是 write（新写还在往库外放）：先用 blob-mode off/read --domain ${domain} 换档再搬回`);
  }
}

// ───────────────────────── training（4 MB 分块表）─────────────────────────

interface TrainingContentRow {
  sha256: string;
  sizeBytes: number;
  chunkCount: number;
}

async function* trainingRows(sql: Sql, from: 'db' | 'external'): AsyncGenerator<TrainingContentRow> {
  let after = '';
  for (;;) {
    const rows = await sql<{ sha256: string; sizeBytes: string | number; chunkCount: number }[]>`
      SELECT sha256, size_bytes, chunk_count FROM training_blobs WHERE storage = ${from} AND sha256 > ${after} ORDER BY sha256 LIMIT 50`;
    if (!rows.length) return;
    for (const r of rows) yield { sha256: r.sha256, sizeBytes: Number(r.sizeBytes), chunkCount: Number(r.chunkCount) };
    after = rows[rows.length - 1]!.sha256;
  }
}

const trainingRemaining = async (sql: Sql, storage: 'db' | 'external') => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blobs WHERE storage = ${storage}`)[0]!.n;

async function* fixedChunks(src: AsyncIterable<Buffer | Uint8Array>): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let length = 0;
  for await (const c of src) {
    parts.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    length += c.length;
    while (length >= TRAINING_CHUNK_BYTES) {
      const all = Buffer.concat(parts, length);
      yield all.subarray(0, TRAINING_CHUNK_BYTES);
      const rest = all.subarray(TRAINING_CHUNK_BYTES);
      parts = rest.length ? [rest] : [];
      length = rest.length;
    }
  }
  if (length) yield Buffer.concat(parts, length);
}

async function copyTrainingIntoDb(db: Db, store: BlobStore, c: TrainingContentRow): Promise<void> {
  let seq = 0;
  for await (const chunk of fixedChunks(await store.get(blobKey('training', c.sha256), c.sizeBytes))) {
    if (seq >= c.chunkCount || chunk.length !== chunkBytes(c.sizeBytes, c.chunkCount, seq)) throw new AppError(500, 'BLOB_CORRUPT', '附件内容校验不对，请联系管理员');
    await db`
      INSERT INTO training_blob_chunks (sha256, seq, data) VALUES (${c.sha256}, ${seq}, ${chunk})
      ON CONFLICT (sha256, seq) DO UPDATE SET data = EXCLUDED.data`;
    seq++;
  }
  await db`DELETE FROM training_blob_chunks WHERE sha256 = ${c.sha256} AND seq >= ${c.chunkCount}`;
}

/**
 * S7 封口后搬回培训分块（Codex R1 P1 修复）：
 * 在事务外（单条保留连接 autocommit、常数 4 MB 内存）把库外对象流式读入 pg_temp 临时表并读回校验完整 SHA-256；
 * 随后的短事务内不做任何磁盘 I/O 或摘要计算，仅切 storage = 'db' 并执行单条 INSERT ... SELECT 原子落表。
 */
async function stageTrainingChunksOutsideTx(conn: Sql, store: BlobStore, c: TrainingContentRow): Promise<void> {
  await conn`CREATE TEMP TABLE IF NOT EXISTS _yuzu_training_pullback_stage (seq integer PRIMARY KEY, data bytea NOT NULL)`;
  await conn`TRUNCATE pg_temp._yuzu_training_pullback_stage`;
  const writeHash = createHash('sha256');
  let seq = 0;
  let writtenBytes = 0;
  for await (const chunk of fixedChunks(await store.get(blobKey('training', c.sha256), c.sizeBytes))) {
    if (seq >= c.chunkCount || chunk.length !== chunkBytes(c.sizeBytes, c.chunkCount, seq)) {
      throw new AppError(500, 'BLOB_CORRUPT', '附件内容校验不对，请联系管理员');
    }
    writeHash.update(chunk);
    writtenBytes += chunk.length;
    await conn`INSERT INTO pg_temp._yuzu_training_pullback_stage (seq, data) VALUES (${seq}, ${chunk})`;
    seq++;
  }
  if (seq !== c.chunkCount || writtenBytes !== c.sizeBytes || writeHash.digest('hex') !== c.sha256) {
    throw new AppError(500, 'BLOB_CORRUPT', '附件内容校验不对，请联系管理员');
  }
  // 事务外从 pg_temp 读回核对（逐块 4 MB 常数内存），确保落入数据库临时表的字节与摘要完全一致
  const readHash = createHash('sha256');
  for (let i = 0; i < c.chunkCount; i++) {
    const [row] = await conn<{ data: Buffer }[]>`SELECT data FROM pg_temp._yuzu_training_pullback_stage WHERE seq = ${i}`;
    if (!row || row.data.length !== chunkBytes(c.sizeBytes, c.chunkCount, i)) {
      throw new AppError(500, 'BLOB_CORRUPT', '搬回库里前暂存分块读回校验不对');
    }
    readHash.update(row.data);
  }
  const [extra] = await conn<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_temp._yuzu_training_pullback_stage WHERE seq >= ${c.chunkCount}`;
  if (extra!.n !== 0 || readHash.digest('hex') !== c.sha256) {
    throw new AppError(500, 'BLOB_CORRUPT', '搬回库里前暂存分块摘要校验不对');
  }
}

const trainingMover: DomainMover = {
  domain: 'training',
  label: '培训',
  async backfill(sql, store, opts) {
    requireWriteMode(await blobOffloadMode(sql, 'training'), 'training');
    const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
    const limit = opts.limit ?? Number.POSITIVE_INFINITY;
    for await (const c of trainingRows(sql, 'db')) {
      if (report.moved + report.failed.length >= limit) break;
      let stopUnavailable = false;
      await withBlobGcSharedLock(sql, async (conn) => {
        try {
          await store.put('training', c.sha256, dbBlobChunks(conn, c.sha256, c.chunkCount), c.sizeBytes);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'BLOB_STORE_UNAVAILABLE') {
            report.unavailable = String((error as AppError).details?.problem ?? code);
            stopUnavailable = true;
            return;
          }
          report.failed.push({ sha256: c.sha256, code });
          opts.log?.(`✗ ${c.sha256}：${code}`);
          return;
        }
        const moved = await conn.begin(async (tx) => {
          const [row] = await tx<{ storage: string }[]>`SELECT storage FROM training_blobs WHERE sha256 = ${c.sha256} FOR UPDATE`;
          if (row?.storage !== 'db') return false;
          const objectId = await registerBlobObject(tx, { domain: 'training', sha256: c.sha256, sizeBytes: c.sizeBytes });
          const sealed = await isDomainPurgeSealed(tx, 'training');
          if (sealed) await tx`DELETE FROM training_blob_chunks WHERE sha256 = ${c.sha256}`;
          await tx`UPDATE training_blobs SET storage = 'external', object_id = ${objectId} WHERE sha256 = ${c.sha256}`;
          await writeAudit(tx, {
            staffId: opts.staffId,
            action: 'blob_backfilled',
            targetType: 'blob',
            targetId: blobKey('training', c.sha256),
            detail: sealed ? { domain: 'training', sha256: c.sha256, sizeBytes: c.sizeBytes, purgedDbCopy: true } : { domain: 'training', sha256: c.sha256, sizeBytes: c.sizeBytes },
          });
          return true;
        });
        if (moved) {
          await store.removeQuarantined(blobKey('training', c.sha256)).catch(() => undefined);
          report.moved++;
          opts.log?.(`✓ ${c.sha256}（${c.sizeBytes} 字节）`);
        }
      });
      if (stopUnavailable) break;
    }
    report.remaining = await trainingRemaining(sql, 'db');
    if (!report.remaining && !report.unavailable) report.verify = await verifyAllBlobObjects(sql, store, { domain: 'training' });
    return report;
  },
  async pullBack(sql, store, opts) {
    requireNotWriteMode(await blobOffloadMode(sql, 'training'), 'training');
    const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
    const limit = opts.limit ?? Number.POSITIVE_INFINITY;
    for await (const c of trainingRows(sql, 'external')) {
      if (report.moved + report.failed.length >= limit) break;
      await withBlobGcSharedLock(sql, async (conn) => {
        const sealed = await isDomainPurgeSealed(conn, 'training');
        let copied = false;
        let stagedInTemp = false;
        try {
          try {
            if (!(await dbChunksIntact(conn, c))) {
              if (!store) throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', '附件存储不可用，请联系管理员');
              if (sealed) {
                // S7 已封口：事务外单次流式读盘写入 pg_temp 并读回校验完整 SHA-256（零事务内磁盘 I/O 与大计算，常数 4 MB 内存）
                await stageTrainingChunksOutsideTx(conn, store, c);
                stagedInTemp = true;
                copied = true;
              } else {
                await copyTrainingIntoDb(conn, store, c);
                copied = true;
                if (!(await dbChunksIntact(conn, c))) throw new AppError(500, 'BLOB_CORRUPT', '搬回库里以后读回核对不对');
              }
            }
          } catch (error) {
            const code = errorCode(error);
            report.failed.push({ sha256: c.sha256, code });
            opts.log?.(`✗ ${c.sha256}：${code}`);
            return;
          }
          let result: 'moved' | 'gone' | 'changed';
          try {
            result = await conn.begin(async (tx) => {
              const [row] = await tx<{ storage: string }[]>`SELECT storage FROM training_blobs WHERE sha256 = ${c.sha256} FOR UPDATE`;
              if (row?.storage !== 'external') return 'gone' as const;
              if (stagedInTemp) {
                // 先切 storage = 'db' 通过封口触发器，再单条纯 SQL 从 pg_temp 原子拷入正式分块表
                await tx`UPDATE training_blobs SET storage = 'db', object_id = NULL WHERE sha256 = ${c.sha256}`;
                await tx`
                  INSERT INTO training_blob_chunks (sha256, seq, data)
                  SELECT ${c.sha256}, seq, data FROM pg_temp._yuzu_training_pullback_stage ORDER BY seq
                  ON CONFLICT (sha256, seq) DO UPDATE SET data = EXCLUDED.data`;
                await tx`DELETE FROM training_blob_chunks WHERE sha256 = ${c.sha256} AND seq >= ${c.chunkCount}`;
              }
              const [n] = await tx<{ chunks: number; bytes: string }[]>`
                SELECT count(*)::int AS chunks, coalesce(sum(octet_length(data)), 0)::text AS bytes FROM training_blob_chunks WHERE sha256 = ${c.sha256}`;
              if (n!.chunks !== c.chunkCount || Number(n!.bytes) !== c.sizeBytes) {
                if (stagedInTemp) throw new AppError(500, 'CHUNKS_CHANGED', '搬回期间培训分块发生变化');
                return 'changed' as const;
              }
              if (!stagedInTemp) {
                await tx`UPDATE training_blobs SET storage = 'db', object_id = NULL WHERE sha256 = ${c.sha256}`;
              }
              await writeAudit(tx, {
                staffId: opts.staffId,
                action: 'blob_pulled_back',
                targetType: 'blob',
                targetId: blobKey('training', c.sha256),
                detail: { domain: 'training', sha256: c.sha256, sizeBytes: c.sizeBytes, copied },
              });
              return 'moved' as const;
            });
          } catch (error) {
            const code = errorCode(error);
            report.failed.push({ sha256: c.sha256, code });
            opts.log?.(`✗ ${c.sha256}：${code}`);
            return;
          }
          if (result === 'moved') {
            report.moved++;
            opts.log?.(`✓ ${c.sha256}（${c.sizeBytes} 字节${copied ? '，从库外拷回' : '，库里的块原本就在'}）`);
          } else if (result === 'changed') {
            report.failed.push({ sha256: c.sha256, code: 'CHUNKS_CHANGED' });
          }
        } finally {
          if (sealed) {
            await conn`DROP TABLE IF EXISTS pg_temp._yuzu_training_pullback_stage`.catch(() => undefined);
          }
        }
      });
    }
    report.remaining = await trainingRemaining(sql, 'external');
    return report;
  },
};

// ───────────────────────── 单列 bytea 通用搬运（S6+）─────────────────────────

export interface SingleByteaSpec {
  readonly domain: Exclude<BlobOffloadDomain, 'training'>;
  readonly table: string;
  readonly dataColumn: string;
  readonly sizeColumn?: string;
  readonly pkType?: 'bigint' | 'text';
  /** column: sha256 列；id: 主键 id 即 64 位 sha256（studio_assets）；ciphertext: 仅搬密文，按密文 sha256 寻址、搬回时以 blob_objects.sha256 为准（oa_payroll_files） */
  readonly shaMode?: 'column' | 'id' | 'ciphertext';
  readonly label: string;
}

interface ScannedRow {
  id: number | string;
  /** shaMode === 'ciphertext' 时 db 扫描阶段为空（读出密文后现算），external 扫描阶段来自 blob_objects.sha256 */
  sha256: string | null;
  sizeBytes: number;
}

function createTableMoverOps(spec: SingleByteaSpec) {
  const tbl = `public.${ident(spec.table)}`;
  const col = ident(spec.dataColumn);
  const sizeCol = ident(spec.sizeColumn ?? 'size_bytes');
  const pkType = spec.pkType ?? 'bigint';
  const shaMode = spec.shaMode ?? 'column';

  async function* scanIds(sql: Sql, from: 'db' | 'external'): AsyncGenerator<ScannedRow> {
    let after: number | string = pkType === 'text' ? '' : 0;
    for (;;) {
      let rows: { id: string | number; sha256: string | null; sizeBytes: string | number }[];
      if (shaMode === 'ciphertext') {
        rows =
          from === 'db'
            ? await sql.unsafe<{ id: string | number; sha256: string | null; sizeBytes: string | number }[]>(
                `SELECT id, NULL::text AS sha256, ${sizeCol} AS size_bytes FROM ${tbl} WHERE storage = $1 AND id > $2 ORDER BY id LIMIT 50`,
                [from, after],
              )
            : await sql.unsafe<{ id: string | number; sha256: string | null; sizeBytes: string | number }[]>(
                `SELECT r.id, o.sha256, coalesce(o.size_bytes, r.${sizeCol}) AS size_bytes
                 FROM ${tbl} r LEFT JOIN public.blob_objects o ON o.id = r.object_id
                 WHERE r.storage = $1 AND r.id > $2 ORDER BY r.id LIMIT 50`,
                [from, after],
              );
      } else {
        const shaExpr = shaMode === 'id' ? 'id' : 'sha256';
        rows = await sql.unsafe<{ id: string | number; sha256: string | null; sizeBytes: string | number }[]>(
          `SELECT id, ${shaExpr} AS sha256, ${sizeCol} AS size_bytes FROM ${tbl} WHERE storage = $1 AND id > $2 ORDER BY id LIMIT 50`,
          [from, after],
        );
      }
      if (!rows.length) return;
      for (const r of rows) {
        const id = pkType === 'text' ? String(r.id) : Number(r.id);
        yield { id, sha256: r.sha256 ? r.sha256.toLowerCase() : null, sizeBytes: Number(r.sizeBytes) };
        after = id;
      }
    }
  }

  const remainingOf = async (sql: Sql, storage: 'db' | 'external') => {
    const [r] = await sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${tbl} WHERE storage = $1`, [storage]);
    return r?.n ?? 0;
  };

  async function backfillInto(sql: Sql, store: BlobStore, opts: BlobMoveOptions, report: BlobMoveReport, limit: number): Promise<boolean> {
    for await (const item of scanIds(sql, 'db')) {
      if (report.moved + report.failed.length >= limit) break;
      let stopUnavailable = false;
      await withBlobGcSharedLock(sql, async (conn) => {
        let targetSha = item.sha256 ?? `${spec.table}#${item.id}`;
        let targetSize = item.sizeBytes;
        try {
          const [src] = await conn.unsafe<{ storage: string; body: Buffer | null }[]>(`SELECT storage, ${col} AS body FROM ${tbl} WHERE id = $1`, [item.id]);
          if (!src || src.storage !== 'db') return;
          if (!src.body || src.body.length !== item.sizeBytes) {
            throw new AppError(500, 'BLOB_CORRUPT', `表 ${spec.table}#${item.id} 库内字节长度与登记不符`);
          }
          const actualSha = sha256Hex(src.body);
          if (shaMode !== 'ciphertext' && actualSha !== item.sha256) {
            throw new AppError(500, 'BLOB_CORRUPT', `表 ${spec.table}#${item.id} 库内字节与摘要不符`);
          }
          targetSha = actualSha;
          targetSize = src.body.length;
          await store.put(spec.domain, targetSha, src.body, targetSize);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'BLOB_STORE_UNAVAILABLE') {
            report.unavailable = String((error as AppError).details?.problem ?? code);
            stopUnavailable = true;
            return;
          }
          report.failed.push({ sha256: targetSha, code });
          opts.log?.(`✗ ${spec.table}#${item.id}（${targetSha.slice(0, 12)}…）：${code}`);
          return;
        }
        const moved = await conn.begin(async (tx) => {
          const [row] = await tx.unsafe<{ storage: string }[]>(`SELECT storage FROM ${tbl} WHERE id = $1 FOR UPDATE`, [item.id]);
          if (row?.storage !== 'db') return false;
          const objectId = await registerBlobObject(tx, { domain: spec.domain, sha256: targetSha, sizeBytes: targetSize });
          // S7 封口约束已安装时同步置空旧列（对象已在上方 store.put 读回核对）；未封口前照 B13 保留旧列
          const sealed = (await hasExternalNoDataConstraint(tx, spec.table)).exists;
          if (sealed) {
            await tx.unsafe(`UPDATE ${tbl} SET storage = 'external', object_id = $1, ${col} = NULL WHERE id = $2`, [objectId, item.id]);
          } else {
            await tx.unsafe(`UPDATE ${tbl} SET storage = 'external', object_id = $1 WHERE id = $2`, [objectId, item.id]);
          }
          await writeAudit(tx, {
            staffId: opts.staffId,
            action: 'blob_backfilled',
            targetType: 'blob',
            targetId: blobKey(spec.domain, targetSha),
            detail: sealed
              ? { domain: spec.domain, table: spec.table, rowId: item.id, sha256: targetSha, sizeBytes: targetSize, purgedDbCopy: true }
              : { domain: spec.domain, table: spec.table, rowId: item.id, sha256: targetSha, sizeBytes: targetSize },
          });
          return true;
        });
        if (moved) {
          await store.removeQuarantined(blobKey(spec.domain, targetSha)).catch(() => undefined);
          report.moved++;
          opts.log?.(`✓ ${spec.table}#${item.id}（${targetSize} 字节）`);
        }
      });
      if (stopUnavailable) return true;
    }
    return false;
  }

  async function pullBackInto(sql: Sql, store: BlobStore | null, opts: BlobMoveOptions, report: BlobMoveReport, limit: number): Promise<void> {
    for await (const item of scanIds(sql, 'external')) {
      if (report.moved + report.failed.length >= limit) break;
      await withBlobGcSharedLock(sql, async (conn) => {
        let copied = false;
        let restoredBuf: Buffer | null = null;
        let targetSha = item.sha256 ?? `${spec.table}#${item.id}`;
        let targetSize = item.sizeBytes;
        try {
          const [src] = await conn.unsafe<{ storage: string; body: Buffer | null; objectKey: string | null; objectSha: string | null; objectSize: string | number | null }[]>(
            `SELECT r.storage, r.${col} AS body, o.key AS object_key, o.sha256 AS object_sha, o.size_bytes AS object_size
             FROM ${tbl} r LEFT JOIN public.blob_objects o ON o.id = r.object_id WHERE r.id = $1`,
            [item.id],
          );
          if (!src || src.storage !== 'external') return;
          const expectedSha = shaMode === 'ciphertext' ? (src.objectSha?.toLowerCase() ?? null) : item.sha256;
          if (!expectedSha) throw new AppError(500, 'BLOB_CORRUPT', `表 ${spec.table}#${item.id} 缺少库外对象摘要登记`);
          targetSha = expectedSha;
          targetSize = shaMode === 'ciphertext' && src.objectSize != null ? Number(src.objectSize) : item.sizeBytes;
          const dbIntact = src.body !== null && src.body.length === targetSize && sha256Hex(src.body) === targetSha;
          if (!dbIntact) {
            if (!store || !src.objectKey) throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', '附件存储不可用，请联系管理员');
            const parts: Buffer[] = [];
            for await (const c of await store.get(src.objectKey, targetSize)) parts.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
            const buf = Buffer.concat(parts);
            if (buf.length !== targetSize || sha256Hex(buf) !== targetSha) throw new AppError(500, 'BLOB_CORRUPT', '搬回库里前核对摘要不对');
            restoredBuf = buf;
            copied = true;
          }
        } catch (error) {
          const code = errorCode(error);
          report.failed.push({ sha256: targetSha, code });
          opts.log?.(`✗ ${spec.table}#${item.id}（${targetSha.slice(0, 12)}…）：${code}`);
          return;
        }
        const result = await conn.begin(async (tx) => {
          const [row] = await tx.unsafe<{ storage: string; bodyLen: string | number | null }[]>(`SELECT storage, octet_length(${col}) AS body_len FROM ${tbl} WHERE id = $1 FOR UPDATE`, [item.id]);
          if (row?.storage !== 'external') return 'gone' as const;
          if (copied) {
            await tx.unsafe(`UPDATE ${tbl} SET storage = 'db', object_id = NULL, ${col} = $1 WHERE id = $2`, [restoredBuf!, item.id]);
          } else {
            if (row.bodyLen == null || Number(row.bodyLen) !== targetSize) return 'changed' as const;
            await tx.unsafe(`UPDATE ${tbl} SET storage = 'db', object_id = NULL WHERE id = $1`, [item.id]);
          }
          await writeAudit(tx, {
            staffId: opts.staffId,
            action: 'blob_pulled_back',
            targetType: 'blob',
            targetId: blobKey(spec.domain, targetSha),
            detail: { domain: spec.domain, table: spec.table, rowId: item.id, sha256: targetSha, sizeBytes: targetSize, copied },
          });
          return 'moved' as const;
        });
        if (result === 'moved') {
          report.moved++;
          opts.log?.(`✓ ${spec.table}#${item.id}（${targetSize} 字节${copied ? '，从库外拷回' : '，库里旧副本原本就在'}）`);
        } else if (result === 'changed') {
          report.failed.push({ sha256: targetSha, code: 'BLOB_CORRUPT' });
        }
      });
    }
  }

  return { remainingOf, backfillInto, pullBackInto };
}

function createByteaDomainMover(domain: Exclude<BlobOffloadDomain, 'training'>, label: string, specs: readonly SingleByteaSpec[]): DomainMover {
  const ops = specs.map(createTableMoverOps);
  const totalRemaining = async (sql: Sql, storage: 'db' | 'external') => {
    let sum = 0;
    for (const o of ops) sum += await o.remainingOf(sql, storage);
    return sum;
  };
  return {
    domain,
    label,
    async backfill(sql, store, opts) {
      requireWriteMode(await blobOffloadMode(sql, domain), domain);
      const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
      const limit = opts.limit ?? Number.POSITIVE_INFINITY;
      for (const o of ops) {
        if (report.moved + report.failed.length >= limit) break;
        const stopped = await o.backfillInto(sql, store, opts, report, limit);
        if (stopped) break;
      }
      report.remaining = await totalRemaining(sql, 'db');
      if (!report.remaining && !report.unavailable) report.verify = await verifyAllBlobObjects(sql, store, { domain });
      return report;
    },
    async pullBack(sql, store, opts) {
      requireNotWriteMode(await blobOffloadMode(sql, domain), domain);
      const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
      const limit = opts.limit ?? Number.POSITIVE_INFINITY;
      for (const o of ops) {
        if (report.moved + report.failed.length >= limit) break;
        await o.pullBackInto(sql, store, opts, report, limit);
      }
      report.remaining = await totalRemaining(sql, 'external');
      return report;
    },
  };
}

/** 8 张单列 bytea 业务表规格（S6 通用搬运器与 S7 清旧列共用同一份清单，避免漂移） */
export const BYTEA_DOMAIN_SPECS: Record<Exclude<BlobOffloadDomain, 'training'>, readonly SingleByteaSpec[]> = {
  oa: [{ domain: 'oa', table: 'oa_attachments', dataColumn: 'data', label: 'OA 附件' }],
  erp: [{ domain: 'erp', table: 'erp_files', dataColumn: 'data', label: 'ERP 文件' }],
  govflow: [{ domain: 'govflow', table: 'gf_files', dataColumn: 'content', label: 'GovFlow 证据文件' }],
  payroll: [{ domain: 'payroll', table: 'oa_payroll_files', dataColumn: 'ciphertext', sizeColumn: 'size', shaMode: 'ciphertext', label: '工资条原件密文' }],
  design: [{ domain: 'design', table: 'design_asset_versions', dataColumn: 'data', label: 'Design 素材' }],
  media: [
    { domain: 'media', table: 'emenu_images', dataColumn: 'data', label: '电子菜单图片' },
    { domain: 'media', table: 'studio_assets', dataColumn: 'data', pkType: 'text', shaMode: 'id', label: '工作台素材' },
    { domain: 'media', table: 'technician_photos', dataColumn: 'data', label: '技师照片' },
  ],
};

const MOVERS: Record<BlobOffloadDomain, DomainMover> = {
  training: trainingMover,
  oa: createByteaDomainMover('oa', 'OA 附件', BYTEA_DOMAIN_SPECS.oa),
  erp: createByteaDomainMover('erp', 'ERP 文件', BYTEA_DOMAIN_SPECS.erp),
  govflow: createByteaDomainMover('govflow', 'GovFlow 证据文件', BYTEA_DOMAIN_SPECS.govflow),
  payroll: createByteaDomainMover('payroll', '工资条原件密文', BYTEA_DOMAIN_SPECS.payroll),
  design: createByteaDomainMover('design', 'Design 素材', BYTEA_DOMAIN_SPECS.design),
  media: createByteaDomainMover('media', '媒体图片', BYTEA_DOMAIN_SPECS.media),
};

/** 按安全域回填库内已有内容到库外（开关须为 write；全部搬完后对该域库外对象全量读回核对） */
export async function backfillDomainBlobs(sql: Sql, store: BlobStore, domain: BlobOffloadDomain, opts: BlobMoveOptions): Promise<BlobMoveReport> {
  return MOVERS[domain].backfill(sql, store, opts);
}

/** 按安全域把库外内容搬回库里（开关不能是 write；库内旧副本完好时不需挂卷） */
export async function pullBackDomainBlobs(sql: Sql, store: BlobStore | null, domain: BlobOffloadDomain, opts: BlobMoveOptions): Promise<BlobMoveReport> {
  return MOVERS[domain].pullBack(sql, store, opts);
}

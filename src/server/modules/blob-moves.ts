// 库外附件通用搬运器（QM14 S6 第 1 批，docs/BLOB_OFFLOAD_S3_S7.md 第 7 节第 5 条）：
//   · 按安全域登记搬运规格（training 走 4 MB 分块表；oa / erp / govflow 走单列 bytea 表）；
//   · 回填（blob-backfill --domain <域>）：开关要是 write；事务外读出内容、store.put 写进库外并读回核对（B7），
//     再在事务里锁行、登记对象、改标 external、记审计 blob_backfilled；不删库里旧列（B13，S7 才清）；
//   · 搬回（blob-pull-back --domain <域>）：开关不能是 write；库里旧列还在且摘要对得上的直接改标 db（不需挂卷），
//     不在的从库外整份核对读回后写回旧列（erp_files / gf_files 另有触发器在库内二次核对 sha256），改标 db 并记审计 blob_pulled_back；
//   · 断点续传：游标按主键 / sha256 递增且单行按需读出（常数内存，不一次拉整批大文件）；全程持 blob_gc 共享咨询锁（排在所有业务锁之前）。

import { createHash } from 'node:crypto';
import { TRAINING_CHUNK_BYTES } from '@shared/training';
import type { Db, Sql } from '../db';
import { writeAudit } from '../lib/audit';
import { blobKey, type BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { blobOffloadMode, registerBlobObject, verifyAllBlobObjects, withBlobGcSharedLock, type BlobOffloadDomain, type BlobVerifyReport } from './blobs';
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
          await tx`UPDATE training_blobs SET storage = 'external', object_id = ${objectId} WHERE sha256 = ${c.sha256}`;
          await writeAudit(tx, {
            staffId: opts.staffId,
            action: 'blob_backfilled',
            targetType: 'blob',
            targetId: blobKey('training', c.sha256),
            detail: { domain: 'training', sha256: c.sha256, sizeBytes: c.sizeBytes },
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
        let copied = false;
        try {
          if (!(await dbChunksIntact(conn, c))) {
            if (!store) throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', '附件存储不可用，请联系管理员');
            await copyTrainingIntoDb(conn, store, c);
            copied = true;
            if (!(await dbChunksIntact(conn, c))) throw new AppError(500, 'BLOB_CORRUPT', '搬回库里以后读回核对不对');
          }
        } catch (error) {
          const code = errorCode(error);
          report.failed.push({ sha256: c.sha256, code });
          opts.log?.(`✗ ${c.sha256}：${code}`);
          return;
        }
        const result = await conn.begin(async (tx) => {
          const [row] = await tx<{ storage: string }[]>`SELECT storage FROM training_blobs WHERE sha256 = ${c.sha256} FOR UPDATE`;
          if (row?.storage !== 'external') return 'gone' as const;
          const [n] = await tx<{ chunks: number; bytes: string }[]>`
            SELECT count(*)::int AS chunks, coalesce(sum(octet_length(data)), 0)::text AS bytes FROM training_blob_chunks WHERE sha256 = ${c.sha256}`;
          if (n!.chunks !== c.chunkCount || Number(n!.bytes) !== c.sizeBytes) return 'changed' as const;
          await tx`UPDATE training_blobs SET storage = 'db', object_id = NULL WHERE sha256 = ${c.sha256}`;
          await writeAudit(tx, {
            staffId: opts.staffId,
            action: 'blob_pulled_back',
            targetType: 'blob',
            targetId: blobKey('training', c.sha256),
            detail: { domain: 'training', sha256: c.sha256, sizeBytes: c.sizeBytes, copied },
          });
          return 'moved' as const;
        });
        if (result === 'moved') {
          report.moved++;
          opts.log?.(`✓ ${c.sha256}（${c.sizeBytes} 字节${copied ? '，从库外拷回' : '，库里的块原本就在'}）`);
        } else if (result === 'changed') {
          report.failed.push({ sha256: c.sha256, code: 'CHUNKS_CHANGED' });
        }
      });
    }
    report.remaining = await trainingRemaining(sql, 'external');
    return report;
  },
};

// ───────────────────────── 单列 bytea 通用搬运（S6+）─────────────────────────

interface SingleByteaSpec {
  readonly domain: Exclude<BlobOffloadDomain, 'training'>;
  readonly table: string;
  readonly dataColumn: string;
  readonly label: string;
}

function createSingleByteaMover(spec: SingleByteaSpec): DomainMover {
  const tbl = `public.${ident(spec.table)}`;
  const col = ident(spec.dataColumn);

  async function* scanIds(sql: Sql, from: 'db' | 'external'): AsyncGenerator<{ id: number; sha256: string; sizeBytes: number }> {
    let after = 0;
    for (;;) {
      const rows = await sql.unsafe<{ id: string | number; sha256: string; sizeBytes: string | number }[]>(
        `SELECT id, sha256, size_bytes FROM ${tbl} WHERE storage = $1 AND id > $2 ORDER BY id LIMIT 50`,
        [from, after],
      );
      if (!rows.length) return;
      for (const r of rows) {
        const id = Number(r.id);
        yield { id, sha256: r.sha256.toLowerCase(), sizeBytes: Number(r.sizeBytes) };
        after = id;
      }
    }
  }

  const remainingOf = async (sql: Sql, storage: 'db' | 'external') => {
    const [r] = await sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${tbl} WHERE storage = $1`, [storage]);
    return r?.n ?? 0;
  };

  return {
    domain: spec.domain,
    label: spec.label,
    async backfill(sql, store, opts) {
      requireWriteMode(await blobOffloadMode(sql, spec.domain), spec.domain);
      const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
      const limit = opts.limit ?? Number.POSITIVE_INFINITY;
      for await (const item of scanIds(sql, 'db')) {
        if (report.moved + report.failed.length >= limit) break;
        let stopUnavailable = false;
        await withBlobGcSharedLock(sql, async (conn) => {
          try {
            const [src] = await conn.unsafe<{ storage: string; body: Buffer | null }[]>(`SELECT storage, ${col} AS body FROM ${tbl} WHERE id = $1`, [item.id]);
            if (!src || src.storage !== 'db') return;
            if (!src.body || src.body.length !== item.sizeBytes || sha256Hex(src.body) !== item.sha256) {
              throw new AppError(500, 'BLOB_CORRUPT', `表 ${spec.table}#${item.id} 库内字节与摘要不符`);
            }
            await store.put(spec.domain, item.sha256, src.body, item.sizeBytes);
          } catch (error) {
            const code = errorCode(error);
            if (code === 'BLOB_STORE_UNAVAILABLE') {
              report.unavailable = String((error as AppError).details?.problem ?? code);
              stopUnavailable = true;
              return;
            }
            report.failed.push({ sha256: item.sha256, code });
            opts.log?.(`✗ ${spec.table}#${item.id}（${item.sha256.slice(0, 12)}…）：${code}`);
            return;
          }
          const moved = await conn.begin(async (tx) => {
            const [row] = await tx.unsafe<{ storage: string }[]>(`SELECT storage FROM ${tbl} WHERE id = $1 FOR UPDATE`, [item.id]);
            if (row?.storage !== 'db') return false;
            const objectId = await registerBlobObject(tx, { domain: spec.domain, sha256: item.sha256, sizeBytes: item.sizeBytes });
            await tx.unsafe(`UPDATE ${tbl} SET storage = 'external', object_id = $1 WHERE id = $2`, [objectId, item.id]);
            await writeAudit(tx, {
              staffId: opts.staffId,
              action: 'blob_backfilled',
              targetType: 'blob',
              targetId: blobKey(spec.domain, item.sha256),
              detail: { domain: spec.domain, table: spec.table, rowId: item.id, sha256: item.sha256, sizeBytes: item.sizeBytes },
            });
            return true;
          });
          if (moved) {
            await store.removeQuarantined(blobKey(spec.domain, item.sha256)).catch(() => undefined);
            report.moved++;
            opts.log?.(`✓ ${spec.table}#${item.id}（${item.sizeBytes} 字节）`);
          }
        });
        if (stopUnavailable) break;
      }
      report.remaining = await remainingOf(sql, 'db');
      if (!report.remaining && !report.unavailable) report.verify = await verifyAllBlobObjects(sql, store, { domain: spec.domain });
      return report;
    },
    async pullBack(sql, store, opts) {
      requireNotWriteMode(await blobOffloadMode(sql, spec.domain), spec.domain);
      const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
      const limit = opts.limit ?? Number.POSITIVE_INFINITY;
      for await (const item of scanIds(sql, 'external')) {
        if (report.moved + report.failed.length >= limit) break;
        await withBlobGcSharedLock(sql, async (conn) => {
          let copied = false;
          let restoredBuf: Buffer | null = null;
          try {
            const [src] = await conn.unsafe<{ storage: string; body: Buffer | null; objectKey: string | null }[]>(
              `SELECT r.storage, r.${col} AS body, o.key AS object_key FROM ${tbl} r LEFT JOIN public.blob_objects o ON o.id = r.object_id WHERE r.id = $1`,
              [item.id],
            );
            if (!src || src.storage !== 'external') return;
            const dbIntact = src.body !== null && src.body.length === item.sizeBytes && sha256Hex(src.body) === item.sha256;
            if (!dbIntact) {
              if (!store || !src.objectKey) throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', '附件存储不可用，请联系管理员');
              const parts: Buffer[] = [];
              for await (const c of await store.get(src.objectKey, item.sizeBytes)) parts.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
              const buf = Buffer.concat(parts);
              if (buf.length !== item.sizeBytes || sha256Hex(buf) !== item.sha256) throw new AppError(500, 'BLOB_CORRUPT', '搬回库里前核对摘要不对');
              restoredBuf = buf;
              copied = true;
            }
          } catch (error) {
            const code = errorCode(error);
            report.failed.push({ sha256: item.sha256, code });
            opts.log?.(`✗ ${spec.table}#${item.id}（${item.sha256.slice(0, 12)}…）：${code}`);
            return;
          }
          const result = await conn.begin(async (tx) => {
            const [row] = await tx.unsafe<{ storage: string; bodyLen: string | number | null }[]>(`SELECT storage, octet_length(${col}) AS body_len FROM ${tbl} WHERE id = $1 FOR UPDATE`, [item.id]);
            if (row?.storage !== 'external') return 'gone' as const;
            if (copied) {
              await tx.unsafe(`UPDATE ${tbl} SET storage = 'db', object_id = NULL, ${col} = $1 WHERE id = $2`, [restoredBuf!, item.id]);
            } else {
              if (row.bodyLen == null || Number(row.bodyLen) !== item.sizeBytes) return 'changed' as const;
              await tx.unsafe(`UPDATE ${tbl} SET storage = 'db', object_id = NULL WHERE id = $1`, [item.id]);
            }
            await writeAudit(tx, {
              staffId: opts.staffId,
              action: 'blob_pulled_back',
              targetType: 'blob',
              targetId: blobKey(spec.domain, item.sha256),
              detail: { domain: spec.domain, table: spec.table, rowId: item.id, sha256: item.sha256, sizeBytes: item.sizeBytes, copied },
            });
            return 'moved' as const;
          });
          if (result === 'moved') {
            report.moved++;
            opts.log?.(`✓ ${spec.table}#${item.id}（${item.sizeBytes} 字节${copied ? '，从库外拷回' : '，库里旧副本原本就在'}）`);
          } else if (result === 'changed') {
            report.failed.push({ sha256: item.sha256, code: 'BLOB_CORRUPT' });
          }
        });
      }
      report.remaining = await remainingOf(sql, 'external');
      return report;
    },
  };
}

const MOVERS: Record<BlobOffloadDomain, DomainMover> = {
  training: trainingMover,
  oa: createSingleByteaMover({ domain: 'oa', table: 'oa_attachments', dataColumn: 'data', label: 'OA 附件' }),
  erp: createSingleByteaMover({ domain: 'erp', table: 'erp_files', dataColumn: 'data', label: 'ERP 文件' }),
  govflow: createSingleByteaMover({ domain: 'govflow', table: 'gf_files', dataColumn: 'content', label: 'GovFlow 证据文件' }),
};

/** 按安全域回填库内已有内容到库外（开关须为 write；全部搬完后对该域库外对象全量读回核对） */
export async function backfillDomainBlobs(sql: Sql, store: BlobStore, domain: BlobOffloadDomain, opts: BlobMoveOptions): Promise<BlobMoveReport> {
  return MOVERS[domain].backfill(sql, store, opts);
}

/** 按安全域把库外内容搬回库里（开关不能是 write；库内旧副本完好时不需挂卷） */
export async function pullBackDomainBlobs(sql: Sql, store: BlobStore | null, domain: BlobOffloadDomain, opts: BlobMoveOptions): Promise<BlobMoveReport> {
  return MOVERS[domain].pullBack(sql, store, opts);
}

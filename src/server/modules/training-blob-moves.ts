// 培训内容在库里、库外之间搬（QM14 S2，docs/BLOB_OFFLOAD.md 第 4.6 节）：
//   · 回填（运维命令 blob-backfill --domain training，第 7.2 节第 4 步）：还在库里的一份一份写到库外。开关要是 write。
//   · 搬回库里（运维命令 blob-pull-back --domain training，第 4.3 节）：切回 S1 以前的旧程序以前，把库外的搬回库里。开关不能是 write。
// 一份一个来回：事务外读写对象、核对摘要（B7，事务里不等外部调用），再在事务里锁那一行内容（training_blobs FOR UPDATE）、改标、记审计。
// 断点续传靠行本身：中途停了（杀进程、卷用不了），已改标的不再碰，再跑从剩下的接着来。
// 回填不删库里的块（双读期间旧列不清，B13，S7 才清）；搬回不删库外的对象（GC 收，第 6.3 节）。

import { TRAINING_CHUNK_BYTES } from '@shared/training';
import type { Db, Sql } from '../db';
import { writeAudit } from '../lib/audit';
import { blobKey, type BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { blobOffloadMode, registerBlobObject, verifyAllBlobObjects, withBlobGcSharedLock, type BlobVerifyReport } from './blobs';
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

interface ContentRow {
  sha256: string;
  sizeBytes: number;
  chunkCount: number;
}

const errorCode = (error: unknown) => (error instanceof AppError ? error.code : error instanceof Error ? error.message : String(error));

/** 按摘要顺序一批一批取还在 from 那边的内容（游标往前走，这一次没搬成的不会反复取） */
async function* contentRows(sql: Sql, from: 'db' | 'external'): AsyncGenerator<ContentRow> {
  let after = '';
  for (;;) {
    const rows = await sql<{ sha256: string; sizeBytes: string | number; chunkCount: number }[]>`
      SELECT sha256, size_bytes, chunk_count FROM training_blobs WHERE storage = ${from} AND sha256 > ${after} ORDER BY sha256 LIMIT 50`;
    if (!rows.length) return;
    for (const r of rows) yield { sha256: r.sha256, sizeBytes: Number(r.sizeBytes), chunkCount: Number(r.chunkCount) };
    after = rows[rows.length - 1]!.sha256;
  }
}

const remainingOf = async (sql: Sql, storage: 'db' | 'external') => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blobs WHERE storage = ${storage}`)[0]!.n;

/**
 * 回填：库里的一份按块读出、写进库外（put 核对输入摘要、读回核对），再在事务里锁内容行、登记对象、改标 external、记审计 blob_backfilled。
 * 卷用不了就停下（后面的都写不进去）；单份没搬成（库里的块对不上摘要等）记下来接着搬别的。全部搬完再把培训的库外对象全量核对一遍
 */
export async function backfillTrainingBlobs(sql: Sql, store: BlobStore, opts: { staffId: number; limit?: number; log?: (line: string) => void }): Promise<BlobMoveReport> {
  if ((await blobOffloadMode(sql)) !== 'write') throw new AppError(409, 'BLOB_MODE_NOT_WRITE', '回填要开关是 write（新写已经放库外）以后才做：先用 blob-mode 换成 write');
  const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  for await (const c of contentRows(sql, 'db')) {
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
        // 事务已提交：若对象原本在隔离区，清理硬链接留下的隔离区副本
        await store.removeQuarantined(blobKey('training', c.sha256)).catch(() => undefined);
        report.moved++;
        opts.log?.(`✓ ${c.sha256}（${c.sizeBytes} 字节）`);
      }
    });
    if (stopUnavailable) break;
  }
  report.remaining = await remainingOf(sql, 'db');
  if (!report.remaining && !report.unavailable) report.verify = await verifyAllBlobObjects(sql, store, { domain: 'training' });
  return report;
}

/** 库外对象按 4 MB 一块切开（库里的块与上传时一样大，读一段按块号算位置） */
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

/** 从库外读整份（读之前核对长度与摘要）、一块一块写进库里（同一块重写：上次搬到一半的接着覆盖） */
async function copyIntoDb(db: Db, store: BlobStore, c: ContentRow): Promise<void> {
  let seq = 0;
  for await (const chunk of fixedChunks(await store.get(blobKey('training', c.sha256), c.sizeBytes))) {
    if (seq >= c.chunkCount || chunk.length !== chunkBytes(c.sizeBytes, c.chunkCount, seq)) throw new AppError(500, 'BLOB_CORRUPT', '附件内容校验不对，请联系管理员');
    await db`
      INSERT INTO training_blob_chunks (sha256, seq, data) VALUES (${c.sha256}, ${seq}, ${chunk})
      ON CONFLICT (sha256, seq) DO UPDATE SET data = EXCLUDED.data`;
    seq++;
  }
}

/**
 * 搬回库里：库里的块已经在、核对得上（回填过的）就不用再拷；不在、不对就从库外读（整份核对摘要）、按 4 MB 一块写进库里，
 * 写完从库里读回核对长度与摘要，对上了才在事务里锁内容行、改标 db、记审计 blob_pulled_back。
 * 没配专用卷也能跑（回填过的照样搬回）；单份没搬成记下来接着搬别的
 */
export async function pullBackTrainingBlobs(sql: Sql, store: BlobStore | null, opts: { staffId: number; limit?: number; log?: (line: string) => void }): Promise<BlobMoveReport> {
  if ((await blobOffloadMode(sql)) === 'write') throw new AppError(409, 'BLOB_MODE_IS_WRITE', '开关还是 write（新写还在往库外放）：先用 blob-mode 换成 off 或 read 再搬回');
  const report: BlobMoveReport = { moved: 0, failed: [], remaining: 0, unavailable: null, verify: null };
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  for await (const c of contentRows(sql, 'external')) {
    if (report.moved + report.failed.length >= limit) break;
    await withBlobGcSharedLock(sql, async (conn) => {
      let copied = false;
      try {
        if (!(await dbChunksIntact(conn, c))) {
          if (!store) throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', '附件存储不可用，请联系管理员');
          await copyIntoDb(conn, store, c);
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
        // 核对过摘要以后块不会再变（只有这里写外部内容的块）；改标前再数一遍块数与总长，便宜的兜底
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
  report.remaining = await remainingOf(sql, 'external');
  return report;
}

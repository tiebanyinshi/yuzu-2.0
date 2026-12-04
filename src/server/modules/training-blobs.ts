// 培训文件内容的读（QM14 S1 从 training.ts 搬出来，docs/BLOB_OFFLOAD.md 第 4.3 节「兼容读」）：
// 按 training_blobs.storage 读——db 照旧按块读 training_blob_chunks；external 从库外对象存储读（开关关着也照这一列读，
// 所以先上 S1 的版本、回退到 S1 以后的任何一版，都读得了库外的新写）。
//   · 整份读（不带 Range、表格预览）：先核对长度与摘要，对上了才往外给；丢了、不对 → 记审计、回明确的错误，不给半截内容；
//   · 读一段（Range/206）：不核对整体摘要（后台核对另外跑），对象丢了、比登记的短照样报错。
//   · 没配 YUZU_BLOB_DIR 却有 external 的行：回「附件存储不可用」，库里的其他文件照旧能读。

import { Readable } from 'node:stream';
import { TRAINING_CHUNK_BYTES } from '@shared/training';
import type { Db } from '../db';
import { blobStoreOf, blobUnavailable, type BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { auditBlobReadFailure } from './blobs';

/** 按块读出库里的 [start, end]（每块只取需要的那一段） */
function streamDbBlob(db: Db, sha256: string, start: number, end: number): Readable {
  const first = Math.floor(start / TRAINING_CHUNK_BYTES);
  const last = Math.floor(end / TRAINING_CHUNK_BYTES);
  async function* chunks() {
    for (let seq = first; seq <= last; seq++) {
      const base = seq * TRAINING_CHUNK_BYTES;
      const from = Math.max(start, base) - base;
      const to = Math.min(end, base + TRAINING_CHUNK_BYTES - 1) - base;
      const [c] = await db<{ part: Buffer }[]>`
        SELECT substring(data FROM ${from + 1} FOR ${to - from + 1}) AS part FROM training_blob_chunks WHERE sha256 = ${sha256} AND seq = ${seq}`;
      if (!c) throw new Error(`培训文件内容缺块 ${sha256}#${seq}`);
      yield c.part;
    }
  }
  return Readable.from(chunks());
}

interface Source {
  storage: 'db' | 'external';
  key: string | null;
  sizeBytes: number;
}

async function sourceOf(db: Db, sha256: string): Promise<Source> {
  const [s] = await db<{ storage: 'db' | 'external'; key: string | null; sizeBytes: string | number }[]>`
    SELECT b.storage, o.key, coalesce(o.size_bytes, b.size_bytes) AS size_bytes
    FROM training_blobs b LEFT JOIN blob_objects o ON o.id = b.object_id WHERE b.sha256 = ${sha256}`;
  // 没有这一行（不该出现：版本行引用着它）照旧按库里的块读，缺块时照旧报错
  return s ? { storage: s.storage, key: s.key, sizeBytes: Number(s.sizeBytes) } : { storage: 'db', key: null, sizeBytes: 0 };
}

function externalStore(config: object, source: Source): { store: BlobStore; key: string } {
  const store = blobStoreOf(config);
  if (!store || !source.key) throw blobUnavailable('not_configured');
  return { store, key: source.key };
}

/** 读库外：丢了、不对的记审计再抛（读的人拿到明确的错误） */
async function guarded<T>(db: Db, key: string, staffId: number | null, via: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof AppError && (error.code === 'BLOB_MISSING' || error.code === 'BLOB_CORRUPT')) {
      await auditBlobReadFailure(db, { key, code: error.code, staffId, via }).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * 文件内容往外送（/api/training/files/:id/content）：whole 为真（不带 Range）时库外的先整份核对再给。
 * 出错在返回之前抛（路由还没设响应头，错误照常回 JSON）
 */
export async function trainingBlobStream(db: Db, config: object, read: { sha256: string; start: number; end: number; whole: boolean; staffId: number }): Promise<Readable> {
  const source = await sourceOf(db, read.sha256);
  if (source.storage === 'db') return streamDbBlob(db, read.sha256, read.start, read.end);
  const { store, key } = externalStore(config, source);
  return guarded(db, key, read.staffId, 'training.content', () => (read.whole ? store.get(key, source.sizeBytes) : store.getRange(key, read.start, read.end)));
}

/** 整份读进内存（表格预览，文件不超过 20 MB 才调）：库外的先核对长度与摘要 */
export async function trainingBlobBuffer(db: Db, config: object, sha256: string, staffId: number | null): Promise<Buffer> {
  const source = await sourceOf(db, sha256);
  if (source.storage === 'db') {
    const parts = await db<{ data: Buffer }[]>`SELECT data FROM training_blob_chunks WHERE sha256 = ${sha256} ORDER BY seq`;
    return Buffer.concat(parts.map((p) => p.data));
  }
  const { store, key } = externalStore(config, source);
  return guarded(db, key, staffId, 'training.sheet', async () => {
    const parts: Buffer[] = [];
    for await (const c of await store.get(key, source.sizeBytes)) parts.push(c as Buffer);
    return Buffer.concat(parts);
  });
}

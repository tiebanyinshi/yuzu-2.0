// 附件存到库外 S1（迁移 794、795，docs/BLOB_OFFLOAD.md 第 7.2 节第 1–2 步）：S1 以前的库升级到 S1、开关 off——读出来的每个培训文件摘要与升级前一样；
// 回滚脚本在有数据的库上撤得干净、再升级照旧；有放在库外的培训内容时 794 的回滚拒绝执行。
// 「S1 以前的库」：用现在的接口传合成文件（S1 没改上传的写法，写进库里的与旧程序一样），再执行 795、794 的回滚回到 S1 以前的结构。
// 正式库上 800–827 已经跑过、794/795 后补，回滚以后正是这个样子（schema_migrations 里只缺这两个）。

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newTrainingUploadKey, TRAINING_CHUNK_BYTES } from '../src/shared/training';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { api, setup, TEST_DB, type TestContext } from './helpers';

const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
let ctx: TestContext;
/** 回滚脚本自带 BEGIN … COMMIT：postgres.js 只在单连接时放行（同 tests/db-review-rollback.test.ts） */
let single: Sql;
beforeAll(async () => {
  ctx = await setup();
  single = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => {
  await single.end({ timeout: 5 });
  await ctx.close();
});

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function synthetic(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
}
async function upload(bytes: Buffer, fileName: string): Promise<number> {
  const folders = (await api(ctx.app, ctx.owner, 'GET', '/api/training/folders')).body as { folders: { id: number; kind: string }[] };
  const pub = folders.folders.find((f) => f.kind === 'public')!;
  const start = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', { clientKey: newTrainingUploadKey(), fileName, mime: 'application/pdf', sizeBytes: bytes.length });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  for (let seq = 0; seq < start.body.chunkCount; seq++) {
    const part = bytes.subarray(seq * TRAINING_CHUNK_BYTES, (seq + 1) * TRAINING_CHUNK_BYTES);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${start.body.uploadId}/chunks/${seq}`, { data: part.toString('base64') })).status).toBe(200);
  }
  const done = await api(ctx.app, ctx.owner, 'POST', `/api/admin/training/uploads/${start.body.uploadId}/complete`, { folderId: pub.id, fileId: null, title: '' });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done.body.fileId as number;
}
const readDigest = async (fileId: number) => {
  const r = await ctx.app.inject({ method: 'GET', url: `/api/training/files/${fileId}/content`, headers: { cookie: ctx.owner } });
  expect(r.statusCode).toBe(200);
  return sha(r.rawPayload);
};
const rollBack = async () => {
  for (const f of ['799_blob_offload_purge_guards', '798_blob_offload_batch2', '797_blob_offload_batch1', '796_blob_gc_quarantine', '795_blob_offload_validate', '794_blob_offload'])
    await single.unsafe(await readFile(new URL(`${f}.down.sql`, ROLLBACK), 'utf8'));
};
const hasStorage = async () => (await ctx.sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'training_blobs' AND column_name = 'storage'`).length > 0;

describe('S1 以前的库升级到 S1（迁移 794、795）', () => {
  // 1 KB、刚好一块、一块多一个字节、两块多（第 7.1 节的分块边界，体积缩小）
  const files = [synthetic(1024, 1), synthetic(TRAINING_CHUNK_BYTES, 2), synthetic(TRAINING_CHUNK_BYTES + 1, 3), synthetic(TRAINING_CHUNK_BYTES * 2 + 777, 4)];
  const ids: number[] = [];
  const digests: string[] = [];

  it('传合成文件、回到 S1 以前（795、794 的回滚）：结构没有 S1 的表与列，文件照旧在库里', async () => {
    for (const [i, f] of files.entries()) {
      ids.push(await upload(f, `合成样例 ${i + 1}.pdf`));
      digests.push(sha(f));
    }
    await rollBack();
    expect(await hasStorage()).toBe(false);
    const [t] = await ctx.sql<{ o: string | null; m: string | null }[]>`SELECT to_regclass('blob_objects')::text AS o, to_regclass('blob_manifests')::text AS m`;
    expect(t).toEqual({ o: null, m: null });
    const left = await ctx.sql`SELECT version FROM schema_migrations WHERE version IN ('794_blob_offload.sql', '795_blob_offload_validate.sql')`;
    expect(left).toEqual([]);
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blobs`;
    expect(n!.n).toBe(files.length);
  });

  it('升级到 S1（只补跑 794、795）、开关 off：每个文件读出来的摘要与升级前一样，全部标 db；再跑一遍迁移什么也不做', async () => {
    const applied = await migrate(ctx.sql);
    expect(applied).toEqual([
      '794_blob_offload.sql',
      '795_blob_offload_validate.sql',
      '796_blob_gc_quarantine.sql',
      '797_blob_offload_batch1.sql',
      '798_blob_offload_batch2.sql',
      '799_blob_offload_purge_guards.sql',
    ]);
    const rows = await ctx.sql<{ storage: string; n: number }[]>`SELECT storage, count(*)::int AS n FROM training_blobs GROUP BY storage`;
    expect(rows).toEqual([{ storage: 'db', n: files.length }]);
    for (const [i, id] of ids.entries()) expect(await readDigest(id)).toBe(digests[i]);
    // Range 跨块照旧
    const r = await ctx.app.inject({
      method: 'GET',
      url: `/api/training/files/${ids[3]}/content`,
      headers: { cookie: ctx.owner, range: `bytes=${TRAINING_CHUNK_BYTES - 3}-${TRAINING_CHUNK_BYTES + 2}` },
    });
    expect(r.statusCode).toBe(206);
    expect(sha(r.rawPayload)).toBe(sha(files[3]!.subarray(TRAINING_CHUNK_BYTES - 3, TRAINING_CHUNK_BYTES + 3)));
    expect(await migrate(ctx.sql)).toEqual([]);
  });

  it('有放在库外的培训内容时，794 的回滚拒绝执行、什么也不改', async () => {
    const h = digests[0]!;
    await ctx.sql.begin(async (tx) => {
      const [o] = await tx<{ id: number }[]>`
        INSERT INTO blob_objects (domain, key, sha256, size_bytes) VALUES ('training', ${`training/${h.slice(0, 2)}/${h}`}, ${h}, 1024) RETURNING id`;
      await tx`UPDATE training_blobs SET storage = 'external', object_id = ${o!.id} WHERE sha256 = ${h}`;
    });
    await expect(single.unsafe(await readFile(new URL('794_blob_offload.down.sql', ROLLBACK), 'utf8'))).rejects.toThrow('还有放在库外的培训内容');
    // 回滚脚本在事务里：失败了连接上的事务要收掉（同一条连接后面还要用）
    await single`ROLLBACK`.catch(() => undefined);
    expect(await hasStorage()).toBe(true);
    await ctx.sql`UPDATE training_blobs SET storage = 'db', object_id = NULL WHERE sha256 = ${h}`;
    await ctx.sql`DELETE FROM blob_objects WHERE sha256 = ${h}`;
  });
});

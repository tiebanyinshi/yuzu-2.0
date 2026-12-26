// 附件存到库外（QM14 S1，docs/BLOB_OFFLOAD.md 第 4.3、4.4 节）的库里那一半：迁移 794/795、开关 blob_offload（默认关）、对象登记、
// 培训文件的兼容读（storage = external 的行从库外读，开关关着也读）、读到坏字节与对象丢了、后台核对、健康检查、启动报错。
// 全部合成数据；库外用 sim 后端写在临时目录里。「把一份培训文件搬到库外」在用例里直接改行（S2 的写库外、回填见 tests/blob-offload-write.test.ts）。

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import { newTrainingUploadKey, TRAINING_CHUNK_BYTES } from '../src/shared/training';
import { buildApp } from '../src/server/app';
import { buildXlsx } from '../src/server/lib/xlsx';
import { blobStoreOf, FsBlobStore, setBlobStoreForTest } from '../src/server/lib/blob-store';
import { blobOffloadMode, registerBlobObject, runBlobVerify, setBlobOffloadMode, verifyBlobObjects } from '../src/server/modules/blobs';
import { api, setup, type TestContext } from './helpers';
import { sha256Hex as sha } from './blob-kit';

let ctx: TestContext;
let dir: string;
let store: FsBlobStore;
beforeAll(async () => {
  ctx = await setup();
  dir = await mkdtemp(join(tmpdir(), 'yuzu-blob-offload-'));
  store = new FsBlobStore({ kind: 'sim', dir });
});
afterAll(async () => {
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

function synthetic(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
}
const PDF = (n: number, seed: number) => {
  const b = synthetic(n, seed);
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
};

/** 整套上传（照 tests/training.test.ts）：开始 → 分块 → 完成，返回文件编号 */
async function upload(bytes: Buffer, fileName: string, mime: string): Promise<number> {
  const folders = (await api(ctx.app, ctx.owner, 'GET', '/api/training/folders')).body as { folders: { id: number; kind: string }[] };
  const pub = folders.folders.find((f) => f.kind === 'public')!;
  const start = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', { clientKey: newTrainingUploadKey(), fileName, mime, sizeBytes: bytes.length });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  for (let seq = 0; seq < start.body.chunkCount; seq++) {
    const part = bytes.subarray(seq * TRAINING_CHUNK_BYTES, (seq + 1) * TRAINING_CHUNK_BYTES);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${start.body.uploadId}/chunks/${seq}`, { data: part.toString('base64') })).status).toBe(200);
  }
  const done = await api(ctx.app, ctx.owner, 'POST', `/api/admin/training/uploads/${start.body.uploadId}/complete`, { folderId: pub.id, fileId: null, title: '' });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done.body.fileId as number;
}

// 大块内容比摘要（vitest 逐字节比 6 MB 要半分钟）
/** 照 S2 会做的样子把一份内容搬到库外：写对象、登记、行标 external，再删掉库里的块（证明读的是库外） */
async function moveOut(bytes: Buffer): Promise<string> {
  const h = sha(bytes);
  const { key } = await store.put('training', h, bytes, bytes.length);
  await ctx.sql.begin(async (tx) => {
    const objectId = await registerBlobObject(tx, { domain: 'training', sha256: h, sizeBytes: bytes.length });
    await tx`UPDATE training_blobs SET storage = 'external', object_id = ${objectId} WHERE sha256 = ${h}`;
    await tx`DELETE FROM training_blob_chunks WHERE sha256 = ${h}`;
  });
  return key;
}
const content = (fileId: number, range?: string) => ctx.app.inject({ method: 'GET', url: `/api/training/files/${fileId}/content`, headers: { cookie: ctx.clerk, ...(range ? { range } : {}) } });
const failures = async () =>
  (await ctx.sql<{ targetId: string; detail: { code: string; via: string } }[]>`SELECT target_id, detail FROM audit_logs WHERE action = 'blob_read_failed' ORDER BY id`).map((r) => ({
    key: r.targetId,
    ...r.detail,
  }));

test('迁移 794 / 795', async ({ step }) => {
  await step('training_blobs 新加 storage（默认 db）与 object_id；约束都核对过；external 必须有 object_id', async () => {
    const [col] = await ctx.sql<{ d: string }[]>`
      SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'training_blobs' AND column_name = 'storage'`;
    expect(col!.d).toContain("'db'");
    const notValid = await ctx.sql`
      SELECT conname FROM pg_constraint WHERE conrelid IN ('training_blobs'::regclass, 'blob_objects'::regclass, 'blob_manifests'::regclass) AND NOT convalidated`;
    expect(notValid).toEqual([]);
    const h = sha(Buffer.from('migrate-check'));
    await ctx.sql`INSERT INTO training_blobs (sha256, size_bytes, chunk_count) VALUES (${h}, 13, 1)`;
    await expect(ctx.sql`UPDATE training_blobs SET storage = 'external' WHERE sha256 = ${h}`).rejects.toThrow(/training_blobs_storage_check/);
    await expect(ctx.sql`UPDATE training_blobs SET storage = 'oss' WHERE sha256 = ${h}`).rejects.toThrow(/training_blobs_storage_check/);
    await ctx.sql`DELETE FROM training_blobs WHERE sha256 = ${h}`;
  });
  await step('blob_objects：key 必须是 <安全域>/<前两位>/<摘要>；同一安全域同一份内容只登记一行（并发登记也是一行）', async () => {
    const h = sha(Buffer.from('register'));
    await expect(ctx.sql`INSERT INTO blob_objects (domain, key, sha256, size_bytes) VALUES ('oa', ${'oa/xx/' + h}, ${h}, 8)`).rejects.toThrow(/blob_objects_check/);
    const register = (digest: string, sizeBytes = 8) => ctx.sql.begin((tx) => registerBlobObject(tx, { domain: 'oa', sha256: digest, sizeBytes }));
    // 覆盖同一域的多次首写竞争。先等到所有事务结束，出错也不留下残行干扰后面的后台核对。
    const keys = [h, ...Array.from({ length: 8 }, (_, i) => sha(Buffer.from(`sample-${i}`)))];
    try {
      for (const digest of keys) {
        const writes = await Promise.allSettled(Array.from({ length: digest === h ? 3 : 8 }, () => register(digest)));
        const ids = writes.map((r) => {
          if (r.status === 'rejected') throw r.reason;
          return r.value;
        });
        expect(new Set(ids).size).toBe(1);
        const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM blob_objects WHERE sha256 = ${digest}`;
        expect(n!.n).toBe(1);
        if (digest !== h) continue;
        // 域与域之间不去重：另一个安全域是另一行
        const other = await ctx.sql.begin((tx) => registerBlobObject(tx, { domain: 'erp', sha256: h, sizeBytes: 8 }));
        expect(other).not.toBe(ids[0]);
        await ctx.sql`UPDATE blob_objects SET status = 'missing' WHERE id = ${ids[0]!}`;
        const status = async () => (await ctx.sql`SELECT status FROM blob_objects WHERE id = ${ids[0]!}`)[0]!.status;
        await expect(register(h, 9)).rejects.toMatchObject({ code: 'BLOB_CORRUPT' });
        expect(await status()).toBe('missing');
        expect(await register(h)).toBe(ids[0]);
        expect(await status()).toBe('stored');
      }
    } finally {
      await ctx.sql`DELETE FROM blob_objects WHERE sha256 IN ${ctx.sql(keys)} AND domain IN ('oa', 'erp')`;
    }
  });
  await step('blob_manifests：清单写下以后对象列表与摘要不能改', async () => {
    const d = sha(Buffer.from('[]'));
    await ctx.sql`INSERT INTO blob_manifests (backup, object_count, total_bytes, objects, digest) VALUES ('t.dump', 0, 0, '[]'::jsonb, ${d})`;
    await expect(ctx.sql`UPDATE blob_manifests SET objects = '[{"key":"x"}]'::jsonb WHERE backup = 't.dump'`).rejects.toThrow('备份的对象清单写下以后不能改');
    await ctx.sql`UPDATE blob_manifests SET verified = true WHERE backup = 't.dump'`;
    await ctx.sql`DELETE FROM blob_manifests WHERE backup = 't.dump'`;
  });
});

test('开关 blob_offload', async ({ step }) => {
  await step('默认 off；没配专用卷只能是 off（read、write 都拒绝，write 在 S2 开放）；卷能用时换成 read 记审计', async () => {
    expect(await blobOffloadMode(ctx.sql)).toBe('off');
    setBlobStoreForTest(ctx.config, null);
    await expect(setBlobOffloadMode(ctx.sql, null, 'read', ctx.ownerId)).rejects.toMatchObject({ code: 'BLOB_STORE_NOT_CONFIGURED' });
    await expect(setBlobOffloadMode(ctx.sql, null, 'write', ctx.ownerId)).rejects.toMatchObject({ code: 'BLOB_STORE_NOT_CONFIGURED' });
    store.faults.unavailable = true;
    await expect(setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId)).rejects.toMatchObject({ code: 'BLOB_STORE_UNAVAILABLE' });
    store.faults.unavailable = false;
    expect(await setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId)).toEqual({ before: 'off', after: 'read' });
    expect(await blobOffloadMode(ctx.sql)).toBe('read');
    const [a] = await ctx.sql<{ detail: unknown }[]>`SELECT detail FROM audit_logs WHERE action = 'settings_updated' ORDER BY id DESC LIMIT 1`;
    expect(a!.detail).toEqual({ key: 'blob_offload', before: { mode: 'off' }, after: { mode: 'read' } });
    expect(await setBlobOffloadMode(ctx.sql, null, 'off', ctx.ownerId)).toEqual({ before: 'read', after: 'off' });
  });
  await step('后台核对只在 read / write 时跑；off 时什么也不做', async () => {
    setBlobStoreForTest(ctx.config, store);
    expect(await runBlobVerify({ sql: ctx.sql, config: ctx.config })).toBeNull();
    await setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId);
    expect(await runBlobVerify({ sql: ctx.sql, config: ctx.config })).toMatchObject({ problems: [], unavailable: null });
    await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId);
  });
});

describe('培训文件的兼容读（开关 off 时也读库外）', () => {
  // 两块多一点：Range 跨块、整份读都走一遍
  const pdf = PDF(TRAINING_CHUNK_BYTES * 2 + 4321, 31);
  const xlsx = buildXlsx({
    name: '应知应会',
    columns: [{ header: '题目' }, { header: '答案' }],
    rows: [
      ['合成题 1', '甲'],
      ['合成题 2', '乙'],
    ],
  });
  let pdfId: number;
  let xlsxId: number;
  let pdfKey: string;

  beforeAll(async () => {
    setBlobStoreForTest(ctx.config, store);
    pdfId = await upload(pdf, '合成样例.pdf', 'application/pdf');
    xlsxId = await upload(xlsx, '合成表格.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  test('旧内容与库外内容的读取和损坏核对', async ({ step }) => {
    await step('搬到库外以前读库里；搬到库外以后整份、Range、表格预览照旧，响应头不变', async () => {
      const before = await content(pdfId);
      const beforeRange = await content(pdfId, `bytes=${TRAINING_CHUNK_BYTES - 5}-${TRAINING_CHUNK_BYTES + 4}`);
      expect(sha(before.rawPayload)).toBe(sha(pdf));
      pdfKey = await moveOut(pdf);
      await moveOut(xlsx);
      expect(await blobOffloadMode(ctx.sql)).toBe('off');
      const after = await content(pdfId);
      expect(after.statusCode).toBe(200);
      expect(sha(after.rawPayload)).toBe(sha(pdf));
      for (const h of ['content-type', 'content-disposition', 'content-length', 'accept-ranges', 'cache-control', 'x-content-type-options']) {
        expect(after.headers[h], h).toBe(before.headers[h]);
      }
      const range = await content(pdfId, `bytes=${TRAINING_CHUNK_BYTES - 5}-${TRAINING_CHUNK_BYTES + 4}`);
      expect(range.statusCode).toBe(206);
      expect(range.headers['content-range']).toBe(beforeRange.headers['content-range']);
      expect(range.rawPayload).toEqual(pdf.subarray(TRAINING_CHUNK_BYTES - 5, TRAINING_CHUNK_BYTES + 5));
      const sheet = await api(ctx.app, ctx.clerk, 'GET', `/api/training/files/${xlsxId}/sheet`);
      expect(sheet.status, JSON.stringify(sheet.body)).toBe(200);
      expect(JSON.stringify(sheet.body)).toContain('合成题 2');
    });
    await step('没配专用卷（或卷用不了）：库外的那份回「附件存储不可用」（JSON，不是半截文件）；库里的照旧能读', async () => {
      const inDb = await upload(PDF(2000, 41), '库里的.pdf', 'application/pdf');
      setBlobStoreForTest(ctx.config, null);
      try {
        const r = await content(pdfId);
        expect(r.statusCode).toBe(503);
        expect(r.headers['content-type']).toMatch(/json/);
        expect(r.json().error).toMatchObject({ code: 'BLOB_STORE_UNAVAILABLE', message: '附件存储不可用，请联系管理员' });
        expect((await content(inDb)).statusCode).toBe(200);
      } finally {
        setBlobStoreForTest(ctx.config, store);
      }
    });
    await step('读到坏字节：整份读回 BLOB_CORRUPT（不给半截内容）并记审计；后台核对列出来、改状态，同一个坏对象只记一次', async () => {
      const path = store.pathOf(pdfKey);
      const bad = Buffer.from(pdf);
      bad[TRAINING_CHUNK_BYTES + 100] = bad[TRAINING_CHUNK_BYTES + 100]! ^ 0xff;
      await writeFile(path, bad);
      const r = await content(pdfId);
      expect(r.statusCode).toBe(500);
      expect(r.headers['content-type']).toMatch(/json/);
      expect(r.json().error.code).toBe('BLOB_CORRUPT');
      expect(await failures()).toEqual([{ key: pdfKey, code: 'BLOB_CORRUPT', via: 'training.content' }]);
      const v1 = await verifyBlobObjects(ctx.sql, store);
      expect(v1.problems).toEqual([{ key: pdfKey, domain: 'training', status: 'corrupt' }]);
      const v2 = await verifyBlobObjects(ctx.sql, store);
      expect(v2.problems).toEqual([{ key: pdfKey, domain: 'training', status: 'corrupt' }]);
      expect((await failures()).filter((f) => f.via === 'verify')).toHaveLength(1);
      const [o] = await ctx.sql<{ status: string }[]>`SELECT status FROM blob_objects WHERE key = ${pdfKey}`;
      expect(o!.status).toBe('corrupt');
      // 修好（重新放回正确的内容）以后核对改回 stored
      await writeFile(path, pdf);
      expect((await verifyBlobObjects(ctx.sql, store)).problems).toEqual([]);
      const [fixed] = await ctx.sql<{ status: string }[]>`SELECT status FROM blob_objects WHERE key = ${pdfKey}`;
      expect(fixed!.status).toBe('stored');
    });
    await step('对象丢了：整份、Range 都回 BLOB_MISSING 并记审计；后台核对列出来', async () => {
      await store.remove(pdfKey);
      const whole = await content(pdfId);
      expect([whole.statusCode, whole.json().error.code]).toEqual([500, 'BLOB_MISSING']);
      const part = await content(pdfId, 'bytes=0-9');
      expect([part.statusCode, part.json().error.code]).toEqual([500, 'BLOB_MISSING']);
      expect((await failures()).filter((f) => f.code === 'BLOB_MISSING' && f.via === 'training.content')).toHaveLength(2);
      expect((await verifyBlobObjects(ctx.sql, store)).problems).toEqual([{ key: pdfKey, domain: 'training', status: 'missing' }]);
      await store.put('training', sha(pdf), pdf, pdf.length);
      expect(sha((await content(pdfId)).rawPayload)).toBe(sha(pdf));
      expect((await verifyBlobObjects(ctx.sql, store)).problems).toEqual([]);
    });
    await step('后台核对时卷用不了：停在半路、报出来，不把对象误记成丢了', async () => {
      const broken = Object.assign(new FsBlobStore({ kind: 'sim', dir }), { get: () => Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' })) });
      const r = await verifyBlobObjects(ctx.sql, broken);
      expect(r.unavailable).toBe('EIO');
      expect(r.checked).toBe(0);
      const [o] = await ctx.sql<{ status: string }[]>`SELECT status FROM blob_objects WHERE key = ${pdfKey}`;
      expect(o!.status).toBe('stored');
    });
  });
});

test('健康检查与启动', async ({ step }) => {
  await step('/api/health：没配为 null；配了报卷能不能写（只报代号）；卷不对 HTTP 照旧 200', async () => {
    setBlobStoreForTest(ctx.config, null);
    expect((await api(ctx.app, null, 'GET', '/api/health')).body.blobStore).toBeNull();
    setBlobStoreForTest(ctx.config, store);
    expect((await api(ctx.app, null, 'GET', '/api/health')).body.blobStore).toEqual({ ok: true, problem: null });
    store.faults.unavailable = true;
    const bad = await api(ctx.app, null, 'GET', '/api/health');
    expect(bad.status).toBe(200);
    expect(bad.body).toMatchObject({ ok: true, blobStore: { ok: false, problem: 'simulated' } });
    store.faults.unavailable = false;
    const runtime = await api(ctx.app, ctx.owner, 'GET', '/api/admin/runtime');
    expect(runtime.body.blobStore).toEqual({ mode: 'off', health: { ok: true, problem: null } });
  });
  await step('YUZU_BLOB_DIR 指错目录：应用起不来；没设照旧起得来、没有对象存储', async () => {
    await expect(buildApp(ctx.sql, { ...ctx.config, blobDir: join(dir, 'no-such-dir') })).rejects.toThrow('YUZU_BLOB_DIR 指的目录不存在');
    const plain = { ...ctx.config, blobDir: null };
    const app = await buildApp(ctx.sql, plain);
    expect(blobStoreOf(plain)).toBeNull();
    await app.close();
  });
});

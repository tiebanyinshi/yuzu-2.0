// 附件存到库外 S2（QM14，docs/BLOB_OFFLOAD.md 第 4.6 节与第 7.2 节第 3–5 步）：开关 write 时培训内容写库外、回填、搬回库里、回退到 S1 以前。
// 全部合成数据；库外用 sim 后端写在临时目录里（可以注入卷用不了、写到一半写满）。

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import { newTrainingUploadKey, TRAINING_CHUNK_BYTES } from '../src/shared/training';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { blobKey, FsBlobStore, setBlobStoreForTest } from '../src/server/lib/blob-store';
import { buildXlsx } from '../src/server/lib/xlsx';
import { blobOffloadMode, setBlobOffloadMode } from '../src/server/modules/blobs';
import { setTrainingQuotaForTest } from '../src/server/modules/training';
import { dbChunksIntact } from '../src/server/modules/training-blobs';
import { backfillTrainingBlobs, pullBackTrainingBlobs } from '../src/server/modules/training-blob-moves';
import { api, setup, TEST_DB, type TestContext } from './helpers';
import { sha256Hex as sha, syntheticPdf as synthetic } from './blob-kit';

const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
let ctx: TestContext;
let dir: string;
let store: FsBlobStore;
/** 回滚脚本自带 BEGIN … COMMIT：postgres.js 只在单连接时放行（同 tests/upgrade-blob-offload.test.ts） */
let single: Sql;
let pub: number;
let other: number;
beforeAll(async () => {
  ctx = await setup();
  single = createSql(TEST_DB, { max: 1 });
  dir = await mkdtemp(join(tmpdir(), 'yuzu-blob-write-'));
  store = new FsBlobStore({ kind: 'sim', dir });
  setBlobStoreForTest(ctx.config, store);
  const folders = (await api(ctx.app, ctx.owner, 'GET', '/api/training/folders')).body as { folders: { id: number; kind: string }[] };
  pub = folders.folders.find((f) => f.kind === 'public')!.id;
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/folders', { name: '合成试点', departmentKey: null });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  other = made.body.id as number;
});
afterAll(async () => {
  setTrainingQuotaForTest(null);
  await single.end({ timeout: 5 });
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

const PDF = 'application/pdf';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface Staged {
  uploadId: number;
  bytes: Buffer;
}
/** 开始 → 分块传完（不完成） */
async function stage(bytes: Buffer, fileName: string, mime = PDF): Promise<Staged> {
  const start = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', { clientKey: newTrainingUploadKey(), fileName, mime, sizeBytes: bytes.length });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  for (let seq = 0; seq < start.body.chunkCount; seq++) {
    const part = bytes.subarray(seq * TRAINING_CHUNK_BYTES, (seq + 1) * TRAINING_CHUNK_BYTES);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${start.body.uploadId}/chunks/${seq}`, { data: part.toString('base64') })).status).toBe(200);
  }
  return { uploadId: start.body.uploadId as number, bytes };
}
const complete = (s: Staged, target: { folderId?: number; fileId?: number } = { folderId: pub }) =>
  api(ctx.app, ctx.owner, 'POST', `/api/admin/training/uploads/${s.uploadId}/complete`, { folderId: target.folderId ?? null, fileId: target.fileId ?? null, title: '' });
async function upload(bytes: Buffer, fileName: string, mime = PDF, target?: { folderId?: number; fileId?: number }): Promise<{ fileId: number; versionId: number }> {
  const done = await complete(await stage(bytes, fileName, mime), target);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done.body as { fileId: number; versionId: number };
}
const content = (fileId: number, opts: { range?: string; v?: number } = {}) =>
  ctx.app.inject({ method: 'GET', url: `/api/training/files/${fileId}/content${opts.v ? `?v=${opts.v}` : ''}`, headers: { cookie: ctx.owner, ...(opts.range ? { range: opts.range } : {}) } });
const digestOf = async (fileId: number, v?: number) => {
  const r = await content(fileId, { v });
  expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
  return sha(r.rawPayload);
};
const blobRow = async (h: string) => (await ctx.sql<{ storage: string; objectId: number | null }[]>`SELECT storage, object_id FROM training_blobs WHERE sha256 = ${h}`)[0];
const dbChunks = async (h: string) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blob_chunks WHERE sha256 = ${h}`)[0]!.n;
const objects = async (h: string) => ctx.sql<{ domain: string; status: string; sizeBytes: number }[]>`SELECT domain, status, size_bytes::int FROM blob_objects WHERE sha256 = ${h}`;
const onDisk = async (h: string) => store.stat(blobKey('training', h));
const mode = (m: 'off' | 'read' | 'write') => setBlobOffloadMode(ctx.sql, store, m, ctx.ownerId);
const tmpFiles = async () => (await readdir(join(dir, '.tmp')).catch(() => [] as string[])).length;
const audits = async (action: string) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = ${action}`)[0]!.n;
const contentRows = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_blobs`)[0]!.n;

// 开关 off 时传的（第 1–2 步：在库里，回填用）：1 KB、一块多一个字节、表格
const old1 = synthetic(1024, 1);
const old2 = synthetic(TRAINING_CHUNK_BYTES + 1, 2);
const oldSheet = buildXlsx({
  name: '应知应会',
  columns: [{ header: '题目' }, { header: '答案' }],
  rows: [
    ['合成题 1', '甲'],
    ['合成题 2', '乙'],
  ],
});
// 开关 write 时传的：两块多（Range 跨块）、表格、刚好一块
const new1 = synthetic(TRAINING_CHUNK_BYTES * 2 + 999, 11);
const newSheet = buildXlsx({ name: '新表', columns: [{ header: '题目' }], rows: [['库外的合成题']] });
const new3 = synthetic(TRAINING_CHUNK_BYTES, 13);
/** 文件编号与内容（最后逐个核对摘要） */
const files: { fileId: number; versionId: number; bytes: Buffer }[] = [];

describe('开关 write：新传的放库外（第 7.2 节第 3 步）', () => {
  let new1File: number;
  let oldFile: number;

  test('写入开关、内容去重与重复提交', async ({ step }) => {
    await step('开关 off 时传的照旧在库里；换成 write 要专用卷能用', async () => {
      for (const [bytes, name, mime] of [
        [old1, '旧 1.pdf', PDF],
        [old2, '旧 2.pdf', PDF],
        [oldSheet, '旧表.xlsx', XLSX],
      ] as const) {
        files.push({ ...(await upload(bytes, name, mime)), bytes });
      }
      oldFile = files[1]!.fileId;
      for (const f of files) expect(await blobRow(sha(f.bytes))).toEqual({ storage: 'db', objectId: null });
      await expect(setBlobOffloadMode(ctx.sql, null, 'write', ctx.ownerId)).rejects.toMatchObject({ code: 'BLOB_STORE_NOT_CONFIGURED' });
      store.faults.unavailable = true;
      await expect(mode('write')).rejects.toMatchObject({ code: 'BLOB_STORE_UNAVAILABLE' });
      store.faults.unavailable = false;
      expect(await mode('write')).toEqual({ before: 'off', after: 'write' });
    });
    await step('新传的在库外、库里只有登记（不放块）；暂存的块清掉；整份、Range 跨块、表格预览照旧', async () => {
      const a = await upload(new1, '新 1.pdf');
      new1File = a.fileId;
      files.push({ ...a, bytes: new1 });
      const h = sha(new1);
      const row = await blobRow(h);
      expect(row!.storage).toBe('external');
      expect(row!.objectId).not.toBeNull();
      expect(await dbChunks(h)).toBe(0);
      expect(await objects(h)).toEqual([{ domain: 'training', status: 'stored', sizeBytes: new1.length }]);
      expect(await onDisk(h)).toEqual({ size: new1.length });
      expect(sha(await readFile(store.pathOf(blobKey('training', h))))).toBe(h);
      const [left] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_upload_chunks`;
      expect(left!.n).toBe(0);

      const whole = await content(new1File);
      expect(whole.statusCode).toBe(200);
      expect(sha(whole.rawPayload)).toBe(h);
      expect(whole.headers).toMatchObject({ 'content-type': PDF, 'accept-ranges': 'bytes', 'content-length': String(new1.length) });
      const r = await content(new1File, { range: `bytes=${TRAINING_CHUNK_BYTES * 2 - 7}-${TRAINING_CHUNK_BYTES * 2 + 6}` });
      expect(r.statusCode).toBe(206);
      expect(r.headers['content-range']).toBe(`bytes ${TRAINING_CHUNK_BYTES * 2 - 7}-${TRAINING_CHUNK_BYTES * 2 + 6}/${new1.length}`);
      expect(sha(r.rawPayload)).toBe(sha(new1.subarray(TRAINING_CHUNK_BYTES * 2 - 7, TRAINING_CHUNK_BYTES * 2 + 7)));

      const s = await upload(newSheet, '新表.xlsx', XLSX);
      files.push({ ...s, bytes: newSheet });
      expect((await blobRow(sha(newSheet)))!.storage).toBe('external');
      const sheet = await api(ctx.app, ctx.clerk, 'GET', `/api/training/files/${s.fileId}/sheet`);
      expect(sheet.status, JSON.stringify(sheet.body)).toBe(200);
      expect(JSON.stringify(sheet.body)).toContain('库外的合成题');
      // 旧的照旧在库里
      expect((await blobRow(sha(old2)))!.storage).toBe('db');
      expect(await digestOf(oldFile)).toBe(sha(old2));
    });
    await step('同一内容在两个文件夹各传一次：一个对象、一行内容；库里已有的内容再传沿用库里的，不写库外', async () => {
      const before = await contentRows();
      const again = await upload(new1, '新 1 另一份.pdf', PDF, { folderId: other });
      expect(again.fileId).not.toBe(new1File);
      expect(await contentRows()).toBe(before);
      expect(await objects(sha(new1))).toHaveLength(1);
      expect(await digestOf(again.fileId)).toBe(sha(new1));

      const dup = await upload(old1, '旧 1 另一份.pdf', PDF, { folderId: other });
      expect(await blobRow(sha(old1))).toEqual({ storage: 'db', objectId: null });
      expect(await onDisk(sha(old1))).toBeNull();
      expect(await objects(sha(old1))).toEqual([]);
      expect(await digestOf(dup.fileId)).toBe(sha(old1));
    });
    await step('同一次上传的完成重提照第一次；两个完成同时来也只登记一次、一个对象', async () => {
      const s = await stage(new3, '新 3.pdf');
      const [x, y] = await Promise.all([complete(s), complete(s)]);
      const ok = [x, y].filter((r) => r.status === 200);
      expect(ok.length).toBeGreaterThanOrEqual(1);
      for (const r of [x, y]) if (r.status !== 200) expect(r.body.error.code).toBe('TRAINING_UPLOAD_COMPLETING');
      const again = await complete(s);
      expect(again.status).toBe(200);
      expect(again.body).toEqual(ok[0]!.body);
      files.push({ ...(again.body as { fileId: number; versionId: number }), bytes: new3 });
      const [v] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_file_versions WHERE sha256 = ${sha(new3)}`;
      expect(v!.n).toBe(1);
      expect(await objects(sha(new3))).toHaveLength(1);
      expect((await blobRow(sha(new3)))!.storage).toBe('external');
    });
  });

  test('历史版本、放弃上传与存储故障', async ({ step }) => {
    await step('历史版本：给库里的文件换新版本，新版本在库外、旧版本照旧在库里，两版都读得出', async () => {
      const v2bytes = synthetic(3000, 21);
      const v2 = await upload(v2bytes, '旧 2 第二版.pdf', PDF, { fileId: oldFile });
      expect(v2.fileId).toBe(oldFile);
      files.push({ ...v2, bytes: v2bytes });
      expect((await blobRow(sha(v2bytes)))!.storage).toBe('external');
      expect(await digestOf(oldFile)).toBe(sha(v2bytes));
      expect(await digestOf(oldFile, files[1]!.versionId)).toBe(sha(old2));
    });
    await step('总量超了：在写库外以前就拒绝（不白写一个对象），认领放掉，放宽以后同一次上传再完成照常', async () => {
      const bytes = synthetic(5000, 31);
      const s = await stage(bytes, '超额.pdf');
      const [used] = await ctx.sql<{ n: string }[]>`SELECT coalesce(sum(size_bytes), 0)::text AS n FROM training_blobs`;
      setTrainingQuotaForTest({ totalBytes: Number(used!.n) + 100 });
      try {
        const r = await complete(s);
        expect([r.status, r.body.error.code]).toEqual([413, 'TRAINING_QUOTA']);
        expect(await onDisk(sha(bytes))).toBeNull();
        expect(await blobRow(sha(bytes))).toBeUndefined();
        const [u] = await ctx.sql<{ claimToken: string | null; status: string }[]>`SELECT claim_token, status FROM training_uploads WHERE id = ${s.uploadId}`;
        expect(u).toEqual({ claimToken: null, status: 'open' });
      } finally {
        setTrainingQuotaForTest(null);
      }
      const ok = await complete(s);
      expect(ok.status).toBe(200);
      files.push({ ...(ok.body as { fileId: number; versionId: number }), bytes });
    });
    await step('「不传了」作废以后不能再完成，也不写库外', async () => {
      const bytes = synthetic(4000, 41);
      const s = await stage(bytes, '不传了.pdf');
      const [u] = await ctx.sql<{ clientKey: string }[]>`SELECT client_key FROM training_uploads WHERE id = ${s.uploadId}`;
      const cancel = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads/cancel', { clientKey: u!.clientKey, fileName: '不传了.pdf', mime: PDF, sizeBytes: bytes.length });
      expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
      const r = await complete(s);
      expect([r.status, r.body.error.code]).toEqual([409, 'TRAINING_UPLOAD_CANCELLED']);
      expect(await onDisk(sha(bytes))).toBeNull();
      expect(await blobRow(sha(bytes))).toBeUndefined();
    });
    await step('卷用不了、写到一半写满、没配专用卷：这一次拒绝（503 附件存储不可用），不写回库里、不登记、不留临时文件；修好以后同一次上传再完成照常', async () => {
      const bytes = synthetic(TRAINING_CHUNK_BYTES + 500, 51);
      const h = sha(bytes);
      const s = await stage(bytes, '卷出问题.pdf');
      const refused = async (problem: string) => {
        const r = await complete(s);
        expect(r.status).toBe(503);
        expect(r.body.error).toMatchObject({ code: 'BLOB_STORE_UNAVAILABLE', message: '附件存储不可用，请联系管理员', details: { problem } });
        expect(await blobRow(h)).toBeUndefined();
        expect(await objects(h)).toEqual([]);
        expect(await onDisk(h)).toBeNull();
        expect(await tmpFiles()).toBe(0);
        const [u] = await ctx.sql<{ claimToken: string | null; status: string }[]>`SELECT claim_token, status FROM training_uploads WHERE id = ${s.uploadId}`;
        expect(u).toEqual({ claimToken: null, status: 'open' });
        const [c] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM training_upload_chunks WHERE upload_id = ${s.uploadId}`;
        expect(c!.n).toBe(2);
      };
      store.faults.unavailable = true;
      await refused('simulated');
      store.faults.unavailable = false;
      store.faults.enospcAfterBytes = TRAINING_CHUNK_BYTES + 10;
      await refused('enospc');
      delete store.faults.enospcAfterBytes;
      setBlobStoreForTest(ctx.config, null);
      await refused('not_configured');
      setBlobStoreForTest(ctx.config, store);
      const ok = await complete(s);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((await blobRow(h))!.storage).toBe('external');
      files.push({ ...(ok.body as { fileId: number; versionId: number }), bytes });
      expect(await digestOf(ok.body.fileId as number)).toBe(h);
    });
  });
});

test('回填（第 7.2 节第 4 步）', async ({ step }) => {
  await step('开关不是 write 不回填', async () => {
    await mode('read');
    await expect(backfillTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId })).rejects.toMatchObject({ code: 'BLOB_MODE_NOT_WRITE' });
    await mode('write');
  });
  await step('断点续传：一次只搬几份、中途卷写满停下、写好对象还没改标就退出，再跑都接着来；库里的块对不上摘要的不搬', async () => {
    const inDb = await ctx.sql<{ sha256: string }[]>`SELECT sha256 FROM training_blobs WHERE storage = 'db' ORDER BY sha256`;
    expect(inDb).toHaveLength(3);
    // 一次只搬 1 份
    const r1 = await backfillTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId, limit: 1 });
    expect(r1).toMatchObject({ moved: 1, failed: [], remaining: 2, unavailable: null, verify: null });
    // 上次写好了对象、还没改标就退出（进程被杀）：再跑时 put 认得已经写好
    const next = inDb[1]!.sha256;
    const parts = await ctx.sql<{ data: Buffer }[]>`SELECT data FROM training_blob_chunks WHERE sha256 = ${next} ORDER BY seq`;
    const bytes = Buffer.concat(parts.map((p) => p.data));
    await store.put('training', next, bytes, bytes.length);
    // 库里的块被改坏的那一份：摘要对不上，不搬，记下来接着搬别的
    const bad = inDb[2]!.sha256;
    const [orig] = await ctx.sql<{ data: Buffer }[]>`SELECT data FROM training_blob_chunks WHERE sha256 = ${bad} AND seq = 0`;
    const broken = Buffer.from(orig!.data);
    broken[10] = broken[10]! ^ 0xff;
    await ctx.sql`UPDATE training_blob_chunks SET data = ${broken} WHERE sha256 = ${bad} AND seq = 0`;
    const r2 = await backfillTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId });
    expect(r2).toMatchObject({ moved: 1, failed: [{ sha256: bad, code: 'BLOB_DIGEST_MISMATCH' }], remaining: 1, unavailable: null, verify: null });
    expect(await onDisk(bad)).toBeNull();
    expect(await tmpFiles()).toBe(0);
    // 改回来；这一次卷写满：停在半路，什么也不改
    await ctx.sql`UPDATE training_blob_chunks SET data = ${orig!.data} WHERE sha256 = ${bad} AND seq = 0`;
    store.faults.enospcAfterBytes = 10;
    const r3 = await backfillTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId });
    expect(r3).toMatchObject({ moved: 0, failed: [], remaining: 1, unavailable: 'enospc', verify: null });
    delete store.faults.enospcAfterBytes;
    // 再跑：搬完，全量读回核对（培训的库外对象逐个核对摘要）
    const r4 = await backfillTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId });
    expect(r4).toMatchObject({ moved: 1, failed: [], remaining: 0, unavailable: null });
    const [objs] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM blob_objects WHERE domain = 'training'`;
    expect(r4.verify).toEqual({ checked: objs!.n, problems: [], unavailable: null });
    expect(await audits('blob_backfilled')).toBe(3);
  });
  await step('回填以后全部在库外、按库外读；库里的块不清（双读期间旧列不清）', async () => {
    const rows = await ctx.sql<{ storage: string; n: number }[]>`SELECT storage, count(*)::int AS n FROM training_blobs GROUP BY storage`;
    expect(rows).toEqual([{ storage: 'external', n: await contentRows() }]);
    for (const b of [old1, old2, oldSheet]) expect(await dbChunks(sha(b))).toBeGreaterThan(0);
    // 证明读的是库外：把库里的块弄坏，读出来照旧对
    await ctx.sql`UPDATE training_blob_chunks SET data = ${Buffer.from('x')} WHERE sha256 = ${sha(old1)}`;
    expect(await digestOf(files[0]!.fileId)).toBe(sha(old1));
    await ctx.sql`UPDATE training_blob_chunks SET data = ${old1} WHERE sha256 = ${sha(old1)}`;
    for (const f of files) expect(await digestOf(f.fileId, f.versionId)).toBe(sha(f.bytes));
    expect(await blobOffloadMode(ctx.sql)).toBe('write');
  });
});

test('回退（第 7.2 节第 5 步）', async ({ step }) => {
  await step('切回 S1（开关 off）：库外的新写照旧能读', async () => {
    await mode('off');
    for (const f of files) expect(await digestOf(f.fileId, f.versionId)).toBe(sha(f.bytes));
  });
  await step('搬回库里：开关是 write 时拒绝；对象坏了的那一份不改标、修好再跑接着来；搬到一半留下的块覆盖重写；搬完逐个核对摘要', async () => {
    await mode('write');
    await expect(pullBackTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId })).rejects.toMatchObject({ code: 'BLOB_MODE_IS_WRITE' });
    await mode('off');
    // new1 的对象坏了（库里没有块）
    const path = store.pathOf(blobKey('training', sha(new1)));
    const bad = Buffer.from(new1);
    bad[TRAINING_CHUNK_BYTES + 3] = bad[TRAINING_CHUNK_BYTES + 3]! ^ 0xff;
    await writeFile(path, bad);
    // new3 上次搬到一半：库里留下一块不对的
    await ctx.sql`INSERT INTO training_blob_chunks (sha256, seq, data) VALUES (${sha(new3)}, 0, ${Buffer.from('half')})`;
    const r1 = await pullBackTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId });
    expect(r1.failed).toEqual([{ sha256: sha(new1), code: 'BLOB_CORRUPT' }]);
    expect(r1.remaining).toBe(1);
    expect((await blobRow(sha(new1)))!.storage).toBe('external');
    await writeFile(path, new1);
    const r2 = await pullBackTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId });
    expect(r2).toMatchObject({ moved: 1, failed: [], remaining: 0 });
    const rows = await ctx.sql<{ sha256: string; sizeBytes: string; chunkCount: number; storage: string; objectId: number | null }[]>`
      SELECT sha256, size_bytes, chunk_count, storage, object_id FROM training_blobs`;
    for (const r of rows) {
      expect([r.storage, r.objectId]).toEqual(['db', null]);
      expect(await dbChunksIntact(ctx.sql, { sha256: r.sha256, sizeBytes: Number(r.sizeBytes), chunkCount: r.chunkCount })).toBe(true);
    }
    // 回填过的不用再拷（库里的块原本就在），写库外的从库外拷回
    const pulled = await ctx.sql<{ sha256: string; copied: boolean }[]>`
      SELECT detail->>'sha256' AS sha256, (detail->>'copied')::boolean AS copied FROM audit_logs WHERE action = 'blob_pulled_back'`;
    expect(pulled).toHaveLength(rows.length);
    const copied = new Map(pulled.map((p) => [p.sha256, p.copied]));
    for (const b of [old1, old2, oldSheet]) expect(copied.get(sha(b))).toBe(false);
    for (const b of [new1, newSheet, new3]) expect(copied.get(sha(b))).toBe(true);
    for (const f of files) expect(await digestOf(f.fileId, f.versionId)).toBe(sha(f.bytes));
  });
  await step('切回 S1 以前的旧程序：794 的回滚执行得了，旧结构下直接按块读出来的每个文件摘要都对；再升级照旧', async () => {
    for (const f of ['799_blob_offload_purge_guards', '798_blob_offload_batch2', '797_blob_offload_batch1', '796_blob_gc_quarantine', '795_blob_offload_validate', '794_blob_offload'])
      await single.unsafe(await readFile(new URL(`${f}.down.sql`, ROLLBACK), 'utf8'));
    const [col] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'training_blobs' AND column_name = 'storage'`;
    expect(col!.n).toBe(0);
    // 旧程序的读法：按版本的摘要从 training_blob_chunks 按块号顺序拼起来
    for (const f of files) {
      const [v] = await ctx.sql<{ sha256: string }[]>`SELECT sha256 FROM training_file_versions WHERE id = ${f.versionId}`;
      const parts = await ctx.sql<{ data: Buffer }[]>`SELECT data FROM training_blob_chunks WHERE sha256 = ${v!.sha256} ORDER BY seq`;
      expect(sha(Buffer.concat(parts.map((p) => p.data)))).toBe(sha(f.bytes));
    }
    expect(await migrate(ctx.sql)).toEqual([
      '794_blob_offload.sql',
      '795_blob_offload_validate.sql',
      '796_blob_gc_quarantine.sql',
      '797_blob_offload_batch1.sql',
      '798_blob_offload_batch2.sql',
      '799_blob_offload_purge_guards.sql',
    ]);
    for (const f of files) expect(await digestOf(f.fileId, f.versionId)).toBe(sha(f.bytes));
  });
});

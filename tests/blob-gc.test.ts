// 附件存到库外 S4 · 隔离区与 GC（QM14，迁移 796，docs/BLOB_OFFLOAD.md 第 6.3 节、docs/BLOB_OFFLOAD_S3_S7.md 第 5 节）：
//   1. 开关 blob_gc 默认关：关着时只输出报告，绝不移动或删除文件；定时任务关着时什么都不做；
//   2. 四个条件各缺一个都不收：业务行引用（含历史版本与已下架）、仍在保留期的备份清单、30 天回退窗口、在途上传；
//   3. 未登记孤儿文件：24 小时内不收，超过 24 小时且满足四条件先进隔离区；
//   4. 隔离期内人工拿回（restoreQuarantinedBlob）后文件原样可读；后台核对不误报已隔离/已清理对象；
//   5. 期满前又被引用（同一份内容重新上传，或隔离期满复查时发现重新进入清单/引用）的不删、自动拿回；
//   6. 隔离期满（7 天后）复查四条件仍满足才真删 .quarantine/<key>，保留台账行（status='purged'）并记审计；
//   7. 并发互斥：GC 与上传完成、回填、备份通过 blob_gc 咨询锁交错时不误收（拿不到独占锁立刻 skippedLocked=true）；
//   8. 迁移 796 回滚：隔离区里还有对象时拒绝回滚；清空后撤得干净并可重新升级。
// 全程使用独立测试库、合成数据、sim 后端与临时目录，不碰真实数据与线上环境。

import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newTrainingUploadKey, TRAINING_CHUNK_BYTES } from '../src/shared/training';
import { createSql, type Sql } from '../src/server/db';
import { blobKey, FsBlobStore, setBlobStoreForTest } from '../src/server/lib/blob-store';
import { migrate } from '../src/server/migrate';
import { BLOB_MANIFEST_ALGORITHM, blobSummary, computeBlobManifestDigest, registerBlobObject, setBlobOffloadMode, verifyAllBlobObjects, withBlobGcSharedLock } from '../src/server/modules/blobs';
import { blobGcSettings, restoreQuarantinedBlob, runBlobGc, runBlobGcScheduled, setBlobGcSettings } from '../src/server/modules/blob-gc';
import { backfillTrainingBlobs, pullBackTrainingBlobs } from '../src/server/modules/training-blob-moves';
import { createBackup } from '../src/server/ops/backup';
import * as backupBlobs from '../src/server/ops/backup-blobs';
import { api, setup, TEST_DB, type TestContext } from './helpers';
import { sha256Hex as sha, syntheticPdf } from './blob-kit';

const ROLLBACK = new URL('../docs/rollback/', import.meta.url);

const DAY = 86400_000;
const HOUR = 3600_000;

let ctx: TestContext;
let single: Sql;
let workDir: string;
let blobDir: string;
let backupDir: string;
let store: FsBlobStore;
let pubFolderId: number;

beforeAll(async () => {
  ctx = await setup();
  single = createSql(TEST_DB, { max: 1 });
  workDir = await mkdtemp(join(tmpdir(), 'yuzu-blob-gc-s4-'));
  blobDir = join(workDir, 'blobs');
  backupDir = join(workDir, 'backups');
  await mkdir(blobDir, { recursive: true });
  await mkdir(backupDir, { recursive: true });
  store = new FsBlobStore({ kind: 'sim', dir: blobDir });
  setBlobStoreForTest(ctx.config, store);
  const folders = (await api(ctx.app, ctx.owner, 'GET', '/api/training/folders')).body as { folders: { id: number; kind: string }[] };
  pubFolderId = folders.folders.find((f) => f.kind === 'public')!.id;
});

afterAll(async () => {
  await single.end({ timeout: 5 });
  await ctx.close();
  await rm(workDir, { recursive: true, force: true });
});

async function uploadTraining(bytes: Buffer, fileName: string, opts: { fileId?: number | null } = {}): Promise<{ fileId: number; versionId: number }> {
  const start = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', {
    clientKey: newTrainingUploadKey(),
    fileName,
    mime: 'application/pdf',
    sizeBytes: bytes.length,
  });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  for (let seq = 0; seq < start.body.chunkCount; seq++) {
    const part = bytes.subarray(seq * TRAINING_CHUNK_BYTES, (seq + 1) * TRAINING_CHUNK_BYTES);
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${start.body.uploadId}/chunks/${seq}`, { data: part.toString('base64') });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  }
  const done = await api(ctx.app, ctx.owner, 'POST', `/api/admin/training/uploads/${start.body.uploadId}/complete`, {
    folderId: opts.fileId ? null : pubFolderId,
    fileId: opts.fileId ?? null,
    title: '',
  });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done.body as { fileId: number; versionId: number };
}

/** 构造一条已登记但没有业务表引用的库外对象（例如写入完成但业务取消/搬回后不再引用） */
async function createUnreferencedRegistered(bytes: Buffer): Promise<{ objectId: number; key: string; sha256: string }> {
  const digest = sha(bytes);
  const { key } = await store.put('training', digest, bytes, bytes.length);
  const objectId = await ctx.sql.begin((tx) => registerBlobObject(tx, { domain: 'training', sha256: digest, sizeBytes: bytes.length }));
  return { objectId, key, sha256: digest };
}

/** 直接在卷上放一个未登记到 blob_objects 的孤儿文件，并指定其修改时间 */
async function createOrphanFile(bytes: Buffer, mtime: Date): Promise<{ key: string; sha256: string }> {
  const digest = sha(bytes);
  const key = blobKey('training', digest);
  const p = store.pathOf(key);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, bytes);
  await utimes(p, mtime, mtime);
  return { key, sha256: digest };
}

describe('S4 隔离区与 GC（迁移 796）', () => {
  it('默认开关 blob_gc 为关：只输出报告不动文件，定时任务关着时什么都不做', async () => {
    const cfg = await blobGcSettings(ctx.sql);
    expect(cfg).toEqual({ enabled: false, quarantineDays: 7, rollbackWindowDays: 30 });

    const orphan = syntheticPdf(4096, 101);
    const { key } = await createUnreferencedRegistered(orphan);
    const futureNow = new Date(Date.now() + 40 * DAY);

    // 定时任务在开关关着时直接返回 null
    expect(await runBlobGcScheduled({ sql: ctx.sql, config: ctx.config }, futureNow)).toBeNull();

    // 手动跑 runBlobGc（即使不传 dryRun），因开关关着仍只出报告、绝不动文件
    const rep = await runBlobGc(ctx.sql, store, { dryRun: false, staffId: ctx.ownerId, now: futureNow });
    expect(rep.enabled).toBe(false);
    expect(rep.dryRun).toBe(true);
    expect(rep.quarantined).toEqual([]);
    expect(rep.wouldQuarantine.map((x) => x.key)).toContain(key);
    expect((await stat(store.pathOf(key))).isFile()).toBe(true);
    await expect(stat(store.quarantinePathOf(key))).rejects.toThrow();

    // 清理该测试对象，免得干扰后面断言
    await ctx.sql`DELETE FROM blob_objects WHERE key = ${key}`;
    await store.remove(key);
  });

  it('四个条件各缺一个都不收：业务引用（含历史版本与已下架）、保留期备份清单、30 天回退窗口、在途上传', async () => {
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId);
    await setBlobGcSettings(ctx.sql, store, { enabled: true, quarantineDays: 7, rollbackWindowDays: 30 }, ctx.ownerId);

    const t0 = Date.now();
    // 条件 1：业务引用（历史版本 v1 + 当前版本 v2 + 已下架文件）
    const v1Bytes = syntheticPdf(5001, 201);
    const v2Bytes = syntheticPdf(5002, 202);
    const f = await uploadTraining(v1Bytes, '历史版本样例.pdf');
    await uploadTraining(v2Bytes, '历史版本样例-v2.pdf', { fileId: f.fileId });
    // 把这个文件下架（active=false），它的 v1/v2 仍被 training_blobs 引用，绝不能收
    const detail = (await api(ctx.app, ctx.owner, 'GET', `/api/admin/training/files/${f.fileId}`)).body as {
      file: { title: string; description: string; folderId: number; sort: number; version: number };
    };
    const unpub = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/files/${f.fileId}`, {
      title: detail.file.title,
      description: detail.file.description,
      folderId: detail.file.folderId,
      active: false,
      sort: detail.file.sort,
      version: detail.file.version,
    });
    expect(unpub.status).toBe(200);
    const keyV1 = blobKey('training', sha(v1Bytes));
    const keyV2 = blobKey('training', sha(v2Bytes));

    // 条件 2：无业务引用，但在保留期内的备份清单里
    const manifestBytes = syntheticPdf(5003, 203);
    const manifestObj = await createUnreferencedRegistered(manifestBytes);
    const mObjs = [{ domain: 'training' as const, key: manifestObj.key, size: manifestBytes.length, sha256: manifestObj.sha256 }];
    const manifestExpires = new Date(t0 + 45 * DAY);
    await ctx.sql`
      INSERT INTO blob_manifests (backup, algorithm, object_count, total_bytes, objects, digest, verified, created_at, expires_at)
      VALUES ('yuzu-20261205-010000-daily.dump', ${BLOB_MANIFEST_ALGORITHM}, 1, ${manifestBytes.length}, ${ctx.sql.json(mObjs)}, ${computeBlobManifestDigest(mObjs)}, true, ${new Date(t0)}, ${manifestExpires})`;

    // 条件 4A：无业务引用，但有一个已传完块、尚未完成/作废的在途上传（内容完全一致）
    const inFlightExactBytes = syntheticPdf(5004, 204);
    const inFlightExactObj = await createUnreferencedRegistered(inFlightExactBytes);
    const exactStart = {
      clientKey: newTrainingUploadKey(),
      fileName: '在途完整上传.pdf',
      mime: 'application/pdf',
      sizeBytes: inFlightExactBytes.length,
    };
    const upExact = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', exactStart);
    expect(upExact.status).toBe(200);
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${upExact.body.uploadId}/chunks/0`, {
          data: inFlightExactBytes.toString('base64'),
        })
      ).status,
    ).toBe(200);

    // 条件 4B：无业务引用，但有一个尚未传完块（0/1 块）的同长度在途上传 → 按长度保守保护
    const inFlightPartialBytes = syntheticPdf(5005, 205);
    const inFlightPartialObj = await createUnreferencedRegistered(inFlightPartialBytes);
    const partialStart = {
      clientKey: newTrainingUploadKey(),
      fileName: '在途半截上传.pdf',
      mime: 'application/pdf',
      sizeBytes: inFlightPartialBytes.length,
    };
    const upPartial = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', partialStart);
    expect(upPartial.status).toBe(200);

    // 完全满足四条件的对象（除回退窗口外）
    const freeBytes = syntheticPdf(5006, 206);
    const freeObj = await createUnreferencedRegistered(freeBytes);

    // 检查条件 3（30 天回退窗口）：刚刚切过 blob_offload=write，第 10 天时整个 training 域全被回退窗口挡住，连 freeObj 也不收
    const repInWindow = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(t0 + 10 * DAY) });
    expect(repInWindow.quarantined).toEqual([]);
    expect(repInWindow.skipped.find((s) => s.key === freeObj.key)?.reason).toBe('in_rollback_window');
    expect((await stat(store.pathOf(freeObj.key))).isFile()).toBe(true);

    // 第 35 天（回退窗口已过，但备份清单到期在第 45 天、两个在途上传仍是 open）：
    // 只有 freeObj 进入隔离区；其余 5 个分别被各自的条件挡住！
    const repDay35 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(t0 + 35 * DAY) });
    expect(repDay35.quarantined.map((x) => x.key)).toEqual([freeObj.key]);
    expect(repDay35.skipped.find((s) => s.key === keyV1)?.reason).toBe('referenced');
    expect(repDay35.skipped.find((s) => s.key === keyV2)?.reason).toBe('referenced');
    expect(repDay35.skipped.find((s) => s.key === manifestObj.key)?.reason).toBe('in_backup_manifest');
    expect(repDay35.skipped.find((s) => s.key === inFlightExactObj.key)?.reason).toBe('in_flight_upload');
    expect(repDay35.skipped.find((s) => s.key === inFlightPartialObj.key)?.reason).toBe('in_flight_upload');

    // 验证后台核对不把已隔离对象误报为 missing
    const verifyRes = await verifyAllBlobObjects(ctx.sql, store, { domain: 'training' });
    expect(verifyRes.problems).toEqual([]);
    const sum = await blobSummary(ctx.sql, ctx.config);
    expect(sum.gc.enabled).toBe(true);
    expect(sum.quarantine.n).toBe(1);

    // 取消两个在途上传，并把时间推进到第 50 天（备份清单第 45 天已过、freeObj 隔离期第 42 天已满）
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads/cancel', exactStart)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads/cancel', partialStart)).status).toBe(200);

    const repDay50 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(t0 + 50 * DAY) });
    // manifestObj、inFlightExactObj、inFlightPartialObj 现在全部满足四条件 → 进入隔离区；freeObj 隔离期满 → 真删！
    expect(repDay50.quarantined.map((x) => x.key).sort()).toEqual([manifestObj.key, inFlightExactObj.key, inFlightPartialObj.key].sort());
    expect(repDay50.purged.map((x) => x.key)).toEqual([freeObj.key]);
    // 历史版本与已下架文件依然纹丝不动
    expect((await stat(store.pathOf(keyV1))).isFile()).toBe(true);
    expect((await stat(store.pathOf(keyV2))).isFile()).toBe(true);
    // freeObj 磁盘已删，但台账行保留且标 purged，blob_objects 标 deleted，审计有记录
    await expect(stat(store.quarantinePathOf(freeObj.key))).rejects.toThrow();
    const [qRow] = await ctx.sql<{ status: string; purgedAt: string | null }[]>`SELECT status, purged_at FROM blob_gc_quarantine WHERE key = ${freeObj.key}`;
    expect(qRow?.status).toBe('purged');
    expect(qRow?.purgedAt).not.toBeNull();
    const [oRow] = await ctx.sql<{ status: string }[]>`SELECT status FROM blob_objects WHERE key = ${freeObj.key}`;
    expect(oRow?.status).toBe('deleted');
    const [auditPurge] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'blob_gc_purged' AND target_id = ${freeObj.key}`;
    expect(auditPurge!.n).toBe(1);

    // 清理本用例中另三个进入隔离区的对象（全部期满真删），保持后续用例干净
    const repDay60 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(t0 + 60 * DAY) });
    expect(repDay60.purged.map((x) => x.key).sort()).toEqual([manifestObj.key, inFlightExactObj.key, inFlightPartialObj.key].sort());
  }, 60_000);

  it('未登记孤儿文件：24 小时内不收，超过 24 小时进隔离区，隔离期内可人工拿回，期满后真删', async () => {
    const now = new Date(Date.now() + 80 * DAY);
    const freshBytes = syntheticPdf(3100, 301);
    const oldBytes = syntheticPdf(3200, 302);
    const fresh = await createOrphanFile(freshBytes, new Date(now.getTime() - 12 * HOUR));
    const old = await createOrphanFile(oldBytes, new Date(now.getTime() - 30 * HOUR));

    const rep1 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now });
    expect(rep1.skipped.find((s) => s.key === fresh.key)?.reason).toBe('too_recent_orphan');
    expect(rep1.quarantined.map((x) => x.key)).toContain(old.key);
    expect((await stat(store.pathOf(fresh.key))).isFile()).toBe(true);
    expect((await stat(store.quarantinePathOf(old.key))).isFile()).toBe(true);
    await expect(stat(store.pathOf(old.key))).rejects.toThrow();

    // 隔离期内人工拿回 old
    const restored = await restoreQuarantinedBlob(ctx.sql, store, old.key, { staffId: ctx.ownerId, now: new Date(now.getTime() + 2 * DAY) });
    expect(restored.fileAction).toBe('restored');
    expect(restored.objectId).toBeNull();
    expect(sha(await readFile(store.pathOf(old.key)))).toBe(old.sha256);
    const [rRow] = await ctx.sql<{ status: string; restoreReason: string | null }[]>`
      SELECT status, restore_reason FROM blob_gc_quarantine WHERE key = ${old.key} ORDER BY id DESC LIMIT 1`;
    expect(rRow).toEqual({ status: 'restored', restoreReason: 'manual' });

    // 两天后再次运行 GC：fresh 与 old 都已满 24 小时，均进入隔离区；再过 8 天全部真删
    const t2 = new Date(now.getTime() + 3 * DAY);
    const rep2 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: t2 });
    expect(rep2.quarantined.map((x) => x.key).sort()).toEqual([fresh.key, old.key].sort());

    const rep3 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(t2.getTime() + 8 * DAY) });
    expect(rep3.purged.map((x) => x.key).sort()).toEqual([fresh.key, old.key].sort());
    await expect(stat(store.quarantinePathOf(fresh.key))).rejects.toThrow();
    await expect(stat(store.quarantinePathOf(old.key))).rejects.toThrow();
  });

  it('隔离期内重新被引用（同内容重新上传 / 新建备份清单引用）：不删且自动拿回，原样可读', async () => {
    const now = new Date(Date.now() + 120 * DAY);

    // 1) 同内容重新上传触发自动拿回（put 原子移回 + registerBlobObject 标 restored）
    const reuploadBytes = syntheticPdf(4200, 401);
    const objA = await createUnreferencedRegistered(reuploadBytes);
    const repQ1 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now });
    expect(repQ1.quarantined.map((x) => x.key)).toContain(objA.key);
    await expect(stat(store.pathOf(objA.key))).rejects.toThrow();
    expect((await stat(store.quarantinePathOf(objA.key))).isFile()).toBe(true);

    // 隔离期满前重新上传完全相同的文件
    const uploaded = await uploadTraining(reuploadBytes, '重新上传拿回.pdf');
    expect((await stat(store.pathOf(objA.key))).isFile()).toBe(true);
    await expect(stat(store.quarantinePathOf(objA.key))).rejects.toThrow();
    const [qA] = await ctx.sql<{ status: string; restoreReason: string | null }[]>`
      SELECT status, restore_reason FROM blob_gc_quarantine WHERE key = ${objA.key} ORDER BY id DESC LIMIT 1`;
    expect(qA).toEqual({ status: 'restored', restoreReason: 're_referenced' });
    const contentA = await ctx.app.inject({ method: 'GET', url: `/api/training/files/${uploaded.fileId}/content`, headers: { cookie: ctx.owner } });
    expect(contentA.statusCode).toBe(200);
    expect(sha(contentA.rawPayload)).toBe(objA.sha256);

    // 2) 隔离期内因备份清单重新引用 → GC 期满复查时不删、自动拿回
    const manifestRestoreBytes = syntheticPdf(4300, 402);
    const objB = await createUnreferencedRegistered(manifestRestoreBytes);
    const repQ2 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(now.getTime() + 1000) });
    expect(repQ2.quarantined.map((x) => x.key)).toContain(objB.key);

    const objsB = [{ domain: 'training' as const, key: objB.key, size: manifestRestoreBytes.length, sha256: objB.sha256 }];
    await ctx.sql`
      INSERT INTO blob_manifests (backup, algorithm, object_count, total_bytes, objects, digest, verified, created_at, expires_at)
      VALUES ('yuzu-20261205-020000-daily.dump', ${BLOB_MANIFEST_ALGORITHM}, 1, ${manifestRestoreBytes.length}, ${ctx.sql.json(objsB)}, ${computeBlobManifestDigest(objsB)}, true, ${now}, ${new Date(now.getTime() + 30 * DAY)})`;

    // 推进 10 天（超过 7 天隔离期，但清单仍未到期）：绝不真删，自动从隔离区拿回在线路径
    const repAutoRestore = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(now.getTime() + 10 * DAY) });
    expect(repAutoRestore.purged).toEqual([]);
    expect(repAutoRestore.restored.map((x) => x.key)).toContain(objB.key);
    expect(sha(await readFile(store.pathOf(objB.key)))).toBe(objB.sha256);
    const [oB] = await ctx.sql<{ status: string }[]>`SELECT status FROM blob_objects WHERE key = ${objB.key}`;
    expect(oB?.status).toBe('stored');

    // 等清单到期后再清理掉 objB
    const repClean1 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(now.getTime() + 40 * DAY) });
    expect(repClean1.quarantined.map((x) => x.key)).toContain(objB.key);
    const repClean2 = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(now.getTime() + 50 * DAY) });
    expect(repClean2.purged.map((x) => x.key)).toContain(objB.key);
  });

  it('并发互斥：上传完成、回填、备份持有 blob_gc 共享锁期间，并发 GC 立刻跳过不误收', async () => {
    const now = new Date(Date.now() + 200 * DAY);
    const candidateBytes = syntheticPdf(4400, 501);
    const candidate = await createUnreferencedRegistered(candidateBytes);

    // 1) 独立连接持共享锁（模拟上传/回填/备份进行中）→ 另一条连接跑 GC 立即 skippedLocked=true，不动任何文件
    const conn2 = createSql(TEST_DB, { max: 2 });
    try {
      await withBlobGcSharedLock(ctx.sql, async () => {
        const rep = await runBlobGc(conn2, store, { staffId: ctx.ownerId, now });
        expect(rep.skippedLocked).toBe(true);
        expect(rep.quarantined).toEqual([]);
      });
      expect((await stat(store.pathOf(candidate.key))).isFile()).toBe(true);

      // 2) 在实际写盘和备份复制的入口从另一条连接跑 GC。保留原操作及返回值，不靠计时器猜持锁窗口。
      const slowBytes = syntheticPdf(4500, 502);
      const start = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', {
        clientKey: newTrainingUploadKey(),
        fileName: '并发上传窗口.pdf',
        mime: 'application/pdf',
        sizeBytes: slowBytes.length,
      });
      expect(start.status).toBe(200);
      expect(
        (
          await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${start.body.uploadId}/chunks/0`, {
            data: slowBytes.toString('base64'),
          })
        ).status,
      ).toBe(200);

      const put = store.put.bind(store);
      let gcWhileUpload!: Awaited<ReturnType<typeof runBlobGc>>;
      const uploading = vi.spyOn(store, 'put').mockImplementationOnce(async (...args) => {
        gcWhileUpload = await runBlobGc(conn2, store, { staffId: ctx.ownerId, now });
        return put(...args);
      });
      try {
        const uploadRes = await api(ctx.app, ctx.owner, 'POST', `/api/admin/training/uploads/${start.body.uploadId}/complete`, {
          folderId: pubFolderId,
          fileId: null,
          title: '并发上传文件',
        });
        expect(uploadRes.status).toBe(200);
        const readBack = await ctx.app.inject({ method: 'GET', url: `/api/training/files/${uploadRes.body.fileId}/content`, headers: { cookie: ctx.owner } });
        expect(readBack.statusCode).toBe(200);
        expect(sha(readBack.rawPayload)).toBe(sha(slowBytes));
      } finally {
        uploading.mockRestore();
      }
      expect(gcWhileUpload.skippedLocked).toBe(true);

      // 3) 真正跑回填（backfillTrainingBlobs）与并发 GC 交错：回填写盘持共享锁期间 GC 跳过
      await setBlobOffloadMode(ctx.sql, store, 'off', ctx.ownerId);
      const dbOnlyBytes = syntheticPdf(4600, 503);
      const dbFile = await uploadTraining(dbOnlyBytes, '待回填文件.pdf');
      await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId);

      let gcWhileBackfill!: Awaited<ReturnType<typeof runBlobGc>>;
      const backfilling = vi.spyOn(store, 'put').mockImplementationOnce(async (...args) => {
        gcWhileBackfill = await runBlobGc(conn2, store, { staffId: ctx.ownerId, now: new Date(now.getTime() + 40 * DAY) });
        return put(...args);
      });
      try {
        const bfRes = await backfillTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId, limit: 1 });
        expect(bfRes.moved).toBe(1);
      } finally {
        backfilling.mockRestore();
      }
      expect(gcWhileBackfill.skippedLocked).toBe(true);
      const bfRead = await ctx.app.inject({ method: 'GET', url: `/api/training/files/${dbFile.fileId}/content`, headers: { cookie: ctx.owner } });
      expect(bfRead.statusCode).toBe(200);
      expect(sha(bfRead.rawPayload)).toBe(sha(dbOnlyBytes));

      // 4) 真正跑备份（createBackup）与并发 GC 交错：备份期间持有共享锁，GC 跳过
      const sync = backupBlobs.syncBackupBlobs;
      let gcWhileBackup!: Awaited<ReturnType<typeof runBlobGc>>;
      const copying = vi.spyOn(backupBlobs, 'syncBackupBlobs').mockImplementationOnce(async (...args) => {
        gcWhileBackup = await runBlobGc(conn2, store, { staffId: ctx.ownerId, now: new Date(now.getTime() + 80 * DAY) });
        return sync(...args);
      });
      try {
        const bm = await createBackup(ctx.config, backupDir, 'manual', new Date(now.getTime() + 45 * DAY));
        expect(bm.verified, bm.verifyError).toBe(true);
        expect(gcWhileBackup.skippedLocked).toBe(true);
      } finally {
        copying.mockRestore();
      }
    } finally {
      await conn2.end({ timeout: 5 });
    }

    // 清理 candidate，并演示 pullBackTrainingBlobs 后也在 30 天回退窗口内受保护
    await setBlobOffloadMode(ctx.sql, store, 'read', ctx.ownerId);
    const pb = await pullBackTrainingBlobs(ctx.sql, store, { staffId: ctx.ownerId, limit: 1 });
    expect(pb.moved).toBe(1);
    const repBlockedAfterPull = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: new Date(Date.now() + 5 * DAY) });
    expect(repBlockedAfterPull.quarantined).toEqual([]);
    expect(repBlockedAfterPull.skipped.some((s) => s.reason === 'in_rollback_window')).toBe(true);
  }, 120_000);

  it('迁移 796 回滚：隔离区里有对象时拒绝执行；拿回清空后可撤干净并重新迁移', async () => {
    const future = new Date(Date.now() + 400 * DAY);
    const qBytes = syntheticPdf(3500, 601);
    const qObj = await createUnreferencedRegistered(qBytes);
    const rep = await runBlobGc(ctx.sql, store, { staffId: ctx.ownerId, now: future });
    expect(rep.quarantined.map((x) => x.key)).toContain(qObj.key);

    const downSql = await readFile(new URL('796_blob_gc_quarantine.down.sql', ROLLBACK), 'utf8');
    // 1) 隔离区里还有对象 → 拒绝回滚
    await expect(single.unsafe(downSql)).rejects.toThrow('隔离区里还有库外对象');
    await single`ROLLBACK`.catch(() => undefined);
    const [stillExists] = await ctx.sql<{ ok: boolean }[]>`SELECT to_regclass('public.blob_gc_quarantine') IS NOT NULL AS ok`;
    expect(stillExists?.ok).toBe(true);

    // 2) 把全部隔离对象拿回，并清理历史测试留下的 deleted 状态行（模拟尚未发生真删时的干净回滚场景）
    const activeQs = await ctx.sql<{ key: string }[]>`SELECT key FROM blob_gc_quarantine WHERE status = 'quarantined'`;
    for (const row of activeQs) {
      await restoreQuarantinedBlob(ctx.sql, store, row.key, { staffId: ctx.ownerId, now: future });
    }
    // 若存在已 deleted 行，验证回滚脚本也显式拒绝而不强行破坏约束
    const [hasDeleted] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM blob_objects WHERE status = 'deleted'`;
    if (hasDeleted!.n > 0) {
      await expect(single.unsafe(downSql)).rejects.toThrow('blob_objects 中已有已清理（deleted）的对象登记');
      await single`ROLLBACK`.catch(() => undefined);
      await ctx.sql`DELETE FROM blob_gc_quarantine WHERE object_id IN (SELECT id FROM blob_objects WHERE status = 'deleted')`;
      await ctx.sql`DELETE FROM blob_objects WHERE status = 'deleted'`;
    }

    // 3) 干净回滚 796 并再跑 migrate() 重新应用 796
    await single.unsafe(downSql);
    const [gone] = await ctx.sql<{ ok: boolean }[]>`SELECT to_regclass('public.blob_gc_quarantine') IS NOT NULL AS ok`;
    expect(gone?.ok).toBe(false);
    const [gcSettingGone] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM settings WHERE key = 'blob_gc'`;
    expect(gcSettingGone!.n).toBe(0);

    const reapplied = await migrate(ctx.sql);
    expect(reapplied).toEqual(['796_blob_gc_quarantine.sql']);
    expect(await migrate(ctx.sql)).toEqual([]);
  }, 60_000);
});

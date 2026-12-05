// 附件存到库外 S3（QM14，docs/BLOB_OFFLOAD.md 第 6 节、第 7.2 节第 6 步）：
// 备份对象清单、增量拷贝到 backups/blobs/、清单不可改、缺失/损坏/未挂卷标记 verified=false、清理只删无引用对象、
// 缺对象拒绝恢复、恢复到空目录后权限/Range/摘要与已删附件恢复、旧备份无清单兼容、外键引用表防漏登记，以及 restore.sh / offsite-copy.sh 脚本验证。
// 全程使用独立测试库、合成数据、sim 后端与临时目录，不碰真实数据与线上环境。

import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newTrainingUploadKey, TRAINING_CHUNK_BYTES } from '../src/shared/training';
import { buildApp } from '../src/server/app';
import { createSql } from '../src/server/db';
import { BLOB_VOLUME_MARKER, blobKey, FsBlobStore, setBlobStoreForTest, type VolumeProbe } from '../src/server/lib/blob-store';
import { BLOB_MANIFEST_ALGORITHM, blobObjectRefTables, computeBlobManifestDigest, parseBlobManifest, setBlobOffloadMode, type BlobManifestFile } from '../src/server/modules/blobs';
import { createBackup, pruneBackups, verifyBackup, type BackupManifest } from '../src/server/ops/backup';
import { blobBackupObjectPath, blobManifestFilePath, restoreBackupBlobs, verifyBackupBlobs, withBackupDirLock } from '../src/server/ops/backup-blobs';
import { computeFingerprint } from '../src/server/ops/fingerprint';
import { api, login, setup, type TestContext } from './helpers';

const execFileAsync = promisify(execFile);

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function syntheticPdf(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
}

let ctx: TestContext;
let workDir: string;
let blobDir: string;
let backupDir: string;
let store: FsBlobStore;
let pubFolderId: number;

beforeAll(async () => {
  ctx = await setup();
  workDir = await mkdtemp(join(tmpdir(), 'yuzu-blob-s3-'));
  blobDir = join(workDir, 'live-blobs');
  backupDir = join(workDir, 'backups');
  await mkdir(blobDir, { recursive: true });
  await mkdir(backupDir, { recursive: true });
  store = new FsBlobStore({ kind: 'sim', dir: blobDir });
  setBlobStoreForTest(ctx.config, store);
  const folders = (await api(ctx.app, ctx.owner, 'GET', '/api/training/folders')).body as { folders: { id: number; kind: string }[] };
  pubFolderId = folders.folders.find((f) => f.kind === 'public')!.id;
});

afterAll(async () => {
  await ctx.close();
  await rm(workDir, { recursive: true, force: true });
});

async function uploadTraining(bytes: Buffer, fileName: string): Promise<{ fileId: number; versionId: number }> {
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
    folderId: pubFolderId,
    fileId: null,
    title: '',
  });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done.body as { fileId: number; versionId: number };
}

describe('引用 blob_objects 的表与数据库外键一致', () => {
  it('pg_constraint 里所有指向 blob_objects 的外键都在 blobObjectRefTables() 中登记（防新模块漏登记）', async () => {
    const fks = await ctx.sql<{ tableName: string; columnName: string }[]>`
      SELECT c.relname AS table_name, a.attname AS column_name
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
      WHERE con.contype = 'f'
        AND con.confrelid = 'public.blob_objects'::regclass
        AND n.nspname = 'public'
        AND c.relname <> 'blob_gc_quarantine'
      ORDER BY c.relname, a.attname`;
    const registered = blobObjectRefTables()
      .map((r) => ({ tableName: r.table, columnName: r.column }))
      .sort((a, b) => (a.tableName === b.tableName ? a.columnName.localeCompare(b.columnName) : a.tableName.localeCompare(b.tableName)));
    expect(fks).toEqual(registered);
  });
});

describe('S3 备份清单、增量拷贝、失败标记与不可变约束', () => {
  const fileA = syntheticPdf(TRAINING_CHUNK_BYTES + 2048, 101);
  const fileB = syntheticPdf(12_345, 202);
  const shaA = sha(fileA);
  const shaB = sha(fileB);
  const keyA = blobKey('training', shaA);
  const keyB = blobKey('training', shaB);
  let fileAId = 0;
  let fileBId = 0;
  let emptyBackupDir = '';
  let emptyBackupFile = '';
  let backupWithOnlyA: BackupManifest;
  let backupWithAB: BackupManifest;

  it('没有库外对象时备份与现在一样：清单为空、不建 blobs 目录、不要求专用卷，核验通过', async () => {
    const noBlobDir = join(workDir, 'backups-empty');
    emptyBackupDir = noBlobDir;
    setBlobStoreForTest(ctx.config, null);
    try {
      const m = await createBackup(ctx.config, noBlobDir, 'empty', new Date('2026-12-04T02:00:00Z'));
      emptyBackupFile = m.file;
      expect(m.verified).toBe(true);
      expect(m.blobCount).toBe(0);
      expect(m.blobBytes).toBe(0);
      expect(m.blobsManifest).toBe(`${m.file}.blobs.json`);
      expect(m.blobDigest).toBe(computeBlobManifestDigest([]));
      expect(m.fingerprintDigest).toBe((await computeFingerprint(ctx.sql)).digest);

      const rawManifest = JSON.parse(await readFile(blobManifestFilePath(join(noBlobDir, m.file)), 'utf8')) as BlobManifestFile;
      expect(parseBlobManifest(rawManifest)).toMatchObject({
        algorithm: BLOB_MANIFEST_ALGORITHM,
        backup: m.file,
        objects: [],
        digest: computeBlobManifestDigest([]),
      });
      await expect(stat(join(noBlobDir, 'blobs'))).rejects.toThrow();

      const verify = await verifyBackup(ctx.config, join(noBlobDir, m.file));
      expect(verify.ok, verify.lines.join('\n')).toBe(true);
      expect(verify.lines.join('\n')).toContain('✓ 临时库的对象清单摘要与备份一致（0 个');

      const [row] = await ctx.sql<{ objectCount: number; verified: boolean; digest: string }[]>`
        SELECT object_count, verified, digest FROM blob_manifests WHERE backup = ${m.file}`;
      expect(row).toEqual({ objectCount: 0, verified: true, digest: m.blobDigest });
    } finally {
      setBlobStoreForTest(ctx.config, store);
    }
  }, 120_000);

  it('有库外对象时生成清单与 digest、对象增量拷进 blobs/ 且第二次不重拷、回写 backed_up_at、清单登记后改不了', async () => {
    await setBlobOffloadMode(ctx.sql, store, 'write', ctx.ownerId);
    fileAId = (await uploadTraining(fileA, '跨块合成A.pdf')).fileId;
    backupWithOnlyA = await createBackup(ctx.config, join(workDir, 'backups-only-a'), 'daily', new Date('2026-12-04T02:30:00Z'));
    expect(backupWithOnlyA.verified).toBe(true);
    expect(backupWithOnlyA.blobCount).toBe(1);

    fileBId = (await uploadTraining(fileB, '小文件合成B.pdf')).fileId;

    const t1 = new Date('2026-12-04T03:00:00Z');
    const m1 = await createBackup(ctx.config, backupDir, 'hourly', t1, { hourlyKeepHours: 48, keepDays: 30 });
    backupWithAB = m1;
    expect(m1.verified, m1.verifyError).toBe(true);
    expect(m1.blobCount).toBe(2);
    expect(m1.blobBytes).toBe(fileA.length + fileB.length);
    expect(m1.fingerprintDigest).toBe((await computeFingerprint(ctx.sql)).digest);

    const parsed1 = parseBlobManifest(JSON.parse(await readFile(blobManifestFilePath(join(backupDir, m1.file)), 'utf8')));
    expect(parsed1.objects.map((o) => o.key)).toEqual([keyA, keyB].sort());
    expect(m1.blobDigest).toBe(parsed1.digest);

    // 对象已落盘且内容摘要完全一致
    const destA = blobBackupObjectPath(backupDir, keyA);
    const destB = blobBackupObjectPath(backupDir, keyB);
    expect(sha(await readFile(destA))).toBe(shaA);
    expect(sha(await readFile(destB))).toBe(shaB);

    // 活库 blob_manifests 按 hourly 保留 48h 登记且受不可改触发器保护；blob_objects.backed_up_at 已回写
    const [mRow] = await ctx.sql<{ objectCount: number; totalBytes: number; verified: boolean; expiresAt: string }[]>`
      SELECT object_count, total_bytes, verified, expires_at FROM blob_manifests WHERE backup = ${m1.file}`;
    expect(mRow!.objectCount).toBe(2);
    expect(mRow!.totalBytes).toBe(fileA.length + fileB.length);
    expect(mRow!.verified).toBe(true);
    expect(Date.parse(mRow!.expiresAt) - t1.getTime()).toBe(48 * 3600_000);
    await expect(ctx.sql`UPDATE blob_manifests SET digest = ${'0'.repeat(64)} WHERE backup = ${m1.file}`).rejects.toThrow('备份的对象清单写下以后不能改');

    const backedRows = await ctx.sql<{ key: string; backedUpAt: string | null }[]>`
      SELECT key, backed_up_at FROM blob_objects WHERE key IN (${keyA}, ${keyB}) ORDER BY key`;
    expect(backedRows.every((r) => r.backedUpAt !== null)).toBe(true);

    // 把备份盘上对象 mtime 往前拨 1 小时后跑第二次备份：已在且长度摘要对得上，不重拷（mtime 与 inode 均不变）
    const oldTime = new Date('2026-12-04T02:00:00Z');
    await utimes(destA, oldTime, oldTime);
    const stBefore = await stat(destA);
    const m2 = await createBackup(ctx.config, backupDir, 'daily', new Date('2026-12-04T04:05:00Z'), { hourlyKeepHours: 48, keepDays: 30 });
    expect(m2.verified).toBe(true);
    const stAfter = await stat(destA);
    expect(stAfter.ino).toBe(stBefore.ino);
    expect(stAfter.mtimeMs).toBe(stBefore.mtimeMs);
  }, 120_000);

  it('对象丢了 / 坏了 / 没挂卷：备份文件照留，但 verified=false 并列出缺哪些', async () => {
    // 1. 源对象缺失
    const dirMissing = join(workDir, 'backups-missing');
    const savedA = await readFile(store.pathOf(keyA));
    await rm(store.pathOf(keyA));
    try {
      const m = await createBackup(ctx.config, dirMissing, 'missing', new Date('2026-12-04T05:00:00Z'));
      expect(m.verified).toBe(false);
      expect(m.missingBlobs).toEqual([{ key: keyA, reason: 'missing' }]);
      expect(m.verifyError).toContain(keyA);
      expect((await stat(join(dirMissing, m.file))).isFile()).toBe(true);
      const [row] = await ctx.sql<{ verified: boolean }[]>`SELECT verified FROM blob_manifests WHERE backup = ${m.file}`;
      expect(row!.verified).toBe(false);
    } finally {
      await writeFile(store.pathOf(keyA), savedA);
    }

    // 2. 源对象字节损坏
    const dirCorrupt = join(workDir, 'backups-corrupt');
    const broken = Buffer.from(savedA);
    broken[100] = broken[100]! ^ 0xff;
    await writeFile(store.pathOf(keyA), broken);
    try {
      const m = await createBackup(ctx.config, dirCorrupt, 'corrupt', new Date('2026-12-04T05:01:00Z'));
      expect(m.verified).toBe(false);
      expect(m.missingBlobs).toEqual([{ key: keyA, reason: 'corrupt' }]);
    } finally {
      await writeFile(store.pathOf(keyA), savedA);
    }

    // 3. 专用卷不可用（未挂载/故障）
    const dirUnavail = join(workDir, 'backups-unavail');
    store.faults.unavailable = true;
    try {
      const m = await createBackup(ctx.config, dirUnavail, 'unavail', new Date('2026-12-04T05:02:00Z'));
      expect(m.verified).toBe(false);
      expect(m.missingBlobs?.map((x) => x.key).sort()).toEqual([keyA, keyB].sort());
      expect(m.missingBlobs?.every((x) => x.reason === 'simulated')).toBe(true);
    } finally {
      store.faults.unavailable = false;
    }
  }, 120_000);

  it('恢复：缺对象时 verifyBackup 与 verifyBackupBlobs 均拒绝并列出；对象齐时恢复到空目录，权限、Range、摘要与已删附件全部恢复', async () => {
    const dumpPath = join(backupDir, backupWithAB.file);
    // 拿掉备份目录里的一个对象：verifyBackup 与 verifyBackupBlobs 都报出它、不放行
    const destB = blobBackupObjectPath(backupDir, keyB);
    const backupBBytes = await readFile(destB);
    await rm(destB);
    try {
      const vb = await verifyBackupBlobs(dumpPath);
      expect(vb.ok).toBe(false);
      expect(vb.missing).toEqual([{ key: keyB, reason: 'missing' }]);
      expect(vb.lines.join('\n')).toContain(keyB);

      const vr = await verifyBackup(ctx.config, dumpPath);
      expect(vr.ok).toBe(false);
      expect(vr.lines.join('\n')).toContain(keyB);
    } finally {
      await writeFile(destB, backupBBytes);
    }

    // 演练核验通过
    const okVerify = await verifyBackup(ctx.config, dumpPath);
    expect(okVerify.ok, okVerify.lines.join('\n')).toBe(true);
    expect(okVerify.lines.join('\n')).toContain('✓ 临时库的对象清单摘要与备份一致');

    // 模拟在原库下架文件 B 并从原库外卷移除 B（旧备份仍带激活状态与完整 B），再把备份恢复到一个全新空库 + 全新空目录
    const detailB = (await api(ctx.app, ctx.owner, 'GET', `/api/admin/training/files/${fileBId}`)).body as {
      file: { title: string; description: string; folderId: number; sort: number; version: number };
    };
    const unpub = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/files/${fileBId}`, {
      title: detailB.file.title,
      description: detailB.file.description,
      folderId: detailB.file.folderId,
      active: false,
      sort: detailB.file.sort,
      version: detailB.file.version,
    });
    expect(unpub.status, JSON.stringify(unpub.body)).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/training/files/${fileBId}/content`, headers: { cookie: ctx.clerk } })).statusCode).toBe(404);

    const restoredDbName = `yuzu_test_s3_restore_${Date.now()}`;
    const emptyBlobDir = join(workDir, 'restored-empty-blobs');
    await mkdir(emptyBlobDir, { recursive: true });
    await ctx.sql.unsafe(`CREATE DATABASE "${restoredDbName}"`);
    const u = new URL(ctx.config.databaseUrl);
    u.pathname = `/${restoredDbName}`;
    const restoredSql = createSql(u.toString(), { max: 4 });
    const restoredConfig = { ...ctx.config, databaseUrl: u.toString(), blobDir: emptyBlobDir };
    const restoredStore = new FsBlobStore({ kind: 'sim', dir: emptyBlobDir });
    setBlobStoreForTest(restoredConfig, restoredStore);

    try {
      await execFileAsync('pg_restore', ['--no-owner', '--exit-on-error', '-d', u.toString(), dumpPath]);
      // 先验证 B9 专用卷防护：空目录未放标记 / 错实例标记 / 与系统盘同设备 / 空间不足全部拒绝，绝不往系统盘拷文件
      const plainConfig = { ...ctx.config, databaseUrl: u.toString(), blobDir: emptyBlobDir };
      const separateProbe: VolumeProbe = {
        device: async (p) => (p === '/' ? 1 : 2),
        space: async () => ({ free: 20 * 1024 ** 3, total: 100 * 1024 ** 3 }),
      };
      const lowSpaceProbe: VolumeProbe = {
        device: async (p) => (p === '/' ? 1 : 2),
        space: async () => ({ free: 100 * 1024 ** 2, total: 100 * 1024 ** 3 }),
      };

      // 1) 未挂卷 / 无标记文件：verify-blobs --check-dest 与 restore-blobs 均拒绝，不写任何对象
      const preNoMarker = await verifyBackupBlobs(dumpPath, { allowOnlineConfig: plainConfig, checkDestConfig: plainConfig });
      expect(preNoMarker.ok).toBe(false);
      expect(preNoMarker.lines.join('\n')).toContain('marker_missing');
      const resNoMarker = await restoreBackupBlobs(dumpPath, plainConfig, { sql: restoredSql });
      expect(resNoMarker.ok).toBe(false);
      expect(resNoMarker.copied).toEqual([]);
      expect(resNoMarker.missing.every((m) => m.reason === 'marker_missing')).toBe(true);
      expect(await readdir(emptyBlobDir)).toEqual([]);

      // 2) 错实例标记：拒绝
      await writeFile(join(emptyBlobDir, BLOB_VOLUME_MARKER), JSON.stringify({ instance: 'prod', volume: 'wrong-vol' }));
      const resWrongInst = await restoreBackupBlobs(dumpPath, plainConfig, { sql: restoredSql, volume: { probe: separateProbe } });
      expect(resWrongInst.ok).toBe(false);
      expect(resWrongInst.copied).toEqual([]);
      expect(resWrongInst.missing.every((m) => m.reason === 'marker_mismatch')).toBe(true);

      // 3) 正确标记但在同一设备（模拟挂载点在系统盘、专用卷没挂上）：必须拒绝 same_device
      await writeFile(join(emptyBlobDir, BLOB_VOLUME_MARKER), JSON.stringify({ instance: plainConfig.instance, volume: 'test-vol-restore' }));
      const resSameDev = await restoreBackupBlobs(dumpPath, plainConfig, {
        sql: restoredSql,
        volume: { probe: { device: async () => 1, space: separateProbe.space } },
      });
      expect(resSameDev.ok).toBe(false);
      expect(resSameDev.copied).toEqual([]);
      expect(resSameDev.missing.every((m) => m.reason === 'same_device')).toBe(true);

      // 4) 剩余空间不足：必须拒绝 low_space
      const resLowSpace = await restoreBackupBlobs(dumpPath, plainConfig, { sql: restoredSql, volume: { probe: lowSpaceProbe } });
      expect(resLowSpace.ok).toBe(false);
      expect(resLowSpace.copied).toEqual([]);
      expect(resLowSpace.missing.every((m) => m.reason === 'low_space')).toBe(true);

      // 5) 专用卷满足全部 B9 防护：verify-blobs --check-dest 与 restore-blobs 均通过，通过 FsBlobStore.put 原子拷入并读回校验
      const preOk = await verifyBackupBlobs(dumpPath, { allowOnlineConfig: plainConfig, checkDestConfig: plainConfig, volume: { probe: separateProbe } });
      expect(preOk.ok, preOk.lines.join('\n')).toBe(true);
      const res1 = await restoreBackupBlobs(dumpPath, plainConfig, { sql: restoredSql, volume: { probe: separateProbe } });
      expect(res1.ok, res1.lines.join('\n')).toBe(true);
      expect(res1.copied.sort()).toEqual([keyA, keyB].sort());
      expect(res1.skipped).toEqual([]);
      // 再次执行：已有且对得上的全部跳过
      const res2 = await restoreBackupBlobs(dumpPath, plainConfig, { sql: restoredSql, volume: { probe: separateProbe } });
      expect(res2.ok).toBe(true);
      expect(res2.copied).toEqual([]);
      expect(res2.skipped.sort()).toEqual([keyA, keyB].sort());

      // 启动应用核对：未登录 401 鉴权照旧、整份摘要对、跨块 Range/206 对、已下架的文件 B 随旧备份恢复成对店员可见且摘要一致
      const app = await buildApp(restoredSql, restoredConfig);
      try {
        const unauth = await app.inject({ method: 'GET', url: `/api/training/files/${fileAId}/content` });
        expect(unauth.statusCode).toBe(401);

        const clerkCookie = await login(app, 'clerk');
        const wholeA = await app.inject({ method: 'GET', url: `/api/training/files/${fileAId}/content`, headers: { cookie: clerkCookie } });
        expect(wholeA.statusCode).toBe(200);
        expect(sha(wholeA.rawPayload)).toBe(shaA);

        const start = TRAINING_CHUNK_BYTES - 16;
        const end = TRAINING_CHUNK_BYTES + 31;
        const rangedA = await app.inject({
          method: 'GET',
          url: `/api/training/files/${fileAId}/content`,
          headers: { cookie: clerkCookie, range: `bytes=${start}-${end}` },
        });
        expect(rangedA.statusCode).toBe(206);
        expect(rangedA.headers['content-range']).toBe(`bytes ${start}-${end}/${fileA.length}`);
        expect(sha(rangedA.rawPayload)).toBe(sha(fileA.subarray(start, end + 1)));

        const wholeB = await app.inject({ method: 'GET', url: `/api/training/files/${fileBId}/content`, headers: { cookie: clerkCookie } });
        expect(wholeB.statusCode).toBe(200);
        expect(sha(wholeB.rawPayload)).toBe(shaB);
      } finally {
        await app.close();
      }
    } finally {
      await restoredSql.end({ timeout: 5 });
      await ctx.sql.unsafe(`DROP DATABASE IF EXISTS "${restoredDbName}" WITH (FORCE)`);
    }
  }, 120_000);

  it('清理：删过期备份时一并删 .blobs.json，且 blobs/ 只删所有保留清单都不再引用的对象（保留清单损坏时不误删）', async () => {
    const pruneDir = join(workDir, 'backups-prune');
    await mkdir(pruneDir, { recursive: true });
    // 旧 hourly 引用 A+B（过期），保留的 daily 只引用 A
    const oldHourly = 'yuzu-20261201-010000-hourly.dump';
    const keepDaily = 'yuzu-20261204-060000-daily.dump';
    await copyFile(join(backupDir, backupWithAB.file), join(pruneDir, oldHourly));
    await copyFile(join(backupDir, `${backupWithAB.file}.json`), join(pruneDir, `${oldHourly}.json`));
    await copyFile(blobManifestFilePath(join(backupDir, backupWithAB.file)), blobManifestFilePath(join(pruneDir, oldHourly)));

    const onlyADir = join(workDir, 'backups-only-a');
    await copyFile(join(onlyADir, backupWithOnlyA.file), join(pruneDir, keepDaily));
    await copyFile(join(onlyADir, `${backupWithOnlyA.file}.json`), join(pruneDir, `${keepDaily}.json`));
    await copyFile(blobManifestFilePath(join(onlyADir, backupWithOnlyA.file)), blobManifestFilePath(join(pruneDir, keepDaily)));

    for (const k of [keyA, keyB]) {
      const dst = blobBackupObjectPath(pruneDir, k);
      await mkdir(join(dst, '..'), { recursive: true });
      await copyFile(blobBackupObjectPath(backupDir, k), dst);
    }

    const oldTs = new Date('2026-12-01T01:00:00Z');
    const keepTs = new Date('2026-12-04T06:00:00Z');
    await utimes(join(pruneDir, oldHourly), oldTs, oldTs);
    await utimes(blobBackupObjectPath(pruneDir, keyA), oldTs, oldTs);
    await utimes(blobBackupObjectPath(pruneDir, keyB), oldTs, oldTs);
    await utimes(join(pruneDir, keepDaily), keepTs, keepTs);

    const pruned = await pruneBackups(pruneDir, { hourlyKeepHours: 48, keepDays: 30 }, Date.parse('2026-12-04T10:00:00Z'));
    expect(pruned.backups).toEqual([oldHourly]);
    expect(pruned.blobs).toEqual([keyB]);
    await expect(stat(blobManifestFilePath(join(pruneDir, oldHourly)))).rejects.toThrow();
    await expect(stat(blobBackupObjectPath(pruneDir, keyB))).rejects.toThrow();
    expect(sha(await readFile(blobBackupObjectPath(pruneDir, keyA)))).toBe(shaA);

    // 保留清单损坏时安全兜底：不删任何 blobs/ 对象
    await writeFile(blobManifestFilePath(join(pruneDir, keepDaily)), '{corrupt json');
    const safePrune = await pruneBackups(pruneDir, { hourlyKeepHours: 48, keepDays: 30 }, Date.parse('2026-12-05T10:00:00Z'));
    expect(safePrune.blobs).toEqual([]);
    expect(sha(await readFile(blobBackupObjectPath(pruneDir, keyA)))).toBe(shaA);
  }, 120_000);

  it('并发串行：手动备份复用旧对象并发布时，与并发 pruneBackups 通过备份目录锁串行化，绝不误删新备份刚复用的对象', async () => {
    const raceDir = join(workDir, 'backups-prune-race');
    await mkdir(raceDir, { recursive: true });
    const oldHourly = 'yuzu-20261201-010000-hourly.dump';
    const newManual = 'yuzu-20261204-090000-manual.dump';
    await copyFile(join(backupDir, backupWithAB.file), join(raceDir, oldHourly));
    await copyFile(join(backupDir, `${backupWithAB.file}.json`), join(raceDir, `${oldHourly}.json`));
    await copyFile(blobManifestFilePath(join(backupDir, backupWithAB.file)), blobManifestFilePath(join(raceDir, oldHourly)));
    for (const k of [keyA, keyB]) {
      const dst = blobBackupObjectPath(raceDir, k);
      await mkdir(join(dst, '..'), { recursive: true });
      await copyFile(blobBackupObjectPath(backupDir, k), dst);
    }
    const oldTs = new Date('2026-12-01T01:00:00Z');
    await utimes(join(raceDir, oldHourly), oldTs, oldTs);
    await utimes(blobBackupObjectPath(raceDir, keyA), oldTs, oldTs);
    await utimes(blobBackupObjectPath(raceDir, keyB), oldTs, oldTs);

    const onlyADir = join(workDir, 'backups-only-a');
    let pruneStarted = false;
    let pruneFinishedDuringPublish = false;
    let prunePromise: Promise<{ backups: string[]; blobs: string[] }> | null = null;

    await withBackupDirLock(raceDir, async () => {
      // 在备份发布持锁期间启动并发 pruneBackups：它必须阻塞等待锁释放，不能提前按旧目录列表删掉 keyA
      pruneStarted = true;
      prunePromise = pruneBackups(raceDir, { hourlyKeepHours: 48, keepDays: 30 }, Date.parse('2026-12-04T10:00:00Z')).then((res) => {
        pruneFinishedDuringPublish = true;
        return res;
      });
      await new Promise((r) => setTimeout(r, 150));
      expect(pruneFinishedDuringPublish).toBe(false);

      // 锁内发布复用 keyA 的新手动备份（.blobs.json + .json + .dump），mtime 为当前
      const newTs = new Date('2026-12-04T09:00:00Z');
      await copyFile(blobManifestFilePath(join(onlyADir, backupWithOnlyA.file)), blobManifestFilePath(join(raceDir, newManual)));
      await copyFile(join(onlyADir, `${backupWithOnlyA.file}.json`), join(raceDir, `${newManual}.json`));
      await copyFile(join(onlyADir, backupWithOnlyA.file), join(raceDir, newManual));
      await utimes(join(raceDir, newManual), newTs, newTs);
    });

    expect(pruneStarted).toBe(true);
    const pruned = await prunePromise!;
    expect(pruned.backups).toEqual([oldHourly]);
    expect(pruned.blobs).toEqual([keyB]);
    // keyA 被新手动备份复用，必须完好保留；keyB 不再被任何保留清单引用，被清理
    expect(sha(await readFile(blobBackupObjectPath(raceDir, keyA)))).toBe(shaA);
    await expect(stat(blobBackupObjectPath(raceDir, keyB))).rejects.toThrow();
    const verifyNew = await verifyBackupBlobs(join(raceDir, newManual));
    expect(verifyNew.ok, verifyNew.lines.join('\n')).toBe(true);

    // 过期锁并发回收竞态回归：预先构造过期锁 owner-stale，模拟 4 个并发抢锁者与延迟旧回收操作，严禁出现两个并发持锁者
    const staleLockDir = join(raceDir, '.yuzu-backup-blobs.lock');
    const staleOwner = join(staleLockDir, 'owner-00000000-0000-0000-0000-000000000000');
    await mkdir(staleLockDir, { recursive: true });
    await writeFile(staleOwner, '00000000-0000-0000-0000-000000000000\n0\n');
    const expiredTs = new Date(Date.now() - 3600_000);
    await utimes(staleOwner, expiredTs, expiredTs);

    let active = 0;
    let maxConcurrent = 0;
    let ran = 0;
    await Promise.all(
      [0, 1, 2, 3].map((idx) =>
        withBackupDirLock(
          raceDir,
          async () => {
            active++;
            maxConcurrent = Math.max(maxConcurrent, active);
            if (idx === 0) {
              // 模拟另一进程按旧 stat 延迟执行回收：旧文件名 unlink 得 ENOENT，rmdir 非空锁目录得 ENOTEMPTY，不能破坏当前新锁
              await expect(unlink(staleOwner)).rejects.toMatchObject({ code: 'ENOENT' });
              await expect(rmdir(staleLockDir)).rejects.toMatchObject({ code: 'ENOTEMPTY' });
            }
            await new Promise((r) => setTimeout(r, 40));
            ran++;
            active--;
          },
          { staleMs: 500, pollMs: 10 },
        ),
      ),
    );
    expect(ran).toBe(4);
    expect(maxConcurrent).toBe(1);
    await expect(stat(staleLockDir)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 120_000);

  it('旧备份（没有 .blobs.json）照旧能核验与恢复；但 .json 声明了清单却缺 .blobs.json 时拒绝', async () => {
    const legacyDir = join(workDir, 'backups-legacy');
    await mkdir(legacyDir, { recursive: true });
    const dumpFile = join(legacyDir, emptyBackupFile);
    await copyFile(join(emptyBackupDir, emptyBackupFile), dumpFile);
    await copyFile(join(emptyBackupDir, `${emptyBackupFile}.json`), `${dumpFile}.json`);
    await copyFile(blobManifestFilePath(join(emptyBackupDir, emptyBackupFile)), blobManifestFilePath(dumpFile));

    // 1) .json 声明了 blobsManifest 却把 .blobs.json 删掉 → 必须拒绝
    await rm(blobManifestFilePath(dumpFile));
    const missingManifestVerify = await verifyBackup(ctx.config, dumpFile);
    expect(missingManifestVerify.ok).toBe(false);
    expect(missingManifestVerify.lines.join('\n')).toContain('清单文件不存在');

    // 2) 去掉 .json 中的 S3 清单字段（模拟 S3 以前的旧版备份）→ 照旧能核验与恢复到空库
    const savedJson = JSON.parse(await readFile(`${dumpFile}.json`, 'utf8')) as BackupManifest;
    const legacyJson: BackupManifest = {
      file: savedJson.file,
      label: savedJson.label,
      createdAt: savedJson.createdAt,
      bytes: savedJson.bytes,
      sha256: savedJson.sha256,
      app: savedJson.app,
      verified: savedJson.verified,
      fingerprintDigest: savedJson.fingerprintDigest,
      fingerprint: savedJson.fingerprint,
      checks: savedJson.checks,
    };
    await writeFile(`${dumpFile}.json`, `${JSON.stringify(legacyJson, null, 2)}\n`);
    expect((await verifyBackupBlobs(dumpFile)).ok).toBe(true);
    const legacyVerify = await verifyBackup(ctx.config, dumpFile);
    expect(legacyVerify.ok, legacyVerify.lines.join('\n')).toBe(true);

    const legacyDbName = `yuzu_test_s3_legacy_${Date.now()}`;
    await ctx.sql.unsafe(`CREATE DATABASE "${legacyDbName}"`);
    const u = new URL(ctx.config.databaseUrl);
    u.pathname = `/${legacyDbName}`;
    const legacySql = createSql(u.toString(), { max: 2 });
    try {
      await execFileAsync('pg_restore', ['--no-owner', '--exit-on-error', '-d', u.toString(), dumpFile]);
      const legacyRestore = await restoreBackupBlobs(dumpFile, { ...ctx.config, blobDir: null }, { sql: legacySql });
      expect(legacyRestore.ok, legacyRestore.lines.join('\n')).toBe(true);
    } finally {
      await legacySql.end({ timeout: 5 });
      await ctx.sql.unsafe(`DROP DATABASE IF EXISTS "${legacyDbName}" WITH (FORCE)`);
    }
  }, 120_000);
});

describe('运维脚本：restore.sh 正式环境当面确认与前置清单拦截；offsite-copy.sh 增量上传', () => {
  it('restore.sh：APP_ENV=production 拒绝用 YUZU_RESTORE_CONFIRM=yes 绕过；缺对象时在动库之前拒绝', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'yuzu-restore-sh-'));
    try {
      await mkdir(join(sandbox, 'scripts/lib'), { recursive: true });
      await mkdir(join(sandbox, 'bin'), { recursive: true });
      await copyFile('scripts/restore.sh', join(sandbox, 'scripts/restore.sh'));
      await copyFile('scripts/lib/common.sh', join(sandbox, 'scripts/lib/common.sh'));
      await chmod(join(sandbox, 'scripts/restore.sh'), 0o755);

      const dumpPath = join(sandbox, 'yuzu-20261204-080000-manual.dump');
      await writeFile(dumpPath, 'fake-dump');
      const dumpSha = sha(Buffer.from('fake-dump'));
      const missingKey = blobKey('training', 'a'.repeat(64));
      const blobsManifest: BlobManifestFile = {
        algorithm: BLOB_MANIFEST_ALGORITHM,
        backup: 'yuzu-20261204-080000-manual.dump',
        createdAt: '2026-12-04T08:00:00.000Z',
        objects: [{ domain: 'training', key: missingKey, size: 4, sha256: 'a'.repeat(64) }],
        digest: computeBlobManifestDigest([{ domain: 'training', key: missingKey, size: 4, sha256: 'a'.repeat(64) }]),
      };
      await writeFile(`${dumpPath}.json`, `${JSON.stringify({ file: 'yuzu-20261204-080000-manual.dump', sha256: dumpSha, blobsManifest: 'yuzu-20261204-080000-manual.dump.blobs.json' }, null, 2)}\n`);
      await writeFile(`${dumpPath}.blobs.json`, `${JSON.stringify(blobsManifest, null, 2)}\n`);
      await writeFile(join(sandbox, '.env'), 'APP_ENV=production\nYUZU_INSTANCE=prod\n');

      // 假 docker：记录被调用的参数，并按环境变量控制 verify-blobs 是否通过
      const logFile = join(sandbox, 'docker.log');
      await writeFile(
        join(sandbox, 'bin/docker'),
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${logFile}"
if [[ "$*" == *"verify-blobs"* ]]; then
  if [[ "\${MOCK_BLOBS_OK:-0}" == "1" ]]; then
    echo "✓ 模拟对象清单通过"
    exit 0
  fi
  echo "✗ 缺失对象：${missingKey}" >&2
  exit 1
fi
exit 0
`,
      );
      await chmod(join(sandbox, 'bin/docker'), 0o755);

      const baseEnv = { ...process.env, PATH: `${join(sandbox, 'bin')}:${process.env.PATH ?? ''}`, YUZU_RESTORE_CONFIRM: 'yes' };
      // 1) 缺对象时：直接拒绝，不动库、也不进入恢复
      const blocked = spawnSync('bash', [join(sandbox, 'scripts/restore.sh'), dumpPath], {
        cwd: sandbox,
        env: { ...baseEnv, MOCK_BLOBS_OK: '0' },
        input: 'RESTORE-PRODUCTION\n',
        encoding: 'utf8',
      });
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toContain(missingKey);
      expect(blocked.stderr).toContain('不恢复');
      const calls1 = await readFile(logFile, 'utf8');
      expect(calls1).toContain('verify-blobs');
      expect(calls1).not.toContain('pg_restore');

      // 2) 对象齐但在正式环境只给 YUZU_RESTORE_CONFIRM=yes、不输入 RESTORE-PRODUCTION → 取消，绝不绕过
      await writeFile(logFile, '');
      const refusedProd = spawnSync('bash', [join(sandbox, 'scripts/restore.sh'), dumpPath], {
        cwd: sandbox,
        env: { ...baseEnv, MOCK_BLOBS_OK: '1' },
        input: 'RESTORE\n',
        encoding: 'utf8',
      });
      expect(refusedProd.status).not.toBe(0);
      expect(refusedProd.stdout + refusedProd.stderr).toContain('已取消');
      const calls2 = await readFile(logFile, 'utf8');
      expect(calls2).not.toContain('stop app backup');
      expect(calls2).not.toContain('pg_restore');
    } finally {
      await rm(sandbox, { recursive: true, force: true });
    }
  });

  it('offsite-copy.sh（方案 a）：先增量加密传 blobs/<key>.age，再传 .blobs.json / .json / .dump；第二次不重传；缺对象时拒绝上传 .dump', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'yuzu-offsite-s3-'));
    try {
      await mkdir(join(sandbox, 'scripts/lib'), { recursive: true });
      await mkdir(join(sandbox, 'bin'), { recursive: true });
      await mkdir(join(sandbox, 'backups/blobs'), { recursive: true });
      await mkdir(join(sandbox, 'remote'), { recursive: true });
      await copyFile('scripts/offsite-copy.sh', join(sandbox, 'scripts/offsite-copy.sh'));
      await copyFile('scripts/lib/common.sh', join(sandbox, 'scripts/lib/common.sh'));
      await chmod(join(sandbox, 'scripts/offsite-copy.sh'), 0o755);

      const sshKey = join(sandbox, 'id_test');
      await writeFile(sshKey, 'dummy-key');
      await writeFile(
        join(sandbox, '.env'),
        `BACKUP_DIR=${join(sandbox, 'backups')}\nOFFSITE_TARGET=yuzubackup@mock\nAGE_RECIPIENT=age1testrecipient000000000000000000000000000000000000000000000\nOFFSITE_SSH_KEY=${sshKey}\n`,
      );

      // 假 age：直接复制（前缀标记 AGE:）
      await writeFile(
        join(sandbox, 'bin/age'),
        `#!/usr/bin/env bash
set -euo pipefail
out=""
src=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -r) shift 2 ;;
    -o) out="$2"; shift 2 ;;
    *) src="$1"; shift ;;
  esac
done
printf 'AGE:' > "$out"
cat "$src" >> "$out"
`,
      );
      await chmod(join(sandbox, 'bin/age'), 0o755);

      // 假 sftp：把批处理命令执行到 sandbox/remote 目录，并记录每次上传的 put 目标
      const remoteDir = join(sandbox, 'remote');
      const sftpLog = join(sandbox, 'sftp.log');
      await writeFile(
        join(sandbox, 'bin/sftp'),
        `#!/usr/bin/env bash
set -euo pipefail
REMOTE="${remoteDir}"
while IFS= read -r line; do
  line=$(printf '%s' "$line" | tr -d '"')
  case "$line" in
    "ls -1")
      ls -1 "$REMOTE"
      ;;
    "ls -1 "*)
      target=\${line#ls -1 }
      [[ -e "$REMOTE/$target" ]] || exit 1
      echo "$target"
      ;;
    "-mkdir "*)
      dir=\${line#-mkdir }
      mkdir -p "$REMOTE/$dir" || true
      ;;
    "put "*)
      rest=\${line#put }
      src=\${rest%% *}
      dst=\${rest#* }
      printf 'PUT %s\\n' "$dst" >> "${sftpLog}"
      cp "$src" "$REMOTE/$dst"
      ;;
    "rename "*)
      rest=\${line#rename }
      a=\${rest%% *}
      b=\${rest#* }
      mv "$REMOTE/$a" "$REMOTE/$b"
      ;;
  esac
done
`,
      );
      await chmod(join(sandbox, 'bin/sftp'), 0o755);

      const content1 = Buffer.from('synthetic-blob-1');
      const h1 = sha(content1);
      const k1 = blobKey('training', h1);
      const blobPath1 = blobBackupObjectPath(join(sandbox, 'backups'), k1);
      await mkdir(join(blobPath1, '..'), { recursive: true });
      await writeFile(blobPath1, content1);

      const d1 = join(sandbox, 'backups/yuzu-20261204-090000-hourly.dump');
      await writeFile(d1, 'dump-1');
      await writeFile(`${d1}.json`, JSON.stringify({ file: 'yuzu-20261204-090000-hourly.dump', sha256: sha(Buffer.from('dump-1')), blobsManifest: 'yuzu-20261204-090000-hourly.dump.blobs.json' }));
      const bm1 = {
        algorithm: BLOB_MANIFEST_ALGORITHM,
        backup: 'yuzu-20261204-090000-hourly.dump',
        createdAt: '2026-12-04T09:00:00.000Z',
        objects: [{ domain: 'training', key: k1, size: content1.length, sha256: h1 }],
        digest: computeBlobManifestDigest([{ domain: 'training', key: k1, size: content1.length, sha256: h1 }]),
      };
      await writeFile(`${d1}.blobs.json`, `${JSON.stringify(bm1, null, 2)}\n`);

      const env = { ...process.env, PATH: `${join(sandbox, 'bin')}:${process.env.PATH ?? ''}` };
      const run1 = spawnSync('bash', [join(sandbox, 'scripts/offsite-copy.sh')], { cwd: sandbox, env, encoding: 'utf8' });
      expect(run1.status, run1.stdout + run1.stderr).toBe(0);
      expect((await stat(join(remoteDir, `blobs/${k1}.age`))).isFile()).toBe(true);
      expect((await stat(join(remoteDir, 'yuzu-20261204-090000-hourly.dump.blobs.json.age'))).isFile()).toBe(true);
      expect((await stat(join(remoteDir, 'yuzu-20261204-090000-hourly.dump.age'))).isFile()).toBe(true);

      // 第二份备份仍引用 k1：k1 增量跳过不再重传
      const d2 = join(sandbox, 'backups/yuzu-20261204-100000-hourly.dump');
      await writeFile(d2, 'dump-2');
      await writeFile(`${d2}.json`, JSON.stringify({ file: 'yuzu-20261204-100000-hourly.dump', sha256: sha(Buffer.from('dump-2')), blobsManifest: 'yuzu-20261204-100000-hourly.dump.blobs.json' }));
      await writeFile(`${d2}.blobs.json`, `${JSON.stringify({ ...bm1, backup: 'yuzu-20261204-100000-hourly.dump' }, null, 2)}\n`);
      await writeFile(sftpLog, '');
      const run2 = spawnSync('bash', [join(sandbox, 'scripts/offsite-copy.sh')], { cwd: sandbox, env, encoding: 'utf8' });
      expect(run2.status, run2.stdout + run2.stderr).toBe(0);
      const puts2 = await readFile(sftpLog, 'utf8');
      expect(puts2).not.toContain(`blobs/${k1}`);
      expect(puts2).toContain('yuzu-20261204-100000-hourly.dump.blobs.json.age.part');
      expect(puts2).toContain('yuzu-20261204-100000-hourly.dump.age.part');

      // 第三份备份引用了本地缺失的对象 kMissing：必须失败且绝不上传该份 .dump.age
      const kMissing = blobKey('training', 'b'.repeat(64));
      const d3 = join(sandbox, 'backups/yuzu-20261204-110000-hourly.dump');
      await writeFile(d3, 'dump-3');
      await writeFile(`${d3}.json`, JSON.stringify({ file: 'yuzu-20261204-110000-hourly.dump', sha256: sha(Buffer.from('dump-3')), blobsManifest: 'yuzu-20261204-110000-hourly.dump.blobs.json' }));
      await writeFile(
        `${d3}.blobs.json`,
        `${JSON.stringify(
          {
            algorithm: BLOB_MANIFEST_ALGORITHM,
            backup: 'yuzu-20261204-110000-hourly.dump',
            createdAt: '2026-12-04T11:00:00.000Z',
            objects: [{ domain: 'training', key: kMissing, size: 8, sha256: 'b'.repeat(64) }],
            digest: computeBlobManifestDigest([{ domain: 'training', key: kMissing, size: 8, sha256: 'b'.repeat(64) }]),
          },
          null,
          2,
        )}\n`,
      );
      const run3 = spawnSync('bash', [join(sandbox, 'scripts/offsite-copy.sh')], { cwd: sandbox, env, encoding: 'utf8' });
      expect(run3.status).not.toBe(0);
      expect(await readdir(remoteDir)).not.toContain('yuzu-20261204-110000-hourly.dump.age');

      // 第四份备份引用了内容被篡改的本地对象 kCorrupt：必须核对摘要并拒绝上传
      const hCorrupt = 'c'.repeat(64);
      const kCorrupt = blobKey('training', hCorrupt);
      const corruptPath = blobBackupObjectPath(join(sandbox, 'backups'), kCorrupt);
      await mkdir(join(corruptPath, '..'), { recursive: true });
      await writeFile(corruptPath, 'tampered-bytes');
      const d4 = join(sandbox, 'backups/yuzu-20261204-120000-hourly.dump');
      await writeFile(d4, 'dump-4');
      const objs4 = [{ domain: 'training' as const, key: kCorrupt, size: 14, sha256: hCorrupt }];
      const digest4 = computeBlobManifestDigest(objs4);
      await writeFile(
        `${d4}.json`,
        JSON.stringify({
          file: 'yuzu-20261204-120000-hourly.dump',
          sha256: sha(Buffer.from('dump-4')),
          blobsManifest: 'yuzu-20261204-120000-hourly.dump.blobs.json',
          blobCount: 1,
          blobDigest: digest4,
        }),
      );
      await writeFile(
        `${d4}.blobs.json`,
        `${JSON.stringify({ algorithm: BLOB_MANIFEST_ALGORITHM, backup: 'yuzu-20261204-120000-hourly.dump', createdAt: '2026-12-04T12:00:00.000Z', objects: objs4, digest: digest4 }, null, 2)}\n`,
      );
      const run4 = spawnSync('bash', [join(sandbox, 'scripts/offsite-copy.sh')], { cwd: sandbox, env, encoding: 'utf8' });
      expect(run4.status).not.toBe(0);
      expect(await readdir(remoteDir)).not.toContain('yuzu-20261204-120000-hourly.dump.age');
    } finally {
      await rm(sandbox, { recursive: true, force: true });
    }
  });
});

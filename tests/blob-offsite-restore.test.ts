// 附件存到库外 S5（QM14，docs/BLOB_OFFLOAD.md 第 4.9 节、docs/BLOB_OFFLOAD_S3_S7.md 第 6 节）：
// 隔离库全链路集成验收：
//   1) BLOB_OFFSITE_REQUIRE_KEY_CHECK=true 密钥门禁：缺公钥、误填私钥、公钥与私钥不配对时 createBackup 标 verified=false；
//      默认关（false）时行为与 S3/S4 一致；
//   2) 增量 age 加密上传（含 --include-dumps）到模拟 OSS，确认远端全是密文不含明文；
//   3) 模拟灾难丢失（删除原始备份目录与原始专用卷目录），在一块全新空盘上仅凭「异地密文 + 离线 age 私钥」完整拉回解密、
//      经 verifyBackup（含临时库恢复、指纹、清单 digest、自检与远端密文可解开校验）以及经 B9 专用卷防护写回全新空专用卷，
//      所有培训文件摘要、整份读与 Range/206 字节全部一致。

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newTrainingUploadKey } from '../src/shared/training';
import { generateAgeKeyPair, parseAgeIdentity, parseAgeRecipient } from '../src/server/lib/age-x25519';
import { BLOB_VOLUME_MARKER, FsBlobStore, openLocalBlobStore, setBlobStoreForTest, type VolumeProbe } from '../src/server/lib/blob-store';
import { SimOffsiteStore } from '../src/server/lib/oss-client';
import { setBlobOffloadMode } from '../src/server/modules/blobs';
import { createBackup, verifyBackup } from '../src/server/ops/backup';
import { offsiteBlobKey, offsiteDumpKey, pullOffsiteBlobs, pushOffsiteBlobs } from '../src/server/ops/blob-offsite';
import { api, setup, type TestContext } from './helpers';

const dirs: string[] = [];
async function tempDir(prefix: string): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function syntheticPdf(size: number, marker: string, seed: number): Buffer {
  const b = Buffer.alloc(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  const head = Buffer.from(`%PDF-1.4\n% ${marker}\n`, 'utf8');
  head.copy(b, 0);
  return b;
}

async function readAll(stream: AsyncIterable<unknown>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

const okProbe: VolumeProbe = {
  device: async (p) => (p === '/' ? 1 : 2),
  space: async () => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }),
};

describe('S5 异地加密增量副本与空盘灾难恢复（私有 OSS 模拟 + age X25519）', () => {
  let ctx: TestContext;
  let folderId: number;
  let originBlobDir: string;
  let originStore: FsBlobStore;
  const uploaded: { fileId: number; key: string; bytes: Buffer; sha256: string; marker: string }[] = [];

  beforeAll(async () => {
    ctx = await setup();
    originBlobDir = await tempDir('yuzu-s5-origin-blob-');
    originStore = new FsBlobStore({ kind: 'sim', dir: originBlobDir });
    setBlobStoreForTest(ctx.config, originStore);
    await setBlobOffloadMode(ctx.sql, originStore, 'write', ctx.ownerId);

    const folders = await api(ctx.app, ctx.owner, 'GET', '/api/training/folders');
    expect(folders.status).toBe(200);
    const pub = (folders.body as { folders: { id: number; kind: string }[] }).folders.find((f) => f.kind === 'public');
    folderId = pub!.id;

    // 上传两份跨 age 64 KiB STREAM 块边界的合成 PDF（含可检索明文标记，用于断言远端密文绝不含明文）
    for (const spec of [
      { size: 65_536, marker: 'YUZU-SECRET-EXACT-BLOCK-MARKER-1', seed: 101, name: '安全手册v1.pdf' },
      { size: 150_000, marker: 'YUZU-SECRET-MULTI-BLOCK-MARKER-2', seed: 202, name: '服务规范v2.pdf' },
    ]) {
      const content = syntheticPdf(spec.size, spec.marker, spec.seed);
      const start = await api(ctx.app, ctx.owner, 'POST', '/api/admin/training/uploads', {
        clientKey: newTrainingUploadKey(),
        fileName: spec.name,
        mime: 'application/pdf',
        sizeBytes: content.length,
      });
      expect(start.status).toBe(200);
      const put = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/training/uploads/${start.body.uploadId}/chunks/0`, {
        data: content.toString('base64'),
      });
      expect(put.status).toBe(200);
      const done = await api(ctx.app, ctx.owner, 'POST', `/api/admin/training/uploads/${start.body.uploadId}/complete`, {
        folderId,
        fileId: null,
        title: spec.name,
      });
      expect(done.status).toBe(200);
      const digest = sha(content);
      uploaded.push({
        fileId: done.body.fileId as number,
        key: `training/${digest.slice(0, 2)}/${digest}`,
        bytes: content,
        sha256: digest,
        marker: spec.marker,
      });
    }
  }, 60_000);

  afterAll(async () => {
    setBlobStoreForTest(ctx.config, null);
    await ctx.close();
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });

  it('密钥门禁（BLOB_OFFSITE_REQUIRE_KEY_CHECK）：默认关闭不影响备份；开启后缺公钥、误填私钥、私钥不配对均标 verified=false', async () => {
    const backupDir = await tempDir('yuzu-s5-gate-');
    const kp1 = generateAgeKeyPair();
    const kp2 = generateAgeKeyPair();
    const basePolicy = { hourlyKeepHours: 48, keepDays: 30 };

    // 1. 默认关：不传 AGE_RECIPIENT 照旧 verified=true
    const mDefault = await createBackup(ctx.config, backupDir, 's5-off', new Date('2026-12-05T04:00:00Z'), { ...basePolicy, requireOffsiteKeyCheck: false }, { offsiteKeyEnv: {} });
    expect(mDefault.verified).toBe(true);
    expect(mDefault.offsiteKeyVerified).toBeUndefined();

    // 2. 开启门禁但缺公钥 → verified=false
    const mMissing = await createBackup(ctx.config, backupDir, 's5-nokey', new Date('2026-12-05T04:01:00Z'), { ...basePolicy, requireOffsiteKeyCheck: true }, { offsiteKeyEnv: {} });
    expect(mMissing.verified).toBe(false);
    expect(mMissing.offsiteKeyVerified).toBe(false);
    expect(mMissing.offsiteCheckError).toContain('AGE_RECIPIENT');

    // 3. 开启门禁但误填私钥 → verified=false
    const mPriv = await createBackup(
      ctx.config,
      backupDir,
      's5-priv',
      new Date('2026-12-05T04:02:00Z'),
      { ...basePolicy, requireOffsiteKeyCheck: true },
      { offsiteKeyEnv: { AGE_RECIPIENT: kp1.identity } },
    );
    expect(mPriv.verified).toBe(false);
    expect(mPriv.offsiteKeyVerified).toBe(false);
    expect(mPriv.offsiteCheckError).toContain('严禁把私钥');

    // 4. 开启门禁但提供不配对的私钥 → verified=false
    const mMismatch = await createBackup(
      ctx.config,
      backupDir,
      's5-mismatch',
      new Date('2026-12-05T04:03:00Z'),
      { ...basePolicy, requireOffsiteKeyCheck: true },
      { offsiteKeyEnv: { AGE_RECIPIENT: kp1.recipient }, offsiteIdentities: [parseAgeIdentity(kp2.identity)] },
    );
    expect(mMismatch.verified).toBe(false);
    expect(mMismatch.offsiteKeyVerified).toBe(false);
    expect(mMismatch.offsiteCheckError).toContain('不匹配');

    // 5. 开启门禁且公私钥配对 → verified=true、offsiteKeyVerified=true
    const mOk = await createBackup(
      ctx.config,
      backupDir,
      's5-ok',
      new Date('2026-12-05T04:04:00Z'),
      { ...basePolicy, requireOffsiteKeyCheck: true },
      { offsiteKeyEnv: { AGE_RECIPIENT: kp1.recipient }, offsiteIdentities: [parseAgeIdentity(kp1.identity)] },
    );
    expect(mOk.verified).toBe(true);
    expect(mOk.offsiteKeyVerified).toBe(true);
  }, 120_000);

  it('端到端空盘恢复：备份 → 加密增量上传到模拟 OSS → 销毁本地备份与原专用卷 → 仅凭密文与离线 age 私钥在空盘完整恢复并核验', async () => {
    const originBackupDir = await tempDir('yuzu-s5-bak-');
    const simOssDir = await tempDir('yuzu-s5-oss-');
    const kp = generateAgeKeyPair();
    const recipient = parseAgeRecipient(kp.recipient);
    const identity = parseAgeIdentity(kp.identity);
    const offsite = new SimOffsiteStore(simOssDir, { prefix: 'blob-offsite/v1/' });

    // 1. 生成一份经过密钥门禁校验的 daily 备份
    const manifest = await createBackup(
      ctx.config,
      originBackupDir,
      'daily',
      new Date('2026-12-05T05:00:00Z'),
      { hourlyKeepHours: 48, keepDays: 30, requireOffsiteKeyCheck: true },
      { offsiteKeyEnv: { AGE_RECIPIENT: kp.recipient } },
    );
    expect(manifest.verified).toBe(true);
    expect(manifest.offsiteKeyVerified).toBe(true);
    expect(manifest.blobCount).toBe(2);

    // 2. 增量加密上传对象 + 清单 + .json + .dump 到模拟 OSS（独立前缀 blob-offsite/v1/）
    const pushed = await pushOffsiteBlobs({
      store: offsite,
      recipients: [recipient],
      backupDir: originBackupDir,
      includeDumps: true,
    });
    expect(pushed.ok, pushed.lines.join('\n')).toBe(true);
    expect(pushed.uploadedBlobs.sort()).toEqual(uploaded.map((u) => u.key).sort());
    expect(pushed.uploadedFiles).toContain(offsiteDumpKey(manifest.file));

    // 确认 OSS 上只有 age 密文，绝不含明文标记或 %PDF-
    for (const u of uploaded) {
      const cipherBuf = await readFile(offsite.pathOf(offsiteBlobKey(u.key)));
      expect(cipherBuf.subarray(0, 21).toString('ascii')).toBe('age-encryption.org/v1');
      expect(cipherBuf.includes(Buffer.from(u.marker))).toBe(false);
      expect(cipherBuf.includes(Buffer.from('%PDF-1.4'))).toBe(false);
    }

    // 二次推送全部跳过（每个不可变对象只传一次）
    const pushedAgain = await pushOffsiteBlobs({
      store: offsite,
      recipients: [recipient],
      backupDir: originBackupDir,
      includeDumps: true,
    });
    expect(pushedAgain.ok).toBe(true);
    expect(pushedAgain.uploadedBlobs).toEqual([]);
    expect(pushedAgain.uploadedFiles).toEqual([]);
    expect(pushedAgain.skippedBlobs.length).toBe(2);

    // 3. 模拟本地外置备份盘彻底丢失：删掉 originBackupDir（并把原专用卷设为空，确保绝不借用原卷）
    await rm(originBackupDir, { recursive: true, force: true });
    setBlobStoreForTest(ctx.config, null);

    // 4. 在一块全新空目录上，仅凭「异地密文 + 离线私钥」一键拉回 .dump / .json / .blobs.json / 全部 blobs/
    const emptyRecoveryDir = await tempDir('yuzu-s5-empty-recovery-');
    const pulled = await pullOffsiteBlobs({
      store: offsite,
      identities: [identity],
      backupName: manifest.file,
      toBackupDir: emptyRecoveryDir,
      withDump: true,
    });
    expect(pulled.ok, pulled.lines.join('\n')).toBe(true);
    expect(pulled.pulled.sort()).toEqual(uploaded.map((u) => u.key).sort());
    expect(pulled.pulledDumpFiles).toEqual([`${manifest.file}.blobs.json`, `${manifest.file}.json`, manifest.file]);

    // 5. 用 verifyBackup 完整演练恢复（临时库恢复 + 数据指纹 + 清单 digest + 业务/财务自检 + 密钥门禁 + 远端密文可解开）
    const recoveredDump = join(emptyRecoveryDir, manifest.file);
    const verified = await verifyBackup(ctx.config, recoveredDump, {
      requireOffsiteKeyCheck: true,
      offsiteKeyEnv: { AGE_RECIPIENT: kp.recipient },
      offsiteIdentities: [identity],
      offsiteStore: offsite,
    });
    expect(verified.ok, verified.lines.join('\n')).toBe(true);

    // 6. 直接把异地密文经 B9 专用卷防护恢复到一块全新的空专用卷，核对整份读与 Range/206 字节完全一致
    const freshVolumeDir = await tempDir('yuzu-s5-fresh-vol-');
    await writeFile(join(freshVolumeDir, BLOB_VOLUME_MARKER), JSON.stringify({ instance: ctx.config.instance, volume: 'fresh-recovery-1' }));
    const pulledToVol = await pullOffsiteBlobs({
      store: offsite,
      identities: [identity],
      backupName: manifest.file,
      destConfig: { blobDir: freshVolumeDir, instance: ctx.config.instance },
      volume: { probe: okProbe },
      sql: ctx.sql,
    });
    expect(pulledToVol.ok, pulledToVol.lines.join('\n')).toBe(true);
    expect(pulledToVol.pulled.sort()).toEqual(uploaded.map((u) => u.key).sort());

    const freshStore = await openLocalBlobStore(freshVolumeDir, { instance: ctx.config.instance, probe: okProbe });
    for (const u of uploaded) {
      const whole = await readAll(await freshStore.get(u.key, u.bytes.length));
      expect(sha(whole)).toBe(u.sha256);
      const slice = await readAll(await freshStore.getRange(u.key, 65_500, 65_535));
      expect(slice).toEqual(u.bytes.subarray(65_500, 65_536));
    }

    // 7. 恢复原模拟 store 供 afterAll 正常清理
    setBlobStoreForTest(ctx.config, originStore);
  }, 120_000);
});

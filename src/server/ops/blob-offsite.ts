// 附件存到库外 S5（QM14，docs/BLOB_OFFLOAD.md 第 4.9 节、docs/BLOB_OFFLOAD_S3_S7.md 第 6 节）：
// 异地加密增量副本（私有 OSS，默认关闭；店主 2026-12-05 拍板选方案 1：复用既有 age 公私钥 + 复用深圳私有 OSS 桶独立前缀）。
//   · 加密：使用标准 age v1（X25519）公钥流式加密（AGE_RECIPIENT=age1...），上传端不接触私钥；密文与官方 age CLI 字节级互通；
//   · 远端布局（前缀默认 blob-offsite/v1/，全为不可变对象，上传带 x-oss-forbid-overwrite: true，永不删不覆盖）：
//       <prefix>blobs/<domain>/<p2>/<sha256>.age     — 库外对象密文（按内容寻址，每个只传一次）
//       <prefix>manifests/<backup>.blobs.json.age    — 对象清单密文（每次推清单附带）
//       <prefix>dumps/<backup>.blobs.json.age        — 开启 --include-dumps 时同步上传（顺序：对象 → 清单 → .json → .dump）
//       <prefix>dumps/<backup>.json.age
//       <prefix>dumps/<backup>.dump.age
//   · 恢复：blob-offsite-pull 从 --identity-file 读取离线保管的 age 私钥（严禁命令行明文传私钥），流式下载解密并逐个校验长度与 SHA-256；
//     写回专用卷时强制经过 openLocalBlobStore + health() + put() 完整 B9 防护；写回备份目录可直接交给 verify-backup.sh / restore.sh；
//   · 密钥门禁：BLOB_OFFSITE_REQUIRE_KEY_CHECK=true 时，backup.ts 把「加密副本公钥存在且合法（可选验证配对私钥可解开）」纳入 verified 成功条件。

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { AppConfig, AppEnv } from '../config';
import type { Sql } from '../db';
import { ageDecryptBuffer, ageDecryptStream, ageEncryptBuffer, ageEncryptFile, parseAgeIdentities, parseAgeRecipients, verifyAgeKeyPair, type AgeIdentity, type AgeRecipient } from '../lib/age-x25519';
import { BLOB_VOLUME_MARKER, blobStoreOf, openLocalBlobStore, parseBlobKey, type BlobStore, type VolumeCheckOptions } from '../lib/blob-store';
import { AliyunOssOffsiteStore, normalizeOssPrefix, normalizeOssRegion, SimOffsiteStore, type OffsiteObjectStore } from '../lib/oss-client';
import { computeBlobManifestDigest, parseBlobManifest, queryBlobManifestObjects, type BlobManifestFile, type BlobManifestObject } from '../modules/blobs';
import { blobBackupObjectPath, blobManifestFilePath, fileIntact, type BackupManifestBlobHints } from './backup-blobs';

export const DEFAULT_BLOB_OSS_PREFIX = 'blob-offsite/v1/';
const DUMP_NAME_RE = /^yuzu-\d{8}-\d{6}(?:-[a-z0-9-]{1,32})?\.dump$/;
const MANIFEST_NAME_RE = /^(yuzu-\d{8}-\d{6}(?:-[a-z0-9-]{1,32})?\.dump)\.blobs\.json(?:\.age)?$/;

export const offsiteBlobKey = (key: string) => {
  const { domain, sha256 } = parseBlobKey(key);
  return `blobs/${domain}/${sha256.slice(0, 2)}/${sha256}.age`;
};

export function assertBackupDumpName(name: string): string {
  const base = basename(name);
  if (base !== name || !DUMP_NAME_RE.test(base)) {
    throw new Error(`非法的备份文件名：${name}（应为 yuzu-YYYYMMDD-HHMMSS-<备注>.dump）`);
  }
  return base;
}

export const offsiteManifestKey = (backupName: string) => `manifests/${assertBackupDumpName(backupName)}.blobs.json.age`;
export const offsiteDumpManifestKey = (backupName: string) => `dumps/${assertBackupDumpName(backupName)}.blobs.json.age`;
export const offsiteDumpJsonKey = (backupName: string) => `dumps/${assertBackupDumpName(backupName)}.json.age`;
export const offsiteDumpKey = (backupName: string) => `dumps/${assertBackupDumpName(backupName)}.dump.age`;

const flatBlobMarker = (key: string) => key.replaceAll('/', '__');
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function fsyncDir(dir: string): Promise<void> {
  const d = await open(dir, 'r').catch(() => null);
  if (!d) return;
  await d.sync().catch(() => undefined);
  await d.close().catch(() => undefined);
}

/** 环境变量里的加密副本密钥门禁开关（默认 false，不影响未启用 S5 的实例） */
export function requireOffsiteKeyCheckFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BLOB_OFFSITE_REQUIRE_KEY_CHECK?.trim().toLowerCase() === 'true';
}

/** 核对加密副本公钥（AGE_RECIPIENT）存在且合法；若传入 identities 同时做加解密往返配对校验（B11 / 第 6.1 节） */
export function checkOffsiteEncryptionKey(
  env: NodeJS.ProcessEnv = process.env,
  opts: { identities?: readonly AgeIdentity[] } = {},
): { ok: true; recipients: AgeRecipient[]; pairVerified: boolean } | { ok: false; error: string } {
  const raw = env.AGE_RECIPIENT?.trim() ?? '';
  if (!raw) return { ok: false, error: '未配置 AGE_RECIPIENT（age 公钥，age1 开头）' };
  let recipients: AgeRecipient[];
  try {
    recipients = parseAgeRecipients(raw);
    // 内存自检：确认所有公钥均可正常执行 X25519 + STREAM 加密
    ageEncryptBuffer(randomBytes(32), recipients);
  } catch (error) {
    return { ok: false, error: `AGE_RECIPIENT 公钥无效：${errorMessage(error)}` };
  }
  if (opts.identities && opts.identities.length > 0) {
    if (!verifyAgeKeyPair(recipients, opts.identities)) {
      return { ok: false, error: 'AGE_RECIPIENT 公钥与提供的 age 私钥不匹配，无法解开加密副本' };
    }
    return { ok: true, recipients, pairVerified: true };
  }
  return { ok: true, recipients, pairVerified: false };
}

/** 从离线密钥文件或环境变量加载 age 私钥（仅用于恢复与演练；绝不接受明文私钥命令行参数） */
export async function loadAgeIdentities(opts: { identityFile?: string; env?: NodeJS.ProcessEnv } = {}): Promise<AgeIdentity[]> {
  const env = opts.env ?? process.env;
  const filePath = opts.identityFile?.trim() || env.AGE_IDENTITY_FILE?.trim();
  if (filePath) {
    const raw = await readFile(resolve(filePath), 'utf8');
    return parseAgeIdentities(raw);
  }
  const inline = env.AGE_IDENTITY?.trim();
  if (inline) return parseAgeIdentities(inline);
  throw new Error('缺少 age 私钥：请通过 --identity-file <私钥文件> 或 AGE_IDENTITY_FILE 指定（切勿把私钥写入命令行参数或线上 .env）');
}

export interface LoadedOffsiteEnv {
  store: OffsiteObjectStore;
  recipients: AgeRecipient[] | null;
  includeBackups: boolean;
  prefix: string;
}

/** 从环境变量构造异地副本存储客户端（优先使用独立 BLOB_OSS_* 最小权限 RAM 凭据；BLOB_OFFSITE_SIM_DIR 仅限开发/测试） */
export function loadOffsiteStoreFromEnv(env: NodeJS.ProcessEnv = process.env, opts: { appEnv?: AppEnv; requireRecipients?: boolean; simDir?: string } = {}): LoadedOffsiteEnv {
  const rawEnv = opts.appEnv ?? env.APP_ENV?.trim();
  const appEnv: AppEnv = rawEnv === 'production' || rawEnv === 'trial' || rawEnv === 'test' ? rawEnv : 'development';
  const allowLocalSim = appEnv === 'development' || appEnv === 'test';
  const prefix = normalizeOssPrefix(env.BLOB_OSS_PREFIX?.trim() || DEFAULT_BLOB_OSS_PREFIX);
  const includeBackups = env.BLOB_OFFSITE_INCLUDE_BACKUPS?.trim().toLowerCase() === 'true';

  const rawRecipients = env.AGE_RECIPIENT?.trim() ?? '';
  let recipients: AgeRecipient[] | null = null;
  if (rawRecipients) {
    recipients = parseAgeRecipients(rawRecipients);
  } else if (opts.requireRecipients) {
    throw new Error('缺少 AGE_RECIPIENT（复用现有 age 公钥，age1 开头；私钥离线保管，严禁写入线上 .env）');
  }

  const simDir = opts.simDir?.trim() || env.BLOB_OFFSITE_SIM_DIR?.trim();
  if (simDir) {
    if (!allowLocalSim) {
      throw new Error('正式/试用环境禁止使用 BLOB_OFFSITE_SIM_DIR / --sim-dir 本地模拟目录');
    }
    return {
      store: new SimOffsiteStore(simDir, { prefix }),
      recipients,
      includeBackups,
      prefix,
    };
  }

  const bucket = env.BLOB_OSS_BUCKET?.trim() ?? '';
  const region = env.BLOB_OSS_REGION?.trim() ?? '';
  const accessKeyId = env.BLOB_OSS_ACCESS_KEY_ID?.trim() ?? '';
  const accessKeySecret = env.BLOB_OSS_ACCESS_KEY_SECRET?.trim() ?? '';
  const securityToken = env.BLOB_OSS_SECURITY_TOKEN?.trim() || undefined;
  const endpoint = env.BLOB_OSS_ENDPOINT?.trim() || undefined;
  if (!bucket || !region || !accessKeyId || !accessKeySecret) {
    throw new Error('未配置完整 OSS 参数：请设置 BLOB_OSS_BUCKET、BLOB_OSS_REGION、BLOB_OSS_ACCESS_KEY_ID、BLOB_OSS_ACCESS_KEY_SECRET（开发/测试可用 --sim-dir 或 BLOB_OFFSITE_SIM_DIR）');
  }
  normalizeOssRegion(region);
  const store = new AliyunOssOffsiteStore({
    bucket,
    region,
    prefix,
    accessKeyId,
    accessKeySecret,
    securityToken,
    endpoint,
    allowInsecureLocal: allowLocalSim,
  });
  return { store, recipients, includeBackups, prefix };
}

export interface OffsiteCheckResult {
  ok: boolean;
  lines: string[];
  probeKey?: string;
}

/** 核对 S5 异地加密副本配置、公私钥配对及可选远端探针上传/解密 */
export async function checkOffsiteStore(opts: { store: OffsiteObjectStore; recipients: readonly AgeRecipient[]; identities?: readonly AgeIdentity[]; probe?: boolean }): Promise<OffsiteCheckResult> {
  const lines: string[] = [];
  let ok = true;
  lines.push(`✓ 异地目标：${opts.store.targetLabel}（${opts.store.kind === 'oss' ? '阿里云私有 OSS，V4 签名，禁止覆盖' : '本地模拟后端'}）`);
  lines.push(`✓ age 公钥：${opts.recipients.length} 把（${opts.recipients.map((r) => `${r.encoded.slice(0, 12)}…`).join('、')}）`);

  const sample = Buffer.from(`yuzu-offsite-key-check:${new Date().toISOString()}:${randomBytes(16).toString('hex')}`, 'utf8');
  const encryptedSample = ageEncryptBuffer(sample, opts.recipients);
  lines.push(`✓ 内存 age 加密自检通过（密文 ${encryptedSample.length} 字节）`);

  if (opts.identities && opts.identities.length > 0) {
    try {
      const dec = ageDecryptBuffer(encryptedSample, opts.identities);
      if (dec.equals(sample)) {
        lines.push(`✓ 公私钥配对校验通过（提供的 ${opts.identities.length} 把私钥可解开当前公钥加密的密文）`);
      } else {
        ok = false;
        lines.push('✗ 公私钥配对校验失败：解密结果与探针原文不一致');
      }
    } catch (error) {
      ok = false;
      lines.push(`✗ 公私钥配对校验失败：${errorMessage(error)}`);
    }
  } else {
    lines.push('· 未提供私钥文件，仅校验公钥格式与加密自检（如需验证私钥配对请加 --identity-file）');
  }

  let probeKey: string | undefined;
  if (opts.probe && ok) {
    const stamp = new Date()
      .toISOString()
      .replace(/[-:T.Z]/g, '')
      .slice(0, 14);
    probeKey = `probes/yuzu-offsite-probe-${stamp}-${randomBytes(4).toString('hex')}.age`;
    const work = await mkdtemp(join(tmpdir(), 'yuzu-offsite-probe-'));
    try {
      const srcFile = join(work, 'probe.txt');
      const encFile = join(work, 'probe.age');
      await writeFile(srcFile, sample, { mode: 0o600 });
      const enc = await ageEncryptFile(srcFile, encFile, opts.recipients);
      const putRes = await opts.store.putImmutable(probeKey, encFile, {
        size: enc.cipherBytes,
        contentMd5Base64: enc.cipherMd5Base64,
      });
      lines.push(`✓ 远端探针上传成功（${putRes}）：${probeKey}（${enc.cipherBytes} 字节，由控制台生命周期自动清理）`);
      if (opts.identities && opts.identities.length > 0) {
        const dlFile = join(work, 'probe.dl.age');
        try {
          const got = await opts.store.getToFile(probeKey, dlFile);
          if (!got.found) {
            ok = false;
            lines.push(`✗ 远端探针回读失败：找不到刚上传的 ${probeKey}`);
          } else {
            const dec = ageDecryptBuffer(await readFile(dlFile), opts.identities);
            if (dec.equals(sample)) {
              lines.push('✓ 远端探针回读并解密比对通过');
            } else {
              ok = false;
              lines.push('✗ 远端探针回读解密后内容不一致');
            }
          }
        } catch (error) {
          lines.push(`· 远端探针回读跳过或无读权限（若当前为纯 PutObject 只写子账号属正常）：${errorMessage(error)}`);
        }
      }
    } catch (error) {
      ok = false;
      lines.push(`✗ 远端探针上传失败：${errorMessage(error)}`);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  return { ok, lines, probeKey };
}

export interface OffsitePushFailure {
  target: string;
  reason: string;
}

export interface OffsitePushResult {
  ok: boolean;
  dryRun: boolean;
  uploadedBlobs: string[];
  skippedBlobs: string[];
  wouldUploadBlobs: string[];
  uploadedFiles: string[];
  skippedFiles: string[];
  wouldUploadFiles: string[];
  failed: OffsitePushFailure[];
  lines: string[];
}

async function checkOnlineVolumeMarker(blobDir: string, instance: string): Promise<boolean> {
  try {
    const raw = await readFile(join(blobDir, BLOB_VOLUME_MARKER), 'utf8');
    const parsed = JSON.parse(raw) as { instance?: unknown; volume?: unknown };
    return Boolean(parsed && parsed.instance === instance && typeof parsed.volume === 'string' && parsed.volume.trim());
  } catch {
    return false;
  }
}

async function resolveLocalBlobSource(
  backupDir: string,
  obj: BlobManifestObject,
  onlineConfig: Pick<AppConfig, 'blobDir' | 'instance'> | null | undefined,
  onlineMarkerOk: boolean,
  workDir: string,
): Promise<string | null> {
  const fromBackup = blobBackupObjectPath(backupDir, obj.key);
  if (await exists(fromBackup)) return fromBackup;
  if (!onlineConfig) return null;
  const store = blobStoreOf(onlineConfig);
  if (store) {
    try {
      if (store.kind === 'sim' && !(await store.health()).ok) return null;
      const tmpSrc = join(workDir, `src-${randomUUID()}`);
      const fh = await open(tmpSrc, 'wx', 0o600);
      try {
        for await (const chunk of await store.get(obj.key, obj.size)) await fh.write(chunk as Buffer);
      } finally {
        await fh.close();
      }
      return tmpSrc;
    } catch {
      return null;
    }
  }
  if (onlineConfig.blobDir && onlineMarkerOk) {
    const { domain, sha256 } = parseBlobKey(obj.key);
    const p = join(onlineConfig.blobDir, domain, sha256.slice(0, 2), sha256);
    if (await exists(p)) return p;
  }
  return null;
}

async function readManifestWithCrossCheck(manifestPath: string, dumpPath: string | null): Promise<BlobManifestFile> {
  const manifest = parseBlobManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
  if (dumpPath) {
    const jsonPath = `${dumpPath}.json`;
    if (await exists(jsonPath)) {
      const hints = JSON.parse(await readFile(jsonPath, 'utf8')) as BackupManifestBlobHints;
      if (hints.blobDigest && hints.blobDigest !== manifest.digest) {
        throw new Error(`对象清单摘要与 ${basename(jsonPath)} 不一致`);
      }
      if (hints.blobCount != null && hints.blobCount !== manifest.objects.length) {
        throw new Error(`对象清单条目数与 ${basename(jsonPath)} 不一致`);
      }
    }
  }
  return manifest;
}

async function encryptAndUploadImmutable(
  store: OffsiteObjectStore,
  srcPath: string,
  remoteKey: string,
  recipients: readonly AgeRecipient[],
  workDir: string,
  expected?: { size: number; sha256: string },
): Promise<'uploaded' | 'already_exists'> {
  const encPath = join(workDir, `enc-${randomUUID()}.age`);
  try {
    const enc = await ageEncryptFile(srcPath, encPath, recipients, 0o600);
    if (expected && (enc.plainBytes !== expected.size || enc.plainSha256 !== expected.sha256)) {
      throw new Error(`本地文件校验不符（期望 ${expected.size} 字节/${expected.sha256.slice(0, 12)}…，实际 ${enc.plainBytes} 字节/${enc.plainSha256.slice(0, 12)}…）`);
    }
    return await store.putImmutable(remoteKey, encPath, {
      size: enc.cipherBytes,
      contentMd5Base64: enc.cipherMd5Base64,
    });
  } finally {
    await unlink(encPath).catch(() => undefined);
  }
}

/**
 * 增量加密上传库外对象（及可选的备份清单 / .json / .dump）到私有 OSS（或本地模拟后端）。
 *   · 每个库外对象按内容寻址只传一次（本地状态标记 + 远端 HEAD + PUT x-oss-forbid-overwrite 三重防重防覆盖）；
 *   · 任一对象缺失、摘要不符或上传失败，绝不上传该份备份的清单与 .dump.age；
 *   · dryRun=true 时只校验并列出将要上传的项，不加密也不写入远端或状态目录。
 */
export async function pushOffsiteBlobs(opts: {
  store: OffsiteObjectStore;
  recipients: readonly AgeRecipient[];
  /** 指定单个 .blobs.json 清单文件；不传时扫描 backupDir 下的备份 */
  manifestPath?: string;
  /** 备份目录（未传 manifestPath 时必填；传了 manifestPath 时默认取其所在目录） */
  backupDir?: string;
  /** 可选只读回落线上专用卷（当备份目录 blobs/ 缺对象时） */
  onlineConfig?: Pick<AppConfig, 'blobDir' | 'instance'> | null;
  /** 本地已传状态目录（加速断点续传，尤其配合纯 PutObject 只写子账号）；默认 <backupDir>/.offsite-oss */
  stateDir?: string | null;
  /** 是否同步加密上传 .dump、.json、.blobs.json 到 dumps/ 前缀 */
  includeDumps?: boolean;
  /** 扫描目录时是否包含 *-hourly.dump（默认 false，照 DEPLOY_MAC_MINI.md 只传非 hourly） */
  includeHourly?: boolean;
  dryRun?: boolean;
}): Promise<OffsitePushResult> {
  const dryRun = Boolean(opts.dryRun);
  const res: OffsitePushResult = {
    ok: true,
    dryRun,
    uploadedBlobs: [],
    skippedBlobs: [],
    wouldUploadBlobs: [],
    uploadedFiles: [],
    skippedFiles: [],
    wouldUploadFiles: [],
    failed: [],
    lines: [],
  };

  if (opts.recipients.length === 0) throw new Error('至少需要一个 age 公钥');
  const backupDir = resolve(opts.backupDir ?? (opts.manifestPath ? dirname(opts.manifestPath) : ''));
  if (!backupDir) throw new Error('请提供 --manifest 或 --backup-dir');

  const stateDir = opts.stateDir === null ? null : resolve(opts.stateDir ?? join(backupDir, '.offsite-oss'));
  const targetId = opts.store.targetId.trim();
  if (stateDir && !targetId) throw new Error('异地存储缺少 targetId，无法隔离本地上传状态标记');
  const targetHash = stateDir ? createHash('sha256').update(targetId).digest('hex').slice(0, 32) : null;
  const targetStateDir = stateDir && targetHash ? join(stateDir, 'targets', targetHash) : null;
  const sentBlobsDir = targetStateDir ? join(targetStateDir, 'blobs') : null;
  const sentFilesDir = targetStateDir ? join(targetStateDir, 'files') : null;
  if (!dryRun && targetStateDir && sentBlobsDir && sentFilesDir) {
    await mkdir(sentBlobsDir, { recursive: true, mode: 0o700 });
    await mkdir(sentFilesDir, { recursive: true, mode: 0o700 });
    await writeFile(join(targetStateDir, 'target.json'), `${JSON.stringify({ targetLabel: opts.store.targetLabel, targetId, updatedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  }

  interface PushJob {
    backupName: string;
    dumpPath: string | null;
    manifestPath: string | null;
  }
  const jobs: PushJob[] = [];
  if (opts.manifestPath) {
    const absManifest = resolve(opts.manifestPath);
    const m = MANIFEST_NAME_RE.exec(basename(absManifest));
    if (!m || absManifest.endsWith('.age')) {
      throw new Error(`--manifest 应指向明文 <备份>.dump.blobs.json 文件：${opts.manifestPath}`);
    }
    const backupName = m[1]!;
    const candidateDump = join(dirname(absManifest), backupName);
    jobs.push({
      backupName,
      dumpPath: (await exists(candidateDump)) ? candidateDump : null,
      manifestPath: absManifest,
    });
  } else {
    const names = (await readdir(backupDir))
      .filter((n) => DUMP_NAME_RE.test(n))
      .sort()
      .reverse();
    for (const name of names) {
      if (!opts.includeHourly && name.endsWith('-hourly.dump')) continue;
      const dumpPath = join(backupDir, name);
      const mp = blobManifestFilePath(dumpPath);
      const hasManifest = await exists(mp);
      const jsonPath = `${dumpPath}.json`;
      if (!hasManifest && (await exists(jsonPath))) {
        try {
          const hints = JSON.parse(await readFile(jsonPath, 'utf8')) as BackupManifestBlobHints;
          if (hints.blobsManifest || (hints.blobCount ?? 0) > 0) {
            res.ok = false;
            res.failed.push({ target: name, reason: `缺少对象清单 ${basename(mp)}` });
            res.lines.push(`✗ ${name}：备份说明记录有对象清单，但缺少 ${basename(mp)}`);
            continue;
          }
        } catch (error) {
          res.ok = false;
          res.failed.push({ target: name, reason: `备份说明 .json 损坏：${errorMessage(error)}` });
          res.lines.push(`✗ ${name}：备份说明 .json 损坏（${errorMessage(error)}）`);
          continue;
        }
      }
      if (!hasManifest && !opts.includeDumps) continue;
      jobs.push({ backupName: name, dumpPath, manifestPath: hasManifest ? mp : null });
    }
  }

  const onlineMarkerOk = Boolean(opts.onlineConfig?.blobDir && (await checkOnlineVolumeMarker(opts.onlineConfig.blobDir, opts.onlineConfig.instance)));
  const seenBlobs = new Set<string>();
  const workDir = await mkdtemp(join(tmpdir(), 'yuzu-offsite-push-'));

  const isFileSent = async (remoteKey: string): Promise<boolean> => {
    const marker = sentFilesDir ? join(sentFilesDir, flatBlobMarker(remoteKey)) : null;
    if (marker && (await exists(marker))) return true;
    const h = await opts.store.head(remoteKey);
    if (h.status === 'exists') {
      if (!dryRun && marker) await writeFile(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
      return true;
    }
    return false;
  };
  const markFileSent = async (remoteKey: string) => {
    if (!dryRun && sentFilesDir) {
      await writeFile(join(sentFilesDir, flatBlobMarker(remoteKey)), `${new Date().toISOString()}\n`, { mode: 0o600 });
    }
  };

  try {
    for (const job of jobs) {
      let manifest: BlobManifestFile | null = null;
      if (job.manifestPath) {
        try {
          manifest = await readManifestWithCrossCheck(job.manifestPath, job.dumpPath);
          if (manifest.backup !== job.backupName) {
            throw new Error(`清单内 backup 字段（${manifest.backup}）与文件名（${job.backupName}）不符`);
          }
        } catch (error) {
          res.ok = false;
          res.failed.push({ target: job.backupName, reason: errorMessage(error) });
          res.lines.push(`✗ ${job.backupName}：清单校验失败（${errorMessage(error)}）`);
          continue;
        }
      }

      let jobBlobsOk = true;
      if (manifest) {
        for (const obj of manifest.objects) {
          if (seenBlobs.has(obj.key)) {
            if (res.failed.some((f) => f.target === obj.key)) jobBlobsOk = false;
            continue;
          }
          seenBlobs.add(obj.key);
          const rKey = offsiteBlobKey(obj.key);
          const marker = sentBlobsDir ? join(sentBlobsDir, flatBlobMarker(obj.key)) : null;

          try {
            if (marker && (await exists(marker))) {
              res.skippedBlobs.push(obj.key);
              continue;
            }
            const head = await opts.store.head(rKey);
            if (head.status === 'exists') {
              if (!dryRun && marker) await writeFile(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
              res.skippedBlobs.push(obj.key);
              continue;
            }
            const srcPath = await resolveLocalBlobSource(backupDir, obj, opts.onlineConfig, onlineMarkerOk, workDir);
            if (!srcPath) {
              throw new Error('本地备份目录与线上专用卷均找不到此对象');
            }
            const isTempSrc = srcPath.startsWith(workDir);
            try {
              if (dryRun) {
                const intact = await fileIntact(srcPath, obj.sha256, obj.size);
                if (intact !== 'ok') throw new Error(`本地对象${intact === 'missing' ? '缺失' : '长度或摘要不符'}`);
                res.wouldUploadBlobs.push(obj.key);
              } else {
                const outcome = await encryptAndUploadImmutable(opts.store, srcPath, rKey, opts.recipients, workDir, {
                  size: obj.size,
                  sha256: obj.sha256,
                });
                if (marker) await writeFile(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
                if (outcome === 'uploaded') res.uploadedBlobs.push(obj.key);
                else res.skippedBlobs.push(obj.key);
              }
            } finally {
              if (isTempSrc) await unlink(srcPath).catch(() => undefined);
            }
          } catch (error) {
            jobBlobsOk = false;
            res.ok = false;
            const reason = errorMessage(error);
            res.failed.push({ target: obj.key, reason });
            res.lines.push(`✗ 对象 ${obj.key}：${reason}`);
          }
        }
      }

      if (!jobBlobsOk) {
        res.lines.push(`✗ ${job.backupName}：因库外对象未全部就绪，暂不上传该份清单与备份文件`);
        continue;
      }

      // 对象全部就绪后再上传加密清单（manifests/）
      const pushMetaFile = async (src: string, rKey: string, label: string, expectedSha?: string) => {
        if (await isFileSent(rKey)) {
          res.skippedFiles.push(rKey);
          return true;
        }
        try {
          const st = await stat(src);
          if (dryRun) {
            if (expectedSha && (await sha256File(src)) !== expectedSha) throw new Error('文件摘要与 .json 说明不符');
            res.wouldUploadFiles.push(rKey);
          } else {
            const outcome = await encryptAndUploadImmutable(opts.store, src, rKey, opts.recipients, workDir, expectedSha ? { size: st.size, sha256: expectedSha } : undefined);
            await markFileSent(rKey);
            if (outcome === 'uploaded') res.uploadedFiles.push(rKey);
            else res.skippedFiles.push(rKey);
          }
          return true;
        } catch (error) {
          res.ok = false;
          res.failed.push({ target: rKey, reason: errorMessage(error) });
          res.lines.push(`✗ ${label}（${rKey}）：${errorMessage(error)}`);
          return false;
        }
      };

      if (job.manifestPath) {
        const okManifest = await pushMetaFile(job.manifestPath, offsiteManifestKey(job.backupName), '清单');
        if (!okManifest) continue;
      }

      // 开启 --include-dumps 时，严格按 .blobs.json.age → .json.age → .dump.age 顺序上传
      if (opts.includeDumps && job.dumpPath) {
        let expectedDumpSha: string | undefined;
        const jsonPath = `${job.dumpPath}.json`;
        const hasJson = await exists(jsonPath);
        if (hasJson) {
          try {
            const parsedJson = JSON.parse(await readFile(jsonPath, 'utf8')) as { sha256?: unknown };
            if (typeof parsedJson.sha256 === 'string' && /^[0-9a-f]{64}$/.test(parsedJson.sha256)) {
              expectedDumpSha = parsedJson.sha256;
            }
          } catch (error) {
            res.ok = false;
            res.failed.push({ target: job.backupName, reason: `.json 说明解析失败：${errorMessage(error)}` });
            continue;
          }
        }
        if (job.manifestPath) {
          if (!(await pushMetaFile(job.manifestPath, offsiteDumpManifestKey(job.backupName), '备份清单'))) continue;
        }
        if (hasJson) {
          if (!(await pushMetaFile(jsonPath, offsiteDumpJsonKey(job.backupName), '备份说明'))) continue;
        }
        await pushMetaFile(job.dumpPath, offsiteDumpKey(job.backupName), '数据库备份', expectedDumpSha);
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }

  if (dryRun) {
    res.lines.push(
      `${res.ok ? '✓' : '✗'} [干跑] 目标 ${opts.store.targetLabel}：待传对象 ${res.wouldUploadBlobs.length} 个（已存在跳过 ${res.skippedBlobs.length} 个），待传清单/备份 ${res.wouldUploadFiles.length} 份（跳过 ${res.skippedFiles.length} 份），失败 ${res.failed.length} 项`,
    );
  } else {
    res.lines.push(
      `${res.ok ? '✓' : '✗'} 目标 ${opts.store.targetLabel}：新传加密对象 ${res.uploadedBlobs.length} 个（已存在跳过 ${res.skippedBlobs.length} 个），新传清单/备份 ${res.uploadedFiles.length} 份（跳过 ${res.skippedFiles.length} 份），失败 ${res.failed.length} 项`,
    );
  }
  return res;
}

export interface OffsitePullResult {
  ok: boolean;
  manifest: BlobManifestFile | null;
  pulled: string[];
  skipped: string[];
  verified: string[];
  pulledDumpFiles: string[];
  missing: { key: string; reason: string }[];
  lines: string[];
}

/**
 * 从异地加密副本（私有 OSS 或本地模拟后端）按清单取回库外对象、流式解密、核对长度与 SHA-256。
 *   · verifyOnly=true：只下载、解密、校验摘要，不落盘写入目标；
 *   · toBackupDir=<目录>：写入 <目录>/blobs/<key>（并可配 withDump=true 一并拉回 .dump / .json / .blobs.json），
 *     可直接交给 S3 的 verify-backup.sh / restore.sh 完成空盘恢复；
 *   · 写入专用卷（destConfig / destStore）：强制经过 B9 专用卷防护（openLocalBlobStore + health() + put()）。
 */
export async function pullOffsiteBlobs(opts: {
  store: OffsiteObjectStore;
  identities: readonly AgeIdentity[];
  /** 本地 .blobs.json 或 .blobs.json.age 清单路径（与 backupName 二选一） */
  manifestPath?: string;
  /** 远端备份文件名（yuzu-*.dump），自动拉取并解密 manifests/<backup>.blobs.json.age */
  backupName?: string;
  /** 仅拉取解密并校验明文摘要，不写入目标目录 */
  verifyOnly?: boolean;
  /** 写回备份目录（生成 <dir>/blobs/<key> 及可选 .dump / .json / .blobs.json） */
  toBackupDir?: string;
  /** 配合 toBackupDir + backupName（或 manifest.backup），一并拉回并解密 .dump 与 .json */
  withDump?: boolean;
  /** 写入专用卷的配置（强制 B9 校验） */
  destConfig?: Pick<AppConfig, 'blobDir' | 'instance'>;
  destStore?: BlobStore | null;
  volume?: Omit<VolumeCheckOptions, 'instance'>;
  /** 可选：核对已恢复数据库的对象清单 digest 与本次清单一致 */
  sql?: Sql | null;
}): Promise<OffsitePullResult> {
  const res: OffsitePullResult = {
    ok: true,
    manifest: null,
    pulled: [],
    skipped: [],
    verified: [],
    pulledDumpFiles: [],
    missing: [],
    lines: [],
  };

  if (opts.identities.length === 0) throw new Error('至少需要一把 age 私钥');
  if (!opts.manifestPath && !opts.backupName) {
    throw new Error('请指定 --manifest <清单.blobs.json|.age> 或 --backup <yuzu-*.dump>');
  }
  if (opts.withDump && !opts.toBackupDir) {
    throw new Error('--with-dump 必须配合 --to-backup-dir <恢复目录> 使用');
  }

  const workDir = await mkdtemp(join(tmpdir(), 'yuzu-offsite-pull-'));
  try {
    // 1. 加载并校验对象清单（解密或格式失败统一返回 ok=false，与 S3 restoreBackupBlobs 一致）
    let manifest: BlobManifestFile;
    let backupName: string;
    try {
      let manifestRawText: string;
      if (opts.manifestPath) {
        const abs = resolve(opts.manifestPath);
        const raw = await readFile(abs);
        manifestRawText = abs.endsWith('.age') ? ageDecryptBuffer(raw, opts.identities).toString('utf8') : raw.toString('utf8');
      } else {
        const reqName = assertBackupDumpName(opts.backupName!);
        const dl = join(workDir, 'manifest.blobs.json.age');
        let got = await opts.store.getToFile(offsiteManifestKey(reqName), dl);
        if (!got.found) got = await opts.store.getToFile(offsiteDumpManifestKey(reqName), dl);
        if (!got.found) {
          res.ok = false;
          res.lines.push(`✗ 异地存储中找不到对象清单：${offsiteManifestKey(reqName)}`);
          return res;
        }
        manifestRawText = ageDecryptBuffer(await readFile(dl), opts.identities).toString('utf8');
      }
      manifest = parseBlobManifest(JSON.parse(manifestRawText));
      backupName = assertBackupDumpName(manifest.backup);
    } catch (error) {
      res.ok = false;
      res.lines.push(`✗ 读取或解密对象清单失败：${errorMessage(error)}`);
      return res;
    }
    res.manifest = manifest;

    const targetBackupDir = opts.toBackupDir ? resolve(opts.toBackupDir) : null;
    // 库外对象和可选的数据库清单核对完，再把备份文件交给恢复工具；.dump 最后出现。
    const publishBackupFiles = async () => {
      if (opts.verifyOnly || !targetBackupDir) return;
      await mkdir(targetBackupDir, { recursive: true });
      let stagedJson: Buffer | null = null;
      let stagedDumpTmp: string | null = null;

      if (opts.withDump) {
        let expectedDumpSha: string | undefined;
        let expectedDumpBytes: number | undefined;
        const jsonEnc = join(workDir, 'dump.json.age');
        const gotJson = await opts.store.getToFile(offsiteDumpJsonKey(backupName), jsonEnc);
        if (gotJson.found) {
          try {
            const jsonPlain = ageDecryptBuffer(await readFile(jsonEnc), opts.identities);
            const parsedJson = JSON.parse(jsonPlain.toString('utf8')) as { sha256?: unknown; bytes?: unknown; blobDigest?: unknown; blobCount?: unknown };
            if (typeof parsedJson.blobDigest === 'string' && parsedJson.blobDigest !== manifest.digest) {
              throw new Error('异地 .json 说明中的 blobDigest 与 .blobs.json 不一致');
            }
            if (typeof parsedJson.blobCount === 'number' && parsedJson.blobCount !== manifest.objects.length) {
              throw new Error('异地 .json 说明中的 blobCount 与 .blobs.json 不一致');
            }
            if (typeof parsedJson.sha256 === 'string' && /^[0-9a-f]{64}$/.test(parsedJson.sha256)) expectedDumpSha = parsedJson.sha256;
            if (typeof parsedJson.bytes === 'number' && Number.isSafeInteger(parsedJson.bytes)) expectedDumpBytes = parsedJson.bytes;
            stagedJson = jsonPlain;
          } catch (error) {
            res.ok = false;
            res.missing.push({ key: offsiteDumpJsonKey(backupName), reason: errorMessage(error) });
            res.lines.push(`✗ 解密或校验备份说明失败：${errorMessage(error)}`);
            return res;
          }
        }

        const dumpEnc = join(workDir, 'dump.age');
        const gotDump = await opts.store.getToFile(offsiteDumpKey(backupName), dumpEnc);
        if (!gotDump.found) {
          res.ok = false;
          res.missing.push({ key: offsiteDumpKey(backupName), reason: 'missing' });
          res.lines.push(`✗ 异地存储中找不到数据库备份：${offsiteDumpKey(backupName)}`);
          return res;
        }
        const tmpDump = join(targetBackupDir, `.tmp-dump-${randomUUID()}`);
        try {
          const dec = await ageDecryptStream(createReadStream(dumpEnc), opts.identities, tmpDump, {
            expectedSize: expectedDumpBytes,
            mode: 0o644,
          });
          if (expectedDumpSha && dec.plainSha256 !== expectedDumpSha) {
            throw new Error(`解密后的 .dump 摘要与 .json 说明不符（期望 ${expectedDumpSha.slice(0, 12)}…，实际 ${dec.plainSha256.slice(0, 12)}…）`);
          }
          stagedDumpTmp = tmpDump;
        } catch (error) {
          await unlink(tmpDump).catch(() => undefined);
          res.ok = false;
          res.missing.push({ key: offsiteDumpKey(backupName), reason: errorMessage(error) });
          res.lines.push(`✗ 解密或校验数据库备份失败：${errorMessage(error)}`);
          return res;
        }
      }

      const manifestOut = join(targetBackupDir, `${backupName}.blobs.json`);
      const tmpM = join(targetBackupDir, `.tmp-manifest-${randomUUID()}`);
      await writeFile(tmpM, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
      await rename(tmpM, manifestOut);
      res.pulledDumpFiles.push(`${backupName}.blobs.json`);

      if (stagedJson) {
        const tmpJ = join(targetBackupDir, `.tmp-json-${randomUUID()}`);
        await writeFile(tmpJ, stagedJson, { mode: 0o644 });
        await rename(tmpJ, join(targetBackupDir, `${backupName}.json`));
        res.pulledDumpFiles.push(`${backupName}.json`);
      }
      if (stagedDumpTmp) {
        await rename(stagedDumpTmp, join(targetBackupDir, backupName));
        await fsyncDir(targetBackupDir);
        res.pulledDumpFiles.push(backupName);
      }
    };

    // 如需写入专用卷，先做 B9 专用卷防护校验
    let destStore: BlobStore | null = null;
    if (!opts.verifyOnly && !targetBackupDir && manifest.objects.length > 0) {
      if (opts.destStore) {
        destStore = opts.destStore;
      } else {
        const cfg = opts.destConfig;
        if (!cfg?.blobDir) {
          res.ok = false;
          res.lines.push('✗ 未配置 YUZU_BLOB_DIR（请设置 --dest / YUZU_BLOB_DIR，或改用 --to-backup-dir / --verify-only）');
          return res;
        }
        destStore = await openLocalBlobStore(cfg.blobDir, { instance: cfg.instance, ...opts.volume });
      }
      const h = await destStore.health();
      if (!h.ok) {
        res.ok = false;
        res.lines.push(`✗ 目标专用卷安全校验未通过（${h.problem}）：拒绝写入库外对象（B9）`);
        return res;
      }
    }

    // 4. 逐个取回、流式解密、核对明文长度与 SHA-256
    for (const obj of manifest.objects) {
      if (!opts.verifyOnly) {
        if (targetBackupDir) {
          const existingPath = blobBackupObjectPath(targetBackupDir, obj.key);
          if ((await fileIntact(existingPath, obj.sha256, obj.size).catch(() => 'missing')) === 'ok') {
            res.skipped.push(obj.key);
            continue;
          }
        } else if (destStore) {
          let already = false;
          try {
            const s = await destStore.get(obj.key, obj.size);
            s.destroy();
            already = true;
          } catch {
            already = false;
          }
          if (already) {
            res.skipped.push(obj.key);
            continue;
          }
        }
      }

      const rKey = offsiteBlobKey(obj.key);
      const encPath = join(workDir, `dl-${randomUUID()}.age`);
      const plainPath = opts.verifyOnly ? null : join(workDir, `plain-${randomUUID()}`);
      try {
        const got = await opts.store.getToFile(rKey, encPath);
        if (!got.found) {
          res.ok = false;
          res.missing.push({ key: obj.key, reason: 'missing' });
          continue;
        }
        const dec = await ageDecryptStream(createReadStream(encPath), opts.identities, plainPath, {
          expectedSize: obj.size,
          mode: 0o600,
        });
        if (dec.plainBytes !== obj.size || dec.plainSha256 !== obj.sha256) {
          throw new Error(`明文摘要不符（期望 ${obj.sha256.slice(0, 12)}…，实际 ${dec.plainSha256.slice(0, 12)}…）`);
        }

        if (opts.verifyOnly) {
          res.verified.push(obj.key);
        } else if (targetBackupDir && plainPath) {
          const dest = blobBackupObjectPath(targetBackupDir, obj.key);
          const tmpDest = join(targetBackupDir, 'blobs', '.tmp', `${obj.sha256}.${process.pid}.${randomUUID()}`);
          await mkdir(dirname(tmpDest), { recursive: true });
          await mkdir(dirname(dest), { recursive: true });
          const fh = await open(tmpDest, 'wx', 0o644);
          try {
            for await (const chunk of createReadStream(plainPath)) await fh.write(chunk as Buffer);
            await fh.sync();
          } finally {
            await fh.close();
          }
          await chmod(tmpDest, 0o644).catch(() => undefined);
          await rename(tmpDest, dest);
          await fsyncDir(dirname(dest));
          if ((await fileIntact(dest, obj.sha256, obj.size)) !== 'ok') {
            await unlink(dest).catch(() => undefined);
            throw new Error('落盘备份目录后读回校验不符');
          }
          res.pulled.push(obj.key);
        } else if (destStore && plainPath) {
          await destStore.put(obj.domain, obj.sha256, createReadStream(plainPath), obj.size);
          res.pulled.push(obj.key);
        }
      } catch (error) {
        res.ok = false;
        res.missing.push({ key: obj.key, reason: errorMessage(error) });
      } finally {
        await unlink(encPath).catch(() => undefined);
        if (plainPath) await unlink(plainPath).catch(() => undefined);
      }
    }

    // 可选核对已恢复数据库的对象清单 digest
    if (opts.sql) {
      const dbObjects = await queryBlobManifestObjects(opts.sql);
      const dbDigest = computeBlobManifestDigest(dbObjects);
      if (dbDigest !== manifest.digest || dbObjects.length !== manifest.objects.length) {
        res.ok = false;
        res.lines.push(`✗ 恢复后数据库的对象清单摘要与异地清单不一致（清单 ${manifest.digest.slice(0, 12)}…/${manifest.objects.length} 个，库内 ${dbDigest.slice(0, 12)}…/${dbObjects.length} 个）`);
      } else {
        res.lines.push(`✓ 恢复后数据库的对象清单摘要与异地清单一致（${dbDigest.slice(0, 12)}…）`);
      }
    }

    if (res.ok) await publishBackupFiles();
    if (res.missing.length > 0) {
      res.lines.push(`✗ 异地取回/解密失败（${res.missing.length} 个）：${res.missing.map((m) => `${m.key}（${m.reason}）`).join('、')}`);
    } else if (!res.ok) {
      return res;
    } else if (opts.verifyOnly) {
      res.lines.push(`✓ 异地密文全部可解开且摘要一致（共 ${res.verified.length} 个对象，清单 ${manifest.digest.slice(0, 12)}…）`);
    } else {
      const targetDesc = targetBackupDir ? `备份目录 ${targetBackupDir}` : '专用卷';
      const dumpNote = res.pulledDumpFiles.length ? `，附带文件 ${res.pulledDumpFiles.join('、')}` : '';
      res.lines.push(`✓ 已从 ${opts.store.targetLabel} 解密取回到${targetDesc}：新取回 ${res.pulled.length} 个，已有跳过 ${res.skipped.length} 个${dumpNote}`);
    }

    return res;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

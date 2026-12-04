// 附件存到库外 S3（QM14，docs/BLOB_OFFLOAD.md 第 6 节）：备份目标的 blobs/<key> 增量拷贝、清单与对象核对、恢复与清理。
//   · 备份目录：<BACKUP_PATH>/blobs/<安全域>/<前两位>/<摘要>（按内容寻址、不可变）；已有且长度与摘要相符的跳过，不重拷；
//   · 写入：同文件系统 .tmp/ 临时文件 → 边写边算长度与 SHA-256 → fsync → 原子改名 → 目录 fsync → 读回核对摘要；
//   · backup 容器对专用卷 YUZU_BLOB_DIR 可以是只读挂载（:ro），读源对象时不要求写权限；恢复写回专用卷时才要求可写；
//   · 清理：只在所有仍保留的备份清单都不再引用且超过宽限时间时才删备份目标里的对象；任一保留清单损坏或存在进行中的 .partial 时跳过。

import { createHash, randomUUID } from 'node:crypto';
import { constants as fsc, createReadStream } from 'node:fs';
import { access, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AppConfig } from '../config';
import type { Sql } from '../db';
import { BLOB_DOMAINS, BLOB_VOLUME_MARKER, blobStoreOf, openLocalBlobStore, parseBlobKey, type BlobStore, type VolumeCheckOptions } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { computeBlobManifestDigest, parseBlobManifest, queryBlobManifestObjects, type BlobManifestFile, type BlobManifestObject } from '../modules/blobs';

export const BLOBS_DIR = 'blobs';
const BLOBS_TMP_DIR = '.tmp';
const BACKUP_DIR_LOCK = '.yuzu-backup-blobs.lock';
const OWNER_FILE_PREFIX = 'owner-';
const OWNER_FILE_RE = /^owner-[0-9a-f-]+$/;
const DEFAULT_PRUNE_MIN_AGE_MS = 3600_000;
const STALE_TMP_AGE_MS = 86400_000;
const LOCK_HEARTBEAT_MS = 15_000;
const DEFAULT_LOCK_STALE_MS = 10 * 60_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_LOCK_POLL_MS = 50;

export interface MissingBlob {
  key: string;
  reason: string;
}

export interface BlobBackupSyncResult {
  copied: string[];
  reused: string[];
  missing: MissingBlob[];
}

export interface BackupManifestBlobHints {
  blobsManifest?: string;
  blobCount?: number;
  blobDigest?: string;
}

export interface VerifyBlobsResult {
  ok: boolean;
  manifest: BlobManifestFile | null;
  missing: MissingBlob[];
  fromBackup: number;
  fromOnline: number;
  lines: string[];
}

export interface RestoreBlobsResult {
  ok: boolean;
  manifest: BlobManifestFile | null;
  copied: string[];
  skipped: string[];
  missing: MissingBlob[];
  lines: string[];
}

export const blobManifestFilePath = (dumpFile: string) => `${dumpFile}.blobs.json`;

/** 备份目录中对象路径：<backupDir>/blobs/<domain>/<p2>/<sha256>（经 parseBlobKey 防路径穿越） */
export function blobBackupObjectPath(backupDir: string, key: string): string {
  const { domain, sha256 } = parseBlobKey(key);
  return join(backupDir, BLOBS_DIR, domain, sha256.slice(0, 2), sha256);
}

/** 专用卷中对象路径：<blobDir>/<domain>/<p2>/<sha256> */
function blobDirObjectPath(blobDir: string, key: string): string {
  const { domain, sha256 } = parseBlobKey(key);
  return join(blobDir, domain, sha256.slice(0, 2), sha256);
}

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

function reasonOf(error: unknown): string {
  if (error instanceof AppError) {
    if (error.code === 'BLOB_MISSING') return 'missing';
    if (error.code === 'BLOB_CORRUPT') return 'corrupt';
    if (error.code === 'BLOB_STORE_UNAVAILABLE') return String(error.details?.problem ?? 'unavailable');
    return error.code;
  }
  const code = (error as { code?: string })?.code;
  return code ? code.toLowerCase() : errorMessage(error);
}

async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** 文件在、是普通文件、长度与 SHA-256 都对得上 */
export async function fileIntact(path: string, sha256: string, size: number): Promise<'ok' | 'missing' | 'corrupt'> {
  let st;
  try {
    st = await stat(path);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return 'missing';
    throw error;
  }
  if (!st.isFile() || st.size !== size) return 'corrupt';
  return (await sha256OfFile(path)) === sha256 ? 'ok' : 'corrupt';
}

/** 原子写盘并读回校验：临时文件 → 边写边算长度与摘要 → fsync → 改名 → 目录 fsync → 读回核对 */
async function writeStreamAtomicVerified(stream: AsyncIterable<Buffer | Uint8Array>, dest: string, tmpDir: string, sha256: string, size: number, mode: number): Promise<void> {
  await mkdir(tmpDir, { recursive: true });
  const tmp = join(tmpDir, `${sha256}.${process.pid}.${randomUUID()}`);
  try {
    const fh = await open(tmp, 'wx', mode);
    try {
      const hash = createHash('sha256');
      let written = 0;
      for await (const raw of stream) {
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (written + chunk.length > size) throw new Error('长度超过清单记录');
        await fh.write(chunk);
        hash.update(chunk);
        written += chunk.length;
      }
      if (written !== size || hash.digest('hex') !== sha256) throw new Error('写入校验与清单摘要或长度不符');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await mkdir(dirname(dest), { recursive: true });
    await rename(tmp, dest);
    const d = await open(dirname(dest), 'r');
    await d.sync().catch(() => undefined);
    await d.close();
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
  if ((await fileIntact(dest, sha256, size)) !== 'ok') {
    await unlink(dest).catch(() => undefined);
    throw new Error('写进目标后读回校验不符');
  }
}

/**
 * 备份目录独占锁（.yuzu-backup-blobs.lock）：串行化「备份对象复用/落盘发布」与「过期备份及 blobs/ 清理」，
 * 防止手动备份与定时清理并发时，清理按旧清单误删新备份刚复用的对象。
 * 无 TOCTOU 竞态的 POSIX 原子非空目录发布协议：
 *   · 每个申请者先在私有暂存目录 .yuzu-backup-blobs.lock.stage.<uuid> 内写入唯一文件 owner-<uuid>，再原子 rename 到锁目录；
 *   · POSIX rename(非空目录, 目标) 仅当目标不存在或为空目录时成功，目标非空（已被别人持有）必原子返回 ENOTEMPTY/EEXIST；
 *   · 过期锁回收绝不对锁目录执行 rename 或 rm -rf，而是仅按读取到的精确旧文件名 unlink(owner-<旧uuid>)；
 *     即使两进程同时 stat 过期锁，A 回收并原子发布新锁后，B 延迟执行的 unlink(旧文件名) 只返回 ENOENT，无法破坏 A 的新锁；
 *   · 退出时仅 unlink 自己的 owner-<uuid> 并 rmdir 空锁目录（若已被他人 rename 接管则 rmdir 返回 ENOTEMPTY 安全忽略）。
 */
export async function withBackupDirLock<T>(backupDir: string, fn: () => Promise<T>, opts: { timeoutMs?: number; staleMs?: number; pollMs?: number } = {}): Promise<T> {
  const lockDir = join(backupDir, BACKUP_DIR_LOCK);
  const token = randomUUID();
  const ownerName = `${OWNER_FILE_PREFIX}${token}`;
  const stageDir = join(backupDir, `${BACKUP_DIR_LOCK}.stage.${token}`);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleMs = opts.staleMs ?? DEFAULT_LOCK_STALE_MS;
  const basePollMs = opts.pollMs ?? DEFAULT_LOCK_POLL_MS;
  const deadline = Date.now() + timeoutMs;

  await mkdir(stageDir);
  try {
    await writeFile(join(stageDir, ownerName), `${token}\n${Date.now()}\n`);
    let acquired = false;
    let attempt = 0;
    while (!acquired) {
      try {
        await rename(stageDir, lockDir);
        acquired = true;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;

        // 检视锁目录内的 owner 文件：仅对超期的精确旧文件名执行 unlink，绝不改名或整目录删除锁目录
        let retryNow = false;
        let entries: string[] | null = null;
        try {
          entries = await readdir(lockDir);
        } catch (readErr) {
          if ((readErr as { code?: string }).code === 'ENOENT') retryNow = true;
        }
        if (entries) {
          if (entries.length === 0) {
            retryNow = true;
          } else {
            for (const entry of entries) {
              if (!OWNER_FILE_RE.test(entry)) continue;
              const entryPath = join(lockDir, entry);
              const st = await stat(entryPath).catch(() => null);
              if (st && Date.now() - st.mtimeMs > staleMs) {
                const unlinked = await unlink(entryPath).then(
                  () => true,
                  () => false,
                );
                if (unlinked) retryNow = true;
              }
            }
          }
        }
        if (Date.now() >= deadline) {
          throw new Error(`等待备份目录锁超时（${BACKUP_DIR_LOCK}）：另一项备份或清理任务仍在进行`);
        }
        if (retryNow) continue;
        attempt++;
        const waitMs = Math.min(250, basePollMs * Math.min(attempt, 5));
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  const liveOwnerPath = join(lockDir, ownerName);
  const heartbeatMs = Math.min(LOCK_HEARTBEAT_MS, Math.max(50, Math.floor(staleMs / 3)));
  const heartbeat = setInterval(() => {
    const t = new Date();
    void utimes(liveOwnerPath, t, t).catch(() => undefined);
  }, heartbeatMs);
  heartbeat.unref?.();

  try {
    return await fn();
  } finally {
    clearInterval(heartbeat);
    await unlink(liveOwnerPath).catch(() => undefined);
    await rmdir(lockDir).catch(() => undefined);
  }
}

/** 核对专用卷目录的标记文件（必须存在且与当前实例一致，防止读到未挂卷的空目录或错卷） */
async function checkVolumeMarkerRequired(dir: string, instance: string | undefined): Promise<'ok' | 'marker_missing' | 'marker_mismatch'> {
  if (!instance) return 'marker_mismatch';
  const markerPath = join(dir, BLOB_VOLUME_MARKER);
  let raw: string;
  try {
    raw = await readFile(markerPath, 'utf8');
  } catch (error) {
    return (error as { code?: string }).code === 'ENOENT' ? 'marker_missing' : 'marker_mismatch';
  }
  try {
    const parsed = JSON.parse(raw) as { instance?: unknown; volume?: unknown };
    if (!parsed || parsed.instance !== instance || typeof parsed.volume !== 'string' || !parsed.volume.trim()) {
      return 'marker_mismatch';
    }
    return 'ok';
  } catch {
    return 'marker_mismatch';
  }
}

/** 只读检查源目录（backup 容器挂载的 YUZU_BLOB_DIR 可以是 :ro，但仍须有本实例标记文件） */
async function checkReadableBlobDir(dir: string, instance: string | undefined): Promise<string | null> {
  try {
    const st = await stat(dir);
    if (!st.isDirectory()) return 'not_directory';
    await access(dir, fsc.R_OK | fsc.X_OK);
  } catch {
    return 'unmounted';
  }
  const marker = await checkVolumeMarkerRequired(dir, instance);
  return marker === 'ok' ? null : marker;
}

/** 打开并按 B9 专用卷防护（标记、独立挂载、剩余空间、可写权限）校验恢复目标对象存储 */
async function openValidatedDestStore(
  config: Pick<AppConfig, 'blobDir' | 'instance'>,
  opts: { store?: BlobStore | null; volume?: Omit<VolumeCheckOptions, 'instance'> } = {},
): Promise<{ ok: true; store: BlobStore } | { ok: false; reason: string; message: string }> {
  let store: BlobStore | null = opts.store !== undefined ? opts.store : blobStoreOf(config);
  if (!store) {
    if (!config.blobDir) {
      return { ok: false, reason: 'not_configured', message: '未配置 YUZU_BLOB_DIR，无法恢复库外对象' };
    }
    try {
      store = await openLocalBlobStore(config.blobDir, { instance: config.instance, ...opts.volume });
    } catch (error) {
      return { ok: false, reason: 'unwritable', message: `专用卷目录校验未通过：${errorMessage(error)}` };
    }
  }
  const health = await store.health();
  if (!health.ok) {
    const problem = health.problem ?? 'unavailable';
    return {
      ok: false,
      reason: problem,
      message: `专用卷安全校验未通过（${problem}）：拒绝写入库外对象，避免落入系统盘、错卷或空间不足`,
    };
  }
  return { ok: true, store };
}

/**
 * 增量把清单里的对象拷进备份目标 <backupDir>/blobs/<key>：
 *   · 备份目标里已有且长度与摘要对得上的跳过（reused）；
 *   · 新的从应用对象存储（测试注入的 sim / local）或 YUZU_BLOB_DIR（只读兼容）拷过来并读回核对（mode 0o644 以便宿主异地上传与恢复读取）；
 *   · 没拷成的全部记进 missing，不中止其余对象，调用方据此把这份备份记为 verified=false。
 */
export async function syncBackupBlobs(config: Pick<AppConfig, 'blobDir' | 'instance'>, backupDir: string, objects: readonly BlobManifestObject[]): Promise<BlobBackupSyncResult> {
  const result: BlobBackupSyncResult = { copied: [], reused: [], missing: [] };
  if (objects.length === 0) return result;

  const store = blobStoreOf(config);
  const tmpDir = join(backupDir, BLOBS_DIR, BLOBS_TMP_DIR);
  let dirProblem: string | null = null;
  if (!store && config.blobDir) dirProblem = await checkReadableBlobDir(config.blobDir, config.instance);

  for (const obj of objects) {
    const dest = blobBackupObjectPath(backupDir, obj.key);
    try {
      if ((await fileIntact(dest, obj.sha256, obj.size)) === 'ok') {
        result.reused.push(obj.key);
        continue;
      }
    } catch (error) {
      result.missing.push({ key: obj.key, reason: reasonOf(error) });
      continue;
    }

    if (store) {
      try {
        if (store.kind === 'sim') {
          const h = await store.health();
          if (!h.ok) {
            result.missing.push({ key: obj.key, reason: h.problem ?? 'unavailable' });
            continue;
          }
        }
        const stream = await store.get(obj.key, obj.size);
        await writeStreamAtomicVerified(stream, dest, tmpDir, obj.sha256, obj.size, 0o644);
        result.copied.push(obj.key);
      } catch (error) {
        result.missing.push({ key: obj.key, reason: reasonOf(error) });
      }
      continue;
    }

    if (!config.blobDir) {
      result.missing.push({ key: obj.key, reason: 'not_configured' });
      continue;
    }
    if (dirProblem) {
      result.missing.push({ key: obj.key, reason: dirProblem });
      continue;
    }
    const src = blobDirObjectPath(config.blobDir, obj.key);
    try {
      const state = await fileIntact(src, obj.sha256, obj.size);
      if (state !== 'ok') {
        result.missing.push({ key: obj.key, reason: state });
        continue;
      }
      await writeStreamAtomicVerified(createReadStream(src), dest, tmpDir, obj.sha256, obj.size, 0o644);
      result.copied.push(obj.key);
    } catch (error) {
      result.missing.push({ key: obj.key, reason: reasonOf(error) });
    }
  }
  return result;
}

/** 读并校验 .blobs.json（连同与 .dump.json 的交叉核对）；旧备份没有 .blobs.json 且 .json 没要求时返回 manifest=null */
async function loadAndCheckManifest(dumpFile: string, hints: BackupManifestBlobHints | null): Promise<{ ok: true; manifest: BlobManifestFile | null; note?: string } | { ok: false; error: string }> {
  const manifestPath = blobManifestFilePath(dumpFile);
  const hasFile = await exists(manifestPath);
  const expectedRequired = Boolean(hints?.blobsManifest || (hints?.blobCount ?? 0) > 0);
  if (!hasFile) {
    if (expectedRequired) {
      return { ok: false, error: `备份说明记录有对象清单（${hints?.blobsManifest ?? `${basename(dumpFile)}.blobs.json`}），但清单文件不存在` };
    }
    return { ok: true, manifest: null, note: '· 备份旁没有 .blobs.json 对象清单（旧版备份，按无库外对象处理）' };
  }
  let manifest: BlobManifestFile;
  try {
    manifest = parseBlobManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
  } catch (error) {
    return { ok: false, error: `对象清单文件无效（${basename(manifestPath)}）：${errorMessage(error)}` };
  }
  if (hints?.blobDigest && hints.blobDigest !== manifest.digest) {
    return {
      ok: false,
      error: `对象清单摘要与 .json 说明不一致（.json 记录 ${hints.blobDigest.slice(0, 12)}…，清单 ${manifest.digest.slice(0, 12)}…）`,
    };
  }
  if (hints?.blobCount != null && hints.blobCount !== manifest.objects.length) {
    return { ok: false, error: `对象清单数量与 .json 说明不一致（.json 记录 ${hints.blobCount} 个，清单 ${manifest.objects.length} 个）` };
  }
  return { ok: true, manifest };
}

/** 检查线上卷/模拟存储里有没有完好的同一个对象 */
async function onlineHasIntact(config: Pick<AppConfig, 'blobDir' | 'instance'>, obj: BlobManifestObject): Promise<boolean> {
  const store = blobStoreOf(config);
  if (store) {
    try {
      if (store.kind === 'sim' && !(await store.health()).ok) return false;
      const stream = await store.get(obj.key, obj.size);
      stream.destroy();
      return true;
    } catch {
      return false;
    }
  }
  if (!config.blobDir) return false;
  if ((await checkReadableBlobDir(config.blobDir, config.instance)) !== null) return false;
  try {
    return (await fileIntact(blobDirObjectPath(config.blobDir, obj.key), obj.sha256, obj.size)) === 'ok';
  } catch {
    return false;
  }
}

/** 读取 .dump.json 中的对象清单提示字段（不存在或损坏返回 null） */
async function readDumpHints(dumpFile: string): Promise<BackupManifestBlobHints | null> {
  const jsonPath = `${dumpFile}.json`;
  if (!(await exists(jsonPath))) return null;
  try {
    return JSON.parse(await readFile(jsonPath, 'utf8')) as BackupManifestBlobHints;
  } catch {
    return null;
  }
}

/**
 * 核对备份的对象清单与对象完整性：
 *   · verify-backup：只核对备份目录自己的 blobs/（allowOnlineConfig 留空），确保备份本身完整；
 *   · restore.sh / rollback.sh 恢复前：传 allowOnlineConfig 与 checkDestConfig，清单中每个对象完好且目标专用卷满足 B9 防护才放行。
 */
export async function verifyBackupBlobs(
  dumpFile: string,
  opts: {
    dumpManifest?: BackupManifestBlobHints | null;
    allowOnlineConfig?: Pick<AppConfig, 'blobDir' | 'instance'> | null;
    checkDestConfig?: Pick<AppConfig, 'blobDir' | 'instance'> | null;
    destStore?: BlobStore | null;
    volume?: Omit<VolumeCheckOptions, 'instance'>;
  } = {},
): Promise<VerifyBlobsResult> {
  const hints = opts.dumpManifest !== undefined ? opts.dumpManifest : await readDumpHints(dumpFile);
  const loaded = await loadAndCheckManifest(dumpFile, hints);
  if (!loaded.ok) {
    return { ok: false, manifest: null, missing: [], fromBackup: 0, fromOnline: 0, lines: [`✗ ${loaded.error}`] };
  }
  if (!loaded.manifest) {
    return { ok: true, manifest: null, missing: [], fromBackup: 0, fromOnline: 0, lines: [loaded.note!] };
  }
  const manifest = loaded.manifest;
  const backupDir = dirname(dumpFile);
  const lines: string[] = [];
  const missing: MissingBlob[] = [];
  let fromBackup = 0;
  let fromOnline = 0;

  if (manifest.objects.length > 0 && (opts.checkDestConfig || opts.destStore !== undefined)) {
    const destCheck = await openValidatedDestStore(opts.checkDestConfig ?? { blobDir: null, instance: 'unset' }, {
      store: opts.destStore,
      volume: opts.volume,
    });
    if (!destCheck.ok) {
      lines.push(`✗ ${destCheck.message}`);
      return { ok: false, manifest, missing: [], fromBackup: 0, fromOnline: 0, lines };
    }
  }

  for (const obj of manifest.objects) {
    const inBackup = await fileIntact(blobBackupObjectPath(backupDir, obj.key), obj.sha256, obj.size).catch((e) => reasonOf(e));
    if (inBackup === 'ok') {
      fromBackup++;
      continue;
    }
    if (opts.allowOnlineConfig && (await onlineHasIntact(opts.allowOnlineConfig, obj))) {
      fromOnline++;
      continue;
    }
    missing.push({ key: obj.key, reason: inBackup });
  }

  if (missing.length > 0) {
    lines.push(`✗ 对象清单校验未通过（共 ${manifest.objects.length} 个，缺失或损坏 ${missing.length} 个）：${missing.map((m) => `${m.key}（${m.reason}）`).join('、')}`);
    return { ok: false, manifest, missing, fromBackup, fromOnline, lines };
  }
  if (manifest.objects.length === 0) {
    lines.push(`✓ 对象清单完整（0 个库外对象，摘要 ${manifest.digest.slice(0, 12)}…）`);
  } else {
    const detail = fromOnline > 0 ? `备份目录 ${fromBackup} 个，线上专用卷已有 ${fromOnline} 个` : `${fromBackup} 个均在备份目录`;
    lines.push(`✓ 对象清单与内容校验通过（${manifest.objects.length} 个库外对象，${detail}，摘要 ${manifest.digest.slice(0, 12)}…）`);
  }
  return { ok: true, manifest, missing, fromBackup, fromOnline, lines };
}

/**
 * 恢复数据库后把清单里的对象经 BlobStore（强制执行 B9 专用卷标记、独立挂载与剩余空间防护）拷进 YUZU_BLOB_DIR（已有且对得上的跳过），
 * 并可传 sql 核对恢复后库内引用的对象清单 digest 与 .blobs.json 一致（两个都对上才启动应用）。
 */
export async function restoreBackupBlobs(
  dumpFile: string,
  config: Pick<AppConfig, 'blobDir' | 'instance'>,
  opts: { sql?: Sql | null; store?: BlobStore | null; volume?: Omit<VolumeCheckOptions, 'instance'> } = {},
): Promise<RestoreBlobsResult> {
  const hints = await readDumpHints(dumpFile);
  const loaded = await loadAndCheckManifest(dumpFile, hints);
  if (!loaded.ok) {
    return { ok: false, manifest: null, copied: [], skipped: [], missing: [], lines: [`✗ ${loaded.error}`] };
  }
  const manifest = loaded.manifest;
  const lines: string[] = [];
  const copied: string[] = [];
  const skipped: string[] = [];
  const missing: MissingBlob[] = [];
  let ok = true;

  if (manifest && manifest.objects.length > 0) {
    const dest = await openValidatedDestStore(config, { store: opts.store, volume: opts.volume });
    if (!dest.ok) {
      return {
        ok: false,
        manifest,
        copied,
        skipped,
        missing: manifest.objects.map((o) => ({ key: o.key, reason: dest.reason })),
        lines: [`✗ ${dest.message}（共 ${manifest.objects.length} 个对象未写入）`],
      };
    }
    const store = dest.store;
    const backupDir = dirname(dumpFile);
    for (const obj of manifest.objects) {
      let already = false;
      try {
        const s = await store.get(obj.key, obj.size);
        s.destroy();
        already = true;
      } catch {
        already = false;
      }
      if (already) {
        skipped.push(obj.key);
        continue;
      }
      const src = blobBackupObjectPath(backupDir, obj.key);
      const state = await fileIntact(src, obj.sha256, obj.size).catch((e) => reasonOf(e));
      if (state !== 'ok') {
        missing.push({ key: obj.key, reason: state });
        continue;
      }
      try {
        await store.put(obj.domain, obj.sha256, createReadStream(src), obj.size);
        copied.push(obj.key);
      } catch (error) {
        missing.push({ key: obj.key, reason: reasonOf(error) });
      }
    }

    if (missing.length > 0) {
      ok = false;
      lines.push(`✗ 恢复库外对象失败（${missing.length} 个）：${missing.map((m) => `${m.key}（${m.reason}）`).join('、')}`);
    } else {
      lines.push(`✓ 库外对象已到位：新拷入 ${copied.length} 个，专用卷已有跳过 ${skipped.length} 个`);
    }
  } else if (manifest) {
    lines.push('✓ 对象清单为空（0 个库外对象）');
  } else {
    lines.push(loaded.note!);
  }

  if (opts.sql) {
    try {
      const dbObjects = await queryBlobManifestObjects(opts.sql);
      const dbDigest = computeBlobManifestDigest(dbObjects);
      if (!manifest) {
        if (dbObjects.length > 0) {
          ok = false;
          lines.push(`✗ 恢复后的数据库引用了 ${dbObjects.length} 个库外对象，但备份旁没有 .blobs.json 清单`);
        } else {
          lines.push('✓ 恢复后的数据库无库外对象引用（与旧版备份一致）');
        }
      } else if (dbDigest !== manifest.digest || dbObjects.length !== manifest.objects.length) {
        ok = false;
        lines.push(`✗ 恢复后数据库的对象清单摘要与备份不一致（清单 ${manifest.digest.slice(0, 12)}…/${manifest.objects.length} 个，恢复库 ${dbDigest.slice(0, 12)}…/${dbObjects.length} 个）`);
      } else {
        lines.push(`✓ 恢复后数据库的对象清单摘要与备份一致（${dbDigest.slice(0, 12)}…）`);
      }
    } catch (error) {
      ok = false;
      lines.push(`✗ 核对恢复后数据库的对象清单失败：${errorMessage(error)}`);
    }
  }

  return { ok, manifest, copied, skipped, missing, lines };
}

/**
 * 清理备份目标目录里已不被任何保留清单引用的 blobs/<key>（备份目标自己的清理，与 S4 线上 GC 无关）。
 * 安全兜底：
 *   · 存在正在写入的 .partial（1 小时内）时本轮不清理 blobs/，避免撞上并发手动备份；
 *   · 任一保留备份的 .blobs.json 损坏或按 .json 应存在却缺失时，中止清理，宁可多留也不误删；
 *   · 只删 mtime 距今满 minAgeMs（默认 1 小时）的孤立对象。
 */
export async function pruneBackupBlobs(backupDir: string, remainingDumpNames: readonly string[], now: number, opts: { minAgeMs?: number } = {}): Promise<string[]> {
  const blobsRoot = join(backupDir, BLOBS_DIR);
  if (!(await exists(blobsRoot))) return [];

  const rootNames = await readdir(backupDir).catch(() => [] as string[]);
  for (const name of rootNames) {
    if (!name.endsWith('.partial')) continue;
    const st = await stat(join(backupDir, name)).catch(() => null);
    if (st && now - st.mtimeMs < DEFAULT_PRUNE_MIN_AGE_MS) return [];
  }

  // 清理 blobs/.tmp/ 中超过 24 小时的残留临时文件
  const tmpDir = join(blobsRoot, BLOBS_TMP_DIR);
  const tmpNames = await readdir(tmpDir).catch(() => [] as string[]);
  for (const name of tmpNames) {
    const p = join(tmpDir, name);
    const st = await stat(p).catch(() => null);
    if (st?.isFile() && now - st.mtimeMs > STALE_TMP_AGE_MS) await rm(p, { force: true });
  }

  const keepKeys = new Set<string>();
  for (const dumpName of remainingDumpNames) {
    const dumpPath = join(backupDir, dumpName);
    const hints = await readDumpHints(dumpPath);
    const loaded = await loadAndCheckManifest(dumpPath, hints);
    if (!loaded.ok) return [];
    if (loaded.manifest) {
      for (const obj of loaded.manifest.objects) keepKeys.add(obj.key);
    }
  }

  const minAgeMs = opts.minAgeMs ?? DEFAULT_PRUNE_MIN_AGE_MS;
  const removed: string[] = [];
  for (const domain of BLOB_DOMAINS) {
    const domainDir = join(blobsRoot, domain);
    const prefixes = await readdir(domainDir).catch(() => [] as string[]);
    for (const p2 of prefixes) {
      if (!/^[0-9a-f]{2}$/.test(p2)) continue;
      const prefixDir = join(domainDir, p2);
      const files = await readdir(prefixDir).catch(() => [] as string[]);
      for (const name of files) {
        const key = `${domain}/${p2}/${name}`;
        try {
          parseBlobKey(key);
        } catch {
          continue;
        }
        if (keepKeys.has(key)) continue;
        const p = join(prefixDir, name);
        const st = await stat(p).catch(() => null);
        if (!st?.isFile() || now - st.mtimeMs < minAgeMs) continue;
        await rm(p, { force: true });
        removed.push(key);
      }
      const left = await readdir(prefixDir).catch(() => [] as string[]);
      if (left.length === 0) await rmdir(prefixDir).catch(() => undefined);
    }
  }
  return removed.sort();
}

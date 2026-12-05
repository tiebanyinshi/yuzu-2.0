// 附件存到库外（QM14 S1，docs/BLOB_OFFLOAD.md 第 4 节）：对象存储接口 BlobStore 与两个后端。
//   · local：部署用，写到 YUZU_BLOB_DIR（专用卷的挂载点）。每次写之前核对卷（B9）：标记文件在、实例对得上、不和根目录在同一个设备上、
//     剩余空间够（默认 5 GB 与 5% 取大）；有一样不满足就拒绝这一次写（「附件存储不可用，请联系管理员」），不回落到系统盘、不写回库里；
//   · sim：设计、试点、测试用，写到给定目录，不核对卷；可以注入写不进去、写到一半写满、慢（第 4.4 节的用例）。
// key 按内容寻址、不可变：<安全域>/<sha256 前两位>/<sha256>（B3）。
// 写：临时文件（卷里的 .tmp/）→ fsync → 改名到 key → 读回算 SHA-256，对得上才算写好；已有同 key、内容对得上的直接算写好（同一编号重提、
// 同一内容并发写）。写失败临时文件删掉；进程写到一半退出留下的临时文件不算对象，下次启动清理（cleanupTemp）。
// 读整个对象：先核对长度与摘要，对上了才往外给（不给半截内容）；读一段（Range/206）不核对整体摘要，由后台核对另外跑。
// 这一层不碰数据库：登记 blob_objects、开关、后台核对在 modules/blobs.ts（事务外先 put，事务里只插行，B7）。

import { createHash, randomUUID } from 'node:crypto';
import { constants as fsc, createReadStream } from 'node:fs';
import { access, link, mkdir, open, readdir, readFile, rename, rmdir, stat, statfs, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { AppError } from './errors';

/** 安全域（第 2.1 节）：一个安全域一个目录前缀，域与域之间不去重、不互读（B4） */
export const BLOB_DOMAINS = ['training', 'training-staging', 'oa', 'payroll', 'erp', 'govflow', 'design', 'media'] as const;
export type BlobDomain = (typeof BLOB_DOMAINS)[number];

/** 专用卷根目录的标记文件：{"instance":"<YUZU_INSTANCE>","volume":"<卷编号>"} */
export const BLOB_VOLUME_MARKER = '.yuzu-blob-volume';
const TMP_DIR = '.tmp';
const QUARANTINE_DIR = '.quarantine';
/** 临时文件多久没动算进程退出时留下的（写着的每次写都会更新修改时间） */
const TMP_STALE_MS = 10 * 60_000;
const SHA_RE = /^[0-9a-f]{64}$/;
const KEY_RE = new RegExp(`^(${BLOB_DOMAINS.join('|')})/([0-9a-f]{2})/([0-9a-f]{64})$`);

export function blobKey(domain: BlobDomain, sha256: string): string {
  if (!BLOB_DOMAINS.includes(domain)) throw new Error(`没有这个安全域：${domain}`);
  if (!SHA_RE.test(sha256)) throw new Error('摘要不是 64 位十六进制');
  return `${domain}/${sha256.slice(0, 2)}/${sha256}`;
}

/** 拆开 key（也防路径穿越：只认 blobKey 写出来的样子） */
export function parseBlobKey(key: string): { domain: BlobDomain; sha256: string } {
  const m = KEY_RE.exec(key);
  if (!m || m[2] !== m[3]!.slice(0, 2)) throw new Error(`不认识的对象 key：${key.slice(0, 80)}`);
  return { domain: m[1] as BlobDomain, sha256: m[3]! };
}

/** 卷的问题（健康检查只报代号，不报路径） */
export type BlobVolumeProblem = 'unwritable' | 'marker_missing' | 'marker_mismatch' | 'same_device' | 'low_space' | 'simulated';
export interface BlobHealth {
  ok: boolean;
  problem: BlobVolumeProblem | null;
}

export const BLOB_UNAVAILABLE_MESSAGE = '附件存储不可用，请联系管理员';
export const blobUnavailable = (problem: string) => new AppError(503, 'BLOB_STORE_UNAVAILABLE', BLOB_UNAVAILABLE_MESSAGE, { problem });
export const blobMissing = (key: string) => new AppError(500, 'BLOB_MISSING', '附件内容找不到了，请联系管理员', { key });
export const blobCorrupt = (key: string) => new AppError(500, 'BLOB_CORRUPT', '附件内容校验不对，请联系管理员', { key });
const blobInputMismatch = () => new AppError(422, 'BLOB_DIGEST_MISMATCH', '文件内容与摘要或长度对不上，请重新上传');

export interface StoredBlobFile {
  domain: BlobDomain;
  key: string;
  sha256: string;
  size: number;
  mtimeMs: number;
}

export interface BlobStore {
  readonly kind: 'local' | 'sim';
  /** 写一个对象（见文件头）；existed：已有同 key、内容对得上的，这一次没有再写 */
  put(domain: BlobDomain, sha256: string, body: Buffer | AsyncIterable<Buffer | Uint8Array>, size: number): Promise<{ key: string; existed: boolean }>;
  /** 读整个对象：先核对长度（给了的话）与摘要，对上了才返回；对象不在报 BLOB_MISSING，不对报 BLOB_CORRUPT */
  get(key: string, size?: number): Promise<Readable>;
  /** 读一段 [start, end]（含两头，Range/206 用）；不核对整体摘要 */
  getRange(key: string, start: number, end: number): Promise<Readable>;
  /** 有没有、多大（备份清单、对账用） */
  stat(key: string): Promise<{ size: number } | null>;
  /** 只给 GC 用（S4）；业务代码不调 */
  remove(key: string): Promise<void>;
  /** S4 GC：同卷原子改名移入 .quarantine/<key>（业务代码不调） */
  quarantine(key: string): Promise<'moved' | 'already_quarantined' | 'missing'>;
  /** S4 GC / 人工拿回：校验 .quarantine/<key> 完整性后同卷原子改名放回原路径 */
  restoreQuarantined(key: string, sha256: string, size?: number): Promise<'restored' | 'already_live' | 'missing' | 'corrupt'>;
  /** S4 GC：仅删除 .quarantine/<key>（绝不碰在线路径；隔离期满且复查四条件通过才调） */
  removeQuarantined(key: string): Promise<boolean>;
  /** S4 GC：扫描卷上在线路径中的对象文件（跳过 .tmp 与 .quarantine，供发现超 24 小时未登记孤儿文件） */
  listObjects(domain?: BlobDomain): Promise<StoredBlobFile[]>;
  /** 现在能不能写（健康检查、开关切换前核对） */
  health(): Promise<BlobHealth>;
  /** 清理进程退出时留下的临时文件，返回清了几个（启动时调） */
  cleanupTemp(now?: number): Promise<number>;
}

export interface VolumeCheckOptions {
  /** 这个实例的 YUZU_INSTANCE（标记文件里的要对得上） */
  instance: string;
  /** 和哪个目录比设备号，默认根目录 */
  rootDir?: string;
  /** 剩余空间下限：默认 5 GB 与 5% 取大 */
  minFreeBytes?: number;
  minFreeRatio?: number;
  /** 用例用：换掉取设备号、取空间的办法（用例所在的临时目录一般和根目录同一个设备） */
  probe?: VolumeProbe;
}
export interface VolumeProbe {
  device(path: string): Promise<number>;
  space(path: string): Promise<{ free: number; total: number }>;
}
const fsProbe: VolumeProbe = {
  device: async (p) => (await stat(p)).dev,
  space: async (p) => {
    const s = await statfs(p);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  },
};

/** 模拟后端的故障（第 4.4 节）：用例里改这个对象的字段即可 */
export interface SimFaults {
  /** 写不进去（掉盘、卷没挂） */
  unavailable?: boolean;
  /** 写到第几个字节时报 ENOSPC（写到一半写满） */
  enospcAfterBytes?: number;
  /** 每次写、读之前停多少毫秒（慢） */
  delayMs?: number;
}

const FS_UNAVAILABLE = new Set(['ENOSPC', 'EDQUOT', 'EIO', 'EROFS', 'EACCES', 'EPERM', 'ENOTDIR']);
function mapFsError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code = (error as { code?: string })?.code;
  return code && FS_UNAVAILABLE.has(code) ? blobUnavailable(code.toLowerCase()) : error;
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function* asChunks(body: Buffer | AsyncIterable<Buffer | Uint8Array>): AsyncGenerator<Buffer> {
  if (Buffer.isBuffer(body)) {
    if (body.length) yield body;
    return;
  }
  for await (const c of body) yield Buffer.isBuffer(c) ? c : Buffer.from(c);
}

export class FsBlobStore implements BlobStore {
  readonly kind: 'local' | 'sim';
  readonly dir: string;
  private readonly volume: VolumeCheckOptions | null;
  /** 只有 sim 用 */
  readonly faults: SimFaults;

  constructor(opts: { kind: 'local'; dir: string; volume: VolumeCheckOptions } | { kind: 'sim'; dir: string; faults?: SimFaults }) {
    this.kind = opts.kind;
    this.dir = opts.dir;
    this.volume = opts.kind === 'local' ? opts.volume : null;
    this.faults = opts.kind === 'sim' ? (opts.faults ?? {}) : {};
  }

  /** 对象在卷上的路径（用例用来弄坏、删掉对象） */
  pathOf(key: string): string {
    const { domain, sha256 } = parseBlobKey(key);
    return join(this.dir, domain, sha256.slice(0, 2), sha256);
  }

  /** 对象在同卷隔离区中的路径：.quarantine/<domain>/<前两位>/<sha256> */
  quarantinePathOf(key: string): string {
    const { domain, sha256 } = parseBlobKey(key);
    return join(this.dir, QUARANTINE_DIR, domain, sha256.slice(0, 2), sha256);
  }

  private async syncDir(dir: string): Promise<void> {
    const d = await open(dir, 'r').catch(() => null);
    if (!d) return;
    await d.sync().catch(() => undefined);
    await d.close().catch(() => undefined);
  }

  async health(): Promise<BlobHealth> {
    if (this.kind === 'sim') return this.faults.unavailable ? { ok: false, problem: 'simulated' } : { ok: true, problem: null };
    const v = this.volume!;
    const bad = (problem: BlobVolumeProblem): BlobHealth => ({ ok: false, problem });
    try {
      await access(this.dir, fsc.R_OK | fsc.W_OK | fsc.X_OK);
    } catch {
      return bad('unwritable');
    }
    let marker: { instance?: unknown; volume?: unknown };
    try {
      marker = JSON.parse(await readFile(join(this.dir, BLOB_VOLUME_MARKER), 'utf8')) as typeof marker;
    } catch (error) {
      return bad((error as { code?: string }).code === 'ENOENT' ? 'marker_missing' : 'marker_mismatch');
    }
    if (!marker || marker.instance !== v.instance || typeof marker.volume !== 'string' || !marker.volume.trim()) return bad('marker_mismatch');
    const probe = v.probe ?? fsProbe;
    try {
      if ((await probe.device(this.dir)) === (await probe.device(v.rootDir ?? '/'))) return bad('same_device');
      const { free, total } = await probe.space(this.dir);
      if (free < Math.max(v.minFreeBytes ?? 5 * 1024 ** 3, total * (v.minFreeRatio ?? 0.05))) return bad('low_space');
    } catch {
      return bad('unwritable');
    }
    return { ok: true, problem: null };
  }

  private async delay(): Promise<void> {
    if (this.faults.delayMs) await new Promise((r) => setTimeout(r, this.faults.delayMs));
  }

  /** 卷上的这个对象在、长度与摘要都对得上 */
  private async intact(path: string, sha256: string, size?: number): Promise<'ok' | 'missing' | 'corrupt'> {
    let st;
    try {
      st = await stat(path);
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return 'missing';
      throw mapFsError(error);
    }
    if (!st.isFile() || (size != null && st.size !== size)) return 'corrupt';
    return (await hashFile(path)) === sha256 ? 'ok' : 'corrupt';
  }

  async put(domain: BlobDomain, sha256: string, body: Buffer | AsyncIterable<Buffer | Uint8Array>, size: number) {
    const key = blobKey(domain, sha256);
    if (!Number.isSafeInteger(size) || size < 0) throw blobInputMismatch();
    const h = await this.health();
    if (!h.ok) throw blobUnavailable(h.problem!);
    await this.delay();
    const final = this.pathOf(key);
    const quarantined = this.quarantinePathOf(key);
    if ((await this.intact(final, sha256, size)) === 'ok') return { key, existed: true };
    // 若同内容对象正在隔离区且完好，优先同卷硬链接回在线路径（0 字节额外占用；保留隔离副本直到调用方事务提交后再清，事务回滚不破坏隔离区）
    if ((await this.intact(quarantined, sha256, size)) === 'ok') {
      try {
        await mkdir(dirname(final), { recursive: true });
        await link(quarantined, final);
        await this.syncDir(dirname(final));
        if ((await this.intact(final, sha256, size)) === 'ok') return { key, existed: true };
      } catch (error) {
        if ((error as { code?: string }).code === 'EEXIST' && (await this.intact(final, sha256, size)) === 'ok') {
          return { key, existed: true };
        }
        // 文件系统不支持硬链接或其他异常时，继续走正常从 body 写入路径
      }
    }
    const tmpDir = join(this.dir, TMP_DIR);
    const tmp = join(tmpDir, `${sha256}.${process.pid}.${randomUUID()}`);
    try {
      await mkdir(tmpDir, { recursive: true });
      const fh = await open(tmp, 'wx', 0o640);
      try {
        const hash = createHash('sha256');
        let written = 0;
        for await (const chunk of asChunks(body)) {
          if (written + chunk.length > size) throw blobInputMismatch();
          const limit = this.faults.enospcAfterBytes;
          if (limit != null && written + chunk.length > limit) {
            await fh.write(chunk.subarray(0, Math.max(0, limit - written)));
            throw Object.assign(new Error('ENOSPC: no space left on device（模拟）'), { code: 'ENOSPC' });
          }
          await fh.write(chunk);
          hash.update(chunk);
          written += chunk.length;
        }
        if (written !== size || hash.digest('hex') !== sha256) throw blobInputMismatch();
        await fh.sync();
      } finally {
        await fh.close();
      }
      await mkdir(dirname(final), { recursive: true });
      await rename(tmp, final);
      // 改名也落盘：目录项 fsync（不支持的文件系统上忽略）
      const d = await open(dirname(final), 'r');
      await d.sync().catch(() => undefined);
      await d.close();
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw mapFsError(error);
    }
    // 读回核对：写进去的和读出来的对不上（盘坏了），这个对象不算写好、删掉
    if ((await this.intact(final, sha256, size)) !== 'ok') {
      await unlink(final).catch(() => undefined);
      throw blobUnavailable('readback_mismatch');
    }
    return { key, existed: false };
  }

  async get(key: string, size?: number): Promise<Readable> {
    const { sha256 } = parseBlobKey(key);
    await this.delay();
    const path = this.pathOf(key);
    const state = await this.intact(path, sha256, size);
    if (state === 'missing') throw blobMissing(key);
    if (state === 'corrupt') throw blobCorrupt(key);
    return createReadStream(path);
  }

  async getRange(key: string, start: number, end: number): Promise<Readable> {
    await this.delay();
    const path = this.pathOf(key);
    const st = await this.stat(key);
    if (!st) throw blobMissing(key);
    if (start < 0 || end < start || end >= st.size) throw blobCorrupt(key);
    return createReadStream(path, { start, end });
  }

  async stat(key: string): Promise<{ size: number } | null> {
    try {
      const st = await stat(this.pathOf(key));
      return st.isFile() ? { size: st.size } : null;
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return null;
      throw mapFsError(error);
    }
  }

  async remove(key: string): Promise<void> {
    await unlink(this.pathOf(key)).catch((error: { code?: string }) => {
      if (error.code !== 'ENOENT') throw mapFsError(error);
    });
  }

  /** 卷已挂载且可写（允许 low_space：隔离、拿回与清理是同卷改名或删文件，恰恰用于腾出空间） */
  private async assertVolumeMounted(): Promise<void> {
    const h = await this.health();
    if (!h.ok && h.problem !== 'low_space') throw blobUnavailable(h.problem!);
  }

  async quarantine(key: string): Promise<'moved' | 'already_quarantined' | 'missing'> {
    await this.assertVolumeMounted();
    await this.delay();
    const src = this.pathOf(key);
    const dst = this.quarantinePathOf(key);
    const srcSt = await stat(src).catch((e: { code?: string }) => (e.code === 'ENOENT' ? null : Promise.reject(mapFsError(e))));
    if (srcSt?.isFile()) {
      try {
        await mkdir(dirname(dst), { recursive: true });
        await rename(src, dst);
        await this.syncDir(dirname(dst));
        await this.syncDir(dirname(src));
        await rmdir(dirname(src)).catch(() => undefined);
        return 'moved';
      } catch (error) {
        throw mapFsError(error);
      }
    }
    const dstSt = await stat(dst).catch((e: { code?: string }) => (e.code === 'ENOENT' ? null : Promise.reject(mapFsError(e))));
    return dstSt?.isFile() ? 'already_quarantined' : 'missing';
  }

  async restoreQuarantined(key: string, sha256: string, size?: number): Promise<'restored' | 'already_live' | 'missing' | 'corrupt'> {
    await this.assertVolumeMounted();
    await this.delay();
    const dst = this.pathOf(key);
    const src = this.quarantinePathOf(key);
    if ((await this.intact(dst, sha256, size)) === 'ok') {
      await unlink(src).catch(() => undefined);
      await rmdir(dirname(src)).catch(() => undefined);
      return 'already_live';
    }
    const qState = await this.intact(src, sha256, size);
    if (qState === 'missing') return 'missing';
    if (qState === 'corrupt') return 'corrupt';
    try {
      await mkdir(dirname(dst), { recursive: true });
      await rename(src, dst);
      await this.syncDir(dirname(dst));
      await this.syncDir(dirname(src));
      await rmdir(dirname(src)).catch(() => undefined);
    } catch (error) {
      throw mapFsError(error);
    }
    return (await this.intact(dst, sha256, size)) === 'ok' ? 'restored' : 'corrupt';
  }

  async removeQuarantined(key: string): Promise<boolean> {
    await this.assertVolumeMounted();
    await this.delay();
    const qPath = this.quarantinePathOf(key);
    try {
      await unlink(qPath);
      await this.syncDir(dirname(qPath));
      await rmdir(dirname(qPath)).catch(() => undefined);
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return false;
      throw mapFsError(error);
    }
  }

  async listObjects(domain?: BlobDomain): Promise<StoredBlobFile[]> {
    await this.assertVolumeMounted();
    await this.delay();
    const domains: readonly BlobDomain[] = domain ? [domain] : BLOB_DOMAINS;
    const out: StoredBlobFile[] = [];
    for (const d of domains) {
      const domainDir = join(this.dir, d);
      const prefixes = await readdir(domainDir).catch(() => [] as string[]);
      for (const p2 of prefixes) {
        if (!/^[0-9a-f]{2}$/.test(p2)) continue;
        const prefixDir = join(domainDir, p2);
        const files = await readdir(prefixDir).catch(() => [] as string[]);
        for (const name of files) {
          const key = `${d}/${p2}/${name}`;
          let parsed;
          try {
            parsed = parseBlobKey(key);
          } catch {
            continue;
          }
          const st = await stat(join(prefixDir, name)).catch(() => null);
          if (!st?.isFile()) continue;
          out.push({ domain: parsed.domain, key, sha256: parsed.sha256, size: st.size, mtimeMs: st.mtimeMs });
        }
      }
    }
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  async cleanupTemp(now = Date.now()): Promise<number> {
    const tmpDir = join(this.dir, TMP_DIR);
    let names: string[];
    try {
      names = await readdir(tmpDir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      const p = join(tmpDir, name);
      const st = await stat(p).catch(() => null);
      if (st?.isFile() && now - st.mtimeMs > TMP_STALE_MS) {
        await unlink(p).catch(() => undefined);
        removed++;
      }
    }
    return removed;
  }
}

/**
 * 应用启动时打开 local 后端（YUZU_BLOB_DIR 设了才开）：目录不在、不是目录、没有读写权限 → 启动报错（第 4.4 节）；
 * 卷的标记、设备、空间不对不挡启动（库里的旧附件照旧能读），只拒绝写、健康检查报出来。顺带清理上次进程留下的临时文件
 */
export async function openLocalBlobStore(dir: string, volume: VolumeCheckOptions): Promise<FsBlobStore> {
  let st;
  try {
    st = await stat(dir);
  } catch {
    throw new Error(`YUZU_BLOB_DIR 指的目录不存在：${dir}`);
  }
  if (!st.isDirectory()) throw new Error(`YUZU_BLOB_DIR 不是目录：${dir}`);
  try {
    await access(dir, fsc.R_OK | fsc.W_OK | fsc.X_OK);
  } catch {
    throw new Error(`YUZU_BLOB_DIR 没有读写权限：${dir}（应用的运行账号要能读写这个目录）`);
  }
  const store = new FsBlobStore({ kind: 'local', dir, volume });
  await store.cleanupTemp().catch(() => 0);
  return store;
}

/** 一个应用配置对应一个对象存储（没设 YUZU_BLOB_DIR 为空）：buildApp 时打开，各模块按 deps.config 取 */
const stores = new WeakMap<object, BlobStore | null>();

export async function initBlobStore(config: { blobDir: string | null; instance: string }): Promise<BlobStore | null> {
  if (stores.has(config)) return stores.get(config)!;
  const store = config.blobDir ? await openLocalBlobStore(config.blobDir, { instance: config.instance }) : null;
  stores.set(config, store);
  return store;
}

export function blobStoreOf(config: object): BlobStore | null {
  return stores.get(config) ?? null;
}

/** 用例用：给这个应用配置换上模拟后端（或清掉） */
export function setBlobStoreForTest(config: object, store: BlobStore | null): void {
  stores.set(config, store);
}

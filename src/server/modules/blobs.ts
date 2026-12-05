// 附件存到库外（QM14 S1，docs/BLOB_OFFLOAD.md 第 4 节）的库里那一半：开关 blob_offload、库外对象的登记、后台核对、健康状况。
// 对象怎么写、怎么读在 lib/blob-store.ts（不碰数据库）。
//   · 开关 blob_offload：off（默认）/ read / write。这个开关默认关，与「功能开关默认开」不同（改的是数据放在哪，店主定了才开）；
//     read：照旧写库，另外跑后台核对；write（S2 起开放）：新写放库外（培训，第 4.6 节）。
//   · 登记：事务外先 put 写好对象并读回核对，再在事务里登记（B7）；同一安全域同一份内容只有一行（并发登记也是一行）。
//   · 后台核对：开关 read / write 时每 6 小时一轮、每轮最多 200 个（最久没核对的先），对象丢了、摘要不对的改状态并记审计；
//     运维命令 blob-check --verify 一次核对全部。

import { createHash } from 'node:crypto';
import type { Db, Sql, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { BLOB_DOMAINS, blobKey, blobMissing, blobStoreOf, blobUnavailable, parseBlobKey, type BlobDomain, type BlobHealth, type BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { lockSettings } from '../lib/rule-settings';
import { settingRow, upsertSetting } from '../lib/store-settings';

export const BLOB_OFFLOAD_MODES = ['off', 'read', 'write'] as const;
export type BlobOffloadMode = (typeof BLOB_OFFLOAD_MODES)[number];
/** 当前已接入库外写/搬运的安全域（S1–S2 培训；S6 第 1 批 oa / erp / govflow；S6 第 2 批 payroll / design / media） */
export const BLOB_OFFLOAD_DOMAINS = ['training', 'oa', 'erp', 'govflow', 'payroll', 'design', 'media'] as const;
export type BlobOffloadDomain = (typeof BLOB_OFFLOAD_DOMAINS)[number];
const SETTING_KEY = 'blob_offload';

/** 对象清单协议版本号（docs/BLOB_OFFLOAD.md 第 6.1 节，与 blob_manifests.algorithm 一致） */
export const BLOB_MANIFEST_ALGORITHM = 'blob-manifest-v1';
/** 备份与写入持共享锁、S4 GC 持独占锁（LOCKING.md 总则） */
export const BLOB_GC_LOCK_KEY = 'blob_gc';

export interface BlobObjectRefTable {
  readonly table: string;
  readonly column: string;
  readonly storageColumn: string;
  readonly domain: BlobDomain;
}

const BLOB_OBJECT_REFS: readonly BlobObjectRefTable[] = [
  { table: 'training_blobs', column: 'object_id', storageColumn: 'storage', domain: 'training' },
  { table: 'oa_attachments', column: 'object_id', storageColumn: 'storage', domain: 'oa' },
  { table: 'erp_files', column: 'object_id', storageColumn: 'storage', domain: 'erp' },
  { table: 'gf_files', column: 'object_id', storageColumn: 'storage', domain: 'govflow' },
  { table: 'oa_payroll_files', column: 'object_id', storageColumn: 'storage', domain: 'payroll' },
  { table: 'design_asset_versions', column: 'object_id', storageColumn: 'storage', domain: 'design' },
  { table: 'emenu_images', column: 'object_id', storageColumn: 'storage', domain: 'media' },
  { table: 'studio_assets', column: 'object_id', storageColumn: 'storage', domain: 'media' },
  { table: 'technician_photos', column: 'object_id', storageColumn: 'storage', domain: 'media' },
] as const;

/** 列出所有引用 blob_objects 的业务表（S3 备份清单、S4 GC 共用；tests/blob-backup-manifest.test.ts 核对 pg_constraint 外键不漏登记） */
export function blobObjectRefTables(): readonly BlobObjectRefTable[] {
  return BLOB_OBJECT_REFS;
}

export interface BlobManifestObject {
  domain: BlobDomain;
  key: string;
  size: number;
  sha256: string;
}

export interface BlobManifestFile {
  algorithm: typeof BLOB_MANIFEST_ALGORITHM;
  backup: string;
  createdAt: string;
  objects: BlobManifestObject[];
  digest: string;
}

const compareKey = (a: { key: string }, b: { key: string }) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
const SHA_RE = /^[0-9a-f]{64}$/;
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** 清单摘要：objects 按 key 字节序排列后的 SHA-256（与 JSON 排版、字段顺序无关；空数组同样算出固定的 64 位摘要） */
export function computeBlobManifestDigest(objects: readonly BlobManifestObject[]): string {
  const sorted = [...objects].sort(compareKey);
  const hash = createHash('sha256');
  for (const o of sorted) hash.update(`${o.domain}\t${o.key}\t${o.size}\t${o.sha256}\n`);
  return hash.digest('hex');
}

/** 构造一份规范的对象清单（objects 按 key 排序并算好 digest） */
export function buildBlobManifest(backup: string, createdAt: string, objects: readonly BlobManifestObject[]): BlobManifestFile {
  const sorted = [...objects].sort(compareKey);
  return {
    algorithm: BLOB_MANIFEST_ALGORITHM,
    backup,
    createdAt,
    objects: sorted,
    digest: computeBlobManifestDigest(sorted),
  };
}

/** 校验并解析磁盘上的 .blobs.json 清单（算法、字段、key 防穿越、不重复、digest 一致） */
export function parseBlobManifest(raw: unknown): BlobManifestFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('对象清单不是有效的 JSON 对象');
  const m = raw as Record<string, unknown>;
  if (m.algorithm !== BLOB_MANIFEST_ALGORITHM) throw new Error(`不支持的对象清单算法：${String(m.algorithm ?? '未记录')}`);
  if (typeof m.backup !== 'string' || !m.backup.trim()) throw new Error('对象清单缺少 backup 文件名');
  if (typeof m.createdAt !== 'string' || !m.createdAt.trim()) throw new Error('对象清单缺少 createdAt');
  if (!Array.isArray(m.objects)) throw new Error('对象清单的 objects 不是数组');
  if (typeof m.digest !== 'string' || !SHA_RE.test(m.digest)) throw new Error('对象清单的 digest 格式不对');

  const seen = new Set<string>();
  const objects: BlobManifestObject[] = [];
  for (const item of m.objects) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('对象清单里有无效的对象项');
    const o = item as Record<string, unknown>;
    if (typeof o.key !== 'string') throw new Error('对象清单里有缺少 key 的项');
    const parsed = parseBlobKey(o.key);
    if (typeof o.domain !== 'string' || !(BLOB_DOMAINS as readonly string[]).includes(o.domain) || o.domain !== parsed.domain) {
      throw new Error(`对象清单项的 domain 与 key 不符：${o.key}`);
    }
    if (typeof o.sha256 !== 'string' || o.sha256 !== parsed.sha256) {
      throw new Error(`对象清单项的 sha256 与 key 不符：${o.key}`);
    }
    if (typeof o.size !== 'number' || !Number.isSafeInteger(o.size) || o.size < 0) {
      throw new Error(`对象清单项的 size 不是非负整数：${o.key}`);
    }
    if (seen.has(o.key)) throw new Error(`对象清单里有重复的 key：${o.key}`);
    seen.add(o.key);
    objects.push({ domain: parsed.domain, key: o.key, size: o.size, sha256: parsed.sha256 });
  }
  const actualDigest = computeBlobManifestDigest(objects);
  if (actualDigest !== m.digest) {
    throw new Error(`对象清单摘要不符（清单记录 ${m.digest.slice(0, 12)}…，重算 ${actualDigest.slice(0, 12)}…）：清单可能被改动`);
  }
  return {
    algorithm: BLOB_MANIFEST_ALGORITHM,
    backup: m.backup,
    createdAt: m.createdAt,
    objects: objects.sort(compareKey),
    digest: m.digest,
  };
}

/**
 * 从指定库（备份试恢复的临时库，或刚恢复完的目标库）查出所有 storage = 'external' 引用的库外对象，按 key 排序。
 * 旧版本（794 以前）没有 blob_objects 表，或尚未包含后续模块的表/列时安全跳过。
 */
export async function queryBlobManifestObjects(db: Db): Promise<BlobManifestObject[]> {
  const [hasObjects] = await db<{ ok: boolean }[]>`SELECT to_regclass('public.blob_objects') IS NOT NULL AS ok`;
  if (!hasObjects?.ok) return [];

  const byKey = new Map<string, BlobManifestObject>();
  for (const ref of blobObjectRefTables()) {
    const cols = await db<{ columnName: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${ref.table} AND column_name IN (${ref.column}, ${ref.storageColumn})`;
    if (cols.length < 2) continue;

    const rows = await db.unsafe<{ domain: string | null; key: string | null; sizeBytes: string | null; sha256: string | null }[]>(
      `SELECT DISTINCT o.domain, o.key, o.size_bytes::text AS size_bytes, o.sha256
       FROM public.${ident(ref.table)} r
       LEFT JOIN public.blob_objects o ON o.id = r.${ident(ref.column)}
       WHERE r.${ident(ref.storageColumn)} = 'external'`,
    );
    for (const r of rows) {
      if (!r.key || !r.domain || !r.sha256 || r.sizeBytes == null) {
        throw new Error(`表 ${ref.table} 中存在 storage = 'external' 但找不到对应 blob_objects 登记的行`);
      }
      const parsed = parseBlobKey(r.key);
      const size = Number(r.sizeBytes);
      if (parsed.domain !== r.domain || parsed.sha256 !== r.sha256 || !Number.isSafeInteger(size) || size < 0) {
        throw new Error(`表 ${ref.table} 引用的对象登记异常：${r.key}`);
      }
      byKey.set(r.key, { domain: parsed.domain, key: r.key, size, sha256: parsed.sha256 });
    }
  }
  return [...byKey.values()].sort(compareKey);
}

/** 给 postgres.js 的 ReservedSql 挂上 begin()（库类型声明继承 Sql 但运行时未挂 begin），在同一保留连接上开显式事务，避免再从连接池借连接导致死锁 */
function attachReservedBegin(conn: Awaited<ReturnType<Sql['reserve']>>): Sql {
  const wrapped = conn as unknown as Sql;
  (wrapped as { begin: Sql['begin'] }).begin = (async (optionsOrFn: unknown, maybeFn?: unknown) => {
    const fn = (typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn) as (tx: Tx) => Promise<unknown>;
    const opts = typeof optionsOrFn === 'string' ? optionsOrFn.replace(/[^a-z ]/gi, '').trim() : '';
    await conn.unsafe(opts ? `BEGIN ${opts}` : 'BEGIN');
    try {
      const result = await fn(conn as unknown as Tx);
      await conn.unsafe('COMMIT');
      return result;
    } catch (error) {
      await conn.unsafe('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }) as Sql['begin'];
  return wrapped;
}

/** 会话级共享咨询锁（排在所有业务锁之前，LOCKING.md 总则）：备份与写入期间持有，使用同一条保留连接执行查询与事务，避免连接池耗尽死锁，与 S4 GC 的独占锁互斥 */
export async function withBlobGcSharedLock<T>(sql: Sql, fn: (conn: Sql) => Promise<T>): Promise<T> {
  const conn = await sql.reserve();
  let locked = false;
  try {
    await conn`SELECT pg_advisory_lock_shared(hashtext(${BLOB_GC_LOCK_KEY}))`;
    locked = true;
    return await fn(attachReservedBegin(conn));
  } finally {
    if (locked) await conn`SELECT pg_advisory_unlock_shared(hashtext(${BLOB_GC_LOCK_KEY}))`.catch(() => undefined);
    conn.release();
  }
}

/** 会话级独占非阻塞咨询锁（S4 GC 专用）：拿不到（正有写入/回填/搬回/备份/另一轮 GC）立刻返回 { acquired: false }，不阻塞线上写入 */
export async function withBlobGcExclusiveTryLock<T>(sql: Sql, fn: (conn: Sql) => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const conn = await sql.reserve();
  let locked = false;
  try {
    const [row] = await conn<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtext(${BLOB_GC_LOCK_KEY})) AS ok`;
    if (!row?.ok) return { acquired: false };
    locked = true;
    const value = await fn(attachReservedBegin(conn));
    return { acquired: true, value };
  } finally {
    if (locked) await conn`SELECT pg_advisory_unlock(hashtext(${BLOB_GC_LOCK_KEY}))`.catch(() => undefined);
    conn.release();
  }
}

/** 会话级独占咨询锁（S4 人工从隔离区拿回使用，排在所有业务锁之前）：避免与并发 GC 清理或并发写入互相踩踏 */
export async function withBlobGcExclusiveLock<T>(sql: Sql, fn: (conn: Sql) => Promise<T>): Promise<T> {
  const conn = await sql.reserve();
  let locked = false;
  try {
    await conn`SELECT pg_advisory_lock(hashtext(${BLOB_GC_LOCK_KEY}))`;
    locked = true;
    return await fn(attachReservedBegin(conn));
  } finally {
    if (locked) await conn`SELECT pg_advisory_unlock(hashtext(${BLOB_GC_LOCK_KEY}))`.catch(() => undefined);
    conn.release();
  }
}

const isMode = (v: unknown): v is BlobOffloadMode => (BLOB_OFFLOAD_MODES as readonly unknown[]).includes(v);

interface BlobOffloadSettingValue {
  mode?: unknown;
  domains?: unknown;
}

/** 读取全局与各安全域的库外存储档位（training 未单独设时沿用顶层 mode；其余安全域默认 off，B8） */
export async function blobOffloadConfig(db: Db): Promise<{ mode: BlobOffloadMode; domains: Record<BlobOffloadDomain, BlobOffloadMode> }> {
  const row = await settingRow<BlobOffloadSettingValue>(db, SETTING_KEY);
  const mode: BlobOffloadMode = isMode(row?.value?.mode) ? row.value.mode : 'off';
  const rawDomains = row?.value?.domains && typeof row.value.domains === 'object' && !Array.isArray(row.value.domains) ? (row.value.domains as Record<string, unknown>) : {};
  const domains = {
    training: isMode(rawDomains.training) ? rawDomains.training : mode,
    oa: isMode(rawDomains.oa) ? rawDomains.oa : 'off',
    erp: isMode(rawDomains.erp) ? rawDomains.erp : 'off',
    govflow: isMode(rawDomains.govflow) ? rawDomains.govflow : 'off',
    payroll: isMode(rawDomains.payroll) ? rawDomains.payroll : 'off',
    design: isMode(rawDomains.design) ? rawDomains.design : 'off',
    media: isMode(rawDomains.media) ? rawDomains.media : 'off',
  } satisfies Record<BlobOffloadDomain, BlobOffloadMode>;
  return { mode, domains };
}

/** 开关现在是哪一档（不传 domain 返回顶层/培训兼容档位；传 domain 返回该安全域档位，新域默认 off） */
export async function blobOffloadMode(db: Db, domain?: BlobOffloadDomain): Promise<BlobOffloadMode> {
  const cfg = await blobOffloadConfig(db);
  return domain ? cfg.domains[domain] : cfg.mode;
}

/**
 * 换档（运维命令 blob-mode，店主定了才换）：换成 read、write 先核对卷能用（没配 YUZU_BLOB_DIR、卷不对都拒绝）；换成 off 不核对。
 * 传 opts.domain 时只改该安全域（training 同时同步顶层 mode 以兼容旧读法）；不传时改顶层 mode（保留其他安全域的独立设置）。
 * 取规则锁、记审计（照 saveRuleSetting 的写法）
 */
export async function setBlobOffloadMode(
  sql: Sql,
  store: BlobStore | null,
  mode: BlobOffloadMode,
  staffId: number,
  opts: { domain?: BlobOffloadDomain } = {},
): Promise<{ before: BlobOffloadMode; after: BlobOffloadMode }> {
  if (mode !== 'off') {
    if (!store) throw new AppError(422, 'BLOB_STORE_NOT_CONFIGURED', '没有配置附件存储（YUZU_BLOB_DIR），只能是 off');
    const h = await store.health();
    if (!h.ok) throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', `附件存储不可用（${h.problem}），先把卷准备好再换`, { problem: h.problem });
  }
  let before: BlobOffloadMode = 'off';
  await sql.begin(async (tx) => {
    await lockSettings(tx);
    const cur = await blobOffloadConfig(tx);
    const rawRow = await settingRow<BlobOffloadSettingValue>(tx, SETTING_KEY);
    const rawDomains =
      rawRow?.value?.domains && typeof rawRow.value.domains === 'object' && !Array.isArray(rawRow.value.domains)
        ? ({ ...(rawRow.value.domains as Record<string, unknown>) } as Record<string, BlobOffloadMode>)
        : {};
    // 清理非法值
    for (const k of Object.keys(rawDomains)) {
      if (!isMode(rawDomains[k])) delete rawDomains[k];
    }

    let nextMode: BlobOffloadMode = cur.mode;
    if (opts.domain) {
      before = cur.domains[opts.domain];
      if (opts.domain === 'training') {
        nextMode = mode;
        delete rawDomains.training;
      } else {
        rawDomains[opts.domain] = mode;
      }
      const nextValue = Object.keys(rawDomains).length ? { mode: nextMode, domains: rawDomains } : { mode: nextMode };
      await upsertSetting(tx, SETTING_KEY, nextValue, staffId);
      await writeAudit(tx, {
        staffId,
        action: 'settings_updated',
        targetType: 'settings',
        detail: { key: SETTING_KEY, domain: opts.domain, before: { mode: before }, after: { mode } },
      });
    } else {
      before = cur.mode;
      nextMode = mode;
      delete rawDomains.training;
      const nextValue = Object.keys(rawDomains).length ? { mode: nextMode, domains: rawDomains } : { mode: nextMode };
      await upsertSetting(tx, SETTING_KEY, nextValue, staffId);
      await writeAudit(tx, {
        staffId,
        action: 'settings_updated',
        targetType: 'settings',
        detail: { key: SETTING_KEY, before: { mode: before }, after: { mode } },
      });
    }
  });
  return { before, after: mode };
}

/** 单对象写入前（事务外、须在 blob_gc 共享锁内调用，B7/B9）：该安全域为 write 时写进库外并读回核对，不可用直接报 503 不回落库里 */
export async function placeBufferBlob(db: Db, config: object, domain: BlobOffloadDomain, sha256: string, buf: Buffer): Promise<'db' | 'external'> {
  if ((await blobOffloadMode(db, domain)) !== 'write') return 'db';
  const store = blobStoreOf(config);
  if (!store) throw blobUnavailable('not_configured');
  await store.put(domain, sha256, buf, buf.length);
  return 'external';
}

/** 事务提交后清理同内容在 S4 隔离区留下的硬链接副本（put 复活路径） */
export async function cleanupQuarantinedAfterCommit(config: object, domain: BlobDomain, sha256: string): Promise<void> {
  await blobStoreOf(config)
    ?.removeQuarantined(blobKey(domain, sha256))
    .catch(() => undefined);
}

/** 兼容读单个附件字节（开关关着也按 storage 读，B8/B10）：external 读整份先核对长度与摘要，缺失/损坏记审计并抛明确错误 */
export async function readBlobBuffer(
  db: Db,
  config: object,
  source: { storage: 'db' | 'external'; data: Buffer | null; objectKey: string | null; sizeBytes: number },
  meta: { staffId: number | null; via: string },
): Promise<Buffer> {
  if (source.storage === 'db') {
    if (!source.data) throw blobMissing(source.objectKey ?? `${meta.via}:db`);
    return source.data;
  }
  const store = blobStoreOf(config);
  if (!store || !source.objectKey) throw blobUnavailable('not_configured');
  try {
    const parts: Buffer[] = [];
    for await (const c of await store.get(source.objectKey, source.sizeBytes)) parts.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    return Buffer.concat(parts);
  } catch (error) {
    if (error instanceof AppError && (error.code === 'BLOB_MISSING' || error.code === 'BLOB_CORRUPT')) {
      await auditBlobReadFailure(db, { key: source.objectKey, code: error.code, staffId: meta.staffId, via: meta.via }).catch(() => undefined);
    }
    throw error;
  }
}

/** 登记一个已经写好、读回核对过的对象（在业务事务里调）；同一安全域同一份内容只有一行，返回它的编号；若该对象正在 S4 隔离区则自动标为已拿回并记审计 */
export async function registerBlobObject(tx: Tx, o: { domain: BlobDomain; sha256: string; sizeBytes: number }): Promise<number> {
  const key = blobKey(o.domain, o.sha256);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO blob_objects (domain, key, sha256, size_bytes) VALUES (${o.domain}, ${key}, ${o.sha256}, ${o.sizeBytes})
    ON CONFLICT (key) DO UPDATE SET status = 'stored', updated_at = now()
    RETURNING id`;
  const objectId = Number(row!.id);
  const [hasQuarantine] = await tx<{ ok: boolean }[]>`SELECT to_regclass('public.blob_gc_quarantine') IS NOT NULL AS ok`;
  if (hasQuarantine?.ok) {
    const [restored] = await tx<{ id: number }[]>`
      UPDATE blob_gc_quarantine
      SET status = 'restored', restored_at = now(), restore_reason = 're_referenced', object_id = COALESCE(object_id, ${objectId})
      WHERE key = ${key} AND status = 'quarantined'
      RETURNING id`;
    if (restored) {
      await writeAudit(tx, {
        staffId: null,
        action: 'blob_gc_restored',
        targetType: 'blob',
        targetId: key,
        detail: { quarantineId: Number(restored.id), objectId, domain: o.domain, reason: 're_referenced' },
      });
    }
  }
  return objectId;
}

/** 读库外对象出了问题（丢了、摘要不对）：记审计（后台核对把状态改掉；读的人拿到明确的错误，不拿半截内容） */
export async function auditBlobReadFailure(db: Db, failure: { key: string; code: string; staffId: number | null; via: string }): Promise<void> {
  await writeAudit(db, { staffId: failure.staffId, action: 'blob_read_failed', targetType: 'blob', targetId: failure.key, detail: { code: failure.code, via: failure.via } });
}

export interface BlobVerifyReport {
  checked: number;
  /** 这一轮发现的问题（丢了、摘要不对）与卷用不了 */
  problems: { key: string; domain: string; status: 'missing' | 'corrupt' }[];
  unavailable: string | null;
}

/** 后台核对：按「最久没核对」取 limit 个在线对象（跳过已进隔离区与已清理的；可以只核对一个安全域），对上的记核对时刻，丢了、不对的改状态并记审计；卷用不了就停下 */
export async function verifyBlobObjects(sql: Sql, store: BlobStore, opts: { limit?: number; domain?: BlobDomain } = {}): Promise<BlobVerifyReport> {
  const rows = await sql<{ id: number; key: string; domain: string; sizeBytes: string | number; status: string }[]>`
    SELECT id, key, domain, size_bytes, status FROM blob_objects
    WHERE status NOT IN ('quarantined', 'deleted') AND (${opts.domain ?? null}::text IS NULL OR domain = ${opts.domain ?? null})
    ORDER BY verified_at NULLS FIRST, id LIMIT ${opts.limit ?? 200}`;
  const report: BlobVerifyReport = { checked: 0, problems: [], unavailable: null };
  for (const r of rows) {
    let status: 'stored' | 'missing' | 'corrupt';
    try {
      (await store.get(r.key, Number(r.sizeBytes))).destroy();
      status = 'stored';
    } catch (error) {
      const code = error instanceof AppError ? error.code : '';
      if (code === 'BLOB_MISSING') status = 'missing';
      else if (code === 'BLOB_CORRUPT') status = 'corrupt';
      else {
        report.unavailable = code || (error instanceof Error ? error.message : String(error));
        break;
      }
    }
    report.checked++;
    if (status === 'stored') {
      await sql`UPDATE blob_objects SET status = 'stored', verified_at = now(), updated_at = now() WHERE id = ${r.id}`;
      continue;
    }
    report.problems.push({ key: r.key, domain: r.domain, status });
    // 每轮都会再查到同一个坏对象：状态变了才记审计，免得每 6 小时记一遍
    const changed = await sql`UPDATE blob_objects SET status = ${status}, verified_at = now(), updated_at = now() WHERE id = ${r.id} AND status <> ${status}`;
    if (changed.count) await auditBlobReadFailure(sql, { key: r.key, code: status === 'missing' ? 'BLOB_MISSING' : 'BLOB_CORRUPT', staffId: null, via: 'verify' });
  }
  return report;
}

/** 全部核对一遍（运维命令 blob-check --verify、回填完以后）：每批 500 个在线对象，核对数到了登记数就停；卷用不了停在半路 */
export async function verifyAllBlobObjects(sql: Sql, store: BlobStore, opts: { domain?: BlobDomain } = {}): Promise<BlobVerifyReport> {
  const [c] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM blob_objects
    WHERE status NOT IN ('quarantined', 'deleted') AND (${opts.domain ?? null}::text IS NULL OR domain = ${opts.domain ?? null})`;
  const all: BlobVerifyReport = { checked: 0, problems: [], unavailable: null };
  while (all.checked < c!.n) {
    const r = await verifyBlobObjects(sql, store, { limit: Math.min(500, c!.n - all.checked), domain: opts.domain });
    all.checked += r.checked;
    all.problems.push(...r.problems);
    if (r.unavailable) {
      all.unavailable = r.unavailable;
      break;
    }
    if (!r.checked) break;
  }
  return all;
}

/** 每分钟任务里调：全局或任一安全域开关为 read / write 时才核对（隔多久由调用方的 every 管） */
export async function runBlobVerify(deps: { sql: Sql; config: object }): Promise<BlobVerifyReport | null> {
  const store = blobStoreOf(deps.config);
  if (!store) return null;
  const cfg = await blobOffloadConfig(deps.sql);
  const active = cfg.mode !== 'off' || Object.values(cfg.domains).some((m) => m !== 'off');
  if (!active) return null;
  return verifyBlobObjects(deps.sql, store);
}

/** 健康检查里的一项：没配 YUZU_BLOB_DIR 为空（照旧全部在库里）；配了报卷能不能写（只报代号，不报路径） */
export async function blobHealthOf(config: object): Promise<BlobHealth | null> {
  const store = blobStoreOf(config);
  return store ? store.health() : null;
}

/** S7 第 2 层表级封口约束名（CHECK (storage <> 'external' OR <col> IS NULL)） */
export const externalNoDataConstraintName = (table: string) => `${table}_external_no_data_check`;

/** 检查单列 bytea 表是否已安装/核验 S7 封口 CHECK 约束 */
export async function hasExternalNoDataConstraint(db: Db, table: string): Promise<{ exists: boolean; validated: boolean }> {
  const conname = externalNoDataConstraintName(table);
  const [row] = await db<{ convalidated: boolean }[]>`
    SELECT k.convalidated
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ${table} AND k.conname = ${conname}`;
  return row ? { exists: true, validated: row.convalidated } : { exists: false, validated: false };
}

/** 检查指定安全域是否已在 blob_purge_seals 登记完成 S7 封口（兼容 799 以前的旧库） */
export async function isDomainPurgeSealed(db: Db, domain: BlobOffloadDomain): Promise<boolean> {
  const [hasTable] = await db<{ ok: boolean }[]>`SELECT to_regclass('public.blob_purge_seals') IS NOT NULL AS ok`;
  if (!hasTable?.ok) return false;
  const [row] = await db<{ domain: string }[]>`SELECT domain FROM blob_purge_seals WHERE domain = ${domain}`;
  return Boolean(row);
}

export interface TableStorageCounts {
  db: number;
  external: number;
  externalWithDbCopy: number;
  externalDbCopyBytes: string;
}

async function countTrainingStorage(sql: Sql): Promise<TableStorageCounts> {
  const cols = await sql<{ columnName: string }[]>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'training_blobs' AND column_name = 'storage'`;
  if (!cols.length) {
    const [all] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM public.training_blobs`;
    return { db: all?.n ?? 0, external: 0, externalWithDbCopy: 0, externalDbCopyBytes: '0' };
  }
  const [row] = await sql<{ db: number; external: number }[]>`
    SELECT count(*) FILTER (WHERE storage = 'db')::int AS db, count(*) FILTER (WHERE storage = 'external')::int AS external
    FROM public.training_blobs`;
  const [copy] = await sql<{ n: number; bytes: string }[]>`
    SELECT count(DISTINCT c.sha256)::int AS n, coalesce(sum(octet_length(c.data)), 0)::text AS bytes
    FROM public.training_blob_chunks c
    JOIN public.training_blobs b ON b.sha256 = c.sha256
    WHERE b.storage = 'external'`;
  return {
    db: row?.db ?? 0,
    external: row?.external ?? 0,
    externalWithDbCopy: copy?.n ?? 0,
    externalDbCopyBytes: copy?.bytes ?? '0',
  };
}

async function countStorage(sql: Sql, table: string, dataColumn: string): Promise<TableStorageCounts> {
  const cols = await sql<{ columnName: string }[]>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} AND column_name = 'storage'`;
  if (!cols.length) {
    const [all] = await sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM public.${ident(table)}`);
    return { db: all?.n ?? 0, external: 0, externalWithDbCopy: 0, externalDbCopyBytes: '0' };
  }
  const col = ident(dataColumn);
  const [row] = await sql.unsafe<{ db: number; external: number; withCopy: number; copyBytes: string }[]>(
    `SELECT count(*) FILTER (WHERE storage = 'db')::int AS db,
            count(*) FILTER (WHERE storage = 'external')::int AS external,
            count(*) FILTER (WHERE storage = 'external' AND ${col} IS NOT NULL)::int AS with_copy,
            coalesce(sum(octet_length(${col})) FILTER (WHERE storage = 'external' AND ${col} IS NOT NULL), 0)::text AS copy_bytes
     FROM public.${ident(table)}`,
  );
  return {
    db: row?.db ?? 0,
    external: row?.external ?? 0,
    externalWithDbCopy: row?.withCopy ?? 0,
    externalDbCopyBytes: row?.copyBytes ?? '0',
  };
}

/** 运维命令 blob-check：全局与分安全域开关、卷、各模块内容放在哪（含待清旧副本统计）、登记的对象各是什么状态、隔离区与 S7 封口概览（只读） */
export async function blobSummary(sql: Sql, config: object) {
  const cfg = await blobOffloadConfig(sql);
  const training = await countTrainingStorage(sql);
  const oa = await countStorage(sql, 'oa_attachments', 'data');
  const erp = await countStorage(sql, 'erp_files', 'data');
  const govflow = await countStorage(sql, 'gf_files', 'content');
  const payroll = await countStorage(sql, 'oa_payroll_files', 'ciphertext');
  const design = await countStorage(sql, 'design_asset_versions', 'data');
  const emenu = await countStorage(sql, 'emenu_images', 'data');
  const studio = await countStorage(sql, 'studio_assets', 'data');
  const technicianPhotos = await countStorage(sql, 'technician_photos', 'data');
  const objects = await sql<{ status: string; n: number; bytes: string }[]>`
    SELECT status, count(*)::int AS n, coalesce(sum(size_bytes), 0)::text AS bytes FROM blob_objects GROUP BY status ORDER BY status`;
  const [hasQuarantine] = await sql<{ ok: boolean }[]>`SELECT to_regclass('public.blob_gc_quarantine') IS NOT NULL AS ok`;
  const quarantine = hasQuarantine?.ok
    ? (
        await sql<{ n: number; bytes: string }[]>`
          SELECT count(*)::int AS n, coalesce(sum(size_bytes), 0)::text AS bytes FROM blob_gc_quarantine WHERE status = 'quarantined'`
      )[0]!
    : { n: 0, bytes: '0' };
  const [hasSeals] = await sql<{ ok: boolean }[]>`SELECT to_regclass('public.blob_purge_seals') IS NOT NULL AS ok`;
  const purgeSeals = hasSeals?.ok
    ? (
        await sql<{ domain: BlobOffloadDomain; sealedAt: string | Date; note: string }[]>`
          SELECT domain, sealed_at, note FROM blob_purge_seals ORDER BY domain`
      ).map((r) => ({ domain: r.domain, sealedAt: new Date(r.sealedAt).toISOString(), note: r.note }))
    : [];
  const gcRow = await settingRow<{ enabled?: unknown; quarantineDays?: unknown; rollbackWindowDays?: unknown }>(sql, 'blob_gc');
  const gc = {
    enabled: gcRow?.value?.enabled === true,
    quarantineDays: typeof gcRow?.value?.quarantineDays === 'number' ? gcRow.value.quarantineDays : 7,
    rollbackWindowDays: typeof gcRow?.value?.rollbackWindowDays === 'number' ? gcRow.value.rollbackWindowDays : 30,
  };
  return {
    mode: cfg.mode,
    domains: cfg.domains,
    health: await blobHealthOf(config),
    training,
    tables: { training, oa, erp, govflow, payroll, design, emenu, studio, technicianPhotos },
    objects,
    gc,
    quarantine,
    purgeSeals,
  };
}

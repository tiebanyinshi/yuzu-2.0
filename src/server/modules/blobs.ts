// 附件存到库外（QM14 S1，docs/BLOB_OFFLOAD.md 第 4 节）的库里那一半：开关 blob_offload、库外对象的登记、后台核对、健康状况。
// 对象怎么写、怎么读在 lib/blob-store.ts（不碰数据库）。
//   · 开关 blob_offload：off（默认）/ read / write。这个开关默认关，与「功能开关默认开」不同（改的是数据放在哪，店主定了才开）；
//     read：照旧写库，另外跑后台核对；write（S2 起开放）：新写放库外（培训，第 4.6 节）。
//   · 登记：事务外先 put 写好对象并读回核对，再在事务里登记（B7）；同一安全域同一份内容只有一行（并发登记也是一行）。
//   · 后台核对：开关 read / write 时每 6 小时一轮、每轮最多 200 个（最久没核对的先），对象丢了、摘要不对的改状态并记审计；
//     运维命令 blob-check --verify 一次核对全部。

import type { Db, Sql, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { blobKey, blobStoreOf, type BlobDomain, type BlobHealth, type BlobStore } from '../lib/blob-store';
import { AppError } from '../lib/errors';
import { lockSettings } from '../lib/rule-settings';
import { settingRow, upsertSetting } from '../lib/store-settings';

export const BLOB_OFFLOAD_MODES = ['off', 'read', 'write'] as const;
export type BlobOffloadMode = (typeof BLOB_OFFLOAD_MODES)[number];
const SETTING_KEY = 'blob_offload';

/** 开关现在是哪一档（没设过是 off） */
export async function blobOffloadMode(db: Db): Promise<BlobOffloadMode> {
  const row = await settingRow<{ mode?: unknown }>(db, SETTING_KEY);
  const mode = row?.value?.mode;
  return (BLOB_OFFLOAD_MODES as readonly unknown[]).includes(mode) ? (mode as BlobOffloadMode) : 'off';
}

/**
 * 换档（运维命令 blob-mode，店主定了才换）：换成 read、write 先核对卷能用（没配 YUZU_BLOB_DIR、卷不对都拒绝）；换成 off 不核对。
 * 取规则锁、记审计（照 saveRuleSetting 的写法）
 */
export async function setBlobOffloadMode(sql: Sql, store: BlobStore | null, mode: BlobOffloadMode, staffId: number): Promise<{ before: BlobOffloadMode; after: BlobOffloadMode }> {
  if (mode !== 'off') {
    if (!store) throw new AppError(422, 'BLOB_STORE_NOT_CONFIGURED', '没有配置附件存储（YUZU_BLOB_DIR），只能是 off');
    const h = await store.health();
    if (!h.ok) throw new AppError(503, 'BLOB_STORE_UNAVAILABLE', `附件存储不可用（${h.problem}），先把卷准备好再换`, { problem: h.problem });
  }
  let before: BlobOffloadMode = 'off';
  await sql.begin(async (tx) => {
    await lockSettings(tx);
    before = await blobOffloadMode(tx);
    await upsertSetting(tx, SETTING_KEY, { mode }, staffId);
    await writeAudit(tx, { staffId, action: 'settings_updated', targetType: 'settings', detail: { key: SETTING_KEY, before: { mode: before }, after: { mode } } });
  });
  return { before, after: mode };
}

/** 登记一个已经写好、读回核对过的对象（在业务事务里调）；同一安全域同一份内容只有一行，返回它的编号 */
export async function registerBlobObject(tx: Tx, o: { domain: BlobDomain; sha256: string; sizeBytes: number }): Promise<number> {
  const key = blobKey(o.domain, o.sha256);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO blob_objects (domain, key, sha256, size_bytes) VALUES (${o.domain}, ${key}, ${o.sha256}, ${o.sizeBytes})
    ON CONFLICT (key) DO UPDATE SET status = 'stored', updated_at = now()
    RETURNING id`;
  return Number(row!.id);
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

/** 后台核对：按「最久没核对」取 limit 个（可以只核对一个安全域），对上的记核对时刻，丢了、不对的改状态并记审计；卷用不了就停下 */
export async function verifyBlobObjects(sql: Sql, store: BlobStore, opts: { limit?: number; domain?: BlobDomain } = {}): Promise<BlobVerifyReport> {
  const rows = await sql<{ id: number; key: string; domain: string; sizeBytes: string | number; status: string }[]>`
    SELECT id, key, domain, size_bytes, status FROM blob_objects WHERE ${opts.domain ?? null}::text IS NULL OR domain = ${opts.domain ?? null}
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

/** 全部核对一遍（运维命令 blob-check --verify、回填完以后）：每批 500 个，核对数到了登记数就停；卷用不了停在半路 */
export async function verifyAllBlobObjects(sql: Sql, store: BlobStore, opts: { domain?: BlobDomain } = {}): Promise<BlobVerifyReport> {
  const [c] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM blob_objects WHERE ${opts.domain ?? null}::text IS NULL OR domain = ${opts.domain ?? null}`;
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

/** 每分钟任务里调：开关 read / write 时才核对（隔多久由调用方的 every 管） */
export async function runBlobVerify(deps: { sql: Sql; config: object }): Promise<BlobVerifyReport | null> {
  const store = blobStoreOf(deps.config);
  if (!store || (await blobOffloadMode(deps.sql)) === 'off') return null;
  return verifyBlobObjects(deps.sql, store);
}

/** 健康检查里的一项：没配 YUZU_BLOB_DIR 为空（照旧全部在库里）；配了报卷能不能写（只报代号，不报路径） */
export async function blobHealthOf(config: object): Promise<BlobHealth | null> {
  const store = blobStoreOf(config);
  return store ? store.health() : null;
}

/** 运维命令 blob-check：开关、卷、培训内容放在哪、登记的对象各是什么状态（只读） */
export async function blobSummary(sql: Sql, config: object) {
  const [training] = await sql<{ db: number; external: number }[]>`
    SELECT count(*) FILTER (WHERE storage = 'db')::int AS db, count(*) FILTER (WHERE storage = 'external')::int AS external FROM training_blobs`;
  const objects = await sql<{ status: string; n: number; bytes: string }[]>`
    SELECT status, count(*)::int AS n, coalesce(sum(size_bytes), 0)::text AS bytes FROM blob_objects GROUP BY status ORDER BY status`;
  return { mode: await blobOffloadMode(sql), health: await blobHealthOf(config), training: training!, objects };
}

// 数据指纹：逐表的行数与内容摘要（每行一个摘要，按字节序排序后合成），再合成一个总摘要。
// 用来核对备份恢复后的数据与备份时完全一致：备份时在临时库里试恢复并算一次，记在备份旁边；
// 演练或正式恢复后再算一次，两者相同才算恢复无误。
// 在只读的可重复读事务里计算，并固定时区、日期与数字格式；排序不依赖主键与数据库的排序规则，
// 不同机器、不同 PostgreSQL 镜像（Alpine / Debian）算出的结果相同。

import { createHash } from 'node:crypto';
import type { Sql, Tx } from '../db';

export interface TableFingerprint {
  name: string;
  rows: number;
  digest: string;
}

export interface Fingerprint {
  /** 算法编号：以后改算法时换编号，旧备份的指纹按原算法核对 */
  algorithm: string;
  digest: string;
  tables: TableFingerprint[];
}

export const FINGERPRINT_ALGORITHM_V1 = 'rows-md5-sorted-v1';
/**
 * S3 起默认算法（docs/BLOB_OFFLOAD.md 第 6.1、9 节）：
 *   · 排除 blob_manifests（备份完成后回写进活库的备份清单元数据，不属于快照本身）；
 *   · blob_objects 只对不可变身份与引用列（id, domain, key, sha256, size_bytes, created_at）算摘要，
 *     不把运维回写列（status, verified_at, backed_up_at, updated_at）算进指纹，避免备份回写 backed_up_at 或后台核对改变指纹。
 * 旧备份仍按 .json 说明里记录的 algorithm（rows-md5-sorted-v1）核对。
 */
export const FINGERPRINT_ALGORITHM = 'rows-md5-sorted-v2';
export const FINGERPRINT_ALGORITHMS = [FINGERPRINT_ALGORITHM_V1, FINGERPRINT_ALGORITHM] as const;
export type FingerprintAlgorithm = (typeof FINGERPRINT_ALGORITHMS)[number];

export function isSupportedFingerprintAlgorithm(value: string): value is FingerprintAlgorithm {
  return (FINGERPRINT_ALGORITHMS as readonly string[]).includes(value);
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

export async function computeFingerprint(sql: Sql, algorithm: FingerprintAlgorithm = FINGERPRINT_ALGORITHM): Promise<Fingerprint> {
  return (await sql.begin('isolation level repeatable read read only', (tx) => fingerprintIn(tx, algorithm))) as Fingerprint;
}

/** 在调用方的事务里算（demo-reset 先锁住所有表、挡住写入，再在同一个事务里算，与备份比对后才清库）；算法与 computeFingerprint 相同 */
export async function fingerprintIn(tx: Tx, algorithm: FingerprintAlgorithm = FINGERPRINT_ALGORITHM): Promise<Fingerprint> {
  if (!isSupportedFingerprintAlgorithm(algorithm)) throw new Error(`不支持的指纹算法：${algorithm}`);
  const tables = await (async () => {
    await tx`SET LOCAL TIME ZONE 'UTC'`;
    await tx`SET LOCAL datestyle = 'ISO, YMD'`;
    await tx`SET LOCAL intervalstyle = 'postgres'`;
    await tx`SET LOCAL extra_float_digits = 3`;
    await tx`SET LOCAL bytea_output = 'hex'`;
    const list = await tx<{ name: string }[]>`
      SELECT c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY c.relname COLLATE "C"`;
    const out: TableFingerprint[] = [];
    for (const t of list) {
      if (algorithm === FINGERPRINT_ALGORITHM && t.name === 'blob_manifests') continue;
      const expr = algorithm === FINGERPRINT_ALGORITHM && t.name === 'blob_objects' ? 'md5(ROW(t.id, t.domain, t.key, t.sha256, t.size_bytes, t.created_at)::text)' : 'md5(t::text)';
      const [row] = await tx.unsafe<{ rows: number; digest: string }[]>(
        `SELECT count(*)::int AS rows, md5(coalesce(string_agg(h, '' ORDER BY h COLLATE "C"), '')) AS digest
         FROM (SELECT ${expr} AS h FROM public.${ident(t.name)} t) r`,
      );
      out.push({ name: t.name, rows: row!.rows, digest: row!.digest });
    }
    return out;
  })();
  const hash = createHash('sha256');
  for (const t of tables) hash.update(`${t.name}\t${t.rows}\t${t.digest}\n`);
  return { algorithm, digest: hash.digest('hex'), tables };
}

/** 两份指纹不一致的表（名称、行数或摘要不同；只在一边出现的表也算） */
export function diffFingerprints(a: Fingerprint, b: Fingerprint): string[] {
  const left = new Map(a.tables.map((t) => [t.name, t]));
  const right = new Map(b.tables.map((t) => [t.name, t]));
  const names = [...new Set([...left.keys(), ...right.keys()])].sort();
  return names.filter((n) => left.get(n)?.digest !== right.get(n)?.digest || left.get(n)?.rows !== right.get(n)?.rows);
}

// 迁移 1175（PR #1081 Codex P1 修复）：shift_blind_counts.counted_cash 由 integer 无损扩为 bigint，
// 与 shifts.counted_cash / expected_cash 一致，避免大额现金押金（如 ¥50,000,000）在交班盲点提交实点时溢出阻塞交班。
// 全部是合成数据。

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, upgradeSql } from './helpers';

const FILE = '1175_shift_blind_counts_bigint.sql';
const ROLLBACK = new URL('../docs/rollback/1175_shift_blind_counts_bigint.down.sql', import.meta.url);
const sql = upgradeSql();

describe('迁移 1175 · shift_blind_counts.counted_cash 扩为 bigint', () => {
  // 拦的缺陷：升级丢失已有盲点记录、扩宽后仍写不进超 int4 实点现金、存在超 int4 行时盲目回滚
  it('旧库已有盲点实点记录无损保留；升级后可写入 5,000,000,000 分；无超限行时可干净回滚并再升级', async () => {
    await schemaBefore(sql, FILE);
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_shift1175', '收银员', 'clerk', 'x') RETURNING id`;
    const [s1] = await sql<{ id: number }[]>`
      INSERT INTO shifts (shift_no, staff_id, business_date, started_at, opening_cash)
      VALUES ('BC-UPG-1', ${staff!.id}, '2026-12-28', now(), 0) RETURNING id`;
    await sql`
      INSERT INTO shift_blind_counts (shift_id, counted_cash, counted_by, counted_at)
      VALUES (${s1!.id}, 123456, ${staff!.id}, now())`;
    const [beforeType] = await sql<{ dataType: string }[]>`
      SELECT data_type FROM information_schema.columns WHERE table_name = 'shift_blind_counts' AND column_name = 'counted_cash'`;
    expect(beforeType!.dataType).toBe('integer');

    // 升级 1175（及后续所有迁移）
    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    const [afterType] = await sql<{ dataType: string }[]>`
      SELECT data_type FROM information_schema.columns WHERE table_name = 'shift_blind_counts' AND column_name = 'counted_cash'`;
    expect(afterType!.dataType).toBe('bigint');
    const [kept] = await sql<{ countedCash: number }[]>`SELECT counted_cash FROM shift_blind_counts WHERE shift_id = ${s1!.id}`;
    expect(kept!.countedCash).toBe(123456);

    // 写入超过 int4 上限的 ¥50,000,000 实点现金，验证可落库且回滚被拒绝保护
    const [s2] = await sql<{ id: number }[]>`
      INSERT INTO shifts (shift_no, staff_id, status, business_date, started_at, ended_at, opening_cash, expected_cash, counted_cash, summary, closed_by)
      VALUES ('BC-UPG-2', ${staff!.id}, 'closed', '2026-12-28', now() - interval '1 hour', now(), 0, 5000000000, 5000000000, '{}'::jsonb, ${staff!.id}) RETURNING id`;
    await sql`
      INSERT INTO shift_blind_counts (shift_id, counted_cash, counted_by, counted_at)
      VALUES (${s2!.id}, 5000000000, ${staff!.id}, now())`;
    const [big] = await sql<{ countedCash: number }[]>`SELECT counted_cash FROM shift_blind_counts WHERE shift_id = ${s2!.id}`;
    expect(big!.countedCash).toBe(5_000_000_000);

    // 存在超 int4 记录时回滚脚本主动拒绝
    const downSql = await readFile(ROLLBACK, 'utf8');
    await expect(sql.unsafe(downSql)).rejects.toThrow(/int4/);

    // 清理超限合成行（仅验证无超限数据时的回滚再升级路径）
    await sql`ALTER TABLE shift_blind_counts DISABLE TRIGGER shift_blind_counts_guard`;
    await sql`DELETE FROM shift_blind_counts WHERE shift_id = ${s2!.id}`;
    await sql`ALTER TABLE shift_blind_counts ENABLE TRIGGER shift_blind_counts_guard`;
    await sql.unsafe(downSql);
    expect(await sql`SELECT version FROM schema_migrations WHERE version = ${FILE}`).toEqual([]);
    const [downType] = await sql<{ dataType: string }[]>`
      SELECT data_type FROM information_schema.columns WHERE table_name = 'shift_blind_counts' AND column_name = 'counted_cash'`;
    expect(downType!.dataType).toBe('integer');

    // 再升级回来
    expect(await migrate(sql)).toEqual([FILE]);
    const [reType] = await sql<{ dataType: string }[]>`
      SELECT data_type FROM information_schema.columns WHERE table_name = 'shift_blind_counts' AND column_name = 'counted_cash'`;
    expect(reType!.dataType).toBe('bigint');
  });
});

// 迁移 888 / 889（成本卡导入加后台入口，docs/COST_CARDS.md 第 12.2 节）升级与回滚：
//   · 新表 cost_card_imports：操作编号唯一、只追加（改、删都拒绝）、快捷成本卡三项加起来等于张数；
//   · 「操作编号」与「确认作废」的类型约束在当时的表达式上追加 cost_card_import，889 校验过；
//   · 回滚：有导入记录时中止；没有时撤干净（约束只去掉这一个类型），再升级回来照样能用。
// 拦的是：升级把别的迁移加的类型丢了、导入记录能被改掉、回滚留下半截。

import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '888_cost_card_imports.sql';
const VALIDATE = '889_cost_card_imports_validate.sql';
const rollback = (file: string) => readFile(new URL(`../docs/rollback/${file.replace(/\.sql$/, '.down.sql')}`, import.meta.url), 'utf8');
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const types = async (table: string) => {
  const [r] = await sql<{ def: string; validated: boolean }[]>`
    SELECT pg_get_constraintdef(oid) AS def, convalidated AS validated FROM pg_constraint WHERE conrelid = ${table}::regclass AND conname = ${`${table}_op_type_check`}`;
  return { list: [...new Set(r!.def.match(/'[a-z_]+'/g) ?? [])].sort(), validated: r!.validated };
};
/** 回滚脚本自己写了 BEGIN / COMMIT：在单独的一条连接上执行（连接池上执行 postgres.js 不让） */
async function runScript(text: string) {
  const conn = await sql.reserve();
  try {
    await conn.unsafe(text);
  } catch (e) {
    await conn.unsafe('ROLLBACK');
    throw e;
  } finally {
    conn.release();
  }
}
const H = 'a'.repeat(64);

describe('迁移 888 / 889 · 成本卡导入记录', () => {
  it('建表、追加类型并校验、只追加；有导入记录时回滚中止，没有时撤干净再升回来', async () => {
    await schemaBefore(sql, FILE);
    const fences0 = await types('op_fences');
    const keys0 = await types('idempotency_keys');
    expect(fences0.list).toContain("'cost_card_quick'");
    expect(fences0.list).not.toContain("'cost_card_import'");
    const [s] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_imp', 'u_imp', 'owner', 'x') RETURNING id`;
    const staff = Number(s!.id);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    // 约束：原来的类型照旧在，追加 cost_card_import；889 校验了
    const upgraded: Record<string, string[]> = {};
    for (const [before, table] of [
      [fences0, 'op_fences'],
      [keys0, 'idempotency_keys'],
    ] as const) {
      const after = await types(table);
      expect(after.list).toEqual(expect.arrayContaining([...before.list, "'cost_card_import'"]));
      expect(after.validated).toBe(true);
      upgraded[table] = after.list;
    }
    expect(await sql`SELECT conname FROM pg_constraint WHERE conrelid = 'cost_card_imports'::regclass AND NOT convalidated`).toHaveLength(0);

    const insert = (key: string, quicks: [number, number, number] = [1, 1, 0]) => sql`
      INSERT INTO cost_card_imports (client_key, request_hash, file_name, file_sha256, board, dept, cards, items_created, items_reused, quicks_created, quicks_replaced, quicks_same, created_by)
      VALUES (${key}, ${H}, '4(1).xlsx', ${H}, 'dining', 'kitchen', 2, 3, 1, ${quicks[0]}, ${quicks[1]}, ${quicks[2]}, ${staff})`;
    class Undo extends Error {}
    await expect(
      sql.begin(async (tx) => {
        const key = '00000000-0000-4000-8000-000000000001';
        await tx`INSERT INTO cost_card_imports (client_key, request_hash, file_name, file_sha256, board, dept, cards, items_created, items_reused, quicks_created, quicks_replaced, quicks_same, created_by)
          VALUES (${key}, ${H}, '4(1).xlsx', ${H}, 'dining', 'kitchen', 2, 3, 1, 1, 1, 0, ${staff})`;
        await expect(tx.savepoint((sp) => sp`UPDATE cost_card_imports SET cards = 3`)).rejects.toThrow('只追加');
        await expect(tx.savepoint((sp) => sp`DELETE FROM cost_card_imports`)).rejects.toThrow('只追加');
        await expect(
          tx.savepoint(
            (
              sp,
            ) => sp`INSERT INTO cost_card_imports (client_key, request_hash, file_name, file_sha256, board, dept, cards, items_created, items_reused, quicks_created, quicks_replaced, quicks_same, created_by)
              VALUES (${key}, ${H}, 'x.xlsx', ${H}, 'dining', 'kitchen', 1, 0, 0, 1, 0, 0, ${staff})`,
          ),
        ).rejects.toThrow('cost_card_imports_client_key_key');
        await expect(
          tx.savepoint(
            (
              sp,
            ) => sp`INSERT INTO cost_card_imports (client_key, request_hash, file_name, file_sha256, board, dept, cards, items_created, items_reused, quicks_created, quicks_replaced, quicks_same, created_by)
              VALUES (gen_random_uuid(), ${H}, 'x.xlsx', ${H}, 'dining', 'kitchen', 2, 0, 0, 1, 0, 0, ${staff})`,
          ),
        ).rejects.toThrow('cost_card_imports_quicks_check');
        await tx`INSERT INTO op_fences (key, op_type, staff_id) VALUES (gen_random_uuid(), 'cost_card_import', ${staff})`;
        throw new Undo();
      }),
    ).rejects.toBeInstanceOf(Undo);

    // 回滚：先 889 再 888，撤干净；约束只去掉这一个类型
    await runScript(await rollback(VALIDATE));
    await runScript(await rollback(FILE));
    expect(await sql`SELECT 1 FROM pg_class WHERE relname = 'cost_card_imports'`).toHaveLength(0);
    for (const table of ['op_fences', 'idempotency_keys']) {
      expect((await types(table)).list).toEqual(upgraded[table]!.filter((t) => t !== "'cost_card_import'"));
    }
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version IN (${FILE}, ${VALIDATE})`).toHaveLength(0);

    // 再升级回来；有导入记录时回滚中止（整个事务回退，什么都没撤）
    expect(await migrate(sql)).toEqual([FILE, VALIDATE]);
    await insert('00000000-0000-4000-8000-000000000002');
    await expect(runScript(await rollback(FILE))).rejects.toThrow('已经有成本卡导入记录');
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(1);
    expect((await types('op_fences')).list).toContain("'cost_card_import'");
  });
});

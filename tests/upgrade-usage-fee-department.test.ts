// 迁移 1014（房间价格表 5e-4b，JG21）升级：只重建结账快照函数 yuzu_snapshot_checkout_items。
//   · 已经写好的结账快照（checkout_items）一行不改：升级前记成业态「轰趴房」的，升级后照旧；
//   · 函数换成新的：使用单带价格表快照的明细，部门认快照里的营业额项（行为在 tests/party-room-price-table.test.ts 里走一遍）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/server/auth/password';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, PASSWORD, schemaBefore, TEST_DB } from './helpers';

let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 1014 · 使用单房费明细记价格表的营业额项', () => {
  it('已有的结账快照不改；快照函数换成认使用单快照里的营业额项', async () => {
    await schemaBefore(sql, '1014_usage_fee_department.sql');
    const hash = await hashPassword(PASSWORD);
    const [owner] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', ${hash}) RETURNING id`;
    const [ck] = await sql<{ id: number }[]>`
      INSERT INTO checkouts (checkout_no, client_key, status, total_amount, paid_amount, business_date, operator_id, created_at)
      VALUES ('JZ-UP-1014', ${randomUUID()}, 'completed', 99900, 99900, current_date, ${owner!.id}, now()) RETURNING id`;
    await sql`INSERT INTO checkout_items (checkout_id, category, name, quantity, amount, discount) VALUES (${ck!.id}, '轰趴房', '房费', 1, 99900, 0)`;
    const before = await sql`SELECT * FROM checkout_items WHERE checkout_id = ${ck!.id} ORDER BY category, name`;

    expect(await migrate(sql)).toEqual(migrationsFrom('1014_usage_fee_department.sql'));

    expect(await sql`SELECT * FROM checkout_items WHERE checkout_id = ${ck!.id} ORDER BY category, name`).toEqual(before);
    const [fn] = await sql<{ src: string }[]>`SELECT prosrc AS src FROM pg_proc WHERE proname = 'yuzu_snapshot_checkout_items'`;
    expect(fn!.src).toContain("su.price->>'department'");
  });
});

// 迁移 933、934（收银台改版 CX54，docs/CASHIER_REVAMP.md 第 9 节）升级：扫码交易记下为哪几张手牌（桌）收的，授权用途加 pay_tx_reuse。
//   · 升级前的交易两列都空，约束校验得过（934 VALIDATE 不报错），之后不能补；
//   · 只有结账扫码能带范围、手牌与桌台不能同时带、不能是空数组；
//   · 原来的守卫（单号金额经办人不能改、状态只往前走、退过的不能再入账、不能删）照旧；授权用途约束保留原来的几种、加上 pay_tx_reuse。
// 拦的是：迁移把旧交易判成违反约束（升级失败）、改写守卫时把原来的检查丢了，或重建授权用途约束时把别的迁移加的用途覆盖掉。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GRANT_PURPOSES } from '../src/shared/grants';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '933_pay_tx_scope.sql';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 933、934 · 扫码交易的手牌范围与挪用授权', () => {
  it('旧交易照旧（两列空、约束校验得过、不能补范围）；新交易能带范围；约束、守卫、授权用途都在', async () => {
    await schemaBefore(sql, FILE);
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk933', '收银', 'clerk', 'x') RETURNING id`;
    const [oldRow] = await sql<{ id: number }[]>`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id)
      VALUES ('YZP933OLD01', 'wechat', 'mock', 'checkout', 3000, ${randomUUID()}, 'u933', ${staff!.id}) RETURNING id`;
    const old = Number(oldRow!.id);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const cons = await sql<{ conname: string; convalidated: boolean }[]>`
      SELECT conname, convalidated FROM pg_constraint
      WHERE (conrelid = 'pay_transactions'::regclass AND conname = 'pay_transactions_scope_check') OR (conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check')
      ORDER BY conname`;
    expect(cons).toEqual([
      { conname: 'auth_grants_purpose_check', convalidated: true },
      { conname: 'pay_transactions_scope_check', convalidated: true },
    ]);
    const [row] = await sql<{ visitIds: number[] | null; tableSessionIds: number[] | null }[]>`SELECT visit_ids, table_session_ids FROM pay_transactions WHERE id = ${old}`;
    expect(row).toEqual({ visitIds: null, tableSessionIds: null });
    // 记下以后不能补、不能改
    await expect(sql`UPDATE pay_transactions SET visit_ids = ARRAY[1]::bigint[] WHERE id = ${old}`).rejects.toThrow(/为哪张手牌收的不能改/);

    const insert = (no: string, purpose: string, visitIds: number[] | null, tableSessionIds: number[] | null) => sql`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id, visit_ids, table_session_ids)
      VALUES (${no}, 'wechat', 'mock', ${purpose}, 3000, ${randomUUID()}, 'u933', ${staff!.id}, ${visitIds}, ${tableSessionIds})`;
    await insert('YZP933NEW01', 'checkout', [11, 12], null);
    await insert('YZP933NEW02', 'checkout', null, [5]);
    await expect(insert('YZP933BAD01', 'recharge', [11], null)).rejects.toThrow(/pay_transactions_scope_check/);
    await expect(insert('YZP933BAD02', 'checkout', [11], [5])).rejects.toThrow(/pay_transactions_scope_check/);
    await expect(insert('YZP933BAD03', 'checkout', [], null)).rejects.toThrow(/pay_transactions_scope_check/);

    // 原来的守卫照旧
    await expect(sql`UPDATE pay_transactions SET amount_cents = 100 WHERE id = ${old}`).rejects.toThrow(/单号、方式、金额、经办人/);
    await sql`UPDATE pay_transactions SET status = 'failed', fail_reason = '没付成' WHERE id = ${old}`;
    await expect(sql`UPDATE pay_transactions SET status = 'paying' WHERE id = ${old}`).rejects.toThrow(/只能从「支付中」/);
    await expect(sql`DELETE FROM pay_transactions WHERE id = ${old}`).rejects.toThrow(/不能删除/);

    // 授权用途：代码里登记的每一种都能写进去（没被重建的约束覆盖掉）
    const [approver] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_duty933', '值班', 'duty_manager', 'x') RETURNING id`;
    for (const purpose of GRANT_PURPOSES) {
      await sql`
        INSERT INTO auth_grants (purpose, requested_by, approved_by, scope, expires_at)
        VALUES (${purpose}, ${staff!.id}, ${approver!.id}, '{}'::jsonb, now() + interval '5 minutes')`;
    }
    await expect(sql`
      INSERT INTO auth_grants (purpose, requested_by, approved_by, scope, expires_at)
      VALUES ('no_such_purpose', ${staff!.id}, ${approver!.id}, '{}'::jsonb, now() + interval '5 minutes')`).rejects.toThrow(/auth_grants_purpose_check/);
  });
});

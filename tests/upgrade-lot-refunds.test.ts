// 迁移 1129–1130（储值按每笔充值分开退，docs/WALLET_LOTS.md 第 5 节）升级：
//   · 升级前的退储值单、退回明细、余额流水原样，新列是空或 0；老的写法照旧能写、写不进半新半旧的；
//   · 一张退储值单现在能有「退款」「转收入」两条流水，同一种还是只能一条；
//   · 没按新规则退过能回滚、再升级，三张表的约束回到原样；退过以后回滚脚本拒绝。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FIRST = '1129_lot_refunds.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const rollback = async (name: string) => {
  const text = await readFile(new URL(`../docs/rollback/${name}`, import.meta.url), 'utf8');
  await sql.begin((tx) => tx.unsafe(text.replace(/^(BEGIN|COMMIT);$/gm, '')));
};
const constraints = () => sql`
  SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
  WHERE conrelid IN ('member_refunds'::regclass, 'member_refund_lines'::regclass, 'ledger_entries'::regclass) ORDER BY 1, 2`;

it('旧的退储值单原样；新流水能写；没退过能回滚，退过不能', async () => {
  await schemaBefore(sql, FIRST);
  const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', 'x') RETURNING id`;
  const [m] = await sql<{ id: number }[]>`INSERT INTO members (member_no, name, phone, created_by) VALUES ('M1', '甲', '13800001111', ${staff!.id}) RETURNING id`;
  const [rc] = await sql<{ id: number }[]>`
    INSERT INTO recharges (doc_no, member_id, paid_amount, bonus_amount, payment_method, business_date, operator_id) VALUES ('CZ1', ${m!.id}, 1000, 0, 'cash', '2026-01-01', ${staff!.id}) RETURNING id`;
  const refund = async (no: string) => {
    const [r] = await sql<{ id: number }[]>`
      INSERT INTO member_refunds (refund_no, member_id, principal, bonus, reason, operator_id, approved_by, business_date, client_key, request_hash)
      VALUES (${no}, ${m!.id}, 300, 0, '老办法', ${staff!.id}, ${staff!.id}, '2026-01-02', ${randomUUID()}, 'x') RETURNING id`;
    await sql`INSERT INTO member_refund_lines (refund_id, source, recharge_id, method, amount) VALUES (${r!.id}, 'recharge', ${rc!.id}, 'cash', 300)`;
    return r!.id;
  };
  const entry = (id: number, type: string, principal: number) => sql`
    INSERT INTO ledger_entries (member_id, entry_type, member_refund_id, doc_no, principal_delta, bonus_delta, principal_after, bonus_after, business_date, operator_id)
    VALUES (${m!.id}, ${type}, ${id}, 'TC', ${principal}, 0, 0, 0, '2026-01-02', ${staff!.id})`;
  const old = await refund('TC1');
  await entry(old, 'refund', -300);
  const [before] = await sql`SELECT * FROM member_refunds`;
  const was = await constraints();

  expect(await migrate(sql)).toEqual(migrationsFrom(FIRST));
  const [after] = await sql`SELECT * FROM member_refunds`;
  expect(after).toEqual({ ...before, mode: null, reasonKind: null, reasonName: null, converted: 0, clawback: 0 });

  // 没按新规则退过：回滚以后约束和原来一样，再升级照常
  await rollback('1130_lot_refunds_validate.down.sql');
  await rollback('1129_lot_refunds.down.sql');
  expect(await constraints()).toEqual(was);
  expect(await migrate(sql)).toEqual(['1129_lot_refunds.sql', '1130_lot_refunds_validate.sql']);

  // 老写法照旧能写；转收入只能减本金；同一种流水一张单只能一条；只写一半新列的写不进
  const next = await refund('TC2');
  await entry(next, 'refund', -300);
  await expect(entry(next, 'refund', -1)).rejects.toThrow(/ledger_entries_member_refund_type_uq/);
  await expect(entry(next, 'refund_settle', 5)).rejects.toThrow(/ledger_entries_check/);
  await expect(
    sql`INSERT INTO member_refunds (refund_no, member_id, principal, reason, operator_id, approved_by, business_date, client_key, request_hash, converted)
        VALUES ('TC3', ${m!.id}, 1, '半新半旧', ${staff!.id}, ${staff!.id}, '2026-01-02', ${randomUUID()}, 'x', 5)`,
  ).rejects.toThrow(/member_refunds_lots_chk/);
  await entry(next, 'refund_settle', -100);
  await expect(rollback('1130_lot_refunds_validate.down.sql')).rejects.toThrow(/退款结清转收入/);
  await expect(rollback('1129_lot_refunds.down.sql')).rejects.toThrow(/已经按每笔充值退过储值/);
});

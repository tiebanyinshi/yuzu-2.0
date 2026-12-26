// 迁移 1131、1132（店主 2026-12-25，docs/WALLET_LOTS.md 第 6 节）升级与回滚：岗位只加财务两个；没办完的申请单在时回滚中止；回滚以后约束和升级前一字不差。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FIRST = '1131_wallet_refund_requests.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const holders = async () => (await sql<{ k: string }[]>`SELECT position_key AS k FROM position_suggestions WHERE permission LIKE 'memberRefund.%' ORDER BY 1`).map((r) => r.k);
const opTypes = async () =>
  (await sql<{ d: string }[]>`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname IN ('idempotency_keys_op_type_check', 'op_fences_op_type_check') ORDER BY conname`).map((r) =>
    r.d.replace(/ NOT VALID$/, ''),
  );
const down = async () => {
  for (const f of [...migrationsFrom(FIRST)].reverse()) await sql.unsafe(await readFile(new URL(`../docs/rollback/${f.replace(/\.sql$/, '.down.sql')}`, import.meta.url), 'utf8'));
};

test('迁移 1131–1132 · 退储值审批', async ({ step }) => {
  let before: string[];
  await step('升级：只给财务部负责人、员工加「核对退储值」；批准不给任何岗位', async () => {
    await schemaBefore(sql, FIRST);
    before = await opTypes();
    expect((await migrate(sql)).slice(0, 2)).toEqual(migrationsFrom(FIRST).slice(0, 2));
    expect(await holders()).toEqual(['finance.lead', 'finance.staff']);
    expect((await opTypes()).every((d) => d.includes('refund_request') && d.includes('refund_check'))).toBe(true);
  });
  await step('还有没办完的申请单：回滚中止，什么都没丢；办完或撤回以后能回滚，约束回到升级前，再升级照样', async () => {
    const [s] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_old', '老员工', 'owner', 'x') RETURNING id`;
    const [m] = await sql<{ id: number }[]>`INSERT INTO members (member_no, name, phone, created_by) VALUES ('VIP-OLD', '老会员', '13900000000', ${s!.id}) RETURNING id`;
    await sql`INSERT INTO wallet_refund_requests (request_no, member_id, mode, reason_name, amount, plan, policy, needs, route, requested_by, requested_at, business_date)
              VALUES ('TSQ1', ${m!.id}, 'all', '搬家', 100, '{}', '{}', '[]', 'original', ${s!.id}, now(), '2026-12-25')`;
    await expect(down()).rejects.toThrow(/没办完的退储值申请单/);
    await sql.unsafe('ROLLBACK');
    expect(await sql`SELECT 1 FROM wallet_refund_requests`).toHaveLength(1);
    await sql`UPDATE wallet_refund_requests SET status = 'withdrawn', closed_at = now()`;
    await migrate(sql);
    await down();
    expect(await holders()).toEqual([]);
    expect(await opTypes()).toEqual(before);
    expect(await sql`SELECT 1 FROM members WHERE member_no = 'VIP-OLD'`).toHaveLength(1);
    expect((await migrate(sql))[0]).toBe(FIRST);
    expect(await holders()).toEqual(['finance.lead', 'finance.staff']);
  });
});

// 迁移 1127–1128（储值按每笔充值分批，docs/WALLET_LOTS.md）升级：
//   · 升级本身一行批都不写，会员余额、赠金批次、流水、消费单原样；还没启用时扣款照总额；
//   · 填了启用日期、到了那天，每分钟任务把老会员分好批：合计一分不差，升级前的赠金（legacy）与算不到哪一笔的本金归「carry」；
//   · 没有会员分批时能回滚、再升级；有会员分批以后回滚脚本拒绝。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { sweepWalletLots, walletLotChecks } from '../src/server/modules/wallet-lots';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FIRST = '1127_wallet_lots.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => sql.end({ timeout: 5 }));

/** 回滚脚本自己带 BEGIN / COMMIT：这里放进一个事务里跑，拒绝时整个撤掉 */
const rollback = async (name: string) => {
  const text = await readFile(new URL(`../docs/rollback/${name}`, import.meta.url), 'utf8');
  await sql.begin((tx) => tx.unsafe(text.replace(/^(BEGIN|COMMIT);$/gm, '')));
};
const snapshot = () => sql`
  SELECT m.id, m.principal_balance, m.bonus_balance, (SELECT count(*)::int FROM ledger_entries l WHERE l.member_id = m.id) AS entries,
         (SELECT json_agg(json_build_array(b.id, b.remaining) ORDER BY b.id) FROM bonus_lots b WHERE b.member_id = m.id) AS lots
  FROM members m ORDER BY m.id`;

it('老会员升级、启用、分批：余额一分不差；回滚只在没人分批时能做', async () => {
  await schemaBefore(sql, FIRST);
  const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', 'x') RETURNING id`;
  const member = async (no: string, principal: number, bonus: number) =>
    (
      await sql<
        { id: number }[]
      >`INSERT INTO members (member_no, name, phone, created_by, principal_balance, bonus_balance) VALUES (${no}, ${no}, ${`1380000${no.slice(-4)}`}, ${staff!.id}, ${principal}, ${bonus}) RETURNING id`
    )[0]!.id;
  // 甲：两笔充值花掉一部分；乙：本金比充值多（算不到哪一笔），还有升级前就有的赠金；丙：没余额
  const a = await member('M0001', 7000, 300);
  const b = await member('M0002', 1200, 80);
  const c = await member('M0003', 0, 0);
  const recharge = async (memberId: number, no: string, paid: number, bonus: number, day: string) =>
    (
      await sql<{ id: number }[]>`
      INSERT INTO recharges (doc_no, member_id, paid_amount, bonus_amount, payment_method, business_date, operator_id, created_at)
      VALUES (${no}, ${memberId}, ${paid}, ${bonus}, 'cash', ${day}, ${staff!.id}, ${`${day}T04:00:00Z`}) RETURNING id`
    )[0]!.id;
  const r1 = await recharge(a, 'CZ1', 5000, 500, '2026-01-01');
  const r2 = await recharge(a, 'CZ2', 6000, 0, '2026-02-01');
  const r3 = await recharge(b, 'CZ3', 1000, 0, '2026-03-01');
  await sql`INSERT INTO bonus_lots (member_id, source, recharge_id, amount, remaining) VALUES (${a}, 'recharge', ${r1}, 500, 300)`;
  await sql`INSERT INTO bonus_lots (member_id, source, amount, remaining) VALUES (${b}, 'legacy', 80, 80)`;
  const before = await snapshot();

  expect(await migrate(sql)).toEqual(migrationsFrom(FIRST));
  expect(await snapshot()).toEqual(before);
  const deps = { sql, config: loadConfig({ databaseUrl: TEST_DB, env: 'test', logLevel: 'silent' }) };
  expect(await sweepWalletLots(deps)).toBe(0);
  expect((await sql`SELECT count(*)::int AS n FROM wallet_lots`)[0]).toEqual({ n: 0 });

  // 没人分批：能回滚、再升级。后面的迁移指着这几张表（1133 的外键），从最后一份往前回滚
  for (const f of [...migrationsFrom(FIRST)].reverse()) await rollback(f.replace(/\.sql$/, '.down.sql'));
  expect(await migrate(sql)).toEqual(migrationsFrom(FIRST));

  await sql`INSERT INTO settings (key, value) VALUES ('wallet_lots_from', '"2026-01-01"'::jsonb)`;
  expect(await sweepWalletLots(deps)).toBe(3);
  expect(await snapshot()).toEqual(before);
  const lots = await sql<{ memberId: number; source: string; rechargeId: number | null; principal: number; principalLeft: number; bonusUsed: number; bonus: number }[]>`
    SELECT l.member_id, l.source, l.recharge_id, l.principal, l.principal_left, l.bonus_used,
           coalesce((SELECT sum(remaining) FROM bonus_lots x WHERE x.wallet_lot_id = l.id), 0)::bigint AS bonus
    FROM wallet_lots l ORDER BY l.member_id, l.occurred_at, l.id`;
  expect(lots.map((l) => Object.values(l))).toEqual([
    [a, 'recharge', r1, 5000, 1000, 0, 300],
    [a, 'recharge', r2, 6000, 6000, 0, 0],
    [b, 'carry', null, 200, 200, 0, 80],
    [b, 'recharge', r3, 1000, 1000, 0, 0],
  ]);
  expect((await sql<{ at: string | null }[]>`SELECT wallet_lots_at AS at FROM members WHERE id = ${c}`)[0]!.at).not.toBeNull();
  for (const x of await walletLotChecks(sql)) expect(x.ok, x.detail).toBe(true);

  await rollback('1128_wallet_lots_validate.down.sql');
  await expect(rollback('1127_wallet_lots.down.sql')).rejects.toThrow(/已经有会员的储值按每笔充值分好批/);
});

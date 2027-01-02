// 迁移 1200 升级：只重建结账快照函数 yuzu_snapshot_checkout_items（团购券摊到各项时不再各自四舍五入）。拦两件事：
//   · 已经写好的结账快照（checkout_items）一行不改；
//   · 升级前结不了的那一单（¥50 抵三份 ¥88、剩下免单：某一项优惠超过应收，数据库约束挡下）升级后能结；回滚脚本换回原来的函数。

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { hashPassword } from '../src/server/auth/password';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, PASSWORD, runRollback, schemaBefore, upgradeSql } from './helpers';
import { FIFTY_ON_THREE, snapshotRows, stageBills } from './snapshot-kit';

const sql = upgradeSql();
const FILE = '1200_snapshot_coupon_floor.sql';
const definition = async () => (await sql<{ def: string }[]>`SELECT pg_get_functiondef('yuzu_snapshot_checkout_items(bigint,boolean)'::regprocedure) AS def`)[0]!.def;
/** 结这一单：快照表带着真表的约束，超了和真结账一样整笔报错 */
const settle = () =>
  sql.begin(async (tx) => {
    await stageBills(tx, [FIFTY_ON_THREE], { checked: true });
    return (await snapshotRows(tx)).get(FIFTY_ON_THREE.id)!.map((r) => [r.name, r.amount, r.discount]);
  });

it('已有的结账快照不改；团购券抵几项除不尽、剩下免单的那一单升级后能结；回滚再升级都干净', async () => {
  await schemaBefore(sql, FILE);
  const hash = await hashPassword(PASSWORD);
  const [owner] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', ${hash}) RETURNING id`;
  const [ck] = await sql<{ id: number }[]>`
    INSERT INTO checkouts (checkout_no, client_key, status, total_amount, paid_amount, business_date, operator_id, created_at)
    VALUES ('JZ-UP-1200', ${randomUUID()}, 'completed', 76300, 76300, current_date, ${owner!.id}, now()) RETURNING id`;
  await sql`INSERT INTO checkout_items (checkout_id, category, name, quantity, amount, discount)
    VALUES (${ck!.id}, '饮品', '果盘', 3, 26400, 21399), (${ck!.id}, '门票', '门票', 1, 49900, 49801)`;
  const snapshots = () => sql`SELECT * FROM checkout_items ORDER BY checkout_id, category, name`;
  const before = await snapshots();
  const old = await definition();
  await expect(settle()).rejects.toMatchObject({ code: '23514', constraint_name: 'checkout_items_check' });

  expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
  expect(await snapshots()).toEqual(before);
  const fixed = [
    ['果盘', 26_400, 21_400],
    ['门票', 49_900, 49_900],
  ];
  expect(await settle()).toEqual(fixed);

  // 回滚：函数一字不差地换回去，快照照旧不动；再升级又能结
  await runRollback(sql, FILE.replace('.sql', ''));
  expect(await definition()).toBe(old);
  expect(await snapshots()).toEqual(before);
  expect(await migrate(sql)).toEqual([FILE]);
  expect(await settle()).toEqual(fixed);
});

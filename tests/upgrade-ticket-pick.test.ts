// 迁移 867 / 868（《1206 需求》第四批，docs/TICKET_PICK.md）升级：结账时按实际定票种。
//   · 票种都不参与（auto_pick 默认 false）：升级后照旧按入场选的票种算，店里勾了才生效；
//   · 进餐登记的 kind、明细的 charge_kind 两条约束在当时的表达式上追加 ticket、meal_extra（原来的几种照旧在），868 校验过；
//   · 结账单加可空的 ticket_detail；再跑一次 867 不重复追加。
// 拦的是：升级后票种被默认勾上（结账金额悄悄变了）；约束按旧名单重建把别的迁移加的类型丢了；重跑 867 把约束追加两遍或报错。

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '867_ticket_pick.sql';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const constraint = async (table: string, name: string) => {
  const [r] = await sql<{ def: string; validated: boolean }[]>`
    SELECT pg_get_constraintdef(oid) AS def, convalidated AS validated FROM pg_constraint WHERE conrelid = ${table}::regclass AND conname = ${name}`;
  return r!;
};

describe('迁移 867 / 868 · 结账时按实际定票种', () => {
  it('票种都不参与；两条约束追加新类型、原来的照旧、校验过；结账单加可空的定票明细；重跑不变', async () => {
    await schemaBefore(sql, FILE);
    const kinds0 = await constraint('meal_entries', 'meal_entries_kind_check');
    const charge0 = await constraint('bill_lines', 'bill_lines_charge_kind_check');
    expect(kinds0.def).not.toContain("'ticket'");
    expect(charge0.def).not.toContain("'meal_extra'");
    const [types] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM ticket_types`;
    expect(types!.n).toBeGreaterThan(0);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    // 升级前就有的票种都不参与
    expect(await sql`SELECT id FROM ticket_types WHERE auto_pick`).toHaveLength(0);
    const kinds = await constraint('meal_entries', 'meal_entries_kind_check');
    const charge = await constraint('bill_lines', 'bill_lines_charge_kind_check');
    for (const k of ['included', 'paid', 'ticket']) expect(kinds.def).toContain(`'${k}'`);
    expect(kinds.validated).toBe(true);
    // 原来那几种（服务费等，别的迁移加的）照旧在，再追加 meal_extra
    for (const k of charge0.def.match(/'[a-z_]+'/g) ?? []) expect(charge.def).toContain(k);
    expect(charge.def).toContain("'meal_extra'");
    expect(charge.validated).toBe(true);
    const [col] = await sql<{ type: string; nullable: string }[]>`
      SELECT data_type AS type, is_nullable AS nullable FROM information_schema.columns WHERE table_name = 'checkout_bills' AND column_name = 'ticket_detail'`;
    expect(col).toEqual({ type: 'jsonb', nullable: 'YES' });

    // 再跑一次 867（手工补跑也安全）：不重复追加
    await sql.unsafe(readFileSync(new URL(`../src/server/migrations/${FILE}`, import.meta.url), 'utf8'));
    expect((await constraint('meal_entries', 'meal_entries_kind_check')).def).toBe(kinds.def);
    expect((await constraint('bill_lines', 'bill_lines_charge_kind_check')).def).toBe(charge.def);
  });
});

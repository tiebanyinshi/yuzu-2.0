// 迁移 930（收银台改版 CX72，docs/CASHIER_REVAMP.md 第 6.1 节）升级：交班盲点默认开，正式服也打开。
//   · 全公司的前台规则、门店单独设的前台规则里存着 shiftBlind = false 的改成 true，其余各项原样；
//   · 存着 true 的、没存这一项的门店不动（没存的按程序的新默认）；再跑一次什么都不变。
// 拦的是：升级后保存过收银台规则的库还是关着（迁移漏了门店单独设的一份），或把前台规则的其余各项冲掉。

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '930_shift_blind_default.sql';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 930 · 交班盲点默认开', () => {
  it('存着 false 的改成 true（全公司与门店单独设的），其余各项不动；存着 true 的、没存的门店不动；重跑不变', async () => {
    await schemaBefore(sql, FILE);
    await sql`UPDATE settings SET value = ${sql.json({ selfVoidMinutes: 15, shiftBlind: false, bigChangeCents: 30000 })} WHERE key = 'frontdesk_rules'`;
    const store = async (code: string) =>
      Number((await sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES (${code}, ${`分店${code}`}, (SELECT min(id) FROM legal_entities)) RETURNING id`)[0]!.id);
    const off = await store('BL1');
    const on = await store('BL2');
    const unset = await store('BL3');
    await sql`INSERT INTO store_settings (store_id, key, value) VALUES
      (${off}, 'frontdesk_rules', ${sql.json({ shiftBlind: false, roundOff: 'jiao' })}),
      (${on}, 'frontdesk_rules', ${sql.json({ shiftBlind: true })}),
      (${unset}, 'frontdesk_rules', ${sql.json({ serviceFeeBp: 1000 })})`;

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const read = async () => ({
      global: (await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'frontdesk_rules'`)[0]!.value,
      stores: (await sql<{ storeId: number; value: unknown }[]>`SELECT store_id, value FROM store_settings WHERE key = 'frontdesk_rules' ORDER BY store_id`).map((r) => [Number(r.storeId), r.value]),
    });
    const after = await read();
    expect(after.global).toEqual({ selfVoidMinutes: 15, shiftBlind: true, bigChangeCents: 30000 });
    expect(after.stores).toEqual([
      [off, { shiftBlind: true, roundOff: 'jiao' }],
      [on, { shiftBlind: true }],
      [unset, { serviceFeeBp: 1000 }],
    ]);

    // 再跑一次什么都不变（手工补跑也安全）
    await sql.unsafe(readFileSync(new URL(`../src/server/migrations/${FILE}`, import.meta.url), 'utf8'));
    expect(await read()).toEqual(after);
  });
});

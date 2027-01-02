// 迁移 1205、1206（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 4.5 节）升级：
//   · 「点单密码」存成「不要」的改成「要」，全公司与各门店的都改；存成「要」的、没存过的、别的设置不动；
//   · 升级前三种单（只记来访、只记开台）与三种开台照旧有效；升级后自助桌的单才能两样都记，且一定带酒水合计；
//   · 收费台照旧不许记来访、手牌开台照旧必须记；自助桌可记可不记；
//   · 回滚脚本：没有新式的单时退得回去、能再升上来；有了就中止。

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { hashPassword } from '../src/server/auth/password';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, PASSWORD, schemaBefore, upgradeSql } from './helpers';

const sql = upgradeSql();
/** 回滚脚本自己带 BEGIN、COMMIT：放进一个事务里跑，中止时整份退掉、连接还能用 */
const rollback = async (name: string) => {
  const text = await readFile(new URL(`../docs/rollback/${name}.down.sql`, import.meta.url), 'utf8');
  await sql.begin((tx) => tx.unsafe(text.replace(/^(BEGIN|COMMIT);$/gm, '')));
};
const rulesOf = async () => ({
  company: (await sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'emenu_rules'`)[0]?.value,
  stores: Object.fromEntries(
    (await sql<{ storeId: number; value: Record<string, unknown> }[]>`SELECT store_id, value FROM store_settings WHERE key = 'emenu_rules'`).map((r) => [Number(r.storeId), r.value]),
  ),
});

describe('迁移 1205、1206', () => {
  it('点单密码改成「要」；老单、老开台照旧；新式的单才能两样都记；回滚只在没有新式单时放行', async () => {
    await schemaBefore(sql, '1205_emenu_buffet_drinks.sql');
    const [owner] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', ${await hashPassword(PASSWORD)}) RETURNING id`;
    const staff = owner!.id;
    for (const id of [2, 3]) await sql`INSERT INTO stores (id, code, name, entity_id) SELECT ${id}, ${`S${id}`}, ${`分店 ${id}`}, entity_id FROM stores WHERE id = 1`;
    await sql`INSERT INTO settings (key, value) VALUES ('emenu_rules', ${sql.json({ requirePin: false, idleMinutes: 15, avoidOptions: ['少辣'] })}), ('dining_rules', ${sql.json({ requirePin: false })})`;
    await sql`INSERT INTO store_settings (store_id, key, value) VALUES (2, 'emenu_rules', ${sql.json({ requirePin: false })}), (3, 'emenu_rules', ${sql.json({ requirePin: true })})`;

    // 升级前的一位客人、一张收费台、一张自助桌、一张手牌开台，和两种点餐单
    const [tag] = await sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone) VALUES ('U001', 'male') RETURNING id`;
    const bill = async (kind: 'visit' | 'table', no: string) =>
      (await sql<{ id: number }[]>`INSERT INTO bills (bill_no, kind, business_date) VALUES (${no}, ${kind}, '2027-01-01') RETURNING id`)[0]!.id;
    const [visit] = await sql<{ id: number }[]>`
      INSERT INTO visits (visit_no, tag_id, zone, bill_id, status, checked_in_at, checked_in_by, business_date, checkin_key)
      VALUES ('V-UP-1', ${tag!.id}, 'male', ${await bill('visit', 'ZD-UP-1')}, 'open', now(), ${staff}, '2027-01-01', ${randomUUID()}) RETURNING id`;
    const session = async (name: string, kind: string, visitId: number | null) => {
      const [t] = await sql<{ id: number }[]>`INSERT INTO dining_tables (name, area) VALUES (${name}, '大厅') RETURNING id`;
      const [s] = await sql<{ id: number }[]>`
        INSERT INTO table_sessions (session_no, bill_id, table_id, guests, business_date, opened_at, opened_by, open_key, kind, visit_id)
        VALUES (${`KT-${name}`}, ${await bill('table', `ZD-${name}`)}, ${t!.id}, 2, '2027-01-01', now(), ${staff}, ${randomUUID()}, ${kind}, ${visitId}) RETURNING id`;
      return s!.id;
    };
    await session('P1', 'regular', null);
    const buffet = await session('Z1', 'buffet', null);
    await session('T1', 'tag', visit!.id);
    const order = (visitId: number | null, sessionId: number | null, drinks: { total: number | null; no?: string | null } | null) =>
      drinks
        ? sql`INSERT INTO emenu_orders (client_key, visit_id, table_session_id, tag_code, guests, total, line_count, quantity, waiter_id, device_staff_id, business_date, created_at, drinks_total, drinks_order_no)
              VALUES (${randomUUID()}, ${visitId}, ${sessionId}, 'U001', 2, 5000, 1, 1, ${staff}, ${staff}, '2027-01-01', now(), ${drinks.total}, ${drinks.no ?? null})`
        : sql`INSERT INTO emenu_orders (client_key, visit_id, table_session_id, tag_code, guests, total, line_count, quantity, waiter_id, device_staff_id, business_date, created_at)
              VALUES (${randomUUID()}, ${visitId}, ${sessionId}, 'U001', 2, 5000, 1, 1, ${staff}, ${staff}, '2027-01-01', now())`;
    await order(visit!.id, null, null);
    await order(null, buffet, null);

    expect(await migrate(sql)).toEqual(migrationsFrom('1205_emenu_buffet_drinks.sql'));

    expect(await rulesOf()).toEqual({
      company: { requirePin: true, idleMinutes: 15, avoidOptions: ['少辣'] },
      stores: { 2: { requirePin: true }, 3: { requirePin: true } },
    });
    expect((await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'dining_rules'`)[0]!.value).toEqual({ requirePin: false });
    expect((await sql`SELECT count(*)::int AS n FROM emenu_orders WHERE drinks_total IS NULL AND drinks_order_no IS NULL`)[0]!.n).toBe(2);
    expect(
      (await sql`SELECT count(*)::int AS n FROM pg_constraint WHERE NOT convalidated AND conname LIKE ANY (ARRAY['emenu_orders_%', 'table_sessions_tag_visit_check', 'kitchen_items_buffet_%'])`)[0]!.n,
    ).toBe(0);

    // 还没有新式的单：退得回去，再升上来（只回滚了 1205–1206，之后的新迁移仍在库里，重升只补跑这两份）
    await rollback('1206_emenu_buffet_drinks_validate');
    await rollback('1205_emenu_buffet_drinks');
    await expect(sql`UPDATE table_sessions SET visit_id = ${visit!.id} WHERE id = ${buffet}`).rejects.toThrow(/table_sessions_tag_visit_check/);
    expect(await migrate(sql)).toEqual(['1205_emenu_buffet_drinks.sql', '1206_emenu_buffet_drinks_validate.sql']);

    // 新约束：两样都没记、两样都记却没写酒水合计、只记一样却写了酒水合计、酒水合计大过总数，都不收
    await expect(order(null, null, null)).rejects.toThrow(/emenu_orders_owner_check/);
    for (const [v, s, drinks] of [
      [visit!.id, buffet, { total: null }],
      [visit!.id, null, { total: 1000 }],
      [visit!.id, buffet, { total: 5001 }],
      [visit!.id, null, { total: null, no: 'CD1' }],
    ] as const) {
      await expect(order(v, s, drinks)).rejects.toThrow(/emenu_orders_drinks_check/);
    }
    await expect(session('P2', 'regular', visit!.id)).rejects.toThrow(/table_sessions_tag_visit_check/);
    await expect(session('T2', 'tag', null)).rejects.toThrow(/table_sessions_tag_visit_check/);
    await sql`UPDATE table_sessions SET visit_id = ${visit!.id} WHERE id = ${buffet}`;
    await order(visit!.id, buffet, { total: 1800, no: 'CD2' });

    // 有了新式的单：不许只回滚
    await rollback('1206_emenu_buffet_drinks_validate');
    await expect(rollback('1205_emenu_buffet_drinks')).rejects.toThrow(/不能回滚 1205/);
  });
});

// 迁移 866（《1206 需求》第三批，1206-03，docs/PRICE_CATALOG.md 第 10 节）升级：门票、夜间票、餐票不在价目表里管以后，
//   · 价目表按这三类建出来的收银项目停用（客人吃饭走餐厅入口登记，不单卖餐票），对接删掉，分类留着（「消费项目」里按它不列）；
//   · 门店原有的项目对上过这三类的：照旧在用，不再对接、分类清掉（恢复能在后台改价）；
//   · 别的分类的项目与对接不动；再跑一次什么都不变。
// 拦的是：升级后餐票、门票的收银项目还在点单页上能卖，或把别的分类的项目一起停了、清了。

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '866_price_moved_kinds.sql';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 866 · 门票、夜间票、餐票不在价目表里管', () => {
  it('价目表建的三类收银项目停用、不再对接；门店原有的照旧在用、清掉分类；别的分类不动；重跑不变', async () => {
    await schemaBefore(sql, FILE);
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner', '店主', 'owner', 'x') RETURNING id`;
    const item = async (name: string, code: string, managed: boolean) => {
      const key = `store||x|${name}`;
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, active, catalog_managed, catalog_key, catalog_category_code, catalog_category_name, catalog_group, catalog_sort)
        VALUES (${name}, '餐饮', 9900, true, ${managed}, ${key}, ${code}, '分类', '门店价格', 1001) RETURNING id`;
      await sql`INSERT INTO service_item_prices (item_id, tier, price) VALUES (${r!.id}, 'standard', 9900)`;
      await sql`INSERT INTO price_catalog_links (entry_key, item_id, created_by) VALUES (${key}, ${r!.id}, ${staff!.id})`;
      return Number(r!.id);
    };
    const mealBuilt = await item('早餐', 'store.meal', true);
    const ticketBuilt = await item('12H 不含餐', 'store.ticket', true);
    const nightBuilt = await item('夜间票', 'store.night', true);
    const ownMeal = await item('原有午餐', 'store.meal', false);
    const playBuilt = await item('台球', 'ent.play', true);
    const ownPlay = await item('原有台球', 'ent.play', false);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const read = () => sql<{ id: number; active: boolean; code: string | null; key: string | null; linked: boolean }[]>`
      SELECT i.id, i.active, i.catalog_category_code AS code, i.catalog_key AS key, EXISTS (SELECT 1 FROM price_catalog_links l WHERE l.item_id = i.id) AS linked
      FROM service_items i WHERE i.id IN ${sql([mealBuilt, ticketBuilt, nightBuilt, ownMeal, playBuilt, ownPlay])} ORDER BY i.id`;
    const after = await read();
    const of = (id: number) => after.find((r) => Number(r.id) === id)!;
    // 价目表建的三类：停用、不再对接，分类留着（「消费项目」里按它不列）
    for (const id of [mealBuilt, ticketBuilt, nightBuilt]) expect(of(id)).toMatchObject({ active: false, linked: false, code: expect.stringMatching(/^store\./) });
    // 门店原有的、对上过餐票的：照旧在用，不再对接、分类清掉（恢复能在后台改价）
    expect(of(ownMeal)).toMatchObject({ active: true, linked: false, code: null, key: null });
    // 别的分类不动
    expect(of(playBuilt)).toMatchObject({ active: true, linked: true, code: 'ent.play' });
    expect(of(ownPlay)).toMatchObject({ active: true, linked: true, code: 'ent.play' });

    // 再跑一次什么都不变（手工补跑也安全）
    await sql.unsafe(readFileSync(new URL(`../src/server/migrations/${FILE}`, import.meta.url), 'utf8'));
    expect(await read()).toEqual(after);
  });
});

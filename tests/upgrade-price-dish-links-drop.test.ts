// 迁移 917（菜品 SKU 表第 3 批 3c，店主 2026-12-14，docs/DISH_SKU_MATRIX.md 第 5 节）升级：全品类价目表不再管菜，删掉价目表与菜的对接——
//   · 对到菜上的（收银项目有出品档口、不要技师）删；零点菜品条目的（名称键 dish| 开头）对到哪个收银项目都删；
//   · 按摩、娱乐对接的收银项目照旧；菜本身、价目表条目一点不改（编码登记 catalog_key 也不改）。
// 拦的是：升级以后切换生效、回滚、改条目还把价目表的名称、价格、上下架写到菜上，或把不是菜的对接一起删了。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, upgradeSql } from './helpers';

const FILE = '917_price_dish_links_drop.sql';
const sql = upgradeSql();

describe('迁移 917 · 删掉价目表与菜的对接', () => {
  it('菜的、零点菜品条目的删；按摩、娱乐的留着；菜与条目不改', async () => {
    await schemaBefore(sql, FILE);
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner', '店主', 'owner', 'x') RETURNING id`;
    const [station] = await sql<{ id: number }[]>`INSERT INTO kitchen_stations (name) VALUES ('合成热菜') RETURNING id`;
    const item = async (name: string, opts: { station?: boolean; technician?: boolean } = {}) => {
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, active, station_id, technician_required, catalog_key)
        VALUES (${name}, '合成', 5800, true, ${opts.station ? station!.id : null}, ${opts.technician ?? false}, ${`key:${name}`}) RETURNING id`;
      return Number(r!.id);
    };
    const dish = await item('合成乳鸽', { station: true });
    // 以前挂过档口的按摩项目（要技师）：不是菜
    const massage = await item('古法中式', { station: true, technician: true });
    const pool = await item('台球');
    // 零点菜品条目对到一个后来没了档口的收银项目上：名称键是 dish|，照样删
    const stray = await item('合成旧菜');
    const link = (entryKey: string, itemId: number) => sql`INSERT INTO price_catalog_links (store_id, entry_key, item_id, created_by) VALUES (1, ${entryKey}, ${itemId}, ${staff!.id})`;
    await link('dish|午餐|中式零点|合成乳鸽', dish);
    await link('massage|康疗||古法中式', massage);
    await link('entertainment|||台球', pool);
    await link('dish|早餐|生滚粥|合成旧菜', stray);
    // 后面的迁移会给收银项目加列、补数：只比这一份管得着的几列
    const items = () => sql`SELECT id, name, price, active, station_id, technician_required, catalog_key FROM service_items ORDER BY id`;
    const itemsBefore = await items();

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const links = await sql<{ entryKey: string; itemId: number }[]>`SELECT entry_key, item_id FROM price_catalog_links ORDER BY entry_key`;
    expect(links.map((l) => [l.entryKey, Number(l.itemId)])).toEqual([
      ['entertainment|||台球', pool],
      ['massage|康疗||古法中式', massage],
    ]);
    expect(await items()).toEqual(itemsBefore);
    expect(await migrate(sql)).toEqual([]);
  });
});

// 迁移 1041（店主 2026-12-21「现在就删旧表」，docs/DISH_SKU_MATRIX.md 第 5 节）升级：删掉菜品与电子菜单已不再读的旧设置——
//   · 还没换算的在用门店（存着「分类在哪能点」「能点的分区」「房态点单能点的分类」，没有每道菜的出餐位置）拦住升级、什么都不删；
//     餐饮规则里还存着分组默认档口的也拦（照 163 的先例：不悄悄改掉哪些菜能在哪点、出到哪个档口）；
//   · 换算过的库：两张表、两项设置、餐饮规则与电子菜单设置里不再读的键、单独设档口与电子菜单分类供应时段的四列删掉，
//     别的设置（出餐位置、餐饮规则的其他键）与菜不动；停用门店的老设置一起删；
//   · 回滚建回空表、空列（删掉的旧数据回不来），再升级照样能跑。
// 全部是合成数据。

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom } from './helpers';
import { restoreBefore } from './schema-snapshot';

const FILE = '1041_dish_old_settings_drop.sql';
const ROLLBACK = new URL('../docs/rollback/1041_dish_old_settings_drop.down.sql', import.meta.url);
const restore = restoreBefore(FILE);
let sql: Sql;

const json = (v: unknown) => sql.json(v as never);
const regclass = async (name: string) => (await sql<{ r: string | null }[]>`SELECT to_regclass(${name})::text AS r`)[0]!.r;
const columns = async (table: string) =>
  (await sql<{ c: string }[]>`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`).map((r) => r.c);
const setting = async (key: string) => (await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${key}`)[0]?.value;
const storeSetting = async (storeId: number, key: string) => (await sql<{ value: unknown }[]>`SELECT value FROM store_settings WHERE store_id = ${storeId} AND key = ${key}`)[0]?.value;

/** 只跑到 1041 之前的库：店主、一个分区、一家在用的二店、一家停用的三店 */
async function oldDb() {
  sql = await restore();
  const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner', '店主', 'owner', 'x') RETURNING id`;
  const [zone] = await sql<{ id: number }[]>`INSERT INTO dining_zones (name) VALUES ('合成区') RETURNING id`;
  const store = async (code: string, active: boolean) =>
    Number((await sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id, active) SELECT ${code}, ${`合成${code}`}, entity_id, ${active} FROM stores WHERE id = 1 RETURNING id`)[0]!.id);
  return { staffId: Number(staff!.id), zoneId: Number(zone!.id), s2: await store('S2', true), s3: await store('S3', false) };
}

describe('迁移 1041 · 删掉菜品与电子菜单不再读的旧设置', () => {
  it('还没换算的在用门店、没落到菜上的分组默认档口拦住升级，什么都不删', async () => {
    const { staffId, zoneId, s2, s3 } = await oldDb();
    // 一店存着「分类在哪能点」，没有出餐位置
    await sql`INSERT INTO dining_category_rules (zone_id, slot, access, updated_by) VALUES (${zoneId}, 'water:手作饮料', 'off', ${staffId})`;
    await expect(migrate(sql)).rejects.toThrow('门店 1 还没换成按菜品表点单');
    expect(await regclass('dining_category_rules')).toBe('dining_category_rules');
    expect(await columns('service_items')).toContain('station_pinned');

    // 一店换算过；在用的二店存着「能点的分区」、没有出餐位置：拦二店。停用的三店不换算、不拦
    await sql`INSERT INTO settings (key, value) VALUES ('dish_locations', ${json({ v: 1, dishes: {} })})`;
    await sql`INSERT INTO store_settings (store_id, key, value) VALUES (${s2}, 'dish_zone_limits', ${json({ 1: [zoneId] })}), (${s3}, 'dish_room_orders', ${json({ 1: false })})`;
    await expect(migrate(sql)).rejects.toThrow(`门店 ${s2} 还没换成按菜品表点单`);

    // 二店也换算过；餐饮规则里还存着分组默认档口：拦
    await sql`INSERT INTO store_settings (store_id, key, value) VALUES (${s2}, 'dish_locations', ${json({ v: 1, dishes: {} })})`;
    await sql`INSERT INTO settings (key, value) VALUES ('dining_rules', ${json({ warnMinutes: 15, groupStations: { 'restaurant:点心': 1 } })})`;
    await expect(migrate(sql)).rejects.toThrow('餐饮规则里还存着「分组默认档口」');
    expect(await regclass('room_order_outlets')).toBe('room_order_outlets');

    // 落到菜上以后（启动时的换算去掉这个键）：升级照常
    await sql`UPDATE settings SET value = value - 'groupStations' WHERE key = 'dining_rules'`;
    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    expect(await regclass('dining_category_rules')).toBeNull();
    expect(await storeSetting(s3, 'dish_room_orders')).toBeUndefined();
  });

  it('换算过的库：删两张表、两项设置、不再读的键与四列；别的不动；回滚建回空表空列，再升级照样能跑', async () => {
    const { staffId, zoneId, s2, s3 } = await oldDb();
    await sql`INSERT INTO dining_category_rules (zone_id, slot, access, updated_by) VALUES (${zoneId}, 'water:手作饮料', 'off', ${staffId})`;
    await sql`INSERT INTO room_order_outlets (outlet, categories, updated_by) VALUES ('water', ${['别的']}, ${staffId})`;
    const locations = { v: 1, dishes: { 7: { zones: [zoneId], rooms: false } } };
    await sql`
      INSERT INTO settings (key, value) VALUES
        ('dish_locations', ${json(locations)}),
        ('dish_zone_limits', ${json({ 7: [zoneId] })}),
        ('dish_room_orders', ${json({ 7: false })}),
        ('dining_rules', ${json({ warnMinutes: 15, requireTable: true, tablesEnabled: true })}),
        ('emenu_rules', ${json({ enabled: true, periods: [{ key: 'lunch' }], offHours: 'hide', tableDesk: true })})`;
    await sql`
      INSERT INTO store_settings (store_id, key, value) VALUES
        (${s2}, 'dish_locations', ${json({ v: 1, dishes: {} })}),
        (${s2}, 'dish_room_orders', ${json({ 7: true })}),
        (${s2}, 'dining_rules', ${json({ requireTable: false, warnMinutes: 20 })}),
        (${s2}, 'emenu_rules', ${json({ enabled: false, tableDesk: false })})`;
    // 不是对象的设置（坏数据）不碰
    await sql`INSERT INTO store_settings (store_id, key, value) VALUES (${s3}, 'emenu_rules', ${json(['periods'])})`;

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    expect(await regclass('dining_category_rules')).toBeNull();
    expect(await regclass('room_order_outlets')).toBeNull();
    expect(await setting('dish_zone_limits')).toBeUndefined();
    expect(await setting('dish_room_orders')).toBeUndefined();
    expect(await storeSetting(s2, 'dish_room_orders')).toBeUndefined();
    expect(await setting('dish_locations')).toEqual(locations);
    expect(await setting('dining_rules')).toEqual({ warnMinutes: 15, tablesEnabled: true });
    expect(await setting('emenu_rules')).toEqual({ enabled: true });
    expect(await storeSetting(s2, 'dining_rules')).toEqual({ warnMinutes: 20 });
    expect(await storeSetting(s2, 'emenu_rules')).toEqual({ enabled: false });
    expect(await storeSetting(s3, 'emenu_rules')).toEqual(['periods']);
    expect(await columns('service_items')).not.toContain('station_pinned');
    const cat = await columns('emenu_categories');
    for (const c of ['periods', 'start_minute', 'end_minute']) expect(cat).not.toContain(c);
    expect(await migrate(sql)).toEqual([]);

    // 回滚：建回空表、空列（旧数据回不来）
    await sql.unsafe(await readFile(ROLLBACK, 'utf8'));
    expect(await regclass('dining_category_rules')).toBe('dining_category_rules');
    expect(await sql`SELECT 1 FROM room_order_outlets`).toHaveLength(0);
    expect(await columns('service_items')).toContain('station_pinned');
    expect(await columns('emenu_categories')).toEqual(expect.arrayContaining(['periods', 'start_minute', 'end_minute']));
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    // 再升级：都换算过（出餐位置还在），照样删掉
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await regclass('dining_category_rules')).toBeNull();
  });
});

// 迁移 897、899（电子菜单第 E2 批「菜单」，店主 2026-12-14 MU35，docs/EMENU_MENUS.md 第 12 节）升级：
//   · 已有分类的库：建一份「现在的菜单」（位置、时间全勾），现有的分类（含停用的）全挂上去——升级后平板看到的菜和升级前一样；
//   · 分类名改成「同一份菜单里不重名」；menu_id 必填；
//   · 没有分类的库（新装）不建菜单。
// 拦的是：升级后分类没挂上菜单（平板一道菜都看不到），或旧的「全部不能重名」索引还在、几份菜单建不了同名分类。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrationsFrom } from './helpers';
import { restoreBefore } from './schema-snapshot';

const FILE = '897_emenu_menus.sql';
const restore = restoreBefore(FILE);

describe('迁移 897 · 现有分类挂到「现在的菜单」', () => {
  it('有分类的库：建一份全勾的「现在的菜单」，分类全挂上；同一份菜单里不重名，几份之间可以', async () => {
    const sql = await restore();
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner', '店主', 'owner', 'x') RETURNING id`;
    for (const [name, active] of [
      ['面食', true],
      ['午餐·饮品', true],
      ['停用的', false],
    ] as const) {
      await sql`INSERT INTO emenu_categories (name, active, created_by, updated_by) VALUES (${name}, ${active}, ${staff!.id}, ${staff!.id})`;
    }
    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    const menus = await sql<{ id: number; name: string; allZones: boolean; rooms: boolean; periods: string[]; active: boolean }[]>`
      SELECT id, name, all_zones, rooms, periods, active FROM emenu_menus`;
    expect(menus.map(({ id: _id, ...m }) => m)).toEqual([{ name: '现在的菜单', allZones: true, rooms: true, periods: ['breakfast', 'lunch', 'dinner', 'supper'], active: true }]);
    const cats = await sql<{ menuId: number }[]>`SELECT menu_id FROM emenu_categories`;
    expect(cats.every((c) => Number(c.menuId) === Number(menus[0]!.id))).toBe(true);
    expect(cats).toHaveLength(3);
    // 同一份菜单里重名：拒绝
    await expect(sql`INSERT INTO emenu_categories (menu_id, name, created_by, updated_by) VALUES (${menus[0]!.id}, ' 面食 ', ${staff!.id}, ${staff!.id})`).rejects.toThrow(
      /emenu_categories_menu_name_uq/,
    );
    // 另一份菜单里同名：可以
    const [other] = await sql<{ id: number }[]>`INSERT INTO emenu_menus (name, all_zones, periods) VALUES ('自助午餐', true, ARRAY['lunch']) RETURNING id`;
    await sql`INSERT INTO emenu_categories (menu_id, name, created_by, updated_by) VALUES (${other!.id}, '面食', ${staff!.id}, ${staff!.id})`;
    // menu_id 必填
    await expect(sql`INSERT INTO emenu_categories (name, created_by, updated_by) VALUES ('没菜单', ${staff!.id}, ${staff!.id})`).rejects.toThrow(/menu_id/);
  });

  it('没有分类的库（新装）不建菜单', async () => {
    const sql = await restore();
    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    expect(await sql`SELECT 1 FROM emenu_menus`).toHaveLength(0);
  });
});

// 迁移 949（菜品理顺第 4a 批，店主 2026-12-13，docs/DISH_UNIFY.md 第 6 节）升级：菜品管理上架、下架起写回价目表那一项，
// 这一批以前在菜品管理下架的菜，价目表那一项还在用，下一次切换生效会又上架——升级时对齐一次：
//   · 本店生效中的价目表里，对接的菜下架了、没删、那一项还在用的：那一项停用、版本号加一，记一条改价留痕（改前、改后是页面用的字段名）；
//   · 草稿里同名键、还在用的一起停用；在卖的菜、删掉的菜、已经停用的条目不动；名字里有空格的照代码的名称键对得上；
// 拦的是：升级以后员工下架的菜在下一次切换生效时自己又上架了，或在卖的菜的价目表那一项被停用。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { priceNameKey, type PriceSheet } from '../src/shared/price-catalog';
import { migrationsFrom, schemaBefore, upgradeSql } from './helpers';

const FILE = '949_dish_active_align.sql';
const sql = upgradeSql();

describe('迁移 949 · 菜品管理里已下架的菜，价目表那一项跟着停用', () => {
  it('生效中与草稿里同名的停用、记留痕；在卖的、删掉的、已停用的不动', async () => {
    await schemaBefore(sql, FILE);
    const [importer] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_import', '导入人', 'owner', 'x') RETURNING id`;
    const [boss] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_boss', '店总', 'store_manager', 'x') RETURNING id`;
    const [station] = await sql<{ id: number }[]>`INSERT INTO kitchen_stations (name) VALUES ('合成热菜') RETURNING id`;
    const [active] = await sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成生效', ${importer!.id}, ${boss!.id}, now()) RETURNING id`;
    const [draft] = await sql<{ id: number }[]>`INSERT INTO price_catalog_sets (status, title, created_by) VALUES ('draft', '合成草稿', ${importer!.id}) RETURNING id`;
    const entry = async (setId: number, name: string, on = true) => {
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO price_catalog_entries (set_id, sheet, kind, section, category, name, price_mode, price_cents, active)
        VALUES (${setId}, 'dish', 'dish', '午餐', '中式零点', ${name}, 'single', 5800, ${on}) RETURNING id`;
      return Number(r!.id);
    };
    const dish = async (name: string, on: boolean, deleted = false) => {
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, active, station_id, dining_outlet, dining_group, dish_deleted_at, dish_deleted_by)
        VALUES (${name}, '餐饮', 5800, ${on}, ${station!.id}, 'restaurant', '餐饮', ${deleted ? new Date() : null}, ${deleted ? boss!.id : null}) RETURNING id`;
      return Number(r!.id);
    };
    const link = async (name: string, itemId: number) =>
      sql`INSERT INTO price_catalog_links (store_id, entry_key, item_id, created_by)
          VALUES (1, ${priceNameKey({ sheet: 'dish' as PriceSheet, section: '午餐', category: '中式零点', name })}, ${itemId}, ${importer!.id})`;

    const off = await entry(active!.id, '合成下架菜');
    const spaced = await entry(active!.id, '合成 空格菜');
    const selling = await entry(active!.id, '合成在售菜');
    const gone = await entry(active!.id, '合成删掉菜');
    const already = await entry(active!.id, '合成停用菜', false);
    const offDraft = await entry(draft!.id, '合成下架菜');
    const sellingDraft = await entry(draft!.id, '合成在售菜');
    await link('合成下架菜', await dish('合成下架菜', false));
    await link('合成 空格菜', await dish('合成 空格菜', false));
    await link('合成在售菜', await dish('合成在售菜', true));
    await link('合成删掉菜', await dish('合成删掉菜', false, true));
    await link('合成停用菜', await dish('合成停用菜', false));

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const rows = await sql<{ id: number; active: boolean; version: number }[]>`SELECT id, active, version FROM price_catalog_entries ORDER BY id`;
    const of = (id: number) => rows.find((r) => Number(r.id) === id)!;
    for (const id of [off, spaced, offDraft]) expect(of(id), String(id)).toMatchObject({ active: false, version: 2 });
    expect(of(selling)).toMatchObject({ active: true, version: 1 });
    expect(of(sellingDraft)).toMatchObject({ active: true, version: 1 });
    expect(of(gone)).toMatchObject({ active: true, version: 1 });
    expect(of(already)).toMatchObject({ active: false, version: 1 });

    const logs = await sql<{ entryId: number; action: string; reason: string; staffId: number; priceChanged: boolean; before: Record<string, unknown>; after: Record<string, unknown> }[]>`
      SELECT entry_id, action, reason, staff_id, price_changed, before, after FROM price_catalog_changes ORDER BY entry_id`;
    expect(logs.map((l) => Number(l.entryId)).sort((a, b) => a - b)).toEqual([off, spaced, offDraft].sort((a, b) => a - b));
    const first = logs.find((l) => Number(l.entryId) === off)!;
    // 经办人记这份价目表的生效人（店总），不是导入人
    expect(first).toMatchObject({ action: 'deactivate', reason: '升级对齐：菜品管理里已下架（菜品理顺第 4a 批）', priceChanged: false });
    expect(Number(first.staffId)).toBe(Number(boss!.id));
    // 改前、改后是页面用的字段名
    expect(first.before).toMatchObject({ name: '合成下架菜', priceCents: 5800, priceMode: 'single', active: true, version: 1 });
    expect(first.after).toMatchObject({ name: '合成下架菜', priceCents: 5800, active: false, version: 2 });

    // 再跑一次：没有要对齐的了（迁移只跑一次；这里直接核对条件，已停用的不会再记）
    expect(await migrate(sql)).toEqual([]);
    expect((await sql`SELECT 1 FROM price_catalog_changes`).length).toBe(3);
  });
});

// 迁移 1207–1208 升级（饮品/菜品的基础规格与容量 dish_spec，WD12）。拦两件事：
//   · 升级前的菜品/饮品行一行不改，基础规格容量默认空串，约束已校验（最多 24 字、前后不带空格）；
//   · 回滚（先 1208 再 1207）只去掉 dish_spec 列，再升级干净。

import { expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, runRollback, schemaBefore, upgradeSql } from './helpers';

const sql = upgradeSql();
const FILES = ['1207_dish_spec.sql', '1208_dish_spec_validate.sql'];

it('升级前的菜品与饮品不改，dish_spec 默认空且约束已校验；回滚再升级都干净', async () => {
  await schemaBefore(sql, FILES[0]!);
  const [item] = await sql<{ id: number }[]>`
    INSERT INTO service_items (name, category, price, dining_outlet, dining_group, dish_unit)
    VALUES ('老奶茶', '饮品', 1800, 'water', '手作饮料', '杯') RETURNING id`;
  const items = () => sql`SELECT * FROM service_items ORDER BY id`;
  const beforeItems = await items();

  expect(await migrate(sql)).toEqual(migrationsFrom(FILES[0]!));
  expect(await items()).toEqual(beforeItems.map((row) => ({ ...row, dishSpec: '' })));
  const [con] = await sql<{ convalidated: boolean }[]>`
    SELECT convalidated FROM pg_constraint WHERE conrelid = 'service_items'::regclass AND conname = 'service_items_dish_spec_check'`;
  expect(con?.convalidated).toBe(true);

  await sql`UPDATE service_items SET dish_spec = '550ml' WHERE id = ${item!.id}`;
  await expect(sql`UPDATE service_items SET dish_spec = ${'a'.repeat(25)} WHERE id = ${item!.id}`).rejects.toMatchObject({
    constraint_name: 'service_items_dish_spec_check',
  });
  await expect(sql`UPDATE service_items SET dish_spec = ' 550ml' WHERE id = ${item!.id}`).rejects.toMatchObject({
    constraint_name: 'service_items_dish_spec_check',
  });

  for (const f of [...FILES].reverse()) await runRollback(sql, f.replace('.sql', ''));
  expect(await items()).toEqual(beforeItems);
  expect(await migrate(sql)).toEqual(FILES);
  expect(await items()).toEqual(beforeItems.map((row) => ({ ...row, dishSpec: '' })));
});

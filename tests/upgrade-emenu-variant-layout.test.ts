// 迁移 1079、1080（工作台版式入口统一 UL1–UL4，Issue #951）：
// emenu_pages_layout_check 读出当时的约束再 OR 上基于内置 11 种的衍生版式 var_<基础版式>_u<编号>。
// 升级、回滚都不动已有的 11 种与 grid_ 自定义版式：
//   · 补跑只放宽这一条约束并校验通过，11 种、grid_ 与 11 种衍生版式都能写进去，非法编号照样拦；
//   · 回滚脚本（先 1080、再 1079）在没有 var_ 页时收回原样并清理迁移记录，能再升级回来。
// 全部是合成数据。

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { EMENU_LAYOUTS, variantLayoutKey } from '../src/shared/emenu';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const FILES = ['1079_emenu_variant_layout.sql', '1080_emenu_variant_layout_validate.sql'];
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
const sql = upgradeSql();

const layoutCheck = async () =>
  (
    await sql<{ expression: string; validated: boolean }[]>`
      SELECT pg_get_expr(conbin, conrelid) AS expression, convalidated AS validated FROM pg_constraint
      WHERE conrelid = 'emenu_pages'::regclass AND conname = 'emenu_pages_layout_check'`
  )[0]!;

describe('迁移 1079、1080 · 电子菜单衍生版式约束放宽', () => {
  // 拦的缺陷：丢掉 706 的 grid_ 约束或 11 种基础约束；升级后 var_ 仍写不进；回滚失败或无法重升
  it('旧库后补：只追加 var_ 约束并校验，11 种、grid_ 与 var_ 全放行，非法值拦住；回滚后再升级成立', async () => {
    await schemaWhere(sql, (f) => !FILES.includes(f));
    const before = await layoutCheck();
    expect(before.expression).toContain('grid_');
    expect(before.expression).not.toContain('var_');

    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner1079', '店主', 'owner', 'x') RETURNING id`;
    const [menu] = await sql<{ id: number }[]>`INSERT INTO emenu_menus (name, periods, created_by, updated_by) VALUES ('升级测试菜单', ARRAY['lunch'], ${staff!.id}, ${staff!.id}) RETURNING id`;
    const [cat] = await sql<{ id: number }[]>`INSERT INTO emenu_categories (menu_id, name, created_by, updated_by) VALUES (${menu!.id}, '升级测试分类', ${staff!.id}, ${staff!.id}) RETURNING id`;
    const [page] = await sql<{ id: number }[]>`INSERT INTO emenu_pages (category_id, sort_no, layout) VALUES (${cat!.id}, 0, 'grid_four_one_row_abc') RETURNING id`;
    const setLayout = (layout: string) => sql`UPDATE emenu_pages SET layout = ${layout} WHERE id = ${page!.id}`;

    // 升级前 var_ 写不进
    await expect(setLayout('var_cover_u1234abcd')).rejects.toThrow(/emenu_pages_layout_check/);

    // 执行 1079 + 1080
    expect(await migrate(sql)).toEqual(FILES);
    const after = await layoutCheck();
    expect(after.validated).toBe(true);
    expect(after.expression).toContain('grid_');
    expect(after.expression).toContain('var_');

    // 11 种衍生版式、grid_ 与内置版式都能写进去，非法值拦住
    for (const b of EMENU_LAYOUTS) await setLayout(variantLayoutKey(b, 'u1234abcd'));
    await setLayout('grid_eight_two_side_xyz');
    await setLayout('duo_stagger');
    await expect(setLayout('var_nope_u1234abcd')).rejects.toThrow(/emenu_pages_layout_check/);
    await expect(setLayout('var_cover_bad')).rejects.toThrow(/emenu_pages_layout_check/);

    // 回滚：当前无 var_ 页，能收回原样并清掉迁移记录
    for (const m of ['1080_emenu_variant_layout_validate', '1079_emenu_variant_layout']) await sql.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
    await expect(setLayout('var_cover_u1234abcd')).rejects.toThrow(/emenu_pages_layout_check/);
    await setLayout('grid_four_one_row_abc');
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql(FILES)}`).toEqual([]);

    // 再次升级回来照常生效
    expect(await migrate(sql)).toEqual(FILES);
    expect((await layoutCheck()).validated).toBe(true);
    await setLayout('var_duo_stagger_u5678efgh');
  });
});

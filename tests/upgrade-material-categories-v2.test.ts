// 迁移 1144（店主 2026-12-26，docs/DEPT_ASSETS.md 第 2.1 节）：分类换成 12 个大类、122 个小类的升级与回滚。
// 拦的是：归好的物料悄悄归到意思不同的小类；门店自己加的大类被改掉；回滚找不回原来的分类和归类。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaBefore, TEST_DB } from './helpers';

const FILE = '1144_material_categories_v2.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const cat = async (code: string) =>
  (
    await sql<
      { majorName: string; name: string; manageMode: string; definition: string; active: boolean }[]
    >`SELECT major_name, name, manage_mode, definition, active FROM material_categories WHERE code = ${code}`
  )[0];
const mat = async (code: string) =>
  (
    await sql<{ category: string; cat: string | null; manageMode: string | null }[]>`
    SELECT m.category, c.code AS cat, m.manage_mode FROM materials m LEFT JOIN material_categories c ON c.id = m.category_id WHERE m.code = ${code}`
  )[0];
const logs = () => sql<{ detail: { materials: number; released: { code: string }[] } }[]>`SELECT detail FROM audit_logs WHERE action = 'material_category_saved' AND detail->>'op' = 'migrate'`;

test('迁移 1144 · 分类换成 122 个小类', async ({ step }) => {
  await step('旧库：46 个小类里改过一个，自己加过 01 下面一个和 13 大类一个，归过四样', async () => {
    await schemaBefore(sql, FILE);
    await sql`UPDATE material_categories SET definition = '门店写的', version = 2 WHERE code = '0202'`;
    await sql`INSERT INTO material_categories (code, major_name, name, manage_mode) VALUES ('0118', '食材类', '自己加的', 'consume'), ('1301', '门店自定', '留着的', 'durable')`;
    await sql`INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli, manage_mode, category_id)
      SELECT x.code, x.code, c.major_name || '/' || c.name, '个', '个', 1000, x.mode, c.id
      FROM (VALUES ('A', '0202', 'durable'), ('B', '0118', NULL), ('C', '1301', NULL)) AS x (code, cat, mode) JOIN material_categories c ON c.code = x.cat`;
    await sql`INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli) VALUES ('D', 'D', '物料类/办公用品', '个', '个', 1000)`;
  });
  await step('升级：122 个小类齐，旧意思的退回没归类、文字与单独改的管法留着，13 起的不动', async () => {
    expect(await migrate(sql)).toContain(FILE);
    const [n] = await sql<{ n: number; majors: number }[]>`SELECT count(*)::int AS n, count(DISTINCT left(code, 2))::int AS majors FROM material_categories WHERE active AND left(code, 2) <= '12'`;
    expect(n).toEqual({ n: 122, majors: 12 });
    expect(await cat('0202')).toEqual({ majorName: '酒水饮料', name: '茶叶及茶包', manageMode: 'consume', definition: '', active: true });
    expect(await cat('0118')).toMatchObject({ majorName: '餐饮食材', name: '自己加的', active: false });
    expect(await cat('1301')).toMatchObject({ majorName: '门店自定', active: true });
    expect(await mat('A')).toEqual({ category: '日常消耗品/一次性用品', cat: null, manageMode: 'durable' });
    expect(await mat('B')).toMatchObject({ category: '食材类/自己加的', cat: null });
    expect(await mat('C')).toMatchObject({ category: '门店自定/留着的', cat: '1301' });
    expect((await logs()).map((l) => [l.detail.materials, l.detail.released.map((x) => x.code)])).toEqual([[2, ['0118', '0202']]]);
    const [long] = await sql<{ n: number }[]>`SELECT max(char_length(major_name || '/' || name))::int AS n FROM material_categories`;
    expect(long!.n).toBeLessThanOrEqual(16);
  });
  await step('回滚：46 个小类、改过的释义、自己加的和原来的归类都回来；再升一次也成', async () => {
    await sql`UPDATE materials SET category_id = (SELECT id FROM material_categories WHERE code = '1101'), category = '办公营销物资/办公文具', code = '11010001', former_codes = '{D}' WHERE code = 'D'`;
    await sql.unsafe(await readFile(new URL(`../docs/rollback/${FILE.replace('.sql', '.down.sql')}`, import.meta.url), 'utf8'));
    const [n] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM material_categories`;
    expect(n!.n).toBe(48);
    expect(await cat('0202')).toMatchObject({ majorName: '日常消耗品', name: '一次性用品', definition: '门店写的' });
    expect(await mat('A')).toEqual({ category: '日常消耗品/一次性用品', cat: '0202', manageMode: 'durable' });
    expect(await mat('B')).toMatchObject({ cat: '0118' });
    expect(await mat('C')).toMatchObject({ cat: '1301' });
    expect(await mat('11010001')).toMatchObject({ cat: null });
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await cat('0202')).toMatchObject({ name: '茶叶及茶包' });
  });
});

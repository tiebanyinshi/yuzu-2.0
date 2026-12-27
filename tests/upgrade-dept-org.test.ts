// 迁移 1145、1146（docs/DEPT_ORG.md 第 4 节）：部门档案跟着组织架构的升级与回滚。
// 拦的是：同名的部门另建了一个、原来的小仓和单据断了；还有货的旧部门被停用；人落在停用的部门里；回滚把部门和库存删掉；再升一次升不上去。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrateBefore, schemaBefore, TEST_DB } from './helpers';

const FILES = ['1145_dept_org_link.sql', '1146_dept_org_link_validate.sql'];
/** 升到 1159 之前就停：那一份把留下的旧部门接着收（水吧改成娱乐部），另有 tests/upgrade-old-departments-quota.test.ts */
const NEXT = '1159_old_departments_quota.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const rollback = async (file: string) => sql.unsafe(await readFile(new URL(`../docs/rollback/${file.replace('.sql', '.down.sql')}`, import.meta.url), 'utf8'));
const dept = async (name: string) =>
  (await sql<{ id: number; active: boolean; orgKey: string | null; headId: number | null }[]>`SELECT id, active, org_key, head_id FROM departments WHERE name = ${name}`)[0]!;
const staff = async (username: string, position: string | null, departmentId: number | null) =>
  (
    await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash, position, department_id) VALUES (${username}, ${username}, 'clerk', 'x', ${position}, ${departmentId}) RETURNING id`
  )[0]!.id;
const homes = async () =>
  Object.fromEntries(
    (await sql<{ username: string; name: string | null }[]>`SELECT s.username, d.name FROM staff s LEFT JOIN departments d ON d.id = s.department_id`).map((r) => [r.username, r.name]),
  );

test('迁移 1145、1146 · 部门档案跟着组织架构', async ({ step }) => {
  let front = 0;
  let stockBefore: unknown;
  await step('旧库：自带 6 个部门，有的有货、有的有人；另建过一个和组织架构同名的「前厅部」', async () => {
    await schemaBefore(sql, FILES[0]!);
    const old = Object.fromEntries((await sql<{ id: number; name: string }[]>`SELECT id, name FROM departments`).map((d) => [d.name, d.id])) as Record<string, number>;
    front = (await sql<{ id: number }[]>`INSERT INTO departments (name, sort_order, active) VALUES ('前厅部', 7, false) RETURNING id`)[0]!.id;
    const [m] = await sql<{ id: number }[]>`
      INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli) VALUES ('UD-1', '合成物料', '', '瓶', '瓶', 1000) RETURNING id`;
    await sql`INSERT INTO warehouse_stock (warehouse_id, material_id, stock_milli) SELECT id, ${m!.id}, 3000 FROM warehouses WHERE department_id = ${old['水吧']!}`;
    await staff('u_male', 'male.staff', old['浴区']!);
    await staff('u_bar', 'dining.staff', old['水吧']!);
    await staff('u_nopos', null, old['SPA']!);
    await staff('u_unset', 'front.staff', null);
    await staff('u_pres', 'president', null);
    const lead = await staff('u_lead', 'front.lead', null);
    await sql`UPDATE org_departments SET head_staff_id = ${lead} WHERE key = 'front'`;
    stockBefore = await sql`SELECT warehouse_id, material_id, stock_milli FROM warehouse_stock`;
    expect(await migrateBefore(sql, NEXT)).toEqual(expect.arrayContaining(FILES));
  });
  await step('每个部门一个小仓；同名的接着用原来那个，主管取组织架构里的', async () => {
    const [gap] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM org_departments o LEFT JOIN departments d ON d.org_key = o.key AND d.active AND d.name = o.name LEFT JOIN warehouses w ON w.department_id = d.id
      WHERE o.key <> 'company' AND w.id IS NULL`;
    expect(gap!.n).toBe(0);
    const f = await dept('前厅部');
    expect(f).toMatchObject({ id: front, active: true, orgKey: 'front' });
    expect(f.headId).not.toBeNull();
  });
  await step('旧部门：空着的停用、人换到自己岗位的部门；有货的、还有人没处换的留着；库存不动', async () => {
    const state = Object.fromEntries((await sql<{ name: string; active: boolean }[]>`SELECT name, active FROM departments WHERE org_key IS NULL`).map((d) => [d.name, d.active]));
    // 员工食堂是后面的迁移 1151 补的单独小仓；停用了又从来没用过的 4 个、改成康美部的 SPA 是 1152 收掉的
    expect(state).toEqual({ 水吧: true, 员工食堂: true });
    expect(await homes()).toMatchObject({ u_male: '男宾部', u_bar: '水吧', u_nopos: '康美部', u_unset: '前厅部', u_lead: '前厅部', u_pres: null });
    expect(await sql`SELECT warehouse_id, material_id, stock_milli FROM warehouse_stock`).toEqual(stockBefore);
    const open = await sql`SELECT conname FROM pg_constraint WHERE conrelid = 'departments'::regclass AND NOT convalidated`;
    expect(open).toEqual([]);
  });
  await step('回滚：部门、小仓、库存、员工的领料小仓都还在；再升一次还是对上同一批，不重复建', async () => {
    const before = await sql`SELECT id, name, active FROM departments ORDER BY id`;
    const people = await homes();
    for (const f of [...FILES].reverse()) await rollback(f);
    expect(await sql`SELECT id, name, active FROM departments ORDER BY id`).toEqual(before);
    expect(await homes()).toEqual(people);
    expect((await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'departments' AND column_name = 'org_key'`).length).toBe(0);
    // 回滚以后旧版本照样能建部门
    await sql`INSERT INTO org_departments (key, name, sort) VALUES ('xaaaaaaaaa', '回滚后新建的', 300)`;
    expect(await migrateBefore(sql, NEXT)).toEqual(FILES);
    expect((await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM departments`)[0]!.n).toBe(before.length + 1);
    expect(await dept('回滚后新建的')).toMatchObject({ active: true, orgKey: 'xaaaaaaaaa' });
    expect(await sql`SELECT warehouse_id, material_id, stock_milli FROM warehouse_stock`).toEqual(stockBefore);
  });
});

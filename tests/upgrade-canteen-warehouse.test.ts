// 迁移 1151（docs/DEPT_ORG.md 第 6 节）：员工食堂单独一个小仓的升级与回滚。
// 拦的是：已经有食堂部门的又建一个、库存和单据断成两处；食堂设置里的开饭时间被冲掉；原来指着别的部门，员工餐记到那边去。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaBefore, TEST_DB } from './helpers';

const FILE = '1151_canteen_warehouse.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const canteens = () =>
  sql<{ id: number; name: string; active: boolean; orgKey: string | null; houses: number }[]>`
    SELECT d.id, d.name, d.active, d.org_key, (SELECT count(*)::int FROM warehouses w WHERE w.department_id = d.id) AS houses
    FROM departments d WHERE d.name ~ '(食堂|饭堂)' ORDER BY d.id`;
const setting = async () => (await sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'canteen'`)[0]?.value;
const meals = [{ meal: 'lunch', enabled: true, start: '11:00', end: '13:00' }];

test('迁移 1151 · 员工食堂单独一个小仓', async ({ step }) => {
  await step('没有食堂部门的：补一个，小仓跟着有，不进组织架构；没设过食堂的也指好', async () => {
    await schemaBefore(sql, FILE);
    await sql`DELETE FROM settings WHERE key = 'canteen'`;
    await migrate(sql);
    const [d, ...more] = await canteens();
    expect(more).toEqual([]);
    expect(d).toMatchObject({ name: '员工食堂', active: true, orgKey: null, houses: 1 });
    expect(await setting()).toEqual({ departmentId: d!.id });
  });

  await step('回滚：小仓和设置留着；再升一次不会多建', async () => {
    const before = await canteens();
    await sql.unsafe(await readFile(new URL('../docs/rollback/1151_canteen_warehouse.down.sql', import.meta.url), 'utf8'));
    expect(await canteens()).toEqual(before);
    await migrate(sql);
    expect(await canteens()).toEqual(before);
  });

  await step('已经有「员工饭堂」、停用着、设置指着别的部门：接着用它，开饭时间不动', async () => {
    await schemaBefore(sql, FILE);
    const [old] = await sql<{ id: number }[]>`INSERT INTO departments (name, active) VALUES ('员工饭堂', false) RETURNING id`;
    const [kitchen] = await sql<{ id: number }[]>`SELECT id FROM departments WHERE name = '出品部'`;
    const was = { departmentId: kitchen!.id, meals, portalUrl: 'https://canteen.example.com' };
    await sql`INSERT INTO settings (key, value) VALUES ('canteen', ${sql.json(was)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await migrate(sql);
    expect(await canteens()).toMatchObject([{ id: old!.id, name: '员工饭堂', active: true, houses: 1 }]);
    expect(await setting()).toEqual({ ...was, departmentId: old!.id });
  });

  await step('有两个名字带食堂的：用设置里指着的那个', async () => {
    await schemaBefore(sql, FILE);
    await sql`INSERT INTO departments (name) VALUES ('员工食堂')`;
    const [second] = await sql<{ id: number }[]>`INSERT INTO departments (name) VALUES ('二楼食堂') RETURNING id`;
    await sql`INSERT INTO settings (key, value) VALUES ('canteen', ${sql.json({ departmentId: second!.id, meals })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await migrate(sql);
    expect(await canteens()).toHaveLength(2);
    expect(await setting()).toEqual({ departmentId: second!.id, meals });
  });
});

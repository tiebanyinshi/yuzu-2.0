// 迁移 1152（docs/DEPT_ORG.md 第 7 节）：旧小仓收掉的升级与回滚。
// 拦的是：把有单据、有扣料记录的旧部门删掉；SPA 改成康美部时库存、单据、人断开；康美部自己已经用过时两边的账混到一起；仓库守卫放开以后总仓也删得掉。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrateBefore, schemaBefore, TEST_DB } from './helpers';

const FILE = '1152_old_departments.sql';
/** 升到 1159 之前就停：那一份把 1152 留下的旧部门接着收，另有 tests/upgrade-old-departments-quota.test.ts */
const NEXT = '1159_old_departments_quota.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const names = async () => (await sql<{ name: string }[]>`SELECT name FROM departments WHERE org_key IS NULL ORDER BY id`).map((d) => d.name);
const dept = async (name: string) =>
  (
    await sql<{ id: number; wh: number; orgKey: string | null; active: boolean }[]>`
    SELECT d.id, w.id AS wh, d.org_key, d.active FROM departments d JOIN warehouses w ON w.department_id = d.id WHERE d.name = ${name}`
  )[0]!;
let seq = 0;
const staff = async (departmentId: number) =>
  (await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash, department_id) VALUES (${`od_${++seq}`}, '合成', 'clerk', 'x', ${departmentId}) RETURNING id`)[0]!.id;
/** 这个部门有货、有一张领料单、有一个人 */
async function use(name: string) {
  const d = await dept(name);
  const who = await staff(d.id);
  const [m] = await sql<{ id: number }[]>`
    INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli) VALUES (${`OD-${++seq}`}, '合成物料', '', '瓶', '瓶', 1000) RETURNING id`;
  await sql`INSERT INTO warehouse_stock (warehouse_id, material_id, stock_milli) VALUES (${d.wh}, ${m!.id}, 3000)`;
  await sql`INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, department_id, created_by) VALUES (${`OD-LL-${seq}`}, 'issue', 'draft', '2026-12-01', ${d.wh}, ${d.id}, ${who})`;
  return { ...d, who };
}
const facts = async () => ({
  stock: await sql`SELECT warehouse_id, material_id, stock_milli FROM warehouse_stock ORDER BY 1, 2`,
  docs: await sql`SELECT id, doc_no, warehouse_id, department_id FROM inv_docs ORDER BY id`,
});
const homeOf = async (id: number) => (await sql<{ name: string }[]>`SELECT d.name FROM staff s JOIN departments d ON d.id = s.department_id WHERE s.id = ${id}`)[0]!.name;

test('迁移 1152 · 旧小仓收掉', async ({ step }) => {
  await step('都没用过：6 个旧部门连小仓一起删，只剩员工食堂不在组织架构里', async () => {
    await schemaBefore(sql, FILE);
    const spa = await dept('SPA');
    await sql`INSERT INTO stock_count_reminders (warehouse_id, kind, period) VALUES (${spa.wh}, 'stock', '2026-12-01')`;
    await migrateBefore(sql, NEXT);
    expect(await names()).toEqual(['员工食堂']);
    expect((await sql`SELECT 1 FROM warehouses w LEFT JOIN departments d ON d.id = w.department_id WHERE w.kind = 'department' AND d.id IS NULL`).length).toBe(0);
  });

  await step('SPA 用过：整个改成康美部，库存、单据不动，两边的人都在；别的用过的留着', async () => {
    await schemaBefore(sql, FILE);
    await sql`UPDATE departments SET active = false WHERE name = 'SPA'`;
    const spa = await use('SPA');
    const bar = await use('水吧');
    const fresh = await dept('康美部');
    const kang = await staff(fresh.id);
    const [usage] = [await dept('浴区')];
    await sql`INSERT INTO stock_usage_batches (kind, warehouse_id, doc_date) VALUES ('sale', ${usage!.wh}, '2026-12-01')`;
    // 扣料规则里设成出品扣料的仓：只在设置里记着编号
    const pantry = await dept('餐饮');
    await sql`INSERT INTO settings (key, value) VALUES ('stock_usage_rules', ${sql.json({ enabled: true, saleWarehouseId: 1, recipeWarehouseId: pantry.wh })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const before = await facts();
    await migrateBefore(sql, NEXT);
    expect(await dept('康美部')).toMatchObject({ id: spa.id, wh: spa.wh, orgKey: 'kangmei', active: true });
    expect((await sql`SELECT 1 FROM departments WHERE id = ${fresh.id}`).length).toBe(0);
    expect(await facts()).toEqual(before);
    expect([await homeOf(spa.who), await homeOf(kang), await homeOf(bar.who)]).toEqual(['康美部', '康美部', '水吧']);
    // 扣料记录、扣料规则没有外键，靠仓库守卫拦住
    expect(await names()).toEqual(['浴区', '水吧', '餐饮', '员工食堂']);
  });

  await step('康美部自己也用过：两边都不动，留给店主处理', async () => {
    await schemaBefore(sql, FILE);
    const [spa, kang] = [await use('SPA'), await use('康美部')];
    const before = await facts();
    await migrateBefore(sql, NEXT);
    expect([await dept('SPA'), await dept('康美部')]).toMatchObject([
      { id: spa.id, orgKey: null },
      { id: kang.id, orgKey: 'kangmei' },
    ]);
    expect(await facts()).toEqual(before);
    expect([await homeOf(spa.who), await homeOf(kang.who)]).toEqual(['SPA', '康美部']);
  });

  await step('总仓、在用的小仓照旧删不掉、归属改不了；回滚以后部门小仓也删不掉，再升一次照样', async () => {
    const gone = () => sql`DELETE FROM warehouses WHERE department_id = (SELECT id FROM departments WHERE name = '员工食堂')`;
    await expect(sql`DELETE FROM warehouses WHERE id = 1`).rejects.toThrow('仓库不能删除或改归属');
    // 单独删小仓会留下没有小仓的部门；刚删过别的部门的同一个事务里也不行
    await expect(sql`DELETE FROM warehouses WHERE department_id = (SELECT id FROM departments WHERE name = '男宾部')`).rejects.toThrow('仓库不能删除或改归属');
    await expect(
      sql.begin(async (tx) => {
        const [made] = await tx<{ id: number }[]>`INSERT INTO departments (name) VALUES ('临时的') RETURNING id`;
        expect(await tx`SELECT yuzu_drop_department(${made!.id}) AS ok`).toEqual([{ ok: true }]);
        await tx`DELETE FROM warehouses WHERE department_id = (SELECT id FROM departments WHERE name = '男宾部')`;
      }),
    ).rejects.toThrow('仓库不能删除或改归属');
    await expect(sql`UPDATE warehouses SET department_id = 1 WHERE id = (SELECT max(id) FROM warehouses)`).rejects.toThrow('仓库不能删除或改归属');
    const before = [await names(), await facts()];
    await sql.unsafe(await readFile(new URL('../docs/rollback/1152_old_departments.down.sql', import.meta.url), 'utf8'));
    await expect(gone()).rejects.toThrow('仓库不能删除或改归属');
    await migrateBefore(sql, NEXT);
    expect([await names(), await facts()]).toEqual(before);
  });
});

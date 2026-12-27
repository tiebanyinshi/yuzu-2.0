// 迁移 1159（docs/DEPT_ORG.md 第 7 节）：旧部门归并修好、旧部门收掉的升级与回滚。
// 拦的是：系统每周自动发的备用金额度公示让没用过的部门算「用过」，旧部门归不过去、删不掉；放开以后真用过备用金的部门、单独一份公示也删得掉；
// 浴区还有货、有没办完的事、手上有公司款的人还挂着就被停用。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaBefore, TEST_DB } from './helpers';

const FILE = '1159_old_departments_quota.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

interface Dept {
  id: number;
  wh: number;
  orgKey: string | null;
  active: boolean;
}
const dept = async (name: string) => (await sql<Dept[]>`SELECT d.id, w.id AS wh, d.org_key, d.active FROM departments d JOIN warehouses w ON w.department_id = d.id WHERE d.name = ${name}`)[0]!;
const old = async () => (await sql<{ name: string; active: boolean }[]>`SELECT name, active FROM departments WHERE org_key IS NULL ORDER BY id`).map((d) => `${d.name}${d.active ? '' : '（停用）'}`);
/** 旧版本升上来的样子：自带的旧部门还在，每个在用的部门都发过一次额度公示 */
async function before(...names: string[]) {
  await schemaBefore(sql, FILE);
  for (const name of names) await sql`INSERT INTO departments (name) VALUES (${name})`;
  await sql`INSERT INTO gf_quota_weeks (department_id, week_start, captured_on, snapshot) SELECT id, '2026-12-21', '2026-12-21', '{}' FROM departments WHERE active`;
}
let seq = 0;
const staff = async (departmentId: number, position: string | null = null) =>
  (
    await sql<{ id: number }[]>`
    INSERT INTO staff (username, display_name, role, password_hash, department_id, position) VALUES (${`oq_${++seq}`}, '合成', 'clerk', 'x', ${departmentId}, ${position}) RETURNING id`
  )[0]!.id;
/** 办完了的领料单；stock 是小仓里还剩多少 */
async function use(name: string, stock = 0) {
  const d = await dept(name);
  const who = await staff(d.id, 'male.staff');
  await sql`INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, department_id, created_by) VALUES (${`OQ-LL-${++seq}`}, 'issue', 'voided', '2026-12-01', ${d.id}, ${who})`;
  if (stock > 0) {
    const [m] = await sql<{ id: number }[]>`
      INSERT INTO materials (code, name, category, inventory_unit, purchase_unit, purchase_factor_milli) VALUES (${`OQ-${seq}`}, '合成物料', '', '瓶', '瓶', 1000) RETURNING id`;
    await sql`INSERT INTO warehouse_stock (warehouse_id, material_id, stock_milli) VALUES (${d.wh}, ${m!.id}, ${stock})`;
  }
  return { ...d, who };
}
const homeOf = async (id: number) => (await sql<{ name: string }[]>`SELECT d.name FROM staff s JOIN departments d ON d.id = s.department_id WHERE s.id = ${id}`)[0]!.name;
const docs = async () => sql`SELECT id, doc_no, warehouse_id, department_id, status FROM inv_docs ORDER BY id`;
const weeks = async (id: number) => (await sql`SELECT 1 FROM gf_quota_weeks WHERE department_id = ${id}`).length;

test('迁移 1159 · 旧部门归并', async ({ step }) => {
  await step('没用过、只发过额度公示：六个旧部门都删掉，用着浴区的人换到自己岗位的部门；别的部门的公示一份不少', async () => {
    await before('浴区', '保洁', 'SPA', '水吧', '前台', '餐饮');
    const bath = await dept('浴区');
    // 旧版本里就是这样删不掉的
    expect(await sql`SELECT yuzu_drop_department(${bath.id}) AS ok`).toEqual([{ ok: false }]);
    const [man, woman] = [await staff(bath.id, 'male.staff'), await staff(bath.id, 'female.staff')];
    await migrate(sql);
    expect(await old()).toEqual(['员工食堂']);
    expect([await homeOf(man), await homeOf(woman)]).toEqual(['男宾部', '女宾部']);
    expect(await sql`SELECT d.name FROM departments d WHERE d.active AND NOT EXISTS (SELECT 1 FROM gf_quota_weeks w WHERE w.department_id = d.id)`).toEqual([]);
  });

  await step('用过的：前台整个改成前厅部，餐饮改成餐饮部，水吧改成娱乐部，SPA 改成康美部；浴区空着就停用，人换走、单据照旧；保洁没定归哪，留着', async () => {
    await before('浴区', '保洁', 'SPA', '水吧', '前台', '餐饮');
    const [bath, clean, spa] = [await use('浴区'), await use('保洁'), await use('SPA')];
    const [bar, desk, dining] = [await use('水吧', 2000), await use('前台', 3000), await use('餐饮')];
    const fresh = await dept('前厅部');
    const kept = await docs();
    await migrate(sql);
    expect(await dept('前厅部')).toMatchObject({ id: desk.id, wh: desk.wh, orgKey: 'front', active: true });
    expect(await dept('康美部')).toMatchObject({ id: spa.id, orgKey: 'kangmei', active: true });
    expect(await dept('娱乐部')).toMatchObject({ id: bar.id, wh: bar.wh, orgKey: 'ent', active: true });
    expect(await dept('餐饮部')).toMatchObject({ id: dining.id, orgKey: 'dining', active: true });
    expect((await sql`SELECT 1 FROM departments WHERE id = ${fresh.id}`).length).toBe(0);
    expect(await old()).toEqual(['员工食堂', '浴区（停用）', '保洁']);
    expect([await homeOf(bath.who), await homeOf(desk.who), await homeOf(bar.who), await homeOf(clean.who)]).toEqual(['男宾部', '前厅部', '娱乐部', '保洁']);
    expect(await docs()).toEqual(kept);
    expect([await weeks(bath.id), await weeks(desk.id)]).toEqual([1, 1]);
  });

  await step('浴区还有货的留着；两边都用过的合不到一起：前台空着就停用，水吧还有货就留着', async () => {
    await before('浴区', '水吧', '前台');
    await use('娱乐部');
    await use('水吧', 1000);
    const [bath, desk, front] = [await use('浴区', 3000), await use('前台'), await use('前厅部', 2000)];
    await migrate(sql);
    expect(await old()).toEqual(['员工食堂', '浴区', '水吧', '前台（停用）']);
    expect(await dept('前厅部')).toMatchObject({ id: front.id, active: true });
    expect([await homeOf(bath.who), await homeOf(desk.who)]).toEqual(['浴区', '男宾部']);
  });

  await step('浴区的小仓设成了扣料的仓：留着，扣料不会落到停用的部门', async () => {
    await before('浴区');
    const { wh } = await use('浴区');
    await sql`INSERT INTO settings (key, value) VALUES ('stock_usage_rules', ${sql.json({ enabled: true, saleWarehouseId: wh, recipeWarehouseId: 1 })})
              ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
    await migrate(sql);
    expect(await old()).toEqual(['员工食堂', '浴区']);
  });

  await step('用着浴区的人保管着备用金：不替他换部门，浴区留着，先结清再收', async () => {
    await before('浴区');
    const who = await staff((await dept('浴区')).id, 'male.staff');
    await sql`INSERT INTO petty_accounts (department_id, custodian_id, limit_cents, note, updated_by) VALUES (${(await dept('男宾部')).id}, ${who}, 10000, '', ${who})`;
    await migrate(sql);
    expect(await old()).toEqual(['员工食堂', '浴区']);
    expect(await homeOf(who)).toBe('浴区');
  });

  await step('额度公示照旧不能改、不能单独删；真用过备用金的部门删不掉，公示也还在；回滚以后和原来一样，再升一次照样', async () => {
    const male = await dept('男宾部');
    await expect(sql`DELETE FROM gf_quota_weeks WHERE department_id = ${male.id}`).rejects.toThrow('只追加');
    await expect(sql`UPDATE gf_quota_weeks SET snapshot = '{"a":1}' WHERE department_id = ${male.id}`).rejects.toThrow('只追加');
    expect(await sql`SELECT yuzu_drop_department(${male.id}) AS ok`).toEqual([{ ok: false }]);
    expect(await weeks(male.id)).toBe(1);
    // 刚删过别的部门的同一个事务里也不行
    await expect(
      sql.begin(async (tx) => {
        const [made] = await tx<{ id: number }[]>`INSERT INTO departments (name) VALUES ('临时的') RETURNING id`;
        expect(await tx`SELECT yuzu_drop_department(${made!.id}) AS ok`).toEqual([{ ok: true }]);
        await tx`DELETE FROM gf_quota_weeks WHERE department_id = ${male.id}`;
      }),
    ).rejects.toThrow('只追加');
    const now = [await old(), await docs()];
    await sql.unsafe(await readFile(new URL('../docs/rollback/1159_old_departments_quota.down.sql', import.meta.url), 'utf8'));
    await expect(sql`DELETE FROM gf_quota_weeks WHERE department_id = ${male.id}`).rejects.toThrow('只追加');
    expect(await sql`SELECT yuzu_drop_department(${(await dept('工程部')).id}) AS ok`).toEqual([{ ok: false }]);
    await migrate(sql);
    expect([await old(), await docs()]).toEqual(now);
  });
});

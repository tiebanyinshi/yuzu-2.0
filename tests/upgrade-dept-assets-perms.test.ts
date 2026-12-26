// 迁移 1099、1100（店主 2026-12-25 DA3，docs/DEPT_ASSETS.md 第 3.1 节）升级与回滚：「维护档案」拆出物品分类、部门档案两项。
// 拦的是：原来能维护档案的岗位、旧角色、个人少了能做的事；原来特意去掉的多了出来；重复加；回滚撤掉门店自己加的。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FIRST = '1099_dept_assets_category_perms.sql';
const MINE = [FIRST, '1100_dept_assets_category_perms_validate.sql'];
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));

const perms = async (key: string) =>
  (
    await sql<
      { permission: string }[]
    >`SELECT permission FROM position_suggestions WHERE position_key = ${key} AND permission IN ('inventory.master', 'inventory.category', 'inventory.department') ORDER BY permission`
  ).map((r) => r.permission);
const setting = async (key: string) => (await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${key}`)[0]!.value;
const adjust = async (u: string) => (await sql<{ a: unknown }[]>`SELECT permission_adjust AS a FROM staff WHERE username = ${u}`)[0]!.a;
const check = async (t: string) =>
  (await sql<{ e: string }[]>`SELECT pg_get_expr(conbin, conrelid) AS e FROM pg_constraint WHERE conrelid = ${t}::regclass AND conname = ${`${t}_op_type_check`}`)[0]!.e;

test('迁移 1099–1100 · 权限拆分', async ({ step }) => {
  let ops = '';
  const positions = { 'eng.lead': { add: ['inventory.master'], remove: ['guide.view'] }, 'hr.lead': { add: ['guide.view'], remove: ['inventory.master'] } };
  await step('旧库：工程部负责人的建议权限里加过维护档案，另有按岗位、按旧角色、按个人的调整', async () => {
    await schemaBefore(sql, FIRST);
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('eng.lead', 'inventory.master'), ('outreach.lead', 'inventory.master')`;
    await sql`INSERT INTO settings (key, value) VALUES ('position_permissions', ${sql.json(positions)}), ('role_permissions', ${sql.json({ clerk: { add: ['inventory.master'], remove: [] } })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO staff (username, display_name, role, password_hash, permission_adjust) VALUES
      ('u_add', '加过', 'backoffice', 'x', ${sql.json({ add: ['inventory.master', 'guide.view'], remove: [] })}),
      ('u_del', '去掉过', 'backoffice', 'x', ${sql.json({ add: [], remove: ['inventory.master'] })}),
      ('u_none', '没关系', 'backoffice', 'x', ${sql.json({ add: ['guide.view'], remove: [] })})`;
    ops = await check('op_fences');
  });
  await step('升级：原来有的都补上两项，去掉过的一并去掉；外联部、财务部负责人照方案；没关系的不动', async () => {
    expect((await migrate(sql)).slice(0, 2)).toEqual(migrationsFrom(FIRST).slice(0, 2));
    const all = ['inventory.category', 'inventory.department', 'inventory.master'];
    expect(await perms('eng.lead')).toEqual(all);
    expect(await perms('outreach.lead')).toEqual(all);
    expect(await perms('outreach.staff')).toEqual(['inventory.master']);
    expect(await perms('finance.lead')).toEqual(['inventory.category']);
    for (const k of ['finance.keeper', 'finance.staff', 'gmo', 'male.lead']) expect(await perms(k), k).toEqual([]);
    expect(await setting('position_permissions')).toEqual({
      'eng.lead': { add: ['inventory.master', 'inventory.category', 'inventory.department'], remove: ['guide.view'] },
      'hr.lead': { add: ['guide.view'], remove: ['inventory.master', 'inventory.category', 'inventory.department'] },
    });
    expect(await setting('role_permissions')).toEqual({ clerk: { add: ['inventory.master', 'inventory.category', 'inventory.department'], remove: [] } });
    expect(await adjust('u_add')).toEqual({ add: ['inventory.master', 'guide.view', 'inventory.category', 'inventory.department'], remove: [] });
    expect(await adjust('u_del')).toEqual({ add: [], remove: ['inventory.master', 'inventory.category', 'inventory.department'] });
    expect(await adjust('u_none')).toEqual({ add: ['guide.view'], remove: [] });
    const logs = await sql<{ positionKey: string; detail: { added: string[] } }[]>`SELECT position_key, detail FROM position_config_log WHERE detail->>'note' LIKE '%迁移 1099%' ORDER BY position_key`;
    expect(logs.map((l) => [l.positionKey, l.detail.added])).toEqual([
      ['eng.lead', ['inventory.category', 'inventory.department']],
      ['finance.lead', ['inventory.category']],
      ['outreach.lead', ['inventory.category', 'inventory.department']],
      ['outreach.staff', ['inventory.master']],
    ]);
  });
  await step('回滚：门店自己加的维护档案留着，1099 加的撤掉，约束收回原样；再升级照样', async () => {
    for (const f of [...migrationsFrom(FIRST)].reverse()) await sql.unsafe(await readFile(new URL(`../docs/rollback/${f.replace(/\.sql$/, '.down.sql')}`, import.meta.url), 'utf8'));
    expect(await perms('eng.lead')).toEqual(['inventory.master']);
    expect(await perms('outreach.lead')).toEqual(['inventory.master']);
    expect(await perms('outreach.staff')).toEqual([]);
    expect(await perms('finance.lead')).toEqual([]);
    expect(await setting('position_permissions')).toEqual(positions);
    expect(await adjust('u_del')).toEqual({ add: [], remove: ['inventory.master'] });
    expect(await check('op_fences')).toBe(ops);
    expect((await migrate(sql)).slice(0, 2)).toEqual(MINE);
    expect(await perms('outreach.staff')).toEqual(['inventory.master']);
  });
});

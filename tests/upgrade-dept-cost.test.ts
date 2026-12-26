// 迁移 1101、1102（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节）升级与回滚：老数据的分摊月数空着、岗位照方案改、回滚只撤自己改的。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FIRST = '1101_dept_cost.sql';
let sql: Sql;
beforeAll(() => {
  sql = createSql(TEST_DB, { max: 1 });
});
afterAll(async () => sql.end({ timeout: 5 }));
const has = async (key: string, p: string) => (await sql`SELECT 1 FROM position_suggestions WHERE position_key = ${key} AND permission = ${p}`).length > 0;

test('迁移 1101–1102 · 每月使用成本', async ({ step }) => {
  await step('升级：老的虚拟资产、资产卡片照旧，新列空着；总经办已经加过的不重复记', async () => {
    await schemaBefore(sql, FIRST);
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('gmo', 'deptCost.read')`;
    const [s] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_old', '老员工', 'owner', 'x') RETURNING id`;
    await sql`INSERT INTO asset_cards (asset_no, name, category, original_cents, acquired_on, client_key, request_hash, created_by) VALUES ('ZC-OLD', '合成旧卡', 'fixed', 100, '2026-01-01', gen_random_uuid(), 'x', ${s!.id})`;
    expect((await migrate(sql)).slice(0, 2)).toEqual(migrationsFrom(FIRST).slice(0, 2));
    expect((await sql<{ m: number | null }[]>`SELECT useful_months AS m FROM asset_cards WHERE asset_no = 'ZC-OLD'`)[0]!.m).toBeNull();
    await expect(sql`UPDATE asset_cards SET useful_months = 0 WHERE asset_no = 'ZC-OLD'`).rejects.toThrow(/useful_months/);
    expect(await has('finance.lead', 'deptCost.read')).toBe(true);
    expect(await has('outreach.lead', 'inventory.cost')).toBe(false);
    expect(await has('outreach.lead', 'purchase.manage')).toBe(true);
    const logs = await sql<{ positionKey: string }[]>`SELECT position_key FROM position_config_log WHERE detail->>'note' LIKE '%迁移 1101%' ORDER BY position_key`;
    expect(logs.map((l) => l.positionKey)).toEqual(['finance.lead', 'outreach.lead']);
  });
  await step('回滚：只撤 1101 改的，门店给总经办加的留着；再升级照样', async () => {
    for (const f of [...migrationsFrom(FIRST)].reverse()) await sql.unsafe(await readFile(new URL(`../docs/rollback/${f.replace(/\.sql$/, '.down.sql')}`, import.meta.url), 'utf8'));
    expect(await has('finance.lead', 'deptCost.read')).toBe(false);
    expect(await has('gmo', 'deptCost.read')).toBe(true);
    expect(await has('outreach.lead', 'inventory.cost')).toBe(true);
    expect(await sql`SELECT 1 FROM asset_cards WHERE asset_no = 'ZC-OLD'`).toHaveLength(1);
    expect((await migrate(sql))[0]).toBe(FIRST);
    expect(await has('outreach.lead', 'inventory.cost')).toBe(false);
  });
});

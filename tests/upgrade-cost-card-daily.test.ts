// 迁移 885（成本卡「每日用品」板块给各个部门，店主 2026-12-10，docs/PENDING_DECISIONS.md CC17）升级与回滚：
//   · 除外联部以外 12 个部门的负责人与员工岗位，建议权限加「成本卡：每日用品」；已经在后台加过的不重复加、不重复记日志；
//   · 外联部（只有填单换价，店主 2026-12-09）、客服部（912 建，只做差评评查）、保安部、技术支持部、自建部门不加；后台「岗位权限」里去掉了每日用品的照旧去掉（调整不动）；
//   · 回滚脚本只去掉 885 加的那几个岗位的，885 之前就有的留着；配置日志只追加。
// 拦的是：升级后外联部、保安部或自建部门多了成本卡权限、后台去掉了的又回来；回滚把门店自己加的也去掉。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { COSTCARD_DAILY_DEPARTMENTS } from '../src/shared/positions';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '885_cost_card_daily_board.sql';
const ROLLBACK = new URL('../docs/rollback/885_cost_card_daily_board.down.sql', import.meta.url);
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const daily = async () => (await sql<{ positionKey: string }[]>`SELECT position_key FROM position_suggestions WHERE permission = 'costcard.daily' ORDER BY position_key`).map((r) => r.positionKey);
const logSince = async (n: number) => sql<{ positionKey: string; detail: { added: string[]; removed: string[] } }[]>`SELECT position_key, detail FROM position_config_log ORDER BY id OFFSET ${n}`;

describe('迁移 885 · 每日用品板块给各个部门', () => {
  it('12 个部门的负责人与员工加上，已有的不重复；外联、保安、技术支持、自建部门不加；回滚只撤 885 加的', async () => {
    await schemaBefore(sql, FILE);
    // 门店在后台已经给人力行政部负责人加过每日用品；有一个自建部门；前厅部员工在后台「岗位权限」里去掉了每日用品
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('hr.lead', 'costcard.daily')`;
    await sql`INSERT INTO org_departments (key, name, sort) VALUES ('xlaundry', '洗衣房', 99)`;
    await sql`
      INSERT INTO position_catalog (key, department, title, level, sort, all_permissions)
      VALUES ('xlaundry.lead', 'xlaundry', '洗衣房负责人', 'senior', 1, false), ('xlaundry.staff', 'xlaundry', '洗衣房员工', 'admin', 2, false)`;
    const adjust = { 'front.staff': { add: [], remove: ['costcard.daily'] } };
    await sql`INSERT INTO settings (key, value) VALUES ('position_permissions', ${sql.json(adjust)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    expect(await daily()).toEqual(['gmo', 'hr.lead']);
    const [log0] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_config_log`;

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const all = COSTCARD_DAILY_DEPARTMENTS.flatMap((d) => [`${d}.lead`, `${d}.staff`]);
    expect(all).toHaveLength(24);
    expect(await daily()).toEqual(['gmo', ...all].sort());
    for (const k of ['outreach.lead', 'outreach.staff', 'cs.lead', 'cs.staff', 'security.lead', 'security.staff', 'tech.lead', 'tech.staff', 'xlaundry.lead', 'xlaundry.staff'])
      expect(await daily()).not.toContain(k);
    // 配置日志：加了的 23 个岗位各一条（人力行政部负责人原来就有，不记）
    const log = await logSince(log0!.n);
    expect(log.map((l) => l.positionKey)).toEqual(all.filter((k) => k !== 'hr.lead').sort());
    for (const l of log) expect(l.detail).toMatchObject({ added: ['costcard.daily'], removed: [] });
    // 后台的调整不动
    const [s] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'position_permissions'`;
    expect(s!.value).toEqual(adjust);

    // 回滚：只去掉 885 加的，人力行政部负责人与总经办的留着；每个去掉的岗位记一条
    const [log1] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_config_log`;
    await sql.unsafe(await readFile(ROLLBACK, 'utf8'));
    expect(await daily()).toEqual(['gmo', 'hr.lead']);
    const back = await logSince(log1!.n);
    expect(back.map((l) => l.positionKey)).toEqual(all.filter((k) => k !== 'hr.lead').sort());
    for (const l of back) expect(l.detail).toMatchObject({ added: [], removed: ['costcard.daily'] });
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);

    // 再升级回来：照样加上
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await daily()).toEqual(['gmo', ...all].sort());
  });
});

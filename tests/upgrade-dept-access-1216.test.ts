// 迁移 697–699（店主 2026-12-16，docs/POSITIONS_V8118.md 第 6 节）升级与回滚，从「别的迁移都跑过」的库（正式服的样子）补跑：
//   · 697、698：员工档案的岗位、岗位表的键放过财务部的库管 finance.keeper（读出当时的表达式只 OR 上它，别的条件照样留着）；
//   · 699：新岗位库管与它的建议权限；外联部只做采购；各部门本部门小仓（含已经建了的自建部门）；餐饮、出品、工程负责人收回总仓；男宾女宾泡池不看房态；
//     后台已经加过的不重复加、不重复记日志，后台「岗位权限」的调整不动；
//   · 回滚只撤 699 改的，有账号用着库管时中止；697 的回滚把约束收回原样。
// 拦的是：升级后外联部还留着库管的活、门店自己加的权限被去掉、回滚把门店的也撤了、约束收不回去。
import { readFile } from 'node:fs/promises';
import { expect } from 'vitest';
import { test } from './steps';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const NEW = ['697_position_keeper.sql', '698_position_keeper_validate.sql', '699_dept_access_1216.sql'];
const rollback = (f: string) => new URL(`../docs/rollback/${f.replace(/\.sql$/, '.down.sql')}`, import.meta.url);
const sql = upgradeSql();

const perms = async (key: string) => (await sql<{ permission: string }[]>`SELECT permission FROM position_suggestions WHERE position_key = ${key} ORDER BY permission`).map((r) => r.permission);
const checkOf = async (table: string, name: string) =>
  (await sql<{ expr: string }[]>`SELECT pg_get_expr(conbin, conrelid) AS expr FROM pg_constraint WHERE conrelid = ${table}::regclass AND conname = ${name}`)[0]!.expr;

test('迁移 697–699 · 库管归财务部、外联部只做采购、本部门小仓、泡池', async ({ step }) => {
  let before: Record<string, string> = {};
  let outreachBefore: string[] = [];
  await step('旧库：别的迁移都跑过；库管这个岗位还放不进去', async () => {
    await schemaWhere(sql, (f) => !NEW.includes(f));
    // 门店在后台：前厅部员工已经加过本部门小仓；外联部员工的建议权限里加过一项资产查看；有一个人事新建的部门
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('front.staff', 'deptStock.operate'), ('outreach.staff', 'asset.read')`;
    await sql`INSERT INTO org_departments (key, name, sort) VALUES ('xlaundryaa', '库房', 99)`;
    await sql`INSERT INTO position_catalog (key, department, title, level, sort, all_permissions)
      VALUES ('xlaundryaa.lead', 'xlaundryaa', '库房负责人', 'senior', 1, false), ('xlaundryaa.staff', 'xlaundryaa', '库房员工', 'admin', 2, false)`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('xlaundryaa.staff', 'guide.view')`;
    const adjust = { 'outreach.lead': { add: ['linen.read'], remove: [] } };
    await sql`INSERT INTO settings (key, value) VALUES ('position_permissions', ${sql.json(adjust)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await expect(sql`INSERT INTO staff (username, display_name, role, password_hash, position) VALUES ('u_keeper', '库管', 'backoffice', 'x', 'finance.keeper')`).rejects.toThrow();
    before = { staff: await checkOf('staff', 'staff_position_check'), catalog: await checkOf('position_catalog', 'position_catalog_key_check') };
    outreachBefore = await perms('outreach.staff');
    expect(outreachBefore).toEqual(expect.arrayContaining(['inventory.operate', 'supplierReturn.create', 'linen.manage', 'asset.read']));
  });
  await step('升级：库管进得去、只有点名的几项；外联部去掉库管的活，门店加的资产查看照旧留着（不是 699 加的也不是它去的）', async () => {
    const [log0] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_config_log`;
    expect(await migrate(sql)).toEqual(NEW);
    await sql`INSERT INTO staff (username, display_name, role, password_hash, position) VALUES ('u_keeper', '库管', 'backoffice', 'x', 'finance.keeper')`;
    expect(await perms('finance.keeper')).toEqual(
      [
        'asset.manage',
        'asset.read',
        'deptStock.audit',
        'device.view',
        'guide.view',
        'inventory.operate',
        'inventory.read',
        'linen.manage',
        'linen.read',
        'print.network',
        'request.stock',
        'supplierReturn.create',
      ].sort(),
    );
    const outreach = await perms('outreach.staff');
    for (const p of ['inventory.operate', 'supplierReturn.create', 'linen.read', 'linen.manage']) expect(outreach, p).not.toContain(p);
    expect(outreach).toEqual(expect.arrayContaining(['purchase.manage', 'inventory.read', 'request.stock', 'deptStock.operate', 'asset.read']));
    const lead = await perms('outreach.lead');
    for (const p of ['inventory.operate', 'supplierReturn.create', 'linen.read', 'linen.manage', 'asset.read', 'asset.manage', 'deptStock.audit', 'inventory.void']) expect(lead, p).not.toContain(p);
    // 自建部门两个岗位都有本部门小仓；餐饮、出品、工程负责人收回总仓；男宾女宾
    for (const k of ['xlaundryaa.lead', 'xlaundryaa.staff']) expect(await perms(k), k).toContain('deptStock.operate');
    expect(await perms('dining.lead')).not.toContain('inventory.read');
    expect(await perms('kitchen.lead')).not.toContain('request.stock');
    expect(await perms('eng.lead')).not.toContain('inventory.read');
    expect(await perms('male.staff')).toContain('technician.pool');
    expect(await perms('male.staff')).not.toContain('room.housekeep');
    // 配置日志：前厅部员工原来就有本部门小仓，没有别的变动，不记；库管的初始建议权限不记
    const log = await sql<{ positionKey: string; detail: { added: string[]; removed: string[] } }[]>`SELECT position_key, detail FROM position_config_log ORDER BY id OFFSET ${log0!.n}`;
    const keys = log.map((l) => l.positionKey);
    expect(keys).not.toContain('front.staff');
    expect(keys).not.toContain('finance.keeper');
    expect(log.find((l) => l.positionKey === 'outreach.staff')!.detail).toMatchObject({
      added: ['deptStock.operate'],
      removed: ['inventory.operate', 'linen.manage', 'linen.read', 'supplierReturn.create'],
    });
    // 后台的调整不动
    const [s] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'position_permissions'`;
    expect(s!.value).toEqual({ 'outreach.lead': { add: ['linen.read'], remove: [] } });
    // 约束只多了库管一项，别的条件照样
    expect(await checkOf('staff', 'staff_position_check')).toContain(before.staff!.replace(/^\(|\)$/g, ''));
    expect(await checkOf('staff', 'staff_position_check')).toContain('finance.keeper');
    await expect(sql`INSERT INTO staff (username, display_name, role, password_hash, position) VALUES ('u_bad', '错', 'backoffice', 'x', 'finance.cashier')`).rejects.toThrow();
  });
  await step('回滚：有账号用着库管就中止；改走以后只撤 699 改的，门店的留着；697 把约束收回原样；再升级照样', async () => {
    await expect(sql.unsafe(await readFile(rollback(NEW[2]!), 'utf8'))).rejects.toThrow(/库管/);
    await sql`UPDATE staff SET position = 'finance.staff' WHERE username = 'u_keeper'`;
    for (const f of [...NEW].reverse()) await sql.unsafe(await readFile(rollback(f), 'utf8'));
    expect(await perms('outreach.staff')).toEqual(outreachBefore);
    expect(await perms('front.staff')).toContain('deptStock.operate');
    expect(await perms('xlaundryaa.staff')).toEqual(['guide.view']);
    expect(await perms('finance.keeper')).toEqual([]);
    expect(await sql`SELECT 1 FROM position_catalog WHERE key = 'finance.keeper'`).toHaveLength(0);
    expect(await checkOf('staff', 'staff_position_check')).toBe(before.staff);
    expect(await checkOf('position_catalog', 'position_catalog_key_check')).toBe(before.catalog);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ANY(${NEW})`).toHaveLength(0);
    expect(await migrate(sql)).toEqual(NEW);
    expect(await perms('finance.keeper')).toContain('deptStock.audit');
    expect(await perms('outreach.staff')).not.toContain('inventory.operate');
  });
});

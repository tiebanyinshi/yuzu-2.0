// 迁移 883 / 884（成本卡按店主样稿重做，docs/COST_CARDS.md 第 10 节）升级：「成本卡：建卡」（costcard.create）拆成四个板块。
//   · 岗位建议权限：餐饮、出品部换成餐饮板块，娱乐部换成娱乐，康美部换成康美，总经办换成四个板块；餐饮、出品负责人的「全部」去掉；
//     外联部负责人与员工、总经办加「填单换价」；每个改了的岗位记一条配置日志；
//   · 后台「岗位权限」（按岗位）按岗位换板块，旧的按角色那一份与个人微调里「加」的换成四个板块（个人微调按这位员工的岗位）；
//     原来「去掉」了建卡的，四个板块都去掉（宁少不多）；
//   · 「操作编号」与「确认作废」的类型约束在当时的表达式上追加三个新类型，884 校验过。
// 拦的是：升级后有人多了别的部门的成本卡权限、去掉了建卡的人反而能建；约束按旧名单重建把别的迁移加的类型丢了。
// 回滚 883（验收 P1 cost-883-down-restores-revoked-all-board）：「成本卡：全部」只给 883 当时确实去掉了的岗位加回，
//   升级前店主自己去掉了的不加回（原来无条件加回，回滚一次餐饮部、出品部负责人就多了四个板块的权限）。

import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { COSTCARD_DAILY_DEPARTMENTS } from '../src/shared/positions';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '883_cost_card_items.sql';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const constraint = async (table: string) => {
  const [r] = await sql<{ def: string; validated: boolean }[]>`
    SELECT pg_get_constraintdef(oid) AS def, convalidated AS validated FROM pg_constraint WHERE conrelid = ${table}::regclass AND conname = ${`${table}_op_type_check`}`;
  return r!;
};
const BOARDS = ['costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily'];
/** 回滚脚本（先回滚后面的成本卡迁移）；自己写了 BEGIN / COMMIT 的在单独的一条连接上执行（连接池上执行 postgres.js 不让） */
async function rollback(file: string) {
  const text = await readFile(new URL(`../docs/rollback/${file}`, import.meta.url), 'utf8');
  const conn = await sql.reserve();
  try {
    await conn.unsafe(text);
  } catch (e) {
    await conn.unsafe('ROLLBACK');
    throw e;
  } finally {
    conn.release();
  }
}
const allOf = async () => (await sql<{ positionKey: string }[]>`SELECT position_key FROM position_suggestions WHERE permission = 'costcard.all' ORDER BY position_key`).map((r) => r.positionKey);

describe('迁移 883 / 884 · 成本卡权限按板块', () => {
  it('建议权限、岗位权限、角色权限、个人微调按部门换板块；去掉了的四个都去掉；约束追加新类型', async () => {
    await schemaBefore(sql, FILE);
    const fences0 = await constraint('op_fences');
    const keys0 = await constraint('idempotency_keys');
    expect(fences0.def).toContain("'cost_card'");
    expect(fences0.def).not.toContain("'cost_item'");
    const [chef] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash, position, permission_adjust)
      VALUES ('u_chef', '厨师', 'clerk', 'x', 'kitchen.staff', ${sql.json({ add: ['costcard.create'], remove: [] })}) RETURNING id`;
    const [front] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash, position, permission_adjust)
      VALUES ('u_front', '前台', 'clerk', 'x', 'front.staff', ${sql.json({ add: ['recharge.create'], remove: ['costcard.create'] })}) RETURNING id`;
    const [plain] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash, position, permission_adjust)
      VALUES ('u_plain', '财务', 'clerk', 'x', 'finance.staff', ${sql.json({ add: ['costcard.create'] })}) RETURNING id`;
    await sql`
      INSERT INTO settings (key, value) VALUES
        ('role_permissions', ${sql.json({ clerk: { add: ['costcard.create'], remove: [] }, duty_manager: { add: [], remove: ['costcard.create'] } })}),
        ('position_permissions', ${sql.json({ 'ent.lead': { add: ['costcard.create'], remove: [] }, 'kangmei.staff': { add: [], remove: ['costcard.create'] } })})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    const [log0] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_config_log`;

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    // 岗位建议权限
    const rows = await sql<{ positionKey: string; permission: string }[]>`
      SELECT position_key, permission FROM position_suggestions WHERE permission LIKE 'costcard.%' ORDER BY position_key, permission`;
    const of = (p: string) => rows.filter((r) => r.permission === p).map((r) => r.positionKey);
    expect(of('costcard.create')).toEqual([]);
    expect(of('costcard.dining')).toEqual(['dining.lead', 'dining.staff', 'gmo', 'kitchen.lead', 'kitchen.staff']);
    expect(of('costcard.ent')).toEqual(['ent.lead', 'ent.staff', 'gmo']);
    expect(of('costcard.kangmei')).toEqual(['gmo', 'kangmei.lead', 'kangmei.staff']);
    // 885（升级时一起跑）把每日用品给了除外联部以外 12 个部门的负责人与员工
    const daily = COSTCARD_DAILY_DEPARTMENTS.flatMap((d) => [`${d}.lead`, `${d}.staff`]).sort();
    expect(of('costcard.daily')).toEqual(['gmo', ...daily].sort());
    expect(of('costcard.price')).toEqual(['gmo', 'outreach.lead', 'outreach.staff']);
    expect(of('costcard.all')).toEqual(['gmo']);
    // 配置日志：换板块的 9 个岗位、加填单换价的 3 个岗位各一条（后面是 885 加每日用品的 24 条）
    const log = await sql<{ positionKey: string; detail: { added: string[]; removed: string[] } }[]>`
      SELECT position_key, detail FROM position_config_log ORDER BY id OFFSET ${log0!.n}`;
    expect(log.map((l) => l.positionKey)).toEqual([
      'dining.lead',
      'dining.staff',
      'ent.lead',
      'ent.staff',
      'gmo',
      'kangmei.lead',
      'kangmei.staff',
      'kitchen.lead',
      'kitchen.staff',
      'gmo',
      'outreach.lead',
      'outreach.staff',
      ...daily,
    ]);
    expect(log[0]!.detail).toMatchObject({ added: ['costcard.dining'], removed: ['costcard.all', 'costcard.create'] });
    expect(log[4]!.detail).toMatchObject({ added: BOARDS, removed: ['costcard.create'] });

    // 后台的权限调整
    const settings = Object.fromEntries(
      (
        await sql<{ key: string; value: Record<string, { add?: string[]; remove?: string[] }> }[]>`
        SELECT key, value FROM settings WHERE key IN ('role_permissions', 'position_permissions')`
      ).map((s) => [s.key, s.value]),
    );
    expect(settings.role_permissions!.clerk).toEqual({ add: BOARDS, remove: [] });
    expect(settings.role_permissions!.duty_manager).toEqual({ add: [], remove: BOARDS });
    expect(settings.position_permissions!['ent.lead']).toEqual({ add: ['costcard.ent'], remove: [] });
    expect(settings.position_permissions!['kangmei.staff']).toEqual({ add: [], remove: BOARDS });

    // 个人微调：按这位员工的岗位
    const adjust = async (id: number) => (await sql<{ a: unknown }[]>`SELECT permission_adjust AS a FROM staff WHERE id = ${id}`)[0]!.a;
    expect(await adjust(chef!.id)).toEqual({ add: ['costcard.dining'], remove: [] });
    expect(await adjust(front!.id)).toEqual({ add: ['recharge.create'], remove: BOARDS });
    expect(await adjust(plain!.id)).toEqual({ add: BOARDS });

    // 约束：原来的类型照旧在，追加四个新类型，884 校验过
    for (const [before, table] of [
      [fences0, 'op_fences'],
      [keys0, 'idempotency_keys'],
    ] as const) {
      const after = await constraint(table);
      for (const k of before.def.match(/'[a-z_]+'/g) ?? []) expect(after.def).toContain(k);
      for (const k of ['cost_item', 'cost_item_price', 'cost_item_delete', 'cost_card_send']) expect(after.def).toContain(`'${k}'`);
      expect(after.validated).toBe(true);
    }
  });

  it('回滚 883：「成本卡：全部」只加回 883 去掉的，升级前店主自己去掉了的不加回；再升级照样去掉', async () => {
    await schemaBefore(sql, FILE);
    // 升级前店主在「分部门岗位职权配置」里去掉了出品部负责人的「成本卡：全部」
    await sql`DELETE FROM position_suggestions WHERE position_key = 'kitchen.lead' AND permission = 'costcard.all'`;
    expect(await allOf()).toEqual(['dining.lead', 'gmo']);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    expect(await allOf()).toEqual(['gmo']);

    const [log0] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_config_log`;
    for (const f of [
      '887_cost_card_quick_validate.down.sql',
      '886_cost_card_quick.down.sql',
      '885_cost_card_daily_board.down.sql',
      '884_cost_card_items_validate.down.sql',
      '883_cost_card_items.down.sql',
    ])
      await rollback(f);
    expect(await allOf()).toEqual(['dining.lead', 'gmo']);
    // 加回的记一条配置日志
    const back = (
      await sql<{ positionKey: string; detail: { added: string[]; note?: string } }[]>`
      SELECT position_key, detail FROM position_config_log ORDER BY id OFFSET ${log0!.n}`
    ).filter((l) => l.detail.added.includes('costcard.all'));
    expect(back.map((l) => l.positionKey)).toEqual(['dining.lead']);
    expect(back[0]!.detail.note).toContain('回滚迁移 883');
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);

    // 再升级回来：照样只去掉餐饮部负责人的（出品部负责人本来就没有）
    expect(await migrate(sql)).toEqual([FILE, '884_cost_card_items_validate.sql', '885_cost_card_daily_board.sql', '886_cost_card_quick.sql', '887_cost_card_quick_validate.sql']);
    expect(await allOf()).toEqual(['gmo']);
  });
});

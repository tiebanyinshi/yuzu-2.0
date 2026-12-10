// 迁移 886 / 887（成本卡第三次开发，docs/COST_CARDS.md 第 11 节）升级与回滚：
//   · 已有的卡按建卡人现在的岗位补上部门（没有岗位的留空，作废了的也补）；
//   · 「操作编号」与「确认作废」的类型约束在当时的表达式上追加 cost_card_revise、cost_card_quick，887 校验过；新加的外键、CHECK 也校验过；
//   · 保护触发器管住新加的四列；快捷成本卡只能换卡或移除一次，同一板块、同一部门在用的不重名（品名前后的空格不算）；
//   · 回滚：有快捷成本卡时中止；没有时撤干净（约束只去掉这两个类型），再升级回来照样补部门。
// 拦的是：升级把别的迁移加的类型丢了、部门补错（各部门只看本部门的卡，补错就串到别的部门）、回滚留下半截。

import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '886_cost_card_quick.sql';
const VALIDATE = '887_cost_card_quick_validate.sql';
const rollback = (file: string) => readFile(new URL(`../docs/rollback/${file.replace(/\.sql$/, '.down.sql')}`, import.meta.url), 'utf8');
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const types = async (table: string) => {
  const [r] = await sql<{ def: string; validated: boolean }[]>`
    SELECT pg_get_constraintdef(oid) AS def, convalidated AS validated FROM pg_constraint WHERE conrelid = ${table}::regclass AND conname = ${`${table}_op_type_check`}`;
  return { list: [...new Set(r!.def.match(/'[a-z_]+'/g) ?? [])].sort(), validated: r!.validated };
};
/** 回滚脚本自己写了 BEGIN / COMMIT：在单独的一条连接上执行（连接池上执行 postgres.js 不让） */
async function runScript(text: string) {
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
const columns = async () => (await sql<{ name: string }[]>`SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'cost_cards' AND table_schema = 'public'`).map((r) => r.name);

describe('迁移 886 / 887 · 按部门看卡、修改卡、快捷成本卡', () => {
  it('补部门、追加类型并校验、保护触发器管新列；有快捷成本卡时回滚中止，没有时撤干净再升回来', async () => {
    await schemaBefore(sql, FILE);
    const fences0 = await types('op_fences');
    const keys0 = await types('idempotency_keys');
    expect(fences0.list).toContain("'cost_card_send'");
    expect(fences0.list).not.toContain("'cost_card_quick'");
    const staff = async (username: string, position: string | null) =>
      Number(
        (
          await sql<{ id: number }[]>`
            INSERT INTO staff (username, display_name, role, password_hash, position) VALUES (${username}, ${username}, 'clerk', 'x', ${position}) RETURNING id`
        )[0]!.id,
      );
    const chef = await staff('u_chef', 'kitchen.staff');
    const nopos = await staff('u_nopos', null);
    let n = 0;
    const card = async (by: number, voided = false) => {
      n += 1;
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO cost_cards (card_no, board, name, business_date, base_total_cents, client_key, request_hash, created_by, voided_at, voided_by, void_reason, void_key)
        VALUES (${`CB20261209-000${n}`}, 'dining', ${`卡${n}`}, '2026-12-09', 1000, gen_random_uuid(), 'h', ${by},
                ${voided ? sql`now()` : null}, ${voided ? by : null}, ${voided ? '删除' : null}, ${voided ? sql`gen_random_uuid()` : null})
        RETURNING id`;
      return Number(r!.id);
    };
    const chefCard = await card(chef);
    const chefVoided = await card(chef, true);
    const noposCard = await card(nopos);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const dept = async (id: number) => (await sql<{ dept: string | null }[]>`SELECT dept FROM cost_cards WHERE id = ${id}`)[0]!.dept;
    expect(await dept(chefCard)).toBe('kitchen');
    expect(await dept(chefVoided)).toBe('kitchen');
    expect(await dept(noposCard)).toBeNull();

    // 约束：原来的类型照旧在，追加两个新类型（后面的迁移还会加别的）；887 把约束与新外键、CHECK 都校验了
    const upgraded: Record<string, string[]> = {};
    for (const [before, table] of [
      [fences0, 'op_fences'],
      [keys0, 'idempotency_keys'],
    ] as const) {
      const after = await types(table);
      expect(after.list).toEqual(expect.arrayContaining([...before.list, "'cost_card_quick'", "'cost_card_revise'"]));
      expect(after.validated).toBe(true);
      upgraded[table] = after.list;
    }
    const pending = await sql`
      SELECT conname FROM pg_constraint WHERE conrelid = 'cost_cards'::regclass AND NOT convalidated`;
    expect(pending).toHaveLength(0);

    // 保护触发器：新列建好以后不能改；快捷成本卡只能换卡或移除一次；同一板块、同一部门在用的不重名
    class Undo extends Error {}
    await expect(
      sql.begin(async (tx) => {
        await expect(tx.savepoint((sp) => sp`UPDATE cost_cards SET dept = 'dining' WHERE id = ${chefCard}`)).rejects.toThrow('别的不能改');
        await expect(tx.savepoint((sp) => sp`UPDATE cost_cards SET revised_at = now() WHERE id = ${chefCard}`)).rejects.toThrow('别的不能改');
        const [q] = await tx<{ id: number }[]>`
          INSERT INTO cost_card_quicks (board, dept, name, card_id, created_by, updated_by) VALUES ('dining', 'kitchen', '黄焖牛肉', ${chefCard}, ${chef}, ${chef}) RETURNING id`;
        await tx`UPDATE cost_card_quicks SET card_id = ${chefVoided}, updated_by = ${nopos}, updated_at = now() WHERE id = ${q!.id}`;
        await expect(tx.savepoint((sp) => sp`UPDATE cost_card_quicks SET name = '红烧牛肉' WHERE id = ${q!.id}`)).rejects.toThrow('只能换卡或移除一次');
        await expect(tx.savepoint((sp) => sp`DELETE FROM cost_card_quicks WHERE id = ${q!.id}`)).rejects.toThrow('不能真删');
        await expect(
          tx.savepoint((sp) => sp`INSERT INTO cost_card_quicks (board, dept, name, card_id, created_by, updated_by) VALUES ('dining', 'kitchen', ' 黄焖牛肉 ', ${chefCard}, ${chef}, ${chef})`),
        ).rejects.toThrow('cost_card_quicks_name_uq');
        // 别的部门、别的板块同名的可以
        await tx`INSERT INTO cost_card_quicks (board, dept, name, card_id, created_by, updated_by) VALUES ('dining', 'dining', '黄焖牛肉', ${chefCard}, ${chef}, ${chef})`;
        await tx`INSERT INTO cost_card_quicks (board, dept, name, card_id, created_by, updated_by) VALUES ('ent', 'kitchen', '黄焖牛肉', ${chefCard}, ${chef}, ${chef})`;
        // 移除以后名字空出来；移除了的不再改
        await tx`UPDATE cost_card_quicks SET removed_at = now(), removed_by = ${chef}, remove_key = gen_random_uuid() WHERE id = ${q!.id}`;
        await expect(tx.savepoint((sp) => sp`UPDATE cost_card_quicks SET card_id = ${chefCard} WHERE id = ${q!.id}`)).rejects.toThrow('只能换卡或移除一次');
        await tx`INSERT INTO cost_card_quicks (board, dept, name, card_id, created_by, updated_by) VALUES ('dining', 'kitchen', '黄焖牛肉', ${chefCard}, ${chef}, ${chef})`;
        throw new Undo();
      }),
    ).rejects.toBeInstanceOf(Undo);

    // 回滚：先 887 再 886，撤干净
    await runScript(await rollback(VALIDATE));
    await runScript(await rollback(FILE));
    expect(await columns()).not.toContain('dept');
    expect(await columns()).not.toContain('revises_id');
    expect(await sql`SELECT 1 FROM pg_class WHERE relname = 'cost_card_quicks'`).toHaveLength(0);
    // 约束只去掉这两个类型（后面的迁移加的照旧在）
    for (const table of ['op_fences', 'idempotency_keys']) {
      expect((await types(table)).list).toEqual(upgraded[table]!.filter((t) => t !== "'cost_card_quick'" && t !== "'cost_card_revise'"));
    }
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version IN (${FILE}, ${VALIDATE})`).toHaveLength(0);
    // 回滚以后上一版的保护触发器照旧管着
    await expect(sql`UPDATE cost_cards SET name = '改名' WHERE id = ${chefCard}`).rejects.toThrow('别的不能改');

    // 再升级回来：照样补部门
    expect(await migrate(sql)).toEqual([FILE, VALIDATE]);
    expect(await dept(chefCard)).toBe('kitchen');

    // 有快捷成本卡时回滚中止（整个事务回退，什么都没撤）
    await sql`INSERT INTO cost_card_quicks (board, dept, name, card_id, created_by, updated_by) VALUES ('dining', 'kitchen', '黄焖牛肉', ${chefCard}, ${chef}, ${chef})`;
    await expect(runScript(await rollback(FILE))).rejects.toThrow('已经有快捷成本卡');
    expect(await columns()).toContain('dept');
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(1);
  });
});

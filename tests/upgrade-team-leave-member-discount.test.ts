// 迁移 1139、1140（团员结账打会员折扣，店主 2026-12-25 CX104）升级与回滚：
//   · 升级前就在店、已经先离场的团员没有记录，旧的自动折扣照旧能撤；约束全部校验过；
//   · 约束：付几成 10–99、省下的在 1 分到合计之间、门票自付多少与标记一起有；明细是数组；说明 1–64 字；自动折扣多认 team_member；
//   · 记录只追加，不能改、不能删；一次来访一行；
//   · 迁移原文再跑一遍不报错、不多改；回滚（先 1140 再 1139）退回原样，再升级照样能跑；
//   · 有记录、或已经记过 team_member 折扣时回滚中止，什么都不动。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate, splitSimpleStatements } from '../src/server/migrate';
import { schemaWhere, TEST_DB } from './helpers';

const UP = '1139_team_leave_discount.sql';
const VALIDATE = '1140_team_leave_discount_validate.sql';
let sql: Sql;

const fileOf = (dir: string, f: string) => readFile(new URL(`${dir}/${f}`, import.meta.url), 'utf8');
/** 脚本自带 BEGIN / COMMIT（在 psql 里跑到一半报错整份不算）：用例里放进一个事务，效果一样 */
const rollback = async (f: string) => {
  const text = (await fileOf('../docs/rollback', f.replace('.sql', '.down.sql'))).replace(/^(BEGIN|COMMIT);$/gm, '');
  await sql.begin((tx) => tx.unsafe(text));
};
/** 新表的列、约束、索引、触发器，和自动折扣那条规则约束的原文与列注释（比回滚前后用） */
const shape = async () => {
  const texts = async (q: Promise<{ c: string }[]>) => (await q).map((r) => r.c);
  return {
    cols: await texts(
      sql`SELECT column_name || ' ' || data_type || ' ' || is_nullable AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'team_leave_discounts' ORDER BY 1`,
    ),
    cons: await texts(sql`
      SELECT conname || ' ' || convalidated || ' ' || pg_get_constraintdef(oid) AS c FROM pg_constraint
      WHERE conrelid = to_regclass('team_leave_discounts') OR conname = 'bill_line_discounts_rule_check' ORDER BY 1`),
    idx: await texts(sql`SELECT indexname AS c FROM pg_indexes WHERE tablename = 'team_leave_discounts' ORDER BY 1`),
    trg: await texts(sql`SELECT tgname AS c FROM pg_trigger WHERE tgrelid = to_regclass('team_leave_discounts') AND NOT tgisinternal ORDER BY 1`),
    rule: await texts(sql`
      SELECT coalesce(col_description('bill_line_discounts'::regclass, attnum), '') AS c FROM pg_attribute WHERE attrelid = 'bill_line_discounts'::regclass AND attname = 'rule'`),
  };
};

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 1139、1140 · 团员离场打的会员折扣', () => {
  it('旧数据不动；约束与只追加；重复执行；回滚、再升级；有数据时回滚中止', async () => {
    await schemaWhere(sql, (f) => f !== UP && f !== VALIDATE);
    const old = await shape();
    expect(old.cols).toEqual([]);

    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk1139', '收银', 'clerk', 'x') RETURNING id`;
    const by = staff!.id;
    const [member] = await sql<{ id: number }[]>`INSERT INTO members (member_no, name, phone, created_by) VALUES ('V1139', '合成会员', '19900001139', ${by}) RETURNING id`;
    const [benefit] = await sql<{ id: number }[]>`INSERT INTO benefits (code, name, category, discount_target, quantity) VALUES ('QY-U1139', '整张账单折扣', 'discount', 'bill', 90) RETURNING id`;
    const visit = async (n: number) => {
      const [tag] = await sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES (${`U${n}`}, 'male', 'normal') RETURNING id`;
      const [bill] = await sql<{ id: number }[]>`INSERT INTO bills (bill_no, kind, business_date, opened_at) VALUES (${`ZD-U-${n}`}, 'visit', current_date, now()) RETURNING id`;
      const [v] = await sql<{ id: number }[]>`
        INSERT INTO visits (visit_no, bill_id, tag_id, zone, business_date, checked_in_at, checked_in_by, checkin_key)
        VALUES (${`LF-U-${n}`}, ${bill!.id}, ${tag!.id}, 'male', current_date, now(), ${by}, ${randomUUID()}) RETURNING id`;
      const [line] = await sql<{ id: number }[]>`
        INSERT INTO bill_lines (bill_id, source, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at)
        VALUES (${bill!.id}, 'other', '果盘', 8800, 1, 8800, ${randomUUID()}, current_date, ${by}, now()) RETURNING id`;
      return { id: v!.id, bill: bill!.id, line: line!.id };
    };
    const discount = (v: { bill: number; line: number }, rule: string) =>
      sql`INSERT INTO bill_line_discounts (line_id, bill_id, list_amount, final_amount, reason, tier, floor_pct, staff_id, client_key, business_date, rule)
          VALUES (${v.line}, ${v.bill}, 8800, 7920, '自动折扣', 'auto', 0, ${by}, ${randomUUID()}, current_date, ${rule})`;
    // 升级以前：两位在店的客人，其中一位账上有一条自动抹零
    const a = await visit(11391);
    const b = await visit(11392);
    await discount(b, 'round_off');
    await expect(discount(a, 'team_member')).rejects.toThrow(/bill_line_discounts_rule_check/);

    expect(await migrate(sql)).toEqual([UP, VALIDATE]);
    const up = await shape();
    expect(up.cols).toHaveLength(17);
    // 五个外键、四条 CHECK、主键、自动折扣的规则约束：都校验过
    expect(up.cons.filter((c) => / false /.test(c))).toEqual([]);
    expect(up.cons.filter((c) => /_fkey /.test(c))).toHaveLength(5);
    expect(up.cons.filter((c) => /_check /.test(c))).toHaveLength(5);
    expect(up.trg).toEqual(['team_leave_discounts_append_only']);
    expect(await sql`SELECT count(*)::int AS n FROM team_leave_discounts`).toEqual([{ n: 0 }]);
    await sql`UPDATE bill_line_discounts SET status = 'revoked', revoked_by = ${by}, revoked_at = now(), revoke_reason = '撤下' WHERE line_id = ${b.line}`;

    // 约束
    const row = (extra: Record<string, unknown> = {}) => ({
      visit_id: a.id,
      member_id: member!.id,
      benefit_id: benefit!.id,
      benefit_version: 1,
      rate: 90,
      base_cents: 8800,
      amount_cents: 880,
      lines: sql.json([{ line_id: a.line, amount: 8800, hit: true }]),
      ref: '整张账单折扣（L4·初 9 折 · 整张账单）',
      client_key: randomUUID(),
      business_date: '2026-12-25',
      created_by: by,
      ...extra,
    });
    const put = (extra: Record<string, unknown> = {}) => sql`INSERT INTO team_leave_discounts ${sql(row(extra) as unknown as Record<string, string>)}`;
    for (const [bad, name] of [
      [{ rate: 9 }, 'team_leave_discounts_amount_check'],
      [{ rate: 100 }, 'team_leave_discounts_amount_check'],
      [{ amount_cents: 0 }, 'team_leave_discounts_amount_check'],
      [{ amount_cents: 8801 }, 'team_leave_discounts_amount_check'],
      [{ benefit_version: 0 }, 'team_leave_discounts_amount_check'],
      [{ lines: sql.json({ line_id: 1 }) }, 'team_leave_discounts_lines_check'],
      [{ cover_ticket: true }, 'team_leave_discounts_ticket_check'],
      [{ ticket_cents: 100 }, 'team_leave_discounts_ticket_check'],
      [{ ticket_hit: true }, 'team_leave_discounts_ticket_check'],
      [{ ref: ' ' }, 'team_leave_discounts_ref_check'],
      [{ ref: '长'.repeat(65) }, 'team_leave_discounts_ref_check'],
      [{ visit_id: 999999 }, 'team_leave_discounts_visit_id_fkey'],
      [{ member_id: 999999 }, 'team_leave_discounts_member_id_fkey'],
      [{ benefit_id: 999999 }, 'team_leave_discounts_benefit_id_fkey'],
      [{ created_by: 999999 }, 'team_leave_discounts_created_by_fkey'],
    ] as const) {
      await expect(put(bad), name).rejects.toThrow(new RegExp(name));
    }

    // 迁移原文再跑一遍：不报错、结构一样
    await sql.unsafe(await fileOf('../src/server/migrations', UP));
    for (const s of splitSimpleStatements(await fileOf('../src/server/migrations', VALIDATE))) await sql.unsafe(s);
    expect(await shape()).toEqual(up);
    expect(await migrate(sql)).toEqual([]);

    // 没有新数据：回滚退回原样，再升级照样能跑
    await rollback(VALIDATE);
    await rollback(UP);
    expect(await shape()).toEqual(old);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version IN (${UP}, ${VALIDATE})`).toHaveLength(0);
    expect(await migrate(sql)).toEqual([UP, VALIDATE]);
    expect(await shape()).toEqual(up);

    // 记一笔：只追加、一次来访一行
    await put({ cover_ticket: true, ticket_cents: 100, ticket_hit: true });
    await expect(put()).rejects.toThrow(/team_leave_discounts_pkey/);
    await expect(sql`UPDATE team_leave_discounts SET amount_cents = 1 WHERE visit_id = ${a.id}`).rejects.toThrow();
    await expect(sql`DELETE FROM team_leave_discounts WHERE visit_id = ${a.id}`).rejects.toThrow();
    expect(await sql`SELECT amount_cents FROM team_leave_discounts`).toEqual([{ amountCents: 880 }]);

    // 回滚中止：有记录的、记过 team_member 折扣的各拦一次，什么都不动
    await rollback(VALIDATE);
    const stays = async (why: RegExp) => {
      await expect(rollback(UP)).rejects.toThrow(why);
      expect(await shape()).toEqual(up);
    };
    await stays(/打过会员折扣的记录/);
    await sql.unsafe(
      'ALTER TABLE team_leave_discounts DISABLE TRIGGER team_leave_discounts_append_only; DELETE FROM team_leave_discounts; ALTER TABLE team_leave_discounts ENABLE TRIGGER team_leave_discounts_append_only',
    );
    await discount(a, 'team_member');
    await stays(/已经记过团员会员折扣/);
    await sql.unsafe("ALTER TABLE bill_line_discounts DISABLE TRIGGER USER; DELETE FROM bill_line_discounts WHERE rule = 'team_member'; ALTER TABLE bill_line_discounts ENABLE TRIGGER USER");
    await rollback(UP);
    expect(await shape()).toEqual(old);
  });
});

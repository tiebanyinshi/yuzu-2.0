// 迁移 1141、1142（团员结账收会员卡，CX103）升级与回滚：
//   · 升级前押着的、已经退了的储值预付都不动，约束校验过；
//   · 只放宽「照原方式转记、结账时处理」这一种：普通储值预付退了照旧一定有撤销单，没退的照旧不许有，转记的单独退、撤销来访时退也要有；
//   · 迁移原文再跑一遍不报错、不多改；找不到原约束就停下；回滚（先 1142 再 1141）退回原样，再升级照样能跑；
//   · 已经有转到结账单的会员卡预付时回滚中止，什么都不动。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate, splitSimpleStatements } from '../src/server/migrate';
import { schemaWhere, TEST_DB } from './helpers';

const UP = '1141_team_leave_wallet_carry.sql';
const VALIDATE = '1142_team_leave_wallet_carry_validate.sql';
let sql: Sql;

const fileOf = (dir: string, f: string) => readFile(new URL(`${dir}/${f}`, import.meta.url), 'utf8');
/** 脚本自带 BEGIN / COMMIT（在 psql 里跑到一半报错整份不算）：用例里放进一个事务，效果一样 */
const rollback = async (f: string) => {
  const text = (await fileOf('../docs/rollback', f.replace('.sql', '.down.sql'))).replace(/^(BEGIN|COMMIT);$/gm, '');
  await sql.begin((tx) => tx.unsafe(text));
};
/** 押金表的全部约束（名字、原文、校验过没有）与这次改的两句列注释 */
const shape = async () => ({
  cons: (
    await sql<{ c: string }[]>`
      SELECT conname || ' ' || convalidated || ' ' || pg_get_constraintdef(oid) AS c FROM pg_constraint WHERE conrelid = 'tag_deposits'::regclass ORDER BY 1`
  ).map((r) => r.c),
  notes: (
    await sql<{ c: string }[]>`
      SELECT attname || ' ' || coalesce(col_description(attrelid, attnum), '') AS c FROM pg_attribute
      WHERE attrelid = 'tag_deposits'::regclass AND attname IN ('carried', 'refund_reversal_id') ORDER BY 1`
  ).map((r) => r.c),
});

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 1141、1142 · 团员结账刷会员卡付的转到结账单，不写撤销单', () => {
  it('旧数据不动；只放宽转记的那一种；重复执行；回滚、再升级；有数据时回滚中止', async () => {
    await schemaWhere(sql, (f) => f !== UP && f !== VALIDATE);
    const old = await shape();

    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk1141', '收银', 'clerk', 'x') RETURNING id`;
    const by = staff!.id;
    const [member] = await sql<{ id: number }[]>`INSERT INTO members (member_no, name, phone, created_by) VALUES ('V1141', '合成会员', '19900001141', ${by}) RETURNING id`;
    const [tag] = await sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES ('U1141', 'male', 'normal') RETURNING id`;
    const [bill] = await sql<{ id: number }[]>`INSERT INTO bills (bill_no, kind, business_date, opened_at) VALUES ('ZD-U-1141', 'visit', current_date, now()) RETURNING id`;
    const [visit] = await sql<{ id: number }[]>`
      INSERT INTO visits (visit_no, bill_id, tag_id, zone, business_date, checked_in_at, checked_in_by, checkin_key)
      VALUES ('LF-U-1141', ${bill!.id}, ${tag!.id}, 'male', current_date, now(), ${by}, ${randomUUID()}) RETURNING id`;
    const [co] = await sql<{ id: number }[]>`
      INSERT INTO checkouts (checkout_no, client_key, total_amount, paid_amount, business_date, operator_id, created_at) VALUES ('JZ-U-1141', ${randomUUID()}, 100, 100, '2026-12-25', ${by}, now()) RETURNING id`;
    let n = 0;
    /** 一笔储值预付：离场时扣的那张消费单 + 押着的一行 */
    const deposit = async (carried: boolean) => {
      n += 1;
      const [k] = await sql<{ id: number }[]>`
        INSERT INTO consumptions (doc_no, member_id, total_amount, principal_amount, bonus_amount, deduction_rule, business_date, operator_id)
        VALUES (${`XF-U-${n}`}, ${member!.id}, 8700, 8700, 0, 'principal_first', '2026-12-25', ${by}) RETURNING id`;
      const [d] = await sql<{ id: number }[]>`
        INSERT INTO tag_deposits (deposit_no, visit_id, method, amount, member_id, consumption_id, reason, client_key, business_date, staff_id, kind, carried)
        VALUES (${`YJ-U-${n}`}, ${visit!.id}, 'wallet', 8700, ${member!.id}, ${k!.id}, '预付当前消费', ${randomUUID()}, '2026-12-25', ${by}, 'current_bill_prepay', ${carried}) RETURNING id`;
      return { id: d!.id, consumption: k!.id };
    };
    const reversal = async (d: { consumption: number }) =>
      (
        await sql<{ id: number }[]>`
          INSERT INTO reversals (doc_no, consumption_id, member_id, principal_amount, bonus_amount, reason, business_date, operator_id)
          VALUES (${`CX-U-${d.consumption}`}, ${d.consumption}, ${member!.id}, 8700, 0, '退手牌押金', '2026-12-25', ${by}) RETURNING id`
      )[0]!.id;
    /** 退一笔：kind 怎么退的，withReversal 带不带撤销单（结账时退的写结账单） */
    const refund = async (d: { id: number; consumption: number }, kind: 'manual' | 'checkout' | 'cancel', withReversal: boolean) =>
      sql`UPDATE tag_deposits SET status = 'refunded', refund_kind = ${kind}, refund_business_date = '2026-12-25', refunded_at = now(), refunded_by = ${by},
                 refund_reversal_id = ${withReversal ? await reversal(d) : null}, checkout_id = ${kind === 'checkout' ? co!.id : null} WHERE id = ${d.id}`;

    // 升级以前：一笔押着、一笔已经退回原卡；转记的没有撤销单存不进去
    const held = await deposit(false);
    await refund(await deposit(false), 'checkout', true);
    const mine = await deposit(true);
    await expect(refund(mine, 'checkout', false)).rejects.toThrow(/tag_deposits_check2/);

    expect(await migrate(sql)).toEqual([UP, VALIDATE]);
    const up = await shape();
    expect(up.cons).toHaveLength(old.cons.length);
    expect(up.cons.filter((c) => c.includes('tag_deposits_reversal_chk true'))).toHaveLength(1);
    expect(up.cons.some((c) => c.startsWith('tag_deposits_check2 '))).toBe(false);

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
    // 原约束不在、新约束也不在：停下来，不当没事
    await sql`ALTER TABLE tag_deposits DROP CONSTRAINT tag_deposits_check2`;
    await expect(sql.unsafe(await fileOf('../src/server/migrations', UP))).rejects.toThrow(/先核对库结构/);
    await sql`ALTER TABLE tag_deposits ADD CONSTRAINT tag_deposits_check2 CHECK (method <> 'wallet' OR (status = 'refunded') = (refund_reversal_id IS NOT NULL))`;
    expect(await migrate(sql)).toEqual([UP, VALIDATE]);
    expect(await shape()).toEqual(up);

    // 普通的储值预付照旧：退了一定要有撤销单（结账时、单独退、撤销来访都一样）
    for (const kind of ['manual', 'checkout', 'cancel'] as const) await expect(refund(held, kind, false), kind).rejects.toThrow(/tag_deposits_reversal_chk/);
    // 转记的只有「结账时」能没有撤销单；单独退、撤销来访时退的照旧要有
    for (const kind of ['manual', 'cancel'] as const) await expect(refund(mine, kind, false), kind).rejects.toThrow(/tag_deposits_reversal_chk/);
    // 没退的不许有撤销单（保护触发器先拦，关掉它看约束）
    await sql`ALTER TABLE tag_deposits DISABLE TRIGGER tag_deposits_guard`;
    const [r] = [await reversal(mine)];
    await expect(sql`UPDATE tag_deposits SET refund_reversal_id = ${r} WHERE id = ${mine.id}`).rejects.toThrow(/tag_deposits_reversal_chk/);
    await sql`ALTER TABLE tag_deposits ENABLE TRIGGER tag_deposits_guard`;
    // 应收不够抵、整笔放掉的：结账时退，照旧带撤销单
    await refund(await deposit(true), 'checkout', true);
    await refund(held, 'manual', true);
    // 还押着转记的、已经放掉的都不挡回滚
    await rollback(VALIDATE);
    await rollback(UP);
    expect(await migrate(sql)).toEqual([UP, VALIDATE]);

    // 转到结账单的：没有撤销单，存得进；有了它回滚中止、约束不动
    await refund(await deposit(true), 'checkout', false);
    await rollback(VALIDATE);
    await expect(rollback(UP)).rejects.toThrow(/转到结账单的预付/);
    expect((await shape()).cons).toEqual(up.cons);
  });
});

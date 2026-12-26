// 迁移 682、683（团员结账抹零，店主 2026-12-14 验收 CX95）升级与回滚：
//   · 升级前就押着的预付升级后 round_off 为 0（最后结账不多抹）；CHECK 校验得过，负数拒绝；
//   · 回滚（先 683 再 682）把列连约束一起删掉，再升级一次照样能跑；
//   · 还押着、记了抹零的团员预付时回滚中止，不动数据（删了主手牌最后结账会多付那几分）。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const UP = '682_team_leave_round_off.sql';
const VALIDATE = '683_team_leave_round_off_validate.sql';
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
const sql = upgradeSql();

const rollback = async (file: string) => sql.unsafe(await readFile(new URL(file.replace('.sql', '.down.sql'), ROLLBACK), 'utf8'));
const column = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'tag_deposits' AND column_name = 'round_off'`)[0]!.n;

describe('迁移 682、683 · 团员结账抹零', () => {
  it('旧预付升级后为 0、负数拒绝；回滚删列、再升级能跑；押着记了抹零的预付时回滚中止', async () => {
    await schemaWhere(sql, (f) => f !== UP && f !== VALIDATE);
    expect(await column()).toBe(0);

    // 升级前就押着的一笔团员预付
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk682', '收银', 'clerk', 'x') RETURNING id`;
    const [tag] = await sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES ('U682', 'male', 'normal') RETURNING id`;
    const [bill] = await sql<{ id: number }[]>`INSERT INTO bills (bill_no, kind, business_date, opened_at) VALUES ('ZD-U-682', 'visit', current_date, now()) RETURNING id`;
    const [visit] = await sql<{ id: number }[]>`
      INSERT INTO visits (visit_no, bill_id, tag_id, zone, business_date, checked_in_at, checked_in_by, checkin_key)
      VALUES ('LF-U-682', ${bill!.id}, ${tag!.id}, 'male', current_date, now(), ${staff!.id}, ${randomUUID()}) RETURNING id`;
    const deposit = (no: string, roundOff?: number) =>
      roundOff === undefined
        ? sql`
          INSERT INTO tag_deposits (deposit_no, visit_id, method, amount, reason, client_key, business_date, staff_id, kind, payer_note)
          VALUES (${no}, ${visit!.id}, 'cash', 1200, '预付当前消费', ${randomUUID()}, current_date, ${staff!.id}, 'current_bill_prepay', '团员离场自付')`
        : sql`
          INSERT INTO tag_deposits (deposit_no, visit_id, method, amount, reason, client_key, business_date, staff_id, kind, payer_note, round_off)
          VALUES (${no}, ${visit!.id}, 'cash', 1200, '预付当前消费', ${randomUUID()}, current_date, ${staff!.id}, 'current_bill_prepay', '团员离场自付', ${roundOff})`;
    await deposit('YJ-U-682-1');

    expect(await migrate(sql)).toEqual([UP, VALIDATE]);
    expect(await sql`SELECT round_off::int AS r FROM tag_deposits WHERE deposit_no = 'YJ-U-682-1'`).toEqual([{ r: 0 }]);
    const [con] = await sql<{ convalidated: boolean }[]>`SELECT convalidated FROM pg_constraint WHERE conname = 'tag_deposits_round_off_chk'`;
    expect(con!.convalidated).toBe(true);
    await expect(deposit('YJ-U-682-BAD', -1)).rejects.toThrow(/tag_deposits_round_off_chk/);

    // 回滚：先 683 再 682，列连约束一起删掉
    await rollback(VALIDATE);
    await rollback(UP);
    expect(await column()).toBe(0);
    expect((await sql`SELECT 1 FROM schema_migrations WHERE version IN (${UP}, ${VALIDATE})`).length).toBe(0);

    // 再升级一次照样能跑；押着、记了抹零的预付时回滚中止，列还在
    expect(await migrate(sql)).toEqual([UP, VALIDATE]);
    await deposit('YJ-U-682-2', 10);
    await rollback(VALIDATE);
    await expect(rollback(UP)).rejects.toThrow(/还有押着、记了团员结账抹零的预付/);
    expect(await column()).toBe(1);
    // 退掉以后能回滚
    await sql`UPDATE tag_deposits SET status = 'refunded', refund_kind = 'manual', refund_business_date = current_date, refunded_at = now(), refunded_by = ${staff!.id} WHERE deposit_no = 'YJ-U-682-2'`;
    await rollback(UP);
    expect(await column()).toBe(0);
  });
});

// 迁移 931、932（收银台改版 CX56，docs/CASHIER_REVAMP.md 第 8 节）升级：扫码收款原路退款「线下已退」记下怎么退的、现金从哪个钱箱拿的。
//   · 升级前的线下已退两列都空，约束校验得过（932 VALIDATE 不报错），之后照旧不能改；
//   · 升级后失败的改成线下已退可以带方式与钱箱；不是线下已退的不能带方式，不是现金的不能带钱箱，钱箱要是真的班次；
//   · 线下已退以后方式、钱箱、说明都不能改；原来的守卫（单号金额不能改、状态只能按顺序变、不能删）照旧。
// 拦的是：迁移把旧的线下已退判成违反约束（升级失败），或改写守卫时把原来的检查丢了。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

const FILE = '931_pay_refund_offline_method.sql';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 931、932 · 线下已退记方式与钱箱', () => {
  it('旧的线下已退照旧（两列空、约束校验得过、不能改）；新登记的能带方式与钱箱；约束与守卫都在', async () => {
    await schemaBefore(sql, FILE);
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_duty', '值班经理', 'duty_manager', 'x') RETURNING id`;
    const [shift] = await sql<{ id: number }[]>`
      INSERT INTO shifts (shift_no, staff_id, business_date, started_at, opening_cash) VALUES ('BC-931', ${staff!.id}, current_date, now(), 0) RETURNING id`;
    const [tx] = await sql<{ id: number }[]>`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id)
      VALUES ('YZP931UPGRADE', 'wechat', 'mock', 'checkout', 3000, ${randomUUID()}, 'u931', ${staff!.id}) RETURNING id`;
    const refund = async (no: string, status: string, note: string | null = null) =>
      Number(
        (
          await sql<{ id: number }[]>`
            INSERT INTO pay_refunds (tx_id, out_refund_no, amount_cents, reason, status, offline_note, staff_id)
            VALUES (${tx!.id}, ${no}, 1000, '扫错了', ${status}, ${note}, ${staff!.id}) RETURNING id`
        )[0]!.id,
      );
    const oldOffline = await refund('YZR931OLD01', 'offline', '商户后台退了');
    const failed = await refund('YZR931FAIL1', 'failed');
    const pending = await refund('YZR931PEND1', 'pending');

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const cons = await sql<{ conname: string; convalidated: boolean }[]>`
      SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'pay_refunds'::regclass AND conname IN ('pay_refunds_offline_method_check', 'pay_refunds_offline_shift_check', 'pay_refunds_offline_shift_fk') ORDER BY conname`;
    expect(cons).toEqual([
      { conname: 'pay_refunds_offline_method_check', convalidated: true },
      { conname: 'pay_refunds_offline_shift_check', convalidated: true },
      { conname: 'pay_refunds_offline_shift_fk', convalidated: true },
    ]);
    const [old] = await sql<{ offlineMethod: string | null; offlineShiftId: number | null }[]>`SELECT offline_method, offline_shift_id FROM pay_refunds WHERE id = ${oldOffline}`;
    expect(old).toEqual({ offlineMethod: null, offlineShiftId: null });
    // 旧的线下已退不能补方式（登记以后不改）
    await expect(sql`UPDATE pay_refunds SET offline_method = 'cash' WHERE id = ${oldOffline}`).rejects.toThrow(/线下已退的方式/);

    // 不是线下已退的不能带方式；不是现金的不能带钱箱；钱箱要是真的班次
    await expect(sql`UPDATE pay_refunds SET offline_method = 'cash' WHERE id = ${pending}`).rejects.toThrow(/pay_refunds_offline_method_check/);
    await expect(sql`UPDATE pay_refunds SET status = 'offline', offline_note = '转回', offline_method = 'card' WHERE id = ${failed}`).rejects.toThrow(/pay_refunds_offline_method_check/);
    await expect(sql`UPDATE pay_refunds SET status = 'offline', offline_note = '转回', offline_method = 'wechat', offline_shift_id = ${shift!.id} WHERE id = ${failed}`).rejects.toThrow(
      /pay_refunds_offline_shift_check/,
    );
    await expect(sql`UPDATE pay_refunds SET status = 'offline', offline_note = '现金退', offline_method = 'cash', offline_shift_id = 999999 WHERE id = ${failed}`).rejects.toThrow(
      /pay_refunds_offline_shift_fk/,
    );
    await sql`UPDATE pay_refunds SET status = 'offline', offline_note = '现金退', offline_method = 'cash', offline_shift_id = ${shift!.id} WHERE id = ${failed}`;
    await expect(sql`UPDATE pay_refunds SET offline_shift_id = NULL, offline_method = 'other' WHERE id = ${failed}`).rejects.toThrow(/线下已退的方式/);
    await expect(sql`UPDATE pay_refunds SET offline_note = '改个说明' WHERE id = ${failed}`).rejects.toThrow(/线下已退的方式/);

    // 原来的守卫照旧
    await expect(sql`UPDATE pay_refunds SET amount_cents = 500 WHERE id = ${pending}`).rejects.toThrow(/单号、金额、原因不能改/);
    await expect(sql`UPDATE pay_refunds SET status = 'offline', offline_note = '直接线下' WHERE id = ${pending}`).rejects.toThrow(/状态不能这样改/);
    await expect(sql`DELETE FROM pay_refunds WHERE id = ${pending}`).rejects.toThrow(/不能删除/);
  });
});

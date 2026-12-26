// 迁移 943、944（团员结账离场也能扫码收，店主 2026-12-13 CX89）升级与回滚：
//   · 三条 CHECK 在升级前的表达式上只追加（原来的几种照旧、别的照旧拒绝），944 校验得过；
//   · 回滚（先 944 再 943）把三条约束、两列注释换回升级前的样子，再升级一次照样能跑；
//   · 已经有被团员结账离场用掉的扫码收款时回滚中止，不动数据。
// 拦的是：照旧名单重建约束把别的迁移加的类型冲掉、回滚换不回原样、有数据时回滚把记录弄成违反约束。

import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const UP = '943_pay_tx_team_leave.sql';
const VALIDATE = '944_pay_tx_team_leave_validate.sql';
// 之后改同两条约束、同两列注释的迁移（956、957 外出收预付扫码，AW3）：照真实的先后跟在 943、944 后面升、倒着回滚。
// 不这样的话它们先于 943 跑，「升级前」的注释就成了 956 写的，943 的回滚照规矩换回 943 之前的注释，两边对不上
const LATER = ['956_pay_tx_away_lock.sql', '957_pay_tx_away_lock_validate.sql'];
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
const sql = upgradeSql();

/** 三条约束与两列注释此刻的样子 */
const shape = async () => {
  const cons = await sql<{ conname: string; def: string; convalidated: boolean }[]>`
    SELECT conname, pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint
    WHERE conname IN ('pay_transactions_consumed_kind_check', 'pay_tx_events_kind_check', 'tag_deposits_pay_tx_chk') ORDER BY conname`;
  const notes = await sql<{ col: string; note: string | null }[]>`
    SELECT c.relname || '.' || a.attname AS col, col_description(c.oid, a.attnum) AS note
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE (c.relname, a.attname) IN (('pay_transactions', 'consumed_kind'), ('tag_deposits', 'pay_tx_id')) ORDER BY 1`;
  return { cons, notes };
};
const rollback = async (file: string) => sql.unsafe(await readFile(new URL(file.replace('.sql', '.down.sql'), ROLLBACK), 'utf8'));

describe('迁移 943、944 · 团员结账离场扫码收', () => {
  it('只追加、校验得过；回滚换回原样；再升级照样能跑；有被离场用掉的扫码时回滚中止', async () => {
    await schemaWhere(sql, (f) => f !== UP && f !== VALIDATE && !LATER.includes(f));
    const before = await shape();
    expect(before.cons.map((c) => c.conname)).toEqual(['pay_transactions_consumed_kind_check', 'pay_tx_events_kind_check', 'tag_deposits_pay_tx_chk']);
    expect(before.cons.some((c) => c.def.includes('team_leave'))).toBe(false);

    expect(await migrate(sql)).toEqual([UP, VALIDATE, ...LATER]);
    const after = await shape();
    for (const [i, c] of after.cons.entries()) {
      expect(c.convalidated, c.conname).toBe(true);
      // 原来的表达式还在里面（只追加）
      const old = before.cons[i]!.def.replace(/^CHECK \(\(?|\)?\)$/g, '');
      expect(c.def, c.conname).toContain(old.slice(0, 40));
    }
    expect(after.cons[0]!.def).toContain("'team_leave'");
    expect(after.cons[1]!.def).toContain("'team_leave'");
    expect(after.cons[2]!.def).toContain('current_bill_prepay');
    expect(after.notes.every((n) => n.note?.includes('团员结账离场'))).toBe(true);
    // 后面的迁移照旧只追加：943 加的 team_leave 还在
    expect(after.cons[0]!.def).toContain("'away_lock'");

    // 原来的几种照旧，别的照旧拒绝
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk943', '收银', 'clerk', 'x') RETURNING id`;
    const insert = (no: string, kind: string | null) => sql`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id, status, provider_trade_no, consumed_kind, consumed_id, paid_at)
      VALUES (${no}, 'wechat', 'mock', 'checkout', 3000, ${randomUUID()}, 'u943', ${staff!.id}, 'paid', ${`T${no}`}, ${kind}, ${kind ? 1 : null}, now())`;
    await insert('YZP943OK01', 'checkout');
    await expect(insert('YZP943BAD1', 'refund')).rejects.toThrow(/pay_transactions_consumed_kind_check/);

    // 回滚：先倒着回滚后面的（957、956），再 944、943，三条约束、两列注释换回升级前
    for (const f of [...LATER].reverse()) await rollback(f);
    await rollback(VALIDATE);
    await rollback(UP);
    expect(await shape()).toEqual(before);
    expect((await sql`SELECT 1 FROM schema_migrations WHERE version IN (${UP}, ${VALIDATE})`).length).toBe(0);
    await expect(insert('YZP943BAD2', 'team_leave')).rejects.toThrow(/pay_transactions_consumed_kind_check/);

    // 再升级一次照样能跑；有被团员结账离场用掉的扫码收款时回滚中止，不动约束
    expect(await migrate(sql)).toEqual([UP, VALIDATE, ...LATER]);
    await insert('YZP943TL01', 'team_leave');
    for (const f of [...LATER].reverse()) await rollback(f);
    await rollback(VALIDATE);
    await expect(rollback(UP)).rejects.toThrow(/已经有被团员结账离场用掉的扫码收款/);
    expect((await shape()).cons[0]!.def).toContain("'team_leave'");
  });
});

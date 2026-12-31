// 迁移 1189、1190（亮会员码结账，店主 2026-12-30 LM1–LM14）：新表 wallet_pay_proofs（储值付款的当场凭证），
// 授权用途约束读出当时的再 OR 上 wallet_pay（没带手机也没带卡时值班经理授权用储值）。升级、回滚都不动别的用途：
//   · 补跑只加一张表、只放宽这一条约束，已有的授权照旧成立，约束校验过；代码里登记的每一种用途都能写进去，没登记的照样拦；
//   · 回滚脚本（先 1190、再 1189）去掉这张表；还没有这种授权时把约束收回原样，迁移记录去掉，能再升级回来。
// 全部是合成数据。

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { GRANT_PURPOSES } from '../src/shared/grants';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const FILES = ['1189_wallet_pay_proofs.sql', '1190_wallet_pay_proofs_validate.sql'];
const DOWN = ['1190_wallet_pay_proofs_validate', '1189_wallet_pay_proofs'];
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
const sql = upgradeSql();

const purposeCheck = async () =>
  (
    await sql<{ expression: string; validated: boolean }[]>`
      SELECT pg_get_expr(conbin, conrelid) AS expression, convalidated AS validated FROM pg_constraint
      WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check'`
  )[0]!;
const hasTable = async () => (await sql<{ t: string | null }[]>`SELECT to_regclass('wallet_pay_proofs')::text AS t`)[0]!.t !== null;
const rollback = async () => {
  for (const m of DOWN) await sql.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
};

describe('迁移 1189、1190 · 储值付款的当场凭证', () => {
  // 拦的缺陷：按旧名单重建授权用途约束，冲掉别人加的那几种；回滚收不回原样、或把别人的用途一起去掉；新约束没校验
  it('旧库后补：加一张表、只放宽这一条授权用途，都校验过；回滚收回原样，能再升级回来', async () => {
    await schemaWhere(sql, (f) => !FILES.includes(f));
    const before = await purposeCheck();
    expect(before.expression).not.toContain('wallet_pay');
    expect(await hasTable()).toBe(false);
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk1189', '收银', 'clerk', 'x') RETURNING id`;
    const [approver] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_duty1189', '值班', 'duty_manager', 'x') RETURNING id`;
    const insert = (purpose: string) => sql`
      INSERT INTO auth_grants (purpose, requested_by, approved_by, scope, expires_at)
      VALUES (${purpose}, ${staff!.id}, ${approver!.id}, '{}'::jsonb, now() + interval '5 minutes')`;
    // 升级前已有的授权（后加的几种）
    for (const p of ['member_attach', 'pay_tx_reuse', 'room_over_capacity', 'pay_conflict']) await insert(p);
    await expect(insert('wallet_pay')).rejects.toThrow(/auth_grants_purpose_check/);

    expect(await migrate(sql)).toEqual(FILES);
    const after = await purposeCheck();
    expect(after.validated).toBe(true);
    expect(after.expression).toContain('wallet_pay');
    expect(after.expression).toContain('room_over_capacity');
    expect(await hasTable()).toBe(true);
    expect(await sql`SELECT conname FROM pg_constraint WHERE conrelid = 'wallet_pay_proofs'::regclass AND NOT convalidated`).toEqual([]);

    // 回滚：还没有这种授权，约束收回原样，表去掉
    await rollback();
    expect((await purposeCheck()).expression).toBe(before.expression);
    expect(await hasTable()).toBe(false);
    await expect(insert('wallet_pay')).rejects.toThrow(/auth_grants_purpose_check/);
    await insert('member_attach');
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql(FILES)}`).toEqual([]);

    // 再升级回来：所有登记的用途都写得进，没登记的拦
    expect(await migrate(sql)).toEqual(FILES);
    expect((await purposeCheck()).validated).toBe(true);
    for (const p of GRANT_PURPOSES) await insert(p);
    await expect(insert('no_such_purpose')).rejects.toThrow(/auth_grants_purpose_check/);

    // 有这种授权时回滚不收窄约束（授权留作审计证据），只去掉表与迁移记录
    await rollback();
    expect((await purposeCheck()).expression).toContain('wallet_pay');
    expect(await hasTable()).toBe(false);
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql(FILES)}`).toEqual([]);
  });
});

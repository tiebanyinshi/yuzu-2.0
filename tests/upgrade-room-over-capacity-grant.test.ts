// 迁移 1077、1078（防并发第一期 BK8）：授权用途约束读出当时的再 OR 上 room_over_capacity（钟房选房间超员放行的当场授权）。
// 升级、回滚都不动别的用途：
//   · 补跑只放宽这一条约束，已有的授权照旧成立，约束校验过；代码里登记的每一种用途都能写进去，没登记的照样拦；
//   · 回滚脚本（先 1078、再 1077）在还没有这种授权时把约束收回原样（新用途写不进去、别的照旧），迁移记录去掉，能再升级回来。
// 全部是合成数据。

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { GRANT_PURPOSES } from '../src/shared/grants';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const FILES = ['1077_room_over_capacity_grant.sql', '1078_room_over_capacity_grant_validate.sql'];
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
const sql = upgradeSql();

const purposeCheck = async () =>
  (
    await sql<{ expression: string; validated: boolean }[]>`
      SELECT pg_get_expr(conbin, conrelid) AS expression, convalidated AS validated FROM pg_constraint
      WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check'`
  )[0]!;

describe('迁移 1077、1078 · 钟房选房间超员放行的授权用途', () => {
  // 拦的缺陷：按旧名单重建授权用途约束，冲掉别人加的那几种；回滚收不回原样、或把别人的用途一起去掉
  it('旧库后补：只放宽这一条、校验过，所有登记的用途都写得进；回滚收回原样，能再升级回来', async () => {
    await schemaWhere(sql, (f) => !FILES.includes(f));
    const before = await purposeCheck();
    expect(before.expression).not.toContain('room_over_capacity');
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk1077', '收银', 'clerk', 'x') RETURNING id`;
    const [approver] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_duty1077', '值班', 'duty_manager', 'x') RETURNING id`;
    const insert = (purpose: string) => sql`
      INSERT INTO auth_grants (purpose, requested_by, approved_by, scope, expires_at)
      VALUES (${purpose}, ${staff!.id}, ${approver!.id}, '{}'::jsonb, now() + interval '5 minutes')`;
    // 升级前已有的授权（后加的几种）
    for (const p of ['member_detach', 'pay_tx_reuse', 'ticket_line_discount', 'bill_unlock']) await insert(p);
    await expect(insert('room_over_capacity')).rejects.toThrow(/auth_grants_purpose_check/);

    expect(await migrate(sql)).toEqual(FILES);
    const after = await purposeCheck();
    expect(after.validated).toBe(true);
    expect(after.expression).toContain('room_over_capacity');
    expect(after.expression).toContain('member_detach');

    // 回滚：还没有这种授权，约束收回原样
    for (const m of ['1078_room_over_capacity_grant_validate', '1077_room_over_capacity_grant']) await sql.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
    expect((await purposeCheck()).expression).toBe(before.expression);
    await expect(insert('room_over_capacity')).rejects.toThrow(/auth_grants_purpose_check/);
    await insert('member_detach');
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql(FILES)}`).toEqual([]);

    // 再升级回来：所有登记的用途都写得进，没登记的拦
    expect(await migrate(sql)).toEqual(FILES);
    expect((await purposeCheck()).validated).toBe(true);
    for (const p of GRANT_PURPOSES) await insert(p);
    await expect(insert('no_such_purpose')).rejects.toThrow(/auth_grants_purpose_check/);

    // 有这种授权时回滚不收窄约束（授权留作审计证据），只去掉迁移记录
    for (const m of ['1078_room_over_capacity_grant_validate', '1077_room_over_capacity_grant']) await sql.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
    expect((await purposeCheck()).expression).toContain('room_over_capacity');
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql(FILES)}`).toEqual([]);
  });
});

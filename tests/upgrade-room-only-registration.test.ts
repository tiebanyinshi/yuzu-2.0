// 迁移 1006–1007（房间价格表 5e-2b，JG6、FJ52）升级：登记单加「只开房」种类 room。
//   · 升级前的两条约束（种类、要么有钟单要么候排）都是在当时的表达式上「或」上 room，不是照旧名单重建：
//     旧的几种（普通、括单、补单、休息）照旧放行，休息照旧不用钟单；
//   · 两条约束都 VALIDATE 过（已有的行都合）；
//   · 回滚脚本：有只开房的登记单时中止（不在这里跑，docs/rollback/1006_room_only_registration.down.sql 开头的核对）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, TEST_DB } from './helpers';

let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const defs = () =>
  sql<{ name: string; def: string; validated: boolean }[]>`
    SELECT conname AS name, pg_get_constraintdef(oid) AS def, convalidated AS validated FROM pg_constraint
    WHERE conrelid = 'room_registrations'::regclass AND conname IN ('room_registrations_kind_check', 'room_registrations_session_or_pending') ORDER BY conname`;

describe('迁移 1006 · 登记单加「只开房」', () => {
  it('两条约束在原表达式上加 room、旧的照旧放行，都已 VALIDATE', async () => {
    await schemaBefore(sql, '1006_room_only_registration.sql');
    const before = await defs();
    expect(before.map((d) => d.def.includes("'room'"))).toEqual([false, false]);
    expect(await migrate(sql)).toEqual(migrationsFrom('1006_room_only_registration.sql'));
    const after = await defs();
    for (const d of after) {
      expect(d.validated, d.name).toBe(true);
      expect(d.def, d.name).toContain("'room'");
    }
    const kind = after.find((d) => d.name === 'room_registrations_kind_check')!.def;
    for (const k of ['normal', 'bracket', 'backfill', 'rest', 'room']) expect(kind).toContain(`'${k}'`);
    // 原来「要么有钟单、要么候排、要么休息」的几种情况都还在
    const filled = after.find((d) => d.name === 'room_registrations_session_or_pending')!.def;
    for (const part of ['session_id IS NOT NULL', 'pending_item_id IS NOT NULL', "'rest'"]) expect(filled).toContain(part);
  });
});

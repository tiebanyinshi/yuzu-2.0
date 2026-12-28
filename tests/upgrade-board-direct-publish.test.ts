// 迁移 1177、1178（数据管理中心去掉复核二审，改为一步直接发布）升级与回滚：
//   · 升级前已存在的 submit 待复核与双人 publish 历史行原样保留；
//   · 升级后允许 publish 无 target_id 直接发布（actor_id = author_id），并允许本人发布历史待复核与本人回退；
//   · 非法状态（如 reject/withdraw/restore 无 target_id、直接发布 actor_id <> author_id）仍被数据库约束拦截；
//   · 无新形态数据时回滚（先 1178 再 1177）还原原约束与表/列注释，再升级照常通过；已有直发或本人发布记录时回滚中止保护数据。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate, splitSimpleStatements } from '../src/server/migrate';
import { schemaWhere, TEST_DB } from './helpers';
import { UPGRADE_TEST_TIMEOUT } from './upgrade-timeout';

const UP = '1177_board_direct_publish.sql';
const VALIDATE = '1178_board_direct_publish_validate.sql';
let sql: Sql;

const fileOf = (dir: string, f: string) => readFile(new URL(`${dir}/${f}`, import.meta.url), 'utf8');
const rollback = async (f: string) => {
  const text = (await fileOf('../docs/rollback', f.replace('.sql', '.down.sql'))).replace(/^(BEGIN|COMMIT);$/gm, '');
  await sql.begin((tx) => tx.unsafe(text));
};

const shape = async () => ({
  cons: (
    await sql<{ c: string }[]>`
      SELECT conname || ' ' || convalidated || ' ' || pg_get_constraintdef(oid) AS c
      FROM pg_constraint WHERE conrelid = 'board_releases'::regclass ORDER BY 1`
  ).map((r) => r.c),
  tableComment: (await sql<{ c: string | null }[]>`SELECT obj_description('board_releases'::regclass, 'pg_class') AS c`)[0]!.c,
  colComments: (
    await sql<{ c: string }[]>`
      SELECT attname || ' ' || coalesce(col_description(attrelid, attnum), '') AS c FROM pg_attribute
      WHERE attrelid = 'board_releases'::regclass AND attname IN ('target_id', 'author_id') ORDER BY 1`
  ).map((r) => r.c),
});

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 1177、1178 · 数据管理中心去掉复核二审改为一步直接发布', () => {
  it(
    '旧数据不动；放宽直接发布与本人发布/回退；重复执行；回滚与保护',
    async () => {
      await schemaWhere(sql, (f) => f !== UP && f !== VALIDATE);
      const old = await shape();

      const [staff1] = await sql<{ id: number }[]>`
        INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_board_1177_a', '财务甲', 'owner', 'x') RETURNING id`;
      const [staff2] = await sql<{ id: number }[]>`
        INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_board_1177_b', '财务乙', 'backoffice', 'x') RETURNING id`;
      const a = staff1!.id;
      const b = staff2!.id;
      const summary = { revenue: 10000, visits: 2, orders: 1 };

      const insertRow = (p: { day: string; action: string; targetId: number | null; actorId: number; authorId: number; note?: string }) =>
        sql<{ id: number }[]>`
          INSERT INTO board_releases (business_date, action, target_id, actor_id, author_id, note, evidence, settlement_rev, summary, source_digest, client_key, request_hash)
          VALUES (${p.day}, ${p.action}, ${p.targetId}, ${p.actorId}, ${p.authorId}, ${p.note ?? '测试备注'}, '外部凭据', NULL, ${sql.json(summary)}, ${randomUUID()}, ${randomUUID()}::uuid, ${randomUUID()})
          RETURNING id`;

      // 升级前：历史二审数据与未处理 submit 可写入，直接发布与本人发布被旧约束拦住
      const [s1] = await insertRow({ day: '2026-12-20', action: 'submit', targetId: null, actorId: a, authorId: a });
      await insertRow({ day: '2026-12-20', action: 'publish', targetId: s1!.id, actorId: b, authorId: a });
      const [pendingLegacy] = await insertRow({ day: '2026-12-22', action: 'submit', targetId: null, actorId: a, authorId: a });
      await expect(insertRow({ day: '2026-12-21', action: 'publish', targetId: null, actorId: a, authorId: a })).rejects.toThrow(/board_state/);
      await expect(insertRow({ day: '2026-12-22', action: 'publish', targetId: pendingLegacy!.id, actorId: a, authorId: a })).rejects.toThrow(/board_state/);

      // 执行升级
      expect(await migrate(sql)).toEqual([UP, VALIDATE]);
      const up = await shape();
      expect(up.cons.some((c) => c.startsWith('board_state true '))).toBe(true);
      expect(up.tableComment).toContain('预检后直接发布');

      // 迁移原文再跑一遍幂等且结构一致
      await sql.unsafe(await fileOf('../src/server/migrations', UP));
      for (const s of splitSimpleStatements(await fileOf('../src/server/migrations', VALIDATE))) await sql.unsafe(s);
      expect(await shape()).toEqual(up);
      expect(await migrate(sql)).toEqual([]);

      // 尚未写入直发/本人发布记录时，可干净回滚回原约束和原注释，再升级照常生效
      await rollback(VALIDATE);
      await rollback(UP);
      expect(await shape()).toEqual(old);
      expect(await sql`SELECT 1 FROM schema_migrations WHERE version IN (${UP}, ${VALIDATE})`).toHaveLength(0);
      expect(await migrate(sql)).toEqual([UP, VALIDATE]);
      expect(await shape()).toEqual(up);

      // 升级后非法形态依然被拦截
      await expect(insertRow({ day: '2026-12-23', action: 'reject', targetId: null, actorId: a, authorId: a })).rejects.toThrow(/board_state/);
      await expect(insertRow({ day: '2026-12-23', action: 'withdraw', targetId: null, actorId: a, authorId: a })).rejects.toThrow(/board_state/);
      await expect(insertRow({ day: '2026-12-23', action: 'restore', targetId: null, actorId: a, authorId: a })).rejects.toThrow(/board_state/);
      await expect(insertRow({ day: '2026-12-23', action: 'publish', targetId: null, actorId: b, authorId: a })).rejects.toThrow(/board_state/);

      // 升级后合法形态：本人发布历史待复核、直接发布、本人回退均成功
      const [selfPubLegacy] = await insertRow({ day: '2026-12-22', action: 'publish', targetId: pendingLegacy!.id, actorId: a, authorId: a });
      const [directPub] = await insertRow({ day: '2026-12-23', action: 'publish', targetId: null, actorId: a, authorId: a });
      const [selfRestore] = await insertRow({ day: '2026-12-23', action: 'restore', targetId: directPub!.id, actorId: a, authorId: a });
      expect(selfPubLegacy!.id).toBeGreaterThan(pendingLegacy!.id);
      expect(selfRestore!.id).toBeGreaterThan(directPub!.id);

      // 已有直发/本人发布记录时，回滚中止并保持约束完好
      await rollback(VALIDATE);
      await expect(rollback(UP)).rejects.toThrow(/已有直接发布或本人发布\/回退的看板记录/);
      expect((await shape()).cons).toEqual(up.cons);
    },
    UPGRADE_TEST_TIMEOUT,
  );
});

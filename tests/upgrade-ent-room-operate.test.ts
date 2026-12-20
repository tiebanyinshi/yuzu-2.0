// 迁移 1024（店主 2026-12-18 RF135「只给娱乐部」）：娱乐部开轰趴房、棋牌房这些开单即占用的房。
// 升级、回滚、再升级：只给娱乐部两个岗位加「客房入住、退房」，康美部不加；店主改过的别的权限、1024 以后另加的不动；日志只记加上的。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaWhere, TEST_DB } from './helpers';

const FILE = '1024_ent_room_operate.sql';
const NOTE = '娱乐部开开单即占用的房（店主 2026-12-18 RF135，迁移 1024）';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

async function rollback() {
  const text = await readFile(new URL('../docs/rollback/1024_ent_room_operate.down.sql', import.meta.url), 'utf8');
  const conn = await sql.reserve();
  try {
    await conn.unsafe(text);
  } finally {
    conn.release();
  }
}

/** 有「客房入住、退房」的娱乐部、康美部岗位（前厅、总经办本来就有，不看） */
const holders = async () =>
  (
    await sql<{ positionKey: string }[]>`
      SELECT position_key FROM position_suggestions
      WHERE permission = 'room.operate' AND (position_key LIKE 'ent.%' OR position_key LIKE 'kangmei.%')
      ORDER BY position_key`
  ).map((r) => r.positionKey);

const logsSince = async (id: number) =>
  (
    await sql<{ positionKey: string; detail: { added: string[]; removed: string[]; note: string } }[]>`
      SELECT position_key, detail FROM position_config_log WHERE id > ${id} AND action = 'suggestions' ORDER BY id`
  ).map((r) => ({ key: r.positionKey, added: r.detail.added, removed: r.detail.removed, note: r.detail.note }));

const lastLogId = async () => (await sql<{ id: number }[]>`SELECT coalesce(max(id), 0)::int AS id FROM position_config_log`)[0]!.id;

describe('迁移 1024 · 娱乐部开开单即占用的房', () => {
  it('补跑 1024：娱乐部两个岗位各加一项、康美部不加；已有的不重复、日志只记加上的；店主改过的别的权限不动；回滚只撤 1024 加的，再升级照样加回', async () => {
    await schemaWhere(sql, (f) => f !== FILE);
    // 升级前：娱乐部没有、康美部没有；前厅本来就有
    expect(await holders()).toEqual([]);
    const [front] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions WHERE position_key = 'front.staff' AND permission = 'room.operate'`;
    expect(front!.n).toBe(1);
    // 店主在「岗位权限」里先去掉了娱乐部员工的一项建议权限（升级不加回来）；娱乐部负责人已经有了（验证不重复加、不记日志）
    await sql`DELETE FROM position_suggestions WHERE position_key = 'ent.staff' AND permission = 'technician.announce'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('ent.lead', 'room.operate')`;
    const [before] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions`;
    const log0 = await lastLogId();

    expect(await migrate(sql)).toEqual([FILE]);

    expect(await holders()).toEqual(['ent.lead', 'ent.staff']);
    const [after] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions`;
    expect(after!.n).toBe(before!.n + 1);
    const [kept] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM position_suggestions WHERE position_key = 'ent.staff' AND permission = 'technician.announce'`;
    expect(kept!.n).toBe(0);
    expect(await logsSince(log0)).toEqual([{ key: 'ent.staff', added: ['room.operate'], removed: [], note: NOTE }]);

    // 回滚：只撤 1024 记过的（娱乐部员工）；负责人 1024 以前就有的不动；1024 以后店主给康美部员工加的也不动
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('kangmei.staff', 'room.operate')`;
    const log1 = await lastLogId();
    await rollback();
    expect(await holders()).toEqual(['ent.lead', 'kangmei.staff']);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    expect(await logsSince(log1)).toEqual([{ key: 'ent.staff', added: [], removed: ['room.operate'], note: '回滚迁移 1024' }]);
    const [frontAfter] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions WHERE position_key = 'front.staff' AND permission = 'room.operate'`;
    expect(frontAfter!.n).toBe(1);

    // 再升级：照样加回，日志照样只记加上的
    await sql`DELETE FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'room.operate'`;
    await sql`DELETE FROM position_suggestions WHERE position_key = 'ent.lead' AND permission = 'room.operate'`;
    const log2 = await lastLogId();
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await holders()).toEqual(['ent.lead', 'ent.staff']);
    expect((await logsSince(log2)).map((l) => [l.key, l.added])).toEqual([
      ['ent.lead', ['room.operate']],
      ['ent.staff', ['room.operate']],
    ]);

    // 第二次回滚：两个都是 1024 加的，都撤
    await rollback();
    expect(await holders()).toEqual([]);
  });
});

// 房内操作升级、回滚、再升级，仅调整点名的岗位，保留其他授权和日志。
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaWhere, TEST_DB } from './helpers';

const FILE = '1019_kangmei_room_sessions.sql';
const NOTE = '康美部在房内操作项目（店主 2026-12-18，迁移 1019）';
let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

async function rollback() {
  const text = await readFile(new URL('../docs/rollback/1019_kangmei_room_sessions.down.sql', import.meta.url), 'utf8');
  const conn = await sql.reserve();
  try {
    await conn.unsafe(text);
  } finally {
    conn.release();
  }
}

const holders = async () => (await sql<{ positionKey: string }[]>`SELECT position_key FROM position_suggestions WHERE permission = 'room.session' ORDER BY position_key`).map((r) => r.positionKey);

const logsSince = async (id: number) =>
  (
    await sql<{ positionKey: string; detail: { added: string[]; removed: string[]; note: string } }[]>`
      SELECT position_key, detail FROM position_config_log WHERE id > ${id} AND action = 'suggestions' ORDER BY id`
  ).map((r) => ({ key: r.positionKey, added: r.detail.added, removed: r.detail.removed, note: r.detail.note }));

const lastLogId = async () => (await sql<{ id: number }[]>`SELECT coalesce(max(id), 0)::int AS id FROM position_config_log`)[0]!.id;

describe('迁移 1019 · 康美部房内项目操作', () => {
  it('补跑 1019：三个岗位各加一项，已有的不重复、日志只记加上的；店主改过的别的权限不动；回滚只撤 1019 加的，再升级照样加回', async () => {
    await schemaWhere(sql, (f) => f !== FILE);
    // 店主在「岗位权限」里先去掉了康美部员工的一项建议权限；总经办已经有「房内项目操作」（只用来验证不重复加、不记日志）
    await sql`DELETE FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'frontdesk.operate'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('gmo', 'room.session')`;
    const [before] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions`;
    const log0 = await lastLogId();

    expect(await migrate(sql)).toEqual([FILE]);

    expect(await holders()).toEqual(['gmo', 'kangmei.lead', 'kangmei.staff']);
    const [after] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions`;
    expect(after!.n).toBe(before!.n + 2);
    const [kept] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'frontdesk.operate'`;
    expect(kept!.n).toBe(0);
    expect(await logsSince(log0)).toEqual([
      { key: 'kangmei.lead', added: ['room.session'], removed: [], note: NOTE },
      { key: 'kangmei.staff', added: ['room.session'], removed: [], note: NOTE },
    ]);

    // 1019 以后店主给前厅员工加了「房内项目操作」：回滚不动它；总经办 1019 以前就有的也不动
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('front.staff', 'room.session')`;
    const log1 = await lastLogId();
    await rollback();
    expect(await holders()).toEqual(['front.staff', 'gmo']);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    expect(await logsSince(log1)).toEqual([
      { key: 'kangmei.lead', added: [], removed: ['room.session'], note: '回滚迁移 1019' },
      { key: 'kangmei.staff', added: [], removed: ['room.session'], note: '回滚迁移 1019' },
    ]);

    // 再升级：照样加回，日志照样只记加上的
    const log2 = await lastLogId();
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await holders()).toEqual(['front.staff', 'gmo', 'kangmei.lead', 'kangmei.staff']);
    expect((await logsSince(log2)).map((l) => [l.key, l.added])).toEqual([
      ['kangmei.lead', ['room.session']],
      ['kangmei.staff', ['room.session']],
    ]);

    // 第二次回滚：结果一样（总经办的仍不在任何一轮 added 里）
    await rollback();
    expect(await holders()).toEqual(['front.staff', 'gmo']);
  });
});

// 迁移 979（康美部用「项目安排」、看平面图，docs/CRM_ROOM_FLOW.md 第 55 节，docs/PENDING_DECISIONS.md RF85 起）升级与回滚：
//   · 979 之后的迁移都已执行过的旧库（门店实际升级时 979 晚于 980 以后的号补跑）补跑 979：
//     康美部负责人、康美部员工、总经办三个岗位各加「项目安排」「看平面图」两项建议权限，别的岗位不加；
//     已经有的不重复加，配置日志只记实际加上的那几项；店主原来在「岗位权限」里改过的别的权限不动；
//   · 回滚只撤 979 自己加的：979 以前就有的、979 以后店主给别的岗位加的都不动；回滚后再升级照样加回。
// 拦的是：升级给别的岗位多了权限、回滚把店主自己加的一并去掉、日志写了没加上的权限。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql, runRollback, positionLogsSince, lastPositionLogId } from './helpers';

const FILE = '979_kangmei_arrange_map.sql';
const NOTE = '康美部用项目安排与平面图（店主 2026-12-15，迁移 979）';
const sql = upgradeSql();

const rollback = () => runRollback(sql, '979_kangmei_arrange_map');

const holders = async () =>
  (
    await sql<{ positionKey: string; permission: string }[]>`
      SELECT position_key, permission FROM position_suggestions WHERE permission IN ('room.arrange', 'room.map') ORDER BY position_key, permission`
  ).map((r) => `${r.positionKey} ${r.permission}`);

const logsSince = (id: number) => positionLogsSince(sql, id);

const lastLogId = () => lastPositionLogId(sql);

describe('迁移 979 · 康美部用项目安排、看平面图', () => {
  it('补跑 979：三个岗位各加两项，已有的不重复、日志只记加上的；店主改过的别的权限不动；回滚只撤 979 加的，再升级照样加回', async () => {
    await schemaWhere(sql, (f) => f !== FILE);
    // 店主在「岗位权限」里先去掉了康美部员工的一项建议权限；总经办已经有「看平面图」（只用来验证不重复加、不记日志）
    await sql`DELETE FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'frontdesk.operate'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('gmo', 'room.map')`;
    const before = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions`;
    const log0 = await lastLogId();

    expect(await migrate(sql)).toEqual([FILE]);

    expect(await holders()).toEqual(['gmo room.arrange', 'gmo room.map', 'kangmei.lead room.arrange', 'kangmei.lead room.map', 'kangmei.staff room.arrange', 'kangmei.staff room.map']);
    const [after] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM position_suggestions`;
    expect(after!.n).toBe(before[0]!.n + 5);
    const [kept] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'frontdesk.operate'`;
    expect(kept!.n).toBe(0);
    expect(await logsSince(log0)).toEqual([
      { key: 'gmo', added: ['room.arrange'], removed: [], note: NOTE },
      { key: 'kangmei.lead', added: ['room.arrange', 'room.map'], removed: [], note: NOTE },
      { key: 'kangmei.staff', added: ['room.arrange', 'room.map'], removed: [], note: NOTE },
    ]);

    // 979 以后店主给前台员工加了「看平面图」：回滚不动它；总经办 979 以前就有的「看平面图」也不动
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('front.staff', 'room.map')`;
    const log1 = await lastLogId();
    await rollback();
    expect(await holders()).toEqual(['front.staff room.map', 'gmo room.map']);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    expect(await logsSince(log1)).toEqual([
      { key: 'gmo', added: [], removed: ['room.arrange'], note: '回滚迁移 979' },
      { key: 'kangmei.lead', added: [], removed: ['room.arrange', 'room.map'], note: '回滚迁移 979' },
      { key: 'kangmei.staff', added: [], removed: ['room.arrange', 'room.map'], note: '回滚迁移 979' },
    ]);

    // 再升级：照样加回，日志照样只记加上的
    const log2 = await lastLogId();
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await holders()).toEqual([
      'front.staff room.map',
      'gmo room.arrange',
      'gmo room.map',
      'kangmei.lead room.arrange',
      'kangmei.lead room.map',
      'kangmei.staff room.arrange',
      'kangmei.staff room.map',
    ]);
    expect((await logsSince(log2)).map((l) => [l.key, l.added])).toEqual([
      ['gmo', ['room.arrange']],
      ['kangmei.lead', ['room.arrange', 'room.map']],
      ['kangmei.staff', ['room.arrange', 'room.map']],
    ]);

    // 第二次回滚：两轮日志里 added 都算，结果一样（总经办的「看平面图」仍不在任何一轮 added 里）
    await rollback();
    expect(await holders()).toEqual(['front.staff room.map', 'gmo room.map']);
  });
});

// 迁移 762（康美部在康美养生退房、换房，docs/CRM_ROOM_FLOW.md 第 60 节，docs/PENDING_DECISIONS.md RF111 起）升级与回滚：
//   · 762 之后的迁移都已执行过的旧库（门店实际升级时 762 晚于 763 以后的号补跑）补跑 762：
//     康美部负责人、康美部员工、总经办三个岗位各加「房间调度：退房、换房」一项建议权限，别的岗位不加；
//     已经有的不重复加，配置日志只记实际加上的；店主原来在「岗位权限」里改过的别的权限不动；
//   · 回滚只撤 762 自己加的：762 以前就有的、762 以后店主给别的岗位加的都不动；回滚后再升级照样加回。
// 拦的是：升级给别的岗位多了权限、回滚把店主自己加的一并去掉、日志写了没加上的权限。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql, runRollback, positionLogsSince, lastPositionLogId } from './helpers';

const FILE = '762_kangmei_room_dispatch.sql';
const NOTE = '康美部在康美养生退房、换房（店主 2026-12-16，迁移 762）';
const sql = upgradeSql();

const rollback = () => runRollback(sql, '762_kangmei_room_dispatch');

const holders = async () => (await sql<{ positionKey: string }[]>`SELECT position_key FROM position_suggestions WHERE permission = 'room.dispatch' ORDER BY position_key`).map((r) => r.positionKey);

const logsSince = (id: number) => positionLogsSince(sql, id);

const lastLogId = () => lastPositionLogId(sql);

describe('迁移 762 · 康美部在康美养生退房、换房', () => {
  it('补跑 762：三个岗位各加一项，已有的不重复、日志只记加上的；店主改过的别的权限不动；回滚只撤 762 加的，再升级照样加回', async () => {
    await schemaWhere(sql, (f) => f !== FILE);
    // 店主在「岗位权限」里先去掉了康美部员工的一项建议权限；总经办已经有「房间调度」（只用来验证不重复加、不记日志）
    await sql`DELETE FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'frontdesk.operate'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('gmo', 'room.dispatch')`;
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
      { key: 'kangmei.lead', added: ['room.dispatch'], removed: [], note: NOTE },
      { key: 'kangmei.staff', added: ['room.dispatch'], removed: [], note: NOTE },
    ]);

    // 762 以后店主给前厅员工加了「房间调度」：回滚不动它；总经办 762 以前就有的也不动
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('front.staff', 'room.dispatch')`;
    const log1 = await lastLogId();
    await rollback();
    expect(await holders()).toEqual(['front.staff', 'gmo']);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    expect(await logsSince(log1)).toEqual([
      { key: 'kangmei.lead', added: [], removed: ['room.dispatch'], note: '回滚迁移 762' },
      { key: 'kangmei.staff', added: [], removed: ['room.dispatch'], note: '回滚迁移 762' },
    ]);

    // 再升级：照样加回，日志照样只记加上的
    const log2 = await lastLogId();
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await holders()).toEqual(['front.staff', 'gmo', 'kangmei.lead', 'kangmei.staff']);
    expect((await logsSince(log2)).map((l) => [l.key, l.added])).toEqual([
      ['kangmei.lead', ['room.dispatch']],
      ['kangmei.staff', ['room.dispatch']],
    ]);

    // 第二次回滚：结果一样（总经办的仍不在任何一轮 added 里）
    await rollback();
    expect(await holders()).toEqual(['front.staff', 'gmo']);
  });
});

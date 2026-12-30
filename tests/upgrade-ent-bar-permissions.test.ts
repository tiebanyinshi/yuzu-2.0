// 迁移 1187（店主 2026-12-30 直接指示）：娱乐部开放水吧、果吧出品沽清（dining.kitchen）与水吧、果吧商品管理及定价/改价（dish.water、dish.fruit、dish.price）。
// 升级、回滚、再升级：只给娱乐部两个岗位补齐缺失项，不触碰其他部门；已手动授予的不重复记日志，回滚只撤 1187 自己加的，再升级照样加回。
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { lastPositionLogId, positionLogsSince, runRollback, schemaWhere, upgradeSql } from './helpers';

const FILE = '1187_ent_bar_permissions.sql';
const NOTE = '娱乐部开放水吧、果吧出品沽清与商品管理权限（店主 2026-12-30，迁移 1187）';
const PERMS = ['dining.kitchen', 'dish.fruit', 'dish.price', 'dish.water'] as const;
const sql = upgradeSql();

const rollback = () => runRollback(sql, '1187_ent_bar_permissions');

const holders = async () =>
  await sql<{ positionKey: string; permission: string }[]>`
    SELECT position_key, permission FROM position_suggestions
    WHERE permission IN ('dining.kitchen', 'dish.water', 'dish.fruit', 'dish.price')
      AND (position_key LIKE 'ent.%' OR position_key LIKE 'kangmei.%')
    ORDER BY position_key, permission`;

describe('迁移 1187 · 娱乐部开放水吧果吧出品沽清与商品管理权限', () => {
  it('补跑 1187：娱乐部两个岗位补齐四项、康美部不加；已有的不重复、日志只记实际加上的；回滚只撤 1187 加的，再升级照样加回', async () => {
    await schemaWhere(sql, (f) => f !== FILE);
    expect(await holders()).toEqual([]);

    // 模拟升级前店主已手动给娱乐部负责人开过 dining.kitchen，且去掉了娱乐部员工的 technician.announce
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('ent.lead', 'dining.kitchen')`;
    await sql`DELETE FROM position_suggestions WHERE position_key = 'ent.staff' AND permission = 'technician.announce'`;
    const log0 = await lastPositionLogId(sql);

    expect(await migrate(sql)).toEqual([FILE]);

    expect(await holders()).toEqual([...PERMS.map((permission) => ({ positionKey: 'ent.lead', permission })), ...PERMS.map((permission) => ({ positionKey: 'ent.staff', permission }))]);
    // 升级前去掉的别项建议权限不恢复
    const [keptRemoved] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM position_suggestions WHERE position_key = 'ent.staff' AND permission = 'technician.announce'`;
    expect(keptRemoved!.n).toBe(0);
    // 日志只记实际新加上的项
    expect(await positionLogsSince(sql, log0)).toEqual([
      { key: 'ent.lead', added: ['dish.fruit', 'dish.price', 'dish.water'], removed: [], note: NOTE },
      { key: 'ent.staff', added: ['dining.kitchen', 'dish.fruit', 'dish.price', 'dish.water'], removed: [], note: NOTE },
    ]);
    // 绝不授予餐厅菜品维护权限
    const [restCount] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM position_suggestions WHERE position_key IN ('ent.lead', 'ent.staff') AND permission = 'dish.restaurant'`;
    expect(restCount!.n).toBe(0);

    // 回滚：只撤 1187 自己加上的（ent.lead 升级前已有的 dining.kitchen 保留；之后给康美部手工加的也保留）
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('kangmei.lead', 'dish.water')`;
    const log1 = await lastPositionLogId(sql);
    await rollback();
    expect(await holders()).toEqual([
      { positionKey: 'ent.lead', permission: 'dining.kitchen' },
      { positionKey: 'kangmei.lead', permission: 'dish.water' },
    ]);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    expect(await positionLogsSince(sql, log1)).toEqual([
      { key: 'ent.lead', added: [], removed: ['dish.fruit', 'dish.price', 'dish.water'], note: '回滚迁移 1187' },
      { key: 'ent.staff', added: [], removed: ['dining.kitchen', 'dish.fruit', 'dish.price', 'dish.water'], note: '回滚迁移 1187' },
    ]);

    // 清理手工模拟项后再升级：两个岗位完整四项全部加回，回滚后清空
    await sql`DELETE FROM position_suggestions WHERE position_key IN ('ent.lead', 'kangmei.lead') AND permission IN ('dining.kitchen', 'dish.water')`;
    const log2 = await lastPositionLogId(sql);
    expect(await migrate(sql)).toEqual([FILE]);
    expect((await positionLogsSince(sql, log2)).map((l) => [l.key, l.added])).toEqual([
      ['ent.lead', [...PERMS]],
      ['ent.staff', [...PERMS]],
    ]);
    await rollback();
    expect(await holders()).toEqual([]);
  });
});

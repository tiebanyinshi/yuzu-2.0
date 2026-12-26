// 迁移 1033（店主 2026-12-19：康美部权限与房间点单规则调整）升级、回滚、再升级测试：
//   · 旧库补跑 1033：康美部员工去掉前台查看与挂账、增加餐厅点单与退菜；康美部负责人同步调整并额外去掉前台更正；
//     已存在的权限不重复加、原本就不存在的权限不虚记在 removed 里；店主改过的其他权限以及其他岗位完全不动；
//   · 回滚 1033：仅撤回 1033 当次实际增删的权限，不误伤 1033 之前原本就有的权限或 1033 之后店主手工调整的权限；
//   · 再升级与第二次回滚幂等。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql, runRollback, positionLogsSince, lastPositionLogId } from './helpers';

const FILE = '1033_kangmei_perms_room_orders.sql';
const NOTE = '康美部权限专项调整：移除前台权限并放开餐厅点单退菜（店主 2026-12-19，迁移 1033）';
const sql = upgradeSql();

const rollback = () => runRollback(sql, '1033_kangmei_perms_room_orders');

const permsOf = async (pos: string) => (await sql<{ permission: string }[]>`SELECT permission FROM position_suggestions WHERE position_key = ${pos} ORDER BY permission`).map((r) => r.permission);

const logsSince = (id: number) => positionLogsSince(sql, id);

const lastLogId = () => lastPositionLogId(sql);

describe('迁移 1033 · 康美部权限与房间点单规则', () => {
  it('补跑 1033：精准增删建议权限并记录实际差异，保留店主手工调整与其他岗位；回滚、再升级、二次回滚幂等', async () => {
    await schemaWhere(sql, (f) => f !== FILE);

    // 模拟升级前店主手工改权：去掉 kangmei.staff 的 guide.view，提前给 kangmei.lead 加上 dining.orderRestaurant
    await sql`DELETE FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'guide.view'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('kangmei.lead', 'dining.orderRestaurant') ON CONFLICT DO NOTHING`;
    const frontBefore = await permsOf('front.staff');
    const entBefore = await permsOf('ent.staff');
    const log0 = await lastLogId();

    expect(await migrate(sql)).toEqual([FILE]);

    const staffAfter = await permsOf('kangmei.staff');
    expect(staffAfter).toEqual(expect.arrayContaining(['dining.orderRestaurant', 'dining.voidRestaurant', 'room.arrange', 'room.dispatch', 'room.session']));
    expect(staffAfter).not.toContain('frontdesk.read');
    expect(staffAfter).not.toContain('frontdesk.operate');
    expect(staffAfter).not.toContain('guide.view');

    const leadAfter = await permsOf('kangmei.lead');
    expect(leadAfter).toEqual(expect.arrayContaining(['dining.orderRestaurant', 'dining.voidRestaurant', 'room.arrange', 'room.dispatch', 'room.session']));
    expect(leadAfter).not.toContain('frontdesk.read');
    expect(leadAfter).not.toContain('frontdesk.operate');
    expect(leadAfter).not.toContain('frontdesk.correct');

    // 其他岗位完全不受影响
    expect(await permsOf('front.staff')).toEqual(frontBefore);
    expect(await permsOf('ent.staff')).toEqual(entBefore);

    // 日志只记实际增删项：kangmei.lead 原先已有 dining.orderRestaurant，不重复记进 added
    expect(await logsSince(log0)).toEqual([
      {
        key: 'kangmei.lead',
        added: ['dining.voidRestaurant'],
        removed: ['frontdesk.correct', 'frontdesk.operate', 'frontdesk.read'],
        note: NOTE,
      },
      {
        key: 'kangmei.staff',
        added: ['dining.orderRestaurant', 'dining.voidRestaurant'],
        removed: ['frontdesk.operate', 'frontdesk.read'],
        note: NOTE,
      },
    ]);

    // 字段注释已同步更新
    const [comment] = await sql<{ description: string | null }[]>`
      SELECT col_description('room_categories'::regclass, attnum) AS description
      FROM pg_attribute WHERE attrelid = 'room_categories'::regclass AND attname = 'order_outlets'`;
    expect(comment?.description).toContain('足浴房');
    expect(comment?.description).toContain('客房');

    // 1033 之后店主再做手工调整：给 finance.staff 加 dining.orderRestaurant，去掉 kangmei.staff 的 room.map
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('finance.staff', 'dining.orderRestaurant') ON CONFLICT DO NOTHING`;
    await sql`DELETE FROM position_suggestions WHERE position_key = 'kangmei.staff' AND permission = 'room.map'`;

    const log1 = await lastLogId();
    await rollback();

    // 回滚只撤销 1033 的实际增删：kangmei.lead 原本就有的 dining.orderRestaurant 保留；finance.staff 与 room.map 手工改动保留
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    const staffRb = await permsOf('kangmei.staff');
    expect(staffRb).toEqual(expect.arrayContaining(['frontdesk.read', 'frontdesk.operate']));
    expect(staffRb).not.toContain('dining.orderRestaurant');
    expect(staffRb).not.toContain('dining.voidRestaurant');
    expect(staffRb).not.toContain('guide.view');
    expect(staffRb).not.toContain('room.map');

    const leadRb = await permsOf('kangmei.lead');
    expect(leadRb).toEqual(expect.arrayContaining(['frontdesk.read', 'frontdesk.operate', 'frontdesk.correct', 'dining.orderRestaurant']));
    expect(leadRb).not.toContain('dining.voidRestaurant');
    expect(await permsOf('finance.staff')).toContain('dining.orderRestaurant');

    expect(await logsSince(log1)).toEqual([
      {
        key: 'kangmei.lead',
        added: ['frontdesk.correct', 'frontdesk.operate', 'frontdesk.read'],
        removed: ['dining.voidRestaurant'],
        note: '回滚迁移 1033',
      },
      {
        key: 'kangmei.staff',
        added: ['frontdesk.operate', 'frontdesk.read'],
        removed: ['dining.orderRestaurant', 'dining.voidRestaurant'],
        note: '回滚迁移 1033',
      },
    ]);

    // 再升级：按同样规则准确生效
    const log2 = await lastLogId();
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await permsOf('kangmei.staff')).toEqual(expect.arrayContaining(['dining.orderRestaurant', 'dining.voidRestaurant']));
    expect(await permsOf('kangmei.staff')).not.toContain('frontdesk.operate');
    expect(await permsOf('kangmei.lead')).not.toContain('frontdesk.correct');
    expect((await logsSince(log2)).map((l) => [l.key, l.added, l.removed])).toEqual([
      ['kangmei.lead', ['dining.voidRestaurant'], ['frontdesk.correct', 'frontdesk.operate', 'frontdesk.read']],
      ['kangmei.staff', ['dining.orderRestaurant', 'dining.voidRestaurant'], ['frontdesk.operate', 'frontdesk.read']],
    ]);

    // 第二次回滚：结果与第一次回滚一致
    await rollback();
    expect(await permsOf('kangmei.staff')).toEqual(staffRb);
    expect(await permsOf('kangmei.lead')).toEqual(leadRb);
  });
});

// 迁移 1198（店主 2026-12-31：娱乐部在餐厅只点、只退酒水，issue #1230）升级、回滚、再升级：
//   · 旧库补跑：娱乐部负责人、员工加上「仅酒水」的下单与退菜，去掉整个餐厅的下单与退菜；水吧、果吧与其他岗位（男宾部、前厅部、康美部……）完全不动；
//   · 日志只记实际增删的：升级前店主已经去掉的不虚记；个人微调不动；
//   · 回滚只撤回 1198 当次增删的，不碰之前、之后的手工调整；再升级、第二次回滚幂等。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { lastPositionLogId, positionLogsSince, runRollback, schemaWhere, upgradeSql } from './helpers';

const FILE = '1198_ent_restaurant_drinks.sql';
const NOTE = '娱乐部在餐厅只点、只退酒水，不再点餐品（店主 2026-12-31，迁移 1198）';
const DRINKS = ['dining.orderRestaurantDrinks', 'dining.voidRestaurantDrinks'];
const FULL = ['dining.orderRestaurant', 'dining.voidRestaurant'];
const sql = upgradeSql();

const rollback = () => runRollback(sql, '1198_ent_restaurant_drinks');
const permsOf = async (pos: string) => (await sql<{ permission: string }[]>`SELECT permission FROM position_suggestions WHERE position_key = ${pos} ORDER BY permission`).map((r) => r.permission);
const othersOf = () => sql`SELECT position_key, permission FROM position_suggestions WHERE position_key NOT IN ('ent.lead', 'ent.staff') ORDER BY 1, 2`;
const commentOf = async () =>
  (await sql<{ c: string }[]>`SELECT col_description('room_categories'::regclass, attnum) AS c FROM pg_attribute WHERE attrelid = 'room_categories'::regclass AND attname = 'order_outlets'`)[0]!.c;

describe('迁移 1198 · 娱乐部在餐厅只点、只退酒水', () => {
  it('补跑 1198：换成「仅酒水」两项并记实际差异，其他岗位与手工调整不动；回滚、再升级、二次回滚幂等', async () => {
    await schemaWhere(sql, (f) => f !== FILE);

    // 升级前店主手工改过：负责人已经去掉「退菜：餐厅的菜」，员工多给了「当日流水」
    await sql`DELETE FROM position_suggestions WHERE position_key = 'ent.lead' AND permission = 'dining.voidRestaurant'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('ent.staff', 'ledger.readHistory') ON CONFLICT DO NOTHING`;
    const others = await othersOf();
    const before = { lead: await permsOf('ent.lead'), staff: await permsOf('ent.staff') };
    const commentBefore = await commentOf();
    const log0 = await lastPositionLogId(sql);

    expect(await migrate(sql)).toEqual([FILE]);

    const swapped = (list: string[]) => [...list.filter((p) => !FULL.includes(p)), ...DRINKS].sort();
    expect((await permsOf('ent.lead')).sort()).toEqual(swapped(before.lead));
    expect((await permsOf('ent.staff')).sort()).toEqual(swapped(before.staff));
    for (const p of ['dining.order', 'dining.orderWater', 'dining.orderFruit', 'dining.voidWater', 'dining.voidFruit', 'dining.kitchen', 'dish.water', 'dish.fruit', 'dish.price', 'room.operate'])
      expect(await permsOf('ent.staff'), p).toContain(p);
    // 别的岗位一项不动：男宾部、前厅部、康美部照旧点、退整个餐厅
    expect(await othersOf()).toEqual(others);
    for (const key of ['male.staff', 'female.staff', 'front.staff', 'kangmei.staff', 'dining.staff']) expect(await permsOf(key), key).toEqual(expect.arrayContaining(FULL));
    expect(await commentOf()).toContain('棋牌、电竞等娱乐房');

    expect(await positionLogsSince(sql, log0)).toEqual([
      { key: 'ent.lead', added: DRINKS, removed: ['dining.orderRestaurant'], note: NOTE },
      { key: 'ent.staff', added: DRINKS, removed: FULL, note: NOTE },
    ]);

    // 升级以后店主再手工调整：员工去掉「看指引」、男宾部员工加上「仅酒水」
    await sql`DELETE FROM position_suggestions WHERE position_key = 'ent.staff' AND permission = 'guide.view'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('male.staff', 'dining.orderRestaurantDrinks') ON CONFLICT DO NOTHING`;

    const log1 = await lastPositionLogId(sql);
    await rollback();
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    // 负责人升级前就没有的「退菜：餐厅的菜」不补回；升级以后的手工调整留着
    expect(await permsOf('ent.lead')).toEqual(before.lead);
    expect(await permsOf('ent.staff')).toEqual(before.staff.filter((p) => p !== 'guide.view'));
    expect(await permsOf('male.staff')).toContain('dining.orderRestaurantDrinks');
    expect(await commentOf()).toBe(commentBefore);
    expect(await positionLogsSince(sql, log1)).toEqual([
      { key: 'ent.lead', added: ['dining.orderRestaurant'], removed: DRINKS, note: '回滚迁移 1198' },
      { key: 'ent.staff', added: FULL, removed: DRINKS, note: '回滚迁移 1198' },
    ]);

    const log2 = await lastPositionLogId(sql);
    expect(await migrate(sql)).toEqual([FILE]);
    expect((await positionLogsSince(sql, log2)).map((l) => [l.key, l.added, l.removed])).toEqual([
      ['ent.lead', DRINKS, ['dining.orderRestaurant']],
      ['ent.staff', DRINKS, FULL],
    ]);
    await rollback();
    expect(await permsOf('ent.lead')).toEqual(before.lead);
    expect(await permsOf('ent.staff')).toEqual(before.staff.filter((p) => p !== 'guide.view'));
  });
});

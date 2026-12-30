// 菜单配置第 2 批的迁移 924（docs/MENU_CONFIG.md 第 3.6 节）：从 924 之前的库升上来（别的迁移都执行过，照正式服的样子）——
//   · 每家店都有原来写死的四个分区（按原来的顺序），桌台在用的别的区名、区域打印机配过的区名、电子菜单里勾过的自助餐区跟在后面；
//   · 自助开关和原来一样：电子菜单设置里「自助餐」开着、勾了的区才开（第二家店单独设过的用它自己的，没设过的跟本店）；关着的一律不开；
//   · 桌台、区域打印机、电子菜单设置里原来的数据都不动。全部是合成数据。

import { describe, expect, it } from 'vitest';
import type { Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaWhere } from './helpers';
import { restoreBefore } from './schema-snapshot';

const MINE = '924_dining_zones.sql';
// 建在分区表上的后续迁移（第 3a 批，外键指向 dining_zones）：不能先于 924 执行，旧库里也不放，升级时跟在 924 后面一起补；
// 1041 删 925 建的表（SM45），同样不能先于 925
const AFTER_MINE = ['925_menu_category_rules.sql', '926_menu_category_rules_validate.sql', '1041_dish_old_settings_drop.sql'];
const oldSchema = (f: string) => f !== MINE && !AFTER_MINE.includes(f);
const restore = restoreBefore(MINE, 4, (s) => schemaWhere(s, oldSchema));
let sql: Sql;

const zonesOf = async (store: number) => sql<{ name: string; active: boolean; buffet: boolean }[]>`SELECT name, active, buffet FROM dining_zones WHERE store_id = ${store} ORDER BY sort_order, id`;

describe('迁移 924：分区列表与自助开关', () => {
  it('四个分区在前，别的区名跟在后面；自助开关照电子菜单原来勾的；原来的数据不动', async () => {
    sql = await restore();
    const [entity] = await sql<{ id: number }[]>`SELECT id FROM legal_entities ORDER BY id LIMIT 1`;
    const [s2] = await sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('ZB2', '二店', ${entity!.id}) RETURNING id`;
    const [s3] = await sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('ZB3', '三店', ${entity!.id}) RETURNING id`;
    const [staff] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_zone', '升级店长', 'owner', 'x') RETURNING id`;
    await sql`
      INSERT INTO dining_tables (store_id, name, area, seats) VALUES
        (1, 'A1', '散桌', 4), (1, 'Z1', '自助区', 4), (1, 'T1', ' 露台 ', 4), (1, 'N1', '', 2),
        (${s2!.id}, 'B1', '二楼', 4), (${s3!.id}, 'C1', '自助区', 4)`;
    const [device] = await sql<{ id: number }[]>`
      INSERT INTO devices (code, name, kind, area, connection, host, port) VALUES ('PRN-UP', '花园机', 'printer', '后厨', 'network', '127.0.0.1', 9100) RETURNING id`;
    await sql`INSERT INTO kitchen_area_printers (store_id, area, device_id, updated_by) VALUES (1, '花园', ${device!.id}, ${staff!.id}), (1, '', ${device!.id}, ${staff!.id})`;
    // 本店：开着、勾了自助区和一个已经没有桌的区；二店单独设过：关着；三店没设过：跟本店
    const home = { enabled: true, buffetEnabled: true, buffetAreas: ['自助区', '旧自助区'] };
    await sql`INSERT INTO settings (key, value) VALUES ('emenu_rules', ${sql.json(home)})`;
    await sql`INSERT INTO store_settings (store_id, key, value) VALUES (${s2!.id}, 'emenu_rules', ${sql.json({ buffetEnabled: false, buffetAreas: ['二楼'] })})`;
    const tablesBefore = await sql`SELECT store_id, name, area FROM dining_tables ORDER BY id`;

    expect(await migrate(sql)).toEqual([MINE, ...AFTER_MINE]);

    const four = ['散桌', '景观包厢', '休闲水吧区', '休息果吧区'].map((name) => ({ name, active: true, buffet: false }));
    expect(await zonesOf(1)).toEqual([
      ...four,
      { name: '自助区', active: true, buffet: true },
      { name: '花园', active: true, buffet: false },
      { name: '露台', active: true, buffet: false },
      { name: '旧自助区', active: true, buffet: true },
    ]);
    expect(await zonesOf(s2!.id)).toEqual([...four, { name: '二楼', active: true, buffet: false }]);
    // 三店没单独设过：跟本店一样（本店勾过、已经没有桌的「旧自助区」也带上，原来后台照列出来、标「没有桌了」）
    expect(await zonesOf(s3!.id)).toEqual([...four, { name: '自助区', active: true, buffet: true }, { name: '旧自助区', active: true, buffet: true }]);
    // 原来的数据不动
    expect(await sql`SELECT store_id, name, area FROM dining_tables ORDER BY id`).toEqual(tablesBefore);
    expect((await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'emenu_rules'`)[0]!.value).toEqual(home);
    expect((await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM kitchen_area_printers`)[0]!.n).toBe(2);
    // 再跑一次什么都不做
    expect(await migrate(sql)).toEqual([]);
  });

  it('电子菜单设置从没存过（按原来的默认：开着、一个区都没勾）：一个自助区都不开', async () => {
    sql = await restore();
    await sql`INSERT INTO dining_tables (name, area, seats) VALUES ('A1', '散桌', 4)`;
    expect(await migrate(sql)).toEqual([MINE, ...AFTER_MINE]);
    expect((await zonesOf(1)).filter((z) => z.buffet)).toEqual([]);
    expect((await zonesOf(1)).map((z) => z.name)).toEqual(['散桌', '景观包厢', '休闲水吧区', '休息果吧区']);
  });
});

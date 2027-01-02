// 迁移 1022（按摩项目分类，店主 2026-12-18，docs/ITEM_ROOM_GROUPS.md）升级：
//   · 按在用、要技师的项目现在的分类建好项目分类，先后与「项目与房间」原来的行一样（按项目排在最前的那一个排）；
//   · 要技师的项目（停用的也算）照分类归进去，排房按的名字与升级前一样；不要技师的、空分类、超过 20 个字的不建；
//   · 项目原有的列一样不改，只填新加的 room_group_id；
//   · 本店有生效的全品类价目表时只按价目表「按摩及助浴价格」里的项目建（XF7）：不在价目表里的不建行，同名的照样归进去。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrationsFrom } from './helpers';
import { restoreBefore } from './schema-snapshot';

const restore = restoreBefore('1022_item_room_groups.sql');

const LONG = '合成超长的项目分类名称一二三四五六七八九十';

describe('迁移 1022 · 按摩项目分类', () => {
  it('按在用、要技师的项目的分类建好项目分类并归好；别的列不动', async () => {
    const sql = await restore();
    const add = async (name: string, category: string, sort: number, technicianRequired: boolean, active = true) =>
      (
        await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, technician_required, active, sort_order)
        VALUES (${name}, ${category}, 19800, ${technicianRequired}, ${active}, ${sort}) RETURNING id`
      )[0]!.id;
    const spa = await add('合成精油 SPA', ' 合成SPA身体 ', 30, true);
    const foot = await add('合成足疗', '合成足部疗愈', 20, true);
    const spa2 = await add('合成背部 SPA', '合成SPA身体', 10, true);
    const old = await add('合成停用的 SPA', '合成SPA身体', 5, true, false);
    const onlyInactive = await add('合成停用康疗', '合成康疗', 1, true, false);
    const water = await add('合成矿泉水', '合成零售', 1, false);
    const blank = await add('合成没分类', '  ', 1, true);
    const long = await add('合成长分类', LONG, 1, true);
    const mine = [spa, foot, spa2, old, onlyInactive, water, blank, long];
    // 1041 删了「单独设档口」station_pinned 这一列（SM45），升级到最新以后比的时候不算它
    const before = (await sql`SELECT * FROM service_items WHERE id IN ${sql(mine)} ORDER BY id`).map(({ stationPinned: _, ...rest }) => rest);

    expect(await migrate(sql)).toEqual(migrationsFrom('1022_item_room_groups.sql'));

    const groups = await sql<{ id: number; name: string; sortOrder: number }[]>`SELECT id::int AS id, name, sort_order FROM item_room_groups ORDER BY sort_order, id`;
    const names = groups.map((g) => g.name);
    // 排在最前的项目：SPA身体 那一类最小的是 10（停用的 5 不算），足部疗愈是 20
    expect(names.indexOf('合成SPA身体')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('合成SPA身体')).toBeLessThan(names.indexOf('合成足部疗愈'));
    expect(names).not.toContain('合成康疗');
    expect(names).not.toContain('合成零售');
    expect(names).not.toContain(LONG);
    expect(names).not.toContain('');
    const id = (name: string) => groups.find((g) => g.name === name)!.id;

    const after = await sql<{ id: number; roomGroupId: number | null }[]>`SELECT id::int AS id, room_group_id::int AS room_group_id FROM service_items WHERE id IN ${sql(mine)} ORDER BY id`;
    const groupOf = new Map(after.map((r) => [r.id, r.roomGroupId]));
    expect([groupOf.get(spa), groupOf.get(spa2), groupOf.get(old)]).toEqual([id('合成SPA身体'), id('合成SPA身体'), id('合成SPA身体')]);
    expect(groupOf.get(foot)).toBe(id('合成足部疗愈'));
    expect([groupOf.get(onlyInactive), groupOf.get(water), groupOf.get(blank), groupOf.get(long)]).toEqual([null, null, null, null]);

    // 别的列一样不改（1194/MC3 会将含前后空格的 category 镜像刷齐为去空格的分类名并更新该行 updated_at，其余行 updated_at 也不动）
    const rows = await sql`SELECT * FROM service_items WHERE id IN ${sql(mine)} ORDER BY id`;
    // 1155 加的两列（技师项目照价目表同步）与 1207 加的基础规格容量列在老项目上都是默认值
    const added = { catalogCategoryKept: false, catalogStopAt: null, dishSpec: '' };
    const normRow = (r: Record<string, unknown>) => {
      const { roomGroupId: _rg, updatedAt: _u, ...rest } = r;
      return r.id === spa ? rest : { ...rest, updatedAt: r.updatedAt };
    };
    expect(rows.map((r) => normRow(r))).toEqual(before.map((r) => normRow({ ...r, ...added, ...(r.id === spa ? { category: '合成SPA身体' } : {}) })));
    // 外键与索引在 1023
    const [fk] = await sql<{ validated: boolean }[]>`SELECT convalidated AS validated FROM pg_constraint WHERE conname = 'service_items_room_group_id_fkey'`;
    expect(fk!.validated).toBe(true);
    const [idx] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'service_items_room_group_id_idx'`;
    expect(idx!.n).toBe(1);
  });

  it('有生效的价目表：只按对接了按摩板块的项目建项目分类；不在价目表里的不建行，分类同名的照样归进去', async () => {
    const sql = await restore();
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner', '合成店主', 'owner', 'x') RETURNING id`;
    const [set] = await sql<{ id: number }[]>`
      INSERT INTO price_catalog_sets (store_id, status, title, created_by, activated_by, activated_at) VALUES (1, 'active', '合成价目表', ${staff!.id}, ${staff!.id}, now()) RETURNING id`;
    expect(set).toBeDefined();
    const add = async (name: string, category: string, sort: number, linked: boolean) => {
      const [row] = await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, technician_required, active, sort_order, catalog_category_code, catalog_category_name)
        VALUES (${name}, ${category}, 19800, true, true, ${sort}, ${linked ? 'massage.01' : null}, ${linked ? category : null}) RETURNING id`;
      if (linked) await sql`INSERT INTO price_catalog_links (store_id, entry_key, item_id, created_by) VALUES (1, ${`massage|${category}||${name}`}, ${row!.id}, ${staff!.id})`;
      return row!.id;
    };
    const listed = await add('合成古法', '合成康疗', 10, true);
    const official = await add('合成瑞典式SPA', '合成SPA身体', 1, false);
    const sameName = await add('合成正式表康疗', '合成康疗', 2, false);

    expect(await migrate(sql)).toEqual(migrationsFrom('1022_item_room_groups.sql'));

    const names = (await sql<{ name: string }[]>`SELECT name FROM item_room_groups ORDER BY sort_order, id`).map((g) => g.name);
    expect(names).toContain('合成康疗');
    // 1194（MC3 分类统一收口）要求所有在用技师项均归入唯一项目分类，故升级到最新后未对接价目表的在用项 official 也已补建并归入「合成SPA身体」
    expect(names).toContain('合成SPA身体');
    const after = new Map(
      (await sql<{ id: number; roomGroupId: number | null }[]>`SELECT id::int AS id, room_group_id::int AS room_group_id FROM service_items WHERE id IN ${sql([listed, official, sameName])}`).map(
        (r) => [r.id, r.roomGroupId],
      ),
    );
    const [kang] = await sql<{ id: number }[]>`SELECT id::int AS id FROM item_room_groups WHERE name = '合成康疗'`;
    const [spaG] = await sql<{ id: number }[]>`SELECT id::int AS id FROM item_room_groups WHERE name = '合成SPA身体'`;
    expect([after.get(Number(listed)), after.get(Number(sameName)), after.get(Number(official))]).toEqual([kang!.id, kang!.id, spaG!.id]);
  });
});

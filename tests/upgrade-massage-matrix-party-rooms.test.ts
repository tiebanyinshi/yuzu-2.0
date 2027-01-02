// 迁移 1199（试营业前排查，2026-12-31；接 1194）：1194 落定「不限」的房型列时有两处落得不对，升级以后排不进项目（ROOM_NOT_FOR_ITEM）——
//   「房间价格表」建的足浴包房、轰趴房（开单即占用，房型自己没写业态，业态写在房间和组头上）整列漏掉；
//   出厂的「按摩房」（业态 按摩、踩背、头疗）只照头疗填，康疗、中医都没了。
//   · 从 1194 以前的旧库一路升上来：足浴包房、轰趴房各自补上能做的分类，按摩房几种合到一起；棋牌房照旧不能做；存过的列（空的也算）一样不动；
//   · 已经升到 1198 的库（测试服）：只补没有的列，门店在「项目与房间」里存过、改过的不动，首选不动；再跑一遍不变；
//   · 分店没有自己的设置行：按本店房型补，写进本店那一行，不动总店。
// 1194 把「整类都会」的技师展开成一项一项时只取了在用的项目：当时停用、以后重新上架的（留着的草稿价目表启用时就会）派不了这位技师
//   （TECHNICIAN_UNAVAILABLE）。这里把漏掉的补上：升级以后存过一次的技师（skills 已清空）、升级以后才建的项目不动。
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrateBefore, migrationsFrom, schemaWhere, upgradeSql } from './helpers';

const FILE = '1199_massage_matrix_party_rooms.sql';
const sql = upgradeSql();
const before = (n: number) => (file: string) => Number.parseInt(file, 10) < n;

let owner = 0;
const group = async (name: string, businessType: string) =>
  (
    await sql<{ id: number }[]>`
      INSERT INTO room_groups (store_id, name, department, dispatch_technician, business_type, sort_order, created_by, updated_by)
      VALUES (1, ${name}, 'kangmei', false, ${businessType}, 1, ${owner}, ${owner}) RETURNING id::int AS id`
  )[0]!.id;
const category = async (name: string, source: string, groupId: number | null, storeId = 1) =>
  (
    await sql<{ id: number }[]>`
      INSERT INTO room_categories (store_id, name, source, business_types, group_id, sort_order) VALUES (${storeId}, ${name}, ${source}, '{}'::text[], ${groupId}, 1) RETURNING id::int AS id`
  )[0]!.id;
const floor = async (storeId = 1) => (await sql<{ id: number }[]>`INSERT INTO floors (store_id, code, name) VALUES (${storeId}, ${`T${storeId}`}, '三层') RETURNING id::int AS id`)[0]!.id;
const space = (code: string, businessType: string, categoryId: number, floorId: number, storeId = 1) =>
  sql`INSERT INTO spaces (store_id, code, floor_id, display_name, business_type, room_category_id) VALUES (${storeId}, ${code}, ${floorId}, ${code}, ${businessType}, ${categoryId})`;
const itemGroups = async (names: string[]) => {
  for (const [i, n] of names.entries()) await sql`INSERT INTO item_room_groups (name, sort_order) VALUES (${n}, ${i + 1})`;
};
const rulesOf = async (storeId = 1) =>
  storeId === 1
    ? (await sql<{ value: Record<string, Record<string, unknown>> }[]>`SELECT value FROM settings WHERE key = 'room_center_rules'`)[0]?.value
    : (await sql<{ value: Record<string, Record<string, unknown>> }[]>`SELECT value FROM store_settings WHERE key = 'room_center_rules' AND store_id = ${storeId}`)[0]?.value;
const NAMES = ['大堂按摩', 'SPA', '足部疗愈', '足浴包房', '采耳', '头疗', '中医', '康疗'];
/** 出厂的房型（迁移建的）：按摩房的业态是 按摩、踩背、头疗，足浴房是 足浴、投影足浴 */
const factory = async (name: string) => (await sql<{ id: number }[]>`SELECT id::int AS id FROM room_categories WHERE store_id = 1 AND name = ${name}`)[0]!.id;

describe('迁移 1199 · 升级时漏掉、填少了的房型补上「项目与房间」', () => {
  it('从 1194 以前的旧库升上来：足浴包房、轰趴房、按摩房能排项目，棋牌房照旧不能，存过的列不动', async () => {
    await schemaWhere(sql, before(1194));
    owner = (await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner1199', '店主', 'owner', 'x') RETURNING id::int AS id`)[0]!.id;
    await itemGroups(NAMES);
    const z = await floor();
    const foot = await category('四人足浴包房', 'party', await group('足浴包房', '足浴包房'));
    // 房型名看不出是什么房：只有名下房间写着业态
    const plain = await category('四人间', 'party', null);
    const party = await category('大轰趴房', 'party', await group('轰趴房', '轰趴房'));
    const mahjong = await category('四人棋牌房', 'party', await group('棋牌房', '棋牌房'));
    const saved = await category('贵宾足浴包房', 'party', null);
    await space('F301', '足浴', foot, z);
    await space('F302', '足浴', plain, z);
    await space('P201', '轰趴房', party, z);
    await space('Q201', '棋牌房', mahjong, z);
    await space('F303', '足浴', saved, z);
    await sql`INSERT INTO settings (key, value) VALUES ('room_center_rules', ${sql.json({ itemCategories: { [String(saved)]: ['中医'] }, itemPreferred: { [String(saved)]: ['中医'] } })})`;

    const ran = await migrate(sql);
    expect(ran).toContain(FILE);
    const r = (await rulesOf())!;
    // 足浴包房改名「包房足浴」是 1194 做的
    const footNames = ['大堂按摩', '足部疗愈', '包房足浴', '采耳'];
    expect(r.itemCategories![foot]).toEqual(footNames);
    expect(r.itemCategories![plain]).toEqual(footNames);
    expect(r.itemCategories![party]).toEqual(['大堂按摩']);
    expect(r.itemCategories).not.toHaveProperty(String(mahjong));
    expect(r.itemCategoryIds).not.toHaveProperty(String(mahjong));
    expect(r.itemCategories![saved]).toEqual(['中医']);
    expect(r.itemPreferred![saved]).toEqual(['中医']);
    // 出厂的按摩房：头疗、康疗、中医都能做（1194 只照头疗填）；只认得出一种的足浴房与 1194 填的一样
    expect(r.itemCategories![await factory('按摩房')]).toEqual(['大堂按摩', '头疗', '中医', '康疗']);
    expect(r.itemCategories![await factory('足浴房')]).toEqual(footNames);
    expect(r.itemCategories![await factory('SPA 房')]).toEqual(['大堂按摩', 'SPA']);
    // 编号与名称对得上
    const idOf = new Map((await sql<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups`).map((g) => [g.name, g.id]));
    expect(r.itemCategoryIds![foot]).toEqual(footNames.map((n) => idOf.get(n)));
  });

  it('已经升到 1198 的库：只补没有的列；门店存成空的、改过的都不动；分店写进本店那一行；再跑不变，回滚以后能重升', async () => {
    await schemaWhere(sql, before(1199));
    await itemGroups(['大堂按摩', '包房足浴', '采耳']);
    const [a, b, c] = (await sql<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups ORDER BY sort_order`).map((g) => g.id);
    const z = await floor();
    const missed = await category('四人足浴包房', 'party', null);
    const closed = await category('双人足浴包房', 'party', null);
    const edited = await category('大轰趴房', 'party', null);
    for (const [code, type, id] of [
      ['F301', '足浴', missed],
      ['F302', '足浴', closed],
      ['P201', '轰趴房', edited],
    ] as const)
      await space(code, type, id, z);
    // 按摩房：门店把采耳也勾上了，与 1194 填的不是一模一样
    const massage = await factory('按摩房');
    const saved = {
      itemCategoryIds: { [closed]: [], [edited]: [b], [massage]: [a, c] },
      itemCategories: { [closed]: [], [edited]: ['包房足浴'], [massage]: ['大堂按摩', '采耳'] },
      itemPreferredIds: { [edited]: [b] },
      itemPreferred: { [edited]: ['包房足浴'] },
      cleaningMinutes: 7,
    };
    await sql`INSERT INTO settings (key, value) VALUES ('room_center_rules', ${sql.json(saved)})`;
    const [branch] = await sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) SELECT 'B1199', '分店', entity_id FROM stores WHERE id = 1 RETURNING id::int AS id`;
    const bz = await floor(branch!.id);
    const branchFoot = await category('分店足浴包房', 'party', null, branch!.id);
    await space('F401', '足浴', branchFoot, bz, branch!.id);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    const r = (await rulesOf())!;
    expect(r.itemCategories![missed]).toEqual(['大堂按摩', '包房足浴', '采耳']);
    expect((r.itemCategoryIds![missed] as number[]).slice(0, 2)).toEqual([a, b]);
    expect(r.itemCategoryIds).toMatchObject(saved.itemCategoryIds);
    expect(r.itemPreferredIds).toEqual(saved.itemPreferredIds);
    expect(r.cleaningMinutes).toBe(7);
    expect(r.itemCategoryIds).not.toHaveProperty(String(branchFoot));
    expect((await rulesOf(branch!.id))!.itemCategories![branchFoot]).toEqual(['大堂按摩', '包房足浴', '采耳']);

    // 回滚只去掉登记（补上的留着）；重升不再动任何一列
    await sql.unsafe(await readFile(new URL(`../docs/rollback/${FILE.replace('.sql', '.down.sql')}`, import.meta.url), 'utf8'));
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await rulesOf()).toEqual(r);
  });

  const item = async (name: string, categoryName: string, o: { active?: boolean; group?: number | null; massage?: boolean } = {}) =>
    (
      await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, duration_minutes, technician_required, active, room_group_id)
        VALUES (${name}, ${categoryName}, 39800, 60, ${o.massage ?? true}, ${o.active ?? true}, ${o.group ?? null}) RETURNING id::int AS id`
    )[0]!.id;
  const tech = async (no: string, skills: string[], itemIds: number[] = []) =>
    (
      await sql<{ id: number }[]>`
        INSERT INTO technicians (tech_no, name, gender, grade, skills, skill_item_ids) VALUES (${no}, ${`技师${no}`}, 'female', 'professional', ${skills}, ${itemIds}) RETURNING id::int AS id`
    )[0]!.id;
  const canDo = async (id: number) => (await sql<{ ids: number[]; all: boolean }[]>`SELECT skill_item_ids::int[] AS ids, all_items AS "all" FROM technicians WHERE id = ${id}`)[0]!;
  const byId = (...ids: number[]) => ids.toSorted((a, b) => a - b);

  it('旧库里整类都会的技师：当时停用的项目也补上，重新上架还派得了；没勾的分类、非技师项目不补', async () => {
    await schemaWhere(sql, before(1194));
    await itemGroups(['SPA', '头疗']);
    const [spa, head] = (await sql<{ id: number }[]>`SELECT id::int AS id FROM item_room_groups ORDER BY sort_order`).map((g) => g.id);
    // 旧分类名「SPA身体」与项目分类「SPA」不同名：1194 会把停用项目的分类也刷成「SPA」，只能从规格快照里认
    const on = await item('经典SPA', 'SPA身体', { group: spa! });
    const off = await item('瑞典式深度舒压SPA', 'SPA身体', { group: spa!, active: false });
    const offPlain = await item('冬季暖灸SPA', 'SPA身体', { active: false });
    const offHead = await item('草本头疗', '头疗', { group: head!, active: false });
    await item('SPA 精油（零售）', 'SPA身体', { active: false, massage: false });
    const whole = await tech('812', ['SPA身体']);
    const both = await tech('813', ['SPA身体', '头疗']);
    const single = await tech('814', [], [on]);
    const every = await tech('815', []);

    await migrate(sql);
    expect((await canDo(whole)).ids).toEqual(byId(on, off, offPlain));
    expect((await canDo(both)).ids).toEqual(byId(on, off, offPlain, offHead));
    expect((await canDo(single)).ids).toEqual([on]);
    expect(await canDo(every)).toEqual({ ids: [], all: true });
  });

  it('已经升到 1198 的库：漏掉的照补；升级以后存过的技师、升级以后才建或换类的项目不动；再跑不变', async () => {
    await schemaWhere(sql, before(1194));
    await itemGroups(['SPA', '头疗']);
    const [spa, head] = (await sql<{ id: number }[]>`SELECT id::int AS id FROM item_room_groups ORDER BY sort_order`).map((g) => g.id);
    const on = await item('经典SPA', 'SPA身体', { group: spa! });
    const off = await item('瑞典式深度舒压SPA', 'SPA身体', { group: spa!, active: false });
    const moved = await item('头部舒缓', '头疗', { group: head!, active: false });
    const whole = await tech('812', ['SPA身体']);
    const saved = await tech('813', ['SPA身体']);
    await migrateBefore(sql, FILE);
    // 升级以后：813 在技师档案存过一次（旧列清空、只留在用的那一项）；新建一项；头疗那一项换进 SPA
    await sql`UPDATE technicians SET skills = '{}'::text[] WHERE id = ${saved}`;
    await sql`UPDATE service_items SET category = 'SPA', room_group_id = ${spa!} WHERE id = ${moved}`;
    await item('新上的SPA', 'SPA身体', { active: false });
    expect((await canDo(whole)).ids).toEqual([on]);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    expect((await canDo(whole)).ids).toEqual(byId(on, off));
    expect((await canDo(saved)).ids).toEqual([on]);

    await sql.unsafe(await readFile(new URL(`../docs/rollback/${FILE.replace('.sql', '.down.sql')}`, import.meta.url), 'utf8'));
    expect(await migrate(sql)).toEqual([FILE]);
    expect((await canDo(whole)).ids).toEqual(byId(on, off));
  });

  it('全新空库（没有项目分类）：不写多余的设置行', async () => {
    await schemaWhere(sql, before(1199));
    await category('四人足浴包房', 'party', null);
    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));
    expect(await rulesOf()).toBeUndefined();
  });
});

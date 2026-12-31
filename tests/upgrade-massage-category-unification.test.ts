// 迁移 1194、1195（按摩及助浴项目分类统一收口 MC1–MC5，店主 2026-12-31，docs/MASSAGE_CATEGORY_UNIFICATION.md）升级与回滚集成测试：
//   · 在升级前旧库造真实存量数据：旧分类名 SPA身体 / 足浴包房、未归类在用技师项、空技能技师、按类 skills 技师、单品技能技师、
//     旧矩阵「不限」列（足浴包房）、旧提成版本 + 已结历史明细、旧分类券模板、旧对客屏配置、旧快捷键配置；
//   · 执行 migrate(sql) 升级至 1194 + 1195，严格核对：
//       1) 先展开 technicians.skills 再刷 service_items.category，无技能丢损；两项皆空置 all_items = true；
//       2) 刷齐 category 前先写 service_item_spec_history，历史已结明细提成一分不差；
//       3) 足浴包房改名包房足浴、SPA身体收口为 SPA、助浴/护理标 pool_bath/bath_care、中医标 guest_display_name = 中式理疗、快捷键迁入；
//       4) 下游（room_center_rules / commission_versions / guest_massage_config / coupon_templates）全部补齐 category_id 且取消不限列；
//       5) 所有新增约束均已 VALIDATE；
//   · 执行 docs/rollback/1199.down.sql + 1195.down.sql + 1194.down.sql 回滚并再次 migrate(sql) 重升，确认可逆且幂等。
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { lineCommission, type CommissionRules } from '../src/shared/clockroom';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const FILES = ['1194_massage_category_unification.sql', '1195_massage_category_unification_validate.sql'];
// 之后靠 1194 的列（项目分类的场地 venue_scope）补落定的迁移（1199）：照真实的先后跟在后面升、倒着回滚
const LATER = ['1199_massage_matrix_party_rooms.sql'];
const DOWN = ['1199_massage_matrix_party_rooms', '1195_massage_category_unification_validate', '1194_massage_category_unification'];
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
const sql = upgradeSql();

const rollback = async () => {
  for (const m of DOWN) await sql.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
};

describe('迁移 1194、1195 · 按摩及助浴项目分类统一收口（升级、旧账无损、回滚与重升）', () => {
  it('旧库存量无损升级 → 历史提成一分不差 → 回滚再重升通过', async () => {
    await schemaWhere(sql, (f) => !FILES.includes(f) && !LATER.includes(f));

    const [owner] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash)
      VALUES ('u_owner1194', '店主', 'owner', 'x') RETURNING id`;

    // 1. 造旧版唯一分类（含 足浴包房 / SPA / 助浴 / 护理 / 中医 / 大堂按摩）
    const mkGroup = async (name: string, sort: number) => (await sql<{ id: number }[]>`INSERT INTO item_room_groups (name, sort_order) VALUES (${name}, ${sort}) RETURNING id::int AS id`)[0]!.id;
    const gSpa = await mkGroup('SPA', 1);
    const gFootRoom = await mkGroup('足浴包房', 2);
    const gLobby = await mkGroup('大堂按摩', 3);
    const gTcm = await mkGroup('中医', 4);
    const gBath = await mkGroup('助浴', 5);
    const gCare = await mkGroup('护理', 6);

    // 2. 造旧版收银项目：SPA身体（归 SPA）、足浴包房项、未归类在用技师项（面护）、助浴、护理
    const mkItem = async (name: string, category: string, groupId: number | null, code: string) =>
      (
        await sql<{ id: number }[]>`
          INSERT INTO service_items (name, category, price, duration_minutes, technician_required, active, room_group_id, catalog_category_code, catalog_category_name)
          VALUES (${name}, ${category}, 68000, 70, true, true, ${groupId}, ${code}, ${category})
          RETURNING id::int AS id`
      )[0]!.id;
    const itSpa = await mkItem('瑞典舒压全身按摩', 'SPA身体', gSpa, 'massage.01');
    const itFoot = await mkItem('伊索足浴60分', '足浴包房', gFootRoom, 'massage.06');
    const itFacial = await mkItem('法尔曼面护', '面护', null, 'massage.04');
    const itBath = await mkItem('经典助浴搓背', '助浴', gBath, 'massage.08');
    await mkItem('浴区盐奶护理', '护理', gCare, 'massage.09');

    // 3. 造三位旧技师：空技能（旧语义=全能）、按旧 category「SPA身体」技能、纯单品技能
    const [tAll] = await sql<{ id: number }[]>`
      INSERT INTO technicians (tech_no, name, gender, grade, skills, skill_item_ids, created_by)
      VALUES ('901', '全能技师', 'female', 'professional', '{}'::text[], '{}'::bigint[], ${owner!.id}) RETURNING id::int AS id`;
    const [tByCat] = await sql<{ id: number }[]>`
      INSERT INTO technicians (tech_no, name, gender, grade, skills, skill_item_ids, created_by)
      VALUES ('902', '按类技师', 'female', 'professional', ARRAY['SPA身体']::text[], '{}'::bigint[], ${owner!.id}) RETURNING id::int AS id`;
    const [tByItem] = await sql<{ id: number }[]>`
      INSERT INTO technicians (tech_no, name, gender, grade, skills, skill_item_ids, created_by)
      VALUES ('903', '单品技师', 'male', 'premium', '{}'::text[], ARRAY[${itFoot}]::bigint[], ${owner!.id}) RETURNING id::int AS id`;

    // 4. 造旧版房型 + 含「不限」列的 room_center_rules
    const [rcSpa] = await sql<{ id: number }[]>`
      INSERT INTO room_categories (store_id, name, source, business_types, sort_order)
      VALUES (1, 'SPA房', 'service', ARRAY['SPA']::text[], 1) RETURNING id::int AS id`;
    const [rcFoot] = await sql<{ id: number }[]>`
      INSERT INTO room_categories (store_id, name, source, business_types, sort_order)
      VALUES (1, '足浴包房', 'service', ARRAY['足浴']::text[], 2) RETURNING id::int AS id`;
    // 同步造一个没有任何 store_settings(room_center_rules) 行的分店，验证 Codex P1：未建独立配置行的分店也要按本店房型显式落定矩阵
    const [branchStore] = await sql<{ id: number }[]>`
      INSERT INTO stores (code, name, entity_id)
      SELECT 'B1194', '分店1194', entity_id FROM stores WHERE id = 1
      RETURNING id::int AS id`;
    const [rcBranchFoot] = await sql<{ id: number }[]>`
      INSERT INTO room_categories (store_id, name, source, business_types, sort_order)
      VALUES (${branchStore!.id}, '分店足浴包房', 'service', ARRAY['足浴']::text[], 1) RETURNING id::int AS id`;
    await sql`
      INSERT INTO settings (key, value, updated_by)
      VALUES (
        'room_center_rules',
        ${sql.json({
          itemCategories: { [String(rcSpa!.id)]: ['SPA'], [String(rcFoot!.id)]: null },
          itemPreferred: { [String(rcSpa!.id)]: ['SPA'] },
        })},
        ${owner!.id}
      ) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

    // 5. 造旧版对客屏、快捷键、按分钟提成版本、分类券模板
    await sql`
      INSERT INTO settings (key, value, updated_by)
      VALUES ('guest_massage_config', ${sql.json({ roomGroups: ['SPA', '足浴包房', '中医'], loungeGroups: ['大堂按摩'], unlockTtlSeconds: 60, showPriceOnConfirm: true })}, ${owner!.id})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`
      INSERT INTO settings (key, value, updated_by)
      VALUES ('item_category_keys', ${sql.json({ SPA: '1', 足浴包房: '2' })}, ${owner!.id})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

    const oldRules: CommissionRules = {
      base: { kind: 'fixed', perClock: { professional: 5000 } },
      designatedBonus: 0,
      items: {},
      calcVersion: 2,
      perMinute: {
        boards: [
          { key: 'spa', name: 'SPA·采耳·中医', professional: 190, premium: 210 },
          { key: 'care', name: '康养·足疗', professional: 140, premium: 160 },
        ],
        categories: { SPA身体: 'spa', SPA: 'spa', 足浴包房: 'care' },
        items: {},
      },
    };
    const [cvRow] = await sql<{ id: number }[]>`
      INSERT INTO commission_rule_versions (store_id, rules, note, created_by)
      VALUES (1, ${sql.json(oldRules as never)}, '升级前版本', ${owner!.id}) RETURNING id::int AS id`;

    // 升级前历史明细的提成计算基线
    const beforeComm = lineCommission(oldRules, {
      itemId: itSpa,
      category: 'SPA身体',
      tier: 'professional',
      quantity: 1,
      amount: 68000,
      callType: 'rotation',
      minutes: 70,
    });

    const [tpl] = await sql<{ id: number }[]>`
      INSERT INTO coupon_templates (name, kind, face_value, threshold, scope, scope_categories, validity, valid_days, created_by)
      VALUES ('升级前分类券', 'cash', 3000, 10000, 'categories', ARRAY['SPA身体', '足浴包房']::text[], 'days', 30, ${owner!.id})
      RETURNING id::int AS id`;

    // 执行升级（1194 + 1195）
    expect(await migrate(sql)).toEqual([...FILES, ...LATER]);

    // 校验所有新增约束均已 VALIDATE
    const unvalidated = await sql<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE conrelid IN ('item_room_groups'::regclass, 'price_catalog_entries'::regclass, 'service_item_spec_history'::regclass)
        AND NOT convalidated`;
    expect(unvalidated).toEqual([]);

    // 核对唯一分类扩列与命名统一
    const groupsAfter = await sql<{ id: number; name: string; venueScope: string; guestDisplayName: string | null; giftEligible: boolean; hotkey: string | null }[]>`
      SELECT id::int AS id, name, venue_scope, guest_display_name, gift_eligible, hotkey FROM item_room_groups ORDER BY id`;
    const byId = new Map(groupsAfter.map((g) => [g.id, g]));
    expect(byId.get(gFootRoom)!.name).toBe('包房足浴');
    expect(byId.get(gFootRoom)!.hotkey).toBe('2');
    expect(byId.get(gSpa)!.hotkey).toBe('1');
    expect(byId.get(gTcm)!.guestDisplayName).toBe('中式理疗');
    expect(byId.get(gBath)!.venueScope).toBe('pool_bath');
    expect(byId.get(gCare)!.venueScope).toBe('bath_care');

    // 核对未归类项已自动归类，镜像列刷齐，且 spec_history 先行留档旧名
    const itemsAfter = await sql<{ id: number; category: string; roomGroupId: number | null; catalogCategoryName: string | null }[]>`
      SELECT id::int AS id, category, room_group_id::int AS room_group_id, catalog_category_name FROM service_items WHERE id IN ${sql([itSpa, itFoot, itFacial, itBath])}`;
    const itemById = new Map(itemsAfter.map((i) => [i.id, i]));
    expect(itemById.get(itSpa)!.category).toBe('SPA');
    expect(itemById.get(itFoot)!.category).toBe('包房足浴');
    expect(itemById.get(itFacial)!.roomGroupId).not.toBeNull();
    const specs = await sql<{ itemId: number; category: string; roomGroupId: number | null }[]>`
      SELECT item_id::int AS item_id, category, room_group_id::int AS room_group_id FROM service_item_spec_history WHERE item_id IN ${sql([itSpa, itFoot])}`;
    expect(specs.some((s) => s.itemId === itSpa && s.category === 'SPA身体')).toBe(true);
    expect(specs.some((s) => s.itemId === itFoot && s.category === '足浴包房')).toBe(true);

    // 核对技师清洗顺序：先按旧 SPA身体 展开技能，再刷 category，故按类技师未丢 SPA 项目！
    const techsAfter = await sql<{ id: number; allItems: boolean; skillItemIds: number[] }[]>`
      SELECT id::int AS id, all_items, skill_item_ids FROM technicians WHERE id IN ${sql([tAll!.id, tByCat!.id, tByItem!.id])}`;
    const techById = new Map(techsAfter.map((t) => [t.id, t]));
    expect(techById.get(tAll!.id)!.allItems).toBe(true);
    expect(techById.get(tByCat!.id)!.allItems).toBe(false);
    expect(techById.get(tByCat!.id)!.skillItemIds.map(Number)).toContain(itSpa);
    expect(techById.get(tByItem!.id)!.allItems).toBe(false);
    expect(techById.get(tByItem!.id)!.skillItemIds.map(Number)).toEqual([itFoot]);

    // 核对下游配置均已落定为 category_id
    const [rcRule] = await sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'room_center_rules'`;
    const itemCategoryIds = (rcRule!.value.itemCategoryIds ?? {}) as Record<string, number[]>;
    expect(itemCategoryIds[String(rcSpa!.id)]).toEqual([gSpa]);
    // 原「不限」的足浴包房列已显式落定为大堂按摩 + 包房足浴（不含助浴/护理）
    expect(itemCategoryIds[String(rcFoot!.id)]).toEqual(expect.arrayContaining([gLobby, gFootRoom]));
    expect(itemCategoryIds[String(rcFoot!.id)]).not.toContain(gBath);
    expect(itemCategoryIds[String(rcFoot!.id)]).not.toContain(gCare);
    // 无独立 room_center_rules 行的分店也已在 store_settings 中显式落定其房型列（不含浴区）
    const [branchRcRule] = await sql<{ value: Record<string, unknown> }[]>`
      SELECT value FROM store_settings WHERE store_id = ${branchStore!.id} AND key = 'room_center_rules'`;
    const branchIds = ((branchRcRule?.value?.itemCategoryIds ?? {}) as Record<string, number[]>)[String(rcBranchFoot!.id)];
    expect(branchIds).toEqual(expect.arrayContaining([gLobby, gFootRoom]));
    expect(branchIds).not.toContain(gBath);
    expect(branchIds).not.toContain(gCare);

    const [gmRule] = await sql<{ value: { roomGroupIds?: number[]; loungeGroupIds?: number[] } }[]>`SELECT value FROM settings WHERE key = 'guest_massage_config'`;
    expect(gmRule!.value.roomGroupIds).toEqual(expect.arrayContaining([gSpa, gFootRoom, gTcm]));
    expect(gmRule!.value.loungeGroupIds).toEqual([gLobby]);

    const [cvOld] = await sql<{ rules: CommissionRules }[]>`SELECT rules FROM commission_rule_versions WHERE id = ${cvRow!.id}`;
    expect(cvOld!.rules.perMinute?.categoryIds).toBeUndefined();
    const [cvAfter] = await sql<{ id: number; rules: CommissionRules }[]>`
      SELECT id::int AS id, rules FROM commission_rule_versions WHERE store_id = 1 ORDER BY id DESC LIMIT 1`;
    expect(cvAfter!.id).toBeGreaterThan(cvRow!.id);
    expect(cvAfter!.rules.perMinute?.categoryIds?.[String(gSpa)]).toBe('spa');
    expect(cvAfter!.rules.perMinute?.categoryIds?.[String(gFootRoom)]).toBe('care');

    // 核对历史已结明细提成一分不差
    const afterComm = lineCommission(cvAfter!.rules, {
      itemId: itSpa,
      roomGroupId: gSpa,
      category: 'SPA身体',
      tier: 'professional',
      quantity: 1,
      amount: 68000,
      callType: 'rotation',
      minutes: 70,
    });
    expect(afterComm.base).toBe(beforeComm.base);

    const [tplAfter] = await sql<{ scopeCategoryIds: number[] }[]>`SELECT scope_category_ids FROM coupon_templates WHERE id = ${tpl!.id}`;
    expect(tplAfter!.scopeCategoryIds.map(Number)).toEqual(expect.arrayContaining([gSpa, gFootRoom]));

    // 回滚 1199 → 1195 → 1194 并核对新列与迁移记录均已移除
    await rollback();
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql([...FILES, ...LATER])}`).toEqual([]);
    const colsLeft = await sql<{ columnName: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'item_room_groups' AND column_name IN ('venue_scope', 'guest_display_name', 'gift_eligible', 'hotkey', 'product_category_code')`;
    expect(colsLeft).toEqual([]);

    // 再次升级回来：幂等无报错且全部约束已校验
    expect(await migrate(sql)).toEqual([...FILES, ...LATER]);
    const unvalidated2 = await sql<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE conrelid IN ('item_room_groups'::regclass, 'price_catalog_entries'::regclass, 'service_item_spec_history'::regclass)
        AND NOT convalidated`;
    expect(unvalidated2).toEqual([]);
  });
});

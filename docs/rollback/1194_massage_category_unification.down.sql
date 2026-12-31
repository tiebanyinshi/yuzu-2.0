-- 回滚 1194_massage_category_unification.sql：撤销新增约束、列与迁移追加的按 ID 提成版本。
-- 先回滚 1195_massage_category_unification_validate.down.sql，再执行本脚本。
-- 旧列（service_items.category、technicians.skills、room_center_rules.itemCategories 等）始终未删，回退应用版本后仍可正常读取。
BEGIN;

ALTER TABLE commission_rule_versions DISABLE TRIGGER commission_rule_versions_append_only;
DELETE FROM commission_rule_versions WHERE note = '升级迁移：按摩分类改按编号关联' AND created_by IS NULL;
ALTER TABLE commission_rule_versions ENABLE TRIGGER commission_rule_versions_append_only;

ALTER TABLE coupon_templates DROP COLUMN IF EXISTS scope_category_ids;
ALTER TABLE service_item_spec_history DROP COLUMN IF EXISTS room_group_id;
ALTER TABLE price_catalog_entries DROP CONSTRAINT IF EXISTS price_catalog_entries_room_group_id_fkey;
ALTER TABLE price_catalog_entries DROP COLUMN IF EXISTS room_group_id;
ALTER TABLE technicians DROP COLUMN IF EXISTS all_items;

ALTER TABLE item_room_groups DROP CONSTRAINT IF EXISTS item_room_groups_venue_scope_check;
ALTER TABLE item_room_groups DROP CONSTRAINT IF EXISTS item_room_groups_guest_display_name_check;
ALTER TABLE item_room_groups DROP CONSTRAINT IF EXISTS item_room_groups_hotkey_check;
ALTER TABLE item_room_groups DROP CONSTRAINT IF EXISTS item_room_groups_product_category_code_check;
ALTER TABLE item_room_groups
  DROP COLUMN IF EXISTS product_category_code,
  DROP COLUMN IF EXISTS hotkey,
  DROP COLUMN IF EXISTS gift_eligible,
  DROP COLUMN IF EXISTS guest_display_name,
  DROP COLUMN IF EXISTS venue_scope;

COMMENT ON TABLE item_room_groups IS '按摩项目分类（店主 2026-12-18）：「房间 → 项目与房间」那张表的行，全公司一份；后台「价目与套餐 → 按摩项目分类」新增、改名、排顺序、删除空的。只管排房，不影响收银分类';
COMMENT ON COLUMN item_room_groups.name IS '项目分类名称（1–20 个字，不重名）；房态中心规则里房型能做、首选的项目分类按这个名字存，改名时一起改';

DELETE FROM schema_migrations WHERE version = '1194_massage_category_unification.sql';

COMMIT;

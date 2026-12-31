-- yuzu:no-transaction
-- 校验 1194_massage_category_unification.sql 新增的外键与 CHECK 约束，并在线建并发部分索引与快捷键唯一索引。
-- 风险已知：只校验约束与建索引，不改业务数据。回滚见 docs/rollback/1195_massage_category_unification_validate.down.sql。

ALTER TABLE item_room_groups VALIDATE CONSTRAINT item_room_groups_venue_scope_check;
ALTER TABLE item_room_groups VALIDATE CONSTRAINT item_room_groups_guest_display_name_check;
ALTER TABLE item_room_groups VALIDATE CONSTRAINT item_room_groups_hotkey_check;
ALTER TABLE item_room_groups VALIDATE CONSTRAINT item_room_groups_product_category_code_check;
ALTER TABLE price_catalog_entries VALIDATE CONSTRAINT price_catalog_entries_room_group_id_fkey;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS item_room_groups_hotkey_uq
  ON item_room_groups (hotkey) WHERE hotkey IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS price_catalog_entries_room_group_id_idx
  ON price_catalog_entries (room_group_id) WHERE room_group_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS service_item_spec_history_room_group_id_idx
  ON service_item_spec_history (room_group_id) WHERE room_group_id IS NOT NULL;

-- 回滚 1195_massage_category_unification_validate.sql：去掉并发索引并删登记。
-- VALIDATE 不用撤，外键与 CHECK 约束随 1194 的回滚一起去掉。先回滚 1195，再回滚 1194。
DROP INDEX IF EXISTS item_room_groups_hotkey_uq;
DROP INDEX IF EXISTS price_catalog_entries_room_group_id_idx;
DROP INDEX IF EXISTS service_item_spec_history_room_group_id_idx;
DELETE FROM schema_migrations WHERE version = '1195_massage_category_unification_validate.sql';

-- yuzu:no-transaction
-- 接 1022：收银项目到按摩项目分类的外键单独 VALIDATE（不在事务里跑：1022 先提交；校验只拿 SHARE UPDATE EXCLUSIVE），外键的索引 CONCURRENTLY 建。已做过的再跑一遍什么也不做。
-- 风险已知：只校验外键、建索引，不改数据。回滚：docs/rollback/1023_item_room_groups_validate.down.sql。
ALTER TABLE service_items VALIDATE CONSTRAINT service_items_room_group_id_fkey;
CREATE INDEX CONCURRENTLY IF NOT EXISTS service_items_room_group_id_idx ON service_items (room_group_id) WHERE room_group_id IS NOT NULL;

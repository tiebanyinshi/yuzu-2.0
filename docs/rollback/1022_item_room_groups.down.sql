-- 回滚 1022_item_room_groups.sql：去掉收银项目上的 room_group_id 与按摩项目分类表。
-- 排房退回按项目原来的分类：改过名、新建过的项目分类在房态中心规则里存的名字留着（对不上项目的行在「项目与房间」里照旧列出来，可以改回去）。
-- 先跑 1023 的回滚（去掉索引）。
ALTER TABLE service_items DROP CONSTRAINT IF EXISTS service_items_room_group_id_fkey;
ALTER TABLE service_items DROP COLUMN IF EXISTS room_group_id;
DROP TABLE IF EXISTS item_room_groups;
DELETE FROM schema_migrations WHERE version = '1022_item_room_groups.sql';

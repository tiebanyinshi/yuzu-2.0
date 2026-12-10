-- 回滚 981_room_category_group.sql：去掉房型的「大类」（房态页签回到一个房型一个页签）；crm_module 的注释改回 910 写的。
ALTER TABLE room_categories DROP CONSTRAINT IF EXISTS room_categories_group_name_check;
ALTER TABLE room_categories DROP COLUMN group_name;
COMMENT ON COLUMN room_categories.crm_module IS 'CRM模块（房型台账导入，所属板块，如 房态中心）';
DELETE FROM schema_migrations WHERE version = '981_room_category_group.sql';

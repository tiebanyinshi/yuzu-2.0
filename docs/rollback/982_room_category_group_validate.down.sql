-- 回滚 982_room_category_group_validate.sql：校验过的 CHECK 不用撤（981 的回滚连约束一起去掉），只去掉记录。
DELETE FROM schema_migrations WHERE version = '982_room_category_group_validate.sql';

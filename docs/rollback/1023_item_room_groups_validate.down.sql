-- 回滚 1023_item_room_groups_validate.sql：去掉外键的索引并删登记。VALIDATE 不用撤，外键本身随 1022 的回滚一起去掉。先回滚它，再回滚 1022。
DROP INDEX IF EXISTS service_items_room_group_id_idx;
DELETE FROM schema_migrations WHERE version = '1023_item_room_groups_validate.sql';

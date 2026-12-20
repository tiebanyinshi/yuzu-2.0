-- 回滚 1028_room_wait_vip_priority_validate.sql：去掉并发建的外键索引并删迁移登记；约束本身随 1027 回滚一并删除。先回滚 1028，再回滚 1027。
DROP INDEX IF EXISTS room_waits_target_category_id_fk_idx;
DELETE FROM schema_migrations WHERE version = '1028_room_wait_vip_priority_validate.sql';

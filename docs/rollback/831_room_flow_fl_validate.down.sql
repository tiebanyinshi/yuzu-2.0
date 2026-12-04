-- 回滚 831_room_flow_fl_validate.sql：撤掉校验步骤的迁移登记；约束本身随 830 的回滚恢复。先回滚它，再回滚 830。
DELETE FROM schema_migrations WHERE version = '831_room_flow_fl_validate.sql';

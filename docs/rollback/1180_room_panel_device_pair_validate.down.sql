-- 回滚 1180_room_panel_device_pair_validate.sql：VALIDATE 仅核验 1179 约束，无结构变更，仅移除迁移登记。
DELETE FROM schema_migrations WHERE version = '1180_room_panel_device_pair_validate.sql';

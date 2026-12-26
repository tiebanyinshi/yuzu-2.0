-- 回滚 1088_guest_massage_devices_validate.sql：VALIDATE 只核验 1087 建的约束，没有结构变更，只移除迁移登记。
DELETE FROM schema_migrations WHERE version = '1088_guest_massage_devices_validate.sql';

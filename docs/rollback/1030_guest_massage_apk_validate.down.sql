-- 回滚 1030_guest_massage_apk_validate.sql：VALIDATE 本身只核验既有约束，无结构变更，仅移除迁移登记记录。
DELETE FROM schema_migrations WHERE version = '1030_guest_massage_apk_validate.sql';

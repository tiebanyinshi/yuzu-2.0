-- 回滚 827_cabinet_tier_full_validate.sql：撤掉校验步骤的迁移登记；约束本身随 826 的回滚恢复。先回滚它，再回滚 826。
DELETE FROM schema_migrations WHERE version = '827_cabinet_tier_full_validate.sql';

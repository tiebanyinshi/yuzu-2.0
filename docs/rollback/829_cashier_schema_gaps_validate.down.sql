-- 回滚 829_cashier_schema_gaps_validate.sql：撤掉校验步骤的迁移登记；约束本身随 828 的回滚去掉。先回滚它，再回滚 828。
DELETE FROM schema_migrations WHERE version = '829_cashier_schema_gaps_validate.sql';

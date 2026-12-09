-- 回滚 934_pay_tx_scope_validate.sql：校验过的约束留着无妨（933 的回滚会去掉），只去掉迁移记录。先停服务、先备份。
DELETE FROM schema_migrations WHERE version = '934_pay_tx_scope_validate.sql';

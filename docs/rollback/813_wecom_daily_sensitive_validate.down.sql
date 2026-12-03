-- 回滚 813_wecom_daily_sensitive_validate.sql（8.3.33）：只是校验约束，没有要撤的数据；先回滚它，再回滚 812。
DELETE FROM schema_migrations WHERE version = '813_wecom_daily_sensitive_validate.sql';

-- 回滚 825_notification_daily_sensitive_validate.sql（8.3.51）：只是校验约束、建索引，没有要撤的数据；先回滚它，再回滚 824。
DROP INDEX IF EXISTS oa_notifications_daily_sensitive_idx;
DELETE FROM schema_migrations WHERE version = '825_notification_daily_sensitive_validate.sql';

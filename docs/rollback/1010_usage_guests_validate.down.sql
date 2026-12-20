-- 回滚 1010_usage_guests_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1009。
DELETE FROM schema_migrations WHERE version = '1010_usage_guests_validate.sql';

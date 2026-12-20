-- 回滚 1013_usage_guest_charges_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1012。
DELETE FROM schema_migrations WHERE version = '1013_usage_guest_charges_validate.sql';

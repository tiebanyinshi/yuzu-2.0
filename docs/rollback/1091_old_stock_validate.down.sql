-- 回滚 1091_old_stock_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1090。
DELETE FROM schema_migrations WHERE version = '1091_old_stock_validate.sql';

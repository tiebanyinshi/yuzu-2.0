-- 回滚 1148_old_stock_out_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1147。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1148_old_stock_out_validate.sql';
COMMIT;

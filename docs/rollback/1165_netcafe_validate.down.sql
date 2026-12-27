-- 回滚 1165_netcafe_validate.sql。校验没有要还原的结构，接着执行 1164_netcafe.down.sql。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1165_netcafe_validate.sql';
COMMIT;

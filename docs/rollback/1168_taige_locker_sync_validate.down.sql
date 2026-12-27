-- 回滚 1168_taige_locker_sync_validate.sql：校验没有要还原的结构，只去掉执行记录；接着执行 1167_taige_locker_sync.down.sql。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1168_taige_locker_sync_validate.sql';
COMMIT;

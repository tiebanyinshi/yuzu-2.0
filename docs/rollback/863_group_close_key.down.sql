-- 回滚 863_group_close_key.sql（1206-02 团队预订结束 / 取消带操作编号）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 丢掉结束 / 取消时记的操作编号：预订的状态、结束人、原因都不动；回到旧版以后结束 / 取消照旧按状态判断（重复点不会出错）。
BEGIN;
DROP INDEX IF EXISTS group_bookings_close_key_uq;
ALTER TABLE group_bookings DROP COLUMN IF EXISTS close_key;
DELETE FROM schema_migrations WHERE version = '863_group_close_key.sql';
COMMIT;

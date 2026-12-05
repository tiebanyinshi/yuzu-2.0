-- 回滚 850_technician_listed.sql（8.3.91 技师挂牌，1205-10）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 丢掉技师的「挂牌」标记：回到旧版以后所有技师都能上牌、排班、派钟（与升级前一样）。
BEGIN;
ALTER TABLE technicians DROP COLUMN IF EXISTS listed;
DELETE FROM schema_migrations WHERE version = '850_technician_listed.sql';
COMMIT;

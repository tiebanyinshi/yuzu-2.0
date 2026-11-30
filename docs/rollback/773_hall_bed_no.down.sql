-- 回滚 773_hall_bed_no.sql（8.2.37 休息大厅床位自定义编号）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：店里自定义的床位号（床位回到按空间编码显示）；空间本身、历史单据不动。
BEGIN;
DROP TRIGGER IF EXISTS spaces_bed_no_guard ON spaces;
DROP FUNCTION IF EXISTS yuzu_space_bed_no_guard();
DROP INDEX IF EXISTS spaces_bed_no_uq;
ALTER TABLE spaces DROP COLUMN IF EXISTS bed_no;
DELETE FROM schema_migrations WHERE version = '773_hall_bed_no.sql';
COMMIT;

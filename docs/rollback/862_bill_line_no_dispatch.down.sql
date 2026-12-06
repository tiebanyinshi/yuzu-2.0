-- 回滚 862_bill_line_no_dispatch.sql（1206-01 收银台补单的技师项目只记账、不派钟）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 丢掉明细的「只记账、不派钟」标记：回到旧版以后，在店客人这些没选技师的技师明细会重新出现在钟房「待派钟」里（与升级前一样）。
BEGIN;
ALTER TABLE bill_lines DROP COLUMN IF EXISTS no_dispatch;
DELETE FROM schema_migrations WHERE version = '862_bill_line_no_dispatch.sql';
COMMIT;

-- 回滚 770_procurement_v8232.sql（8.2.32 采购链路第一批：领料单来源）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：领料单的来源记录（核库领用 / 到货补发 / 手工）；领料单本身、发配记录都还在。
BEGIN;
DROP TRIGGER inv_issue_sources_append_only ON inv_issue_sources;
DROP TABLE inv_issue_sources;
DROP FUNCTION yuzu_inv_issue_sources_guard();
DELETE FROM schema_migrations WHERE version = '770_procurement_v8232.sql';
COMMIT;

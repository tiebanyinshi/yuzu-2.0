-- 回滚 776_request_reorder.sql（8.2.38 采购商城按原单再提）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：新单「从哪张原单再提」的记录；需求单本身不动。
BEGIN;
DROP INDEX IF EXISTS purchase_requests_reorder_of_idx;
ALTER TABLE purchase_requests DROP COLUMN IF EXISTS reorder_of;
DELETE FROM schema_migrations WHERE version = '776_request_reorder.sql';
COMMIT;

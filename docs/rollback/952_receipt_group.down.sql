-- 回滚 952_receipt_group.sql（收货一次验收几张采购单：同一次生成的几张收货单的分组）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 删的只是「哪几张收货单是同一次验收的」这条关联，每张收货单自己的采购单、仓、数量、金额、库存、应付都不动。
BEGIN;
DROP INDEX IF EXISTS inv_docs_receipt_group_idx;
ALTER TABLE inv_docs DROP COLUMN IF EXISTS receipt_group;
DELETE FROM schema_migrations WHERE version = '952_receipt_group.sql';
COMMIT;

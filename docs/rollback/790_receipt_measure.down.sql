-- 回滚 790_receipt_measure.sql（8.3.13 收货的计量方式）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 删这一列只丢「这条收货是按数量还是按重量登记」的标记，数量、金额、库存都不动。
BEGIN;
ALTER TABLE inv_doc_lines DROP CONSTRAINT IF EXISTS inv_doc_lines_measure_ck;
ALTER TABLE inv_doc_lines DROP COLUMN IF EXISTS measure;
DELETE FROM schema_migrations WHERE version = '790_receipt_measure.sql';
COMMIT;

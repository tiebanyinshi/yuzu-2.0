-- 回滚 1203_sourcing_quote_images.sql（采购登记的报价附截图，JD6）：先停服务、先备份；先回滚 1204，再执行本脚本。
-- 会丢掉：哪份报价附了哪几张截图（回到旧版以后页面上看不到，定标照旧只数有效报价的家数）。图片本体在 erp_images 里不动，
-- 每次附了哪几张在操作日志里（sourcing_doc 的 imageIds）。报价、询价单、定标结果都不动。
BEGIN;
ALTER TABLE sourcing_quotes DROP COLUMN IF EXISTS image_ids;
DELETE FROM schema_migrations WHERE version = '1203_sourcing_quote_images.sql';
COMMIT;

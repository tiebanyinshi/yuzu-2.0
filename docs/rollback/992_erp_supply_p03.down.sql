-- 回滚 992_erp_supply_p03.sql：去掉需求行的「供应商信息」与盘点单的「盘点库位」。
-- 申请人写过的供应商信息、盘点单记的库位会丢：回滚前先导出需求单、盘点单留底。
ALTER TABLE inv_docs DROP CONSTRAINT IF EXISTS inv_docs_count_locations_check;
ALTER TABLE inv_docs DROP COLUMN IF EXISTS count_locations;
ALTER TABLE purchase_request_lines DROP CONSTRAINT IF EXISTS purchase_request_lines_supplier_info_check;
ALTER TABLE purchase_request_lines DROP COLUMN IF EXISTS supplier_info;
DELETE FROM schema_migrations WHERE version = '992_erp_supply_p03.sql';

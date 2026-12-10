-- 662_erp_supply_p03.sql 的 CHECK 校验（两列刚加、都是默认值，校验不会失败；只扫表，不挡读写）。
-- 回滚：docs/rollback/663_erp_supply_p03_validate.down.sql。

ALTER TABLE purchase_request_lines VALIDATE CONSTRAINT purchase_request_lines_supplier_info_check;
ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_count_locations_check;

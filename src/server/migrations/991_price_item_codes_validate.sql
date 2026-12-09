-- 990_price_item_codes.sql 的外键与 CHECK 校验（新表很小；price_catalog_entries.item_code 刚加、全是空值，校验很快）。
-- 风险已知：新表只有 990 写进去的五行计数，VALIDATE 不会失败。
-- 回滚：docs/rollback/991_price_item_codes_validate.down.sql。

ALTER TABLE price_item_code_counters VALIDATE CONSTRAINT price_item_code_counters_sheet_check;
ALTER TABLE price_item_code_counters VALIDATE CONSTRAINT price_item_code_counters_last_no_check;
ALTER TABLE price_item_codes VALIDATE CONSTRAINT price_item_codes_store_id_fkey;
ALTER TABLE price_item_codes VALIDATE CONSTRAINT price_item_codes_created_by_fkey;
ALTER TABLE price_item_codes VALIDATE CONSTRAINT price_item_codes_entry_key_check;
ALTER TABLE price_item_codes VALIDATE CONSTRAINT price_item_codes_sheet_check;
ALTER TABLE price_item_codes VALIDATE CONSTRAINT price_item_codes_item_code_check;
ALTER TABLE price_item_codes VALIDATE CONSTRAINT price_item_codes_source_check;
ALTER TABLE price_catalog_entries VALIDATE CONSTRAINT price_catalog_entries_item_code_check;

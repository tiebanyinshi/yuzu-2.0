-- yuzu:no-transaction
-- 670_product_library.sql 的 CHECK 校验：取号计数表只有价目表的五行（store、entertainment、room、dish、massage），都合新的格式约束。
-- 风险已知：只核对 CHECK，表只有几行。
-- 回滚：docs/rollback/671_product_library_validate.down.sql。

ALTER TABLE price_item_code_counters VALIDATE CONSTRAINT price_item_code_counters_sheet_check;

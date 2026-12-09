-- 回滚 990_price_item_codes.sql：去掉价目表的项目编码（登记表、计数、条目上的编码列）。
-- 编码已经发出去（导出给门店、贴在单子上）以后回滚会丢掉「哪一项是哪个编码」：先导出一份价目表（带项目编码）留底再回滚。
DROP INDEX IF EXISTS price_catalog_entries_set_item_code_uq;
ALTER TABLE price_catalog_entries DROP CONSTRAINT IF EXISTS price_catalog_entries_item_code_check;
ALTER TABLE price_catalog_entries DROP COLUMN IF EXISTS item_code;
DROP TABLE price_item_codes;
DROP TABLE price_item_code_counters;
DELETE FROM schema_migrations WHERE version = '990_price_item_codes.sql';

-- 回滚 670_product_library.sql：去掉商品库（类目、商品档案、改动记录），取号计数表改回只许价目表的五个板块。
-- 商品库发出去的编码（SP / HY / TG / YH / QT 开头的，与商品库给没进价目表的菜品、项目取的 MD / YL / FX / CP / AM）回滚以后就没有登记了：
-- 先在「商品库」页导出一份清单留底再回滚。价目表自己的项目编码（price_item_codes、price_catalog_entries.item_code）不受影响；
-- 五个板块的计数不往回拨（商品库取过的号空着，以后价目表接着往上取，不会与留底的清单撞号）。
DROP TABLE product_sku_changes;
DROP TABLE product_skus;
DROP TABLE product_categories;
DELETE FROM price_item_code_counters WHERE sheet NOT IN ('store', 'entertainment', 'room', 'dish', 'massage');
ALTER TABLE price_item_code_counters DROP CONSTRAINT price_item_code_counters_sheet_check;
ALTER TABLE price_item_code_counters ADD CONSTRAINT price_item_code_counters_sheet_check CHECK (sheet IN ('store', 'entertainment', 'room', 'dish', 'massage'));
DELETE FROM schema_migrations WHERE version = '670_product_library.sql';

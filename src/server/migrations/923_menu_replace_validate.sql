-- yuzu:no-transaction
-- 922_menu_replace.sql 的 CHECK 与外键校验（新列全是默认值，校验很快）。
-- 风险已知：新列没有旧数据，VALIDATE 不会失败。
-- 回滚：docs/rollback/923_menu_replace_validate.down.sql。

ALTER TABLE price_catalog_entries VALIDATE CONSTRAINT price_catalog_entries_name_en_check;
ALTER TABLE price_catalog_entries VALIDATE CONSTRAINT price_catalog_entries_category_en_check;
ALTER TABLE price_catalog_entries VALIDATE CONSTRAINT price_catalog_entries_image_id_fkey;
ALTER TABLE service_items VALIDATE CONSTRAINT service_items_dish_name_en_check;
ALTER TABLE service_items VALIDATE CONSTRAINT service_items_dish_unit_check;

-- 回滚 922_menu_replace.sql：去掉价目表条目的英文、图片，数据集的「覆盖餐厅原有的菜」，菜品的英文名与单位。
-- 已经落到菜品上的图（service_items.dish_image_id，189 就有）、已经下架的菜、电子菜单里写进去的英文不动（那些是 189 / 121 的列）。
DROP INDEX IF EXISTS price_catalog_entries_image_id_idx;
ALTER TABLE price_catalog_entries DROP COLUMN image_id, DROP COLUMN category_en, DROP COLUMN name_en;
ALTER TABLE price_catalog_sets DROP COLUMN replace_dishes;
ALTER TABLE service_items DROP COLUMN dish_unit, DROP COLUMN dish_name_en;
DELETE FROM schema_migrations WHERE version = '922_menu_replace.sql';

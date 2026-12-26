-- yuzu:no-transaction
-- 1097_dept_assets_base.sql 的外键与 CHECK 校验（新表只有内置分类，materials、asset_cards 的新列全为空）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；只读一遍 materials 与 asset_cards。
-- 回滚：docs/rollback/1098_dept_assets_base_validate.down.sql。

ALTER TABLE material_categories VALIDATE CONSTRAINT material_categories_updated_by_fkey;
ALTER TABLE material_categories VALIDATE CONSTRAINT material_categories_code_check;
ALTER TABLE material_categories VALIDATE CONSTRAINT material_categories_name_check;
ALTER TABLE material_categories VALIDATE CONSTRAINT material_categories_text_check;
ALTER TABLE material_categories VALIDATE CONSTRAINT material_categories_mode_check;
ALTER TABLE material_categories VALIDATE CONSTRAINT material_categories_version_check;

ALTER TABLE materials VALIDATE CONSTRAINT materials_category_id_fkey;
ALTER TABLE materials VALIDATE CONSTRAINT materials_manage_mode_check;

ALTER TABLE warehouse_places VALIDATE CONSTRAINT warehouse_places_warehouse_id_fkey;
ALTER TABLE warehouse_places VALIDATE CONSTRAINT warehouse_places_image_id_fkey;
ALTER TABLE warehouse_places VALIDATE CONSTRAINT warehouse_places_created_by_fkey;
ALTER TABLE warehouse_places VALIDATE CONSTRAINT warehouse_places_text_check;
ALTER TABLE warehouse_places VALIDATE CONSTRAINT warehouse_places_version_check;

ALTER TABLE material_places VALIDATE CONSTRAINT material_places_place_fkey;
ALTER TABLE material_places VALIDATE CONSTRAINT material_places_warehouse_id_fkey;
ALTER TABLE material_places VALIDATE CONSTRAINT material_places_material_id_fkey;
ALTER TABLE material_places VALIDATE CONSTRAINT material_places_updated_by_fkey;
ALTER TABLE material_places VALIDATE CONSTRAINT material_places_par_check;

ALTER TABLE asset_cards VALIDATE CONSTRAINT asset_cards_place_id_fkey;

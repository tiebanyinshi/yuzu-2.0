-- 品牌部《厨房零点总表（中英对照）1208》覆盖餐厅菜品（店主 2026-12-09《品牌部餐厅菜单成本表》，设计见 docs/PRICE_CATALOG.md 第 11 节）：
--   ① 价目表条目存零点菜品的英文名、分类的英文与菜品图（表里一格「中文 换行 英文」、图片列是 WPS 嵌入单元格的图）；
--   ② 菜品（service_items）自己的英文名与单位：菜品管理里显示，从价目表生成电子菜单初稿时带过去；
--   ③ 价目表数据集加「覆盖餐厅原有的菜」：这份切换生效时，餐厅里没对上这份零点菜品的菜下架（不删）。
-- 只加列（常量默认值、可空，不重写表）；CHECK、外键先 NOT VALID，923 再 VALIDATE；新外键同时建索引。
-- 风险已知：不改现有数据；旧条目英文都是空、没有图，旧菜品英文与单位都是空（电子菜单照旧用自己的英文与单位）。
-- 回滚：先 docs/rollback/923_menu_replace_validate.down.sql，再 docs/rollback/922_menu_replace.down.sql。

ALTER TABLE price_catalog_entries
  ADD COLUMN name_en     text NOT NULL DEFAULT '',
  ADD COLUMN category_en text NOT NULL DEFAULT '',
  ADD COLUMN image_id    bigint;
ALTER TABLE price_catalog_entries ADD CONSTRAINT price_catalog_entries_name_en_check CHECK (char_length(name_en) <= 80) NOT VALID;
ALTER TABLE price_catalog_entries ADD CONSTRAINT price_catalog_entries_category_en_check CHECK (char_length(category_en) <= 32) NOT VALID;
ALTER TABLE price_catalog_entries ADD CONSTRAINT price_catalog_entries_image_id_fkey FOREIGN KEY (image_id) REFERENCES emenu_images (id) NOT VALID;
CREATE INDEX price_catalog_entries_image_id_idx ON price_catalog_entries (image_id);
COMMENT ON COLUMN price_catalog_entries.name_en IS '零点菜品的英文名（品牌部的表一格里「中文 换行 英文」的英文那行）；只由导入写，空 = 没有英文';
COMMENT ON COLUMN price_catalog_entries.category_en IS '零点菜品分类的英文（「中餐零点 换行 Chinese À La Carte」的英文那行）；空 = 没有英文';
COMMENT ON COLUMN price_catalog_entries.image_id IS '零点菜品的图（emenu_images，按内容存、只追加）：表格这一格里的图，在浏览器里压缩后逐张上传、按格子的图片编号对回；空 = 表里没有图';

ALTER TABLE price_catalog_sets ADD COLUMN replace_dishes boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN price_catalog_sets.replace_dishes IS '覆盖餐厅原有的菜：导入零点菜品时勾选；这份切换生效时，餐厅（不含酒水）里没对上这份零点菜品的菜一律下架，不删';

ALTER TABLE service_items
  ADD COLUMN dish_name_en text NOT NULL DEFAULT '',
  ADD COLUMN dish_unit    text NOT NULL DEFAULT '';
ALTER TABLE service_items ADD CONSTRAINT service_items_dish_name_en_check CHECK (char_length(dish_name_en) <= 80) NOT VALID;
ALTER TABLE service_items ADD CONSTRAINT service_items_dish_unit_check CHECK (char_length(dish_unit) <= 4) NOT VALID;
COMMENT ON COLUMN service_items.dish_name_en IS '菜品的英文名（价目表零点菜品落库时写）：菜品管理里显示，生成电子菜单初稿时带到电子菜单；空 = 没有英文';
COMMENT ON COLUMN service_items.dish_unit IS '菜品的单位（份、位……，价目表零点菜品落库时写）：生成电子菜单初稿时带过去；空 = 没写';

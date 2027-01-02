-- 饮品/菜品的基础规格与容量（店主 2027-01-02，docs/WATER_DRINKS.md 第 2、4 节，WD12）：
--   「比如对应饮品应该也有规格那些信息的吧，比如550ml」——独立于中文单位（dish_unit，最多 4 字，如「杯」）与平板营销小字（dish_tagline，要配英文），
--   记录基础规格/容量（如 550ml、330ml/瓶、约500ml；最多 24 个字，前后不带空格），在菜品管理、水吧饮品弹窗、水吧饮品表、吧台/点单页与商品库中统一展示。
-- 只加一列、默认空，不改已有数据与账本；CHECK 先 NOT VALID，1208 无事务 VALIDATE。
-- 回滚：先 docs/rollback/1208_dish_spec_validate.down.sql，再 docs/rollback/1207_dish_spec.down.sql。

ALTER TABLE service_items ADD COLUMN dish_spec text NOT NULL DEFAULT '';
ALTER TABLE service_items ADD CONSTRAINT service_items_dish_spec_check CHECK (char_length(dish_spec) <= 24 AND dish_spec = btrim(dish_spec)) NOT VALID;
COMMENT ON COLUMN service_items.dish_spec IS '饮品或菜品的基础规格/容量（如 550ml、330ml/瓶；最多 24 个字，前后不带空格）；空 = 未填';

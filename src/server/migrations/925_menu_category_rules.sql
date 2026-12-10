-- 菜单配置第 3a 批（店主 2026-12-10 MC8、MC11、MC12，docs/MENU_CONFIG.md 第 3.5、3.8 节）：点单规则。
--   ① dining_category_rules：每家店「点单分类 × 分区」能不能点。没有这一行的按默认算（和升级前一样）：
--      收费的分区什么都能点；自助的分区餐厅的菜免费、水吧果吧不能点（升级前自助桌只点餐厅的菜）。
--      access：on = 能（自助分区里是「免费」）、charge = 收钱，记手牌（只在自助分区有意义，第 3b 批起能选；收费分区按「能」算）、off = 不能。
--   ② service_items.sale_periods：按餐段卖（MC8）。空 = 照旧看 sale_windows（没设的全天）；{all} = 全天；其余为勾了的几个餐段，
--      两个餐段中间的空档不卖。餐段的起止时间读餐饮规则 mealPeriods（改了餐段时间，这几道菜跟着变）。
-- 新表的约束直接建（表是空的）；service_items 只加可空列，CHECK 先 NOT VALID，926 再 VALIDATE。新外键都有索引。不存金额。
-- 风险已知：只新建一张空表、给菜品加一列可空的列；不改任何已有数据，升级后点单的结果和升级前一样。
-- 回滚：先 docs/rollback/926_menu_category_rules_validate.down.sql，再 docs/rollback/925_menu_category_rules.down.sql。

CREATE TABLE dining_category_rules (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  zone_id     bigint NOT NULL REFERENCES dining_zones (id) ON DELETE CASCADE,
  -- 点单分类的编码（slotKey）：restaurant:餐饮、water:糖水、fruit
  slot        text NOT NULL CHECK (char_length(slot) BETWEEN 1 AND 40),
  access      text NOT NULL CHECK (access IN ('on', 'charge', 'off')),
  updated_by  bigint REFERENCES staff (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- 一个分区一个分类一行（也是按分区查、分区删掉时级联的索引）
CREATE UNIQUE INDEX dining_category_rules_zone_slot_key ON dining_category_rules (zone_id, slot);
CREATE INDEX dining_category_rules_store_idx ON dining_category_rules (store_id);
CREATE INDEX dining_category_rules_updated_by_idx ON dining_category_rules (updated_by);
COMMENT ON TABLE dining_category_rules IS '菜单配置第 3a 批：点单分类在各分区能不能点（on 能 / 自助分区免费，charge 收钱记手牌，off 不能）；没有行的按默认（收费分区都能点，自助分区餐厅免费、水吧果吧不能点）；不存金额';
COMMENT ON COLUMN dining_category_rules.slot IS '点单分类的编码（slotKey）：restaurant:餐饮、water:糖水、fruit；小分类改名、删掉以后这一行不再用到';
COMMENT ON COLUMN dining_category_rules.access IS 'on = 能（自助分区里是免费）；charge = 收钱，记手牌（只在自助分区有意义，收费分区按「能」算，MC12）；off = 不能点';

ALTER TABLE service_items ADD COLUMN sale_periods text[];
ALTER TABLE service_items ADD CONSTRAINT service_items_sale_periods_check
  CHECK (sale_periods IS NULL OR (cardinality(sale_periods) BETWEEN 1 AND 5 AND sale_periods <@ ARRAY['all', 'breakfast', 'lunch', 'dinner', 'supper']::text[])) NOT VALID;
COMMENT ON COLUMN service_items.sale_periods IS '按餐段卖（菜单配置 MC8）：空 = 照旧看 sale_windows（没设的全天）；{all} = 全天；其余为卖的几个餐段（早 breakfast、午 lunch、晚 dinner、夜宵 supper），两个餐段中间的空档不卖';

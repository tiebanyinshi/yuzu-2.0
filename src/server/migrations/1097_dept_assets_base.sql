-- 部门资产的底座（店主 2026-12-25 放行，设计见 docs/DEPT_ASSETS.md 第 2 节）：
--   ① material_categories：物品小类（门店分类表的 9 个大类、46 个小类）与管法——消耗 / 耐用 / 商品 / 布草。管法决定要不要填耗用、
--      坏了怎么走、成本什么时候算。内置的只有编码与名称，释义由门店导入自己的分类表；
--   ② materials 加三列：归到哪个小类（空 = 还没归类）、单独改的管法（空 = 照小类）、换过的旧编码（搜得到）。原来的文字分类照旧留着；
--   ③ warehouse_places / material_places：小仓里的位置（更衣区、部门库房……）与每样东西放在哪几处、每处应放多少。
--      位置只作标注：账仍是一个仓一个数，换位置不开单、不动账；应放数量只作参考，不随领用增减；
--   ④ asset_cards.place_id：设备放在哪个位置（原来的文字「存放位置」照旧留着）。
-- 只搭结构，这一版页面与接口还不用它，各分工线随后接上。外键、CHECK 先 NOT VALID，1098 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、给 materials 与 asset_cards 加可空列（former_codes 是带常量默认值的加列，不重写表），不改任何已有数据。
-- 回滚：先 docs/rollback/1098_dept_assets_base_validate.down.sql，再 docs/rollback/1097_dept_assets_base.down.sql。

-- ───────────── ① 物品分类 ─────────────
CREATE TABLE material_categories (
  id           bigserial PRIMARY KEY,
  code         text NOT NULL,
  major_name   text NOT NULL,
  name         text NOT NULL,
  definition   text NOT NULL DEFAULT '',
  contents     text NOT NULL DEFAULT '',
  manage_mode  text NOT NULL,
  active       boolean NOT NULL DEFAULT true,
  version      integer NOT NULL DEFAULT 1,
  updated_by   bigint,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT material_categories_code_key UNIQUE (code)
);
ALTER TABLE material_categories ADD CONSTRAINT material_categories_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE material_categories ADD CONSTRAINT material_categories_code_check CHECK (code ~ '^[0-9]{4}$') NOT VALID;
ALTER TABLE material_categories ADD CONSTRAINT material_categories_name_check
  CHECK (char_length(btrim(major_name)) BETWEEN 1 AND 20 AND char_length(btrim(name)) BETWEEN 1 AND 20) NOT VALID;
ALTER TABLE material_categories ADD CONSTRAINT material_categories_text_check
  CHECK (char_length(definition) <= 300 AND char_length(contents) <= 500) NOT VALID;
ALTER TABLE material_categories ADD CONSTRAINT material_categories_mode_check
  CHECK (manage_mode IN ('consume', 'durable', 'goods', 'linen')) NOT VALID;
ALTER TABLE material_categories ADD CONSTRAINT material_categories_version_check CHECK (version >= 1) NOT VALID;
CREATE INDEX material_categories_updated_by_idx ON material_categories (updated_by) WHERE updated_by IS NOT NULL;

COMMENT ON TABLE material_categories IS '物品小类与管法（docs/DEPT_ASSETS.md 第 2.1 节）：编码四位，前两位是大类；停用的不再给新物料选，已归类的照旧认得。不能删';
COMMENT ON COLUMN material_categories.code IS '小类编码，四位数字，前两位是大类编码；新 SKU 的编码 = 它 + 六位流水号';
COMMENT ON COLUMN material_categories.major_name IS '大类名称；同一个大类编码下的各行一样';
COMMENT ON COLUMN material_categories.definition IS '具体释义，门店导入自己的分类表时带进来';
COMMENT ON COLUMN material_categories.contents IS '包含内容，选小类时显示';
COMMENT ON COLUMN material_categories.manage_mode IS '怎么管：consume 消耗（填耗用）/ durable 耐用（只报损）/ goods 商品（卖出自动扣）/ linen 布草（走布草洗涤）';

INSERT INTO material_categories (code, major_name, name, manage_mode) VALUES
  ('0101', '食材类', '蔬菜类', 'consume'),
  ('0102', '食材类', '肉禽蛋类', 'consume'),
  ('0103', '食材类', '水产类', 'consume'),
  ('0104', '食材类', '粮油类', 'consume'),
  ('0105', '食材类', '调料类', 'consume'),
  ('0106', '食材类', '西点类', 'consume'),
  ('0107', '食材类', '水果类', 'consume'),
  ('0108', '食材类', '干果类', 'consume'),
  ('0109', '食材类', '饮品饮料类', 'consume'),
  ('0110', '食材类', '冷饮类', 'consume'),
  ('0111', '食材类', '干货类', 'consume'),
  ('0201', '日常消耗品', '洗护用品', 'consume'),
  ('0202', '日常消耗品', '一次性用品', 'consume'),
  ('0203', '日常消耗品', '护肤化妆品', 'consume'),
  ('0204', '日常消耗品', '纸制品', 'consume'),
  ('0205', '日常消耗品', '清洁用品', 'consume'),
  ('0206', '日常消耗品', '日常药品', 'consume'),
  ('0207', '日常消耗品', '赠品', 'consume'),
  ('0208', '日常消耗品', '其他消耗品', 'consume'),
  ('0301', '商品类', '香烟类', 'goods'),
  ('0302', '商品类', '白酒类', 'goods'),
  ('0303', '商品类', '红酒类', 'goods'),
  ('0304', '商品类', '洋酒类', 'goods'),
  ('0305', '商品类', '啤酒类', 'goods'),
  ('0306', '商品类', '服装类', 'goods'),
  ('0307', '商品类', '其他商品', 'goods'),
  ('0401', '布草类', '布草类', 'linen'),
  ('0402', '布草类', '浴服类', 'linen'),
  ('0501', '工装类', '工装类', 'durable'),
  ('0601', '工程物资', '工程材料', 'consume'),
  ('0602', '工程物资', '工程工具', 'durable'),
  ('0603', '工程物资', '灯具', 'consume'),
  ('0604', '工程物资', '其他工程物资', 'consume'),
  ('0701', '低值易耗品', '家具类', 'durable'),
  ('0702', '低值易耗品', '电器类', 'durable'),
  ('0703', '低值易耗品', '电子设备类', 'durable'),
  ('0704', '低值易耗品', '器皿用具类', 'durable'),
  ('0705', '低值易耗品', '厨房用具类', 'durable'),
  ('0706', '低值易耗品', '理疗设备类', 'durable'),
  ('0707', '低值易耗品', '装饰工艺品类', 'durable'),
  ('0708', '低值易耗品', '其他易耗品', 'durable'),
  ('0801', '办公用品', '办公用具类', 'consume'),
  ('0802', '办公用品', '宣传品', 'consume'),
  ('0901', '环境改造', '鲜花绿植类', 'consume'),
  ('0902', '环境改造', '绿化肥料类', 'consume'),
  ('0903', '环境改造', '其他环境改造消耗', 'consume')
ON CONFLICT (code) DO NOTHING;

-- ───────────── ② 物料归类 ─────────────
ALTER TABLE materials ADD COLUMN category_id bigint;
ALTER TABLE materials ADD COLUMN manage_mode text;
ALTER TABLE materials ADD COLUMN former_codes text[] NOT NULL DEFAULT '{}';
ALTER TABLE materials ADD CONSTRAINT materials_category_id_fkey FOREIGN KEY (category_id) REFERENCES material_categories (id) NOT VALID;
ALTER TABLE materials ADD CONSTRAINT materials_manage_mode_check
  CHECK (manage_mode IS NULL OR manage_mode IN ('consume', 'durable', 'goods', 'linen')) NOT VALID;
CREATE INDEX materials_category_id_idx ON materials (category_id) WHERE category_id IS NOT NULL;
CREATE INDEX materials_former_codes_idx ON materials USING gin (former_codes) WHERE former_codes <> '{}';
COMMENT ON COLUMN materials.category_id IS '归到哪个小类（material_categories）；空 = 还没归类。归类后文字分类 category 写成「大类/小类」';
COMMENT ON COLUMN materials.manage_mode IS '这一样单独改的管法，空 = 照小类的；都没有按消耗。读的时候用 manageModeSql，不自己拼';
COMMENT ON COLUMN materials.former_codes IS '换过的旧编码：按旧编码照样搜得到，也不再发给别的物料';

-- ───────────── ③ 仓里的位置 ─────────────
CREATE TABLE warehouse_places (
  id            bigserial PRIMARY KEY,
  warehouse_id  bigint NOT NULL,
  name          text NOT NULL,
  sort_no       integer NOT NULL DEFAULT 0,
  note          text NOT NULL DEFAULT '',
  image_id      bigint,
  active        boolean NOT NULL DEFAULT true,
  version       integer NOT NULL DEFAULT 1,
  created_by    bigint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- 给 material_places 的复合外键用：东西只能放在自己那个仓的位置上
  CONSTRAINT warehouse_places_id_warehouse_key UNIQUE (id, warehouse_id)
);
ALTER TABLE warehouse_places ADD CONSTRAINT warehouse_places_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) NOT VALID;
ALTER TABLE warehouse_places ADD CONSTRAINT warehouse_places_image_id_fkey FOREIGN KEY (image_id) REFERENCES erp_images (id) NOT VALID;
ALTER TABLE warehouse_places ADD CONSTRAINT warehouse_places_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE warehouse_places ADD CONSTRAINT warehouse_places_text_check
  CHECK (char_length(btrim(name)) BETWEEN 1 AND 20 AND char_length(note) <= 100) NOT VALID;
ALTER TABLE warehouse_places ADD CONSTRAINT warehouse_places_version_check CHECK (version >= 1) NOT VALID;
CREATE UNIQUE INDEX warehouse_places_active_name_uq ON warehouse_places (warehouse_id, name) WHERE active;
CREATE INDEX warehouse_places_image_id_idx ON warehouse_places (image_id) WHERE image_id IS NOT NULL;
CREATE INDEX warehouse_places_created_by_idx ON warehouse_places (created_by);
COMMENT ON TABLE warehouse_places IS '仓里的位置（docs/DEPT_ASSETS.md 第 2.2 节）：更衣区、部门库房这样的地方，只作标注，不分账。不用了停用，不删';
COMMENT ON COLUMN warehouse_places.sort_no IS '从小到大就是盘点路线';
COMMENT ON COLUMN warehouse_places.image_id IS '位置的照片（选填），新人照着找';

CREATE TABLE material_places (
  warehouse_id  bigint NOT NULL,
  material_id   bigint NOT NULL,
  place_id      bigint NOT NULL,
  par_milli     bigint,
  receive_here  boolean NOT NULL DEFAULT false,
  updated_by    bigint NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (warehouse_id, material_id, place_id)
);
ALTER TABLE material_places ADD CONSTRAINT material_places_place_fkey
  FOREIGN KEY (place_id, warehouse_id) REFERENCES warehouse_places (id, warehouse_id) NOT VALID;
ALTER TABLE material_places ADD CONSTRAINT material_places_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) NOT VALID;
ALTER TABLE material_places ADD CONSTRAINT material_places_material_id_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE material_places ADD CONSTRAINT material_places_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE material_places ADD CONSTRAINT material_places_par_check CHECK (par_milli IS NULL OR par_milli > 0) NOT VALID;
CREATE UNIQUE INDEX material_places_receive_uq ON material_places (warehouse_id, material_id) WHERE receive_here;
CREATE INDEX material_places_place_idx ON material_places (place_id, warehouse_id);
CREATE INDEX material_places_material_id_idx ON material_places (material_id);
CREATE INDEX material_places_updated_by_idx ON material_places (updated_by);
COMMENT ON TABLE material_places IS '某个仓的某样东西放在哪些位置：只作标注，换位置直接改，不开单、不动结存';
COMMENT ON COLUMN material_places.par_milli IS '应放数量（库存单位的千分之一），只作参考，不随领用增减；空 = 没填';
COMMENT ON COLUMN material_places.receive_here IS '来货先放这里：一样东西在一个仓最多标一处';

-- ───────────── ④ 设备放在哪 ─────────────
ALTER TABLE asset_cards ADD COLUMN place_id bigint;
ALTER TABLE asset_cards ADD CONSTRAINT asset_cards_place_id_fkey FOREIGN KEY (place_id) REFERENCES warehouse_places (id) NOT VALID;
CREATE INDEX asset_cards_place_id_idx ON asset_cards (place_id) WHERE place_id IS NOT NULL;
COMMENT ON COLUMN asset_cards.place_id IS '放在小仓的哪个位置；空 = 没标。原来的文字「存放位置」location 照旧留着';

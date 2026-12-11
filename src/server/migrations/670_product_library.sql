-- 商品库（店主 2026-12-11，设计见 docs/PRODUCT_LIBRARY.md）：全部消费类目统一建档——类目树、SKU 编码登记、改动记录。
--   能卖、能记到账单上的东西散在十来张表里（消费项目 service_items、票种、餐段、价目表条目、充值套餐、次卡、券、管家套餐……），
--   只有价目表那一块有编码（迁移 660）。商品库不替换这些表，在它们上面加一层登记：每样东西一个编码、一个类目。
--   · product_categories：类目，最多三级。编码 = 上一级编码 + 「-」+ 两位序号（AM、AM-01、AM-01-02）；一级的编码就是 SKU 编码的前缀。
--     内置的一级、二级由程序按 src/shared/product-library.ts 的清单补齐（应用启动与每次同步时，没有的才建），迁移不写类目数据。
--   · product_skus：一样商品一行，按（来源种类，来源里的编号）认。sku_code = 一级类目前缀 + 顺序号，发出去不变、不重用；
--     归不了类的先登记、不发码（sku_code 与 category_id 一起为空，「待建档」），人归类时才取号。
--     价目表已经发了项目编码的原样沿用（code_origin = price），别的由商品库取号（library）。
--   · product_sku_changes：建档、归类、换码、档案删了的记录，只追加。
--   · 取号与价目表共用 price_item_code_counters（同一个前缀只有一套计数，不会发出两个一样的编码）：原来只许五个板块，
--     这里把板块名的 CHECK 换成格式约束，新的一级类目各占一行（p_ + 小写前缀，程序建一级类目时插入）。
-- 全公司一套、不按店分（与价目、会员一样）。新表是空的，约束直接写在表上；改的那一条 CHECK 先 NOT VALID，671 再校验。
-- 存量商品由应用启动时一次建档（程序按规则归类、取号，迁移不改业务数据），之后每分钟的任务与打开商品库时补新来的。
-- 风险已知：DROP CONSTRAINT 只去掉计数表上「板块只能是五个」的名单（表只有五行），同一句话里换成格式约束；不删表、不改现有数据。
-- 回滚：先 docs/rollback/671_product_library_validate.down.sql，再 docs/rollback/670_product_library.down.sql。

CREATE TABLE product_categories (
  id             bigserial PRIMARY KEY,
  code           text NOT NULL UNIQUE CHECK (code ~ '^[A-Z]{2}(-[0-9]{2}){0,2}$'),
  parent_id      bigint REFERENCES product_categories (id),
  level          smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
  prefix         text NOT NULL CHECK (prefix ~ '^[A-Z]{2}$'),
  name           text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 16),
  note           text NOT NULL DEFAULT '' CHECK (char_length(note) <= 100),
  sort_order     integer NOT NULL DEFAULT 0,
  active         boolean NOT NULL DEFAULT true,
  builtin        boolean NOT NULL DEFAULT false,
  counter_key    text CHECK (counter_key ~ '^[a-z][a-z0-9_]{1,23}$'),
  last_child_no  integer NOT NULL DEFAULT 0 CHECK (last_child_no BETWEEN 0 AND 98),
  version        integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by     bigint REFERENCES staff (id),
  updated_by     bigint REFERENCES staff (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_categories_root_check CHECK ((level = 1) = (parent_id IS NULL)),
  CONSTRAINT product_categories_prefix_code_check CHECK (prefix = left(code, 2)),
  CONSTRAINT product_categories_level_code_check CHECK (char_length(code) = 2 + (level - 1) * 3),
  CONSTRAINT product_categories_counter_check CHECK ((level = 1) = (counter_key IS NOT NULL)),
  CONSTRAINT product_categories_builtin_active_check CHECK (active OR NOT builtin)
);
CREATE INDEX product_categories_parent_fk_idx ON product_categories (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX product_categories_created_by_fk_idx ON product_categories (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX product_categories_updated_by_fk_idx ON product_categories (updated_by) WHERE updated_by IS NOT NULL;
-- 同一级下面不重名（不分大小写、不管空格）；一级的计数行不共用
CREATE UNIQUE INDEX product_categories_sibling_name_uq ON product_categories (coalesce(parent_id, 0), lower(regexp_replace(name, '\s+', '', 'g')));
CREATE UNIQUE INDEX product_categories_counter_key_uq ON product_categories (counter_key) WHERE counter_key IS NOT NULL;

CREATE TABLE product_skus (
  id               bigserial PRIMARY KEY,
  source_kind      text NOT NULL CHECK (source_kind ~ '^[a-z][a-z_]{1,23}$'),
  source_key       text NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 400),
  sku_code         text UNIQUE CHECK (sku_code ~ '^[A-Z]{2}[0-9]{4,6}$'),
  code_origin      text CHECK (code_origin IN ('price', 'library')),
  category_id      bigint REFERENCES product_categories (id),
  category_locked  boolean NOT NULL DEFAULT false,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  former_codes     text[] NOT NULL DEFAULT '{}',
  note             text NOT NULL DEFAULT '' CHECK (char_length(note) <= 100),
  gone             boolean NOT NULL DEFAULT false,
  version          integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  filed_by         bigint REFERENCES staff (id),
  registered_at    timestamptz NOT NULL DEFAULT now(),
  coded_at         timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_skus_source_uq UNIQUE (source_kind, source_key),
  CONSTRAINT product_skus_filed_check CHECK ((sku_code IS NULL) = (category_id IS NULL) AND (sku_code IS NULL) = (code_origin IS NULL) AND (sku_code IS NULL) = (coded_at IS NULL))
);
CREATE INDEX product_skus_category_fk_idx ON product_skus (category_id) WHERE category_id IS NOT NULL;
CREATE INDEX product_skus_filed_by_fk_idx ON product_skus (filed_by) WHERE filed_by IS NOT NULL;

CREATE TABLE product_sku_changes (
  id          bigserial PRIMARY KEY,
  sku_id      bigint NOT NULL REFERENCES product_skus (id),
  action      text NOT NULL CHECK (action ~ '^[a-z][a-z_]{1,23}$'),
  detail      jsonb NOT NULL DEFAULT '{}',
  staff_id    bigint REFERENCES staff (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_sku_changes_sku_fk_idx ON product_sku_changes (sku_id, id);
CREATE INDEX product_sku_changes_staff_fk_idx ON product_sku_changes (staff_id) WHERE staff_id IS NOT NULL;

-- 取号计数：板块名从「只能是价目表的五个」放开成格式约束，新的一级类目各插一行（程序建一级类目时）
ALTER TABLE price_item_code_counters DROP CONSTRAINT price_item_code_counters_sheet_check;
ALTER TABLE price_item_code_counters ADD CONSTRAINT price_item_code_counters_sheet_check CHECK (sheet ~ '^[a-z][a-z0-9_]{1,23}$') NOT VALID;

COMMENT ON TABLE product_categories IS '商品库的类目（docs/PRODUCT_LIBRARY.md）：最多三级，全公司一套；一级的编码是 SKU 编码的前缀，内置的由程序按清单补齐';
COMMENT ON COLUMN product_categories.code IS '类目编码：一级两位大写字母（AM），下一级加「-」与两位序号（AM-01、AM-01-02）；建了不改';
COMMENT ON COLUMN product_categories.prefix IS '所属一级类目的前缀（= 编码前两位）';
COMMENT ON COLUMN product_categories.builtin IS '内置的类目（程序清单里的）：能改名、不能停用';
COMMENT ON COLUMN product_categories.counter_key IS '只有一级有：SKU 取号用 price_item_code_counters 的哪一行（价目表原有的五个板块沿用原来那一行）';
COMMENT ON COLUMN product_categories.last_child_no IS '下一级用到第几号（01–98 自动排，99 留给「其他」）';
COMMENT ON TABLE product_skus IS '商品库的商品档案（docs/PRODUCT_LIBRARY.md）：一样能卖、能记到账单上的东西一行，记它的 SKU 编码与类目；名称、价格、上下架仍在原来的档案里';
COMMENT ON COLUMN product_skus.source_kind IS '档案在哪：service_item 消费项目 / ticket_type 票种 / meal_period 餐段 / price_entry 价目表条目 / recharge_plan 充值套餐 / count_card_type 次卡 / coupon_template 券 / group_package 管家套餐 / builtin 系统收费';
COMMENT ON COLUMN product_skus.source_key IS '来源里的编号：表的 id、餐段的英文名、价目表的项目编码、系统收费的键';
COMMENT ON COLUMN product_skus.sku_code IS 'SKU 编码：一级类目前缀 + 顺序号（AM0012），发出去不变、不重用；还没归类的为空（待建档）';
COMMENT ON COLUMN product_skus.code_origin IS '编码是谁发的：price 价目表的项目编码（跟着价目表走）/ library 商品库取的号';
COMMENT ON COLUMN product_skus.category_locked IS '人归过类：自动归类不再动它';
COMMENT ON COLUMN product_skus.name IS '名称快照（搜索与来源删掉以后还认得出是什么；每次同步跟着来源更新）';
COMMENT ON COLUMN product_skus.former_codes IS '换一级类目以前用过的编码：作废留档、不重用，搜得到';
COMMENT ON COLUMN product_skus.gone IS '原来的档案已经删掉了：编码留着不重用';
COMMENT ON COLUMN product_skus.filed_by IS '最后归类的人；程序自动归的为空';
COMMENT ON TABLE product_sku_changes IS '商品库的改动记录（只追加）：建档 register、归类 file、换码 recode、价目表条目对上消费项目 link、档案删了 gone / 恢复 back、改备注 note；detail 写改前改后';
COMMENT ON COLUMN product_sku_changes.staff_id IS '经办人；程序自动做的（建档、跟着价目表换码）为空';

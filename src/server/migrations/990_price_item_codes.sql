-- 价目表的项目编码（店主 2026-12-09《ERP 供应链模块优化》需求 11，设计见 docs/ERP_SUPPLY_1209.md 第 6 节）：
--   门店、娱乐、房型、菜品、按摩及助浴五个板块的每一项有一个编码：板块前缀 + 顺序号（如 YL0001），全系统唯一，生成后不变（改名、改价都不变），
--   默认不能手改。前缀由程序按板块给（src/shared/price-catalog.ts 的 PRICE_ITEM_CODE_PREFIX，待确认 ES5），库里只按板块记顺序号。
--   · price_item_code_counters：每个板块用到第几号（五行，取号时 FOR UPDATE，号不跳、不重复）；
--   · price_item_codes：编码登记——这家门店的一项（与对接收银项目同一个名称键 priceNameKey）对上哪个编码。
--     一份价目表是一次导入，跨版本认的是名称键：重新导入、只导一张表时同名的一项拿回原来的编码；改名时把新名称也登记到同一个编码；
--   · price_catalog_entries.item_code：条目上记一份（列表、详情、导出直接读），同一份价目表里不重复。
-- 存量条目的编码由应用启动时一次补上（程序算名称键，与对接同一个算法，迁移不改数据），补号记审计。
-- 外键、CHECK 先 NOT VALID，991 再 VALIDATE；外键各建索引。
-- 风险已知：只建新表、加一列可空的列与一个部分唯一索引（新列全是空值，建索引很快），不改现有数据。
-- 回滚：先 docs/rollback/991_price_item_codes_validate.down.sql，再 docs/rollback/990_price_item_codes.down.sql。

CREATE TABLE price_item_code_counters (
  sheet    text PRIMARY KEY,
  last_no  integer NOT NULL DEFAULT 0
);
ALTER TABLE price_item_code_counters ADD CONSTRAINT price_item_code_counters_sheet_check CHECK (sheet IN ('store', 'entertainment', 'room', 'dish', 'massage')) NOT VALID;
ALTER TABLE price_item_code_counters ADD CONSTRAINT price_item_code_counters_last_no_check CHECK (last_no BETWEEN 0 AND 999999) NOT VALID;
INSERT INTO price_item_code_counters (sheet) VALUES ('store'), ('entertainment'), ('room'), ('dish'), ('massage');

CREATE TABLE price_item_codes (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store(),
  entry_key   text NOT NULL,
  sheet       text NOT NULL,
  item_code   text NOT NULL,
  source      text NOT NULL,
  created_by  bigint,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE price_item_codes ADD CONSTRAINT price_item_codes_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE price_item_codes ADD CONSTRAINT price_item_codes_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE price_item_codes ADD CONSTRAINT price_item_codes_entry_key_check CHECK (char_length(entry_key) BETWEEN 3 AND 400) NOT VALID;
ALTER TABLE price_item_codes ADD CONSTRAINT price_item_codes_sheet_check CHECK (sheet IN ('store', 'entertainment', 'room', 'dish', 'massage')) NOT VALID;
ALTER TABLE price_item_codes ADD CONSTRAINT price_item_codes_item_code_check CHECK (item_code ~ '^[A-Z]{2}[0-9]{4,6}$') NOT VALID;
ALTER TABLE price_item_codes ADD CONSTRAINT price_item_codes_source_check CHECK (source IN ('backfill', 'import', 'add', 'rename', 'reassign')) NOT VALID;
CREATE UNIQUE INDEX price_item_codes_store_key_uq ON price_item_codes (store_id, entry_key);
CREATE INDEX price_item_codes_item_code_idx ON price_item_codes (item_code);
CREATE INDEX price_item_codes_created_by_fk_idx ON price_item_codes (created_by) WHERE created_by IS NOT NULL;

ALTER TABLE price_catalog_entries ADD COLUMN item_code text;
ALTER TABLE price_catalog_entries ADD CONSTRAINT price_catalog_entries_item_code_check CHECK (item_code IS NULL OR item_code ~ '^[A-Z]{2}[0-9]{4,6}$') NOT VALID;
CREATE UNIQUE INDEX price_catalog_entries_set_item_code_uq ON price_catalog_entries (set_id, item_code) WHERE item_code IS NOT NULL;

COMMENT ON TABLE price_item_code_counters IS 'ERP 供应链优化需求 11：价目表项目编码每个板块用到第几号（全系统一份，取号时锁这一行）';
COMMENT ON TABLE price_item_codes IS 'ERP 供应链优化需求 11：价目表项目编码登记——门店的一项（名称键，同 price_catalog_links.entry_key）对上的编码；改名时新名称也登记到同一个编码';
COMMENT ON COLUMN price_item_codes.entry_key IS '名称键 priceNameKey：表|板块或餐段|分类|名称（去空格、小写）';
COMMENT ON COLUMN price_item_codes.item_code IS '项目编码：板块前缀 + 顺序号（YL0001），生成后不变';
COMMENT ON COLUMN price_item_codes.source IS '怎么登记的：backfill 存量补号 / import 导入 / add 单条新增 / rename 改名带过来 / reassign 同一份里撞号另取';
COMMENT ON COLUMN price_item_codes.created_by IS '经办人；存量补号（应用启动时）为空';
COMMENT ON COLUMN price_catalog_entries.item_code IS '项目编码（ERP 供应链优化需求 11）：同一项跨版本不变；门票、夜间票、餐票（不在价目表里管）为空';

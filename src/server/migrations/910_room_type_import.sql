-- 空间台账新模版「房型台账」第二批（店主 2026-12-07《CRM空间台账模版替换与导入需求说明》，docs/SPACES.md 第 13 节，PENDING_DECISIONS SL1–SL10）。
--   room_categories（房态中心的房型）加模版里的五样：收费参考、费用备注、区域、CRM模块、其他备注（导入时写，导出时带出）；
--   spaces 加「直接指定的房型」room_category_id 与几人房 room_kind：模版按房号把房间放进房型，房态中心先看直接指定的、没指定的照旧按业态归；
--   新表 room_type_imports：每一次导入的记录（经办人、时间、方式、新建 / 更新 / 未变 / 停用条数、没确认的新房型），只追加。
-- 外键、CHECK 先 NOT VALID，911 再校验。
-- 风险已知：只加列、加表，新列都有默认值（空字符串 / 空），不改现有数据；房态中心的分组在没有直接指定的房间时与升级前一样。
-- 回滚：先 docs/rollback/911_room_type_import_validate.down.sql，再 docs/rollback/910_room_type_import.down.sql。

ALTER TABLE room_categories
  ADD COLUMN fee_ref    text NOT NULL DEFAULT '',
  ADD COLUMN fee_note   text NOT NULL DEFAULT '',
  ADD COLUMN area       text NOT NULL DEFAULT '',
  ADD COLUMN crm_module text NOT NULL DEFAULT '',
  ADD COLUMN other_note text NOT NULL DEFAULT '';
ALTER TABLE room_categories ADD CONSTRAINT room_categories_import_text_check
  CHECK (char_length(fee_ref) <= 60 AND char_length(fee_note) <= 200 AND char_length(area) <= 8 AND char_length(crm_module) <= 12 AND char_length(other_note) <= 200) NOT VALID;
COMMENT ON COLUMN room_categories.fee_ref IS '收费参考（房型台账导入，原文，如「399/2H起开」；只展示，不参与计费）';
COMMENT ON COLUMN room_categories.fee_note IS '费用备注（房型台账导入，保留换行）';
COMMENT ON COLUMN room_categories.area IS '区域（房型台账导入，如 SPA）';
COMMENT ON COLUMN room_categories.crm_module IS 'CRM模块（房型台账导入，所属板块，如 房态中心）';
COMMENT ON COLUMN room_categories.other_note IS '其他备注（房型台账导入）';

ALTER TABLE spaces
  ADD COLUMN room_category_id bigint,
  ADD COLUMN room_kind        text NOT NULL DEFAULT '';
ALTER TABLE spaces ADD CONSTRAINT spaces_room_category_id_fkey FOREIGN KEY (room_category_id) REFERENCES room_categories (id) NOT VALID;
ALTER TABLE spaces ADD CONSTRAINT spaces_room_kind_check CHECK (char_length(room_kind) <= 12) NOT VALID;
CREATE INDEX spaces_room_category_id_fk_idx ON spaces (room_category_id) WHERE room_category_id IS NOT NULL;
COMMENT ON COLUMN spaces.room_category_id IS '直接指定的房态中心房型（房型台账导入按房号写）；空 = 照旧按业态归房型';
COMMENT ON COLUMN spaces.room_kind IS '几人房（房型台账「房间备注」里的类型，如 单人间、双人间）；空 = 没写';

CREATE TABLE room_type_imports (
  id              bigserial PRIMARY KEY,
  store_id        bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  mode            text NOT NULL CHECK (mode IN ('replace', 'overlay')),
  file_name       text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  file_sha256     text NOT NULL,
  type_count      integer NOT NULL CHECK (type_count >= 0),
  created_types   integer NOT NULL DEFAULT 0 CHECK (created_types >= 0),
  updated_types   integer NOT NULL DEFAULT 0 CHECK (updated_types >= 0),
  unchanged_types integer NOT NULL DEFAULT 0 CHECK (unchanged_types >= 0),
  removed_types   integer NOT NULL DEFAULT 0 CHECK (removed_types >= 0),
  created_rooms   integer NOT NULL DEFAULT 0 CHECK (created_rooms >= 0),
  updated_rooms   integer NOT NULL DEFAULT 0 CHECK (updated_rooms >= 0),
  removed_rooms   integer NOT NULL DEFAULT 0 CHECK (removed_rooms >= 0),
  skipped_types   text[] NOT NULL DEFAULT '{}',
  client_key      uuid NOT NULL UNIQUE,
  request_hash    text NOT NULL,
  created_by      bigint NOT NULL REFERENCES staff (id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX room_type_imports_store_idx ON room_type_imports (store_id, id DESC);
CREATE INDEX room_type_imports_created_by_idx ON room_type_imports (created_by);
CREATE TRIGGER room_type_imports_immutable BEFORE UPDATE OR DELETE ON room_type_imports FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE room_type_imports IS '房型台账导入记录（2026-12-07）：方式 replace 更替所有房型 / overlay 覆盖房型，房型与房间的新建、更新、未变、停用条数，没确认的新房型；只追加';

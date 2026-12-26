-- 旧货入库临时入口与待补资料（店主 2026-12-24、2026-12-26，设计见 docs/OLD_STOCK.md）：
--   ① old_stock_imports：每次「旧货入库」一行（只追加）。库管把仓库原有的货按现有数量录进总仓：系统里有的加数量，没有的按小类自动编码建好；
--   ② material_merges：其实系统里已有的，并到原来那一样的记录（只追加），各仓的结存一出一进；
--   ③ materials 加三列：old_stock_id 由哪次旧货入库建的（小类、参考价、供应商没填齐的就是「待补资料」，不另存状态）、
--      old_stock_key 库管当时写的名称（同一份表再录一次认得出来）、merged_into_id 并到了哪一样；
--   ④ inv_docs 加两列：old_stock_id 旧货入库生成的初始库存单、material_merge_id 合并生成的调出 / 调入单；
--   ⑤ 操作编号加两类：old_stock、material_merge（在当时的约束上追加，不照旧名单重建）。
-- 外键、CHECK 先 NOT VALID，1091 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、加可空列，不改任何已有数据，加列不重写表；materials、inv_docs 上新建的索引都是部分索引，建的时候是空的。
-- 回滚：先 docs/rollback/1091_old_stock_validate.down.sql，再 docs/rollback/1090_old_stock.down.sql。

-- ───────────── ① 旧货入库 ─────────────
CREATE TABLE old_stock_imports (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store(),
  client_key  uuid NOT NULL,
  file_name   text NOT NULL DEFAULT '',
  row_count   integer NOT NULL,
  new_count   integer NOT NULL,
  doc_count   integer NOT NULL,
  created_by  bigint NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE old_stock_imports ADD CONSTRAINT old_stock_imports_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE old_stock_imports ADD CONSTRAINT old_stock_imports_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE old_stock_imports ADD CONSTRAINT old_stock_imports_file_name_check CHECK (char_length(file_name) <= 120) NOT VALID;
ALTER TABLE old_stock_imports ADD CONSTRAINT old_stock_imports_count_check
  CHECK (row_count > 0 AND new_count BETWEEN 0 AND row_count AND doc_count BETWEEN 1 AND row_count) NOT VALID;
CREATE UNIQUE INDEX old_stock_imports_client_key_uq ON old_stock_imports (client_key);
CREATE INDEX old_stock_imports_store_id_fk_idx ON old_stock_imports (store_id);
CREATE INDEX old_stock_imports_created_by_fk_idx ON old_stock_imports (created_by);
CREATE TRIGGER old_stock_imports_append_only BEFORE UPDATE OR DELETE ON old_stock_imports
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE old_stock_imports IS '旧货入库（临时入口）：库管每次确认入库一行，只追加；只记数量，不记货款';
COMMENT ON COLUMN old_stock_imports.file_name IS '从表格导入时的文件名；逐样录入的为空';
COMMENT ON COLUMN old_stock_imports.row_count IS '这次入库几样';
COMMENT ON COLUMN old_stock_imports.new_count IS '其中系统里没有、自动新建的几样';
COMMENT ON COLUMN old_stock_imports.doc_count IS '生成了几张初始库存单（一张最多 100 行）';

-- ───────────── ② 合并记录 ─────────────
CREATE TABLE material_merges (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store(),
  client_key   uuid NOT NULL,
  from_id      bigint NOT NULL,
  into_id      bigint NOT NULL,
  moved_milli  bigint NOT NULL,
  created_by   bigint NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE material_merges ADD CONSTRAINT material_merges_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE material_merges ADD CONSTRAINT material_merges_from_id_fkey FOREIGN KEY (from_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE material_merges ADD CONSTRAINT material_merges_into_id_fkey FOREIGN KEY (into_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE material_merges ADD CONSTRAINT material_merges_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE material_merges ADD CONSTRAINT material_merges_check CHECK (from_id <> into_id AND moved_milli >= 0) NOT VALID;
CREATE UNIQUE INDEX material_merges_client_key_uq ON material_merges (client_key);
CREATE UNIQUE INDEX material_merges_from_id_uq ON material_merges (from_id);
CREATE INDEX material_merges_store_id_fk_idx ON material_merges (store_id);
CREATE INDEX material_merges_into_id_fk_idx ON material_merges (into_id);
CREATE INDEX material_merges_created_by_fk_idx ON material_merges (created_by);
CREATE TRIGGER material_merges_append_only BEFORE UPDATE OR DELETE ON material_merges
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE material_merges IS '旧货入库新建的物料并到已有物料的记录（只追加）：一样只能并一次，并完停用';
COMMENT ON COLUMN material_merges.moved_milli IS '一共转过去多少（总仓加各部门小仓，库存单位，千分之一）';

-- ───────────── ③ 物料 ─────────────
ALTER TABLE materials
  ADD COLUMN old_stock_id bigint,
  ADD COLUMN old_stock_key text,
  ADD COLUMN merged_into_id bigint;
ALTER TABLE materials ADD CONSTRAINT materials_old_stock_id_fkey FOREIGN KEY (old_stock_id) REFERENCES old_stock_imports (id) NOT VALID;
ALTER TABLE materials ADD CONSTRAINT materials_merged_into_id_fkey FOREIGN KEY (merged_into_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE materials ADD CONSTRAINT materials_old_stock_key_check CHECK ((old_stock_id IS NULL) = (old_stock_key IS NULL) AND char_length(old_stock_key) BETWEEN 1 AND 160) NOT VALID;
ALTER TABLE materials ADD CONSTRAINT materials_merged_check
  CHECK (merged_into_id IS NULL OR (merged_into_id <> id AND NOT active AND stock_milli = 0)) NOT VALID;
CREATE INDEX materials_old_stock_id_fk_idx ON materials (old_stock_id) WHERE old_stock_id IS NOT NULL;
CREATE INDEX materials_merged_into_id_fk_idx ON materials (merged_into_id) WHERE merged_into_id IS NOT NULL;
COMMENT ON COLUMN materials.old_stock_id IS '由哪次旧货入库建的；正常建档的为空。有值而且小类、参考价、默认供应商没填齐的，就是「待补资料」';
COMMENT ON COLUMN materials.old_stock_key IS '旧货入库时库管写的名称与规格（去掉空格括号、统一大小写）：改名、合并以后，同一份表再录一次照样认得出';
COMMENT ON COLUMN materials.merged_into_id IS '并到了哪一样物料；并过的停用、结存为零，不能再启用或收发';

-- ───────────── ④ 库存单据 ─────────────
ALTER TABLE inv_docs
  ADD COLUMN old_stock_id bigint,
  ADD COLUMN material_merge_id bigint;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_old_stock_id_fkey FOREIGN KEY (old_stock_id) REFERENCES old_stock_imports (id) NOT VALID;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_material_merge_id_fkey FOREIGN KEY (material_merge_id) REFERENCES material_merges (id) NOT VALID;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_old_stock_kind_check CHECK (old_stock_id IS NULL OR (doc_type = 'opening' AND warehouse_id = 1)) NOT VALID;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_material_merge_kind_check CHECK (material_merge_id IS NULL OR doc_type IN ('transfer_out', 'transfer_in')) NOT VALID;
CREATE INDEX inv_docs_old_stock_id_fk_idx ON inv_docs (old_stock_id) WHERE old_stock_id IS NOT NULL;
CREATE INDEX inv_docs_material_merge_id_fk_idx ON inv_docs (material_merge_id) WHERE material_merge_id IS NOT NULL;
COMMENT ON COLUMN inv_docs.old_stock_id IS '旧货入库生成的初始库存单（只进总仓，已有库存的物料也能加；库管确认即生效）';
COMMENT ON COLUMN inv_docs.material_merge_id IS '把旧货入库新建的物料并到已有物料时生成的调出、调入单（同一个仓一出一进）';

-- ───────────── ⑤ 操作编号的类型 ─────────────
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    IF position('''old_stock''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''old_stock'', ''material_merge'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

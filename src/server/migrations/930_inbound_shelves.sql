-- 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md，PENDING_DECISIONS IB1–IB12）：
--   新表 warehouse_shelves：货架档案，每个货架属于一个仓（总仓 / 部门小仓 / 门店主仓）；不删除，只停用（历史收货行还挂着）。
--   升级时把物料档案里填过的「库位」（8.1.20，materials.location）作为总仓的货架导入，就是原来的库位档案。
--   inv_doc_lines 加 shelf_id：收货行入到哪个货架（仓库 = 货架所属的仓 = 这张单进的仓）；别的单据与旧行为空。
--   明细守护触发器的受保护列加上 shelf_id（生效以后不能改货架），其余照 790_receipt_measure.sql 的定义。
-- 外键先 NOT VALID，931 再校验。
-- 风险已知：只加表、加一个可空的列，不改现有数据（只按物料的库位文字插入货架）；出库、盘点、调拨、成本都不读这两样。
-- 回滚：先 docs/rollback/931_inbound_shelves_validate.down.sql，再 docs/rollback/930_inbound_shelves.down.sql。

CREATE TABLE warehouse_shelves (
  id           bigserial PRIMARY KEY,
  warehouse_id bigint NOT NULL REFERENCES warehouses (id),
  code         text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 20 AND code = btrim(code)),
  name         text NOT NULL DEFAULT '' CHECK (char_length(name) <= 40),
  active       boolean NOT NULL DEFAULT true,
  -- 升级时从物料库位导入的为空
  created_by   bigint REFERENCES staff (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- 同一个仓里编码不重复（不分大小写）；这条唯一索引以 warehouse_id 开头，兼作外键的索引
CREATE UNIQUE INDEX warehouse_shelves_code_key ON warehouse_shelves (warehouse_id, lower(code));
CREATE INDEX warehouse_shelves_created_by_idx ON warehouse_shelves (created_by) WHERE created_by IS NOT NULL;
-- 货架只停用不删除：收货行引用着它
CREATE TRIGGER warehouse_shelves_no_delete BEFORE DELETE ON warehouse_shelves FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE warehouse_shelves IS '货架档案（2026-12-07 库存入库优化，docs/INBOUND.md）：每个货架属于一个仓；收货行必选货架（这个仓有在用的货架时）；只停用不删除。升级时按物料档案的库位（8.1.20）导入总仓的货架';
COMMENT ON COLUMN warehouse_shelves.code IS '货架编码（如 J-1），同一个仓里不分大小写不重复';
COMMENT ON COLUMN warehouse_shelves.name IS '货架说明（选填，如「干货区第一排」）';
COMMENT ON COLUMN warehouse_shelves.created_by IS '谁加的；升级时从物料库位导入的为空';

INSERT INTO warehouse_shelves (warehouse_id, code)
SELECT DISTINCT 1::bigint, left(btrim(location), 20)
  FROM materials
 WHERE btrim(location) <> '' AND EXISTS (SELECT 1 FROM warehouses WHERE id = 1)
ON CONFLICT DO NOTHING;

ALTER TABLE inv_doc_lines ADD COLUMN shelf_id bigint;
ALTER TABLE inv_doc_lines ADD CONSTRAINT inv_doc_lines_shelf_id_fkey FOREIGN KEY (shelf_id) REFERENCES warehouse_shelves (id) NOT VALID;
CREATE INDEX inv_doc_lines_shelf_id_fk_idx ON inv_doc_lines (shelf_id) WHERE shelf_id IS NOT NULL;
COMMENT ON COLUMN inv_doc_lines.shelf_id IS '收货行入到哪个货架（2026-12-07 库存入库优化）：仓库是货架所属的仓（与单据进的仓一致）；别的单据、导入的库管入库与旧行为空';

-- 生效以后不能改货架：明细守护触发器的受保护列加上 shelf_id，其余照 790_receipt_measure.sql 的定义
CREATE OR REPLACE FUNCTION yuzu_inv_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  doc_status text;
BEGIN
  SELECT status INTO doc_status FROM inv_docs WHERE id = OLD.doc_id;
  IF doc_status IN ('awaiting_supplier', 'confirmed', 'voided') THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION '已生效单据的明细不可删除' USING ERRCODE = 'P0001';
    END IF;
    IF (NEW.doc_id, NEW.material_id, NEW.qty_milli, NEW.factor_milli, NEW.price_cents, NEW.amount_cents,
        NEW.delivered_milli, NEW.rejected_milli, NEW.counted_milli, NEW.book_milli, NEW.source_line_id,
        NEW.batch_no, NEW.produced_on, NEW.expires_on, NEW.measure, NEW.shelf_id)
       IS DISTINCT FROM
       (OLD.doc_id, OLD.material_id, OLD.qty_milli, OLD.factor_milli, OLD.price_cents, OLD.amount_cents,
        OLD.delivered_milli, OLD.rejected_milli, OLD.counted_milli, OLD.book_milli, OLD.source_line_id,
        OLD.batch_no, OLD.produced_on, OLD.expires_on, OLD.measure, OLD.shelf_id)
       OR (OLD.po_line_id IS NOT NULL AND NEW.po_line_id IS DISTINCT FROM OLD.po_line_id) THEN
      RAISE EXCEPTION '已生效单据的明细不可修改' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

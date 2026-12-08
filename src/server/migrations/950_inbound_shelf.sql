-- 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》P02，docs/INBOUND.md，PENDING_DECISIONS IB1–IB12）：
--   收货明细加「货架位置」shelf：一段说明文字，写这一行入库的东西放在哪（如「J-1」「冷库二层」）。
--   店主 2026-12-08：只是说明放在哪，不建货架档案（IB3）。仓库就是这张单进的仓（inv_docs.warehouse_id），不另记。
--   别的单据与旧行为空字符串。最多 40 个字，CHECK 先 NOT VALID，951 再校验。
--   明细守护触发器的受保护列加上 shelf（生效以后不能改），其余照 790_receipt_measure.sql 的定义。
-- 风险已知：只加一个有默认值的列与一条约束，不改现有数据；出库、盘点、调拨、成本都不读它。
-- 回滚：先 docs/rollback/951_inbound_shelf_validate.down.sql，再 docs/rollback/950_inbound_shelf.down.sql。

ALTER TABLE inv_doc_lines ADD COLUMN shelf text NOT NULL DEFAULT '';
ALTER TABLE inv_doc_lines ADD CONSTRAINT inv_doc_lines_shelf_len CHECK (char_length(shelf) <= 40) NOT VALID;
COMMENT ON COLUMN inv_doc_lines.shelf IS '收货行的货架位置（2026-12-07 库存入库优化）：说明这一行入库的东西放在哪的一段文字，最多 40 个字；别的单据、导入的库管入库与旧行为空';

-- 生效以后不能改货架位置：明细守护触发器的受保护列加上 shelf，其余照 790_receipt_measure.sql 的定义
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
        NEW.batch_no, NEW.produced_on, NEW.expires_on, NEW.measure, NEW.shelf)
       IS DISTINCT FROM
       (OLD.doc_id, OLD.material_id, OLD.qty_milli, OLD.factor_milli, OLD.price_cents, OLD.amount_cents,
        OLD.delivered_milli, OLD.rejected_milli, OLD.counted_milli, OLD.book_milli, OLD.source_line_id,
        OLD.batch_no, OLD.produced_on, OLD.expires_on, OLD.measure, OLD.shelf)
       OR (OLD.po_line_id IS NOT NULL AND NEW.po_line_id IS DISTINCT FROM OLD.po_line_id) THEN
      RAISE EXCEPTION '已生效单据的明细不可修改' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

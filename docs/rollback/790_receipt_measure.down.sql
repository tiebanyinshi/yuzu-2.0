-- 回滚 790_receipt_measure.sql（8.3.13 收货的计量方式）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 删这一列只丢「这条收货是按数量还是按重量登记」的标记，数量、金额、库存都不动。
BEGIN;
DROP TABLE IF EXISTS receipt_photo_uploads;
-- 明细守护触发器先换回 103_expiry.sql 的定义（不再引用 measure），再删列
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
        NEW.batch_no, NEW.produced_on, NEW.expires_on)
       IS DISTINCT FROM
       (OLD.doc_id, OLD.material_id, OLD.qty_milli, OLD.factor_milli, OLD.price_cents, OLD.amount_cents,
        OLD.delivered_milli, OLD.rejected_milli, OLD.counted_milli, OLD.book_milli, OLD.source_line_id,
        OLD.batch_no, OLD.produced_on, OLD.expires_on)
       OR (OLD.po_line_id IS NOT NULL AND NEW.po_line_id IS DISTINCT FROM OLD.po_line_id) THEN
      RAISE EXCEPTION '已生效单据的明细不可修改' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE inv_doc_lines DROP CONSTRAINT IF EXISTS inv_doc_lines_measure_ck;
ALTER TABLE inv_doc_lines DROP COLUMN IF EXISTS measure;
DELETE FROM schema_migrations WHERE version = '790_receipt_measure.sql';
COMMIT;

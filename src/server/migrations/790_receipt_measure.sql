-- 8.3.13 ERP V1.1 FR-02 收货按重量或数量登记（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
-- 收货行记下这一条是「按数量」（count，整数）还是「按重量」（weight，带单位、可有小数，单位就是物料的库存单位、要是重量单位），
-- 同一条不混用；汇总按各自的计量方式分别列，不自动换算。旧行为空（按物料是不是称重推断）。
-- 风险已知：只加一个可空的列与一条 CHECK（先 NOT VALID 再 VALIDATE，旧行都为空），不改旧数据；单据行生效后不可改的守护照旧。
-- 回滚：docs/rollback/790_receipt_measure.down.sql。

ALTER TABLE inv_doc_lines ADD COLUMN measure text;
ALTER TABLE inv_doc_lines ADD CONSTRAINT inv_doc_lines_measure_ck CHECK (measure IS NULL OR measure IN ('count', 'weight')) NOT VALID;
ALTER TABLE inv_doc_lines VALIDATE CONSTRAINT inv_doc_lines_measure_ck;
COMMENT ON COLUMN inv_doc_lines.measure IS '收货的计量方式（8.3.13 FR-02）：count 按数量（整数）、weight 按重量（库存单位是重量单位，可有小数）；别的单据与旧行为空';

-- 生效以后不能改计量方式（Codex 审查 b0dc8e4）：明细守护触发器的受保护列加上 measure，其余照 103_expiry.sql 的定义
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
        NEW.batch_no, NEW.produced_on, NEW.expires_on, NEW.measure)
       IS DISTINCT FROM
       (OLD.doc_id, OLD.material_id, OLD.qty_milli, OLD.factor_milli, OLD.price_cents, OLD.amount_cents,
        OLD.delivered_milli, OLD.rejected_milli, OLD.counted_milli, OLD.book_milli, OLD.source_line_id,
        OLD.batch_no, OLD.produced_on, OLD.expires_on, OLD.measure)
       OR (OLD.po_line_id IS NOT NULL AND NEW.po_line_id IS DISTINCT FROM OLD.po_line_id) THEN
      RAISE EXCEPTION '已生效单据的明细不可修改' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

-- 验收照片是谁传的（Codex 安全审查 a094ce6）：图片按内容去重，同一张图第二个人传时拿到的是原来那一行（created_by 是第一个人），
-- 所以另记「谁通过收货拍照传过这张」；随收货单交照片时只认自己传过的，免得按编号把别人的图挂到自己的单上再看。
CREATE TABLE receipt_photo_uploads (
  image_id    bigint NOT NULL REFERENCES erp_images (id),
  staff_id    bigint NOT NULL REFERENCES staff (id),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (image_id, staff_id)
);
COMMENT ON TABLE receipt_photo_uploads IS '收货验收照片的上传记录（8.3.13 FR-07）：谁经库存的拍照接口传过哪张图；随收货单交照片时只认自己传过的';

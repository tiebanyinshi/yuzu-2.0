-- 8.2.32 采购链路第二批（店主 2026-11-29《yuzu ERP 采购链路优化 · 开发需求文档》R2，设计见 docs/V8232_PROCUREMENT.md 第 7 节）：
-- 拒收以后的两条路——「要求补发」（供应商补发不合格的数量，再按单收货）与「按实收关闭」（剩下的不再收，关单）。
-- 风险已知：只加一张只追加的表、采购单加一列关闭原因类别（旧单为空，照原来的文字显示），审批动作与操作编号的类型约束在当时的约束上追加；
-- 不改已有数据；回滚见 docs/rollback/771_po_reject_followups.down.sql。

-- 拒收的后续处理：一次处理一条（按采购单行），处理的是那一刻这一行还没处理的拒收数量（拒收 − 收货时记的待补 − 之前处理过的）
CREATE TABLE po_line_reject_followups (
  id             bigserial PRIMARY KEY,
  po_id          bigint NOT NULL REFERENCES purchase_orders (id),
  po_line_id     bigint NOT NULL REFERENCES purchase_order_lines (id),
  kind           text NOT NULL CHECK (kind IN ('reissue_requested', 'closed_as_rejected')),
  qty_milli      bigint NOT NULL CHECK (qty_milli > 0),
  receipt_doc_id bigint NOT NULL REFERENCES inv_docs (id),
  summary        text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 500),
  supplier_message text NOT NULL DEFAULT '' CHECK (char_length(supplier_message) <= 500),
  note           text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  client_key     uuid NOT NULL,
  created_by     bigint NOT NULL REFERENCES staff (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_key, po_line_id)
);
CREATE INDEX po_line_reject_followups_po_id_fk_idx ON po_line_reject_followups (po_id);
CREATE INDEX po_line_reject_followups_po_line_id_fk_idx ON po_line_reject_followups (po_line_id);
CREATE INDEX po_line_reject_followups_receipt_doc_id_fk_idx ON po_line_reject_followups (receipt_doc_id);
COMMENT ON TABLE po_line_reject_followups IS '采购单行拒收的后续处理（8.2.32 R2）：reissue_requested 要求供应商补发（这部分重新算未到）、closed_as_rejected 按实收关闭（采购单关闭）；只追加';
COMMENT ON COLUMN po_line_reject_followups.qty_milli IS '这一次处理的拒收数量（库存单位，千分之一）：那一刻还没处理的拒收数量';
COMMENT ON COLUMN po_line_reject_followups.supplier_message IS '要求补发时给供应商的系统留言（采购单的供应商协同区、订单确认 / 发货预告链接里显示）；按实收关闭为空';
COMMENT ON COLUMN po_line_reject_followups.receipt_doc_id IS '关联的收货单（这部分拒收里最近的一张）；summary 里写全部关联收货单号与原因';

CREATE FUNCTION yuzu_po_line_reject_followups_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '拒收的后续处理只追加，不能修改或删除' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER po_line_reject_followups_append_only BEFORE UPDATE OR DELETE ON po_line_reject_followups
  FOR EACH ROW EXECUTE FUNCTION yuzu_po_line_reject_followups_guard();

-- 关闭原因类别：缺货 / 拒收不合格-按实收结束 / 需求取消 / 其他。8.2.32 以前关的单为空（照原来的文字显示）
ALTER TABLE purchase_orders ADD COLUMN close_kind text;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_close_kind_check
  CHECK (close_kind IS NULL OR (status = 'closed' AND close_kind IN ('out_of_stock', 'rejected', 'demand_cancelled', 'other'))) NOT VALID;
ALTER TABLE purchase_orders VALIDATE CONSTRAINT purchase_orders_close_kind_check;
COMMENT ON COLUMN purchase_orders.close_kind IS '关闭原因类别（8.2.32 R2）：out_of_stock 缺货、rejected 拒收不合格-按实收结束、demand_cancelled 需求取消、other 其他；以前关的单为空';

-- 审批记录（采购单经办记录）加动作 reissue_request（要求补发），在当时的约束上追加
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'approval_logs'::regclass AND conname = 'approval_logs_action_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原审批动作约束不存在'; END IF;
  ALTER TABLE approval_logs DROP CONSTRAINT approval_logs_action_check;
  EXECUTE format('ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_action_check CHECK ((%s) OR action IN (''reissue_request''))', expression);
END $$;

-- 操作编号与「确认作废」：拒收的后续处理（po_reject_followup），在当时的约束上追加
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
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''po_reject_followup''))', t, t || '_op_type_check', expression);
  END LOOP;
END $$;

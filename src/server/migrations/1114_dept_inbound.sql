-- 部门入库（店主 2026-12-25 放行，docs/DEPT_ASSETS.md 第 6.2 节，DA15、DA66–DA69）：供应商直接送到部门的、自己买的，部门点数拍照先登记，库管签字后才入部门小仓。
--   ① dept_inbounds、dept_inbound_lines、dept_inbound_photos：部门的登记。系统里搜不到的东西先写名称交上来，采购建好物料后补上 material_id 接着办；
--   ② inv_docs.dept_inbound_id：由哪张登记开出的收货单。自己买的没有供应商、按现付，不产生应付（钱走报销），「收货单要有供应商或采购单」的约束只为它放宽；
--   ③ 操作编号与「确认作废」加业务类型 dept_inbound。
-- 外键、CHECK 先 NOT VALID，1115 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、加一个可空列；inv_docs 的一条约束照当时的表达式只放宽，现有数据照旧满足，不改任何已有数据。
-- 回滚：docs/rollback/1115_dept_inbound_validate.down.sql，再 docs/rollback/1114_dept_inbound.down.sql。

CREATE TABLE dept_inbounds (
  id                bigserial PRIMARY KEY,
  store_id          bigint NOT NULL DEFAULT yuzu_store(),
  inbound_no        text NOT NULL UNIQUE,
  kind              text NOT NULL,
  department_id     bigint NOT NULL,
  warehouse_id      bigint NOT NULL,
  -- 直接送到部门的：供应商，和接着收的采购单（没有采购单的为空）；自己买的两样都空
  supplier_id       bigint,
  purchase_order_id bigint,
  -- 自己买的：在哪买的、哪天买的
  shop              text NOT NULL DEFAULT '',
  got_on            date NOT NULL,
  note              text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'submitted',
  created_by        bigint NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  handled_by        bigint,
  handled_at        timestamptz,
  handle_note       text NOT NULL DEFAULT ''
);
COMMENT ON TABLE dept_inbounds IS '部门入库登记：供应商直接送到部门的、部门自己买的，库管签字后才开收货单进部门小仓';
COMMENT ON COLUMN dept_inbounds.kind IS 'direct 供应商直接送到部门；self 部门自己买的（不产生应付，钱走报销）';
COMMENT ON COLUMN dept_inbounds.status IS 'submitted 等库管签字；received 已入部门小仓；rejected 库管退回；cancelled 部门撤回';
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_store_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_department_fkey FOREIGN KEY (department_id) REFERENCES departments (id) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_warehouse_fkey FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_supplier_fkey FOREIGN KEY (supplier_id) REFERENCES suppliers (id) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_po_fkey FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders (id) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_handled_by_fkey FOREIGN KEY (handled_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_kind_check
  CHECK ((kind = 'direct' AND supplier_id IS NOT NULL) OR (kind = 'self' AND supplier_id IS NULL AND purchase_order_id IS NULL)) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_status_check CHECK (status IN ('submitted', 'received', 'rejected', 'cancelled')) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_handled_check CHECK ((status = 'submitted') = (handled_at IS NULL) AND (handled_at IS NULL) = (handled_by IS NULL)) NOT VALID;
ALTER TABLE dept_inbounds ADD CONSTRAINT dept_inbounds_text_check CHECK (char_length(shop) <= 60 AND char_length(note) <= 200 AND char_length(handle_note) <= 200) NOT VALID;
CREATE INDEX dept_inbounds_store_idx ON dept_inbounds (store_id, status, id);
CREATE INDEX dept_inbounds_department_idx ON dept_inbounds (department_id, id);
CREATE INDEX dept_inbounds_warehouse_idx ON dept_inbounds (warehouse_id);
CREATE INDEX dept_inbounds_supplier_idx ON dept_inbounds (supplier_id);
CREATE INDEX dept_inbounds_po_idx ON dept_inbounds (purchase_order_id);
CREATE INDEX dept_inbounds_created_by_idx ON dept_inbounds (created_by);
CREATE INDEX dept_inbounds_handled_by_idx ON dept_inbounds (handled_by);

CREATE TABLE dept_inbound_lines (
  id             bigserial PRIMARY KEY,
  inbound_id     bigint NOT NULL,
  line_no        integer NOT NULL,
  -- 系统里搜不到的先空着，采购建好物料再补
  material_id    bigint,
  po_line_id     bigint,
  item_name      text NOT NULL DEFAULT '',
  item_unit      text NOT NULL DEFAULT '',
  -- 数量是千分之一：认得出物料的按库存单位，搜不到的按部门写的单位（补物料时采购一起折成库存单位）
  qty_milli      bigint NOT NULL,
  -- 自己买的这一行花了多少（分）；直接送到部门的不填，单价由库管照票据核对
  amount_cents   bigint,
  received_milli bigint,
  linked_by      bigint,
  linked_at      timestamptz,
  UNIQUE (inbound_id, line_no)
);
COMMENT ON TABLE dept_inbound_lines IS '部门入库登记的明细：数量（千分之一）、自己买的金额（分）、库管签字时的实收';
COMMENT ON COLUMN dept_inbound_lines.item_name IS '系统里搜不到时部门写的名称；补上物料以后留着，看得到当时写的是什么';
ALTER TABLE dept_inbound_lines ADD CONSTRAINT dept_inbound_lines_inbound_fkey FOREIGN KEY (inbound_id) REFERENCES dept_inbounds (id) NOT VALID;
ALTER TABLE dept_inbound_lines ADD CONSTRAINT dept_inbound_lines_material_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE dept_inbound_lines ADD CONSTRAINT dept_inbound_lines_po_line_fkey FOREIGN KEY (po_line_id) REFERENCES purchase_order_lines (id) NOT VALID;
ALTER TABLE dept_inbound_lines ADD CONSTRAINT dept_inbound_lines_linked_by_fkey FOREIGN KEY (linked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE dept_inbound_lines ADD CONSTRAINT dept_inbound_lines_item_check
  CHECK ((material_id IS NOT NULL OR char_length(item_name) > 0) AND char_length(item_name) <= 60 AND char_length(item_unit) <= 8) NOT VALID;
ALTER TABLE dept_inbound_lines ADD CONSTRAINT dept_inbound_lines_qty_check
  CHECK (qty_milli > 0 AND (received_milli IS NULL OR received_milli BETWEEN 0 AND qty_milli) AND (amount_cents IS NULL OR amount_cents >= 0)) NOT VALID;
CREATE INDEX dept_inbound_lines_material_idx ON dept_inbound_lines (material_id);
CREATE INDEX dept_inbound_lines_po_line_idx ON dept_inbound_lines (po_line_id);
CREATE INDEX dept_inbound_lines_linked_by_idx ON dept_inbound_lines (linked_by);

CREATE TABLE dept_inbound_photos (
  inbound_id bigint NOT NULL,
  image_id   bigint NOT NULL,
  sort_no    integer NOT NULL,
  PRIMARY KEY (inbound_id, image_id)
);
COMMENT ON TABLE dept_inbound_photos IS '部门入库登记的照片：东西、送货单、小票。签字后挂到收货单的附件上';
ALTER TABLE dept_inbound_photos ADD CONSTRAINT dept_inbound_photos_inbound_fkey FOREIGN KEY (inbound_id) REFERENCES dept_inbounds (id) NOT VALID;
ALTER TABLE dept_inbound_photos ADD CONSTRAINT dept_inbound_photos_image_fkey FOREIGN KEY (image_id) REFERENCES erp_images (id) NOT VALID;
CREATE INDEX dept_inbound_photos_image_idx ON dept_inbound_photos (image_id);

-- 登记不许删；处理过的不许再改
CREATE FUNCTION yuzu_dept_inbound_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'submitted' THEN
    RAISE EXCEPTION '处理过的部门入库登记不能改，登记不能删' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dept_inbounds_guard BEFORE UPDATE OR DELETE ON dept_inbounds FOR EACH ROW EXECUTE FUNCTION yuzu_dept_inbound_guard();

ALTER TABLE inv_docs ADD COLUMN dept_inbound_id bigint;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_dept_inbound_fkey FOREIGN KEY (dept_inbound_id) REFERENCES dept_inbounds (id) NOT VALID;
CREATE UNIQUE INDEX inv_docs_dept_inbound_uq ON inv_docs (dept_inbound_id) WHERE dept_inbound_id IS NOT NULL;
COMMENT ON COLUMN inv_docs.dept_inbound_id IS '由哪张部门入库登记开出的收货单；自己买的没有供应商，按现付，不记应付';
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_dept_inbound_kind_check
  CHECK (dept_inbound_id IS NULL OR (doc_type = 'receipt' AND NOT urgent AND warehouse_id IS NOT NULL AND warehouse_id <> 1)) NOT VALID;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'inv_docs'::regclass AND conname = 'inv_docs_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 inv_docs_check 约束';
  END IF;
  ALTER TABLE inv_docs DROP CONSTRAINT inv_docs_check;
  EXECUTE format('ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_check CHECK ((%s) OR (dept_inbound_id IS NOT NULL AND direct AND no_po AND supplier_id IS NULL AND purchase_order_id IS NULL
    AND (settlement IS NULL OR settlement = ''cash''))) NOT VALID', expression);
END $$;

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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type = ''dept_inbound'') NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;

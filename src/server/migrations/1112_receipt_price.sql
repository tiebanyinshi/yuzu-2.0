-- 入库价格（店主 2026-12-25「库管要管入库价格呀」，docs/DEPT_ASSETS.md 第 6 节，DA9、DA20、DA60–DA65）：
--   ① 新权限 inventory.receiptPrice「看、核对入库价格」：默认给库管（建议权限里有「收货录入」的岗位）与总经办，只管收货单据上的价格；
--   ② inv_doc_lines.paper_price_cents：按采购单收货时，送货单上写的价和采购单不一样，库管填的实际价；入账照旧按采购价（price_cents）；
--   ③ receipt_price_diffs：价格差一行一条，等采购确认；确认后由 inv_docs.price_fix_of 指着原收货单的一张差价单入账
--      （涨了是数量 0 的收货单、降了是数量 0 的退货单），原收货单、原流水都不改；
--   ④ 操作编号与「确认作废」加业务类型 receipt_price。
-- 外键、CHECK 先 NOT VALID，1113 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、加可空列、加建议权限；已有单据、流水、应付一行不改。约束照当时的表达式 OR 上新类型，别的线加的类型留着。
-- 回滚：docs/rollback/1113_receipt_price_validate.down.sql，再 docs/rollback/1112_receipt_price.down.sql。

-- ───────────── ① 建议权限 ─────────────
WITH target AS (
  SELECT c.key FROM position_catalog c
  WHERE NOT c.all_permissions AND c.key <> 'finance.keeper'
    AND (c.key = 'gmo' OR EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'inventory.operate'))
    AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'inventory.receiptPrice')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', t.key,
  jsonb_build_object('added', jsonb_build_array('inventory.receiptPrice'), 'removed', '[]'::jsonb, 'note', '库管看、核对入库价格（店主 2026-12-25，迁移 1112）')
FROM target t ORDER BY t.key COLLATE "C";

INSERT INTO position_suggestions (position_key, permission)
SELECT l.position_key, a.permission
FROM position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'added') AS a (permission)
WHERE l.action = 'suggestions' AND l.detail->>'note' = '库管看、核对入库价格（店主 2026-12-25，迁移 1112）'
ON CONFLICT DO NOTHING;
-- 库管岗位（699 建的）与建它时一样不记配置日志：日志只追加，记了以后 699 的回滚就删不掉这个岗位
INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, 'inventory.receiptPrice' FROM position_catalog c WHERE c.key = 'finance.keeper' AND NOT c.all_permissions
ON CONFLICT DO NOTHING;

-- ───────────── ② 收货行：送货单上的实际价 ─────────────
ALTER TABLE inv_doc_lines ADD COLUMN paper_price_cents bigint;
ALTER TABLE inv_doc_lines ADD CONSTRAINT inv_doc_lines_paper_price_check CHECK (paper_price_cents IS NULL OR (paper_price_cents >= 0 AND po_line_id IS NOT NULL)) NOT VALID;
ALTER TABLE inv_doc_lines ADD COLUMN paper_price_by bigint;
ALTER TABLE inv_doc_lines ADD CONSTRAINT inv_doc_lines_paper_price_by_fkey FOREIGN KEY (paper_price_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE inv_doc_lines ADD CONSTRAINT inv_doc_lines_paper_price_by_check CHECK ((paper_price_cents IS NULL) = (paper_price_by IS NULL)) NOT VALID;
CREATE INDEX inv_doc_lines_paper_price_by_idx ON inv_doc_lines (paper_price_by) WHERE paper_price_by IS NOT NULL;
COMMENT ON COLUMN inv_doc_lines.paper_price_by IS '送货单上的价是谁填的：草稿由别人提交时，填价的人照样不能自己确认';
COMMENT ON COLUMN inv_doc_lines.paper_price_cents IS '送货单上的实际价（分 / 采购单位），只在和采购单价不一样时填；入账按 price_cents，采购确认后另开差价单';

-- ───────────── ③ 差价单与价格差 ─────────────
ALTER TABLE inv_docs ADD COLUMN price_fix_of bigint;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_price_fix_of_fkey FOREIGN KEY (price_fix_of) REFERENCES inv_docs (id) NOT VALID;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_price_fix_kind_check
  CHECK (price_fix_of IS NULL OR (doc_type IN ('receipt', 'supplier_return') AND source_doc_id IS NOT DISTINCT FROM price_fix_of)) NOT VALID;
CREATE INDEX inv_docs_price_fix_of_idx ON inv_docs (price_fix_of) WHERE price_fix_of IS NOT NULL;
COMMENT ON COLUMN inv_docs.price_fix_of IS '入库差价单：补的是哪张收货单的价。涨了是收货单、降了是退货单，数量都是 0，只动货款和成本';

CREATE TABLE receipt_price_diffs (
  id                 bigserial PRIMARY KEY,
  store_id           bigint NOT NULL DEFAULT yuzu_store(),
  doc_id             bigint NOT NULL,
  line_id            bigint NOT NULL,
  material_id        bigint NOT NULL,
  -- 都是分 / 采购单位，换算照收货行
  po_price_cents     bigint NOT NULL,
  actual_price_cents bigint NOT NULL,
  status             text NOT NULL DEFAULT 'pending',
  note               text NOT NULL DEFAULT '',
  raised_by          bigint NOT NULL,
  raised_at          timestamptz NOT NULL DEFAULT now(),
  handled_by         bigint,
  handled_at         timestamptz,
  handle_note        text NOT NULL DEFAULT '',
  -- 确认时按还留着的数量算出的差额（分，涨为正、降为负）与入账的差价单；货都退完了没有差价单
  delta_cents        bigint,
  adjust_doc_id      bigint
);
COMMENT ON TABLE receipt_price_diffs IS '入库价格差：库管核对送货单，和采购单不一样的一行一条，采购确认后才改应付和成本';
COMMENT ON COLUMN receipt_price_diffs.status IS 'pending 等采购确认；accepted 按实际价；rejected 按采购价；cancelled 库管撤回或原单冲销；voided 差价单冲销了';
COMMENT ON COLUMN receipt_price_diffs.delta_cents IS '确认时的差额（分）：按收下、没退的数量算，涨为正、降为负';
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_store_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_doc_fkey FOREIGN KEY (doc_id) REFERENCES inv_docs (id) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_line_fkey FOREIGN KEY (line_id) REFERENCES inv_doc_lines (id) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_material_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_raised_by_fkey FOREIGN KEY (raised_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_handled_by_fkey FOREIGN KEY (handled_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_adjust_doc_fkey FOREIGN KEY (adjust_doc_id) REFERENCES inv_docs (id) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_price_check
  CHECK (po_price_cents >= 0 AND actual_price_cents >= 0 AND po_price_cents <> actual_price_cents) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_status_check CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled', 'voided')) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_handled_check
  CHECK ((status = 'pending') = (handled_at IS NULL) AND (handled_at IS NULL) = (handled_by IS NULL) AND (status IN ('accepted', 'voided')) = (delta_cents IS NOT NULL)
         AND (adjust_doc_id IS NULL OR status IN ('accepted', 'voided'))) NOT VALID;
ALTER TABLE receipt_price_diffs ADD CONSTRAINT receipt_price_diffs_text_check CHECK (char_length(note) <= 200 AND char_length(handle_note) <= 200) NOT VALID;
-- 一行收货同时只有一条在等确认或已经改过价的
CREATE UNIQUE INDEX receipt_price_diffs_live_uq ON receipt_price_diffs (line_id) WHERE status IN ('pending', 'accepted');
CREATE INDEX receipt_price_diffs_line_idx ON receipt_price_diffs (line_id);
CREATE INDEX receipt_price_diffs_doc_idx ON receipt_price_diffs (doc_id);
CREATE INDEX receipt_price_diffs_store_idx ON receipt_price_diffs (store_id, status, id);
CREATE INDEX receipt_price_diffs_material_idx ON receipt_price_diffs (material_id);
CREATE INDEX receipt_price_diffs_raised_by_idx ON receipt_price_diffs (raised_by);
CREATE INDEX receipt_price_diffs_handled_by_idx ON receipt_price_diffs (handled_by);
CREATE INDEX receipt_price_diffs_adjust_doc_idx ON receipt_price_diffs (adjust_doc_id);

-- 价格差不许删；填的价不许改；处理过的只能「已改价 → 差价单冲销」
CREATE FUNCTION yuzu_receipt_price_diff_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '入库价格差禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.store_id, NEW.doc_id, NEW.line_id, NEW.material_id, NEW.po_price_cents, NEW.actual_price_cents, NEW.note, NEW.raised_by, NEW.raised_at)
     IS DISTINCT FROM
     (OLD.store_id, OLD.doc_id, OLD.line_id, OLD.material_id, OLD.po_price_cents, OLD.actual_price_cents, OLD.note, OLD.raised_by, OLD.raised_at) THEN
    RAISE EXCEPTION '入库价格差登记以后不能改，请撤回重填' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'pending'
     AND NOT (OLD.status = 'accepted' AND NEW.status = 'voided'
              AND (NEW.delta_cents, NEW.adjust_doc_id) IS NOT DISTINCT FROM (OLD.delta_cents, OLD.adjust_doc_id)) THEN
    RAISE EXCEPTION '处理过的入库价格差不能再改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receipt_price_diffs_guard BEFORE UPDATE OR DELETE ON receipt_price_diffs
  FOR EACH ROW EXECUTE FUNCTION yuzu_receipt_price_diff_guard();

-- 生效以后，差价单指着哪张、收货行填的实际价都不能改（单独的触发器，不重建别的线也会改的两个守卫）
CREATE FUNCTION yuzu_price_fix_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('confirmed', 'voided') AND NEW.price_fix_of IS DISTINCT FROM OLD.price_fix_of THEN
    RAISE EXCEPTION '已生效的库存单据不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inv_docs_price_fix_guard BEFORE UPDATE OF price_fix_of ON inv_docs FOR EACH ROW EXECUTE FUNCTION yuzu_price_fix_guard();
CREATE FUNCTION yuzu_paper_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.paper_price_cents, NEW.paper_price_by) IS DISTINCT FROM (OLD.paper_price_cents, OLD.paper_price_by)
     AND EXISTS (SELECT 1 FROM inv_docs WHERE id = OLD.doc_id AND status IN ('confirmed', 'voided')) THEN
    RAISE EXCEPTION '已生效单据的明细不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inv_doc_lines_paper_price_guard BEFORE UPDATE OF paper_price_cents, paper_price_by ON inv_doc_lines FOR EACH ROW EXECUTE FUNCTION yuzu_paper_price_guard();

-- ───────────── ④ 操作编号与作废登记 ─────────────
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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type = ''receipt_price'') NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;

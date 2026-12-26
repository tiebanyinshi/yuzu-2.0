-- 回滚 1112_receipt_price.sql（入库价格，docs/DEPT_ASSETS.md 第 6 节）。先停服务、先备份；先回滚 1113；只在回到这一版以前的版本时执行。
-- 有生效的差价单就中止：旧版本不认识它（会当成普通收货、退货）。先在新版本里把这几张差价单冲销，冲销后货款和成本都回到采购价。
-- 会丢掉：价格差的登记与处理记录、草稿收货单上填的实际价。冲销过的差价单当普通已冲销单据留着，货款、库存、成本都不变。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM inv_docs WHERE price_fix_of IS NOT NULL AND status <> 'voided') THEN
    RAISE EXCEPTION '还有生效的入库差价单，先冲销再回滚';
  END IF;
END $$;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'receipt_price';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'receipt_price';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''receipt_price''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DROP TABLE receipt_price_diffs;
DROP FUNCTION yuzu_receipt_price_diff_guard();
DROP TRIGGER inv_docs_price_fix_guard ON inv_docs;
DROP FUNCTION yuzu_price_fix_guard();
DROP TRIGGER inv_doc_lines_paper_price_guard ON inv_doc_lines;
DROP FUNCTION yuzu_paper_price_guard();
ALTER TABLE inv_docs DROP COLUMN price_fix_of;
ALTER TABLE inv_doc_lines DROP COLUMN paper_price_by;
ALTER TABLE inv_doc_lines DROP COLUMN paper_price_cents;

-- 建议权限只撤 1112 自己加的（照它的配置日志），另记一条回滚
WITH undo AS (
  SELECT l.position_key, a.permission
  FROM position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'added') AS a (permission)
  WHERE l.action = 'suggestions' AND l.detail->>'note' = '库管看、核对入库价格（店主 2026-12-25，迁移 1112）'
    AND EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = l.position_key AND s.permission = a.permission)
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', u.position_key, jsonb_build_object('added', '[]'::jsonb, 'removed', jsonb_build_array(u.permission), 'note', '回滚迁移 1112')
FROM undo u ORDER BY u.position_key COLLATE "C";
-- 旧版本没有这项权限：剩下的（库管岗位、后来在后台加的）一起去掉
DELETE FROM position_suggestions WHERE permission = 'inventory.receiptPrice';
DELETE FROM schema_migrations WHERE version = '1112_receipt_price.sql';
COMMIT;

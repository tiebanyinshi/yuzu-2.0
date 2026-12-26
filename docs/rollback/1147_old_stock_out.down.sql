-- 回滚 1147_old_stock_out.sql（旧货出库，docs/OLD_STOCK.md 第 3 节）。先停服务、先备份；先回滚 1148 与之后本线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：哪几张领料单是旧货出库补录的（变成普通领料单，部门会看到「待签收」）、旧货出库的操作编号与作废登记。
-- 不动的：领料单、流水、总仓与部门小仓的结存。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'old_stock_out';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'old_stock_out';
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
      expression := replace(expression, ' OR (op_type = ''old_stock_out''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
ALTER TABLE inv_docs DROP CONSTRAINT inv_docs_old_stock_kind_check;
ALTER TABLE inv_docs DISABLE TRIGGER inv_docs_guard;
UPDATE inv_docs SET old_stock_id = NULL WHERE doc_type = 'issue' AND old_stock_id IS NOT NULL;
ALTER TABLE inv_docs ENABLE TRIGGER inv_docs_guard;
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_old_stock_kind_check CHECK (old_stock_id IS NULL OR (doc_type = 'opening' AND warehouse_id = 1));
COMMENT ON COLUMN inv_docs.old_stock_id IS '旧货入库生成的初始库存单（只进总仓，已有库存的物料也能加；库管确认即生效）';
COMMENT ON TABLE old_stock_imports IS '旧货入库（临时入口）：库管每次确认入库一行，只追加；只记数量，不记货款';
COMMENT ON COLUMN old_stock_imports.row_count IS '这次入库几样';
COMMENT ON COLUMN old_stock_imports.new_count IS '其中系统里没有、自动新建的几样';
COMMENT ON COLUMN old_stock_imports.doc_count IS '生成了几张初始库存单（一张最多 100 行）';
DELETE FROM schema_migrations WHERE version = '1147_old_stock_out.sql';
COMMIT;

-- 回滚 834_mall_sku_import.sql（8.3.60 采购商城 SKU 批量导入；先执行 835_mall_sku_import_validate.down.sql）。
-- 先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：SKU 批量导入的导入记录、操作编号与作废登记（导入建的 SKU 留着，照常在 SKU 维护里）。导入记录、操作编号只追加，删之前先停触发器。
BEGIN;
-- 删除导入记录后还要变更表上的触发器。在本次回退事务里即时核对物料外键。
SET CONSTRAINTS materials_import_id_fkey IMMEDIATE;
ALTER TABLE erp_imports DISABLE TRIGGER erp_imports_append_only;
DELETE FROM erp_imports WHERE kind = 'mall_skus';
ALTER TABLE erp_imports ENABLE TRIGGER erp_imports_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'mall_sku_import';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'mall_sku_import';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'erp_imports'::regclass AND conname = 'erp_imports_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (kind = ''mall_skus''::text)', '');
    ALTER TABLE erp_imports DROP CONSTRAINT erp_imports_kind_check;
    EXECUTE format('ALTER TABLE erp_imports ADD CONSTRAINT erp_imports_kind_check CHECK (%s)', expression);
  END IF;
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''mall_sku_import''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version IN ('834_mall_sku_import.sql', '835_mall_sku_import_validate.sql');
COMMIT;

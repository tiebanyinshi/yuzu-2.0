-- 回滚 1090_old_stock.sql（旧货入库与待补资料，docs/OLD_STOCK.md）。先停服务、先备份；先回滚 1091 与之后本线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：旧货入库与物品合并的记录、哪几样是旧货入库建的、并到了哪一样、这两类操作编号与作废登记、「旧货入库」开关。
-- 不动的：录进去的库存、初始库存单、合并生成的调出 / 调入单、新建的物料（没补齐资料的留着，并走的照旧停用）。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('old_stock', 'material_merge');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('old_stock', 'material_merge');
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
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''old_stock''::text, ''material_merge''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
ALTER TABLE inv_docs DROP COLUMN old_stock_id, DROP COLUMN material_merge_id;
ALTER TABLE materials DROP COLUMN old_stock_id, DROP COLUMN old_stock_key, DROP COLUMN merged_into_id;
DROP TABLE material_merges;
DROP TABLE old_stock_imports;
DELETE FROM doc_counters WHERE doc_type = 'material_temp';
DELETE FROM settings WHERE key = 'inventory_old_stock';
DELETE FROM schema_migrations WHERE version = '1090_old_stock.sql';
COMMIT;

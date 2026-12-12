-- 回滚 888_cost_card_imports.sql（成本卡导入加后台页面入口）。先回滚 889；先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有导入记录时中止：这是本版写下的记录，先导出核对再决定（导入建的原料、卡与快捷成本卡在 880–887 的表里，回滚不动它们）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cost_card_imports) THEN
    RAISE EXCEPTION '已经有成本卡导入记录，先导出核对再回滚';
  END IF;
END $$;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'cost_card_import';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'cost_card_import';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''cost_card_import''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

DROP TABLE cost_card_imports;
DROP FUNCTION yuzu_cost_card_import_guard();
DELETE FROM schema_migrations WHERE version = '888_cost_card_imports.sql';
COMMIT;

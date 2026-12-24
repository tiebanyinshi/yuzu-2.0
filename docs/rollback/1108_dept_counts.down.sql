-- 回滚 1108_dept_counts.sql（部门按位置盘点，docs/DEPT_ASSETS.md 第 5.1 节）。先停服务、先备份；先回滚 1109；只在回到这一版以前的版本时执行。
-- 会丢掉：每次盘点盘到哪、各处点了多少、「盘过都对」的记录（本月盘点进度会退回去）。
-- 盘点已经生成的盘点单、初始库存单与库存流水都留着，结存不变。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'stock_count';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'stock_count';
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
      expression := replace(expression, ' OR (op_type = ''stock_count''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DROP TABLE stock_count_results;
DROP TABLE stock_count_entries;
DROP TABLE stock_count_spots;
DROP TABLE stock_counts;
DELETE FROM schema_migrations WHERE version = '1108_dept_counts.sql';
COMMIT;

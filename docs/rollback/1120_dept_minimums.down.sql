-- 回滚 1120_dept_minimums.sql（部门最低数量，docs/DEPT_ASSETS.md 第 7.2 节）。先停服务、先备份；先回滚 1121；只在回到这一版以前的版本时执行。
-- 会丢掉：各部门设的最低数量、每天算过的记录。已经自动开出来的申购单不动。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('dept_minimum', 'keeper_order');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('dept_minimum', 'keeper_order');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  c record;
  expression text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('idempotency_keys', 'idempotency_keys_op_type_check'),
    ('op_fences', 'op_fences_op_type_check')
  ) AS v (tbl, con) LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = c.tbl::regclass AND conname = c.con;
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''dept_minimum''::text, ''keeper_order''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', c.tbl, c.con);
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', c.tbl, c.con, expression);
    END IF;
  END LOOP;
END $$;
DROP TABLE dept_minimum_runs;
DROP TABLE dept_minimums;
DELETE FROM schema_migrations WHERE version = '1120_dept_minimums.sql';
COMMIT;

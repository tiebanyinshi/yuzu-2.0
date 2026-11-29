-- 回滚 772_org_dept_create_op.sql（Codex 审查 4acb976 的 P1：新建部门带操作编号）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：新建部门的操作编号与「确认作废」登记、部门的数字编号；部门本身不动。
BEGIN;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'oa_org_dept_create';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'oa_org_dept_create';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''oa_org_dept_create''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
ALTER TABLE org_departments DROP CONSTRAINT org_departments_id_key;
ALTER TABLE org_departments DROP COLUMN id;
DELETE FROM schema_migrations WHERE version = '772_org_dept_create_op.sql';
COMMIT;

-- 回滚 920_org_layout_op.sql：把 oa_org_layout 从「操作编号」「确认作废」的类型约束里去掉（已经有这一类的记录时中止，先确认能删再手动处理）。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM idempotency_keys WHERE op_type = 'oa_org_layout') OR EXISTS (SELECT 1 FROM op_fences WHERE op_type = 'oa_org_layout') THEN
    RAISE EXCEPTION '已经有调整层级的操作编号或确认作废记录，回滚前请先确认';
  END IF;
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    expression := replace(expression, ' OR (op_type = ''oa_org_layout''::text)', '');
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version = '920_org_layout_op.sql';

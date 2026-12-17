-- 回滚 1009_usage_guests.sql：删掉 space_usage_guests，把 usage_guest 从「操作编号」「确认作废」的类型约束里去掉。
-- 已经有按人按小时的登记（space_usage_guests 有行）或这一类的操作编号、确认作废记录时中止：先确认能删再手动处理。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM space_usage_guests) THEN
    RAISE EXCEPTION '已经有按人按小时的使用单登记，不能回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM idempotency_keys WHERE op_type = 'usage_guest') OR EXISTS (SELECT 1 FROM op_fences WHERE op_type = 'usage_guest') THEN
    RAISE EXCEPTION '已经有加人、移出、换付费人的操作编号或确认作废记录，回滚前请先确认';
  END IF;
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    expression := replace(expression, ' OR (op_type = ''usage_guest''::text)', '');
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
DROP TABLE space_usage_guests;
DELETE FROM schema_migrations WHERE version = '1009_usage_guests.sql';

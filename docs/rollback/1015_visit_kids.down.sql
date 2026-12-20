-- 回滚 1015_visit_kids.sql：删掉 visit_kids，把 visit_kids 从「操作编号」「确认作废」的类型约束里去掉。
-- 已经登记过儿童（visit_kids 有行）或这一类的操作编号、确认作废记录时中止：先确认能删再手动处理。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM visit_kids) THEN
    RAISE EXCEPTION '已经登记过 1 米以下儿童，不能回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM idempotency_keys WHERE op_type = 'visit_kids') OR EXISTS (SELECT 1 FROM op_fences WHERE op_type = 'visit_kids') THEN
    RAISE EXCEPTION '已经有改儿童人数的操作编号或确认作废记录，回滚前请先确认';
  END IF;
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    expression := replace(expression, ' OR (op_type = ''visit_kids''::text)', '');
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
DROP TABLE visit_kids;
DELETE FROM schema_migrations WHERE version = '1015_visit_kids.sql';

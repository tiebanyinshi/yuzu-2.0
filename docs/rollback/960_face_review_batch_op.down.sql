-- 回滚 960_face_review_batch_op.sql：把 oa_face_review_batch 从「操作编号」「确认作废」的类型约束里去掉（已经有这一类的记录时中止，先确认能删再手动处理）。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM idempotency_keys WHERE op_type = 'oa_face_review_batch') OR EXISTS (SELECT 1 FROM op_fences WHERE op_type = 'oa_face_review_batch') THEN
    RAISE EXCEPTION '已经有批量人脸审核的操作编号或确认作废记录，回滚前请先确认';
  END IF;
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    expression := replace(expression, ' OR (op_type = ''oa_face_review_batch''::text)', '');
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version = '960_face_review_batch_op.sql';

-- WCP「考勤设置 → 人脸审核」批量通过、批量退回（店主 2026-12-08，docs/OA.md 第 10 节）带操作编号：
-- 「操作编号」与「确认作废」的业务类型在当时的约束上追加 oa_face_review_batch（不照旧名单重建，写法同 920）；约束先 NOT VALID，961 再校验。
-- 风险已知：只放宽两条 CHECK，不改数据。回滚：先 docs/rollback/961_face_review_batch_op_validate.down.sql，再 docs/rollback/960_face_review_batch_op.down.sql。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    IF position('''oa_face_review_batch''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''oa_face_review_batch'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

-- 8.3.90 团队换主手牌带操作编号（1205-06，Codex #245 第 1 轮）：「操作编号」与「确认作废」的业务类型在当时的约束上追加 group_master
-- （读出原表达式再 OR 上新类型，同 822；不照旧名单重建，别的分支的迁移加的类型不会被覆盖）。约束先 NOT VALID，858 再校验。
-- 风险已知：只改两条 CHECK 约束，不改数据。回滚：先 docs/rollback/858_group_master_op_validate.down.sql，再 docs/rollback/857_group_master_op.down.sql。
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
    IF position('''group_master''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''group_master'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

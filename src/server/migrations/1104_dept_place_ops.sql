-- 小仓位置的改动带操作编号（店主 2026-12-25 放行，设计见 docs/DEPT_ASSETS.md 第 4 节）：
--   操作编号与「确认作废」登记的业务类型加上 dept_place（设位置、标东西放哪）；inv_doc（库存单据，操作编号早就有这一类）也能「确认作废」。表结构在 1097 已经建好，这里只放宽两条约束。
-- 读出当时的约束表达式再加类型，不照旧名单重建；先 NOT VALID，1105 再 VALIDATE。
-- 风险已知：只放宽取值范围，已有的行都满足；不改任何数据。
-- 回滚：先 docs/rollback/1105_dept_place_ops_validate.down.sql，再 docs/rollback/1104_dept_place_ops.down.sql。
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
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''dept_place'', ''inv_doc'')) NOT VALID',
      t,
      t || '_op_type_check',
      expression
    );
  END LOOP;
END $$;

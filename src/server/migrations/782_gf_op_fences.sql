-- 8.2.46 业财法审批接「确认作废」（员工小程序线要的，docs/STAFF_MP.md；AGENTS「结果待确认」）：
-- 发起（gf_create：合同、付款、报销、出差、招待、HR 批次等，编号记在 gf_docs.client_key）与处理（gf_act：同意、退回、驳回，
-- 编号记在 gf_flow_actions.client_key）原来只能原样重提，不能作废；现在页面或小程序可以经服务端确认作废，作废过的编号不再建、不再记。
-- 风险已知：只在「确认作废」与操作编号的类型约束上追加这两个类型（照 162 的写法，读出当时的约束再 OR 上），不改数据。
-- 新约束先 NOT VALID（不扫旧行，换约束的强锁一会儿就放），783（不在事务里）再 VALIDATE（AGENTS 库结构规范，Codex 审查 #102）。
-- 回滚：docs/rollback/782_gf_op_fences.down.sql。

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
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''gf_create'', ''gf_act'')) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;

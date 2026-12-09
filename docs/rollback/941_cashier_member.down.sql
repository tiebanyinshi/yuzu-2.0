-- 回滚 941_cashier_member.sql（收银台改版 ⑦ 会员；先执行 942_cashier_member_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：会员的消费密码（回滚后储值付款都不用密码）、输错次数、设 / 改 / 取消密码的记录（审计里的照旧留着）；
-- 手牌上谁、什么时候、怎么挂的会员（会员本身照旧挂着）；代付关系（页面回到只在本页记代付）；撤下会员、设撤代付、设改取消消费密码的操作编号与「确认作废」登记。
BEGIN;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('member_detach', 'visit_pay_by', 'member_pay_pin', 'member_pay_pin_cancel');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('member_detach', 'visit_pay_by');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''member_detach''::text, ''visit_pay_by''::text, ''member_pay_pin''::text, ''member_pay_pin_cancel''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_pay_by_self_chk;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_pay_by_visit_id_fkey;
ALTER TABLE visits DROP COLUMN IF EXISTS pay_by_visit_id;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_member_attach_chk;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_member_attached_by_fkey;
ALTER TABLE visits DROP COLUMN IF EXISTS member_attach_via;
ALTER TABLE visits DROP COLUMN IF EXISTS member_attached_by;
ALTER TABLE visits DROP COLUMN IF EXISTS member_attached_at;
DROP TABLE IF EXISTS member_pin_events;
DROP TABLE IF EXISTS member_pin_failures;
ALTER TABLE members DROP CONSTRAINT IF EXISTS members_pay_pin_pair_chk;
ALTER TABLE members DROP COLUMN IF EXISTS pay_pin_set_at;
ALTER TABLE members DROP COLUMN IF EXISTS pay_pin_hash;
DELETE FROM schema_migrations WHERE version IN ('942_cashier_member_validate.sql', '941_cashier_member.sql');
COMMIT;

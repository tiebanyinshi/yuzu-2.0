-- 回滚 800_bill_lock.sql（8.3.27 结账锁单；先执行 801_bill_lock_validate.down.sql，单独执行这一份也一并撤掉 801）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：哪些手牌锁着单（锁着的回滚后就是没锁）与结账锁单的「确认作废」登记；锁、解锁的审计记录照旧留着。
BEGIN;
DROP INDEX IF EXISTS audit_logs_bill_lock_idx;
DROP INDEX IF EXISTS visits_bill_locked_open_idx;
DROP INDEX IF EXISTS visits_bill_locked_by_idx;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_bill_lock_reason_chk;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_bill_lock_pair_chk;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_bill_locked_by_fkey;
ALTER TABLE visits DROP COLUMN IF EXISTS bill_lock_reason;
ALTER TABLE visits DROP COLUMN IF EXISTS bill_locked_by;
ALTER TABLE visits DROP COLUMN IF EXISTS bill_locked_at;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('bill_lock', 'bill_unlock');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('bill_lock', 'bill_unlock');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''bill_lock''::text, ''bill_unlock''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version IN ('800_bill_lock.sql', '801_bill_lock_validate.sql');
COMMIT;

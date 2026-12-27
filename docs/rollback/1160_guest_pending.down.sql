-- 回滚 1160_guest_pending.sql（客人待处理、手牌待处理，docs/GUEST_PENDING.md；先执行 1161_guest_pending_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：「已处理」的记录（处理的浴票照旧在 visit_overtime_dismissals，上报、未结离店的处理结果照旧在 visit_incident_events，审计里 guest_handled 那几条照旧在）、
-- guest_handled 的操作编号与「确认作废」登记（类型约束收紧回去，照 937 的写法）。
-- 回到上一版以后：「高风险」照旧按在店时长、挂账标出来，处理过的挂账也会重新标。
BEGIN;
DROP TABLE IF EXISTS visit_handlings;
DROP FUNCTION IF EXISTS yuzu_visit_handling_guard();
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'guest_handled';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'guest_handled';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''guest_handled''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version IN ('1161_guest_pending_validate.sql', '1160_guest_pending.sql');
COMMIT;

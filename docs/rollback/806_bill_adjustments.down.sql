-- 回滚 806_bill_adjustments.sql（8.3.30 整单调整；先执行 807_bill_adjustments_validate.down.sql，单独执行这一份也一并撤掉 807）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：还没结账的整单调整（回滚后收银台要重新打折、重新授权）与它们的「确认作废」登记；已结账的那一笔「优惠」在结账单里照旧留着，授权记录也留着。
BEGIN;
DROP TABLE IF EXISTS visit_bill_adjustments;
DROP FUNCTION IF EXISTS yuzu_bill_adjustment_guard();
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('bill_adjustment', 'bill_adjustment_revoke');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('bill_adjustment', 'bill_adjustment_revoke');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''bill_adjustment''::text, ''bill_adjustment_revoke''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version IN ('806_bill_adjustments.sql', '807_bill_adjustments_validate.sql');
COMMIT;

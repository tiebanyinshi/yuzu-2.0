-- 回滚 808_ticket_downgrade.sql（8.3.31 门票一键降档、解锁 / 降档的授权开关；先执行 809_ticket_downgrade_validate.down.sql，单独执行这一份也一并撤掉 809）。
-- 先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：在店客人的降档（回滚后门票按在店时长原价算，要降的请改票种或整单减免）、门票调整记录与它们的「确认作废」登记、两种新用途的授权凭据；
-- 已结账的门票照结账单里记的金额不变。
BEGIN;
DROP TABLE IF EXISTS visit_ticket_adjustments;
DROP FUNCTION IF EXISTS yuzu_ticket_adjustment_guard();
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_ticket_segments_delta_check;
ALTER TABLE visits DROP COLUMN IF EXISTS ticket_segments_delta;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('ticket_downgrade', 'ticket_downgrade_revoke');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('ticket_downgrade', 'ticket_downgrade_revoke');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE auth_grants DISABLE TRIGGER auth_grants_guard;
DELETE FROM auth_grants WHERE purpose IN ('bill_unlock', 'ticket_downgrade');
ALTER TABLE auth_grants ENABLE TRIGGER auth_grants_guard;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''ticket_downgrade''::text, ''ticket_downgrade_revoke''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
  IF expression IS NOT NULL THEN
    ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
    EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK (%s)',
                   replace(expression, ' OR (purpose = ANY (ARRAY[''bill_unlock''::text, ''ticket_downgrade''::text]))', ''));
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('808_ticket_downgrade.sql', '809_ticket_downgrade_validate.sql');
COMMIT;

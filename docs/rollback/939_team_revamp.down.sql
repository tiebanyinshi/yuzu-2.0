-- 回滚 939_team_revamp.sql（收银台改版 ⑥ 团队；先执行 940_team_revamp_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 回滚前先导出留底：预授权登记（team_preauths，还「已登记」没做单的要线下跟进到 POS 上做单或撤销）、超额预警记录、负责人回来另发的牌（group_booking_returns）。
-- 会丢掉：预授权登记与它的做单、撤销记录，超额预警记录，另发的牌与原预订的关联（那张牌本身是普通来访，留着、照常结账）；
-- team_preauth 的操作编号与「确认作废」登记。
BEGIN;
DROP TABLE IF EXISTS group_booking_returns;
DROP TABLE IF EXISTS team_overage_alerts;
DROP TABLE IF EXISTS team_preauths;
DROP FUNCTION IF EXISTS yuzu_team_preauth_guard();
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'team_preauth';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'team_preauth';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''team_preauth''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM doc_counters WHERE doc_type = 'team_preauth';
DELETE FROM schema_migrations WHERE version IN ('939_team_revamp.sql', '940_team_revamp_validate.sql');
COMMIT;

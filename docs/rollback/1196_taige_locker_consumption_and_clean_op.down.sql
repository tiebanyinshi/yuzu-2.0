-- 回滚 1196_taige_locker_consumption_and_clean_op.sql：移除 locker_clean 与 consumption 约束分支并恢复列注释；
-- 若库中已存在 locker_clean 操作编号/作废记录或 consumption 同步状态则拒绝自动回滚，请先确认处理。先回滚 1197。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM idempotency_keys WHERE op_type = 'locker_clean')
     OR EXISTS (SELECT 1 FROM op_fences WHERE op_type = 'locker_clean') THEN
    RAISE EXCEPTION '已经有衣柜清洁刷新的操作编号或确认作废记录，回滚前请先确认';
  END IF;
  IF EXISTS (SELECT 1 FROM locker_sync_states WHERE desired_mode = 'consumption' OR applied_mode = 'consumption') THEN
    RAISE EXCEPTION '已经有处于消费禁开（consumption）模式的衣柜记录，回滚前请先解除';
  END IF;

  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL AND position('''locker_clean''' IN expression) > 0 THEN
      expression := replace(expression, ' OR (op_type = ''locker_clean''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_desired_mode_check';
  IF expression IS NOT NULL AND position('''consumption''' IN expression) > 0 THEN
    expression := replace(expression, ' OR (desired_mode = ''consumption''::text)', '');
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_desired_mode_check;
    EXECUTE format('ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_mode_check CHECK (%s) NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_applied_mode_check';
  IF expression IS NOT NULL AND position('''consumption''' IN expression) > 0 THEN
    expression := replace(expression, ' OR (applied_mode = ''consumption''::text)', '');
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_applied_mode_check;
    EXECUTE format('ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_applied_mode_check CHECK (%s) NOT VALID', expression);
  END IF;
END $$;

COMMENT ON COLUMN locker_sync_states.desired_mode IS '柚子期望下发给泰格的衣柜模式：in 进场解锁（手牌可开柜）、free 空闲关锁（手牌不可开柜）';
COMMENT ON COLUMN locker_sync_states.desired_source IS '最近一次触发同步的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / manual）';
COMMENT ON COLUMN locker_sync_states.applied_mode IS '最近一次确认泰格已生效的衣柜模式（in / free）';
DELETE FROM schema_migrations WHERE version = '1196_taige_locker_consumption_and_clean_op.sql';

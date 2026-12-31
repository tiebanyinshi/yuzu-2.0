-- 泰格衣柜锁消费禁开模式（consumption）与免清洁卡清洁刷新幂等/作废支持（locker_clean）（店主 2026-12-31，docs/LOCKERS_V8149.md 第 9 节）：
--   ① 基于 pg_get_expr 动态放宽 locker_sync_states_desired_mode_check 与 locker_sync_states_applied_mode_check 允许 consumption（消费禁开模式，手牌暂不可开衣柜）；
--   ② 基于 pg_get_expr 动态放宽 idempotency_keys_op_type_check 与 op_fences_op_type_check 允许 locker_clean（免清洁卡清洁状态刷新操作编号与确认作废）；
--   四条约束均先 NOT VALID，由 1197 无事务 VALIDATE CONSTRAINT；同步更新列注释，不改任何已有数据。
-- 风险已知：只放宽四条 CHECK 约束并更新列注释，不改已有业务表或账本数据。
-- 回滚：先 docs/rollback/1197_taige_locker_consumption_and_clean_op_validate.down.sql，再 docs/rollback/1196_taige_locker_consumption_and_clean_op.down.sql。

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
    IF position('''locker_clean''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''locker_clean'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint
   WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_desired_mode_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 locker_sync_states.locker_sync_states_desired_mode_check 约束';
  END IF;
  IF position('''consumption''' IN expression) = 0 THEN
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_desired_mode_check;
    EXECUTE format('ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_mode_check CHECK ((%s) OR desired_mode IN (''consumption'')) NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint
   WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_applied_mode_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 locker_sync_states.locker_sync_states_applied_mode_check 约束';
  END IF;
  IF position('''consumption''' IN expression) = 0 THEN
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_applied_mode_check;
    EXECUTE format('ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_applied_mode_check CHECK ((%s) OR applied_mode IN (''consumption'')) NOT VALID', expression);
  END IF;
END $$;

COMMENT ON COLUMN locker_sync_states.desired_mode IS '柚子期望下发给泰格的衣柜模式：in 进场解锁（手牌可开柜）、free 空闲关锁（手牌不可开柜）、consumption 消费禁开（手牌暂不可开柜）';
COMMENT ON COLUMN locker_sync_states.desired_source IS '最近一次触发同步或清洁状态的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / manual / cleaned / dirty）';
COMMENT ON COLUMN locker_sync_states.applied_mode IS '最近一次确认泰格已生效的衣柜模式（in / free / consumption）';

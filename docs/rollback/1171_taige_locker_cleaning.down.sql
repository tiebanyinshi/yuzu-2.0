-- 回滚 1171_taige_locker_cleaning.sql（泰格锁具 V4.0 离场蓝光待清洁闭环、三态同步与清洁操作幂等表，docs/LOCKERS_V8149.md 第 9.5 节）。
-- 先停服务、先备份；先回滚 1172_taige_locker_cleaning_validate.down.sql；只在回到本版以前的版本时执行。
-- 会删除 locker_clean_ops 表与 locker_clean 作废登记，还原 op_fences_op_type_check，把当前处于待清洁（cleaning）的手牌恢复为空闲（normal），把目标/已生效模式为 out 的同步缓存还原为 free。

BEGIN;

DROP TABLE IF EXISTS locker_clean_ops;

ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'locker_clean';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (op_type = ''locker_clean''::text)', '');
    ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
    EXECUTE format('ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK (%s)', expression);
  END IF;
END $$;

UPDATE hand_tags SET service_status = 'normal', service_note = NULL, service_at = now(), updated_at = now()
WHERE service_status = 'cleaning';

UPDATE locker_sync_states
SET desired_mode = CASE WHEN desired_mode = 'out' THEN 'free' ELSE desired_mode END,
    applied_mode = CASE WHEN applied_mode = 'out' THEN 'free' ELSE applied_mode END,
    updated_at = now()
WHERE desired_mode = 'out' OR applied_mode = 'out';

ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_service_status_check;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_service_status_check
  CHECK (service_status IN ('normal', 'paused', 'repair'));

ALTER TABLE locker_sync_states DROP CONSTRAINT IF EXISTS locker_sync_states_desired_mode_check;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_mode_check
  CHECK (desired_mode IS NULL OR desired_mode IN ('in', 'free'));

ALTER TABLE locker_sync_states DROP CONSTRAINT IF EXISTS locker_sync_states_applied_mode_check;
ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_applied_mode_check
  CHECK (applied_mode IS NULL OR applied_mode IN ('in', 'free'));

COMMENT ON COLUMN hand_tags.service_status IS NULL;
COMMENT ON COLUMN locker_sync_states.desired_mode IS '柚子期望下发给泰格的衣柜模式：in 进场解锁（手牌可开柜）、free 空闲关锁（手牌不可开柜）';
COMMENT ON COLUMN locker_sync_states.desired_source IS '最近一次触发同步的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / manual）';
COMMENT ON COLUMN locker_sync_states.applied_mode IS '最近一次确认泰格已生效的衣柜模式（in / free）';

DELETE FROM schema_migrations WHERE version = '1171_taige_locker_cleaning.sql';

COMMIT;

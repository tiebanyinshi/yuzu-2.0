-- 按店主 2026-12-28 指示撤回 PR #1072（v8.5.238）泰格锁具离场蓝光待清洁闭环、三态同步与清洁操作幂等表（遵守迁移只增不改，保留 1171–1172）：
--   ① 删除尚未在生产启用的清洁完成幂等表 locker_clean_ops；
--   ② 清理 op_fences 中 locker_clean 作废登记，并通过 pg_get_expr 增量还原 op_fences_op_type_check（先 NOT VALID）；
--   ③ 将可能残留的 cleaning 手牌恢复为 normal、out 同步目标/已生效模式还原为 free，并还原 hand_tags 与 locker_sync_states 的 3 条 CHECK 约束（先 NOT VALID）；
--   ④ 恢复 4 列注释与撤回前的数据字典一致，由 1182 无事务 VALIDATE CONSTRAINT。不触碰任何资金账本或业务单据。
-- 回滚：先 docs/rollback/1182_revert_taige_locker_cleaning_validate.down.sql，再 docs/rollback/1181_revert_taige_locker_cleaning.down.sql。

-- 风险已知：撤回 PR #1072 新增且尚未在生产门店启用的临时清洁完成幂等表 locker_clean_ops，不触碰任何资金账本或业务单据
DROP TABLE IF EXISTS locker_clean_ops;

ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'locker_clean';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;

UPDATE hand_tags
SET service_status = 'normal', service_note = NULL, service_by = NULL, service_at = NULL, updated_at = now()
WHERE service_status = 'cleaning';

UPDATE locker_sync_states
SET desired_mode = CASE WHEN desired_mode = 'out' THEN 'free' ELSE desired_mode END,
    applied_mode = CASE WHEN applied_mode = 'out' THEN 'free' ELSE applied_mode END,
    updated_at = now()
WHERE desired_mode = 'out' OR applied_mode = 'out';

-- 风险已知：基于 pg_get_expr 动态去除 1171 追加的枚举分支（cleaning / out / locker_clean），保留其他迁移新增类型，先 NOT VALID 再由 1182 校验
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NOT NULL AND expression LIKE '%''locker_clean''%' THEN
    expression := replace(expression, ' OR (op_type = ''locker_clean''::text)', '');
    ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
    EXECUTE format('ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK (%s) NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'hand_tags'::regclass AND conname = 'hand_tags_service_status_check';
  IF expression IS NOT NULL AND expression LIKE '%''cleaning''%' THEN
    expression := replace(expression, ' OR (service_status = ''cleaning''::text)', '');
    ALTER TABLE hand_tags DROP CONSTRAINT hand_tags_service_status_check;
    EXECUTE format('ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_service_status_check CHECK (%s) NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_desired_mode_check';
  IF expression IS NOT NULL AND expression LIKE '%''out''%' THEN
    expression := replace(expression, ' OR (desired_mode = ''out''::text)', '');
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_desired_mode_check;
    EXECUTE format('ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_desired_mode_check CHECK (%s) NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'locker_sync_states'::regclass AND conname = 'locker_sync_states_applied_mode_check';
  IF expression IS NOT NULL AND expression LIKE '%''out''%' THEN
    expression := replace(expression, ' OR (applied_mode = ''out''::text)', '');
    ALTER TABLE locker_sync_states DROP CONSTRAINT locker_sync_states_applied_mode_check;
    EXECUTE format('ALTER TABLE locker_sync_states ADD CONSTRAINT locker_sync_states_applied_mode_check CHECK (%s) NOT VALID', expression);
  END IF;
END $$;

COMMENT ON COLUMN hand_tags.service_status IS NULL;
COMMENT ON COLUMN locker_sync_states.desired_mode IS '柚子期望下发给泰格的衣柜模式：in 进场解锁（手牌可开柜）、free 空闲关锁（手牌不可开柜）';
COMMENT ON COLUMN locker_sync_states.desired_source IS '最近一次触发同步的业务来源（checkin / swap_in / swap_out / checkout / team_leave / pay_by_leave / cancel / manual）';
COMMENT ON COLUMN locker_sync_states.applied_mode IS '最近一次确认泰格已生效的衣柜模式（in / free）';

-- yuzu:no-transaction
-- 接 1196：无事务校验 locker_sync_states、idempotency_keys 与 op_fences 放宽后的四条 CHECK 约束（仅持 SHARE UPDATE EXCLUSIVE）。已做过再跑无副作用。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/1197_taige_locker_consumption_and_clean_op_validate.down.sql。
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
ALTER TABLE locker_sync_states VALIDATE CONSTRAINT locker_sync_states_desired_mode_check;
ALTER TABLE locker_sync_states VALIDATE CONSTRAINT locker_sync_states_applied_mode_check;

-- no-transaction
-- 验证 1181 还原的 4 条检查约束（无事务 VALIDATE CONSTRAINT，持 ShareUpdateExclusiveLock 不阻塞读写）
-- 回滚：docs/rollback/1182_revert_taige_locker_cleaning_validate.down.sql

ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_service_status_check;
ALTER TABLE locker_sync_states VALIDATE CONSTRAINT locker_sync_states_desired_mode_check;
ALTER TABLE locker_sync_states VALIDATE CONSTRAINT locker_sync_states_applied_mode_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;

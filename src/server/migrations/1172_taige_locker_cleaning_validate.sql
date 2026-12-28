-- yuzu:no-transaction
-- 1171_taige_locker_cleaning.sql 的三条 CHECK 约束校验。
-- 风险已知：VALIDATE CONSTRAINT 仅取 SHARE UPDATE EXCLUSIVE 锁，不阻挡业务读写。
-- 回滚：docs/rollback/1172_taige_locker_cleaning_validate.down.sql。

ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_service_status_check;
ALTER TABLE locker_sync_states VALIDATE CONSTRAINT locker_sync_states_desired_mode_check;
ALTER TABLE locker_sync_states VALIDATE CONSTRAINT locker_sync_states_applied_mode_check;

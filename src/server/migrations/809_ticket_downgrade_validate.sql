-- yuzu:no-transaction
-- 8.3.31 接 808：来访降档数、操作编号与「确认作废」的类型、授权用途三条约束单独 VALIDATE（不在事务里跑：808 那一批先提交、放掉换约束的强锁；
-- 校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/809_ticket_downgrade_validate.down.sql。
ALTER TABLE visits VALIDATE CONSTRAINT visits_ticket_segments_delta_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
ALTER TABLE auth_grants VALIDATE CONSTRAINT auth_grants_purpose_check;

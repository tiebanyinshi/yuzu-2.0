-- yuzu:no-transaction
-- 8.3.32 接 810：门票调整的折扣档、操作编号与「确认作废」的类型、授权用途四条约束单独 VALIDATE（不在事务里跑：810 那一批先提交、放掉换约束的强锁；
-- 校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/811_ticket_line_discount_validate.down.sql。
ALTER TABLE visit_ticket_adjustments VALIDATE CONSTRAINT visit_ticket_adjustments_tier_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
ALTER TABLE auth_grants VALIDATE CONSTRAINT auth_grants_purpose_check;

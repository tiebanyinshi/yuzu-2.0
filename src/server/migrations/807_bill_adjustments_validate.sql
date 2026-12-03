-- yuzu:no-transaction
-- 8.3.30 接 806：操作编号与「确认作废」的类型约束单独 VALIDATE（不在事务里跑：806 那一批先提交、放掉换约束的强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/807_bill_adjustments_validate.down.sql。
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
